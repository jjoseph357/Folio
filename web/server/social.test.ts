// Friends, sharing and the Share-sheet drop box: the live server's own code and database
// layout, in memory. These are the rules that keep strangers out and other people's data in.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryServer, type MemoryServer } from './memoryServer';

let server: MemoryServer;
beforeEach(() => {
  server = memoryServer();
});

const person = async (userId: string, displayName: string) =>
  (await server.call('POST', '/api/profile', { userId, displayName, instrument: 'Piano' })).data.friendCode as string;
const add = (userId: string, friendCode: string, from?: string) =>
  server.call('POST', '/api/friends/add', { userId, friendCode }, from);
const seenBy = async (userId: string) =>
  (await server.call('GET', `/api/friends?userId=${userId}&tabId=tab-of-${userId}`)).data;

/** Two people who are friends; Ana added Ben. */
async function friends() {
  await person('user-ana', 'Ana');
  const ben = await person('user-ben', 'Ben');
  const added = await add('user-ana', ben);
  return { ben, benSeenByAna: added.data.friend.userId as string };
}

/** Uploads a score the way the app does: say what is coming, send the parts, finish. */
async function send(from: string, to: string | null, bytes: Uint8Array, more: Record<string, unknown> = {}) {
  const created = await server.call('POST', '/api/packages', {
    enc: 'b64',
    kind: 'score',
    fromUserId: from,
    toUserId: to,
    title: 'Nocturne',
    totalBytes: bytes.length,
    ...more,
  });
  if (created.status !== 201) return created;
  const { id, partBytes } = created.data;
  for (let at = 0, n = 0; at < bytes.length; at += partBytes, n++) {
    const text = Buffer.from(bytes.subarray(at, at + partBytes)).toString('base64');
    const part = await server.call('POST', `/api/packages/${id}/parts/${n}?userId=${from}`, text);
    expect(part.status).toBe(204);
  }
  return server.call('POST', `/api/packages/${id}/complete?userId=${from}`);
}

/** Bytes that are not all alike, so a part in the wrong place shows. */
const bytesOf = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 31 + (i >> 8)) & 255);

