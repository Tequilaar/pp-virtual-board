/**
 * Placement and moving rules of the editor (src/ui/placement.ts), the grid helpers and the undo history,
 * without a browser.
 */
import { describe, expect, it } from 'vitest';
import { isHole, stripOf } from '../src/circuit/breadboard';
import { BoardSim } from '../src/sim/board-sim';
import type { Part } from '../src/circuit/parts';
import { coveredHoles, occupiedHoles, validateParts } from '../src/circuit/validate';
import { holeLine, offsetHole, shiftHole, stripHoles } from '../src/ui/grid';
import { History } from '../src/ui/history';
import { driverAt, encoderAt, gateAt, jtagHeaderAt, jtagPlugAt, lcdAt, mcuAt, movedPart, powerBoard, referenceHole, servoAt } from '../src/ui/placement';
import { HEIGHT, WIDTH, allHoles, gateLayout, holePos } from '../src/ui/layout';
import { gateCable } from '../src/ui/view3d';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { basicSetup, busyReset } from './fixtures';

const none = new Set<string>();
const takenBy = (parts: Part[]) => new Set(parts.flatMap((p) => [...occupiedHoles(p), ...coveredHoles(p)]));
const part = (r: ReturnType<typeof mcuAt>) => ('part' in r ? r.part : r.error);

it.each(['header', 'plug'])('allocates fresh MCU, power and %s IDs on an imported board', style => {
  const wires: Part[] = ['U1', 'U1_2', 'PWR', 'PWR_2', 'JTAG', 'JTAG_2'].map((id, i) =>
    ({ kind: 'wire', id, a: '4A' + (i + 1), b: '4A' + (i + 20) }));
  const parts = importWiring(exportWiring(wires)).parts;
  const place = (result: ReturnType<typeof mcuAt>) => {
    if ('error' in result) throw new Error(result.error);
    parts.push(result.part);
  };
  place(powerBoard(true, takenBy(parts), parts));
  place(mcuAt('1F16', takenBy(parts), false, parts));
  place(style === 'plug' ? jtagPlugAt('1C25', takenBy(parts), parts) : jtagHeaderAt('2E42', takenBy(parts), parts));
  expect(parts.slice(-3).map(p => p.id)).toEqual(['PWR_3', 'U1_3', 'JTAG_3']);
  expect(importWiring(exportWiring(parts)).parts).toEqual(parts);
});

describe('grid', () => {
  it('maps every v1 hole to exactly one screen position, grid entry and electrical strip', () => {
    const holes = allHoles();
    expect(new Set(holes).size).toBe(3000);
    expect(holes).toHaveLength(3000);
    const pixels = new Set<string>(), cells = new Set<string>();
    for (const id of holes) {
      const xy = holePos(id)!, grid = holeLine(id)!;
      pixels.add(`${xy.x}:${xy.y}`);
      cells.add(`${grid.line}:${grid.col}`);
      expect(stripHoles.get(stripOf(id)!)).toContain(id);
      expect(shiftHole(id, 0, 0)).toBe(id);
      expect(offsetHole(id, 0)).toBe(id);
    }
    expect(pixels.size).toBe(3000);
    expect(cells.size).toBe(3000);
    expect(holeLine('R0-1')).toEqual({ line: 0, col: 1 });
    expect(holeLine('4J60')).toEqual({ line: 47, col: 60 });
    expect(holeLine('R4+60')).toEqual({ line: 49, col: 60 });
  });

  it('rejects non-canonical and out-of-range ids before drawing, shifting or moving an endpoint', () => {
    const wire: Part = { kind: 'wire', id: 'W', a: '1A1', b: '1A2' };
    for (const id of ['1A01', '1A65', '1A0', '1A61', '0J1', '5A1', '1K1', '1a1', '01A1', 'R0+01',
      'R0-0', 'R5+1', 'R4-61', 'R01-1', '1A1 ', '1A1\n', 'R0+2x', '']) {
      expect(isHole(id)).toBe(false);
      expect(stripOf(id)).toBeNull();
      expect(holePos(id), id).toBeNull();
      expect(holeLine(id)).toBeNull();
      expect(offsetHole(id, -1)).toBeNull();
      expect(shiftHole(id, 0, -1)).toBeNull();
      expect(movedPart(wire, '', id, 'b')).toBeNull();
      expect(validateParts([{ ...wire, b: id }])[0].code).toBe('bad-hole');
    }
  });

  it('never normalizes an invalid placement into another valid hole', () => {
    const id = '1E01';
    expect(part(mcuAt(id, none, false))).toBe('mcuPlace');
    expect(part(driverAt(id, none, 'H'))).toBe('driverPlace');
    expect(part(lcdAt(id, none, 'L'))).toBe('lcdPlace');
    expect(part(jtagHeaderAt(id, none))).toBe('jtagPlace');
    expect(part(jtagPlugAt(id, none, []))).toBe('jtagPlugPlace');
    expect(movedPart({ kind: 'mcu', id: 'U1', block: 1, col: 1 }, '1F1', '1F01', null)).toBeNull();
  });

  it('offsets stay in their block, shifts cross rails', () => {
    expect(offsetHole('1E5', 2)).toBe('1E7');
    expect(offsetHole('1E5', 0, 3)).toBe('1H5');
    expect(offsetHole('1J5', 0, 1)).toBeNull();
    expect(offsetHole('R0+59', 2)).toBeNull();
    expect(shiftHole('1J5', 1, 0)).toBe('R1-5');
    expect(shiftHole('1A1', 0, -1)).toBeNull();
  });
});

