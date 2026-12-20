// Google sign-in that lasts. Google gives a refresh token to a web app only in exchange for
// its client secret, which can't live in the browser. These endpoints hold the secret and
// do the two exchanges for the app; they keep nothing (no tokens are stored or logged).
//
//   GET  /api/oauth/google/config   {enabled, clientId}: whether the secret is set up
//   POST /api/oauth/google/token    {code, code_verifier, redirect_uri} → tokens
//   POST /api/oauth/google/refresh  {refresh_token} → a new access token
//
// Set the secret with `npx wrangler secret put GOOGLE_CLIENT_SECRET` (in worker/).
// Plain fetch/Request/Response only, so the web app's unit tests can run this file too.

export interface GoogleOAuthEnv {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Comma-separated sign-in return addresses the app uses (localhost is always allowed). */
  GOOGLE_REDIRECT_URIS?: string;
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const MAX_BODY = 4096;

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

function enabled(env: GoogleOAuthEnv): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim());
}

export function isAllowedRedirect(uri: string, env: GoogleOAuthEnv): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.search || url.hash || url.username || url.password) return false;
  if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) {
    return true;
  }
  const allowed = (env.GOOGLE_REDIRECT_URIS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return allowed.includes(uri);
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown, max = 2048): string | null =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;

async function askGoogle(
  params: Record<string, string>,
  env: GoogleOAuthEnv,
  fetchFn: FetchFn,
): Promise<Response> {
  const res = await fetchFn(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      ...params,
      client_id: env.GOOGLE_CLIENT_ID!.trim(),
      client_secret: env.GOOGLE_CLIENT_SECRET!.trim(),
    }).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof data.access_token !== 'string') {
    // invalid_grant: the code was used or the sign-in was revoked. The app signs out then.
    const error = typeof data.error === 'string' ? data.error : 'google_error';
    return json({ error }, res.status >= 500 ? 502 : 400);
  }
  const out: Record<string, unknown> = {
    access_token: data.access_token,
    expires_in: typeof data.expires_in === 'number' ? data.expires_in : 3599,
  };
  if (typeof data.refresh_token === 'string') out.refresh_token = data.refresh_token;
  return json(out);
}

export function handleGoogleConfig(env: GoogleOAuthEnv): Response {
  return json({ enabled: enabled(env), clientId: enabled(env) ? env.GOOGLE_CLIENT_ID!.trim() : null });
}

export async function handleGoogleToken(
  request: Request,
  env: GoogleOAuthEnv,
  fetchFn: FetchFn = fetch,
): Promise<Response> {
  if (!enabled(env)) return json({ error: 'not_configured' }, 501);
  const body = await readBody(request);
  const code = str(body?.code);
  const verifier = str(body?.code_verifier, 256);
  const redirectUri = str(body?.redirect_uri, 512);
  if (!code || !verifier || !redirectUri) return json({ error: 'invalid_request' }, 400);
  if (!isAllowedRedirect(redirectUri, env)) return json({ error: 'redirect_uri_not_allowed' }, 400);
  return askGoogle(
    {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    },
    env,
    fetchFn,
  );
}

export async function handleGoogleRefresh(
  request: Request,
  env: GoogleOAuthEnv,
  fetchFn: FetchFn = fetch,
): Promise<Response> {
  if (!enabled(env)) return json({ error: 'not_configured' }, 501);
  const body = await readBody(request);
  const refreshToken = str(body?.refresh_token);
  if (!refreshToken) return json({ error: 'invalid_request' }, 400);
  return askGoogle({ grant_type: 'refresh_token', refresh_token: refreshToken }, env, fetchFn);
}
