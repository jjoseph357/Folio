import { apiUrl, isRemoteEdgeBackend } from './apiBase';

export type CloudProvider = 'google-drive' | 'dropbox';

export interface CloudFile {
  id: string;
  name: string;
  mimeType: string;
  isFolder?: boolean;
  sizeBytes?: number;
  modifiedAt?: string;
  thumbnailUrl?: string;
}

export interface CloudAccount {
  name: string;
  email: string;
}

const TOKEN_PREFIX = 'folio-oauth-token-v2-';
const ACCOUNT_PREFIX = 'folio-oauth-account-v2-';
const REOPEN_CLOUD_KEY = 'folio-reopen-cloud-provider';
const SYNC_FOLDER_NAME = 'Folio Sheet Music';

interface StoredToken {
  token: string;
  expiresAt: number;
}

function getStoredToken(provider: CloudProvider): string | null {
  try {
    const raw = localStorage.getItem(`${TOKEN_PREFIX}${provider}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredToken;
    if (Date.now() > parsed.expiresAt) {
      localStorage.removeItem(`${TOKEN_PREFIX}${provider}`);
      // A sign-in that renews itself keeps its account known.
      if (!getRefresh(provider)) localStorage.removeItem(`${ACCOUNT_PREFIX}${provider}`);
      return null;
    }
    return parsed.token;
  } catch {
    return null;
  }
}

// ── Sign-ins that last (a refresh token) ────────────────────────────────────────
// Dropbox gives a browser app a refresh token without any secret (PKCE). Google gives one
// only in exchange for the app's client secret, so Folio's server does Google's two
// exchanges (worker/src/googleOAuth.ts) and keeps nothing. Either way Folio renews the
// short access token itself and sync keeps working without signing in again. Without the
// server (or before its secret is set up), a Google sign-in lasts an hour.
const REFRESH_PREFIX = 'folio-oauth-refresh-v1-';
const PKCE_KEY = 'folio-oauth-pkce-v1';
const GOOGLE_CONFIG_KEY = 'folio-google-signin-v1';
const GOOGLE_SCOPES =
  'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile';

interface StoredRefresh {
  token: string;
  clientId: string;
}

interface PkceState {
  verifier: string;
  clientId: string;
  redirectUri: string;
  provider?: CloudProvider;
}

interface TokenReply {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
}

/** The service said no to a code or refresh token (used, expired or revoked). */
class TokenRefused extends Error {}

function getRefresh(provider: CloudProvider): StoredRefresh | null {
  try {
    const raw = localStorage.getItem(`${REFRESH_PREFIX}${provider}`);
    return raw ? (JSON.parse(raw) as StoredRefresh) : null;
  } catch {
    return null;
  }
}

function base64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Starts a PKCE sign-in: remembers the secret half, returns the public half. */
async function startPkce(provider: CloudProvider, clientId: string, redirectUri: string): Promise<string> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = base64Url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  );
  localStorage.setItem(
    PKCE_KEY,
    JSON.stringify({ verifier, clientId, redirectUri, provider } satisfies PkceState),
  );
  return challenge;
}

async function dropboxAuthUrl(clientId: string, redirectUri: string): Promise<string> {
  const challenge = await startPkce('dropbox', clientId, redirectUri);
  return `https://www.dropbox.com/oauth2/authorize?client_id=${encodeURIComponent(
    clientId,
  )}&redirect_uri=${encodeURIComponent(
    redirectUri,
  )}&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&token_access_type=offline&state=dropbox`;
}

interface GoogleSignInConfig {
  enabled: boolean;
  clientId: string | null;
  at: number;
}

let googleConfigLoading: Promise<GoogleSignInConfig | null> | null = null;

/** Whether Folio's server can make Google sign-ins last. Remembered for a day. */
function googleSignInConfig(): Promise<GoogleSignInConfig | null> {
  if (!isRemoteEdgeBackend()) return Promise.resolve(null);
  let cached: GoogleSignInConfig | null = null;
  try {
    const raw = localStorage.getItem(GOOGLE_CONFIG_KEY);
    cached = raw ? (JSON.parse(raw) as GoogleSignInConfig) : null;
  } catch {
    // Ignore
  }
  // A "no" is checked again sooner, so setting the server up takes effect quickly.
  const maxAge = cached?.enabled ? 24 * 3600_000 : 10 * 60_000;
  if (cached && Date.now() - cached.at < maxAge) return Promise.resolve(cached);
  googleConfigLoading ??= fetch(apiUrl('/api/oauth/google/config'), {
    signal: AbortSignal.timeout(5000),
  })
    .then(async (res) => {
      if (!res.ok) return cached;
      const data = (await res.json()) as { enabled?: boolean; clientId?: string | null };
      const config = { enabled: data.enabled === true, clientId: data.clientId ?? null, at: Date.now() };
      localStorage.setItem(GOOGLE_CONFIG_KEY, JSON.stringify(config));
      return config;
    })
    .catch(() => cached)
    .finally(() => {
      googleConfigLoading = null;
    });
  return googleConfigLoading;
}

/** True when, as last checked, a Google sign-in made now would last. */
export function googleSignInCanLast(): boolean {
  try {
    const raw = localStorage.getItem(GOOGLE_CONFIG_KEY);
    return raw ? (JSON.parse(raw) as GoogleSignInConfig).enabled === true : false;
  } catch {
    return false;
  }
}

/** Checks ahead of time, so tapping "Connect Google Drive" doesn't wait for it. */
export function prepareCloudSignIn(provider: CloudProvider): void {
  if (provider === 'google-drive') void googleSignInConfig();
}

async function googleAuthUrl(clientId: string, redirectUri: string): Promise<string> {
  const common = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(
    clientId,
  )}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(
    GOOGLE_SCOPES,
  )}&state=google-drive`;
  const config = await googleSignInConfig();
  if (config?.enabled && config.clientId === clientId) {
    const challenge = await startPkce('google-drive', clientId, redirectUri);
    // consent: Google sends a refresh token only when the consent screen is shown.
    return `${common}&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&access_type=offline&prompt=${encodeURIComponent(
      'select_account consent',
    )}`;
  }
  return `${common}&response_type=token&prompt=select_account`;
}

