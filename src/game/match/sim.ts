import type { Vec2 } from '../vec';
import {
  add,
  clamp,
  copy,
  distance,
  distanceToSegment,
  length,
  lerp,
  normalize,
  rotate,
  scale,
  sub,
  vec,
  type MutableVec2,
  approachInPlace,
  seekInto,
} from '../math';
import { createRng } from '../rng';
import { DEFAULT_FORMATION, FORMATIONS, roleDef, type FormationId } from './formations';
import { MATCH_TUNING, type MatchTuning } from './tuning';
import { planUserPass } from './predict';
import { Referee, type RestartKind } from './referee';
import { U11_9V9_PITCH } from '../pitch';
import { TacticalDirector, type TacticsMode } from './tacticalDirector';
import { newTeamShape } from './shape';
import { chasePoint, computeAnchor, decideCarrier, planTeams, toTeam, toWorld, velToTeam, type AiContext } from './ai';
import {
  AWAY_IDS,
  HOME_IDS,
  MATCH_PLAYER_IDS,
  TEAM_PLAYER_IDS,
  otherTeam,
  type CoachIntentKind,
  type MatchEventType,
  type MatchKick,
  type MatchPlayer,
  type MatchPlayerId,
  type MatchState,
  type Stoppage,
  type TeamId,
} from './types';
import type { MatchPlayer as KickPlayer, PadAction, PadLock, PadState, PassScan, PlayerAttrs } from './types';
import * as K11 from './kicking';

export type MatchCommand =
  | { readonly type: 'padMove'; readonly x: number; readonly y: number }
  | { readonly type: 'padPress'; readonly id: number; readonly action: PadAction }
  | { readonly type: 'padRelease'; readonly id: number; readonly action: PadAction }
  | { readonly type: 'padCancel'; readonly id: number; readonly reason: string }
  /** SWITCH button: hand control to the previewed next-best home outfielder (defending / loose ball only). */
  | { readonly type: 'switchPlayer' }
  | { readonly type: 'pause' }
  | { readonly type: 'resume' }
  | { readonly type: 'reset'; readonly seed?: number }
  | { readonly type: 'setFormation'; readonly team: TeamId; readonly formation: FormationId }
  /** Coach Moment freeze. Independent of the user's pause: releasing it never resumes a user/background pause. */
  | { readonly type: 'coachHold' }
  | { readonly type: 'coachRelease' }
  | { readonly type: 'coachIntent'; readonly playerId: MatchPlayerId; readonly kind: CoachIntentKind; readonly target: Vec2; readonly seconds: number; readonly source: string }
  | { readonly type: 'coachIntentClear'; readonly reason: string }
  /** Timed match only: leave half-time and kick off the second half (the team that did not start kicks off). */
  | { readonly type: 'startSecondHalf' };

/** The only commands accepted while play is over for a half or the match. */
const BREAK_COMMANDS: ReadonlySet<MatchCommand['type']> = new Set(['pause', 'resume', 'coachHold', 'coachRelease', 'coachIntentClear', 'reset', 'setFormation', 'startSecondHalf']);

export interface MatchSimOptions {
  readonly seed?: number;
  readonly tuning?: MatchTuning;
  readonly homeFormation?: FormationId;
  readonly awayFormation?: FormationId;
  /** Sim seconds per half for a timed match. Omitted or null: the open-ended sandbox (no clock). */
  readonly halfSeconds?: number | null;
  /** Per-player movement attributes (multipliers, clamped to tuning.pad.attrRange); missing = 1. */
  readonly attributes?: Partial<Record<MatchPlayerId, Partial<PlayerAttrs>>>;
  /** Computer-player tactics: 'v05' runs the v0.5 decision engine for attacking possessions (tacticalDirector.ts). */
  readonly tactics?: TacticsMode;
  /** Passing/shooting model: 'v11' (default, brief v1.1) or 'classic' (the previous behaviour, for rollback). */
  readonly kicking?: KickingMode;
}

export type KickingMode = 'v11' | 'classic';

/** One released pad kick, from release to contact (diagnostics for tests and ?debug; never read by the sim). */
export interface KickRecord {
  readonly id: number;
  readonly kind: 'pass' | 'shot';
  readonly by: MatchPlayerId;
  readonly receiver: MatchPlayerId | null;
  readonly charge: number;
  readonly speed: number;
  /** Raw requested aim, assisted intended direction and actual launch direction (radians). */
  readonly aimAngle: number;
  readonly intendedAngle: number;
  readonly actualAngle: number;
  readonly releaseAt: number;
  readonly contactAt: number;
  readonly fallback: boolean;
}

export type AimPreview =
  | { readonly kind: 'pass'; readonly charge: number; readonly receiver: MatchPlayerId | null; readonly origin: Vec2; readonly plan: K11.PassPlan }
  | { readonly kind: 'shot'; readonly charge: number; readonly origin: Vec2; readonly speed: number; readonly shot: K11.ShotAimPreview };

const MAX_EVENTS = 40;

/**
 * 9v9 team-play sandbox: 18 players, two goals, one ball. Home is the user's team (controls the
 * carrier with the M2 gestures), away is AI. Deterministic for a seed, a sequence of step durations
 * and commands: the fixed step (tuning.stepSeconds) decides every outcome, never the frame rate.
 */
/** Desired velocity, acceleration and optional speed cap for the controlled player this step. */
interface PadVelocity {
  desired: MutableVec2;
  accel: number;
  cap: number | undefined;
}

export class MatchSim {
  readonly tuning: MatchTuning;
  readonly tactics: TacticalDirector;
  private readonly seed: number;
  private rng: () => number;
  private s: MatchState;
  private accumulator = 0;
  private seq = 0;
  private readonly halfSeconds: number | null;

  /**
   * Last assisted-pass target search, for live debugging (?debug&passlog). Pre-allocated and overwritten in place;
   * never read by the simulation itself.
   */
  readonly passScan: PassScan = {
    aimX: 0,
    aimY: 0,
    count: 0,
    chosen: null,
    entries: Array.from({ length: 9 }, () => ({ id: 'H1' as MatchPlayerId, angle: 0, perp: 0, dist: 0, score: 0, inCone: false })),
  };
  /** Per-step scratch vectors (overwritten in place; never stored in state). */
  private readonly focusScratch: MutableVec2 = { x: 0, y: 0 };
  private readonly keeperRes = { target: { x: 0, y: 0 } as MutableVec2, speed: 0 };
  private readonly kbT: MutableVec2 = { x: 0, y: 0 };
  private readonly kvT: MutableVec2 = { x: 0, y: 0 };
  private readonly kgT: MutableVec2 = { x: 0, y: 0 };
  private readonly padVel: PadVelocity = { desired: { x: 0, y: 0 }, accel: 0, cap: undefined };
  private readonly desired: MutableVec2 = { x: 0, y: 0 };
  private readonly mePrev: MutableVec2 = { x: 0, y: 0 };
  private readonly ballPrev: MutableVec2 = { x: 0, y: 0 };
  /** Laws of the Game calls: out of play, offside, slide fouls. */
  readonly referee: Referee;
  private readonly slideFront: MutableVec2 = { x: 0, y: 0 };
  private slideFrontOf: MatchPlayerId | null = null;
  private readonly aiCtx: AiContext = { s: null as unknown as MatchState, T: MATCH_TUNING, rng: () => 0 };
  private readonly attrOverrides: Partial<Record<MatchPlayerId, Partial<PlayerAttrs>>>;
  readonly kickingMode: KickingMode;
  /** Last 64 released pad kicks (diagnostics only). */
  readonly kickLog: KickRecord[] = [];
  /** Highlighted-receiver changes while a pass charges (diagnostics only). */
  targetSwitches = 0;
  /** Last friendly receiving contact (diagnostics only). */
  lastTouch: { id: MatchPlayerId; outcome: K11.TouchOutcome; quality: number; relativeSpeed: number } | null = null;
  private readonly receiverCands: KickPlayer[] = [];

  constructor(options: MatchSimOptions = {}) {
    this.tuning = options.tuning ?? MATCH_TUNING;
    const tp = this.tuning.pitch;
    this.referee = new Referee(tp.ballRadius, { ...U11_9V9_PITCH, length: tp.length, width: tp.width, goalWidth: tp.goalHalfWidth * 2 });
    this.tactics = new TacticalDirector(options.tactics ?? 'classic', this.tuning);
    this.kickingMode = options.kicking === 'classic' ? 'classic' : 'v11';
    (this.aiCtx as { T: MatchTuning }).T = this.tuning;
    this.attrOverrides = { ...(options.attributes ?? {}) };
    this.seed = options.seed ?? 1;
    this.rng = createRng(this.seed);
    const hs = options.halfSeconds;
    const M = this.tuning.match;
    this.halfSeconds = typeof hs === 'number' && Number.isFinite(hs) ? clamp(hs, M.minHalfSeconds, M.maxHalfSeconds) : null;
    this.s = this.createState({
      home: options.homeFormation ?? DEFAULT_FORMATION,
      away: options.awayFormation ?? DEFAULT_FORMATION,
    });
  }

  get state(): Readonly<MatchState> {
    return this.s;
  }

  /** Test/debug hook to stage a scenario. Gameplay code never calls this. */
  arrange(edit: (state: MatchState) => void): void {
    edit(this.s);
  }

  player(id: MatchPlayerId): MatchPlayer {
    return this.s.players[id];
  }

  /** True while a home outfield player the user controls has the ball. */
  userHasBall(): boolean {
    const s = this.s;
    const o = s.ball.owner;
    return o !== null && o === s.controlledId && !s.players[o].isKeeper && s.players[o].team === 'home';
  }

  command(cmd: MatchCommand): boolean {
    const s = this.s;
    if ((s.phase === 'halftime' || s.phase === 'fulltime') && !BREAK_COMMANDS.has(cmd.type)) return false;
    switch (cmd.type) {
      case 'startSecondHalf':
        return this.startSecondHalf();
      case 'pause':
        if (s.pauseReasons.user) return false;
        this.padReset('paused');
        s.pauseReasons.user = true;
        s.paused = true;
        this.emit('paused', null, '');
        return true;
      case 'resume':
        if (!s.pauseReasons.user) return false;
        s.pauseReasons.user = false;
        s.paused = s.pauseReasons.coach;
        this.emit('resumed', null, s.paused ? 'coach hold remains' : '');
        return true;
      case 'coachHold':
        if (s.pauseReasons.coach) return false;
        s.pauseReasons.coach = true;
        s.paused = true;
        this.emit('coachHold', null, '');
        return true;
      case 'coachRelease':
        if (!s.pauseReasons.coach) return false;
        s.pauseReasons.coach = false;
        s.paused = s.pauseReasons.user;
        // No frame time carries over a freeze: play restarts from exactly the frozen state.
        this.accumulator = 0;
        this.emit('coachRelease', null, s.paused ? 'user pause remains' : '');
        return true;
      case 'coachIntent':
        return this.setCoachIntent(cmd);
      case 'coachIntentClear':
        if (!s.coachIntent) return false;
        this.clearCoachIntent(cmd.reason);
        return true;
      case 'reset':
        // A seeded reset (Gameplay Lab) replays a fresh sim exactly: the RNG is reseeded before the state is built.
        if (cmd.seed !== undefined) {
          this.rng = createRng(cmd.seed);
          this.seq = 0;
        }
        this.s = this.createState({ ...s.formations });
        this.accumulator = 0;
        if (cmd.seed === undefined) this.rng = createRng(this.seed + this.s.events.length + Math.round(s.simTime * 1000));
        this.emit('reset', null, this.s.clock ? 'new match' : 'sandbox reset');
        return true;
      case 'setFormation':
        return this.setFormation(cmd.team, cmd.formation);
      case 'padMove':
        return this.padMove(cmd.x, cmd.y);
      case 'padPress':
        return this.padPress(cmd.id, cmd.action);
      case 'padRelease':
        return this.padRelease(cmd.id, cmd.action);
      case 'padCancel':
        return this.padCancel(cmd.id, cmd.reason);
      case 'switchPlayer':
        return this.manualSwitch();
    }
  }

  /** Advances by `realSeconds` of wall time. Pause freezes everything; aiming slows everything. */
  step(realSeconds: number): void {
    const T = this.tuning;
    const s = this.s;
    const dt = clamp(realSeconds, 0, T.maxFrameSeconds);
    s.realTime += dt;
    if (s.paused) {
      s.timeScale = 0;
      return;
    }
    if (s.phase === 'halftime' || s.phase === 'fulltime') {
      s.timeScale = 0;
      return;
    }
    if (s.phase === 'kickoff' || s.phase === 'stopped') {
      s.timeScale = 1;
    } else {
      s.timeScale = 1;
    }
    // Every phase (including kickoff countdowns and stoppages) advances in whole fixed ticks, so the
    // frame rate never changes when play resumes or what happens after.
    this.accumulator += dt * s.timeScale;
    const h = T.stepSeconds;
    while (this.accumulator >= h - 1e-9) {
      this.accumulator -= h;
      if (this.s.phase === 'kickoff') this.tickKickoff(h);
      else if (this.s.phase === 'stopped') this.tickStopped(h);
      else {
        this.tick(h);
        if (this.advanceClock(h)) break;
      }
    }
  }

  /** The clock runs while the ball is in play (including slow-motion aiming); stoppages, kick-off countdowns and pauses never count. */
  private advanceClock(h: number): boolean {
    const c = this.s.clock;
    if (!c) return false;
    c.elapsed += h;
    if (c.elapsed < c.halfSeconds - 1e-9) return false;
    this.endHalf();
    return true;
  }

  /** The whistle: everything in progress ends where it is (a ball in flight does not count). */
  private endHalf(): void {
    const s = this.s;
    const c = s.clock;
    if (!c) return;
    const label = c.half === 1 ? 'half-time' : 'full-time';
    c.elapsed = c.halfSeconds;
    this.padReset(label);
    if (s.coachIntent) this.clearCoachIntent(label);
    s.stoppage = null;
    s.setPiece = null;
    this.referee.stopPlay();
    zero(s.ball.vel);
    s.ball.kick = null;
    for (const p of Object.values(s.players)) zero(p.vel);
    s.phase = c.half === 1 ? 'halftime' : 'fulltime';
    s.phaseTime = 0;
    s.timeScale = 0;
    this.accumulator = 0;
    this.emit(c.half === 1 ? 'halftime' : 'fulltime', null, `${s.score.home}-${s.score.away}`);
  }

  private startSecondHalf(): boolean {
    const s = this.s;
    if (s.phase !== 'halftime' || !s.clock || s.paused) return false;
    s.clock.half = 2;
    s.clock.elapsed = 0;
    this.placeForKickoff('away');
    s.phase = 'kickoff';
    s.phaseTime = 0;
    s.timeScale = 1;
    this.accumulator = 0;
    this.emit('secondHalf', null, 'away kick off');
    return true;
  }

  private tickKickoff(h: number): void {
    const s = this.s;
    s.phaseTime += h;
    if (s.phaseTime >= this.tuning.kickoff.countdownSeconds - 1e-9) {
      s.phase = 'live';
      s.phaseTime = 0;
      this.emit('live', null, '');
    }
  }

  private tickStopped(h: number): void {
    const s = this.s;
    s.phaseTime += h;
    if (s.stoppage && s.phaseTime >= s.stoppage.until - 1e-9) this.restart();
  }