describe('friends', () => {
  it('gives everyone a code of six characters that are hard to mix up, and keeps it', async () => {
    const code = await person('user-ana', 'Ana');
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{6}$/);
    expect(await person('user-ana', 'Ana Maria')).toBe(code);
  });

  it('adding someone makes both friends, however the code is typed', async () => {
    await person('user-ana', 'Ana');
    const code = await person('user-ben', 'Ben');
    const typed = ` ${code.slice(0, 3).toLowerCase()} ${code.slice(3)} `;
    expect((await add('user-ana', typed)).data.friend).toMatchObject({ displayName: 'Ben', instrument: 'Piano' });
    expect((await seenBy('user-ana')).friends.map((f: any) => f.displayName)).toEqual(['Ben']);
    expect((await seenBy('user-ben')).friends.map((f: any) => f.displayName)).toEqual(['Ana']);
  });

  it('never shows anyone the id that opens a friend’s account', async () => {
    await friends();
    await send('user-ana', (await seenBy('user-ana')).friends[0].userId, bytesOf(100));
    for (const answer of [await seenBy('user-ana'), await seenBy('user-ben')]) {
      const text = JSON.stringify(answer);
      expect(text).not.toContain('user-ana');
      expect(text).not.toContain('user-ben');
    }
  });

  it('says so for a wrong code, your own code and a code from before', async () => {
    const own = await person('user-ana', 'Ana');
    expect((await add('user-ana', 'ZZZZZZ')).status).toBe(400);
    expect((await add('user-ana', own)).data.error).toContain('your own');
    expect((await add('user-ana', 'FOLIO-AB12')).data.error).toContain('old friend code');
  });

  it('stops someone guessing codes after ten wrong ones', async () => {
    const code = await person('user-ben', 'Ben');
    for (let i = 0; i < 10; i++) expect((await add('user-ana', 'ZZZZZZ')).status).toBe(400);
    expect((await add('user-ana', code)).status).toBe(429);
    // Someone else, on another network, is not held up by that.
    expect((await add('user-cleo', code, '198.51.100.7')).status).toBe(200);
  });

  it('stops guessing from one network under many names', async () => {
    const code = await person('user-ben', 'Ben');
    for (let i = 0; i < 25; i++) await add(`made-up-${i}`, 'ZZZZZZ');
    expect((await add('made-up-99', code)).status).toBe(429);
  });

  it('removing a friend ends it for both, and they cannot come back by themselves', async () => {
    const { benSeenByAna } = await friends();
    const ana = await person('user-ana', 'Ana');
    await server.call('POST', '/api/friends/remove', { userId: 'user-ana', friendId: benSeenByAna });
    expect((await seenBy('user-ana')).friends).toEqual([]);
    expect((await seenBy('user-ben')).friends).toEqual([]);
    // To Ben it looks like a code that does not exist.
    expect((await add('user-ben', ana)).data.error).toContain('No musician found');
    // Ana can change her mind.
    expect((await add('user-ana', await person('user-ben', 'Ben'))).status).toBe(200);
    expect((await seenBy('user-ben')).friends).toHaveLength(1);
  });

  it('a new code replaces the old one, and friends stay', async () => {
    const { ben } = await friends();
    const { data } = await server.call('POST', '/api/profile/code', { userId: 'user-ben' });
    expect(data.friendCode).not.toBe(ben);
    expect((await add('user-cleo', ben)).status).toBe(400);
    expect((await add('user-cleo', data.friendCode)).status).toBe(200);
    expect((await seenBy('user-ana')).friends).toHaveLength(1);
  });

  it('shows what a friend is playing while they have it open, and not after', async () => {
    await friends();
    const playing = { scoreTitle: 'Nocturne', composer: 'Chopin', page: 2, totalPages: 4, updatedAt: 1 };
    await server.call('POST', '/api/presence', { userId: 'user-ben', tabId: 'ben-tablet', currentlyPlaying: playing });
    expect((await seenBy('user-ana')).friends[0]).toMatchObject({
      online: true,
      currentlyPlaying: { scoreTitle: 'Nocturne', page: 2 },
    });
    await server.call('POST', '/api/presence', { userId: 'user-ben', tabId: 'ben-tablet', closed: true });
    const after = (await seenBy('user-ana')).friends[0];
    expect(after.sessions).toEqual([]);
  });

  it('sends no list again when nothing changed', async () => {
    await friends();
    const { version } = await seenBy('user-ana');
    const again = await server.call('GET', `/api/friends?userId=user-ana&tabId=tab-of-user-ana&v=${version}`);
    expect(again.status).toBe(204);
  });
});

