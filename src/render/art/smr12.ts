/**
 * SMR12 match action extensions and officials (pure, no Phaser/DOM imports).
 * Additive pose sheets paired with Cast 03 base sheets:
 * - Lateral pass/shot/dive stay on Cast 03 base sheets.
 * - Vertical pass/shot/dive, firstTouch, plantTurn, stumble/getUp, throwIn, holdScan, goal, miss, walkBack,
 *   call, shield, chip, warmUp, drink, and officials use SMR12 sheets.
 * - Cell geometry matches Cast 03: 160x128, anchor (80, 120), origin (0.5, 0.9375), bodyHeight 100 px.
 */
import { CAST03_CELL, isCast03Keeper, type Cast03SetId } from './cast03';

export interface Smr12Clip {
  readonly frames: readonly number[];
  readonly fps: number;
  readonly ballPx?: readonly (readonly [number, number])[];
}

export const SMR12_FIELD_CLIPS = Object.freeze({
  passDown: { frames: [0, 1, 2, 3, 4], fps: 13 },
  shotDown: { frames: [5, 6, 7, 8, 9, 10], fps: 14 },
  passUp: { frames: [11, 12, 13, 14, 15], fps: 13 },
  shotUp: { frames: [16, 17, 18, 19, 20, 21], fps: 14 },
  chip: { frames: [22, 23, 24, 25, 26, 27], fps: 12 },
  firstTouch: { frames: [28, 29, 30, 31], fps: 12 },
  shield: { frames: [32, 33, 34, 35], fps: 7 },
  plantTurn: { frames: [36, 37, 38, 39], fps: 13 },
  stumble: { frames: [40, 41, 42, 43], fps: 10 },
  getUp: { frames: [44, 45, 46, 47, 48, 49], fps: 9 },
  call: { frames: [50, 51, 52, 53, 54, 55], fps: 9 },
  goal: { frames: [56, 57, 58, 59, 60, 61], fps: 9 },
  miss: { frames: [62, 63, 64, 65, 66, 67], fps: 6 },
  walkBack: { frames: [68, 69, 70, 71], fps: 6 },
  throwIn: {
    frames: [72, 73, 74, 75, 76, 77],
    fps: 10,
    ballPx: [[80, 57], [80, 36], [80, 19], [80, 11], [84, 43], [80, 73]] as const,
  },
  warmUp: { frames: [78, 79, 80, 81], fps: 9 },
  drink: { frames: [82, 83, 84, 85, 86, 87], fps: 5 },
}) as Readonly<Record<string, Smr12Clip>>;

export type Smr12FieldClip =
  | 'passDown' | 'shotDown' | 'passUp' | 'shotUp' | 'chip' | 'firstTouch'
  | 'shield' | 'plantTurn' | 'stumble' | 'getUp' | 'call' | 'goal' | 'miss'
  | 'walkBack' | 'throwIn' | 'warmUp' | 'drink';

export const SMR12_KEEPER_CLIPS = Object.freeze({
  diveUp: { frames: [0, 1, 2, 3, 4, 5], fps: 11 },
  diveDown: { frames: [6, 7, 8, 9, 10, 11], fps: 11 },
  holdScan: {
    frames: [12, 13, 14, 15, 16],
    fps: 4,
    ballPx: [[80, 57], [79, 57], [80, 57], [81, 57], [80, 57]] as const,
  },
}) as Readonly<Record<string, Smr12Clip>>;

export type Smr12KeeperClip = 'diveUp' | 'diveDown' | 'holdScan';
export type Smr12PlayerClip = Smr12FieldClip | Smr12KeeperClip;

export const SMR12_OFFICIAL_CLIPS = Object.freeze({
  refRun: { frames: [0, 1, 2, 3], fps: 10 },
  whistle: { frames: [4, 5, 6, 7], fps: 6 },
  assistantRun: { frames: [8, 9, 10, 11], fps: 10 },
  offside: { frames: [12, 13, 14, 15], fps: 6 },
}) as Readonly<Record<string, Smr12Clip>>;

export type Smr12OfficialClip = 'refRun' | 'whistle' | 'assistantRun' | 'offside';

export const SMR12_OFFICIALS_KEY = 'smr12:officials';

/** Full-path texture key for a Cast03 player's SMR12 extension sheet (keeps Batavia Blake and Horizon Blake distinct). */
export function smr12Key(set: Cast03SetId): string {
  if (set.startsWith('fcb03-')) return `smr12:batavia/${set.slice(6)}`;
  if (set.startsWith('nh03-')) return `smr12:horizon/${set.slice(5)}`;
  const raw = set.slice(5);
  const team = raw.slice(0, raw.lastIndexOf('_'));
  return `smr12:opponents/${team}/${raw}`;
}

export function smr12ClipFor(set: Cast03SetId, clip: Smr12PlayerClip): Smr12Clip | null {
  if (isCast03Keeper(set)) return (SMR12_KEEPER_CLIPS as Readonly<Record<string, Smr12Clip>>)[clip] ?? null;
  return (SMR12_FIELD_CLIPS as Readonly<Record<string, Smr12Clip>>)[clip] ?? null;
}

export interface Smr12Sample {
  readonly frame: number;
  readonly flipX: boolean;
  readonly done: boolean;
  /** Offset in unscaled cell pixels from ground anchor (80, 120) to ball center, when clip carries ballPx. */
  readonly ballAnchorOffset: readonly [number, number] | null;
}

/** Sample a zero-based SMR12 clip at elapsed seconds `ageSec`. Mirrors right-facing clips for west directions. */
export function sampleSmr12Clip(clip: Smr12Clip, ageSec: number, dir: number, loop = false, holdLast = false): Smr12Sample {
  const n = clip.frames.length;
  const rawIdx = Math.max(0, Math.floor(Math.max(0, ageSec) * clip.fps));
  const done = !loop && rawIdx >= n;
  const idx = loop ? rawIdx % n : holdLast ? Math.min(n - 1, rawIdx) : Math.min(n - 1, rawIdx);
  const frame = clip.frames[idx] ?? clip.frames[0]!;
  // Vertical directions (2 = down/front, 6 = up/back) never mirror; west (3, 4, 5) mirrors right-facing art.
  const flipX = dir === 3 || dir === 4 || dir === 5;
  let ballAnchorOffset: readonly [number, number] | null = null;
  if (clip.ballPx && clip.ballPx[idx]) {
    const [bx, by] = clip.ballPx[idx]!;
    const mx = flipX ? CAST03_CELL.width - bx : bx;
    ballAnchorOffset = [mx - CAST03_CELL.anchorX, by - CAST03_CELL.anchorY];
  }
  return { frame, flipX, done, ballAnchorOffset };
}
