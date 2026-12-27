import { AVRTimer, type AVRTimerConfig, type CPU } from 'avr8js';

// avr8js TimerMode values. All four ATmega1284P timers have just channels A and B.
const NORMAL = 0, PHASE = 1, CTC = 2, FAST_PWM = 3, PHASE_FREQUENCY = 4;
type Interrupt = Parameters<CPU['setInterruptFlag']>[0];

/** ATmega1284P timer adjustments for avr8js 0.21.1. Install before any clock
 * events are queued so the event, TCNT read and external clock use the same count. */
export function createTimer(cpu: CPU, cfg: AVRTimerConfig): AVRTimer {
  const timer = new AVRTimer(cpu, cfg);
  const t = timer as unknown as {
    timerMode: number;
    lastCycle: number;
    divider: number;
    updateDivider: boolean;
    tcnt: number;
    tcntUpdated: boolean;
    highByteTemp: number;
    countingUp: boolean;
    ocrA: number;
    ocrB: number;
    nextOcrA: number;
    nextOcrB: number;
    compA: number;
    compB: number;
    OVF: Interrupt;
    OCFA: Interrupt;
    OCFB: Interrupt;
    checkForceCompare(value: number): void;
    updateWGMConfig(): void;
    timerUpdated(value: number, prev: number): void;
    phasePwmCount(value: number, delta: number): number;
    updateCompPin(mode: number, channel: 'A' | 'B'): void;
  };

  // Atmel-42719C §§17.6 and 17.10. A low-byte write commits the pair at once,
  // without moving the prescaler deadline. Skip exactly the next comparison.
  let blockCompare = false;
  cpu.writeHooks[cfg.TCNT] = (low) => {
    timer.count(false);
    t.tcnt = (t.highByteTemp << 8) | low;
    blockCompare = true;
    if (cfg.bits === 16) cpu.data[cfg.TCNT + 1] = t.highByteTemp;
    return false;
  };
  if (cfg.bits === 16) {
    // ICRL is handled by input-capture.ts. All high writes use this timer's
    // same TEMP. OCR reads alone use the last complete pair in data memory.
    const readCount = cpu.readHooks[cfg.TCNT];
    cpu.readHooks[cfg.TCNT] = (address) => {
      const low = readCount(address);
      t.highByteTemp = timer.debugTCNT >>> 8;
      return low;
    };
    cpu.readHooks[cfg.TCNT + 1] = () => t.highByteTemp;
    for (const address of [cfg.TCNT, cfg.ICR, cfg.OCRA, cfg.OCRB]) {
      cpu.writeHooks[address + 1] = (high) => {
        t.highByteTemp = high;
        return true;
      };
    }
    for (const address of [cfg.OCRA, cfg.OCRB]) {
      const write = cpu.writeHooks[address];
      cpu.writeHooks[address] = (...args) => {
        const high = t.highByteTemp;
        // Fixed-width PWM masks unused bits when committing OCR, not in shared TEMP.
        cpu.data[address + 1] = t.highByteTemp = high & (timer.ocrMask >>> 8);
        const result = write(...args);
        t.highByteTemp = high;
        return result;
      };
    }
  }

  // Select the clock at the register write.
  // Leave the prescaler and pending event alone for WGM, ICES and ICNC writes.
  cpu.writeHooks[cfg.TCCRB] = (value) => {
    const changeClock = (value & 7) !== timer.CS;
    if (changeClock) {
      timer.count(false);
      cpu.clearClockEvent(timer.count);
    }
    if (!cfg.TCCRC) {
      // Timer0/2 keep the two write-only force-compare strobes in TCCRB.
      t.checkForceCompare(value);
      value &= 0x3f;
    }
    cpu.data[cfg.TCCRB] = value;
    t.updateWGMConfig();
    if (changeClock) {
      t.updateDivider = true;
      timer.count(false); // avr8js connects/disconnects the external Tn listener
      if (t.divider) {
        // Synchronous taps keep running from reset even while CS=0.
        const phase = cpu.cycles % t.divider;
        t.lastCycle = cpu.cycles - phase;
        if (phase) cpu.updateClockEvent(timer.count, t.divider - phase);
      }
    }
    return true;
  };

  // Keep the other flags latched when clearing one coincident interrupt.
  const clear = cpu.writeHooks[cfg.TIFR];
  cpu.writeHooks[cfg.TIFR] = (value, old, addr, mask) => {
    clear(value, old, addr, mask);
    cpu.data[addr] = old & ~value;
    return true;
  };

  // One instruction can span a whole CTC period, or a PWM wrap and a
  // buffered OCR change. Replay intermediate ticks through the library's
  // single-step path. Only the final count may schedule another clock event.
  const count = timer.count;
  const max = (1 << cfg.bits) - 1;
  function tick(reschedule: boolean, external: boolean) {
    // ICR in mode 14 is unbuffered. Once TOP is behind TCNT, the library's
    // modulo would also set TOV, drive the pins and transfer buffered OCRs
    // too early. Keep comparing on the way to MAX, then use its wrap path.
    const prev = t.tcnt;
    if (t.timerMode === FAST_PWM && timer.WGM === 14 && prev > timer.TOP && prev < max &&
        !t.tcntUpdated && !t.updateDivider && (external || (t.divider && cpu.cycles - t.lastCycle >= t.divider))) {
      t.lastCycle += t.divider;
      t.tcnt = prev + 1;
      t.timerUpdated(t.tcnt, prev);
      if (reschedule && t.divider) cpu.addClockEvent(timer.count, t.lastCycle + t.divider - cpu.cycles);
      return;
    }
    count(reschedule, external);
  }
  timer.count = (reschedule = true, external = false) => {
    if (!external && t.divider && !t.tcntUpdated && !t.updateDivider) {
      while (cpu.cycles - t.lastCycle >= 2 * t.divider) tick(false, true);
    }
    tick(reschedule, external);
  };

  // Figs. 17-11/12. Compare the count before this clock, including on the
  // descending slope. Only Fast PWM suppresses non-toggle pin actions at TOP.
  function compare(prev: number) {
    if (blockCompare) {
      blockCompare = false;
      return;
    }
    const fast = t.timerMode === FAST_PWM;
    if (prev === t.ocrA) {
      cpu.setInterruptFlag(t.OCFA);
      if (t.compA && (!fast || t.compA === 1 || prev !== timer.TOP)) t.updateCompPin(t.compA, 'A');
    }
    if (prev === t.ocrB) {
      cpu.setInterruptFlag(t.OCFB);
      if (t.compB && (!fast || prev !== timer.TOP)) t.updateCompPin(t.compB, 'B');
    }
  }

  const updated = t.timerUpdated.bind(timer);
  t.timerUpdated = (value, prev) => {
    if (t.tcntUpdated) return;
    if (t.timerMode !== NORMAL && t.timerMode !== CTC && t.timerMode !== FAST_PWM) return updated(value, prev);
    // CTC has no double buffer. If software lowers TOP below TCNT,
    // count to MAX and wrap once before the next possible TOP match.
    if (t.timerMode === CTC && prev > timer.TOP) {
      t.tcnt = (prev + 1) & max;
      if (prev === max) cpu.setInterruptFlag(t.OVF);
    }
    if (timer.WGM === 14 && prev === max) t.tcnt = 0;
    compare(prev);
  };

  // Figs. 17-13/14. On departure from an endpoint use the outgoing direction
  // for the pin action, then transfer buffered values. This keeps OCR=0/TOP
  // steady and preserves the old match when OCRA itself changes the period.
  t.phasePwmCount = (value, delta) => {
    while (delta-- > 0) {
      const top = timer.TOP;
      if (!value) {
        if (!t.countingUp) cpu.setInterruptFlag(t.OVF);
        t.countingUp = true;
      } else if (value === top) t.countingUp = false;
      compare(value);
      if ((t.timerMode === PHASE && value === top) || (t.timerMode === PHASE_FREQUENCY && !value)) {
        t.ocrA = t.nextOcrA;
        t.ocrB = t.nextOcrB;
      }
      if (value || timer.TOP) value = (value + (t.countingUp ? 1 : -1)) & max;
    }
    return value;
  };
  return timer;
}
