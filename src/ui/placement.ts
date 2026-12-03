/**
 * Where a part goes when the user clicks a hole, and where it ends up when dragged. Pure rules, no DOM:
 * each function returns the new part or the reason (an i18n key) why it does not fit.
 */
import { dipHole, isHole, stripOf } from '../circuit/breadboard';
import { type Part, partLegs } from '../circuit/parts';
import { coveredHoles, occupiedHoles } from '../circuit/validate';
import { offsetHole, shiftHole, holeLine, stripHoles } from './grid';
import type { Key } from './i18n';

export type Placement = { part: Part } | { error: Key };
/** Holes already taken by other parts (pins or covered). */
export interface Taken {
  has(hole: string): boolean;
}

const TERMINAL = /^([1-4])([A-J])(\d+)$/;
const fits = (holes: (string | null)[], taken: Taken) => holes.every((h) => h !== null && isHole(h) && !taken.has(h));

/**
 * The chip with its left end at the clicked column. Rows E/F: across the centre gap; rows J/A: across the rail pair
 * between two blocks (as on the reference board).
 */
export function mcuAt(hole: string, taken: Taken, rotated: boolean): Placement {
  const m = /^([1-4])([EFJA])(\d+)$/.exec(hole);
  if (!m) return { error: 'mcuPlace' };
  const col = Number(m[3]);
  const bridge = m[2] === 'J' || m[2] === 'A';
  const block = Number(m[1]) - (m[2] === 'A' ? 1 : 0);
  const part: Part = { kind: 'mcu', id: 'U1', block, col, ...(rotated ? { rotated: true } : {}), ...(bridge ? { bridge: true } : {}) };
  if (col > 41 || block < 1 || (bridge && block > 3) || !fits([...occupiedHoles(part), ...coveredHoles(part)], taken)) return { error: 'mcuPlace' };
  return { part };
}

/** Encoder: A, C, B in a row from the clicked hole; the push switch three rows away (towards the block's other half). */
export function encoderAt(hole: string, taken: Taken, id: string): Placement {
  if (hole.startsWith('R')) return { error: 'encoderPlace' };
  const c = offsetHole(hole, 1);
  const b = offsetHole(hole, 2);
  const up = offsetHole(hole, 0, -3) ? -3 : 3;
  const sw1 = offsetHole(hole, 0, up);
  const sw2 = offsetHole(hole, 2, up);
  if (!fits([hole, c, b, sw1, sw2], taken)) return { error: 'encoderPlace' };
  return { part: { kind: 'encoder', id, a: hole, c: c!, b: b!, sw1: sw1!, sw2: sw2! } };
}

/** Servo cable: GND at the clicked hole, then +5 V and signal. */
export function servoAt(hole: string, taken: Taken, id: string): Placement {
  const vcc = offsetHole(hole, 1);
  const signal = offsetHole(hole, 2);
  if (!fits([hole, vcc, signal], taken)) return { error: 'servoPlace' };
  return { part: { kind: 'servo', id, gnd: hole, vcc: vcc!, signal: signal! } };
}

/** LCD header: 16 pins in one row from the clicked hole. */
export function lcdAt(hole: string, taken: Taken, id: string): Placement {
  const m = TERMINAL.exec(hole);
  const col = m ? Number(m[3]) : 0;
  if (!m || col + 15 > 60 || !fits(Array.from({ length: 16 }, (_, i) => `${m[1]}${m[2]}${col + i}`), taken)) return { error: 'lcdPlace' };
  return { part: { kind: 'lcd', id, block: Number(m[1]), row: m[2], col } };
}

/** 10-pin header across the centre gap, pins 1/2 in the clicked column of row E. */
export function jtagHeaderAt(hole: string, taken: Taken): Placement {
  const m = /^([1-4])E(\d+)$/.exec(hole);
  const col = m ? Number(m[2]) : 0;
  if (!m || col > 56) return { error: 'jtagPlace' };
  const part: Part = { kind: 'jtag', id: 'JTAG', block: Number(m[1]), col };
  return fits(Object.values(partLegs(part)), taken) ? { part } : { error: 'jtagPlace' };
}

