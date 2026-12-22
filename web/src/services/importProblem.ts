/** Why a file couldn't be added, in words that say what to do about it. */
export function importProblem(err: unknown): string {
  const { name = '', message = '' } = (err ?? {}) as { name?: string; message?: string };
  if (/zero bytes|is empty/i.test(message)) return 'This file is empty. Download or save it again.';
  if (name === 'PasswordException') {
    return 'This PDF is locked with a password. Save a copy without the password, then add that.';
  }
  if (name === 'InvalidPDFException' || /invalid pdf|missing pdf/i.test(message)) {
    return "This file is damaged or isn't really a PDF. Download or save it again.";
  }
  if (name === 'QuotaExceededError') return 'There is no room left on this device.';
  return message || "This file couldn't be added.";
}
