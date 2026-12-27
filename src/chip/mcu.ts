import { AVRClock, AVRIOPort, type AVRPortConfig, AVRTimer, AVRUSART, CPU, avrInstruction, clockConfig } from 'avr8js';
import { ATMEGA1284P, portA, portB, portC, portD, timer0, timer1, timer2, timer3, usart0 } from './atmega1284p';
import { CaptureFilters, installInputCapture } from './input-capture';
import { createTimer } from './timer';

export type PortName = 'A' | 'B' | 'C' | 'D';

const MCUCR = 0x55;
const JTD = 0x80;

// avr8js 0.21.1 keeps a sorted queue. tick() handles at most one event
// before interrupt arbitration. Several peripherals can be due together.
type ClockQueue = {
  nextClockEvent: { callback: () => void; cycles: number } | null;
};

// avr8js calls Tn/ICP listeners before committing PIN. Treat a CPU write or
// one electrical solution across all ports as a single sample. Count first,
// latch ICP second, then publish OC feedback with every PIN already committed.
class PinBatch {
  active = false;
  changed = false;
  readonly captures: (() => void)[] = [];
  readonly outputs: (() => void)[] = [];

  constructor(private readonly publish: () => void) {}

  run<T>(write: () => T): T {
    if (this.active) return write();
    this.active = true;
    let changed = false;
    try {
      const result = write();
      while (this.captures.length || this.outputs.length) {
        while (this.captures.length) this.captures.shift()!();
        this.outputs.shift()?.();
      }
      changed = this.changed;
      return result;
    } finally {
      this.captures.length = this.outputs.length = 0;
      this.changed = this.active = false;
      if (changed) this.publish();
    }
  }
}

class BoardPort extends AVRIOPort {
  constructor(cpu: CPU, config: AVRPortConfig, private readonly batch: PinBatch) {
    super(cpu, config);
    this.addListener(() => { batch.changed = true; });
    // All three register hooks enter updatePinRegister directly, bypassing setPin.
    for (const address of [config.PORT, config.DDR, config.PIN]) {
      const write = cpu.writeHooks[address];
      cpu.writeHooks[address] = (...args) => batch.run(() => write(...args));
    }
  }

  override setPin(bit: number, high: boolean) {
    if (this.batch.active) super.setPin(bit, high);
    else this.batch.run(() => super.setPin(bit, high));
  }

  override timerOverridePin(...args: Parameters<AVRIOPort['timerOverridePin']>) {
    const write = () => super.timerOverridePin(...args);
    if (this.batch.active) this.batch.outputs.push(write);
    else this.batch.run(write);
  }
}

/**
 * One ATmega1284P: CPU, ports A–D, timers 0–3, USART0 and the clock prescaler.
 * Simulated time advances only with executed CPU cycles, never with wall-clock time.
 */
export class Mcu1284P {
  readonly cpu: CPU;
  readonly ports: Record<PortName, AVRIOPort>;
  readonly timers: AVRTimer[];
  readonly usart0: AVRUSART;
  readonly clock: AVRClock;
  /** Oscillator frequency before CLKPR. */
  readonly frequency: number;
  private clockOffset = 0;
  private boardDeadline = Infinity;
  private readonly filters = new CaptureFilters();
  private readonly pins = new PinBatch(() => this.signalChange());
  private inClock = false;
  private pinsChanged = false;
  /** Absolute oscillator deadline, independent of instruction length and CLKPR. */
  inputDeadline = Infinity;
  /** Power, RESET and electrical faults run even between divided I/O clocks. */
  circuitDeadline = Infinity;
  private circuitTime?: number;
  onSignals?: (pinsChanged: boolean, sampleDue: boolean) => void;

  constructor(flash: Uint8Array, frequency: number = ATMEGA1284P.defaultFrequency) {
    if (flash.length > ATMEGA1284P.flashBytes) {
      throw new Error(`Program is ${flash.length} bytes, larger than the ${ATMEGA1284P.flashBytes}-byte flash.`);
    }
    const progMem = new Uint16Array(ATMEGA1284P.flashBytes / 2);
    new Uint8Array(progMem.buffer).set(flash);
    this.frequency = frequency;
    this.cpu = new CPU(progMem, ATMEGA1284P.sramBytes);
    this.ports = {
      A: new BoardPort(this.cpu, portA, this.pins),
      B: new BoardPort(this.cpu, portB, this.pins),
      C: new BoardPort(this.cpu, portC, this.pins),
      D: new BoardPort(this.cpu, portD, this.pins),
    };
    this.timers = [timer0, timer1, timer2, timer3].map((cfg) => createTimer(this.cpu, cfg));
    const afterCount = (capture: () => void) => this.pins.captures.push(capture);
    installInputCapture(this.cpu, this.timers[1], timer1, this.ports.D, 6, this.filters, afterCount);
    installInputCapture(this.cpu, this.timers[3], timer3, this.ports.B, 5, this.filters, afterCount);
    this.usart0 = new AVRUSART(this.cpu, usart0, frequency);
    this.clock = new AVRClock(this.cpu, frequency, clockConfig);

    // Let avr8js enforce the timed write. Keep elapsed oscillator ticks
    // continuous when the number of ticks per CPU cycle changes.
    const clkpr = this.cpu.writeHooks[clockConfig.CLKPR];
    this.cpu.writeHooks[clockConfig.CLKPR] = (...args) => {
      const before = this.boardCycles;
      const result = clkpr(...args);
      this.clockOffset = before - this.cpu.cycles * this.clock.prescaler;
      // avr8js 0.21.1 caches the frequency used to report the baud rate.
      (this.usart0 as unknown as { freqHz: number }).freqHz = this.clock.frequency;
      return result;
    };

    // ATmega1284P §11.12.2. Only JTD needs this timed pair. Rewriting the
    // current value cancels a pending change. A late write starts a new pair.
    const cpu = this.cpu;
    let confirmBy = -1;
    cpu.writeHooks[MCUCR] = (value, old) => {
      const change = (value ^ old) & JTD;
      if (change && cpu.cycles > confirmBy) {
        confirmBy = cpu.cycles + 4;
        cpu.data[MCUCR] = (value & ~JTD) | (old & JTD);
      } else {
        confirmBy = -1;
        cpu.data[MCUCR] = value;
        if (change) this.signalChange();
      }
      return true;
    };
  }

