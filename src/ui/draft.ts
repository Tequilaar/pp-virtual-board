/** A draft is a normal wiring file. Older drafts have no revision, so compare the entire stored value. */
import { isCompatibleDevice } from '../chip/firmware';
import type { Part } from '../circuit/parts';
import { storage } from './storage';
import { exportWiring, importWiring, type StoredProgram, type WiringFile } from './wiring-file';

export const DRAFT_KEY = 'pp-board.draft';
export const readDraft = () => storage.read(DRAFT_KEY);

/** Recovery data stays in the same atomic localStorage write. Never nest it
 * across saves or silently include it in a wiring download. */
export function currentDraftFile(text: string): string {
  try {
    const file: WiringFile = JSON.parse(text);
    if (file.metadata?.previousProgramDraft !== undefined) {
      delete file.metadata.previousProgramDraft;
      return JSON.stringify(file, null, 1);
    }
  } catch { /* Keep malformed drafts downloadable. */ }
  return text;
}

export function previousDraftFile(text: string | null): string | null {
  if (!text) return null;
  try {
    const file: WiringFile = JSON.parse(text);
    const previous = file.metadata?.previousProgramDraft;
    if (!file.program || !previous || typeof previous !== 'object') return null;
    const snapshot = currentDraftFile(JSON.stringify(previous));
    if (importWiring(snapshot).program) return snapshot;
  } catch { /* An unreadable history entry cannot be offered as a valid file. */ }
  return null;
}

function priorVersion(base: string, next: StoredProgram): WiringFile | undefined {
  const old = importWiring(base).program;
  if (!old) return;
  // The target note is optional in ELF and absent from HEX. Only distinct flash
  // images should rotate the recovery slot. Retain the new file's own metadata.
  const same = isCompatibleDevice(old.device) && isCompatibleDevice(next.device) &&
    old.flash.length === next.flash.length &&
    old.flash.every((byte, i) => byte === next.flash[i]);
  const previous = same ? previousDraftFile(base) : currentDraftFile(base);
  return previous ? JSON.parse(previous) : undefined;
}

/** Never delete unreadable data on startup. The user can still download the original for recovery. */
export function inspectDraft(text: string) {
  try {
    const { parts, program } = importWiring(text);
    const { savedAt } = JSON.parse(text);
    return {
      parts: parts.length,
      program: !!program,
      savedAt: typeof savedAt === 'string' && Number.isFinite(Date.parse(savedAt)) ? savedAt : null,
    };
  } catch {
    return null;
  }
}

type WriteResult =
  | { status: 'saved'; text: string | null }
  | { status: 'conflict' | 'unavailable' | 'invalid' };

/** Call inside the same origin's draft lock. An empty state removes only the revision we actually saw. */
export function writeDraft(expected: string | null, parts: Part[], program?: StoredProgram, keepPrevious = true): WriteResult {
  let text: string | null = null;
  if (parts.length || program) {
    try {
      // Two tabs may save identical boards in the same millisecond.
      const draftRevision = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
      const previousProgramDraft = program && expected && keepPrevious ? priorVersion(expected, program) : undefined;
      text = exportWiring(parts, program, { draftRevision, previousProgramDraft });
    } catch {
      return { status: 'invalid' };
    }
  }
  const current = readDraft();
  if (current === undefined) return { status: 'unavailable' };
  if (current !== expected) return { status: 'conflict' };
  const ok = text === null ? storage.remove(DRAFT_KEY) : storage.set(DRAFT_KEY, text);
  return ok ? { status: 'saved', text } : { status: 'unavailable' };
}
