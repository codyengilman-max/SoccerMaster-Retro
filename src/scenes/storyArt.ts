import Phaser from 'phaser';
import { BACKDROP_FOCUS, CAST_IN_BACKDROP, PREFETCH_ORDER, SPEAKER_ROLE, artAsset, isAllowedAsset, sceneVisual, type CastRole, type SceneVisual } from '../render/art/catalog';
import { isCast03Enabled } from '../render/art/cast03Flag';
import { phoneAsset, phoneRoles, phoneStage } from '../render/art/phonePoses';
import { momPortrait, momSceneAssets } from '../render/art/momPortraits';
import { MOM_OUTFIT_CELL, isMomOutfitAssetId, momOutfitAssetId, momOutfitUrl, momWardrobeForScene } from '../render/art/momOutfits';
import { HERO_WARDROBE_CELL, heroWardrobeAssetId, heroWardrobeForScene, heroWardrobeUrl, isHeroWardrobeAssetId } from '../render/art/heroWardrobe';
import {
  STORY06_MARGIN_COLOR,
  feedPanelRect,
  fitStory06,
  resolveStory06,
  story06CueForScene,
  tournamentBoardRect,
  weekOfSceneId,
  type Story06Resolution,
} from '../render/art/story06';
import { artTextureKey, artUrl } from '../render/art/urls';
import { coverWithFocus } from '../render/layout';
import { CSS, FONT_FAMILY, PALETTE } from '../render/theme';

/** Upper bound on cutscene textures resident at once (current scene's backdrop + cast, plus slack). */
export const STORY_ART_MAX_TEXTURES = 16;
const ENTER_MS = 260;
const LIFT_MS = 140;

export interface StoryArtFrame {
  readonly sceneId: string | null;
  readonly appearance: 'boy' | 'girl' | null;
  readonly speaker: string | null;
  /** Current story node: picks Mom's expression for this line. */
  readonly nodeId?: string | null;
  /** Portraits are shown only on spoken lines; narration, choices and hand-offs clear them. */
  readonly showCast: boolean;
  readonly width: number;
  readonly height: number;
  /** Top of the free stage (below the top bar) and the panel's top edge. */
  readonly top: number;
  readonly panelY: number;
  /** Event-bound backdrop (e.g. live standings) replacing the scene's own; must be allowlisted. */
  readonly backgroundOverride?: string | null;
  /** Exact backdrop placement (top-left, uniform scale) when a scene shares one transform with its stage. */
  readonly backdropPlacement?: { readonly x: number; readonly y: number; readonly scale: number } | null;
  /** Story06 live resolution inputs (never inferred from art or preview). */
  readonly week?: number;
  readonly overall?: number;
  readonly transferred?: boolean;
  /** Live feed metadata for Story06 feed beats (weeks 8, 9, 13, 15). */
  readonly feedInfo?: { readonly club: string; readonly caption: string; readonly rank?: string | null } | null;
}

type CastState = 'shown' | 'loading' | 'gap' | 'failed';
interface Slot { role: CastRole; base: string | null; phoneOnly: boolean; assetId: string | null; img: Phaser.GameObjects.Image | null; box: Phaser.GameObjects.Graphics; label: Phaser.GameObjects.Text; state: CastState; x: number; placed: boolean }

/**
 * Cutscene backdrop + static portraits for StoryScene. Presentation only: reads the scene id, the saved
 * boy/girl choice and the current speaker; never touches story state, saves, rewards or input. Unknown
 * scenes and missing/failed images fall back to labelled neutral placeholders.
 */
export class StoryArt {
  private readonly scene: Phaser.Scene;
  private readonly marginG: Phaser.GameObjects.Graphics;
  private readonly bgImage: Phaser.GameObjects.Image;
  private readonly overlayG: Phaser.GameObjects.Graphics;
  private readonly overlayTitle: Phaser.GameObjects.Text;
  private readonly overlayBody: Phaser.GameObjects.Text;
  private slots: Slot[] = [];
  private visual: SceneVisual | null = null;
  private story06: Story06Resolution | null = null;
  private visualKey = '';
  private speakerRole: CastRole | null = null;
  private readonly failed = new Set<string>();
  private readonly owned = new Set<string>();
  private destroyed = false;
  private last: StoryArtFrame | null = null;

