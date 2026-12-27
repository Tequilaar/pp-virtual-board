import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadFirmware } from '../src/chip/firmware';
import type { Part } from '../src/circuit/parts';
import { occupiedHoles, validateParts } from '../src/circuit/validate';
import { BoardSim, cyclesFromMs as ms, cyclesFromUs as us, FREQ } from '../src/sim/board-sim';
import { exportWiring, importWiring, WiringFileError } from '../src/ui/wiring-file';
import { fwPath } from './helpers';
import { motorCircuit } from './motor-fixture';

function route(parts: Part[], changes: Record<string, string | null>) {
  return parts.filter(p => changes[p.id] !== null).map(p =>
    p.kind === 'wire' && changes[p.id] ? { ...p, b: changes[p.id]! } : p);
}
const firmware = () => loadFirmware(new Uint8Array(readFileSync(fwPath('motor_speed.elf')))).flash;

describe('L293D and DC motor', () => {
  it.each([false, true])('recognizes two series motors sharing a net, jumper=%s', jumper => {
    const parts: Part[] = [
      { kind: 'power', id: 'P', railPair: 0 },
      { kind: 'motor', id: 'M1', a: 'R0+8', b: '1A4' },
      { kind: 'motor', id: 'M2', a: jumper ? '2A7' : '1B4', b: 'R0-8' },
    ];
    if (jumper) parts.push({ kind: 'wire', id: 'W', a: '1B4', b: '2B7' });
    expect(validateParts(parts)).toEqual([]);
    const b = new BoardSim(parts);
    b.run(ms(100));
    for (const id of ['M1', 'M2']) {
      expect(b.motors.get(id)!.rpm).toBeGreaterThan(900);
      expect(b.motors.get(id)!.volts).toBeCloseTo(5 * 47 / 94.2, 6);
      expect(b.warnings.has('motor-open:' + id)).toBe(false);
    }
    b.replaceParts(parts.filter(p => p.id !== 'M2'));
    expect(b.warnings.has('motor-open:M1')).toBe(true);
    b.replaceParts(parts);
    expect(b.warnings.has('motor-open:M1')).toBe(false);
    b.replaceParts(parts.map(p => p.kind === 'motor' && p.id === 'M1' ? { ...p, b: 'R0-9' }
      : p.kind === 'motor' && p.id === 'M2' ? { ...p, a: 'R0+9' } : p));
    expect(b.circuit.openMotors.size).toBe(0);
    expect(b.motors.get('M1')!.volts).toBeGreaterThan(4.9);
  });

  it('switches the two bridges independently, includes motor current in supply load and releases disabled outputs', () => {
    const parts: Part[] = [
      ...route(motorCircuit(false), { unused: 'R1+18' }),
      { kind: 'wire', id: '3A', a: '2A16', b: 'R1-18' },
      { kind: 'wire', id: '4A', a: '2A11', b: 'R1+19' },
      { kind: 'motor', id: 'M2', a: '2C15', b: '2C12' },
    ];
    expect(validateParts(parts)).toEqual([]);
    const b = new BoardSim(parts);
    b.run(ms(100));
    const rpm = b.motors.get('M')!.rpm;
    expect(rpm).toBeGreaterThan(1400);
    expect(b.motors.get('M2')!.rpm).toBeCloseTo(-rpm);
    expect(b.circuit.solve(new Map()).supplyCurrent).toBeCloseTo(0.178, 2);
    b.replaceParts(route(parts, { enable: 'R1-9' }));
    expect(b.netVoltage('2H12')).toBeUndefined();
    expect(b.netVoltage('2H15')).toBeUndefined();
    expect(b.motors.get('M')!.braking).toBe(false);
    b.run(ms(50));
    expect(b.motors.get('M')!.rpm).toBeCloseTo(rpm * Math.exp(-0.5));
    expect(b.motors.get('M2')!.rpm).toBeLessThan(-rpm);
    b.replaceParts(route(parts, { forward: 'R1-11' }));
    expect(b.motors.get('M')!.braking).toBe(true);
    b.run(ms(50));
    expect(b.motors.get('M')!.rpm).toBeCloseTo(rpm * Math.exp(-2.5));
    b.replaceParts(route(parts, { forward: 'R1-11', reverse: 'R1+16' }));
    b.run(ms(100));
    expect(b.motors.get('M')!.rpm).toBeLessThan(-1400);
  });

  it('checks both supplies and common ground, floating inputs, shorts and recovery', () => {
    const parts = motorCircuit(false);
    const b = new BoardSim(parts);
    for (const cut of [['power2'], ['logic'], ['g4', 'g5', 'g12', 'g13']]) {
      b.replaceParts(parts.filter(p => !cut.includes(p.id)));
      expect(b.warnings.has('driver-power:H')).toBe(true);
      expect(b.motors.get('M')!.volts).toBe(0);
    }
    for (const cut of ['forward', 'enable']) {
      b.replaceParts(route(parts, { [cut]: null }));
      expect(b.warnings.has('driver-input:H')).toBe(true);
      expect(b.motors.get('M')!.volts).toBe(0);
    }
    b.replaceParts([...parts, { kind: 'wire', id: 'short', a: '2J12', b: '2J15' }]);
    expect(b.warnings.has('motor-short:M')).toBe(true);
    expect(b.warnings.has('driver-short:H')).toBe(true);
    expect(b.motors.get('M')!.volts).toBe(0);
    b.replaceParts(parts.map(p => p.kind === 'motor' ? { ...p, b: '3J15' } : p));
    expect(b.warnings.has('motor-open:M')).toBe(true);
    b.replaceParts(parts);
    expect([...b.warnings.keys()].filter(k => /^(driver|motor)-/.test(k))).toEqual([]);
    expect(b.motors.get('M')!.volts).toBeGreaterThan(3.9);
    b.setSwitch(false);
    expect(b.motors.get('M')!.volts).toBe(0);
  });

  it('draws fault current from the rail and recovers only after repair and fuse replacement', () => {
    const parts = motorCircuit(false);
    const b = new BoardSim(parts);
    b.replaceParts([...parts, { kind: 'wire', id: 'short', a: '2J12', b: 'R1-19' }]);
    // The short draws through the high-side driver, so it must persist for the fuse delay.
    expect(b.warnings.has('driver-short:H')).toBe(true);
    b.run(us(99));
    expect(b.status.fuseBlown).toBe(false);
    b.run(us(1));
    expect(b.status.fuseBlown).toBe(true);
    expect(b.motors.get('M')!.volts).toBe(0);
    b.replaceParts(parts);
    expect(b.status.fuseBlown).toBe(true);
    b.replaceFuse();
    expect(b.status.fuseBlown).toBe(false);
    expect(b.motors.get('M')!.volts).toBeGreaterThan(3.9);
  });
});

