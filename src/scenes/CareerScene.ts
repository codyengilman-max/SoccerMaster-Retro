import Phaser from 'phaser';
import { shouldExposeDevMenu } from '../debug/diagnostics';
import { ATTRIBUTE_EVIDENCE } from '../game/career/config';
import { FOCUSES, HOME_ACTIVITIES, SOURCES, activityById, focusById } from '../game/career/catalog';
import { substitutes, workableFocuses } from '../game/career/planner';
import { emptySave, levelSuggestion, TT12_SLOTS, type CareerSave, type Completion, type Tt12Slot } from '../game/career/state';
import { CareerStore } from '../game/career/store';
import { homeTasks, weekAssignments, type HomeTask } from '../game/story/facts';
import { ATTRIBUTES, ATTRIBUTE_LABELS, LEVEL_NAMES, POSITIONS, SKILL_FAMILY_LABELS, type Activity, type Foot, type Position, type Rating } from '../game/career/types';
import { CATEGORY_SKILL_AREA, COACHING_REVIEW, CURRICULUM, EMPTY_STATE, FAMILY_MAPPING, publishedLevels } from '../game/career/curriculum';
import { prototypeFor, resolveSteps, stepAt } from '../game/career/curriculum/demos';
import { DRAFT_PREFIX, DRAFT_STATUS, draftActivityId } from '../game/career/curriculum/drafts';
import { LOGIC_CATALOG, LOGIC_GROUPS, SCENARIO_GOAL, activeLogicScenarios, currentText, type LogicGroup } from '../game/logic/catalog';
import { describeChanges } from '../game/career/teamTraining';
import { sessionId } from '../game/training12/session';
import { scoredSession } from '../game/training12/library/gate';
import { routePlan } from '../game/training12/situations/index';
import { shouldExposeDebug } from '../debug/diagnostics';
import { sessions } from '../game/training12/ref/seasons.mjs';
import { ROLE_CHOICES } from './TacticalTrainingScene';
import { ROLE_NAME } from './WeeklyTrainingScene';
import { weeklyProgress } from '../game/career/weeklyTraining';
import { orientationOf } from '../render/layout';
import { SCREEN_ART } from '../render/art/screens';
import { PlayerArt, atlasKey } from '../render/art/playerArt';
import { SPRITE_CELL } from '../render/art/spriteSets';
import { DEMO_BALL_PEAK, JUGGLE_PATTERNS, demoBeats, demoLength, demoPose, demoSet, isKeeperExercise, nextBeat, sheetBeats, stepBeats } from '../render/art/homeDemo';
import { BALL_MASTERY_DESIGNS, DESIGN_PREFIX, DESIGN_MATCHES, DESIGN_SOURCES, HOME_SECTIONS, HOME_SECTION_LABELS, designById, designsFor, sectionOf } from '../game/career/ballMastery';
import { CORE_PATHWAY, checkpointBlock, curriculumLesson, lessonStatus, trackStatus, type Track } from '../game/career/homeCurriculum';
import { specFor } from '../game/career/homeMastery';
import { ensureJuggleSheet, juggleKey } from '../render/art/juggleArt';
import { JUGGLE_SHEET } from '../render/art/juggleSheet';
import { BM_SHEET } from '../render/art/bmSheet';
import { bmKey, ensureBmSheet } from '../render/art/bmArt';
import { SIDE_CONTACT, ensureSideArt, sideKey } from '../render/art/sideArt';
const GATED_NOTE = 'Demonstration: still being checked for correct foot and ball contact, so it is not shown yet. Follow the steps below.';
type SidePoseArt = { readonly frame: string; readonly dx: number; readonly ball: readonly number[]; readonly working: string | null; readonly surface: string; readonly contact: readonly number[] | null; readonly boots: Readonly<Record<'right' | 'left', Readonly<Record<'heel' | 'toe' | 'bof', readonly number[]>>>> };
import { ensureJungle4, jungle4Key } from '../render/art/jungle4Art';
import { SIDE_BALL_R, TOP, sideFrame, sideLength, sideLessonFor, sidePoses, sideStarts, type SideLesson } from '../game/career/sideContact';
import { WORKING_BOOT, lessonLength, phaseStarts, teachingFor, teachingFrame, type Foot as TeachFoot, type TeachingLesson } from '../game/career/teaching';
import { masteryLines } from '../game/career/homeEntry';
import { CSS, FONT_FAMILY, PALETTE, textResolution } from '../render/theme';
import type { GameplayScene, InspectableScene, SceneLayoutReport } from './inspectable';
import { SceneKeys } from './keys';
import { drivewayDue } from '../game/driveway/save';
import { Button } from './ui/Button';

type Screen =
  | { kind: 'home' }
  | { kind: 'create' }
  | { kind: 'setup' }
  | { kind: 'focus' }
  | { kind: 'sessions' }
  | { kind: 'library'; family: string | null }
  | { kind: 'activity'; id: string; sessionId: string | null; index: number }
  | { kind: 'log'; id: string; sessionId: string | null }
  | { kind: 'journal' }
  | { kind: 'review' }
  | { kind: 'team' }
  | { kind: 'practice' }
  | { kind: 'progress' }
  | { kind: 'player' }
  | { kind: 'drafts' }
  | { kind: 'draftFamily'; id: string }
  | { kind: 'draftLevel'; id: string }
  | { kind: 'reviewHub' }
  | { kind: 'ballMastery' }
  | { kind: 'bmDesigns' }
  | { kind: 'bmDesign'; id: string }
  | { kind: 'logic'; group: LogicGroup | null }
  | { kind: 'logicItem'; id: string };

interface Action {
  readonly name: string;
  readonly label: string;
  readonly onClick: () => void;
  readonly on?: boolean;
}

/** Log form draft. The completion id is created once when the form opens, so repeated taps save once. */
interface Draft {
  completionId: string;
  completion: Completion;
  rating: Rating | null;
  foot: Foot | null;
  easier: boolean;
  personalBest: number | null;
  reflection: string;
}

/** M6 home training and career screens. Reads and writes the career only through CareerStore. */
/** A moving (route) demo, drawn at practice-area scale; juggling and still-frame demos stay on one spot. */
const d0 = (a: Activity): boolean => a.demo.kind === 'path' && !JUGGLE_PATTERNS[a.id];
const pathBodyHeight = (unit: number, h: number): number => Math.min(unit * 2.2, h * 0.5);

export class CareerScene extends Phaser.Scene implements InspectableScene, GameplayScene {
  private store: CareerStore | null = null;
  private save: CareerSave = emptySave();
  private screen: Screen = { kind: 'home' };
  private history: Screen[] = [];
  private page = 0;
  private textPage = 0;
  private textPages = 1;
  private draft: Draft | null = null;
  private toast = '';
  private busy = false;
  private navigating = false;
  private bg!: Phaser.GameObjects.Graphics;
  private homeHubBg: Phaser.GameObjects.Image | null = null;
  private demoG!: Phaser.GameObjects.Graphics;
  private demoArt!: PlayerArt;
  private demoImg!: Phaser.GameObjects.Image;
  private demoBall!: Phaser.GameObjects.Graphics;
  /** Teaching pages: the foot inset is a close crop of the same frame, so body and foot can never disagree. */
  private demoZoom!: Phaser.GameObjects.Image;
  private demoZoomBall!: Phaser.GameObjects.Graphics;
  /** Side-view lessons: main back leg, ball, front layer; inset back, ball, front (one state, D69). */
  private lastTick: number | null = null;
  private topLabels: Phaser.GameObjects.Text[] = [];
  private sideImgs: Phaser.GameObjects.Image[] = [];
  private teachFoot: TeachFoot = 'right';
  private teachTips = false;
  private cardLabels: string[] = [];
  /** Tallest step caption for the current stage width, so the ground line never moves when a caption wraps. */
  private teachCap = { key: '', h: 0 };
  private demoInfo: { set: string; frame: string; flip: boolean; contact: string; scale: { x: number; y: number }; player: { x: number; y: number; width: number; height: number }; ball: { x: number; y: number }; rect: { x: number; y: number; width: number; height: number }; sheet?: { sex: string; index: number; dx: number; ballR: number; miss: boolean; speed: number }; inset?: { foot: string | null; contact: string; label: string; rect: { x: number; y: number; width: number; height: number }; ball: { x: number; y: number; width: number; height: number }; text: { x: number; y: number; width: number; height: number } }; teach?: { pose: string; foot: TeachFoot; phase: number; step: number; contact: string; boot: { x: number; y: number }; zoomBall: boolean; t: number; clock: number; ground: number }; side?: { working: string | null; support: string | null; phase: string; action: string; ballDx: number; poseDx: number; ballTexture: string; ballRadius: number; poseWorking: string | null; poseSurface: string; contact: { x: number; y: number } | null; top?: { gap: Record<'right' | 'left', number>; ballY: number; boots: Record<'right' | 'left', { x: number; y: number; width: number; height: number }> } }; paused?: boolean; speed?: number } | null = null;
  private demoInset: Phaser.GameObjects.Text | null = null;
  private title!: Phaser.GameObjects.Text;
  private body!: Phaser.GameObjects.Text;
  private note!: Phaser.GameObjects.Text;
  private buttons: Button[] = [];
  private demoRect: { x: number; y: number; w: number; h: number } | null = null;
  private demoT = 0;
  /** Wall seconds a lesson demo has played (before speed), so tests can check speed independent of frame rate. */
  private demoClock = 0;
  private demoSide: 'left' | 'right' = 'right';
  private demoPaused = false;
  private demoSpeed = 1;
  /** Juggling-pack demos: play the miss → retrieve → reset branch. */
  private demoMiss = false;
  private reducedMotion = false;
  private unsub: (() => void) | null = null;

  constructor() {
    super(SceneKeys.Career);
  }

  private returnTo: 'story' | null = null;
  /** Story week when opened from the story home menu (week 2+ lists that week's required tasks). */
  private storyWeek: number | null = null;

  /** A required home task to open directly once the save has loaded (My Player's Start next session). */
  private openTask: string | null = null;

  create(data?: { open?: string; returnTo?: 'story'; week?: number; task?: string }): void {
    this.openTask = typeof data?.task === 'string' ? data.task : null;
    this.returnTo = data?.returnTo === 'story' ? 'story' : null;
    this.storyWeek = (this.returnTo === 'story' || typeof data?.task === 'string') && typeof data?.week === 'number' && data.week >= 2 ? data.week : null;
    this.navigating = false;
    this.reducedMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.demoPaused = this.reducedMotion;
    this.demoSpeed = 1;
    this.demoMiss = false;
    const direct = ['reviewHub', 'review', 'team', 'setup', 'focus', 'sessions'] as const;
    const open = direct.find((k) => k === data?.open);
    this.screen = open ? { kind: open } : { kind: 'home' };
    this.history = [];
    this.page = 0;
    this.textPage = 0;
    this.toast = 'Loading your career…';
    const res = textResolution();
    this.bg = this.add.graphics().setDepth(-1);
    this.homeHubBg = null;
    this.demoG = this.add.graphics();
    this.demoArt = new PlayerArt(this);
    this.demoImg = this.add.image(0, 0, '__DEFAULT').setVisible(false);
    this.demoBall = this.add.graphics();
    this.demoZoom = this.add.image(0, 0, '__DEFAULT').setVisible(false).setDepth(2);
    this.demoZoomBall = this.add.graphics().setDepth(2.5);
    this.sideImgs = [0, 0.01, 0.02, 2.1, 2.2, 2.3].map((d) => this.add.image(0, 0, '__DEFAULT').setVisible(false).setDepth(d));
    // Foot detail from above: anatomical labels drawn on the right and left boots.
    this.topLabels = ['R', 'L'].map((t) => this.add.text(0, 0, t, { fontFamily: FONT_FAMILY, color: '#132340', fontStyle: 'bold' }).setOrigin(0.5).setResolution(textResolution()).setVisible(false).setDepth(3));
    const style = { fontFamily: FONT_FAMILY, color: CSS.ink } as const;
    this.title = this.add.text(0, 0, '', { ...style, fontStyle: 'bold' }).setOrigin(0.5, 0).setResolution(res);
    this.body = this.add.text(0, 0, '', { ...style }).setOrigin(0, 0).setResolution(res);
    this.note = this.add.text(0, 0, '', { ...style, fontStyle: 'bold', color: CSS.tomato }).setOrigin(0.5, 1).setResolution(res);
    this.scale.on(Phaser.Scale.Events.RESIZE, this.render, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.handleShutdown, this);
    this.render();
    void CareerStore.open().then(async (store) => {
      if (!this.sys.isActive() && !this.sys.isPaused()) {
        store.close();
        return;
      }
      // Load before exposing the store, so nothing reads the previous visit's save as current.
      const loaded = await store.load();
      if (!this.sys.isActive() && !this.sys.isPaused()) {
        store.close();
        return;
      }
      this.save = loaded;
      this.store = store;
      this.unsub = store.onChange((s) => {
        this.save = s;
        this.render();
      });
      this.toast = store.status.kind === 'ok' ? '' : store.status.reason;
      if (!this.save.player && this.screen.kind === 'home') this.screen = { kind: 'create' };
      const task = this.openTask ? this.requiredTasks().find((t) => t.key === this.openTask && !t.done) : undefined;
      if (this.save.player && task) this.screen = this.taskScreen(task);
      this.openTask = null;
      this.render();
    });
  }

  override update(time: number, delta: number): void {
    // Lesson playback follows the wall clock (frame timestamps), not Phaser's smoothed delta, which falls behind real
    // time when frames are slow; a long gap (tab hidden) counts as at most a quarter second.
    const wall = this.lastTick === null ? delta / 1000 : Math.min(0.25, Math.max(0, (time - this.lastTick) / 1000));
    this.lastTick = time;
    if (!this.demoRect) return;
    // Pause and speed belong to the draft prototype player only; activity demos keep their own timing.
    const s = this.screen;
    const a = s.kind === 'activity' ? activityById(s.id) : undefined;
    if (a && this.hasPlayback(a)) {
      if (!this.demoPaused) ((this.demoClock += wall), (this.demoT += wall * this.demoSpeed));
      // Teaching demos play once and stop on the last frame; Play or Replay starts again.
      const lesson = teachingFor(a.id);
      const side = sideLessonFor(a.id);
      const end = lesson ? lessonLength(lesson) : side ? sideLength(side) : 0;
      if ((lesson || side) && this.demoT >= end) {
        this.demoT = end;
        // Relabel in place: a full re-render here would rebuild every button under a finger mid-tap.
        if (!this.demoPaused) ((this.demoPaused = true), this.buttons.find((b) => b.name === 'demo-pause')?.setLabel('Play'));
      }
    } else if (s.kind !== 'draftLevel') this.demoT += delta / 1000;
    else if (!this.demoPaused) this.demoT += (delta / 1000) * this.demoSpeed;
    this.drawDemo();
  }

