import { describe, expect, it } from 'vitest';
import { Circuit } from '../src/circuit/circuit';
import { validateParts } from '../src/circuit/validate';
import { BoardSim, cyclesFromMs as ms } from '../src/sim/board-sim';
import { indicatorCircuit, marginalEnable, motorCircuit, seriesEnable } from './motor-fixture';
import type { Part } from '../src/circuit/parts';

describe('series LED paths', () => {
  const string: Part[] = [
    { kind: 'power', id: 'P', railPair: 0 },
    { kind: 'resistor', id: 'R', a: 'R0+8', b: '1A16', ohms: 330 },
    { kind: 'led', id: 'L1', color: 'red', anode: '1B16', cathode: '1B20' },
    { kind: 'led', id: 'L2', color: 'red', anode: '1C20', cathode: 'R0-20' },
  ];
  const solve = (parts: Part[]) => {
    expect(validateParts(parts)).toEqual([]);
    const s = new Circuit(parts).solve(new Map());
    expect(s.converged).toBe(true);
    return s.ledCurrent;
  };
  it('finds the complete path in either order, also with a 1 GΩ reference or intermediate resistor', () => {
    const amps = 1.2 / 360.2;
    for (const parts of [string, [...string].reverse(), string.concat({ kind: 'resistor', id: 'leak', a: '1D20', b: 'R0-21', ohms: 1e9 })]) {
      for (const current of solve(parts).values()) expect(current).toBeCloseTo(amps, 8);
    }
    const between: Part[] = [...string.slice(0, 3), { kind: 'resistor', id: 'R2', a: '1C20', b: '1A21', ohms: 100 },
      { kind: 'led', id: 'L2', color: 'red', anode: '1C21', cathode: 'R0-20' }];
    expect(solve(between).get('L2')).toBeCloseTo(1.2 / 460.2, 9);
  });
  it('keeps reversed, open and under-biased LED strings off', () => {
    for (const end of [{ anode: 'R0-20', cathode: '1C20' }, { anode: '1C20', cathode: '1C30' }]) {
      expect(solve([...string.slice(0, 3), { kind: 'led', id: 'L2', color: 'red', ...end }]).get('L1')).toBe(0);
    }
    expect(solve([...string.slice(0, 3), { kind: 'led', id: 'L2', color: 'red', anode: '1C20', cathode: '1C21' },
      { kind: 'led', id: 'L3', color: 'red', anode: '1D21', cathode: 'R0-21' }]).get('L1')).toBe(0);
  });
  it('solves more independent strings than nonlinear iterations', () => {
    const parts: Part[] = [string[0]];
    for (let i = 2; i <= 14; i++) parts.push(
      { kind: 'resistor', id: 'R' + i, a: 'R0+' + i, b: '1A' + i, ohms: 330 },
      { kind: 'led', id: 'X' + i, color: 'red', anode: '1B' + i, cathode: '1F' + i },
      { kind: 'led', id: 'Y' + i, color: 'red', anode: '1G' + i, cathode: 'R0-' + i },
    );
    for (const current of solve(parts).values()) expect(current).toBeCloseTo(1.2 / (360 + 13 * 0.2), 8);
  });
  it('shares current between parallel branches in a series string', () => {
    const result = solve([...string, { kind: 'led', id: 'L3', color: 'red', anode: '1D20', cathode: 'R0-21' }]);
    expect(result.get('L1')).toBeCloseTo(1.2 / (330.2 + 15 + 7.5), 9);
    expect(result.get('L3')).toBeCloseTo(result.get('L1')! / 2, 9);
  });
  it('releases EN with a loaded divider and two series LEDs', () => {
    const parts = seriesEnable();
    const b = new BoardSim(parts);
    b.run(ms(50));
    expect(b.netVoltage('2J10')).toBeCloseTo(2.09215, 4);
    expect(b.motors.get('M')?.rpm).toBe(0);
    expect(b.warnings.has('driver-input:H')).toBe(true);
    b.replaceParts(parts.filter(x => x.id !== 'L2'));
    b.run(ms(50));
    expect(b.motors.get('M')!.rpm).toBeGreaterThan(900);
  });
});

