/** Reference-board faults and live edits. All the wiring mistakes here can be built with the editor. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadFirmware } from '../src/chip/firmware';
import type { Part } from '../src/circuit/parts';
import { validateParts } from '../src/circuit/validate';
import { BoardSim, cyclesFromMs as ms, cyclesFromUs as us } from '../src/sim/board-sim';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { basicSetup, buttonCircuit, encoderCircuit, jtagCircuit, lcdCircuit, without } from './fixtures';
import { fwPath } from './helpers';

const firmware = (name: string) => loadFirmware(new Uint8Array(readFileSync(fwPath(name + '.elf')))).flash;
const wire = (a: string, b: string): Part => ({ kind: 'wire', id: 'jumper', a, b });
function board(parts: Part[], program?: string) {
  expect(validateParts(parts)).toEqual([]);
  return new BoardSim(parts, program ? firmware(program) : undefined, { startupCycles: 0 });
}

describe('fixed clock and start-up conditions', () => {
  it.each([['1I27', '1I28'], ['1I27', 'R1+46'], ['1I28', 'R1-46']])('a direct short %s ↔ %s stops the chip until repaired', (a, b) => {
    const sim = board(basicSetup(), 'led_pd0');
    sim.run(ms(1));
    expect(sim.status.running).toBe(true);
    const short = [...basicSetup(), wire(a, b)];
    expect(validateParts(short)).toEqual([]);
    sim.replaceParts(short);
    sim.run(ms(1));
    expect(sim.status).toMatchObject({ powered: true, oscillator: false, running: false });
    expect(sim.ledCurrent('led1')).toBe(0);
    expect(sim.warnings.has('crystal-short')).toBe(true);
    sim.replaceParts(basicSetup());
    sim.run(ms(1));
    expect(sim.status.running).toBe(true);
    expect(sim.warnings.size).toBe(0);
  });

  it('refuses other frequencies on import, export and direct simulation', () => {
    const parts = basicSetup().map((p) => p.kind === 'crystal' ? { ...p, hz: 8_000_000 } : p);
    const file = JSON.stringify({ format: 'pp-virtual-board/wiring', version: 1, parts });
    expect(() => importWiring(file)).toThrow(/crystal-frequency/);
    expect(() => exportWiring(parts)).toThrow(/crystal-frequency/);
    const sim = new BoardSim(parts, firmware('led_pd0'));
    sim.run(ms(100));
    expect(sim.status).toMatchObject({ oscillator: false, starting: false, running: false });
    expect(sim.warnings.has('crystal-frequency')).toBe(true);
  });

  it('keeps the documented simplifications for load capacitors, one ground and AVCC', () => {
    const sim = board(without(basicSetup(), 'c1', 'c2', 'gnd31', 'avcc'), 'led_pd0');
    expect(sim.status.running).toBe(true);
    expect([...sim.warnings.keys()].sort()).toEqual(['no-avcc', 'one-gnd']);
  });

  it('a replacement chip gets its full start-up delay even if the old chip had a pending start', () => {
    const sim = new BoardSim(basicSetup(), firmware('led_pd0'));
    sim.run(ms(50));
    sim.replaceParts(without(basicSetup(), 'u1'));
    sim.replaceParts(basicSetup());
    sim.run(ms(20));
    expect(sim.status).toMatchObject({ running: false, starting: true });
    sim.run(ms(50));
    expect(sim.status.running).toBe(true);
  });
});

describe('JTAG continuity and isolation', () => {
  const plug: Part = { kind: 'jtag', id: 'plug', block: 1, row: 'C', col: 25, rst: '1H24' };
  const pins = [['TCK', '1B32'], ['TMS', '1B31'], ['TDO', '1B30'], ['TDI', '1B29'], ['RST', '1I24']] as const;
  const rails = [['VCC', 'R1+50'], ['GND', 'R1-50']] as const;
  it('names missing VTref, RESET and both ground returns separately', () => {
    const sim = board(without(jtagCircuit(), 'j_rst', 'j_vcc', 'j_gnd1', 'j_gnd9'));
    expect(sim.status.powered).toBe(true);
    expect(sim.jtagCheck()).toEqual(['RST-RESET', 'VCC-VCC', 'GND1', 'GND9']);
  });
  for (const [label, parts] of [['10-pin header', jtagCircuit()], ['8-pin plug', [...basicSetup(), plug]]] as const) {
    it(label + ' detects every pair of shorted signals and shorts to either supply rail', () => {
      expect(board([...parts]).jtagCheck()).toEqual([]);
      for (const [index, [name, a]] of pins.entries()) {
        for (const [other, b] of [...pins.slice(index + 1), ...rails]) {
          const sim = board([...parts, wire(a, b)]);
          expect(sim.jtagCheck(), name + ' to ' + other).toEqual(['short:' + name + ':' + other]);
        }
      }
    });
    it(label + ' allows a RESET pull-up and rejects a disconnected return', () => {
      expect(board([...parts, { kind: 'resistor', id: 'pull', a: '1I24', b: 'R1+50', ohms: 10_000 }]).jtagCheck()).toEqual([]);
      const missing = parts.includes(plug) ? without([...parts], 'gnd31') : without([...parts], 'j_gnd9');
      expect(board(missing).jtagCheck()).toContain(parts.includes(plug) ? 'GND1' : 'GND9');
    });
  }
});

describe('servo supply and PWM', () => {
  const servo: Extract<Part, { kind: 'servo' }> = { kind: 'servo', id: 'S', gnd: '3A1', vcc: '3A2', signal: '3A3' };
  const parts: Part[] = [
    ...basicSetup(), servo,
    { ...wire('3B1', 'R1-51'), id: 'return' },
    { ...wire('3B2', 'R1+52'), id: 'supply' },
    { ...wire('3B3', '1H33'), id: 'signal' },
  ];
  it.each(['return', 'supply', 'signal'])('does not move with an open %s lead', (lead) => {
    const sim = board(without(parts, lead), 'servo_pwm');
    sim.run(ms(180));
    expect(sim.servos.get('S')).toMatchObject({ powered: lead === 'signal', angle: 90, lastPulseUs: null });
    expect(sim.warnings.has(lead === 'signal' ? 'servo-signal:S' : 'servo-power:S')).toBe(true);
    sim.replaceParts(parts);
    sim.run(ms(200));
    expect(sim.servos.get('S')!.angle).toBeCloseTo(180, 0);
    expect(sim.warnings.size).toBe(0);
  });

  it('disconnecting a high signal cannot complete a false pulse or revive an old target', () => {
    const high = parts.map((p): Part => p.id === 'signal' ? wire('3B3', 'R1+55') : p);
    const sim = board(high);
    sim.run(us(200));
    sim.replaceParts(without(high, 'jumper'));
    expect(sim.servos.get('S')).toMatchObject({ highSince: null, lastPulseUs: null, target: 90 });
    sim.run(ms(50));
    expect(sim.servos.get('S')!.angle).toBe(90);
  });
});

describe('contacts and state lifetime', () => {
  it('disabling bounce during a spike settles the button without discarding queued turns', () => {
    const sim = board([...encoderCircuit(), { kind: 'button', id: 'B', a: '4A3', b: '4A5' }]);
    sim.turnEncoder('ENC', 1);
    sim.setButton('B', true);
    while (sim.cycles < ms(5) && sim.circuit.closed.has('B')) sim.run(us(2));
    expect(sim.circuit.closed.has('B')).toBe(false);
    sim.bounce = false;
    expect(sim.circuit.closed.has('B')).toBe(true);
    sim.run(ms(40));
    expect([...sim.circuit.closed]).toEqual(['B']);
    expect(sim.encoderDetents.get('ENC')).toBe(1);
  });

  it('immediate contact changes leave no electrical spikes for the next run', () => {
    const sim = board(buttonCircuit(false));
    sim.setButton('S1', true);
    sim.setButton('S1', false, true);
    for (let i = 0; i < 2500; i++) {
      sim.run(us(2));
      if (sim.circuit.closed.has('S1')) throw new Error(`unexpected press at cycle ${sim.cycles}`);
    }
  });

  it('a floating input warning disappears with the button, even when the MCU stops', () => {
    const sim = board(without(buttonCircuit(false), 'R_pu'), 'button_follow');
    sim.run(ms(1));
    expect(sim.warningParams.get('floating:PD3')).toEqual({ pin: 'PD3' });
    sim.replaceParts([]);
    expect(sim.warnings.size + sim.warningParams.size).toBe(0);
  });

  it('repairing a bad layout or a pin overload removes the corresponding warning', () => {
    const sim = new BoardSim([wire('1K99', '1A11')], firmware('led_pd0'), { startupCycles: 0 });
    expect([...sim.warnings.keys()].some((code) => code.startsWith('layout:'))).toBe(true);
    const load: Part = { kind: 'resistor', id: 'load', ohms: 10, a: '1I29', b: 'R1-55' };
    sim.replaceParts([...basicSetup(), load]);
    sim.run(ms(1));
    expect([...sim.warnings.keys()]).toEqual(['overload:PD0']);
    sim.replaceParts(basicSetup());
    expect(sim.warnings.size + sim.warningParams.size).toBe(0);
  });

  it('retains a burnt LED while rewiring and forgets its damage when the LED is replaced', () => {
    const overloaded = basicSetup().map((p): Part => p.kind === 'resistor' ? { ...p, ohms: 1 } : p);
    const sim = board(overloaded, 'led_pd0');
    sim.run(ms(1));
    sim.replaceParts(basicSetup());
    expect(sim.warnings.has('burnt:led1')).toBe(true);
    sim.replaceParts(without(basicSetup(), 'led1'));
    expect(sim.warnings.size + sim.warningParams.size).toBe(0);
    sim.replaceParts(basicSetup());
    expect(sim.ledCurrent('led1')).toBeGreaterThan(0);
  });

  it('only the last press or release survives overlapping bounce windows, even at the same cycle', () => {
    const sim = board([...buttonCircuit(false), ...encoderCircuit().filter((p) => p.kind === 'encoder')]);
    for (let i = 0; i < 10; i++) {
      sim.setButton('S1', true);
      sim.setEncoderSwitch('ENC', true);
      if (i % 2) sim.run(us(10));
      sim.setButton('S1', false);
      sim.setEncoderSwitch('ENC', false);
      sim.run(ms(5));
      expect([...sim.circuit.closed]).toEqual([]);
    }
  });

  it('removing and reinserting an encoder drops its pending turns, contacts and position', () => {
    const sim = board(encoderCircuit());
    sim.turnEncoder('ENC', 1);
    sim.turnEncoder('ENC', 1);
    sim.turnEncoder('ENC', 1);
    sim.run(ms(36));
    expect(sim.encoderDetents.get('ENC')).toBe(1);
    sim.setEncoderSwitch('ENC', true);
    sim.replaceParts(basicSetup());
    expect(sim.encoderDetents.size).toBe(0);
    sim.replaceParts(encoderCircuit());
    sim.turnEncoder('ENC', -1);
    sim.run(ms(35));
    expect(sim.encoderDetents.get('ENC')).toBe(-1);
    sim.run(ms(100));
    expect(sim.encoderDetents.get('ENC')).toBe(-1);
    expect([...sim.circuit.closed]).toEqual([]);
  });

  it('an unrelated wiring edit preserves a queued detent and a held button', () => {
    const parts = [...encoderCircuit(), { kind: 'button' as const, id: 'btn', a: '4A3', b: '4A5' }];
    const sim = board(parts);
    sim.turnEncoder('ENC', 1);
    sim.setButton('btn', true);
    sim.replaceParts([...parts, wire('4A10', '4A11')]);
    sim.run(ms(36));
    expect(sim.encoderDetents.get('ENC')).toBe(1);
    expect([...sim.circuit.closed]).toEqual(['btn']);
  });

  it('clearing the board removes stale output averages, devices, errors and warning parameters', () => {
    const sim = board([...lcdCircuit(), { kind: 'servo', id: 'SV', vcc: '3A51', gnd: '3A52', signal: '3A53' }], 'led_pd0');
    sim.run(ms(2));
    expect(sim.ledCurrent('led1')).toBeGreaterThan(0);
    expect(sim.warnings.has('servo-power:SV')).toBe(true);
    sim.replaceParts([]);
    expect(sim.servos.size + sim.lcds.size).toBe(0);
    expect([...sim.takeLedAverage()]).toEqual([]);
    expect([...sim.warnings]).toEqual([]);
    expect([...sim.warningParams]).toEqual([]);
  });

  it('retains a blown fuse while rewiring and starts fresh with a replacement board', () => {
    const sim = board([...basicSetup(), wire('R1+40', 'R1-40')]);
    sim.replaceParts(basicSetup());
    expect(sim.status.fuseBlown).toBe(true);
    sim.replaceParts([]);
    expect(sim.warnings.size).toBe(0);
    sim.replaceParts(basicSetup());
    expect(sim.status).toMatchObject({ powered: true, fuseBlown: false });
  });
});
