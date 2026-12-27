/**
 * DC model of the breadboard circuit.
 *
 * Nets come from the breadboard strips plus wires. Each solve is a nodal analysis with the
 * power-board ground rail as reference. Sources are Norton equivalents (voltage + series resistance),
 * LEDs are piecewise-linear diodes solved by iterating their on/off state. Capacitors and the crystal
 * are open circuits in DC; the crystal only matters for whether the oscillator can run.
 *
 * Electrical values are typical datasheet figures (ATmega1284P DC characteristics), not measurements.
 */
import { DIP40_PINS, LCD_PINS, LED_VF, type Part, partLegs } from './parts';
import { dipHole, railHole, stripOf } from './breadboard';
import { BOARD_HZ } from '../clock';

export const VCC = 5;
/** Output driver resistance (datasheet: VOH ≈ 4.2 V at 20 mA → ~40 Ω). */
export const R_PIN_DRIVE = 40;
/** I/O pull-up (datasheet: 20–50 kΩ). */
export const R_PULLUP = 35_000;
/** Power board output resistance (USB + fuse). */
const R_SUPPLY = 0.2;
/** Simplified standing MCU load. Also provides a discharge path for local decoupling. */
const R_MCU = 10_000;
const R_BUTTON = 0.05;
const R_LED_ON = 15;
/** Sustained overload threshold. BoardSim tracks the duration in simulated time. */
export const FUSE_LIMIT_A = 0.5;
export const VCC_MIN = 4.5;
/** Absolute maximum DC current per I/O pin (datasheet: 40 mA). */
export const PIN_LIMIT_A = 0.04;
/** Above this an indicator LED is destroyed (typical absolute maximum 30 mA). */
export const LED_LIMIT_A = 0.03;
/** Input thresholds at VCC = 5 V: VIL max 0.3·VCC, VIH min 0.6·VCC. */
export const V_IL = 0.3 * VCC;
export const V_IH = 0.6 * VCC;

export type PinMode = 'high' | 'low' | 'input' | 'pullup';

/** Components coupled by finite impedances or by a controlled output.
 * The ideal ground reference alone does not couple two networks. */
export interface ChargeNetwork {
  nets: Set<number>;
  capacitors: string[];
  leds: string[];
  controlNets: Set<number>;
}

interface BridgeStatus {
  powered: boolean;
  invalidInput: boolean;
  conflict: boolean;
}

interface GateStatus {
  powered: boolean;
  sinking: boolean;
  pullup: boolean;
  short: boolean;
}

export interface Solution {
  /** False if the nonlinear loads or controlled outputs failed to settle. */
  converged: boolean;
  /** Voltage per net (index), relative to the power board ground. */
  v: Float64Array<ArrayBufferLike>;
  /** True for nets with no conductive path to any source: their voltage is undefined. */
  floating: boolean[];
  ledCurrent: Map<string, number>;
  /** Current out of each driven MCU pin (A, positive = sourcing). */
  pinCurrent: Map<string, number>;
  supplyCurrent: number;
  /** VCC has a live feed independent of GPIO, external drivers and stored charge. */
  vccFed: boolean;
  /** Voltage across each capacitor (a minus b) in this solution. */
  capAcross: Map<string, number>;
  /** An island without a DC reference may still exchange charge. */
  floatingCharge: boolean;
  /** Dynamic groups for this set of drives, computed only for the DC solve. */
  networks: ChargeNetwork[];
  /** Conducting controlled branches, for comparing the linear operating regions of two solves. */
  controls: readonly Element[];
  bridges: Map<string, BridgeStatus>;
  gates: Map<string, GateStatus>;
  /** Enabled bridge outputs, used to distinguish braking from coasting. */
  drivenOutputs: Set<number>;
}

class UnionFind<T extends string | number = string> {
  private p = new Map<T, T>();
  find(x: T): T {
    let r = this.p.get(x) ?? x;
    if (r !== x) {
      r = this.find(r);
      this.p.set(x, r);
    }
    return r;
  }
  union(a: T, b: T) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.p.set(ra, rb);
  }
}

