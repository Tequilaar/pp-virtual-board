import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { portD, timer1 } from '../src/chip/atmega1284p';
import { loadFirmware } from '../src/chip/firmware';
import type { Part } from '../src/circuit/parts';
import { BoardSim, cyclesFromMs as ms } from '../src/sim/board-sim';
import { importWiring, exportWiring } from '../src/ui/wiring-file';
import { basicSetup, pulseFilter, without } from './fixtures';
import { fwPath } from './helpers';

const board = (parts: Part[]) => importWiring(exportWiring(parts)).parts;
const fw = (ext: string) => loadFirmware(readFileSync(fwPath('rc_pwm.' + ext))).flash;
const cap = (id: string, a: string, b: string, farads: number): Part => ({ kind: 'capacitor', id, a, b, farads });
const r = (id: string, a: string, b: string, ohms: number): Part => ({ kind: 'resistor', id, a, b, ohms });
const filtered = board([...without(pulseFilter(), 'toICP3', 'CA'), cap('CA', '3B8', 'R1-51', 10e-9),
  { kind: 'led', id: 'green', color: 'green', anode: '3D8', cathode: 'R1-53' }]);

// Independent reference: integrate KCL at the one capacitor directly. Split
// at PWM edges. Units are volts, ohms, farads, seconds and amperes.
function reference(subdivisions: number) {
  const dt = 50e-9 / subdivisions;
  const current = (v: number) => Math.max(0, (v - 2.1) / 15);
  let voltage = 0, q = 0;
  for (let tick = 0; tick < 2000; tick++) {
    const high = tick % 200 < 50;
    const source = high ? 5 / 1.00002 : 0;
    const resistance = high ? 260 + 0.2 / 1.00002 : 260;
    const delta = (v: number) => ((source - v) / resistance - current(v)) * dt / 10e-9;
    for (let i = 0; i < subdivisions; i++) {
      const a = delta(voltage), b = delta(voltage + a / 2), c = delta(voltage + b / 2), d = delta(voltage + c);
      const old = voltage;
      voltage += (a + 2 * b + 2 * c + d) / 6;
      if (tick >= 1800) q += (current(old) + current(voltage)) * dt / 2;
    }
  }
  return q / 10e-6;
}

