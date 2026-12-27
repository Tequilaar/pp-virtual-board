/**
 * Where a part goes when the user clicks a hole, and where it ends up when dragged. Pure rules, no DOM:
 * each function returns the new part or the reason (an i18n key) why it does not fit.
 */
import { allHoles, dipHole, isHole, parseHole, stripOf, terminalHole } from '../circuit/breadboard';
import { Circuit } from '../circuit/circuit';
import { type Part, partLegs } from '../circuit/parts';
import { coveredHoles, occupiedHoles, validateParts } from '../circuit/validate';
import { offsetHole, shiftHole, holeLine, stripHoles } from './grid';
import { holePos, P } from './layout';
import type { Key } from './i18n';

export type Placement = { part: Part } | { error: Key };
/** Holes already taken by other parts (pins or covered). */
export interface Taken {
  has(hole: string): boolean;
}

function terminalAt(id: string) {
  const hole = parseHole(id);
  return hole?.kind === 'terminal' ? hole : null;
}

const fits = (holes: (string | null)[], taken: Taken) => holes.every((h) => h !== null && isHole(h) && !taken.has(h));

/** Imported boards can already use any of the default names. Reserve
 * references to removed motors too, so placement cannot retarget a gate. */
export function idInUse(parts: Part[], id: string) {
  return parts.some(p => p.id === id || (p.kind === 'photogate' && p.motor === id));
}

function uniqueId(parts: Part[], preferred: string) {
  if (!idInUse(parts, preferred)) return preferred;
  let suffix = 2;
  while (idInUse(parts, preferred + '_' + suffix)) suffix++;
  return preferred + '_' + suffix;
}

/**
 * The chip with its left end at the clicked column. Rows E/F: across the centre gap; rows J/A: across the rail pair
 * between two blocks (as on the reference board).
 */
export function mcuAt(hole: string, taken: Taken, rotated: boolean, parts: Part[] = []): Placement {
  const h = terminalAt(hole);
  if (!h || !'EFJA'.includes(h.row)) return { error: 'mcuPlace' };
  const { col, row } = h;
  const bridge = row === 'J' || row === 'A';
  const block = h.block - (row === 'A' ? 1 : 0);
  const part: Part = { kind: 'mcu', id: uniqueId(parts, 'U1'), block, col, ...(rotated ? { rotated: true } : {}), ...(bridge ? { bridge: true } : {}) };
  if (!fits([...occupiedHoles(part), ...coveredHoles(part)], taken)) return { error: 'mcuPlace' };
  return { part };
}

/** Encoder: A, C, B in a row from the clicked hole; the push switch three rows away (towards the block's other half). */
export function encoderAt(hole: string, taken: Taken, id: string): Placement {
  if (!terminalAt(hole)) return { error: 'encoderPlace' };
  const c = offsetHole(hole, 1);
  const b = offsetHole(hole, 2);
  if (!c || !b || !fits([hole, c, b], taken)) return { error: 'encoderPlace' };
  for (const step of [-3, 3]) {
    const sw1 = offsetHole(hole, 0, step);
    const sw2 = offsetHole(hole, 2, step);
    if (!sw1 || !sw2 || taken.has(sw1) || taken.has(sw2)) continue;
    const part: Part = { kind: 'encoder', id, a: hole, c, b, sw1, sw2 };
    if (!validateParts([part]).length) return { part };
  }
  return { error: 'encoderPlace' };
}

/** Servo cable: GND at the clicked hole, then +5 V and signal. */
export function servoAt(hole: string, taken: Taken, id: string): Placement {
  const vcc = offsetHole(hole, 1);
  const signal = offsetHole(hole, 2);
  if (!vcc || !signal || !fits([hole, vcc, signal], taken)) return { error: 'servoPlace' };
  const part: Part = { kind: 'servo', id, gnd: hole, vcc, signal };
  const problems = validateParts([part]);
  if (problems.some(p => p.code === 'pins-share-strip')) return { error: 'servoRail' };
  return problems.length ? { error: 'servoPlace' } : { part };
}

export function driverAt(hole: string, taken: Taken, id: string): Placement {
  const h = terminalAt(hole);
  if (!h || (h.row !== 'E' && h.row !== 'F')) return { error: 'driverPlace' };
  const part: Part = { kind: 'l293d', id, block: h.block, col: h.col };
  return fits(occupiedHoles(part), taken) ? { part } : { error: 'driverPlace' };
}

export function gateAt(hole: string, taken: Taken, id: string, motor: string, slots: number): Placement {
  if (!motor) return { error: 'gateMotor' };
  if (!fits([hole], taken)) return { error: 'gatePlace' };
  // Prefer the usual three in a row. A blocked hole or board edge can
  // move either flexible lead to another free terminal on a distinct strip.
  const start = holePos(hole)!;
  const strips = new Set([stripOf(hole)]);
  const free = allHoles().filter(h => terminalAt(h) && !taken.has(h));
  const nearest = (offset: number) => {
    let best: string | undefined, distance = Infinity;
    for (const h of free) {
      if (strips.has(stripOf(h))) continue;
      const { x, y } = holePos(h)!;
      const d = (x - start.x - offset * P) ** 2 + (y - start.y) ** 2;
      if (d < distance) { best = h; distance = d; }
    }
    if (best) strips.add(stripOf(best));
    return best;
  };
  const vcc = nearest(1), signal = nearest(2);
  if (!vcc || !signal) return { error: 'gatePlace' };
  return { part: { kind: 'photogate', id, gnd: hole, vcc, signal, motor, slots } };
}

