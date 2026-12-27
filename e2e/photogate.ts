import { expect, test } from '@playwright/test';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { motorCircuit } from '../tests/motor-fixture';
import { download, firmware, load } from './recovery';

export function photogateTests() {
  test('re-plugs each photogate lead, rejects a short and round-trips the running rig', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    const parts = motorCircuit();
    const program = firmware('motor_speed.elf');
    await load(page, exportWiring(parts, program));
    await page.click('[data-tool="select"]');
    const gate = page.locator('.part-photogate');
    const move = async (leg: string, hole: string) => {
      const start = await gate.locator(`[data-leg="${leg}"]`).boundingBox();
      const end = await page.locator(`[data-hole="${hole}"]`).boundingBox();
      await page.mouse.move(start!.x + start!.width / 2, start!.y + start!.height / 2);
      await page.mouse.down();
      await page.mouse.move(end!.x + end!.width / 2, end!.y + end!.height / 2, { steps: 6 });
      await page.mouse.up();
    };
    await expect(gate.locator('[data-leg]')).toHaveCount(3);
    await move('signal', '2D21'); // same strip as VCC
    expect(importWiring(await download(page)).parts).toEqual(parts);
    await move('signal', '2E22');
    await move('gnd', 'R1-28'); // already occupied by a crystal load capacitor
    await expect(gate.locator('[data-leg="gnd"] title')).toContainText('2C20');
    await move('gnd', 'R1-35');
    await move('vcc', 'R1+31');
    const edited = parts.map(p => p.kind === 'photogate' ? { ...p, gnd: 'R1-35', vcc: 'R1+31', signal: '2E22' } : p);
    const file = await download(page);
    const copy = importWiring(file);
    expect(copy.parts).toEqual(edited);
    expect(copy.program?.flash).toEqual(program.flash);
    await page.click('#undo');
    await expect(gate.locator('[data-leg="vcc"] title')).toContainText('2C21');
    await load(page, file);
    await expect(gate.locator('[data-leg="vcc"] title')).toContainText('R1+31');
    for (const [lang, text] of [['de', /Marken \d+.*OUT-Impulse [1-9]/], ['en', /Marks \d+.*OUT pulses [1-9]/],
      ['zh', /机械标记数 \d+.*OUT 脉冲数 [1-9]/]] as const) {
      await page.selectOption('#lang', lang);
      await expect(page.locator('#motor-status')).toContainText(text, { timeout: 20_000 });
    }
    if (await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))) {
      await page.click('#toggle-3d');
      await expect(page.locator('#view3d canvas')).toBeVisible({ timeout: 15_000 });
      await page.click('#toggle-3d');
    }
    expect(importWiring(await download(page))).toEqual(copy);
    expect(errors).toEqual([]);
  });
}
