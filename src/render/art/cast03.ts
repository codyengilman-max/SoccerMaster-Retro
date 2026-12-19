/**
 * Cast 03 match art: FC Batavia (Batavia03), Next Horizon (Horizon03), and league Opponents
 * (royal_salt, valley_rising, desert_tuzon, sol_vista). Pure and cosmetic: never read by the simulation.
 *
 * Sheet layout: 640x1024, 4 cols x 8 rows, 160x128 cells, row-major 0..31, ground anchor (80, 120),
 * Phaser origin (0.5, 0.9375), neutral body height 100 px. Scale once by `playerH * depthScaleAt / 100`.
 */
import type { PoseKind } from './spriteFactory';
import type { SpriteClub } from './spriteSets';

export const CAST03_CELL = Object.freeze({
  width: 160,
  height: 128,
  anchorX: 80,
  anchorY: 120,
  originX: 0.5,
  originY: 120 / 128,
  bodyHeight: 100,
});

export const BATAVIA03_IDS = ['boy', 'girl', 'sam', 'blake', 'wing', 'back', 'mid', 'wide', 'center', 'reserve', 'keeper', 'keeper2'] as const;
export type Batavia03Id = (typeof BATAVIA03_IDS)[number];

export const HORIZON03_IDS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'blake', 'gk'] as const;
export type Horizon03Id = (typeof HORIZON03_IDS)[number];

export const OPPONENT03_TEAMS = ['royal_salt', 'valley_rising', 'desert_tuzon', 'sol_vista'] as const;
export type Opponent03Team = (typeof OPPONENT03_TEAMS)[number];

export type Cast03SetId =
  | `fcb03-${Batavia03Id}`
  | `nh03-${Horizon03Id}`
  | `op03-${Opponent03Team}_0${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`;

export type Cast03Action =
  | 'idle'
  | 'run'
  | 'pass'
  | 'shot'
  | 'quickShot'
  | 'standingTackle'
  | 'slide'
  | 'collect'
  | 'dive'
  | 'throwBall'
  | 'punt';

export interface Cast03Clip {
  readonly frames: readonly number[];
  readonly frameRate: number;
  readonly repeat: number;
}

const MOVE_CLIPS: Readonly<Record<'right' | 'front' | 'back' | 'ready' | 'side' | 'down' | 'up', Cast03Clip>> = Object.freeze({
  right: { frames: [0], frameRate: 1, repeat: 0 },
  front: { frames: [1], frameRate: 1, repeat: 0 },
  back: { frames: [2], frameRate: 1, repeat: 0 },
  ready: { frames: [3], frameRate: 1, repeat: 0 },
  side: { frames: [4, 5, 6, 7], frameRate: 10, repeat: -1 },
  down: { frames: [8, 9, 10, 11], frameRate: 9, repeat: -1 },
  up: { frames: [12, 13, 14, 15], frameRate: 9, repeat: -1 },
});

const FIELD_CLIPS: Readonly<Record<'pass' | 'shot' | 'quickShot' | 'standingTackle' | 'slide', Cast03Clip>> = Object.freeze({
  pass: { frames: [16, 17, 18, 19], frameRate: 13, repeat: 0 },
  shot: { frames: [20, 21, 22, 23], frameRate: 12, repeat: 0 },
  quickShot: { frames: [21, 22, 23], frameRate: 17, repeat: 0 },
  standingTackle: { frames: [24, 25, 26, 27], frameRate: 13, repeat: 0 },
  slide: { frames: [28, 29, 30, 31], frameRate: 8, repeat: 0 },
});

const GK_CLIPS: Readonly<Record<'collect' | 'dive' | 'throwBall' | 'punt', Cast03Clip>> = Object.freeze({
  collect: { frames: [16, 17, 18, 19], frameRate: 10, repeat: 0 },
  dive: { frames: [20, 21, 22, 23], frameRate: 10, repeat: 0 },
  throwBall: { frames: [24, 25, 26, 27], frameRate: 11, repeat: 0 },
  punt: { frames: [28, 29, 30, 31], frameRate: 10, repeat: 0 },
});

export function isCast03Set(id: unknown): id is Cast03SetId {
  return typeof id === 'string' && (id.startsWith('fcb03-') || id.startsWith('nh03-') || id.startsWith('op03-'));
}

export function isCast03Keeper(id: Cast03SetId): boolean {
  return id === 'fcb03-keeper' || id === 'fcb03-keeper2' || id === 'nh03-gk' || id.endsWith('_09');
}

/**
 * Authoritative clip map for a Cast 03 sheet, preserving documented pack exceptions:
 * - `fcb03-keeper2` frame 28 contains a ball-like detail; punt uses [19, 29, 30, 31] and never displays 28.
 * - `nh03-p1` frame 2 lacks the white sash; back idle holds rear stride [12].
 */
export function cast03Clips(id: Cast03SetId): Readonly<Record<string, Cast03Clip>> {
  if (id === 'fcb03-keeper2') {
    return { ...MOVE_CLIPS, ...GK_CLIPS, punt: { frames: [19, 29, 30, 31], frameRate: 10, repeat: 0 } };
  }
  if (id === 'nh03-p1') {
    return { ...MOVE_CLIPS, ...FIELD_CLIPS, back: { frames: [12], frameRate: 1, repeat: 0 } };
  }
  return isCast03Keeper(id) ? { ...MOVE_CLIPS, ...GK_CLIPS } : { ...MOVE_CLIPS, ...FIELD_CLIPS };
}

export interface Cast03LineupOptions {
  readonly hero?: 'boy' | 'girl' | null;
  readonly heroSlot?: number;
  readonly transferred?: boolean;
  readonly keeper?: 'keeper' | 'keeper2';
}