  // ---- commands -------------------------------------------------------------------------------

  private setFormation(team: TeamId, formation: FormationId): boolean {
    const s = this.s;
    if (!s.pauseReasons.user || !FORMATIONS[formation]) return false;
    if (s.formations[team] === formation) return false;
    const from = s.formations[team];
    s.formations[team] = formation;
    // Explicit slot mapping: identities, positions, velocities, ball and possession are untouched.
    for (const id of TEAM_PLAYER_IDS[team]) {
      const p = s.players[id];
      p.role = roleDef(formation, p.slot).id;
    }
    this.emit('formation', null, `${team} ${from} -> ${formation}`);
    return true;
  }



  /**
   * Off-ball control policy. A home ground pass hands control to its intended receiver as it is
   * released. Otherwise (opponent ball, loose ball) the user keeps the current player while he is a
   * reasonable challenger: another player must reach the ball offBall.advantageSeconds sooner
   * (velocity- and side-aware estimate), never within minHoldSeconds of the last switch, never
   * straight back within returnHoldSeconds, and never against a SWITCH press (manualHoldSeconds)
   * or during the controlled player's own committed tackle. Ties break by player order.
   */
  /** A released home ground pass hands control to its intended receiver at once, so the first touch can be steered. */
  private handOffPass(): void {
    const s = this.s;
    const kick = s.ball.kick;
    if (!this.tuning.offBall.passHandoff || s.phase !== 'live' || s.ball.owner || !kick) return;
    if (kick.team !== 'home' || kick.kind !== 'pass' || !kick.receiver) return;
    const r = s.players[kick.receiver];
    if (r.team !== 'home' || r.isKeeper || r.id === s.controlledId || this.committedActor(r.id)) return;
    this.setControl(r.id, 'pass receiver');
    s.receiveAssist = { id: r.id, stick: { x: s.pad.stick.x, y: s.pad.stick.y } };
  }

  /** True while a handed-off receiver should keep the AI's meet-the-ball run (no fresh stick input yet). */
  private assistingReceiver(p: MatchPlayer): boolean {
    const s = this.s;
    const a = s.receiveAssist;
    if (!a || a.id !== p.id) return false;
    const kick = s.ball.kick;
    const live = !s.ball.owner && !!kick && kick.receiver === p.id;
    const st = s.pad.stick;
    const fresh = Math.hypot(st.x, st.y) > 0.2 && Math.hypot(st.x - a.stick.x, st.y - a.stick.y) > this.tuning.offBall.freshStickDelta;
    if (!live || fresh) {
      s.receiveAssist = null;
      return false;
    }
    return true;
  }

  private updateUserControl(): void {
    const T = this.tuning;
    const O = T.offBall;
    const s = this.s;
    s.switchCandidate = null;
    if (s.phase !== 'live') return;
    const owner = s.ball.owner ? s.players[s.ball.owner] : null;
    if (owner && owner.team === 'home') return;
    if (this.friendlyKickInFlight()) {
      this.handOffPass();
      // A friendly kick in flight (with or without a receiver) never hands control to a chaser.
      return;
    }
    const kick = s.ball.kick;
    if (!owner && kick && kick.team === 'home' && kick.kind !== 'touch') {
      // Stopped unclaimed home pass: allow manual SWITCH, but avoid auto-ripping control off the active player.
      s.switchCandidate = this.bestChallenger(s.controlledId);
      return;
    }
    const best = this.bestChallenger(null);
    s.switchCandidate = this.bestChallenger(s.controlledId);
    const cur = s.players[s.controlledId];
    if (!best || best === cur.id) return;
    // The controlled player's own committed tackle or active close-range jockey plays out; only SWITCH moves control during it.
    if (this.committedActor(cur.id)) return;
    if ((s.pad.phase === 'jockey' || s.pad.jockeying) && Math.hypot(s.ball.pos.x - cur.pos.x, s.ball.pos.y - cur.pos.y) < 7) return;
    const gap = this.arrival(cur) - this.arrival(s.players[best]);
    const unavailable = cur.isKeeper || cur.team !== 'home';
    const point = s.ball.owner ? s.ball.pos : chasePoint(s, T);
    const curDist = Math.hypot(point.x - cur.pos.x, point.y - cur.pos.y);
    const irrelevant = curDist > O.irrelevantDistanceYards && gap > 2.5;
    // Only an unavailable pick (keeper or not ours) switches at once; otherwise every hold applies, so control never ping-pongs.
    if (!unavailable) {
      if (s.simTime - s.controlSince < O.minHoldSeconds) return;
      if (s.simTime < s.manualUntil && !irrelevant) return;
      if (best === s.prevControlledId && s.simTime - s.controlSince < O.returnHoldSeconds) return;
      const neededGap = owner ? O.advantageSeconds : O.looseBallAdvantageSeconds;
      if (gap < neededGap) return;
    }
    this.setControl(best, owner ? 'defend' : 'loose ball');
  }

  /**
   * A home kick still travelling: it has a receiver, or is still rolling. `ball.kick` keeps the last kick after the
   * ball stops, so a stopped, unclaimed pass is a loose ball again (switching and SWITCH resume).
   */
  private friendlyKickInFlight(): boolean {
    const s = this.s;
    const kick = s.ball.kick;
    if (s.ball.owner || !kick || kick.team !== 'home' || kick.kind === 'touch') return false;
    return kick.receiver !== null || Math.hypot(s.ball.vel.x, s.ball.vel.y) > this.tuning.offBall.inFlightSpeed;
  }

  /** SWITCH is offered while defending or on a loose ball, when another home outfielder can take over. */
  switchAvailable(): boolean {
    const s = this.s;
    if (s.paused || s.phase !== 'live') return false;
    const owner = s.ball.owner ? s.players[s.ball.owner] : null;
    if (owner && owner.team === 'home') return false;
    return s.switchCandidate !== null;
  }

  /** SWITCH: the previewed candidate (same rule as the preview marker), held against automation. */
  private manualSwitch(): boolean {
    const s = this.s;
    if (s.phase !== 'live') return this.reject('switchPlayer', 'play not live');
    const owner = s.ball.owner ? s.players[s.ball.owner] : null;
    if (owner && owner.team === 'home') return this.reject('switchPlayer', 'your team has the ball');
    // Same rule as the preview: a friendly kick in flight keeps (or hands off to) its receiver.
    if (this.friendlyKickInFlight()) return this.reject('switchPlayer', 'pass in flight');
    const pick = this.bestChallenger(s.controlledId);
    if (!pick) return this.reject('switchPlayer', 'no eligible teammate');
    this.setControl(pick, 'manual');
    s.manualUntil = s.simTime + this.tuning.offBall.manualHoldSeconds;
    s.switchCandidate = this.bestChallenger(s.controlledId);
    return true;
  }

  /** True while this player's own standing or slide tackle (start, active or recovery) is committed. */
  private committedActor(id: MatchPlayerId): boolean {
    const pad = this.s.pad;
    const ph = pad.phase;
    return pad.actor === id && (ph === 'tackleStart' || ph === 'tackleActive' || ph === 'tackleRecovery' || ph === 'slideStart' || ph === 'slideActive' || ph === 'slideRecovery');
  }