  constructor(scene: Phaser.Scene, private readonly reducedMotion: boolean) {
    this.scene = scene;
    this.marginG = scene.add.graphics().setDepth(-2.5).setVisible(false);
    this.bgImage = scene.add.image(0, 0, '__DEFAULT').setDepth(-2).setVisible(false).setName('story-art-bg');
    this.overlayG = scene.add.graphics().setDepth(-1.5).setVisible(false);
    this.overlayTitle = scene.add
      .text(0, 0, '', { fontFamily: FONT_FAMILY, fontStyle: 'bold', fontSize: '14px', color: CSS.ink, align: 'center' })
      .setOrigin(0.5, 0)
      .setDepth(-1.4)
      .setVisible(false);
    this.overlayBody = scene.add
      .text(0, 0, '', { fontFamily: FONT_FAMILY, fontSize: '11px', color: CSS.ink, align: 'center' })
      .setOrigin(0.5, 0)
      .setDepth(-1.4)
      .setVisible(false);
    scene.load.on(Phaser.Loader.Events.FILE_COMPLETE, this.onLoaded, this);
    scene.load.on(Phaser.Loader.Events.FILE_LOAD_ERROR, this.onFailed, this);
  }

  /** True when an art backdrop is on screen (StoryScene then skips its code-drawn backdrop). */
  get hasBackdrop(): boolean {
    return this.bgImage.visible || this.story06 !== null;
  }

  /** True when the current scene has a mapped cast (portraits or labelled gaps); the code portrait is the fallback otherwise. */
  get hasCast(): boolean {
    return this.story06 === null && this.slots.length > 0;
  }

  /** True when the backdrop itself paints the characters or a Story06 full still suppresses all pop-up portraits. */
  get castInBackdrop(): boolean {
    if (this.story06 !== null) return true;
    return this.bgImage.visible && (this.visual?.continuityFlags.includes(CAST_IN_BACKDROP) ?? false);
  }

  /** True when the selected backdrop already paints this character. */
  embeds(role: CastRole | null): boolean {
    return role !== null && (this.visual?.embeddedCharacters.includes(role) ?? false);
  }

  update(f: StoryArtFrame): void {
    if (this.destroyed) return;
    this.last = f;
    const override = f.backgroundOverride && isAllowedAsset(f.backgroundOverride) ? f.backgroundOverride : null;
    const week = f.week ?? weekOfSceneId(f.sceneId);
    const overall = f.overall ?? 0;
    const transferred = f.transferred === true;
    const onPhoneLine = phoneStage(f.sceneId, f.nodeId ?? null) !== null;
    const s06 = isCast03Enabled() && !override && !onPhoneLine
      ? resolveStory06(story06CueForScene(f.sceneId), { hero: f.appearance, week, overall, transferred })
      : null;
    const key = `${f.sceneId}|${f.appearance}|${override}|${s06?.key ?? ''}`;
    const entering = key !== this.visualKey;
    if (entering) {
      this.visualKey = key;
      this.story06 = s06;
      const v = sceneVisual(f.sceneId, f.appearance);
      this.visual = s06 ? null : v && override ? { ...v, backgroundAssetId: override, cast: [] } : v;
      this.rebuildSlots();
      this.request();
    }
    const role = f.speaker ? (SPEAKER_ROLE[f.speaker] ?? null) : null;
    const speakerChanged = role !== this.speakerRole;
    this.speakerRole = role;
    this.applyBeat(f);
    this.placeBackdrop(f);
    this.placeCast(f, entering, speakerChanged);
  }