describe('placing parts', () => {
  it('only proposes placements that pass standalone validation across the entire board', () => {
    const invalid = new Map<string, number>();
    let encoders = 0, servos = 0;
    for (const hole of allHoles()) {
      for (const candidate of [
        mcuAt(hole, none, false), mcuAt(hole, none, true), driverAt(hole, none, 'H'),
        encoderAt(hole, none, 'ENC'), servoAt(hole, none, 'S'), gateAt(hole, none, 'G', 'M', 8),
        lcdAt(hole, none, 'LCD'), jtagHeaderAt(hole, none), jtagPlugAt(hole, none, []),
      ]) {
        if (!('part' in candidate)) continue;
        const { part } = candidate;
        if (validateParts([part]).length) invalid.set(part.kind, (invalid.get(part.kind) ?? 0) + 1);
        if (part.kind === 'encoder') encoders++;
        if (part.kind === 'servo') servos++;
      }
    }
    expect(Object.fromEntries(invalid)).toEqual({});
    // Both footprints need three columns. Only C–H can straddle the central gap at a three-row offset.
    expect(encoders).toBe(4 * 6 * 58);
    expect(servos).toBe(4 * 10 * 58);
  });

  it('places the switch across the gap and rejects an occupied alternative on the same strip', () => {
    expect(part(encoderAt('1D16', none, 'E'))).toMatchObject({ sw1: '1G16', sw2: '1G18' });
    expect(part(encoderAt('1F16', none, 'E'))).toMatchObject({ sw1: '1C16', sw2: '1C18' });
    for (const h of ['1D17', '1G16', '1G18']) expect(part(encoderAt('1D16', new Set([h]), 'E'))).toBe('encoderPlace');
    expect(part(encoderAt('1A16', none, 'E'))).toBe('encoderPlace');
    expect(part(servoAt('1A16', new Set(['1A17']), 'S'))).toBe('servoPlace');
  });

  it('places flexible photogate leads on distinct strips, including near obstacles and edges', () => {
    expect(part(gateAt('1C20', none, 'G', 'M', 8))).toMatchObject({ gnd: '1C20', vcc: '1C21', signal: '1C22' });
    const taken = new Set(['1C21', '1C22']);
    for (const hole of ['1C20', '1A60', 'R1-40']) {
      const placed = gateAt(hole, taken, 'G', 'M', 8);
      if (!('part' in placed)) throw new Error(placed.error);
      expect(validateParts([placed.part])).toEqual([]);
      expect(occupiedHoles(placed.part).some(h => taken.has(h))).toBe(false);
    }
    expect(part(gateAt('1C21', taken, 'G', 'M', 8))).toBe('gatePlace');
    expect(part(gateAt('1C20', none, 'G', '', 8))).toBe('gateMotor');
    expect(part(gateAt('1C20', { has: h => h !== '1C20' }, 'G', 'M', 8))).toBe('gatePlace');
  });

  it('connects each 3D cable to the same hole and pad as the v1 top view', () => {
    const gate = { kind: 'photogate', id: 'G', motor: 'M', slots: 8, gnd: 'R0-6', vcc: '2C21', signal: '4J54' } as const;
    expect(importWiring(exportWiring([gate])).parts).toEqual([gate]);
    expect(validateParts([{ ...gate, signal: '2E21' }])).toContainEqual({ code: 'pins-share-strip', part: 'G' });
    const layout = gateLayout(gate);
    expect(layout.leads.map(l => l.hole)).toEqual([gate.gnd, gate.vcc, gate.signal]);
    for (const lead of layout.leads) {
      const cable = gateCable(lead);
      const path = cable.geometry.parameters.path;
      const a = path.getPoint(0), b = path.getPoint(1);
      expect(lead.tip).toEqual(holePos(gate[lead.key]));
      expect(a.x * 10 + WIDTH / 2).toBeCloseTo(lead.tip.x);
      expect(a.z * 10 + HEIGHT / 2).toBeCloseTo(lead.tip.y);
      expect(a.y).toBeCloseTo(0.25);
      expect(b.x * 10 + WIDTH / 2).toBeCloseTo(lead.pad.x);
      expect(b.z * 10 + HEIGHT / 2).toBeCloseTo(lead.pad.y);
      expect(b.y).toBeCloseTo(0.65);
      expect(Math.abs(layout.x - lead.pad.x)).toBeLessThan(23);
      expect(Math.abs(layout.y - lead.pad.y)).toBeLessThan(8);
      expect(path.getPoint(0.5).y).toBeGreaterThan(b.y);
      cable.geometry.dispose();
      cable.material.dispose();
    }
  });

  it('chip: rows E/F across the gap, rows J/A across a rail pair, refused at the edges or on taken holes', () => {
    expect(part(mcuAt('1F16', none, false))).toEqual({ kind: 'mcu', id: 'U1', block: 1, col: 16 });
    expect(part(mcuAt('1E16', none, true))).toEqual({ kind: 'mcu', id: 'U1', block: 1, col: 16, rotated: true });
    expect(part(mcuAt('1J15', none, false))).toEqual({ kind: 'mcu', id: 'U1', block: 1, col: 15, bridge: true });
    expect(part(mcuAt('2A15', none, false))).toEqual({ kind: 'mcu', id: 'U1', block: 1, col: 15, bridge: true });
    expect(part(mcuAt('1A15', none, false))).toBe('mcuPlace'); // no block above block 1
    expect(part(mcuAt('4J15', none, false))).toBe('mcuPlace'); // no block below block 4
    expect(part(mcuAt('1F42', none, false))).toBe('mcuPlace'); // 20 columns do not fit
    expect(part(mcuAt('1C16', none, false))).toBe('mcuPlace');
    expect(part(mcuAt('1F16', new Set(['1E30']), false))).toBe('mcuPlace');
    expect(part(mcuAt('1J15', new Set(['R1+20']), false))).toBe('mcuPlace'); // rail hole under the chip
  });

  it('encoder, servo, LCD', () => {
    expect(part(encoderAt('3C50', none, 'ENC1'))).toEqual({ kind: 'encoder', id: 'ENC1', a: '3C50', c: '3C51', b: '3C52', sw1: '3F50', sw2: '3F52' });
    expect(part(encoderAt('3H50', none, 'ENC1'))).toMatchObject({ sw1: '3E50' });
    expect(part(encoderAt('R1+5', none, 'ENC1'))).toBe('encoderPlace');
    expect(part(servoAt('1J56', none, 'S1'))).toEqual({ kind: 'servo', id: 'S1', gnd: '1J56', vcc: '1J57', signal: '1J58' });
    expect(part(servoAt('R1-56', none, 'S1'))).toBe('servoRail');
    expect(part(servoAt('R1-60', none, 'S1'))).toBe('servoPlace');
    expect(part(lcdAt('2J16', none, 'L1'))).toEqual({ kind: 'lcd', id: 'L1', block: 2, row: 'J', col: 16 });
    expect(part(lcdAt('2J46', none, 'L1'))).toBe('lcdPlace');
    expect(part(lcdAt('2J16', new Set(['2J31']), 'L1'))).toBe('lcdPlace');
  });

  it('checks JTAG contacts against RESET, allowing the two insulating gaps', () => {
    const parts = basicSetup();
    const taken = takenBy(parts);
    for (let i = 0; i < 8; i++) {
      const placed = jtagPlugAt('1I' + (24 - i), taken, parts);
      if (i === 2 || i === 3) expect(part(placed)).toMatchObject({ rst: '1G24' });
      else expect(part(placed)).toBe('jtagResetConflict');
    }
  });

  it('only extends RST along connected strips when the local RESET strip is full', () => {
    const blocked = busyReset(false);
    expect(part(jtagPlugAt('1C25', takenBy(blocked), blocked))).toBe('jtagResetFull');
    const extended = busyReset(true);
    const plug = jtagPlugAt('1C25', takenBy(extended), extended);
    expect(part(plug)).toMatchObject({ rst: '3B11' });
    if ('error' in plug) throw Error(plug.error);
    const restored = importWiring(exportWiring([...extended, plug.part])).parts;
    expect(new BoardSim(restored).jtagCheck()).toEqual([]);
    // GND must not land on RESET via the other end of the jumper either.
    expect(part(jtagPlugAt('3B11', takenBy(extended), extended))).toBe('jtagResetConflict');
  });

  it('only offers valid plugs on populated boards in either MCU orientation and footprint', () => {
    for (const bridge of [false, true]) for (const rotated of [false, true]) {
      const parts: Part[] = [{ kind: 'mcu', id: 'U1', block: 1, col: 16, bridge, rotated }];
      const taken = takenBy(parts);
      let accepted = 0, conflicts = 0;
      for (const hole of allHoles()) {
        const placed = jtagPlugAt(hole, taken, parts);
        if ('part' in placed) {
          expect(validateParts([...parts, placed.part])).toEqual([]);
          accepted++;
        } else if (placed.error === 'jtagResetConflict') conflicts++;
      }
      expect(accepted).toBeGreaterThan(1800);
      expect(conflicts).toBe(4 * 6);
    }
  });

  it('JTAG header and 8-pin plug; the plug’s RST lead goes into the chip’s RESET strip', () => {
    expect(part(jtagHeaderAt('3E40', none))).toEqual({ kind: 'jtag', id: 'JTAG', block: 3, col: 40 });
    expect(part(jtagHeaderAt('3F40', none))).toBe('jtagPlace');
    const board = basicSetup(); // chip at 1F16: RESET at 1F24
    const plug = jtagPlugAt('1C25', takenBy(board), board);
    expect(part(plug)).toEqual({ kind: 'jtag', id: 'JTAG', block: 1, row: 'C', col: 25, rst: '1G24' });
    expect(validateParts([...board, (plug as { part: Part }).part])).toEqual([]);
    expect(part(jtagPlugAt('1C25', none, []))).toMatchObject({ rst: '1C23' }); // no chip: two columns to the left
    expect(part(jtagPlugAt('1C54', none, []))).toBe('jtagPlugPlace');
  });

  it('power board: small on the top rails, the lab board also needs block 1 columns 1–11', () => {
    expect(part(powerBoard(false, none))).toEqual({ kind: 'power', id: 'PWR', railPair: 0 });
    expect(part(powerBoard(true, none))).toEqual({ kind: 'power', id: 'PWR', railPair: 0, large: true });
    expect(part(powerBoard(true, new Set(['1C5'])))).toBe('powerLargePlace');
    expect(part(powerBoard(false, new Set(['1C5'])))).toMatchObject({ kind: 'power' });
  });
});