/** A driver outside the MCU, e.g. the LCD controller putting data on its D lines. */
export interface ExternalDrive {
  hole: string;
  high: boolean;
  ohms: number;
}

/** HD44780 module internals (typical values): ~1.5 mA supply current, ~50 kΩ pull-ups on RS, R/W, D0–D7. */
function lcdInternals(p: Extract<Part, { kind: 'lcd' }>): Part[] {
  const hole = (name: (typeof LCD_PINS)[number]) => `${p.block}${p.row}${p.col + LCD_PINS.indexOf(name)}`;
  const out: Part[] = [{ kind: 'resistor', id: `${p.id}:supply`, a: hole('VDD'), b: hole('VSS'), ohms: 3_300 }];
  for (const name of ['RS', 'RW', 'D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7'] as const) {
    out.push({ kind: 'resistor', id: `${p.id}:pu-${name}`, a: hole(name), b: hole('VDD'), ohms: 50_000 });
  }
  out.push({ kind: 'led', id: `${p.id}:backlight`, anode: hole('LED+'), cathode: hole('LED-'), color: 'white' });
  return out;
}

interface Element {
  a: number;
  b: number; // -1 = ground reference
  g: number; // conductance
  v: number; // source voltage of a→b Norton equivalent (0 for a plain resistor)
}

interface LedBranch extends Element {
  id: string;
}

/** Each floating island has one free voltage offset. A blocked diode requires
 * offset[b] >= offset[a] + Va - Vb - Vf. Propagate these bounds, including
 * paths back to the fixed rails. A positive cycle means those diodes cannot
 * all be off. Only activate a complete path, never ground a dangling lead. */
function conductingPath(leds: LedBranch[], v: Float64Array, island: Int32Array): LedBranch[] {
  const group = (net: number) => net < 0 ? 0 : island[net];
  const volt = (net: number) => net < 0 ? 0 : v[net];
  const edges = leds.filter(e => group(e.a) !== group(e.b));
  if (!edges.length) return [];
  const count = new Set(edges.flatMap(e => [group(e.a), group(e.b)])).size;
  const lower = new Float64Array(island.length + 1);
  const previous = new Map<number, LedBranch>();
  let last = -1;
  for (let pass = 0; pass < count; pass++) {
    last = -1;
    for (const led of edges) {
      const b = group(led.b);
      const bound = lower[group(led.a)] + volt(led.a) - volt(led.b) - led.v;
      if (bound <= lower[b] + 1e-10) continue;
      lower[b] = bound;
      previous.set(b, led);
      last = b;
    }
    if (last < 0) return [];
  }
  // A bound still improving after |V| passes lies on or downstream of a cycle.
  for (let i = 0; i < count; i++) last = group(previous.get(last)!.a);
  const path: LedBranch[] = [];
  let at = last;
  do {
    const led = previous.get(at)!;
    path.push(led);
    at = group(led.a);
  } while (at !== last);
  return path;
}

export class Circuit {
  readonly parts: Part[];
  /** Net index per hole (only holes that something is plugged into). */
  readonly netOfHole = new Map<string, number>();
  readonly netCount: number;
  private readonly netOfStrip = new Map<string, number>();
  /** Net of each MCU pin name ("GND" maps to the first GND pin; see gndNets). */
  readonly mcuPin = new Map<string, number>();
  readonly gndNets: number[] = [];
  readonly ground: number;
  readonly supply: number | undefined;
  readonly clockFault: 'no-crystal' | 'crystal-short' | 'crystal-frequency' | null;
  readonly errors: string[] = [];

  /** Closed contacts: a button's id, or "<encoder id>:A" / ":B" / ":SW". */
  closed = new Set<string>();
  /** Voltage across each capacitor (a minus b), the state of the transient simulation. */
  capV = new Map<string, number>();
  switchOn = true;
  fuseBlown = false;
  readonly burntLeds = new Set<string>();
  /** Mechanical state supplied by the simulator, independent of supply and pull-up. */
  readonly illuminated = new Set<string>();
  private readonly bridges = new Map<string, number[]>();
  private readonly gates: Extract<Part, { kind: 'photogate' }>[] = [];
  private readonly motorNets = new Set<number>();
  readonly openMotors = new Set<string>();

