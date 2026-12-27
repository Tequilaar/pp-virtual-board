import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clockConfig } from 'avr8js';
import { portA, portD, timer1, timer3 } from '../src/chip/atmega1284p';
import { loadFirmware } from '../src/chip/firmware';
import type { Part } from '../src/circuit/parts';
import { BoardSim, cyclesFromUs as us } from '../src/sim/board-sim';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { pulseFilter, pwmFilters, without } from './fixtures';
import { fwPath } from './helpers';

const fw = (name: string) => loadFirmware(readFileSync(fwPath(name + '.elf'))).flash;
const options = { startupCycles: 0, bounce: false };
const cap = (id: string, a: string, b: string, farads = 1e-6): Part => ({ kind: 'capacitor', id, a, b, farads });
const power: Part = { kind: 'power', id: 'P', railPair: 0 };
const ra: Part = { kind: 'resistor', id: 'R', a: 'R0+6', b: '2C4', ohms: 1000 };
const roundTrip = (parts: Part[]) => importWiring(exportWiring(parts)).parts;

describe('capacitor networks with no unique DC voltage', () => {
  it.each([1e-6, 100e-9])('charges series capacitors through a floating midpoint (%s F)', c2 => {
    const b = new BoardSim(roundTrip([power, ra, cap('a', '2A4', '2A6'), cap('b', '2B6', 'R0-6', c2)]));
    const ceq = 1 / (1e6 + 1 / c2);
    for (const t of [50, 500, 1000, 10000]) {
      b.run(us(t) - b.cycles);
      const total = 5 * (1 - Math.exp(-t * 1e-6 / (1000.2 * ceq)));
      expect(b.netVoltage('2A4')).toBeCloseTo(total, 2);
      expect(b.netVoltage('2A6')).toBeCloseTo(total * ceq / c2, 2);
    }
    expect(b.settling).toBe(false);
    b.replaceParts([...b.circuit.parts, cap('idle', 'R0-51', 'R0-52')]);
    expect(b.netVoltage('2A6')).toBeCloseTo(5 * ceq / c2, 2);
  });

  it('shares stored charge after disconnection and preserves an isolated charge', () => {
    const pair = [power, cap('a', '2B4', 'R0-11'), cap('b', '2B6', 'R0-12')];
    const b = new BoardSim(roundTrip([...pair, { kind: 'wire', id: 'feed', a: 'R0+6', b: '2A4' }]));
    b.run(us(100));
    b.replaceParts(pair);
    b.run(us(2000));
    expect(b.circuit.capV.get('a')).toBeCloseTo(5, 3);
    b.replaceParts(roundTrip([...pair, { ...ra, a: '2C6' }]));
    b.run(us(500));
    expect(b.netVoltage('2A4')).toBeCloseTo(2.5 * (1 + Math.exp(-1)), 2);
    expect(b.netVoltage('2A6')).toBeCloseTo(2.5 * (1 - Math.exp(-1)), 2);
    b.run(us(10000));
    expect(b.netVoltage('2A4')).toBeCloseTo(2.5, 2);
    expect(b.netVoltage('2A6')).toBeCloseTo(2.5, 2);
    expect(b.settling).toBe(false);
  });

  it('starts conducting through a series LED without an artificial DC bleed', () => {
    const parts: Part[] = [power, { ...ra, ohms: 330 }, cap('C', '2B6', 'R0-11'),
      { kind: 'led', id: 'red', anode: '2A4', cathode: '2A6', color: 'red' }];
    const b = new BoardSim(roundTrip(parts));
    expect(b.ledCurrent('red')).toBeCloseTo(3.1 / 345.2, 5);
    b.run(us(1000));
    expect(b.netVoltage('2A6')).toBeCloseTo(3.1 * (1 - Math.exp(-1000 / 345.2)), 2);
    b.run(us(9000));
    expect(b.settling).toBe(false);
    expect(b.netVoltage('2A6')).toBeCloseTo(3.1, 2);
    const surge = new BoardSim(roundTrip(without(parts, 'R').map(p => p.kind === 'led' ? { ...p, anode: 'R0+6' } : p)));
    expect(surge.circuit.burntLeds.has('red')).toBe(true);
  });

  it.each([100e-9, 1e-6])('detects an LED turning on after the first step into a floating %s F capacitor', c2 => {
    const b = new BoardSim(roundTrip([power, { ...ra, ohms: 220 },
      cap('a', '2B4', 'R0-11', 100e-9), cap('b', '2B6', 'R0-12', c2),
      { kind: 'led', id: 'red', anode: '2A4', cathode: '2A6', color: 'red' }]));
    // At 10 µs the LED is still off, as it will be at DC. Once its forward
    // threshold is reached, the second capacitor charges through another 15 Ω.
    const r = 220.2, c1 = 100e-9, vf = 1.9, on = -r * c1 * Math.log(1 - vf / 5);
    b.run(us(10));
    expect(b.netVoltage('2A4')).toBeCloseTo(5 * (1 - Math.exp(-10e-6 / (r * c1))), 3);
    expect(b.netVoltage('2A6')).toBeCloseTo(0, 7);
    // Two decay rates of the conducting circuit. Subtract Vf from node A
    // so the initial voltage of both nodes is zero at the switching instant.
    const sum = (1 / r + 1 / 15) / c1 + 1 / (15 * c2);
    const diff = Math.sqrt(sum * sum - 4 / (r * 15 * c1 * c2));
    const fast = (sum + diff) / 2, slow = (sum - diff) / 2;
    for (const t of [11, 29, 53, 113]) {
      b.run(us(t) - b.cycles);
      const dt = t * 1e-6 - on;
      const voltage = (slope: number) => (5 - vf) * (1 - ((fast - slope) * Math.exp(-slow * dt)
        + (slope - slow) * Math.exp(-fast * dt)) / diff);
      expect(b.netVoltage('2A4')).toBeCloseTo(vf + voltage(1 / (r * c1)), 3);
      expect(b.netVoltage('2A6')).toBeCloseTo(voltage(0), 3);
    }
  });

  it('conserves charge immediately when a wire joins unequal plates, even if detached without a tick', () => {
    const pair = [power, cap('a', '2B4', 'R0-11'), cap('b', '2B6', 'R0-12', 100e-9)];
    const b = new BoardSim(roundTrip([...pair, { kind: 'wire', id: 'feed', a: 'R0+6', b: '2A4' }]));
    b.run(us(100));
    b.replaceParts(roundTrip([...pair, { kind: 'wire', id: 'join', a: '2A4', b: '2A6' }]));
    expect(b.netVoltage('2A4')).toBeCloseTo(5 / 1.1, 7);
    b.replaceParts(pair);
    for (const id of ['a', 'b']) expect(b.circuit.capV.get(id)).toBeCloseTo(5 / 1.1, 7);
    b.replaceParts(roundTrip([...pair, { kind: 'wire', id: 'short', a: '2A4', b: 'R0-14' }]));
    expect(b.circuit.capV.get('a')).toBe(0);
    expect(b.circuit.capV.get('b')).toBeCloseTo(5 / 1.1, 7);
  });

  it('matches both exponential modes of an RC ladder without meter-dependent integration', () => {
    // Include the supply's 0.2 Ω in R1. For R1 = R2 and C1 = C2 the
    // dimensionless decay matrix is [[2, -1], [-1, 1]].
    const b = new BoardSim(roundTrip([power, ra, cap('a', '2B4', 'R0-11'), cap('b', '2B6', 'R0-12'),
      { kind: 'resistor', id: 'link', a: '2A4', b: '2A6', ohms: 1000.2 }]));
    const slow = (3 - Math.sqrt(5)) / 2, fast = 3 - slow;
    for (const t of [3, 37, 100, 521, 1447, 5027]) {
      b.run(us(t) - b.cycles);
      const state = new Map(b.circuit.capV);
      const exact = (slope: number) => 5 * (1 - ((fast - slope) * Math.exp(-slow * t / 1000.2) +
        (slope - slow) * Math.exp(-fast * t / 1000.2)) / (fast - slow));
      expect(b.netVoltage('2A4')).toBeCloseTo(exact(1), 4);
      expect(b.netVoltage('2A6')).toBeCloseTo(exact(0), 4);
      expect(b.circuit.capV).toEqual(state);
    }
  });
});