describe('LED charge between driver events', () => {
  // Piecewise exponential reference at 100 kHz. A 33 pF node fully discharges
  // between pulses. Integrate the current only while above the green LED knee.
  function narrowMean(ticks: number) {
    const c = 33e-12, r = 260 + 0.2 / 1.00002, u = 5 / 1.00002, knee = 2.1;
    const on = ticks * 50e-9 + r * c * Math.log1p(-knee / u);
    const tau = c / (1 / r + 1 / 15), steady = (u - knee) / (r + 15);
    const rise = -Math.expm1(-on / tau);
    const charge = steady * (on - tau * rise);
    const fallTau = c / (1 / 260 + 1 / 15);
    const offset = knee / (260 + 15);
    const tail = fallTau * (steady * rise - offset * Math.log1p(steady * rise / offset));
    return (charge + tail) / 10e-6;
  }

  it.each([1, 5, 50])('resolves a %i-tick pulse with 33 pF, independent of OC1B and frame boundaries', width => {
    const target = narrowMean(width);
    const parts = board([...without(filtered, 'CA'), cap('CA', '3B8', 'R1-51', 33e-12)]);
    for (const other of [0, 20, 150]) {
      const b = new BoardSim(parts, new Uint8Array(4096), { startupCycles: 0 });
      const cpu = b.mcu!.cpu;
      cpu.writeData(portD.DDR, other ? 48 : 32);
      cpu.writeData(timer1.TCCRA, other ? 0xb2 : 0x82);
      cpu.writeData(timer1.TCCRB, 0x18);
      cpu.writeData(timer1.ICR, 199);
      cpu.writeData(timer1.OCRA, width - 1);
      if (other) cpu.writeData(timer1.OCRB, other - 1);
      cpu.writeData(timer1.TCCRB, 0x19);
      b.run(400);
      b.takeLedAverage();
      for (const chunks of [[200], [1, 12, 144, 43]]) {
        let sum = 0;
        for (const n of chunks) {
          b.run(n);
          sum += n * (b.takeLedAverage().get('green') ?? 0);
        }
        expect(Math.abs(sum / 200 / target - 1)).toBeLessThan(0.01);
      }
    }
  });

  const target = reference(100);
  it('converges on a reference near 1.115 mA', () => {
    expect(reference(200)).toBeCloseTo(target, 9);
    expect(target * 1000).toBeCloseTo(1.11518, 4);
  });

  it.each([0, 20, 50, 70, 100, 150])('integrates across the diode knee with unused OC1B high for %i clocks', other => {
    const b = new BoardSim(filtered, Uint8Array.of(255, 207), { startupCycles: 0 });
    const cpu = b.mcu!.cpu;
    cpu.writeData(portD.DDR, other ? 48 : 32);
    cpu.writeData(timer1.TCCRA, other ? 0xb2 : 0x82);
    cpu.writeData(timer1.TCCRB, 0x18);
    cpu.writeData(timer1.ICR, 199);
    cpu.writeData(timer1.OCRA, 49);
    if (other) cpu.writeData(timer1.OCRB, other - 1);
    cpu.writeData(timer1.TCCRB, 0x19);
    b.run(1400);
    b.takeLedAverage();
    b.run(400);
    const mean = b.takeLedAverage().get('green')!;
    expect(Math.abs(mean / target - 1)).toBeLessThan(0.01);
  });

  it.each(['elf', 'hex'])('splitting a frame inside a transient never double counts a prefix (%s)', ext => {
    const b = new BoardSim(filtered, fw(ext));
    b.run(ms(66) + 1400);
    b.takeLedAverage();
    let integral = 0;
    for (const ticks of [12, 26, 42, 70, 180, 70]) {
      b.run(ticks);
      b.netVoltage('3D8');
      b.netVoltage('3D8');
      integral += ticks * b.takeLedAverage().get('green')!;
    }
    expect(Math.abs(integral / 400 / target - 1)).toBeLessThan(0.01);
  });

  it('integrates a conducting linear tail over a fraction of a solve interval', () => {
    const b = new BoardSim(board([{ kind: 'power', id: 'P', railPair: 0 },
      { kind: 'led', id: 'red', anode: '1A3', cathode: 'R0-11', color: 'red' },
      r('feed', 'R0+6', '1B3', 220), cap('c', '1C3', 'R0-12', 1e-6)]));
    b.run(6000);
    b.takeLedAverage();
    const start = (b.netVoltage('1A3')! - 1.9) / 15;
    const target = (5 - 1.9) / (220.2 + 15);
    const tau = 1e-6 / (1 / 15 + 1 / 220.2);
    b.run(100);
    const mean = target + (start - target) * tau * (1 - Math.exp(-5e-6 / tau)) / 5e-6;
    expect(b.takeLedAverage().get('red')).toBeCloseTo(mean, 6);
  });
});

