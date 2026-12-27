/** Regression cases for autosave across an undo of recovery. No simulator inspection hooks. */
import { expect, test, type Page } from '@playwright/test';
import type { Part } from '../src/circuit/parts';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { basicSetup, buttonCircuit, jtagCircuit, without } from '../tests/fixtures';
import { download, exported, firmware, hide, load, seed, stored } from './recovery';

function versions(parts: Part[] = basicSetup()) {
  const prior = exportWiring(buttonCircuit(false), firmware('button_follow.elf'));
  const current = exportWiring(parts, firmware('led_pd0.elf'), { previousProgramDraft: JSON.parse(prior) });
  return { prior, current };
}

async function start(page: Page, text: string) {
  await seed(page, text);
  await page.reload();
  await page.click('#draft-restore');
  expect(await exported(page)).toEqual(importWiring(text));
  await page.click('#undo');
  expect(await exported(page)).toEqual({ parts: [], program: undefined });
}

// Prove recovery using both downloads through the real file picker, with autosave paused.
async function reimportBoth(page: Page, current: string, prior: string) {
  const raw = await stored(page);
  const a = await download(page, '#draft-previous');
  const b = await download(page, '#draft-download');
  for (const [file, original] of [[a, prior], [b, current]]) {
    expect(file).not.toContain('previousProgramDraft');
    expect(importWiring(file)).toEqual(importWiring(original));
    await load(page, file);
    await expect(page.locator('#status')).toContainText(importWiring(file).program!.name);
    expect(await exported(page)).toEqual(importWiring(original));
  }
  await hide(page);
  expect(await stored(page)).toBe(raw);
}

