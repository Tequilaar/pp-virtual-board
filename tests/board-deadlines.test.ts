import { readFileSync } from 'node:fs';
import { clockConfig } from 'avr8js';
import { describe, expect, it } from 'vitest';
import { portB, portD, timer0, timer1, timer3 } from '../src/chip/atmega1284p';
import { BoardSim, cyclesFromMs as ms } from '../src/sim/board-sim';
import type { Part } from '../src/circuit/parts';
import { loadFirmware } from '../src/chip/firmware';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { basicSetup, pulseFilter, without } from './fixtures';
import { fwPath } from './helpers';

const spin = Uint8Array.of(255, 207);
const wire = (id: string, a: string, b: string): Part => ({ kind: 'wire', id, a, b });
const r = (id: string, a: string, b: string, ohms: number): Part => ({ kind: 'resistor', id, a, b, ohms });
const cap = (id: string, a: string, b: string, farads: number): Part => ({ kind: 'capacitor', id, a, b, farads });
const board = (parts: Part[]) => importWiring(exportWiring(parts)).parts;
const instant = { startupCycles: 0, bounce: false };

describe('external clock edges and compare feedback', () => {
  for (const address of ['PORT', 'PIN', 'DDR'] as const) for (const rising of [false, true]) {
    it.each([0, 3])('counts each ' + (rising ? 'rising' : 'falling') + ' T0 edge from a ' + address + ' write once, TOP=%i', top => {
      // PB0 switches between high and low (or a pulled-down input), OC0A toggles PB3.
      // Read TCNT0 after every complete pulse in firmware, without intervening test reads.
      const words: number[] = [];
      const store = (a: number, x: number) => words.push(0xe000 | (x & 0xf0) << 4 | (x & 15), 0x9300, a);
      store(portB.DDR, address === 'DDR' ? 0xfe : 0xff);
      if (address === 'DDR') store(portB.PORT, 1);
      store(timer0.TCCRA, 0x42);
      store(timer0.OCRA, top);
      store(timer0.TCCRB, rising ? 7 : 6);
      for (let i = 0; i < 8; i++) {
        store(portB[address], address === 'DDR' ? 0xff : 1);
        store(portB[address], address === 'DDR' ? 0xfe : address === 'PIN' ? 1 : 0);
        words.push(0x9100, timer0.TCNT, 0x9300, 0x100 + i); // LDS r16, TCNT0 / STS result, r16
        words.push(0x9100, portB.PIN, 0x9300, 0x108 + i);
      }
      words.push(0xcfff);
      const b = new BoardSim(board([...basicSetup(), r('low', '1I16', 'R0-53', 1000)]),
        Uint8Array.from(words.flatMap(w => [w & 255, w >> 8])));
      b.run(ms(68));
      const data = b.mcu!.cpu.data;
      for (let i = 0; i < 8; i++) {
        expect(data[0x100 + i]).toBe((i + 1) % (top + 1));
        expect(data[0x108 + i] & 8).toBe(Math.floor((i + 1) / (top + 1)) % 2 * 8);
      }
    });
  }

  for (const rising of [false, true]) for (const filtered of [false, true]) {
    it('counts before latching both ICPs on a shared edge, rising=' + rising + ', filter=' + filtered, () => {
      const parts = board([...without(basicSetup(), 'r1', 'led1', 'ledgnd'),
        ...[17, 35, 29, 21].map((n, i) => wire('tie' + i, '1J' + n, '3' + 'ABCD'[i] + '6')),
        r('low', '3E6', 'R0-53', 10000), wire('tap', '1I17', '4A14'),
        { kind: 'button', id: 'clock', a: '4B14', b: 'R0+55' }]);
      for (const reverse of [false, true]) {
        const b = new BoardSim(reverse ? parts.slice().reverse() : parts, spin, instant);
        const cpu = b.mcu!.cpu;
        const timers = reverse ? [timer3, timer1] : [timer1, timer3];
        for (const t of timers) cpu.writeData(t.TCCRB, (filtered ? 128 : 0) | (rising ? 0x47 : 6));
        for (let n = 1; n <= 5; n++) {
          b.setButton('clock', true);
          b.run(8);
          b.setButton('clock', false);
          b.run(8);
          for (const t of timers) {
            expect(cpu.data[t.TIFR] & 32).toBe(32);
            expect(cpu.readData(t.TCNT)).toBe(n);
            expect(cpu.dataView.getUint16(t.ICR, true)).toBe(n);
            cpu.writeData(t.TIFR, 32);
          }
        }
      }
    });
  }

  for (const [name, cfg, n, out, mask] of [
    ['T0', timer0, 16, portB, 8], ['T1', timer1, 17, portD, 32], ['T3', timer3, 29, portB, 64],
  ] as const) for (const rising of [true, false]) {
    it.each([0, 1, 3, null])('consumes each ' + name + (rising ? ' rising' : ' falling') + ' edge once, TOP=%s', top => {
      const parts = board([...without(basicSetup(), 'r1', 'led1', 'ledgnd'),
        { kind: 'button', id: 'clock', a: '1J' + n, b: 'R0+55' }, r('low', '1I' + n, 'R0-53', 10000)]);
      // LDI r16, value / STS address, r16. No writes from the test during counting.
      const bytes: number[] = [];
      const word = (x: number) => bytes.push(x & 255, x >>> 8);
      const store = (address: number, x: number) => {
        word(0xe000 | (x & 0xf0) << 4 | (x & 15));
        word(0x9300);
        word(address);
      };
      store(out.DDR, mask);
      store(cfg.TCCRA, 0x40 | (top !== null && cfg.bits === 8 ? 2 : 0));
      if (cfg.bits === 16) store(cfg.OCRA + 1, 0);
      store(cfg.OCRA, top ?? 3);
      store(cfg.TCCRB, (rising ? 7 : 6) | (top !== null && cfg.bits === 16 ? 8 : 0));
      word(0xcfff);
      const b = new BoardSim(parts, Uint8Array.from(bytes), { bounce: false });
      b.run(ms(68));
      const cpu = b.mcu!.cpu;
      for (let i = 1; i <= 12; i++) {
        b.setButton('clock', true);
        b.run(20);
        b.setButton('clock', false);
        b.run(20);
        expect(cpu.readData(cfg.TCNT)).toBe(top === null ? i : i % (top + 1));
        const toggles = top === null ? Number(i >= 4) : Math.floor(i / (top + 1));
        expect(cpu.data[out.PIN] & mask).toBe(toggles % 2 ? mask : 0);
      }
    });
  }

  it('settles an OC0A to T1 cascade after each pin latch, even at TOP zero', () => {
    const b = new BoardSim(board([...basicSetup(), wire('next', '1J19', '1J17'),
      { kind: 'button', id: 'clock', a: '1J16', b: 'R0+55' }, r('low', '1I16', 'R0-53', 10000)]), spin, instant);
    const cpu = b.mcu!.cpu;
    cpu.writeData(portB.DDR, 8);
    cpu.writeData(timer1.TCCRB, 7);
    cpu.writeData(timer0.TCCRA, 0x42);
    cpu.writeData(timer0.TCCRB, 7);
    for (let i = 0; i < 10; i++) {
      b.setButton('clock', true);
      b.setButton('clock', false);
      expect(cpu.readData(timer1.TCNT)).toBe(1 + Math.floor(i / 2));
    }
  });
});