async function dropboxTokenRequest(body: Record<string, string>): Promise<TokenReply> {
  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  if (res.status === 400 || res.status === 401) {
    throw new TokenRefused('Dropbox sign-in did not complete. Please try again.');
  }
  if (!res.ok) throw new Error('Dropbox sign-in did not complete. Please try again.');
  return res.json();
}

/** Google's exchanges, through Folio's server (it adds the client secret). */
async function googleTokenRequest(
  path: '/api/oauth/google/token' | '/api/oauth/google/refresh',
  body: Record<string, string>,
): Promise<TokenReply> {
  const res = await fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 400) {
    throw new TokenRefused('Google sign-in did not complete. Please try again.');
  }
  if (!res.ok) throw new Error('Google sign-in did not complete. Please try again.');
  return res.json();
}

/** Trades the code from the sign-in page for tokens. */
async function exchangeCode(provider: CloudProvider, code: string): Promise<string> {
  const raw = localStorage.getItem(PKCE_KEY);
  const pkce = raw ? (JSON.parse(raw) as PkceState) : null;
  if (!pkce || (pkce.provider ?? 'dropbox') !== provider) {
    throw new Error('Sign-in expired. Please try again.');
  }
  const data =
    provider === 'dropbox'
      ? await dropboxTokenRequest({
          code,
          grant_type: 'authorization_code',
          code_verifier: pkce.verifier,
          client_id: pkce.clientId,
          redirect_uri: pkce.redirectUri,
        })
      : await googleTokenRequest('/api/oauth/google/token', {
          code,
          code_verifier: pkce.verifier,
          redirect_uri: pkce.redirectUri,
        });
  localStorage.removeItem(PKCE_KEY);
  storeToken(provider, data.access_token, tokenLifetime(provider, data));
  if (data.refresh_token) {
    localStorage.setItem(
      `${REFRESH_PREFIX}${provider}`,
      JSON.stringify({ token: data.refresh_token, clientId: pkce.clientId } satisfies StoredRefresh),
    );
  }
  return data.access_token;
}

