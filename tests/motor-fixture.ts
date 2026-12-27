import type { Part } from '../src/circuit/parts';
import { basicSetup } from './fixtures';

/** Independent optical speed rig. Move EN to +5 V for a static full-drive test. */
export function motorCircuit(pwm = true): Part[] {
  const railColor = (hole: string) => hole.includes('+') ? '#e5484d' : '#303743';
  const wire = (id: string, a: string, b: string, color = railColor(b)): Part => ({ kind: 'wire', id, a, b, color });
  const pwmColor = '#f76b15';
  return [
    ...basicSetup().map(p => p.kind === 'wire' ? { ...p, color: railColor(p.b) } : p),
    wire('feed+', 'R1+5', 'R2+5'), wire('feed-', 'R1-6', 'R2-6'),
    { kind: 'l293d', id: 'H', block: 2, col: 10 },
    wire('logic', '2A10', 'R1+10'), wire('power2', '2J17', 'R2+17'),
    wire('g4', '2J13', 'R2-13'), wire('g5', '2J14', 'R2-14'),
    wire('g12', '2A14', 'R1-14'), wire('g13', '2A13', 'R1-13'),
    // Keep jumpers off the pin labels in both views.
    ...(pwm ? [wire('pwm', '1I19', '2A8', pwmColor), wire('jump', '2E8', '2F8', pwmColor),
      wire('enable', '2I10', '2I8', pwmColor)] : [wire('enable', '2J10', 'R2+10')]),
    wire('forward', '2J11', 'R2+11'), wire('reverse', '2J16', 'R2-16'),
    wire('unused', '2A17', 'R1-17'),
    { kind: 'motor', id: 'M', a: '2H12', b: '2H15' },
    { kind: 'photogate', id: 'G', gnd: '2C20', vcc: '2C21', signal: '2C22', motor: 'M', slots: 8 },
    wire('gate+', '2A21', 'R1+21'), wire('gate-', '2A20', 'R1-20'), wire('signal', '2A22', '1I35', '#22916d'),
  ];
}

/** Place a red indicator and its resistor on a bridge control node (3A10).
 * With the optional gate, an independent rotor alternately sinks and releases OUT. */
export function indicatorCircuit(input: 'enable' | 'forward' | 'both', pull: 'up' | 'down', gate = false): Part[] {
  const parts: Part[] = motorCircuit(false)
    .filter(p => !['signal', 'gate+', 'gate-', 'G'].includes(p.id))
    .map(p => p.kind === 'wire' && (p.id === input || (input === 'both' && ['enable', 'forward'].includes(p.id)))
      ? { ...p, b: p.id === 'enable' ? '3A10' : '3B10' } : p);
  parts.push(
    { kind: 'resistor', id: 'bias', a: '3C10', b: pull === 'up' ? 'R2-41' : 'R2+41', ohms: gate ? 100_000 : 10_000 },
    { kind: 'resistor', id: 'series', a: '3D10', b: '3D12', ohms: 330 },
    { kind: 'led', id: 'indicator', color: 'red', anode: pull === 'up' ? 'R2+42' : '3C12',
      cathode: pull === 'up' ? '3C12' : 'R2-42' },
  );
  if (gate) parts.push(
    { kind: 'motor', id: 'M2', a: 'R1+59', b: 'R1-59' },
    { kind: 'photogate', id: 'G', signal: '3E10', vcc: 'R1+45', gnd: 'R1-45', motor: 'M2', slots: 8 },
  );
  return parts;
}

/** With Y released EN > 2.3 V. Under load the supply drop takes EN below 2.3 V. */
export function marginalEnable(): Part[] {
  return [
    ...motorCircuit(false).filter(p => !['enable', 'G', 'signal', 'gate+', 'gate-'].includes(p.id)),
    { kind: 'resistor', id: 'up', a: '2J10', b: 'R2+40', ohms: 10000 },
    { kind: 'resistor', id: 'down', a: '2I10', b: 'R2-40', ohms: 8550 },
  ];
}

/** EN divider fed from a node clamped by a two-diode string. */
export function seriesEnable(): Part[] {
  return [
    ...motorCircuit(false).filter(p => !['enable', 'G', 'signal', 'gate+', 'gate-'].includes(p.id)),
    { kind: 'resistor', id: 'pull', a: 'R2+40', b: '3A10', ohms: 10_000 },
    { kind: 'resistor', id: 'upper', a: '3B10', b: '2J10', ohms: 100_000 },
    { kind: 'resistor', id: 'lower', a: '2I10', b: 'R2-41', ohms: 120_000 },
    { kind: 'resistor', id: 'series', a: '3C10', b: '3A12', ohms: 330 },
    { kind: 'led', id: 'L1', color: 'red', anode: '3B12', cathode: '3B14' },
    { kind: 'led', id: 'L2', color: 'red', anode: '3C14', cathode: 'R2-42' },
  ];
}
