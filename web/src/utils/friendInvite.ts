// Friend codes in links, QR codes and typed text.

const INVITE_PARAM = 'addFriend';

/** A link that opens Folio ready to add this friend code. */
export function inviteLink(friendCode: string): string {
  const url = new URL(import.meta.env.BASE_URL || '/', window.location.origin);
  url.searchParams.set(INVITE_PARAM, friendCode);
  return url.toString();
}

/**
 * The friend code in whatever was typed, pasted or scanned: an invite link, "FOLIO-7K4M-Q2HD",
 * "folio 7k4m q2hd", "folio7k4mq2hd" or just "7K4MQ2HD" (or an old four-character code, which
 * the server explains). Null when there's nothing that could be one.
 */
export function parseFriendCode(text: string): string | null {
  let raw = text.trim();
  if (!raw) return null;
  const fromLink = raw.match(new RegExp(`[?&]${INVITE_PARAM}=([^&#\\s]+)`, 'i'));
  if (fromLink) {
    try {
      raw = decodeURIComponent(fromLink[1]);
    } catch {
      raw = fromLink[1];
    }
  } else if (/^[a-z]+:\/\//i.test(raw)) {
    return null; // some other link
  }
  const compact = raw.toUpperCase().replace(/[\s_.\-\u2010-\u2015]+/g, '');
  const body = compact.startsWith('FOLIO') ? compact.slice(5) : compact;
  if (/^[0-9A-Z]{8}$/.test(body)) return `FOLIO-${body.slice(0, 4)}-${body.slice(4)}`;
  if (/^[0-9A-Z]{4}$/.test(body)) return `FOLIO-${body}`;
  // Anything else code-like is left for the server to look up.
  return /^[0-9A-Z]{4,24}$/.test(compact) ? compact : null;
}

/**
 * The friend code Folio was opened with (from an invite link), taken off the address so a
 * reload doesn't ask again.
 */
export function takeInviteFromUrl(): string | null {
  try {
    const url = new URL(window.location.href);
    const value = url.searchParams.get(INVITE_PARAM);
    if (value === null) return null;
    url.searchParams.delete(INVITE_PARAM);
    window.history.replaceState(window.history.state, '', url.toString());
    return parseFriendCode(value);
  } catch {
    return null;
  }
}

/**
 * iPhone and iPad Safari, as opposed to Folio added to the Home Screen: the two keep separate
 * libraries and separate friends.
 */
export function isIosSafariTab(): boolean {
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches;
  return ios && !standalone;
}

export const canUseCamera = (): boolean =>
  typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
