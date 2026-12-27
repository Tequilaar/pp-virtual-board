import { describe, expect, it } from 'vitest';
import { portB, portD, timer0, timer1, timer2, timer3 } from '../src/chip/atmega1284p';
import { Mcu1284P } from '../src/chip/mcu';
import { boot, recordEdges } from './helpers';

// NOPs (empty flash), RJMP to self, JMP to self.
const programs = [new Uint8Array(), Uint8Array.of(0xff, 0xcf), Uint8Array.of(0x0c, 0x94, 0, 0)];

describe('coincident compare events', () => {
  const timers = [timer0, timer1, timer2, timer3];

  function together(clocks: number, interrupts = false) {
    const m = new Mcu1284P(programs[clocks - 1]);
    const { cpu } = m;
    const edges = timers.map(cfg => {
      const port = cfg.compPortA === portB.PORT ? 'B' : 'D';
      const ddr = (port === 'B' ? portB : portD).DDR;
      cpu.writeData(ddr, cpu.data[ddr] | (1 << cfg.compPinA));
      // Separate successive interrupts by more than the two entry clocks.
      cpu.writeData(cfg.OCRA, interrupts ? 3 : 1);
      cpu.writeData(cfg.TCCRA, cfg.bits === 8 ? 0x42 : 0x40);
      cpu.writeData(cfg.TCCRB, cfg.bits === 8 ? 1 : 9);
      if (interrupts) cpu.writeData(cfg.TIMSK, cfg.OCIEA);
      return recordEdges(m, port, cfg.compPinA);
    });
    return { m, edges };
  }

  it.each([1, 2, 3])('settles all four timers at the same %i-cycle instruction boundary', clocks => {
    const { m, edges } = together(clocks);
    const cycles = clocks === 3 ? 258 : 256;
    m.run(cycles);
    expect(edges.map(list => list.length)).toEqual(Array(4).fill(cycles / 2));
    for (const list of edges) expect(list).toEqual(edges[0]);
    expect(m.timers.map(t => t.debugTCNT)).toEqual([0, 0, 0, 0]);
  });

  it('latches every flag before dispatching only the highest-priority ISR', () => {
    const { m } = together(2, true);
    m.cpu.data[0x5f] = 0x80; // SREG.I
    expect(m.runUntil(() => !m.cpu.interruptsEnabled, 8)).toBe(true);
    expect(m.cpu.pc).toBe(timer2.compAInterrupt);
    for (const cfg of timers) {
      expect(m.cpu.data[cfg.TIFR] & cfg.OCFA).toBe(cfg === timer2 ? 0 : cfg.OCFA);
    }
  });

  it('latches a second match during interrupt entry without dispatching a second ISR', () => {
    const { m, edges } = together(2);
    for (const cfg of timers) m.cpu.writeData(cfg.TIMSK, cfg.OCIEA);
    m.cpu.data[0x5f] = 0x80;
    m.run(2);
    expect([m.cpu.pc, m.cpu.cycles, m.cpu.interruptsEnabled]).toEqual([timer2.compAInterrupt, 4, false]);
    for (const cfg of timers) expect(m.cpu.data[cfg.TIFR] & cfg.OCFA).toBe(cfg.OCFA);
    for (const list of edges) expect(list.map(e => e.cycle)).toEqual([2, 4]);
  });
});