describe('oscillator deadlines without a GPIO observer', () => {
  const pulse = (extra: Part[] = []) => board([...basicSetup(), r('pull', '1J24', 'R0+55', 2200),
    cap('coupler', '1I24', '2D46', 10e-9), cap('delay', '1G24', 'R0-53', 33e-12),
    r('series', '2E46', '2A47', 100), r('high', '2B46', 'R0+56', 10000),
    { kind: 'button', id: 'press', a: '2C47', b: 'R1-53' },
    { kind: 'button', id: 'aux', a: '2D39', b: 'R0-52' }, ...extra]);

  it.each([1, 8, 256])('catches a RESET pulse shorter than a solve interval at CLKPR /%i', divisor => {
    for (const mode of ['standalone', 'extra clock', 'monitored']) {
      const b = new BoardSim(pulse(mode === 'monitored' ? [wire('probe', '1H24', '1I21')] : []), spin, { bounce: false });
      b.run(ms(70));
      const cpu = b.mcu!.cpu;
      cpu.writeData(clockConfig.CLKPR, 128);
      cpu.writeData(clockConfig.CLKPR, Math.log2(divisor));
      const start = b.cycles;
      b.setButton('press', true);
      b.run(100);
      expect(b.cycles - start).toBe(100);
      expect(b.netVoltage('1J24')).toBeLessThan(1.5);
      expect(b.status.inReset).toBe(true);
      expect(b.mcu).toBeNull();
      if (mode === 'extra clock') b.setButton('aux', true);
      b.run(100);
      expect(b.status).toMatchObject({ inReset: false, starting: true, running: false });
      b.run(ms(68));
      expect(b.mcu!.cpu).not.toBe(cpu);
    }
  });

  it('cancels the old boot deadline and times a fresh start from RESET release', () => {
    const b = new BoardSim(pulse(), spin, { startupCycles: 600, bounce: false });
    b.run(400);
    b.setButton('press', true);
    b.run(300);
    expect(b.status).toMatchObject({ starting: true, running: false });
    b.run(500);
    expect(b.status.running).toBe(true);
  });

  it('waits for VCC on a resistively fed rail before starting the oscillator delay', () => {
    const b = new BoardSim(board([...without(basicSetup(), 'vcc'), r('feed', '1J25', 'R1+25', 100),
      cap('C', '1I25', 'R1-55', 10e-9)]), spin, { startupCycles: 10 });
    b.run(40);
    expect(b.status.powered).toBe(false);
    b.run(10);
    expect(b.status).toMatchObject({ powered: true, starting: true });
    b.run(12);
    expect(b.status.running).toBe(true);
  });
});

