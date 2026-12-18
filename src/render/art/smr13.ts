/**
 * SMR13 match presentation effects: ball spin, corner flags, pooled impact FX, goal net ripple,
 * and sideline reaction overlays (nearMiss parent & decision Coach Code).
 * Pure specs (`SMR13_EFFECTS`) + Phaser-side `Smr13Effects` manager with pooling, camera culling,
 * completion cleanup, and full texture teardown on scene shutdown.
 */
import Phaser from 'phaser';
import {
  SMR13_EFFECTS,
  ballSpinFrame,
  cornerFlagFrame,
  type Smr13EffectName,
  type Smr13EffectSpec,
} from './smr13Specs';

export { SMR13_EFFECTS, ballSpinFrame, cornerFlagFrame, type Smr13EffectName, type Smr13EffectSpec };

const rawUrls = import.meta.glob('../../assets/art/smr13/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const base = (p: string): string => p.slice(p.lastIndexOf('/') + 1, p.lastIndexOf('.'));
const SMR13_URLS: ReadonlyMap<string, string> = new Map(Object.entries(rawUrls).map(([p, u]) => [base(p), u] as const));

interface ActiveFx {
  readonly img: Phaser.GameObjects.Image;
  name: Smr13EffectName;
  age: number;
  active: boolean;
  fadeOut: boolean;
}

const MAX_POOL = 20;

export class Smr13Effects {
  private readonly ownedTextures = new Set<string>();
  private readonly pool: ActiveFx[] = [];
  private readonly flags: Phaser.GameObjects.Image[] = [];

  constructor(private readonly scene: Phaser.Scene) {}

  ensureLoaded(): void {
    let queued = false;
    for (const [name, spec] of Object.entries(SMR13_EFFECTS) as [Smr13EffectName, Smr13EffectSpec][]) {
      if (this.scene.textures.exists(spec.key)) continue;
      const url = SMR13_URLS.get(name);
      if (!url) continue;
      this.scene.load.spritesheet(spec.key, url, {
        frameWidth: spec.frameWidth,
        frameHeight: spec.frameHeight,
      });
      this.ownedTextures.add(spec.key);
      queued = true;
    }
    if (queued && !this.scene.load.isLoading()) this.scene.load.start();
  }

  has(name: Smr13EffectName): boolean {
    return this.scene.textures.exists(SMR13_EFFECTS[name].key);
  }

  /** Position and animate the 4 corner flags at the given screen corners, with offset loop phases. */
  updateCornerFlags(corners: readonly { x: number; y: number; scale: number }[], elapsedSec: number): void {
    const spec = SMR13_EFFECTS.flag;
    if (!this.scene.textures.exists(spec.key)) {
      for (const f of this.flags) f.setVisible(false);
      return;
    }
    while (this.flags.length < corners.length) {
      const img = this.scene.add.image(0, 0, spec.key, 0).setOrigin(spec.originX, spec.originY);
      this.flags.push(img);
    }
    const cam = this.scene.cameras.main;
    const viewW = cam?.width ?? 1280;
    const viewH = cam?.height ?? 720;
    for (let i = 0; i < corners.length; i++) {
      const c = corners[i]!;
      const img = this.flags[i]!;
      const onScreen = c.x >= -64 && c.x <= viewW + 64 && c.y >= -64 && c.y <= viewH + 64;
      img.setVisible(onScreen);
      if (!onScreen) continue;
      img
        .setTexture(spec.key, cornerFlagFrame(elapsedSec, i))
        .setPosition(c.x, c.y)
        .setScale(c.scale)
        .setDepth(95 + c.y);
    }
  }

  /** Spawn a pooled one-shot effect (slideGrass, strikeTurf, boot, glove, barHit, ripple) if loaded and on-camera. */
  spawn(
    name: Exclude<Smr13EffectName, 'spin' | 'flag' | 'decision' | 'nearMiss'>,
    x: number,
    y: number,
    scale: number,
    depth: number,
    opts?: { flipX?: boolean; angleDeg?: number; fadeOut?: boolean; scaleX?: number; scaleY?: number },
  ): void {
    const spec = SMR13_EFFECTS[name];
    if (!this.scene.textures.exists(spec.key)) return;
    const cam = this.scene.cameras.main;
    if (cam && (x < -120 || x > cam.width + 120 || y < -120 || y > cam.height + 120)) return;

    let slot = this.pool.find((e) => !e.active);
    if (!slot) {
      if (this.pool.length < MAX_POOL) {
        const img = this.scene.add.image(x, y, spec.key, 0);
        slot = { img, name, age: 0, active: false, fadeOut: false };
        this.pool.push(slot);
      } else {
        // Recycle the oldest active effect
        slot = this.pool.reduce((a, b) => (b.age > a.age ? b : a));
      }
    }
    slot.name = name;
    slot.age = 0;
    slot.active = true;
    slot.fadeOut = opts?.fadeOut === true;
    slot.img
      .setTexture(spec.key, 0)
      .setOrigin(spec.originX, spec.originY)
      .setPosition(x, y)
      .setScale(opts?.scaleX ?? scale, opts?.scaleY ?? scale)
      .setFlipX(opts?.flipX === true)
      .setAngle(opts?.angleDeg ?? 0)
      .setAlpha(1)
      .setDepth(depth)
      .setVisible(true);
  }

  /** Advance active pooled effects, cull off-camera instances, and hide/release completed effects. */
  tick(dtSec: number): void {
    const cam = this.scene.cameras.main;
    const viewW = cam?.width ?? 1280;
    const viewH = cam?.height ?? 720;
    for (const slot of this.pool) {
      if (!slot.active) continue;
      slot.age += dtSec;
      const spec = SMR13_EFFECTS[slot.name];
      const idx = Math.floor(slot.age * spec.fps);
      if (idx >= spec.frames || !this.scene.textures.exists(spec.key)) {
        slot.active = false;
        slot.img.setVisible(false);
        continue;
      }
      const onScreen = slot.img.x >= -140 && slot.img.x <= viewW + 140 && slot.img.y >= -140 && slot.img.y <= viewH + 140;
      if (!onScreen) {
        slot.img.setVisible(false);
        continue;
      }
      slot.img.setVisible(true).setFrame(idx);
      if (slot.fadeOut) {
        const progress = idx / Math.max(1, spec.frames - 1);
        slot.img.setAlpha(Math.max(0, 1 - progress * 0.85));
      }
    }
  }

  /** Clear all active transient effects (e.g. on reset/rotation/shutdown). */
  clearActive(): void {
    for (const slot of this.pool) {
      slot.active = false;
      slot.img.setVisible(false);
    }
  }

  activeCount(): number {
    return this.pool.reduce((n, s) => n + (s.active ? 1 : 0), 0);
  }

  destroy(): void {
    for (const slot of this.pool) slot.img.destroy();
    this.pool.length = 0;
    for (const f of this.flags) f.destroy();
    this.flags.length = 0;
    for (const key of this.ownedTextures) {
      if (this.scene.textures.exists(key)) this.scene.textures.remove(key);
    }
    this.ownedTextures.clear();
  }
}