  constructor(parts: Part[]) {
    // An LCD module brings its own electrical parts: supply current, input pull-ups and the backlight LED.
    this.parts = parts.flatMap((p) => (p.kind === 'lcd' ? [p, ...lcdInternals(p)] : [p]));
    parts = this.parts;
    const uf = new UnionFind();
    const holesUsed: string[] = [];
    const use = (hole: string, owner: string) => {
      const strip = stripOf(hole);
      if (!strip) {
        this.errors.push(`${owner}: hole "${hole}" does not exist on the board.`);
        return;
      }
      holesUsed.push(hole);
      uf.union(hole, strip);
    };
    for (const p of parts) {
      switch (p.kind) {
        case 'wire':
          use(p.a, p.id);
          use(p.b, p.id);
          uf.union(p.a, p.b);
          break;
        case 'power':
          use(railHole(p.railPair, '+', 1), p.id);
          use(railHole(p.railPair, '-', 1), p.id);
          if (p.large) {
            // The lab board also plugs onto the next rail pair and connects it to the first one.
            for (const sign of ['+', '-'] as const) {
              use(railHole(p.railPair + 1, sign, 1), p.id);
              uf.union(railHole(p.railPair, sign, 1), railHole(p.railPair + 1, sign, 1));
            }
          }
          break;
        case 'mcu':
          for (let n = 1; n <= 40; n++) use(dipHole(p.block, p.col, 40, n, p.rotated, p.bridge), p.id);
          break;
        case 'l293d': {
          const legs = partLegs(p);
          for (const hole of Object.values(legs)) use(hole, p.id);
          // The four heat-sink pins share the ground connection.
          for (const pin of [5, 12, 13]) uf.union(legs.p4, legs['p' + pin]);
          break;
        }
        default:
          for (const hole of Object.values(partLegs(p))) use(hole, p.id);
      }
    }
    const index = new Map<string, number>();
    for (const h of holesUsed) {
      const root = uf.find(h);
      if (!index.has(root)) index.set(root, index.size);
      this.netOfHole.set(h, index.get(root)!);
    }
    this.netCount = index.size;
    for (const [h, n] of this.netOfHole) this.netOfStrip.set(stripOf(h)!, n);
    for (const p of parts) {
      if (p.kind === 'photogate') this.gates.push(p);
      if (p.kind === 'l293d') {
        const legs = partLegs(p);
        this.bridges.set(p.id, [0, ...Array.from({ length: 16 }, (_, i) => this.net(legs['p' + (i + 1)])!)]);
      }
    }

    const power = parts.find((p) => p.kind === 'power');
    this.ground = power ? this.netOfHole.get(railHole(power.railPair, '-', 1))! : -1;
    this.supply = power && this.netOfHole.get(railHole(power.railPair, '+', 1));

    const mcu = parts.find((p) => p.kind === 'mcu');
    if (mcu) {
      DIP40_PINS.forEach((name, i) => {
        const net = this.netOfHole.get(dipHole(mcu.block, mcu.col, 40, i + 1, mcu.rotated, mcu.bridge));
        if (net === undefined) return;
        if (name === 'GND') this.gndNets.push(net);
        if (!this.mcuPin.has(name)) this.mcuPin.set(name, net);
      });
    }
    const motors = parts.filter(p => p.kind === 'motor');
    if (motors.length) {
      // Wires only extend a net. A loose jumper on a motor lead still leaves it open.
      const contacts = new Set([this.ground, this.supply, ...this.mcuPin.values(), ...this.gndNets]);
      for (const p of parts) {
        if (p.kind === 'motor' || p.kind === 'wire') continue;
        for (const h of Object.values(partLegs(p))) contacts.add(this.net(h));
      }
      // A shared series node connects distinct motors. Count a shorted
      // motor only once so it cannot supply its own missing contact.
      for (const p of motors) {
        for (const net of new Set([this.net(p.a)!, this.net(p.b)!])) {
          if (this.motorNets.has(net)) contacts.add(net);
          this.motorNets.add(net);
        }
      }
      for (const p of motors) {
        if (!contacts.has(this.net(p.a)) || !contacts.has(this.net(p.b))) this.openMotors.add(p.id);
      }
    }
    this.clockFault = this.checkCrystal();
  }

