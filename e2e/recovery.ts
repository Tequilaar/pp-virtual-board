/** Shared dev and production cases. Observe the actual form, storage and exported files. */
import { readFileSync } from 'node:fs';
import { type Page, expect, test } from '@playwright/test';
import { loadFirmware } from '../src/chip/firmware';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { basicSetup, buttonCircuit, jtagCircuit, without } from '../tests/fixtures';

export const stored = (page: Page) => page.evaluate(() => localStorage.getItem('pp-board.draft'));
export const seed = (page: Page, text: string) => page.evaluate((value) => localStorage.setItem('pp-board.draft', value), text);
export const load = (page: Page, text: string) =>
  page.setInputFiles('#wiring-file', { name: 'board.json', mimeType: 'application/json', buffer: Buffer.from(text) });

export function firmware(name: string) {
  const { flash, device } = loadFirmware(new Uint8Array(readFileSync(new URL('../build/firmware/' + name, import.meta.url))));
  return { name, flash, device };
}

export async function download(page: Page, button = '#export') {
  const [file] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
  return readFileSync(await file.path(), 'utf8');
}

export const hide = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
export const exported = async (page: Page) => importWiring(await download(page));

// The live status above these controls can move them between mouse down and up.
export async function setPanelOption(page: Page, id: 'jtag-required' | 'draft-program', checked: boolean) {
  const option = page.locator('#' + id);
  await expect(option).toBeVisible();
  await expect(option).toBeEnabled();
  if ((await option.isChecked()) !== checked) await option.press('Space');
  await expect(option).toBeChecked({ checked });
}

/** The two TCK holes can be a scroll apart after the draft banner opens. */
export async function repairTck(page: Page) {
  await expect(page.locator('#draft-retry-program')).toBeVisible();
  await page.locator('[data-tool="wire"]').click();
  const start = page.locator('[data-hole="3J44"]');
  const end = page.locator('[data-hole="1A32"]');
  await start.scrollIntoViewIfNeeded();
  await start.click();
  await expect(start).toHaveClass(/\bpicked\b/);
  await end.scrollIntoViewIfNeeded();
  await end.click();
  await expect(start).not.toHaveClass(/\bpicked\b/);
  const repaired = await exported(page);
  expect(repaired.parts).toContainEqual(expect.objectContaining({ kind: 'wire', a: '3J44', b: '1A32' }));
  return repaired;
}

// Delay only the chosen file. Control exactly when a completed read reaches the app.
async function deferRead(page: Page, kind: 'program' | 'wiring') {
  await page.evaluate((type) => {
    const resume = new Promise<void>((resolve) => window.addEventListener('resume-read', () => resolve(), { once: true }));
    const property = type === 'program' ? 'arrayBuffer' : 'text';
    const read: (this: File) => Promise<ArrayBuffer | string> = File.prototype[property];
    Object.defineProperty(File.prototype, property, {
      configurable: true,
      async value(this: File) {
        const result = await read.call(this);
        if (this.name.startsWith('slow-')) {
          document.body.dataset.read = 'pending';
          await resume;
          document.body.dataset.read = 'released';
        }
        return result;
      },
    });
  }, kind);
  const buffer = kind === 'program' ? readFileSync('build/firmware/led_pd0.elf')
    : Buffer.from(exportWiring(basicSetup(), firmware('led_pd0.elf')));
  await page.setInputFiles('#' + kind + '-file', {
    name: kind === 'program' ? 'slow-led.elf' : 'slow-board.json',
    mimeType: 'application/octet-stream', buffer,
  });
  await expect(page.locator('body')).toHaveAttribute('data-read', 'pending');
}

async function releaseRead(page: Page) {
  await page.evaluate(() => { window.dispatchEvent(new Event('resume-read')); });
  await expect(page.locator('body')).toHaveAttribute('data-read', 'released');
}

