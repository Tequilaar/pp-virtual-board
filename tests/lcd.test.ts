/**
 * Stage 3: HD44780 LCD on the reference wiring, driven by a self-written datasheet driver (tests/firmware/lcd_hello.c).
 */
import { readFileSync } from 'node:fs';
import { clockConfig } from 'avr8js';
import { portB } from '../src/chip/atmega1284p';
import { describe, expect, it } from 'vitest';
import { loadFirmware } from '../src/chip/firmware';
import type { Part } from '../src/circuit/parts';
import { BoardSim } from '../src/sim/board-sim';
import { fontA00 } from '../src/lcd/font-a00';
import { lcdKey } from '../src/ui/render';
import { lcdCircuit } from './fixtures';
import { fwPath } from './helpers';

const fw = (name: string) => loadFirmware(new Uint8Array(readFileSync(fwPath(`${name}.elf`)))).flash;
const MS = 20_000;
const done = (b: BoardSim) => b.mcu?.cpu.data[0x22] === 0xa5;

function runHello(parts: Part[] = lcdCircuit(), prog = 'lcd_hello') {
  const b = new BoardSim(parts, fw(prog));
  b.run(400 * MS);
  return b;
}

describe('HD44780 on the reference wiring', () => {
  it.each([0, 1, 3])('drives the busy flag at the first instruction boundary after 200 ns with CLKPR=%i', div => {
    const b = new BoardSim(lcdCircuit(), new Uint8Array(), { startupCycles: 0 });
    const cpu = b.mcu!.cpu;
    cpu.writeData(portB.DDR, 0x0f);
    cpu.writeData(portB.PORT, 0x0a); // VDD, RW
    b.run(20);
    cpu.writeData(portB.PORT, 0x0e); // E rises
    cpu.writeData(clockConfig.CLKPR, 128);
    cpu.writeData(clockConfig.CLKPR, div);
    const wait = Math.ceil(4 / (1 << div));
    b.mcu!.run(wait - 1);
    expect(cpu.readData(portB.PIN) & 0xf0).toBe(0xf0); // pulled up
    b.mcu!.run(1);
    expect(cpu.readData(portB.PIN) & 0xf0).toBe(0x80); // BF, address 0
  });

  it('shows "Hello world!" with a custom character and the second line, polling the busy flag', () => {
    const b = runHello();
    expect(done(b)).toBe(true);
    const v = b.lcdView('LCD')!;
    expect(v.powered).toBe(true);
    expect(v.displayOn).toBe(true);
    expect(v.text[0]).toBe('Hello world!   ·');
    expect(v.text[1]).toBe('0123456789ABCDEF');
    expect(v.lines[0][15]).toBe(0); // CGRAM character 0
    expect(v.controller.glyph(0, new Uint8Array(0))).toEqual([0x04, 0x0e, 0x15, 0x04, 0x04, 0x04, 0x04, 0x00]);
    expect(b.mcu!.cpu.data[0x28]).toBeGreaterThan(10); // the busy flag was seen set many times
    expect([...b.warnings.keys()].filter((k) => k.startsWith('lcd-'))).toEqual([]);
  });

  it('full contrast with VEE ≈ 0.45 V; no contrast without VEE', () => {
    expect(runHello().lcdView('LCD')!.contrast).toBe(1);
    const noVee = runHello(lcdCircuit().filter((p) => !p.id.startsWith('R_vee')));
    expect(noVee.lcdView('LCD')!.contrast).toBe(0);
    expect(noVee.lcdView('LCD')!.text[0]).toBe('Hello world!   ·'); // controller works, nothing visible
  });

  it('backlight: (5 V − 3.2 V) / 330 Ω ≈ 5.5 mA', () => {
    const bl = runHello().lcdView('LCD')!.backlight;
    expect(bl * 1000).toBeGreaterThan(4.5);
    expect(bl * 1000).toBeLessThan(6);
  });

  it('without busy-flag checks characters get lost and the display reports it', () => {
    const b = runHello(lcdCircuit(), 'lcd_nobusy');
    expect(done(b)).toBe(true);
    expect(b.lcdView('LCD')!.text[1]).not.toBe('0123456789ABCDEF');
    expect(b.warnings.has('lcd-write-while-busy:LCD')).toBe(true);
  });

  it('too short E pulses still work (typical part) but are reported against the datasheet', () => {
    const b = runHello(lcdCircuit(), 'lcd_short_e');
    expect(b.warnings.has('lcd-enable-high:LCD')).toBe(true);
  });

  it.each(['l_vdd', 'l_vss'])('without %s the display stays dark', (lead) => {
    const b = runHello(lcdCircuit().filter((p) => p.id !== lead));
    expect(b.lcdView('LCD')!.powered).toBe(false);
    expect(b.lcdView('LCD')!.contrast).toBe(0);
  });

  it('both views repaint on a visible CGRAM change with identical DDRAM and no blink', () => {
    const v = runHello().lcdView('LCD')!;
    const view = { ...v, glyph: (code: number) => v.controller.glyph(code, fontA00) };
    expect(view.blink).toBeNull();
    const before = lcdKey(view, false);
    expect(lcdKey(view, true)).toEqual(before);
    v.controller.cgram[8] ^= 1; // glyph 1 is off screen
    expect(lcdKey(view, false)).toEqual(before);
    v.controller.cgram[0] ^= 1;
    expect(lcdKey(view, false)).not.toEqual(before);
    view.lines[0][15] = 8; // code 8 aliases custom glyph 0
    const alias = lcdKey(view, false);
    v.controller.cgram[0] ^= 1;
    expect(lcdKey(view, false)).not.toEqual(alias);
  });

  it('timing warnings persist across wiring edits but disappear with the affected LCD', () => {
    const b = runHello(lcdCircuit(), 'lcd_short_e');
    const code = 'lcd-enable-high:LCD';
    b.replaceParts(lcdCircuit().filter((p) => p.id !== 'led1'));
    expect(b.warnings.has(code)).toBe(true);
    b.replaceParts(lcdCircuit().filter((p) => p.id !== 'LCD'));
    expect(b.warnings.has(code) || b.warningParams.has(code)).toBe(false);
    b.replaceParts(lcdCircuit());
    expect(b.lcds.get('LCD')!.violations.size).toBe(0);
  });

  it('D7 not connected: the floating line is pulled up inside the display, BF reads 1, the program hangs', () => {
    const b = runHello(lcdCircuit().filter((p) => p.id !== 'l_d7'));
    expect(done(b)).toBe(false);
  });
});

