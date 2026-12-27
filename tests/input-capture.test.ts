import { describe, expect, it } from 'vitest';
import { timer1, timer3 } from '../src/chip/atmega1284p';
import { Mcu1284P } from '../src/chip/mcu';
import { boot } from './helpers';

it('executes both capture ISRs with the edge timestamps, independent of interrupt latency', () => {
  const m = boot('input_capture');
  m.run(40_000);
  m.ports.B.setPin(5, true);
  m.run(100);
  expect(m.cpu.data[0x3e]).toBe(0);
  m.ports.D.setPin(6, true);
  m.ports.B.setPin(5, false);
  m.run(800);
  const d = m.cpu.data;
  expect(d[0x3e]).toBe(3);
  expect(d[0x22] + 256 * d[0x4a]).toBeCloseTo(5000, -2);
  expect(d[0x28] + 256 * d[0x4b]).toBeCloseTo(625, -1);
  expect((d[timer1.TIFR] | d[timer3.TIFR]) & 0x20).toBe(0);
});

for (const [cfg, port, bit] of [[timer1, 'D', 6], [timer3, 'B', 5]] as const) {
  const { ICR, TCCRA, TCCRB, TIFR, TIMSK, TCNT } = cfg;
  function setup(program = new Uint8Array(0)) {
    const m = new Mcu1284P(program);
    const { cpu } = m;
    const pin = (high: boolean) => m.ports[port].setPin(bit, high);
    const read = () => cpu.readData(ICR) | cpu.readData(ICR + 1) << 8;
    const write = (address: number, value: number) => {
      cpu.writeData(address + 1, value >> 8);
      cpu.writeData(address, value & 255);
    };
    return { m, cpu, pin, read, write };
  }
  describe('ICP on P' + port + bit, () => {
    for (const [name, code] of [['NOP', []], ['RJMP', [255, 207]], ['JMP', [12, 148, 0, 0]]] as const) {
      it('captures the fourth sample before the next ' + name + ' boundary', () => {
        const { m, cpu, pin, read } = setup(new Uint8Array(code));
        cpu.writeData(TCCRB, 0xc1);
        m.run(30);
        pin(true);
        m.run(3);
        if (cpu.cycles < 34) expect(cpu.data[TIFR] & 0x20).toBe(0);
        m.run(36 - cpu.cycles);
        expect([cpu.cycles, read(), cpu.readData(TCNT), cpu.data[TIFR] & 0x20]).toEqual([36, 34, 36, 0x20]);
      });

      it('keeps counting to MAX after lowering WGM 14 ICR during ' + name, () => {
        const { m, cpu, write, read } = setup(new Uint8Array(code));
        write(ICR, 80);
        write(cfg.OCRA, 65);
        cpu.writeData(TCCRA, 2);
        cpu.writeData(TCCRB, 0x19);
        m.run(60);
        cpu.writeData(TIFR, 0xff);
        write(ICR, 20);
        write(cfg.OCRA, 5); // buffered until the real BOTTOM
        m.run(1);
        const counter = () => cpu.readData(TCNT) | cpu.readData(TCNT + 1) << 8;
        expect([read(), counter(), cpu.data[TIFR]]).toEqual([20, cpu.cycles, 0]);
        m.run(66 - cpu.cycles);
        expect([counter(), cpu.data[TIFR]]).toEqual([66, cfg.OCFA]);
        cpu.writeData(TIFR, 0xff);
        m.run(65535 - cpu.cycles - (name === 'RJMP' ? 1 : 0));
        expect([counter(), cpu.data[TIFR]]).toEqual([cpu.cycles, 0]);
        m.run(1);
        expect(counter()).toBe(cpu.cycles - 65536);
        expect(cpu.data[TIFR] & (0x20 | cfg.TOV)).toBe(cfg.TOV);
        cpu.writeData(TIFR, 0xff);
        m.run(65542 - cpu.cycles);
        expect(cpu.data[TIFR] & (0x20 | cfg.OCFA | cfg.TOV)).toBe(cfg.OCFA);
        m.run(65557 - cpu.cycles);
        expect([counter(), cpu.data[TIFR] & (0x20 | cfg.TOV)]).toEqual([cpu.cycles - 65557, 0x20 | cfg.TOV]);
      });
    }

    it('does not count the /8 pulse after a filter deadline within JMP', () => {
      const { m, cpu, pin, read } = setup(new Uint8Array([12, 148, 0, 0]));
      cpu.writeData(TCCRB, 0xc2);
      m.run(27);
      pin(true); // sample at 31, next prescaler tick at 32
      m.run(6);
      expect([read(), cpu.readData(TCNT)]).toEqual([3, 4]);
    });

    it.each([32, 100, 1000])('preserves /64 phase on repeated ICES, ICNC and identical writes every %i clocks', (step) => {
      const { cpu, m } = setup();
      cpu.writeData(TCCRB, 3);
      m.run(3);
      for (let i = 0; i < 20; i++) {
        m.run(step);
        cpu.writeData(TCCRB, 3 | ([0, 0x40, 0xc0, 0xc0][i % 4]));
      }
      expect(cpu.readData(TCNT) | cpu.readData(TCNT + 1) << 8).toBe(Math.floor((20 * step + 3) / 64));
    });

    it('switches clock taps without counting stopped time or restarting the prescaler', () => {
      const { cpu, m } = setup();
      cpu.writeData(TCCRB, 2);
      m.run(19);
      cpu.writeData(TCCRB, 0);
      m.run(42);
      expect(cpu.readData(TCNT)).toBe(2);
      cpu.writeData(TCCRB, 3);
      m.run(3); // CPU cycle 64
      expect(cpu.readData(TCNT)).toBe(3);
      m.run(6);
      cpu.writeData(TCCRB, 2);
      m.run(2); // CPU cycle 72
      expect(cpu.readData(TCNT)).toBe(4);
    });

    it.each([[2, 8, false, 80, 320], [3, 64, true, 160, 320], [4, 256, false, 288, 384]] as const)(
      'measures external PWM across wrap in the capture ISR (CS=%i, /%i, ICNC=%s, %i/%i)', (cs, div, filter, width, period) => {
        const m = boot('pwm_capture');
        const config = cs | (cfg === timer3 ? 8 : 0) | (filter ? 0x80 : 0);
        for (let bit = 0; bit < 8; bit++) m.ports.A.setPin(bit, !!(config & (1 << bit)));
        const edge = (ticks: number, high: boolean) => {
          m.run(1026 + ticks * div - m.cpu.cycles);
          m.ports[port].setPin(bit, high);
        };
        edge(0, true);
        edge(width, false);
        edge(period, true);
        m.run(2000);
        const d = m.cpu.data;
        expect(d[TIFR] & 1).toBe(1); // TOV survives the ISR clearing ICF
        expect(d[0x4a] | d[0x4b] << 8).toBe(width);
        expect(d[0x25] | d[0x28] << 8).toBe(period);
        expect(d[0x3e]).toBe(100 * width / period);
      });

    it.each([1, 2])('retains the WGM 12 TOP event across %i-cycle instructions', (clocks) => {
      const { m, cpu, write } = setup(clocks === 2 ? new Uint8Array([0xff, 0xcf]) : new Uint8Array()); // RJMP . or NOP
      cpu.writeData(TCCRB, 0x18);
      write(ICR, 1);
      cpu.writeData(TCCRB, 0x19);
      for (let i = 0; i < 2; i++) {
        m.run(120);
        expect(cpu.data[TIFR] & 0x20).toBe(0x20);
        cpu.writeData(TIFR, 0x20);
        expect(cpu.data[TIFR] & 0x20).toBe(0);
      }
    });

    it.each([14, 15])('sets WGM %i TOP and compare flags at the wrap, even with pins disconnected', (mode) => {
      const { cpu, m, write } = setup();
      write(cfg.OCRA, 80);
      write(cfg.OCRB, 0);
      write(ICR, 80);
      cpu.writeData(TCCRA, mode & 3);
      cpu.writeData(TCCRB, 0x19);
      m.run(80);
      expect(cpu.readData(TCNT)).toBe(80);
      expect(cpu.data[TIFR]).toBe(cfg.OCFB);
      cpu.writeData(TIFR, cfg.OCFB);
      m.run(1);
      const flags = cfg.OCFA | cfg.TOV | (mode === 14 ? 0x20 : 0);
      expect(cpu.data[TIFR]).toBe(flags);
      cpu.writeData(TIMSK, cfg.OCIEA);
      expect(cpu.nextInterrupt).toBe(cfg.compAInterrupt);
      cpu.writeData(TIFR, cfg.OCFA);
      expect(cpu.nextInterrupt).toBe(-1);
      expect(cpu.data[TIFR]).toBe(flags & ~cfg.OCFA);
      cpu.writeData(TIFR, flags);
      m.run(1);
      expect(cpu.data[TIFR]).toBe(cfg.OCFB);
    });
    it('steps through a buffered change of PWM TOP and a BOTTOM match inside one instruction', () => {
      const { cpu, m, write } = setup(new Uint8Array([0xff, 0xcf]));
      write(cfg.OCRA, 4);
      write(cfg.OCRB, 2);
      cpu.writeData(TCCRA, 3);
      cpu.writeData(TCCRB, 0x19); // WGM 15, /1
      m.run(4);
      expect(cpu.data[TIFR]).toBe(cfg.OCFB);
      cpu.writeData(TIFR, cfg.OCFB);
      write(cfg.OCRA, 3);
      write(cfg.OCRB, 0);
      m.run(2); // 4 -> 0 (new OCRs) -> 1
      expect(cpu.readData(TCNT)).toBe(1);
      expect(cpu.data[TIFR]).toBe(cfg.OCFA | cfg.OCFB | cfg.TOV);
      cpu.writeData(TIFR, 0xff);
      m.run(2);
      expect(cpu.data[TIFR]).toBe(0);
      m.run(2);
      expect(cpu.readData(TCNT)).toBe(1);
      expect(cpu.data[TIFR]).toBe(cfg.OCFA | cfg.OCFB | cfg.TOV);
    });

    it('captures on selected edges, preserves TEMP, clears just the requested flags and supports late enable', () => {
      const { cpu, m, pin, read, write } = setup();
      write(TCNT, 0x12ab);
      cpu.writeData(TCCRB, 0x40);
      m.run(4);
      pin(true);
      expect(cpu.readData(ICR)).toBe(0xab);
      pin(false);
      // Another capture between low/high reads must not tear the first value.
      cpu.writeData(TCCRB, 0x41);
      m.run(512);
      pin(true);
      expect(cpu.readData(ICR + 1)).toBe(0x12);
      const stamp = read();
      expect(stamp).toBeGreaterThan(0x1400);
      pin(false);
      expect(read()).toBe(stamp);
      cpu.writeData(TIFR, 1);
      expect(cpu.data[TIFR] & 0x20).toBe(0x20);
      cpu.writeData(TIMSK, 0x20);
      expect(cpu.nextInterrupt).toBe(cfg.captureInterrupt);
      cpu.data[TIFR] |= 1;
      cpu.writeData(TIFR, 0x20);
      expect(cpu.data[TIFR]).toBe(1);
      expect(cpu.nextInterrupt).toBe(-1);
    });
    it('filters a short glitch and accepts four stable clocks across a counter wrap', () => {
      const { cpu, m, pin, read, write } = setup();
      write(TCNT, 0xfff0);
      cpu.writeData(TCCRB, 0xc1);
      m.run(5);
      pin(true);
      m.run(3);
      pin(false);
      m.run(10);
      expect(cpu.data[TIFR] & 0x20).toBe(0);
      pin(true);
      m.run(3);
      expect(cpu.data[TIFR] & 0x20).toBe(0);
      m.run(1);
      expect(cpu.data[TIFR] & 0x20).toBe(0x20);
      expect(read()).toBeLessThan(12);
    });
    it('does not turn a software write or a filtered edge from an earlier mode into a capture', () => {
      const { cpu, m, pin, read, write } = setup();
      write(ICR, 1234);
      expect(read()).toBe(0);
      cpu.writeData(TCCRB, 0xc1);
      m.run(20);
      pin(true);
      m.run(2);
      cpu.writeData(TCCRB, 0xd9);
      write(ICR, 200);
      cpu.writeData(TCCRB, 0xc1);
      m.run(10);
      expect(cpu.data[TIFR] & 0x20).toBe(0);
      write(ICR, 999);
      expect(read()).toBe(200);
      pin(false);
      m.run(5);
      pin(true);
      m.run(5);
      expect(read()).toBeLessThan(50);
      expect(cpu.data[TIFR] & 0x20).toBe(0x20);
    });
    it('latches a count from the distinct Tn clock input without consuming those edges', () => {
      const { cpu, m, pin, read } = setup();
      const tick = (high: boolean) => port === 'D' ? m.ports.B.setPin(1, high) : m.ports.D.setPin(0, high);
      cpu.writeData(TCCRB, 0x47);
      m.run(5);
      for (let i = 0; i < 13; i++) {
        tick(true);
        tick(false);
      }
      expect(cpu.data[TIFR] & 0x20).toBe(0);
      pin(true);
      tick(true);
      expect(read()).toBe(13);
      expect(cpu.readData(TCNT)).toBe(14);
    });
    // ATmega1284P, Atmel-42719C, figures 17-13 and 17-14. ICF rises on the
    // clock leaving TOP, including the first down-count in dual-slope PWM.
    for (const [cs, div] of [[1, 1], [2, 8]]) {
      it.each([8, 10, 12, 14])('sets ICF on departure from TOP in WGM %i at /' + div, mode => {
        const { cpu, m, write } = setup();
        const control = (mode >> 2) << 3;
        cpu.writeData(TCCRA, mode & 3);
        cpu.writeData(TCCRB, control);
        write(ICR, 3);
        cpu.writeData(TCCRB, control | cs);
        const sample = () => [cpu.readData(TCNT), cpu.data[TIFR] & (0x20 | cfg.TOV)];
        m.run(2 * div);
        expect(sample()).toEqual([2, 0]);
        m.run(div);
        expect(sample()).toEqual([3, 0]);
        if (div > 1) m.run(div - 1);
        expect(sample()).toEqual([3, 0]);
        m.run(1);
        expect(sample()).toEqual([mode < 12 ? 2 : 0, mode === 14 ? 0x21 : 0x20]);
        cpu.writeData(TIFR, 0x20);
        m.run(div);
        expect(cpu.data[TIFR] & 0x20).toBe(0);
      });
    }

    it.each([8, 10, 12, 14])('disconnects ICP in WGM %i and sets ICF at TOP', (mode) => {
      const { cpu, m, pin, read, write } = setup();
      cpu.writeData(TCCRA, mode & 3);
      cpu.writeData(TCCRB, 0x41 | ((mode >> 2) << 3));
      write(ICR, 80);
      m.run(45);
      pin(true);
      expect(read()).toBe(80);
      expect(cpu.data[TIFR] & 0x20).toBe(0);
      m.run(40);
      expect(cpu.data[TIFR] & 0x20).toBe(0x20);
      expect(read()).toBe(80);
    });
  });
}