export function recoveryTests() {
  test('the first status refresh keeps the previous draft button under the pointer', async ({ page }) => {
    const prior = exportWiring(buttonCircuit(false), firmware('button_follow.elf'));
    await seed(page, exportWiring(basicSetup(), firmware('led_pd0.elf'), { previousProgramDraft: JSON.parse(prior) }));
    const start = new Date('2026-01-01T10:00:00Z');
    await page.clock.install({ time: start });
    await page.clock.pauseAt(new Date(start.getTime() + 5000));
    await page.reload();
    const button = page.locator('#draft-previous');
    await expect(button).toBeInViewport();
    const box = (await button.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.clock.runFor(250);
    expect(await button.boundingBox()).toEqual(box);
    const [download] = await Promise.all([page.waitForEvent('download'), page.mouse.up()]);
    expect(importWiring(readFileSync(await download.path(), 'utf8'))).toEqual(importWiring(prior));
  });

  for (const empty of [true, false]) {
    test('a shortened ELF cannot replace the only program on reload, parts=' + !empty, async ({ page }) => {
      const original = exportWiring(empty ? [] : buttonCircuit(false), firmware('button_follow.elf'));
      await seed(page, original);
      await page.reload();
      await page.click('#draft-restore');
      await page.selectOption('#lang', 'en');
      const bytes = readFileSync('build/firmware/led_pd0.elf');
      const size = bytes.readUInt32LE(28) + 16;
      const length = bytes.readUInt32LE(size);
      bytes.writeUInt32LE(length > 128 ? length - 128 : length - 1, size);
      await page.setInputFiles('#program-file', { name: 'short.elf', mimeType: 'application/octet-stream', buffer: bytes });
      await expect(page.locator('#hint')).toContainText('incomplete/damaged');
      await page.waitForTimeout(800);
      expect(await stored(page)).toBe(original);
      await page.reload();
      await page.click('#draft-restore');
      expect(await exported(page)).toEqual(importWiring(original));
      await page.click('#undo');
      expect((await exported(page)).program).toBeUndefined();
      await page.click('#redo');
      expect(await exported(page)).toEqual(importWiring(original));
    });
  }

  for (const [first, second] of [['elf', 'hex'], ['hex', 'elf']]) {
    test(`switching the same flash from ${first} to ${second} preserves the earlier program and board`, async ({ page }) => {
      const original = exportWiring(buttonCircuit(false), firmware('button_follow.elf'));
      const b = firmware('led_pd0.' + first);
      const c = firmware('led_pd0.' + second);
      expect(b.flash).toEqual(c.flash);
      expect(b.device).not.toEqual(c.device);
      await load(page, original);
      const savedName = async () => JSON.parse((await stored(page)) ?? '{}').program?.name;
      await expect.poll(savedName).toBe('button_follow.elf');
      await load(page, exportWiring(basicSetup(), b));
      await expect.poll(savedName).toBe(b.name);
      await page.setInputFiles('#program-file', 'build/firmware/' + c.name);
      await expect.poll(savedName).toBe(c.name);
      await page.reload();
      const previous = await download(page, '#draft-previous');
      expect(importWiring(previous)).toEqual(importWiring(original));
      await page.click('#draft-restore');
      expect(await exported(page)).toEqual({ parts: basicSetup(), program: c });
      await load(page, previous);
      await expect(page.locator('#status')).toContainText('button_follow.elf');
      expect(await exported(page)).toEqual(importWiring(original));
    });
  }

  test('previous program and its wiring survive refresh and can be reimported without exporting history', async ({ page }) => {
    const original = exportWiring(buttonCircuit(false), firmware('button_follow.elf'));
    await seed(page, original);
    await page.reload();
    await page.click('#draft-restore');
    await load(page, exportWiring(basicSetup(), firmware('led_pd0.elf')));
    await expect(page.locator('#draft-previous')).toBeVisible();
    await page.reload();
    const previous = await download(page, '#draft-previous');
    expect(importWiring(previous)).toEqual(importWiring(original));
    expect(await download(page, '#draft-download')).not.toContain('previousProgramDraft');
    await page.click('#draft-restore');
    expect(await download(page)).not.toContain('previousProgramDraft');
    await load(page, previous);
    await expect(page.locator('#status')).toContainText('button_follow.elf');
    expect(await exported(page)).toEqual(importWiring(original));
    await page.uncheck('#draft-program');
    await expect(page.locator('#draft-previous')).toBeHidden();
    expect(await stored(page)).not.toContain('base64');
  });

  for (const programOnly of [false, true]) {
    test('rejected firmware keeps the only saved copy in a ' + (programOnly ? 'program-only draft' : 'board draft'), async ({ page }) => {
      const program = { ...firmware('button_follow.elf'), name: 'draft-only.elf' };
      const original = exportWiring(programOnly ? [] : buttonCircuit(false), program);
      await seed(page, original);
      await page.reload();
      await page.click('#draft-restore');
      await expect(page.locator('#status')).toContainText(program.name);
      await expect(page.locator('#draft-program')).toBeChecked();
      const firstLine = readFileSync('build/firmware/led_pd0.hex', 'utf8').split(/\r?\n/)[0];
      await page.setInputFiles('#program-file', {
        name: 'short.hex', mimeType: 'application/octet-stream', buffer: Buffer.from(firstLine),
      });
      await expect(page.locator('#hint')).toContainText('HEX-Datei bei Zeile 1');
      await page.waitForTimeout(800); // Allow a mistaken 600 ms autosave to become visible.
      expect(await stored(page)).toBe(original);
      await hide(page);
      expect(await stored(page)).toBe(original);
      await expect(page.locator('#status')).toContainText(program.name);
      if (!programOnly) {
        await expect(page.locator('.chip-running')).toBeVisible();
        const light = () => expect.poll(async () => Number(await page.locator('.led-glow').getAttribute('opacity')));
        await page.locator('.part-button .btn-cap').hover();
        await page.mouse.down();
        await light().toBeGreaterThan(0.5);
        await page.mouse.up();
        await light().toBe(0);
      }
      expect(await exported(page)).toEqual(importWiring(original));
      await page.reload();
      await page.click('#draft-restore');
      expect(await exported(page)).toEqual(importWiring(original));
    });
  }

  test('rejected firmware preserves both history directions and the saved board', async ({ page }) => {
    const first = exportWiring(buttonCircuit(false), firmware('button_follow.elf'));
    const second = exportWiring(basicSetup(), firmware('led_pd0.elf'));
    await load(page, first);
    await expect(page.locator('#status')).toContainText('button_follow.elf');
    await load(page, second);
    await expect(page.locator('#status')).toContainText('led_pd0.elf');
    await page.click('#undo');
    await hide(page);
    const saved = await stored(page);
    expect(importWiring(saved!)).toEqual(importWiring(first));

    await page.selectOption('#lang', 'zh');
    await page.evaluate(() => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([':040000000102F9\n:00000001FF'], 'bad-length.hex'));
      document.dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }));
    });
    await expect(page.locator('#hint')).toContainText('HEX 文件无效或不完整（第 1 行附近）');
    expect(await exported(page)).toEqual(importWiring(first));

    await page.selectOption('#lang', 'en');
    const damaged = readFileSync('build/firmware/wrong_mcu.elf');
    const owner = damaged.indexOf(Buffer.from('AVR\0'));
    expect(owner).toBeGreaterThan(0);
    // The old loader treated a short device table as an absent label and flashed the wrong MCU image.
    damaged.writeUInt32LE(4, owner + 4 + 24); // Skip "AVR\0" and the six memory fields.
    await page.setInputFiles('#program-file', {
      name: 'damaged.elf', mimeType: 'application/octet-stream', buffer: damaged,
    });
    await expect(page.locator('#hint')).toContainText('incomplete/damaged');
    await hide(page);
    expect(await stored(page)).toBe(saved);
    expect(await exported(page)).toEqual(importWiring(first));
    await page.click('#redo');
    expect(await exported(page)).toEqual(importWiring(second));
    await page.click('#undo');
    expect(await exported(page)).toEqual(importWiring(first));
    await page.click('#undo');
    await expect(page.locator('#undo')).toBeDisabled();
    expect(await exported(page)).toEqual({ parts: [], program: undefined });

    // A genuinely absent note is still supported. A subsequent valid import must work.
    await page.setInputFiles('#program-file', 'build/firmware/led_no_device.elf');
    await expect(page.locator('#status')).toContainText('led_no_device.elf');
    expect((await exported(page)).program).toEqual({ name: 'led_no_device.elf', flash: firmware('led_pd0.elf').flash });
  });

  for (const programOnly of [false, true]) {
    test('storage recovery preserves every byte of a ' + (programOnly ? 'program-only draft' : 'board with firmware'), async ({ page }) => {
      const original = exportWiring(programOnly ? [] : basicSetup(), firmware('led_pd0.elf'));
      await seed(page, original);
      await page.evaluate(() => localStorage.setItem('pp-board.draft-program', '1'));
      await page.addInitScript((preferenceOnly) => {
        const read = Storage.prototype.getItem;
        Storage.prototype.getItem = function (key) {
          if ((key === 'pp-board.draft-program' || (!preferenceOnly && key === 'pp-board.draft')) && !read.call(this, 'allow-read')) {
            throw new DOMException('Unavailable', 'SecurityError');
          }
          return read.call(this, key);
        };
      }, programOnly);
      await page.reload();
      await expect(page.locator('#draft-retry')).toBeVisible();
      await expect(page.locator('#draft-program')).toBeDisabled();
      await page.evaluate(() => localStorage.setItem('allow-read', '1'));
      await page.click('#draft-retry');
      await expect(page.locator('#draft-program')).toBeChecked();
      await page.click('#draft-restore');
      await expect(page.locator('#draft-bar')).toBeHidden();
      await expect(page.locator('#status')).toContainText('led_pd0.elf');
      await page.waitForTimeout(800); // longer than the 600 ms autosave delay
      expect(await stored(page)).toBe(original);
      await hide(page);
      expect(await stored(page)).toBe(original);
      expect(await exported(page)).toEqual(importWiring(original));
      await page.reload();
      await page.click('#draft-restore');
      expect(await exported(page)).toEqual(importWiring(original));
    });
  }

  test('an opt-out protects the old program until explicit replacement, even across edits', async ({ page }) => {
    const original = exportWiring([], firmware('led_pd0.elf'));
    await seed(page, original);
    await page.evaluate(() => localStorage.setItem('pp-board.draft-program', '0'));
    await page.reload();
    await page.click('#draft-restore');
    await expect(page.locator('#draft-program')).not.toBeChecked();
    await expect(page.locator('#draft-bar')).toBeVisible();
    await hide(page);
    expect(await stored(page)).toBe(original);
    await page.selectOption('#lang', 'zh');
    await expect(page.locator('#draft-text')).toContainText('自动保存已暂停');
    await page.click('[data-tool="wire"]');
    await page.click('[data-hole="1A2"]');
    await page.click('[data-hole="1A6"]');
    await hide(page);
    expect(await stored(page)).toBe(original);
    expect(await download(page, '#draft-download')).toBe(original);
    await expect(page.locator('#draft-discard')).toContainText('移除程序');
    await page.click('#draft-discard');
    await expect(page.locator('#draft-bar')).toBeHidden();
    const saved = importWiring((await stored(page))!);
    expect(saved.parts).toMatchObject([{ kind: 'wire', a: '1A2', b: '1A6' }]);
    expect(saved.program).toBeUndefined();
    expect((await exported(page)).program).toEqual(firmware('led_pd0.elf'));
  });

  test('a late opt-out cannot remove a saved program during pagehide and pending edits resume on opt-in', async ({ page }) => {
    const program = firmware('led_pd0.elf');
    const original = exportWiring(basicSetup(), program);
    await seed(page, original);
    await page.reload();
    await page.click('#draft-restore');
    await page.click('[data-tool="wire"]');
    await page.click('[data-hole="1A2"]');
    await page.click('[data-hole="1A6"]');
    // Same-window change simulates another tab's write before its storage event arrives.
    await page.evaluate(() => {
      localStorage.setItem('pp-board.draft-program', '0');
      window.dispatchEvent(new Event('pagehide'));
    });
    await expect(page.locator('#draft-program')).not.toBeChecked();
    await expect(page.locator('#draft-discard')).toBeVisible();
    expect(await stored(page)).toBe(original);
    await page.check('#draft-program');
    await expect(page.locator('#draft-bar')).toBeHidden();
    await expect.poll(async () => importWiring((await stored(page))!).parts.length).toBe(basicSetup().length + 1);
    expect(importWiring((await stored(page))!).program).toEqual(program);
  });

  test('retry flashes the repaired board without replacing its wiring or dropping undo', async ({ page }) => {
    const parts = without(jtagCircuit(), 'j_tck');
    const program = firmware('led_pd0.elf');
    const original = exportWiring(parts, program);
    await seed(page, original);
    await page.reload();
    await setPanelOption(page, 'jtag-required', true);
    await page.click('#draft-restore');
    await expect(page.locator('#draft-retry-program')).toBeVisible();
    await page.click('#draft-retry-program');
    await expect(page.locator('#hint')).toContainText('TCK');
    expect(await stored(page)).toBe(original);
    await page.selectOption('#lang', 'en');
    await expect(page.locator('#draft-restore')).toHaveText('Reload entire original draft');
    await expect(page.locator('#draft-retry-program')).toHaveText('Load program onto current board');
    const repaired = await repairTck(page);
    expect(repaired.parts).toHaveLength(parts.length + 1);
    expect(repaired.program).toBeUndefined();
    await hide(page);
    expect(await stored(page)).toBe(original);
    await page.click('#draft-retry-program');
    await expect(page.locator('#draft-bar')).toBeHidden();
    await expect(page.locator('#status')).toContainText(program.name);
    await expect(page.locator('.chip-running')).toBeVisible();
    const expected = { parts: repaired.parts, program };
    expect(await exported(page)).toEqual(expected);
    await expect.poll(async () => importWiring((await stored(page))!)).toEqual(expected);
    await page.click('#undo');
    expect(await exported(page)).toEqual(repaired);
    await page.click('#redo');
    expect(await exported(page)).toEqual(expected);
  });

  test('a stale program retry cannot flash an older revision or overwrite the new draft', async ({ page }) => {
    await seed(page, exportWiring(basicSetup(), firmware('led_pd0.elf')));
    await page.reload();
    await setPanelOption(page, 'jtag-required', true);
    await page.click('#draft-restore');
    await expect(page.locator('#draft-retry-program')).toBeVisible();
    await page.uncheck('#jtag-required');
    const newer = exportWiring(jtagCircuit(), firmware('button_follow.elf'));
    await seed(page, newer);
    await page.click('#draft-retry-program');
    await expect(page.locator('#draft-review')).toBeVisible();
    expect(await exported(page)).toEqual({ parts: basicSetup(), program: undefined });
    await hide(page);
    expect(await stored(page)).toBe(newer);
  });

  test('refused embedded programs leave the running board, history and draft intact', async ({ page }) => {
    const original = { parts: basicSetup(), program: firmware('led_pd0.elf') };
    await load(page, exportWiring(original.parts, original.program));
    await expect(page.locator('.chip-running')).toBeVisible();
    await expect.poll(() => stored(page)).not.toBeNull();
    const text = await stored(page);
    const next = buttonCircuit(false);
    const other = firmware('button_follow.elf');
    await load(page, exportWiring(next, { ...other, device: 'atmega328p' }));
    await expect(page.locator('#hint')).toContainText('Programmieren abgelehnt');
    expect(await exported(page)).toEqual(original);
    await page.check('#jtag-required');
    await load(page, exportWiring(next, other));
    await expect(page.locator('#hint')).toContainText('kein JTAG-Anschluss');
    await expect(page.locator('.chip-running')).toBeVisible();
    await hide(page);
    expect(await stored(page)).toBe(text);
    expect(await exported(page)).toEqual(original);
    await page.click('#undo');
    await expect(page.locator('#undo')).toBeDisabled();
    expect(await exported(page)).toEqual({ parts: [], program: undefined });
    await page.click('#redo');
    await load(page, exportWiring(next));
    await expect(page.locator('.part-button')).toBeVisible();
    expect(await exported(page)).toEqual({ parts: next, program: original.program });
  });

  test('the latest choice wins across wiring and firmware reads even when the new file is invalid', async ({ page }) => {
    await deferRead(page, 'wiring');
    const expected = { parts: buttonCircuit(false), program: firmware('button_follow.elf') };
    await load(page, exportWiring(expected.parts, expected.program));
    await expect(page.locator('#status')).toContainText(expected.program.name);
    await releaseRead(page);
    await hide(page);
    expect(await exported(page)).toEqual(expected);
    expect(importWiring((await stored(page))!)).toEqual(expected);
    await deferRead(page, 'program');
    await load(page, '{broken');
    await expect(page.locator('#hint')).toContainText('kein gültiges JSON');
    await releaseRead(page);
    await expect(page.locator('#hint')).toContainText('kein gültiges JSON');
    expect(await exported(page)).toEqual(expected);
    await page.click('#undo');
    await expect(page.locator('#undo')).toBeDisabled();
  });

  test('a dropped file supersedes a pending picker read and clears an old wire endpoint', async ({ page }) => {
    await page.click('[data-tool="wire"]');
    await page.click('[data-hole="1A1"]');
    await deferRead(page, 'program');
    const newBoard = exportWiring(jtagCircuit(), firmware('button_follow.elf'));
    await page.evaluate((text) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([text], 'new.json', { type: 'application/json' }));
      document.dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }));
    }, newBoard);
    await expect(page.locator('#status')).toContainText('button_follow.elf');
    await releaseRead(page);
    await expect(page.locator('.picked')).toHaveCount(0);
    await page.click('[data-hole="1A2"]');
    expect(await exported(page)).toEqual(importWiring(newBoard));
    await page.click('[data-hole="1A6"]');
    const after = await exported(page);
    expect(after.parts.at(-1)).toMatchObject({ kind: 'wire', a: '1A2', b: '1A6' });
    expect(after.program).toEqual(firmware('button_follow.elf'));
  });

  test('edits and history navigation invalidate pending file reads', async ({ page }) => {
    await deferRead(page, 'program');
    await page.click('[data-tool="wire"]');
    await page.click('[data-hole="1A1"]');
    await page.click('[data-hole="1A2"]');
    await releaseRead(page);
    await expect(page.locator('#hint')).toContainText('Änderungen bleiben erhalten');
    const edited = await exported(page);
    expect(edited.program).toBeUndefined();
    expect(edited.parts).toHaveLength(1);
    await deferRead(page, 'wiring');
    await page.click('#undo');
    await releaseRead(page);
    await expect(page.locator('#hint')).toContainText('Änderungen bleiben erhalten');
    expect(await exported(page)).toEqual({ parts: [], program: undefined });
    await page.click('#redo');
    expect(await exported(page)).toEqual(edited);
  });
}