  /** Estimated seconds for a home outfielder to intercept the ball (goal-side, momentum, recovery & stick aware). */
  private arrival(p: MatchPlayer, forManual = false): number {
    const T = this.tuning;
    const O = T.offBall;
    const s = this.s;
    const owner = s.ball.owner ? s.players[s.ball.owner] : null;
    const point = owner
      ? { x: owner.pos.x + owner.vel.x * 0.25, y: owner.pos.y + owner.vel.y * 0.25 }
      : chasePoint(s, T);
    const ex = p.pos.x + p.vel.x * O.velocityLookSeconds;
    const ey = p.pos.y + p.vel.y * O.velocityLookSeconds;
    let t = Math.hypot(point.x - ex, point.y - ey) / T.movement.pressSpeed;
    // Home defends x = 0: reward goal-side defenders and penalise players caught upfield of the ball.
    if (p.pos.x > point.x + 2) t += O.behindPenaltySeconds;
    else if (p.pos.x < point.x - 1) t = Math.max(0, t - O.goalSideBonusSeconds);
    // Recovering / beaten defenders are less ready to challenge immediately.
    if (s.simTime < (s.beatenUntil[p.id] ?? 0)) t += O.recoveryPenaltySeconds;
    // When manually switching with an active stick direction, favour candidates in that direction from current player.
    if (forManual) {
      const st = s.pad.stick;
      const mag = Math.hypot(st.x, st.y);
      if (mag > 0.25) {
        const cur = s.players[s.controlledId];
        const dx = p.pos.x - cur.pos.x;
        const dy = p.pos.y - cur.pos.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 0.5) {
          const align = (dx * st.x + dy * st.y) / (dist * mag);
          if (align > 0.4) t = Math.max(0, t - O.stickAlignmentBonusSeconds * align);
        }
      }
    }
    return t;
  }

  /** Best available home outfielder by arrival estimate, excluding one id; ties keep player order. */
  private bestChallenger(exclude: MatchPlayerId | null): MatchPlayerId | null {
    const s = this.s;
    const forManual = exclude !== null;
    let best: MatchPlayerId | null = null;
    let bestT = Infinity;
    for (const id of TEAM_PLAYER_IDS.home) {
      const p = s.players[id];
      if (id === exclude || p.isKeeper || this.committedActor(id)) continue;
      const t = this.arrival(p, forManual);
      if (t < bestT - 1e-9) {
        best = id;
        bestT = t;
      }
    }
    return best;
  }

  private setControl(id: MatchPlayerId, why: string): void {
    const s = this.s;
    const from = s.controlledId;
    s.controlEpoch += 1;
    if (from !== id) s.prevControlledId = from;
    s.controlledId = id;
    s.controlSince = s.simTime;
    // Decisive possession wins or restarts clear any stale defensive manual hold.
    if (why !== 'manual' && why !== 'defend' && why !== 'loose ball') s.manualUntil = 0;
    s.lastSwitch = { id, from, why, at: s.simTime };
    s.switchLog.push({ at: s.simTime, from, to: id, why });
    if (s.switchLog.length > 24) s.switchLog.shift();
    s.receiveAssist = null;
    this.emit('control', id, why);
  }



  private setCoachIntent(cmd: Extract<MatchCommand, { type: 'coachIntent' }>): boolean {
    const T = this.tuning;
    const s = this.s;
    const p = s.players[cmd.playerId];
    if (!p || p.team !== 'home' || p.isKeeper) return this.reject('coachIntent', 'not a home outfielder');
    if (!finiteVec(cmd.target) || !Number.isFinite(cmd.seconds) || cmd.seconds <= 0) return this.reject('coachIntent', 'invalid');
    if (s.phase === 'stopped' || s.phase === 'kickoff') return this.reject('coachIntent', 'play not live');
    const target = vec(clamp(cmd.target.x, 0.5, T.pitch.length - 0.5), clamp(cmd.target.y, 0.5, T.pitch.width - 0.5));
    s.coachIntent = { playerId: p.id, kind: cmd.kind, target, until: s.simTime + Math.min(cmd.seconds, T.coach.maxIntentSeconds), possession: s.possession, source: cmd.source };
    this.emit('coachIntent', p.id, `${cmd.kind} ${cmd.source}`);
    return true;
  }

  private expireCoachIntent(): void {
    const s = this.s;
    const ci = s.coachIntent;
    if (!ci) return;
    if (s.simTime >= ci.until) this.clearCoachIntent('expired');
    else if (s.possession !== ci.possession) this.clearCoachIntent('possession changed');
    else if (s.ball.owner === ci.playerId) this.clearCoachIntent('player has the ball');
  }

  private clearCoachIntent(reason: string): void {
    const ci = this.s.coachIntent;
    if (!ci) return;
    this.s.coachIntent = null;
    this.emit('coachIntentEnd', ci.playerId, reason);
  }

  private reject(command: string, reason: string): boolean {
    this.emit('rejected', this.s.controlledId, `${command}: ${reason}`);
    return false;
  }




  // ---- joystick + four-button controls (controls=pad) --------------------------------------------

  private attrsFor(id: MatchPlayerId): PlayerAttrs {
    const R = this.tuning.pad.attrRange;
    const o = this.attrOverrides[id] ?? {};
    const f = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, R.min, R.max) : 1);
    return { pace: f(o.pace), accel: f(o.accel), agility: f(o.agility), control: f(o.control), passing: f(o.passing), finishing: f(o.finishing), dribbling: f(o.dribbling), defending: f(o.defending), composure: f(o.composure), strength: f(o.strength), awareness: f(o.awareness) };
  }

  /** Late attribute source (e.g. a career save loaded after the sim was built); values are clamped like constructor ones. */
  setPlayerAttrs(id: MatchPlayerId, attrs: Partial<PlayerAttrs>): boolean {
    const p = this.s.players[id];
    if (!p || typeof attrs !== 'object' || attrs === null) return false;
    this.attrOverrides[id] = { ...attrs };
    p.attrs = this.attrsFor(id);
    return true;
  }

  private newPad(): PadState {
    return {
      stick: vec(0, 0), facing: vec(1, 0), phase: 'ready', braking: false,
      jockeying: false, actor: null, since: 0, epoch: -1, ownedSince: -1, chargeStart: 0,
      receiver: null, locked: null, aim: vec(1, 0), aimSet: false, slideDir: null, ballTouchedAt: null, bodyResolved: false, held: false, lastCmdId: 0, readyAt: 0,
    };
  }

  /** Which of the four buttons the authoritative state allows right now (brief §10). */
  padAvailability(): Record<PadAction, boolean> {
    const s = this.s;
    const none = { pass: false, shoot: false, slide: false, tackle: false };
    if (s.paused || s.phase !== 'live') return none;
    const me = s.players[s.controlledId];
    if (!me || me.team !== 'home' || me.isKeeper) return none;
    const ph = s.pad.phase;
    const cool = s.simTime >= s.pad.readyAt;
    const owner = s.ball.owner ? s.players[s.ball.owner] : null;
    if (owner?.id === me.id) {
      return { pass: cool && (ph === 'ready' || ph === 'chargingPass'), shoot: cool && (ph === 'ready' || ph === 'chargingShoot' || ph === 'shotTapWait' || (ph === 'kickPrep' && !!s.pad.locked?.quick)), slide: false, tackle: false };
    }
    if (owner && owner.team === 'home') return none;
    const free = cool && ph === 'ready';
    // A committed tackle keeps the button live so holding on can turn into a jockey.
    const tackling = ph === 'tackleStart' || ph === 'tackleActive' || ph === 'tackleRecovery' || ph === 'jockey';
    return { pass: false, shoot: false, slide: free, tackle: free || tackling };
  }

  /** Neutral-aim target for shots: the goal this team attacks (ends never switch in this engine). */
  attackingGoal(team: TeamId): MutableVec2 {
    return toWorld(team, vec(this.tuning.pitch.length, this.tuning.pitch.goalCenterY), this.tuning);
  }

  private padMove(x: number, y: number): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return this.reject('padMove', 'non-finite');
    const m = Math.hypot(x, y);
    const k = m > 1 ? 1 / m : 1;
    this.s.pad.stick = vec(x * k, y * k);
    return true;
  }

  private padCmdId(id: number, what: string): boolean {
    const pad = this.s.pad;
    if (!Number.isSafeInteger(id) || id <= pad.lastCmdId) return this.reject(what, 'stale or duplicate command');
    pad.lastCmdId = id;
    return true;
  }

  private padPress(id: number, action: PadAction): boolean {
    if (!this.padCmdId(id, 'padPress')) return false;
    const s = this.s;
    const pad = s.pad;
    if (!(['pass', 'shoot', 'slide', 'tackle'] as const).includes(action)) return this.reject('padPress', 'unknown action');
    if (action === 'shoot' && pad.phase === 'shotTapWait') return this.quickShot();
    if (pad.phase !== 'ready' || !this.padAvailability()[action]) return this.reject('padPress', `${action} unavailable`);
    const me = s.players[s.controlledId];
    pad.actor = me.id;
    pad.since = s.simTime;
    pad.epoch = s.controlEpoch;
    pad.ownedSince = s.ownedSince;
    pad.locked = null;
    pad.receiver = null;
    pad.aimSet = false;
    this.sampleAim();
    if (action === 'pass' || action === 'shoot') {
      pad.phase = action === 'pass' ? 'chargingPass' : 'chargingShoot';
      pad.chargeStart = s.simTime;
      if (action === 'pass') pad.receiver = this.pickReceiver(me, null);
    } else if (action === 'tackle') {
      pad.phase = 'tackleStart';
      pad.held = true;
      const toBall = sub(s.ball.pos, me.pos);
      pad.slideDir = length(pad.stick) > 0.2 ? normalize(pad.stick) : length(toBall) > 0.05 && length(toBall) < 4 ? normalize(toBall) : copy(pad.facing);
      pad.bodyResolved = false;
      this.emit('standing', me.id, 'start');
    } else {
      pad.phase = 'slideStart';
      pad.slideDir = length(pad.stick) > 0.2 ? normalize(pad.stick) : copy(pad.facing);
      pad.ballTouchedAt = null;
      pad.bodyResolved = false;
      this.emit('slide', me.id, 'start');
    }
    this.emit('padPress', me.id, action);
    return true;
  }

  private padRelease(id: number, action: PadAction): boolean {
    if (!this.padCmdId(id, 'padRelease')) return false;
    const s = this.s;
    const pad = s.pad;
    const T = this.tuning.pad;
    if (action === 'tackle') {
      if (!pad.held) return false;
      pad.held = false;
      if (pad.phase === 'jockey') this.padToReady(Math.max(0, pad.readyAt - s.simTime));
      return true;
    }
    if (action !== 'pass' && action !== 'shoot') return false;
    // Lifting the second tap of a double tap: the quick shot is already committed.
    if (action === 'shoot' && pad.phase === 'kickPrep' && pad.locked?.quick) return true;
    if (pad.phase !== (action === 'pass' ? 'chargingPass' : 'chargingShoot')) return this.reject('padRelease', 'not charging');
    if (!this.padKickValid()) {
      this.padReset('possession lost');
      return false;
    }
    const me = s.players[pad.actor!];
    if (this.kickingMode === 'v11') return this.padReleaseV11(me, action);
    const P = action === 'pass' ? T.passPower : T.shotPower;
    const full = action === 'pass' ? T.passChargeSeconds : T.shotChargeSeconds;
    const power = lerp(P.min, P.max, clamp((s.simTime - pad.chargeStart) / full, 0, 1));
    let dir: Vec2;
    if (length(pad.stick) > 0) dir = normalize(pad.stick);
    else if (action === 'shoot') dir = normalize(sub(this.attackingGoal('home'), s.ball.pos));
    else dir = copy(pad.facing);
    const receiver = action === 'pass' ? this.pickReceiver(me, pad.receiver) : null;
    pad.locked = {
      kind: action === 'pass' ? 'pass' : 'shot',
      dir,
      power,
      receiver,
      charge: clamp((s.simTime - pad.chargeStart) / full, 0, 1),
      speed: kickSpeed(power, this.tuning),
      target: null,
      id: pad.lastCmdId,
      at: s.simTime,
      aim: dir,
      fallback: false,
      quick: false,
    };
    pad.receiver = receiver;
    pad.phase = this.tapWaits(action) ? 'shotTapWait' : 'kickPrep';
    pad.since = s.simTime;
    this.emit('padRelease', me.id, `${action} ${power.toFixed(2)}`);
    return true;
  }

  /** Pointer cancel, lost focus, layout rebuild: never a kick. */
  private padCancel(id: number, reason: string): boolean {
    if (!this.padCmdId(id, 'padCancel')) return false;
    const ph = this.s.pad.phase;
    // A committed tackle plays out; the lifted finger only stops it turning into a jockey.
    if (ph === 'tackleStart' || ph === 'tackleActive' || ph === 'tackleRecovery') return (this.s.pad.held = false), true;
    if (ph !== 'chargingPass' && ph !== 'chargingShoot' && ph !== 'kickPrep' && ph !== 'shotTapWait' && ph !== 'jockey') return false;
    this.padReset(String(reason).slice(0, 40));
    return true;
  }

  private padKickValid(): boolean {
    const s = this.s;
    const pad = s.pad;
    return !!pad.actor && s.ball.owner === pad.actor && s.controlledId === pad.actor && s.controlEpoch === pad.epoch && s.ownedSince === pad.ownedSince;
  }

  private padToReady(cooldown: number): void {
    const pad = this.s.pad;
    pad.phase = 'ready';
    pad.actor = null;
    pad.locked = null;
    pad.receiver = null;
    pad.slideDir = null;
    pad.held = false;
    pad.readyAt = this.s.simTime + cooldown;
  }

  /** A committed standing tackle bends (at a limited rate) after the ball the carrier shifts away from it. */
  private homeStanding(me: MatchPlayer, h: number): void {
    const s = this.s;
    const pad = s.pad;
    const owner = s.ball.owner ? s.players[s.ball.owner] : null;
    if (!pad.slideDir || !owner || owner.team === me.team) return;
    const to = sub(s.ball.pos, me.pos);
    const d = length(to);
    if (d < 0.05 || d > this.tuning.pad.standing.homingRange) return;
    pad.slideDir = turnToward(pad.slideDir, scale(to, 1 / d), this.tuning.pad.standing.homingTurnRate * h);
  }

  private padReset(reason: string): void {
    const pad = this.s.pad;
    if (pad.phase === 'ready') return;
    this.emit('padCancel', pad.actor, `${pad.phase}: ${reason}`);
    // A cancelled jockey keeps whatever tackle cooldown is still running.
    this.padToReady(Math.max(0, pad.readyAt - this.s.simTime));
  }

  private tickPad(h: number): void {
    const s = this.s;
    const pad = s.pad;
    const T = this.tuning.pad;
    const S = T.slide;
    const me = s.players[s.controlledId];
    const ST = T.standing;
    const sliding = pad.phase === 'slideStart' || pad.phase === 'slideActive' || pad.phase === 'slideRecovery';
    const committed = sliding || pad.phase === 'tackleStart' || pad.phase === 'tackleActive' || pad.phase === 'tackleRecovery';
    if (pad.phase === 'jockey') {
      const tx = s.ball.pos.x - me.pos.x;
      const ty = s.ball.pos.y - me.pos.y;
      const tl = Math.sqrt(tx * tx + ty * ty);
      if (tl > 0.05) turnTowardInto(pad.facing, tx / tl, ty / tl, T.jockeyTurnRate * h);
    } else if (!committed && length(me.vel) > 0.5) {
      const vl = length(me.vel);
      pad.facing.x = me.vel.x / vl;
      pad.facing.y = me.vel.y / vl;
    }
    const t = s.simTime - pad.since;
    switch (pad.phase) {
      case 'chargingPass':
      case 'chargingShoot':
        if (!this.padKickValid()) return this.padReset('possession lost');
        this.sampleAim();
        if (pad.phase === 'chargingPass') pad.receiver = this.pickReceiver(me, pad.receiver);
        return;
      case 'kickPrep':
        if (!this.padKickValid()) return this.padReset('possession lost');
        if (t >= T.prepSeconds - 1e-9) this.padContact();
        return;
      case 'kickRecovery':
        if (t >= T.recoverySeconds - 1e-9) this.padToReady(0);
        return;
      case 'shotTapWait':
        // A single tap: no second press in time, so the ordinary shot locked at release goes ahead.
        if (!this.padKickValid()) return this.padReset('possession lost');
        if (t >= T.quickShot.gapSeconds - 1e-9) {
          pad.phase = 'kickPrep';
          pad.since = s.simTime;
        }
        return;
      case 'tackleStart':
        if (pad.actor !== s.controlledId) return this.padToReady(ST.cooldownSeconds);
        this.homeStanding(me, h);
        if (t >= ST.startSeconds - 1e-9) {
          pad.phase = 'tackleActive';
          pad.since = s.simTime;
        }
        return;
      case 'tackleActive':
        if (pad.actor !== s.controlledId) return this.padToReady(ST.cooldownSeconds);
        this.homeStanding(me, h);
        if (t >= ST.activeSeconds - 1e-9) {
          if (!pad.bodyResolved) {
            pad.bodyResolved = true;
            this.emit('standing', pad.actor, 'missed');
          }
          pad.phase = 'tackleRecovery';
          pad.since = s.simTime;
        }
        return;
      case 'tackleRecovery':
        if (t >= ST.recoverySeconds - 1e-9) {
          if (pad.held && pad.actor === s.controlledId && s.ball.owner !== pad.actor) {
            pad.phase = 'jockey';
            pad.since = s.simTime;
            pad.readyAt = s.simTime + ST.cooldownSeconds;
          } else this.padToReady(ST.cooldownSeconds);
        }
        return;
      case 'jockey':
        if (pad.actor !== s.controlledId || pad.epoch !== s.controlEpoch) return this.padReset('control changed');
        if (s.ball.owner === pad.actor) this.padToReady(Math.max(0, pad.readyAt - s.simTime));
        return;
      case 'slideStart':
        if (pad.actor !== s.controlledId) return this.padToReady(S.cooldownSeconds);
        if (t >= S.startSeconds - 1e-9) {
          pad.phase = 'slideActive';
          pad.since = s.simTime;
        }
        return;
      case 'slideActive':
        if (pad.actor !== s.controlledId) return this.padToReady(S.cooldownSeconds);
        if (pad.slideDir && length(pad.stick) > 0.2) {
          const sl = length(pad.stick);
          turnTowardInto(pad.slideDir, pad.stick.x / sl, pad.stick.y / sl, S.steerRate * h);
        }
        if (t >= S.activeSeconds - 1e-9) {
          pad.phase = 'slideRecovery';
          pad.since = s.simTime;
        }
        return;
      case 'slideRecovery':
        if (t >= S.recoverySeconds - 1e-9) {
          this.emit('slide', pad.actor, 'recovered');
          this.padToReady(S.cooldownSeconds);
        }
        return;
      default:
        return;
    }
  }

  /** The single ball-contact moment of a pad kick: possession and reach are checked again here. */
  private padContact(): void {
    const s = this.s;
    const pad = s.pad;
    const T = this.tuning.pad;
    const L = pad.locked;
    const me = pad.actor ? s.players[pad.actor] : null;
    if (!L || !me) return this.padReset('nothing locked');
    if (distance(me.pos, s.ball.pos) > T.contactReach) return this.padReset('ball out of reach');
    if (this.kickingMode === 'v11') return this.padContactV11(me, L);
    const speed = kickSpeed(L.power, this.tuning);
    let dir: Vec2 = L.dir;
    if (L.kind === 'pass') {
      const r = L.receiver ? s.players[L.receiver] : null;
      if (r) {
        // Intercept: where the receiver's current run meets a ball at this speed (fixed iterations, no allocation in the loop).
        let tx = r.pos.x + r.vel.x * T.leadSeconds;
        let ty = r.pos.y + r.vel.y * T.leadSeconds;
        for (let i = 0; i < 3; i++) {
          const t = Math.min(2, Math.hypot(tx - s.ball.pos.x, ty - s.ball.pos.y) / Math.max(1, speed));
          tx = r.pos.x + r.vel.x * t;
          ty = r.pos.y + r.vel.y * t;
        }
        dir = turnToward(L.dir, normalize(vec(tx - s.ball.pos.x, ty - s.ball.pos.y)), T.leadLockAngle);
      }
      const plan = planUserPass(s, me.id, s.ball.pos, dir, speed, this.tuning);
      const receiver = plan.reachable ? plan.receiver : (L.receiver ?? plan.receiver);
      this.kickBall(me, scale(dir, speed), 'pass', plan.target, receiver);
      this.afterPass(me, plan.target);
      this.emit('pass', me.id, receiver ?? '');
    } else {
      const misalign = (1 - dot2(pad.facing, L.dir)) / 2;
      const err = T.shotErrorMax * (0.25 + 0.75 * this.pressureFor(me)) * (1 + misalign) * (2 - me.attrs.finishing);
      dir = rotate(L.dir, (this.rng() * 2 - 1) * err);
      this.kickBall(me, scale(dir, speed), 'shot', null, null);
      s.stats.shots.home += 1;
      this.emit('shot', me.id, `${L.quick ? 'quick ' : ''}${speed.toFixed(1)}`);
    }
    pad.phase = 'kickRecovery';
    pad.since = s.simTime;
    pad.locked = null;
    pad.receiver = null;
  }

  // ---- passing and shooting accuracy (brief v1.1; kicking.ts) ------------------------------------------

  /** Keep the last meaningful stick direction of the charge: a neutral stick never resets a deliberate aim. */
  private sampleAim(): void {
    const pad = this.s.pad;
    const m = length(pad.stick);
    if (m > this.tuning.pad.deadZone && Number.isFinite(m)) {
      setXY(pad.aim, pad.stick.x / m, pad.stick.y / m);
      pad.aimSet = true;
    }
  }

  private chargeOf(kind: 'pass' | 'shot'): number {
    const T = this.tuning.pad;
    return clamp((this.s.simTime - this.s.pad.chargeStart) / (kind === 'pass' ? T.passChargeSeconds : T.shotChargeSeconds), 0, 1);
  }

  /** Aim for this charge: last meaningful stick, else body facing (pass) or the attacking-goal centre (shot). */
  private aimOf(kind: 'pass' | 'shot', team: TeamId = 'home'): Vec2 {
    const s = this.s;
    if (s.pad.aimSet) return s.pad.aim;
    if (kind === 'shot') return normalize(sub(this.attackingGoal(team), s.ball.pos));
    return s.pad.facing;
  }

  goalPlane(team: TeamId): K11.GoalPlane {
    const g = this.attackingGoal(team);
    return { x: g.x, sign: g.x >= this.tuning.pitch.length / 2 ? 1 : -1, centerY: g.y, halfWidth: this.tuning.pitch.goalHalfWidth };
  }

  private get passBounds(): K11.PassBounds {
    const P = this.tuning.pitch;
    return { minX: 0.5, maxX: P.length - 0.5, minY: 0.5, maxY: P.width - 0.5 };
  }

  /** Where the ball will be at contact: the carrier keeps moving through kick preparation. */
  private contactOrigin(me: MatchPlayer): Vec2 {
    const b = this.s.ball.pos;
    const k = this.tuning.pad.prepSeconds;
    return vec(b.x + me.vel.x * k, b.y + me.vel.y * k);
  }

  private passMaxRange(me: MatchPlayer): number {
    const cap = K11.passSpeedCap(me.attrs.passing, this.tuning.kicking);
    return (cap * cap) / (2 * this.tuning.ball.friction);
  }

  private pickReceiverV11(me: MatchPlayer, current: MatchPlayerId | null): MatchPlayerId | null {
    const s = this.s;
    const K = this.tuning.kicking;
    const aim = this.aimOf('pass', me.team);
    const origin = this.contactOrigin(me);
    const maxRange = this.passMaxRange(me);
    const cands = this.receiverCands;
    cands.length = 0;
    const scan = this.passScan;
    scan.aimX = aim.x;
    scan.aimY = aim.y;
    scan.count = 0;
    for (const id of TEAM_PLAYER_IDS[me.team]) {
      const p = s.players[id];
      if (id === me.id || p.isKeeper) continue;
      cands.push(p);
      if (scan.count < scan.entries.length) {
        const e = scan.entries[scan.count++]!;
        const dx = p.pos.x - origin.x;
        const dy = p.pos.y - origin.y;
        const dist = Math.hypot(dx, dy);
        const ang = dist > 0 ? Math.acos(clamp((dx * aim.x + dy * aim.y) / dist, -1, 1)) : 0;
        const r = K11.receiverAngle(origin, aim, p.pos, maxRange, K);
        e.id = id;
        e.angle = ang;
        e.perp = dist * Math.sin(ang);
        e.dist = dist;
        e.score = ang;
        e.inCone = !!r;
      }
    }
    const best = K11.selectReceiver(origin, aim, cands, current, maxRange, K) as MatchPlayerId | null;
    if (current !== null && best !== null && best !== current) this.targetSwitches += 1;
    scan.chosen = best;
    return best;
  }

  private passPlan(me: MatchPlayer, receiver: MatchPlayerId | null, q: number, aim: Vec2, origin: Vec2): K11.PassPlan {
    const T = this.tuning;
    const r = receiver ? this.s.players[receiver] : null;
    if (r) return K11.solvePassDelivery(origin, r.pos, r.vel, q, me.attrs.passing, T.ball.friction, this.passBounds, T.kicking, aim);
    return K11.directionalPass(origin, aim, q, me.attrs.passing, T.ball.friction, T.kicking);
  }

  /** Release: lock aim, charge, target identity and launch plan; later stick movement cannot change them. */
  private padReleaseV11(me: MatchPlayer, action: 'pass' | 'shoot'): boolean {
    const s = this.s;
    const pad = s.pad;
    const T = this.tuning;
    const kind = action === 'pass' ? 'pass' : 'shot';
    this.sampleAim();
    const q = this.chargeOf(kind);
    const aim = copy(this.aimOf(kind, me.team));
    if (kind === 'pass') {
      const receiver = this.pickReceiver(me, pad.receiver);
      const plan = this.passPlan(me, receiver, q, aim, this.contactOrigin(me));
      pad.locked = { kind, dir: plan.dir, power: q, receiver, charge: q, speed: plan.launchSpeed, target: plan.target, id: pad.lastCmdId, at: s.simTime, aim, fallback: plan.fallback, quick: false };
      pad.receiver = receiver;
    } else {
      const pv = K11.computeShotAim(s.ball.pos, aim, this.goalPlane(me.team), T.kicking);
      const speed = lerp(T.shot.minSpeed, T.shot.maxSpeed, q);
      pad.locked = { kind, dir: pv.dir, power: q, receiver: null, charge: q, speed, target: pv.hit, id: pad.lastCmdId, at: s.simTime, aim, fallback: false, quick: false };
      pad.receiver = null;
    }
    pad.phase = this.tapWaits(action) ? 'shotTapWait' : 'kickPrep';
    pad.since = s.simTime;
    this.emit('padRelease', me.id, `${action} ${q.toFixed(2)}`);
    return true;
  }

  /** Contact: one impulse. A pass may re-aim only slightly toward the same receiver; a shot gets one execution error. */
  private padContactV11(me: MatchPlayer, L: PadLock): void {
    const s = this.s;
    const pad = s.pad;
    const T = this.tuning;
    let dir: Vec2 = L.dir;
    let receiver: MatchPlayerId | null = null;
    if (L.kind === 'pass') {
      const r = L.receiver ? s.players[L.receiver] : null;
      if (r && r.team === me.team && !r.isKeeper && L.target) {
        const fresh = K11.solvePassDelivery(s.ball.pos, r.pos, r.vel, L.charge, me.attrs.passing, T.ball.friction, this.passBounds, T.kicking, L.dir);
        dir = K11.boundedContactDir(L.dir, L.target, s.ball.pos, fresh.target, T.kicking);
        receiver = r.id;
      }
      const dist = L.target ? Math.hypot(L.target.x - s.ball.pos.x, L.target.y - s.ball.pos.y) : T.kicking.directionalMin;
      const target = vec(s.ball.pos.x + dir.x * dist, s.ball.pos.y + dir.y * dist);
      this.kickBall(me, scale(dir, L.speed), 'pass', target, receiver);
      this.afterPass(me, target);
      this.emit('pass', me.id, receiver ?? '');
    } else {
      const misalign = (1 - dot2(pad.facing, L.dir)) / 2;
      const spread = K11.shotErrorSpread({ pressure: this.pressureFor(me), misalign, charge: L.charge, finishing: me.attrs.finishing }, T.kicking);
      dir = rotate(L.dir, K11.shotError(spread, this.rng(), this.rng()));
      this.kickBall(me, scale(dir, L.speed), 'shot', null, null);
      s.stats.shots[me.team] += 1;
      this.emit('shot', me.id, `${L.quick ? 'quick ' : ''}${L.speed.toFixed(1)}`);
    }
    if (this.kickLog.length >= 64) this.kickLog.shift();
    this.kickLog.push({
      id: L.id,
      kind: L.kind,
      by: me.id,
      receiver,
      charge: L.charge,
      speed: L.speed,
      aimAngle: Math.atan2(L.aim.y, L.aim.x),
      intendedAngle: Math.atan2(L.dir.y, L.dir.x),
      actualAngle: Math.atan2(dir.y, dir.x),
      releaseAt: L.at,
      contactAt: s.simTime,
      fallback: L.fallback,
    });
    pad.phase = 'kickRecovery';
    pad.since = s.simTime;
    pad.locked = null;
    pad.receiver = null;
  }

  /** Same execution physics as the user: assisted aim, one bounded error, speed from power. AI chooses only the intent. */
  private aiShotV11(p: MatchPlayer, target: Vec2, power: number): void {
    const s = this.s;
    const T = this.tuning;
    const pv = K11.computeShotAim(s.ball.pos, normalize(sub(target, s.ball.pos)), this.goalPlane(p.team), T.kicking);
    const vl = length(p.vel);
    const misalign = vl > 0.5 ? (1 - (p.vel.x * pv.dir.x + p.vel.y * pv.dir.y) / vl) / 2 : 0;
    const q = clamp(Number.isFinite(power) ? power : 0, 0, 1);
    const spread = K11.shotErrorSpread({ pressure: this.pressureFor(p), misalign, charge: q, finishing: p.attrs.finishing }, T.kicking);
    const dir = rotate(pv.dir, K11.shotError(spread, this.rng(), this.rng()));
    const speed = lerp(T.shot.minSpeed, T.shot.maxSpeed, q);
    this.kickBall(p, scale(dir, speed), 'shot', null, null);
    s.stats.shots[p.team] += 1;
    this.emit('shot', p.id, speed.toFixed(1));
  }

  private facingOf(p: MatchPlayer): Vec2 {
    const s = this.s;
    if (p.team === 'home' && p.id === s.controlledId) return s.pad.facing;
    const vl = length(p.vel);
    if (vl > 0.5) return vec(p.vel.x / vl, p.vel.y / vl);
    const d = sub(s.ball.pos, p.pos);
    return length(d) > 1e-6 ? normalize(d) : vec(p.team === 'home' ? 1 : -1, 0);
  }

  /** Friendly receiving contact: secure control, a heavy touch that runs loose ahead, or a deflection. */
  private receiveV11(p: MatchPlayer): void {
    const s = this.s;
    const T = this.tuning;
    const K = T.kicking;
    const ball = s.ball;
    const r = K11.resolveReceivingContact(ball.vel, p.vel, this.facingOf(p), p.attrs.control, this.pressureFor(p), K);
    this.lastTouch = { id: p.id, outcome: r.outcome, quality: r.quality, relativeSpeed: r.relativeSpeed };
    if (r.outcome === 'secure') {
      // Cushioning touch: the part of the run that was carrying the receiver into the ball is checked.
      const bl = length(ball.vel);
      if (bl > 1e-6) {
        const into = -(p.vel.x * ball.vel.x + p.vel.y * ball.vel.y) / bl;
        if (into > 0) {
          const k = into * K.touchCushion;
          setXY(p.vel, p.vel.x + (ball.vel.x / bl) * k, p.vel.y + (ball.vel.y / bl) * k);
        }
      }
      return this.take(p, 'received', '');
    }
    if (this.touchBall(p)) return;
    if (r.outcome === 'heavy') {
      const bl = length(ball.vel);
      const ux = bl > 1e-6 ? ball.vel.x / bl : 0;
      const uy = bl > 1e-6 ? ball.vel.y / bl : 0;
      const extra = (K.heavyTouchSpeed * (K.secureQuality - r.quality)) / (K.secureQuality - K.deflectQuality);
      setXY(ball.vel, p.vel.x + ux * extra, p.vel.y + uy * extra);
      ball.ignore.push({ id: p.id, until: s.simTime + K.heavyTouchIgnoreSeconds });
      ball.lastTouch = p.team;
      ball.kick = { by: p.id, team: p.team, kind: 'touch', at: s.simTime, target: null, receiver: p.id };
      this.emit('deflected', p.id, 'heavy touch');
      return;
    }
    setXY(ball.vel, ball.vel.x * T.receive.hotTouchFactor, ball.vel.y * T.receive.hotTouchFactor);
    ball.ignore.push({ id: p.id, until: s.simTime + T.intercept.ignoreSeconds });
    ball.lastTouch = p.team;
    this.emit('deflected', p.id, 'too fast to control');
  }

  /** Pre-release feedback for the renderer: intended (assisted) direction, receiver, firmness, goal-plane hit. */
  aimPreview(): AimPreview | null {
    const s = this.s;
    const pad = s.pad;
    if (this.kickingMode !== 'v11' || !pad.actor) return null;
    const me = s.players[pad.actor];
    if (pad.phase === 'chargingPass') {
      const q = this.chargeOf('pass');
      const origin = this.contactOrigin(me);
      return { kind: 'pass', charge: q, receiver: pad.receiver, origin, plan: this.passPlan(me, pad.receiver, q, this.aimOf('pass', me.team), origin) };
    }
    if (pad.phase === 'chargingShoot') {
      const q = this.chargeOf('shot');
      const shot = K11.computeShotAim(s.ball.pos, this.aimOf('shot', me.team), this.goalPlane(me.team), this.tuning.kicking);
      return { kind: 'shot', charge: q, origin: copy(s.ball.pos), speed: lerp(this.tuning.shot.minSpeed, this.tuning.shot.maxSpeed, q), shot };
    }
    return null;
  }

  /** Pressure as it affects this player's execution: composure scales it (0.8 -> 1.2x, 1.2 -> 0.8x), still 0–1. */
  private pressureFor(p: MatchPlayer): number {
    return clamp(this.pressureOn(p) * (2 - p.attrs.composure), 0, 1);
  }

  private pressureOn(p: MatchPlayer): number {
    let d = Infinity;
    for (const id of TEAM_PLAYER_IDS[otherTeam(p.team)]) d = Math.min(d, distance(this.s.players[id].pos, p.pos));
    return clamp(1 - d / this.tuning.pad.pressureRadius, 0, 1);
  }

  /** Receiver by intended direction first, then distance; a highlighted receiver is kept unless clearly beaten. */
  private pickReceiver(me: MatchPlayer, current: MatchPlayerId | null): MatchPlayerId | null {
    if (this.kickingMode === 'v11') return this.pickReceiverV11(me, current);
    const s = this.s;
    const T = this.tuning.pad;
    const aim = length(s.pad.stick) > 0 ? normalize(s.pad.stick) : s.pad.facing;
    const scan = this.passScan;
    const score = (id: MatchPlayerId, record: boolean): number | null => {
      const p = s.players[id];
      if (id === me.id || p.team !== me.team || p.isKeeper) return null;
      const dx = p.pos.x - s.ball.pos.x;
      const dy = p.pos.y - s.ball.pos.y;
      const dist = Math.hypot(dx, dy);
      const ang = dist > 0 ? Math.acos(clamp((dx * aim.x + dy * aim.y) / dist, -1, 1)) : 0;
      // Yards from the stick's line plus distance from the passer.
      const perp = dist * Math.sin(ang);
      const inCone = dist >= T.receiverMinRange && dist <= T.receiverMaxRange && ang <= T.receiverCone;
      const v = perp / T.receiverLineYards + (0.35 * dist) / T.receiverMaxRange;
      if (record && scan.count < scan.entries.length) {
        const e = scan.entries[scan.count++]!;
        e.id = id;
        e.angle = ang;
        e.perp = perp;
        e.dist = dist;
        e.score = v;
        e.inCone = inCone;
      }
      return inCone ? v : null;
    };
    scan.aimX = aim.x;
    scan.aimY = aim.y;
    scan.count = 0;
    let best: MatchPlayerId | null = null;
    let bestScore = Infinity;
    for (const id of TEAM_PLAYER_IDS[me.team]) {
      const v = score(id, true);
      if (v !== null && v < bestScore) {
        best = id;
        bestScore = v;
      }
    }
    if (current) {
      const c = score(current, false);
      if (c !== null && c <= bestScore + T.receiverStickiness) best = current;
    }
    scan.chosen = best;
    return best;
  }

  /** Stick-driven velocity for the controlled player: pace caps speed, acceleration and agility shape how it is reached. */
  /**
   * Jockey: hold a point goal-side of the opponent carrier (mirroring their run a beat ahead), shaded by the stick,
   * never closer than the gap, at no more than the carrier's speed. Null when no opponent carrier is in range.
   */
  private jockeyVelocity(p: MatchPlayer): PadVelocity | null {
    const s = this.s;
    const pad = s.pad;
    const T = this.tuning;
    const J = T.pad.jockey;
    const owner = s.ball.owner ? s.players[s.ball.owner] : null;
    if (!owner || owner.team === p.team || distance(owner.pos, p.pos) > J.radius) {
      pad.jockeying = false;
      return null;
    }
    pad.jockeying = true;
    const P = T.pitch;
    const goalX = p.team === 'home' ? 0 : P.length;
    const goalY = p.team === 'home' ? P.goalCenterY : P.width - P.goalCenterY;
    const cx = owner.pos.x + owner.vel.x * J.lookahead;
    const cy = owner.pos.y + owner.vel.y * J.lookahead;
    let gx = goalX - cx;
    let gy = goalY - cy;
    const gl = Math.hypot(gx, gy) || 1;
    gx /= gl;
    gy /= gl;
    // Stick shades the line sideways only (perpendicular to carrier→goal), so pushing at the carrier can't overcommit.
    const side = pad.stick.x * -gy + pad.stick.y * gx;
    const tx = cx + gx * J.gap + -gy * side * J.stickShade;
    const ty = cy + gy * J.gap + gx * side * J.stickShade;
    let dx = (tx - p.pos.x) * J.gain;
    let dy = (ty - p.pos.y) * J.gain;
    const cap = Math.min(T.movement.chaseSpeed * p.attrs.pace, Math.max(J.minSpeed, length(owner.vel)));
    const want = Math.hypot(dx, dy);
    if (want > cap) {
      dx *= cap / want;
      dy *= cap / want;
    }
    return this.padResult(dx, dy, T.movement.sprintAccel * p.attrs.accel * p.attrs.agility, cap);
  }

  /** Fills the single reused movement result (callers read it before the next call). */
  private padResult(dx: number, dy: number, accel: number, cap?: number): PadVelocity {
    const r = this.padVel;
    r.desired.x = dx;
    r.desired.y = dy;
    r.accel = accel;
    r.cap = cap;
    return r;
  }

  private padVelocity(p: MatchPlayer): PadVelocity {
    const s = this.s;
    const T = this.tuning;
    const pad = s.pad;
    const A = p.attrs;
    const S = T.pad.slide;
    const mine = pad.actor === p.id;
    if (mine && pad.phase === 'slideActive' && pad.slideDir) {
      const k = Math.min(S.speed, T.movement.chaseSpeed) * A.pace;
      return this.padResult(pad.slideDir.x * k, pad.slideDir.y * k, 60);
    }
    if (mine && pad.phase === 'slideStart' && pad.slideDir) {
      const k = Math.max(length(p.vel), T.movement.chaseSpeed * 0.6);
      return this.padResult(pad.slideDir.x * k, pad.slideDir.y * k, 30);
    }
    if (mine && pad.phase === 'slideRecovery') return this.padResult(0, 0, 25);
    const ST = T.pad.standing;
    if (mine && (pad.phase === 'tackleStart' || pad.phase === 'tackleActive') && pad.slideDir) {
      // On the feet: a short committed step into the ball, keeping (never exceeding) running momentum.
      const k = Math.min(T.movement.chaseSpeed * A.pace, Math.max(ST.lungeSpeed * A.pace, length(p.vel)));
      return this.padResult(pad.slideDir.x * k, pad.slideDir.y * k, 40);
    }
    if (mine && pad.phase === 'tackleRecovery') {
      const k = T.movement.chaseSpeed * ST.recoverySpeedFactor * A.pace;
      return this.padResult(pad.stick.x * k, pad.stick.y * k, 20);
    }
    const carrying = s.ball.owner === p.id;
    let top = (carrying ? T.carrier.speed * (0.85 + 0.15 * A.dribbling) : T.movement.chaseSpeed) * A.pace;
    if (p.id === s.controlledId && pad.phase !== 'jockey') pad.jockeying = false;
    if (mine && pad.phase === 'jockey') {
      const j = this.jockeyVelocity(p);
      if (j) return j;
      top *= T.pad.jockeySpeedFactor;
    }
    const desired = this.padResult(pad.stick.x * top, pad.stick.y * top, 0).desired;
    if (carrying) {
      if (length(pad.stick) > 0.05) {
        const sl = length(pad.stick);
        s.dribbleDir.x = pad.stick.x / sl;
        s.dribbleDir.y = pad.stick.y / sl;
      }
      const P = T.pitch;
      if (desired.x > 0) desired.x *= clamp((P.length - T.dribble.stopShort - p.pos.x) / T.dribble.slowZone, 0, 1);
      if (desired.x < 0) desired.x *= clamp((p.pos.x - 1.5) / 3, 0, 1);
      if (desired.y > 0) desired.y *= clamp((P.width - 1.5 - p.pos.y) / 3, 0, 1);
      if (desired.y < 0) desired.y *= clamp((p.pos.y - 1.5) / 3, 0, 1);
    }
    const base = (carrying ? T.carrier.accel : T.movement.sprintAccel) * A.accel;
    const v = length(p.vel);
    const want = length(desired);
    const L = T.pad.locomotion;
    // pad.actor is only set while a button is held; locomotion applies to the controlled player always.
    const user = p.id === s.controlledId;
    const m = length(pad.stick);
    // 0 = close control, 1 = running; blended between the two stick bands.
    const band = clamp((m - L.closeControlMax) / (L.runMin - L.closeControlMax), 0, 1);
    let accel = base;
    if (v > 0.5 && want > 0.1) {
      const cos = dot2(p.vel, desired) / (v * want);
      // Momentum: a sharp reversal at running pace brakes (agility shortens it) before accelerating the new way.
      if (user && cos < L.brakeCos && v > top * L.brakeMinSpeedFrac * Math.max(band, 0.01)) pad.braking = true;
      if (pad.braking && user && v > top * L.brakeDoneFrac && cos < 0) return this.padResult(0, 0, L.brakeAccel * A.agility * A.accel);
      pad.braking = false;
      // Nearly stopped (e.g. after a brake): turning is free, momentum no longer applies.
      const turn = v < top * L.brakeDoneFrac * 1.5 ? 0 : (1 - cos) / 2;
      const factor = lerp(L.closeTurnFactor, L.runTurnFactor, band);
      accel = base * Math.max(0.15, 1 - T.pad.agilityTurnPenalty * factor * turn * (2 - A.agility));
    } else if (user) pad.braking = false;
    this.padVel.accel = accel;
    return this.padVel;
  }

  /**
   * Slide and standing-tackle contacts along this tick's swept paths, before goals and ordinary interceptions.
   * Returns the ball's new sweep origin after a deflection, 'stopped' after a foul, else null.
   */
  private resolvePadContacts(me: MatchPlayer, mePrev: Vec2, ballPrev: Vec2): Vec2 | 'stopped' | null {
    const s = this.s;
    const pad = s.pad;
    const T = this.tuning.pad;
    const S = T.slide;
    const ball = s.ball;
    if (pad.actor !== me.id) return null;
    if (pad.phase === 'slideActive' && !pad.bodyResolved && pad.slideDir) {
      type Hit = { at: number; q: MatchPlayer | null };
      const hits: Hit[] = [];
      const owner = ball.owner ? s.players[ball.owner] : null;
      const rel0 = sub(ballPrev, mePrev);
      const rel1 = sub(ball.pos, me.pos);
      const origin = vec(0, 0);
      if (pad.ballTouchedAt === null && owner?.team !== me.team && distanceToSegment(origin, rel0, rel1) <= S.ballReach) {
        const t = clamp(along(rel0, rel1, origin), 0, 1);
        const at = vec(ballPrev.x + (ball.pos.x - ballPrev.x) * t, ballPrev.y + (ball.pos.y - ballPrev.y) * t);
        hits.push({ at: along(mePrev, me.pos, at), q: null });
      }
      for (const id of TEAM_PLAYER_IDS[otherTeam(me.team)]) {
        const q = s.players[id];
        if (distanceToSegment(q.pos, mePrev, me.pos) <= S.bodyReach) hits.push({ at: along(mePrev, me.pos, q.pos), q });
      }
      hits.sort((a, b) => a.at - b.at);
      for (const hit of hits) {
        if (!hit.q) {
          pad.ballTouchedAt = s.simTime;
          // The carrier's ball side when the slide reached the ball: their front for the referee's "from behind".
          if (owner) {
            this.slideFrontOf = owner.id;
            setXY(this.slideFront, ball.pos.x - owner.pos.x, ball.pos.y - owner.pos.y);
          }
          const carried = owner ? copy(owner.vel) : copy(ball.vel);
          if (owner) {
            s.tackleBan[owner.id] = s.simTime + this.tuning.tackle.loserBanSeconds;
            s.beatenUntil[owner.id] = s.simTime + this.tuning.tackle.beatenSeconds;
          }
          ball.owner = null;
          setXY(ball.vel, pad.slideDir.x * S.pokeSpeed + carried.x * 0.3, pad.slideDir.y * S.pokeSpeed + carried.y * 0.3);
          ball.kick = { by: me.id, team: me.team, kind: 'touch', at: s.simTime, target: null, receiver: null };
          this.touchBall(me);
          ball.ignore.push({ id: me.id, until: s.simTime + S.sliderIgnoreSeconds });
          this.emit('slide', me.id, owner ? `ball poked from ${owner.id}` : 'ball touched');
          continue;
        }
        pad.bodyResolved = true;
        const clean = pad.ballTouchedAt !== null && s.simTime - pad.ballTouchedAt <= S.cleanWindow;
        const call = this.referee.assessSlide(me, hit.q, clean, ball.pos, clean && this.slideFrontOf === hit.q.id ? this.slideFront : null);
        if (!call) {
          if (clean) s.beatenUntil[hit.q.id] = s.simTime + this.tuning.tackle.beatenSeconds;
          this.emit('slide', me.id, clean ? `clean contact ${hit.q.id}` : `contact ${hit.q.id}, play on`);
          break;
        }
        this.emit('foul', me.id, `slide on ${hit.q.id}`);
        this.stop('foul', null, `foul by ${me.id} on ${hit.q.id}${call.kind === 'penalty' ? ': penalty' : ': free kick'}`, call.team, call.spot, call.kind, call.victim);
        return 'stopped';
      }
      return null;
    }
    if (pad.phase === 'tackleActive' && !pad.bodyResolved) return this.resolveStanding(me);
    return null;
  }

  /**
   * One standing-tackle resolution per attempt, when the carrier's ball comes within reach of the lead foot.
   * Won: the ball pops loose (never straight into possession). Lost: the carrier keeps it, and close body
   * contact can be a foul, far likelier from behind or at speed.
   */
  private resolveStanding(me: MatchPlayer): 'stopped' | null {
    const s = this.s;
    const pad = s.pad;
    const ST = this.tuning.pad.standing;
    const ball = s.ball;
    const owner = ball.owner ? s.players[ball.owner] : null;
    const dir = pad.slideDir;
    // Same exclusions as contact tackles: a keeper's held catch and a new carrier's protected first touch.
    if (!owner || owner.team === me.team || owner.isKeeper || s.simTime < s.protectUntil || !dir) return null;
    const reach = Math.hypot(ball.pos.x - (me.pos.x + dir.x * ST.footAhead), ball.pos.y - (me.pos.y + dir.y * ST.footAhead));
    if (reach > ST.reach) return null;
    pad.bodyResolved = true;
    const bx = ball.pos.x - owner.pos.x;
    const by = ball.pos.y - owner.pos.y;
    const bl = Math.hypot(bx, by) || 1;
    const rx = owner.pos.x - me.pos.x;
    const ry = owner.pos.y - me.pos.y;
    const rl = Math.hypot(rx, ry) || 1;
    // +1: the tackler meets the carrier on the ball side; -1: through the carrier from behind.
    const front = -(bx * rx + by * ry) / (bl * rl);
    const behind = -front > ST.behindCos;
    const loose = clamp((bl - ST.touchYards) / ST.looseYards, 0, 1);
    // Execution only: reach was checked geometrically above and no attribute changes it.
    const edge = (me.attrs.defending + me.attrs.agility) / 2 - (owner.attrs.strength + owner.attrs.dribbling) / 2;
    const banned = (s.tackleBan[me.id] ?? 0) > s.simTime;
    const p = banned
      ? 0
      : clamp(ST.baseWin + ST.reachWeight * (1 - reach / ST.reach) + ST.frontWeight * front + ST.looseWeight * loose + ST.attrWeight * edge - (behind ? ST.behindPenalty : 0), ST.minWin, ST.maxWin);
    if (this.rng() < p) {
      s.tackleBan[owner.id] = s.simTime + this.tuning.tackle.loserBanSeconds;
      s.beatenUntil[owner.id] = s.simTime + this.tuning.tackle.beatenSeconds;
      const carried = copy(owner.vel);
      ball.owner = null;
      setXY(ball.vel, dir.x * ST.pokeSpeed + carried.x * ST.carriedShare, dir.y * ST.pokeSpeed + carried.y * ST.carriedShare);
      ball.kick = { by: me.id, team: me.team, kind: 'touch', at: s.simTime, target: null, receiver: null };
      this.touchBall(me);
      ball.ignore.push({ id: me.id, until: s.simTime + ST.tacklerIgnoreSeconds });
      this.emit('standing', me.id, `won ball from ${owner.id}`);
      return null;
    }
    if (distance(me.pos, owner.pos) <= ST.bodyReach) {
      const foul = clamp(ST.foulBase + (behind ? ST.foulBehind : 0) + ST.foulPerSpeed * Math.max(0, length(me.vel) - ST.foulSafeSpeed), 0, 1);
      if (this.rng() < foul) {
        const call = this.referee.callFoul(me, owner);
        this.emit('foul', me.id, `standing tackle on ${owner.id}`);
        this.stop('foul', null, `foul by ${me.id} on ${owner.id}${call.kind === 'penalty' ? ': penalty' : ': free kick'}`, call.team, call.spot, call.kind, call.victim);
        return 'stopped';
      }
    }
    this.emit('standing', me.id, `missed ${owner.id}`);
    return null;
  }

  /** A SHOOT tap (released before `tapSeconds`) waits briefly for a second press; held shots never wait. */
  private tapWaits(action: 'pass' | 'shoot'): boolean {
    return action === 'shoot' && this.s.simTime - this.s.pad.chargeStart < this.tuning.pad.quickShot.tapSeconds - 1e-9;
  }

  /** Second SHOOT press inside the tap gap: a fixed-charge shot with the same aim assist and execution error, released sooner. */
  private quickShot(): boolean {
    const s = this.s;
    const pad = s.pad;
    const T = this.tuning;
    const Q = T.pad.quickShot;
    if (!this.padKickValid() || pad.locked?.kind !== 'shot') {
      this.padReset('possession lost');
      return this.reject('padPress', 'quick shot unavailable');
    }
    const me = s.players[pad.actor!];
    this.sampleAim();
    const aim = copy(this.aimOf('shot', me.team));
    let dir: Vec2;
    let speed: number;
    let power: number;
    let target: Vec2 | null = null;
    if (this.kickingMode === 'v11') {
      const pv = K11.computeShotAim(s.ball.pos, aim, this.goalPlane(me.team), T.kicking);
      dir = pv.dir;
      target = pv.hit;
      power = Q.charge;
      speed = lerp(T.shot.minSpeed, T.shot.maxSpeed, Q.charge);
    } else {
      power = lerp(T.pad.shotPower.min, T.pad.shotPower.max, Q.charge);
      dir = length(pad.stick) > 0 ? normalize(pad.stick) : normalize(sub(this.attackingGoal('home'), s.ball.pos));
      speed = kickSpeed(power, T);
    }
    pad.locked = { kind: 'shot', dir, power, receiver: null, charge: Q.charge, speed, target, id: pad.lastCmdId, at: s.simTime, aim, fallback: false, quick: true };
    pad.phase = 'kickPrep';
    pad.since = s.simTime - (T.pad.prepSeconds - Q.prepSeconds);
    this.emit('padPress', me.id, 'shoot quick');
    return true;
  }

  // ---- simulation -----------------------------------------------------------------------------

  private tick(h: number): void {
    const T = this.tuning;
    const s = this.s;
    s.simTime += h;
    s.phaseTime += h;
    s.control = Math.min(T.control.max, s.control + T.control.regenPerSecond * h);
    const ig = s.ball.ignore;
    let keep = 0;
    for (let i = 0; i < ig.length; i++) if (ig[i]!.until > s.simTime) ig[keep++] = ig[i]!;
    ig.length = keep;

    this.expireCoachIntent();
    this.establishPossession();
    this.releaseMissedReceiver();
    this.updatePressRead(h);
    planTeams(this.ctx());
    this.tactics.plan(s);
    this.updateUserControl();
    this.tickPad(h);
    this.aiCarrier();
    this.handOffPass();
    const me = s.players[s.controlledId];
    const mePrev = this.mePrev;
    mePrev.x = me.pos.x;
    mePrev.y = me.pos.y;
    this.setPieceAct();
    for (const id of MATCH_PLAYER_IDS) {
      const p = s.players[id];
      if (this.heldForSetPiece(p)) zero(p.vel);
      else this.movePlayer(p, h);
    }
    const waiting = s.setPiece;
    if (waiting && s.ball.owner === waiting.taker) this.referee.holdOff(waiting.kind, s.players[waiting.taker].team, s.ball.pos, s.players);
    let prev: Vec2 = this.ballPrev;
    this.ballPrev.x = s.ball.pos.x;
    this.ballPrev.y = s.ball.pos.y;
    this.moveBall(h);
    {
      const r = this.resolvePadContacts(me, mePrev, prev);
      if (r === 'stopped') return;
      if (r) prev = r;
    }
    this.resolveContacts(prev, h);
  }

  /** A possession spell is established once a team has held the ball for possessionEstablishSeconds. */
  private establishPossession(): void {
    const T = this.tuning;
    const s = this.s;
    const o = s.ball.owner;
    if (!o) return;
    const team = s.players[o].team;
    if (s.establishedTeam === team || s.simTime - s.ownedSince < T.possessionEstablishSeconds - 1e-9) return;
    s.establishedTeam = team;
    s.possessionSeq += 1;
    this.emit('possession', o, `established ${team} #${s.possessionSeq}`);
  }

  /**
   * Once a pass rolls clearly past its meeting point the named receiver has missed it: the ball
   * becomes an ordinary loose ball so the normal chaser logic (both teams) goes after it.
   */
  private releaseMissedReceiver(): void {
    const s = this.s;
    const k = s.ball.kick;
    if (s.ball.owner || !k || k.kind !== 'pass' || !k.receiver || !k.target) return;
    const b = s.ball;
    const dx = b.pos.x - k.target.x;
    const dy = b.pos.y - k.target.y;
    const past = dx * b.vel.x + dy * b.vel.y > 0 && Math.hypot(dx, dy) > this.tuning.receive.radius * 2;
    const stopped = Math.hypot(b.vel.x, b.vel.y) < 0.05;
    if (!past && !stopped) return;
    b.kick = { ...k, receiver: null };
    this.emit('rejected', k.receiver, 'receive: missed');
  }

  private ctx(): AiContext {
    const c = this.aiCtx as { s: MatchState; T: MatchTuning; rng: () => number };
    c.s = this.s;
    c.rng = this.rng;
    return this.aiCtx;
  }

  /** Opponent carriers and both keepers decide on a bounded cadence after a reaction delay. */
  private aiCarrier(): void {
    const T = this.tuning;
    const s = this.s;
    const id = s.ball.owner;
    if (!id) return;
    const p = s.players[id];
    if (p.team === 'home' && !p.isKeeper) return;
    if (s.setPiece?.taker === id) return;
    if (this.tactics.ownsCarrier(s, p)) return this.tacticalCarrier(p);
    if (p.isKeeper) {
      p.intent = 'distribute';
      const held = s.simTime - s.ownedSince;
      if (held < T.keeper.holdSeconds || (held < T.keeper.maxHoldSeconds && s.simTime < s.nextDecisionAt)) return;
    } else {
      p.intent = 'carry';
      if (s.simTime < s.nextDecisionAt) return;
    }
    s.nextDecisionAt = s.simTime + T.ai.decisionSeconds;
    const d = decideCarrier(this.ctx(), p);
    if (d.type === 'carry') {
      p.target.x = d.target.x;
      p.target.y = d.target.y;
      return;
    }
    if (d.type === 'shoot' && this.kickingMode === 'v11') return this.aiShotV11(p, d.target, d.power);
    const noise = (k: number): number => (this.rng() * 2 - 1) * k;
    const raw = sub(d.target, s.ball.pos);
    const dir = rotate(normalize(raw), noise(T.ai.aimNoise));
    if (d.type === 'shoot') {
      const speed = kickSpeed(powerForSpeed(lerp(T.shot.minSpeed, T.shot.maxSpeed, clamp(d.power, 0, 1)), T) + noise(T.ai.powerNoise), T);
      this.kickBall(p, scale(dir, speed), 'shot', null, null);
      s.stats.shots[p.team] += 1;
      this.emit('shot', p.id, speed.toFixed(1));
      return;
    }
    const dist = clamp(length(raw), T.pass.minDistance, T.pass.maxDistance);
    const speed = kickSpeed(powerForSpeed(passSpeedFor(dist, T), T) * (1 + noise(T.ai.powerNoise)), T);
    const target = add(s.ball.pos, scale(dir, dist));
    this.kickBall(p, scale(dir, speed), p.isKeeper && d.why === 'long' ? 'clearance' : 'pass', target, d.receiver === p.id ? null : d.receiver);
    this.afterPass(p, target);
    this.emit(p.isKeeper ? 'distributed' : 'pass', p.id, `${d.receiver} ${d.why}`);
  }

  /** v0.5 carrier: carry toward the engine's target, or execute its PASS/SHOOT through the same AI kick path. */
  private tacticalCarrier(p: MatchPlayer): void {
    const T = this.tuning;
    const s = this.s;
    p.intent = 'carry';
    const a = this.tactics.takeAction(s, p.id);
    if (!a) {
      this.tactics.heldTarget(s, p, p.target);
      return;
    }
    s.nextDecisionAt = s.simTime + T.ai.decisionSeconds;
    const aim = this.tactics.toWorld(p.team, a.aim.x, a.aim.y, vec(0, 0));
    if (a.type === 'SHOOT' && this.kickingMode === 'v11') return this.aiShotV11(p, aim, a.power);
    const noise = (k: number): number => (this.rng() * 2 - 1) * k;
    const raw = sub(aim, s.ball.pos);
    const dir = rotate(normalize(raw), noise(T.ai.aimNoise));
    if (a.type === 'SHOOT') {
      const speed = kickSpeed(powerForSpeed(lerp(T.shot.minSpeed, T.shot.maxSpeed, clamp(a.power, 0, 1)), T) + noise(T.ai.powerNoise), T);
      this.kickBall(p, scale(dir, speed), 'shot', null, null);
      s.stats.shots[p.team] += 1;
      this.emit('shot', p.id, `${speed.toFixed(1)} v05`);
      return;
    }
    const receiver = (a.targetId ?? null) as MatchPlayerId | null;
    const dist = clamp(length(raw), T.pass.minDistance, T.pass.maxDistance);
    const speed = kickSpeed(powerForSpeed(passSpeedFor(dist, T), T) * (1 + noise(T.ai.powerNoise)), T);
    const target = add(s.ball.pos, scale(dir, dist));
    this.kickBall(p, scale(dir, speed), 'pass', target, receiver);
    this.afterPass(p, target);
    this.emit('pass', p.id, `${receiver} v05`);
  }

  /** Give-and-go: the passer moves on into useful space instead of stopping or sprinting blindly. */
  private afterPass(passer: MatchPlayer, target: Vec2): void {
    const T = this.tuning;
    const s = this.s;
    s.stats.passes[passer.team] += 1;
    if (passer.isKeeper) return;
    const G = T.giveAndGo;
    const team = passer.team;
    const tT = toTeam(team, target, T);
    const pT = toTeam(team, passer.pos, T);
    const side = tT.y >= pT.y ? -1 : 1;
    const ahead = vec(clamp(Math.max(pT.x, tT.x) + G.ahead * 0.5, 2, T.shape.maxAttackX), clamp(tT.y + side * G.lateral, 3, T.pitch.width - 3));
    const opp = TEAM_PLAYER_IDS[otherTeam(team)].map((id) => toTeam(team, s.players[id].pos, T));
    const blocked = opp.some((o) => distance(o, ahead) < G.blockedRadius);
    const spot = blocked ? vec(clamp(tT.x - 2, 2, T.shape.maxAttackX), clamp(pT.y, 3, T.pitch.width - 3)) : ahead;
    passer.intent = 'giveAndGo';
    passer.intentUntil = s.simTime + G.seconds;
    const w = toWorld(team, spot, T);
    passer.target.x = w.x;
    passer.target.y = w.y;
    passer.speed = T.movement.runSpeed;
  }

  /** Pressers react to the carrier's cuts after a short lag instead of mirroring them instantly. */
  private updatePressRead(h: number): void {
    const s = this.s;
    const b = s.ball;
    const owner = b.owner ? s.players[b.owner] : null;
    const focus = this.focusScratch;
    focus.x = owner ? owner.pos.x : b.pos.x + b.vel.x * 0.35;
    focus.y = owner ? owner.pos.y : b.pos.y + b.vel.y * 0.35;
    const r = s.pressRead;
    // First tick, or the ball was teleported (restart, Lab staging): no lag to carry over.
    if (!finiteVec(r) || distance(r, focus) > 12) {
      r.x = focus.x;
      r.y = focus.y;
      return;
    }
    const k = 1 - Math.exp(-h / Math.max(1e-3, this.tuning.defense.readSeconds));
    r.x = r.x + (focus.x - r.x) * k;
    r.y = r.y + (focus.y - r.y) * k;
  }

  private movePlayer(p: MatchPlayer, h: number): void {
    const T = this.tuning;
    const s = this.s;
    const M = T.movement;
    let desired: MutableVec2 = this.desired;
    let accel = M.accel;
    if (p.id === s.controlledId && p.team === 'home' && !p.isKeeper && !this.assistingReceiver(p)) {
      if (s.ball.owner === p.id) p.intent = 'carry';
      const v = this.padVelocity(p);
      approachInPlace(p.vel, v.desired.x, v.desired.y, v.accel * h);
      // Jockey caps the actual speed, so entering it at a sprint can't carry the defender through the gap.
      if (v.cap !== undefined) {
        const sp = Math.hypot(p.vel.x, p.vel.y);
        if (sp > v.cap) {
          p.vel.x *= v.cap / sp;
          p.vel.y *= v.cap / sp;
        }
      }
      p.pos.x = clamp(p.pos.x + p.vel.x * h, 0.3, T.pitch.length - 0.3);
      p.pos.y = clamp(p.pos.y + p.vel.y * h, 0.5, T.pitch.width - 0.5);
      return;
    }
    if (s.ball.owner === p.id) {
      if (p.isKeeper) {
        desired.x = 0;
        desired.y = 0;
      }
      else if (p.team === 'home') {
        p.intent = 'carry';
        desired = this.userCarrierVelocity(p);
        accel = T.carrier.accel;
      } else {
        // AI carriers use the same bounded Pace/Dribbling/Agility multipliers as the user's carrier (1 = unchanged).
        seekInto(desired, p.pos, p.target, M.carrySpeed * (0.85 + 0.15 * p.attrs.dribbling) * p.attrs.pace, 0.6);
        accel = T.dribble.accel * p.attrs.agility;
      }
    } else if (p.isKeeper) {
      const k = this.keeperTarget(p);
      seekInto(desired, p.pos, k.target, k.speed, 0.4);
      accel = T.keeper.accel;
    } else {
      // Awareness only speeds AI repositioning to its shape target; chases, receptions and user input are untouched.
      const shape = p.id !== s.controlledId && p.intent !== 'chase' && p.intent !== 'receive' && p.intent !== 'press';
      const run = p.speed * p.attrs.pace;
      seekInto(desired, p.pos, p.target, shape ? run * p.attrs.awareness : run, p.intent === 'chase' || p.intent === 'receive' ? 0.4 : 1.5);
      if (p.intent === 'chase' || p.intent === 'press' || p.intent === 'run' || p.intent === 'recover') accel = M.sprintAccel;
      accel *= p.attrs.agility;
    }
    approachInPlace(p.vel, desired.x, desired.y, accel * h);
    p.pos.x = clamp(p.pos.x + p.vel.x * h, 0.3, T.pitch.length - 0.3);
    p.pos.y = clamp(p.pos.y + p.vel.y * h, 0.5, T.pitch.width - 0.5);
  }

  /** Steers toward `dribbleDir` with a bounded turn rate; a sharp change slows the carrier first. */
  private userCarrierVelocity(p: MatchPlayer): MutableVec2 {
    const T = this.tuning;
    const C = T.carrier;
    const s = this.s;
    const want = normalize(s.dribbleDir);
    const top = C.speed * (want.x < -0.3 ? C.backSpeedFactor : 1);
    // Steer straight at the requested direction; movePlayer's accel cap is the only limit on cuts and reversals.
    let vx = want.x * top;
    let vy = want.y * top;
    const P = T.pitch;
    if (vx > 0) vx *= clamp((P.length - T.dribble.stopShort - p.pos.x) / T.dribble.slowZone, 0, 1);
    if (vx < 0) vx *= clamp((p.pos.x - 1.5) / 3, 0, 1);
    if (vy > 0) vy *= clamp((P.width - 1.5 - p.pos.y) / 3, 0, 1);
    if (vy < 0) vy *= clamp((p.pos.y - 1.5) / 3, 0, 1);
    return vec(vx, vy);
  }

  private keeperTarget(gk: MatchPlayer): { target: MutableVec2; speed: number } {
    const T = this.tuning;
    const s = this.s;
    const K = T.keeper;
    const P = T.pitch;
    const team = gk.team;
    const ball = s.ball;
    const home = team === 'home';
    const bT = this.kbT;
    bT.x = home ? ball.pos.x : P.length - ball.pos.x;
    bT.y = home ? ball.pos.y : P.width - ball.pos.y;
    const vT = this.kvT;
    vT.x = home ? ball.vel.x : -ball.vel.x;
    vT.y = home ? ball.vel.y : -ball.vel.y;
    const gT = this.kgT;
    gT.x = home ? gk.pos.x : P.length - gk.pos.x;
    gT.y = home ? gk.pos.y : P.width - gk.pos.y;
    const kick = ball.kick;
    // Any opponent ball on target counts, whatever it was labelled (long passes, deflections), so range never skips the dive.
    const shotIncoming =
      !ball.owner && !!kick && kick.team !== team && vT.x < -0.5 && s.simTime - kick.at >= K.reactionSeconds && (kick.kind === 'shot' || this.onTarget(bT, vT));
    gk.intent = 'keeper';
    if (shotIncoming) {
      const t = (gT.x - bT.x) / vT.x;
      const y = t > 0 ? bT.y + vT.y * t : bT.y;
      s.keeperDiving[team] = true;
      return this.keeperResult(team, gT.x, clamp(y, P.goalCenterY - P.goalHalfWidth - 1, P.goalCenterY + P.goalHalfWidth + 1), K.diveSpeed);
    }
    s.keeperDiving[team] = false;
    // A slow loose ball inside the box that the keeper reaches first is his to collect.
    if (!ball.owner && length(ball.vel) < 5 && this.inBox(team, ball.pos) && this.keeperFirst(gk)) {
      this.keeperRes.target.x = ball.pos.x;
      this.keeperRes.target.y = ball.pos.y;
      this.keeperRes.speed = K.speed;
      return this.keeperRes;
    }
    const depth = K.depth;
    const y = P.goalCenterY + (bT.y - P.goalCenterY) * K.shade;
    return this.keeperResult(team, depth, clamp(y, P.goalCenterY - P.goalHalfWidth + 0.5, P.goalCenterY + P.goalHalfWidth - 0.5), K.speed);
  }

  /** Fills the reused keeper result with a team-frame point mirrored to world yards. */
  private keeperResult(team: TeamId, x: number, y: number, speed: number): { target: MutableVec2; speed: number } {
    const P = this.tuning.pitch;
    const r = this.keeperRes;
    r.target.x = team === 'home' ? x : P.length - x;
    r.target.y = team === 'home' ? y : P.width - y;
    r.speed = speed;
    return r;
  }

  /** True if a loose ball (team coordinates, own goal line at x = 0) would roll into the goal mouth (+1 yd). */
  private onTarget(bT: Vec2, vT: Vec2): boolean {
    const P = this.tuning.pitch;
    const speed = length(vT);
    if (vT.x >= 0 || speed < 1e-6) return false;
    const t = bT.x / -vT.x;
    const y = bT.y + vT.y * t;
    return Math.abs(y - P.goalCenterY) <= P.goalHalfWidth + 1 && t * speed <= (speed * speed) / (2 * this.tuning.ball.friction);
  }

  private keeperFirst(gk: MatchPlayer): boolean {
    const b = this.s.ball.pos;
    const d = distance(gk.pos, b) / this.tuning.keeper.speed;
    for (const id of MATCH_PLAYER_IDS) {
      const p = this.s.players[id];
      if (p.isKeeper) continue;
      if (distance(p.pos, b) / this.tuning.movement.chaseSpeed < d) return false;
    }
    return true;
  }

  private inBox(team: TeamId, p: Vec2): boolean {
    const P = this.tuning.pitch;
    const tx = team === 'home' ? p.x : P.length - p.x;
    const ty = team === 'home' ? p.y : P.width - p.y;
    return tx <= P.boxDepth && Math.abs(ty - P.goalCenterY) <= P.boxHalfWidth;
  }

  private moveBall(h: number): void {
    const T = this.tuning;
    const s = this.s;
    const ball = s.ball;
    if (ball.owner) {
      const o = s.players[ball.owner];
      if (o.isKeeper) {
        setXY(ball.pos, o.pos.x, o.pos.y);
        zero(ball.vel);
        return;
      }
      if (this.heldForSetPiece(o)) {
        zero(ball.vel);
        return;
      }
      s.touchPhase = (s.touchPhase + h / T.dribble.touchSeconds) % 1;
      const t = s.touchPhase;
      const k = t < 0.25 ? t / 0.25 : 1 - (t - 0.25) / 0.75;
      const hl = length(o.vel);
      const hx = hl > 0.3 ? o.vel.x / hl : o.team === 'home' ? 1 : -1;
      const hy = hl > 0.3 ? o.vel.y / hl : 0;
      const lead = lerp(T.dribble.minLead, T.dribble.maxLead, k);
      setXY(ball.pos, o.pos.x + hx * lead, o.pos.y + hy * lead);
      setXY(ball.vel, o.vel.x, o.vel.y);
      return;
    }
    setXY(ball.pos, ball.pos.x + ball.vel.x * h, ball.pos.y + ball.vel.y * h);
    const speed = length(ball.vel);
    if (speed > 0) {
      const k = Math.max(0, speed - T.ball.friction * h) / speed;
      setXY(ball.vel, ball.vel.x * k, ball.vel.y * k);
    }
  }

  private resolveContacts(prev: Vec2, h: number): void {
    if (this.s.ball.owner) {
      this.resolveTackles(h);
      return;
    }
    for (const team of ['home', 'away'] as const) if (this.resolveKeeper(team, prev)) return;
    if (this.resolveBoundaries(prev)) return;
    this.resolveLooseBall(prev);
  }

  private resolveTackles(h: number): void {
    const T = this.tuning;
    const s = this.s;
    const owner = s.ball.owner ? s.players[s.ball.owner] : null;
    if (!owner || owner.isKeeper || s.simTime < s.protectUntil) {
      for (const id of MATCH_PLAYER_IDS) s.contact[id] = 0;
      return;
    }
    for (const id of TEAM_PLAYER_IDS[otherTeam(owner.team)]) {
      const d = s.players[id];
      if (d.isKeeper && !this.inBox(d.team, owner.pos)) continue;
      if ((s.tackleBan[id] ?? 0) > s.simTime) {
        s.contact[id] = 0;
        continue;
      }
      const gap = Math.min(distance(d.pos, owner.pos), distance(d.pos, s.ball.pos));
      if (gap > T.tackle.radius) {
        s.contact[id] = 0;
        continue;
      }
      s.contact[id] += h;
      if (s.contact[id] >= T.tackle.contactSeconds) {
        s.tackleBan[owner.id] = s.simTime + T.tackle.loserBanSeconds;
        s.beatenUntil[owner.id] = s.simTime + T.tackle.beatenSeconds;
        this.take(d, d.isKeeper ? 'saved' : 'tackle', d.isKeeper ? 'keeper smothered the ball' : `won the ball from ${owner.id}`);
        if (d.isKeeper) s.stats.saves[d.team] += 1;
        return;
      }
    }
  }

  private resolveKeeper(team: TeamId, prev: Vec2): boolean {
    const T = this.tuning;
    const s = this.s;
    const ball = s.ball;
    const gk = s.players[team === 'home' ? 'H1' : 'A1'];
    if (this.ignored(gk.id) || !this.inBox(team, ball.pos)) return false;
    const reach = s.keeperDiving[team] ? T.keeper.diveReach : T.keeper.reach;
    if (distanceToSegment(gk.pos, prev, ball.pos) > reach) return false;
    const speed = length(ball.vel);
    const shot = ball.kick?.kind === 'shot' && ball.kick.team !== team;
    if (speed <= T.keeper.catchSpeed) {
      setXY(ball.pos, gk.pos.x, gk.pos.y);
      this.take(gk, shot ? 'saved' : 'received', shot ? `keeper caught it (${speed.toFixed(1)} yd/s)` : 'keeper collected');
      if (shot) s.stats.saves[team] += 1;
      return true;
    }
    const vT = velToTeam(team, ball.vel);
    const side = toTeam(team, ball.pos, T).y >= toTeam(team, gk.pos, T).y ? 1 : -1;
    copyInto(ball.vel, toWorldVel(team, vec(Math.abs(vT.x) * T.keeper.parryFactor, side * speed * 0.3)));
    ball.ignore.push({ id: gk.id, until: s.simTime + T.keeper.ignoreSeconds });
    this.touchBall(gk, false);
    s.keeperDiving[team] = false;
    if (shot) s.stats.saves[team] += 1;
    this.emit('parried', gk.id, speed.toFixed(1));
    return false;
  }

  private resolveBoundaries(prev: Vec2): boolean {
    const P = this.tuning.pitch;
    const s = this.s;
    const p = s.ball.pos;
    const R = this.referee;
    if (!R.isOut(p)) return false;
    if (R.isGoalMouth(prev, p, P.goalCenterY, P.goalHalfWidth)) {
      const defending: TeamId = p.x < P.length / 2 ? 'home' : 'away';
      if (R.directGoalDisallowed()) {
        const c = R.callOut(prev, p, s.ball.lastTouch);
        this.stop('out', null, `no goal straight from an indirect restart: ${c.kind === 'corner' ? 'corner' : 'goal kick'}`, c.team, c.spot, c.kind);
        return true;
      }
      const scorer = otherTeam(defending);
      s.score[scorer] += 1;
      this.stop('goal', scorer, `${scorer} scored`, defending, vec(P.length / 2, P.goalCenterY), 'kickoff');
      return true;
    }
    const c = R.callOut(prev, p, s.ball.lastTouch);
    const what = c.kind === 'throwIn' ? 'touchline: throw-in' : c.kind === 'corner' ? 'goal line: corner' : 'goal line: goal kick';
    this.stop('out', null, `ball went over the ${what}`, c.team, c.spot, c.kind);
    return true;
  }

  private resolveLooseBall(prev: Vec2): void {
    const T = this.tuning;
    const s = this.s;
    const ball = s.ball;
    const kick = ball.kick;
    const speed = length(ball.vel);
    let best: { p: MatchPlayer; d: number; friendly: boolean } | null = null;
    for (const id of MATCH_PLAYER_IDS) {
      const p = s.players[id];
      if (p.isKeeper || this.ignored(id) || (s.beatenUntil[id] ?? 0) > s.simTime) continue;
      const friendly = !kick || kick.team === p.team;
      const d = distanceToSegment(p.pos, prev, ball.pos);
      if (d <= (friendly ? T.receive.radius : T.intercept.radius) && (!best || d < best.d)) best = { p, d, friendly };
    }
    if (!best) return;
    const { p, d, friendly } = best;
    if (friendly) {
      if (this.kickingMode === 'v11') return this.receiveV11(p);
      if (speed <= T.receive.maxSpeed) this.take(p, 'received', '');
      else {
        if (this.touchBall(p)) return;
        setXY(ball.vel, ball.vel.x * T.receive.hotTouchFactor, ball.vel.y * T.receive.hotTouchFactor);
        ball.ignore.push({ id: p.id, until: s.simTime + T.intercept.ignoreSeconds });
        this.emit('deflected', p.id, 'too fast to control');
      }
      return;
    }
    if (kick?.kind === 'pass' && s.simTime - kick.at < T.intercept.reactionSeconds && d > T.intercept.blockRadius) return;
    if (speed <= T.intercept.maxSpeed) {
      this.take(p, 'intercepted', `cut out ${kick?.by ?? 'the ball'}`);
      return;
    }
    if (d <= T.intercept.deflectRadius) {
      const toBall = sub(ball.pos, p.pos);
      const cross = ball.vel.x * toBall.y - ball.vel.y * toBall.x;
      copyInto(ball.vel, scale(rotate(ball.vel, (cross >= 0 ? 1 : -1) * T.intercept.deflectAngle), T.intercept.deflectSpeedFactor));
      ball.ignore.push({ id: p.id, until: s.simTime + T.intercept.ignoreSeconds });
      this.touchBall(p, false);
      ball.kick = { by: p.id, team: p.team, kind: 'touch', at: s.simTime, target: null, receiver: null };
      this.emit('deflected', p.id, 'deflected');
    }
  }

  /** `p` secures the ball. Nobody is repositioned; possession and (for home outfielders) user control move to `p`. */
  private take(p: MatchPlayer, how: MatchEventType, detail: string): void {
    const T = this.tuning;
    const s = this.s;
    const ball = s.ball;
    if (this.touchBall(p)) return;
    const changed = s.possession !== p.team;
    ball.owner = p.id;
    if (p.isKeeper) zero(ball.vel);
    else setXY(ball.vel, p.vel.x, p.vel.y);
    // Control brings the ball to the receiver's feet (it was within reach), so ownership and ball position agree.
    const hl = length(p.vel);
    const hx = hl > 0.3 ? p.vel.x / hl : p.team === 'home' ? 1 : -1;
    const hy = hl > 0.3 ? p.vel.y / hl : 0;
    if (p.isKeeper) setXY(ball.pos, p.pos.x, p.pos.y);
    else setXY(ball.pos, p.pos.x + hx * T.dribble.minLead, p.pos.y + hy * T.dribble.minLead);
    ball.kick = null;
    ball.ignore = [];
    ball.lastTouch = p.team;
    s.possession = p.team;
    s.ownedSince = s.simTime;
    s.protectUntil = s.simTime + T.tackle.protectSeconds;
    s.nextDecisionAt = s.simTime + T.ai.reactionSeconds;
    s.touchPhase = 0;
    for (const id of MATCH_PLAYER_IDS) s.contact[id] = 0;
    for (const t of ['home', 'away'] as const) s.chaser[t].id = null;
    const run = s.runs[p.team];
    if (run.runnerId === p.id) {
      run.runnerId = null;
      run.cooldownUntil = s.simTime + T.run.cooldownSeconds;
    }
    if (p.intent === 'giveAndGo') p.intentUntil = 0;
    const userControl = p.team === 'home' && !p.isKeeper;
    if (userControl ? s.controlledId !== p.id || changed : s.controlledId !== null) {
      // Any half-finished aim belonged to the previous carrier: void it.
      s.controlEpoch += 1;
    }
    if (userControl) {
      if (s.controlledId !== p.id) s.prevControlledId = s.controlledId;
      s.controlledId = p.id;
      s.controlSince = s.simTime;
      s.receiveAssist = null;
      // Keep the receiver's own momentum (any direction); only a standing receiver defaults to facing upfield.
      s.dribbleDir = length(p.vel) > 0.3 ? normalize(p.vel) : vec(1, 0);
      this.emit('control', p.id, '');
    }
    if (changed) {
      // Aim allowance accounting happens in establishPossession(), not on first touch.
      s.stats.turnovers += 1;
      this.emit('possession', p.id, p.team);
    }
    this.emit(how, p.id, detail);
  }

  private kickBall(by: MatchPlayer, velocity: Vec2, kind: MatchKick['kind'], target: Vec2 | null, receiver: MatchPlayerId | null): void {
    const s = this.s;
    s.ball.owner = null;
    setXY(s.ball.vel, velocity.x, velocity.y);
    s.ball.kick = { by: by.id, team: by.team, kind, at: s.simTime, target, receiver };
    s.ball.ignore = [{ id: by.id, until: s.simTime + this.tuning.ball.kickerIgnoreSeconds }];
    s.ball.lastTouch = by.team;
    s.possession = by.team;
    s.setPiece = null;
    this.referee.touch(by);
    this.referee.notePass(by, s.players, s.ball.pos);
  }

  /** Every touch goes through the referee. Returns true when it was an offside offence (play has stopped). */
  private touchBall(p: MatchPlayer, deliberate = true): boolean {
    this.s.ball.lastTouch = p.team;
    if (!this.referee.touch(p, deliberate)) return false;
    const c = this.referee.callOffside(p);
    this.stop('offside', null, `${p.id} offside (line x ${this.referee.lineX.toFixed(1)})`, c.team, c.spot, c.kind);
    return true;
  }

  private stop(reason: Stoppage['reason'], scorer: TeamId | null, detail: string, restartTeam: TeamId, spot: Vec2, restart: RestartKind, taker: MatchPlayerId | null = null): void {
    const T = this.tuning;
    const s = this.s;
    if (s.phase === 'stopped') return;
    this.padReset('play stopped');
    s.phase = 'stopped';
    s.phaseTime = 0;
    s.timeScale = 1;
    s.stoppage = { reason, scorer, detail, restartTeam, spot: copy(spot), restart, taker, until: reason === 'goal' ? T.stoppage.goalSeconds : T.stoppage.outSeconds };
    s.setPiece = null;
    this.referee.stopPlay();
    // The whistle freezes the pitch on this tick.
    zero(s.ball.vel);
    for (const id of MATCH_PLAYER_IDS) zero(s.players[id].vel);
    if (s.coachIntent) this.clearCoachIntent('play stopped');
    this.emit(reason, s.ball.kick?.by ?? null, detail);
  }

  /** Formal restart: the referee places the taker and the opponents, then the taker has the ball. */
  private restart(): void {
    const s = this.s;
    const st = s.stoppage;
    if (!st) return;
    s.stoppage = null;
    if (st.restart === 'kickoff') {
      this.placeForKickoff(st.restartTeam);
    } else {
      const taker = this.restartTaker(st);
      if (!taker) return;
      this.referee.arrange(st.restart, st.restartTeam, st.spot, taker, s.players);
      // An outfield taker stands just behind the ball (it sits at their feet on the side they attack).
      if (!taker.isKeeper) taker.pos.x -= (taker.team === 'home' ? 1 : -1) * this.tuning.dribble.minLead;
      for (const id of MATCH_PLAYER_IDS) {
        const p = s.players[id];
        zero(p.vel);
        setXY(p.target, p.pos.x, p.pos.y);
      }
      setXY(s.ball.pos, st.spot.x, st.spot.y);
      s.ball.owner = null;
      this.take(taker, 'restart', st.restart);
      this.referee.restartTaken(st.restart, taker.id);
      s.setPiece = { kind: st.restart, taker: taker.id, since: s.simTime };
      s.protectUntil = s.simTime + 1.5;
    }
    s.phase = 'kickoff';
    s.phaseTime = 0;
  }

  private restartTaker(st: Stoppage): MatchPlayer | null {
    const s = this.s;
    if (st.restart === 'goalKick') return s.players[st.restartTeam === 'home' ? 'H1' : 'A1'];
    if (st.taker && !s.players[st.taker].isKeeper) return s.players[st.taker];
    let best: MatchPlayer | null = null;
    let bestD = Infinity;
    for (const id of TEAM_PLAYER_IDS[st.restartTeam]) {
      const p = s.players[id];
      if (p.isKeeper) continue;
      const d = distance(p.pos, st.spot);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  }

  /** A restart taker, and everyone during a penalty, stays put until the ball is played. */
  private heldForSetPiece(p: MatchPlayer): boolean {
    const sp = this.s.setPiece;
    if (!sp || this.s.ball.owner !== sp.taker) return false;
    return sp.kind === 'penalty' || p.id === sp.taker;
  }

  /** Takes a waiting restart: AI takers shortly after the restart, the user's after a grace period. */
  private setPieceAct(): void {
    const s = this.s;
    const sp = s.setPiece;
    if (!sp) return;
    if (s.ball.owner !== sp.taker) {
      s.setPiece = null;
      return;
    }
    s.protectUntil = Math.max(s.protectUntil, s.simTime + 0.2);
    const p = s.players[sp.taker];
    const user = p.team === 'home' && !p.isKeeper;
    const R = this.referee.tuning;
    if (s.simTime - sp.since < (user ? R.userTakeSeconds : R.aiTakeSeconds) - 1e-9) return;
    if (user && s.pad.phase !== 'ready') return;
    const T = this.tuning;
    if (sp.kind === 'penalty') {
      const side = this.rng() < 0.5 ? -1 : 1;
      const tx = p.team === 'home' ? T.pitch.length : 0;
      const ty = T.pitch.goalCenterY + side * (T.pitch.goalHalfWidth - 0.9);
      const dx = tx - s.ball.pos.x;
      const dy = ty - s.ball.pos.y;
      const d = Math.hypot(dx, dy) || 1;
      const speed = kickSpeed(powerForSpeed(lerp(T.shot.minSpeed, T.shot.maxSpeed, 0.85), T), T);
      this.kickBall(p, vec((dx / d) * speed, (dy / d) * speed), 'shot', null, null);
      s.stats.shots[p.team] += 1;
      this.emit('shot', p.id, 'penalty');
      return;
    }
    let mate: MatchPlayer | null = null;
    let best = Infinity;
    for (const id of TEAM_PLAYER_IDS[p.team]) {
      const q = s.players[id];
      if (q === p || q.isKeeper) continue;
      const dd = distance(q.pos, s.ball.pos);
      if (dd < best) {
        best = dd;
        mate = q;
      }
    }
    if (!mate) return;
    const dist = clamp(best, T.pass.minDistance, sp.kind === 'throwIn' ? R.throwRange : R.setPieceRange);
    const dx = mate.pos.x - s.ball.pos.x;
    const dy = mate.pos.y - s.ball.pos.y;
    const d = Math.hypot(dx, dy) || 1;
    const speed = kickSpeed(powerForSpeed(passSpeedFor(dist, T), T), T);
    this.kickBall(p, vec((dx / d) * speed, (dy / d) * speed), 'pass', vec(s.ball.pos.x + (dx / d) * dist, s.ball.pos.y + (dy / d) * dist), mate.id);
    this.emit('pass', p.id, `${mate.id} ${sp.kind === 'throwIn' ? 'throw-in' : sp.kind}`);
  }

  private placeForKickoff(team: TeamId): void {
    const T = this.tuning;
    const s = this.s;
    this.referee.reset();
    s.setPiece = null;
    const centre = vec(T.pitch.length / 2, T.pitch.goalCenterY);
    for (const t of ['home', 'away'] as const) {
      for (const id of TEAM_PLAYER_IDS[t]) {
        const p = s.players[id];
        const role = roleDef(s.formations[t], p.slot);
        const a = p.isKeeper ? vec(role.base.x, role.base.y) : computeAnchor(role, toTeam(t, centre, T), t === team, T);
        a.x = Math.min(a.x, T.pitch.length / 2 - (t === team ? 0.5 : 6));
        const jitter = t === 'away' ? (this.rng() * 2 - 1) * 0.5 : 0;
        const w = toWorld(t, vec(a.x, a.y + jitter), T);
        setXY(p.pos, w.x, w.y);
        zero(p.vel);
        p.target.x = p.pos.x;
        p.target.y = p.pos.y;
        setXY(p.anchor, p.pos.x, p.pos.y);
        p.intent = p.isKeeper ? 'keeper' : 'hold';
        p.intentUntil = 0;
      }
    }
    const kicker = s.players[team === 'home' ? 'H8' : 'A8'];
    const k = toWorld(team, vec(T.pitch.length / 2 - 1, T.pitch.goalCenterY), T);
    setXY(kicker.pos, k.x, k.y);
    setXY(s.ball.pos, centre.x, centre.y);
    zero(s.ball.vel);
    s.ball.owner = null;
    s.ball.kick = null;
    s.runs = { home: { runnerId: null, until: 0, cooldownUntil: 0 }, away: { runnerId: null, until: 0, cooldownUntil: 0 } };
    s.defense = { home: { presserId: null, coverId: null, until: 0 }, away: { presserId: null, coverId: null, until: 0 } };
    this.take(kicker, 'kickoff', team);
  }



  private ignored(id: MatchPlayerId): boolean {
    return this.s.ball.ignore.some((e) => e.id === id && e.until > this.s.simTime);
  }

  private emit(type: MatchEventType, by: MatchPlayerId | null, detail: string): void {
    const s = this.s;
    s.events.push({ seq: ++this.seq, type, at: s.simTime, by, detail });
    if (s.events.length > MAX_EVENTS) s.events.splice(0, s.events.length - MAX_EVENTS);
  }

  private createState(formations: Record<TeamId, FormationId>): MatchState {
    const T = this.tuning;
    const players = {} as Record<MatchPlayerId, MatchPlayer>;
    const contact = {} as Record<MatchPlayerId, number>;
    for (const [team, ids] of [['home', HOME_IDS], ['away', AWAY_IDS]] as const) {
      ids.forEach((id, slot) => {
        const role = roleDef(formations[team], slot);
        players[id] = {
          id,
          team,
          slot,
          role: role.id,
          isKeeper: slot === 0,
          pos: vec(0, 0),
          vel: vec(0, 0),
          intent: 'hold',
          target: vec(0, 0),
          anchor: vec(0, 0),
          intentUntil: 0,
          speed: T.movement.shapeSpeed,
          attrs: this.attrsFor(id),
        };
        contact[id] = 0;
      });
    }
    const state: MatchState = {
      phase: 'kickoff',
      paused: false,
      pauseReasons: { user: false, coach: false },
      coachIntent: null,
      simTime: 0,
      realTime: 0,
      phaseTime: 0,
      timeScale: 1,
      players,
      ball: { pos: vec(T.pitch.length / 2, T.pitch.goalCenterY), vel: vec(0, 0), owner: null, kick: null, ignore: [], lastTouch: 'home' },
      formations: { ...formations },
      possession: 'home',
      controlledId: 'H8',
      controlSince: 0,
      prevControlledId: null,
      manualUntil: 0,
      switchCandidate: null,
      lastSwitch: null,
      switchLog: [],
      receiveAssist: null,
      possessionSeq: 0,
      establishedTeam: null,
      controlEpoch: 0,
      control: T.control.max,
      dribbleDir: vec(1, 0),
      pad: this.newPad(),
      touchPhase: 0,
      protectUntil: 0,
      ownedSince: 0,
      contact,
      tackleBan: {},
      beatenUntil: {},
      defense: { home: { presserId: null, coverId: null, until: 0 }, away: { presserId: null, coverId: null, until: 0 } },
      chaser: { home: { id: null, until: 0 }, away: { id: null, until: 0 } },
      pressRead: vec(Number.NaN, Number.NaN),
      runs: { home: { runnerId: null, until: 0, cooldownUntil: 0 }, away: { runnerId: null, until: 0, cooldownUntil: 0 } },
      shape: { home: newTeamShape(), away: newTeamShape() },
      nextDecisionAt: 0,
      keeperDiving: { home: false, away: false },
      score: { home: 0, away: 0 },
      stoppage: null,
      setPiece: null,
      clock: this.halfSeconds ? { half: 1, elapsed: 0, halfSeconds: this.halfSeconds } : null,
      stats: { passes: { home: 0, away: 0 }, shots: { home: 0, away: 0 }, saves: { home: 0, away: 0 }, turnovers: 0 },
      events: [],
    };
    this.s = state;
    this.placeForKickoff('home');
    state.stats.turnovers = 0;
    return state;
  }
}

