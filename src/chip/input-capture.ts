import type { AVRIOPort, AVRTimer, AVRTimerConfig, CPU } from 'avr8js';

const ICF = 0x20, ICES = 0x40, ICNC = 0x80;

type Sample = () => (() => void) | undefined;

/** Freeze all fourth samples before counting either timer. A count can
 * itself change another ICP pin and start the next four-clock interval. */
export class CaptureFilters {
  private readonly pending = new Map<Sample, number>();
  next = Infinity;

  schedule(sample: Sample, deadline: number) {
    if (deadline === Infinity) this.pending.delete(sample);
    else this.pending.set(sample, deadline);
    this.next = Math.min(...this.pending.values());
  }

  flush(now: number) {
    const captures: (() => void)[] = [];
    for (const [sample, deadline] of this.pending) {
      if (deadline > now) continue;
      this.pending.delete(sample);
      const capture = sample();
      if (capture) captures.push(capture);
    }
    this.next = Math.min(...this.pending.values());
    for (const capture of captures) capture();
  }
}

/** avr8js 0.21.1 exposes ICP vectors and the ICR TOP register but lacks the capture unit.
 * The port callback sees changes to PIN, including those driven by firmware. Neither ICP pin
 * shares an external counter input. See timer.ts for prescaling and compare timing. */
export function installInputCapture(cpu: CPU, timer: AVRTimer, cfg: AVRTimerConfig, port: AVRIOPort, pin: number,
    filters: CaptureFilters, afterCount: (capture: () => void) => void) {
  const { ICR, TCCRA, TCCRB, TIFR, TIMSK } = cfg;
  const irq = { address: cfg.captureInterrupt, flagRegister: TIFR, flagMask: ICF, enableRegister: TIMSK, enableMask: ICF };
  const t = timer as unknown as {
    icr: number;
    highByteTemp: number;
    countingUp: boolean;
    tcntUpdated: boolean;
    timerUpdated: (value: number, prev: number) => void;
    phasePwmCount: (value: number, delta: number) => number;
  };
  const isTop = () => (timer.WGM & 9) === 8; // modes 8, 10, 12, 14
  const enable = cpu.writeHooks[TIMSK], clear = cpu.writeHooks[TIFR];
  cpu.writeHooks[TIMSK] = (...args) => {
    cpu.updateInterruptEnable(irq, args[0]);
    return enable(...args);
  };
  cpu.writeHooks[TIFR] = (value, old, addr, mask) => {
    clear(value, old, addr, mask);
    cpu.clearInterruptByFlag(irq, value);
    return true;
  };

  // Reading ICRL snapshots ICRH in TEMP even if a second edge arrives between reads.
  cpu.readHooks[ICR] = () => {
    t.highByteTemp = t.icr >>> 8;
    return t.icr & 0xff;
  };
  cpu.readHooks[ICR + 1] = () => t.highByteTemp;
  const latch = (value: number) => {
    t.icr = value;
    cpu.dataView.setUint16(ICR, value, true);
  };
  // Capture is read-only. Older programs preload a future PWM TOP while stopped.
  // Keep that value separate until the mode is selected, never expose it as a timestamp.
  let preload: number | undefined;
  // timer.ts handles high-byte writes through the shared TEMP register.
  cpu.writeHooks[ICR] = (low) => {
    const value = (t.highByteTemp << 8) | low;
    if (isTop()) latch(value);
    else if (!timer.CS) preload = value;
    return true;
  };

  let level = false, filtered = false;
  const capture = () => {
    // The event clock is at the sample. Include a same-cycle counter tick
    // even if its own callback is still queued. No CPU register access here.
    timer.count(false);
    preload = undefined;
    latch(timer.debugTCNT);
    cpu.setInterruptFlag(irq);
  };
  const sample: Sample = () => {
    if (level === filtered) return;
    filtered = level;
    if (!isTop() && level === !!(cpu.data[TCCRB] & ICES)) return capture;
  };
  port.externalClockListeners[pin] = (high) => {
    level = high;
    if (isTop()) filtered = high;
    else if (cpu.data[TCCRB] & ICNC) filters.schedule(sample, cpu.cycles + 4);
    else {
      if (filters.next !== Infinity) filters.schedule(sample, Infinity);
      const latchEdge = sample();
      if (latchEdge) afterCount(latchEdge);
    }
  };
  for (const address of [TCCRA, TCCRB]) {
    const configure = cpu.writeHooks[address];
    cpu.writeHooks[address] = (...args) => {
      const top = isTop();
      const wasFiltered = !!(cpu.data[TCCRB] & ICNC);
      const result = configure(...args);
      if (isTop() && preload !== undefined) latch(preload);
      if (isTop() || timer.CS) preload = undefined;
      if (top !== isTop() || (wasFiltered && !(cpu.data[TCCRB] & ICNC))) {
        filters.schedule(sample, Infinity);
        filtered = level;
      }
      return result;
    };
  }

  // ATmega1284P, Atmel-42719C, figs. 17-13 and 17-14: ICF goes high on
  // the clock leaving TOP, including the first down-count in dual-slope PWM.
  const updated = t.timerUpdated.bind(timer);
  t.timerUpdated = (value, prev) => {
    if (!t.tcntUpdated && (timer.WGM === 12 || timer.WGM === 14) && prev === timer.TOP) cpu.setInterruptFlag(irq);
    updated(value, prev);
  };
  const phaseCount = t.phasePwmCount.bind(timer);
  t.phasePwmCount = (value, delta) => {
    if (isTop() && timer.TOP && !t.tcntUpdated) {
      // The clock leaving TOP is the first down-count.
      const toTop = value === timer.TOP ? 0 : t.countingUp ? timer.TOP - value : value + timer.TOP;
      if (toTop >= 0 && delta > toTop) cpu.setInterruptFlag(irq);
    }
    return phaseCount(value, delta);
  };
}
