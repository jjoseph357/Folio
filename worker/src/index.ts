import {
  handleImslpDownload,
  handleImslpFileWork,
  handleImslpImage,
  handleImslpKnownStats,
  handleImslpSearch,
  handleImslpStats,
  handleImslpWorkFiles,
} from './imslp';
import {
  handleAddFriend,
  handleNewFriendCode,
  handleRemoveFriend,
  handleCreateShare,
  handleDismissShare,
  handleGetShareMeta,
  handleGetSharePdf,
  handleListFriends,
  handleUpdatePresence,
  handleUpsertProfile,
  type Env,
  handleDropUpload,
  handleListDrops,
  handleCreatePackage,
  handleForwardPackage,
  handleUploadPackagePart,
  handleCompletePackage,
  handleGetPackagePart,
  sweepTransfers,
} from './social';
import { handleGoogleConfig, handleGoogleRefresh, handleGoogleToken } from './googleOAuth';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Folio-Name',
  // Let browsers reuse a preflight answer instead of asking before every upload part.
  'Access-Control-Max-Age': '7200',
};

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    headers.set(k, v);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      if (method === 'GET' && path === '/api/health') {
        return withCors(Response.json({ ok: true, service: 'folio-api-worker' }));
      }

      // ── Google sign-in that lasts (holds the client secret) ───────────────
      if (method === 'GET' && path === '/api/oauth/google/config') {
        return withCors(handleGoogleConfig(env));
      }
      if (method === 'POST' && path === '/api/oauth/google/token') {
        return withCors(await handleGoogleToken(request, env));
      }
      if (method === 'POST' && path === '/api/oauth/google/refresh') {
        return withCors(await handleGoogleRefresh(request, env));
      }

      // ── IMSLP Proxy ───────────────────────────────────────────────────────
      if (method === 'GET' && path === '/api/imslp/search') {
        return withCors(await handleImslpSearch(url.searchParams, ctx));
      }
      if (method === 'GET' && path === '/api/imslp/stats') {
        return withCors(await handleImslpStats(url.searchParams.get('title') ?? '', env.DB, ctx));
      }
      if (method === 'POST' && path === '/api/imslp/stats/known') {
        return withCors(await handleImslpKnownStats(request, env.DB));
      }
      if (method === 'GET' && path === '/api/imslp/work') {
        return withCors(await handleImslpWorkFiles(url.searchParams.get('title') ?? ''));
      }
      if (method === 'GET' && path === '/api/imslp/image') {
        return withCors(await handleImslpImage(url.searchParams.get('url') ?? ''));
      }
      if (method === 'GET' && path === '/api/imslp/file') {
        return withCors(await handleImslpFileWork(url.searchParams.get('name') ?? ''));
      }
      if (method === 'GET' && path === '/api/imslp/download') {
        return withCors(await handleImslpDownload(url.searchParams.get('file') ?? ''));
      }

      // ── Friends, Live Presence & Shared Scores (D1) ───────────────────────
      if (method === 'POST' && path === '/api/profile/code') {
        return withCors(await handleNewFriendCode(request, env.DB));
      }
      if (method === 'POST' && path === '/api/profile') {
        return withCors(await handleUpsertProfile(request, env.DB));
      }
      if (method === 'GET' && path === '/api/friends') {
        return withCors(
          await handleListFriends(
            url.searchParams.get('userId') ?? '',
            url.searchParams.get('tabId') ?? '',
            url.searchParams.get('v') ?? '',
            env.DB,
          ),
        );
      }
      if (method === 'POST' && path === '/api/friends/add') {
        return withCors(await handleAddFriend(request, env.DB));
      }
      if (method === 'POST' && path === '/api/friends/remove') {
        return withCors(await handleRemoveFriend(request, env.DB));
      }
      if (method === 'POST' && path === '/api/presence') {
        return withCors(await handleUpdatePresence(request, env.DB, ctx));
      }
      if (method === 'POST' && path === '/api/shares') {
        return withCors(await handleCreateShare());
      }

      if (method === 'POST' && path === '/api/packages') {
        return withCors(await handleCreatePackage(request, env.DB));
      }
      const packagePartMatch = path.match(/^\/api\/packages\/([^/]+)\/parts\/(\d+)$/);
      if (packagePartMatch) {
        const id = decodeURIComponent(packagePartMatch[1]);
        const part = Number(packagePartMatch[2]);
        // POST with no Content-Type is a "simple" request: no CORS preflight before every part.
        if (method === 'PUT' || method === 'POST') {
          return withCors(
            await handleUploadPackagePart(id, part, url.searchParams.get('userId') ?? '', request, env.DB),
          );
        }
        if (method === 'GET') return withCors(await handleGetPackagePart(id, part, env.DB));
      }
      const packageDoneMatch = path.match(/^\/api\/packages\/([^/]+)\/complete$/);
      if (method === 'POST' && packageDoneMatch) {
        return withCors(
          await handleCompletePackage(
            decodeURIComponent(packageDoneMatch[1]),
            url.searchParams.get('userId') ?? '',
            env.DB,
          ),
        );
      }

      const packageForwardMatch = path.match(/^\/api\/packages\/([^/]+)\/forward$/);
      if (method === 'POST' && packageForwardMatch) {
        return withCors(
          await handleForwardPackage(decodeURIComponent(packageForwardMatch[1]), request, env.DB),
        );
      }

      const dropMatch = path.match(/^\/api\/drop\/([^/]+)$/);
      if (dropMatch) {
        const key = decodeURIComponent(dropMatch[1]);
        if (method === 'POST') return withCors(await handleDropUpload(key, request, env.DB));
        if (method === 'GET') return withCors(await handleListDrops(key, env.DB));
      }

      const sharePdfMatch = path.match(/^\/api\/shares\/([^/]+)\/pdf$/);
      if (method === 'GET' && sharePdfMatch) {
        return withCors(await handleGetSharePdf(decodeURIComponent(sharePdfMatch[1]), env.DB));
      }

      const shareIdMatch = path.match(/^\/api\/shares\/([^/]+)$/);
      if (shareIdMatch) {
        const shareId = decodeURIComponent(shareIdMatch[1]);
        if (method === 'GET') {
          return withCors(await handleGetShareMeta(shareId, env.DB));
        }
        if (method === 'DELETE') {
          return withCors(
            await handleDismissShare(shareId, url.searchParams.get('userId') ?? '', env.DB),
          );
        }
      }

      return withCors(Response.json({ error: 'Not found' }, { status: 404 }));
    } catch (err) {
      return withCors(
        Response.json(
          { error: err instanceof Error ? err.message : 'Internal server error' },
          { status: 500 },
        ),
      );
    }
  },

  /** Once a day (see [triggers] in wrangler.toml). */
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await sweepTransfers(env.DB, Date.now());
  },
};