/** Seconds to keep a token: a little under its life, so it is renewed before it is refused. */
function tokenLifetime(provider: CloudProvider, data: TokenReply): number {
  const life = data.expires_in ?? (provider === 'dropbox' ? 14_400 : 3_600);
  return Math.max(60, life - 120);
}

const pendingExchanges = new Map<CloudProvider, Promise<string>>();
const refreshing = new Map<CloudProvider, Promise<string | null>>();

/**
 * A usable access token: the saved one, or a renewed one when the sign-in lasts. Null when
 * signed out (or when a sign-in that doesn't last has run out).
 */
export async function getFreshToken(provider: CloudProvider): Promise<string | null> {
  const pending = pendingExchanges.get(provider);
  if (pending) {
    try {
      await pending;
    } catch {
      // Falls through to whatever is saved.
    }
  }
  const token = getStoredToken(provider);
  if (token) return token;
  const refresh = getRefresh(provider);
  if (!refresh) return null;
  let renewal = refreshing.get(provider);
  if (!renewal) {
    renewal = (async () => {
      try {
        const data =
          provider === 'dropbox'
            ? await dropboxTokenRequest({
                grant_type: 'refresh_token',
                refresh_token: refresh.token,
                client_id: refresh.clientId,
              })
            : await googleTokenRequest('/api/oauth/google/refresh', {
                refresh_token: refresh.token,
              });
        storeToken(provider, data.access_token, tokenLifetime(provider, data));
        return data.access_token;
      } catch (err) {
        // Revoked: signed out. Offline or the server busy: kept for next time.
        if (err instanceof TokenRefused) localStorage.removeItem(`${REFRESH_PREFIX}${provider}`);
        return null;
      } finally {
        refreshing.delete(provider);
      }
    })();
    refreshing.set(provider, renewal);
  }
  return renewal;
}

/** Throws away a token the service refused, so the next call renews it. */
export function dropStaleToken(provider: CloudProvider): void {
  try {
    localStorage.removeItem(`${TOKEN_PREFIX}${provider}`);
  } catch {
    // Ignore
  }
}

/** True when this provider's sign-in renews itself, false when it runs out. */
export function hasLastingSignIn(provider: CloudProvider): boolean {
  return Boolean(getRefresh(provider));
}

function storeToken(provider: CloudProvider, token: string, expiresInSec = 3500): void {
  try {
    localStorage.setItem(
      `${TOKEN_PREFIX}${provider}`,
      JSON.stringify({ token, expiresAt: Date.now() + expiresInSec * 1000 }),
    );
  } catch {
    // Ignore storage errors
  }
}

export function getStoredAccount(provider: CloudProvider): CloudAccount | null {
  if (!isCloudConnected(provider)) return null;
  try {
    const raw = localStorage.getItem(`${ACCOUNT_PREFIX}${provider}`);
    return raw ? (JSON.parse(raw) as CloudAccount) : null;
  } catch {
    return null;
  }
}

export function isCloudConnected(provider: CloudProvider): boolean {
  return (
    Boolean(getStoredToken(provider)) ||
    Boolean(getRefresh(provider)) ||
    pendingExchanges.has(provider)
  );
}

export function disconnectCloud(provider: CloudProvider): void {
  try {
    localStorage.removeItem(`${TOKEN_PREFIX}${provider}`);
    localStorage.removeItem(`${ACCOUNT_PREFIX}${provider}`);
    localStorage.removeItem(`${REFRESH_PREFIX}${provider}`);
  } catch {
    // Ignore
  }
}