function toWorldVel(team: TeamId, v: Vec2): MutableVec2 {
  return team === 'home' ? vec(v.x, v.y) : vec(-v.x, -v.y);
}

/** Ground-pass launch speed that arrives at `pass.arriveSpeed` after rolling `distanceYards` under friction. */
function passSpeedFor(distanceYards: number, T: MatchTuning): number {
  const { arriveSpeed, maxSpeed } = T.pass;
  return Math.min(maxSpeed, Math.sqrt(arriveSpeed * arriveSpeed + 2 * T.ball.friction * distanceYards));
}

/** Structural checks that must hold after every step. Returns human-readable violations. */
export function checkInvariants(s: Readonly<MatchState>, T: MatchTuning = MATCH_TUNING): string[] {
  const out: string[] = [];
  const ids = Object.keys(s.players);
  if (ids.length !== 18 || new Set(ids).size !== 18) out.push(`expected 18 unique players, got ${ids.length}`);
  const keepers = Object.values(s.players).filter((p) => p.isKeeper);
  if (keepers.length !== 2 || new Set(keepers.map((k) => k.team)).size !== 2) out.push('expected one keeper per team');
  for (const t of ['home', 'away'] as const) {
    const roles = TEAM_PLAYER_IDS[t].map((id) => s.players[id].role);
    if (new Set(roles).size !== 9) out.push(`${t} has duplicate roles`);
  }
  const o = s.ball.owner;
  if (o) {
    if (!s.players[o]) out.push(`unknown owner ${o}`);
    else {
      if (distance(s.players[o].pos, s.ball.pos) > T.dribble.maxLead + 0.6) out.push('owner too far from ball');
      if (s.possession !== s.players[o].team) out.push('possession does not match owner');
    }
  }
  for (const p of Object.values(s.players)) {
    if (!Number.isFinite(p.pos.x) || !Number.isFinite(p.pos.y)) out.push(`${p.id} position not finite`);
  }
  return out;
}

