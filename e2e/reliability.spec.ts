/** File and draft round trips, driven through the editor. Each test has its own browser storage. */
import { type Page, expect, test } from '@playwright/test';
import type { Part } from '../src/circuit/parts';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { boardBehaviorTests } from './board-behavior';
import { draftProtectionTests } from './draft-protection';
import { download, load, recoveryTests, stored } from './recovery';

const wire = (id: string, a: string, b: string): Part => ({ kind: 'wire', id, a, b });
const parts = (page: Page) => page.evaluate(() => (window as unknown as { __pp: { parts: Part[] } }).__pp.parts);

async function drag(page: Page, from: string, to: string) {
  const center = async (hole: string) => {
    const box = (await page.locator(`[data-hole="${hole}"]`).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const a = await center(from);
  const b = await center(to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
}

test.beforeEach(async ({ context, page }) => {
  await context.addInitScript(() => localStorage.setItem('pp-board.intro-hidden', '1'));
  await page.goto('/');
  await expect(page.locator('#board-wrap svg')).toBeVisible();
});

test.describe('board behaviour', boardBehaviorTests);
test.describe('draft recovery and file ordering', recoveryTests);
test.describe('draft protection and undo', draftProtectionTests);

test('both drag directions reject occupied holes, preserve history and keep exports readable', async ({ page }) => {
  const wires = [wire('w1', '1A1', '1A2'), wire('w2', '1A3', '1A4')];
  await load(page, exportWiring(wires));
  await expect.poll(() => stored(page)).not.toBeNull();
  const original = await stored(page);
  for (const [from, to] of [['1A2', '1A3'], ['1A3', '1A2']]) {
    await drag(page, from, to);
    await expect(page.locator('#hint')).toContainText('belegt');
    await expect(page.locator('#hint')).toContainText(to);
    expect(await parts(page)).toEqual(wires);
    await expect(page.locator('.preview')).toHaveCount(0);
  }
  expect(importWiring(await download(page)).parts).toEqual(wires);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect(await stored(page)).toBe(original);
  await page.click('#undo');
  expect(await parts(page)).toEqual([]);
  await page.click('#redo');
  await drag(page, '1A2', '1B6');
  const moved = [wire('w1', '1A1', '1B6'), wires[1]];
  expect(await parts(page)).toEqual(moved);
  await expect.poll(async () => importWiring((await stored(page))!).parts).toEqual(moved);
  const text = await download(page);
  expect(importWiring(text).parts).toEqual(moved);
  await page.click('#undo');
  expect(await parts(page)).toEqual(wires);
  await load(page, text);
  await expect.poll(() => parts(page)).toEqual(moved);
  await expect(page.locator('#redo')).toBeDisabled();
});

test('an edit sequence stays exportable after placement, rotation, deletion, undo and redo', async ({ page }) => {
  async function check() {
    const before = await parts(page);
    const saved = await download(page);
    expect(importWiring(saved).parts).toEqual(before);
    return before;
  }
  await page.click('[data-tool="mcu"]');
  await page.click('[data-hole="1F14"]');
  const initial = await check();
  expect(initial[0]).toMatchObject({ kind: 'mcu', col: 14 });
  await page.click('[data-tool="select"]');
  await page.click('.chip-body');
  await page.keyboard.press('r');
  const turned = await check();
  expect(turned[0]).toMatchObject({ rotated: true });
  await page.keyboard.press('Delete');
  expect(await check()).toEqual([]);
  await page.click('#undo');
  expect(await check()).toEqual(turned);
  await page.click('#undo');
  expect(await check()).toEqual(initial);
  await page.click('#redo');
  expect(await check()).toEqual(turned);
});

test('the last save check protects the draft and unload warning even after an internal fault', async ({ page }) => {
  await page.click('[data-tool="wire"]');
  await page.click('[data-hole="1A1"]');
  await page.click('[data-hole="1A2"]');
  await expect.poll(() => stored(page)).not.toBeNull();
  const original = await stored(page);
  await page.click('[data-hole="1A3"]');
  await page.click('[data-hole="1A4"]');
  // Simulate a future editor bug *after* validation, before either save path runs.
  await page.evaluate(() => {
    const { parts } = (window as unknown as { __pp: { parts: Part[] } }).__pp;
    if (parts[0].kind === 'wire') parts[0].b = '1A3';
    window.dispatchEvent(new Event('pagehide'));
  });
  await expect(page.locator('#draft-text')).toContainText('nicht gespeichert');
  const downloads: string[] = [];
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  await page.click('#export');
  await expect(page.locator('#hint')).toContainText('Export fehlgeschlagen');
  expect(await stored(page)).toBe(original);
  expect(downloads).toEqual([]);
  expect(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
  await page.click('#undo');
  await expect(page.locator('#draft-bar')).toBeHidden();
  expect(importWiring(await download(page)).parts).toEqual(importWiring(original!).parts);
});