  /** Net of a hole; an empty hole belongs to the net of its strip if anything else is plugged into that strip. */
  net(hole: string): number | undefined {
    const direct = this.netOfHole.get(hole);
    if (direct !== undefined) return direct;
    const strip = stripOf(hole);
    return strip ? this.netOfStrip.get(strip) : undefined;
  }

  /** Net numbers depend on insertion order. Follow the actual strips
   * connected to this pad across an edit, including mergers and splits. */
  samePinNet(other: Circuit, pin: string) {
    const before = this.mcuPin.get(pin), after = other.mcuPin.get(pin);
    if (before === undefined || after === undefined) return false;
    for (const [strip, n] of this.netOfStrip) {
      if (n === before && other.netOfStrip.get(strip) !== after) return false;
    }
    for (const [strip, n] of other.netOfStrip) {
      if (n === after && this.netOfStrip.get(strip) !== before) return false;
    }
    return true;
  }

  /** Fixed topology check. A hard short bypasses the crystal, while a load capacitor does not. */
  private checkCrystal(): Circuit['clockFault'] {
    const x1 = this.mcuPin.get('XTAL1');
    const x2 = this.mcuPin.get('XTAL2');
    if (x1 === undefined || x2 === undefined) return 'no-crystal';
    const rails = [this.ground, this.supply, this.mcuPin.get('VCC'), this.mcuPin.get('AVCC'), ...this.gndNets];
    if (x1 === x2 || rails.includes(x1) || rails.includes(x2)) return 'crystal-short';
    let found = false;
    for (const p of this.parts) {
      if (p.kind !== 'crystal') continue;
      const a = this.net(p.a);
      const b = this.net(p.b);
      if ((a === x1 && b === x2) || (a === x2 && b === x1)) {
        if (p.hz !== BOARD_HZ) return 'crystal-frequency';
        found = true;
      }
    }
    return found ? null : 'no-crystal';
  }

  hasCrystal(): boolean {
    return this.clockFault === null;
  }

  /** After rewiring, ideal wires can join plates that carried different
   * voltages. At zero elapsed time only capacitors can supply impulse
   * charge. Solve Σ C·(Vnew − Vold) = 0 on each node, ignoring finite
   * resistances. This includes reversed, shorted and floating loops. */
  redistributeCharge() {
    if (!this.capV.size) return;
    const plates: (Element & { id: string })[] = [];
    for (const p of this.parts) if (p.kind === 'capacitor') {
      const a = this.net(p.a), b = this.net(p.b);
      if (a === undefined || b === undefined) continue;
      if (a === b) {
        this.capV.set(p.id, 0);
        continue;
      }
      plates.push({ id: p.id, a: a === this.ground ? -1 : a, b: b === this.ground ? -1 : b,
        g: p.farads * 1e6, v: this.capV.get(p.id) ?? 0 });
    }
    if (plates.length < 2) return;
    const { v } = this.nodal(plates);
    for (const plate of plates) {
      const across = (v[plate.a] ?? 0) - (v[plate.b] ?? 0);
      if (Math.abs(across - plate.v) > 1e-10) this.capV.set(plate.id, across);
    }
  }

