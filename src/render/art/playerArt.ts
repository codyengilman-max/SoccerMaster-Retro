import Phaser from 'phaser';
import { CAST03_CELL, cast03Frame, isCast03Keeper, isCast03Set, poseKindToCast03Action, type Cast03Action, type Cast03SetId } from './cast03';
import { SMR12_OFFICIALS_KEY, SMR12_OFFICIAL_CLIPS, sampleSmr12Clip, smr12ClipFor, smr12Key, type Smr12OfficialClip, type Smr12PlayerClip } from './smr12';
import { SPRITE_FRAME, drawSprite, type PoseKind, type SpriteLook } from './spriteFactory';
import { lookKey, type RosterLook } from './roster';
import { SPRITE_CELL, frameName, layoutOf, type SpriteSetId } from './spriteSets';

const atlasImages = import.meta.glob('../../assets/art/sprites-v2/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const atlasData = import.meta.glob('../../assets/art/sprites-v2/*.json', { eager: true, import: 'default' }) as Record<string, object>;
const base = (path: string): string => path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.'));

const bataviaImages = import.meta.glob('../../assets/art/cast03/batavia/*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const horizonImages = import.meta.glob('../../assets/art/cast03/horizon/*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const opponentImages = import.meta.glob('../../assets/art/cast03/opponents/*/*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

const CAST03_URL: ReadonlyMap<string, string> = new Map([
  ...Object.entries(bataviaImages).map(([p, u]) => [`fcb03-${base(p)}`, u] as const),
  ...Object.entries(horizonImages).map(([p, u]) => [`nh03-${base(p)}`, u] as const),
  ...Object.entries(opponentImages).map(([p, u]) => [`op03-${base(p)}`, u] as const),
]);

const smr12Batavia = import.meta.glob('../../assets/art/smr12/batavia/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const smr12Horizon = import.meta.glob('../../assets/art/smr12/horizon/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const smr12Opponents = import.meta.glob('../../assets/art/smr12/opponents/*/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const smr12Officials = Object.values(import.meta.glob('../../assets/art/smr12/officials.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>)[0] ?? '';

const SMR12_URL: ReadonlyMap<string, string> = new Map([
  ...Object.entries(smr12Batavia).map(([p, u]) => [`smr12:batavia/${base(p)}`, u] as const),
  ...Object.entries(smr12Horizon).map(([p, u]) => [`smr12:horizon/${base(p)}`, u] as const),
  ...Object.entries(smr12Opponents).map(([p, u]) => {
    const raw = base(p);
    const team = raw.slice(0, raw.lastIndexOf('_'));
    return [`smr12:opponents/${team}/${raw}`, u] as const;
  }),
]);

const ATLAS_URL: ReadonlyMap<string, string> = new Map(Object.entries(atlasImages).map(([p, u]) => [base(p), u] as const));
const ATLAS_JSON: ReadonlyMap<string, object> = new Map(Object.entries(atlasData).map(([p, j]) => [base(p), j] as const));
export const atlasKey = (set: SpriteSetId): string => (isCast03Set(set) ? set : `spr2:${set}`);

/** Gameplay art scale, independent of physics: visible body height as a multiple of the old placeholder height. */
export const PLAYER_ART = Object.freeze({
  /** Visible body (hair top to boots) in unpadded reference pixels at 1x. */
  visibleSourceHeight: 51,
  /** Oversized look for legacy sprites-v2 / code-drawn fallbacks. Cast 03 scales once by playerH * depthScaleAt / 100. */
  bodyScale: 1.3,
  /** Hard cap on cached frame textures (the reference factory's own cache bound). */
  maxFrames: 512,
});

/**
 * Bounded, lazily-filled frame cache for the current roster. Loads only active team sheets for the
 * current screen and removes all owned textures on `destroy()` (scene shutdown).
 */
export class PlayerArt {
  private readonly keys = new Map<string, true>();
  private readonly atlases = new Set<SpriteSetId>();
  private readonly smr12Textures = new Set<string>();
  constructor(private readonly scene: Phaser.Scene) {}

  frame(look: SpriteLook, kind: PoseKind, dir: number, pose: number): string {
    const p = kind === 'run' ? pose % 6 : 0;
    const key = `pa:${lookKey(look)}:${kind}:${dir}:${p}`;
    if (this.keys.has(key)) {
      this.keys.delete(key);
      this.keys.set(key, true);
      return key;
    }
    while (this.keys.size >= PLAYER_ART.maxFrames) {
      const old = this.keys.keys().next().value as string;
      this.keys.delete(old);
      if (this.scene.textures.exists(old)) this.scene.textures.remove(old);
    }
    const canvas = document.createElement('canvas');
    canvas.width = SPRITE_FRAME.width;
    canvas.height = SPRITE_FRAME.height;
    drawSprite(canvas.getContext('2d')!, look, dir, p, kind);
    if (this.scene.textures.exists(key)) this.scene.textures.remove(key);
    this.scene.textures.addCanvas(key, canvas);
    this.keys.set(key, true);
    return key;
  }

  /** Queue only the sprite sheets/atlases used by the current screen. Until one loads, players use drawn frames. */
  ensure(sets: Iterable<SpriteSetId | undefined>): void {
    let queued = false;
    for (const set of new Set(sets)) {
      if (!set || this.scene.textures.exists(atlasKey(set))) continue;
      if (isCast03Set(set)) {
        const url = CAST03_URL.get(set);
        if (url) {
          this.scene.load.spritesheet(atlasKey(set), url, {
            frameWidth: CAST03_CELL.width,
            frameHeight: CAST03_CELL.height,
          });
          this.atlases.add(set);
          queued = true;
        }
        const sKey = smr12Key(set);
        const sUrl = SMR12_URL.get(sKey);
        if (sUrl && !this.scene.textures.exists(sKey)) {
          this.scene.load.spritesheet(sKey, sUrl, {
            frameWidth: CAST03_CELL.width,
            frameHeight: CAST03_CELL.height,
          });
          this.smr12Textures.add(sKey);
          queued = true;
        }
        continue;
      }
      const url = ATLAS_URL.get(set), json = ATLAS_JSON.get(set);
      if (!url || !json) continue;
      this.scene.load.atlas(atlasKey(set), url, json);
      this.atlases.add(set);
      queued = true;
    }
    if (queued && !this.scene.load.isLoading()) this.scene.load.start();
  }

  /**
   * Show a pose on `img`: Cast 03 spritesheet frame (scaled once by `playerH * k / 100`, origin `(0.5, 0.9375)`),
   * or sprites-v2 atlas frame, or code-drawn fallback.
   */
  apply(
    img: Phaser.GameObjects.Image,
    look: RosterLook | SpriteLook,
    kind: PoseKind,
    dir: number,
    pose: number,
    placeholderH: number,
    k = 1,
    action?: Cast03Action,
    actionProgress = 0,
  ): Phaser.GameObjects.Image {
    const set = (look as RosterLook).set;
    const key = set ? atlasKey(set) : '';
    if (set && isCast03Set(set) && this.scene.textures.exists(key)) {
      const act = action ?? poseKindToCast03Action(kind, isCast03Keeper(set));
      const fr = cast03Frame(set as Cast03SetId, act, dir, pose, actionProgress);
      const tex = this.scene.textures.get(key);
      if (tex.has(String(fr.frame))) {
        const s = (placeholderH * k) / CAST03_CELL.bodyHeight;
        return img
          .setTexture(key, fr.frame)
          .setFlipX(fr.flipX)
          .setOrigin(CAST03_CELL.originX, CAST03_CELL.originY)
          .setScale(s, s);
      }
    }
    img.setFlipX(false);
    if (set && !isCast03Set(set) && this.scene.textures.exists(key)) {
      const name = frameName(layoutOf(set), kind, dir, pose, (look as RosterLook).keeper === true);
      const tex = this.scene.textures.get(key);
      if (tex.has(name)) {
        const s = (PLAYER_ART.bodyScale * placeholderH * k) / SPRITE_CELL.bodyHeight;
        return img.setTexture(key, name).setOrigin(SPRITE_CELL.anchorX / SPRITE_CELL.width, SPRITE_CELL.anchorY / SPRITE_CELL.height).setScale(s, s);
      }
    }
    const sc = PlayerArt.scaleFor(placeholderH);
    return img.setTexture(this.frame(look, kind, dir, pose)).setOrigin(0.5, SPRITE_FRAME.anchorY / SPRITE_FRAME.height).setScale(sc.x * k, sc.y * k);
  }

  /** A named atlas frame (e.g. a Jungle Ball action) when the look's sheet has it; otherwise the `kind` pose. */
  applyNamed(img: Phaser.GameObjects.Image, look: RosterLook | SpriteLook, name: string | null, kind: PoseKind, dir: number, pose: number, placeholderH: number): Phaser.GameObjects.Image {
    const set = (look as RosterLook).set;
    const key = set ? atlasKey(set) : '';
    if (name && set && !isCast03Set(set) && this.scene.textures.exists(key) && this.scene.textures.get(key).has(name)) {
      img.setFlipX(false);
      const s = (PLAYER_ART.bodyScale * placeholderH) / SPRITE_CELL.bodyHeight;
      return img.setTexture(key, name).setOrigin(SPRITE_CELL.anchorX / SPRITE_CELL.width, SPRITE_CELL.anchorY / SPRITE_CELL.height).setScale(s, s);
    }
    return this.apply(img, look, kind, dir, pose, placeholderH);
  }

  /** Queue shared SMR12 officials spritesheet lazily for active matches. */
  ensureOfficials(): void {
    if (!smr12Officials || this.scene.textures.exists(SMR12_OFFICIALS_KEY)) return;
    this.scene.load.spritesheet(SMR12_OFFICIALS_KEY, smr12Officials, {
      frameWidth: CAST03_CELL.width,
      frameHeight: CAST03_CELL.height,
    });
    this.smr12Textures.add(SMR12_OFFICIALS_KEY);
    if (!this.scene.load.isLoading()) this.scene.load.start();
  }

  /**
   * Apply an SMR12 extension clip to a Cast 03 player sprite if loaded.
   * Returns `ballOffset` (screen pixels relative to ground anchor) when the clip supplies `ballPx`.
   */
  applySmr12(
    img: Phaser.GameObjects.Image,
    look: RosterLook | SpriteLook,
    clipName: Smr12PlayerClip,
    ageSec: number,
    dir: number,
    placeholderH: number,
    k = 1,
    loop = false,
    holdLast = false,
  ): { applied: boolean; ballOffset: { dx: number; dy: number } | null; done: boolean } {
    const set = (look as RosterLook).set;
    if (!set || !isCast03Set(set)) return { applied: false, ballOffset: null, done: true };
    const clip = smr12ClipFor(set, clipName);
    if (!clip) return { applied: false, ballOffset: null, done: true };
    const sKey = smr12Key(set);
    if (!this.scene.textures.exists(sKey)) return { applied: false, ballOffset: null, done: false };
    const sample = sampleSmr12Clip(clip, ageSec, dir, loop, holdLast);
    const tex = this.scene.textures.get(sKey);
    if (!tex.has(String(sample.frame))) return { applied: false, ballOffset: null, done: sample.done };
    const s = (placeholderH * k) / CAST03_CELL.bodyHeight;
    img
      .setTexture(sKey, sample.frame)
      .setFlipX(sample.flipX)
      .setOrigin(CAST03_CELL.originX, CAST03_CELL.originY)
      .setScale(s, s);
    const ballOffset = sample.ballAnchorOffset
      ? { dx: sample.ballAnchorOffset[0] * s, dy: sample.ballAnchorOffset[1] * s }
      : null;
    return { applied: true, ballOffset, done: sample.done };
  }

  /** Apply an SMR12 official clip (refRun, whistle, assistantRun, offside) to an official sprite. */
  applyOfficial(
    img: Phaser.GameObjects.Image,
    clipName: Smr12OfficialClip,
    ageSec: number,
    dir: number,
    placeholderH: number,
    k = 1,
    loop = true,
    holdLast = false,
  ): boolean {
    if (!this.scene.textures.exists(SMR12_OFFICIALS_KEY)) return false;
    const clip = SMR12_OFFICIAL_CLIPS[clipName];
    if (!clip) return false;
    const sample = sampleSmr12Clip(clip, ageSec, dir, loop, holdLast);
    const tex = this.scene.textures.get(SMR12_OFFICIALS_KEY);
    if (!tex.has(String(sample.frame))) return false;
    const s = (placeholderH * k) / CAST03_CELL.bodyHeight;
    img
      .setTexture(SMR12_OFFICIALS_KEY, sample.frame)
      .setFlipX(sample.flipX)
      .setOrigin(CAST03_CELL.originX, CAST03_CELL.originY)
      .setScale(s, s)
      .setVisible(true);
    return true;
  }

  get size(): number {
    return this.keys.size;
  }

  /** Display scale for a frame so the visible body is `bodyScale x placeholderH` tall, keeping the approved 1.5:1.65 aspect. */
  static scaleFor(placeholderH: number): { x: number; y: number } {
    const k = (PLAYER_ART.bodyScale * placeholderH) / (PLAYER_ART.visibleSourceHeight * SPRITE_FRAME.scaleY);
    return { x: k * SPRITE_FRAME.scaleX, y: k * SPRITE_FRAME.scaleY };
  }

  destroy(): void {
    for (const k of this.keys.keys()) if (this.scene.textures.exists(k)) this.scene.textures.remove(k);
    this.keys.clear();
    for (const s of this.atlases) if (this.scene.textures.exists(atlasKey(s))) this.scene.textures.remove(atlasKey(s));
    this.atlases.clear();
    for (const k of this.smr12Textures) if (this.scene.textures.exists(k)) this.scene.textures.remove(k);
    this.smr12Textures.clear();
  }
}
