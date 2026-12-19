import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hasBlakeTransferred } from '../src/game/story/facts';
import { newStory } from '../src/game/story/runtime';
import {
  BATAVIA03_IDS,
  CAST03_CELL,
  HORIZON03_IDS,
  OPPONENT03_TEAMS,
  cast03Clips,
  cast03Frame,
  cast03Lineup,
  isCast03Set,
} from '../src/render/art/cast03';
import { isCast03Enabled, setCast03Enabled } from '../src/render/art/cast03Flag';
import { sideLooks } from '../src/render/art/roster';

const ROOT = resolve(__dirname, '..', 'src', 'assets', 'art', 'cast03');

afterEach(() => {
  setCast03Enabled(null);
});

describe('Cast 03 match art assets & rules', () => {
  it('ships all 12 Batavia03, 10 Horizon03, and 36 active opponent PNG sheets and no unassigned visitor teams', () => {
    for (const id of BATAVIA03_IDS) expect(existsSync(resolve(ROOT, 'batavia', `${id}.png`))).toBe(true);
    for (const id of HORIZON03_IDS) expect(existsSync(resolve(ROOT, 'horizon', `${id}.png`))).toBe(true);
    for (const team of OPPONENT03_TEAMS) {
      for (let i = 1; i <= 9; i++) {
        expect(existsSync(resolve(ROOT, 'opponents', team, `${team}_0${i}.png`))).toBe(true);
      }
    }
    for (let i = 1; i <= 4; i++) {
      expect(existsSync(resolve(ROOT, 'opponents', `visitor_${i}`))).toBe(false);
    }
  });

  it('uses exact Cast 03 cell geometry and bottom-center feet anchor', () => {
    expect(CAST03_CELL).toEqual({
      width: 160,
      height: 128,
      anchorX: 80,
      anchorY: 120,
      originX: 0.5,
      originY: 120 / 128,
      bodyHeight: 100,
    });
  });

  it('shows only the saved protagonist lead (boy or girl) and never both at once', () => {
    const boy = cast03Lineup('batavia', { hero: 'boy', heroSlot: 7, transferred: false });
    expect(boy[7]).toBe('fcb03-boy');
    expect(boy).not.toContain('fcb03-girl');

    const girl = cast03Lineup('batavia', { hero: 'girl', heroSlot: 5, transferred: false });
    expect(girl[5]).toBe('fcb03-girl');
    expect(girl).not.toContain('fcb03-boy');
  });

  it('switches Blake cleanly on transfer so Blake never appears on both teams', () => {
    const preBatavia = cast03Lineup('batavia', { hero: 'boy', transferred: false });
    const preHorizon = cast03Lineup('next_horizon', { transferred: false });
    expect(preBatavia).toContain('fcb03-blake');
    expect(preBatavia).not.toContain('fcb03-reserve');
    expect(preHorizon).toContain('nh03-p8');
    expect(preHorizon).not.toContain('nh03-blake');

    const postBatavia = cast03Lineup('batavia', { hero: 'boy', transferred: true });
    const postHorizon = cast03Lineup('next_horizon', { transferred: true });
    expect(postBatavia).not.toContain('fcb03-blake');
    expect(postBatavia).toContain('fcb03-reserve');
    expect(postHorizon).toContain('nh03-blake');
    expect(postHorizon).not.toContain('nh03-p8');
  });

  it('honors keeper2 punt override, Horizon p1 back idle override, and quickShot frames', () => {
    expect(cast03Clips('fcb03-keeper').punt?.frames).toEqual([28, 29, 30, 31]);
    expect(cast03Clips('fcb03-keeper2').punt?.frames).toEqual([19, 29, 30, 31]);
    expect(cast03Clips('nh03-p1').back?.frames).toEqual([12]);
    expect(cast03Clips('nh03-p2').back?.frames).toEqual([2]);
    expect(cast03Clips('fcb03-boy').quickShot?.frames).toEqual([21, 22, 23]);
  });

  it('clears horizontal flip on vertical movement and mirrors lateral movement for west directions', () => {
    expect(cast03Frame('fcb03-boy', 'run', 2, 1)).toEqual({ frame: 9, flipX: false });
    expect(cast03Frame('fcb03-boy', 'run', 6, 1)).toEqual({ frame: 13, flipX: false });
    expect(cast03Frame('fcb03-boy', 'run', 0, 1)).toEqual({ frame: 5, flipX: false });
    expect(cast03Frame('fcb03-boy', 'run', 4, 1)).toEqual({ frame: 5, flipX: true });
    expect(cast03Frame('nh03-p1', 'idle', 6, 0)).toEqual({ frame: 12, flipX: false });
  });

  it('supports reversible Cast 03 flag in sideLooks() without changing training kits', () => {
    expect(isCast03Enabled()).toBe(true);
    const on = sideLooks('home', { slot: 7, look: 'girl' }, { club: 'batavia', kit: 'match', transferred: false });
    expect(on[7]?.set).toBe('fcb03-girl');
    expect(isCast03Set(on[0]?.set)).toBe(true);

    const training = sideLooks('home', { slot: 7, look: 'girl' }, { club: 'batavia', kit: 'training' });
    expect(training[7]?.set).toBe('girl-training');

    setCast03Enabled(false);
    const off = sideLooks('home', { slot: 7, look: 'girl' }, { club: 'batavia', kit: 'match', transferred: false });
    expect(off[7]?.set).toBe('girl-match');
    expect(off[0]?.set).toBe('club-batavia-match');
  });

  it('derives transfer state strictly from resolved blake_transfer run', () => {
    const base = newStory('c1');
    expect(hasBlakeTransferred(base)).toBe(false);
    const resolved = {
      ...base,
      runs: {
        ...base.runs,
        'w10-blake': { runId: 'w10-blake', sceneId: 'w10_blake_leaves', nodeId: 'n1', adapter: 'blake_transfer' as const, state: 'resolved' as const, outcome: 'completed' as const, result: null, detail: 'next_horizon' },
      },
    };
    expect(hasBlakeTransferred(resolved)).toBe(true);
  });
});
