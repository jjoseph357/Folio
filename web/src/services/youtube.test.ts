import { describe, expect, it } from 'vitest';
import type { ScoreRecording } from '../types/score';
import {
  cleanRecordings,
  formatTime,
  missingRecordings,
  parseTime,
  parseYouTubeUrl,
  playerUrl,
  RECORDINGS_MAX,
  recordingName,
  searchUrl,
  watchUrl,
} from './youtube';

const ID = 'dQw4w9WgXcQ';
const rec = (over: Partial<ScoreRecording> = {}): ScoreRecording => ({
  id: 'r1',
  youtubeId: ID,
  kind: 'reference',
  addedAt: 1,
  ...over,
});

describe('YouTube links', () => {
  it.each([
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?feature=share&v=${ID}&list=PL123`,
    `http://m.youtube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}&si=abc`,
    `https://youtu.be/${ID}?si=abc`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `youtu.be/${ID}`,
    `  Listen to this: https://youtu.be/${ID}  `,
  ])('reads %s', (link) => {
    expect(parseYouTubeUrl(link)).toEqual({ youtubeId: ID });
  });

  it.each([
    ['t=90', 90],
    ['t=90s', 90],
    ['t=1m30s', 90],
    ['t=1h2m3s', 3723],
    ['start=45', 45],
  ])('starts where the link does: %s', (query, startSec) => {
    expect(parseYouTubeUrl(`https://youtu.be/${ID}?${query}`)).toEqual({ youtubeId: ID, startSec });
  });

  it.each([
    '',
    'not a link',
    `https://vimeo.com/watch?v=${ID}`,
    `https://notyoutube.com/watch?v=${ID}`,
    `https://youtube.com.example.org/watch?v=${ID}`,
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/@somebody',
    `https://www.youtube.com/playlist?list=${ID}`,
    `javascript:alert(1)//youtu.be`,
  ])('turns down %s', (link) => {
    expect(parseYouTubeUrl(link)).toBeNull();
  });

  it('writes the player, the page and a search', () => {
    const player = new URL(playerUrl(rec({ startSec: 61.7 }), 'https://folio.test'));
    expect(player.origin + player.pathname).toBe(`https://www.youtube-nocookie.com/embed/${ID}`);
    expect(Object.fromEntries(player.searchParams)).toEqual({
      enablejsapi: '1',
      origin: 'https://folio.test',
      playsinline: '1',
      rel: '0',
      start: '61',
    });
    expect(watchUrl(rec({ startSec: 61 }))).toBe(`https://www.youtube.com/watch?v=${ID}&t=61s`);
    expect(searchUrl('Étude & more', '')).toBe('https://www.youtube.com/results?search_query=%C3%89tude+%26+more');
  });
});

describe('times', () => {
  it.each([
    [0, '0:00'],
    [65, '1:05'],
    [65.52, '1:05.5'],
    [59.97, '1:00'],
    [3723, '1:02:03'],
  ])('writes %d as %s', (sec, text) => expect(formatTime(sec)).toBe(text));

  it.each([
    ['1:05.5', 65.5],
    ['65', 65],
    ['1:02:03', 3723],
    ['0:07,5', 7.5],
    ['', null],
    ['1:', null],
    ['abc', null],
  ])('reads %s', (text, sec) => expect(parseTime(text)).toBe(sec));
});

describe('recordings from elsewhere', () => {
  it('keeps what a recording may hold and nothing else', () => {
    const good = rec({ title: ' Live ', startSec: 5, loopStart: 0, loopEnd: 8, repeat: true });
    expect(
      cleanRecordings([
        { ...good, url: 'javascript:alert(1)' },
        good, // the same id again
        rec({ id: 'r2', youtubeId: '"><script>' }),
        rec({ id: 'r3', kind: 'other' as never, loopStart: 9, loopEnd: 3, repeat: 'yes' as never }),
        { id: 'r4' },
        null,
        'text',
      ]),
    ).toEqual([
      rec({ title: 'Live', startSec: 5, loopStart: 0, loopEnd: 8, repeat: true }),
      rec({ id: 'r3' }),
    ]);
  });

  it('is nothing at all when there are none', () => {
    for (const none of [undefined, null, [], {}, 'x']) expect(cleanRecordings(none)).toBeUndefined();
  });
});

it('numbers recordings without a name only when there are several of a kind', () => {
  const all = [rec(), rec({ id: 'r2', kind: 'backing' }), rec({ id: 'r3' }), rec({ id: 'r4', title: 'Live' })];
  expect(all.map((r) => recordingName(r, all))).toEqual(['Performance 1', 'Backing track', 'Performance 2', 'Live']);
});

describe('recordings a score lacks', () => {
  it('leaves out videos it has, under any id, and stops at the most a score keeps', () => {
    const other = rec({ id: 'r2', youtubeId: 'aaaaaaaaaaa' });
    expect(missingRecordings([rec({ id: 'mine', title: 'Mine' })], [rec(), other])).toEqual([other]);
    expect(missingRecordings([rec()], [rec({ youtubeId: 'bbbbbbbbbbb' })])).toEqual([]);
    expect(missingRecordings(undefined, [other])).toEqual([other]);
    expect(missingRecordings([rec()], undefined)).toEqual([]);
    const full = Array.from({ length: RECORDINGS_MAX - 1 }, (_, i) => rec({ id: `f${i}`, youtubeId: `video-${10000 + i}` }));
    expect(missingRecordings(full, [other, rec()])).toEqual([other]);
  });
});