export function getOAuthRedirectUri(): string {
  const path = window.location.pathname.endsWith('/')
    ? window.location.pathname
    : `${window.location.pathname}/`;
  return `${window.location.origin}${path}`;
}

/**
 * Resolves the active OAuth Client ID / App Key:
 * prefers build-time env vars (VITE_GOOGLE_CLIENT_ID / VITE_DROPBOX_APP_KEY) so end users
 * never need to enter keys, with optional self-host override from settings.
 */
export function getEffectiveClientId(
  provider: CloudProvider,
  settingsOverride = '',
): string {
  const envVal =
    provider === 'google-drive'
      ? (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)
      : (import.meta.env.VITE_DROPBOX_APP_KEY as string | undefined);
  return (settingsOverride || envVal || '').trim();
}

export function hasEnvClientId(provider: CloudProvider): boolean {
  const envVal =
    provider === 'google-drive'
      ? (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)
      : (import.meta.env.VITE_DROPBOX_APP_KEY as string | undefined);
  return Boolean(envVal && envVal.trim());
}

/**
 * Checks if the current window returned from an OAuth popup or same-tab redirect.
 * Returns the provider that just finished signing in, if any.
 */
export function handleOAuthCallbackIfPresent(): CloudProvider | null {
  const hashParams = window.location.hash
    ? new URLSearchParams(window.location.hash.slice(1))
    : null;
  const searchParams = window.location.search
    ? new URLSearchParams(window.location.search.slice(1))
    : null;

  // Handle OAuth error redirects cleanly (e.g. access_denied) so popup never leaves opener spinning
  const oauthError = hashParams?.get('error') || searchParams?.get('error');
  const errorState = hashParams?.get('state') || searchParams?.get('state');
  if (oauthError && (errorState === 'google-drive' || errorState === 'dropbox')) {
    const desc =
      hashParams?.get('error_description') ||
      searchParams?.get('error_description') ||
      oauthError;
    if (window.opener && window.opener !== window) {
      try {
        window.opener.postMessage(
          { type: 'folio-oauth-error', provider: errorState, error: desc },
          window.location.origin,
        );
        window.close();
      } catch {
        // Ignore cross-window errors
      }
    }
    window.history.replaceState(null, '', window.location.pathname);
    return null;
  }

  // A lasting sign-in (PKCE) comes back with ?code=… instead of a token.
  const code = searchParams?.get('code');
  const codeState = searchParams?.get('state');
  if (code && (codeState === 'dropbox' || codeState === 'google-drive')) {
    const provider: CloudProvider = codeState;
    window.history.replaceState(null, '', window.location.pathname);
    if (window.opener && window.opener !== window) {
      try {
        window.opener.postMessage(
          { type: 'folio-oauth-code', provider, code },
          window.location.origin,
        );
        window.close();
        return provider;
      } catch {
        // Fall through to same-window handling
      }
    }
    const exchange = exchangeCode(provider, code);
    pendingExchanges.set(provider, exchange);
    exchange
      .catch(() => undefined)
      .finally(() => {
        pendingExchanges.delete(provider);
        window.dispatchEvent(new Event('folio-cloud-signin'));
      });
    try {
      sessionStorage.setItem(REOPEN_CLOUD_KEY, provider);
    } catch {
      // Ignore
    }
    return provider;
  }

  const hash = window.location.hash;
  if (!hash || !hash.includes('access_token=')) return null;
  const params = new URLSearchParams(hash.slice(1));
  const token = params.get('access_token');
  const state = params.get('state');
  const expiresIn = Number(params.get('expires_in') || '3500');
  if (token && (state === 'google-drive' || state === 'dropbox')) {
    if (window.opener && window.opener !== window) {
      try {
        window.opener.postMessage(
          { type: 'folio-oauth', provider: state, token, expiresIn },
          window.location.origin,
        );
        window.close();
        return state;
      } catch {
        // Fall through to same-window handling
      }
    }
    storeToken(state, token, expiresIn);
    try {
      sessionStorage.setItem(REOPEN_CLOUD_KEY, state);
    } catch {
      // Ignore
    }
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    return state;
  }
  return null;
}

