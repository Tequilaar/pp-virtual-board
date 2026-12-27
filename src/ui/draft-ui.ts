import type { Part } from '../circuit/parts';
import { currentDraftFile, DRAFT_KEY, inspectDraft, previousDraftFile, readDraft, writeDraft } from './draft';
import { getLang, t } from './i18n';
import { storage } from './storage';
import { importWiring, type StoredProgram } from './wiring-file';

const PROGRAM_KEY = 'pp-board.draft-program';
type Mode = 'active' | 'offer' | 'partial' | 'held' | 'reverted' | 'damaged' | 'conflict' | 'blocked';

interface DraftEditor {
  current(): { parts: Part[]; program: StoredProgram | null; recovery: symbol; position: symbol; revision: number };
  restore(text: string): 'complete' | 'partial' | 'failed';
  retryProgram(program: StoredProgram): boolean;
  download(text: string, name?: string): void;
}

/** One draft per origin. Keep the revision shown in the banner until the user resolves it. */
export function setupDraft(editor: DraftEditor) {
  const el = (id: string) => document.getElementById('draft-' + id)!;
  const include = el('program') as HTMLInputElement;
  let preferenceOnlyInTab = false;
  let mode: Mode = 'active';
  let base: string | null = null;
  let savedRecovery = editor.current().recovery;
  let savedPosition = editor.current().position;
  let previous: string | null = null;
  let info: ReturnType<typeof inspectDraft> = null;
  let dirty = false;
  let failure: 'read' | 'write' | 'discard' | 'invalid' | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryMs = 2000;

  const canRestore = () => mode === 'offer' || mode === 'partial' || mode === 'reverted';
  const hasOffer = () => canRestore() || mode === 'held' || mode === 'damaged';
  const useCurrent = () => dirty || mode === 'partial' || mode === 'held';

  // A missing preference defaults to on. An unread preference gives no permission to change a draft.
  function readPreference() {
    if (preferenceOnlyInTab) return true;
    const preference = storage.read(PROGRAM_KEY);
    include.indeterminate = include.disabled = preference === undefined;
    include.checked = preference !== undefined && preference !== '0';
    return preference !== undefined;
  }

  // Both local and remote choices invalidate a save queued with a different
  // include flag. Wiring-only edits still need a writer when the lock opens.
  function rescheduleEdits() {
    if (mode === 'active' && dirty) schedule();
  }

  // Another tab can opt out of saving programs. It cannot authorize this tab to strip a stored one.
  function remoteOptOut(reschedule = false) {
    const changed = include.checked;
    include.checked = false;
    if (mode === 'active' && info?.program) {
      clearTimeout(timer);
      mode = 'held';
      failure = null;
    } else if (reschedule && changed) rescheduleEdits();
    render();
  }

  function render() {
    const offered = hasOffer();
    el('bar').hidden = mode === 'active' && !failure;
    el('retry-program').hidden = mode !== 'partial';
    el('restore').hidden = !canRestore();
    el('restore').textContent = t(mode === 'partial' ? 'draftReload' : 'draftRestore');
    el('restore').classList.toggle('primary', mode !== 'partial');
    el('download').hidden = el('discard').hidden = !offered;
    el('previous').hidden = !previous || mode === 'blocked' || mode === 'conflict';
    (el('discard') as HTMLButtonElement).disabled = failure === 'read';
    const { parts, program } = editor.current();
    const replacing = useCurrent() && (parts.length > 0 || (include.checked && program));
    const omitProgram = info?.program && (!include.checked || !program);
    el('discard').textContent = t(!replacing ? 'draftDiscard' : omitProgram ? 'draftWiringOnly' : 'draftReplace');
    el('review').hidden = mode !== 'conflict';
    el('retry').hidden = mode !== 'blocked' && failure !== 'write';
    let msg = '';
    if (mode === 'conflict') msg = t('draftConflict');
    else if (mode === 'blocked') msg = t('draftBlocked');
    else if (mode === 'damaged') msg = t('draftDamaged');
    else if (mode === 'partial') msg = t('draftPartial');
    else if (mode === 'held') msg = t('draftHeld');
    else if (mode === 'reverted') msg = t('draftReverted');
    else if (mode === 'offer' && info) {
      const when = info.savedAt ? new Date(info.savedAt).toLocaleString(getLang() === 'zh' ? 'zh-CN' : getLang()) : '—';
      msg = t(info.parts === 1 ? 'draftOne' : 'draftFound').replace('{time}', when).replace('{n}', String(info.parts));
      if (info.program) msg += ' ' + t('draftHasProgram');
    }
    if (offered) msg += ' ' + t('draftPaused');
    if (failure === 'read') msg += ' ' + t('draftBlocked');
    if (failure === 'discard') msg += ' ' + t('draftDiscardFailed');
    if (failure === 'write') msg = t('draftWriteFailed');
    if (failure === 'invalid') msg = t('checkBoard');
    el('text').textContent = msg;
  }

  function review() {
    const text = readDraft();
    failure = null;
    if (!readPreference() || text === undefined) {
      mode = 'blocked';
      if (dirty) retryLater();
    } else {
      base = text;
      previous = previousDraftFile(base);
      info = text === null ? null : inspectDraft(text);
      mode = 'active';
      if (text !== null && !info) mode = 'damaged';
      else if (info && (info.parts || info.program)) mode = 'offer';
      if (mode === 'active' && dirty) schedule();
    }
    render();
  }

  function conflict() {
    mode = 'conflict';
    failure = null;
    clearTimeout(timer);
    render();
  }

  function retryLater() {
    clearTimeout(timer);
    timer = setTimeout(retry, retryMs);
    retryMs = Math.min(30_000, retryMs * 2);
  }

  /** Keep dirty on failure. Discard replaces the offered draft with pending edits in one write. */
  function flush(discard = false) {
    if (!discard && (mode !== 'active' || !dirty)) return;
    clearTimeout(timer);
    // A storage event can arrive after this write (especially on pagehide).
    if (include.checked && !preferenceOnlyInTab) {
      const preference = storage.read(PROGRAM_KEY);
      if (preference === undefined) {
        failure = discard ? 'discard' : 'write';
        if (!discard) retryLater();
        return render();
      }
      if (preference === '0') {
        remoteOptOut();
        if (discard || mode !== 'active') return;
      }
    }
    const { parts, program } = editor.current();
    const saveCurrent = useCurrent();
    const image = saveCurrent && include.checked && program ? program : undefined;
    const result = writeDraft(base, saveCurrent ? parts : [], image, !discard);
    if (result.status === 'conflict') return conflict();
    if (result.status === 'saved') {
      base = result.text;
      savedRecovery = editor.current().recovery;
      savedPosition = editor.current().position;
      previous = previousDraftFile(base);
      info = base === null ? null : { parts: parts.length, program: !!image, savedAt: null };
      mode = 'active';
      dirty = false;
      failure = null;
      retryMs = 2000;
    } else if (discard) {
      failure = 'discard';
    } else if (result.status === 'invalid') {
      failure = 'invalid';
    } else {
      failure = 'write';
      retryLater();
    }
    render();
  }

  // Serialise compare-and-write across cooperating tabs. Older browsers and the final synchronous
  // pagehide flush still check the exact revision immediately before touching localStorage.
  function save(discard = false) {
    const expected = base;
    const expectedMode = mode;
    const expectedInclude = include.checked;
    const expectedRevision = editor.current().revision;
    // Queued actions must still refer to the decision the user saw. Edits schedule their own save.
    const stale = () => base !== expected || mode !== expectedMode || include.checked !== expectedInclude ||
      editor.current().revision !== expectedRevision;
    const run = () => {
      if (stale() || (discard && (!hasOffer() || failure === 'read'))) return;
      flush(discard);
    };
    if (navigator.locks) void navigator.locks.request(DRAFT_KEY, run).catch(() => {
      if (stale()) return;
      failure = discard ? 'discard' : 'write';
      if (!discard) retryLater();
      render();
    });
    else run();
  }

  function retry() {
    if (mode === 'blocked') review();
    else save();
  }

  function schedule(history = false) {
    dirty = true;
    clearTimeout(timer);
    // Undo may leave a perfectly valid but unrelated board, or just the wiring before a flash.
    // Pause before a queued save or synchronous pagehide can delete either generation. Edits on
    // that branch stay paused. Only returning through history or an explicit choice resumes them.
    if (history && info && (mode === 'active' || mode === 'held' || mode === 'reverted')) {
      const { recovery, program, position } = editor.current();
      if (recovery !== savedRecovery || (info.program && !program)) {
        mode = 'reverted';
        failure = null;
      } else if (mode === 'reverted' && position === savedPosition) {
        // A new flash, even of identical bytes, can belong to a different
        // branch. Only the exact saved entry can dismiss a history pause.
        mode = info.program && !include.checked ? 'held' : 'active';
        failure = null;
        render();
      }
    }
    if (mode === 'active' || mode === 'blocked') timer = setTimeout(retry, 600);
    if (hasOffer()) render();
  }

  function restore(programOnly: boolean) {
    if (base === null || !canRestore()) return;
    const current = readDraft();
    if (!readPreference() || current === undefined) {
      failure = 'read';
      return render();
    }
    if (current !== base) return conflict();
    failure = null;
    if (programOnly) {
      if (mode !== 'partial') return;
      const image = importWiring(base).program;
      if (!image || !editor.retryProgram(image)) return render();
      // Wiring edits made during the pause still need saving after a successful flash.
    } else {
      const result = editor.restore(base);
      if (result === 'failed') {
        mode = 'damaged';
        return render();
      }
      dirty = false;
      if (result === 'partial') {
        mode = 'partial';
        return render();
      }
    }
    // Reading the original never rewrites it, including a program-only draft. When saving
    // programs is off, keep the original until the user expressly chooses what to keep.
    savedRecovery = editor.current().recovery;
    savedPosition = editor.current().position;
    mode = info?.program && !include.checked ? 'held' : 'active';
    if (dirty && mode === 'active') schedule();
    render();
  }
  el('restore').addEventListener('click', () => restore(false));
  el('retry-program').addEventListener('click', () => restore(true));
  el('discard').addEventListener('click', () => save(true));
  el('download').addEventListener('click', () => {
    if (base !== null) editor.download(mode === 'damaged' ? base : currentDraftFile(base));
  });
  el('previous').addEventListener('click', () => {
    if (!previous || mode === 'blocked' || mode === 'conflict') return;
    if (readDraft() !== base) return conflict();
    editor.download(previous, 'previous.ppboard.json');
  });
  el('review').addEventListener('click', review);
  el('retry').addEventListener('click', retry);
  include.addEventListener('change', () => {
    preferenceOnlyInTab = !storage.set(PROGRAM_KEY, include.checked ? '1' : '0');
    el('preference').hidden = !preferenceOnlyInTab;
    if (mode === 'held' && include.checked) {
      mode = 'active';
      failure = null;
      if (dirty) schedule();
      return render();
    }
    render();
    // Never let a preference change in an idle tab erase a pending offer.
    if (mode === 'active' && (editor.current().program || info?.program)) {
      dirty = true;
      save();
    } else rescheduleEdits();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === PROGRAM_KEY && event.newValue === '0') remoteOptOut(true);
    if ((event.key === DRAFT_KEY || event.key === null) && readDraft() !== base) conflict();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && dirty && mode === 'active') save();
  });
  window.addEventListener('pagehide', () => flush());
  review();
  return { schedule, render };
}