describe('LED loading of L293D control inputs', () => {
  for (const input of ['enable', 'forward'] as const) {
    it('releases the motor for an undefined ' + input + ' and recovers after editing the LED', () => {
      const parts = indicatorCircuit(input, 'down');
      expect(validateParts(parts)).toEqual([]);
      const sim = new BoardSim(parts);
      const motor = sim.motors.get('M')!;
      expect(sim.netVoltage('3A10')).toBeCloseTo(2.003, 2);
      expect(sim.ledCurrent('indicator')).toBeGreaterThan(0);
      expect(sim.warnings.has('driver-input:H')).toBe(true);
      expect(motor.volts).toBe(0);
      sim.run(ms(50));
      expect(motor.rpm).toBe(0);
      sim.replaceParts(parts.filter(p => p.id !== 'indicator'));
      expect(sim.netVoltage('3A10')).toBeGreaterThan(4.9);
      expect(motor.volts).toBeGreaterThan(3.9);
      expect(sim.warnings.size).toBe(0);
      sim.replaceParts(parts);
      expect(motor.volts).toBe(0);
      expect(sim.warnings.has('driver-input:H')).toBe(true);
    });

    it('drives the motor when an LED raises ' + input + ' above VIH', () => {
      const parts = indicatorCircuit(input, 'up');
      expect(validateParts(parts)).toEqual([]);
      // The voltage includes the 0.2 Ω supply drop from the enabled motor.
      const sim = new BoardSim(parts);
      const v = sim.netVoltage('3A10')!;
      expect(v).toBeCloseTo((sim.netVoltage('R2+42')! - 1.9) * 10000 / 10345, 6);
      expect(v).toBeGreaterThan(2.3);
      expect(sim.motors.get('M')!.volts).toBeGreaterThan(3.9);
      expect(sim.warnings.size).toBe(0);
      sim.run(ms(50));
      expect(sim.motors.get('M')!.rpm).toBeGreaterThan(900);
    });
  }

  it.each(['enable', 'forward', 'both'] as const)('loads the LED and collector shared with %s in both optical states', input => {
    const parts = indicatorCircuit(input, 'up', true);
    expect(validateParts(parts)).toEqual([]);
    const c = new Circuit(parts);
    for (const low of [false, true, false]) {
      if (low) c.illuminated.add('G');
      else c.illuminated.clear();
      const sol = c.solve(new Map());
      const voltage = sol.v[c.net('3E10')!];
      expect(sol.converged).toBe(true);
      expect(sol.ledCurrent.get('indicator')).toBeCloseTo((sol.v[c.net('R2+42')!] - 1.9 - voltage) / 345, 9);
      expect(sol.gates.get('G')).toMatchObject({ sinking: low, pullup: true });
      expect(sol.bridges.get('H')).toMatchObject({ powered: true, invalidInput: false });
      if (low) expect(voltage).toBeLessThan(1.5);
      else expect(voltage).toBeGreaterThan(3);
      expect(sol.drivenOutputs.has(c.net('2H12')!)).toBe(!low || input === 'forward');
    }
    const sim = new BoardSim(parts);
    expect(sim.photogates.get('G')!.high).toBe(true);
    expect(sim.motors.get('M')!.volts).toBeGreaterThan(3.9);
    for (let i = 0; i < 50 && !sim.photogates.get('G')!.low; i++) sim.run(ms(1));
    expect(sim.photogates.get('G')!.low).toBe(true);
    expect(sim.motors.get('M')!.volts).toBe(0);
    expect(sim.motors.get('M')!.braking).toBe(input === 'forward');
    expect(sim.warnings.size).toBe(0);
  });

  it('reports an insufficient pull-up even while the photogate is sinking', () => {
    const parts = indicatorCircuit('both', 'down', true);
    expect(validateParts(parts)).toEqual([]);
    const c = new Circuit(parts);
    for (const lit of [false, true]) {
      if (lit) c.illuminated.add('G');
      const sol = c.solve(new Map());
      expect(sol.converged).toBe(true);
      expect(sol.gates.get('G')).toMatchObject({ sinking: lit, pullup: false });
      expect(sol.bridges.get('H')!.invalidInput).toBe(!lit);
      expect(sol.drivenOutputs.size).toBe(0);
      if (lit) expect(sol.ledCurrent.get('indicator')).toBe(0);
    }
    const sim = new BoardSim(parts);
    expect(sim.warnings.has('gate-pullup:G')).toBe(true);
    expect(sim.warnings.has('driver-input:H')).toBe(true);
  });

  it('keeps an independent drive on when a lit collector is already grounded', () => {
    const parts = motorCircuit(false).map(p => p.kind === 'wire' && p.id === 'signal' ? { ...p, b: 'R1-52' } : p);
    expect(validateParts(parts)).toEqual([]);
    const c = new Circuit(parts);
    c.illuminated.add('G');
    const sol = c.solve(new Map());
    expect(sol.converged).toBe(true);
    expect(sol.gates.get('G')).toMatchObject({ sinking: true, short: true });
    expect(sol.drivenOutputs.size).toBe(2);
    expect(sol.v[c.net('2H12')!] - sol.v[c.net('2H15')!]).toBeGreaterThan(3.9);
  });

  it('warns and releases Y when its own load makes EN repeatedly cross the threshold', () => {
    const parts = marginalEnable();
    expect(validateParts(parts)).toEqual([]);
    const sim = new BoardSim(parts);
    expect(sim.warnings.has('circuit-unstable')).toBe(true);
    expect(sim.netVoltage('2J10')).toBeGreaterThan(2.3);
    expect(sim.motors.get('M')!.volts).toBe(0);
    sim.run(ms(50));
    expect(sim.motors.get('M')!.rpm).toBe(0);
    expect(sim.status.fuseBlown).toBe(false);
    sim.replaceParts(motorCircuit(false));
    expect(sim.warnings.has('circuit-unstable')).toBe(false);
    expect(sim.motors.get('M')!.volts).toBeGreaterThan(3.9);
  });
});