  describe(): unknown {
    const v = this.visual;
    return {
      scene: v?.sceneId ?? (this.story06 ? (this.last?.sceneId ?? null) : null),
      mapped: v !== null || this.story06 !== null,
      revision: v?.revision ?? (this.story06 ? 'story06' : null),
      background: this.story06 ? this.story06.src : (v?.backgroundAssetId ?? null),
      story06: this.story06 ? { cue: this.story06.cue, hero: this.story06.hero, event: this.story06.event, feed: this.story06.feed, portraitsSuppressed: true } : null,
      castInBackdrop: this.castInBackdrop,
      embedded: v?.embeddedCharacters ?? [],
      nodeId: this.last?.nodeId ?? null,
      backgroundShown: this.bgImage.visible,
      speakerRole: this.speakerRole,
      cast: this.slots.map((s) => ({ role: s.role, assetId: s.assetId, state: s.state, visible: (s.img?.visible ?? false) || s.box.visible, speaking: s.role === this.speakerRole, alpha: s.img?.alpha ?? s.box.alpha, x: s.x })),
      textures: [...this.owned].filter((k) => this.scene.textures.exists(k)).length,
      reducedMotion: this.reducedMotion,
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.scene.load.off(Phaser.Loader.Events.FILE_COMPLETE, this.onLoaded, this);
    this.scene.load.off(Phaser.Loader.Events.FILE_LOAD_ERROR, this.onFailed, this);
    this.clearSlots();
    this.marginG.destroy();
    this.overlayG.destroy();
    this.overlayTitle.destroy();
    this.overlayBody.destroy();
    for (const k of this.owned) if (this.scene.textures.exists(k)) this.scene.textures.remove(k);
    this.owned.clear();
  }

  private wanted(v: SceneVisual | null = this.visual): string[] {
    if (!v) return [];
    const cast = v.presentation === 'cutscene' ? v.cast : [];
    const hasCaregiver = cast.some((c) => c.role === 'caregiver');
    const mom = hasCaregiver ? momSceneAssets(v.sceneId).filter(isAllowedAsset) : [];
    const momOutfit = hasCaregiver && isCast03Enabled() ? momWardrobeForScene(v.sceneId) : null;
    if (momOutfit) mom.push(momOutfitAssetId(momOutfit));
    const look = cast.find((c) => c.role === 'player')?.visualId;
    const heroLook = look === 'boy' || look === 'girl' ? look : null;
    const heroOutfit = heroLook && isCast03Enabled() ? heroWardrobeForScene(v.sceneId) : null;
    const heroAssets = heroLook && heroOutfit ? [heroWardrobeAssetId(heroLook, heroOutfit)] : [];
    const phones = phoneRoles(v.sceneId).map((r) => phoneAsset(r, heroLook)).filter((x): x is string => x !== null && isAllowedAsset(x));
    return [...new Set([v.backgroundAssetId, ...cast.map((c) => c.assetId), ...mom, ...heroAssets, ...phones])].filter((x): x is string => x !== null);
  }

  private request(): void {
    // Load Story06 full still on demand when active.
    if (this.story06) {
      const { key, url } = this.story06;
      if (!this.scene.textures.exists(key) && !this.failed.has(key)) {
        if (!url) {
          this.failed.add(key);
        } else {
          this.scene.load.image(key, url);
          if (!this.scene.load.isLoading()) this.scene.load.start();
        }
      }
      return;
    }
    // Current scene first, then the next authored scene so its art is ready when the story moves on.
    const cur = this.visual?.sceneId ?? null;
    const i = cur ? PREFETCH_ORDER.indexOf(cur) : -1;
    const next = i >= 0 ? sceneVisual(PREFETCH_ORDER[i + 1], this.last?.appearance ?? null) : null;
    const want = [...new Set([...this.wanted(), ...this.wanted(next)])];
    const keep = new Set(want.map(artTextureKey));
    // Bound residency: drop textures the current scene does not use.
    for (const k of [...this.owned]) {
      if (this.owned.size <= STORY_ART_MAX_TEXTURES - want.length) break;
      if (!keep.has(k) && this.scene.textures.exists(k)) {
        this.scene.textures.remove(k);
        this.owned.delete(k);
      }
    }
    let queued = false;
    for (const id of want) {
      const key = artTextureKey(id);
      const url = isMomOutfitAssetId(id) ? momOutfitUrl(id) : isHeroWardrobeAssetId(id) ? heroWardrobeUrl(id) : artUrl(id);
      if (this.scene.textures.exists(key) || this.failed.has(key)) continue;
      if (!url) {
        this.failed.add(key);
        continue;
      }
      this.scene.load.image(key, url);
      queued = true;
    }
    if (queued && !this.scene.load.isLoading()) this.scene.load.start();
  }

  private onLoaded(key: string, type: string): void {
    if (this.destroyed || type !== 'image' || (!key.startsWith('art-v1:') && !key.startsWith('story06:'))) return;
    this.owned.add(key);
    this.refreshImages(true);
  }

  private onFailed(file: Phaser.Loader.File): void {
    const k = String(file.key);
    if (this.destroyed || (!k.startsWith('art-v1:') && !k.startsWith('story06:'))) return;
    this.failed.add(k);
    this.refreshImages(false);
  }

  private refreshImages(fadeIn: boolean): void {
    for (const s of this.slots) this.bindImage(s, fadeIn);
    if (this.last) {
      this.placeBackdrop(this.last);
      this.placeCast(this.last, false, false);
    }
    this.onChange?.();
  }

  /** StoryScene redraws its code-drawn backdrop when art arrives or fails. */
  onChange: (() => void) | null = null;

  private rebuildSlots(): void {
    this.clearSlots();
    const v = this.visual;
    if (!v || v.presentation !== 'cutscene') return;
    this.slots = v.cast.map((c) => {
      const box = this.scene.add.graphics().setDepth(-1).setVisible(false);
      const label = this.scene.add
        .text(0, 0, '', { fontFamily: FONT_FAMILY, fontSize: '12px', color: CSS.cream, align: 'center' })
        .setOrigin(0.5)
        .setDepth(-1)
        .setVisible(false);
      const s: Slot = { role: c.role, base: c.assetId, phoneOnly: c.outfit === 'phone', assetId: c.assetId, img: null, box, label, state: c.assetId ? 'loading' : 'gap', x: 0, placed: false };
      this.bindImage(s, false);
      return s;
    });
  }

  private bindImage(s: Slot, fadeIn: boolean): void {
    if (!s.assetId) return;
    const key = artTextureKey(s.assetId);
    if (this.failed.has(key)) {
      s.state = 'failed';
      s.img?.destroy();
      s.img = null;
      return;
    }
    if (s.img || !this.scene.textures.exists(key)) return;
    const isMomCutout = isMomOutfitAssetId(s.assetId);
    const isHeroCutout = isHeroWardrobeAssetId(s.assetId);
    const ox = isMomCutout ? MOM_OUTFIT_CELL.originX : isHeroCutout ? HERO_WARDROBE_CELL.originX : 0.5;
    const oy = isMomCutout ? MOM_OUTFIT_CELL.originY : isHeroCutout ? HERO_WARDROBE_CELL.originY : 1;
    s.img = this.scene.add
      .image(0, 0, key)
      .setOrigin(ox, oy)
      .setDepth(-1)
      .setName(`story-art-${s.role}`);
    s.placed = false;
    s.state = 'shown';
    if (fadeIn && !this.reducedMotion) {
      s.img.setAlpha(0);
      this.scene.tweens.add({ targets: s.img, alpha: 1, duration: ENTER_MS });
    }
  }

  /** Mom's expression for the current line (her outfit is fixed for the scene). Stale or late textures never show. */
  private applyBeat(f: StoryArtFrame): void {
    const stage = phoneStage(this.visual?.sceneId ?? null, f.nodeId ?? null);
    for (const s of this.slots) {
      if (!s.base) continue;
      const onPhone = stage?.some((r) => r.role === s.role && r.phone) ?? false;
      const momWardrobe = s.role === 'caregiver' && !onPhone && isCast03Enabled() ? momWardrobeForScene(this.visual?.sceneId ?? null) : null;
      const heroOutfit = s.role === 'player' && !onPhone && isCast03Enabled() && (f.appearance === 'boy' || f.appearance === 'girl')
        ? heroWardrobeForScene(this.visual?.sceneId ?? null)
        : null;
      const want = onPhone
        ? phoneAsset(s.role, f.appearance ?? null)
        : s.role === 'caregiver'
          ? (momWardrobe ? momOutfitAssetId(momWardrobe) : momPortrait(this.visual?.sceneId ?? null, f.nodeId ?? null))
          : heroOutfit && f.appearance
            ? heroWardrobeAssetId(f.appearance, heroOutfit)
            : s.base;
      if (!want || want === s.assetId || (!isMomOutfitAssetId(want) && !isHeroWardrobeAssetId(want) && !isAllowedAsset(want))) continue;
      s.assetId = want;
      const key = artTextureKey(want);
      if (s.img && this.scene.textures.exists(key)) {
        const isMomCutout = isMomOutfitAssetId(want);
        const isHeroCutout = isHeroWardrobeAssetId(want);
        const ox = isMomCutout ? MOM_OUTFIT_CELL.originX : isHeroCutout ? HERO_WARDROBE_CELL.originX : 0.5;
        const oy = isMomCutout ? MOM_OUTFIT_CELL.originY : isHeroCutout ? HERO_WARDROBE_CELL.originY : 1;
        s.img.setTexture(key).setOrigin(ox, oy);
        s.state = 'shown';
        continue;
      }
      if (s.img) this.scene.tweens.killTweensOf(s.img);
      s.img?.destroy();
      s.img = null;
      s.state = 'loading';
      this.bindImage(s, false);
    }
  }

  private clearSlots(): void {
    for (const s of this.slots) {
      if (s.img) this.scene.tweens.killTweensOf(s.img);
      s.img?.destroy();
      s.box.destroy();
      s.label.destroy();
    }
    this.slots = [];
  }

  private placeBackdrop(f: StoryArtFrame): void {
    if (this.story06) {
      const stageH = Math.max(1, f.panelY - f.top);
      this.marginG.clear().fillStyle(STORY06_MARGIN_COLOR, 1).fillRect(0, 0, f.width, f.panelY).setVisible(true);
      this.overlayG.clear().setVisible(false);
      this.overlayTitle.setVisible(false);
      this.overlayBody.setVisible(false);
      const { key } = this.story06;
      if (!this.scene.textures.exists(key)) {
        this.bgImage.setVisible(false);
        return;
      }
      if (this.bgImage.texture.key !== key) this.bgImage.setTexture(key);
      const fitted = fitStory06(f.width, stageH, this.bgImage.width, this.bgImage.height);
      const fx = fitted.x;
      const fy = f.top + fitted.y;
      this.bgImage.setDisplaySize(fitted.w, fitted.h).setPosition(fx + fitted.w / 2, fy + fitted.h / 2).setVisible(true);
      if (this.story06.event) {
        const board = tournamentBoardRect({ x: fx, y: fy, w: fitted.w, h: fitted.h });
        const titleSize = Math.max(10, Math.min(20, Math.round(board.w * 0.14)));
        const bodySize = Math.max(9, Math.min(14, Math.round(board.w * 0.1)));
        this.overlayG
          .fillStyle(PALETTE.cream, 0.92)
          .fillRoundedRect(board.x, board.y, board.w, board.h, 6)
          .lineStyle(2, PALETTE.ink, 1)
          .strokeRoundedRect(board.x, board.y, board.w, board.h, 6)
          .setVisible(true);
        this.overlayTitle
          .setText(this.story06.event)
          .setFontSize(titleSize)
          .setWordWrapWidth(Math.max(40, board.w - 10), true)
          .setPosition(board.x + board.w / 2, board.y + Math.max(6, board.h * 0.12))
          .setVisible(true);
        this.overlayBody
          .setText('Live Fixtures & Bracket')
          .setFontSize(bodySize)
          .setWordWrapWidth(Math.max(40, board.w - 10), true)
          .setPosition(board.x + board.w / 2, this.overlayTitle.y + this.overlayTitle.height + 6)
          .setVisible(true);
      } else if (this.story06.feed && f.feedInfo) {
        const panel = feedPanelRect({ x: fx, y: fy, w: fitted.w, h: fitted.h });
        const titleSize = Math.max(10, Math.min(16, Math.round(panel.w * 0.09)));
        const bodySize = Math.max(9, Math.min(13, Math.round(panel.w * 0.075)));
        this.overlayG
          .fillStyle(PALETTE.cream, 0.94)
          .fillRoundedRect(panel.x, panel.y, panel.w, panel.h, 8)
          .lineStyle(2, PALETTE.ink, 1)
          .strokeRoundedRect(panel.x, panel.y, panel.w, panel.h, 8)
          .setVisible(true);
        this.overlayTitle
          .setText(f.feedInfo.rank ? `${f.feedInfo.club} • ${f.feedInfo.rank}` : f.feedInfo.club)
          .setFontSize(titleSize)
          .setWordWrapWidth(Math.max(40, panel.w - 12), true)
          .setPosition(panel.x + panel.w / 2, panel.y + 8)
          .setVisible(true);
        this.overlayBody
          .setText(f.feedInfo.caption)
          .setFontSize(bodySize)
          .setWordWrapWidth(Math.max(40, panel.w - 12), true)
          .setPosition(panel.x + panel.w / 2, this.overlayTitle.y + this.overlayTitle.height + 6)
          .setVisible(true);
      }
      return;
    }
    this.marginG.clear().setVisible(false);
    this.overlayG.clear().setVisible(false);
    this.overlayTitle.setVisible(false);
    this.overlayBody.setVisible(false);
    const id = this.visual?.backgroundAssetId;
    const key = id ? artTextureKey(id) : '';
    if (!id || !this.scene.textures.exists(key)) {
      this.bgImage.setVisible(false);
      return;
    }
    if (this.bgImage.texture.key !== key) this.bgImage.setTexture(key);
    const at = f.backdropPlacement;
    if (at) {
      this.bgImage.setScale((at.scale * (artAsset(id)?.width ?? this.bgImage.width)) / this.bgImage.width).setPosition(at.x + (this.bgImage.displayWidth / 2), at.y + this.bgImage.displayHeight / 2).setVisible(true);
      return;
    }
    // Cover the area above the panel; the panel itself is near-opaque.
    const h = Math.max(1, f.panelY);
    const focus = BACKDROP_FOCUS[id];
    if (focus) {
      const c = coverWithFocus(this.bgImage.width, this.bgImage.height, f.width, h, f.top, focus);
      this.bgImage.setScale(c.scale).setPosition(c.x, c.y).setVisible(true);
      return;
    }
    const k = Math.max(f.width / this.bgImage.width, h / this.bgImage.height);
    this.bgImage.setScale(k).setPosition(f.width / 2, h / 2).setVisible(true);
  }

  private placeCast(f: StoryArtFrame, entering: boolean, speakerChanged: boolean): void {
    if (!this.slots.length) return;
    // On a phone moment only the characters it lists show; phone-only characters never show otherwise.
    // Only those who can show take a place, so no more than three portraits ever share the screen.
    const stage = phoneStage(this.visual?.sceneId ?? null, f.nodeId ?? null);
    const staged = (s: Slot) => (stage ? stage.some((r) => r.role === s.role) : !s.phoneOnly);
    const lanes = this.slots.filter(staged);
    const n = Math.max(1, lanes.length);
    const room = Math.max(40, f.panelY - f.top);
    // Portraits are 2:3; show the top ~78% above the panel so heads never clip the top bar.
    let h = room / 0.78;
    let w = (h * 2) / 3;
    const maxW = (f.width * 0.94) / Math.max(n, 1.6);
    if (w > maxW) {
      w = maxW;
      h = (w * 3) / 2;
    }
    const bottom = f.panelY + h * 0.22;
    this.slots.forEach((s, i) => {
      s.x = Math.round(f.width * ((Math.max(0, lanes.indexOf(s)) + 1) / (n + 1)));
      const speaking = this.speakerRole !== null && s.role === this.speakerRole;
      const anySpeaker = this.speakerRole !== null && this.slots.some((o) => o.role === this.speakerRole);
      // A character painted into the backdrop never gets a second portrait. Over a painting that already shows
      // some of the cast, the others (e.g. Mom over the aquarium) appear only while they speak.
      const show = f.showCast && staged(s) && !this.embeds(s.role) && (!this.castInBackdrop || speaking);
      const dim = show && anySpeaker && !speaking;
      const alpha = show ? 1 : 0;
      const lift = speaking ? Math.round(h * 0.025) : 0;
      if (s.img) {
        s.box.setVisible(false);
        s.label.setVisible(false);
        const isMomCutout = isMomOutfitAssetId(s.assetId);
        const isHeroCutout = isHeroWardrobeAssetId(s.assetId);
        const sizePortrait = (img: Phaser.GameObjects.Image) => {
          if (isMomCutout) {
            const sc = h / MOM_OUTFIT_CELL.visibleHeight;
            img.setOrigin(MOM_OUTFIT_CELL.originX, MOM_OUTFIT_CELL.originY).setScale(sc, sc).setFlipX(false);
          } else if (isHeroCutout) {
            const sc = h / HERO_WARDROBE_CELL.visibleHeight;
            // Mirror when protagonist stands on the right half facing left toward another character.
            const faceLeft = lanes.length > 1 && s.x > f.width * 0.52;
            img.setOrigin(HERO_WARDROBE_CELL.originX, HERO_WARDROBE_CELL.originY).setScale(sc, sc).setFlipX(faceLeft);
          } else {
            img.setOrigin(0.5, 1).setDisplaySize(w, h).setFlipX(false);
          }
        };
        sizePortrait(s.img);
        s.img.setVisible(show).setTint(dim ? 0x9c968c : 0xffffff);
        const ty = bottom - lift;
        if (this.reducedMotion) s.img.setPosition(s.x, ty).setAlpha(alpha);
        else if (entering) {
          this.scene.tweens.killTweensOf(s.img);
          const from = s.x < f.width / 2 ? -1 : s.x > f.width / 2 ? 1 : 0;
          s.img.setPosition(s.x + from * 24, ty).setAlpha(0);
          this.scene.tweens.add({ targets: s.img, x: s.x, alpha, duration: ENTER_MS, delay: i * 60, ease: 'Sine.easeOut' });
        } else if (speakerChanged) {
          this.scene.tweens.killTweensOf(s.img);
          s.img.setX(s.x);
          this.scene.tweens.add({ targets: s.img, y: ty, alpha, duration: LIFT_MS, ease: 'Sine.easeOut' });
        } else if (!this.scene.tweens.isTweening(s.img)) s.img.setPosition(s.x, ty).setAlpha(alpha);
        // Still fading in after a late load: it has never been placed, so position it now (the fade keeps running).
        else if (!s.placed) s.img.setPosition(s.x, ty);
        else sizePortrait(s.img);
        s.placed = true;
      } else {
        // Labelled neutral fallback: never another character's art.
        const bw = Math.min(w * 0.7, 120);
        const bh = Math.min(room * 0.7, 150);
        const label = s.state === 'loading' ? '' : `${s.state === 'failed' ? 'Art unavailable' : 'Art gap'}\n${s.role === 'player' ? 'Player' : (artAsset(s.role)?.label ?? s.role)}`;
        s.box.clear().fillStyle(PALETTE.ink, 0.35).fillRoundedRect(s.x - bw / 2, f.panelY - bh - 6, bw, bh, 12).setVisible(show && s.state !== 'loading').setAlpha(alpha);
        s.label.setText(label).setPosition(s.x, f.panelY - bh / 2 - 6).setVisible(show && s.state !== 'loading').setAlpha(alpha);
      }
    });
  }
}
