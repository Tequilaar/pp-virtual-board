import { LED_LIMIT_A, type ChargeNetwork, type Circuit, type ExternalDrive, type PinMode, type Solution } from './circuit';

type Charge = ReadonlyMap<string, number>;
type Solve = (dt: number, from: Charge) => Solution;
type Observe = (group: ChargeNetwork, seconds: number, state: Solution,
  withinStep: (seconds: number) => Solution) => void;
export interface Interval {
  end: Solution;
  /** Ampere-seconds, calculated without publishing any device state. */
  charge: Map<string, number>;
  peaks: Map<string, { amps: number; seconds: number }>;
}

/** Compare the active branches, including the polarity of every driven Y.
 * The presence of an unused driver or gate does not change a filter. */
function sameRegion(group: ChargeNetwork, a: Solution, b: Solution) {
  const { leds, controlNets } = group;
  if (!leds.length && !controlNets.size) return true;
  if (!a.converged || !b.converged) return false;
  for (const id of leds) if ((a.ledCurrent.get(id)! > 0) !== (b.ledCurrent.get(id)! > 0)) return false;
  if (!controlNets.size) return true;
  const local = (s: Solution) => s.controls.filter(e => controlNets.has(e.a) || controlNets.has(e.b));
  const before = local(a), after = local(b);
  return before.length === after.length && before.every((e, i) => {
    const f = after[i];
    return e.a === f.a && e.b === f.b && e.g === f.g;
  });
}

/** A linear network has a single excited mode if its backward Euler trial
 * moves the charge vector along the line from its initial state to DC.
 * (v - initial) / dt = (target - v) / tau on every moving capacitor. */
function timeConstant(group: ChargeNetwork, from: Charge, held: Solution, dc: Solution, trial: Solution, dt: number) {
  if (!sameRegion(group, held, dc) || !sameRegion(group, held, trial)) return;
  let tau = 0;
  let floating = false;
  for (const id of group.capacitors) {
    const v = trial.capAcross.get(id)!;
    const start = from.get(id) ?? 0;
    const target = dc.capAcross.get(id);
    if (target === undefined) {
      if (Math.abs(v - start) > 1e-12) return;
      floating = true;
      continue;
    }
    if (Math.abs(v - start) < 1e-9 && Math.abs(target - start) < 1e-9) continue;
    const t = dt * (target - v) / (v - start);
    if (!(t > 0 && Number.isFinite(t))) return;
    if (tau && Math.abs(tau - t) > 1e-6 * tau) return;
    tau = t;
  }
  // An initially idle floating plate can start charging later. A diode
  // may be off both during the trial and at DC, but conduct in between.
  if (tau && floating && (group.leds.length || group.controlNets.size)) return;
  return tau;
}

// Two-stage, L-stable, second order diagonally implicit Runge-Kutta.
// Both stages reuse the C/dt companion circuit. Intermediate charge vectors
// are local to the prediction, including during a meter read.
const gamma = 1 - Math.SQRT1_2;
function step(solve: Solve, dt: number, from: Charge) {
  const first = solve(gamma * dt, from);
  const next = new Map<string, number>();
  for (const [id, v] of first.capAcross) {
    const start = from.get(id) ?? 0;
    next.set(id, start + (1 - gamma) / gamma * (v - start));
  }
  return solve(gamma * dt, next);
}

// A fast diode pulse can end long before either endpoint solve. Bound the
// change in trapezoidal charge under subdivision as well as capacitor error.
// Near a fault, resolve the voltage more finely than for a meter reading.
function refine(group: ChargeNetwork, start: Solution, full: Solution, half: Solution, fine: Solution,
    dt: number, tolerance: number) {
  for (const id of group.leds) {
    const a = start.ledCurrent.get(id) ?? 0, b = half.ledCurrent.get(id) ?? 0, c = fine.ledCurrent.get(id) ?? 0;
    if (Math.abs(a - 2 * b + c) * dt / 4 > 1e-13 + (a + 2 * b + c) * dt * 0.00025) return true;
    if (Math.max(a, b, c) >= LED_LIMIT_A * 0.9) tolerance = Math.min(tolerance, 1e-6);
  }
  for (const id of group.capacitors) {
    if (Math.abs(fine.capAcross.get(id)! - full.capAcross.get(id)!) > tolerance) return true;
  }
  return false;
}

/** Split only the regions that need refinement. Retain the former bound
 * on total work even when a short diode transition needs deeper recursion. */
function adaptive(solve: Solve, group: ChargeNetwork, dt: number, start: Solution, from: Charge,
    tolerance: number, observe?: Observe, full = step(solve, dt, from), depth = 0, at = 0,
    budget = { splits: 255 }): Solution {
  const half = step(solve, dt / 2, from);
  const fine = step(solve, dt / 2, half.capAcross);
  if (budget.splits && depth < (group.leds.length ? 20 : 8) && refine(group, start, full, half, fine, dt, tolerance)) {
    budget.splits--;
    const mid = adaptive(solve, group, dt / 2, start, from, tolerance, observe, half, depth + 1, at, budget);
    return adaptive(solve, group, dt / 2, mid, mid.capAcross, tolerance, observe, undefined, depth + 1, at + dt / 2, budget);
  }
  // Bracket refinement can start at the preceding accepted state, using
  // exactly the same implicit stages as the enclosing half step.
  observe?.(group, at + dt / 2, half, time => step(solve, time - at, from));
  observe?.(group, at + dt, fine, time => step(solve, time - (at + dt / 2), half.capAcross));
  return fine;
}

