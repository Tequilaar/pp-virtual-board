import { readFileSync } from 'node:fs';
import { clockConfig } from 'avr8js';
import { describe, expect, it } from 'vitest';
import { portA, portD } from '../src/chip/atmega1284p';
import { loadFirmware } from '../src/chip/firmware';
import { Circuit, R_PIN_DRIVE } from '../src/circuit/circuit';
import type { Part } from '../src/circuit/parts';
import { validateParts } from '../src/circuit/validate';
import { BoardSim, STARTUP_CYCLES, cyclesFromMs as ms, cyclesFromUs as us } from '../src/sim/board-sim';
import { basicSetup, buttonCircuit, without } from './fixtures';
import { fwPath } from './helpers';

const wire = (id: string, a: string, b: string): Part => ({ kind: 'wire', id, a, b });
const cap = (farads: number, a = '1H25', b = '1H26'): Part => ({ kind: 'capacitor', id: 'C', farads, a, b });
const rail: Part = { kind: 'power', id: 'P', railPair: 0 };
const load = { kind: 'resistor', id: 'load', ohms: 5, a: 'R0+8', b: 'R0-8' } satisfies Part;
const feedback = wire('feedback', '1I29', '1I25');

function board(parts: Part[], firmware?: string, startupCycles = 0) {
  expect(validateParts(parts)).toEqual([]);
  const flash = firmware ? loadFirmware(new Uint8Array(readFileSync(fwPath(firmware + '.elf')))).flash : undefined;
  return new BoardSim(parts, flash, { bounce: false, startupCycles });
}

describe('oscillator and CPU time', () => {
  it.each([['pwm', 1], ['clock_pwm', 8]] as const)('measures a real 1.5 ms servo pulse with %s', (fw, div) => {
    const sim = board([...basicSetup(), { kind: 'servo', id: 'S', gnd: 'R1-56', vcc: 'R1+56', signal: '1H34' }], fw);
    sim.run(ms(110));
    const m = sim.mcu!;
    expect(m.clock.prescaler).toBe(div);
    expect(sim.cycles - ms(110)).toBeLessThan(2 * div);
    expect(m.seconds).toBeCloseTo(m.clock.timeMillis / 1000, 10);
    expect(m.seconds).toBeCloseTo(0.110, 5);
    expect(sim.servos.get('S')).toMatchObject({ powered: true, lastPulseUs: 1500, target: 90 });
    const time = sim.cycles;
    sim.replaceParts([]);
    sim.run(ms(5));
    expect(sim.cycles).toBe(time + ms(5));
  });

  it('keeps elapsed time across valid, locked and expired CLKPR writes', () => {
    const sim = new BoardSim(basicSetup(), new Uint8Array(0), { startupCycles: 0 });
    const m = sim.mcu!;
    const write = (value: number) => m.cpu.writeData(clockConfig.CLKPR, value);
    const baud = m.usart0.baudRate;
    sim.run(13);
    write(3);
    write(128);
    sim.run(5);
    write(3);
    expect(m.clock.prescaler).toBe(1);
    write(128);
    write(3);
    sim.run(80);
    expect(m.usart0.baudRate).toBe(Math.floor(baud / 8));
    expect([sim.cycles, m.cpu.cycles]).toEqual([98, 28]);
    write(128);
    write(0);
    m.run(4);
    expect([sim.cycles, m.cpu.cycles, m.usart0.baudRate]).toEqual([102, 32, baud]);
  });
});

