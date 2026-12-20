// The worker's Google sign-in endpoints (worker/src/googleOAuth.ts), against a stand-in for
// Google's token endpoint. Nothing here reaches Google.
import { describe, expect, it } from 'vitest';
import {
  handleGoogleConfig,
  handleGoogleRefresh,
  handleGoogleToken,
  isAllowedRedirect,
  type GoogleOAuthEnv,
} from '../../../worker/src/googleOAuth';

const env: GoogleOAuthEnv = {
  GOOGLE_CLIENT_ID: 'client-1.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'not-a-real-secret',
  GOOGLE_REDIRECT_URIS: 'https://example.github.io/Folio/',
};

const post = (body: unknown) =>
  new Request('https://worker.test/api/oauth/google/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

/** A stand-in for https://oauth2.googleapis.com/token; records what it was sent. */
function fakeGoogle(reply: { status: number; body: unknown }) {
  const calls: Array<{ url: string; form: URLSearchParams }> = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    calls.push({ url, form: new URLSearchParams(String(init?.body ?? '')) });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  };
  return { calls, fetchFn };
}

describe('Google sign-in endpoints (worker)', () => {
  it('config says whether the secret is set, never the secret', async () => {
    expect(await handleGoogleConfig(env).json()).toEqual({
      enabled: true,
      clientId: 'client-1.apps.googleusercontent.com',
    });
    const off = await handleGoogleConfig({ GOOGLE_CLIENT_ID: 'x' }).json();
    expect(off).toEqual({ enabled: false, clientId: null });
    expect(JSON.stringify(await handleGoogleConfig(env).json())).not.toContain('secret');
  });

  it('trades a code for tokens, adding the client secret', async () => {
    const g = fakeGoogle({
      status: 200,
      body: { access_token: 'at', expires_in: 3599, refresh_token: 'rt', id_token: 'drop me' },
    });
    const res = await handleGoogleToken(
      post({ code: 'c', code_verifier: 'v', redirect_uri: 'https://example.github.io/Folio/' }),
      env,
      g.fetchFn,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ access_token: 'at', expires_in: 3599, refresh_token: 'rt' });
    expect(g.calls[0].url).toBe('https://oauth2.googleapis.com/token');
    const f = g.calls[0].form;
    expect(f.get('grant_type')).toBe('authorization_code');
    expect(f.get('code_verifier')).toBe('v');
    expect(f.get('client_secret')).toBe('not-a-real-secret');
    expect(f.get('client_id')).toBe('client-1.apps.googleusercontent.com');
  });

  it('refuses return addresses that are not the app', async () => {
    const g = fakeGoogle({ status: 200, body: { access_token: 'at' } });
    const res = await handleGoogleToken(
      post({ code: 'c', code_verifier: 'v', redirect_uri: 'https://evil.example/' }),
      env,
      g.fetchFn,
    );
    expect(res.status).toBe(400);
    expect(g.calls).toHaveLength(0);
    expect(isAllowedRedirect('http://localhost:5173/', env)).toBe(true);
    expect(isAllowedRedirect('https://example.github.io/Folio/?x=1', env)).toBe(false);
  });

  it('renews with a refresh token, and passes on a revoked sign-in as 400', async () => {
    const ok = fakeGoogle({ status: 200, body: { access_token: 'at2', expires_in: 3599 } });
    const res = await handleGoogleRefresh(post({ refresh_token: 'rt' }), env, ok.fetchFn);
    expect(await res.json()).toEqual({ access_token: 'at2', expires_in: 3599 });
    expect(ok.calls[0].form.get('grant_type')).toBe('refresh_token');

    const revoked = fakeGoogle({ status: 400, body: { error: 'invalid_grant' } });
    const bad = await handleGoogleRefresh(post({ refresh_token: 'rt' }), env, revoked.fetchFn);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'invalid_grant' });

    const down = fakeGoogle({ status: 503, body: {} });
    expect((await handleGoogleRefresh(post({ refresh_token: 'rt' }), env, down.fetchFn)).status).toBe(502);
  });

  it('rejects bad bodies and works only when set up', async () => {
    const g = fakeGoogle({ status: 200, body: { access_token: 'at' } });
    expect((await handleGoogleRefresh(post('not json'), env, g.fetchFn)).status).toBe(400);
    expect((await handleGoogleRefresh(post({ refresh_token: 'x'.repeat(5000) }), env, g.fetchFn)).status).toBe(400);
    expect((await handleGoogleRefresh(post({ refresh_token: 'rt' }), {}, g.fetchFn)).status).toBe(501);
    expect(g.calls).toHaveLength(0);
  });
});
