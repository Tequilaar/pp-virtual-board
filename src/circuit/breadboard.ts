/**
 * Breadboard geometry and its built-in connections.
 *
 * Layout: two breadboards stacked = 4 terminal blocks, 60 columns each, rows A–E and F–J,
 * with a pair of power rails (+/−) above, between and below the blocks (5 rail pairs).
 * Hole ids:  terminal  "<block><row><col>"  e.g. "1E16"  (block 1–4, row A–J, col 1–60)
 *            rail      "R<pair><sign><col>" e.g. "R0+12" (pair 0–4 from the top, sign + or −)
 */

export const COLUMNS = 60;
export const BLOCKS = 4;
export const RAIL_PAIRS = BLOCKS + 1;
export const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] as const;
export type Row = (typeof ROWS)[number];
export const isRow = (value: unknown): value is Row => typeof value === 'string' && (ROWS as readonly string[]).includes(value);

export const terminalHole = (block: number, row: Row, col: number) => `${block}${row}${col}`;
export const railHole = (pair: number, sign: '+' | '-', col: number) => `R${pair}${sign}${col}`;

type Hole = Readonly<
  | { kind: 'terminal'; block: number; row: Row; col: number }
  | { kind: 'rail'; pair: number; sign: '+' | '-'; col: number }
>;

// The board has a fixed set of 3,000 holes. Index the canonical ids once in
// drawing order. An invalid id must never silently select a different hole.
const holes = new Map<string, Hole>();
for (let pair = 0; pair < RAIL_PAIRS; pair++) {
  for (const sign of ['-', '+'] as const) for (let col = 1; col <= COLUMNS; col++) {
    holes.set(railHole(pair, sign, col), Object.freeze({ kind: 'rail', pair, sign, col }));
  }
}
for (let block = 1; block <= BLOCKS; block++) {
  for (const row of ROWS) for (let col = 1; col <= COLUMNS; col++) {
    holes.set(terminalHole(block, row, col), Object.freeze({ kind: 'terminal', block, row, col }));
  }
}

export const allHoles = () => [...holes.keys()];
export const parseHole = (id: string): Hole | null => holes.get(id) ?? null;
export const isHole = (id: string) => holes.has(id);

/** The id of the metal strip a hole belongs to, or null if the hole does not exist. */
export function stripOf(id: string): string | null {
  const hole = parseHole(id);
  if (!hole) return null;
  if (hole.kind === 'rail') return `rail:${hole.pair}:${hole.sign}`;
  const half = ROWS.indexOf(hole.row) < ROWS.length / 2 ? 'top' : 'bottom';
  return `strip:${hole.block}:${hole.col}:${half}`;
}

/**
 * Hole of DIP pin `n` (1-based), pin 1 at `col`.
 * Normally the chip straddles the centre gap of `block` (rows E/F). With `bridge` it spans the rail pair
 * between `block` and `block + 1` instead (rows J/A), as on the reference board.
 */
export function dipHole(block: number, col: number, pins: number, n: number, rotated = false, bridge = false): string {
  const half = pins / 2;
  const top = (c: number) => (bridge ? terminalHole(block, 'J', c) : terminalHole(block, 'E', c));
  const bottom = (c: number) => (bridge ? terminalHole(block + 1, 'A', c) : terminalHole(block, 'F', c));
  // Unrotated: notch left, pins 1..half along the bottom row left→right, pins half+1..pins along the top row right→left.
  if (!rotated) return n <= half ? bottom(col + n - 1) : top(col + pins - n);
  // Rotated 180°: pin 1 top-right, pins 1..half along the top row right→left.
  return n <= half ? top(col + half - n) : bottom(col + n - half - 1);
}

/** The two rows a chip's pins sit in: [top, bottom] as (block, row). */
export const dipRows = (block: number, bridge = false): [[number, Row], [number, Row]] =>
  bridge ? [[block, 'J'], [block + 1, 'A']] : [[block, 'E'], [block, 'F']];