export function consumePendingReopenProvider(): CloudProvider | null {
  try {
    const val = sessionStorage.getItem(REOPEN_CLOUD_KEY);
    if (val === 'google-drive' || val === 'dropbox') {
      sessionStorage.removeItem(REOPEN_CLOUD_KEY);
      return val;
    }
  } catch {
    // Ignore
  }
  return null;
}

export function connectCloudProvider(
  provider: CloudProvider,
  clientId: string,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<string> {
  const trimmed = clientId.trim();
  if (!trimmed) {
    return Promise.reject(new Error('MISSING_CLIENT_ID'));
  }

  const redirectUri = getOAuthRedirectUri();
  // The address may need a server check and a hash worked out first (async), and a popup
  // must open during the tap: so the popup opens blank and is sent there once it's ready.
  const authUrlReady: Promise<string> =
    provider === 'google-drive'
      ? googleAuthUrl(trimmed, redirectUri)
      : dropboxAuthUrl(trimmed, redirectUri);

  // On standalone iOS/iPadOS PWA or touch-only browsers, same-tab redirect is far more reliable than popups
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;

  if (isStandalone) {
    try {
      sessionStorage.setItem(REOPEN_CLOUD_KEY, provider);
    } catch {
      // Ignore
    }
    void authUrlReady.then((url) => window.location.assign(url));
    return new Promise((_, reject) => {
      // Safety fallback if navigation is blocked by browser
      window.setTimeout(
        () => reject(new Error('Could not open sign-in page. Please try again.')),
        10000,
      );
    });
  }

  return new Promise((resolve, reject) => {
    const popup = window.open('', `folio-oauth-${provider}`, 'width=520,height=660');
    if (popup) {
      authUrlReady.then(
        (url) => {
          try {
            popup.location.href = url;
          } catch {
            // Closed already: the poll below reports it.
          }
        },
        () => undefined,
      );
    }
    if (!popup) {
      // Popup blocked -> smoothly fall back to same-tab OAuth sign-in
      try {
        sessionStorage.setItem(REOPEN_CLOUD_KEY, provider);
      } catch {
        // Ignore
      }
      void authUrlReady.then((url) => window.location.assign(url));
      window.setTimeout(
        () => reject(new Error('Sign-in popup was blocked. Please allow popups or try again.')),
        10000,
      );
      return;
    }

    let settled = false;
    const timeoutMs = options?.timeoutMs ?? 90_000;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      window.clearInterval(poll);
      window.clearTimeout(timeoutTimer);
      options?.signal?.removeEventListener('abort', onAbort);
      fn();
    };

    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (ev.data?.type === 'folio-oauth-code' && ev.data?.provider === provider) {
        const code = String(ev.data.code ?? '');
        settled = true;
        window.removeEventListener('message', onMessage);
        window.clearInterval(poll);
        window.clearTimeout(timeoutTimer);
        options?.signal?.removeEventListener('abort', onAbort);
        exchangeCode(provider, code).then(resolve, reject);
        return;
      }
      if (ev.data?.type === 'folio-oauth' && ev.data?.provider === provider) {
        finish(() => {
          storeToken(provider, ev.data.token, ev.data.expiresIn);
          resolve(ev.data.token);
        });
      } else if (ev.data?.type === 'folio-oauth-error' && ev.data?.provider === provider) {
        finish(() => {
          reject(new Error(`Sign-in did not complete: ${ev.data.error || 'access denied'}`));
        });
      }
    };

    const onAbort = () => {
      finish(() => {
        try {
          if (!popup.closed) popup.close();
        } catch {
          // Ignore cross-origin close restrictions
        }
        reject(new Error('CANCELLED'));
      });
    };

    const poll = window.setInterval(() => {
      try {
        if (popup.closed) {
          finish(() => {
            reject(new Error('Sign-in window was closed before completing authorization.'));
          });
        }
      } catch {
        // COOP can occasionally throw on popup access; timeout & Cancel button still protect the user
      }
    }, 400);

    const timeoutTimer = window.setTimeout(() => {
      finish(() => {
        try {
          if (!popup.closed) popup.close();
        } catch {
          // Ignore
        }
        reject(new Error('Sign-in timed out. Please try again.'));
      });
    }, timeoutMs);

    if (options?.signal?.aborted) {
      onAbort();
      return;
    }
    options?.signal?.addEventListener('abort', onAbort, { once: true });
    window.addEventListener('message', onMessage);
  });
}

