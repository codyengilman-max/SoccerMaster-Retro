/**
 * MomOutfits transparent 512x1024 cutscene overlays (pure, no Phaser/DOM imports).
 * Anchor (256, 1010), normalized visible height 998 px.
 * - weekend: casual days (S1_W02_H)
 * - sideline: sporting / tournament scenes (S1_W09_H, pitch/match scenes when Mom is not painted in)
 * - blazer: work / weekday scenes (S1_W04_H)
 * - Night scenes (S1_W01_P) preserve existing sleepwear/casual portraits.
 * - Never stack over painted Mom (suppressed whenever Story06 full still or embedded caregiver is active).
 */
export type MomWardrobeId = 'mom-weekend' | 'mom-sideline' | 'mom-blazer';

export const MOM_OUTFIT_CELL = Object.freeze({
  width: 512,
  height: 1024,
  anchorX: 256,
  anchorY: 1010,
  visibleHeight: 998,
  originX: 256 / 512,
  originY: 1010 / 1024,
});

export const MOM_OUTFIT_PREFIX = 'mom-outfit:';
export const momOutfitAssetId = (id: MomWardrobeId): string => `${MOM_OUTFIT_PREFIX}${id}`;
export const isMomOutfitAssetId = (id: string | null | undefined): boolean =>
  typeof id === 'string' && id.startsWith(MOM_OUTFIT_PREFIX);

/** Scene-id -> Mom wardrobe overlay. Returns null for night scenes (preserves existing sleepwear/casual) or unmapped scenes. */
export function momWardrobeForScene(sceneId: string | null): MomWardrobeId | null {
  if (!sceneId) return null;
  if (sceneId === 'S1_W01_P') return null; // Friday night kitchen: preserve existing sleepwear/casual portrait
  if (sceneId === 'S1_W02_H') return 'mom-weekend';
  if (sceneId === 'S1_W04_H') return 'mom-blazer';
  if (sceneId === 'S1_W09_H') return 'mom-sideline';
  if (/_(M|C|T)$/.test(sceneId)) return 'mom-sideline';
  return null;
}

const rawUrls = import.meta.glob('../../assets/art/mom-outfits/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;
const base = (p: string): string => p.slice(p.lastIndexOf('/') + 1, p.lastIndexOf('.'));
const URLS: ReadonlyMap<string, string> = new Map(Object.entries(rawUrls).map(([p, u]) => [base(p), u] as const));

export function momOutfitUrl(assetId: string): string | null {
  if (!isMomOutfitAssetId(assetId)) return null;
  return URLS.get(assetId.slice(MOM_OUTFIT_PREFIX.length)) ?? null;
}