/** The returned sampler always starts from the last committed charge.
 * Recreate it before using new drives or a different circuit topology. */
export function chargeResponse(c: Circuit, pins: Map<string, PinMode>, external: ExternalDrive[], dc: Solution, trialDt: number) {
  const solve: Solve = (dt, from) => c.solve(pins, dt, external, from);
  const held = solve(0, c.capV);
  let initial = held;
  const trial = solve(trialDt, c.capV);
  const linear = new Map<string, number>();
  const taus = new Map<number, number>();
  const ledTaus = new Map<string, number>();
  const numerical = new Set<ChargeNetwork>();
  const fixed = new Map<string, number>();
  const useMode = (group: ChargeNetwork, tau: number) => {
    if (tau) for (const n of group.nets) taus.set(n, tau);
    if (tau) for (const id of group.leds) ledTaus.set(id, tau);
    for (const id of group.capacitors) {
      if (tau && dc.capAcross.has(id)) linear.set(id, tau);
      else fixed.set(id, 0);
    }
  };
  for (const group of dc.networks) {
    const tau = timeConstant(group, c.capV, held, dc, trial, trialDt);
    if (tau === undefined) numerical.add(group);
    else useMode(group, tau);
  }
  const sample = (dt: number, observe?: Observe) => {
    // Evaluate each independent exponential at the requested time. Keeping that
    // solution fixed during refinement prevents an unrelated network from
    // changing a logic transition near the threshold. 1/(1 + step/tau) = exp(-dt/tau).
    const steps = new Map(fixed);
    for (const [id, tau] of linear) steps.set(id, dt > 40 * tau ? Infinity : tau * Math.expm1(dt / tau));
    const mixed: Solve = (step, from) => c.solve(pins, step, external, from, steps);
    if (!numerical.size) return mixed(dt, c.capV);
    // Independent groups choose their own subdivision and can settle at
    // different times. Only combine the accepted plate voltages.
    const combined = new Map(c.capV);
    for (const group of numerical) {
      const nearLimit = group.leds.some(id => (dc.ledCurrent.get(id) ?? 0) >= LED_LIMIT_A * 0.9);
      const state = adaptive(mixed, group, dt, initial, c.capV, nearLimit ? 1e-7 : 1e-4, observe);
      if (numerical.size === 1) return state;
      for (const id of group.capacitors) combined.set(id, state.capAcross.get(id)!);
    }
    return mixed(0, combined);
  };
  // Called before committing a step, never by a meter or a prediction.
  let accepted = 0;
  const accept = (state: Solution, dt: number) => {
    accepted++;
    for (const group of numerical) {
      // Several modes can decay to just one. Periodically retest the
      // remaining charge vector using the same single-mode criterion.
      if ((accepted % 16 === 0 || !sameRegion(group, initial, state)) && sameRegion(group, state, dc)) {
        const trial = solve(trialDt, state.capAcross);
        const tau = timeConstant(group, state.capAcross, state, dc, trial, trialDt);
        if (tau) {
          useMode(group, tau);
          numerical.delete(group);
          continue;
        }
      }
      const quiet = group.capacitors.every(id => {
        const v = state.capAcross.get(id)!, target = dc.capAcross.get(id);
        const change = Math.abs(v - (c.capV.get(id) ?? 0));
        return change < 1e-8 * dt / trialDt && (target === undefined || Math.abs(target - v) < 1e-8);
      });
      if (!quiet) continue;
      numerical.delete(group);
      for (const id of group.capacitors) fixed.set(id, 0);
    }
    initial = state;
  };
  // Open the relaxing capacitors, but keep the charge on isolated plates.
  // A DC solve alone would lose the absolute endpoint of a coupled input.
  const limit = () => dc.floatingCharge && fixed.size
    ? c.solve(pins, Infinity, external, c.capV, fixed) : dc;

  // Integrate only accepted substeps. A different group can use different
  // subdivisions, so a branch contributes only on its own network's time line.
  const integrate = (start: Solution, dt: number, observe?: Observe): Interval => {
    const charge = new Map<string, number>();
    const peaks: Interval['peaks'] = new Map();
    let lastGroup: ChargeNetwork | undefined, previous = start, at = 0;
    const end = sample(dt, (group, seconds, state, withinStep) => {
      if (group !== lastGroup) {
        lastGroup = group;
        previous = start;
        at = 0;
      }
      for (const id of group.leds) {
        const sum = (previous.ledCurrent.get(id) ?? 0) + (state.ledCurrent.get(id) ?? 0);
        charge.set(id, (charge.get(id) ?? 0) + sum * (seconds - at) / 2);
      }
      for (const [pin, amps] of state.pinCurrent) {
        if (group.nets.has(c.mcuPin.get(pin)!) && Math.abs(amps) > (peaks.get(pin)?.amps ?? 0)) {
          peaks.set(pin, { amps: Math.abs(amps), seconds });
        }
      }
      observe?.(group, seconds, state, withinStep);
      previous = state;
      at = seconds;
    });
    for (const [id, initial] of start.ledCurrent) {
      if (charge.has(id)) continue;
      const tau = ledTaus.get(id);
      const target = dc.ledCurrent.get(id) ?? 0;
      charge.set(id, tau ? target * dt - (initial - target) * tau * Math.expm1(-dt / tau) : initial * dt);
    }
    return { end, charge, peaks };
  };
  return { held, sample, integrate, accept, taus, ledTaus, numerical, limit, moving: linear.size > 0 || numerical.size > 0 };
}
