/**
 * Alternate protagonist cutscene wardrobe overlays (HeroWardrobe/{boy,girl}/*.webp).
 * Pure module (no Phaser/DOM imports) so unit tests verify mapping and geometry directly.
 *
 * Cell geometry (per HeroWardrobe/DEVIN.md):
 * - 512x1024 RGBA static cutscene overlay
 * - anchor (256, 1008) -> origin (0.5, 1008/1024)
 * - visible height 980 px -> uniform scale = targetHeight / 980
 */
export type HeroLook = 'boy' | 'girl';
export type HeroWardrobeOutfit = 'home' | 'school-a' | 'school-b' | 'school-c' | 'weekend' | 'bedtime';

export const HERO_WARDROBE_CELL = Object.freeze({
  width: 512,
  height: 1024,
  anchorX: 256,
  anchorY: 1008,
  visibleHeight: 980,
  originX: 256 / 512,
  originY: 1008 / 1024,
});

export const HERO_WARDROBE_PREFIX = 'hero-wardrobe:';

export const heroWardrobeAssetId = (hero: HeroLook, outfit: HeroWardrobeOutfit): string =>
  `${HERO_WARDROBE_PREFIX}${hero}/${outfit}`;

export const isHeroWardrobeAssetId = (id: string | null | undefined): boolean =>
  typeof id === 'string' && id.startsWith(HERO_WARDROBE_PREFIX);

const SCHOOL_ROTATION: readonly HeroWardrobeOutfit[] = ['school-a', 'school-b', 'school-c'];

/**
 * Deterministic scene-id -> HeroWardrobe outfit mapping.
 * - One school look per story day/week (same across _M and _S, preserved across save/reload).
 * - Scripted dominant moods: W01 arrival (school-a), W05 science/thoughtful (school-b), W08 tense (school-c).
 * - Nighttime home scenes (_P, _E) -> bedtime; daytime home (_H, identity) -> home; tournament weekend -> weekend.
 * - Match/training pitch scenes (_T, _G, _C, _A, _D, _B) return null to preserve team kits.
 */
export function heroWardrobeForScene(sceneId: string | null): HeroWardrobeOutfit | null {
  if (!sceneId) return null;
  if (sceneId === 'S1_PRO_DEPART' || sceneId === 'S1_PRO_ARRIVE' || sceneId === 'S1_PRO_ROOM' || sceneId === 'S1_W01_F') {
    return null; // protagonist already painted in prologue/aquarium backdrops
  }
  if (sceneId === 'S1_PRO_IDENTITY') return 'home';
  if (sceneId === 'S1_W01_P' || /_E$/.test(sceneId)) return 'bedtime';
  if (sceneId === 'S1_W09_H' || sceneId === 'S1_W09_ARRIVE' || sceneId.startsWith('S1_END_')) return 'weekend';
  if (/_H$/.test(sceneId)) return 'home';

  const m = /^S1_W(\d+)_(M|S)$/.exec(sceneId);
  if (m) {
    const week = Number(m[1]);
    if (week === 1) return 'school-a';
    if (week === 5) return 'school-b';
    if (week === 8) return 'school-c';
    return SCHOOL_ROTATION[(Math.max(1, week) - 1) % SCHOOL_ROTATION.length]!;
  }
  return null;
}

const rawUrls = import.meta.glob('../../assets/art/hero-wardrobe/*/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

const keyOf = (p: string): string => {
  const parts = p.split('/');
  const hero = parts[parts.length - 2] ?? '';
  const file = (parts[parts.length - 1] ?? '').replace(/\.webp$/, '');
  return `${hero}/${file}`;
};

const URLS: ReadonlyMap<string, string> = new Map(Object.entries(rawUrls).map(([p, u]) => [keyOf(p), u] as const));

export function heroWardrobeUrl(assetId: string): string | null {
  if (!isHeroWardrobeAssetId(assetId)) return null;
  return URLS.get(assetId.slice(HERO_WARDROBE_PREFIX.length)) ?? null;
}