describe('pin current between warning refreshes', () => {
  it('expires a higher peak even when both currents first occurred in one millisecond', () => {
    const sim = new BoardSim([...basicSetup(), wire('fight', '1A16', '1A17'),
      { kind: 'button', id: 'S', a: '1B16', b: 'R0-43' }], Uint8Array.of(255, 207), { bounce: false, startupCycles: 0 });
    sim.setButton('S', true);
    sim.mcu!.cpu.writeData(portA.DDR, 3);
    sim.mcu!.cpu.writeData(portA.PORT, 1);
    sim.run(us(100));
    sim.setButton('S', false);
    sim.run(us(800));
    expect(sim.warningParams.get('overload:PA0')?.mA).toBe('124');
    sim.run(us(249400));
    expect(sim.warningParams.get('overload:PA0')?.mA).toBe('62');
  });

  const short = [...basicSetup(), wire('short', '1I29', 'R1-40')];
  const code = 'overload:PD0';

  it.each([[0, 0, 1], [0, 5000, 1], [0, 15000, 1], [STARTUP_CYCLES, 0, 1], [STARTUP_CYCLES, 0, 20]])(
    'reports every sample of a 1 kHz intermittent short (startup %i, phase %i, step %i ms)', (startup, phase, step) => {
      const sim = board(short, 'square_pd0', startup);
      // Step from power-on without aligning the first sample to the end of startup.
      sim.run(phase);
      for (let i = 0; i < Math.ceil((startup + ms(1)) / ms(step)); i++) sim.run(ms(step));
      let seen = 0;
      for (let i = 0; i < 30; i++) {
        sim.run(ms(step));
        if (sim.warningParams.get(code)?.mA === '124') seen++;
      }
      expect(seen).toBe(30);
      expect(sim.status.fuseBlown).toBe(false);
      sim.replaceParts(basicSetup());
      expect(sim.warningParams.has(code)).toBe(false);
      sim.run(ms(2));
      expect(sim.warnings.has(code)).toBe(false);
    });

  it('holds a single pulse until its deadline in simulation time, even while idle', () => {
    const sim = new BoardSim(short, new Uint8Array([0xff, 0xcf]), { startupCycles: 0 });
    const cpu = sim.mcu!.cpu;
    cpu.writeData(portD.DDR, 1);
    cpu.writeData(portD.PORT, 1);
    sim.run(4);
    cpu.writeData(portD.PORT, 0);
    sim.run(ms(250) - 2);
    expect(sim.warningParams.get(code)).toEqual({ pin: 'PD0', mA: '124' });
    sim.run(0);
    expect(sim.warnings.has(code)).toBe(true);
    sim.run(2);
    expect(sim.warnings.has(code)).toBe(false);
    expect(sim.warningParams.has(code)).toBe(false);
  });

  it('expires the higher peak independently of a later smaller overload, including sink current', () => {
    // Release the hard short and leave the opposing drivers connected.
    const parts: Part[] = [...basicSetup(), wire('fight', '1A16', '1A17'),
      { kind: 'button', id: 'S', a: '1B16', b: 'R0-43' }];
    expect(validateParts(parts)).toEqual([]);
    const sim = new BoardSim(parts, new Uint8Array([0xff, 0xcf]), { bounce: false, startupCycles: 0 });
    const cpu = sim.mcu!.cpu;
    sim.setButton('S', true);
    cpu.writeData(portA.DDR, 3);
    cpu.writeData(portA.PORT, 1);
    sim.run(ms(10));
    sim.setButton('S', false);
    sim.run(ms(10));
    expect(sim.warningParams.get('overload:PA0')?.mA).toBe('124');
    expect(sim.warningParams.get('overload:PA1')?.mA).toBe('62');
    sim.run(ms(241));
    expect(sim.warningParams.get('overload:PA0')?.mA).toBe('62');
    expect(sim.warningParams.get('overload:PA1')?.mA).toBe('62');
    sim.setSwitch(false);
    expect([...sim.warnings.keys()].some(k => k.startsWith('overload:'))).toBe(false);
  });

  it('drops held peaks on reset, program replacement, power loss and MCU removal', () => {
    const sim = board(short, 'square_pd0');
    const pulse = () => {
      sim.run(ms(2));
      expect(sim.warnings.has(code)).toBe(true);
    };
    pulse();
    sim.setSwitch(false);
    expect(sim.warnings.has(code)).toBe(false);
    sim.setSwitch(true);
    pulse();
    sim.loadProgram(loadFirmware(readFileSync(fwPath('square_pd0.elf'))).flash);
    expect(sim.warnings.has(code)).toBe(false);
    pulse();
    sim.replaceParts([...short, wire('reset', '1H24', 'R1-50')]);
    expect(sim.status.inReset).toBe(true);
    expect(sim.warnings.has(code)).toBe(false);
    sim.replaceParts(short);
    pulse();
    sim.replaceParts(without(short, 'u1'));
    expect(sim.warnings.has(code)).toBe(false);
  });
});

