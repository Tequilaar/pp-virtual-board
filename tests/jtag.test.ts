import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadFirmware } from '../src/chip/firmware';
import { Mcu1284P } from '../src/chip/mcu';
import { validateParts } from '../src/circuit/validate';
import { BoardSim, cyclesFromMs as ms } from '../src/sim/board-sim';
import { buttonCircuit } from './fixtures';
import { fwPath } from './helpers';

const MCUCR = 0x55;
const JTD = 0x80;

describe('JTD timed writes', () => {
  it.each([1, 4, 5])('requires two writes in each direction, %i clocks apart', (gap) => {
    const m = new Mcu1284P(new Uint8Array());
    const { cpu } = m;
    for (const target of [JTD, 0]) {
      const old = target ^ JTD;
      cpu.writeData(MCUCR, target | 0x10);
      expect(cpu.readData(MCUCR)).toBe(old | 0x10); // Other MCUCR bits still change immediately.
      m.run(gap);
      cpu.writeData(MCUCR, target);
      if (gap > 4) {
        expect(cpu.readData(MCUCR)).toBe(old);
        m.run(1);
        cpu.writeData(MCUCR, target);
      }
      expect(cpu.readData(MCUCR)).toBe(target);
    }
  });

  it('cancels a pending change on a write of the opposite value', () => {
    const m = new Mcu1284P(new Uint8Array());
    for (const value of [JTD, 0, JTD]) {
      m.cpu.writeData(MCUCR, value);
      m.run(1);
    }
    expect(m.cpu.readData(MCUCR)).toBe(0);
  });

  it('recomputes PC2–PC5 on both ownership changes with no further port or wiring edits', () => {
    const pins = ['1A32', '1A31', '1A30', '1A29'];
    const parts = [...buttonCircuit(false), ...pins.map((a, i) => ({
      kind: 'resistor' as const, id: 'pull' + i, a, b: 'R0-' + (30 + i), ohms: 10_000,
    }))];
    expect(validateParts(parts)).toEqual([]);
    const { flash } = loadFirmware(readFileSync(fwPath('jtag_switch.elf')));
    const sim = new BoardSim(parts, flash, { bounce: false, startupCycles: 0 });
    const cpu = sim.mcu!.cpu;
    sim.run(ms(1));
    expect(cpu.readData(MCUCR) & JTD).toBe(JTD);
    for (const hole of pins) expect(sim.netVoltage(hole)).toBeCloseTo(4.98, 2);
    sim.setButton('S1', true);
    sim.run(ms(1));
    expect(cpu.readData(MCUCR) & JTD).toBe(0);
    for (const hole of pins) expect(sim.netVoltage(hole)).toBe(0);
    expect(cpu.readData(0x27) & cpu.readData(0x28)).toBe(0x3c); // DDRC and PORTC latches survive.
    sim.setSwitch(false);
    sim.setSwitch(true);
    expect(sim.mcu!.cpu).not.toBe(cpu);
    expect(sim.mcu!.cpu.readData(MCUCR) & JTD).toBe(0);
  });
});