  private chargeNetworks(branches: Element[], leds: LedBranch[]): ChargeNetwork[] {
    const caps = this.parts.filter(p => p.kind === 'capacitor');
    if (!caps.length) return [];
    const uf = new UnionFind<number>();
    const join = (...nets: number[]) => {
      let first = -1;
      for (const n of nets) if (n >= 0 && n !== this.ground) {
        if (first < 0) first = n;
        else uf.union(first, n);
      }
      return first;
    };
    for (const e of branches) join(e.a, e.b);
    // Include possible switching paths even when the LED or output is off.
    const diodes = leds.map(e => join(e.a, e.b));
    const devices = [...this.bridges.values()].map(pins => pins.slice(1));
    for (const p of this.gates) devices.push([this.net(p.vcc)!, this.net(p.gnd)!, this.net(p.signal)!]);
    const controls = devices.map(pins => join(...pins));
    const plates = caps.map(p => join(this.net(p.a)!, this.net(p.b)!));
    const groups = new Map<number, ChargeNetwork>();
    caps.forEach((p, i) => {
      const root = uf.find(plates[i]);
      if (!groups.has(root)) groups.set(root, { nets: new Set(), capacitors: [], leds: [], controlNets: new Set() });
      groups.get(root)!.capacitors.push(p.id);
    });
    for (let net = 0; net < this.netCount; net++) {
      if (net !== this.ground) groups.get(uf.find(net))?.nets.add(net);
    }
    leds.forEach((e, i) => groups.get(uf.find(diodes[i]))?.leds.push(e.id));
    devices.forEach((pins, i) => {
      const group = groups.get(uf.find(controls[i]));
      if (group) for (const n of pins) if (n !== this.ground) group.controlNets.add(n);
    });
    return [...groups.values()];
  }