function finiteVec(v: Vec2): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y);
}

function kickCurve(T: MatchTuning): { f: number; dMin: number; dPass: number; pp: number; a: number; c: number } {
  const K = T.kick;
  const f = T.ball.friction;
  const dMin = (K.minSpeed * K.minSpeed) / (2 * f);
  const dMax = (K.maxSpeed * K.maxSpeed) / (2 * f);
  const pp = K.passPower;
  const dPass = K.passRoll;
  const a = ((dPass - dMin) / pp) * (1 - pp);
  return { f, dMin, dPass, pp, a, c: dMax - dPass - a };
}

/** Roll distance (yd) for a power 0..1; see tuning.kick. */
export function kickRoll(power: number, T: MatchTuning = MATCH_TUNING): number {
  const p = Number.isFinite(power) ? clamp(power, 0, 1) : 0;
  const k = kickCurve(T);
  if (p <= k.pp) return k.dMin + ((k.dPass - k.dMin) * p) / k.pp;
  const u = (p - k.pp) / (1 - k.pp);
  return k.dPass + k.a * u + k.c * u * u;
}

/** The single kick-speed mapping used by user and AI kicks (ground balls only), in yd/s. */
export function kickSpeed(power: number, T: MatchTuning = MATCH_TUNING): number {
  const p = Number.isFinite(power) ? clamp(power, 0, 1) : 0;
  if (p <= 0) return T.kick.minSpeed;
  if (p >= 1) return T.kick.maxSpeed;
  return Math.sqrt(2 * T.ball.friction * kickRoll(p, T));
}