describe('optical speed feedback', () => {
  it('keeps filtered gate and firmware capture timing independent of run partitions', () => {
    const parts: Part[] = [...motorCircuit(),
      { kind: 'resistor', id: 'pull', a: '2B22', b: 'R1+22', ohms: 1000 },
      { kind: 'capacitor', id: 'filter', a: '2D22', b: 'R1-22', farads: 1e-6 }];
    const end = ms(100);
    const trial = (chunk: number) => {
      const b = new BoardSim(parts, firmware(), { startupCycles: 0 });
      while (b.cycles < end) b.run(Math.min(chunk, end - b.cycles));
      const data = b.mcu!.cpu.data;
      const gate = b.photogates.get('G')!;
      expect(gate.marks).toBeGreaterThan(2);
      expect([gate.pulses, data[0x3e]]).toEqual([gate.marks, gate.marks]);
      return [b.cycles, gate.marks, data[0x4a] + 256 * data[0x4b], b.netVoltage('2C22')];
    };
    const whole = trial(end);
    for (const chunk of [1175, 357]) expect(trial(chunk)).toEqual(whole);
  });

  it.each([100e-9, 1e-6])('counts each filtered OUT falling edge once with 1 kΩ and %s F', (farads) => {
    const parts: Part[] = [...motorCircuit(),
      { kind: 'resistor', id: 'pull', a: '2B22', b: 'R1+22', ohms: 1000 },
      { kind: 'capacitor', id: 'filter', a: '2D22', b: 'R1-22', farads }];
    expect(validateParts(parts)).toEqual([]);
    const b = new BoardSim(parts, firmware());
    b.run(ms(550));
    const marks = Math.floor(b.motors.get('M')!.turns * 8 + 0.5);
    expect(marks).toBe(61);
    expect(b.photogates.get('G')!.marks).toBe(marks);
    expect(b.mcu!.cpu.data[0x3e]).toBe(marks);
    expect(b.photogates.get('G')!.pulses).toBe(marks);
    expect(b.warnings.has('gate-pullup:G')).toBe(false);
  });

  it('tracks both directions through the undefined band and re-arms only on a confirmed high', () => {
    const parts: Part[] = [...motorCircuit(false),
      { kind: 'resistor', id: 'pull', a: '2B22', b: 'R1+22', ohms: 1000 },
      { kind: 'capacitor', id: 'filter', a: '2D22', b: 'R1-22', farads: 1e-6 }];
    const b = new BoardSim(parts);
    let falling = 0, rising = 0;
    for (let i = 0; i < 4000; i++) {
      b.run(us(10));
      const g = b.photogates.get('G')!;
      if (!g.marks) continue;
      const v = b.netVoltage('2C22')!;
      if (v > 1.5 && v < 3) {
        if (g.illuminated) {
          falling++;
          expect(g).toMatchObject({ high: true, low: false, pulses: 0 });
        } else {
          rising++;
          expect(g).toMatchObject({ high: false, low: true, pulses: 1 });
        }
      }
      if (rising && v >= 3) break;
    }
    expect(falling).toBeGreaterThan(1);
    expect(rising).toBeGreaterThan(1);
    expect(b.photogates.get('G')).toMatchObject({ high: true, marks: 1, pulses: 1 });
    b.replaceParts(parts.map(p => p.kind === 'photogate' ? { ...p, signal: '2C24' } : p));
    b.run(ms(20));
    expect(b.photogates.get('G')!.pulses).toBe(0);
    expect(b.warnings.has('gate-pullup:G')).toBe(true);
  });

  it('keeps the conservative OUT count distinct from the typical MCU threshold on a marginal signal', () => {
    const b = new BoardSim([...motorCircuit(),
      { kind: 'resistor', id: 'pull', a: '2B22', b: 'R1+22', ohms: 4700 },
      { kind: 'capacitor', id: 'filter', a: '2D22', b: 'R1-22', farads: 1e-6 }], firmware());
    b.run(ms(550));
    const g = b.photogates.get('G')!;
    expect(g.marks).toBe(61);
    expect(g.pulses).toBeGreaterThan(0);
    expect(g.pulses).toBeLessThan(g.marks);
    expect(b.mcu!.cpu.data[0x3e]).toBe(g.marks);
  });

  it('distinguishes rotor marks, confirmed OUT pulses and ICP captures with insufficient bandwidth', () => {
    const b = new BoardSim([...motorCircuit(),
      { kind: 'capacitor', id: 'filter', a: '2D22', b: 'R1-22', farads: 1e-6 }],
      firmware());
    b.run(ms(550));
    expect(Math.floor(b.motors.get('M')!.turns * 8 + 0.5)).toBe(61);
    expect(b.photogates.get('G')!.marks).toBe(61);
    expect(b.photogates.get('G')!.pulses).toBeLessThan(5);
    expect(b.mcu!.cpu.data[0x3e]).toBeLessThan(5);
    expect(b.warnings.has('gate-pullup:G')).toBe(false);
  });

  it.each(['enable', 'forward'])('samples the photogate on the bridge %s input before driving Y', (input) => {
    const parts: Part[] = [
      ...route(motorCircuit(false), { [input]: '2D22', signal: null })
        .map(p => p.kind === 'photogate' ? { ...p, motor: 'M2' } : p),
      { kind: 'motor', id: 'M2', a: 'R1+59', b: 'R1-59' },
      { kind: 'resistor', id: 'pull', a: '2B22', b: 'R1+22', ohms: 10000 },
    ];
    expect(validateParts(parts)).toEqual([]);
    const b = new BoardSim(parts);
    const motor = b.motors.get('M')!;
    expect(b.netVoltage('2D22')).toBeGreaterThan(4.5);
    expect(motor.volts).toBeGreaterThan(3.9);
    for (let i = 0; i < 50 && !b.photogates.get('G')!.low; i++) b.run(ms(1));
    expect(b.netVoltage('2D22')).toBeLessThan(0.1);
    expect(motor.volts).toBe(0);
    expect(motor.braking).toBe(input === 'forward');
    expect(b.warnings.has('driver-input:H')).toBe(false);
    for (let i = 0; i < 50 && !b.photogates.get('G')!.high; i++) b.run(ms(1));
    expect(b.netVoltage('2D22')).toBeGreaterThan(4.5);
    expect(motor.volts).toBeGreaterThan(3.9);
    expect(motor.braking).toBe(false);
  });

  it('runs real OC0A PWM through a loaded bridge, measures its rotor with ICP1 and restores the whole program', () => {
    const parts = motorCircuit();
    const flash = firmware();
    const file = exportWiring(parts, { name: 'motor_speed.elf', flash });
    expect(JSON.parse(file).version).toBe(1);
    const copy = importWiring(file);
    expect(copy.parts).toEqual(parts);
    expect(copy.program!.flash).toEqual(flash);
    const b = new BoardSim(copy.parts, copy.program!.flash, { startupCycles: 0 });
    b.run(ms(400));
    const motor = b.motors.get('M')!;
    const gate = b.photogates.get('G')!;
    const data = b.mcu!.cpu.data;
    expect(motor.rpm).toBeGreaterThan(1130);
    expect(motor.rpm).toBeLessThan(1210);
    expect(gate.pulses).toBe(Math.floor(motor.turns * 8 + 0.5));
    expect(gate.pulses).toBeGreaterThan(40);
    expect(data[0x3e]).toBe(gate.pulses);
    const measured = 60 * FREQ / (64 * 8 * (data[0x4a] + 256 * data[0x4b]));
    expect(Math.abs(measured - motor.rpm)).toBeLessThan(15);
    expect([...b.warnings.keys()]).toEqual([]);
    b.replaceParts(parts.filter(p => p.id !== 'M'));
    expect(b.warnings.has('gate-motor:G')).toBe(true);
    expect(b.motors.size).toBe(0);
    b.run(ms(30));
    expect(data[0x3e]).toBe(gate.pulses);
    b.replaceParts(parts);
    expect(b.motors.get('M')!.rpm).toBe(0);
    expect(b.photogates.get('G')!.pulses).toBe(0);
    b.run(ms(75));
    expect(data[0x3e]).toBeGreaterThan(gate.pulses);
    b.replaceParts(parts.filter(p => p.id !== 'G'));
    expect(b.photogates.size).toBe(0);
    expect(b.netVoltage('1I35')).toBeGreaterThan(4.5);
  });

  it('requires power and a pull-up, detects shorts, and releases OUT after live removal', () => {
    const parts: Part[] = [...motorCircuit(false), { kind: 'resistor', id: 'pull', a: '2B22', b: 'R1+22', ohms: 10000 }];
    const b = new BoardSim(parts.filter(p => p.id !== 'pull'));
    expect(b.warnings.has('gate-pullup:G')).toBe(true);
    b.run(ms(100));
    expect(b.photogates.get('G')!.pulses).toBe(0);
    b.replaceParts(route(parts, { signal: 'R1+23' }));
    expect(b.warnings.has('gate-short:G')).toBe(true);
    b.replaceParts(parts);
    b.run(ms(50));
    expect(b.photogates.get('G')!.pulses).toBeGreaterThan(5);
    for (let i = 0; i < 50 && !b.photogates.get('G')!.low; i++) b.run(ms(0.1));
    expect(b.netVoltage('2C22')).toBeLessThan(0.1);
    b.replaceParts(route(parts, { 'gate+': null }));
    expect(b.warnings.has('gate-power:G')).toBe(true);
    expect(b.netVoltage('2C22')).toBeGreaterThan(4.5);
    b.replaceParts(parts.filter(p => p.id !== 'G'));
    expect(b.netVoltage('2A22')).toBeGreaterThan(4.5);
    expect(b.warnings.has('gate-power:G')).toBe(false);
  });

  it('validates all 16 holes, motor coupling and slot bounds before import', () => {
    const parts = motorCircuit();
    expect(occupiedHoles(parts.find(p => p.kind === 'l293d')!)).toHaveLength(16);
    for (const patch of [{ motor: '' }, { motor: 42 }, { slots: 0 }, { slots: 1.5 }, { slots: 61 }, { extra: true }]) {
      const bad = parts.map(p => p.kind === 'photogate' ? { ...p, ...patch } : p);
      expect(() => importWiring(JSON.stringify({ ...JSON.parse(exportWiring(parts)), parts: bad }))).toThrow(WiringFileError);
    }
    expect(validateParts([...parts, { kind: 'l293d', id: 'edge', block: 4, col: 54 }])[0].code).toBe('bad-hole');
    expect(validateParts([...parts, { kind: 'motor', id: 'overlap', a: '2F17', b: '4E1' }])[0].code).toBe('hole-used-twice');
  });
});
