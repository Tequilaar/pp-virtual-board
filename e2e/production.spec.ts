/** Accept the actual release files on the Pages subpath, through user-visible behaviour. */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { Part } from '../src/circuit/parts';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { basicSetup, buttonCircuit, jtagCircuit, lcdCircuit } from '../tests/fixtures';
import { motorCircuit } from '../tests/motor-fixture';
import { recoveryTests } from './recovery';
import { boardBehaviorTests } from './board-behavior';
import { draftProtectionTests } from './draft-protection';
import { powerTests } from './power';
import { photogateTests } from './photogate';

const dist = (name: string) => readFileSync('dist/' + name);
const load = (page: Page, parts: Part[]) => page.setInputFiles('#wiring-file', {
  name: 'board.json', mimeType: 'application/json', buffer: Buffer.from(exportWiring(parts)),
});
const flash = (page: Page, name: string) => page.setInputFiles('#program-file', 'build/firmware/' + name);
const light = (page: Page) => expect.poll(async () => Number(await page.locator('.led-glow').getAttribute('opacity')));

async function save(page: Page) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  return readFileSync(await file.path(), 'utf8');
}

test.beforeEach(async ({ page, context, baseURL }) => {
  await context.addInitScript(() => localStorage.setItem('pp-board.intro-hidden', '1'));
  await page.goto('./');
  await expect(page).toHaveURL(baseURL!);
  await expect(page.locator('svg.board')).toBeVisible();
  expect(await page.evaluate(() => '__pp' in window)).toBe(false);
});

test.describe('board behaviour', boardBehaviorTests);
test.describe('draft recovery and file ordering', recoveryTests);
test.describe('draft protection and undo', draftProtectionTests);
test.describe('power and protection', powerTests);
test.describe('optical feedback', photogateTests);

