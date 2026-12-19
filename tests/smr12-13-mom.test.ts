import { describe, expect, it } from 'vitest';
import {
  SMR12_FIELD_CLIPS,
  SMR12_KEEPER_CLIPS,
  SMR12_OFFICIAL_CLIPS,
  sampleSmr12Clip,
  smr12ClipFor,
  smr12Key,
} from '../src/render/art/smr12';
import { SMR13_EFFECTS, ballSpinFrame, cornerFlagFrame } from '../src/render/art/smr13Specs';
import { MOM_OUTFIT_CELL, isMomOutfitAssetId, momOutfitAssetId, momWardrobeForScene } from '../src/render/art/momOutfits';

describe('SMR12 action clips, ballPx mirroring, and full-path texture keys', () => {
  it('preserves full path in texture keys so Batavia Blake and Horizon Blake never collide', () => {
    expect(smr12Key('fcb03-blake')).toBe('smr12:batavia/blake');
    expect(smr12Key('nh03-blake')).toBe('smr12:horizon/blake');
    expect(smr12Key('op03-royal_salt_01')).toBe('smr12:opponents/royal_salt/royal_salt_01');
    expect(smr12Key('op03-sol_vista_09')).toBe('smr12:opponents/sol_vista/sol_vista_09');
  });

  it('resolves field clips vs keeper clips strictly by role', () => {
    expect(smr12ClipFor('fcb03-boy', 'passUp')).toBe(SMR12_FIELD_CLIPS.passUp);
    expect(smr12ClipFor('fcb03-boy', 'holdScan')).toBeNull();
    expect(smr12ClipFor('fcb03-keeper', 'holdScan')).toBe(SMR12_KEEPER_CLIPS.holdScan);
    expect(smr12ClipFor('fcb03-keeper', 'throwIn')).toBeNull();
    expect(smr12ClipFor('op03-valley_rising_09', 'diveDown')).toBe(SMR12_KEEPER_CLIPS.diveDown);
  });

  it('mirrors throwIn ballPx X around cell width 160 when facing west and never mirrors vertical dirs', () => {
    const throwIn = SMR12_FIELD_CLIPS.throwIn!;
    // Frame index 4 has ballPx [84, 43] -> east offset = [4, -77], west offset = [(160-84)-80, -77] = [-4, -77]
    const east = sampleSmr12Clip(throwIn, 0.41, 0, false, true);
    const west = sampleSmr12Clip(throwIn, 0.41, 4, false, true);
    const up = sampleSmr12Clip(throwIn, 0.41, 6, false, true);
    expect(east.frame).toBe(76);
    expect(east.flipX).toBe(false);
    expect(east.ballAnchorOffset).toEqual([4, -77]);
    expect(west.flipX).toBe(true);
    expect(west.ballAnchorOffset).toEqual([-4, -77]);
    expect(up.flipX).toBe(false);
  });

  it('provides holdScan ballPx offsets and official clips', () => {
    const hold = sampleSmr12Clip(SMR12_KEEPER_CLIPS.holdScan!, 0.3, 0, true);
    expect(hold.frame).toBe(13);
    expect(hold.ballAnchorOffset).toEqual([-1, -63]);
    expect(sampleSmr12Clip(SMR12_OFFICIAL_CLIPS.offside!, 1.0, 0, false, true).frame).toBe(15);
    expect(sampleSmr12Clip(SMR12_OFFICIAL_CLIPS.whistle!, 0.0, 4, false, true).flipX).toBe(true);
  });
});

describe('SMR13 effects specs, ball spin, and corner flag phases', () => {
  it('advances spin frame with distance travelled and holds steady while still', () => {
    const f0 = ballSpinFrame(0);
    const f1 = ballSpinFrame(0.4);
    const f2 = ballSpinFrame(0.4);
    expect(f1).toBe(f2);
    expect(ballSpinFrame(0.8)).not.toBe(f0);
  });

  it('offsets corner flag loop phases across the four corners', () => {
    const frames = [0, 1, 2, 3].map((i) => cornerFlagFrame(0, i));
    expect(new Set(frames).size).toBe(4);
  });

  it('preserves exact frame dimensions and origins from SMR13/effects.json', () => {
    expect(SMR13_EFFECTS.spin).toMatchObject({ frameWidth: 64, frameHeight: 64, originX: 0.5, originY: 0.5, frames: 12, fps: 18, loop: true });
    expect(SMR13_EFFECTS.flag).toMatchObject({ frameWidth: 96, frameHeight: 128, originX: 0.302, originY: 0.96, frames: 8, fps: 8, loop: true });
    expect(SMR13_EFFECTS.ripple).toMatchObject({ frameWidth: 192, frameHeight: 96, frames: 12, fps: 24, loop: false });
    expect(SMR13_EFFECTS.nearMiss).toMatchObject({ frameWidth: 160, frameHeight: 128, originX: 0.5, originY: 0.9375, frames: 9, fps: 7 });
    expect(SMR13_EFFECTS.decision).toMatchObject({ frameWidth: 160, frameHeight: 128, originX: 0.5, originY: 0.9375, frames: 9, fps: 7 });
  });
});

describe('MomOutfits wardrobe mapping and anchor geometry', () => {
  it('maps weekend, blazer, and sideline by scene context and preserves night sleepwear', () => {
    expect(momWardrobeForScene('S1_W02_H')).toBe('mom-weekend');
    expect(momWardrobeForScene('S1_W04_H')).toBe('mom-blazer');
    expect(momWardrobeForScene('S1_W09_H')).toBe('mom-sideline');
    expect(momWardrobeForScene('S1_W01_P')).toBeNull();
    expect(isMomOutfitAssetId(momOutfitAssetId('mom-weekend'))).toBe(true);
    expect(isMomOutfitAssetId('mom3-casual-smiling')).toBe(false);
  });

  it('uses exact anchor (256, 1010) and 998 px normalized visible height on 512x1024 sheets', () => {
    expect(MOM_OUTFIT_CELL.width).toBe(512);
    expect(MOM_OUTFIT_CELL.height).toBe(1024);
    expect(MOM_OUTFIT_CELL.originX).toBe(0.5);
    expect(MOM_OUTFIT_CELL.originY).toBeCloseTo(1010 / 1024, 6);
    expect(MOM_OUTFIT_CELL.visibleHeight).toBe(998);
  });
});