  describeLayout(): SceneLayoutReport {
    const elements: Record<string, { x: number; y: number; width: number; height: number }> = {};
    for (const b of this.buttons) if (b.active) elements[b.name] = b.getButtonBounds();
    const tb = this.title.getBounds();
    elements.title = { x: tb.x, y: tb.y, width: tb.width, height: tb.height };
    if (this.demoCaption?.active && this.demoCaption.visible) {
      const cb = this.demoCaption.getBounds();
      elements['demo-caption'] = { x: cb.x, y: cb.y, width: cb.width, height: cb.height };
    }
    const bb = this.body.getBounds();
    elements.body = { x: bb.x, y: bb.y, width: bb.width, height: Math.min(bb.height, this.body.height) };
    return { orientation: orientationOf({ width: this.scale.width, height: this.scale.height }), viewport: { width: this.scale.width, height: this.scale.height }, elements };
  }

  /** Debug snapshot for browser tests. */
  describeGameplay(): { demoGate: string | null; screen: string; week: number; credit: number; journal: number; player: string | null; attributes: Record<string, number> | null; plan: string[]; status: string; toast: string; text: string; cards: string[]; textPage: string; overflow: string[]; evidence: number; coachEvidence: number; demo: { set: string; frame: string; flip: boolean; contact: string; scale: { x: number; y: number }; player: { x: number; y: number; width: number; height: number }; ball: { x: number; y: number }; rect: { x: number; y: number; width: number; height: number }; sheet?: { sex: string; index: number; dx: number; ballR: number; miss: boolean; speed: number }; fallback?: boolean } | null } {
    return {
      screen: this.screen.kind,
      week: this.save.week,
      credit: this.save.credit,
      journal: this.save.journal.length,
      player: this.save.player?.name ?? null,
      attributes: this.save.player ? { ...this.save.player.attributes } : null,
      plan: this.save.plan?.sessions.map((s) => s.id) ?? [],
      status: this.store?.status.kind ?? 'loading',
      toast: this.toast,
      text: this.body?.text ?? '',
      cards: this.cardLabels,
      textPage: `${this.textPage + 1}/${this.textPages}`,
      overflow: this.buttons.filter((b) => b.active && !b.labelFits()).map((b) => b.name),
      demo: (this.demoImg?.visible || this.sideImgs[2]?.visible) && this.demoRect && this.demoInfo ? { ...this.demoInfo, fallback: !!this.demoImg?.visible } : null,
      demoGate: (() => {
        const a = this.screen.kind === 'activity' ? activityById(this.screen.id) : undefined;
        if (this.screen.kind === 'draftLevel') return prototypeFor(this.screen.id) && !this.protoShown(this.screen.id) ? 'checking' : null;
        return a && !this.demoChecked(a) ? 'checking' : null;
      })(),
      evidence: this.save.evidence.length,
      coachEvidence: this.save.evidence.filter((e) => e.source === 'coach').length,
    };
  }

  private ensureHomeHubArt(): void {
    const { key, url } = SCREEN_ART.homeHub;
    const attach = (): void => {
      if (!this.sys.isActive()) return;
      if (!this.homeHubBg) this.homeHubBg = this.add.image(0, 0, key).setDepth(-2);
      else if (this.homeHubBg.texture.key !== key) this.homeHubBg.setTexture(key);
      this.render();
    };
    if (this.textures.exists(key)) {
      if (!this.homeHubBg) this.homeHubBg = this.add.image(0, 0, key).setDepth(-2);
      return;
    }
    this.load.image(key, url);
    this.load.once(`filecomplete-image-${key}`, attach);
    if (!this.load.isLoading()) this.load.start();
  }

  private handleShutdown(): void {
    this.scale.off(Phaser.Scale.Events.RESIZE, this.render, this);
    this.unsub?.();
    this.unsub = null;
    this.store?.close();
    this.store = null;
    this.buttons = [];
    this.homeHubBg?.destroy();
    this.homeHubBg = null;
    if (this.textures.exists(SCREEN_ART.homeHub.key)) this.textures.remove(SCREEN_ART.homeHub.key);
    this.demoArt.destroy();
  }

  /** Ball Mastery lesson viewer: an existing non-juggling activity with a sprite demo (controls work; nothing decorative). */
  /** Activities whose demo honours Pause/Step/0.5x/Replay (and reduced motion): viewer lessons and the promoted v1.1/design step demos (D68). */
  private hasPlayback(a: Activity): boolean {
    return this.isViewer(a) || !!sideLessonFor(a.id) || ((a.id.startsWith(DRAFT_PREFIX) || a.id.startsWith(DESIGN_PREFIX)) && a.demo.kind === 'steps' && !sheetBeats(a));
  }

  /**
   * Ball Mastery demos are shown to players only once their foot/ball contact is checked on drawn pixels (the side-view
   * lessons, D69). Every other Ball Mastery lesson keeps its page, steps, logging and progress, without an animation.
   */
  private demoChecked(a: Activity): boolean {
    return sectionOf(a) !== 'ballMastery' || !!sideLessonFor(a.id);
  }

  /**
   * A v1.1 level's demo prototype is shown only outside Ball Mastery (juggling). Ball Mastery prototypes are separate
   * top-down sketches whose contact is not checked, even when the same activity has a checked side-view lesson.
   */
  private protoShown(levelId: string): boolean {
    const a = activityById(draftActivityId(levelId));
    return !!prototypeFor(levelId) && !!a && sectionOf(a) !== 'ballMastery';
  }

  private isViewer(a: Activity): boolean {
    return sectionOf(a) === 'ballMastery' && !a.id.startsWith(DRAFT_PREFIX) && !a.id.startsWith(DESIGN_PREFIX) && !JUGGLE_PATTERNS[a.id] && !isKeeperExercise(a);
  }

  private go(s: Screen): void {
    if (s.kind === 'draftLevel') this.teachTips = false;
    if (s.kind === 'activity') {
      this.demoT = 0;
      this.teachTips = false;
      this.demoPaused = this.reducedMotion;
      this.demoSpeed = 1;
    }
    this.history.push(this.screen);
    this.screen = s;
    this.page = 0;
    this.textPage = 0;
    this.toast = '';
    this.render();
  }

  private back(): void {
    this.screen = this.history.pop() ?? { kind: 'home' };
    this.page = 0;
    this.textPage = 0;
    this.toast = '';
    this.render();
  }

  private openTournamentReview(): void {
    if (this.navigating) return;
    this.navigating = true;
    this.scene.start(SceneKeys.Tournament, { tournament: 'az_showcase' });
  }

  private openGallery(): void {
    if (this.navigating) return;
    this.navigating = true;
    this.scene.start(SceneKeys.Gallery);
  }

  private openRankingsSample(): void {
    if (this.navigating) return;
    this.navigating = true;
    this.scene.start(SceneKeys.Rankings, { sample: true, week: 8, returnTo: 'start' });
  }

  private openLab(): void {
    if (this.navigating) return;
    this.navigating = true;
    this.scene.start(SceneKeys.Lab);
  }

  private menu(): void {
    if (this.navigating) return;
    this.navigating = true;
    if (this.returnTo === 'story') this.scene.start(SceneKeys.Story, { resume: true });
    else this.scene.start(SceneKeys.Start);
  }

  private async act(action: Parameters<CareerStore['dispatch']>[0], then?: Screen): Promise<boolean> {
    if (!this.store || this.busy) return false;
    this.busy = true;
    const r = await this.store.dispatch(action);
    this.busy = false;
    if (!this.sys.isActive()) return false;
    if (r.ok) {
      this.save = r.save;
      this.toast = r.message;
      if (then) {
        this.history.push(this.screen);
        this.screen = then;
        this.page = 0;
    this.textPage = 0;
      }
    } else this.toast = r.error;
    this.render();
    return r.ok;
  }

