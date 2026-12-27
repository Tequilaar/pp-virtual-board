import { readFileSync } from 'node:fs';
import { clockConfig, type CPU } from 'avr8js';
import { describe, expect, it } from 'vitest';
import { portB, portC, portD, timer1, timer3 } from '../src/chip/atmega1284p';
import { loadFirmware } from '../src/chip/firmware';
import type { Part } from '../src/circuit/parts';
import { BoardSim } from '../src/sim/board-sim';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { basicSetup, pulseFilter } from './fixtures';
import { fwPath } from './helpers';

const spin = Uint8Array.of(255, 207);
const wire = (id: string, a: string, b: string): Part => ({ kind: 'wire', id, a, b });
const fw = (file: string) => loadFirmware(readFileSync(fwPath(file))).flash;
const setup = (parts: Part[], code: Uint8Array = spin) =>
  new BoardSim(importWiring(exportWiring(parts)).parts, code, { startupCycles: 0 });
const fast = () => pulseFilter().map(p => p.kind === 'capacitor' && p.id === 'CA' ? { ...p, farads: 10e-9 } : p);
const coupled = (farads = 10e-9, reversed = false) => fast().map((p): Part => {
  if (p.kind === 'capacitor' && p.id === 'CA') return { ...p, farads };
  if (p.kind !== 'wire' || p.id !== 'toICP3') return p;
  return { kind: 'capacitor', id: 'coupler', a: reversed ? p.b : p.a, b: reversed ? p.a : p.b, farads: 10e-9 };
});

function write(cpu: CPU, addr: number, value: number) {
  cpu.writeData(addr + 1, value >> 8);
  cpu.writeData(addr, value & 255);
}

function pwm(cpu: CPU, period: number, width: number, other = 0) {
  cpu.writeData(portD.DDR, other ? 48 : 32);
  cpu.writeData(timer1.TCCRA, other ? 0xb2 : 0x82);
  cpu.writeData(timer1.TCCRB, 0x18);
  write(cpu, timer1.ICR, period - 1);
  write(cpu, timer1.OCRA, width - 1);
  if (other) write(cpu, timer1.OCRB, other - 1);
  cpu.writeData(timer1.TCCRB, 0x19);
}

