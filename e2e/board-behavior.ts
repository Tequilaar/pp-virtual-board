/** Shared UI checks, including the production bundle under the Pages prefix. */
import { type Page, expect, test } from '@playwright/test';
import { exportWiring } from '../src/ui/wiring-file';
import { basicSetup, busyReset } from '../tests/fixtures';
import { indicatorCircuit, marginalEnable, seriesEnable } from '../tests/motor-fixture';
import { exported, load } from './recovery';

const module3d = /\/(?:assets\/view3d-[\w-]+\.js|src\/ui\/view3d\.ts)(?:\?.*)?$/;

async function hasWebGL(page: Page) {
  if (await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))) return true;
  await page.click('#toggle-3d');
  await expect(page.locator('#hint')).toContainText('WebGL 2');
  await expect(page.locator('svg.board')).toBeVisible();
  console.log('WebGL 2 unavailable, checked the 2D fallback only');
  return false;
}

async function rotate(page: Page) {
  const canvas = page.locator('#view3d canvas');
  await expect(canvas).toHaveCount(1, { timeout: 15_000 });
  await expect(canvas).toBeVisible();
  await expect(canvas).toBeInViewport({ ratio: 0.95 });
  // Wait for a static frame so initial painting cannot count as a camera move.
  await expect.poll(async () => (await canvas.screenshot()).equals(await canvas.screenshot())).toBe(true);
  const before = await canvas.screenshot();
  const box = (await canvas.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 170, y - 60, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await canvas.screenshot()).equals(before), { timeout: 10_000 }).toBe(false);
}