  /**
   * Solve the circuit. `pins` gives the drive of each MCU pin by name (e.g. "PD0" → 'high');
   * pins not listed are high-impedance. A solve is a prediction. Only BoardSim applies damage,
   * since a DC target or an intermediate solve need never occur on the timeline.
   *
   * Without `dt` this is the DC (steady-state) solution: capacitors are open. With `dt` (seconds since the
   * capacitor voltages in `capV` were valid) each capacitor is its backward-Euler companion model, a
   * conductance C/dt in series with its present voltage. At dt = 0, hold the existing voltage
   * through a small numerical resistance (1 µΩ). Only elapsed steps may commit new voltages.
   * Independent linear groups can use their own equivalent interval from committed charge
   * while a coupled group goes through intermediate stages with a different `charge`.
   */
  solve(pins: Map<string, PinMode>, dt?: number, external: ExternalDrive[] = [],
        charge: ReadonlyMap<string, number> = this.capV, linearSteps?: ReadonlyMap<string, number>): Solution {
    const els: Element[] = [];
    const ref = (net: number | undefined) => (net === undefined ? undefined : net === this.ground ? -1 : net);
    const add = (a: number | undefined, b: number | undefined, g: number, v = 0) => {
      const ra = ref(a);
      const rb = ref(b);
      if (ra === undefined || rb === undefined) return null;
      const el = { a: ra, b: rb, g, v };
      // A branch within one net contributes nothing to KCL. Keep it for current reporting.
      if (ra !== rb) els.push(el);
      return el;
    };

    const supply = this.switchOn && !this.fuseBlown ? add(this.supply, this.ground, 1 / R_SUPPLY, VCC) : null;
    const leds: LedBranch[] = [];
    for (const p of this.parts) {
      if (p.kind === 'resistor') add(this.net(p.a), this.net(p.b), 1 / p.ohms);
      else if (p.kind === 'motor') add(this.net(p.a), this.net(p.b), 1 / 47);
      else if (p.kind === 'photogate') add(this.net(p.vcc), this.net(p.gnd), 1 / 1000);
      else if (p.kind === 'button' && this.closed.has(p.id)) add(this.net(p.a), this.net(p.b), 1 / R_BUTTON);
      else if (p.kind === 'encoder') {
        if (this.closed.has(`${p.id}:A`)) add(this.net(p.a), this.net(p.c), 1 / R_BUTTON);
        if (this.closed.has(`${p.id}:B`)) add(this.net(p.b), this.net(p.c), 1 / R_BUTTON);
        if (this.closed.has(`${p.id}:SW`)) add(this.net(p.sw1), this.net(p.sw2), 1 / R_BUTTON);
      } else if (p.kind === 'led' && !this.burntLeds.has(p.id)) {
        leds.push({ id: p.id, a: ref(this.net(p.anode))!, b: ref(this.net(p.cathode))!,
          g: 1 / R_LED_ON, v: LED_VF[p.color] });
      }
    }

    const vcc = this.mcuPin.get('VCC');
    const grounded = this.gndNets.includes(this.ground);
    if (grounded) add(vcc, this.ground, 1 / R_MCU);
    // A normal wire needs no extra solve. For a feed through e.g. a button or resistor,
    // check the passive supply before attaching any energy storage or output drivers.
    const vccFed = !!supply && vcc !== undefined && vcc !== this.ground &&
      (vcc === this.supply || this.nodal(els).v[vcc] > VCC_MIN);
    if (dt !== undefined) {
      for (const p of this.parts) if (p.kind === 'capacitor') {
        const exact = linearSteps?.get(p.id);
        const step = exact ?? dt;
        if (step === Infinity) continue;
        const from = exact === undefined ? charge : this.capV;
        add(this.net(p.a), this.net(p.b), step === 0 ? 1e6 : p.farads / step, from.get(p.id) ?? 0);
      }
    }
    if (supply) for (const x of external) add(this.net(x.hole), this.ground, 1 / x.ohms, x.high ? VCC : 0);
    const pinEls = new Map<string, Element>();
    if (vccFed && grounded) {
      // The output transistors and pull-ups connect the pad to an actual supply pin.
      // Even if the pad itself is grounded, a high driver still loads VCC through 40 Ω.
      for (const [name, mode] of pins) {
        if (mode === 'input') continue;
        const el = add(this.mcuPin.get(name), mode === 'low' ? this.ground : vcc,
          1 / (mode === 'pullup' ? R_PULLUP : R_PIN_DRIVE));
        if (el) pinEls.set(name, el);
      }
    }

    const bridges = new Map<string, BridgeStatus>();
    const gates = new Map<string, GateStatus>();
    const drivenOutputs = new Set<number>();
    const outputs: { net: number; high: boolean; bridge: BridgeStatus }[] = [];
    for (const pins of this.bridges.values()) add(pins[16], pins[4], 1 / 1000);
    const base = els.length;
    const passive = this.solveLeds(els, leds);
    let state = passive;
    let afterCollectors = base;

    // Each pass samples the last loaded solution, then rebuilds the controlled
    // branches. Accept it only if that same network produced the sampled voltages.
    const stamp = (drive: boolean, sink: boolean) => {
      els.length = base;
      outputs.length = 0;
      drivenOutputs.clear();
      const volts = (n: number) => state.floating[n] ? NaN : state.v[n];
      let collectorsChanged = false;
      for (const p of this.gates) {
        const signal = this.net(p.signal)!;
        const gnd = this.net(p.gnd)!;
        const powered = gnd === this.ground && volts(this.net(p.vcc)!) >= 4;
        const sinking = sink && powered && this.illuminated.has(p.id);
        // A grounded OUT adds no branch. It cannot change an unrelated EN/A.
        if (signal !== gnd && sinking !== (gates.get(p.id)?.sinking ?? false)) collectorsChanged = true;
        if (sinking) add(signal, gnd, 1 / 30);
        const short = signal === gnd || signal === this.supply;
        gates.set(p.id, { powered, sinking, pullup: false, short });
      }
      // Let a changed collector load EN/A before enabling any Y output.
      afterCollectors = els.length;
      for (const [id, pins] of this.bridges) {
        const powered = pins[4] === this.ground && volts(pins[16]) >= 4.5 && volts(pins[8]) >= 4.5;
        const bridge = { powered, invalidInput: false, conflict: false };
        bridges.set(id, bridge);
        if (!powered) continue;
        // EN12/EN34 each gate two non-inverting channels. Indeterminate inputs release Y.
        for (const [en, a, y] of [[1, 2, 3], [1, 7, 6], [9, 10, 11], [9, 15, 14]]) {
          const enable = volts(pins[en]);
          if (!(enable >= 2.3)) {
            if (!(enable <= 1.5) && this.motorNets.has(pins[y])) bridge.invalidInput = true;
            continue;
          }
          const input = volts(pins[a]);
          const high = input >= 2.3;
          if (!high && !(input <= 1.5)) {
            bridge.invalidInput = true;
            continue;
          }
          if (!drive || collectorsChanged) continue;
          const net = pins[y];
          add(net, high ? pins[8] : pins[4], 1 / (high ? 7 : 5));
          drivenOutputs.add(net);
          outputs.push({ net, high, bridge });
        }
      }
    };

    const settle = (drive: boolean) => {
      state = passive;
      gates.clear();
      let previous: Element[] = [];
      for (let round = 0; round < 12 && state.converged; round++) {
        stamp(drive, true);
        const active = els.slice(base);
        if (active.length === previous.length && active.every((e, i) =>
          e.a === previous[i].a && e.b === previous[i].b && e.g === previous[i].g)) return true;
        previous = active;
        state = this.solveLeds(els, leds);
      }
      return false;
    };

    let converged = passive.converged;
    if (this.bridges.size || this.gates.length) {
      if (!settle(true)) {
        // Do not commit the last arbitrary side of an oscillation. Try open Y,
        // then open collectors as well if their own supply cannot settle.
        converged = false;
        if (!settle(false)) {
          state = passive;
          stamp(false, false);
        }
      }
      // Test the bias with collectors released, retaining the settled bridge load.
      // This separate solve must never change the actual LED currents or OUT level.
      const bias = afterCollectors === base ? state :
        this.solveLeds([...els.slice(0, base), ...els.slice(afterCollectors)], leds);
      converged &&= bias.converged;
      for (const p of this.gates) {
        const signal = this.net(p.signal)!;
        gates.get(p.id)!.pullup = bias.converged && !bias.floating[signal] && bias.v[signal] >= V_IH;
      }
    }

    const { v, floating, activeLeds } = state;
    const volt = (n: number) => (n === -1 ? 0 : v[n]);
    for (const { net, high, bridge } of outputs) {
      if (high ? v[net] < V_IH : v[net] > V_IL) bridge.conflict = true;
    }
    const current = (el: Element) => (el.v + volt(el.b) - volt(el.a)) * el.g; // current delivered at a
    const ledCurrent = new Map<string, number>();
    for (const led of leds) ledCurrent.set(led.id, activeLeds.has(led) ? -current(led) : 0);
    const pinCurrent = new Map<string, number>();
    for (const [name, el] of pinEls) pinCurrent.set(name, current(el));
    const supplyCurrent = supply ? current(supply) : 0;
    const capAcross = new Map<string, number>();
    let floatingCharge = false;
    const plates = new Set<number>();
    for (const p of this.parts) {
      if (p.kind !== 'capacitor') continue;
      const a = this.net(p.a);
      const b = this.net(p.b);
      if (a === undefined || b === undefined) continue;
      // The voltage difference inside an isolated island is well defined.
      // Across islands no DC target exists. Two plates on the same island
      // or a diode leading to it may still complete a transient current path.
      if (state.island[a] !== state.island[b]) {
        // Even a single plate with no discharge path has an absolute
        // potential if the opposite terminal still has a reference.
        if (!state.island[a] || !state.island[b]) floatingCharge = true;
        for (const group of [state.island[a], state.island[b]]) if (group) {
          if (plates.has(group)) floatingCharge = true;
          plates.add(group);
        }
        continue;
      }
      capAcross.set(p.id, volt(ref(a)!) - volt(ref(b)!));
    }
    if (plates.size && leds.some(e => plates.has(state.island[e.a]) || plates.has(state.island[e.b]))) {
      floatingCharge = true;
    }
    return { converged, v, floating, ledCurrent, pinCurrent, supplyCurrent, vccFed, capAcross, floatingCharge,
      networks: dt === undefined ? this.chargeNetworks(els, leds) : [],
      controls: els.slice(base), bridges, gates, drivenOutputs };
  }

