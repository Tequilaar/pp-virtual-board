/** Screen geometry of the breadboard (SVG user units). Mirrors the hole ids in circuit/breadboard.ts. */
import { BLOCKS, COLUMNS, RAIL_PAIRS, ROWS, type Row, parseHole } from '../circuit/breadboard';
import type { Part } from '../circuit/parts';
export { allHoles } from '../circuit/breadboard';

export const P = 16; // hole pitch
export const LEFT = 48;
export const TOP = 96; // room for the power board above the first rail pair
const RAIL_GAP = 14;
const CENTER_GAP = 1.6 * P;

export const colX = (col: number) => LEFT + (col - 1) * P;

const railTop: number[] = [];
const blockTop: number[] = [];
let y = TOP;
for (let pair = 0; pair < RAIL_PAIRS; pair++) {
  railTop.push(y);
  y += 2 * P + RAIL_GAP;
  if (pair < BLOCKS) {
    blockTop.push(y);
    y += 9 * P + CENTER_GAP + RAIL_GAP;
  }
}
export const HEIGHT = y + 24;
export const WIDTH = colX(COLUMNS) + 40;

/** '-' (blue) is the upper row of each rail pair, '+' (red) the lower one. */
export const railY = (pair: number, sign: '+' | '-') => railTop[pair] + (sign === '-' ? 0 : P);
export const rowY = (block: number, row: Row) => {
  const r = ROWS.indexOf(row);
  return blockTop[block - 1] + r * P + (r >= 5 ? CENTER_GAP - P : 0);
};
export const blockBounds = (block: number) => ({ top: blockTop[block - 1] - P * 0.7, bottom: rowY(block, 'J') + P * 0.7 });
export const railBounds = (pair: number) => ({ top: railTop[pair] - P * 0.6, bottom: railTop[pair] + P * 1.6 });

export function holePos(id: string): { x: number; y: number } | null {
  const hole = parseHole(id);
  if (!hole) return null;
  const y = hole.kind === 'terminal' ? rowY(hole.block, hole.row) : railY(hole.pair, hole.sign);
  return { x: colX(hole.col), y };
}

/** Only the three cable ends occupy holes. The module follows the VCC lead.
 * Both views and the drag preview use these same pads and endpoints. */
export function gateLayout(p: Extract<Part, { kind: 'photogate' }>) {
  const anchor = holePos(p.vcc)!;
  const x = anchor.x, y = anchor.y - 14;
  const leads = (['gnd', 'vcc', 'signal'] as const).map((key, i) => ({
    key, label: ['−', '+', 'OUT'][i], color: ['#303743', '#e5484d', '#22916d'][i],
    pad: { x: x + (i - 1) * P, y: y + 5 }, hole: p[key], tip: holePos(p[key])!,
  }));
  return { x, y, leads };
}