describe('overload entirely inside a 10 microsecond interval', () => {
  const pulse = (ohms: number) => board([...basicSetup(),
    { kind: 'button', id: 'press', a: 'R0+5', b: '1A4' }, r('low', '1B4', 'R0-6', 10000),
    r('drive', '1C4', '1A7', ohms), cap('link', '1B7', '1A9', 100e-9), cap('delay', '1B9', 'R0-10', 10e-9),
    r('bias', '1C9', 'R0-11', 10000), { kind: 'led', id: 'd', color: 'red', anode: '1D9', cathode: 'R0-12' },
    { kind: 'button', id: 'aux', a: '2A4', b: '2A9' }]);
  it('catches the first 50 ns sample just above 30 mA on a coupled two-capacitor pulse', () => {
    // Independent RK4 reference (2,000 substeps per tick) gives 30.04582 mA.
    const parts = board([...without(pulse(22), 'link', 'delay'), cap('link', '1B7', '1A9', 47e-9),
      cap('delay', '1B9', 'R0-10', 3.3e-9)]);
    const b = new BoardSim(parts, undefined, { bounce: false });
    b.setButton('press', true);
    expect(b.circuit.burntLeds.has('d')).toBe(false);
    b.run(1);
    expect(b.circuit.burntLeds.has('d')).toBe(true);
  });
  it.each([0, 40, 100, 120, 180])('burns on the real pulse, regardless of PWM phase %i', phase => {
    const b = new BoardSim(pulse(47), fw('elf'), { bounce: false });
    b.run(ms(68) + phase);
    b.setButton('press', true);
    expect(b.circuit.burntLeds.has('d')).toBe(false);
    b.run(800);
    expect(b.circuit.burntLeds.has('d')).toBe(true);
    expect(b.status.fuseBlown).toBe(false);
  });
  it.each([false, true])('commits damage at the first violating tick, unrelated button=%s', extra => {
    const b = new BoardSim(pulse(47), undefined, { bounce: false });
    b.setButton('press', true);
    b.run(6);
    expect(b.circuit.burntLeds.has('d')).toBe(false);
    b.run(4);
    expect(b.circuit.burntLeds.has('d')).toBe(true);
    b.run(30);
    if (extra) b.setButton('aux', true);
    b.run(760);
    expect(b.circuit.burntLeds.has('d')).toBe(true);
    expect(b.takeLedAverage().get('d')).toBeGreaterThan(0);
  });
  it('never applies a predicted overload after an early disconnect or a smaller pulse', () => {
    for (const ohms of [47, 220]) {
      const b = new BoardSim(pulse(ohms), undefined, { bounce: false });
      b.setButton('press', true);
      b.run(3);
      b.netVoltage('1A9');
      b.takeLedAverage();
      if (ohms === 47) b.setButton('press', false);
      b.run(800);
      expect(b.circuit.burntLeds.has('d')).toBe(false);
    }
  });
});

describe('diagnostics after periodic RC solves stop', () => {
  it.each([true, false])('keeps warning about a sustained overload with a separate RC tail, sourcing=%s', sourcing => {
    const b = new BoardSim(board([...basicSetup(),
      { kind: 'wire', id: 'short', a: '1J34', b: sourcing ? 'R0-53' : 'R0+53' },
      cap('tail', '3B8', 'R1-51', 1e-6), r('feed', 'R0+56', '3A8', 10000)]),
      Uint8Array.of(255, 207), { startupCycles: 0 });
    const cpu = b.mcu!.cpu;
    cpu.writeData(portD.PORT, sourcing ? 32 : 0);
    cpu.writeData(portD.DDR, 32);
    for (const time of [16, 320, 336, 1000]) {
      b.run(ms(time) - b.cycles);
      b.takeLedAverage();
      expect(b.warnings.get('overload:PD5')).toContain('124 mA');
    }
    cpu.writeData(portD.DDR, 0);
    b.run(ms(249));
    expect(b.warnings.has('overload:PD5')).toBe(true);
    b.run(ms(1));
    expect(b.warnings.has('overload:PD5')).toBe(false);
  });

  it.each([1, 37, 20000])('trips on the rising linear LED tail without a subsequent edit, chunk=%i', chunk => {
    // 220 || 220 || (220 + 220) = 88 ohms. The 2 µF node crosses 2.35 V
    // at 5098.03658 ticks, even though its final voltage is only 2.350581 V.
    const b = new BoardSim(board([{ kind: 'power', id: 'P', railPair: 0 },
      r('r1', 'R0+6', '2A4', 220), r('r2', 'R0+7', '2B4', 220),
      r('r3', 'R0+8', '2A8', 220), r('r4', '2B8', '2C4', 220),
      { kind: 'wire', id: 'link', a: '2D4', b: '3A7' },
      cap('a', '3B7', 'R0-11', 1e-6), cap('b', '3C7', 'R0-12', 1e-6),
      { kind: 'led', id: 'red', anode: '3D7', cathode: 'R0-10', color: 'red' }]));
    const until = (end: number) => { while (b.cycles < end) b.run(Math.min(end - b.cycles, chunk)); };
    until(5098);
    expect(b.circuit.burntLeds.has('red')).toBe(false);
    until(5099);
    expect(b.circuit.burntLeds.has('red')).toBe(true);
    until(20000);
    expect(b.warnings.has('burnt:red')).toBe(true);
  });
});