describe('sending scores', () => {
  it('a score of several parts arrives exactly as it was sent', async () => {
    const { benSeenByAna } = await friends();
    const bytes = bytesOf(2.5 * 1024 * 1024);
    expect((await send('user-ana', benSeenByAna, bytes)).status).toBe(200);
    const [share] = (await seenBy('user-ben')).inbox;
    expect(share).toMatchObject({ title: 'Nocturne', fromDisplayName: expect.any(String), totalBytes: bytes.length });
    const parts: Buffer[] = [];
    for (let n = 0; n < 3; n++) {
      parts.push(Buffer.from((await server.call('GET', `/api/packages/${share.id}/parts/${n}`)).data, 'base64'));
    }
    expect(Buffer.concat(parts).equals(Buffer.from(bytes))).toBe(true);
  });

  it('only friends can be sent anything', async () => {
    await person('user-ana', 'Ana');
    await person('user-ben', 'Ben');
    expect((await send('user-ana', 'user-ben', bytesOf(10))).status).toBe(403);
    expect((await seenBy('user-ben')).inbox).toEqual([]);
  });

  it('nothing shows before every part is there, and a damaged part is refused', async () => {
    const { benSeenByAna } = await friends();
    const { data } = await server.call('POST', '/api/packages', {
      enc: 'b64',
      kind: 'score',
      fromUserId: 'user-ana',
      toUserId: benSeenByAna,
      totalBytes: 900,
    });
    expect((await seenBy('user-ben')).inbox).toEqual([]);
    const upload = (text: string, user = 'user-ana') =>
      server.call('POST', `/api/packages/${data.id}/parts/0?userId=${user}`, text);
    const whole = Buffer.from(bytesOf(900)).toString('base64');
    expect((await upload(whole.slice(4))).status).toBe(404);
    expect((await upload(whole, 'user-ben')).status).toBe(404);
    expect((await server.call('POST', `/api/packages/${data.id}/complete?userId=user-ana`)).status).toBe(409);
    expect((await upload(whole)).status).toBe(204);
    expect((await server.call('POST', `/api/packages/${data.id}/complete?userId=user-ana`)).status).toBe(200);
    expect((await seenBy('user-ben')).inbox).toHaveLength(1);
  });

  it('a score sent to several friends is stored once, and gone when the last has it', async () => {
    const { benSeenByAna } = await friends();
    const cleo = (await add('user-ana', await person('user-cleo', 'Cleo'))).data.friend.userId;
    const first = (await send('user-ana', benSeenByAna, bytesOf(5000))).data.share;
    const onward = await server.call('POST', `/api/packages/${first.id}/forward`, {
      userId: 'user-ana',
      toUserIds: [cleo],
    });
    expect(onward.status).toBe(201);
    expect(server.rows('SELECT * FROM share_pdf_chunks')).toHaveLength(1);

    await server.call('DELETE', `/api/shares/${first.id}?userId=user-ben`);
    const [forCleo] = (await seenBy('user-cleo')).inbox;
    expect((await server.call('GET', `/api/packages/${forCleo.id}/parts/0`)).status).toBe(200);
    await server.call('DELETE', `/api/shares/${forCleo.id}?userId=user-cleo`);
    expect(server.rows('SELECT * FROM share_pdf_chunks')).toHaveLength(0);
  });

  it('nobody can clear what was sent to someone else, or send on what is not theirs', async () => {
    const { benSeenByAna } = await friends();
    const { share } = (await send('user-ana', benSeenByAna, bytesOf(50))).data;
    expect((await server.call('DELETE', `/api/shares/${share.id}?userId=user-cleo`)).status).toBe(404);
    const onward = { userId: 'user-cleo', toUserIds: [benSeenByAna] };
    expect((await server.call('POST', `/api/packages/${share.id}/forward`, onward)).status).toBe(404);
    expect((await seenBy('user-ben')).inbox).toHaveLength(1);
  });

  it('says how big is too big, and stops filling a friend’s inbox', async () => {
    const { benSeenByAna } = await friends();
    const huge = await server.call('POST', '/api/packages', {
      enc: 'b64',
      fromUserId: 'user-ana',
      toUserId: benSeenByAna,
      totalBytes: 301 * 1024 * 1024,
    });
    expect(huge.status).toBe(413);
    expect(huge.data.error).toContain('301 MB');
    for (let i = 0; i < 25; i++) expect((await send('user-ana', benSeenByAna, bytesOf(10))).status).toBe(200);
    expect((await send('user-ana', benSeenByAna, bytesOf(10))).status).toBe(429);
  });

  describe('what nobody picks up', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const sentAt = Date.UTC(2027, 2, 1);
    const later = async (days: number) => {
      vi.setSystemTime(sentAt + days * DAY);
      await server.daily();
    };
    beforeEach(() => void vi.useFakeTimers({ now: sentAt, toFake: ['Date'] }));
    afterEach(() => void vi.useRealTimers());

    it('a score goes 30 days after it was sent, and says so before', async () => {
      const { benSeenByAna } = await friends();
      await send('user-ana', benSeenByAna, bytesOf(10));
      await later(29);
      const [waiting] = (await seenBy('user-ben')).inbox;
      expect(waiting.expiresAt).toBe(sentAt + 30 * DAY);
      await later(31);
      expect((await seenBy('user-ben')).inbox).toEqual([]);
      expect(server.rows('SELECT * FROM share_pdf_chunks')).toHaveLength(0);
    });

    it('a friend it was sent on to later still has their 30 days', async () => {
      const { benSeenByAna } = await friends();
      const cleo = (await add('user-ana', await person('user-cleo', 'Cleo'))).data.friend.userId;
      const { share } = (await send('user-ana', benSeenByAna, bytesOf(10))).data;
      await later(20);
      await server.call('POST', `/api/packages/${share.id}/forward`, { userId: 'user-ana', toUserIds: [cleo] });
      await later(31);
      expect((await seenBy('user-ben')).inbox).toEqual([]);
      const [forCleo] = (await seenBy('user-cleo')).inbox;
      expect((await server.call('GET', `/api/packages/${forCleo.id}/parts/0`)).status).toBe(200);
    });

    it('a Share ID and the drop box stay, and a score from before the limit gets its 30 days', async () => {
      const { benSeenByAna } = await friends();
      const { share } = (await send('user-ana', null, bytesOf(10))).data;
      await server.call('POST', '/api/drop/a-long-secret-drop-key-1234', '%PDF-1.4 a very small score');
      await later(400);
      expect((await server.call('GET', `/api/packages/${share.id}/parts/0`)).status).toBe(200);
      expect((await server.call('GET', '/api/drop/a-long-secret-drop-key-1234')).data.drops).toHaveLength(1);

      vi.setSystemTime(Date.UTC(2026, 5, 1));
      await send('user-ana', benSeenByAna, bytesOf(10));
      vi.setSystemTime(Date.UTC(2027, 0, 29));
      await server.daily();
      expect((await seenBy('user-ben')).inbox).toHaveLength(1);
      vi.setSystemTime(Date.UTC(2027, 1, 1));
      await server.daily();
      expect((await seenBy('user-ben')).inbox).toEqual([]);
    });
  });

  it('what a removed friend had sent is cleared', async () => {
    const { benSeenByAna } = await friends();
    await send('user-ana', benSeenByAna, bytesOf(10));
    const ana = (await seenBy('user-ben')).friends[0].userId;
    await server.call('POST', '/api/friends/remove', { userId: 'user-ben', friendId: ana });
    expect((await seenBy('user-ben')).inbox).toEqual([]);
    expect(server.rows('SELECT * FROM share_pdf_chunks')).toHaveLength(0);
  });
});

