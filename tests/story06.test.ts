import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  STORY06_CUES,
  fitStory06,
  resolveStory06,
  story06CueForScene,
  tournamentBoardRect,
  type Story06Cue,
} from '../src/render/art/story06';

const ROOT = resolve(__dirname, '..', 'src', 'assets', 'art', 'story06');

describe('Story06 full-still integration', () => {
  it('ships all 11 Story06 stills for both boy and girl protagonists', () => {
    for (const hero of ['boy', 'girl'] as const) {
      for (const cue of Object.keys(STORY06_CUES) as Story06Cue[]) {
        expect(existsSync(resolve(ROOT, hero, `${cue}.webp`))).toBe(true);
      }
    }
  });

  it('resolves only the saved protagonist folder and suppresses all pop-up portraits', () => {
    const boy = resolveStory06('departure', { hero: 'boy', week: 1, overall: 50, transferred: false });
    expect(boy).not.toBeNull();
    expect(boy!.src).toBe('boy/departure.webp');
    expect(boy!.portraits).toBe(false);

    const girl = resolveStory06('arrival', { hero: 'girl', week: 1, overall: 50, transferred: false });
    expect(girl).not.toBeNull();
    expect(girl!.src).toBe('girl/arrival.webp');
    expect(girl!.portraits).toBe(false);

    expect(resolveStory06('departure', { hero: null, week: 1, overall: 50, transferred: false })).toBeNull();
  });

  it('enforces recruitment overall threshold strictly (59 rejected, 60 accepted)', () => {
    expect(resolveStory06('recruit', { hero: 'boy', week: 15, overall: 59, transferred: true })).toBeNull();
    expect(resolveStory06('recruit', { hero: 'girl', week: 15, overall: 59.9, transferred: true })).toBeNull();
    const okBoy = resolveStory06('recruit', { hero: 'boy', week: 15, overall: 60, transferred: true });
    expect(okBoy?.src).toBe('boy/recruit.webp');
    const okGirl = resolveStory06('recruit', { hero: 'girl', week: 15, overall: 64, transferred: true });
    expect(okGirl?.src).toBe('girl/recruit.webp');
    // Wrong week rejected even at overall >= 60.
    expect(resolveStory06('recruit', { hero: 'boy', week: 14, overall: 75, transferred: true })).toBeNull();
  });

  it('enforces Week 10 transfer gating and pre-transfer Coach Code board gating', () => {
    expect(resolveStory06('transfer', { hero: 'boy', week: 10, overall: 55, transferred: false })).toBeNull();
    expect(resolveStory06('transfer', { hero: 'boy', week: 10, overall: 55, transferred: true })?.src).toBe('boy/transfer.webp');

    expect(resolveStory06('code', { hero: 'girl', week: 9, overall: 55, transferred: false })?.src).toBe('girl/code.webp');
    expect(resolveStory06('code', { hero: 'girl', week: 9, overall: 55, transferred: true })).toBeNull();
    expect(resolveStory06('code', { hero: 'girl', week: 10, overall: 55, transferred: false })).toBeNull();
  });

  it('sets live tournament event labels and maps board coordinates to 69-96% x, 16-70% y', () => {
    const w9 = resolveStory06('tournament', { hero: 'boy', week: 9, overall: 55, transferred: false });
    const w12 = resolveStory06('tournament', { hero: 'girl', week: 12, overall: 58, transferred: true });
    expect(w9?.event).toBe('AZ Showcase');
    expect(w12?.event).toBe('Holiday Classic');

    const fitted = fitStory06(844, 300, 1600, 900);
    expect(fitted.w).toBeLessThanOrEqual(844);
    expect(fitted.h).toBeLessThanOrEqual(300);
    const board = tournamentBoardRect(fitted);
    expect(board.x).toBeCloseTo(fitted.x + fitted.w * 0.69, 4);
    expect(board.w).toBeCloseTo(fitted.w * 0.27, 4);
    expect(board.y).toBeCloseTo(fitted.y + fitted.h * 0.16, 4);
    expect(board.h).toBeCloseTo(fitted.h * 0.54, 4);
  });

  it('maps authored Season One scene IDs to the exact Story06 cues', () => {
    expect(story06CueForScene('S1_PRO_DEPART')).toBe('departure');
    expect(story06CueForScene('S1_PRO_ARRIVE')).toBe('arrival');
    expect(story06CueForScene('S1_PRO_ROOM')).toBeNull(); // Cloudy is imagined response only (S1_W01_F), not room settle
    expect(story06CueForScene('S1_W01_F')).toBe('cloudy');
    expect(story06CueForScene('S1_W01_M')).toBe('park');
    expect(story06CueForScene('S1_W05_M')).toBe('science');
    expect(story06CueForScene('S1_W08_E')).toBe('feed');
    expect(story06CueForScene('S1_W09_ARRIVE')).toBe('tournament');
    expect(story06CueForScene('S1_W08_B')).toBe('transfer');
    expect(story06CueForScene('S1_W10_T')).toBeNull();
    expect(story06CueForScene('S1_W02_T')).toBe('code');
  });
});