describe('bounded simulation work', () => {
  const ladder = board([...without(pulseFilter(), 'toICP3', 'CA'), cap('CA', '3B8', 'R1-51', 10e-9),
    r('R2', '3C8', '3A9', 220), cap('C2', '3B9', 'R1-52', 10e-9), wire('sense', '3C9', '1I21')]);
  const loaded = () => {
    const b = new BoardSim(ladder, loadFirmware(readFileSync(fwPath('rc_pwm.elf'))).flash);
    b.run(ms(66));
    return b;
  };
  it('brackets each two-stage PWM crossing without replaying the full interval per substep', () => {
    const b = loaded();
    const solve = b.circuit.solve.bind(b.circuit);
    let count = 0;
    b.circuit.solve = (...args) => { count++; return solve(...args); };
    b.run(1000);
    expect(b.netVoltage('3C9')).toBeCloseTo(1.00741, 4);
    expect(count).toBeLessThan(9000);
  });

  it('yields during PWM processing and resumes with the same charge and counters', () => {
    const a = loaded(), b = loaded();
    a.run(1000);
    b.run(1000, () => true);
    expect(b.cycles).toBeLessThan(a.cycles);
    while (b.cycles < a.cycles) b.run(a.cycles - b.cycles, () => true);
    expect(b.cycles).toBe(a.cycles);
    expect(b.netVoltage('3C9')).toBeCloseTo(a.netVoltage('3C9')!, 8);
    expect(b.mcu!.cpu.data[portB.PIN]).toBe(a.mcu!.cpu.data[portB.PIN]);
    expect(b.mcu!.timers[1].debugTCNT).toBe(a.mcu!.timers[1].debugTCNT);
  });
});
