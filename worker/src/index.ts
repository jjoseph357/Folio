import {
  handleImslpDownload,
  handleImslpFileWork,
  handleImslpImage,
  handleImslpSearch,
  handleImslpStats,
  handleImslpWorkFiles,
} from './imslp';
import {
  handleAddFriend,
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
} from './social';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Folio-Name',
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
  async fetch(request: Request, env: Env): Promise<Response> {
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

      // ── IMSLP Proxy ───────────────────────────────────────────────────────
      if (method === 'GET' && path === '/api/imslp/search') {
        return withCors(await handleImslpSearch(url.searchParams));
      }
      if (method === 'GET' && path === '/api/imslp/stats') {
        return withCors(await handleImslpStats(url.searchParams.get('title') ?? ''));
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
      if (method === 'POST' && path === '/api/profile') {
        return withCors(await handleUpsertProfile(request, env.DB));
      }
      if (method === 'GET' && path === '/api/friends') {
        return withCors(await handleListFriends(url.searchParams.get('userId') ?? '', env.DB));
      }
      if (method === 'POST' && path === '/api/friends/add') {
        return withCors(await handleAddFriend(request, env.DB));
      }
      if (method === 'POST' && path === '/api/presence') {
        return withCors(await handleUpdatePresence(request, env.DB));
      }
      if (method === 'POST' && path === '/api/shares') {
        return withCors(await handleCreateShare(request, env.DB));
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
};