describe('analog inputs on the peripheral timeline', () => {
  // Thevenin equivalent with the 0.2 Ω source and 10 kΩ standing load.
  const source = 5 / 1.00002;
  const up = (260 + 0.2 / 1.00002) * 10e-9 * 20e6;
  const down = 260 * 10e-9 * 20e6;

  it.each([10e-9, 100e-9, 1e-6])('times the referenced plate of an AC-coupled pin, C=%s', farads => {
    for (const reversed of [true, false]) for (const divisor of [1, 8, 256]) {
      const b = setup(coupled(farads, reversed));
      const { cpu } = b.mcu!;
      cpu.writeData(clockConfig.CLKPR, 128);
      cpu.writeData(clockConfig.CLKPR, Math.log2(divisor));
      cpu.writeData(timer3.TCCRB, 0x41);
      cpu.writeData(portD.DDR, 32);
      cpu.writeData(portD.PORT, 32);
      const ticks = -up * farads / 10e-9 * Math.log(1 - 2.6 / source);
      b.run(Math.ceil(ticks) + 2 * divisor);
      expect(cpu.data[portB.PIN] & 32).toBe(32);
      expect(cpu.dataView.getUint16(timer3.ICR, true)).toBe(Math.ceil(ticks / divisor));
      expect(b.netVoltage('1I21')).toBeCloseTo(b.netVoltage('3C8')!, 5);
    }
  });

  it('uses the held voltage on a precharged plate in a chain of coupling capacitors', () => {
    const parts = coupled().map(p => p.id === 'coupler' ? { ...p, b: '4A3' } : p);
    const b = setup([...parts, { kind: 'capacitor', id: 'last', a: '4B3', b: '1I21', farads: 100e-9 }]);
    b.circuit.capV.set('coupler', -0.5);
    b.circuit.capV.set('last', -0.25);
    const { cpu } = b.mcu!;
    cpu.writeData(timer3.TCCRB, 0x41);
    cpu.writeData(portD.DDR, 32);
    cpu.writeData(portD.PORT, 32);
    b.run(90);
    expect(b.netVoltage('1I21')! - b.netVoltage('3C8')!).toBeCloseTo(0.75, 4);
    expect(cpu.dataView.getUint16(timer3.ICR, true)).toBe(Math.ceil(-up * Math.log(1 - 1.85 / source)));
  });

  it.each([0, 20, 50, 70, 100, 150])('keeps an AC-coupled 100 kHz input independent of OC1B width %i', other => {
    const b = setup(coupled(), new Uint8Array(3000));
    const { cpu } = b.mcu!;
    pwm(cpu, 200, 50, other);
    b.run(2200);
    let high = 0;
    for (let i = 0; i < 200; i++) {
      b.run(1);
      if (cpu.data[portB.PIN] & 32) high++;
    }
    expect(high).toBe(32);
  });

  it.each([0, 20, 50, 70, 100, 150])('matches every Schmitt sample at 100 kHz with OC1B width %i', other => {
    const b = setup(fast(), new Uint8Array(3000)); // NOP
    const { cpu } = b.mcu!;
    pwm(cpu, 200, 50, other);
    let v = 0, high = false, ticks = 0;
    for (let i = 0; i < 2400; i++) {
      v = i >= 200 && i % 200 < 50 ? source + (v - source) * Math.exp(-1 / up) : v * Math.exp(-1 / down);
      if (v >= 2.6) high = true;
      if (v <= 2.2) high = false;
      b.run(1);
      const pin = !!(cpu.data[portB.PIN] & 32);
      if (pin !== high) throw new Error('PINB disagrees at clock ' + b.cycles);
      if (i >= 2200 && pin) ticks++;
    }
    expect(ticks).toBe(32);
    expect(b.netVoltage('1I21')).toBeCloseTo(v, 6);
  });

  for (const link of ['direct', 'coupled']) for (const ext of ['elf', 'hex']) it.each([0, 240])(
    (link === 'direct' ? '' : 'AC coupled ') + 'reads 40 kHz from ' + ext + ' in the ISR with OC1B width %i', other => {
    const parts = [...(link === 'direct' ? fast() : coupled()), wire('clk', '1A16', 'R0+16'), wire('timer', '1A19', 'R0+19')];
    const peak = source * (1 - Math.exp(-100 / up));
    const rise = Math.ceil(-up * Math.log(1 - 2.6 / source));
    const high = 100 + Math.ceil(down * Math.log(peak / 2.2)) - rise;
    expect(high).toBe(96);
    for (const chunk of [1, 37, 500, 13000]) {
      const b = setup(parts, fw('pwm_capture.' + ext));
      const { cpu } = b.mcu!;
      b.run(500);
      pwm(cpu, 500, 100, other);
      while (b.cycles < 11000) b.run(Math.min(11000 - b.cycles, chunk));
      const data = cpu.data;
      expect([data[0x4a] + 256 * data[0x4b], data[portB.PORT] + 256 * data[portC.PORT], data[0x3e]])
        .toEqual([high, 500, 19]);
    }
  });

  it.each([1, 2, 8, 32, 256])('latches inside a JMP on the first sampling clock with CLKPR /%i', divisor => {
    const b = setup(fast(), Uint8Array.of(12, 148, 0, 0));
    const { cpu } = b.mcu!;
    cpu.writeData(clockConfig.CLKPR, 128);
    cpu.writeData(clockConfig.CLKPR, Math.log2(divisor));
    cpu.writeData(timer3.TCCRB, 0x41);
    cpu.writeData(portD.DDR, 32);
    cpu.writeData(portD.PORT, 32);
    b.run(1500);
    expect(cpu.data[timer3.TIFR] & 32).toBe(32);
    expect(cpu.dataView.getUint16(timer3.ICR, true)).toBe(Math.ceil(-up * Math.log(1 - 2.6 / source) / divisor));
  });

  it('finds the first threshold on a two-mode RC ladder inside a single transient step', () => {
    const parts: Part[] = [...fast().filter(p => p.id !== 'toICP3'),
      { kind: 'resistor', id: 'R2', a: '3C8', b: '3A9', ohms: 260 + 0.2 / 1.00002 },
      { kind: 'capacitor', id: 'C2', a: '3B9', b: 'R1-52', farads: 10e-9 }, wire('sense', '3C9', '1I21')];
    const b = setup(parts);
    const { cpu } = b.mcu!;
    cpu.writeData(timer3.TCCRB, 0x41);
    cpu.writeData(portD.DDR, 32);
    cpu.writeData(portD.PORT, 32);
    const slow = (3 - Math.sqrt(5)) / 2, fastRate = 3 - slow;
    const volts = (n: number) => source * (1 - (fastRate * Math.exp(-slow * n / up) -
      slow * Math.exp(-fastRate * n / up)) / (fastRate - slow));
    let crossing = 1;
    while (crossing < 200 && volts(crossing) < 2.6) crossing++;
    b.run(190);
    expect(b.netVoltage('1I21')).toBeCloseTo(volts(190), 3);
    expect(cpu.dataView.getUint16(timer3.ICR, true)).toBe(crossing);
  });
});