export function powerForSpeed(speed: number, T: MatchTuning = MATCH_TUNING): number {
  if (!Number.isFinite(speed) || speed <= T.kick.minSpeed) return 0;
  if (speed >= T.kick.maxSpeed) return 1;
  const k = kickCurve(T);
  const d = (speed * speed) / (2 * k.f);
  if (d <= k.dPass) return clamp((k.pp * (d - k.dMin)) / (k.dPass - k.dMin), 0, 1);
  const r = d - k.dPass;
  const u = Math.abs(k.c) < 1e-9 ? r / k.a : (-k.a + Math.sqrt(k.a * k.a + 4 * k.c * r)) / (2 * k.c);
  return clamp(k.pp + u * (1 - k.pp), 0, 1);
}

const dot2 = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;

/** Rotates unit vector `from` toward `to` by at most `max` radians. */
function setXY(v: MutableVec2, x: number, y: number): void {
  v.x = x;
  v.y = y;
}
const zero = (v: MutableVec2): void => setXY(v, 0, 0);
const copyInto = (v: MutableVec2, a: Vec2): void => setXY(v, a.x, a.y);

/** In-place turnToward: rotates the unit vector `v` toward the unit direction (tx, ty) by at most `max` radians. */
function turnTowardInto(v: MutableVec2, tx: number, ty: number, max: number): void {
  const a = Math.atan2(v.y, v.x);
  let d = Math.atan2(ty, tx) - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  const r = a + clamp(d, -max, max);
  v.x = Math.cos(r);
  v.y = Math.sin(r);
}

function turnToward(from: Vec2, to: Vec2, max: number): MutableVec2 {
  const a = Math.atan2(from.y, from.x);
  let d = Math.atan2(to.y, to.x) - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  const r = a + clamp(d, -max, max);
  return vec(Math.cos(r), Math.sin(r));
}

/** Fraction along a->b of p's projection (0 when a = b). */
function along(a: Vec2, b: Vec2, p: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  return l2 < 1e-12 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
}
