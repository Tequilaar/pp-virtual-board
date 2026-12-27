/** Live electrical faults, contact cancellation and LCD rendering through the public UI. */
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { Part } from '../src/circuit/parts';
import { cyclesFromMs } from '../src/clock';
import type { BoardSim } from '../src/sim/board-sim';
import { basicSetup, encoderCircuit, jtagCircuit, lcdCircuit } from '../tests/fixtures';
import { motorCircuit } from '../tests/motor-fixture';
import { powerTests } from './power';
import { photogateTests } from './photogate';

const load = (page: Page, parts: Part[]) => page.setInputFiles('#wiring-file', {
  name: 'board.json', mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify({ format: 'pp-virtual-board/wiring', version: 1, parts })),
});
const flash = (page: Page, name: string) =>
  page.setInputFiles('#program-file', fileURLToPath(new URL(`../build/firmware/${name}.elf`, import.meta.url)));
const read = (page: Page) => page.evaluate(() => {
  const { sim, parts } = (window as unknown as { __pp: { sim: BoardSim; parts: Part[] } }).__pp;
  return { ...sim.status, cycles: sim.cycles, closed: [...sim.circuit.closed], parts };
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('pp-board.intro-hidden', '1'));
  await page.goto('/');
  await expect(page.locator('svg.board')).toBeVisible();
});

test.describe('power and protection', powerTests);
test.describe('optical feedback', photogateTests);

test('places the bridge, edits mechanical coupling, and undoes a motor removal in three languages', async ({ page }) => {
  const tool = (name: string) => page.click(`[data-tool="${name}"]`);
  const hole = (h: string) => page.click(`[data-hole="${h}"]`);
  await tool('l293d');
  await hole('1E10');
  await expect(page.locator('.part-l293d .chip-pin')).toHaveCount(16);
  await expect(page.locator('.part-l293d [data-pin="EN12"]')).toHaveCount(1);
  await tool('motor');
  await hole('1H12');
  await hole('1H15');
  await tool('photogate');
  await expect(page.locator('#gate-motor')).toHaveValue(/^M/);
  await page.fill('#gate-slots', '12');
  await hole('1C20');
  await expect(page.locator('.part-photogate')).toHaveCount(1);
  const before = (await read(page)).parts;
  expect(before[2]).toMatchObject({ kind: 'photogate', slots: 12, motor: before[1].id });
  await tool('select');
  await page.locator('.part-photogate').click();
  await page.fill('#gate-slots', '16');
  await page.locator('#gate-slots').press('Tab');
  expect((await read(page)).parts[2]).toMatchObject({ slots: 16 });
  await page.locator('.part-motor').click();
  await page.keyboard.press('Delete');
  for (const [lang, text] of [['de', 'fehlt der Motor'], ['en', 'cannot see motor'], ['zh', '找不到电机']]) {
    await page.selectOption('#lang', lang);
    await expect(page.locator('#warnings')).toContainText(text);
  }
  await page.click('#undo');
  await expect(page.locator('.part-motor')).toHaveCount(1);
  await expect(page.locator('#warnings')).not.toContainText('找不到电机');
  await page.click('#undo');
  expect((await read(page)).parts).toEqual(before);
});

test('the rotor and firmware pulse count advance together and pause together', async ({ page }) => {
  await load(page, motorCircuit());
  await flash(page, 'motor_speed');
  const pulses = () => page.evaluate(() => {
    const { sim } = (window as unknown as { __pp: { sim: BoardSim } }).__pp;
    return sim.mcu?.cpu.data[0x3e] ?? 0;
  });
  await expect.poll(pulses, { timeout: 15_000 }).toBeGreaterThan(2);
  await page.click('#run');
  const rotor = page.locator('.part-motor .rotor');
  const angle = await rotor.getAttribute('transform');
  expect(angle).not.toBe('rotate(0)');
  const count = await pulses();
  await page.selectOption('#lang', 'zh');
  await expect(page.locator('#motor-status')).toContainText('脉冲数');
  expect(await pulses()).toBe(count);
  await expect(rotor).toHaveAttribute('transform', angle!);
  await page.click('#run');
  await expect.poll(() => rotor.getAttribute('transform')).not.toBe(angle);
});