/**
 * The adapter's 8-pin plug: clicked hole = position 1 (GND). The RST lead starts in a free hole of the chip's
 * RESET strip (or two columns left of the plug when there is no chip).
 */
export function jtagPlugAt(hole: string, taken: Taken, parts: Part[]): Placement {
  const m = TERMINAL.exec(hole);
  const col = m ? Number(m[3]) : 0;
  if (!m || col + 7 > 60) return { error: 'jtagPlugPlace' };
  const plug: Part = { kind: 'jtag', id: 'JTAG', block: Number(m[1]), row: m[2], col };
  const body = [...Object.values(partLegs(plug)).filter(Boolean), ...coveredHoles(plug)];
  if (!fits(body, taken)) return { error: 'jtagPlugPlace' };
  const mcu = parts.find((p) => p.kind === 'mcu');
  const resetHole = mcu ? dipHole(mcu.block, mcu.col, 40, 9, mcu.rotated, mcu.bridge) : null;
  const strip = resetHole ? (stripHoles.get(stripOf(resetHole)!) ?? []) : [];
  const fallback = [`${m[1]}${m[2]}${col - 2}`, `${m[1]}${m[2]}${col + 9}`].filter((h) => isHole(h));
  const rst = [...strip, ...fallback].find((h) => !taken.has(h) && !body.includes(h));
  return rst ? { part: { ...plug, rst } } : { error: 'jtagPlugPlace' };
}

/** The power board always sits at the top left; the lab board also covers block 1 columns 1–11. */
export function powerBoard(large: boolean, taken: Taken): Placement {
  const part: Part = { kind: 'power', id: 'PWR', railPair: 0, ...(large ? { large: true } : {}) };
  return fits([...occupiedHoles(part), ...coveredHoles(part)], taken) ? { part } : { error: large ? 'powerLargePlace' : 'occupied' };
}

/** The part moved so that `ref` lands on `target` (or one leg re-plugged); null if impossible. */
export function movedPart(p: Part, ref: string, target: string, leg: string | null): Part | null {
  if (leg) return { ...p, [leg]: target } as Part;
  const a = holeLine(ref);
  const b = holeLine(target);
  if (!a || !b) return null;
  const dLine = b.line - a.line;
  const dCol = b.col - a.col;
  const m = TERMINAL.exec(target);
  switch (p.kind) {
    case 'power':
      return null;
    case 'mcu': {
      // The handle is the bottom pin row: row F keeps the chip across a centre gap, row A across a rail pair.
      if (!m) return null;
      const { bridge: _bridge, ...rest } = p;
      if (m[2] === 'F') return { ...rest, block: Number(m[1]), col: Number(m[3]) };
      if (m[2] === 'A' && Number(m[1]) > 1) return { ...rest, block: Number(m[1]) - 1, col: Number(m[3]), bridge: true };
      return null;
    }
    case 'jtag': {
      if (p.row) {
        // The plug moves by whole rows/columns; its RST lead moves along.
        const rst = p.rst ? shiftHole(p.rst, dLine, dCol) : null;
        if (!m || !rst) return null;
        return { ...p, block: Number(m[1]), row: m[2], col: Number(m[3]), rst };
      }
      // Must keep straddling the gap: the reference row E has to stay row E.
      if (!m || m[2] !== 'E') return null;
      return { ...p, block: Number(m[1]), col: Number(m[3]) };
    }
    case 'lcd':
      return m ? { ...p, block: Number(m[1]), row: m[2], col: Number(m[3]) } : null;
    default: {
      const next: Record<string, string> = {};
      for (const [k, h] of Object.entries(partLegs(p))) {
        const moved = shiftHole(h, dLine, dCol);
        if (!moved) return null;
        next[k] = moved;
      }
      return { ...p, ...next } as Part;
    }
  }
}

/** Hole used as the handle when a whole part is dragged. */
export function referenceHole(p: Part): string {
  if (p.kind === 'mcu') return p.bridge ? `${p.block + 1}A${p.col}` : `${p.block}F${p.col}`;
  if (p.kind === 'jtag') return `${p.block}${p.row ?? 'E'}${p.col}`;
  if (p.kind === 'lcd') return `${p.block}${p.row}${p.col}`;
  return Object.values(partLegs(p))[0] ?? '';
}
