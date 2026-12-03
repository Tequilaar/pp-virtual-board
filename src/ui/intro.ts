/** Welcome dialog: shown on start unless hidden, three languages, reopened with the "?" button. */
import { getLang } from './i18n';
import { storage } from './storage';

const INTRO_KEY = 'pp-board.intro-hidden';

export function setupIntro() {
  const intro = document.getElementById('intro') as HTMLDialogElement;
  const hide = document.getElementById('intro-hide') as HTMLInputElement;
  const langButtons = intro.querySelectorAll<HTMLButtonElement>('[data-lang]');
  const markLang = () => {
    for (const b of langButtons) b.setAttribute('aria-pressed', String(b.dataset.lang === getLang()));
  };
  for (const b of langButtons) {
    b.addEventListener('click', () => {
      // The header's language menu owns the switch; the dialog only drives it.
      const sel = document.getElementById('lang') as HTMLSelectElement;
      sel.value = b.dataset.lang!;
      sel.dispatchEvent(new Event('change'));
      markLang();
    });
  }
  const open = () => {
    hide.checked = storage.get(INTRO_KEY) === '1';
    markLang();
    if (!intro.open) intro.showModal();
  };
  // Saved at once (not on close), so a reload right after ticking keeps the choice.
  hide.addEventListener('change', () => (hide.checked ? storage.set(INTRO_KEY, '1') : storage.remove(INTRO_KEY)));
  document.getElementById('help')!.addEventListener('click', open);
  if (storage.get(INTRO_KEY) !== '1') open();
}

/** True while the welcome dialog covers the page (keyboard shortcuts are off then). */
export const introOpen = () => (document.getElementById('intro') as HTMLDialogElement).open;
