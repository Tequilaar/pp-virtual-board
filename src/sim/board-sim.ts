/**
 * Couples the ATmega1284P model with the breadboard circuit in 20 MHz oscillator ticks.
 *
 * The startup model requires VCC, at least one GND pin, a 20 MHz crystal on distinct XTAL nets,
 * RESET not pulled low and a program. AVCC, the second ground and load capacitors do not gate startup.
 *
 * Time-dependent parts:
 * - Capacitors: finish each interval before changing its drives. Use the exponential for a single
 *   linear RC mode and adaptive integration for coupled or switching networks.
 * - Mechanical contacts (push buttons, encoder A/B and push switch) bounce when they change, if enabled.
 * - The encoder turns one detent per request, producing its quadrature contact sequence over time.
 * - Servos measure the pulse width on their signal line and move towards the commanded angle.
 */
import { PinState } from 'avr8js';
import { chargeResponse, type Interval } from '../circuit/transient';
import {
  Circuit, type ChargeNetwork, type ExternalDrive, FUSE_LIMIT_A, LED_LIMIT_A, PIN_LIMIT_A, type PinMode, type Solution, V_IH, V_IL, VCC_MIN,
} from '../circuit/circuit';
import { BOARD_HZ as FREQ, BOARD_MHZ, cyclesFromUs as us, cyclesFromMs as ms, cyclesToUs } from '../clock';
import { Hd44780, type LcdViolation } from '../lcd/hd44780';
import { LCD_PINS, type Part, partLegs } from '../circuit/parts';
import { Mcu1284P, type PortName } from '../chip/mcu';
import { Motor, type GateReading } from './motor';

export { FREQ, us as cyclesFromUs, ms as cyclesFromMs };
const PORTS: PortName[] = ['A', 'B', 'C', 'D'];
const jtagPin = (port: PortName, bit: number) => port === 'C' && bit >= 2 && bit <= 5;
const CHUNK = 1_000;
/** Most DC solutions kept (one per combination of pin states). */
const CACHE_SIZE = 4096; // ~2 kB per solution → at most ~8 MB
/** Warnings are re-evaluated at most every 1 ms of simulated time during pin activity. */
const WARN_INTERVAL = ms(1);
/** Display recent overloads for several frames, including short pulses between UI samples. */
const PIN_PEAK_HOLD = ms(250);
/** Transient step while capacitors charge: 10 µs. */
const STEP = us(10);
/** Teaching model, not a component trip curve. A wire across the supply still trips immediately. */
export const FUSE_DELAY_CYCLES = us(100);

/**
 * Input switching thresholds with hysteresis (Schmitt trigger). Typical values at VCC = 5 V; the datasheet
 * only guarantees VIL ≤ 1.5 V reads low and VIH ≥ 3.0 V reads high.
 */
export const VT_RISE = 2.6;
export const VT_FALL = 2.2;

/** Longest contact bounce we generate: push buttons, encoder A/B (datasheet: ≤ 3 ms), encoder switch (< 10 ms). */
export const BOUNCE = { button: ms(3), encoder: ms(1.5), encoderSwitch: ms(4) };
/** Longest single bounce spike (typical, not from a datasheet): push buttons 100 µs, encoder contacts 5 µs. */
export const SPIKE = { button: us(100), encoder: us(5) };
/** Duration of one encoder detent when turned by hand. */
export const DETENT_CYCLES = ms(30);

/** Reference servo: 2.5 ms = 0° (full left), 0.5 ms = 180° (full right), 20 ms period. */
export const SERVO = { minUs: 500, maxUs: 2500, degPerSecond: 600, holdMs: 100 };

/**
 * Start-up delay from power-on (or RESET release) to the first instruction with an external crystal:
 * 16K CK + 14 CK + 65 ms (datasheet, CKSEL crystal, SUT=11). The board's fuse values are an assumption;
 * 65 ms is the slow setting, 4.1 ms the other common one.
 */
export const STARTUP_CYCLES = 16_384 + 14 + ms(65);

export interface ServoState {
  angle: number;
  target: number;
  lastPulseUs: number | null;
  lastPulseAt: number;
  highSince: number | null;
  powered: boolean;
}

export interface BoardStatus {
  powered: boolean;
  oscillator: boolean;
  inReset: boolean;
  programLoaded: boolean;
  /** Conditions to run are met but the start-up delay has not elapsed yet. */
  starting: boolean;
  running: boolean;
  fuseBlown: boolean;
}

interface ScheduledEvent {
  at: number;
  fn: () => void;
  owner?: string;
  bounce?: { key: string; closed: boolean };
}

