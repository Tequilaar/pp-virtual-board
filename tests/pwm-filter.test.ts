import { readFileSync } from 'node:fs';
import { clockConfig } from 'avr8js';
import { describe, expect, it } from 'vitest';
import { portD, timer1 } from '../src/chip/atmega1284p';
import { loadFirmware } from '../src/chip/firmware';
import { R_PIN_DRIVE } from '../src/circuit/circuit';
import { validateParts } from '../src/circuit/validate';
import { BoardSim, cyclesFromUs as us } from '../src/sim/board-sim';
import { pwmFilters, without } from './fixtures';
import { fwPath } from './helpers';

const filter = () => without(pwmFilters(), 'RB', 'CB');
const options = { startupCycles: 0, bounce: false };
const spin = Uint8Array.of(0xff, 0xcf); // RJMP . (two CPU clocks)
const out = '3B8';
const tau = (1000 + R_PIN_DRIVE) * 100e-9 * 1e6; // µs, neglecting the 0.2 Ω source

function output() {
  const b = new BoardSim(filter(), spin, options);
  b.mcu!.cpu.writeData(portD.DDR, 32);
  return b;
}

function pwm(period: number, width: number, divisor = 1) {
  const b = output();
  const cpu = b.mcu!.cpu;
  cpu.writeData(clockConfig.CLKPR, 128);
  cpu.writeData(clockConfig.CLKPR, Math.log2(divisor));
  const write = (address: number, value: number) => {
    cpu.writeData(address + 1, value >> 8);
    cpu.writeData(address, value & 255);
  };
  cpu.writeData(timer1.TCCRA, 0x82);
  cpu.writeData(timer1.TCCRB, 0x18);
  write(timer1.ICR, period - 1);
  write(timer1.OCRA, width - 1);
  cpu.writeData(timer1.TCCRB, 0x19);
  return b;
}

describe('PWM and capacitor time', () => {
  it('charges two filters from real 25% and 75% firmware pulses shorter than a transient step', () => {
    expect(validateParts(pwmFilters())).toEqual([]);
    const b = new BoardSim(pwmFilters(), loadFirmware(readFileSync(fwPath('rc_pwm.elf'))).flash, options);
    b.run(us(2000));
    for (let i = 0; i < 50; i++) {
      b.run(42);
      expect(Math.abs(b.netVoltage(out)! - 1.25)).toBeLessThan(0.10);
      expect(Math.abs(b.netVoltage('3B9')! - 3.75)).toBeLessThan(0.10);
    }
  });

  it.each([[200, 50, 1], [256, 128, 1], [2000, 500, 1], [250, 62, 8]])(
    'agrees across run partitions for period %i, width %i, CLKPR /%i', (period, width, divisor) => {
      const trial = (chunk: number) => {
        const b = pwm(period, width, divisor);
        const end = us(2000);
        while (b.cycles < end) b.run(Math.min(chunk, end - b.cycles));
        expect(b.cycles).toBe(end);
        const v = b.netVoltage(out)!;
        expect(v).toBeGreaterThan(0.5);
        expect(v).toBeLessThan(3);
        return [v, b.circuit.capV.get('CA'), b.status, b.mcu!.clock.prescaler];
      };
      const long = trial(40000);
      expect(long[3]).toBe(divisor);
      for (const chunk of [1000, 256, 200, 40, 17]) expect(trial(chunk)).toEqual(long);
    });

  it.each([[20000, 2000], [2000, 1500], [800, 200], [400, 200], [256, 128], [200, 180]])(
    'matches the RC envelope and cycle average for period %i and width %i', (period, width) => {
      const b = pwm(period, width);
      const rise = Math.exp(-width / us(tau));
      const fall = Math.exp(-(period - width) / us(tau));
      const peak = 5 * (1 - rise) / (1 - rise * fall);
      b.run(us(2000) + period);
      const readings: number[] = [];
      const stride = period % 100 ? 2 : period / 100;
      for (let i = 0; i < period; i += stride) {
        b.run(stride);
        readings.push(b.netVoltage(out)!);
      }
      const mean = readings.reduce((a, v) => a + v, 0) / readings.length;
      expect(Math.abs(mean - 5 * width / period)).toBeLessThan(0.05);
      expect(Math.abs(Math.max(...readings) - peak)).toBeLessThan(0.10);
      expect(Math.abs(Math.min(...readings) - peak * fall)).toBeLessThan(0.10);
    });

  it.each([[220, 100e-9], [1000, 10e-9], [4700, 100e-9], [1000, 1e-6]])(
    'samples the exponential in both directions for %i Ω, %s F, even near one step', (ohms, farads) => {
      const parts = filter().map(p => p.kind === 'resistor' && p.id === 'RA' ? { ...p, ohms }
        : p.kind === 'capacitor' && p.id === 'CA' ? { ...p, farads } : p);
      const b = new BoardSim(parts, spin, options);
      const cpu = b.mcu!.cpu;
      cpu.writeData(portD.DDR, 32);
      cpu.writeData(portD.PORT, 32);
      const decay = Math.exp(-10e-6 / ((ohms + R_PIN_DRIVE) * farads));
      b.run(us(10));
      expect(Math.abs(b.netVoltage(out)! - 5 * (1 - decay))).toBeLessThan(0.002);
      cpu.writeData(portD.PORT, 0);
      b.run(us(10));
      expect(Math.abs(b.netVoltage(out)! - 5 * (1 - decay) * decay)).toBeLessThan(0.002);
    });

  it('preserves a partial high pulse across a GPIO edge, with no charge at zero elapsed time', () => {
    const b = output();
    const pin = (high: boolean) => b.mcu!.cpu.writeData(portD.PORT, high ? 32 : 0);
    pin(true);
    expect(b.netVoltage(out)!).toBeCloseTo(0, 5);
    b.run(us(4));
    const before = new Map(b.circuit.capV);
    const charged = b.netVoltage(out)!;
    expect(b.netVoltage(out)).toBe(charged);
    expect(b.circuit.capV).toEqual(before);
    expect(charged).toBeCloseTo(5 * (1 - Math.exp(-4 / tau)), 2);
    pin(false);
    expect(b.circuit.capV.get('CA')).toBeCloseTo(charged, 5);
    for (let i = 0; i < 20; i++) { pin(true); pin(false); }
    expect(b.netVoltage(out)!).toBeCloseTo(charged, 5);
    b.run(us(4));
    expect(b.netVoltage(out)!).toBeCloseTo(charged * Math.exp(-4 / tau), 3);
  });

  it.each(['rewire', 'switch', 'program', 'button'])('finishes the old interval before %s changes the circuit', (change) => {
    const parts = [...filter(), { kind: 'button' as const, id: 'B', a: '3D8', b: 'R1-57' }];
    const b = new BoardSim(parts, spin, options);
    const cpu = b.mcu!.cpu;
    cpu.writeData(portD.DDR, 32);
    cpu.writeData(portD.PORT, 32);
    b.run(us(7));
    if (change === 'rewire') b.replaceParts(without(parts, 'RA'));
    if (change === 'switch') b.setSwitch(false);
    if (change === 'program') b.loadProgram(spin);
    if (change === 'button') b.setButton('B', true);
    expect(b.circuit.capV.get('CA')).toBeCloseTo(5 * (1 - Math.exp(-7 / tau)), 1);
    if (change === 'button') {
      b.run(us(1));
      expect(b.netVoltage(out)!).toBeLessThan(0.01);
    }
  });
});
