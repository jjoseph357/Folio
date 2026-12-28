// A stand-in for YouTube's player: it answers the messages Folio sends it the way YouTube's does
// (seen in a real one in December 2026), with a clock of ten minutes in place of a video. Nothing reaches YouTube.
import type { FrameLocator } from '@playwright/test';
import { expect, type Page } from './base';

const PLAYER = `<!doctype html><title>player</title>
<body style="margin:0;background:#123;color:#fff"><button id="play" style="width:100%;height:120px">Play</button><button id="skip" style="width:100%;height:40px">Skip ahead</button><output></output>
<script>
  let at = Number(new URLSearchParams(location.search).get('start') || 0), on = false, over = false, fresh = true, greeted = false;
  const video = location.pathname.split('/').pop();
  const tell = (event, info) => greeted && parent.postMessage(JSON.stringify({ event, info, id: 1, channel: 'widget' }), new URLSearchParams(location.search).get('origin'));
  const state = () => ({ playerState: over ? 0 : on ? 1 : 2, currentTime: at, playbackRate: 1, videoData: { title: 'Video ' + video + ' (Live at the Village Vanguard, New York, 25 June 1961, complete concert)', video_id: video } });
  const set = (v) => { on = v; if (v) over = fresh = false; document.querySelector('#play').textContent = on ? 'Pause' : 'Play'; tell('infoDelivery', state()); };
  document.querySelector('#play').onclick = () => set(!on);
  document.querySelector('#skip').onclick = () => { at += 20; tell('infoDelivery', { playerState: 3, currentTime: at }); setTimeout(() => tell('infoDelivery', state()), 150); };
  setInterval(() => { if (on) { at += 0.1; tell('infoDelivery', { currentTime: at }); if (at >= 600) { over = true; set(false); } } document.querySelector('output').textContent = at.toFixed(1); }, 100);
  addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.event === 'listening') { greeted = true; tell('initialDelivery', state()); }
    if (m.func === 'seekTo') { at = m.args[0]; window.jumps = (window.jumps || 0) + 1; tell('infoDelivery', { currentTime: at }); if (over || fresh) set(true); }
    if (m.func === 'playVideo') set(true);
    if (m.func === 'pauseVideo') set(false);
  });
</script>`;

/** What this YouTube calls a video: long, as names there often are. */
export const titleOf = (id: string) => `Video ${id} (Live at the Village Vanguard, New York, 25 June 1961, complete concert)`;

/** Answers for YouTube from now on. The list fills with every address asked for there. */
export async function fakeYouTube(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.context().route(/youtube(-nocookie)?\.com|youtu\.be|ytimg|googlevideo/, (route) => {
    asked.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: PLAYER });
  });
  // The page's own rule, which turns away everything outside, is asked before the context's.
  await page.route(/youtube(-nocookie)?\.com/, (route) => {
    asked.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: PLAYER });
  });
  return asked;
}

export const recordings = (page: Page) => page.getByRole('complementary', { name: 'Recordings' });
export const player = (page: Page): FrameLocator => recordings(page).frameLocator('iframe');

/** Opens the recordings beside the open score, which has none yet, and adds one. */
export async function addFirstRecording(page: Page, link: string): Promise<void> {
  await page.getByRole('button', { name: 'Recordings', exact: true }).click();
  await recordings(page).getByRole('textbox', { name: 'YouTube link' }).fill(link);
  await recordings(page).getByRole('button', { name: 'Add', exact: true }).click();
  await expect(player(page).getByRole('button', { name: 'Play' })).toBeVisible();
}
