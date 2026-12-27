import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { portB, portD, timer0, timer1, timer2, timer3 } from '../src/chip/atmega1284p';
import { Mcu1284P } from '../src/chip/mcu';
import { boot, recordEdges } from './helpers';

it('requires a new compatibility review before changing the internal avr8js timer and event queue API', () => {
  const { version } = createRequire(import.meta.url)('avr8js/package.json');
  expect(version, 'Review timer.ts, mcu.ts and input-capture.ts against the new library and firmware traces').toBe('0.21.1');
});

// ATmega1284P, Atmel-42719C, §§17.6, 17.10 and figs. 17-11 through 17-14.
// Tick numbers below refer to clocks of the timer, not instructions or host time.
for (const [index, cfg] of [timer0, timer1, timer2, timer3].entries()) {
  const { TCNT, ICR, OCRA, OCRB, TIFR, TCCRA, TCCRB, OCFA, OCFB, TOV } = cfg;
  const port = cfg.compPortA === portB.PORT ? 'B' : 'D';
  const max = (1 << cfg.bits) - 1;
  function setup() {
    const m = new Mcu1284P(new Uint8Array());
    const { cpu } = m;
    const write = (address: number, value: number) => {
      if (cfg.bits === 16) cpu.writeData(address + 1, value >> 8);
      cpu.writeData(address, value & 255);
    };
    const mode = (wgm: number, cs = 1, compare = 0) => {
      cpu.writeData(TCCRA, (wgm & 3) | compare);
      cpu.writeData(TCCRB, (wgm >> 2) << 3 | cs);
    };
    const flags = () => cpu.data[TIFR] & (OCFA | OCFB);
    const clear = () => cpu.writeData(TIFR, 0xff);
    cpu.writeData(port === 'B' ? portB.DDR : portD.DDR, (1 << cfg.compPinA) | (1 << cfg.compPinB));
    const a = recordEdges(m, port, cfg.compPinA);
    const b = recordEdges(m, port, cfg.compPinB);
    return { m, cpu, write, mode, flags, clear, a, b };
  }

  describe('Timer' + index + ' compare clocks', () => {
    for (const wgm of cfg.bits === 16 ? [0, 1, 4, 5] : [0, 1, 2, 3]) {
      it('sets OCF on the first timer clock after equality in WGM ' + wgm, () => {
        for (const cs of [1, 2, index === 2 ? 7 : 5] as const) {
          const { m, mode, write, flags, clear, a, b } = setup();
          const div = cfg.dividers[cs];
          write(OCRA, 7);
          write(OCRB, 3);
          mode(wgm, cs, wgm === 0 ? 0x50 : 0);
          m.run(4 * div - 1);
          expect(flags()).toBe(0);
          m.run(1);
          expect(flags()).toBe(OCFB);
          clear();
          m.run(4 * div - 1);
          expect(flags()).toBe(0);
          m.run(1);
          expect(flags()).toBe(OCFA);
          if (!wgm) {
            expect(a).toEqual([{ cycle: 8 * div, high: true }]);
            expect(b).toEqual([{ cycle: 4 * div, high: true }]);
          }
        }
      });
    }

    it('matches on both slopes and drives the pins at the same clock as OCF', () => {
      const { m, mode, write, flags, clear, a, b } = setup();
      write(OCRA, 7);
      write(OCRB, 3);
      mode(1, 1, 0xa0);
      const events = [];
      for (let i = 1; i <= 520; i++) {
        m.run(1);
        if (flags()) {
          events.push([i, flags()]);
          clear();
        }
      }
      expect(events).toEqual([[4, OCFB], [8, OCFA], [504, OCFA], [508, OCFB], [514, OCFB], [518, OCFA]]);
      expect(a).toEqual([{ cycle: 504, high: true }, { cycle: 518, high: false }]);
      expect(b).toEqual([{ cycle: 508, high: true }, { cycle: 514, high: false }]);
    });

    it.each([0, 1])('dispatches the compare ISR only after equality in WGM %i', wgm => {
      const { m, cpu, write, mode, flags } = setup();
      write(OCRA, 7);
      write(OCRB, 3);
      mode(wgm, 2);
      cpu.writeData(cfg.TIMSK, cfg.OCIEB);
      cpu.data[0x5f] = 0x80;
      m.run(31);
      expect([cpu.interruptsEnabled, flags()]).toEqual([true, 0]);
      m.run(1);
      expect([cpu.pc, cpu.cycles, flags()]).toEqual([cfg.compBInterrupt, 34, 0]);
    });

    it('updates a buffered TOP only after processing the old phase match', () => {
      const { m, cpu, mode, write, flags, clear, a } = setup();
      write(OCRA, 5);
      write(OCRB, 2);
      mode(cfg.bits === 8 ? 5 : 11, 1, 0x40);
      m.run(3);
      write(OCRA, 8);
      m.run(2);
      expect(m.timers[index].TOP).toBe(5);
      clear();
      m.run(1);
      expect([flags(), m.timers[index].TOP]).toEqual([OCFA, 8]);
      m.run(4);
      expect(cpu.data[TIFR] & TOV).toBe(0);
      m.run(1);
      expect(cpu.data[TIFR] & TOV).toBe(TOV);
      m.run(8);
      expect(a.map(e => e.cycle)).toEqual([6, 19]);
    });

    it('reports phase TOP and BOTTOM once each without one-clock glitches at either limit', () => {
      for (const inverted of [false, true]) {
        const { m, mode, write, flags, clear, a, b } = setup();
        write(OCRA, 255);
        write(OCRB, 0);
        mode(1, 1, inverted ? 0xf0 : 0xa0);
        m.run(1);
        expect(flags()).toBe(OCFB);
        clear();
        m.run(254);
        expect(flags()).toBe(0);
        m.run(1);
        expect(flags()).toBe(OCFA);
        clear();
        m.run(254);
        expect(flags()).toBe(0);
        m.run(1);
        expect(flags()).toBe(OCFB);
        m.run(1020);
        expect(a.map(e => e.high)).toEqual(inverted ? [] : [true]);
        expect(b.map(e => e.high)).toEqual(inverted ? [true] : []);
      }
    });

    it('does not compare on a CPU write or the first count after writing TCNT', () => {
      const { m, cpu, mode, write, flags, a, b } = setup();
      write(OCRA, 3);
      write(OCRB, 4);
      mode(0, 2, 0x50);
      m.run(5);
      write(TCNT, 3);
      expect(cpu.readData(TCNT)).toBe(3);
      expect(flags()).toBe(0);
      m.run(10);
      expect(flags()).toBe(0);
      m.run(1);
      expect(flags()).toBe(OCFB);
      expect(a).toHaveLength(0);
      expect(b.map(e => e.cycle)).toEqual([16]);
    });

    it('distinguishes normal MAX, wrap and the match leaving zero', () => {
      const { m, cpu, mode, write, flags, clear } = setup();
      write(TCNT, max - 1);
      write(OCRA, max);
      write(OCRB, 0);
      mode(0);
      m.run(1);
      expect(cpu.data[TIFR]).toBe(0);
      m.run(1);
      expect(cpu.data[TIFR]).toBe(OCFA | TOV);
      clear();
      m.run(1);
      expect(flags()).toBe(OCFB);
    });

    for (const wgm of cfg.bits === 16 ? [8, 9, 10, 11] : [5]) {
      it('distinguishes TOP, BOTTOM and both slopes with programmable TOP in WGM ' + wgm, () => {
        const { m, cpu, mode, write, flags, clear } = setup();
        write(OCRA, 5);
        write(OCRB, 2);
        if (wgm === 8 || wgm === 10) write(ICR, 5);
        mode(wgm);
        const events = [];
        for (let tick = 1; tick <= 20; tick++) {
          m.run(1);
          if (flags()) events.push([tick, flags(), cpu.data[TIFR] & 0x20]);
          clear();
        }
        const icf = wgm === 8 || wgm === 10 ? 0x20 : 0;
        expect(events).toEqual([[3, OCFB, 0], [6, OCFA, icf], [9, OCFB, 0],
          [13, OCFB, 0], [16, OCFA, icf], [19, OCFB, 0]]);
      });
    }
  });

  if (cfg.bits === 16) describe('Timer' + index + ' shared TEMP', () => {
    it('shares reads and pending writes between TCNT, ICR and both OCR destinations', () => {
      const { cpu, write, mode } = setup();
      const read = (a: number) => cpu.readData(a);
      mode(12, 0);
      write(ICR, 0x1234);
      write(TCNT, 0x3534);
      expect([read(ICR), read(TCNT), read(ICR + 1)]).toEqual([0x34, 0x34, 0x35]);
      expect([read(TCNT), read(ICR), read(TCNT + 1)]).toEqual([0x34, 0x34, 0x12]);
      for (const address of [OCRA, OCRB]) {
        write(address, 0x6789);
        cpu.writeData(address + 1, 0x42);
        expect([read(address), read(address + 1), read(ICR + 1)]).toEqual([0x89, 0x67, 0x42]);
        read(TCNT);
        cpu.writeData(address, 0xab);
        expect([read(address), read(address + 1), read(TCNT + 1)]).toEqual([0xab, 0x35, 0x35]);
      }
      cpu.writeData(TCNT + 1, 0x47);
      cpu.writeData(ICR, 0x4a);
      expect([read(ICR), read(ICR + 1)]).toEqual([0x4a, 0x47]);
    });

    it('keeps the other timer independent and reads buffered OCR without touching TEMP', () => {
      const { cpu, write, mode } = setup();
      const other = index === 1 ? timer3 : timer1;
      mode(10, 0);
      write(ICR, 0x1234);
      write(OCRB, 0x0812);
      cpu.readData(ICR);
      write(other.TCNT, 0x5643);
      cpu.readData(other.TCNT);
      expect([cpu.readData(OCRB), cpu.readData(OCRB + 1), cpu.readData(ICR + 1)]).toEqual([0x12, 8, 0x12]);
      expect(cpu.readData(other.TCNT + 1)).toBe(0x56);
    });

    it('masks fixed-width OCR only at commit and updates frequency-correct TOP at BOTTOM', () => {
      const { m, cpu, write, mode } = setup();
      mode(2, 0); // 9-bit phase correct
      write(OCRB, 0x4398);
      expect([cpu.readData(OCRB + 1), cpu.readData(TCNT + 1)]).toEqual([1, 0x43]);
      mode(0, 0);
      write(OCRA, 5);
      mode(9);
      m.run(3);
      write(OCRA, 8);
      m.run(7);
      expect([m.timers[index].debugTCNT, m.timers[index].TOP]).toEqual([0, 5]);
      m.run(1);
      expect([m.timers[index].debugTCNT, m.timers[index].TOP]).toEqual([1, 8]);
    });

    it('observes an actual ISR interrupting both a read and a write in compiled AVR code', () => {
      const m = boot('timer_temp');
      m.ports.A.setPin(0, index === 3);
      m.run(2000);
      const { data } = m.cpu;
      expect([data[0x3e], data[0x4a], data[0x4b]]).toEqual([0x35, 0x35, 0x12]);
    });
  });
}