describe('the Share-sheet drop box', () => {
  const KEY = 'a-long-secret-drop-key-1234';
  const pdf = '%PDF-1.4 a very small score';

  it('keeps a PDF for whoever has the key, named after its file', async () => {
    expect((await server.call('POST', `/api/drop/${KEY}?name=Clair_de_lune.pdf`, pdf)).status).toBe(201);
    const { drops } = (await server.call('GET', `/api/drop/${KEY}`)).data;
    expect(drops).toHaveLength(1);
    expect(drops[0].title).toBe('Clair de lune');
    expect((await server.call('GET', `/api/shares/${drops[0].id}/pdf`)).data).toBe(pdf);
    expect((await server.call('GET', '/api/drop/another-secret-drop-key-1')).data.drops).toEqual([]);
  });

  it('refuses a guessable key and anything that is not music', async () => {
    expect((await server.call('POST', '/api/drop/short', pdf)).status).toBe(400);
    const refused = await server.call('POST', `/api/drop/${KEY}`, 'just some words');
    expect(refused.status).toBe(415);
    expect(refused.data).toContain('instead of a PDF/image');
  });

  it('does not fetch addresses inside a private network', async () => {
    for (const url of ['http://localhost/a.pdf', 'http://127.0.0.1/a.pdf', 'http://192.168.1.1/a.pdf', 'http://10.0.0.1/a.pdf']) {
      expect((await server.call('POST', `/api/drop/${KEY}`, url)).status).toBe(415);
    }
  });
});

describe('the server', () => {
  it('answers a health check, and says "not found" to anything it does not know', async () => {
    expect((await server.call('GET', '/api/health')).data.ok).toBe(true);
    expect((await server.call('GET', '/api/everyone')).status).toBe(404);
  });

  it('lets the app in from its own address, on errors too', async () => {
    const res = await server.fetch(new Request('https://folio.test/api/nothing'));
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });
});