  private content(): { title: string; body: string; actions: Action[]; demo?: Activity; twoCol?: boolean; cards?: boolean } {
    const s = this.save;
    const sc = this.screen;
    const p = s.player;
    switch (sc.kind) {
      case 'home': {
        if (!p) return { title: 'Home Training', body: 'Create your player to start.', actions: [{ name: 'nav-create', label: 'Create Player', onClick: () => this.go({ kind: 'create' }) }] };
        // Exactly two sections. Required story tasks and progress show inside the card they belong to.
        const req = this.requiredTasks();
        const tick = (keys: readonly string[]) => req.filter((t) => keys.includes(t.key)).map((t) => `${t.short}: ${t.done ? 'done' : 'to do'}`);
        const todo = (keys: readonly string[]) => req.some((t) => keys.includes(t.key) && !t.done);
        const firstTodoTrack: Track | null = todo(['juggling']) ? 'juggling' : todo(['firstTouch', 'passing', 'learning']) ? 'ballMastery' : null;
        // One card per curriculum: phase, assigned lesson, compact progress and Continue (no chooser).
        const card = (t: Track, keys: readonly string[]): string => {
          const st = trackStatus(t, s);
          const a = st.current ? activityById(st.current.lesson.id) : undefined;
          const r = st.review ? activityById(st.review) : undefined;
          const nextDrill = firstTodoTrack === t;
          return [
            nextDrill ? `★ NEXT REQUIRED · ${HOME_SECTION_LABELS[t].toUpperCase()}` : HOME_SECTION_LABELS[t].toUpperCase(),
            `Phase ${st.phase} of 5 · ${st.phaseName}`,
            a ? `This week: ${a.title}` : 'No lesson available for your setup',
            st.core ? `Core lesson ${st.core.index} of ${st.core.of} · ${st.passed} passed` : `${st.passed} of ${st.total} passed`,
            r ? `Review: ${r.title}` : '',
            ...tick(keys),
            a ? (nextDrill ? 'START NEXT DRILL ▸' : 'CONTINUE ▸') : '',
          ].filter(Boolean).join('\n');
        };
        const reqSummary = req.length
          ? `This week: ${req.map((t) => `${t.short} ${t.done ? '✓' : '○'}`).join(' · ')}\n`
          : '';
        return {
          title: `${p.name} · Week ${s.week}`,
          body: req.length && req.every((t) => t.done)
            ? `${reqSummary}This week's Home Training drills are complete. Tap Back to story to continue.`
            : `${reqSummary}Home physical drills (separate from Driveway Dribbling). Tap ★ Next Required, watch, practise, then Log practice.`,
          cards: true,
          actions: [
            { name: 'continue-juggling', label: card('juggling', ['juggling']), on: todo(['juggling']), onClick: () => this.continueTrack('juggling') },
            { name: 'continue-ballmastery', label: card('ballMastery', ['firstTouch', 'passing', 'learning']), on: todo(['firstTouch', 'passing', 'learning']), onClick: () => this.continueTrack('ballMastery') },
          ],
        };
      }
      case 'practice':
        return {
          title: 'Home Practice',
          body: `Optional practice on your own, separate from Team Training.\nHome sessions done this week: ${s.completedSessions.length} of 3.`,
          actions: [
            { name: 'nav-sessions', label: 'My Home Sessions', onClick: () => this.go({ kind: 'sessions' }) },
            { name: 'nav-library', label: 'Browse the Training Library', onClick: () => this.go({ kind: 'library', family: null }) },
            { name: 'nav-journal', label: 'Practice Journal', onClick: () => this.go({ kind: 'journal' }) },
          ],
        };
      case 'progress':
        return {
          title: 'Progress',
          body: `Week ${s.week}. Game moments recorded this week: ${s.evidence.length}.\nOpening these pages never changes your attributes.`,
          actions: [
            { name: 'nav-review', label: 'Weekly Review', onClick: () => this.go({ kind: 'review' }) },
            { name: 'nav-practice', label: `Home practice log · ${s.completedSessions.length} of 3`, onClick: () => this.go({ kind: 'practice' }) },
            { name: 'nav-focus', label: `Home sessions plan: ${s.focusId ? focusById(s.focusId)?.label ?? 'set' : 'not set'}`, onClick: () => this.go({ kind: 'focus' }) },
            { name: 'nav-team', label: `Team Training (club) · ${s.teamTraining.some((r) => r.week === s.week) ? 'Complete' : 'Not started'}`, onClick: () => this.go({ kind: 'team' }) },
            { name: 'nav-player', label: 'Character Development', onClick: () => this.go({ kind: 'player' }) },
            ...(shouldExposeDevMenu(window.location) ? [{ name: 'nav-play', label: 'Play a 9v9 match (records game moments)', onClick: () => this.playSandbox() }] : []),
          ],
        };
      case 'create':
        return {
          title: 'Create Your Player',
          body: 'Pick a position. You will be asked for a name (plain text, up to 24 characters).\n\nYour player is the one shown as your slot in 9v9 matches: defender (H3), midfielder (H5) or forward (H8). Only that player\'s actions count as game evidence.',
          actions: POSITIONS.map((pos) => ({ name: `pos-${pos}`, label: { DEF: 'Defender', MID: 'Midfielder', FWD: 'Forward' }[pos], onClick: () => this.createPlayer(pos) })),
        };
      case 'setup': {
        const i = s.input;
        const set = (patch: Partial<typeof i>) => void this.act({ type: 'setInput', input: { ...i, ...patch } });
        return {
          title: 'Where Do You Practise?',
          body: `Only a ball is ever required. Cones, walls and targets are optional, with ball-only versions.\nMinutes per session: ${i.minutes} (a suggestion, no timer).`,
          actions: [
            { name: 'eq-ball', label: 'Ball only', on: i.equipment === 'ballOnly', onClick: () => set({ equipment: 'ballOnly' }) },
            { name: 'eq-optional', label: 'Ball + optional items', on: i.equipment === 'optional', onClick: () => set({ equipment: 'optional' }) },
            { name: 'sp-small', label: 'Small space', on: i.space === 'small', onClick: () => set({ space: 'small' }) },
            { name: 'sp-medium', label: 'Medium space', on: i.space === 'medium', onClick: () => set({ space: 'medium' }) },
            { name: 'st-indoor', label: 'Indoors', on: i.setting === 'indoor', onClick: () => set({ setting: 'indoor', striking: false }) },
            { name: 'st-outdoor', label: 'Outdoors', on: i.setting === 'outdoor', onClick: () => set({ setting: 'outdoor' }) },
            { name: 'strike', label: i.striking ? 'Safe striking area: yes' : 'Safe striking area: no', on: i.striking, onClick: () => set({ striking: !i.striking && i.setting === 'outdoor' }) },
            { name: 'min-less', label: 'Fewer minutes', onClick: () => set({ minutes: i.minutes - 2 }) },
            { name: 'min-more', label: 'More minutes', onClick: () => set({ minutes: i.minutes + 2 }) },
          ],
        };
      }
      case 'focus': {
        const ok = new Set(FOCUSES.filter((f) => workableFocuses(s.levels[f.family].level, s.input).includes(f.id)).map((f) => f.id));
        return {
          title: 'Weekly Focus',
          body: `Setup: ${s.input.space} ${s.input.setting}, ${s.input.equipment === 'ballOnly' ? 'ball only' : 'optional items'}, ${s.input.striking ? 'striking area' : 'no striking area'}.\nFocuses marked "not here" can't be practised honestly with this setup.`,
          actions: [
            { name: 'nav-setup', label: 'Change setup', onClick: () => this.go({ kind: 'setup' }) },
            ...FOCUSES.map((f) => ({
              name: `focus-${f.id}`,
              label: `${f.label} · ${LEVEL_NAMES[s.levels[f.family].level]}${ok.has(f.id) ? '' : ' (not here)'}`,
              on: s.focusId === f.id,
              onClick: () => void this.act({ type: 'chooseFocus', focusId: f.id }, { kind: 'sessions' }),
            })),
          ],
        };
      }
      case 'sessions': {
        if (!s.plan) return { title: 'My Home Sessions', body: 'Choose a weekly focus first.', actions: [{ name: 'nav-focus', label: 'Weekly Focus', onClick: () => this.go({ kind: 'focus' }) }] };
        const lines: string[] = [];
        const actions: Action[] = [];
        for (const ses of s.plan.sessions) {
          const done = s.completedSessions.includes(ses.id);
          lines.push(`Session ${ses.index + 1}${done ? ' ✓ done' : ''} · about ${ses.minutes} min`);
          ses.items.forEach((it, k) => {
            const a = activityById(it.activityId)!;
            actions.push({ name: `open-${ses.id}-${k}`, label: `S${ses.index + 1} ${it.role}: ${a.title}${it.ballOnly ? ' (ball only)' : ''}`, onClick: () => this.go({ kind: 'activity', id: a.id, sessionId: ses.id, index: k }) });
          });
        }
        const f = focusById(s.plan.focusId)!;
        const sug = levelSuggestion(s, f.family);
        if (sug) actions.unshift({ name: 'level-up', label: `Try ${LEVEL_NAMES[sug]} level next`, onClick: () => void this.act({ type: 'acceptLevel', family: f.family }) });
        return { title: `Week ${s.week}: ${f.label}`, body: `${lines.join('\n')}\nAll sessions are optional. No streaks, no timers.`, actions };
      }
      case 'library': {
        const fams = ['firstTouch', 'passing', 'dribbling', 'finishing', 'defending', 'awareness', 'juggling'] as const;
        if (!sc.family)
          return {
            title: 'Training Library',
            body: `${HOME_ACTIVITIES.length} activities in two sections: Juggling and Ball Mastery. All are original home adaptations awaiting coaching review.`,
            actions: [
              { name: 'lib-juggling', label: `Juggling (${HOME_ACTIVITIES.filter((a) => sectionOf(a) === 'juggling').length})`, onClick: () => this.go({ kind: 'library', family: 'juggling' }) },
              { name: 'lib-ballmastery', label: `Ball Mastery (${HOME_ACTIVITIES.filter((a) => sectionOf(a) === 'ballMastery').length})`, onClick: () => this.go({ kind: 'ballMastery' }) },
              { name: 'lib-drafts', label: 'Training library v1.1', onClick: () => this.go({ kind: 'drafts' }) },
            ],
          };
        return {
          title: sc.family === 'juggling' ? 'Juggling' : `Ball Mastery · ${SKILL_FAMILY_LABELS[sc.family as (typeof fams)[number]]}`,
          body: [
            sc.family === 'juggling' ? 'Your juggling ladder. Tap a step for the demonstration, then log your practice. Juggling grows no game attribute.' : 'Tap a lesson to watch the demonstration and practise.',
            ...(sc.family === 'juggling' || sc.family === 'firstTouch' || sc.family === 'passing' ? [masteryLines(s.homeLogs, sc.family).lines[0]!, masteryLines(s.homeLogs, sc.family).lines[3]!] : []),
            ...this.requiredTasks().filter((t) => t.key === sc.family).map((t) => `This week: ${t.label}: ${t.done ? 'done' : 'not done yet'}`),
          ].join('\n'),
          actions: [
            // Every lesson in this skill: the 92 originals, then the owner-approved v1.1 library and Ball Mastery designs (D68).
            // v1.1 options with a demo prototype open on its player; the rest open the regular lesson page.
            ...HOME_ACTIVITIES.filter((a) => a.skillFamilyId === sc.family).map((a) => {
              const level = a.id.startsWith(DRAFT_PREFIX) ? a.id.slice(DRAFT_PREFIX.length) : null;
              return {
                name: `act-${a.id}`,
                label: `${a.title} · ${LEVEL_NAMES[a.entryLevel]}`,
                onClick: () =>
                  level && prototypeFor(level) && sectionOf(a) !== 'ballMastery'
                    ? ((this.demoT = 0), (this.demoPaused = this.reducedMotion), this.go({ kind: 'draftLevel', id: level }))
                    : this.go({ kind: 'activity', id: a.id, sessionId: null, index: 0 }),
              };
            }),
          ],
        };
      }
      case 'ballMastery': {
        const fams = HOME_SECTIONS.ballMastery;
        const req = this.requiredTasks().filter((t) => t.key !== 'juggling');
        const due = new Set(req.filter((t) => !t.done).map((t) => t.key as string));
        const count = (fam: string) => HOME_ACTIVITIES.filter((a) => a.skillFamilyId === fam).length;
        return {
          title: 'Ball Mastery',
          body: [
            'Pick a skill, then a lesson. Each lesson shows the demonstration and Coach Code steps, and Log practice is inside it.',
            `First touch ${masteryLines(s.homeLogs, 'firstTouch').lines[0]} · Passing ${masteryLines(s.homeLogs, 'passing').lines[0]}`,
            ...req.map((t) => `This week: ${t.label}: ${t.done ? 'done' : 'not done yet'}`),
          ].join('\n'),
          actions: fams.map((fam) => ({ name: `lib-${fam}`, label: `${SKILL_FAMILY_LABELS[fam]} (${count(fam)})${due.has(fam) ? ' · this week' : ''}`, on: due.has(fam), onClick: () => this.go({ kind: 'library', family: fam }) })),
        };
      }
      case 'bmDesigns':
        return {
          title: 'Ball Mastery designs v1.0',
          body: `${BALL_MASTERY_DESIGNS.length} designs, approved by the owner. They are Ball Mastery > Dribbling lessons; BM-002 is Inside-Cut Escape. Existing lessons are unchanged.`,
          actions: BALL_MASTERY_DESIGNS.map((d) => ({ name: `bm-design-${d.id}`, label: `${d.id} ${d.title} · ${DESIGN_MATCHES[d.id]?.verdict ?? 'unmatched'}`, onClick: () => this.go({ kind: 'bmDesign', id: d.id }) })),
        };
      case 'bmDesign': {
        const d = designById(sc.id);
        if (!d) return { title: 'Ball Mastery designs', body: 'Unknown design.', actions: [] };
        const m = DESIGN_MATCHES[d.id];
        const linked = (m?.activities ?? []).map((id) => activityById(id)).filter((a): a is Activity => !!a);
        return {
          title: `${d.id} ${d.title}`,
          body: [
            `Approved by owner · ${d.evidence}. Ball Mastery > Dribbling lesson.`,
            `Coach Code: ${d.cue}`,
            ...d.phases.map((p, i) => `${i + 1}. ${p.title} (${p.contact})${p.ballAction ? `: ${p.ballAction}` : ''}`),
            `Review question: ${d.reviewQuestion}`,
            `Match: ${m ? `${m.verdict}${linked.length ? ` to ${linked.map((a) => a.title).join(', ')}` : ''}${m.draftFamilies.length ? `; overlaps draft ${m.draftFamilies.join(', ')}` : ''}. ${m.note}` : 'not matched'}`,
            `Sources: ${d.sourceIds.map((id) => `${id} ${DESIGN_SOURCES[id]?.title ?? '(missing)'}`).join('; ')}. Source video frames reviewed: ${d.frameReviewed ? 'yes' : 'no'}.`,
            `Coach approval: ${d.coachApproval ? 'yes' : 'none'}. Mirror rule: ${d.mirrorRule}`,
          ].join('\n'),
          actions: linked.map((a) => ({ name: `bm-open-${a.id}`, label: `Open ${a.title}`, onClick: () => this.go({ kind: 'activity', id: a.id, sessionId: null, index: 0 }) })),
        };
      }
      case 'reviewHub': {
        const n = LOGIC_CATALOG.scenarios.length;
        return {
          title: 'Review & Lab',
          body: [
            'Review areas for the combined preview. Nothing here changes your saved player, plan, journal or credit.',
            `Training library v1.1 and Ball Mastery designs: approved by the owner, played from Home Training.`,
            `Soccer Logic Review: ${n} research outlines, catalog only, none drives the game (goal ${SCENARIO_GOAL}+).`,
            `Coach Moments: play a 9v9 match from a link ending in ?coach.`,
            'Art Gallery: Graphics v1.1 cutscene and player art with review status; most new character/outfit art is awaiting your individual review.',
            'Story & RPG: Start → Story plays Season One weeks 1–4 (owner scripts); weeks 5–18 are empty until new text is approved. With Jungle Ball and a 5-club local league (Next Horizon not entered). Pacific Wave Cup and Lone Star International Cup: U12, coming later. Transfers are not implemented.',
          ].join('\n'),
          actions: [
            ...(__LAB__ ? [{ name: 'hub-lab', label: 'Gameplay Lab', onClick: () => this.openLab() }] : []),
            { name: 'hub-training', label: 'Training library v1.1', onClick: () => this.go({ kind: 'drafts' }) },
            { name: 'hub-ballmastery', label: 'Ball Mastery designs', onClick: () => this.go({ kind: 'bmDesigns' }) },
            { name: 'hub-logic', label: 'Soccer Logic Review', onClick: () => this.go({ kind: 'logic', group: null }) },
            { name: 'hub-art', label: 'Art Gallery (Graphics v1)', onClick: () => this.openGallery() },
            { name: 'hub-rankings', label: 'Rankings (sample season)', onClick: () => this.openRankingsSample() },
            { name: 'hub-tournament', label: 'Tournament results (samples)', onClick: () => this.openTournamentReview() },
            { name: 'hub-career', label: 'Home Training (your save)', onClick: () => this.go(this.save.player ? { kind: 'home' } : { kind: 'create' }) },
          ],
        };
      }
      case 'logic': {
        const all = LOGIC_CATALOG.scenarios;
        const status = `CATALOG ONLY · research outlines v${LOGIC_CATALOG.schemaVersion}. Switched off: ${activeLogicScenarios().length} of ${all.length} drive the game. Not linked to sources, not youth-calibrated, not game-validated. The ${SCENARIO_GOAL}+ scenario goal is ${SCENARIO_GOAL - all.length} short and is separate from home training.`;
        if (sc.group === null) {
          const groups = Object.keys(LOGIC_GROUPS) as LogicGroup[];
          return {
            title: 'Soccer Logic Review',
            body: status,
            actions: groups.map((g) => ({ name: `logic-${g}`, label: `${LOGIC_GROUPS[g]} (${all.filter((x) => x.group === g).length})`, onClick: () => this.go({ kind: 'logic', group: g }) })),
          };
        }
        const group = sc.group;
        return {
          title: `Logic · ${LOGIC_GROUPS[group]}`,
          body: status,
          actions: all.filter((x) => x.group === group).map((x) => ({ name: `logic-item-${x.id}`, label: `${x.id} ${x.original.situation}${x.auditOverride ? ' · audit fix' : ''}`, onClick: () => this.go({ kind: 'logicItem', id: x.id }) })),
        };
      }
      case 'logicItem': {
        const x = LOGIC_CATALOG.scenarios.find((y) => y.id === sc.id);
        if (!x) return { title: 'Soccer Logic Review', body: 'Unknown scenario.', actions: [] };
        const t = currentText(x);
        return {
          title: `OUTLINE · ${x.id}`,
          body: [
            'CATALOG ONLY · switched off · not tuned · no source linked yet.',
            `Situation: ${t.situation}`,
            `Cue → response: ${t.cue}`,
            `Counter: ${t.counter}`,
            ...(x.auditOverride ? [`Audit corrected this. Original cue: ${x.original.cue}. Original counter: ${x.original.counter}`] : []),
            `Needed before it can drive play: ${x.requiredBeforeActivation.join(', ').replace(/_/g, ' ')}.`,
          ].join('\n'),
          actions: [],
        };
      }
      case 'drafts': {
        if (!CURRICULUM.ok) return { title: 'Draft library', body: `Could not load the draft library (${CURRICULUM.error}). Existing activities are unaffected.`, actions: [] };
        const m = CURRICULUM.manifest;
        return {
          title: 'Training library v1.1',
          body: `${DRAFT_STATUS.toUpperCase()}. ${m.families.length} exercise families, ${m.families.length * 5} practice options, version ${m.contentVersion}. Swap an option into a scheduled Home Training session with the same focus, or log it as extra practice. Credit rules are unchanged: one per scheduled session, at most three a week, never game attributes. Coach-certified options (published: ${publishedLevels().length}).\nFamilies organize practice inside the seven skill areas; your levels do not change.\nAutomatic recommendations: ${EMPTY_STATE}`,
          actions: m.families.map((f) => ({ name: `draft-${f.id}`, label: `${f.id} ${f.title} · ${SKILL_FAMILY_LABELS[CATEGORY_SKILL_AREA[f.category]]}`, onClick: () => this.go({ kind: 'draftFamily', id: f.id }) })),
        };
      }
      case 'draftFamily': {
        const f = CURRICULUM.ok ? CURRICULUM.manifest.families.find((x) => x.id === sc.id) : undefined;
        if (!f) return { title: 'Draft library', body: 'Unknown family.', actions: [] };
        const rv = COACHING_REVIEW[f.id]!;
        const mp = FAMILY_MAPPING[f.id]!;
        return {
          title: `${f.id} ${f.title}`,
          body: [
            `Skill area: ${SKILL_FAMILY_LABELS[CATEGORY_SKILL_AREA[f.category]]}. Needs: ${f.requiredCapabilities.join(', ').replace(/_/g, ' ')}.`,
            `Coaching review (AI-assisted, open): ${rv.disposition.replace('_', ' ')}. ${rv.note}`,
            `Proposed mapping: ${mp.action}${mp.replaces.length ? ` ${mp.replaces.join(', ')} (after approval)` : ''}${mp.overlaps.length ? `; overlaps ${mp.overlaps.join(', ')} (kept)` : ''}.`,
            `Check: ${f.qualityCheck}`,
            `Limit: ${f.limitation}`,
            'The five options are alternatives, not a difficulty ladder.',
          ].join('\n'),
          actions: f.levels.map((l) => ({ name: `draft-level-${l.id}`, label: `${l.id}${this.protoShown(l.id) ? ' · demo prototype' : ''}`, onClick: () => ((this.demoT = 0), (this.demoPaused = this.reducedMotion), this.go({ kind: 'draftLevel', id: l.id })) })),
        };
      }
      case 'draftLevel': {
        const m = CURRICULUM.ok ? CURRICULUM.manifest : null;
        const f = m?.families.find((x) => x.levels.some((l) => l.id === sc.id));
        const l = f?.levels.find((x) => x.id === sc.id);
        if (!m || !f || !l) return { title: 'Draft library', body: 'Unknown option.', actions: [] };
        // Ball Mastery prototypes are top-down sketches whose contact is not checked: hidden here too (D69 gate).
        const proto = this.protoShown(l.id) ? prototypeFor(l.id) : undefined;
        const claims = m.claims.filter((c) => l.claimIds.includes(c.id));
        // Lesson first; the evidence and prototype notes open with More tips.
        const body = [
          `Counts toward ${SKILL_FAMILY_LABELS[CATEGORY_SKILL_AREA[f.category]]}.`,
          `Setup: ${l.setup}`,
          ...(prototypeFor(l.id) && !proto ? [GATED_NOTE] : []),
          ...l.steps.map((x, i) => `${i + 1}. ${x}`),
          `Foot: ${l.footMode}`,
          `Stop: ${m.safety.stopRule}`,
          ...(this.teachTips
            ? [
                l.prerequisites.length ? `Comfortable first with: ${l.prerequisites.join(', ')}` : 'No prerequisite option.',
                `Evidence: ${claims.map((c) => `${c.id} ${c.type.replace(/_/g, ' ')}`).join('; ')}`,
                proto ? `Demo prototype, not final. Open: ${proto.blockers.join(' ')}` : 'No demo yet (specification only).',
              ]
            : []),
        ].join('\n');
        const actions: Action[] = proto
          ? [
              { name: 'demo-side', label: `Foot: ${this.demoSide} (switch)`, onClick: () => ((this.demoSide = this.demoSide === 'right' ? 'left' : 'right'), (this.demoT = 0), this.render()) },
              { name: 'demo-pause', label: this.demoPaused ? 'Play' : 'Pause', onClick: () => ((this.demoPaused = !this.demoPaused), this.render()) },
              { name: 'demo-slow', label: this.demoSpeed < 1 ? 'Normal speed' : 'Slow', on: this.demoSpeed < 1, onClick: () => ((this.demoSpeed = this.demoSpeed < 1 ? 1 : 0.4), this.render()) },
              { name: 'demo-step', label: 'Next step', onClick: () => this.stepDemo(proto) },
              { name: 'demo-replay', label: 'Replay', onClick: () => ((this.demoT = 0), this.render()) },
            ]
          : [];
        actions.unshift({ name: 'draft-log', label: 'Log practice', onClick: () => this.openLog(draftActivityId(l.id), null) });
        actions.push({ name: 'teach-tips', label: this.teachTips ? 'Hide tips' : 'More tips', on: this.teachTips, onClick: () => ((this.teachTips = !this.teachTips), this.render()) });
        return { title: activityById(draftActivityId(l.id))?.title ?? f.title, body, actions };
      }
      case 'activity': {
        const a = activityById(sc.id)!;
        const it = sc.sessionId ? s.plan?.sessions.find((x) => x.id === sc.sessionId)?.items[sc.index] : undefined;
        const variant = it?.variantId ? a.variants.find((v) => v.id === it.variantId) : undefined;
        const useBallOnly = it?.ballOnly && a.ballOnly;
        const viewer = this.isViewer(a);
        const links = designsFor(a.id);
        const gated = !this.demoChecked(a);
        const lesson = viewer && !useBallOnly && !gated ? teachingFor(a.id) : undefined;
        const side = sideLessonFor(a.id);
        if (side) {
          const tips = [`Looks right when: ${a.success}`, `Easier: ${a.easier}  Harder: ${a.harder}`, `Needs: ball, ${a.space} space.`, `Source: ${a.sourceNote}`, ...(side.kind === 'inside' ? ['Foot detail: both boots and the ball seen from above, from the same moment.'] : [])];
          const body = [`${this.taskLine(a)}COACH CODE: ${a.cue}`, side.titles.map((t, i) => `${i + 1}. ${t}`).join('\n'), `Common mistake: ${a.mistake.mistake}\nFix: ${a.mistake.correction}`, ...(this.teachTips ? tips : [])].join('\n');
          const actions: Action[] = [
            { name: 'demo-pause', label: this.demoPaused ? 'Play' : 'Pause', onClick: () => (this.demoPaused && this.demoT >= sideLength(side) && (this.demoT = 0), (this.demoPaused = !this.demoPaused), this.render()) },
            { name: 'demo-step', label: 'Step', onClick: () => ((this.demoPaused = true), (this.demoT = nextBeat(sideStarts(side), this.demoT, sideLength(side))), this.render()) },
            { name: 'demo-half', label: this.demoSpeed < 1 ? '0.5× (on)' : '0.5×', on: this.demoSpeed < 1, onClick: () => ((this.demoSpeed = this.demoSpeed < 1 ? 1 : 0.5), this.render()) },
            { name: 'demo-replay', label: 'Replay', onClick: () => ((this.demoT = 0), (this.demoPaused = false), this.render()) },
            { name: 'foot-right', label: 'Right foot first', on: this.teachFoot === 'right', onClick: () => ((this.teachFoot = 'right'), (this.demoT = 0), this.render()) },
            { name: 'foot-left', label: 'Left foot first', on: this.teachFoot === 'left', onClick: () => ((this.teachFoot = 'left'), (this.demoT = 0), this.render()) },
            { name: 'log-open', label: sc.sessionId ? 'Log this session' : 'Log practice', onClick: () => this.openLog(a.id, sc.sessionId) },
            ...this.lessonActions(a),
            { name: 'teach-tips', label: this.teachTips ? 'Hide tips' : 'More tips', on: this.teachTips, onClick: () => ((this.teachTips = !this.teachTips), this.render()) },
          ];
          return { title: a.title, body, actions, demo: a, twoCol: true };
        }
        if (lesson) {
          const tips = [
            `Looks right when: ${a.success}`,
            `Easier: ${a.easier}  Harder: ${a.harder}`,
            variant ? `This week's change: ${variant.change}` : '',
            `Needs: ball, ${a.space} space.`,
            `Source: ${a.sources.map((r) => SOURCES[r.id].title).join('; ') || a.sourceNote}.`,
          ].filter(Boolean);
          const tbody = [`${this.taskLine(a)}COACH CODE: ${a.cue}`, `1. ${a.steps[0]}\n2. ${a.steps[1]}\n3. ${a.steps[2]}`, `Common mistake: ${a.mistake.mistake}\nFix: ${a.mistake.correction}`, ...(this.teachTips ? tips : [])].join('\n');
          const tactions: Action[] = [
            { name: 'demo-pause', label: this.demoPaused ? 'Play' : 'Pause', onClick: () => (this.demoPaused && this.demoT >= lessonLength(lesson) && (this.demoT = 0), (this.demoPaused = !this.demoPaused), this.render()) },
            { name: 'demo-step', label: 'Step', onClick: () => ((this.demoPaused = true), (this.demoT = nextBeat(phaseStarts(lesson), this.demoT, lessonLength(lesson))), this.render()) },
            { name: 'demo-half', label: this.demoSpeed < 1 ? '0.5× (on)' : '0.5×', on: this.demoSpeed < 1, onClick: () => ((this.demoSpeed = this.demoSpeed < 1 ? 1 : 0.5), this.render()) },
            { name: 'demo-replay', label: 'Replay', onClick: () => ((this.demoT = 0), (this.demoPaused = false), this.render()) },
            { name: 'foot-right', label: 'Right foot', on: this.teachFoot === 'right', onClick: () => ((this.teachFoot = 'right'), (this.demoT = 0), this.render()) },
            { name: 'foot-left', label: 'Left foot', on: this.teachFoot === 'left', onClick: () => ((this.teachFoot = 'left'), (this.demoT = 0), this.render()) },
            { name: 'log-open', label: sc.sessionId ? 'Log this session' : 'Log practice', onClick: () => this.openLog(a.id, sc.sessionId) },
            ...this.lessonActions(a),
            { name: 'teach-tips', label: this.teachTips ? 'Hide tips' : 'More tips', on: this.teachTips, onClick: () => ((this.teachTips = !this.teachTips), this.render()) },
          ];
          return { title: a.title, body: tbody, actions: tactions, demo: a, twoCol: true };
        }
        // Lesson first (Coach Code, steps, one fix); the reference detail opens with More tips.
        const lessonTips = [
          `Looks right when: ${a.success}`,
          `Easier: ${a.easier}  Harder: ${a.harder}`,
          `Needs: ball${a.equipment.optional.length ? ` (optional: ${a.equipment.optional.join(', ')})` : ''}, ${a.space} space${a.strikingArea ? ', safe outdoor striking area' : ''}.`,
          `Limits: ${a.limitations.join(' ')}`,
          `Source: ${a.sources.map((r) => SOURCES[r.id].title).join('; ') || a.sourceNote}. ${a.sourceNote}`,
          `Review: coaching ${a.review.coaching}.`,
          ...links.map(({ design: d, match: m }) => `Ball Mastery design ${d.id} ${d.title}: ${m.verdict === 'equivalent' ? 'same move as this lesson' : 'similar move, its own lesson in Dribbling'}. Sources: ${d.sourceIds.map((id) => DESIGN_SOURCES[id]?.title ?? id).join('; ')}.`),
        ];
        const body = [
          `${this.taskLine(a)}COACH CODE: ${a.cue}`,
          ...(gated ? [GATED_NOTE] : []),
          a.objective,
          useBallOnly ? `Ball-only version: ${a.ballOnly!.objective} ${a.ballOnly!.steps}` : `1. ${a.steps[0]}\n2. ${a.steps[1]}\n3. ${a.steps[2]}`,
          variant ? `This week's change: ${variant.change}` : '',
          `Common mistake: ${a.mistake.mistake}\nFix: ${a.mistake.correction}`,
          ...(this.teachTips ? lessonTips : []),
        ]
          .filter(Boolean)
          .join('\n');
        const actions: Action[] = [];
        if (!gated && this.hasPlayback(a))
          actions.push(
            { name: 'demo-pause', label: this.demoPaused ? 'Play' : 'Pause', onClick: () => ((this.demoPaused = !this.demoPaused), this.render()) },
            { name: 'demo-step', label: 'Step', onClick: () => ((this.demoPaused = true), (this.demoT = nextBeat(viewer ? demoBeats(a) : stepBeats(a), this.demoT, demoLength(a))), this.render()) },
            { name: 'demo-half', label: this.demoSpeed < 1 ? '0.5× (on)' : '0.5×', on: this.demoSpeed < 1, onClick: () => ((this.demoSpeed = this.demoSpeed < 1 ? 1 : 0.5), this.render()) },
            { name: 'demo-replay', label: 'Replay', onClick: () => ((this.demoT = 0), (this.demoPaused = false), this.render()) },
          );
        actions.push({ name: 'log-open', label: sc.sessionId ? 'Log this session' : 'Log practice', onClick: () => this.openLog(a.id, sc.sessionId) });
        actions.push(...this.lessonActions(a));
        actions.push({ name: 'teach-tips', label: this.teachTips ? 'Hide tips' : 'More tips', on: this.teachTips, onClick: () => ((this.teachTips = !this.teachTips), this.render()) });
        if (sc.sessionId && s.plan && !s.completedSessions.includes(sc.sessionId))
          for (const alt of substitutes(s.plan, sc.sessionId, sc.index).slice(0, 3))
            actions.push({ name: `swap-${alt.id}`, label: `Swap for ${alt.title}`, onClick: () => void this.act({ type: 'substitute', sessionId: sc.sessionId!, index: sc.index, activityId: alt.id }, { kind: 'activity', id: alt.id, sessionId: sc.sessionId, index: sc.index }) });
        if (!gated && sheetBeats(a))
          actions.push(
            { name: 'demo-slow', label: this.demoSpeed < 1 ? 'Normal speed' : 'Slow', on: this.demoSpeed < 1, onClick: () => ((this.demoSpeed = this.demoSpeed < 1 ? 1 : 0.4), this.render()) },
            { name: 'demo-miss', label: this.demoMiss ? 'Show the catch' : 'Show a miss', on: this.demoMiss, onClick: () => ((this.demoMiss = !this.demoMiss), (this.demoT = 0), this.render()) },
            { name: 'demo-replay', label: 'Replay', onClick: () => ((this.demoT = 0), this.render()) },
          );
        return { title: a.title, body, actions, ...(gated ? {} : { demo: a }) };
      }
      case 'log': {
        const a = activityById(sc.id)!;
        const d = this.draft!;
        const set = (patch: Partial<Draft>) => {
          Object.assign(d, patch);
          this.render();
        };
        return {
          title: `Log: ${a.title}`,
          body: `Your own record of the practice. Logged practices count toward this week's home training and its growth.\nPersonal best (${a.personalBestLabel ?? 'none'}): ${d.personalBest ?? '-'}\nReflection: ${d.reflection || '-'}`,
          actions: [
            { name: 'log-complete', label: 'Complete', onClick: () => void this.complete(a, sc.sessionId) },
            ...(['done', 'partly', 'skipped'] as const).map((c) => ({ name: `c-${c}`, label: { done: 'Did it', partly: 'Did some', skipped: 'Skipped' }[c], on: d.completion === c, onClick: () => set({ completion: c }) })),
            ...(['learning', 'improving', 'comfortable'] as const).map((r) => ({ name: `r-${r}`, label: r[0]!.toUpperCase() + r.slice(1), on: d.rating === r, onClick: () => set({ rating: r }) })),
            ...(['left', 'right', 'both'] as const).map((f) => ({ name: `f-${f}`, label: `Foot: ${f}`, on: d.foot === f, onClick: () => set({ foot: f }) })),
            { name: 'easier', label: d.easier ? 'Used the easier version: yes' : 'Used the easier version: no', on: d.easier, onClick: () => set({ easier: !d.easier }) },
            ...(a.personalBestLabel ? [{ name: 'pb', label: 'Personal best…', onClick: () => this.askPb() }] : []),
            { name: 'note', label: 'Reflection…', onClick: () => this.askNote() },
          ],
        };
      }
      case 'journal': {
        const rows = s.journal.slice(-12).reverse().map((j) => `W${j.week} ${activityById(j.activityId)?.title ?? j.activityId}: ${j.completion}${j.rating ? `, ${j.rating}` : ''}${j.credited ? ' (credit)' : j.sessionId ? '' : ' (extra)'}${j.reflection ? ` · “${j.reflection}”` : ''}`);
        return {
          title: 'Practice Journal',
          body: rows.length ? rows.join('\n') : 'Nothing logged yet.',
          actions: [
            { name: 'export', label: 'Export save', onClick: () => void this.exportSave() },
            { name: 'import', label: 'Import save…', onClick: () => void this.importSave() },
          ],
        };
      }
      case 'review': {
        const last = s.history.at(-1);
        const sug = last?.suggestedFocus ? focusById(last.suggestedFocus)?.label : null;
        const outcome = last ? last.outcomes.map((o) => `${o.reason}`).join('\n') : 'No week reviewed yet.';
        return {
          title: `Weekly Review${last ? ` · Week ${last.week}` : ''}`,
          body: [
            `This week so far: ${s.completedSessions.length}/3 home sessions (self-reported), ${s.evidence.length} game moments (observed in matches).`,
            last ? `\nLast review — Self-reported practice: ${last.sessionsCompleted} sessions, ${last.extraLogged} extra logs; felt comfortable ${last.ratings.comfortable}x.` : '',
            last ? `Demonstrated in play: ${last.evidenceCount} moments${last.missedEvents ? ` (${last.missedEvents} events missed and not counted)` : ''}.` : '',
            `Character changes and reasons:\n${outcome}`,
            sug ? `Suggested next focus: ${sug}` : '',
            'Physical skill is not assessed by this game.',
          ]
            .filter(Boolean)
            .join('\n'),
          // Opened from the story, the story closes the week (StoryScene.closeWeek), so it cannot be finished here.
          actions:
            this.returnTo === 'story'
              ? []
              : drivewayDue(s.driveway, s.week)
                ? [{ name: 'review-driveway', label: "Complete this week's Driveway Dribbling", onClick: () => this.scene.start(SceneKeys.Driveway, { returnTo: 'career', careerData: {} }) }]
                : [{ name: 'end-week', label: `Finish Week ${s.week}`, onClick: () => void this.act({ type: 'endWeek' }) }],
        };
      }
      case 'team': {
        if (!p) return { title: 'Team Training', body: 'No player yet.', actions: [] };
        if (!(shouldExposeDebug(window.location) && new URLSearchParams(window.location.search).has('ttProposals'))) {
          // Current release: one coach-approved All36 scenario per week (Sessions A–C are kept for later, not shown).
          const w = weeklyProgress(s);
          const a = w.assignment;
          if (!a) return { title: `Team Training · Week ${s.week}`, body: `Week ${s.week} has no approved Team Training scenario for ${p.position}. Nothing can be played or counted.`, actions: [] };
          const credit = w.credited && w.record ? describeChanges(w.record.changes) : w.countedElsewhere ? 'this week was already counted; runs are practice' : 'none yet';
          return {
            title: `Weekly Team Training · Week ${s.week}`,
            body: [
              `Scenario: ${a.title}${shouldExposeDebug(window.location) ? ` (${a.situationId})` : ''}`,
              `Tactical topic: ${a.topic}`,
              `Your role: ${ROLE_NAME[a.role] ?? a.role}${a.reinforces ? ` · reinforcement of week ${a.reinforces}` : ''}`,
              `Status: ${w.completed ? 'Complete' : 'Not started'}`,
              `Best mastery: ${w.best ? w.best.band : '—'}`,
              `Growth this week: ${credit}`,
              '',
              'One coach-approved scenario this week. Finishing it once counts the week, whatever your answer. Playing again can raise your best but never counts twice.',
            ].join('\n'),
            actions: [{ name: 'tt-weekly', label: w.completed ? 'Play again (practice)' : 'Start Weekly Team Training', onClick: () => this.playWeekly() }],
          };
        }
        const rec = s.teamTraining.find((r) => r.week === s.week);
        const role = ROLE_CHOICES[p.position][0]!;
        const proposals = shouldExposeDebug(window.location) && new URLSearchParams(window.location.search).has('ttProposals');
        const slots = TT12_SLOTS.map((slot) => {
          const id = sessionId(1, s.week, slot);
          const done = s.tt12.some((r) => r.week === s.week && r.slot === slot && r.credited);
          const gate = scoredSession(id, role);
          const open = gate.ok || (proposals && routePlan(id, role) !== null);
          const sess = sessions.find((x) => x.id === id);
          return { slot, id, done, open, sess };
        });
        // A week graded by the old Team Training match has no credited sessions, and new runs there are practice only.
        const legacy = !!rec && !slots.some((x) => x.done);
        const status = (x: (typeof slots)[number]): string => (x.done ? 'Completed' : !x.open ? 'Waiting for tactical review · not counted' : legacy ? 'Week already counted · practice only' : 'Not started');
        const rows = slots.map((x) => `Session ${x.slot} · ${x.sess?.theme ?? x.id} · ${status(x)}\n   ${x.sess?.objective ?? ''}`);
        return {
          title: `Team Training · Week ${s.week}`,
          body: [
            ...rows,
            slots.every((x) => !x.open)
              ? '\nNo session this week has an approved tactical scene yet, so none can be played or counted. Each situation must be traced to the 9v9 Tactical Library and signed off by Coach Cody first. Nothing has been recorded.'
              : rec
              ? `\nWeek ${s.week} is complete: ${describeChanges(rec.changes)}. Playing a session again is practice only.`
              : '\nComplete Sessions A, B and C to finish the week. Each session is a set of tactical moments on the half-field: Coach Code sets it up, the play freezes and you choose with the answer buttons. Leaving early counts nothing.',
          ].join('\n'),
          actions: slots.map((x) => ({ name: `tt12-${x.slot}`, label: `Session ${x.slot}${x.done ? ' · completed' : !x.open ? ' · waiting for review' : legacy ? ' · practice' : ''}`, onClick: () => { if (x.open) this.playTactical(x.slot); } })),
        };
      }
      case 'player': {
        if (!p) return { title: 'Character Development', body: 'No player yet.', actions: [] };
        const rows = ATTRIBUTES.map((a) => `${ATTRIBUTE_LABELS[a]}: ${p.attributes[a]} / ${p.potential[a]}\n   grows from: ${ATTRIBUTE_EVIDENCE[a]}`);
        return { title: `${p.name} (${p.position})`, body: rows.join('\n'), actions: [] };
      }
    }
  }