export async function fetchCloudAccount(provider: CloudProvider): Promise<CloudAccount | null> {
  const token = await getFreshToken(provider);
  if (!token) return null;

  try {
    if (provider === 'google-drive') {
      const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return getStoredAccount(provider);
      const data = (await res.json()) as { name?: string; email?: string };
      const account: CloudAccount = {
        name: data.name || data.email || 'Google Account',
        email: data.email || '',
      };
      localStorage.setItem(`${ACCOUNT_PREFIX}${provider}`, JSON.stringify(account));
      return account;
    }

    const res = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return getStoredAccount(provider);
    const data = (await res.json()) as {
      name?: { display_name?: string };
      email?: string;
    };
    const account: CloudAccount = {
      name: data.name?.display_name || data.email || 'Dropbox Account',
      email: data.email || '',
    };
    localStorage.setItem(`${ACCOUNT_PREFIX}${provider}`, JSON.stringify(account));
    return account;
  } catch {
    return getStoredAccount(provider);
  }
}

/** A token the service refused while a refresh token can still renew it. */
class StaleToken extends Error {}

function signInRefused(provider: CloudProvider, message: string): never {
  if (getRefresh(provider)) {
    dropStaleToken(provider);
    throw new StaleToken(message);
  }
  disconnectCloud(provider);
  throw new Error(message);
}

export async function listCloudScores(
  provider: CloudProvider,
  query = '',
  folderId?: string,
): Promise<CloudFile[]> {
  try {
    return await listCloudScoresOnce(provider, query, folderId);
  } catch (err) {
    if (!(err instanceof StaleToken)) throw err;
  }
  // Renewed: one more try, and a second refusal means signed out.
  try {
    return await listCloudScoresOnce(provider, query, folderId);
  } catch (err) {
    if (err instanceof StaleToken) {
      disconnectCloud(provider);
      throw new Error(err.message);
    }
    throw err;
  }
}