export function draftHistoryTests() {
  for (const path of ['undo wire', 'redo flash', 'wiring only', 'queued save', 'no locks', 'opt out', 'same program']) {
    test('a new history branch protects two autosaves through ' + path, async ({ page, context }) => {
      const start = path === 'wiring only' ? basicSetup() : [];
      if (start.length) {
        await seed(page, exportWiring(start));
        await page.reload();
        await page.click('#draft-restore');
      }
      if (path === 'no locks') await page.evaluate(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
      const { prior, current } = versions();
      for (const file of [prior, current]) {
        await load(page, file);
        const image = importWiring(file);
        await expect(page.locator('#status')).toContainText(image.program!.name);
        if (path === 'undo wire') {
          await expect.poll(async () => JSON.parse((await stored(page)) ?? 'null')?.program?.name).toBe(image.program!.name);
        } else await hide(page);
        expect(importWiring((await stored(page))!)).toEqual(image);
      }
      const raw = (await stored(page))!;
      if (path === 'queued save') await page.evaluate(() => new Promise<void>(ready => {
        void navigator.locks.request('pp-board.draft', () => new Promise<void>(release => {
          window.addEventListener('unlock', () => release(), { once: true });
          ready();
        }));
      }));
      await page.click('#undo');
      if (path === 'queued save') await page.waitForTimeout(800);
      await page.click('#undo');
      expect(await exported(page)).toEqual({ parts: start, program: undefined });
      await expect(page.locator('#draft-restore')).toBeVisible();
      const third = firmware(path === 'same program' ? 'led_pd0.elf' : 'memory.elf');
      await page.setInputFiles('#program-file', 'build/firmware/' + third.name);
      await expect(page.locator('#status')).toContainText(third.name);
      if (path === 'redo flash') {
        await page.click('#undo');
        await page.click('#redo');
      } else {
        await page.click('[data-tool="wire"]');
        await page.click('[data-hole="3A3"]');
        await page.click('[data-hole="3A4"]');
        expect((await exported(page)).parts).toHaveLength(start.length + 1);
        await page.click('#undo');
      }
      if (path === 'queued save') await page.evaluate(async () => {
        window.dispatchEvent(new Event('unlock'));
        await navigator.locks.request('pp-board.draft', () => {});
      });
      if (path === 'opt out') await page.uncheck('#draft-program');
      await expect(page.locator('#draft-restore')).toBeVisible();
      expect(await exported(page)).toEqual({ parts: start, program: third });
      if (path !== 'redo flash') await page.waitForTimeout(850);
      expect(await stored(page)).toBe(raw);
      if (path === 'redo flash') {
        await page.close();
        page = await context.newPage();
        await page.goto('./');
      } else {
        await hide(page);
        expect(await stored(page)).toBe(raw);
        await page.reload();
      }
      expect(await stored(page)).toBe(raw);
      await reimportBoth(page, raw, prior);
    });
  }

  test('only returning to the exact second autosave resumes the original branch', async ({ page }) => {
    const { prior, current } = versions();
    for (const file of [prior, current]) {
      await load(page, file);
      await expect(page.locator('#status')).toContainText(importWiring(file).program!.name);
      await hide(page);
    }
    const raw = await stored(page);
    await page.click('#undo');
    await page.click('#undo');
    await page.click('#redo');
    await hide(page);
    expect(await stored(page)).toBe(raw);
    await expect(page.locator('#draft-restore')).toBeVisible();
    await page.click('#redo');
    await expect(page.locator('#draft-bar')).toBeHidden();
    await hide(page);
    expect(importWiring((await stored(page))!)).toEqual(importWiring(current));
    expect(importWiring(await download(page, '#draft-previous'))).toEqual(importWiring(prior));
  });

  for (const path of ['redo', 'wait then redo', 'refresh', 'close', 'new wire']) {
    test('recovery undo keeps both versions through ' + path, async ({ page, context }) => {
      const { prior, current } = versions(path === 'close' ? [] : basicSetup());
      await start(page, current);
      if (path === 'new wire') {
        await page.click('[data-tool="wire"]');
        await page.click('[data-hole="1A2"]');
        await page.click('[data-hole="1A6"]');
        expect((await exported(page)).parts).toMatchObject([{ kind: 'wire', a: '1A2', b: '1A6' }]);
      }
      if (path !== 'redo' && path !== 'close') await page.waitForTimeout(900);
      expect(await stored(page)).toBe(current);
      if (path.endsWith('redo')) {
        await page.click('#redo');
        await expect(page.locator('#draft-bar')).toBeHidden();
        expect(await exported(page)).toEqual(importWiring(current));
        await hide(page);
        expect(importWiring((await stored(page))!)).toEqual(importWiring(current));
      } else if (path !== 'close') {
        await hide(page);
        expect(await stored(page)).toBe(current);
      }
      if (path === 'close') {
        await page.close();
        page = await context.newPage();
        await page.goto('./');
      } else await page.reload();
      if (!path.endsWith('redo')) expect(await stored(page)).toBe(current);
      expect(await exported(page)).toEqual({ parts: [], program: undefined });
      await reimportBoth(page, current, prior);
    });
  }

  test('recovery undo after a JTAG repair protects the repaired board and both programs on refresh', async ({ page }) => {
    const { prior, current } = versions(without(jtagCircuit(), 'j_tck'));
    await seed(page, current);
    await page.reload();
    await page.check('#jtag-required');
    await page.click('#draft-restore');
    await page.click('[data-tool="wire"]');
    await page.click('[data-hole="3J44"]', { force: true });
    await page.click('[data-hole="1A32"]', { force: true });
    const repaired = await exported(page);
    expect(repaired.parts).toHaveLength(jtagCircuit().length);
    expect(repaired.program).toBeUndefined();
    await page.click('#draft-retry-program');
    const expected = { parts: repaired.parts, program: importWiring(current).program };
    await expect.poll(async () => importWiring((await stored(page))!)).toEqual(expected);
    const saved = (await stored(page))!;
    await page.click('#undo');
    expect(await exported(page)).toEqual(repaired);
    await page.waitForTimeout(900);
    await hide(page);
    expect(await stored(page)).toBe(saved);
    await page.reload();
    expect(await stored(page)).toBe(saved);
    await page.check('#jtag-required');
    await load(page, await download(page, '#draft-download'));
    await expect(page.locator('#status')).toContainText('led_pd0.elf');
    expect(await exported(page)).toEqual(expected);
    // The older board has no JTAG header. Firefox can retain form state across reloads.
    await page.uncheck('#jtag-required');
    await reimportBoth(page, saved, prior);
  });

  test('recovery undo pauses on an unrelated populated board until an explicit, successful choice', async ({ page }) => {
    const { prior, current } = versions();
    await seed(page, current);
    await page.reload();
    await load(page, prior);
    await expect(page.locator('#status')).toContainText('button_follow.elf');
    await page.click('#draft-restore');
    await page.click('#undo');
    expect(await exported(page)).toEqual(importWiring(prior));
    await page.selectOption('#lang', 'zh');
    await expect(page.locator('#draft-text')).toContainText('撤销后');
    await page.uncheck('#draft-program');
    await hide(page);
    expect(await stored(page)).toBe(current);
    await expect(page.locator('#draft-discard')).toContainText('移除程序');
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'pp-board.draft') {
          Storage.prototype.setItem = set;
          throw new DOMException('Full', 'QuotaExceededError');
        }
        return set.call(this, key, value);
      };
    });
    await page.click('#draft-discard');
    await expect(page.locator('#draft-text')).toContainText('未能丢弃');
    expect(await stored(page)).toBe(current);
    expect(importWiring(await download(page, '#draft-previous'))).toEqual(importWiring(prior));
    await page.click('#draft-discard');
    await expect(page.locator('#draft-bar')).toBeHidden();
    expect(importWiring((await stored(page))!)).toEqual({ parts: buttonCircuit(false), program: undefined });
    await page.click('#redo');
    await hide(page);
    expect(await stored(page)).not.toContain('base64');
    await expect(page.locator('#draft-previous')).toBeHidden();
  });

  test('recovery undo keeps an opt-out across redo and allows explicit removal of both copies', async ({ page }) => {
    const { current } = versions();
    await start(page, current);
    await page.uncheck('#draft-program');
    await page.click('#redo');
    await hide(page);
    expect(await stored(page)).toBe(current);
    await expect(page.locator('#draft-discard')).toBeVisible();
    await page.click('#undo');
    await page.click('#draft-discard');
    await expect(page.locator('#draft-bar')).toBeHidden();
    expect(await stored(page)).toBeNull();
    await page.click('#redo');
    await hide(page);
    expect(importWiring((await stored(page))!)).toEqual({ parts: basicSetup(), program: undefined });
    expect(await stored(page)).not.toContain('base64');
  });

  test('recovery undo cannot overwrite a newer draft after a second tab edits it', async ({ page, context }) => {
    const { current, prior } = versions();
    await start(page, current);
    const other = await context.newPage();
    await other.goto('./');
    await other.click('#draft-restore');
    await load(other, prior);
    await expect(other.locator('#status')).toContainText('button_follow.elf');
    await hide(other);
    const latest = (await stored(other))!;
    expect(importWiring(latest)).toEqual(importWiring(prior));
    await expect(page.locator('#draft-review')).toBeVisible();
    await page.click('#redo');
    await hide(page);
    expect(await stored(page)).toBe(latest);
    expect(await exported(page)).toEqual(importWiring(current));
    await page.click('#draft-review');
    await reimportBoth(page, latest, current);
  });

  test('recovery undo invalidates a queued discard when the editor changes before the lock is granted', async ({ page }) => {
    const { current, prior } = versions();
    await start(page, current);
    await page.evaluate(async () => {
      await new Promise<void>(ready => {
        void navigator.locks.request('pp-board.draft', () => new Promise<void>(release => {
          window.addEventListener('release-test-lock', () => release(), { once: true });
          ready();
        }));
      });
    });
    await page.click('#draft-discard');
    await load(page, prior);
    await expect(page.locator('#status')).toContainText('button_follow.elf');
    await page.evaluate(async () => {
      window.dispatchEvent(new Event('release-test-lock'));
      await navigator.locks.request('pp-board.draft', () => {});
    });
    await hide(page);
    expect(await stored(page)).toBe(current);
    await page.click('#draft-restore');
    expect(await exported(page)).toEqual(importWiring(current));
  });
}