describe('pin current and supply', () => {
  it('counts PD0 shorted to ground, includes its supply load and clears the warning on repair', () => {
    const short = [...basicSetup(), wire('short', '1I29', 'R1-40')];
    const sim = board(short, 'led_pd0');
    sim.run(ms(1));
    const sol = sim.circuit.solve(new Map([['PD0', 'high']]));
    const vcc = sim.netVoltage('1F25')!;
    expect(sol.pinCurrent.get('PD0')).toBeCloseTo(vcc / R_PIN_DRIVE, 6);
    expect(sol.supplyCurrent).toBeGreaterThanOrEqual(sol.pinCurrent.get('PD0')!);
    expect(vcc).toBeCloseTo(4.975, 3);
    expect(sim.netVoltage('1F29')).toBe(0);
    expect(sim.warningParams.get('overload:PD0')).toEqual({ pin: 'PD0', mA: '124' });
    expect(sim.status).toMatchObject({ running: true, fuseBlown: false });
    sim.replaceParts(basicSetup());
    expect(sim.ledCurrent('led1')).toBeCloseTo(0.00753, 5);
    expect(sim.warnings.size + sim.warningParams.size).toBe(0);
  });

  it('a low output tied to VCC sinks current, while a high output on the same rail draws none', () => {
    const sim = board([...buttonCircuit(false), feedback], 'button_follow');
    sim.run(ms(1));
    const sol = sim.circuit.solve(new Map([['PD0', 'low']]));
    expect(sol.pinCurrent.get('PD0')).toBeCloseTo(-sol.v[sim.circuit.supply!] / R_PIN_DRIVE, 6);
    expect(sim.warnings.has('overload:PD0')).toBe(true);
    sim.setButton('S1', true);
    sim.run(ms(1));
    expect(sim.circuit.solve(new Map([['PD0', 'high']])).pinCurrent.get('PD0')).toBe(0);
    // The live current is already zero, but the recent sink current is still visible.
    expect(sim.warningParams.get('overload:PD0')?.mA).toBe('124');
    sim.run(ms(250));
    expect(sim.warnings.has('overload:PD0')).toBe(false);
  });

  it('reports both sides of opposing outputs, including equal and opposite currents', () => {
    // The first counter value holds PA0 high and PA1 low for 20 µs.
    const sim = board([...basicSetup(), wire('fight', '1A16', '1A17')], 'counter_leds');
    sim.run(us(10));
    const { pinCurrent } = sim.circuit.solve(new Map([['PA0', 'high'], ['PA1', 'low']]));
    expect(pinCurrent.get('PA0')).toBeCloseTo(0.0623, 4);
    expect(pinCurrent.get('PA1')).toBeCloseTo(-pinCurrent.get('PA0')!, 8);
    expect([...sim.warnings.keys()].sort()).toEqual(['overload:PA0', 'overload:PA1']);
    sim.replaceParts(basicSetup());
    expect(sim.warnings.size).toBe(0);
  });

  it('cannot run from its own PD0 after switch-off, even after 100 ms', () => {
    const sim = board([...basicSetup(), feedback], 'led_pd0');
    sim.run(ms(1));
    expect(sim.ledCurrent('led1')).toBeGreaterThan(0.008);
    const first = sim.mcu;
    sim.setSwitch(false);
    sim.run(ms(100));
    expect(sim.status).toMatchObject({ powered: false, running: false, starting: false });
    expect(sim.ledCurrent('led1')).toBe(0);
    expect(sim.netVoltage('1F25') ?? 0).toBeLessThan(0.01);
    expect([...sim.warnings.keys()].sort()).toEqual(['no-vcc', 'power-off']);
    sim.setSwitch(true);
    sim.run(ms(1));
    expect(sim.mcu).not.toBe(first);
    expect(sim.ledCurrent('led1')).toBeGreaterThan(0.008);
  });

  it('releases high, low and pull-up drivers without a live supply or a ground return', () => {
    for (const cut of ['switch', 'fuse', 'gnd', 'vcc']) {
      const wiring = cut === 'gnd' ? without(basicSetup(), 'gnd11', 'gnd31') : without(basicSetup(), cut);
      const c = new Circuit(wiring);
      c.switchOn = cut !== 'switch';
      c.fuseBlown = cut === 'fuse';
      const sol = c.solve(new Map([['PD0', 'high'], ['PD1', 'low'], ['PD2', 'pullup']]));
      expect(sol.pinCurrent.size, cut).toBe(0);
      expect(sol.floating[c.mcuPin.get('PD1')!], cut).toBe(true);
      expect(sol.floating[c.mcuPin.get('PD2')!], cut).toBe(true);
    }
  });

  it('unplugging VCC stops the chip even with a high pin tied to an independently live rail', () => {
    const parts = [...basicSetup(), wire('toRail', '1I29', 'R1+49')];
    const sim = board(parts, 'led_pd0');
    sim.run(ms(1));
    sim.replaceParts(without(parts, 'vcc'));
    expect(sim.status.powered).toBe(false);
    expect(sim.mcu).toBeNull();
    expect(sim.netVoltage('1F29')).toBeGreaterThan(4.5);
    sim.replaceParts(parts);
    sim.run(ms(1));
    expect(sim.status.running).toBe(true);
  });

  it('accepts a switched supply path but releases the drivers as soon as the contact opens', () => {
    const sim = board([...without(basicSetup(), 'vcc'), feedback, cap(1e-6),
      { kind: 'button', id: 'feed', a: 'R1+25', b: '1J25' }], 'led_pd0');
    expect(sim.status.powered).toBe(false);
    sim.setButton('feed', true);
    sim.run(ms(1));
    expect(sim.status.running).toBe(true);
    sim.setButton('feed', false);
    expect(sim.netVoltage('1F25')).toBeGreaterThan(4.5); // stored charge, no longer a live source
    expect(sim.status).toMatchObject({ running: false, powered: false });
    expect(sim.warnings.has('no-vcc')).toBe(true);
    sim.run(ms(100));
    expect(sim.settling).toBe(false);
    expect(sim.netVoltage('1F25')).toBeLessThan(0.002);
  });

  it('counts the combined current of five low outputs against the same fuse', () => {
    // edge_count starts with PA0–PA7 low. One output alone cannot blow the board fuse.
    const outputs = Array.from({ length: 5 }, (_, i) => wire('w' + i, '1A' + (16 + i), 'R1+' + (40 + i)));
    const sim = board([...basicSetup(), ...outputs], 'edge_count');
    sim.run(us(70));
    expect(sim.status).toMatchObject({ running: true, fuseBlown: false });
    expect([...sim.warnings.keys()].filter(k => k.startsWith('overload:PA'))).toHaveLength(5);
    sim.run(us(100));
    expect(sim.status).toMatchObject({ powered: false, running: false, fuseBlown: true });
    expect([...sim.warnings.keys()].sort()).toEqual(['fuse', 'no-vcc']);
    sim.replaceParts(basicSetup());
    sim.replaceFuse();
    sim.run(ms(1));
    expect(sim.status.running).toBe(true);
    expect(sim.warnings.size).toBe(0);
  });
});