  /** The lab board is modelled with the JTAGEN fuse programmed. */
  get jtagEnabled(): boolean {
    return (this.cpu.data[MCUCR] & JTD) === 0;
  }

  get boardCycles(): number {
    return this.circuitTime ?? this.clockOffset + this.cpu.cycles * this.clock.prescaler;
  }

  get onIoClock(): boolean {
    return this.circuitTime === undefined;
  }

  /** Simulated time in seconds since reset. */
  get seconds(): number {
    return this.boardCycles / this.frequency;
  }

  sampleInputs(write: () => void) {
    this.pins.run(write);
  }

  /** Register writes outside a peripheral clock are immediately observable.
   * During that clock, let all compare channels and counters finish first. */
  signalChange() {
    if (this.inClock) this.pinsChanged = true;
    else this.onSignals?.(true, false);
  }

  /** The instruction has already executed. Visit peripheral deadlines in time
   * order so a pulse wholly inside it still has its physical width. Use the
   * event clock for GPIO feedback, capture, and the next scheduled event. */
  private drainEvents(end: number) {
    const cpu = this.cpu;
    const queue = cpu as unknown as ClockQueue;
    if ((!queue.nextClockEvent || queue.nextClockEvent.cycles > end) && this.filters.next > end &&
        Math.min(this.inputDeadline, this.circuitDeadline) > this.boardCycles) return;
    for (;;) {
      // Sample analog inputs on the first I/O clock at or after the crossing.
      const input = this.inputDeadline === Infinity ? Infinity :
        Math.ceil((this.inputDeadline - this.clockOffset) / this.clock.prescaler);
      const deadline = this.circuitDeadline;
      const circuit = deadline === Infinity ? Infinity :
        Math.ceil((deadline - this.clockOffset) / this.clock.prescaler);
      const at = Math.min(input, circuit, this.filters.next, queue.nextClockEvent?.cycles ?? Infinity);
      if (at > end) break;
      if (circuit === at && deadline < this.clockOffset + at * this.clock.prescaler) {
        this.circuitDeadline = Infinity;
        this.circuitTime = deadline;
        try {
          this.onSignals?.(false, true);
        } finally {
          this.circuitTime = undefined;
        }
        continue;
      }
      cpu.cycles = at;
      this.inClock = true;
      if (at === this.filters.next) this.filters.flush(at);
      while (queue.nextClockEvent?.cycles === at) {
        const { callback } = queue.nextClockEvent;
        cpu.clearClockEvent(callback);
        callback();
      }
      this.inClock = false;
      if (input === at || circuit === at || this.pinsChanged) {
        const changed = this.pinsChanged;
        this.pinsChanged = false;
        if (input === at) this.inputDeadline = Infinity;
        if (circuit === at) this.circuitDeadline = Infinity;
        this.onSignals?.(changed, input === at || circuit === at);
      }
    }
    cpu.cycles = end;
  }

  private step() {
    const cpu = this.cpu;
    avrInstruction(cpu);
    const end = cpu.cycles;
    this.drainEvents(end);
    // Arbitrate just once at the instruction boundary. avrInterrupt itself
    // advances the clock, so also retire edges during interrupt entry.
    cpu.tick();
    if (cpu.cycles !== end) this.drainEvents(cpu.cycles);
  }

  /** Execute instructions until at least `cycles` more CPU cycles have elapsed. */
  run(cycles: number): void {
    const end = this.cpu.cycles + cycles;
    const cpu = this.cpu;
    while (cpu.cycles < end) this.step();
  }

  /** Execute to an oscillator deadline, even if the program changes CLKPR mid-run. */
  runBoardCycles(ticks: number): void {
    this.boardDeadline = this.boardCycles + ticks;
    while (this.boardCycles < this.boardDeadline) this.step();
  }

  /** A peripheral callback may create a nearer deadline during an instruction. */
  limitBoardRun(deadline: number) {
    this.boardDeadline = Math.min(this.boardDeadline, deadline);
  }

  /** Run until `predicate` is true or `maxCycles` elapse. Returns true if the predicate was met. */
  runUntil(predicate: () => boolean, maxCycles: number): boolean {
    const end = this.cpu.cycles + maxCycles;
    const cpu = this.cpu;
    while (cpu.cycles < end) {
      if (predicate()) return true;
      this.step();
    }
    return predicate();
  }
}