async function listCloudScoresOnce(
  provider: CloudProvider,
  query: string,
  folderId?: string,
): Promise<CloudFile[]> {
  const token = await getFreshToken(provider);
  if (!token) throw new Error('Not signed in');

  const trimmedQuery = query.trim();

  if (provider === 'google-drive') {
    const qParts = [
      'trashed = false',
      "(mimeType = 'application/vnd.google-apps.folder' or mimeType = 'application/pdf' or mimeType contains 'image/')",
    ];
    if (trimmedQuery) {
      qParts.push(`name contains '${trimmedQuery.replace(/'/g, "\\'")}'`);
    } else {
      const parentId = (folderId || 'root').replace(/'/g, "\\'");
      qParts.push(`'${parentId}' in parents`);
    }
    const orderBy = trimmedQuery ? 'folder,modifiedTime desc' : 'folder,name';
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      qParts.join(' and '),
    )}&fields=files(id,name,mimeType,size,modifiedTime,thumbnailLink)&pageSize=100&orderBy=${encodeURIComponent(
      orderBy,
    )}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) {
      signInRefused(provider, 'Google Drive session expired — please sign in again.');
    }
    if (!res.ok) throw new Error('Google Drive file listing failed');
    const data = await res.json();
    return ((data.files ?? []) as Array<Record<string, string>>).map((f) => {
      const isFolder = f.mimeType === 'application/vnd.google-apps.folder';
      return {
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        isFolder,
        sizeBytes: f.size ? Number(f.size) : undefined,
        modifiedAt: f.modifiedTime,
        thumbnailUrl:
          !isFolder && f.thumbnailLink
            ? f.thumbnailLink.replace(/=s\d+$/, '=s400')
            : undefined,
      };
    });
  }

  // Dropbox API v2
  if (trimmedQuery) {
    const res = await fetch('https://api.dropboxapi.com/2/files/search_v2', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: trimmedQuery,
        options: { file_extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp'], max_results: 50 },
      }),
    });
    if (res.status === 401) {
      signInRefused(provider, 'Dropbox session expired — please sign in again.');
    }
    if (!res.ok) throw new Error('Dropbox search failed');
    const data = await res.json();
    return ((data.matches ?? []) as Array<{ metadata?: { metadata?: Record<string, unknown> } }>)
      .map((m) => m.metadata?.metadata)
      .filter(
        (m): m is Record<string, unknown> =>
          Boolean(m && (m['.tag'] === 'file' || m['.tag'] === 'folder')),
      )
      .map((f) => {
        const isFolder = f['.tag'] === 'folder';
        return {
          id: String(f.path_lower || f.id),
          name: String(f.name),
          mimeType: isFolder
            ? 'folder'
            : String(f.name).toLowerCase().endsWith('.pdf')
              ? 'application/pdf'
              : 'image/*',
          isFolder,
          sizeBytes: typeof f.size === 'number' ? f.size : undefined,
          modifiedAt: typeof f.server_modified === 'string' ? f.server_modified : undefined,
        };
      });
  }

  const res = await fetch('https://api.dropboxapi.com/2/files/list_folder', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ path: folderId || '', recursive: false, limit: 200 }),
  });
  if (res.status === 401) {
    signInRefused(provider, 'Dropbox session expired — please sign in again.');
  }
  if (!res.ok) throw new Error('Dropbox listing failed');
  const data = await res.json();
  return ((data.entries ?? []) as Array<Record<string, unknown>>)
    .filter(
      (e) =>
        e['.tag'] === 'folder' ||
        (e['.tag'] === 'file' && /\.(pdf|png|jpe?g|webp)$/i.test(String(e.name ?? ''))),
    )
    .map((f) => {
      const isFolder = f['.tag'] === 'folder';
      return {
        id: String(f.path_lower || f.id),
        name: String(f.name),
        mimeType: isFolder
          ? 'folder'
          : String(f.name).toLowerCase().endsWith('.pdf')
            ? 'application/pdf'
            : 'image/*',
        isFolder,
        sizeBytes: typeof f.size === 'number' ? f.size : undefined,
        modifiedAt: typeof f.server_modified === 'string' ? f.server_modified : undefined,
      };
    })
    .sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
}

export async function fetchDropboxThumbnails(
  filePaths: string[],
): Promise<Record<string, string>> {
  const token = filePaths.length > 0 ? await getFreshToken('dropbox') : null;
  if (!token || filePaths.length === 0) return {};

  const out: Record<string, string> = {};
  // Dropbox get_thumbnail_batch accepts up to 25 entries per call
  const batches = [filePaths.slice(0, 25), filePaths.slice(25, 50)].filter((b) => b.length > 0);

  for (const batch of batches) {
    try {
      const res = await fetch('https://content.dropboxapi.com/2/files/get_thumbnail_batch', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          entries: batch.map((path) => ({
            path,
            format: 'jpeg',
            size: 'w256h256',
            mode: 'fitone_bestfit',
          })),
        }),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as {
        entries?: Array<{
          '.tag'?: string;
          metadata?: { path_lower?: string };
          thumbnail?: string;
        }>;
      };
      for (const entry of data.entries ?? []) {
        if (entry['.tag'] === 'success' && entry.metadata?.path_lower && entry.thumbnail) {
          out[entry.metadata.path_lower] = `data:image/jpeg;base64,${entry.thumbnail}`;
        }
      }
    } catch {
      // Ignore individual batch failures
    }
  }
  return out;
}