describe('capacitor charge and protection on the simulated timeline', () => {
  it.each([100e-9, 1e-6])('charges %s F, settles, discharges on power loss and starts again', (farads) => {
    const sim = board([...basicSetup(), cap(farads)], 'led_pd0', ms(1));
    expect(sim.status.fuseBlown).toBe(false);
    expect(sim.settling).toBe(true);
    sim.run(ms(2));
    expect(sim.circuit.capV.get('C')).toBeCloseTo(5, 2);
    expect(sim.status.running).toBe(true);
    expect(sim.settling).toBe(false);
    expect(sim.ledCurrent('led1')).toBeGreaterThan(0.007);
    sim.setSwitch(false);
    expect(sim.mcu).toBeNull();
    expect(sim.circuit.capV.get('C')).toBeGreaterThan(4.9);
    sim.run(ms(100));
    expect(sim.circuit.capV.get('C')).toBeLessThan(0.002);
    expect(sim.settling).toBe(false);
    sim.setSwitch(true);
    sim.run(ms(2));
    expect(sim.status).toMatchObject({ running: true, fuseBlown: false });
    expect(sim.settling).toBe(false);
  });

  it('does not count repeated solves, disconnected intervals or earlier short pulses as sustained current', () => {
    const sim = board([rail, load]);
    for (let i = 0; i < 10; i++) sim.setSwitch(true);
    sim.run(us(99));
    expect(sim.status.fuseBlown).toBe(false);
    sim.setSwitch(false);
    sim.run(ms(1));
    sim.setSwitch(true);
    sim.run(us(60));
    sim.replaceParts([rail]);
    sim.run(us(10));
    sim.replaceParts([rail, load]);
    sim.run(us(99));
    expect(sim.status.fuseBlown).toBe(false);
    sim.run(us(1));
    expect(sim.status.fuseBlown).toBe(true);
    expect(sim.warnings.has('fuse')).toBe(true);
    sim.replaceFuse();
    sim.run(ms(1));
    expect(sim.status.fuseBlown).toBe(true);
    sim.replaceParts([rail]);
    expect(sim.status.fuseBlown).toBe(true);
    sim.replaceFuse();
    expect(sim.warnings.size).toBe(0);
    expect(sim.netVoltage('R0+8')).toBeCloseTo(5);
  });

  it('trips during a long transient, then converges to the unpowered solution instead of stale DC', () => {
    const parts: Part[] = [rail, cap(100e-6, '2A1', 'R0-5'),
      { kind: 'resistor', id: 'series', a: 'R0+6', b: '2B1', ohms: 2.2 },
      { kind: 'resistor', id: 'bleed', a: '2C1', b: 'R0-7', ohms: 22 }];
    const sim = board(parts);
    sim.run(us(90));
    expect(sim.status.fuseBlown).toBe(false);
    expect(sim.circuit.capV.get('C')).toBeGreaterThan(1);
    sim.run(us(20));
    expect(sim.status.fuseBlown).toBe(true);
    expect(sim.circuit.capV.get('C')).toBeGreaterThan(1);
    sim.run(ms(25));
    expect(sim.settling).toBe(false);
    expect(sim.circuit.capV.get('C')).toBeLessThan(0.002);
    expect(sim.netVoltage('R0+6')).toBeLessThan(0.002);
    sim.replaceParts(without(parts, 'C'));
    sim.replaceFuse();
    expect(sim.netVoltage('R0+6')).toBeGreaterThan(4.9);
  });

  it('drops the old DC target when only the charging pulse burns a series LED', () => {
    const sim = board([rail, cap(1e-6, '2A1', 'R0-5'),
      { kind: 'led', id: 'L', anode: 'R0+6', cathode: '2B1', color: 'green' },
      { kind: 'resistor', id: 'bleed', a: '2C1', b: 'R0-7', ohms: 1_000 }]);
    sim.run(ms(1));
    expect(sim.status.fuseBlown).toBe(false);
    expect(sim.warnings.has('burnt:L')).toBe(true);
    expect(sim.ledCurrent('L')).toBe(0);
    expect(sim.settling).toBe(false);
    expect(sim.netVoltage('2A1')).toBeCloseTo(0, 3);
  });

  it('a hypothetical DC overload cannot burn an LED before the rail reaches its forward voltage', () => {
    const sim = board([rail, cap(1e-3, 'R0+8', 'R0-8'),
      { kind: 'led', id: 'L', anode: 'R0+9', cathode: 'R0-9', color: 'green' }]);
    sim.run(us(90));
    expect(sim.netVoltage('R0+9')).toBeLessThan(2.1);
    expect(sim.circuit.burntLeds.size).toBe(0);
    sim.run(us(20));
    expect(sim.status.fuseBlown).toBe(true);
    expect(sim.circuit.burntLeds.size).toBe(0);
    // Check the physical 100 µs cutoff against the continuous RC solution
    // (tau = 200 µs) independently of the integrator's internal step sizes.
    const cutoff = 5 * (1 - Math.exp(-100 / 200));
    expect(sim.circuit.capV.get('C')).toBeCloseTo(cutoff, 4);
    expect(sim.settling).toBe(false);
    sim.run(ms(2));
    expect(sim.netVoltage('R0+8')).toBeCloseTo(cutoff, 4);
  });

  it('distinguishes the 0.5 A rating from a sustained overload just above it', () => {
    const sim = board([rail, { ...load, ohms: 9.8 }]); // plus 0.2 Ω source impedance
    sim.run(ms(2));
    expect(sim.status.fuseBlown).toBe(false);
    sim.replaceParts([rail, { ...load, ohms: 9.7 }]);
    sim.run(us(100));
    expect(sim.status.fuseBlown).toBe(true);
  });

  it('releases outputs in RESET, cancels pending startup on a hard short and boots only after repair', () => {
    const parts: Part[] = [...basicSetup(), cap(100e-9),
      { kind: 'button', id: 'reset', a: '1I24', b: 'R1-55' }];
    const sim = board(parts, 'led_pd0', ms(2));
    sim.run(ms(3));
    expect(sim.ledCurrent('led1')).toBeGreaterThan(0.007);
    sim.setButton('reset', true);
    expect(sim.status).toMatchObject({ powered: true, running: false, inReset: true });
    expect(sim.ledCurrent('led1')).toBe(0);
    sim.setButton('reset', false);
    sim.run(ms(1));
    expect(sim.status.starting).toBe(true);
    sim.replaceParts([...parts, wire('short', 'R1+40', 'R1-40')]);
    sim.replaceFuse();
    expect(sim.status.fuseBlown).toBe(true);
    sim.replaceParts(parts);
    sim.run(ms(4));
    expect(sim.status).toMatchObject({ fuseBlown: true, starting: false, running: false });
    sim.replaceFuse();
    sim.run(ms(1));
    expect(sim.status).toMatchObject({ fuseBlown: false, starting: true, running: false });
    sim.run(ms(2));
    expect(sim.status.running).toBe(true);
    expect(sim.ledCurrent('led1')).toBeGreaterThan(0.007);
    expect(sim.warnings.size).toBe(0);
  });
});
