export type CloudProvider = 'google-drive' | 'dropbox';

export interface CloudFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes?: number;
  modifiedAt?: string;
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
      localStorage.removeItem(`${ACCOUNT_PREFIX}${provider}`);
      return null;
    }
    return parsed.token;
  } catch {
    return null;
  }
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
  if (!getStoredToken(provider)) return null;
  try {
    const raw = localStorage.getItem(`${ACCOUNT_PREFIX}${provider}`);
    return raw ? (JSON.parse(raw) as CloudAccount) : null;
  } catch {
    return null;
  }
}

export function isCloudConnected(provider: CloudProvider): boolean {
  return Boolean(getStoredToken(provider));
}

export function disconnectCloud(provider: CloudProvider): void {
  try {
    localStorage.removeItem(`${TOKEN_PREFIX}${provider}`);
    localStorage.removeItem(`${ACCOUNT_PREFIX}${provider}`);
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
): Promise<string> {
  const trimmed = clientId.trim();
  if (!trimmed) {
    return Promise.reject(new Error('MISSING_CLIENT_ID'));
  }

  const redirectUri = getOAuthRedirectUri();
  const authUrl =
    provider === 'google-drive'
      ? `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(
          trimmed,
        )}&redirect_uri=${encodeURIComponent(
          redirectUri,
        )}&response_type=token&prompt=select_account&scope=${encodeURIComponent(
          'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile',
        )}&state=google-drive`
      : `https://www.dropbox.com/oauth2/authorize?client_id=${encodeURIComponent(
          trimmed,
        )}&redirect_uri=${encodeURIComponent(
          redirectUri,
        )}&response_type=token&state=dropbox`;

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
    window.location.assign(authUrl);
    return new Promise(() => {
      // Page is redirecting
    });
  }

  return new Promise((resolve, reject) => {
    const popup = window.open(authUrl, `folio-oauth-${provider}`, 'width=520,height=660');
    if (!popup) {
      // Popup blocked -> smoothly fall back to same-tab OAuth sign-in
      try {
        sessionStorage.setItem(REOPEN_CLOUD_KEY, provider);
      } catch {
        // Ignore
      }
      window.location.assign(authUrl);
      return;
    }

    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (ev.data?.type === 'folio-oauth' && ev.data?.provider === provider) {
        cleanup();
        storeToken(provider, ev.data.token, ev.data.expiresIn);
        resolve(ev.data.token);
      }
    };

    const poll = window.setInterval(() => {
      if (popup.closed) {
        cleanup();
        reject(new Error('Sign-in window was closed before completing authorization.'));
      }
    }, 400);

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(poll);
    };

    window.addEventListener('message', onMessage);
  });
}

export async function fetchCloudAccount(provider: CloudProvider): Promise<CloudAccount | null> {
  const token = getStoredToken(provider);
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

export async function listCloudScores(
  provider: CloudProvider,
  query = '',
): Promise<CloudFile[]> {
  const token = getStoredToken(provider);
  if (!token) throw new Error('Not signed in');

  if (provider === 'google-drive') {
    const qParts = [
      'trashed = false',
      "(mimeType = 'application/pdf' or mimeType contains 'image/')",
    ];
    if (query.trim()) {
      qParts.push(`name contains '${query.trim().replace(/'/g, "\\'")}'`);
    }
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      qParts.join(' and '),
    )}&fields=files(id,name,mimeType,size,modifiedTime)&pageSize=50&orderBy=modifiedTime desc`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) {
      disconnectCloud(provider);
      throw new Error('Google Drive session expired — please sign in again.');
    }
    if (!res.ok) throw new Error('Google Drive file listing failed');
    const data = await res.json();
    return ((data.files ?? []) as Array<Record<string, string>>).map((f) => ({
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      sizeBytes: f.size ? Number(f.size) : undefined,
      modifiedAt: f.modifiedTime,
    }));
  }

  // Dropbox API v2
  if (query.trim()) {
    const res = await fetch('https://api.dropboxapi.com/2/files/search_v2', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: query.trim(),
        options: { file_extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp'], max_results: 50 },
      }),
    });
    if (res.status === 401) {
      disconnectCloud(provider);
      throw new Error('Dropbox session expired — please sign in again.');
    }
    if (!res.ok) throw new Error('Dropbox search failed');
    const data = await res.json();
    return ((data.matches ?? []) as Array<{ metadata?: { metadata?: Record<string, unknown> } }>)
      .map((m) => m.metadata?.metadata)
      .filter((m): m is Record<string, unknown> => Boolean(m && m['.tag'] === 'file'))
      .map((f) => ({
        id: String(f.path_lower || f.id),
        name: String(f.name),
        mimeType: String(f.name).toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/*',
        sizeBytes: typeof f.size === 'number' ? f.size : undefined,
        modifiedAt: typeof f.server_modified === 'string' ? f.server_modified : undefined,
      }));
  }

  const res = await fetch('https://api.dropboxapi.com/2/files/list_folder', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ path: '', recursive: true, limit: 100 }),
  });
  if (res.status === 401) {
    disconnectCloud(provider);
    throw new Error('Dropbox session expired — please sign in again.');
  }
  if (!res.ok) throw new Error('Dropbox listing failed');
  const data = await res.json();
  return ((data.entries ?? []) as Array<Record<string, unknown>>)
    .filter(
      (e) =>
        e['.tag'] === 'file' &&
        /\.(pdf|png|jpe?g|webp)$/i.test(String(e.name ?? '')),
    )
    .map((f) => ({
      id: String(f.path_lower || f.id),
      name: String(f.name),
      mimeType: String(f.name).toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/*',
      sizeBytes: typeof f.size === 'number' ? f.size : undefined,
      modifiedAt: typeof f.server_modified === 'string' ? f.server_modified : undefined,
    }));
}

export async function downloadCloudFile(
  provider: CloudProvider,
  fileId: string,
): Promise<Uint8Array> {
  const token = getStoredToken(provider);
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
  const token = getStoredToken(provider);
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
