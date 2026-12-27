/** Automatic draft against a stand-in for the browser's localStorage. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentDraftFile, DRAFT_KEY, inspectDraft, previousDraftFile, readDraft, writeDraft } from '../src/ui/draft';
import { exportWiring, importWiring } from '../src/ui/wiring-file';
import { basicSetup, buttonCircuit } from './fixtures';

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

const fw = { name: 'p.elf', flash: new Uint8Array([1, 2, 3]), device: 'atmega1284p' };
let mem: MemoryStorage;
beforeEach(() => {
  mem = new MemoryStorage();
  vi.stubGlobal('localStorage', mem);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('draft', () => {
  it.each([
    ['atmega1284p', undefined], [undefined, 'atmega1284p'], ['ATmega1284P', 'atmega1284p'],
  ])('keeps the previous distinct flash across compatible labels %s → %s', (from, to) => {
    const saved = exportWiring(buttonCircuit(false), fw);
    mem.setItem(DRAFT_KEY, saved);
    const b = { name: 'b.elf', flash: Uint8Array.of(1, 2, 4), device: from };
    const equivalent = { name: 'new-name', flash: b.flash.slice(), device: to };
    expect(writeDraft(saved, basicSetup(), b).status).toBe('saved');
    const revision = readDraft()!;
    mem.quota = 1;
    expect(writeDraft(revision, [], equivalent).status).toBe('unavailable');
    expect(readDraft()).toBe(revision);
    mem.quota = Infinity;
    expect(writeDraft(revision, [], equivalent).status).toBe('saved');
    expect(writeDraft(revision, [], fw).status).toBe('conflict');
    const current = readDraft()!;
    expect(importWiring(current).program).toEqual(equivalent);
    expect(importWiring(previousDraftFile(current)!)).toEqual(importWiring(saved));
    expect(writeDraft(current, [], { ...equivalent, flash: Uint8Array.of(1, 2) }).status).toBe('saved');
    expect(importWiring(previousDraftFile(readDraft()!)!)).toEqual(importWiring(current));
  });

  it('does not silently equate an incompatible target with an unlabelled image', () => {
    const other = exportWiring(basicSetup(), { ...fw, device: 'atmega328p' });
    mem.setItem(DRAFT_KEY, other);
    expect(writeDraft(other, [], { ...fw, device: undefined }).status).toBe('saved');
    expect(importWiring(previousDraftFile(readDraft()!)!)).toEqual(importWiring(other));
  });

  it('keeps exactly one previous program and its own board, independent of wiring changes', () => {
    const next = { ...fw, flash: Uint8Array.of(4, 5) };
    const save = (parts: ReturnType<typeof basicSetup>, image?: typeof fw) => {
      expect(writeDraft(readDraft()!, parts, image).status).toBe('saved');
      return readDraft()!;
    };
    const a = save([], fw);
    const b = save(basicSetup(), next);
    expect(importWiring(previousDraftFile(b)!)).toEqual(importWiring(a));
    const c = save([], { ...next, name: 'renamed' });
    expect(previousDraftFile(c)).toEqual(previousDraftFile(b));
    const d = save(basicSetup(), fw);
    expect(importWiring(previousDraftFile(d)!)).toEqual(importWiring(c));
    expect(previousDraftFile(previousDraftFile(d))).toBeNull();
    expect(currentDraftFile(d)).not.toContain('previousProgramDraft');
    expect(save(basicSetup())).not.toContain('base64');
  });

  it('does not sacrifice the only stored image when the extra version exceeds quota', () => {
    const original = exportWiring([], fw);
    mem.setItem(DRAFT_KEY, original);
    mem.quota = original.length + 100;
    const next = { ...fw, flash: Uint8Array.of(9) };
    expect(writeDraft(original, [], next).status).toBe('unavailable');
    expect(readDraft()).toBe(original);
    mem.quota = Infinity;
    expect(writeDraft(original, [], next).status).toBe('saved');
    expect(importWiring(previousDraftFile(readDraft()!)!).program).toEqual(fw);
    expect(writeDraft(original, [], fw).status).toBe('conflict');
    expect(writeDraft(readDraft()!, [], next, false).status).toBe('saved');
    expect(previousDraftFile(readDraft()!)).toBeNull();
  });

  it('stores the board and program as a readable wiring file and clears only a matching revision', () => {
    expect(writeDraft(null, basicSetup(), fw).status).toBe('saved');
    const text = readDraft()!;
    expect(inspectDraft(text)).toEqual({ parts: basicSetup().length, savedAt: expect.stringMatching(/^\d{4}-/), program: true });
    expect(importWiring(text)).toEqual({ parts: basicSetup(), program: fw });
    expect(writeDraft(text, [])).toEqual({ status: 'saved', text: null });
    expect(readDraft()).toBeNull();
  });

  it('keeps a program even before the first part is placed', () => {
    expect(writeDraft(null, [], fw).status).toBe('saved');
    expect(importWiring(readDraft()!)).toEqual({ parts: [], program: fw });
  });

  it('does not silently remove unreadable or unsupported drafts', () => {
    for (const text of ['{broken', '{"version":99}', 'null']) {
      mem.setItem(DRAFT_KEY, text);
      expect(inspectDraft(text)).toBeNull();
      expect(readDraft()).toBe(text);
    }
  });

  it('identifies drafts by revision, including legacy files and identical new saves', () => {
    const old = exportWiring(basicSetup());
    mem.setItem(DRAFT_KEY, old);
    expect(inspectDraft(old)?.parts).toBe(basicSetup().length);
    expect(writeDraft(old, basicSetup()).status).toBe('saved');
    const first = readDraft()!;
    expect(writeDraft(first, basicSetup()).status).toBe('saved');
    const latest = readDraft()!;
    expect(JSON.parse(first).metadata.draftRevision).not.toBe(JSON.parse(latest).metadata.draftRevision);
    for (const stale of [null, old, first]) {
      expect(writeDraft(stale, []).status).toBe('conflict');
      expect(writeDraft(stale, basicSetup(), fw).status).toBe('conflict');
      expect(readDraft()).toBe(latest);
    }
    mem.removeItem(DRAFT_KEY);
    expect(writeDraft(latest, basicSetup()).status).toBe('conflict');
    expect(readDraft()).toBeNull();
  });

  it('protects the previous draft from invalid edits and failed writes, then permits a retry', () => {
    const old = exportWiring(basicSetup(), fw);
    mem.setItem(DRAFT_KEY, old);
    const bad = [...basicSetup(), { kind: 'wire' as const, id: 'overlap', a: '1J25', b: '4A12' }];
    expect(writeDraft(old, bad).status).toBe('invalid');
    expect(writeDraft(old, [], { ...fw, flash: new Uint8Array() }).status).toBe('invalid');
    mem.quota = 10;
    expect(writeDraft(old, basicSetup()).status).toBe('unavailable');
    expect(readDraft()).toBe(old);
    mem.quota = Infinity;
    expect(writeDraft(old, basicSetup()).status).toBe('saved');
    expect(importWiring(readDraft()!).program).toBeUndefined();
  });

  it('distinguishes blocked reads and failed removals from an empty slot', () => {
    const old = exportWiring(basicSetup());
    mem.setItem(DRAFT_KEY, old);
    mem.removeItem = () => { throw new Error('blocked'); };
    expect(writeDraft(old, []).status).toBe('unavailable');
    expect(readDraft()).toBe(old);
    vi.stubGlobal('localStorage', undefined);
    expect(readDraft()).toBeUndefined();
    expect(writeDraft(null, basicSetup()).status).toBe('unavailable');
    expect(writeDraft(null, []).status).toBe('unavailable');
  });
});
