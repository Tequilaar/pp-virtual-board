/** Hole arithmetic on the breadboard grid: moving by rows and columns, strips. Pure, no DOM. */
import { ROWS, isHole, stripOf } from '../circuit/breadboard';
import { allHoles } from './layout';

/** Hole rows in screen order (rails and terminal rows), for moving parts by whole rows and columns. */
const LINES: string[] = [];
for (let pair = 0; pair < 5; pair++) {
  LINES.push(`R${pair}-`, `R${pair}+`);
  if (pair < 4) for (const r of ROWS) LINES.push(`${pair + 1}${r}`);
}

export function holeLine(hole: string): { line: number; col: number } | null {
  const m = /^(R[0-4][+-]|[1-4][A-J])(\d+)$/.exec(hole);
  return m ? { line: LINES.indexOf(m[1]), col: Number(m[2]) } : null;
}

function holeAt(line: number, col: number): string | null {
  const id = line >= 0 && line < LINES.length ? `${LINES[line]}${col}` : '';
  return isHole(id) ? id : null;
}

/** Shift a hole by (dLine, dCol) on the screen grid (rails count as lines); null if it would leave the board. */
export function shiftHole(hole: string, dLine: number, dCol: number): string | null {
  const h = holeLine(hole);
  return h ? holeAt(h.line + dLine, h.col + dCol) : null;
}

/** Shift a hole id by columns / rows within its own block (or rail); null if the result does not exist. */
export function offsetHole(hole: string, dCol: number, dRow = 0): string | null {
  const t = /^([1-4])([A-J])(\d+)$/.exec(hole);
  if (t) {
    const row = ROWS[ROWS.indexOf(t[2] as (typeof ROWS)[number]) + dRow];
    const id = row ? `${t[1]}${row}${Number(t[3]) + dCol}` : '';
    return isHole(id) ? id : null;
  }
  const r = /^R([0-4])([+-])(\d+)$/.exec(hole);
  if (r && dRow === 0) {
    const id = `R${r[1]}${r[2]}${Number(r[3]) + dCol}`;
    return isHole(id) ? id : null;
  }
  return null;
}

/** All holes of each metal strip, in drawing order. */
export const stripHoles = new Map<string, string[]>();
for (const h of allHoles()) {
  const s = stripOf(h)!;
  if (!stripHoles.has(s)) stripHoles.set(s, []);
  stripHoles.get(s)!.push(h);
}
