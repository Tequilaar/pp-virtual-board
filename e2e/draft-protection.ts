/** Draft and undo cases shared by the dev server and the built app under its Pages prefix. */
import { expect, test } from '@playwright/test';
import type { Part } from '../src/circuit/parts';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { basicSetup, buttonCircuit } from '../tests/fixtures';
import { draftHistoryTests } from './draft-history';
import { download, exported, firmware, hide, load, seed, setPanelOption, stored } from './recovery';

const wire = (id: string, a: string, b: string): Part => ({ kind: 'wire', id, a, b });

export function draftProtectionTests() {
  draftHistoryTests();

  for (const restore of [false, true]) for (const enabled of [false, true]) {
    test('local preference during a queued wiring save, restore=' + restore + ', enabled=' + enabled, async ({ page }) => {
      const original = restore ? exportWiring(basicSetup()) : null;
      if (original) {
        await seed(page, original);
        await page.reload();
        await page.click('#draft-restore');
      }
      await setPanelOption(page, 'draft-program', !enabled);
      await page.evaluate(() => new Promise<void>(ready => {
        void navigator.locks.request('pp-board.draft', () => new Promise<void>(release => {
          window.addEventListener('release-lock', () => release(), { once: true });
          ready();
        }));
      }));
      const parts = buttonCircuit(false);
      await load(page, exportWiring(parts));
      await expect.poll(() => page.evaluate(async () =>
        (await navigator.locks.query()).pending?.some(lock => lock.name === 'pp-board.draft'))).toBe(true);
      await setPanelOption(page, 'draft-program', enabled);
      await page.evaluate(() => { window.dispatchEvent(new Event('release-lock')); });
      // No pagehide, subsequent edit or visibility change to trigger a second save.
      await expect.poll(() => stored(page)).not.toBe(original);
      expect(importWiring((await stored(page))!)).toEqual({ parts, program: undefined });
      await expect(page.locator('#draft-bar')).toBeHidden();
    });
  }

  for (const seedType of ['empty', 'wiring', 'program']) {
    test('a remote opt-out while waiting for the draft lock, starting with ' + seedType, async ({ page, context }) => {
      const original = seedType === 'empty' ? null : exportWiring(basicSetup(),
        seedType === 'program' ? firmware('led_pd0.elf') : undefined);
      if (original) {
        await seed(page, original);
        await page.reload();
        await page.click('#draft-restore');
      }
      const other = await context.newPage();
      await other.goto('./');
      await page.bringToFront();
      // Take the real lock first. Only the preference changes in the other tab.
      await page.evaluate(() => new Promise<void>(ready => {
        void navigator.locks.request('pp-board.draft', () => new Promise<void>(done => {
          window.addEventListener('release-lock', () => done(), { once: true });
          ready();
        }));
      }));
      const parts = buttonCircuit(false);
      await load(page, exportWiring(parts, firmware('button_follow.elf')));
      await expect.poll(() => page.evaluate(async () =>
        (await navigator.locks.query()).pending?.some(lock => lock.name === 'pp-board.draft'))).toBe(true);
      await other.evaluate(() => localStorage.setItem('pp-board.draft-program', '0'));
      await expect(page.locator('#draft-program')).not.toBeChecked();
      await page.evaluate(() => { window.dispatchEvent(new Event('release-lock')); });
      if (seedType === 'program') {
        await expect(page.locator('#draft-bar')).toBeVisible();
        await hide(page);
        expect(await stored(page)).toBe(original);
      } else {
        // No other edit, visibility change or page exit may rescue this save.
        await expect.poll(() => stored(page)).not.toBe(original);
        expect(importWiring((await stored(page))!)).toEqual({ parts, program: undefined });
        await expect(page.locator('#draft-bar')).toBeHidden();
      }
      expect(await exported(page)).toEqual({ parts, program: firmware('button_follow.elf') });
    });
  }

  test('undo and redo restore matching wiring, firmware bytes and running program, including no firmware', async ({ page }) => {
    const a = { parts: basicSetup(), program: firmware('led_pd0.elf') };
    const b = { parts: buttonCircuit(false), program: firmware('button_follow.elf') };
    const verify = async (board: typeof a, on: boolean) => {
      await expect(page.locator('#status')).toContainText(board.program.name);
      await expect.poll(async () => Number(await page.locator('.led-glow').getAttribute('opacity')) > 0.5).toBe(on);
      expect(await exported(page)).toEqual(board);
    };
    await load(page, exportWiring(a.parts, a.program));
    await verify(a, true);
    await load(page, exportWiring(b.parts, b.program));
    await verify(b, false);
    await page.click('#undo');
    await verify(a, true);
    await page.click('#undo');
    await expect(page.locator('#status')).toContainText('Kein Programm geladen');
    expect(await exported(page)).toEqual({ parts: [], program: undefined });
    await page.click('#redo');
    await verify(a, true);
    await page.click('#redo');
    await verify(b, false);
    await page.setInputFiles('#program-file', 'build/firmware/led_pd0.elf');
    await verify({ parts: b.parts, program: a.program }, true);
    await page.click('#undo');
    await verify(b, false);
  });

  test('a refused draft program survives edits, pagehide and language changes until a successful retry', async ({ page }) => {
    const original = exportWiring(basicSetup(), firmware('led_pd0.elf'));
    await seed(page, original);
    await page.reload();
    await expect(page.locator('#draft-text')).toContainText('Entwurf');
    await page.selectOption('#lang', 'zh');
    await expect(page.locator('#draft-text')).toContainText('14 个元件');
    await expect(page.locator('#draft-text')).toContainText('自动保存已暂停');
    await page.selectOption('#lang', 'en');
    await expect(page.locator('#draft-text')).toContainText('14 parts');
    await page.check('#jtag-required');
    await page.click('#draft-restore');
    await expect(page.locator('#hint')).toContainText('no JTAG connection');
    await expect(page.locator('#hint')).not.toContainText('Draft restored');
    await expect(page.locator('#draft-text')).toContainText('Only the wiring');
    expect(await exported(page)).toEqual({ parts: basicSetup(), program: undefined });
    await page.click('[data-tool="wire"]');
    await page.click('[data-hole="1A2"]');
    await page.click('[data-hole="1A6"]');
    await expect(page.locator('svg.board .part')).toHaveCount(15);
    await page.waitForTimeout(800);
    await hide(page);
    expect(await stored(page)).toBe(original);
    expect(await download(page, '#draft-download')).toBe(original);
    await page.uncheck('#jtag-required');
    await page.click('#draft-restore');
    await expect(page.locator('#draft-bar')).toBeHidden();
    await expect(page.locator('#status')).toContainText('led_pd0.elf');
    expect(await exported(page)).toEqual(importWiring(original));
    await page.click('#undo');
    await expect(page.locator('svg.board .part')).toHaveCount(15);
    expect((await exported(page)).program).toBeUndefined();
    await page.click('#redo');
    expect(await exported(page)).toEqual(importWiring(original));
  });

  test('damaged draft remains downloadable through an import and is replaced only on explicit discard', async ({ page }) => {
    const invalid = '{broken';
    await seed(page, invalid);
    await page.reload();
    await expect(page.locator('#draft-restore')).toBeHidden();
    await expect(page.locator('#draft-text')).toContainText('nicht lesbar');
    await load(page, exportWiring(basicSetup()));
    await expect(page.locator('.part-mcu')).toBeVisible();
    expect((await exported(page)).parts).toEqual(basicSetup());
    await hide(page);
    expect(await stored(page)).toBe(invalid);
    expect(await download(page, '#draft-download')).toBe(invalid);
    await page.click('#draft-discard');
    await expect(page.locator('#draft-bar')).toBeHidden();
    expect(importWiring((await stored(page))!).parts).toEqual(basicSetup());
  });

  test('quota failure is visible and retries without another edit', async ({ page }) => {
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'pp-board.draft' && localStorage.getItem('quota-full')) throw new DOMException('Full', 'QuotaExceededError');
        original.call(this, key, value);
      };
      localStorage.setItem('quota-full', '1');
    });
    await load(page, exportWiring(basicSetup()));
    await expect(page.locator('#draft-text')).toContainText('Entwurf nicht gespeichert');
    await expect(page.locator('#draft-retry')).toBeVisible();
    expect(await stored(page)).toBeNull();
    await page.evaluate(() => localStorage.removeItem('quota-full'));
    await expect.poll(() => stored(page), { timeout: 8000 }).not.toBeNull();
    expect(importWiring((await stored(page))!).parts).toEqual(basicSetup());
    await expect(page.locator('#draft-bar')).toBeHidden();
  });

  test('a stale tab cannot erase or overwrite another tab’s work', async ({ context, page }) => {
    await load(page, exportWiring(basicSetup()));
    await expect.poll(() => stored(page)).not.toBeNull();
    const stale = await context.newPage();
    await stale.goto('./');
    await expect(stale).toHaveURL(page.url());
    await expect(stale.locator('#draft-discard')).toBeVisible();
    const newer = [wire('w', '1A5', '1A7')];
    await load(page, exportWiring(newer));
    await expect.poll(async () => importWiring((await stored(page))!).parts).toEqual(newer);
    await expect(stale.locator('#draft-review')).toBeVisible();
    await expect(stale.locator('#draft-discard')).toBeHidden();
    await load(stale, exportWiring(buttonCircuit(false)));
    await expect(stale.locator('.part-button')).toBeVisible();
    expect((await exported(stale)).parts).toEqual(buttonCircuit(false));
    await hide(stale);
    expect(importWiring((await stored(page))!).parts).toEqual(newer);
    await stale.click('#draft-review');
    await expect(stale.locator('#draft-text')).toContainText('1 Bauteil)');
    await stale.click('#draft-restore');
    expect((await exported(stale)).parts).toEqual(newer);
    await stale.click('#undo');
    expect((await exported(stale)).parts).toEqual(buttonCircuit(false));
  });

  test('checks the revision even when a storage event has not arrived before discard', async ({ page }) => {
    await seed(page, exportWiring(basicSetup()));
    await page.reload();
    await expect(page.locator('#draft-discard')).toBeVisible();
    const newer = exportWiring(buttonCircuit(false));
    await seed(page, newer); // same-window storage updates do not send a storage event to this page
    await page.click('#draft-discard');
    await expect(page.locator('#draft-review')).toBeVisible();
    expect(await stored(page)).toBe(newer);
  });

  test('browser draft and file have independent program choices', async ({ page }) => {
    const program = firmware('led_pd0.elf');
    await load(page, exportWiring(basicSetup(), program));
    await expect(page.locator('#status')).toContainText(program.name);
    await page.uncheck('#include-program');
    expect((await exported(page)).program).toBeUndefined();
    await expect.poll(() => stored(page)).not.toBeNull();
    expect(importWiring((await stored(page))!).program).toEqual(program);
    await page.uncheck('#draft-program');
    await expect.poll(async () => importWiring((await stored(page))!).program).toBeUndefined();
    await page.check('#include-program');
    expect((await exported(page)).program).toEqual(program);
    await page.reload();
    await expect(page.locator('#draft-program')).not.toBeChecked();
    await page.click('#draft-restore');
    expect((await exported(page)).program).toBeUndefined();
  });

  test('blocked storage never looks empty, and a failed discard keeps the original available', async ({ page }) => {
    const original = exportWiring(basicSetup());
    await seed(page, original);
    await page.addInitScript(() => {
      const get = Storage.prototype.getItem;
      const remove = Storage.prototype.removeItem;
      Storage.prototype.getItem = function (key) {
        if (key === 'pp-board.draft' && !get.call(this, 'allow-read')) throw new DOMException('Blocked', 'SecurityError');
        return get.call(this, key);
      };
      Storage.prototype.removeItem = function (key) {
        if (key === 'pp-board.draft' && !get.call(this, 'allow-delete')) throw new DOMException('Blocked', 'SecurityError');
        remove.call(this, key);
      };
    });
    await page.reload();
    await expect(page.locator('#draft-text')).toContainText('Kein Zugriff');
    await page.evaluate(() => localStorage.setItem('allow-read', '1'));
    await page.click('#draft-retry');
    await expect(page.locator('#draft-restore')).toBeVisible();
    await page.click('#draft-discard');
    await expect(page.locator('#draft-text')).toContainText('nicht verworfen');
    expect(await stored(page)).toBe(original);
    await page.evaluate(() => localStorage.setItem('allow-delete', '1'));
    await page.click('#draft-discard');
    await expect(page.locator('#draft-bar')).toBeHidden();
    expect(await stored(page)).toBeNull();
  });

  test('two active tabs editing the same revision keep one draft and both working boards', async ({ context, page }) => {
    const other = await context.newPage();
    await other.goto('./');
    await expect(other).toHaveURL(page.url());
    await expect(other.locator('#board-wrap svg')).toBeVisible();
    const a = [wire('A', '1A1', '1A2')];
    const b = [wire('B', '1A3', '1A4')];
    await Promise.all([load(page, exportWiring(a)), load(other, exportWiring(b))]);
    await expect.poll(() => stored(page)).not.toBeNull();
    const saved = (await stored(page))!;
    const winner = importWiring(saved).parts[0].id;
    expect(['A', 'B']).toContain(winner);
    const loser = winner === 'A' ? other : page;
    await expect(loser.locator('#draft-review')).toBeVisible();
    await hide(loser);
    expect(await stored(loser)).toBe(saved);
    expect((await exported(page)).parts).toEqual(a);
    expect((await exported(other)).parts).toEqual(b);
  });

  test('without Web Locks, pagehide detects an unseen revision and preserves both boards', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
    await page.reload();
    expect(await page.evaluate(() => !!navigator.locks)).toBe(false);
    const current = { parts: basicSetup(), program: firmware('led_pd0.elf') };
    await load(page, exportWiring(current.parts, current.program));
    await expect.poll(() => stored(page)).not.toBeNull();
    await page.click('[data-tool="wire"]');
    await page.click('[data-hole="1A2"]');
    await page.click('[data-hole="1A6"]');
    const newer = exportWiring(buttonCircuit(false), firmware('button_follow.elf'));
    await page.evaluate(text => {
      localStorage.setItem('pp-board.draft', text);
      window.dispatchEvent(new Event('pagehide'));
    }, newer);
    await expect(page.locator('#draft-review')).toBeVisible();
    expect(await stored(page)).toBe(newer);
    const mine = await exported(page);
    expect(mine.parts).toHaveLength(current.parts.length + 1);
    expect(mine.program).toEqual(current.program);
    await page.click('#draft-review');
    expect(await download(page, '#draft-download')).toBe(newer);
    await page.click('#draft-restore');
    expect(await exported(page)).toEqual(importWiring(newer));
    await page.click('#undo');
    expect(await exported(page)).toEqual(mine);
  });

  test('target checks agree for ELF, embedded programs and recovery without a target label', async ({ page }) => {
    const parts = basicSetup();
    const program = { ...firmware('led_pd0.elf'), device: 'ATmega1284P' };
    await load(page, exportWiring(parts, program));
    await expect(page.locator('.chip-running')).toBeVisible();
    await expect.poll(() => stored(page)).not.toBeNull();
    const saved = await stored(page);
    await page.setInputFiles('#program-file', 'build/firmware/wrong_mcu.elf');
    await expect(page.locator('#hint')).toContainText('atmega328p');
    expect(await exported(page)).toEqual({ parts, program });
    await hide(page);
    expect(await stored(page)).toBe(saved);
    const legacy = exportWiring(parts, { name: program.name, flash: program.flash });
    await seed(page, legacy);
    await page.reload();
    await page.click('#draft-restore');
    await expect(page.locator('.chip-running')).toBeVisible();
    expect(await exported(page)).toEqual(importWiring(legacy));
  });

  test('invalid hole ids leave the active program, wiring, undo history and draft unchanged', async ({ page }) => {
    const board = { parts: basicSetup(), program: firmware('led_pd0.elf') };
    await load(page, exportWiring(board.parts, board.program));
    await expect(page.locator('.chip-running')).toBeVisible();
    await expect.poll(() => stored(page)).not.toBeNull();
    const original = await stored(page);
    const file = JSON.parse(exportWiring([wire('W', '1A1', '1A2')]));
    for (const id of ['1A01', '1A65', 'R4+61']) {
      file.parts[0].a = id;
      await load(page, JSON.stringify(file));
      await expect(page.locator('#hint')).toContainText(id);
      await expect(page.locator('.chip-running')).toBeVisible();
      expect(await exported(page)).toEqual(board);
    }
    await hide(page);
    expect(await stored(page)).toBe(original);
    await page.click('#undo');
    await expect(page.locator('#undo')).toBeDisabled();
    expect(await exported(page)).toEqual({ parts: [], program: undefined });
    await page.click('#redo');
    expect(await exported(page)).toEqual(board);
  });
}