  private playWeekly(): void {
    if (this.navigating) return;
    this.navigating = true;
    this.scene.start(SceneKeys.Weekly, this.returnTo === 'story' ? { returnTo: 'story' as const } : {});
  }

  private playTactical(slot: Tt12Slot): void {
    if (this.navigating) return;
    this.navigating = true;
    this.scene.start(SceneKeys.Tactical, { slot, ...(this.returnTo === 'story' ? { returnTo: 'story' as const } : {}) });
  }

  private playSandbox(): void {
    if (this.navigating) return;
    this.navigating = true;
    this.scene.start(SceneKeys.Formation, { career: true });
  }

  private createPlayer(position: Position): void {
    const name = window.prompt('Player name (plain text, up to 24 characters)', 'Player') ?? '';
    void this.act({ type: 'createPlayer', id: `career-${Date.now().toString(36)}`, name, position }, { kind: 'setup' });
  }

  private openLog(id: string, sessionId: string | null): void {
    const rnd = Math.floor(Math.random() * 1e9).toString(36);
    this.draft = { completionId: `c-${Date.now().toString(36)}-${rnd}`, completion: 'done', rating: null, foot: null, easier: false, personalBest: null, reflection: '' };
    this.go({ kind: 'log', id, sessionId });
  }

  private askPb(): void {
    const v = window.prompt('Personal best (a whole number)', '');
    if (v === null || !this.draft) return;
    const n = Number(v);
    this.draft.personalBest = Number.isInteger(n) && n >= 0 && n <= 9999 ? n : null;
    this.toast = this.draft.personalBest === null ? 'Personal best must be a whole number 0-9999.' : '';
    this.render();
  }

