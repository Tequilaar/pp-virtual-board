/**
 * Checks that a list of parts describes something that could exist on the real board. Used when importing a
 * wiring file and when placing parts in the UI. Returns problems as codes + values so the UI can word them.
 */
import { ROWS, dipHole, isHole, stripOf } from './breadboard';
import { JTAG_PLUG_GAPS, LARGE_POWER_COLS, type Part, partLegs } from './parts';

export interface Problem {
  code:
    | 'unknown-kind'
    | 'bad-id'
    | 'duplicate-id'
    | 'bad-number'
    | 'bad-color'
    | 'bad-hole'
    | 'hole-used-twice'
    | 'pins-share-strip'
    | 'only-one';
  part: string;
  detail?: string;
}

const KINDS = new Set(['wire', 'resistor', 'led', 'button', 'capacitor', 'crystal', 'encoder', 'servo', 'lcd', 'jtag', 'power', 'mcu']);
const COLORS = new Set(['red', 'green', 'yellow', 'white']);
/** Parts whose pins must sit in different strips, or they would be shorted inside the breadboard. */
const DISTINCT_STRIPS = new Set(['encoder', 'servo', 'lcd', 'jtag', 'mcu']);

/** Every hole a part's pins occupy (including the chip's 40 pins and the power board's two). */
export function occupiedHoles(p: Part): string[] {
  switch (p.kind) {
    case 'mcu':
      return Array.from({ length: 40 }, (_, i) => dipHole(p.block, p.col, 40, i + 1, p.rotated, p.bridge));
    case 'power':
      return p.large ? [`R${p.railPair}+1`, `R${p.railPair}-1`, `R${p.railPair + 1}+1`, `R${p.railPair + 1}-1`] : [`R${p.railPair}+1`, `R${p.railPair}-1`];
    default:
      return Object.values(partLegs(p));
  }
}

/**
 * Holes a part covers without using them: the rail holes under a chip that spans a rail pair, the plug positions
 * without a contact, and everything under the large power board.
 */
export function coveredHoles(p: Part): string[] {
  const out: string[] = [];
  if (p.kind === 'mcu' && p.bridge) for (let c = p.col; c < p.col + 20; c++) out.push(`R${p.block}-${c}`, `R${p.block}+${c}`);
  if (p.kind === 'jtag' && p.row) for (const i of JTAG_PLUG_GAPS) out.push(`${p.block}${p.row}${p.col + i}`);
  if (p.kind === 'power' && p.large) {
    for (let c = 1; c <= LARGE_POWER_COLS; c++) {
      // Rail pair 1 stays usable under the board's lower edge (the rail jumpers start there on the lab board).
      for (const s of ['+', '-']) if (c > 1) out.push(`R${p.railPair}${s}${c}`);
      for (const r of ROWS) out.push(`${p.railPair + 1}${r}${c}`);
    }
  }
  return out;
}

const positive = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x > 0;
/** A number in [lo, hi]: keeps the solver away from values no real part has (0 Ω, 1 F …). */
const within = (lo: number, hi: number) => (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
/**
 * Part ids: 1–64 printable characters without ":" (the simulator uses "<id>:<suffix>" for a part's internals,
 * e.g. an encoder's contacts or an LCD's pull-ups).
 */
export const validId = (x: unknown): x is string => typeof x === 'string' && x.length >= 1 && x.length <= 64 && !/[:\u0000-\u001f\u007f]/.test(x);
const int = (x: unknown) => typeof x === 'number' && Number.isInteger(x);

export function validateParts(parts: unknown[]): Problem[] {
  const problems: Problem[] = [];
  const ids = new Set<string>();
  const holes = new Map<string, string>();
  const singletons = new Map<string, string>();
  for (const raw of parts) {
    const p = raw as Part;
    const id = typeof p?.id === 'string' ? p.id : '?';
    if (!p || typeof p !== 'object' || !validId(p.id)) {
      problems.push({ code: 'bad-id', part: id, detail: typeof p?.id === 'string' ? p.id.slice(0, 40) : '' });
      continue;
    }
    if (!KINDS.has(p.kind)) {
      problems.push({ code: 'unknown-kind', part: id, detail: String(p.kind) });
      continue;
    }
    if (ids.has(id)) problems.push({ code: 'duplicate-id', part: id });
    ids.add(id);

    // Values
    const num = (field: string, ok: (x: unknown) => boolean) => {
      if (!ok((p as unknown as Record<string, unknown>)[field])) problems.push({ code: 'bad-number', part: id, detail: field });
    };
    if (p.kind === 'resistor') num('ohms', within(0.01, 1e9));
    if (p.kind === 'capacitor') num('farads', within(1e-15, 1));
    if (p.kind === 'crystal') num('hz', positive);
    if (p.kind === 'led' && !COLORS.has(p.color)) problems.push({ code: 'bad-color', part: id, detail: String(p.color) });
    if (p.kind === 'mcu' || p.kind === 'jtag' || p.kind === 'lcd') {
      num('block', int);
      num('col', int);
    }
    if (p.kind === 'jtag' && p.row !== undefined && (typeof p.row !== 'string' || !/^[A-J]$/.test(p.row))) problems.push({ code: 'bad-hole', part: id, detail: String(p.row) });
    const flag = (field: string) => num(field, (x) => x === undefined || typeof x === 'boolean');
    if (p.kind === 'power') flag('large');
    if (p.kind === 'mcu') (flag('rotated'), flag('bridge'));
    if (p.kind === 'wire') num('color', (x) => x === undefined || (typeof x === 'string' && HEX_COLOR.test(x)));
    if (p.kind === 'power') num('railPair', (x) => int(x) && (x as number) === 0);
    if (p.kind === 'mcu' || p.kind === 'power' || p.kind === 'jtag') {
      const other = singletons.get(p.kind);
      if (other) problems.push({ code: 'only-one', part: id, detail: p.kind });
      else singletons.set(p.kind, id);
    }

    // Holes
    let legs: string[];
    try {
      legs = occupiedHoles(p);
    } catch {
      legs = [];
    }
    const bad = legs.filter((h) => typeof h !== 'string' || !isHole(h));
    if (bad.length || !legs.length) {
      problems.push({ code: 'bad-hole', part: id, detail: bad.length ? String(bad[0]) : '' });
      continue;
    }
    for (const h of [...legs, ...coveredHoles(p)]) {
      const owner = holes.get(h);
      if (owner) problems.push({ code: 'hole-used-twice', part: id, detail: `${h} (${owner})` });
      else holes.set(h, id);
    }
    if (DISTINCT_STRIPS.has(p.kind)) {
      const strips = legs.map((h) => stripOf(h));
      if (new Set(strips).size !== strips.length) problems.push({ code: 'pins-share-strip', part: id });
    }
  }
  return problems;
}
