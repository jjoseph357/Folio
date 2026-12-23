// Keeps an open window, its X included, inside the part of the screen the on-screen keyboard
// leaves free. The browser doesn't: it lays windows out as if the keyboard weren't there, and
// slides the whole page up to show the field being typed in. Only listens; does nothing until
// a keyboard comes up over an open window.

/** Less than this is the browser's own bars, not a keyboard. */
const KEYBOARD_PX = 80;

export function startWindowFit(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const fitted = new Set<HTMLDialogElement>();
  let frame = 0;
  let lastHeight = vv.height;

  const release = (dialog: HTMLDialogElement) => {
    for (const p of ['margin-top', 'margin-bottom', '--window-height']) dialog.style.removeProperty(p);
    fitted.delete(dialog);
  };

  const fit = () => {
    frame = 0;
    const covered = vv.scale < 1.05 && window.innerHeight - vv.height > KEYBOARD_PX;
    const open = covered ? [...document.querySelectorAll<HTMLDialogElement>('dialog.folio-dialog[open]')] : [];
    for (const dialog of [...fitted]) if (!open.includes(dialog)) release(dialog);
    for (const dialog of open) {
      dialog.style.marginTop = `${Math.round(vv.offsetTop) + 8}px`;
      dialog.style.marginBottom = 'auto';
      dialog.style.setProperty('--window-height', `${Math.max(160, Math.round(vv.height) - 16)}px`);
      fitted.add(dialog);
    }
    if (vv.height !== lastHeight) {
      lastHeight = vv.height;
      // The field being typed in stays in view in the shorter window.
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && open.at(-1)?.contains(focused)) focused.scrollIntoView({ block: 'nearest' });
    }
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(fit);
  };

  vv.addEventListener('resize', schedule);
  vv.addEventListener('scroll', schedule);
  // A window opened with the keyboard already up.
  document.addEventListener('focusin', (e) => {
    if (window.innerHeight - vv.height > KEYBOARD_PX && (e.target as Element).closest?.('dialog')) schedule();
  });
}