  private askNote(): void {
    const v = window.prompt('Short reflection (up to 200 characters)', this.draft?.reflection ?? '');
    if (v === null || !this.draft) return;
    this.draft.reflection = v.slice(0, 200);
    this.render();
  }

  private requiredTasks(): readonly HomeTask[] {
    return this.storyWeek === null ? [] : homeTasks(weekAssignments(this.save, this.storyWeek));
  }

  private taskScreen(t: HomeTask): Screen {
    return this.lessonScreen(t.key === 'juggling' ? 'juggling' : 'ballMastery');
  }

  /** The track's assigned lesson, or Home when every lesson is complete. */
  private lessonScreen(t: Track): Screen {
    const id = trackStatus(t, this.save).current?.lesson.id;
    return id ? { kind: 'activity', id, sessionId: null, index: 0 } : { kind: 'home' };
  }

  private continueTrack(t: Track): void {
    this.demoT = 0;
    this.demoPaused = this.reducedMotion;
    const next = this.lessonScreen(t);
    if (next.kind !== 'activity') return this.go(next);
    void this.act({ type: 'lessonViewed', activityId: next.id }, next).then((ok) => ok || this.go(next));
  }

  /** Curriculum position and the assigned practice task, above the Coach Code. */
  private taskLine(a: Activity): string {
    const l = curriculumLesson(a.id);
    if (!l) return '';
    const st = lessonStatus(l, this.save);
    const spec = l.ladder ? specFor(l.ladder.skill, l.ladder.phase) : null;
    const task = spec ? `${spec.what} Log your scores: ${spec.record.toLowerCase()}.` : 'Practise it, then tap Log practice.';
    const target = st.targetMet === null ? '' : st.targetMet ? ' · ladder target met' : ' · ladder target not met yet';
    const where = l.coreWeek ? `CORE LESSON ${l.coreWeek} OF ${CORE_PATHWAY.length}` : `PHASE ${l.phase}`;
    const cp = l.checkpoint;
    const check =
      cp.status !== 'approved'
        ? 'CHECKPOINT: waiting for a coach-approved target, so this lesson cannot be passed yet.'
        : `CHECKPOINT: ${cp.target}. Both feet. Correct technique and control every time.${st.passed ? `\nPlayer-reported completion (week ${st.reportedWeek}). Coach verification: not yet.` : ''}`;
    return `${where}\nPRACTICE TASK: ${task}\nPractices logged: ${st.practices}${target}\n${check}\n`;
  }

  /** Curriculum lessons only: report the checkpoint (when allowed) and change the saved practice setup. */
  private lessonActions(a: Activity): Action[] {
    if (!curriculumLesson(a.id)) return [];
    const out: Action[] = [];
    if (!checkpointBlock(this.save, a.id))
      out.push({ name: 'checkpoint-report', label: 'I met the checkpoint', onClick: () => void this.act({ type: 'checkpoint', id: `cp-${Date.now().toString(36)}`, activityId: a.id }) });
    out.push({ name: 'nav-setup', label: 'Practice setup', onClick: () => this.go({ kind: 'setup' }) });
    return out;
  }

  private async complete(a: Activity, sessionId: string | null): Promise<void> {
    const d = this.draft;
    if (!d) return;
    const before = this.requiredTasks().filter((t) => !t.done).map((t) => t.key);
    const it = sessionId ? this.save.plan?.sessions.find((x) => x.id === sessionId)?.items.find((x) => x.activityId === a.id) : undefined;
    const ok = await this.act(
      {
        type: 'log',
        entry: { id: d.completionId, sessionId, activityId: a.id, variantId: it?.variantId ?? null, contentVersion: a.version, completion: d.completion, rating: d.rating, foot: d.foot, personalBest: d.personalBest, reflection: d.reflection, easier: d.easier },
      },
      sessionId ? { kind: 'sessions' } : this.storyWeek !== null ? { kind: 'home' } : { kind: 'journal' },
    );
    const ticked = this.requiredTasks().filter((t) => t.done && before.includes(t.key));
    if (ok && ticked.length) {
      this.toast = `Saved. ${ticked.map((t) => t.label).join(' and ')}: done for this week.`;
      this.render();
    }
  }

