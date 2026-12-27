/** Electrical faults observed through the UI in both the development and release suites. */
import { expect, test } from '@playwright/test';
import { exportWiring } from '../src/ui/wiring-file';
import { basicSetup, buttonCircuit, jtagCircuit, pulseFilter, pwmFilters } from '../tests/fixtures';
import { firmware, load } from './recovery';

export function powerTests() {
  test('two-stage PWM filtering keeps pause, a live wire edit and undo responsive', async ({ page }) => {
    const parts = pulseFilter().filter(p => !['CA', 'toICP3'].includes(p.id));
    parts.push(
      { kind: 'capacitor', id: 'CA', a: '3B8', b: 'R1-51', farads: 10e-9 },
      { kind: 'resistor', id: 'R2', a: '3C8', b: '3A9', ohms: 220 },
      { kind: 'capacitor', id: 'C2', a: '3B9', b: 'R1-52', farads: 10e-9 },
      { kind: 'wire', id: 'sense', a: '3C9', b: '1I21' },
    );
    await load(page, exportWiring(parts, firmware('rc_pwm.elf')));
    await expect(page.locator('.chip-running')).toBeVisible({ timeout: 15_000 });
    const run = page.locator('#run');
    await expect(run).toHaveText('Pause');
    await run.click({ timeout: 5_000 });
    await expect(run).not.toHaveText('Pause');
    await run.click();
    await page.click('[data-tool="wire"]');
    for (const hole of ['4A7', '4A9']) await page.click('[data-hole="' + hole + '"]', { force: true });
    const wires = parts.filter(p => p.kind === 'wire').length;
    await expect(page.locator('.part-wire')).toHaveCount(wires + 1);
    await page.click('#undo');
    await expect(page.locator('.part-wire')).toHaveCount(wires);
    await expect(page.locator('#redo')).toBeEnabled();
    await expect(page.locator('.chip-running')).toBeVisible();
    await expect(run).toHaveText('Pause');
  });

  test('an unwired driver leaves 10 kHz capture running and unrelated input warnings visible', async ({ page }) => {
    await load(page, exportWiring([...pulseFilter(),
      { kind: 'l293d', id: 'H', block: 4, col: 20 },
      { kind: 'button', id: 'S', a: '1J32', b: 'R1-32' },
      { kind: 'resistor', id: 'U', a: 'R1+41', b: '1H31', ohms: 1000 },
      { kind: 'resistor', id: 'D', a: 'R1-42', b: '1I31', ohms: 1000 },
    ], firmware('pulse_detect.elf')));
    await expect(page.locator('.chip-running')).toBeVisible();
    await expect.poll(async () => Number(await page.locator('.led-glow').getAttribute('opacity')),
      { timeout: 15_000 }).toBeGreaterThan(0.5);
    await expect(page.locator('#warnings')).toContainText('PD3');
    await expect(page.locator('#warnings')).toContainText('PD2');
    await page.click('[data-tool="meter"]');
    await page.click('[data-hole="1I29"]', { force: true });
    await expect(page.locator('#meter-status b')).toHaveText(/4\.7\d V/);
  });

  test('the meter reads a 3/8 duty cycle across two-clock instructions', async ({ page }) => {
    await load(page, exportWiring(pulseFilter(true), firmware('pulse_odd.elf')));
    await expect(page.locator('.chip-running')).toBeVisible();
    await page.click('[data-tool="meter"]');
    await page.click('[data-hole="3C8"]', { force: true });
    await expect(page.locator('#meter-status b')).toHaveText(/1\.8[6-8] V/, { timeout: 15_000 });
  });

  test('the meter sees the midpoint of two series capacitors', async ({ page }) => {
    await load(page, exportWiring([
      { kind: 'power', id: 'P', railPair: 0 },
      { kind: 'resistor', id: 'R', a: 'R0+6', b: '2C4', ohms: 1000 },
      { kind: 'capacitor', id: 'C1', a: '2B4', b: '2B6', farads: 1e-6 },
      { kind: 'capacitor', id: 'C2', a: '2C6', b: 'R0-11', farads: 1e-6 },
    ]));
    await page.click('[data-tool="meter"]');
    await page.click('[data-hole="2A6"]');
    await expect(page.locator('#meter-status b')).toHaveText('2.50 V');
  });

  test('the meter reads both 100 kHz PWM filters on the built board', async ({ page }) => {
    await load(page, exportWiring(pwmFilters(), firmware('rc_pwm.elf')));
    await expect(page.locator('.chip-running')).toBeVisible();
    await page.click('[data-tool="meter"]');
    const probe = (id: string) => page.click(`[data-hole="${id}"]`, { force: true });
    const volts = async () => parseFloat(await page.locator('#meter-status b').innerText());
    await probe('3C8');
    await probe('R1-49');
    await expect.poll(volts).toBeGreaterThan(1.13);
    await expect.poll(volts).toBeLessThan(1.37);
    await probe('3C9');
    await probe('R1-49');
    await expect.poll(volts).toBeGreaterThan(3.63);
    await expect.poll(volts).toBeLessThan(3.87);
  });

  test('the overload that destroys an LED remains visible before the peak expires', async ({ page }) => {
    const warnings = page.locator('#warnings');
    await warnings.evaluate(element => {
      const observer = new MutationObserver(() => {
        if (element.textContent?.includes('53 mA') && element.textContent.includes('PD0')) {
          element.setAttribute('data-saw-peak', 'yes');
          observer.disconnect();
        }
      });
      observer.observe(element, { childList: true, subtree: true, characterData: true });
    });
    const parts = basicSetup().map(p => p.kind === 'resistor' && p.id === 'r1'
      ? { kind: 'wire' as const, id: 'nores', a: p.a, b: p.b } : p);
    await load(page, exportWiring(parts, firmware('led_pd0.elf')));
    await expect(warnings).toHaveAttribute('data-saw-peak', 'yes');
    await expect(warnings).not.toContainText('53 mA');
    await expect(warnings).toContainText('led1');
  });

  test('CLKPR and Timer1 agree on servo pulse duration in board time', async ({ page }) => {
    await load(page, exportWiring([...basicSetup(),
      { kind: 'servo', id: 'S', gnd: 'R1-56', vcc: 'R1+56', signal: '1H34' },
    ], firmware('clock_pwm.elf')));
    await expect(page.locator('#servo-status')).toContainText('1.500 ms');
    await expect(page.locator('[data-part="S"] [data-angle]')).toHaveText('90°');
  });

  test('JTD switches a preconfigured PC3 LED in both directions without rewiring', async ({ page }) => {
    await page.uncheck('#bounce');
    const parts = buttonCircuit(false).map(p => p.kind === 'resistor' && p.id === 'r1' ? { ...p, a: '1A31' } : p);
    await load(page, exportWiring(parts, firmware('jtag_switch.elf')));
    const light = () => expect.poll(async () => Number(await page.locator('.led-glow').getAttribute('opacity')));
    await expect(page.locator('.chip-running')).toBeVisible();
    await light().toBeGreaterThan(0.5);
    await page.locator('.part-button .btn-cap').hover();
    await page.mouse.down();
    await light().toBe(0);
    await page.mouse.up();
    await expect(page.locator('.chip-running')).toBeVisible();
    await light().toBe(0);
  });

  test('an intermittent output short shows the recent peak in every language and clears on repair', async ({ page }) => {
    const square = firmware('square_pd0.elf');
    await load(page, exportWiring([...basicSetup(),
      { kind: 'wire', id: 'short', a: '1I29', b: 'R1-40' },
    ], square));
    const warnings = page.locator('#warnings');
    await expect(warnings).toContainText('124 mA');
    await page.click('#run');
    for (const [lang, text] of [['de', 'bis zu'], ['en', 'peaked at'], ['zh', '峰值电流']]) {
      await page.selectOption('#lang', lang);
      for (const term of [text, 'PD0', '250 ms', '124 mA', '40 mA']) await expect(warnings).toContainText(term);
    }
    await expect(page.locator('#replace-fuse')).toBeHidden();
    await load(page, exportWiring(basicSetup(), square));
    await expect(page.locator('[data-part="short"]')).toHaveCount(0);
    await expect(warnings).not.toContainText('PD0');
    await page.click('#run');
    await expect(page.locator('.chip-running')).toBeVisible();
    await expect.poll(async () => Number(await page.locator('.led-glow').getAttribute('opacity'))).toBeGreaterThan(0);
    await expect(warnings).not.toContainText('PD0');
  });

  test('a decoupled JTAG board accepts its program and a high output cannot keep it running', async ({ page }) => {
    await page.check('#jtag-required');
    await load(page, exportWiring([...jtagCircuit(),
      { kind: 'capacitor', id: 'C', farads: 1e-6, a: '1H25', b: '1H26' },
      { kind: 'wire', id: 'feedback', a: '1I29', b: '1I25' },
    ], firmware('led_pd0.elf')));
    await expect(page.locator('#status')).toContainText('led_pd0.elf');
    await expect(page.locator('.chip-running')).toBeVisible();
    await expect(page.locator('#replace-fuse')).toBeHidden();
    await page.click('[data-switch]');
    await expect(page.locator('.chip-running')).toHaveCount(0);
    await expect(page.locator('#warnings')).toContainText('VCC');
    await expect.poll(async () => Number(await page.locator('.led-glow').getAttribute('opacity'))).toBe(0);
    await page.click('[data-switch]');
    await expect(page.locator('.chip-running')).toBeVisible();
    await expect(page.locator('#warnings')).not.toContainText('VCC');
    // The same delay must catch a sustained overload before accepting a new board.
    await load(page, exportWiring([...jtagCircuit(),
      { kind: 'resistor', id: 'overload', a: 'R0+52', b: 'R0-52', ohms: 5 },
    ], firmware('button_follow.elf')));
    await expect(page.locator('#hint')).toContainText('keine Zielspannung');
    await expect(page.locator('#status')).toContainText('led_pd0.elf');
    await expect(page.locator('[data-part="feedback"]')).toBeVisible();
    await expect(page.locator('.chip-running')).toBeVisible();
  });

  test('pin current and supply shorts have distinct warnings and repair paths', async ({ page }) => {
    await load(page, exportWiring([...basicSetup(),
      { kind: 'capacitor', id: 'C', farads: 100e-9, a: '1H25', b: '1H26' },
    ], firmware('led_pd0.elf')));
    await expect(page.locator('.chip-running')).toBeVisible();
    const hole = (id: string) => page.click(`[data-hole="${id}"]`, { force: true });
    const warnings = page.locator('#warnings');
    const fuse = page.locator('#replace-fuse');
    await page.click('[data-tool="wire"]');
    await hole('1I29');
    await hole('R1-40');
    for (const [lang, text] of [['de', 'Durch PD0'], ['en', 'Current through PD0'], ['zh', '流过 PD0']]) {
      await page.selectOption('#lang', lang);
      await expect(warnings).toContainText(text);
      await expect(warnings).toContainText('124 mA');
    }
    await expect(fuse).toBeHidden();
    await page.click('#undo');
    await expect(warnings).not.toContainText('PD0');
    await hole('R0+40');
    await hole('R0-40');
    await expect(fuse).toBeVisible();
    await expect(page.locator('.chip-running')).toHaveCount(0);
    await fuse.click();
    await expect(page.locator('.part-power')).toHaveClass(/fuse-blown/);
    await page.click('#undo');
    await expect(warnings).toContainText('保险丝已熔断');
    await fuse.click();
    await expect(fuse).toBeHidden();
    await expect(page.locator('.chip-running')).toBeVisible();
    await expect.poll(async () => Number(await page.locator('.led-glow').getAttribute('opacity'))).toBeGreaterThan(0.5);
  });
}