describe('independent circuits on one breadboard', () => {
  const extras: Part[] = [
    { kind: 'l293d', id: 'H', block: 4, col: 20 },
    { kind: 'photogate', id: 'G', gnd: '4A11', vcc: '4A12', signal: '4A13', motor: 'absent', slots: 8 },
    cap('unused', 'R1-53', 'R1-54', 100e-9),
  ];
  it.each(extras)('retains the waveform and 50 captures while adding and removing $id', extra => {
    const parts = pulseFilter();
    const b = new BoardSim(parts, fw('pulse_detect'), options);
    const mcu = b.mcu!;
    let peak = 0;
    mcu.ports.D.addListener((v, old) => {
      if ((old & 32) && !(v & 32)) peak = b.netVoltage('3B8')!;
    });
    for (const board of [parts, [...parts, extra], parts]) {
      b.replaceParts(roundTrip(board));
      b.run(us(1000));
      const start = mcu.cpu.data[portA.PORT];
      b.run(us(5000));
      expect(b.mcu).toBe(mcu);
      expect(peak).toBeCloseTo(2.7417, 2);
      expect((mcu.cpu.data[portA.PORT] - start) & 255).toBe(50);
      expect(b.ledCurrent('led1')).toBeGreaterThan(0.007);
    }
  });

  // The peak is about 60 µV below the rising threshold. A change of integrator alone
  // can manufacture a capture, even when the extra circuit shares only ideal ground.
  const detached: { name: string; parts: Part[]; charged?: boolean }[] = [
    { name: 'two loose capacitors', parts: [cap('u', '4A3', '4A4'), cap('v', '4B4', '4B5')] },
    { name: 'a dangling diode', parts: [cap('u', '4A3', '4A4'),
      { kind: 'led', id: 'd', anode: '4B4', cathode: '4B5', color: 'red' }] },
    { name: 'an independent discharge to ground', charged: true, parts: [cap('u', '4A3', 'R1-48'),
      { kind: 'resistor', id: 'r', a: '4B3', b: 'R1-49', ohms: 1000 }] },
    { name: 'a floating LED discharge', charged: true, parts: [cap('u', '4A3', '4A4', 100e-6),
      { kind: 'resistor', id: 'r', a: '4B3', b: '4B5', ohms: 220 },
      { kind: 'led', id: 'd', anode: '4C5', cathode: '4B4', color: 'red' }] },
  ];
  it.each(detached)('keeps near-threshold PWM independent of $name', ({ parts, charged }) => {
    const trace = (extra: Part[]) => {
      const board = roundTrip([...pulseFilter(), ...extra]);
      const b = new BoardSim(board, new Uint8Array([0xff, 0xcf]), options);
      if (charged && extra.length) {
        b.circuit.capV.set('u', 5);
        b.replaceParts(board);
      }
      const { cpu, ports } = b.mcu!;
      cpu.writeData(timer3.TCCRB, 0x41);
      cpu.writeData(portD.DDR, 32);
      cpu.writeData(timer1.TCCRA, 0x82);
      cpu.writeData(timer1.TCCRB, 0x18);
      const top = 688 - 1;
      cpu.writeData(timer1.ICR + 1, top >>> 8);
      cpu.writeData(timer1.ICR, top & 255);
      cpu.writeData(timer1.OCRA + 1, 0);
      cpu.writeData(timer1.OCRA, 249);
      cpu.writeData(timer1.TCCRB, 0x19);
      let peak = 0;
      ports.D.addListener((v, old) => {
        if ((old & 32) && !(v & 32)) peak = b.netVoltage('3B8')!;
      });
      b.run(688 * 32);
      if (charged && extra.length) {
        const remaining = b.circuit.capV.get('u')!;
        expect(remaining).toBeGreaterThan(0);
        expect(remaining).toBeLessThan(4.99);
      }
      return { peak, captured: !!(cpu.data[timer3.TIFR] & 32) };
    };
    const bare = trace([]);
    expect(bare.peak).toBeCloseTo(2.599939, 5);
    expect(bare.captured).toBe(false);
    const withExtra = trace(parts);
    expect(withExtra.peak).toBeCloseTo(bare.peak, 9);
    expect(withExtra.captured).toBe(bare.captured);
  });

  it('keeps the quiet tail of a linear discharge independent of a floating network', () => {
    const remaining = [[], detached[0].parts].map(parts => {
      const wiring = roundTrip([power, cap('plate', '2A4', 'R0-11'),
        { kind: 'resistor', id: 'bleed', a: '2B4', b: 'R0-12', ohms: 1000 }, ...parts]);
      const b = new BoardSim(wiring);
      b.circuit.capV.set('plate', 5);
      b.replaceParts(wiring);
      b.run(us(10_000));
      expect(b.settling).toBe(false);
      const voltage = b.netVoltage('2A4')!;
      b.replaceParts(without(wiring, 'bleed'));
      expect(b.circuit.capV.get('plate')).toBeCloseTo(voltage, 9);
      return voltage;
    });
    expect(remaining[0]).toBeCloseTo(5 * Math.exp(-10), 9);
    expect(remaining[1]).toBeCloseTo(remaining[0], 9);
  });

  it('keeps sampling until the last fraction of a millivolt crosses the capture threshold', () => {
    // The final voltage is about 2.60045 V. The input is still low when
    // the capacitor first comes within 2 mV of its final voltage.
    const b = new BoardSim(roundTrip([...pulseFilter(), { kind: 'resistor', id: 'top',
      a: 'R1+41', b: '3D8', ohms: 922.5 }, { kind: 'resistor', id: 'bottom',
      a: 'R1-42', b: '3E8', ohms: 1000 }]), new Uint8Array([0xff, 0xcf]), options);
    const cpu = b.mcu!.cpu;
    cpu.writeData(timer3.TCCRB, 0x41);
    b.run(us(365));
    expect(b.netVoltage('3B8')!).toBeGreaterThan(2.599);
    expect(b.netVoltage('3B8')!).toBeLessThan(2.6);
    expect(cpu.data[timer3.TIFR] & 32).toBe(0);
    b.run(us(150));
    expect(b.netVoltage('3B8')!).toBeGreaterThan(2.6);
    expect(cpu.data[timer3.TIFR] & 32).toBe(32);
  });

  it('still crosses the threshold with a supply bypass capacitor and a second driven RC', () => {
    const b = new BoardSim(roundTrip([...pulseFilter(), cap('bypass', '1H25', '1H26', 100e-9),
      { kind: 'resistor', id: 'RB', a: '1H34', b: '3A9', ohms: 4700 },
      cap('CB', '3B9', 'R1-47')]), fw('pulse_detect'), options);
    b.run(us(1500));
    const start = b.mcu!.cpu.data[portA.PORT];
    b.run(us(5000));
    expect(b.mcu!.cpu.data[portA.PORT] - start).toBe(50);
    expect(b.netVoltage('3A9')).toBeGreaterThan(0.5);
  });

  it('continues diagnosing independent high impedance and mid-band pins during PWM', () => {
    const parts: Part[] = [...pwmFilters(), { kind: 'button', id: 'S', a: '1J32', b: 'R1-32' },
      { kind: 'resistor', id: 'U', a: 'R1+41', b: '1H31', ohms: 1000 },
      { kind: 'resistor', id: 'D', a: '1I31', b: 'R1-42', ohms: 1000 }];
    const b = new BoardSim(roundTrip(parts), fw('rc_pwm'), options);
    b.run(us(3000));
    expect(b.settling).toBe(true);
    expect(b.warnings.has('floating:PD3')).toBe(true);
    expect(b.warnings.has('undefined:PD2')).toBe(true);
    b.replaceParts(without(parts, 'S', 'U'));
    expect(b.warnings.has('floating:PD3')).toBe(false);
    expect(b.warnings.has('undefined:PD2')).toBe(false);
  });

  it('warns on a sustained filtered mid-band level but ignores brief pulse crossings', () => {
    const b = new BoardSim(roundTrip([...pulseFilter(true),
      { kind: 'wire', id: 'sense', a: '3C8', b: '1I21' }]), fw('pulse_odd'), options);
    b.run(us(9000));
    expect(b.warnings.has('undefined:PB5')).toBe(true);
    // The DC target is outside the band. Only the accumulated time in
    // the band can keep the warning live across these unrelated edits.
    const original = b.circuit.parts;
    b.replaceParts([{ kind: 'resistor', id: 'spare', a: '4A3', b: '4A4', ohms: 220 }, ...original]);
    expect(b.warnings.has('undefined:PB5')).toBe(true);
    b.replaceParts(original);
    expect(b.warnings.has('undefined:PB5')).toBe(true);
    b.replaceParts(without(b.circuit.parts, 'sense'));
    expect(b.warnings.has('undefined:PB5')).toBe(false);
    const pulse = new BoardSim(pulseFilter(), fw('pulse_detect'), options);
    for (let i = 0; i < 50; i++) {
      pulse.run(us(103));
      expect(pulse.warnings.has('undefined:PB5')).toBe(false);
    }
  });
});