  private async exportSave(): Promise<void> {
    if (!this.store) return;
    const text = await this.store.exportText();
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `soccermaster-career-week${this.save.week}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.toast = 'Save exported.';
    this.render();
  }

  private async importSave(): Promise<void> {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file || !this.store) return;
      if (file.size > 400_000) {
        this.toast = 'Import refused: file is too large.';
        this.render();
        return;
      }
      const r = await this.store.importText(await file.text());
      this.toast = r.ok ? 'Imported.' : r.error;
      if (r.ok) this.save = r.save;
      this.render();
    };
    input.click();
  }

  private render(): void {
    if (!this.title?.active) return;
    const width = this.scale.width;
    const height = this.scale.height;
    const portrait = orientationOf({ width, height }) === 'portrait';
    const c = this.content();
    const g = this.bg;
    g.clear();
    const useHubArt = this.screen.kind === 'home';
    if (useHubArt) this.ensureHomeHubArt();
    const showHubArt = useHubArt && this.homeHubBg !== null && this.textures.exists(SCREEN_ART.homeHub.key);
    if (this.homeHubBg) {
      if (showHubArt) {
        const k = Math.max(width / this.homeHubBg.width, height / this.homeHubBg.height);
        this.homeHubBg.setScale(k).setPosition(width / 2, height / 2).setVisible(true);
      } else {
        this.homeHubBg.setVisible(false);
      }
    }
    if (showHubArt) {
      g.fillStyle(0x0d1729, 0.56).fillRoundedRect(10, 10, width - 20, height - 20, 18);
      g.lineStyle(3, PALETTE.mustard, 0.85).strokeRoundedRect(10, 10, width - 20, height - 20, 18);
      this.title.setColor(CSS.cream);
      this.body.setColor(CSS.cream);
    } else {
      g.fillStyle(PALETTE.sand, 1).fillRect(0, 0, width, height);
      g.fillStyle(PALETTE.cream, 1).fillRoundedRect(8, 8, width - 16, height - 16, 18);
      g.lineStyle(4, PALETTE.ink, 1).strokeRoundedRect(8, 8, width - 16, height - 16, 18);
      this.title.setColor(CSS.ink);
      this.body.setColor(CSS.ink);
    }
    const base = Math.max(13, Math.min(portrait ? width * 0.04 : height * 0.04, 20));
    this.title.setText(c.title).setFontSize(Math.round(base * 1.45)).setPosition(width / 2, 18).setWordWrapWidth(width - 40);

    const navH = Math.max(48, Math.round(base * 2.8));
    const top = this.title.y + this.title.displayHeight + 10;
    const demoOn = (!!c.demo && this.screen.kind === 'activity') || (this.screen.kind === 'draftLevel' && this.protoShown(this.screen.id));
    const contentW = portrait ? width - 40 : (width - 48) / 2;
    let bodyX = 20;
    let bodyY = top;
    let colX = 20;
    let colY = top;
    if (demoOn) {
      const dh = portrait ? Math.min(height * 0.27, (width - 40) * 0.62) : Math.min(height * 0.32, contentW * 0.6);
      this.demoRect = { x: 20, y: top, w: portrait ? width - 40 : contentW, h: dh };
      bodyY = top + dh + 8;
    } else this.demoRect = null;
    this.demoG.clear();
    this.demoBall.clear();
    this.demoImg.setVisible(false);
    this.demoZoom.setVisible(false);
    this.demoZoomBall.clear();
    for (const i of [...this.sideImgs, ...this.topLabels]) i.setVisible(false);
    if (!demoOn) this.demoCaption?.setVisible(false);
    this.demoInset?.setVisible(false);
    if (!portrait) {
      colX = 28 + contentW;
      colY = top;
    }
    const bodySize = Math.round(base * 0.82);
    this.body.setFontSize(bodySize).setPosition(bodyX, bodyY).setWordWrapWidth(contentW).setText(c.body);
    if (portrait) colY = Math.min(this.body.y + this.body.displayHeight + 10, height * 0.62);
    // Shorten overly long text so buttons stay reachable. (setCrop on a high-resolution Text crops in
    // texture pixels and draws it magnified, so whole wrapped lines are dropped instead.)
    // Landscape body text stops above the toast, so a saved message never covers the lesson.
    const toastH = this.toast ? this.note.setFontSize(Math.round(base * 0.85)).setWordWrapWidth(width - 40).setText(this.toast).height : 0;
    const maxBodyBottom = portrait ? colY - 6 : height - navH - 20 - (toastH ? toastH + 4 : 0);
    const maxBodyH = Math.max(0, maxBodyBottom - this.body.y);
    this.textPages = 1;
    if (this.body.displayHeight > maxBodyH) {
      // Long text is split into whole-line pages with a "More text" button, so every field stays reachable.
      const lines = this.body.getWrappedText(c.body);
      let per = Math.max(1, Math.floor(maxBodyH / (this.body.displayHeight / Math.max(1, lines.length))));
      for (;;) {
        this.textPages = Math.ceil(lines.length / per);
        this.textPage = Math.min(this.textPage, this.textPages - 1);
        this.body.setText(lines.slice(this.textPage * per, this.textPage * per + per).join('\n'));
        if (per === 1 || this.body.displayHeight <= maxBodyH) break;
        per--;
      }
    }
    const actions: Action[] =
      this.textPages > 1
        ? [{ name: 'text-more', label: `More text (${this.textPage + 1}/${this.textPages})`, onClick: () => ((this.textPage = (this.textPage + 1) % this.textPages), this.render()) }, ...c.actions]
        : c.actions;

    for (const b of this.buttons) b.destroy();
    this.buttons = [];
    this.cardLabels = c.cards ? c.actions.map((a) => a.label) : [];
    const gap = 8;
    const areaH = height - navH - 24 - colY;
    const btnH = c.cards ? Math.round(Math.max(base * 4.6, Math.min(base * 7.5, (areaH - gap) / 2))) : Math.max(44, Math.round(base * 2.4));
    const perCol = Math.max(1, Math.floor((areaH + gap) / (btnH + gap)));
    const cols = c.cards ? 1 : portrait ? (contentW > 420 || (c.twoCol && contentW >= 300) ? 2 : 1) : actions.length > perCol && contentW >= 340 ? 2 : 1;
    const perPage = Math.max(1, perCol * cols - (actions.length > perCol * cols ? 1 : 0));
    const pages = Math.max(1, Math.ceil(actions.length / perPage));
    this.page = Math.min(this.page, pages - 1);
    const shown = actions.slice(this.page * perPage, this.page * perPage + perPage);
    if (pages > 1) shown.push({ name: 'more', label: `More (${this.page + 1}/${pages})`, onClick: () => ((this.page = (this.page + 1) % pages), this.render()) });
    const bw = (contentW - gap * (cols - 1)) / cols;
    const font = Math.round(Math.max(13, Math.min(base * 0.85, 18)));
    shown.forEach((a, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const b = new Button(this, colX + col * (bw + gap) + bw / 2, colY + row * (btnH + gap) + btnH / 2, { name: a.name, label: a.label, width: bw, height: btnH, fontSize: c.cards ? Math.round(font * 1.05) : font, onClick: a.onClick });
      if (a.on) b.setFill(PALETTE.mustard, PALETTE.mustardDark);
      this.buttons.push(b);
    });
    const doneForWeek = this.returnTo === 'story' && this.save.player !== null && this.requiredTasks().length > 0 && this.requiredTasks().every((t) => t.done);
    const menu: Action = { name: 'career-menu', label: this.returnTo === 'story' ? (doneForWeek ? 'Back to story ✓' : 'Back to story') : 'Menu', on: doneForWeek, onClick: () => this.menu() };
    // Home Training itself keeps one way out; other screens also get Back and Training Home.
    const nav: Action[] =
      this.screen.kind === 'home' && this.save.player
        ? [
            {
              name: 'play-driveway',
              label: drivewayDue(this.save.driveway, this.save.week) ? 'Driveway Dribbling ▸' : 'Driveway Dribbling ✓',
              onClick: () => this.scene.start(SceneKeys.Driveway, { returnTo: 'career', careerData: { ...(this.returnTo ? { returnTo: this.returnTo } : {}), ...(this.storyWeek !== null ? { week: this.storyWeek } : {}) } }),
            },
            menu,
          ]
        : [
            { name: 'career-back', label: 'Back', onClick: () => this.back() },
            { name: 'career-home', label: 'Training Home', onClick: () => (this.history = [], (this.screen = this.save.player ? { kind: 'home' } : { kind: 'create' }), this.render()) },
            menu,
          ];
    const nw = (width - 40 - gap * (nav.length - 1)) / nav.length;
    nav.forEach((a, i) => {
      const b = new Button(this, 20 + i * (nw + gap) + nw / 2, height - 16 - navH / 2, { name: a.name, label: a.label, width: nw, height: navH, fontSize: font, onClick: a.onClick, fill: a.on ? PALETTE.mustard : PALETTE.blue, fillPressed: a.on ? PALETTE.mustardDark : PALETTE.blueDark });
      this.buttons.push(b);
    });
    this.note.setFontSize(Math.round(base * 0.85)).setPosition(width / 2, height - navH - 22).setWordWrapWidth(width - 40).setText(this.toast).setDepth(5);
    if (this.toast) this.note.setBackgroundColor(CSS.cream);
    if (demoOn) this.drawDemo();
  }

  /** Programmatic, original demonstration. Footwork uses still frames; ground paths animate. */
  private drawDemo(): void {
    const r = this.demoRect;
    const s = this.screen;
    if (r && s.kind === 'draftLevel') return this.protoShown(s.id) ? this.drawDraftDemo(s.id) : undefined;
    if (!r || s.kind !== 'activity') return;
    const a = activityById(s.id);
    if (!a) return;
    this.demoZoom.setVisible(false);
    this.demoZoomBall.clear();
    for (const i of [...this.sideImgs, ...this.topLabels]) i.setVisible(false);
    const g = this.demoG;
    g.clear();
    g.fillStyle(PALETTE.grassLight, 1).fillRoundedRect(r.x, r.y, r.w, r.h, 12);
    g.lineStyle(3, PALETTE.ink, 1).strokeRoundedRect(r.x, r.y, r.w, r.h, 12);
    const d = a.demo;
    const unit = Math.min(r.w / 10, r.h / 6);
    // Moving demos inset the practice area by the protagonist's half-width and height, so no route endpoint clips the sprite.
    const bodyH = pathBodyHeight(unit, r.h);
    const mx = d0(a) ? SPRITE_CELL.width * 0.4 * (bodyH / SPRITE_CELL.bodyHeight) : 10;
    const top = d0(a) ? bodyH + 4 : 8;
    const sx = (x: number) => r.x + mx + (x / 10) * (r.w - 2 * mx);
    const sy = (y: number) => r.y + top + (y / 6) * (r.h - top - (d0(a) ? 24 : 8));
    if (d.kind === 'path') {
      for (const m of d.markers) {
        if (m.kind === 'cone') g.fillStyle(PALETTE.tomato, 1).fillTriangle(sx(m.x), sy(m.y) - unit * 0.3, sx(m.x) - unit * 0.22, sy(m.y) + unit * 0.2, sx(m.x) + unit * 0.22, sy(m.y) + unit * 0.2);
        else if (m.kind === 'wall') g.fillStyle(PALETTE.track, 1).fillRect(sx(m.x) - unit * 0.15, r.y + 6, unit * 0.3, r.h - 12);
        else if (m.kind === 'target') g.lineStyle(3, PALETTE.blue, 1).strokeRect(sx(m.x) - unit * 0.3, sy(m.y) - unit * 0.5, unit * 0.6, unit);
        else g.lineStyle(3, PALETTE.mustardDark, 1).strokeRect(sx(m.x) - unit * 0.6, sy(m.y) - unit * 0.6, unit * 1.2, unit * 1.2);
      }
      if (this.drawSpriteDemo(a, sx, sy, unit)) {
        this.demoCaption?.setVisible(false);
        return;
      }
      const t = this.demoT % (d.seconds + 1);
      const at = (k: readonly { t: number; x: number; y: number }[]) => {
        let i = 0;
        while (i < k.length - 2 && k[i + 1]!.t < t) i++;
        const p = k[i]!;
        const q = k[Math.min(i + 1, k.length - 1)]!;
        const f = q.t > p.t ? Math.min(1, Math.max(0, (t - p.t) / (q.t - p.t))) : 1;
        return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f };
      };
      const pl = at(d.player);
      const b = at(d.ball);
      g.fillStyle(PALETTE.blue, 1).fillCircle(sx(pl.x), sy(pl.y), unit * 0.3);
      g.lineStyle(2, PALETTE.ink, 1).strokeCircle(sx(pl.x), sy(pl.y), unit * 0.3);
      g.fillStyle(0xffffff, 1).fillCircle(sx(b.x), sy(b.y), unit * 0.16);
      g.lineStyle(2, PALETTE.ink, 1).strokeCircle(sx(b.x), sy(b.y), unit * 0.16);
    } else {
      if (this.drawSpriteDemo(a, sx, sy, unit)) return;
      const n = d.frames.length;
      const k = Math.floor(this.demoT / 1.4) % n;
      d.frames.forEach((fr, i) => {
        const cx = r.x + ((i + 0.5) * r.w) / n;
        const cy = r.y + r.h * 0.45;
        g.fillStyle(i === k ? PALETTE.sun : PALETTE.cream, 1).fillCircle(cx, cy, unit * 0.9);
        g.lineStyle(2, PALETTE.ink, 1).strokeCircle(cx, cy, unit * 0.9);
        const off = { inside: [-0.4, 0.3], outside: [0.5, 0.3], sole: [0, 0.4], front: [0, 0.6], air: [0, -0.6], away: [0.7, 0.1] }[fr.ball];
        g.fillStyle(0xffffff, 1).fillCircle(cx + off[0]! * unit, cy + off[1]! * unit, unit * 0.2);
        g.lineStyle(2, PALETTE.ink, 1).strokeCircle(cx + off[0]! * unit, cy + off[1]! * unit, unit * 0.2);
      });
      const cap = d.frames[k]!.caption;
      if (!this.demoCaption?.active) this.demoCaption = this.add.text(0, 0, '', { fontFamily: FONT_FAMILY, color: CSS.ink, fontStyle: 'bold' }).setOrigin(0.5, 1).setResolution(textResolution());
      this.demoCaption.setFontSize(Math.round(Math.max(12, unit * 0.45))).setPosition(r.x + r.w / 2, r.y + r.h - 4).setText(`${k + 1}. ${cap}`).setVisible(true);
      return;
    }
    this.demoCaption?.setVisible(false);
  }

  private demoCaption: Phaser.GameObjects.Text | null = null;

  /** Foot detail: a close view of the active foot and the ball, with the authored contact named. */
  private drawFootInset(foot: 'left' | 'right' | null, contact: string, fs: number): void {
    const r = this.demoRect!;
    const w = Math.max(84, Math.min(r.w * 0.3, 150));
    const h = Math.max(64, Math.min(r.h * 0.5, 104));
    const x = r.x + r.w - w - 6;
    const y = r.y + 6;
    const g = this.demoBall;
    g.fillStyle(PALETTE.cream, 0.95).fillRoundedRect(x, y, w, h, 8);
    g.lineStyle(2, PALETTE.ink, 1).strokeRoundedRect(x, y, w, h, 8);
    // Name a foot only where the lesson authors one; otherwise show the contact surface alone.
    const surface = contact === 'none' ? 'no contact' : contact === 'catch' ? 'hands' : `${contact} of the foot`;
    const label = foot ? `${foot === 'left' ? 'Left' : 'Right'} foot · ${surface}` : surface.charAt(0).toUpperCase() + surface.slice(1);
    if (!this.demoInset?.active) this.demoInset = this.add.text(0, 0, '', { fontFamily: FONT_FAMILY, color: CSS.ink, fontStyle: 'bold', align: 'center' }).setOrigin(0.5, 1).setResolution(textResolution());
    const cx = x + w / 2;
    this.demoInset.setFontSize(Math.round(Math.min(fs, 13))).setWordWrapWidth(w - 8).setPosition(cx, y + h - 3).setText(`Foot detail\n${label}`).setVisible(true).setDepth(3);
    const labelTop = y + h - 3 - this.demoInset.displayHeight;
    // Foot and ball share the space above the label; the no-contact ball sits below the foot but never reaches the label.
    const top = y + 4;
    const room = Math.max(8, labelTop - 3 - top);
    const fw = w * 0.42;
    const fh = Math.min(h * 0.2, room * 0.3);
    const br = Math.min(h * 0.13, room * 0.2);
    const cy = top + Math.max(br + fh * 0.6, room * 0.38);
    const side = foot === 'left' ? -1 : 1;
    const below = Math.min(fh * 0.5 + br + 3, labelTop - 3 - br - cy);
    const off: Record<string, [number, number]> = { inside: [-side * (fw * 0.5 + br), 0], outside: [side * (fw * 0.5 + br), 0], sole: [0, fh * 0.2], laces: [0, -fh * 0.5 - br * 0.6], none: [side * (fw * 0.5 + br * 0.4), below] };
    const [ox, oy] = off[contact] ?? off.none!;
    g.fillStyle(PALETTE.ink, 1).fillEllipse(cx, cy, fw, fh);
    if (contact === 'sole') g.fillStyle(PALETTE.ink, 0.35).fillEllipse(cx, cy + fh * 0.2, fw * 0.9, fh * 0.9);
    g.fillStyle(0xffffff, 1).fillCircle(cx + ox, cy + oy, br);
    g.lineStyle(2, contact === 'none' ? PALETTE.ink : PALETTE.sun, 1).strokeCircle(cx + ox, cy + oy, br);
    const lb = this.demoInset.getBounds();
    if (this.demoInfo) this.demoInfo = { ...this.demoInfo, inset: { foot, contact, label, rect: { x, y, width: w, height: h }, ball: { x: cx + ox - br, y: cy + oy - br, width: br * 2, height: br * 2 }, text: { x: lb.x, y: lb.y, width: lb.width, height: lb.height } }, paused: this.demoPaused, speed: this.demoSpeed };
  }

  /** The created player (saved boy/girl, training kit) demonstrates the exercise; the ball is drawn separately. */
  private drawSpriteDemo(a: Activity, sx: (x: number) => number, sy: (y: number) => number, unit: number): boolean {
    // Juggling ladders 1–5 use the juggling pack; the sprite-v2 poses stay as the fallback while the sheet loads.
    if (sheetBeats(a) && this.drawSheetJuggle(a, unit)) return true;
    const side = sideLessonFor(a.id);
    if (side && this.drawSide(side, unit)) return true;
    const lesson = teachingFor(a.id);
    if (lesson && this.drawTeaching(lesson, unit)) return true;
    const set = demoSet(this.save.player?.gender, isKeeperExercise(a));
    this.demoArt.ensure([set]);
    const key = atlasKey(set);
    const pose = demoPose(a, this.demoT);
    if (!this.textures.exists(key) || !this.textures.get(key).has(pose.frame)) return false;
    const r = this.demoRect!;
    const footY = Math.min(sy(pose.py), r.y + r.h - 22);
    // Moving demos keep the practice-area scale; on-the-spot demos (juggling, footwork) fill the frame, leaving room for the ball's peak.
    const bodyH = d0(a) ? pathBodyHeight(unit, r.h) : Math.min((footY - r.y - 12) / (1 + DEMO_BALL_PEAK * 0.55 - 0.9), r.w * 0.32);
    const s = bodyH / SPRITE_CELL.bodyHeight;
    this.demoImg.setTexture(key, pose.frame).setOrigin(SPRITE_CELL.anchorX / SPRITE_CELL.width, SPRITE_CELL.anchorY / SPRITE_CELL.height).setScale(s).setFlipX(pose.flip).setPosition(sx(pose.px), footY).setVisible(true);
    const g = this.demoBall;
    g.clear();
    const bx = sx(pose.ball.x);
    const ground = footY + (sy(pose.ball.y) - sy(pose.py));
    const br = Math.max(4, unit * 0.16);
    g.fillStyle(PALETTE.ink, 0.25).fillEllipse(bx, ground, br * 2.2, br * 0.8);
    const by = ground - br - pose.ball.h * bodyH * 0.55;
    g.fillStyle(0xffffff, 1).fillCircle(bx, by, br);
    g.lineStyle(2, pose.contact === 'none' ? PALETTE.ink : PALETTE.sun, 1).strokeCircle(bx, by, br);
    const ib = this.demoImg.getBounds();
    this.demoInfo = { set, frame: pose.frame, flip: pose.flip, contact: pose.contact, scale: { x: this.demoImg.scaleX, y: this.demoImg.scaleY }, player: { x: ib.x, y: ib.y, width: ib.width, height: ib.height }, ball: { x: bx, y: by }, rect: { x: r.x, y: r.y, width: r.w, height: r.h } };
    if (this.isViewer(a)) this.drawFootInset(pose.foot ?? null, pose.contact, Math.max(10, unit * 0.32));
    else this.demoInset?.setVisible(false);
    if (pose.caption) {
      if (!this.demoCaption?.active) this.demoCaption = this.add.text(0, 0, '', { fontFamily: FONT_FAMILY, color: CSS.ink, fontStyle: 'bold' }).setOrigin(0.5, 1).setResolution(textResolution());
      this.demoCaption.setFontSize(Math.round(Math.max(12, Math.min(unit * 0.45, 16)))).setPosition(r.x + r.w / 2, r.y + r.h - 4).setWordWrapWidth(r.w - 16).setText(pose.caption).setVisible(true);
    } else this.demoCaption?.setVisible(false);
    return true;
  }

  /** Teaching page: one timeline frame drives the body pose, the foot crop, the ball and the caption. */
  /** Side-view contact lesson: derived poses (back leg, approved ball, front layer) and an inset cropped from the same three layers, all from one sideFrame state. No mirroring. */
  private drawSide(lesson: SideLesson, unit: number): boolean {
    const sex = this.save.player?.gender === 'girl' ? 'girl' : 'boy';
    ensureJungle4(this, ['jungle4-ball']);
    const ballKey = jungle4Key('jungle4-ball');
    if (!ensureSideArt(this, sex) || !this.textures.exists(ballKey)) return false;
    this.demoImg?.setVisible(false);
    const art = SIDE_CONTACT[sex];
    const poses = art.poses as Readonly<Record<string, SidePoseArt>>;
    const r = this.demoRect!;
    const fr = sideFrame(lesson, this.demoT, this.teachFoot);
    const pose = poses[fr.pose]!;
    const ballFrame = `ball-${fr.ballTurn}`;
    const top = fr.top;
    // Inside-foot lessons: the ball sits between the planted feet (drawn between the far and near leg layers).
    const ballAt = top ? { x: (pose.boots.right.heel[0]! + pose.boots.right.toe[0]! + pose.boots.left.heel[0]! + pose.boots.left.toe[0]!) / 4 + top.ball.x, y: art.ball.y } : { x: pose.ball[0]!, y: pose.ball[1]! };
    if (!this.demoCaption?.active) this.demoCaption = this.add.text(0, 0, '', { fontFamily: FONT_FAMILY, color: CSS.ink, fontStyle: 'bold' }).setOrigin(0.5, 1).setResolution(textResolution());
    const capFs = Math.round(Math.max(12, Math.min(unit * 0.45, 16)));
    this.demoCaption.setFontSize(capFs).setWordWrapWidth(r.w - 16).setPosition(r.x + r.w / 2, r.y + r.h - 4);
    const capKey = `side|${lesson.activityId}|${r.w}|${capFs}|${this.teachFoot}`;
    if (this.teachCap.key !== capKey) {
      const h = Math.max(...sideStarts(lesson).map((t0) => this.demoCaption!.setText(sideFrame(lesson, t0, this.teachFoot).caption).displayHeight));
      this.teachCap = { key: capKey, h };
    }
    this.demoCaption.setText(fr.caption).setVisible(true);
    const footY = r.y + r.h - this.teachCap.h - 10;
    const s = Math.min((footY - r.y - 8) / (art.anchor.y - art.visible.y), (r.w * 0.55) / art.visible.w);
    const cx = r.x + 8 + (art.anchor.x - art.visible.x) * s;
    const key = sideKey(sex);
    const ox = art.anchor.x / art.cell.w, oy = art.anchor.y / art.cell.h;
    const [back, ball, front, zBack, zBall, zFront] = this.sideImgs as [Phaser.GameObjects.Image, Phaser.GameObjects.Image, Phaser.GameObjects.Image, Phaser.GameObjects.Image, Phaser.GameObjects.Image, Phaser.GameObjects.Image];
    const ballD = art.ball.r * 2;
    const toScreen = (p: { x: number; y: number }, at: { x: number; y: number }, k: number) => ({ x: at.x + (p.x - art.anchor.x) * k, y: at.y + (p.y - art.anchor.y) * k });
    const place = (b: Phaser.GameObjects.Image, ba: Phaser.GameObjects.Image, f: Phaser.GameObjects.Image, at: { x: number; y: number }, k: number) => {
      b.setTexture(key, `${pose.frame}-back`).setOrigin(ox, oy).setScale(k).setFlipX(false).setPosition(at.x, at.y).setVisible(true);
      f.setTexture(key, `${pose.frame}-front`).setOrigin(ox, oy).setScale(k).setFlipX(false).setPosition(at.x, at.y).setVisible(true);
      const bc = toScreen(ballAt, at, k);
      ba.setTexture(ballKey, ballFrame).setOrigin(0.5).setDisplaySize(ballD * k, ballD * k).setPosition(bc.x, bc.y).setVisible(true);
      return bc;
    };
    const at = { x: cx, y: footY };
    const bc = place(back, ball, front, at, s);
    for (const i of [back, ball, front]) i.setCrop();
    // Foot detail: the same three layers, enlarged around the ball and working foot, with the supporting leg in view.
    const g = this.demoBall;
    g.clear();
    const w = Math.max(110, Math.min(r.w * 0.36, 180));
    const y = r.y + 6;
    const h = Math.max(84, footY - 4 - y);
    const x = r.x + r.w - w - 6;
    g.fillStyle(PALETTE.cream, 0.97).fillRoundedRect(x, y, w, h, 8);
    g.lineStyle(2, PALETTE.ink, 1).strokeRoundedRect(x, y, w, h, 8);
    if (!this.demoInset?.active) this.demoInset = this.add.text(0, 0, '', { fontFamily: FONT_FAMILY, color: CSS.ink, fontStyle: 'bold', align: 'center' }).setOrigin(0.5, 1).setResolution(textResolution());
    this.demoInset.setFontSize(Math.round(Math.min(Math.max(10, unit * 0.32), 13))).setWordWrapWidth(w - 8).setPosition(x + w / 2, y + h - 3).setText(fr.inset).setVisible(true).setDepth(3);
    const labelTop = y + h - 3 - this.demoInset.displayHeight;
    // Crop window in cell px, fixed for the lesson: heel of the support foot to the toe of the working foot (or the
    // ball's far edge once it has rolled), knee height to the ground. Edges sit 2 px past the extreme measured heel,
    // toe and ball so no boot or ball is clipped.
    const used = sidePoses(lesson).map((id) => poses[id]!);
    const heel = Math.min(...used.flatMap((p) => [p.boots.right.heel[0]!, p.boots.left.heel[0]!]));
    const reach = Math.max(...used.flatMap((p) => [p.boots.right.toe[0]! + 2, p.boots.left.toe[0]! + 2, p.ball[0]! + art.ball.r + 2]));
    const winX = Math.min(62, Math.floor(heel - 2));
    const winR = Math.max(108, Math.ceil(reach));
    const win = { x: winX, y: 84, w: winR - winX, h: 40 };
    const z = Math.min((w - 8) / win.w, (labelTop - y - 6) / win.h);
    const zat = { x: x + w / 2 + (art.anchor.x - (win.x + win.w / 2)) * z, y: y + 3 + (art.anchor.y - win.y) * z };
    let zbc = place(zBack, zBall, zFront, zat, z);
    for (const i of [zBack, zFront]) i.setCrop(win.x, win.y, win.w, win.h);
    const bf = this.textures.getFrame(ballKey, ballFrame);
    zBall.setCrop(0, 0, bf.width, bf.height);
    let zr = art.ball.r * z;
    let topInfo: { gap: Record<'right' | 'left', number>; ballY: number; boots: Record<'right' | 'left', { x: number; y: number; width: number; height: number }> } | undefined;
    if (top) {
      // Foot detail from above: both boots (right = +y, screen down, the near side) and the ball, same state.
      zBack.setVisible(false);
      zFront.setVisible(false);
      const span = { x: TOP.bootL + 8, y: 2 * (TOP.feetY + TOP.bootW / 2 + 3) };
      const tz = Math.min((w - 8) / span.x, (labelTop - y - 6) / span.y);
      const o = { x: x + w / 2, y: y + 3 + (span.y / 2) * tz };
      const boots = {} as Record<'right' | 'left', { x: number; y: number; width: number; height: number }>;
      for (const f of ['right', 'left'] as const) {
        const b = top.boots[f];
        const rect = { x: o.x + (b.x - TOP.bootL / 2) * tz, y: o.y + (b.y - TOP.bootW / 2) * tz, width: TOP.bootL * tz, height: TOP.bootW * tz };
        boots[f] = rect;
        const on = fr.surface === 'inside' && fr.working === f;
        g.fillStyle(0xf2f9ff, 1).fillRoundedRect(rect.x, rect.y, rect.width, rect.height, Math.min(rect.height / 2, 4 * tz));
        g.fillStyle(0x132340, 1).fillRect(rect.x + rect.width * 0.78, rect.y + rect.height * 0.2, rect.width * 0.14, rect.height * 0.6);
        g.lineStyle(on ? 3 : 2, on ? PALETTE.sun : 0x132340, 1).strokeRoundedRect(rect.x, rect.y, rect.width, rect.height, Math.min(rect.height / 2, 4 * tz));
        this.topLabels[f === 'right' ? 0 : 1]!.setFontSize(Math.round(Math.max(9, Math.min(14, rect.height * 0.75)))).setPosition(rect.x + rect.width * 0.4, rect.y + rect.height / 2).setVisible(true);
      }
      zbc = { x: o.x + top.ball.x * tz, y: o.y + top.ball.y * tz };
      zr = SIDE_BALL_R * tz;
      zBall.setTexture(ballKey, ballFrame).setOrigin(0.5).setCrop(0, 0, bf.width, bf.height).setDisplaySize(zr * 2, zr * 2).setPosition(zbc.x, zbc.y).setVisible(true);
      topInfo = { gap: { ...top.gap }, ballY: top.ball.y, boots };
    }
    const v0 = toScreen(art.visible, at, s);
    const ib = { x: v0.x, y: v0.y, width: art.visible.w * s, height: art.visible.h * s };
    const lb = this.demoInset.getBounds();
    const contact = pose.contact ? toScreen({ x: pose.contact[0]!, y: pose.contact[1]! }, at, s) : null;
    this.demoInfo = {
      set: `bmside:${sex}`, frame: fr.pose, flip: false, contact: fr.surface, scale: { x: s, y: s },
      player: { x: ib.x, y: ib.y, width: ib.width, height: ib.height }, ball: { x: bc.x, y: bc.y }, rect: { x: r.x, y: r.y, width: r.w, height: r.h },
      inset: { foot: fr.working, contact: fr.surface, label: fr.inset, rect: { x, y, width: w, height: h }, ball: { x: zbc.x - zr, y: zbc.y - zr, width: zr * 2, height: zr * 2 }, text: { x: lb.x, y: lb.y, width: lb.width, height: lb.height } },
      teach: { pose: fr.pose, foot: this.teachFoot, phase: fr.beat, step: fr.step, contact: fr.surface, boot: contact ?? { x: bc.x, y: bc.y }, zoomBall: true, t: this.demoT, clock: this.demoClock, ground: footY },
      side: { working: fr.working, support: fr.support, phase: fr.phase, action: fr.action, ballDx: fr.ball, poseDx: pose.dx, ballTexture: `${ballKey}:${ballFrame}`, ballRadius: art.ball.r * s, poseWorking: pose.working, poseSurface: pose.surface, contact, ...(topInfo ? { top: topInfo } : {}) },
      paused: this.demoPaused, speed: this.demoSpeed,
    };
    return true;
  }

  private drawTeaching(lesson: TeachingLesson, unit: number): boolean {
    const sex = this.save.player?.gender === 'girl' ? 'girl' : 'boy';
    if (!ensureBmSheet(this, sex)) return false;
    const sheet = BM_SHEET[sex];
    const r = this.demoRect!;
    const fr = teachingFrame(lesson, this.demoT, this.teachFoot);
    const cell = sheet.frames[fr.pose];
    if (!this.demoCaption?.active) this.demoCaption = this.add.text(0, 0, '', { fontFamily: FONT_FAMILY, color: CSS.ink, fontStyle: 'bold' }).setOrigin(0.5, 1).setResolution(textResolution());
    const capFs = Math.round(Math.max(12, Math.min(unit * 0.45, 16)));
    this.demoCaption.setFontSize(capFs).setWordWrapWidth(r.w - 16).setPosition(r.x + r.w / 2, r.y + r.h - 4);
    const capKey = `${lesson.activityId}|${r.w}|${capFs}`;
    if (this.teachCap.key !== capKey) {
      const h = Math.max(...phaseStarts(lesson).map((t0) => this.demoCaption!.setText(teachingFrame(lesson, t0, this.teachFoot).caption).displayHeight));
      this.teachCap = { key: capKey, h };
    }
    this.demoCaption.setText(fr.caption).setVisible(true);
    const footY = r.y + r.h - this.teachCap.h - 12;
    // Same on-the-spot training scale as the other lesson demos, normalised by visible body height (not PNG size).
    const bodyH = Math.min((footY - r.y - 12) / (1 + DEMO_BALL_PEAK * 0.55 - 0.9), r.w * 0.32);
    const s = bodyH / sheet.visibleHeight;
    const base = r.x + r.w * 0.36;
    const cx = base + fr.bodyX * bodyH;
    const key = bmKey(sex);
    this.demoImg.setTexture(key, cell.index).setOrigin(sheet.anchor.x / sheet.cell.w, sheet.anchor.y / sheet.cell.h).setScale(s).setFlipX(false).setPosition(cx, footY).setVisible(true);
    const wb = cell.boots[WORKING_BOOT[fr.pose]];
    const boot = { x: cx + wb[0] * s, y: footY + wb[1] * s };
    const g = this.demoBall;
    g.clear();
    const br = Math.max(4, unit * 0.16);
    const bx = base + fr.ballX * bodyH;
    const by = footY - br * 0.6;
    g.fillStyle(PALETTE.ink, 0.25).fillEllipse(bx, footY + br * 0.3, br * 2.2, br * 0.8);
    g.fillStyle(0xffffff, 1).fillCircle(bx, by, br);
    g.lineStyle(2, fr.contact === 'none' ? PALETTE.ink : PALETTE.sun, 1).strokeCircle(bx, by, br);
    // Foot detail: the working boot cropped from this same frame, enlarged, with the ball at the same offset.
    const w = Math.max(96, Math.min(r.w * 0.34, 170));
    const y = r.y + 6;
    const h = Math.max(72, footY - 4 - y);
    const x = r.x + r.w - w - 6;
    g.fillStyle(PALETTE.cream, 0.97).fillRoundedRect(x, y, w, h, 8);
    g.lineStyle(2, PALETTE.ink, 1).strokeRoundedRect(x, y, w, h, 8);
    const surface = fr.contact === 'none' ? 'no contact' : `${fr.contact} of the foot`;
    const label = `${fr.foot === 'left' ? 'Left' : 'Right'} foot · ${surface}`;
    if (!this.demoInset?.active) this.demoInset = this.add.text(0, 0, '', { fontFamily: FONT_FAMILY, color: CSS.ink, fontStyle: 'bold', align: 'center' }).setOrigin(0.5, 1).setResolution(textResolution());
    this.demoInset.setFontSize(Math.round(Math.min(Math.max(10, unit * 0.32), 13))).setWordWrapWidth(w - 8).setPosition(x + w / 2, y + h - 3).setText(`${fr.foot === 'left' ? 'Left' : 'Right'} foot\n${surface}`).setVisible(true).setDepth(3);
    const labelTop = y + h - 3 - this.demoInset.displayHeight;
    const room = { w: w - 8, h: Math.max(10, labelTop - y - 8) };
    // Enlarge the boot area (about 100 x 80 sheet px) to fill the card, independent of the body scale.
    const z = Math.min(room.w / 100, room.h / 80);
    const fx = sheet.anchor.x + wb[0];
    const fy = sheet.anchor.y + wb[1];
    const cw = room.w / z;
    const ch = room.h / z;
    const zx = x + w / 2;
    const zy = y + 4 + room.h * 0.62;
    this.demoZoom.setTexture(key, cell.index).setOrigin(fx / sheet.cell.w, fy / sheet.cell.h).setScale(z).setPosition(zx, zy).setVisible(true);
    this.demoZoom.setCrop(fx - cw / 2, fy - ch * 0.62, cw, ch);
    const zb = this.demoZoomBall;
    const zbx = zx + (bx - boot.x) * (z / s);
    const zby = zy + (by - boot.y) * (z / s);
    const zbr = br * (z / s);
    const zoomBall = zbx - zbr >= x + 2 && zbx + zbr <= x + w - 2 && zby - zbr >= y + 2 && zby + zbr <= labelTop - 1;
    if (zoomBall) {
      zb.fillStyle(0xffffff, 1).fillCircle(zbx, zby, zbr);
      zb.lineStyle(2, fr.contact === 'none' ? PALETTE.ink : PALETTE.sun, 1).strokeCircle(zbx, zby, zbr);
    }
    const ib = this.demoImg.getBounds();
    const lb = this.demoInset.getBounds();
    this.demoInfo = {
      set: `bm1:${sex}`, frame: fr.pose, flip: false, contact: fr.contact, scale: { x: this.demoImg.scaleX, y: this.demoImg.scaleY },
      player: { x: ib.x, y: ib.y, width: ib.width, height: ib.height }, ball: { x: bx, y: by }, rect: { x: r.x, y: r.y, width: r.w, height: r.h },
      inset: { foot: fr.foot, contact: fr.contact, label, rect: { x, y, width: w, height: h }, ball: zoomBall ? { x: zbx - zbr, y: zby - zbr, width: zbr * 2, height: zbr * 2 } : { x: x + 4, y: y + 4, width: 0, height: 0 }, text: { x: lb.x, y: lb.y, width: lb.width, height: lb.height } },
      teach: { pose: fr.pose, foot: fr.foot, phase: fr.phase, step: fr.step, contact: fr.contact, boot, zoomBall, t: this.demoT, clock: this.demoClock, ground: footY },
      paused: this.demoPaused, speed: this.demoSpeed,
    };
    return true;
  }

  /** Juggling pack: body frame on the saved boy/girl sheet, planted boot held still, ball drawn separately in front. */
  private drawSheetJuggle(a: Activity, unit: number): boolean {
    const sex = this.save.player?.gender === 'girl' ? 'girl' : 'boy';
    if (!ensureJuggleSheet(this, sex)) return false;
    const key = juggleKey(sex);
    const pose = demoPose(a, this.demoT, { sex, miss: this.demoMiss });
    const art = pose.art!;
    const r = this.demoRect!;
    const { cell, anchor } = JUGGLE_SHEET;
    const footY = r.y + r.h - 26;
    // Fit the head (y 17) and the ball's apex (y ~17 at its top) above the boots, and the kick reach across.
    const s = Math.max(0.4, Math.min((footY - r.y - 8) / (anchor.y - 10), (r.w * 0.92) / cell.w));
    const cx = Math.round(r.x + r.w / 2 - 12 * s);
    this.demoImg.setTexture(key, art.index).setOrigin(anchor.x / cell.w, anchor.y / cell.h).setScale(s).setFlipX(false).setPosition(cx + art.dx * s, footY).setVisible(true);
    const g = this.demoBall;
    g.clear();
    const bx = cx + (art.ball.x - anchor.x) * s;
    const by = footY + (art.ball.y - anchor.y) * s;
    const br = art.ball.r * s;
    const lift = Math.min(1, Math.max(0, (anchor.y - art.ball.r - art.ball.y) / 100));
    g.fillStyle(PALETTE.ink, 0.28 * (1 - lift * 0.6)).fillEllipse(bx, footY, br * 2.2 * (1 - lift * 0.4), br * 0.8);
    g.fillStyle(0xffffff, 1).fillCircle(bx, by, br);
    g.lineStyle(Math.max(1.5, s * 1.2), pose.contact === 'none' ? PALETTE.ink : PALETTE.sun, 1).strokeCircle(bx, by, br);
    const ib = this.demoImg.getBounds();
    this.demoInfo = { set: key, frame: pose.frame, flip: false, contact: pose.contact, scale: { x: this.demoImg.scaleX, y: this.demoImg.scaleY }, player: { x: ib.x, y: ib.y, width: ib.width, height: ib.height }, ball: { x: bx, y: by }, rect: { x: r.x, y: r.y, width: r.w, height: r.h }, sheet: { sex, index: art.index, dx: art.dx, ballR: br, miss: this.demoMiss, speed: this.demoSpeed } };
    if (!this.demoCaption?.active) this.demoCaption = this.add.text(0, 0, '', { fontFamily: FONT_FAMILY, color: CSS.ink, fontStyle: 'bold' }).setOrigin(0.5, 1).setResolution(textResolution());
    this.demoCaption.setFontSize(Math.round(Math.max(12, Math.min(unit * 0.45, 16)))).setPosition(r.x + r.w / 2, r.y + r.h - 4).setWordWrapWidth(r.w - 16).setText(pose.caption ?? '').setVisible(!!pose.caption);
    return true;
  }

  private stepDemo(proto: NonNullable<ReturnType<typeof prototypeFor>>): void {
    const { index } = stepAt(proto, this.demoT);
    this.demoPaused = true;
    this.demoT = proto.steps.slice(0, (index + 1) % proto.steps.length).reduce((t, x) => t + x.seconds, 0) + 0.001;
    this.render();
  }

  /** Review-only prototype: close foot/ball view (or overhead for routes) with contact labels. */
  private drawDraftDemo(levelId: string): void {
    const r = this.demoRect;
    const proto = prototypeFor(levelId);
    if (!r || !proto) return;
    const steps = resolveSteps(proto, this.demoSide);
    const { index, f } = stepAt(proto, this.demoT);
    const st = steps[index]!;
    const g = this.demoG;
    g.clear();
    g.fillStyle(PALETTE.grassLight, 1).fillRoundedRect(r.x, r.y, r.w, r.h, 12);
    g.lineStyle(3, PALETTE.ink, 1).strokeRoundedRect(r.x, r.y, r.w, r.h, 12);
    const sx = (x: number) => r.x + 10 + (x / 10) * (r.w - 20);
    const sy = (y: number) => r.y + 8 + (y / 6) * (r.h - 34);
    const unit = Math.min(r.w / 10, (r.h - 26) / 6);
    if (proto.levelId.startsWith('PA02')) g.fillStyle(PALETTE.track, 1).fillRect(sx(this.demoSide === 'right' ? 9.6 : 0.4) - unit * 0.15, r.y + 6, unit * 0.3, r.h - 34);
    if (proto.levelId.startsWith('FI01')) g.lineStyle(3, PALETTE.blue, 1).strokeRect(sx(this.demoSide === 'right' ? 9.4 : 0.6) - unit * 0.3, sy(3) - unit * 1.2, unit * 0.6, unit * 2.4);
    const foot = (p: { x: number; y: number }, working: boolean) => {
      g.fillStyle(working ? PALETTE.blue : PALETTE.cream, 1).fillEllipse(sx(p.x), sy(p.y), unit * 0.55, unit * 0.95);
      g.lineStyle(2, PALETTE.ink, 1).strokeEllipse(sx(p.x), sy(p.y), unit * 0.55, unit * 0.95);
    };
    foot(st.support, false);
    foot(st.working, true);
    if (st.contact) g.lineStyle(4, PALETTE.sun, 1).strokeCircle(sx(st.working.x), sy(st.working.y), unit * 0.7);
    const b = { x: st.ballFrom.x + (st.ballTo.x - st.ballFrom.x) * f, y: st.ballFrom.y + (st.ballTo.y - st.ballFrom.y) * f };
    if (st.hands) g.lineStyle(2, PALETTE.mustardDark, 1).strokeRect(sx(b.x) - unit * 0.45, sy(b.y) - unit * 0.45, unit * 0.9, unit * 0.9);
    g.fillStyle(0xffffff, 1).fillCircle(sx(b.x), sy(b.y), unit * 0.28);
    g.lineStyle(2, PALETTE.ink, 1).strokeCircle(sx(b.x), sy(b.y), unit * 0.28);
    const contact = st.contact ? ` · contact: ${st.contact.side} ${st.contact.surface}` : '';
    if (!this.demoCaption?.active) this.demoCaption = this.add.text(0, 0, '', { fontFamily: FONT_FAMILY, color: CSS.ink, fontStyle: 'bold' }).setOrigin(0.5, 1).setResolution(textResolution());
    this.demoCaption
      .setFontSize(Math.round(Math.max(12, Math.min(unit * 0.42, 16))))
      .setPosition(r.x + r.w / 2, r.y + r.h - 4)
      .setWordWrapWidth(r.w - 16)
      .setText(`PROTOTYPE · ${index + 1}/${steps.length} ${st.phase}: ${st.caption}${contact}`)
      .setVisible(true);
  }
}
