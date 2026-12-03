/** Automatic draft (src/ui/draft.ts) against a stand-in for the browser's localStorage. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DRAFT_KEY, clearDraft, loadDraft, saveDraft } from '../src/ui/draft';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { basicSetup } from './fixtures';

class MemoryStorage {
  data = new Map<string, string>();
  quota = Infinity;
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (v.length > this.quota) throw new DOMException('quota', 'QuotaExceededError');
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

const g = globalThis as unknown as { localStorage?: unknown };
let mem: MemoryStorage;
beforeEach(() => {
  mem = new MemoryStorage();
  g.localStorage = mem;
});
afterEach(() => {
  delete g.localStorage;
});

describe('draft', () => {
  it('stores a wiring file with its program and gives it back for the normal import', () => {
    const text = exportWiring(basicSetup(), { name: 'p.elf', flash: new Uint8Array([1, 2, 3]), device: 'atmega1284p' });
    expect(saveDraft(text)).toBe(true);
    const d = loadDraft()!;
    expect(d.parts).toBe(basicSetup().length);
    expect(d.savedAt).toMatch(/^\d{4}-/);
    const back = importWiring(d.text);
    expect(back.parts).toEqual(basicSetup());
    expect(back.program?.flash).toEqual(new Uint8Array([1, 2, 3]));
    clearDraft();
    expect(loadDraft()).toBeNull();
  });
  it('an empty board is no draft; an unreadable one is dropped', () => {
    saveDraft(exportWiring([]));
    expect(loadDraft()).toBeNull();
    mem.setItem(DRAFT_KEY, '{broken');
    expect(loadDraft()).toBeNull();
    expect(mem.getItem(DRAFT_KEY)).toBeNull();
  });
  it('works without storage: full quota or no localStorage at all', () => {
    mem.quota = 10;
    expect(saveDraft(exportWiring(basicSetup()))).toBe(false);
    delete g.localStorage;
    expect(saveDraft('x')).toBe(false);
    expect(loadDraft()).toBeNull();
    expect(() => clearDraft()).not.toThrow();
  });
});