describe('simultaneous timer outputs', () => {
  it.each(['rc_pwm', 'pwm_edges'])('never burns the LED between rising outputs in %s', file => {
    const parts: Part[] = [...basicSetup(), { kind: 'led', id: 'probe', anode: '1J34', cathode: '1J33', color: 'red' }];
    const b = setup(parts, fw(file + '.elf'));
    b.run(file === 'rc_pwm' ? 2200 : 405000);
    expect(b.circuit.burntLeds.has('probe')).toBe(false);
    expect(b.warnings.has('burnt:probe')).toBe(false);
    const reversed = setup([...basicSetup(), { kind: 'led', id: 'probe', anode: '1J33', cathode: '1J34', color: 'red' }], fw(file + '.elf'));
    reversed.run(file === 'rc_pwm' ? 2200 : 405000);
    expect(reversed.circuit.burntLeds.has('probe')).toBe(true);
  });

  it.each([400, 1000, 1600])('generates no ICP edge between complementary outputs at width %i', width => {
    const b = setup([...basicSetup(),
      { kind: 'resistor', id: 'a', a: '1J34', b: '3A8', ohms: 330 },
      { kind: 'resistor', id: 'b', a: '1J33', b: '3B8', ohms: 330 },
      { kind: 'resistor', id: 'g', a: 'R1-53', b: '3D8', ohms: 220 }, wire('input', '3C8', '1I21')]);
    const { cpu } = b.mcu!;
    cpu.writeData(timer3.TCCRB, 0x41);
    pwm(cpu, 2000, width, width);
    b.run(100000);
    expect(b.netVoltage('1I21')).toBeCloseTo(1.35746, 4);
    expect(cpu.data[timer3.TIFR] & 32).toBe(0);
  });

  const both = (emit: number) => {
    const b = setup([...basicSetup(), wire('inputs', '1I35', '1I21'), wire('source', emit === 1 ? '1J34' : '1J22', '1H21')]);
    const { cpu } = b.mcu!;
    cpu.writeData(emit === 1 ? portD.DDR : portB.DDR, emit === 1 ? 32 : 64);
    return { b, cpu };
  };
  for (const emit of [1, 3]) {
    it.each([3, 4, 5, 6])('filters both channels before OC' + emit + 'A falls at width %i', width => {
      const { b, cpu } = both(emit);
      for (const cfg of [timer3, timer1]) {
        write(cpu, cfg.OCRA, width - 1);
        cpu.writeData(cfg.TCCRA, (cfg === timer1 ? 1 : 3) === emit ? 129 : 1);
        cpu.writeData(cfg.TCCRB, 0xc9);
      }
      b.run(10);
      for (let i = 0; i < 80; i++) {
        b.run(256);
        for (const cfg of [timer1, timer3]) {
          expect(cpu.readData(cfg.TIFR) & 32).toBe(width === 3 ? 0 : 32);
          if (width >= 4) expect(cpu.dataView.getUint16(cfg.ICR, true)).toBe(4);
          cpu.writeData(cfg.TIFR, 32);
        }
      }
    });

    it.each([[1, 508], [2, 1020], [3, 2044], [9, 8], [11, 8]])(
      'commits both TCNT values before loopback from OC' + emit + 'A in mode %i', (mode, edge) => {
        for (const div of [1, 8, 64]) for (const reverse of [false, true]) {
          const { b, cpu } = both(emit);
          const timers = [timer1, timer3];
          if (reverse) timers.reverse();
          for (const t of timers) {
            write(cpu, t.OCRA, mode >= 9 ? 7 : 3);
            cpu.writeData(t.TCCRA, ((t === timer1 ? 1 : 3) === emit ? (mode >= 9 ? 64 : 128) : 0) | (mode & 3));
            cpu.writeData(t.TCCRB, ((mode & 12) << 1) | 0x40 | [0, 1, 8, 64].indexOf(div));
            if (div > 1) b.run(2);
          }
          b.run(div * edge - b.cycles);
          for (const t of timers) {
            expect(cpu.data[t.TIFR] & 32).toBe(32);
            expect(cpu.dataView.getUint16(t.ICR, true)).toBe(cpu.readData(t.TCNT) | (cpu.readData(t.TCNT + 1) << 8));
          }
        }
      });
  }
});