describe('hardware edge times', () => {
  it.each([[0xff, 0xcf], [0, 0, 0xff, 0xcf], [0x0c, 0x94, 0, 0]])(
    'keeps OC1A high for exactly three clocks with idle code starting %i', (...bytes) => {
      const b = new BoardSim(pulseFilter(true), new Uint8Array(bytes), options);
      const { cpu, ports } = b.mcu!;
      cpu.writeData(portD.DDR, 32);
      cpu.writeData(clockConfig.CLKPR, 128);
      cpu.writeData(clockConfig.CLKPR, 5);
      cpu.writeData(timer1.TCCRA, 0x82);
      cpu.writeData(timer1.TCCRB, 0x18);
      cpu.writeData(timer1.ICR, 7);
      cpu.writeData(timer1.OCRA, 2);
      cpu.writeData(timer1.TCCRB, 0x19);
      let rise = 0;
      const widths: number[] = [];
      ports.D.addListener((v, old) => {
        if (v & 32) rise = b.cycles;
        else if (old & 32) widths.push(b.cycles - rise);
      });
      b.run(us(9000));
      expect(widths.length).toBeGreaterThan(600);
      expect([...new Set(widths)]).toEqual([96]);
      expect(b.netVoltage('3B8')).toBeCloseTo(1.875, 1);
    });

  it('gets the same slow-filter reading from compiled PWM firmware', () => {
    const b = new BoardSim(pulseFilter(true), fw('pulse_odd'), options);
    b.run(us(9000));
    expect(b.netVoltage('3B8')).toBeCloseTo(1.875, 1);
  });
});