for (const [kind, cap, key] of [['button', '.btn-cap', 'B'], ['encoder', '.enc-knob-face', 'ENC:SW']]) {
  test(`${kind} releases on pointer cancellation or blur and stays released after resuming`, async ({ page }) => {
    const parts: Part[] = [{ kind: 'button', id: 'B', a: '1A15', b: '1A19' },
      ...encoderCircuit().filter((p) => p.kind === 'encoder')];
    await load(page, parts);
    await page.click('#run');
    await expect(page.locator('#bounce')).toBeChecked();
    const pausedAt = (await read(page)).cycles;
    const part = page.locator('.part-' + kind);
    const press = async () => {
      await part.locator(cap).scrollIntoViewIfNeeded();
      const box = (await part.locator(cap).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.evaluate(() => window.addEventListener('pointerdown', (e) => {
        document.body.dataset.testPointer = String(e.pointerId);
      }, { once: true }));
      await page.mouse.down();
      await expect(part).toHaveClass(/pressed/);
      expect((await read(page)).closed).toEqual([key]);
    };
    for (const reason of ['pointercancel', 'blur', 'lostpointercapture', 'pointerup']) {
      await press();
      if (reason === 'pointerup') await page.mouse.up();
      else {
        await page.evaluate((type) => {
          if (type === 'blur') window.dispatchEvent(new Event('blur'));
          else document.querySelector('svg.board')!.dispatchEvent(new PointerEvent(type, {
            bubbles: true, pointerId: Number(document.body.dataset.testPointer),
          }));
        }, reason);
      }
      await expect(part).not.toHaveClass(/pressed/);
      expect((await read(page)).closed).toEqual([]);
      if (reason !== 'pointerup') await page.mouse.up();
    }
    expect((await read(page)).cycles).toBe(pausedAt);
    await page.click('#run');
    await expect.poll(async () => (await read(page)).cycles).toBeGreaterThan(pausedAt + cyclesFromMs(10));
    expect((await read(page)).closed).toEqual([]);
    await press();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(part).not.toHaveClass(/pressed/);
    await page.mouse.up();
    expect((await read(page)).closed).toEqual([]);
  });
}

test('JTAG checks name bridged signals in all languages and allow programming after repair', async ({ page }) => {
  await load(page, [...jtagCircuit(), { kind: 'wire', id: 'short', a: '1B32', b: '1B31' }]);
  await expect(page.locator('[data-part="short"]')).toHaveCount(1);
  await page.check('#jtag-required');
  for (const [lang, text] of [['de', 'Kurzschluss zwischen TCK und TMS'], ['en', 'Short circuit between TCK and TMS'], ['zh', 'TCK 与 TMS 短接']]) {
    await page.selectOption('#lang', lang);
    await flash(page, 'led_pd0');
    await expect(page.locator('#hint')).toContainText(text);
    expect((await read(page)).programLoaded).toBe(false);
  }
  await load(page, jtagCircuit().filter((p) => p.id !== 'j_vcc'));
  await expect(page.locator('[data-part="short"]')).toHaveCount(0);
  await flash(page, 'led_pd0');
  await expect(page.locator('#hint')).toContainText('VTref 没有接到芯片的 VCC（第 10 脚）');
  expect((await read(page)).programLoaded).toBe(false);
  await load(page, jtagCircuit());
  await expect(page.locator('[data-part="j_vcc"]')).toHaveCount(1);
  await flash(page, 'led_pd0');
  await expect.poll(async () => (await read(page)).running).toBe(true);
});

test('a clock short stops the MCU and an invalid frequency cannot replace a working board or draft', async ({ page }) => {
  await page.selectOption('#lang', 'zh');
  await load(page, [...basicSetup(), { kind: 'wire', id: 'short', a: '1I27', b: '1I28' }]);
  await expect(page.locator('#warnings')).toContainText('XTAL1 和 XTAL2 之间短接');
  await flash(page, 'led_pd0');
  await expect(page.locator('#status')).toContainText('led_pd0.elf');
  expect(await read(page)).toMatchObject({ oscillator: false, running: false, starting: false });
  await load(page, basicSetup());
  await expect.poll(async () => (await read(page)).running).toBe(true);
  const draft = () => page.evaluate(() => localStorage.getItem('pp-board.draft'));
  await expect.poll(async () => JSON.parse((await draft()) ?? '{}').parts).toEqual(basicSetup());
  const original = await draft();
  await load(page, basicSetup().map((p) => p.kind === 'crystal' ? { ...p, hz: 8_000_000 } : p));
  await expect(page.locator('#hint')).toContainText('只支持 20 MHz 晶振');
  expect(await read(page)).toMatchObject({ parts: basicSetup(), programLoaded: true, running: true });
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect(await draft()).toBe(original);
});

test('a servo with floating ground stays still and clearing the board removes its warning', async ({ page }) => {
  await load(page, [...basicSetup(), { kind: 'servo', id: 'SB', gnd: '3J50', vcc: 'R1+58', signal: '1H33' }]);
  await page.selectOption('#lang', 'zh');
  await flash(page, 'servo_pwm');
  await expect(page.locator('#warnings')).toContainText('舵机 SB 的红线和棕线之间没有 5 V 供电');
  await expect.poll(async () => (await read(page)).running).toBe(true);
  const start = (await read(page)).cycles;
  await expect.poll(async () => (await read(page)).cycles).toBeGreaterThan(start + cyclesFromMs(200));
  await expect(page.locator('[data-part="SB"] [data-angle]')).toHaveText('90°');
  page.once('dialog', (d) => d.accept());
  await page.click('#clear');
  await expect(page.locator('.part-servo')).toHaveCount(0);
  await expect(page.locator('#warnings')).not.toContainText('SB');
});

test('LCD firmware can redraw a custom glyph with unchanged text and no blinking cursor', async ({ page }, info) => {
  await load(page, lcdCircuit());
  await expect(page.locator('.part-lcd')).toBeVisible();
  await flash(page, 'lcd_glyph');
  const lcd = page.locator('.part-lcd');
  await expect(lcd).toHaveAttribute('data-text', /0123456789ABCDEF$/, { timeout: 15_000 });
  const text = await lcd.getAttribute('data-text');
  const screen = lcd.locator('.lcd-screen');
  const before = await screen.getAttribute('href');
  expect(before?.startsWith('data:image/png')).toBe(true);
  await expect.poll(async () => (await screen.getAttribute('href')) !== before, { intervals: [40, 60, 90] }).toBe(true);
  expect(await lcd.getAttribute('data-text')).toEqual(text);
  await expect(page.locator('#warnings')).not.toContainText('LCD');

  if (!await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))) {
    console.log(`[${info.project.name}] LCD glyph verified in 2D only (no WebGL 2)`);
    return;
  }
  await page.click('#toggle-3d');
  await expect(page.locator('#view3d canvas')).toBeVisible({ timeout: 15_000 });
  const texture = () => page.evaluate(() => {
    type Surface = { canvas: HTMLCanvasElement; texture: { version: number } };
    const pp = (window as unknown as { __pp: { view3d: { live: { lcds: Map<string, Surface> } } } }).__pp;
    const screen = pp.view3d.live.lcds.get('LCD');
    return screen && { image: screen.canvas.toDataURL(), version: screen.texture.version };
  });
  await expect.poll(async () => (await texture())?.version ?? 0).toBeGreaterThan(0);
  const first = (await texture())!;
  await expect.poll(async () => {
    const next = await texture();
    return next && next.version > first.version && next.image !== first.image;
  }, { intervals: [60, 90, 130], timeout: 10_000 }).toBe(true);
  expect(await lcd.getAttribute('data-text')).toEqual(text);
  console.log(`[${info.project.name}] LCD glyph verified in 2D and 3D`);
});
