/**
 * Whether this device's share sheet will take a file of this kind. Browsers differ: Safari
 * takes any file, while Chrome and Edge on Windows only take common types (PDFs, pictures…),
 * not .folio or .foliolib, so there a "Share" button would just download.
 */
export function canShareFileType(filename: string, mime: string): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
  if (typeof navigator.canShare !== 'function') return false;
  try {
    return navigator.canShare({ files: [new File([new Uint8Array(1)], filename, { type: mime })] });
  } catch {
    return false;
  }
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function safeFileName(title: string): string {
  return title.replace(/[^a-zA-Z0-9 _-]/g, '').trim().replace(/\s+/g, '_') || 'score';
}

/** "AirDrop / Share" on Apple devices (iPadOS reports itself as a Mac), "Share" elsewhere. */
export function shareLabel(): string {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent)
    ? 'AirDrop / Share'
    : 'Share';
}