export function boardBehaviorTests() {
  for (const style of ['plug', 'header']) test('imported part names leave room for power, MCU and ' + style, async ({ page }) => {
    const parts = ['U1', 'PWR', 'JTAG', 'JTAG_2'].map((id, i) =>
      ({ kind: 'wire' as const, id, a: '4A' + (i + 1), b: '4A' + (i + 20) }));
    await load(page, exportWiring(parts));
    await expect(page.locator('svg.board .part')).toHaveCount(parts.length);
    await page.selectOption('#jtag-style', style);
    for (const [tool, hole] of [['power', '3C30'], ['mcu', '1F16'], ['jtag', style === 'plug' ? '1C25' : '2E42']]) {
      await page.click('[data-tool="' + tool + '"]');
      await page.click('[data-hole="' + hole + '"]');
    }
    const placed = (await exported(page)).parts;
    expect(placed.slice(0, parts.length)).toEqual(parts);
    expect(placed.slice(parts.length).map(p => p.kind)).toEqual(['power', 'mcu', 'jtag']);
    expect(new Set(placed.map(p => p.id)).size).toBe(placed.length);
    await page.click('#undo');
    expect((await exported(page)).parts).toEqual(placed.slice(0, -1));
    await page.click('#redo');
    expect((await exported(page)).parts).toEqual(placed);
    await load(page, exportWiring(placed));
    expect((await exported(page)).parts).toEqual(placed);
  });

  test('a plug contact on RESET leaves the board and undo history intact', async ({ page }) => {
    const parts = basicSetup();
    await load(page, exportWiring(parts));
    await page.selectOption('#jtag-style', 'plug');
    await page.click('[data-tool="jtag"]');
    await page.click('[data-hole="1I24"]');
    for (const [lang, text] of [['en', 'A plug contact'], ['zh', '插头触点'], ['de', 'Ein Steckerkontakt']]) {
      await page.selectOption('#lang', lang);
      await expect(page.locator('#hint')).toContainText(text);
    }
    expect((await exported(page)).parts).toEqual(parts);
    await page.click('#undo');
    expect((await exported(page)).parts).toEqual([]);
    await page.click('#redo');
    await page.click('[data-tool="jtag"]');
    await page.click('[data-hole="1C25"]');
    expect((await exported(page)).parts).toMatchObject([...parts, { kind: 'jtag', rst: '1G24' }]);
  });

  test('a full RESET strip blocks the plug unless RST can use a jumper extension', async ({ page }) => {
    await page.selectOption('#lang', 'en');
    await page.selectOption('#jtag-style', 'plug');
    const plug = async () => {
      await page.click('[data-tool="jtag"]');
      await page.click('[data-hole="1C25"]');
    };
    const blocked = busyReset(false);
    await load(page, exportWiring(blocked));
    await plug();
    await expect(page.locator('#hint')).toContainText('No free hole for RST');
    expect((await exported(page)).parts).toEqual(blocked);
    await page.click('#undo');
    expect((await exported(page)).parts).toEqual([]);
    const wired = busyReset(true);
    await load(page, exportWiring(wired));
    await plug();
    expect((await exported(page)).parts).toMatchObject([...wired, { kind: 'jtag', rst: '3B11' }]);
    await page.check('#jtag-required');
    await page.setInputFiles('#program-file', 'build/firmware/led_pd0.elf');
    await expect(page.locator('#hint')).toContainText('Programmed via JTAG');
    await expect(page.locator('.chip-running')).toBeVisible();
  });

  test('the original firmware error and its device name stay translated without another upload', async ({ page }) => {
    await page.selectOption('#lang', 'en');
    await page.setInputFiles('#program-file', 'build/firmware/wrong_mcu.elf');
    const hint = page.locator('#hint');
    await expect(hint).toContainText('Programming refused');
    for (const [lang, text] of [['zh', '拒绝烧录'], ['de', 'Programmieren abgelehnt']]) {
      await page.selectOption('#lang', lang);
      await expect(hint).toContainText(text);
      await expect(hint).toContainText(/atmega328p/i);
      await expect(hint).not.toContainText('Programming refused');
    }
  });

  test('series motors spin without open-lead warnings and detect removal of the second motor', async ({ page }) => {
    await page.selectOption('#lang', 'en');
    const parts = [
      { kind: 'power' as const, id: 'supply', railPair: 0 },
      { kind: 'motor' as const, id: 'M1', a: 'R0+8', b: '1A4' },
      { kind: 'motor' as const, id: 'M2', a: '1B4', b: 'R0-8' },
    ];
    await load(page, exportWiring(parts));
    for (const id of ['M1', 'M2']) {
      await expect(page.locator('#motor-status')).toContainText(new RegExp(id + ' · [1-9]\\d{2,3} rpm'));
    }
    await expect(page.locator('#warnings')).not.toContainText('disconnected motor lead');
    await load(page, exportWiring(parts.slice(0, 2)));
    await expect(page.locator('#warnings')).toContainText('M1 has a disconnected motor lead');
    await page.click('#undo');
    await expect(page.locator('#motor-status')).toContainText('M2');
    await expect(page.locator('#warnings')).not.toContainText('disconnected motor lead');
  });

  test('a two-LED clamp releases the motor at an indeterminate EN voltage', async ({ page }) => {
    await page.selectOption('#lang', 'en');
    await load(page, exportWiring(seriesEnable()));
    await expect(page.locator('#warnings')).toContainText('undefined input');
    await expect(page.locator('#motor-status')).toContainText('· 0 rpm');
  });

  for (const clicks of [2, 3]) {
    test('delayed 3D module honours ' + clicks + ' clicks and keeps one rotatable canvas', async ({ page }) => {
      if (!await hasWebGL(page)) return;
      let release!: () => void;
      const hold = new Promise<void>(resolve => { release = resolve; });
      let requests = 0;
      await page.route(module3d, async route => {
        requests++;
        await hold;
        await route.continue();
      });
      const toggle = page.locator('#toggle-3d');
      try {
        await toggle.click();
        await expect.poll(() => requests).toBe(1);
        for (let i = 1; i < clicks; i++) await toggle.click();
        await expect(page.locator('#view3d canvas')).toHaveCount(0);
        await expect(toggle).toHaveAttribute('aria-busy', 'true');
        await page.selectOption('#lang', 'zh');
        await expect(toggle).toHaveText(clicks === 2 ? '3D 视图' : '取消加载 3D');
      } finally {
        release();
      }
      await expect(toggle).toHaveAttribute('aria-busy', 'false', { timeout: 15_000 });
      if (clicks === 2) {
        await expect(page.locator('svg.board')).toBeVisible();
        await expect(page.locator('#view3d canvas')).toHaveCount(0);
        await toggle.click();
      }
      await rotate(page);
      await toggle.click();
      await expect(page.locator('svg.board')).toBeVisible();
      await toggle.click();
      await expect(page.locator('#view3d canvas')).toHaveCount(1);
      expect(requests).toBe(1);
    });
  }

  test('a failed 3D download can be retried without reloading the editor', async ({ page }) => {
    if (!await hasWebGL(page)) return;
    await page.selectOption('#lang', 'en');
    await page.route(module3d, route => route.abort(), { times: 1 });
    await page.click('#toggle-3d');
    await expect(page.locator('#hint')).toContainText('3D view could not');
    await expect(page.locator('svg.board')).toBeVisible();
    await expect(page.locator('#view3d canvas')).toHaveCount(0);
    await page.click('[data-tool="encoder"]');
    await page.click('[data-hole="1D16"]');
    await page.click('#toggle-3d');
    await rotate(page);
    await expect(page.locator('#hint')).not.toContainText('3D view could not');
    await page.click('#toggle-3d');
    expect((await exported(page)).parts).toMatchObject([{ kind: 'encoder', sw1: '1G16' }]);
  });

  test('failed 3D setup releases the observer, controls and canvas before retry', async ({ page }) => {
    if (!await hasWebGL(page)) return;
    await page.selectOption('#lang', 'en');
    await page.evaluate(() => {
      const holder = document.getElementById('view3d')!;
      const observers = new Set<ResizeObserver>();
      const controls = new Set<EventListenerOrEventListenerObject>();
      function report() { holder.dataset.resources = observers.size + '/' + controls.size; }
      // OrbitControls installs one capturing keydown handler on the owner document.
      for (const name of ['addEventListener', 'removeEventListener'] as const) {
        document[name] = new Proxy(document[name], {
          apply(target, self, args) {
            if (args[0] === 'keydown' && args[2]?.capture) {
              if (name === 'addEventListener') controls.add(args[1]);
              else controls.delete(args[1]);
              report();
            }
            return Reflect.apply(target, self, args);
          },
        });
      }
      let fail = true;
      window.ResizeObserver = class extends ResizeObserver {
        observe(el: Element, options?: ResizeObserverOptions) {
          super.observe(el, options);
          if (el !== holder) return;
          observers.add(this);
          report();
          if (fail) {
            fail = false;
            throw new Error('injected observer failure');
          }
        }
        disconnect() {
          super.disconnect();
          if (observers.delete(this)) report();
        }
      };
    });
    await page.click('#toggle-3d');
    await expect(page.locator('#hint')).toContainText('3D view could not');
    await expect(page.locator('#view3d')).toHaveAttribute('data-resources', '0/0');
    await expect(page.locator('#view3d canvas')).toHaveCount(0);
    await expect(page.locator('svg.board')).toBeVisible();
    await page.click('#toggle-3d');
    await rotate(page);
    await expect(page.locator('#view3d')).toHaveAttribute('data-resources', '1/1');
    await expect(page.locator('#hint')).not.toContainText('3D view could not');
  });

  test('a failed first frame returns to the running 2D board and permits retry', async ({ page }) => {
    if (!await hasWebGL(page)) return;
    await page.selectOption('#lang', 'en');
    await page.evaluate(() => {
      // The board holes are instanced. Fail their first draw after the canvas is mounted.
      const gl = WebGL2RenderingContext.prototype;
      const draw = gl.drawElementsInstanced;
      gl.drawElementsInstanced = function (...args) {
        if (this.canvas instanceof HTMLCanvasElement && this.canvas.parentElement?.id === 'view3d') {
          gl.drawElementsInstanced = draw;
          throw new Error('injected first frame failure');
        }
        draw.apply(this, args);
      };
    });
    await page.click('#toggle-3d');
    await expect(page.locator('#hint')).toContainText('3D view could not');
    await expect(page.locator('#view3d canvas')).toHaveCount(0);
    await expect(page.locator('svg.board')).toBeVisible();
    await expect(page.locator('#run')).toHaveText('Pause');
    await page.click('#toggle-3d');
    await rotate(page);
  });

  test('encoder straddles the gap and a servo on a rail leaves no history or export entry', async ({ page }) => {
    await page.click('[data-tool="encoder"]');
    for (const lang of ['de', 'en', 'zh']) {
      await page.selectOption('#lang', lang);
      await expect(page.locator('#hint')).toContainText('C–H');
    }
    await page.click('[data-hole="1D16"]');
    const parts = (await exported(page)).parts;
    expect(parts).toMatchObject([{ kind: 'encoder', a: '1D16', sw1: '1G16', sw2: '1G18' }]);
    await page.click('[data-tool="servo"]');
    for (const [lang, text] of [['de', 'kurzgeschlossen'], ['en', 'short them together'], ['zh', '会短接']]) {
      await page.selectOption('#lang', lang);
      await page.click('[data-hole="R1-56"]');
      await expect(page.locator('#hint')).toContainText(text);
    }
    await expect(page.locator('#hint')).toContainText('不同导通条');
    expect((await exported(page)).parts).toEqual(parts);
    await page.click('#undo');
    await expect(page.locator('.part-encoder')).toHaveCount(0);
    await page.click('#redo');
    await page.click('[data-tool="servo"]');
    await page.click('[data-hole="2C30"]');
    const file = await exported(page);
    expect(file.parts).toMatchObject([...parts, { kind: 'servo', gnd: '2C30', vcc: '2C31', signal: '2C32' }]);
    await load(page, exportWiring(file.parts));
    expect((await exported(page)).parts).toEqual(file.parts);
  });

  test('motor status and warnings follow loaded inputs, unstable feedback and recovery', async ({ page }) => {
    const status = page.locator('#motor-status');
    const warnings = page.locator('#warnings');
    await page.selectOption('#lang', 'en');
    await load(page, exportWiring(indicatorCircuit('enable', 'down')));
    await expect(warnings).toContainText('undefined input');
    await expect(status).toContainText('· 0 rpm');
    await load(page, exportWiring(marginalEnable()));
    for (const [lang, text] of [['de', 'stabilen Zustand'], ['zh', '电路未收敛'], ['en', 'Circuit did not settle']]) {
      await page.selectOption('#lang', lang);
      await expect(warnings).toContainText(text);
      await expect(status).toContainText('· 0 rpm');
    }
    await load(page, exportWiring(indicatorCircuit('both', 'up', true)));
    await expect(status).toContainText(/M · [1-9]\d* rpm.*OUT pulses [1-9]/, { timeout: 15_000 });
    await expect(warnings.locator('li.none')).toHaveCount(1);
  });
}
