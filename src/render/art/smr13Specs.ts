/**
 * Pure SMR13 effect specs and frame-sampling math (no Phaser/DOM imports).
 */
export interface Smr13EffectSpec {
  readonly key: string;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly originX: number;
  readonly originY: number;
  readonly frames: number;
  readonly fps: number;
  readonly loop: boolean;
}

export type Smr13EffectName =
  | 'spin'
  | 'flag'
  | 'slideGrass'
  | 'strikeTurf'
  | 'barHit'
  | 'glove'
  | 'boot'
  | 'ripple'
  | 'decision'
  | 'nearMiss';

export const SMR13_EFFECTS: Readonly<Record<Smr13EffectName, Smr13EffectSpec>> = Object.freeze({
  spin: { key: 'smr13:spin', frameWidth: 64, frameHeight: 64, originX: 0.5, originY: 0.5, frames: 12, fps: 18, loop: true },
  flag: { key: 'smr13:flag', frameWidth: 96, frameHeight: 128, originX: 0.302, originY: 0.96, frames: 8, fps: 8, loop: true },
  slideGrass: { key: 'smr13:slideGrass', frameWidth: 128, frameHeight: 80, originX: 0.5, originY: 0.825, frames: 8, fps: 19, loop: false },
  strikeTurf: { key: 'smr13:strikeTurf', frameWidth: 128, frameHeight: 80, originX: 0.5, originY: 0.825, frames: 8, fps: 19, loop: false },
  barHit: { key: 'smr13:barHit', frameWidth: 96, frameHeight: 96, originX: 0.5, originY: 0.5, frames: 8, fps: 28, loop: false },
  glove: { key: 'smr13:glove', frameWidth: 96, frameHeight: 96, originX: 0.5, originY: 0.5, frames: 8, fps: 28, loop: false },
  boot: { key: 'smr13:boot', frameWidth: 96, frameHeight: 96, originX: 0.5, originY: 0.5, frames: 8, fps: 28, loop: false },
  ripple: { key: 'smr13:ripple', frameWidth: 192, frameHeight: 96, originX: 0.5, originY: 0.5, frames: 12, fps: 24, loop: false },
  decision: { key: 'smr13:decision', frameWidth: 160, frameHeight: 128, originX: 0.5, originY: 0.9375, frames: 9, fps: 7, loop: false },
  nearMiss: { key: 'smr13:nearMiss', frameWidth: 160, frameHeight: 128, originX: 0.5, originY: 0.9375, frames: 9, fps: 7, loop: false },
});

/** Advance ball spin frame index from cumulative world distance travelled (pauses when ball is still). */
export function ballSpinFrame(distanceYards: number): number {
  const n = SMR13_EFFECTS.spin.frames;
  return ((Math.floor(Math.max(0, distanceYards) * (n / 1.6)) % n) + n) % n;
}

/** Sample corner flag frame with per-corner phase offset so all 4 flags do not wave in lockstep. */
export function cornerFlagFrame(elapsedSec: number, cornerIndex: number): number {
  const spec = SMR13_EFFECTS.flag;
  return (Math.floor(elapsedSec * spec.fps) + cornerIndex * 2) % spec.frames;
}
