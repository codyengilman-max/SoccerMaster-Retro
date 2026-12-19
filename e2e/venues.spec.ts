import { expect, test } from '@playwright/test';
import { pressElement, waitForScene } from './helpers';

// Regular-match venues (Venues05): palette ground pass draws, every asset loads, props and animated sideline people render with heads on screen.
test('each venue draws its Venues05 ground pass, loads every asset and keeps sideline heads on screen (landscape)', async ({ page }, info) => {
  test.skip(!info.project.name.includes('landscape'), 'the sideline view is the landscape presentation');
  test.setTimeout(240_000);
  for (const id of ['pinnacle', 'bell94', 'scottsdale', 'westside']) {
    await page.goto(`/?debug=1&dev&venue=${id}`);
    await waitForScene(page, 'start');
    await pressElement(page, 'sandbox-button', 'mouse');
    await waitForScene(page, 'formation');
    await pressElement(page, 'pick-1-3-2-3', 'mouse');
    await pressElement(page, 'kickoff-button', 'mouse');
    await waitForScene(page, 'match');
    await expect
      .poll(() => page.evaluate(() => {
        const l = (window as any).__SMR__.diagnostics().gameplay.venue?.layer;
        return l && l.paletteGround && l.actors > 0 && l.props > 0 ? l.actors : 0;
      }), { timeout: 20_000 })
      .toBeGreaterThan(0);
    const v = await page.evaluate(() => (window as any).__SMR__.diagnostics().gameplay.venue);
    expect(v.id).toBe(id);
    expect(v.layer.paletteGround).toBe(true);
    expect(v.layer.grass).toBe(false);
    expect(v.layer.missing).toEqual([]);
    expect(v.layer.props).toBeGreaterThan(0);
    expect(v.layer.actors).toBeGreaterThan(0);
    expect(v.layer.headTop).toBeGreaterThanOrEqual(0);
  }
});
