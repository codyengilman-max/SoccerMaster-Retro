/**
 * Story06 full-still resolution & layout (Cast 03 / Story06 DEVIN.md + story.mjs).
 * Pure presentation helpers: never schedules new events, never advances plot on null,
 * and never triggers rewards or transfers.
 */
import type { ProtagonistLook } from './roster';

export const STORY06_MARGIN_COLOR = 0x0b1628;

export const STORY06_CUES = {
  departure: [1],
  arrival: [1],
  cloudy: [1],
  park: [1, 18],
  science: [5],
  feed: [8, 9, 13, 15],
  tournament: [9, 12],
  transfer: [8, 10],
  mom: [12, 16],
  recruit: [15],
  code: [1, 2, 3, 4, 5, 6, 7, 8, 9],
} as const;

export type Story06Cue = keyof typeof STORY06_CUES;

export interface Story06Context {
  readonly hero: ProtagonistLook | null | undefined;
  readonly week: number;
  readonly overall: number;
  readonly transferred: boolean;
}

export interface Story06Resolution {
  readonly cue: Story06Cue;
  readonly hero: ProtagonistLook;
  readonly src: string;
  readonly key: string;
  readonly url: string | null;
  readonly portraits: false;
  readonly event: 'AZ Showcase' | 'Holiday Classic' | null;
  readonly thought: boolean;
  readonly feed: boolean;
}

export interface FittedFrame {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const story06Images = import.meta.glob('../../assets/art/story06/{boy,girl}/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

const STORY06_URLS: ReadonlyMap<string, string> = new Map(
  Object.entries(story06Images).map(([p, u]) => {
    const parts = p.split('/');
    const file = parts[parts.length - 1]!;
    const hero = parts[parts.length - 2]!;
    return [`${hero}/${file}`, u] as const;
  }),
);

export function story06Url(hero: ProtagonistLook, cue: Story06Cue): string | null {
  return STORY06_URLS.get(`${hero}/${cue}.webp`) ?? null;
}

/**
 * Exact Story06 resolver (mirrors Story06/story.mjs + Story06/DEVIN.md).
 * Returning `null` means skip this replacement without advancing the plot.
 */
export function resolveStory06(cue: Story06Cue | null | undefined, ctx: Story06Context): Story06Resolution | null {
  if (!cue || !Object.prototype.hasOwnProperty.call(STORY06_CUES, cue)) return null;
  if (ctx.hero !== 'boy' && ctx.hero !== 'girl') return null;
  if (!Number.isInteger(ctx.week) || ctx.week < 1 || ctx.week > 18) return null;
  const weeks: readonly number[] = STORY06_CUES[cue];
  if (!weeks.includes(ctx.week)) return null;
  if (cue === 'recruit' && !(Number.isFinite(ctx.overall) && ctx.overall >= 60)) return null;
  if (cue === 'transfer' && !ctx.transferred) return null;
  // Coach board is pre-transfer training only (weeks 1–9).
  if (cue === 'code' && ctx.transferred) return null;
  const src = `${ctx.hero}/${cue}.webp`;
  return {
    cue,
    hero: ctx.hero,
    src,
    key: `story06:${ctx.hero}:${cue}`,
    url: STORY06_URLS.get(src) ?? null,
    portraits: false,
    event: cue === 'tournament' ? (ctx.week === 9 ? 'AZ Showcase' : 'Holiday Classic') : null,
    thought: cue === 'cloudy',
    feed: cue === 'feed',
  };
}

/** Map an authored Season One scene id to its eligible Story06 cue (null if the scene keeps its existing art). */
export function story06CueForScene(sceneId: string | null | undefined): Story06Cue | null {
  if (!sceneId) return null;
  switch (sceneId) {
    case 'S1_PRO_DEPART': return 'departure';
    case 'S1_PRO_ARRIVE': return 'arrival';
    case 'S1_W01_F': return 'cloudy';
    case 'S1_W01_M':
    case 'S1_W18_P': return 'park';
    case 'S1_W05_M': return 'science';
    case 'S1_W08_E':
    case 'S1_W09_E':
    case 'S1_W13_E':
    case 'S1_W15_E': return 'feed';
    case 'S1_W09_ARRIVE':
    case 'S1_W12_ARRIVE': return 'tournament';
    case 'S1_W08_B': return 'transfer';
    case 'S1_W12_H':
    case 'S1_W16_H': return 'mom';
    case 'S1_W15_R': return 'recruit';
    case 'S1_W01_C': return 'code';
    default:
      if (/^S1_W0[2-9]_T$/.test(sceneId)) return 'code';
      return null;
  }
}

/** Extract the 1-based season week from a Season One scene id (Prologue belongs to week 1). */
export function weekOfSceneId(sceneId: string | null | undefined): number {
  if (!sceneId) return 1;
  if (sceneId.startsWith('S1_PRO_')) return 1;
  const m = /^S1_W(\d{2})_/.exec(sceneId);
  return m ? Number.parseInt(m[1]!, 10) : 1;
}

/** Contain-fit inside the safe stage area above dialogue (no cropping, navy margins). */
export function fitStory06(w: number, h: number, iw: number, ih: number): FittedFrame {
  const safeW = Math.max(1, w);
  const safeH = Math.max(1, h);
  const srcW = Math.max(1, iw);
  const srcH = Math.max(1, ih);
  const scale = Math.min(safeW / srcW, safeH / srcH);
  const fw = srcW * scale;
  const fh = srcH * scale;
  return { x: (safeW - fw) / 2, y: (safeH - fh) / 2, w: fw, h: fh };
}

/** Tournament board live text zone: x 69–96%, y 16–70% of the fitted frame (Story06/DEVIN.md). */
export function tournamentBoardRect(frame: FittedFrame): FittedFrame {
  return {
    x: frame.x + frame.w * 0.69,
    y: frame.y + frame.h * 0.16,
    w: frame.w * 0.27,
    h: frame.h * 0.54,
  };
}

/** Social feed live overlay zone: right half of the fitted frame (Story06/DEVIN.md). */
export function feedPanelRect(frame: FittedFrame): FittedFrame {
  return {
    x: frame.x + frame.w * 0.52,
    y: frame.y + frame.h * 0.12,
    w: frame.w * 0.44,
    h: frame.h * 0.76,
  };
}