/** LCD header: 16 pins in one row from the clicked hole. */
export function lcdAt(hole: string, taken: Taken, id: string): Placement {
  const h = terminalAt(hole);
  if (!h) return { error: 'lcdPlace' };
  const part: Part = { kind: 'lcd', id, block: h.block, row: h.row, col: h.col };
  return fits(occupiedHoles(part), taken) ? { part } : { error: 'lcdPlace' };
}

/** 10-pin header across the centre gap, pins 1/2 in the clicked column of row E. */
export function jtagHeaderAt(hole: string, taken: Taken, parts: Part[] = []): Placement {
  const h = terminalAt(hole);
  if (h?.row !== 'E') return { error: 'jtagPlace' };
  const part: Part = { kind: 'jtag', id: uniqueId(parts, 'JTAG'), block: h.block, col: h.col };
  return fits(Object.values(partLegs(part)), taken) ? { part } : { error: 'jtagPlace' };
}

/**
 * The adapter's 8-pin plug: clicked hole = position 1 (GND). Choose the RESET
 * strip first, then a wired extension. Without a chip, park RST beside the plug.
 */
export function jtagPlugAt(hole: string, taken: Taken, parts: Part[]): Placement {
  const h = terminalAt(hole);
  if (!h) return { error: 'jtagPlugPlace' };
  const { block, row, col } = h;
  const plug: Part = { kind: 'jtag', id: uniqueId(parts, 'JTAG'), block, row, col };
  const contacts = Object.values(partLegs(plug)).filter(Boolean);
  const body = [...contacts, ...coveredHoles(plug)];
  if (!fits(body, taken)) return { error: 'jtagPlugPlace' };
  const mcu = parts.find((p) => p.kind === 'mcu');
  let candidates: string[];
  if (mcu) {
    const circuit = new Circuit(parts);
    const reset = circuit.mcuPin.get('RESET')!;
    // The two plastic spacers cover holes but make no electrical contact.
    if (contacts.some(pin => circuit.net(pin) === reset)) return { error: 'jtagResetConflict' };
    const resetHole = dipHole(mcu.block, mcu.col, 40, 9, mcu.rotated, mcu.bridge);
    const strips = new Set([stripOf(resetHole)!]);
    for (const [hole, net] of circuit.netOfHole) if (net === reset) strips.add(stripOf(hole)!);
    candidates = [...strips].flatMap(id => stripHoles.get(id)!);
  } else {
    candidates = [terminalHole(block, row, col - 2), terminalHole(block, row, col + 9)].filter(isHole);
  }
  const free = candidates.filter(pin => !taken.has(pin) && !body.includes(pin));
  if (mcu && !free.length) return { error: 'jtagResetFull' };
  for (const rst of free) {
    const part = { ...plug, rst };
    if (!validateParts([...parts, part]).length) return { part };
  }
  return { error: 'jtagPlugPlace' };
}

/** The power board always sits at the top left; the lab board also covers block 1 columns 1–11. */
export function powerBoard(large: boolean, taken: Taken, parts: Part[] = []): Placement {
  const part: Part = { kind: 'power', id: uniqueId(parts, 'PWR'), railPair: 0, ...(large ? { large: true } : {}) };
  return fits([...occupiedHoles(part), ...coveredHoles(part)], taken) ? { part } : { error: large ? 'powerLargePlace' : 'occupied' };
}

/** The part moved so that `ref` lands on `target` (or one leg re-plugged); null if impossible. */
export function movedPart(p: Part, ref: string, target: string, leg: string | null): Part | null {
  if (leg) return isHole(target) ? { ...p, [leg]: target } as Part : null;
  const a = holeLine(ref);
  const b = holeLine(target);
  if (!a || !b) return null;
  const dLine = b.line - a.line;
  const dCol = b.col - a.col;
  const h = terminalAt(target);
  switch (p.kind) {
    case 'power':
      return null;
    case 'mcu': {
      // The handle is the bottom pin row: row F keeps the chip across a centre gap, row A across a rail pair.
      if (!h) return null;
      const { bridge: _bridge, ...rest } = p;
      if (h.row === 'F') return { ...rest, block: h.block, col: h.col };
      if (h.row === 'A' && h.block > 1) return { ...rest, block: h.block - 1, col: h.col, bridge: true };
      return null;
    }
    case 'jtag': {
      if (p.row) {
        // The plug moves by whole rows/columns; its RST lead moves along.
        const rst = p.rst ? shiftHole(p.rst, dLine, dCol) : null;
        if (!h || !rst) return null;
        return { ...p, block: h.block, row: h.row, col: h.col, rst };
      }
      // Must keep straddling the gap: the reference row E has to stay row E.
      if (h?.row !== 'E') return null;
      return { ...p, block: h.block, col: h.col };
    }
    case 'l293d':
      return h?.row === 'F' ? { ...p, block: h.block, col: h.col } : null;
    case 'lcd':
      return h ? { ...p, block: h.block, row: h.row, col: h.col } : null;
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
