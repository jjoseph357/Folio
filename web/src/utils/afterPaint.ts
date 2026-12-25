/** Resolves once what was just changed is on the screen, so slow work can start after it. */
export function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    // Pages out of sight are not painted: don't wait for that.
    if (document.hidden) resolve();
    else requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}
