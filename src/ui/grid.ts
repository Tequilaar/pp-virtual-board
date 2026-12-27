/** Hole arithmetic on the breadboard grid: moving by rows and columns, strips. Pure, no DOM. */
import { ROWS, allHoles, isHole, parseHole, railHole, stripOf, terminalHole } from '../circuit/breadboard';

/** Hole rows in screen order (rails and terminal rows), for moving parts by whole rows and columns. */
const STRIDE = 2 + ROWS.length;

export function holeLine(id: string): { line: number; col: number } | null {
  const hole = parseHole(id);
  if (!hole) return null;
  const line = hole.kind === 'rail' ? hole.pair * STRIDE + (hole.sign === '-' ? 0 : 1)
    : (hole.block - 1) * STRIDE + 2 + ROWS.indexOf(hole.row);
  return { line, col: hole.col };
}

function holeAt(line: number, col: number): string | null {
  if (line < 0 || !Number.isInteger(line)) return null;
  const pair = Math.floor(line / STRIDE), row = line % STRIDE;
  const id = row < 2 ? railHole(pair, row === 0 ? '-' : '+', col) : terminalHole(pair + 1, ROWS[row - 2], col);
  return isHole(id) ? id : null;
}

/** Shift a hole by (dLine, dCol) on the screen grid (rails count as lines); null if it would leave the board. */
export function shiftHole(hole: string, dLine: number, dCol: number): string | null {
  const h = holeLine(hole);
  return h ? holeAt(h.line + dLine, h.col + dCol) : null;
}

/** Shift a hole id by columns / rows within its own block (or rail); null if the result does not exist. */
export function offsetHole(hole: string, dCol: number, dRow = 0): string | null {
  const h = parseHole(hole);
  if (!h || (h.kind === 'rail' && dRow !== 0)) return null;
  const id = h.kind === 'rail' ? railHole(h.pair, h.sign, h.col + dCol)
    : terminalHole(h.block, ROWS[ROWS.indexOf(h.row) + dRow], h.col + dCol);
  return isHole(id) ? id : null;
}

/** All holes of each metal strip, in drawing order. */
export const stripHoles = new Map<string, string[]>();
for (const h of allHoles()) {
  const s = stripOf(h)!;
  if (!stripHoles.has(s)) stripHoles.set(s, []);
  stripHoles.get(s)!.push(h);
}