  /** Solve each topology independently, including diagnostic open-collector solves. */
  private solveLeds(branches: Element[], leds: LedBranch[]) {
    const off = this.nodal(branches);
    const activeLeds = new Set<LedBranch>();
    let state = off;
    for (let round = 0; round < 12; round++) {
      const volt = (n: number) => n === -1 ? 0 : state.v[n];
      const group = (n: number) => n === -1 ? 0 : state.island[n];
      let changed = false;
      for (const led of leds) {
        if (group(led.a) !== group(led.b)) continue;
        const on = volt(led.a) - volt(led.b) > led.v + 1e-10;
        if (activeLeds.has(led) === on) continue;
        if (on) activeLeds.add(led);
        else activeLeds.delete(led);
        changed = true;
      }
      if (!changed) {
        // Seed independent strings together. The iteration budget limits
        // changes of the electrical solution, not the number of strings.
        let remaining = leds;
        for (;;) {
          const path = conductingPath(remaining, state.v, state.island);
          if (!path.length) break;
          for (const led of path) activeLeds.add(led);
          remaining = remaining.filter(led => !activeLeds.has(led));
          changed = true;
        }
        if (!changed) return { ...state, activeLeds, converged: true };
      }
      state = this.nodal([...branches, ...activeLeds]);
    }
    activeLeds.clear();
    return { ...off, activeLeds, converged: false };
  }

