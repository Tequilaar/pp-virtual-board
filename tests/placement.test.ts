/**
 * Placement and moving rules of the editor (src/ui/placement.ts), the grid helpers and the undo history,
 * without a browser.
 */
import { describe, expect, it } from 'vitest';
import type { Part } from '../src/circuit/parts';
import { coveredHoles, occupiedHoles, validateParts } from '../src/circuit/validate';
import { offsetHole, shiftHole } from '../src/ui/grid';
import { History } from '../src/ui/history';
import { encoderAt, jtagHeaderAt, jtagPlugAt, lcdAt, mcuAt, movedPart, powerBoard, referenceHole, servoAt } from '../src/ui/placement';
import { basicSetup } from './fixtures';

const none = new Set<string>();
const takenBy = (parts: Part[]) => new Set(parts.flatMap((p) => [...occupiedHoles(p), ...coveredHoles(p)]));
const part = (r: ReturnType<typeof mcuAt>) => ('part' in r ? r.part : r.error);

describe('grid', () => {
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
    expect(part(servoAt('R1-56', none, 'S1'))).toEqual({ kind: 'servo', id: 'S1', gnd: 'R1-56', vcc: 'R1-57', signal: 'R1-58' });
    expect(part(servoAt('R1-60', none, 'S1'))).toBe('servoPlace');
    expect(part(lcdAt('2J16', none, 'L1'))).toEqual({ kind: 'lcd', id: 'L1', block: 2, row: 'J', col: 16 });
    expect(part(lcdAt('2J46', none, 'L1'))).toBe('lcdPlace');
    expect(part(lcdAt('2J16', new Set(['2J31']), 'L1'))).toBe('lcdPlace');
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