describe('moving parts', () => {
  const chip: Part = { kind: 'mcu', id: 'U1', block: 1, col: 16 };
  it('the chip switches between the centre gap and a rail pair by its bottom pin row', () => {
    expect(referenceHole(chip)).toBe('1F16');
    const bridged = movedPart(chip, '1F16', '2A20', null);
    expect(bridged).toEqual({ kind: 'mcu', id: 'U1', block: 1, col: 20, bridge: true });
    expect(referenceHole(bridged!)).toBe('2A20');
    expect(movedPart(bridged!, '2A20', '3F10', null)).toEqual({ kind: 'mcu', id: 'U1', block: 3, col: 10 });
    expect(movedPart(chip, '1F16', '1C16', null)).toBeNull();
  });
  it('two-leg parts move as a whole or by one leg; the plug takes its RST lead along', () => {
    const r: Part = { kind: 'resistor', id: 'R1', a: '1J29', b: '2A29', ohms: 330 };
    expect(movedPart(r, '1J29', '1J31', null)).toMatchObject({ a: '1J31', b: '2A31' });
    expect(movedPart(r, '1J29', '1I29', null)).toMatchObject({ a: '1I29', b: 'R1+29' }); // up one line: J→I, A→rail
    expect(movedPart({ ...r, a: '1J1', b: '1J5' }, '1J5', '1J2', null)).toBeNull(); // leg a would leave the board
    expect(movedPart(r, '', '3C3', 'b')).toMatchObject({ a: '1J29', b: '3C3' });
    const plug: Part = { kind: 'jtag', id: 'JTAG', block: 1, row: 'H', col: 24, rst: '2B23' };
    expect(movedPart(plug, '1H24', '1G26', null)).toEqual({ ...plug, row: 'G', col: 26, rst: '2A25' });
    expect(movedPart({ kind: 'power', id: 'P', railPair: 0 }, 'R0+1', 'R0+5', null)).toBeNull();
  });
});

describe('undo history', () => {
  it('undo, redo, a new change drops the redo stack, the limit drops the oldest', () => {
    const h = new History<number>(3);
    expect(h.canUndo).toBe(false);
    h.record(0); // 0 → 1
    h.record(1); // 1 → 2
    expect(h.undo(2)).toBe(1);
    expect(h.canRedo).toBe(true);
    expect(h.redo(1)).toBe(2);
    expect(h.undo(2)).toBe(1);
    h.record(1); // new change from 1: redo gone
    expect(h.canRedo).toBe(false);
    for (let i = 10; i < 20; i++) h.record(i);
    let n = 0;
    while (h.undo(0) !== undefined) n++;
    expect(n).toBe(3);
  });
});