const BATAVIA_SUPPORT = ['sam', 'blake_slot', 'wing', 'back', 'mid', 'wide', 'center'] as const;

/**
 * Deterministic 9-player lineup (slot 0 = keeper, slots 1..8 = outfield) for any match club.
 * Guarantees ONE saved lead on Batavia, never duplicates Blake across clubs:
 * - Before Week 10 transfer: Blake is on Batavia; Next Horizon uses p8.
 * - After Week 10 transfer: Batavia uses reserve; Next Horizon uses blake.
 */
export function cast03Lineup(club: SpriteClub, opts: Cast03LineupOptions = {}): readonly Cast03SetId[] {
  const transferred = opts.transferred === true;
  if (club === 'batavia') {
    const keeper = opts.keeper === 'keeper2' ? 'keeper2' : 'keeper';
    const hero: 'boy' | 'girl' = opts.hero === 'girl' ? 'girl' : 'boy';
    const heroSlot = Number.isInteger(opts.heroSlot) && opts.heroSlot! >= 1 && opts.heroSlot! <= 8 ? opts.heroSlot! : 7;
    const out: Cast03SetId[] = new Array<Cast03SetId>(9);
    out[0] = `fcb03-${keeper}`;
    out[heroSlot] = `fcb03-${hero}`;
    let k = 0;
    for (let s = 1; s <= 8; s++) {
      if (s === heroSlot) continue;
      const raw = BATAVIA_SUPPORT[k++]!;
      const id: Batavia03Id = raw === 'blake_slot' ? (transferred ? 'reserve' : 'blake') : raw;
      out[s] = `fcb03-${id}`;
    }
    return out;
  }
  if (club === 'next_horizon') {
    return [
      'nh03-gk',
      'nh03-p1',
      'nh03-p2',
      'nh03-p3',
      'nh03-p4',
      'nh03-p5',
      'nh03-p6',
      'nh03-p7',
      transferred ? 'nh03-blake' : 'nh03-p8',
    ];
  }
  const team: Opponent03Team = (OPPONENT03_TEAMS as readonly string[]).includes(club) ? (club as Opponent03Team) : 'royal_salt';
  return [
    `op03-${team}_09`,
    `op03-${team}_01`,
    `op03-${team}_02`,
    `op03-${team}_03`,
    `op03-${team}_04`,
    `op03-${team}_05`,
    `op03-${team}_06`,
    `op03-${team}_07`,
    `op03-${team}_08`,
  ];
}

const west = (dir: number): boolean => dir === 3 || dir === 4 || dir === 5;
const cycle = (pose: number, n: number): number => ((Math.floor(pose) % n) + n) % n;
const atProgress = (frames: readonly number[], progress: number): number => {
  const clamped = Number.isFinite(progress) ? Math.min(0.999, Math.max(0, progress)) : 0;
  return frames[Math.floor(clamped * frames.length)] ?? frames[0]!;
};

/**
 * Resolve the exact spritesheet frame index and horizontal mirror for a Cast 03 sheet.
 * `dir` is screen-projected 8-way direction (0=E, 2=S/down, 4=W, 6=N/up).
 * Mirror only for left lateral poses; clear flip on vertical.
 */
export function cast03Frame(
  set: Cast03SetId,
  action: Cast03Action,
  dir: number,
  pose: number,
  actionProgress = 0,
): { readonly frame: number; readonly flipX: boolean } {
  const d = Number.isInteger(dir) && dir >= 0 && dir <= 7 ? dir : 2;
  const clips = cast03Clips(set);
  const keeper = isCast03Keeper(set);

  if (action === 'run') {
    if (d === 2) return { frame: clips.down!.frames[cycle(pose, 4)]!, flipX: false };
    if (d === 6) return { frame: clips.up!.frames[cycle(pose, 4)]!, flipX: false };
    return { frame: clips.side!.frames[cycle(pose, 4)]!, flipX: west(d) };
  }

  if (action === 'idle') {
    if (d === 2) return { frame: clips.front!.frames[0]!, flipX: false };
    if (d === 6) return { frame: clips.back!.frames[0]!, flipX: false };
    return { frame: clips.right!.frames[0]!, flipX: west(d) };
  }

  // Action rows are primarily lateral; map cleanly for keeper vs outfield.
  let clipName: string = action;
  if (keeper && !(clipName in clips)) {
    clipName = action === 'slide' ? 'dive' : action === 'pass' ? 'throwBall' : 'punt';
  } else if (!keeper && !(clipName in clips)) {
    clipName = action === 'dive' ? 'slide' : 'pass';
  }
  const clip = clips[clipName] ?? clips.ready!;
  return { frame: atProgress(clip.frames, actionProgress), flipX: west(d) };
}

/** Map legacy PoseKind to a Cast 03 action when a scene doesn't supply a richer action state. */
export function poseKindToCast03Action(kind: PoseKind, keeper: boolean): Cast03Action {
  switch (kind) {
    case 'run': return 'run';
    case 'kick': return keeper ? 'punt' : 'shot';
    case 'slide': return keeper ? 'dive' : 'slide';
    case 'dive': return keeper ? 'dive' : 'slide';
    case 'idle':
    default: return 'idle';
  }
}

/** Asset path relative to `src/assets/art/cast03/` for a Cast 03 sheet. */
export function cast03AssetSubpath(id: Cast03SetId): string {
  if (id.startsWith('fcb03-')) return `batavia/${id.slice(6)}.png`;
  if (id.startsWith('nh03-')) return `horizon/${id.slice(5)}.png`;
  const rest = id.slice(5); // e.g. royal_salt_01
  const team = rest.slice(0, -3);
  return `opponents/${team}/${rest}.png`;
}