for (const [n, cfg, port] of [
  [0, timer0, 'B'], [1, timer1, 'D'], [2, timer2, 'D'], [3, timer3, 'B'],
] as const) {
  function setup(top: number, clocks: number, cs: 1 | 2 | 3 = 1, useIcr = false) {
    const m = new Mcu1284P(programs[clocks - 1]);
    const { cpu } = m;
    const write = (address: number, value: number) => {
      if (cfg.bits === 16) cpu.writeData(address + 1, value >> 8);
      cpu.writeData(address, value & 255);
    };
    cpu.writeData((port === 'B' ? portB : portD).DDR, (1 << cfg.compPinA) | (1 << cfg.compPinB));
    write(cfg.OCRA, top);
    write(cfg.OCRB, Math.floor(top / 2));
    if (useIcr) write(cfg.ICR, top);
    cpu.writeData(cfg.TCCRA, 0x50 | (cfg.bits === 8 ? 2 : 0)); // Toggle A and B on compare.
    const a = recordEdges(m, port, cfg.compPinA);
    const b = recordEdges(m, port, cfg.compPinB);
    cpu.writeData(cfg.TCCRB, (cfg.bits === 8 ? 0 : useIcr ? 0x18 : 8) | cs);
    return { m, cpu, a, b, write };
  }

  describe('Timer' + n + ' CTC', () => {
    it.each([1, 2, 3])('keeps every compare across %i-cycle instructions', (clocks) => {
      for (const top of [0, 1, 2, 3, 79]) {
        for (const cs of [1, 2, 3] as const) {
          const { m, cpu, a, b } = setup(top, clocks, cs);
          const div = cfg.dividers[cs];
          const ticks = top < 4 ? 256 : 321;
          const cycles = Math.ceil(ticks * div / clocks) * clocks;
          const elapsed = Math.floor(cycles / div);
          const period = top + 1;
          const expected = (ocr: number) => {
            const edges = [];
            for (let tick = ocr + 1; tick <= elapsed; tick += period) {
              // Physical output transitions retain the timer deadline.
              edges.push({ cycle: tick * div, high: edges.length % 2 === 0 });
            }
            return edges;
          };
          const which = 'TOP=' + top + ', /' + div;
          m.run(cycles);
          expect(a, which).toEqual(expected(top));
          expect(b, which).toEqual(expected(Math.floor(top / 2)));
          expect(m.timers[n].debugTCNT, which).toBe(elapsed % period);
          expect(cpu.data[cfg.TIFR], which).toBe(cfg.OCFA | cfg.OCFB);
          cpu.writeData(cfg.TIFR, cfg.OCFA);
          expect(cpu.data[cfg.TIFR]).toBe(cfg.OCFB);
          m.run(period * div);
          expect(cpu.data[cfg.TIFR] & cfg.OCFA).toBe(cfg.OCFA);
        }
      }
    });

    it.each([false, true])('firmware observes both flags and executes the ISR (RJMP=%s)', (slow) => {
      const m = boot('ctc_short');
      m.ports.A.setPin(0, !!(n & 1));
      m.ports.A.setPin(1, !!(n & 2));
      m.ports.A.setPin(2, slow);
      m.run(1500);
      expect(m.cpu.data[0x3e] & 6).toBe(6);
      expect(m.cpu.data[0x4a]).toBe(3);
      expect(m.cpu.data[cfg.TIMSK]).toBe(0);
    });

    it('keeps the /8 phase across forced compares without setting compare flags', () => {
      const { m, cpu, a, b } = setup(3, 1, 2);
      m.run(5);
      if (cfg.bits === 8) cpu.writeData(cfg.TCCRB, 0xc2); // FOCnA + FOCnB + /8
      else cpu.writeData(cfg.TCCRC, 0xc0);
      expect(cpu.data[cfg.TCCRB]).toBe(cfg.bits === 8 ? 2 : 0x0a);
      expect(cpu.data[cfg.TIFR]).toBe(0);
      m.run(27);
      expect(a.map(e => e.cycle)).toEqual([5, 32]);
      expect(b.map(e => e.cycle)).toEqual([5, 16]);
      expect(cpu.data[cfg.TIFR]).toBe(cfg.OCFA | cfg.OCFB);
    });

    it('does not compare above TOP or overflow before MAX after lowering TOP past TCNT', () => {
      const { m, a, b, cpu, write } = setup(15, 1);
      const max = (1 << cfg.bits) - 1;
      m.run(9);
      expect(b).toEqual([{ cycle: 8, high: true }]);
      write(cfg.OCRA, 2);
      m.run(max - 9);
      expect(m.timers[n].debugTCNT).toBe(max);
      expect(cpu.data[cfg.TIFR]).toBe(cfg.OCFB);
      m.run(1);
      expect(cpu.data[cfg.TIFR]).toBe(cfg.OCFB | cfg.TOV);
      m.run(12);
      expect(a.map(e => e.cycle)).toEqual([4, 7, 10, 13].map(x => max + x));
      expect(b).toHaveLength(1);
    });

    if (cfg.bits === 16) {
      it.each([0, 1, 2, 300])('uses the same compare timing with ICR TOP=%i', top => {
        const { m, a, cpu } = setup(top, 1, 1, true);
        m.run(top);
        expect(cpu.data[cfg.TIFR] & (0x20 | cfg.OCFA)).toBe(0);
        m.run(1);
        expect(cpu.data[cfg.TIFR] & (0x20 | cfg.OCFA)).toBe(0x20 | cfg.OCFA);
        expect(a).toEqual([{ cycle: top + 1, high: true }]);
      });
    }
  });
}
