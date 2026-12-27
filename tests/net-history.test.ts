import { describe, expect, it } from 'vitest';
import { portB, timer3 } from '../src/chip/atmega1284p';
import type { Part } from '../src/circuit/parts';
import { BoardSim, cyclesFromUs as us } from '../src/sim/board-sim';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { basicSetup, without } from './fixtures';

const opts = { startupCycles: 0, bounce: false };
const spin = Uint8Array.of(255, 207);
const wire = (id: string, a: string, b: string): Part => ({ kind: 'wire', id, a, b });
const r = (id: string, a: string, b: string, ohms: number): Part => ({ kind: 'resistor', id, a, b, ohms });
const cap = (id: string, a: string, b: string, farads = 1e-7): Part => ({ kind: 'capacitor', id, a, b, farads });
const board = (parts: Part[]) => importWiring(exportWiring(parts)).parts;
const plates = [cap('x', '4B3', 'R1-40'), cap('y', '4B4', 'R1-41')];
const extras = [[], [plates[0], r('rx', '4C3', 'R1-42', 220)],
  [...plates, r('rx', '4C3', '4C4', 220), r('ry', '4D4', 'R1-42', 330)],
  [...plates, cap('z', '4B5', 'R1-43'), r('rx', '4C3', '4C4', 220),
    r('ry', '4D4', '4C5', 330), r('rz', '4D5', 'R1-42', 4700)]];

describe('independent charge and logic histories', () => {
  it('lets a multi-mode network settle after the fast mode decays without truncating the tail', () => {
    const b = new BoardSim(board([...basicSetup(),
      r('slow', 'R1+41', '2A3', 10000), r('series', '2B3', '2A4', 10000), cap('a', '2B4', 'R1-43'),
      r('fast', 'R1+42', '2A5', 10000), cap('b', '2B5', 'R1-44', 10e-9)]));
    b.run(us(20000));
    expect(b.settling).toBe(false);
    const v = b.netVoltage('2A4')!;
    const target = 5 / 1.00002;
    expect(target - v).toBeCloseTo(target * Math.exp(-10), 6);
    b.run(us(2000));
    expect((target - b.netVoltage('2A4')!) / (target - v)).toBeCloseTo(Math.exp(-1), 4);
  });

  it.each([10e-9, 100e-9, 1e-6])('crosses 2.6 V on the same tick during independent discharges, C=%s', farads => {
    // Voltage divider fed by the loaded rail. Its endpoint is 1 mV above the rising threshold.
    const upper = 330 + 4700 + 4700 + 0.2 / 1.00002, lower = 220 + 330 + 10000;
    const target = 5 / 1.00002 * lower / (upper + lower);
    const tau = farads * upper * lower / (upper + lower) * 20e6;
    const tick = Math.ceil(-tau * Math.log(1 - 2.6 / target));
    for (const extra of extras) {
      const b = new BoardSim(board([...basicSetup(), ...plates, wire('feed', 'R1+41', '4A3')]), undefined, opts);
      b.run(4000);
      b.replaceParts(board([...basicSetup(), r('t1', 'R0+6', '2A5', 330), r('t2', '2B5', '2A6', 4700),
        r('t3', '2B6', '2C7', 4700), r('b1', 'R0-6', '2A9', 220), r('b2', '2B9', '2A8', 330),
        r('b3', '2B8', '2A7', 10000), cap('sense', '2B7', 'R1-44', farads), wire('in', '2D7', '1I21'), ...extra]));
      b.loadProgram(spin);
      const cpu = b.mcu!.cpu;
      cpu.writeData(timer3.TCCRB, 0x41);
      b.run(tick - 2);
      expect(cpu.data[timer3.TIFR] & 32).toBe(0);
      b.run(2);
      expect(cpu.data[portB.PIN] & 32).toBe(32);
      expect(cpu.data[timer3.TIFR] & 32).toBe(32);
      expect(cpu.dataView.getUint16(timer3.ICR, true)).toBe(tick & 65535);
      cpu.writeData(timer3.TIFR, 32);
      const end = Math.round(farads * 1e12);
      b.run(end - cpu.cycles);
      expect(b.netVoltage('1I21')).toBeCloseTo(target * (1 - Math.exp(-end / tau)), 7);
      expect(cpu.data[timer3.TIFR] & 32).toBe(0);
    }
  });

  it.each([false, true])('holds a referenced plate through edits and power loss, reversed=%s', reversed => {
    const c = reversed ? cap('c', 'R1-42', '2B4', 1e-6) : cap('c', '2B4', 'R1-42', 1e-6);
    const parts = [...basicSetup(), c, wire('in', '2C4', '1I21')];
    const b = new BoardSim(board([...parts, wire('feed', 'R1+43', '2A4')]), spin, opts);
    b.run(us(200));
    const cpu = b.mcu!.cpu;
    cpu.writeData(timer3.TCCRB, 1); // watch falling edges
    for (const extra of [[], [cap('other', 'R1+44', 'R1-44')], []]) {
      b.replaceParts(board([...parts, ...extra]));
      b.run(us(500));
      expect(b.netVoltage('1I21')).toBeCloseTo(4.9999, 5);
      expect(cpu.data[portB.PIN] & 32).toBe(32);
      expect(cpu.data[timer3.TIFR] & 32).toBe(0);
    }
    b.setSwitch(false);
    expect(b.mcu).toBeNull();
    expect(b.netVoltage('1I21')).toBeCloseTo(4.9999, 5);
    b.setSwitch(true);
    expect(b.mcu!.cpu.data[portB.PIN] & 32).toBe(32);
    b.replaceParts(board([...without(parts, 'c'), { ...c, [reversed ? 'a' : 'b']: '2B5' }]));
    expect(b.netVoltage('1I21')).toBeUndefined();
    expect(b.netVoltage('2B5')).toBeUndefined();
    expect(Math.abs(b.circuit.capV.get('c')!)).toBeCloseTo(4.9999, 5);
    b.replaceParts(board([...parts, r('bleed', '2D4', 'R1-45', 1000)]));
    b.run(us(1000));
    expect(b.netVoltage('1I21')).toBeCloseTo(4.9999 / Math.E, 5);
    expect(b.mcu!.cpu.data[portB.PIN] & 32).toBe(0);
  });

  it('keeps hysteresis across unrelated edits, renumbering and undo, then releases a detached pad', () => {
    const parts = [...basicSetup(), r('up', 'R0+8', '3A8', 1000), r('down', 'R0-9', '3B8', 1000),
      wire('in', '3C8', '1I21'), { kind: 'button', id: 'pull', a: 'R0+9', b: '3D8' } as const];
    const b = new BoardSim(board(parts), spin, opts);
    const cpu = b.mcu!.cpu;
    cpu.writeData(timer3.TCCRB, 1);
    b.setButton('pull', true);
    b.run(10);
    b.setButton('pull', false);
    b.run(us(2000));
    cpu.writeData(timer3.TIFR, 32);
    for (const extra of [[r('loose', '3A3', '3A4', 220)], [r('loose', '4A4', '4A5', 220)], []]) {
      b.replaceParts(board([...extra, ...parts]));
      expect(b.netVoltage('1I21')).toBeCloseTo(2.4997, 4);
      expect(cpu.data[portB.PIN] & 32).toBe(32);
      expect(cpu.data[timer3.TIFR] & 32).toBe(0);
      expect(b.warnings.has('undefined:PB5')).toBe(true);
    }
    b.replaceParts(board(without(parts, 'in')));
    expect(cpu.data[portB.PIN] & 32).toBe(0);
    expect(cpu.data[timer3.TIFR] & 32).toBe(32);
  });
});
