/**
 * Automatic draft: the latest wiring (and program) kept in this browser, so a crash, an accidental reload or a
 * closed tab does not lose the work. Stored as a wiring file, so restoring goes through the normal import checks.
 * Only a safety net: it lives in one browser profile; exporting stays the way to keep and move work.
 */
import { storage } from './storage';

export const DRAFT_KEY = 'pp-board.draft';

export interface DraftInfo {
  /** The stored wiring file text. */
  text: string;
  /** When it was saved (ISO time), if readable. */
  savedAt: string | null;
  parts: number;
}

/** Store the wiring file text; false when the browser refuses (quota, private mode). */
export function saveDraft(text: string): boolean {
  return storage.set(DRAFT_KEY, text);
}

export function clearDraft() {
  storage.remove(DRAFT_KEY);
}

/** The stored draft if it holds at least one part; an unreadable draft is dropped. */
export function loadDraft(): DraftInfo | null {
  const text = storage.get(DRAFT_KEY);
  if (!text) return null;
  try {
    const f = JSON.parse(text) as { parts?: unknown; savedAt?: unknown };
    const parts = Array.isArray(f.parts) ? f.parts.length : 0;
    if (!parts) return null;
    return { text, savedAt: typeof f.savedAt === 'string' ? f.savedAt : null, parts };
  } catch {
    clearDraft();
    return null;
  }
}