/** Small seeded PRNG so bounce patterns are reproducible in tests. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class BoardSim {
  circuit: Circuit;
  mcu: Mcu1284P | null = null;
  private flash: Uint8Array | null = null;
  private idleCycles = 0;
  private cpuOffset = 0;
  private bounceEnabled = true;
  /** Delay from power-on/RESET release to the first instruction (see STARTUP_CYCLES). */
  startupCycles = STARTUP_CYCLES;
  private pendingStart: number | null = null;
  private rng = mulberry32(1);
  private events: ScheduledEvent[] = [];
  /** Drives that have actually been held since the last accepted charge sample. */
  private transient?: ReturnType<typeof chargeResponse> & {
    at: number; target: Solution; idle: boolean; predicted?: Interval;
  };
  private gateDue = Infinity;
  private circuitDue = Infinity;
  private fuseDue: number | null = null;
  readonly servos = new Map<string, ServoState>();
  readonly motors = new Map<string, Motor>();
  readonly photogates = new Map<string, GateReading>();
  /** Detents turned so far per encoder (positive = clockwise), for drawing the knob. */
  readonly encoderDetents = new Map<string, number>();
  private encoderBusyUntil = new Map<string, number>();
  /** Current warnings by code, e.g. "floating:PD3" → English message. */
  readonly warnings = new Map<string, string>();
  /** Values behind each warning (pin, current, …) so the UI can word it in any language. */
  readonly warningParams = new Map<string, Record<string, string>>();
  private readonly pinPeaks = new Map<string, { amps: number; at: number }[]>();
  status: BoardStatus = { powered: false, oscillator: false, inReset: false, programLoaded: false, starting: false, running: false, fuseBlown: false };
  private solution!: Solution; // assigned by the first update, before any cycles elapse
  private readonly cache = new Map<string, Solution>();
  private readonly stationary = new WeakMap<Solution, { charge: Map<string, number>; held: Solution }>();
  private readonly levels = new Map<string, boolean>();
  private readonly midBandSince = new Map<string, number>();
  private ledCharge = new Map<string, number>();
  private chargeStart = 0;
  private lastAccumulate = 0;
  /** HD44780 controllers of the LCD modules on the board, by part id. */
  readonly lcds = new Map<string, Hd44780>();
  private lcdLevels = new Map<string, boolean>();
  /** Drivers outside the MCU (LCD data outputs) for the next solve. */
  private extras: ExternalDrive[] = [];

  constructor(parts: Part[], flash?: Uint8Array, options: { bounce?: boolean; startupCycles?: number } = {}) {
    if (options.bounce !== undefined) this.bounce = options.bounce;
    if (options.startupCycles !== undefined) this.startupCycles = options.startupCycles;
    this.circuit = new Circuit(parts);
    if (flash) this.flash = flash;
    this.update();
  }

  /** Simulated time in oscillator ticks since the board was created. */
  get cycles(): number {
    return this.mcu ? this.mcu.boardCycles + this.cpuOffset : this.idleCycles;
  }

  // ---------------------------------------------------------------- user actions

  /**
   * Change the wiring while the board keeps running, as on a real breadboard: the chip keeps its
   * state if it still has power, clock and RESET high afterwards.
   */
  replaceParts(parts: Part[]) {
    this.finishInterval(this.cycles);
    this.accumulate();
    // Load changes (e.g. replacing a resistor on the same strips) invalidate
    // old current peaks even when the input pads keep their logic history.
    this.pinPeaks.clear();
    const old = this.circuit;
    const next = new Circuit(parts);
    // Keep state only for components present on both boards, including internal LCD parts.
    const kinds = new Map(next.parts.map((p) => [p.id, p.kind]));
    const kept = new Set(old.parts.filter((p) => kinds.get(p.id) === p.kind).map((p) => p.id));
    const keepContact = (key: string) => kept.has(key.split(':', 1)[0]);
    for (const k of old.closed) if (keepContact(k)) next.closed.add(k);
    for (const id of old.burntLeds) if (kept.has(id)) next.burntLeds.add(id);
    for (const [id, v] of old.capV) if (kept.has(id)) next.capV.set(id, v);
    next.redistributeCharge();
    for (const map of [this.servos, this.motors, this.photogates, this.encoderDetents, this.encoderBusyUntil, this.lcds, this.ledCharge]) {
      for (const id of map.keys()) if (!kept.has(id)) map.delete(id);
    }
    // A re-plugged lead has no previous logic level on its new net.
    for (const gate of this.partsOf('photogate')) {
      const nextGate = parts.find(p => p.id === gate.id);
      if (nextGate?.kind === 'photogate' && (gate.signal !== nextGate.signal ||
          gate.gnd !== nextGate.gnd || gate.vcc !== nextGate.vcc)) this.photogates.delete(gate.id);
    }
    for (const key of this.lcdLevels.keys()) if (!keepContact(key)) this.lcdLevels.delete(key);
    this.events = this.events.filter((e) => e.owner === undefined || kept.has(e.owner));
    if (parts.some((p) => p.kind === 'power' && kept.has(p.id))) {
      next.switchOn = old.switchOn;
      next.fuseBlown = old.fuseBlown;
    } else this.fuseDue = null;
    if (!parts.some((p) => p.kind === 'mcu' && kept.has(p.id))) {
      this.stopChip();
      this.pendingStart = null;
    }
    this.circuit = next;
    this.extras = this.lcdDrives(this.cycles);
    this.transient = undefined;
    this.cache.clear();
    for (const pin of this.levels.keys()) {
      if (this.mcu && old.samePinNet(next, pin)) continue;
      this.levels.delete(pin);
      this.midBandSince.delete(pin);
    }
    this.update();
  }

  replaceFuse() {
    this.finishInterval(this.cycles);
    this.fuseDue = null;
    this.circuit.fuseBlown = false;
    this.cache.clear();
    this.update();
  }

  loadProgram(flash: Uint8Array) {
    this.finishInterval(this.cycles);
    this.flash = flash;
    for (const lcd of this.lcds.values()) lcd.violations.clear();
    this.stopChip(); // like reflashing: the chip restarts
    this.pendingStart = null;
    this.update();
  }

  setSwitch(on: boolean) {
    if (this.circuit.switchOn === on) return;
    this.finishInterval(this.cycles);
    this.circuit.switchOn = on;
    this.cache.clear();
    this.update();
  }

  get bounce() {
    return this.bounceEnabled;
  }

  set bounce(enabled: boolean) {
    this.bounceEnabled = enabled;
    if (enabled) return;
    // Turning bounce off mid-spike must settle the contact at its requested state.
    const pending = new Set(this.events.map((e) => e.bounce));
    this.events = this.events.filter((e) => !e.bounce);
    for (const target of pending) if (target) this.applyContact(target.key, target.closed);
  }

  /** While paused the UI settles the contact immediately, without queueing future spikes. */
  setButton(id: string, pressed: boolean, immediate = false) {
    this.setContact(id, pressed, immediate ? 0 : BOUNCE.button, SPIKE.button);
  }

  /** Press or release the encoder's push switch. */
  setEncoderSwitch(id: string, pressed: boolean, immediate = false) {
    this.setContact(`${id}:SW`, pressed, immediate ? 0 : BOUNCE.encoderSwitch, SPIKE.button);
  }

  /**
   * Turn the encoder by one detent (+1 clockwise, −1 counter-clockwise). A is open at every detent and
   * there is one full A pulse per detent, B shifted by a quarter period (datasheet fig. 1):
   *   clockwise:          A closes, B closes, A opens, B opens  → B closed (low) when A opens
   *   counter-clockwise:  B closes, A closes, B opens, A opens  → B open (high) when A opens
   * Usual decoding: on a rising edge of A, B high = turned left.
   * Requests queue up, so several quick turns play one after another.
   */
  turnEncoder(id: string, dir: 1 | -1, detentCycles = DETENT_CYCLES) {
    if (!this.partsOf('encoder').some((p) => p.id === id)) return;
    const start = Math.max(this.cycles, this.encoderBusyUntil.get(id) ?? 0);
    const [first, second] = dir > 0 ? ['A', 'B'] : ['B', 'A'];
    const q = detentCycles / 4;
    const edge = (at: number, contact: string, closed: boolean) =>
      this.scheduleAt(start + at, () => this.setContact(`${id}:${contact}`, closed, BOUNCE.encoder, SPIKE.encoder), id);
    edge(0.1 * detentCycles, first, true);
    edge(q, second, true);
    edge(2 * q, first, false);
    edge(3 * q, second, false);
    this.scheduleAt(start + detentCycles, () => this.encoderDetents.set(id, (this.encoderDetents.get(id) ?? 0) + dir), id);
    this.encoderBusyUntil.set(id, start + detentCycles);
  }

  // ---------------------------------------------------------------- time

  private yieldRequested?: () => boolean;

  /** A caller with a frame budget may yield after a completed instruction
   * or board event. No physical time passes while execution is suspended. */
  run(cycles: number, shouldYield?: () => boolean) {
    this.yieldRequested = shouldYield;
    try {
      this.runUntil(this.cycles + cycles);
    } finally {
      this.yieldRequested = undefined;
    }
  }

  private runUntil(end: number) {
    while (this.cycles < end) {
      let target = Math.min(end, this.cycles + CHUNK, this.gateDue, this.circuitDue);
      if (this.events.length) target = Math.min(target, Math.max(this.events[0].at, this.cycles + 1));
      if (this.transient && !this.transient.idle) target = Math.min(target, this.transient.at + STEP);
      if (this.fuseDue !== null) target = Math.min(target, this.fuseDue);
      this.advance(Math.max(1, target - this.cycles));
      if (this.cycles >= this.circuitDue) this.update();
      if (this.fuseDue !== null && this.cycles >= this.fuseDue) this.update();
      if (this.cycles >= this.gateDue && this.advanceMotors(this.cycles)) this.update();
      while (this.events.length && this.events[0].at <= this.cycles) this.events.shift()!.fn();
      if (this.transient && !this.transient.idle && this.cycles - this.transient.at >= STEP) this.update();
      if (this.servos.size) this.moveServos();
      if (this.yieldRequested?.()) break;
    }
    for (const motor of this.motors.values()) motor.advance(this.cycles);
    this.moveServos();
    this.accumulate();
    if (this.lastWarnAt < this.cycles) {
      this.lastWarnAt = this.cycles;
      // Quiet tails skip periodic solves. Refresh diagnostics at the actual
      // observation time without accepting a charge step or moving a deadline.
      const live = this.transient?.idle ? this.currentSolution() : this.solution;
      if (live !== this.solution) this.recordPinPeaks(live, this.cycles);
      this.checkWarnings(live, this.status.powered);
    }
  }

  private advance(n: number) {
    const mcu = this.mcu;
    if (mcu) mcu.runBoardCycles(n);
    else this.idleCycles += n;
  }

  private scheduleAt(at: number, fn: () => void, owner?: string, bounce?: ScheduledEvent['bounce']) {
    const ev = { at: Math.round(at), fn, owner, bounce };
    const i = this.events.findIndex((e) => e.at > ev.at);
    if (i < 0) this.events.push(ev);
    else this.events.splice(i, 0, ev);
  }

  /**
   * Set a contact. With bounce enabled the contact takes the new state at once and then, during the bounce
   * window, briefly flips back a few times (spikes of `spike` cycles at most), ending in the requested state.
   */
  private setContact(key: string, closed: boolean, bounceMax: number, spike = bounceMax / 10) {
    const owner = key.split(':', 1)[0];
    if (!this.partsOf(key.includes(':') ? 'encoder' : 'button').some((p) => p.id === owner)) return;
    // Supersede only this contact's old spikes, never future encoder edges or other switches.
    this.events = this.events.filter((e) => e.bounce?.key !== key);
    this.applyContact(key, closed);
    if (!this.bounce || bounceMax === 0) return;
    const target = { key, closed };
    const now = this.cycles;
    const n = 2 + Math.floor(this.rng() * 5); // 2–6 spikes
    for (let i = 0; i < n; i++) {
      const at = now + 1 + this.rng() * (bounceMax - spike);
      const len = Math.max(1, (0.2 + 0.8 * this.rng()) * spike);
      this.scheduleAt(at, () => this.applyContact(key, !closed), owner, target);
      this.scheduleAt(at + len, () => this.applyContact(key, closed), owner, target);
    }
  }

  private applyContact(key: string, closed: boolean) {
    if (closed === this.circuit.closed.has(key)) return;
    this.finishInterval(this.cycles);
    if (closed) this.circuit.closed.add(key);
    else this.circuit.closed.delete(key);
    this.cache.clear();
    this.update();
  }

  // ---------------------------------------------------------------- outputs

  ledCurrent(id: string): number {
    return this.currentSolution().ledCurrent.get(id) ?? 0;
  }

  /** Average LED current (A) since the previous call: what the eye sees for a blinking/PWM LED. */
  takeLedAverage(): Map<string, number> {
    this.accumulate();
    const now = this.cycles;
    const span = now - this.chargeStart;
    const out = new Map<string, number>();
    // A frame can end inside an uncommitted interval. Credit its prefix
    // once, then subtract that prefix when the whole interval is accepted.
    const t = this.transient;
    const prefix = t && now > t.at ? t.integrate(this.solution, (now - t.at) / FREQ) : undefined;
    const carry = new Map<string, number>();
    for (const [id, q] of prefix?.charge ?? []) {
      this.ledCharge.set(id, (this.ledCharge.get(id) ?? 0) + q * FREQ);
      carry.set(id, -q * FREQ);
    }
    for (const [id, q] of this.ledCharge) out.set(id, span > 0 ? Math.max(0, q / span) : this.ledCurrent(id));
    this.ledCharge = carry;
    this.chargeStart = now;
    return out;
  }

  private currentSolution() {
    // A meter read between events must not introduce another integration step.
    const t = this.transient;
    return t && this.cycles > t.at ? this.sampleCharge(this.cycles - t.at) : this.solution;
  }

  netVoltage(hole: string): number | undefined {
    return this.netV(this.currentSolution(), this.circuit.net(hole));
  }

  /** True while capacitor voltages still need periodic circuit updates. */
  get settling(): boolean {
    return !!this.transient && !this.transient.idle;
  }

  private accumulate() {
    const now = this.cycles;
    const dt = now - this.lastAccumulate;
    if (this.transient) return;
    if (dt > 0) for (const [id, i] of this.solution.ledCurrent) this.ledCharge.set(id, (this.ledCharge.get(id) ?? 0) + i * dt);
    // A steady drive may have lasted a long time without another solve.
    if (dt > 0 && this.pinPeaks.size) this.recordPinPeaks(this.solution, now);
    this.lastAccumulate = now;
  }

  // ---------------------------------------------------------------- circuit evaluation

  private pinDrives(): Map<string, PinMode> {
    const drives = new Map<string, PinMode>();
    const mcu = this.mcu;
    if (!mcu) return drives;
    const jtag = mcu.jtagEnabled;
    for (const L of PORTS) {
      for (let bit = 0; bit < 8; bit++) {
        const name = `P${L}${bit}`;
        if (jtag && jtagPin(L, bit)) continue;
        const s = mcu.ports[L].pinState(bit);
        drives.set(name, s === PinState.High ? 'high' : s === PinState.Low ? 'low' : s === PinState.InputPullUp ? 'pullup' : 'input');
      }
    }
    return drives;
  }

  /** Cache key for the current electrical state: pin drive codes + external drivers. */
  private driveKey(): string {
    const mcu = this.mcu;
    let key = '';
    if (mcu) {
      const jtag = mcu.jtagEnabled;
      for (const L of PORTS) {
        const port = mcu.ports[L];
        for (let bit = 0; bit < 8; bit++) {
          if (jtag && jtagPin(L, bit)) key += 'j';
          else key += port.pinState(bit);
        }
      }
    }
    for (const x of this.extras) key += `|${x.hole}${x.high ? 1 : 0}`;
    if (this.photogates.size) {
      key += '/';
      for (const p of this.partsOf('photogate')) key += this.circuit.illuminated.has(p.id) ? '1' : '0';
    }
    return key;
  }

  /** DC solution for the current drives, from a small LRU cache (at most CACHE_SIZE entries). */
  private solveCached(drives: Map<string, PinMode>, key = this.driveKey()): Solution {
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key); // most recently used goes to the end
      this.cache.set(key, cached);
      return cached;
    }
    const sol = this.circuit.solve(drives, undefined, this.extras);
    this.cache.set(key, sol);
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
    return sol;
  }

  /** Apply changed drives at zero elapsed time. The DC target is only a prediction. */
  private solveInstant(pins: Map<string, PinMode>, now: number, key?: string): Solution {
    const target = this.solveCached(pins, key);
    // Load capacitors on high-impedance pins often remain at rest for
    // millions of port writes. Reuse a held solve only for identical charge.
    const saved = this.stationary.get(target);
    if (saved && saved.charge.size === this.circuit.capV.size &&
        [...saved.charge].every(([id, v]) => this.circuit.capV.get(id) === v)) {
      this.transient = undefined;
      return saved.held;
    }
    if (!target.floatingCharge && !this.capsDisagree(target, 1e-9)) {
      this.transient = undefined;
      return target;
    }
    const response = chargeResponse(this.circuit, pins, this.extras, target, STEP / FREQ);
    if (!response.moving) this.stationary.set(target, { charge: new Map(this.circuit.capV), held: response.held });
    this.transient = response.moving ? { at: now, target, ...response, idle: false } : undefined;
    return response.held;
  }

  private sampleCharge(ticks: number) {
    const t = this.transient!;
    return ticks === STEP && t.predicted ? t.predicted.end : t.sample(ticks / FREQ);
  }

  /** Integrate up to an edge with the OLD sources. A GPIO callback already sees the new
   * port, so it must use the saved pins. Call before mutating contacts or topology, too.
   * An unchanged circuit can publish the elapsed solution directly. */
  private finishInterval(now: number): Solution | undefined {
    const t = this.transient;
    let sol: Solution | undefined;
    if (t && now > t.at) {
      // One instruction can straddle a deadline, especially with CLKPR enabled.
      while (t.at < now) {
        const dt = t.idle ? now - t.at : Math.min(now - t.at, STEP);
        const interval: Interval = dt === STEP && t.predicted ? t.predicted :
          t.integrate(sol ?? this.solution, dt / FREQ);
        for (const [id, q] of interval.charge) {
          this.ledCharge.set(id, (this.ledCharge.get(id) ?? 0) + q * FREQ);
        }
        for (const [pin, peak] of interval.peaks) {
          this.recordPeak(pin, peak.amps, t.at + Math.round(peak.seconds * FREQ));
        }
        sol = interval.end;
        // A pin can have been driving for the entire quiet interval, even
        // if the next event releases it before another frame is displayed.
        if (t.idle) this.recordPinPeaks(sol, t.at + dt);
        t.at += dt;
        this.lastAccumulate = t.at;
        t.predicted = undefined;
        t.accept(sol, dt / FREQ);
        const change = this.commitCapacitors(sol);
        if (!t.numerical.size && change < 1e-3 && !this.capsDisagree(t.target, 0.002)) {
          if (!t.taus.size || !this.capsDisagree(t.target, 1e-9)) {
            this.transient = undefined;
            break;
          }
          // Stop periodic solves only. The analytical deadlines below remain
          // armed, including for LEDs on a board without a running MCU.
          t.idle = !this.pendingTransition(sol, t.limit());
        }
      }
    }
    // A load removed exactly at the trip deadline has sustained the full interval.
    // Commit the charge delivered up to cutoff before opening the supply.
    if (sol || (this.fuseDue !== null && now >= this.fuseDue)) {
      const last = sol ?? this.solution;
      if (this.applyDamage(last, now)) {
        this.recordPinPeaks(last, now);
        this.transient = undefined;
        return;
      }
    }
    return sol;
  }

  /** Apply faults only to the actual solution. A damage event invalidates every cached drive state. */
  private applyDamage(sol: Solution, now: number): boolean {
    const c = this.circuit;
    let changed = false;
    const sustained = this.fuseDue !== null && now >= this.fuseDue && sol.supplyCurrent > FUSE_LIMIT_A;
    if (c.switchOn && !c.fuseBlown && (c.supply === c.ground || sustained)) {
      c.fuseBlown = true;
      changed = true;
    }
    for (const [id, current] of sol.ledCurrent) {
      if (current > LED_LIMIT_A) {
        c.burntLeds.add(id);
        changed = true;
      }
    }
    if (changed) this.cache.clear();
    return changed;
  }

  private commitCapacitors(sol: Solution): number {
    let maxChange = 0;
    for (const [id, v] of sol.capAcross) {
      maxChange = Math.max(maxChange, Math.abs(v - (this.circuit.capV.get(id) ?? 0)));
      this.circuit.capV.set(id, v);
    }
    return maxChange;
  }

  private capsDisagree(dc: Solution, tolerance: number): boolean {
    for (const [id, v] of dc.capAcross) if (Math.abs(v - (this.circuit.capV.get(id) ?? 0)) > tolerance) return true;
    return false;
  }

  private pendingTransition(sol: Solution, dc: Solution) {
    for (const [pin, i] of sol.pinCurrent) {
      const target = dc.pinCurrent.get(pin) ?? 0;
      if ((i > PIN_LIMIT_A) !== (target > PIN_LIMIT_A) || (i < -PIN_LIMIT_A) !== (target < -PIN_LIMIT_A)) return true;
    }
    for (const net of this.circuit.mcuPin.values()) {
      if (sol.floating[net] || dc.floating[net]) continue;
      const a = sol.v[net], b = dc.v[net];
      for (const threshold of [VT_RISE, VT_FALL, V_IL, V_IH, VCC_MIN]) {
        if ((a < threshold && b >= threshold) || (a > threshold && b <= threshold)) return true;
      }
    }
    return false;
  }

  private netV(sol: Solution, net: number | undefined): number | undefined {
    if (net === undefined || sol.floating[net] || !Number.isFinite(sol.v[net])) return undefined;
    return sol.v[net];
  }

  private startChip() {
    this.mcu = new Mcu1284P(this.flash!);
    this.cpuOffset = this.idleCycles;
    this.levels.clear();
    this.midBandSince.clear();
    const chip = this.mcu;
    chip.onSignals = (changed, due) => {
      if (this.mcu === chip) this.update(changed, due);
    };
  }

  private stopChip() {
    this.pinPeaks.clear();
    if (!this.mcu) return;
    this.idleCycles = this.cycles;
    this.mcu.inputDeadline = Infinity;
    this.mcu.circuitDeadline = Infinity;
    this.mcu.onSignals = undefined;
    this.mcu.limitBoardRun(this.mcu.boardCycles);
    this.mcu = null;
  }

  /** Re-evaluate the circuit after anything changed (pin writes, contacts, power) or a transient step. */
  private lastKey = '';
  private samplingInputs = false;
  private outputChanged = false;
  private lastWarnAt = -Infinity;

  /**
   * @param pinChange true when called because the program wrote a port: a write that does not change the
   *   electrical state returns at once, and warnings are re-checked at most every WARN_INTERVAL.
   */
  private update(pinChange = false, sampleDue = false) {
    if (this.samplingInputs) {
      this.outputChanged = true;
      return;
    }
    // T0, T1 and T3 may drive another input. Publish each set of outputs
    // only after every input in the previous solution has been latched.
    for (let pass = 0; pass < 32; pass++) {
      this.outputChanged = false;
      this.updateSignals(pinChange, sampleDue);
      if (!this.outputChanged) {
        if (this.mcu && this.transient?.numerical.size && this.yieldRequested?.()) {
          this.mcu.limitBoardRun(this.mcu.boardCycles);
        }
        return;
      }
      pinChange = true;
      sampleDue = false;
    }
    throw new Error('External clock feedback did not settle');
  }

  private updateSignals(pinChange: boolean, sampleDue: boolean) {
    this.accumulate();
    const now = this.cycles;
    const c = this.circuit;
    let key: string | undefined = this.driveKey();
    if (pinChange && key === this.lastKey) {
      if (!sampleDue) return;
      pinChange = false;
    }
    let elapsed = this.finishInterval(now);
    if (this.motors.size && this.advanceMotors(now)) {
      elapsed = undefined;
      key = undefined;
    }
    const drives = this.pinDrives();
    const oscillator = c.hasCrystal();
    let powered: boolean;
    let inReset: boolean;
    let sol: Solution;
    let lcdPasses = 0;
    // Releasing outputs or damaging a component changes the electrical solution at this instant.
    // Re-evaluate the same step before publishing status, advancing time or accepting a DC target.
    for (;;) {
      sol = !pinChange && elapsed ? elapsed : this.solveInstant(drives, now, key);
      elapsed = undefined;
      key = undefined;
      if (this.applyDamage(sol, now)) {
        // The current which caused the fault is real. Only the subsequent
        // steady solution loses it. Never sample predictive DC solves here.
        this.recordPinPeaks(sol, now);
        continue;
      }
      powered = sol.vccFed && (this.netV(sol, c.mcuPin.get('VCC')) ?? 0) > VCC_MIN && c.gndNets.includes(c.ground);
      const reset = this.netV(sol, c.mcuPin.get('RESET'));
      inReset = reset !== undefined && reset < V_IL; // floating RESET: internal pull-up keeps it high
      if (this.mcu && (!powered || !oscillator || inReset)) {
        this.stopChip();
        drives.clear();
        continue;
      }
      if (lcdPasses++ < 3 && this.syncLcds(sol, now)) continue;
      break;
    }
    if (sol.supplyCurrent > FUSE_LIMIT_A) this.fuseDue ??= now + FUSE_DELAY_CYCLES;
    else this.fuseDue = null;

    const canRun = powered && oscillator && !inReset && this.flash !== null;
    if (canRun && !this.mcu) {
      if (this.startupCycles <= 0) this.startChip();
      else if (this.pendingStart === null) {
        const at = now + this.startupCycles;
        this.pendingStart = at;
        this.scheduleAt(at, () => {
          if (this.pendingStart !== at) return;
          this.pendingStart = null;
          this.startChip();
          this.update();
        }, this.partsOf('mcu')[0].id);
      }
    } else if (!canRun) this.pendingStart = null;
    const running = this.mcu !== null;
    this.status = {
      powered,
      oscillator,
      inReset,
      programLoaded: this.flash !== null,
      starting: canRun && !running,
      running,
      fuseBlown: c.fuseBlown,
    };
    this.solution = sol;
    // Sample every accepted solution, including cached pin changes between warning refreshes.
    this.recordPinPeaks(sol, now);
    this.trackMotors(sol, now);
    this.lastKey = this.driveKey();
    this.gateDue = this.motors.size && this.photogates.size ? now + STEP : Infinity;
    // A port event can start a transient inside a much longer CPU run.
    if (this.mcu && (this.settling || this.fuseDue !== null)) {
      const due = Math.min(this.settling ? now + STEP : Infinity, this.fuseDue ?? Infinity);
      this.mcu.limitBoardRun(due - this.cpuOffset);
    }
    this.trackServos(sol, now);
    if (!pinChange || now - this.lastWarnAt >= WARN_INTERVAL) {
      this.lastWarnAt = now;
      this.checkWarnings(sol, powered);
    }
    if (this.mcu?.onIoClock) {
      this.samplingInputs = true;
      try {
        this.mcu.sampleInputs(() => this.feedInputs(sol));
      } finally {
        this.samplingInputs = false;
      }
    }
    if (!this.outputChanged) this.scheduleInputs(sol);
  }

  // ---------------------------------------------------------------- LCD

  /**
   * Feed each LCD controller its supply and input levels; update the data-line drivers.
   * Returns true when the drivers changed (the circuit must be solved again).
   */
  private syncLcds(sol: Solution, now: number): boolean {
    const lcdParts = this.partsOf('lcd');
    if (!lcdParts.length && !this.lcds.size && !this.extras.length) return false;
    let changed = false;
    const seen = new Set<string>();
    for (const p of lcdParts) {
      seen.add(p.id);
      let lcd = this.lcds.get(p.id);
      if (!lcd) {
        lcd = new Hd44780();
        this.lcds.set(p.id, lcd);
      }
      const hole = (name: (typeof LCD_PINS)[number]) => `${p.block}${p.row}${p.col + LCD_PINS.indexOf(name)}`;
      const v = (name: (typeof LCD_PINS)[number]) => this.netV(sol, this.circuit.net(hole(name)));
      const vdd = v('VDD');
      const vss = v('VSS');
      const supply = vdd !== undefined && vss !== undefined ? vdd - vss : 0;
      changed = lcd.setSupply(supply, now) || changed;
      // HD44780 inputs: VIH ≥ 2.2 V, VIL ≤ 0.6 V; keep the previous level in between.
      const level = (name: (typeof LCD_PINS)[number]) => {
        const key = `${p.id}:${name}`;
        const x = v(name);
        let l = this.lcdLevels.get(key) ?? false;
        if (x !== undefined && x >= 2.2) l = true;
        else if (x !== undefined && x <= 0.6) l = false;
        this.lcdLevels.set(key, l);
        return l;
      };
      let data = 0;
      for (let b = 0; b < 8; b++) if (level(`D${b}` as (typeof LCD_PINS)[number])) data |= 1 << b;
      const before = lcd.outputFrom;
      changed = lcd.setInputs({ rs: level('RS'), rw: level('RW'), e: level('E'), data }, now) || changed;
      if (lcd.outputFrom !== null && lcd.outputFrom !== before && lcd.outputFrom > now) {
        // The LCD responds after four oscillator ticks. Check each instruction
        // boundary during this short window, including a possible CLKPR write.
        const due = lcd.outputFrom;
        const chip = this.mcu;
        const refresh = () => {
          if (this.lcds.get(p.id) !== lcd || lcd.outputFrom !== due) return;
          if (chip && this.mcu === chip && this.cycles < due) chip.cpu.addClockEvent(refresh, 1);
          else if (chip && this.mcu === chip) chip.inputDeadline = chip.boardCycles;
          else this.update();
        };
        if (chip) chip.cpu.addClockEvent(refresh, 1);
        else this.scheduleAt(due, refresh, p.id);
      }
    }
    for (const id of [...this.lcds.keys()]) if (!seen.has(id)) this.lcds.delete(id);
    const next = this.lcdDrives(now);
    const same = next.length === this.extras.length && next.every((x, i) => x.hole === this.extras[i].hole && x.high === this.extras[i].high);
    if (!same) this.extras = next;
    return !same || changed;
  }

  /**
   * Would the Atmel-ICE reach the chip through the programming header? Like avrdude, it needs target
   * power (VTref) and TCK/TMS/TDO/TDI/RST wired to PC2/PC3/PC4/PC5/RESET. Returns the problems found
   * (empty = programming works) or null if no header is on the board.
   */
  jtagCheck(): string[] | null {
    const header = this.circuit.parts.find((p) => p.kind === 'jtag');
    if (!header) return null;
    const legs = partLegs(header);
    const net = (pin: number) => (legs[`p${pin}`] ? this.circuit.net(legs[`p${pin}`]) : undefined);
    const problems: string[] = [];
    if (!this.status.powered) problems.push('power');
    const signals: [string, number, string][] = [
      ['TCK', 10, 'PC2'],
      ['TMS', 6, 'PC3'],
      ['TDO', 8, 'PC4'],
      ['TDI', 2, 'PC5'],
      ['RST', 5, 'RESET'],
    ];
    for (const [sig, pin, mcuPin] of signals) {
      const target = this.circuit.mcuPin.get(mcuPin);
      if (target === undefined || net(pin) !== target) problems.push(`${sig}-${mcuPin}`);
    }
    const vcc = this.circuit.mcuPin.get('VCC');
    if (vcc === undefined || net(7) !== vcc) problems.push('VCC-VCC');
    // The 8-pin plug has a single GND contact (pin 1); the header has two.
    for (const pin of [1, 9]) if (legs[`p${pin}`] && net(pin) !== this.circuit.ground) problems.push(`GND${pin}`);

    // Continuity alone also succeeds when two correctly wired signals are bridged.
    // Compare wire nets, not instantaneous voltages: a pull-up on RESET is fine.
    const positive = [this.circuit.supply, vcc, this.circuit.mcuPin.get('AVCC'), net(7)];
    const negative = [this.circuit.ground, ...this.circuit.gndNets, net(1), net(9)];
    for (const [i, [name, pin]] of signals.entries()) {
      const n = net(pin);
      if (n === undefined) continue;
      for (const [other, otherPin] of signals.slice(i + 1)) {
        if (n === net(otherPin)) problems.push(`short:${name}:${other}`);
      }
      if (positive.includes(n)) problems.push(`short:${name}:VCC`);
      if (negative.includes(n)) problems.push(`short:${name}:GND`);
    }
    return problems;
  }

  /**
   * What an LCD shows. Contrast follows VDD − VEE (EA: VEE 0…0.5 V gives full contrast; the drive voltage must
   * be roughly ≥ 4 V for readable characters — approximate, panel-dependent). Text is the HD44780's view;
   * nothing is visible without supply, with the display off, or without contrast.
   */
  lcdView(id: string) {
    const p = this.circuit.parts.find((x) => x.id === id && x.kind === 'lcd') as Extract<Part, { kind: 'lcd' }> | undefined;
    const lcd = this.lcds.get(id);
    if (!p || !lcd) return null;
    const v = (name: (typeof LCD_PINS)[number]) => this.netVoltage(`${p.block}${p.row}${p.col + LCD_PINS.indexOf(name)}`);
    const vdd = v('VDD');
    const vee = v('VEE');
    const drive = vdd === undefined || vee === undefined ? 0 : vdd - vee;
    const contrast = lcd.powered ? Math.max(0, Math.min(1, (drive - 3.0) / 1.0)) : 0;
    return {
      powered: lcd.powered,
      displayOn: lcd.powered && lcd.displayOn,
      contrast,
      lines: lcd.visible(),
      text: lcd.visible().map((line) => line.map((c) => (c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : c < 0 ? ' ' : '·')).join('')),
      cursor: lcd.cursorOn ? lcd.cursorCell() : null,
      blink: lcd.blinkOn ? lcd.cursorCell() : null,
      backlight: this.ledCurrent(`${id}:backlight`),
      controller: lcd,
    };
  }

  private lcdDrives(now: number): ExternalDrive[] {
    const out: ExternalDrive[] = [];
    for (const p of this.circuit.parts) {
      if (p.kind !== 'lcd') continue;
      const d = this.lcds.get(p.id)?.drive(now);
      if (!d) continue;
      for (let b = 0; b < 8; b++) {
        if (!(d.mask & (1 << b))) continue;
        // HD44780 outputs are weak (VOH 2.4 V at −0.205 mA): about 1 kΩ.
        out.push({ hole: `${p.block}${p.row}${p.col + 6 + b}`, high: (d.value & (1 << b)) !== 0, ohms: 1_000 });
      }
    }
    return out;
  }

  /** Drive the chip's input pins from the circuit voltages, with Schmitt-trigger hysteresis. */
  private feedInputs(sol: Solution) {
    const mcu = this.mcu!;
    const avccOk = (this.netV(sol, this.circuit.mcuPin.get('AVCC')) ?? 0) > 4.5;
    for (const L of PORTS) {
      for (let bit = 0; bit < 8; bit++) {
        const s = mcu.ports[L].pinState(bit);
        const name = `P${L}${bit}`;
        if (s === PinState.High || s === PinState.Low) {
          this.midBandSince.delete(name);
          continue;
        }
        const v = this.netV(sol, this.circuit.mcuPin.get(name));
        if (v !== undefined && v > V_IL && v < V_IH) {
          if (!this.midBandSince.has(name)) this.midBandSince.set(name, this.cycles);
        } else this.midBandSince.delete(name);
        const pullup = s === PinState.InputPullUp;
        let level = this.levels.get(name) ?? pullup;
        if (L === 'A' && !avccOk) {
          // Port A is supplied from AVCC; without it the input buffers are unpowered.
        } else if (v === undefined) {
          level = pullup ? true : level; // floating: an enabled pull-up wins, otherwise the level is undefined
        } else if (v >= VT_RISE) level = true;
        else if (v <= VT_FALL) level = false;
        this.levels.set(name, level);
        mcu.ports[L].setPin(bit, level);
      }
    }
  }

  /** Schedule critical loads on oscillator time, and GPIO samples on the
   * divided I/O clock. Predictions never change the actual circuit. */
  private scheduleInputs(sol: Solution) {
    const mcu = this.mcu;
    const t = this.transient;
    this.circuitDue = Infinity;
    if (mcu) {
      mcu.circuitDeadline = Infinity;
      mcu.inputDeadline = mcu.onIoClock ? Infinity : mcu.boardCycles;
    }
    if (!t) return;
    const c = this.circuit;
    const limit = t.limit();
    let critical = Infinity, input = Infinity;
    type Probe = (s: Solution) => boolean;
    const probes = new Map<ChargeNetwork, { io: boolean; test: Probe }[]>();
    const note = (io: boolean, ticks: number) => {
      if (io) input = Math.min(input, ticks);
      else critical = Math.min(critical, ticks);
    };
    const watch = (net: number | undefined, threshold: number, high: boolean, io: boolean,
        read: (s: Solution) => number | undefined, tau = net === undefined ? undefined : t.taus.get(net),
        group?: ChargeNetwork) => {
      const start = read(sol);
      if (start === undefined) return;
      const target = read(limit);
      if (tau && target !== undefined) {
        if (high ? target >= threshold : target <= threshold) return;
        const ticks = FREQ * tau * Math.log((start - target) / (threshold - target));
        if (ticks >= 0) note(io, Math.max(1, Math.ceil(ticks)));
        return;
      }
      if (!group && net !== undefined) {
        for (const g of t.numerical) if (g.nets.has(net)) { group = g; break; }
      }
      if (!group) return;
      let list = probes.get(group);
      if (!list) probes.set(group, list = []);
      list.push({ io, test: s => {
        const v = read(s);
        return v !== undefined && (high ? v <= threshold : v >= threshold);
      } });
    };
    const voltage = (pin: string, threshold: number, high: boolean, io: boolean) => {
      const net = c.mcuPin.get(pin);
      if (net !== undefined) watch(net, threshold, high, io, s => this.netV(s, net));
    };
    voltage('RESET', V_IL, !this.status.inReset, false);
    if (sol.vccFed) voltage('VCC', VCC_MIN, (this.netV(sol, c.mcuPin.get('VCC')) ?? 0) > VCC_MIN, false);
    if (c.supply !== undefined && c.switchOn && !c.fuseBlown) {
      watch(c.supply, FUSE_LIMIT_A, sol.supplyCurrent > FUSE_LIMIT_A, false, s => s.supplyCurrent);
    }
    for (const [id, tau] of t.ledTaus) {
      watch(undefined, LED_LIMIT_A, false, false, s => s.ledCurrent.get(id), tau);
    }
    for (const group of t.numerical) for (const id of group.leds) {
      watch(undefined, LED_LIMIT_A, false, false, s => s.ledCurrent.get(id), undefined, group);
    }
    if (mcu?.onIoClock) {
      const powered = (this.netV(sol, c.mcuPin.get('AVCC')) ?? 0) > 4.5;
      voltage('AVCC', 4.5, powered, true);
      for (const [name, level] of this.levels) {
        if (name[1] === 'A' && !powered) continue;
        const pin = mcu.ports[name[1] as PortName].pinState(Number(name[2]));
        if (pin !== PinState.High && pin !== PinState.Low) voltage(name, level ? VT_FALL : VT_RISE, level, true);
      }
    }

    // Visit accepted substeps once. Only the first crossing of each kind
    // matters. Refine within that bracket, never replay the entire prefix
    // for every subsequent sample that stays above the threshold.
    if (probes.size) {
      let last: ChargeNetwork | undefined, previous = 0;
      t.predicted = t.integrate(sol, STEP / FREQ, (group, seconds, state, withinStep) => {
        const list = probes.get(group);
        if (!list) return;
        if (group !== last) { last = group; previous = 0; }
        const end = Math.ceil(seconds * FREQ);
        for (const { io, test } of list) {
          const first = io ? input : critical;
          if (previous + 1 >= first || !test(state)) continue;
          let lo = previous, hi = Math.min(end, first);
          while (hi - lo > 1) {
            const mid = (lo + hi) >>> 1;
            if (test(withinStep(mid / FREQ))) hi = mid;
            else lo = mid;
          }
          note(io, hi);
        }
        previous = Math.floor(seconds * FREQ);
      });
      // Recheck the next interval even if there was no crossing in this one.
      critical = Math.min(critical, STEP);
    }
    // A single linear mode is valid all the way to its next crossing. A
    // quiet tail can sleep until that event even if it is many steps away.
    const horizon = t.idle ? Infinity : STEP;
    if (critical < Infinity) {
      this.circuitDue = t.at + Math.min(horizon, critical);
      if (mcu) mcu.circuitDeadline = this.circuitDue - this.cpuOffset;
    }
    if (mcu && input < Infinity) mcu.inputDeadline = t.at + Math.min(horizon, input) - this.cpuOffset;
  }

  // ---------------------------------------------------------------- motion

  /** Update rotor position before changing electrical drives. Only an optical
   * edge needs a new solve. Sampling is at most 10 µs apart plus one instruction. */
  private advanceMotors(now: number): boolean {
    for (const motor of this.motors.values()) motor.advance(now);
    this.gateDue = this.motors.size && this.photogates.size ? now + STEP : Infinity;
    const light = this.circuit.illuminated;
    let changed = false;
    for (const p of this.partsOf('photogate')) {
      const on = this.motors.get(p.motor)?.illuminated(p.slots) ?? false;
      if (on === light.has(p.id)) continue;
      if (!changed) this.finishInterval(now);
      if (on) light.add(p.id);
      else light.delete(p.id);
      changed = true;
    }
    return changed;
  }

  private trackMotors(sol: Solution, now: number) {
    for (const p of this.partsOf('motor')) {
      let motor = this.motors.get(p.id);
      if (!motor) this.motors.set(p.id, motor = new Motor(now));
      const a = this.circuit.net(p.a)!, b = this.circuit.net(p.b)!;
      const dv = sol.v[a] - sol.v[b];
      motor.volts = !sol.floating[a] && !sol.floating[b] && Math.abs(dv) > 0.001 ? dv : 0;
      motor.braking = a === b || (!motor.volts && sol.drivenOutputs.has(a) && sol.drivenOutputs.has(b));
    }
    for (const p of this.partsOf('photogate')) {
      const { powered, sinking, short } = sol.gates.get(p.id)!;
      const signal = this.netV(sol, this.circuit.net(p.signal));
      const illuminated = this.circuit.illuminated.has(p.id);
      const last = this.photogates.get(p.id);
      const paired = this.motors.has(p.motor);
      const prev = paired && last?.motor === p.motor && last.slots === p.slots ? last : undefined;
      const marks = prev ? prev.marks + Number(!prev.illuminated && illuminated) : 0;
      const valid = paired && powered && !short && signal !== undefined;
      // Keep the last confirmed state through the undefined band. A
      // floating or disconnected collector must re-arm at a real high.
      const inBand = valid && signal > V_IL && signal < V_IH;
      const high = inBand ? !!prev?.high : valid && signal >= V_IH;
      const low = inBand ? !!prev?.low : valid && signal <= V_IL;
      const pulses = prev && powered ? prev.pulses + Number(prev.high && low && sinking) : 0;
      this.photogates.set(p.id, { motor: p.motor, slots: p.slots, powered, illuminated, marks, high, low, pulses });
    }
  }

  private partsOf<K extends Part['kind']>(kind: K): Extract<Part, { kind: K }>[] {
    const c = this.circuit as Circuit & { _byKind?: Map<string, Part[]> };
    if (!c._byKind) {
      c._byKind = new Map();
      for (const p of c.parts) c._byKind.set(p.kind, [...(c._byKind.get(p.kind) ?? []), p]);
    }
    return (c._byKind.get(kind) ?? []) as Extract<Part, { kind: K }>[];
  }

  private trackServos(sol: Solution, now: number) {
    for (const p of this.partsOf('servo')) {
      let s = this.servos.get(p.id);
      if (!s) {
        s = { angle: 90, target: 90, lastPulseUs: null, lastPulseAt: -Infinity, highSince: null, powered: false };
        this.servos.set(p.id, s);
      }
      const v = (hole: string) => this.netV(sol, this.circuit.net(hole));
      const supply = v(p.vcc);
      const ground = v(p.gnd);
      const signal = v(p.signal);
      s.powered = supply !== undefined && ground !== undefined && supply - ground > 4;
      if (!s.powered || ground === undefined || signal === undefined) {
        // An open wire is not a falling edge. Do not complete a pulse or resume a stale command.
        s.highSince = s.lastPulseUs = null;
        s.lastPulseAt = -Infinity;
        s.target = s.angle;
        continue;
      }
      if (signal - ground > 2.5) {
        s.highSince ??= now;
      } else if (s.highSince !== null) {
        const width = cyclesToUs(now - s.highSince);
        s.lastPulseUs = width;
        s.lastPulseAt = now;
        s.highSince = null;
        const angle = ((SERVO.maxUs - width) / (SERVO.maxUs - SERVO.minUs)) * 180;
        s.target = Math.max(0, Math.min(180, angle));
      }
    }
  }

  private lastServoMove = 0;
  private moveServos() {
    const now = this.cycles;
    const dt = (now - this.lastServoMove) / FREQ;
    this.lastServoMove = now;
    for (const s of this.servos.values()) {
      // A servo only holds or moves while it gets power and recent pulses.
      if (!s.powered || now - s.lastPulseAt > ms(SERVO.holdMs)) continue;
      const step = SERVO.degPerSecond * dt;
      s.angle += Math.max(-step, Math.min(step, s.target - s.angle));
    }
  }

  // ---------------------------------------------------------------- warnings

  private recordPinPeaks(sol: Solution, now: number) {
    for (const [pin, current] of sol.pinCurrent) this.recordPeak(pin, current, now);
  }

  private recordPeak(pin: string, current: number, now: number) {
    if (Math.abs(current) <= PIN_LIMIT_A) return;
    // The display reports whole mA. Coalesce equal readings without ever
    // moving the time of a higher peak forward to a smaller sample.
    const amps = Math.round(Math.abs(current) * 1000) / 1000;
    let peaks = this.pinPeaks.get(pin);
    if (!peaks) this.pinPeaks.set(pin, peaks = []);
    // A newer larger peak outlives every smaller one it replaces. Keep
    // smaller later peaks so they can take over when the maximum expires.
    while (peaks.length && peaks[peaks.length - 1].amps < amps) peaks.pop();
    const last = peaks.at(-1);
    if (last && last.amps === amps) {
      last.at = now;
    } else {
      peaks.push({ amps, at: now });
    }
  }

  private checkWarnings(sol: Solution, powered: boolean) {
    // Rebuild both maps from the live circuit. Persistent faults live on their devices.
    const w = this.warnings;
    w.clear();
    this.warningParams.clear();
    const c = this.circuit;
    for (const e of c.errors) w.set(`layout:${e}`, e);
    const set = (code: string, on: boolean, msg: string, params: Record<string, string> = {}) => {
      if (on) {
        w.set(code, msg);
        this.warningParams.set(code, params);
      }
    };
    set('circuit-unstable', !sol.converged, 'Circuit did not settle. Check the loads and feedback before relying on the displayed values.');
    set('fuse', c.fuseBlown, 'Power board fuse blown. Check for a short or sustained overload before replacing it.');
    set('power-off', !c.switchOn, 'Power board switch S is off.');
    const vcc = this.netV(sol, c.mcuPin.get('VCC'));
    set('no-vcc', c.mcuPin.has('VCC') && (!sol.vccFed || (vcc ?? 0) <= VCC_MIN), 'Microcontroller has no supply on VCC (pin 10).');
    set('no-gnd', c.gndNets.length > 0 && !c.gndNets.includes(c.ground), 'Microcontroller GND (pins 11/31) not connected to ground.');
    set('one-gnd', c.gndNets.length === 2 && c.gndNets.includes(c.ground) && !c.gndNets.every((n) => n === c.ground), 'Only one of the two GND pins (11, 31) is connected.');
    set('no-crystal', powered && c.clockFault === 'no-crystal', 'No crystal between XTAL1 and XTAL2: the chip has no clock and does not run.');
    set('crystal-short', c.clockFault === 'crystal-short', 'XTAL1 or XTAL2 is shorted to the other pin or a supply rail. The chip has no clock.');
    set('crystal-frequency', c.clockFault === 'crystal-frequency', `This board requires a ${BOARD_MHZ} MHz crystal.`, { mhz: String(BOARD_MHZ) });
    const avcc = this.netV(sol, c.mcuPin.get('AVCC'));
    set('no-avcc', powered && !(avcc !== undefined && avcc > 4.5), 'AVCC (pin 30) is missing 5 V. Port A inputs do not sample external levels.');
    for (const id of c.burntLeds) set(`burnt:${id}`, true, `LED ${id} destroyed by overcurrent (series resistor missing?).`, { id });
    for (const [pin, peaks] of this.pinPeaks) {
      while (peaks.length && peaks[0].at + PIN_PEAK_HOLD <= this.cycles) peaks.shift();
      if (!peaks.length) {
        this.pinPeaks.delete(pin);
        continue;
      }
      const mA = (peaks[0].amps * 1000).toFixed(0);
      set(`overload:${pin}`, true, `Current through ${pin} peaked at ${mA} mA in the last 250 ms, above the 40 mA limit.`, { pin, mA });
    }
    for (const [id, driver] of sol.bridges) {
      set(`driver-power:${id}`, !driver.powered, `${id} needs 5 V on pins 8 and 16 and ground on 4, 5, 12 and 13.`, { id });
      set(`driver-input:${id}`, driver.invalidInput, `${id} has an undefined input. Check A and EN.`, { id });
      set(`driver-short:${id}`, driver.conflict, `${id} output overload. Check Y for shorts.`, { id });
    }
    for (const { id, a, b } of this.partsOf('motor')) {
      const short = c.net(a) === c.net(b);
      set(`motor-short:${id}`, short, `${id} has shorted terminals.`, { id });
      set(`motor-open:${id}`, !short && c.openMotors.has(id), `${id} has a disconnected motor lead.`, { id });
    }
    // During an RC transition, check for a pull-up with capacitors open.
    // The instantaneous OUT voltage alone cannot identify a missing resistor.
    const bias = this.transient && sol.gates.size ? this.solveCached(this.pinDrives()).gates : sol.gates;
    for (const { id, motor } of this.partsOf('photogate')) {
      const gate = sol.gates.get(id)!;
      set(`gate-motor:${id}`, !this.motors.has(motor), `${id} cannot see motor ${motor}.`, { id, motor });
      set(`gate-power:${id}`, !gate.powered, `${id} needs 5 V and a common ground.`, { id });
      set(`gate-short:${id}`, gate.short, `${id} signal is shorted to a power rail.`, { id });
      set(`gate-pullup:${id}`, gate.powered && !bias.get(id)!.pullup && !gate.short, `${id} needs a pull-up on OUT.`, { id });
    }
    for (const { id, signal } of this.partsOf('servo')) {
      const s = this.servos.get(id)!;
      const out = s.lastPulseUs !== null && (s.lastPulseUs < SERVO.minUs - 100 || s.lastPulseUs > SERVO.maxUs + 100);
      const pulse = s.lastPulseUs?.toFixed(0) ?? '';
      set(`servo-range:${id}`, out, `Servo ${id}: pulse ${pulse} µs is outside 500–2500 µs; the servo sits at its end stop.`, { id, us: pulse });
      set(`servo-power:${id}`, !s.powered, `Servo ${id} has no 5 V supply between its red and brown wire.`, { id });
      // An unused MCU pin can be high-impedance until firmware configures it.
      const n = c.net(signal);
      const open = n === undefined || (this.netV(sol, n) === undefined && ![...c.mcuPin.values()].includes(n));
      set(`servo-signal:${id}`, s.powered && open, `Servo ${id} has a floating signal. Check the orange lead.`, { id });
    }
    for (const [id, lcd] of this.lcds) {
      for (const kind of lcd.violations.keys()) {
        set(`lcd-${kind}:${id}`, true, LCD_MESSAGES[kind].replace('{id}', id), { id });
      }
    }
    if (this.mcu) {
      const inBand = (x?: number) => x !== undefined && x > V_IL && x < V_IH;
      for (const L of PORTS) {
        for (let bit = 0; bit < 8; bit++) {
          const name = `P${L}${bit}`;
          const s = this.mcu.ports[L].pinState(bit);
          const net = c.mcuPin.get(name);
          const v = this.netV(sol, net);
          const target = this.transient ? this.netV(this.transient.target, net) : v;
          // A moving pin can also stay in the undefined band under filtered PWM.
          // Allow one warning interval for a crossing, independently on each input.
          const since = this.midBandSince.get(name);
          const sustained = since !== undefined && this.cycles - since >= WARN_INTERVAL;
          set(`floating:${name}`, s === PinState.Input && target === undefined && this.reachesContact(name), `${name} is an input without pull-up and nothing drives it: its level is undefined.`, { pin: name });
          set(`undefined:${name}`, (s === PinState.Input || s === PinState.InputPullUp) && inBand(v) && (inBand(target) || sustained), `${name} sits at ${v?.toFixed(2)} V, between the input thresholds (${V_IL} V / ${V_IH} V).`, { pin: name, v: v?.toFixed(2) ?? '' });
        }
      }
    }
  }

  /**
   * True if the pin leads (directly or through resistors/capacitors) to a switch contact: a button, the encoder's
   * A/B/C or push-switch pins. A floating input matters there (missing pull-up); a pin that only goes to an LED,
   * a servo or an LCD line and is simply not used by the program is harmless, as on the real board.
   */
  private reachesContact(pin: string): boolean {
    const c = this.circuit;
    const start = c.mcuPin.get(pin);
    if (start === undefined) return false;
    const contactNets = new Set<number>();
    const links = new Map<number, number[]>();
    const link = (a?: number, b?: number) => {
      if (a === undefined || b === undefined) return;
      links.set(a, [...(links.get(a) ?? []), b]);
      links.set(b, [...(links.get(b) ?? []), a]);
    };
    for (const p of c.parts) {
      if (p.kind === 'button') [p.a, p.b].forEach((h) => contactNets.add(c.net(h)!));
      if (p.kind === 'encoder') [p.a, p.b, p.c, p.sw1, p.sw2].forEach((h) => contactNets.add(c.net(h)!));
      if ((p.kind === 'resistor' || p.kind === 'capacitor') && !p.id.includes(':')) link(c.net(p.a), c.net(p.b));
    }
    const seen = new Set([start]);
    const todo = [start];
    while (todo.length) {
      const n = todo.pop()!;
      if (contactNets.has(n)) return true;
      for (const m of links.get(n) ?? []) if (!seen.has(m)) seen.add(m), todo.push(m);
    }
    return false;
  }
}

const LCD_MESSAGES: Record<LcdViolation, string> = {
  'enable-high': 'LCD {id}: E was high for less than 450 ns (datasheet PWEH).',
  'enable-cycle': 'LCD {id}: less than 1000 ns between two rising edges of E (datasheet tcycE).',
  'address-setup': 'LCD {id}: RS/RW changed less than 140 ns before E rose (datasheet tAS).',
  'data-setup': 'LCD {id}: data changed less than 195 ns before E fell (datasheet tDSW).',
  'write-while-busy': 'LCD {id}: a command or data byte was sent while the busy flag was set; the display ignored it.',
  'short-power-off': 'LCD {id}: supply was off for less than 1 ms; the power-on reset is not guaranteed.',
};
