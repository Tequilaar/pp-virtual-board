/**
 * Wiring file: the board layout, optionally with the loaded program, as JSON.
 * Students export it to save their work and import it to continue.
 */
import type { Part } from '../circuit/parts';
import { ATMEGA1284P } from '../chip/atmega1284p';
import { type Problem, validateParts } from '../circuit/validate';
import { buildInfo } from './build-info';

/** File failure: either a file-level reason or the list of part problems. */
export class WiringFileError extends Error {
  constructor(
    readonly reason: 'json' | 'format' | 'version' | 'no-parts' | 'parts' | 'program',
    readonly problems: Problem[] = [],
  ) {
    super(reason === 'parts' ? problems.map((p) => `${p.part}: ${p.code}${p.detail ? ` (${p.detail})` : ''}`).join('; ') : reason);
  }
}

export const FORMAT = 'pp-virtual-board/wiring';
// Schema version, independent of the app release. See README for the three historical v1 layouts.
// Add an explicit reader/migration before changing the meaning of any existing kind or field.
export const VERSION = 1;

export interface WiringFile {
  format: typeof FORMAT;
  version: number;
  savedAt: string;
  metadata?: Record<string, unknown>;
  parts: Part[];
  /** `device`: the chip the program was compiled for (from the ELF), when known. */
  program?: { name: string; base64: string; device?: string };
}

/** Shared across undo entries. Never edit the image in place; the MCU copies it into its own flash. */
export interface StoredProgram {
  readonly name: string;
  readonly flash: Uint8Array;
  readonly device?: string;
}

function checkParts(parts: unknown): asserts parts is Part[] {
  if (!Array.isArray(parts)) throw new WiringFileError('no-parts');
  const problems = validateParts(parts);
  if (problems.length) throw new WiringFileError('parts', problems);
}

function checkFlash(flash: Uint8Array) {
  if (!(flash instanceof Uint8Array) || flash.length === 0 || flash.length > ATMEGA1284P.flashBytes) throw new WiringFileError('program');
}

export function exportWiring(parts: Part[], program?: StoredProgram, metadata?: WiringFile['metadata']): string {
  checkParts(parts);
  const file: WiringFile = {
    format: FORMAT, version: VERSION, savedAt: new Date().toISOString(), parts,
    metadata: buildInfo ? { ...metadata, ...buildInfo } : metadata,
  };
  if (program) {
    checkFlash(program.flash);
    if (!program.name || typeof program.name !== 'string' || (program.device !== undefined && typeof program.device !== 'string')) throw new WiringFileError('program');
    file.program = { name: program.name, base64: toBase64(program.flash), ...(program.device ? { device: program.device } : {}) };
  }
  return JSON.stringify(file, null, 1);
}

export function importWiring(text: string): { parts: Part[]; program?: StoredProgram } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new WiringFileError('json');
  }
  const f = data as Partial<WiringFile>;
  if (!f || f.format !== FORMAT) throw new WiringFileError('format');
  if (f.version !== VERSION) throw new WiringFileError('version');
  checkParts(f.parts);
  return { parts: f.parts, program: f.program === undefined ? undefined : readProgram(f.program) };
}

/** The embedded program, checked like a loaded file: valid base64, not empty, fits in flash. */
function readProgram(raw: unknown): StoredProgram {
  const p = raw as Partial<NonNullable<WiringFile['program']>> | null;
  if (!p || typeof p !== 'object' || typeof p.base64 !== 'string' || (p.device !== undefined && typeof p.device !== 'string')) {
    throw new WiringFileError('program');
  }
  if (Object.keys(p).some((key) => !['name', 'base64', 'device'].includes(key))) throw new WiringFileError('program');
  let flash: Uint8Array;
  try {
    flash = fromBase64(p.base64);
  } catch {
    throw new WiringFileError('program');
  }
  checkFlash(flash);
  return { name: typeof p.name === 'string' && p.name ? p.name : 'program', flash, ...(p.device ? { device: p.device } : {}) };
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