export async function downloadCloudFile(
  provider: CloudProvider,
  fileId: string,
): Promise<Uint8Array> {
  const token = await getFreshToken(provider);
  if (!token) throw new Error('Not signed in');

  if (provider === 'google-drive') {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) throw new Error('Google Drive download failed');
    return new Uint8Array(await res.arrayBuffer());
  }

  const res = await fetch('https://content.dropboxapi.com/2/files/download', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Dropbox-API-Arg': JSON.stringify({ path: fileId }),
    },
  });
  if (!res.ok) throw new Error('Dropbox download failed');
  return new Uint8Array(await res.arrayBuffer());
}

async function ensureGoogleDriveFolder(token: string): Promise<string | null> {
  const q = `mimeType = 'application/vnd.google-apps.folder' and name = '${SYNC_FOLDER_NAME}' and trashed = false`;
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (searchRes.ok) {
    const data = (await searchRes.json()) as { files?: Array<{ id: string }> };
    if (data.files && data.files.length > 0) return data.files[0].id;
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: SYNC_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!createRes.ok) return null;
  const created = (await createRes.json()) as { id?: string };
  return created.id ?? null;
}

export async function uploadCloudPdf(
  provider: CloudProvider,
  filename: string,
  pdfBytes: Uint8Array,
): Promise<void> {
  const token = await getFreshToken(provider);
  if (!token) throw new Error('Not signed in');

  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const pdfBlob = new Blob([copy.buffer], { type: 'application/pdf' });

  if (provider === 'google-drive') {
    const folderId = await ensureGoogleDriveFolder(token);

    // Update existing file in place inside "Folio Sheet Music" to avoid duplicates on re-sync
    let existingId: string | null = null;
    if (folderId) {
      const escaped = filename.replace(/'/g, "\\'");
      const checkRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
          `'${folderId}' in parents and name = '${escaped}' and trashed = false`,
        )}&fields=files(id)&pageSize=1`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (checkRes.ok) {
        const data = (await checkRes.json()) as { files?: Array<{ id: string }> };
        existingId = data.files?.[0]?.id ?? null;
      }
    }

    if (existingId) {
      const patchRes = await fetch(
        `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingId)}?uploadType=media`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/pdf',
          },
          body: pdfBlob,
        },
      );
      if (!patchRes.ok) throw new Error('Google Drive update failed');
      return;
    }

    const meta: Record<string, unknown> = {
      name: filename,
      mimeType: 'application/pdf',
    };
    if (folderId) meta.parents = [folderId];

    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
    form.append('file', pdfBlob);
    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      },
    );
    if (!res.ok) throw new Error('Google Drive upload failed');
    return;
  }

  // Dropbox: upload cleanly into /Folio Sheet Music/<filename> (overwrites cleanly on re-sync)
  const cleanName = filename.replace(/[\\/]/g, '_');
  const res = await fetch('https://content.dropboxapi.com/2/files/upload', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/octet-stream',
      'Dropbox-API-Arg': JSON.stringify({
        path: `/${SYNC_FOLDER_NAME}/${cleanName}`,
        mode: 'overwrite',
        autorename: false,
      }),
    },
    body: pdfBlob,
  });
  if (!res.ok) throw new Error('Dropbox upload failed');
}