test('the preview serves the exact built files, version and full notices under the site prefix', async ({ page, baseURL }) => {
  const files = ['index.html', 'version.json', 'LICENSES.txt', ...readdirSync('dist/assets').map((file) => 'assets/' + file)];
  for (const name of files) {
    const url = new URL(name, baseURL).href;
    const response = await page.request.get(url);
    expect(response.url()).toBe(url);
    expect(response.ok()).toBe(true);
    expect((await response.body()).equals(dist(name)), name).toBe(true);
  }
  const info = JSON.parse(dist('version.json').toString());
  expect(info.appVersion).toBe(JSON.parse(readFileSync('package.json', 'utf8')).version);
  expect(info.buildDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const revision = info.commit ? info.commit.slice(0, 7) + (info.dirty ? '-dirty' : '') : 'local';
  await expect(page.locator('#build-info')).toHaveText(`v${info.appVersion} · ${revision} · ${info.buildDate}`);
  const link = page.locator('footer a');
  for (const [lang, text] of [['de', 'Lizenzen'], ['en', 'Licenses'], ['zh', '许可证']]) {
    await page.selectOption('#lang', lang);
    await expect(link).toHaveText(text);
  }
  expect(await link.evaluate((a: HTMLAnchorElement) => a.href)).toBe(new URL('LICENSES.txt', baseURL).href);
  const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
  const notices = normalize(dist('LICENSES.txt').toString());
  for (const path of ['LICENSE', 'node_modules/avr8js/LICENSE', 'node_modules/three/LICENSE']) {
    expect(notices).toContain(normalize(readFileSync(path, 'utf8')));
  }
  const font = readFileSync('src/lcd/font-a00.ts', 'utf8').split('*/')[0].replace(/^\s*\* ?/gm, '');
  expect(notices).toContain(normalize(font.slice(font.indexOf('Taken from'))));
});

test('ELF runs, exports metadata and firmware, then reimports from disk on an empty board', async ({ page }) => {
  await load(page, basicSetup());
  await expect(page.locator('.part-mcu')).toBeVisible();
  await flash(page, 'led_pd0.elf');
  await light(page).toBeGreaterThan(0.5);
  const text = await save(page);
  const file = JSON.parse(text);
  const info = JSON.parse(dist('version.json').toString());
  expect(file.version).toBe(1);
  expect(file.metadata).toEqual(info);
  expect(file.program.name).toBe('led_pd0.elf');
  expect(importWiring(text).parts).toEqual(basicSetup());
  await page.reload();
  await expect(page.locator('.part-mcu')).toHaveCount(0);
  await expect(page.locator('#status')).toContainText('Kein Programm geladen');
  await page.setInputFiles('#wiring-file', { name: 'roundtrip.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(page.locator('#status')).toContainText('led_pd0.elf');
  await light(page).toBeGreaterThan(0.5);
  expect(importWiring(await save(page))).toEqual(importWiring(text));
});

test('HEX reacts to a real button and a draft restores the program after reload', async ({ page }) => {
  await load(page, buttonCircuit(false));
  const cap = page.locator('.part-button .btn-cap');
  await expect(cap).toBeVisible();
  await flash(page, 'button_follow.hex');
  await expect(page.locator('.chip-running')).toBeVisible();
  await cap.hover();
  await page.mouse.down();
  await light(page).toBeGreaterThan(0.5);
  await page.mouse.up();
  await light(page).toBe(0);
  const draft = () => page.evaluate(() => JSON.parse(localStorage.getItem('pp-board.draft') ?? '{}'));
  await expect.poll(async () => (await draft()).program?.name).toBe('button_follow.hex');
  expect((await draft()).metadata).toMatchObject(JSON.parse(dist('version.json').toString()));
  expect((await draft()).metadata.draftRevision).toBeTruthy();
  await page.reload();
  await page.click('#draft-restore');
  await expect(page.locator('#status')).toContainText('button_follow.hex');
  await expect(page.locator('.chip-running')).toBeVisible();
});

test('JTAG rejects a short, accepts repaired wiring and keeps the program after a refused import', async ({ page }) => {
  await page.check('#jtag-required');
  await load(page, [...jtagCircuit(), { kind: 'wire', id: 'short', a: '1B32', b: '1B31' }]);
  await expect(page.locator('[data-part="short"]')).toHaveCount(1);
  await flash(page, 'led_pd0.elf');
  await expect(page.locator('#hint')).toContainText('Kurzschluss zwischen TCK und TMS');
  await expect(page.locator('#status')).toContainText('Kein Programm geladen');
  await load(page, jtagCircuit());
  await expect(page.locator('[data-part="short"]')).toHaveCount(0);
  await flash(page, 'led_pd0.elf');
  await expect(page.locator('#hint')).toContainText('Programmiert über JTAG');
  await light(page).toBeGreaterThan(0.5);
  await page.setInputFiles('#wiring-file', { name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await expect(page.locator('#hint')).toContainText('kein gültiges JSON');
  await light(page).toBeGreaterThan(0.5);
  expect(importWiring(await save(page)).parts).toEqual(jtagCircuit());
});

for (const name of readdirSync('tests/wiring-v1').filter((file) => file.endsWith('.json'))) {
  test('historical v1 file still round-trips • ' + name, async ({ page }) => {
    const path = 'tests/wiring-v1/' + name;
    const parsed = importWiring(readFileSync(path, 'utf8'));
    await page.setInputFiles('#wiring-file', path);
    await expect(page.locator('svg.board .part')).toHaveCount(parsed.parts.length);
    expect(importWiring(await save(page))).toEqual(parsed);
  });
}

test('motor feedback survives a HEX round trip and switching views', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.selectOption('#lang', 'en');
  await load(page, motorCircuit());
  await flash(page, 'motor_speed.hex');
  const status = page.locator('#motor-status');
  await expect(status).toContainText(/\d{4} rpm.*Marks [1-9].*OUT pulses [1-9]/, { timeout: 20_000 });
  const file = await save(page);
  expect(importWiring(file).parts).toEqual(motorCircuit());
  expect(importWiring(file).program?.name).toBe('motor_speed.hex');
  await page.reload();
  await page.setInputFiles('#wiring-file', { name: 'motor.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  await page.selectOption('#lang', 'en');
  await expect(status).toContainText(/OUT pulses [1-9]/, { timeout: 20_000 });
  if (await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))) {
    await page.click('#toggle-3d');
    await expect(page.locator('#view3d canvas')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => page.evaluate(() => document.querySelector('canvas')?.width ?? 0)).toBeGreaterThan(0);
    await page.click('#toggle-3d');
  }
  await expect(page.locator('.part-motor .rotor')).toBeVisible();
  expect(errors).toEqual([]);
});

test('the LCD runs and the 3D chunk loads on demand under the Pages prefix', async ({ page, baseURL }, info) => {
  await load(page, lcdCircuit());
  await expect(page.locator('.part-lcd')).toBeVisible();
  await flash(page, 'lcd_hello.elf');
  await expect(page.locator('.part-lcd')).toHaveAttribute('data-text', /^Hello world![\s\S]*0123456789ABCDEF$/, { timeout: 15_000 });
  const chunk = readdirSync('dist/assets').find((file) => /^view3d-.*\.js$/.test(file));
  expect(chunk).toBeTruthy();
  const url = new URL('assets/' + chunk, baseURL).href;
  expect(await page.evaluate((src) => performance.getEntriesByName(src).length, url)).toBe(0);
  if (!await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))) {
    await page.click('#toggle-3d');
    await expect(page.locator('#hint')).toContainText('WebGL');
    await expect(page.locator('svg.board')).toBeVisible();
    console.log(`[${info.project.name}] WebGL 2 unavailable, verified 2D fallback`);
    return;
  }
  const [response] = await Promise.all([page.waitForResponse(url), page.click('#toggle-3d')]);
  expect(response.ok()).toBe(true);
  await expect(page.locator('#view3d canvas')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#board-wrap')).toBeHidden();
  await page.click('#toggle-3d');
  await expect(page.locator('.part-lcd')).toBeVisible();
  console.log(`[${info.project.name}] Loaded production 3D chunk and returned to 2D`);
});

test('without WebGL 2 the 2D editor and export keep working', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = new Proxy(original, {
      apply(target, canvas, args) {
        return args[0] === 'webgl2' ? null : Reflect.apply(target, canvas, args);
      },
    });
  });
  await page.reload();
  await page.click('#toggle-3d');
  await expect(page.locator('#hint')).toContainText('WebGL 2');
  await expect(page.locator('svg.board')).toBeVisible();
  await page.click('[data-tool="wire"]');
  await page.click('[data-hole="1A15"]');
  await page.click('[data-hole="1A20"]');
  expect(importWiring(await save(page)).parts).toMatchObject([{ kind: 'wire', a: '1A15', b: '1A20' }]);
});