  /** Nodal analysis: G·v = I, Gaussian elimination with partial pivoting. */
  private nodal(els: Element[]) {
    const n = this.netCount;
    // Which nets have a conductive path to a source or to ground?
    const adj: number[][] = Array.from({ length: n }, () => []);
    const driven = new Array<boolean>(n).fill(false);
    for (const e of els) {
      if (e.a >= 0 && e.b >= 0) {
        adj[e.a].push(e.b);
        adj[e.b].push(e.a);
      } else {
        if (e.a >= 0) driven[e.a] = true;
        if (e.b >= 0) driven[e.b] = true;
      }
    }
    const stack = driven.flatMap((d, i) => (d ? [i] : []));
    while (stack.length) for (const m of adj[stack.pop()!]) if (!driven[m]) stack.push(m), (driven[m] = true);
    const floating = driven.map((d, i) => !d && i !== this.ground);
    // One arbitrary reference per isolated component preserves its internal
    // voltage differences. Absolute voltages remain unavailable to devices.
    const island = new Int32Array(n);
    for (let i = 0; i < n; i++) if (floating[i] && !island[i]) {
      island[i] = i + 1;
      stack.push(i);
      while (stack.length) for (const m of adj[stack.pop()!]) if (!island[m]) {
        island[m] = i + 1;
        stack.push(m);
      }
    }

    const G = Array.from({ length: n }, () => new Float64Array(n));
    const I = new Float64Array(n);
    for (const e of els) {
      // Norton: current e.v*e.g injected into a, drawn from b.
      if (e.a >= 0) {
        G[e.a][e.a] += e.g;
        I[e.a] += e.v * e.g;
      }
      if (e.b >= 0) {
        G[e.b][e.b] += e.g;
        I[e.b] -= e.v * e.g;
      }
      if (e.a >= 0 && e.b >= 0) {
        G[e.a][e.b] -= e.g;
        G[e.b][e.a] -= e.g;
      }
    }
    for (let i = 0; i < n; i++) if (island[i] === i + 1 || i === this.ground) G[i][i] += 1;
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(G[r][col]) > Math.abs(G[piv][col])) piv = r;
      [G[col], G[piv]] = [G[piv], G[col]];
      [I[col], I[piv]] = [I[piv], I[col]];
      const d = G[col][col];
      if (Math.abs(d) < 1e-15) continue;
      for (let r = col + 1; r < n; r++) {
        const f = G[r][col] / d;
        if (!f) continue;
        for (let c = col; c < n; c++) G[r][c] -= f * G[col][c];
        I[r] -= f * I[col];
      }
    }
    const v = new Float64Array(n);
    for (let r = n - 1; r >= 0; r--) {
      let s = I[r];
      for (let c = r + 1; c < n; c++) s -= G[r][c] * v[c];
      if (Math.abs(G[r][r]) < 1e-15) floating[r] = true; // no usable solution for this net
      else v[r] = s / G[r][r];
    }
    if (this.ground >= 0) v[this.ground] = 0;
    return { v, floating, island };
  }
}