describe('4-bit nibble sequencing (unverified detail, see NibbleMode in src/lcd/hd44780.ts)', () => {
  // Under 'hold-while-busy' even this correct driver slips (BF clearing between the two pulses of a read).
  // Correct drivers work on real displays, so real controllers are almost certainly not 'hold-while-busy'.
  it('a datasheet-correct driver works under both remaining candidate behaviours', () => {
    for (const mode of ['rw-change-resets', 'always-toggle'] as const) {
      const b = new BoardSim(lcdCircuit(), fw('lcd_hello'));
      b.run(MS);
      b.lcds.get('LCD')!.nibbleMode = mode;
      b.run(400 * MS);
      expect(b.lcdView('LCD')!.text[1], mode).toBe('0123456789ABCDEF');
    }
  });

  it('tools/lcd-nibble-probe reports which behaviour the controller has', () => {
    const expected = { 'rw-change-resets': 'RW-RESET', 'hold-while-busy': 'HOLD-BUSY', 'always-toggle': 'TOGGLE' };
    const probe = loadFirmware(new Uint8Array(readFileSync(fwPath('lcd_probe.hex')))).flash;
    expect(probe).toEqual(fw('lcd_probe'));
    for (const [mode, verdict] of Object.entries(expected)) {
      const b = new BoardSim(lcdCircuit(), probe);
      b.run(MS);
      // The probe's LCD is created when the display is powered; set the mode on every new controller.
      const set = () => b.lcds.forEach((l) => (l.nibbleMode = mode as keyof typeof expected));
      for (let t = 0; t < 600; t++) {
        set();
        b.run(MS);
      }
      expect(b.lcdView('LCD')!.text[0], mode).toMatch(new RegExp(`^MODE ${verdict}\\b`));
    }
  });
});
