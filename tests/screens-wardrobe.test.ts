import { describe, expect, it } from 'vitest';
import {
  HERO_WARDROBE_CELL,
  heroWardrobeAssetId,
  heroWardrobeForScene,
  heroWardrobeUrl,
  isHeroWardrobeAssetId,
  type HeroLook,
  type HeroWardrobeOutfit,
} from '../src/render/art/heroWardrobe';
import { SCREEN_ART } from '../src/render/art/screens';
import { StoryStore } from '../src/game/story/store';

describe('Screens & HeroWardrobe integration', () => {
  it('registers opening portrait/landscape and home hub screen art', () => {
    expect(SCREEN_ART.openingPortrait.width).toBe(941);
    expect(SCREEN_ART.openingPortrait.height).toBe(1672);
    expect(SCREEN_ART.openingLandscape.width).toBe(1672);
    expect(SCREEN_ART.openingLandscape.height).toBe(941);
    expect(SCREEN_ART.homeHub.width).toBe(941);
    expect(SCREEN_ART.homeHub.height).toBe(1672);
    expect(SCREEN_ART.openingPortrait.url).toBeTruthy();
    expect(SCREEN_ART.openingLandscape.url).toBeTruthy();
    expect(SCREEN_ART.homeHub.url).toBeTruthy();
  });

  it('uses exact HeroWardrobe 512x1024 anchor (256, 1008) and visible height 980', () => {
    expect(HERO_WARDROBE_CELL.width).toBe(512);
    expect(HERO_WARDROBE_CELL.height).toBe(1024);
    expect(HERO_WARDROBE_CELL.anchorX).toBe(256);
    expect(HERO_WARDROBE_CELL.anchorY).toBe(1008);
    expect(HERO_WARDROBE_CELL.visibleHeight).toBe(980);
    expect(HERO_WARDROBE_CELL.originX).toBe(0.5);
    expect(HERO_WARDROBE_CELL.originY).toBeCloseTo(1008 / 1024, 6);
  });

  it('resolves all 12 boy and girl wardrobe asset URLs without mixing folders', () => {
    const heroes: HeroLook[] = ['boy', 'girl'];
    const outfits: HeroWardrobeOutfit[] = ['home', 'school-a', 'school-b', 'school-c', 'weekend', 'bedtime'];
    for (const hero of heroes) {
      for (const outfit of outfits) {
        const id = heroWardrobeAssetId(hero, outfit);
        expect(isHeroWardrobeAssetId(id)).toBe(true);
        expect(heroWardrobeUrl(id)).toBeTruthy();
      }
    }
    expect(isHeroWardrobeAssetId('player-boy-school')).toBe(false);
    expect(heroWardrobeUrl('player-boy-school')).toBeNull();
  });

  it('maps school days deterministically per story day, mood, and home/weekend/bedtime contexts', () => {
    // Same school day (_M and _S in same week) keeps one look across the sequence
    expect(heroWardrobeForScene('S1_W01_M')).toBe('school-a');
    expect(heroWardrobeForScene('S1_W01_S')).toBe('school-a');
    expect(heroWardrobeForScene('S1_W05_M')).toBe('school-b');
    expect(heroWardrobeForScene('S1_W05_S')).toBe('school-b');
    expect(heroWardrobeForScene('S1_W08_S')).toBe('school-c');

    // Home, weekend, bedtime
    expect(heroWardrobeForScene('S1_W02_H')).toBe('home');
    expect(heroWardrobeForScene('S1_W04_H')).toBe('home');
    expect(heroWardrobeForScene('S1_W09_H')).toBe('weekend');
    expect(heroWardrobeForScene('S1_W01_P')).toBe('bedtime');
    expect(heroWardrobeForScene('S1_W02_E')).toBe('bedtime');

    // Prologue, aquarium, and pitch scenes never overlay alternate wardrobe
    expect(heroWardrobeForScene('S1_PRO_DEPART')).toBeNull();
    expect(heroWardrobeForScene('S1_PRO_ROOM')).toBeNull();
    expect(heroWardrobeForScene('S1_W03_G')).toBeNull();
    expect(heroWardrobeForScene('S1_W02_T')).toBeNull();
  });

  it('StoryStore.hasValidSave returns false before any save and true for valid or recoverable legacy saves', async () => {
    const store = await StoryStore.open(undefined);
    expect(await store.hasValidSave('main')).toBe(false);
    const began = await store.begin('main');
    expect(began.ok).toBe(true);
    expect(await store.hasValidSave('main')).toBe(true);

    // Recoverable older Season One (s1-v1.0) Week 3+ save keeps Continue enabled so Restart story can preserve career.
    const mem = (store as unknown as { memory: Map<string, unknown> }).memory;
    mem.set('legacy-w3', { schema: 1, careerId: 'legacy-w3', contentVersion: 's1-v1.0', sceneId: 'S1_W03_G', nodeId: 'n1' });
    expect(await store.hasValidSave('legacy-w3')).toBe(true);
    // Corrupt/unparseable record stays disabled.
    mem.set('corrupt', { bad: true });
    expect(await store.hasValidSave('corrupt')).toBe(false);
  });
});
