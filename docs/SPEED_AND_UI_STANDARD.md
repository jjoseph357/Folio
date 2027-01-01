# Folio speed, battery and interface standard

Folio is something people read from while playing. A page turn that stalls or a blurry staff line costs them a bar of music. Every change keeps to this standard. It holds for people and for coding agents. `CLAUDE.md` at the repository root points here.

The aim is that nothing feels slow: **every action should look done on the next frame**. The hard limit is 100 ms, about the shortest delay a person can notice. A change that makes any measure below worse is a regression, even if it adds a feature. Fix it or take the change out.

## 1. Time budgets

A frame is 16.7 ms on a 60 Hz screen and 8.3 ms on the iPad's 120 Hz screen. "Long task" means main-thread work over 50 ms, as the browser's `longtask` timing reports it.

| Action | Must show on screen | Hard limit | Measured (full speed / 4× slower CPU) |
|---|---|---|---|
| Turn a page (tap, swipe, key, pedal) | the new page, the same frame | longest frame ≤ 33 ms, no long task | ≤ 30 ms / ≤ 33 ms |
| Open a score | its first pages, first frame (from the saved picture) | sharp pages ≤ 100 ms for a score opened before | picture ≈ 8 ms, sharp from disk ≈ 38 ms |
| Start the app | the library as last seen, with its covers | ≤ 100 ms | covers on screen in 104–108 ms / 276–312 ms (was 161–168 / 506–604); live library 137–140 ms / 524–636 ms |
| Open any score once the library has been prepared (about 2 minutes for 100 scores, once), however heavy | its saved first pages | ≤ 100 ms | – / 37–68 ms (was 34–139) |
| Open a score never opened, whose card was on screen for a minute | its saved first pages | ≤ 100 ms | 25–74 ms / 100–170 ms (was 26–1,799 ms / 111–841 ms) |
| Open a score found by search, nothing saved yet, tapped as soon as the last letter is typed | its first pages | ≤ 100 ms | sharp in 5–10 ms, once 286 ms (was 5–816 ms) / usually 53–146 ms, twice 0.6–1.1 s |
| Open a score with two pages side by side | both pages | ≤ 100 ms | 25–29 ms / 110–129 ms |
| Scroll a library that has just arrived | every frame | no frame over 50 ms | – / worst frame 22–31 ms (was 188) |
| Drag in the color picker of a highlight | the dots in the window, next frame; the library once the finger rests | no long task | – / 4 ms a frame, worst 25 (was about 100 a frame) |
| Back to the library | the library, next frame | no long task | 8–16 ms / 41–80 ms |
| First turn after opening a heavy score | the new page | ≤ 100 ms | 3–263 ms (still being improved) |
| Zoom in or out, then move about | the pages follow the fingers; sharp as they lift | no long task; sharp ≤ 100 ms after lifting or moving | 600 dpi scan: 13–76 ms / 9–82 ms, the first zoom 102–109 / 138–148 (was 125–426 / 144–493); ordinary scan: 4–44 / 8–42 ms (was 115–219 / 116–238), the first 72–87 / 30–134; engraved: 28–58 / 30–89 ms (was 148–181 / 143–208); back to 100%: at once; after moving 3–39 / 7–56 ms (was 33–75 / 43–87) |
| Typing in search, filters, sort | results, next frame | ≤ 50 ms | 100 scores: 5–35 ms; 1,500: 8–31 ms / 33–128 ms |
| Tap a tag to filter by it, alone or with others | the scores that have them all, next frame | ≤ 50 ms | 9–21 ms / 48–75 ms (was 13–21 / 53–109) |
| Opening a menu, window or panel | the window, next frame | ≤ 50 ms | Themes, the largest: 40 ms / 270–290 ms; Tags & Playlists with 40 tags: 17–19 ms / about 90 ms |
| Anything that takes longer (an import, a first sharp draw of a score never opened, a sync) | feedback within 100 ms: the item, a placeholder or progress | progress shown if over 1 s | |

When numbers are noisy, measure at least twice. If the runs still disagree, take turns between the old and the new build in one session: a difference between two separate runs is often just the computer being busier. When a measure gets worse, find out why before going on.

## 2. How Folio stays fast: rules to keep

These are the reasons for the numbers above. Don't undo one without measuring the effect.

**Starting shows something real at once.**
- The first paint is a still picture of the library as it was last seen, kept in localStorage and put up by a small script in `index.html` before any app code runs (`services/startPicture.ts`). The live library is built underneath and takes over once its covers are drawn. A score tapped on the picture opens. The picture is taken only when the library has changed, a couple of seconds after the change or when the app is hidden.
- It must look exactly like the live library. If you add something to the library's first screen that isn't plain markup (a canvas, a menu, a field), check it in the picture. Mark passing messages `role="status"` so they are left out.
- Keep the startup code small. PDF.js is loaded only when needed on the page itself (`engine/pdfjs.ts`; the drawing workers have their own copy): never import `pdfjs-dist` directly, except for types. Measure with `START=6`.

**Nothing heavy on the main thread.**
- Pages are drawn in background workers (`engine/pageDrawPool.ts`, `engine/pageDrawWorker.ts`). There are up to min(4, cores − 1) of them, each with its own PDF.js reader, and they draw to an `OffscreenCanvas`. The main thread only places the finished bitmap. The main-thread path in `pdfRenderer.ts` is only a fallback for browsers without `OffscreenCanvas` (Safari before 16.4).
- Encoding (saved pages, library thumbnails, exports) also happens in workers, never during a gesture. Pictures are saved as JPEG: on a scanned page it took 28 ms to write and 14 ms to read, against 338 and 45 ms as WebP, for a file 1.7 times as large. (Safari can't write WebP, so an iPad always had JPEG.)
- Rust/WebAssembly (`crates/folio-core`) handles spreads, repeat order, ink smoothing and PDF building.
- Avoid reading pixels back from the GPU (`getImageData`, `toBlob` on a GPU canvas). The one exception is the look at kept pictures on returning (below). Workers use `isOffscreenCanvasSupported: false` in PDF.js for this reason.

**Importing never freezes the app.**
- A new score's page count, cover and first pages come from the drawing workers (`inspectInWorkers` in `pdfRenderer.ts`), and pictures that must be redrawn are redrawn there too.
- A photo or plain PNG goes into its score exactly as it is (`services/imagePdf.ts`), turned by the page, not redrawn: no loss, no work, and no bigger than the picture. Only pictures over 12.6 megapixels are shrunk.

**Every size and kind.**
- Folio must work as well with 1,500 scores as with one, and with a 2,000-page book, a 600 dpi scan or a phone photo as with a one-page PDF. `web/perf/stress.mjs` checks this with made-up files from `web/perf/make-library.py`. Run it for changes to the library, importing or drawing.
- Never let a page wait for a later event to be shown. A picture can arrive between a render and its effects: put it up when you find it (see the drawing effect in `PageCanvas.tsx`). A score that opens blank is the worst thing Folio can do.

**A picture can empty itself.** While an iPad is off or another app is in front, iPadOS can empty every picture and canvas Folio holds on the graphics chip. They keep their size, draw nothing, and nobody is told. Pages came back white, and stayed white after a restart, because the empty pictures had been saved. `engine/pictureCheck.ts` deals with it, and `web/e2e/returning.spec.ts` checks it.
- Whatever keeps a picture or a canvas for longer than a moment registers it with `watchPictures()`. On every return all of them are looked at in one small read (about 2 ms; the first time 13 ms, or 46 ms at 4× slower CPU), and the empty ones are drawn again.
- Never save a picture without knowing that something is on it. The worker that encodes it says so (`empty`). An empty one is kept only if the page itself, drawn afresh, has nothing on it.
- A saved picture whose `checked` mark isn't `PICTURE_CHECK` is from an older version. If its file is too small to hold music, look at it before showing it. If a version ever saves white pages again, raise the number: that is what heals the iPads that have them.
- When a page's picture is dropped, also drop whatever says the page is done (`diskCheckedPages`), or it is never drawn again.

**Show something now, sharpen later.**
- Every score keeps its opening pages saved (memory, then disk). Opening shows them in the first frame, and sharp pages replace them when they arrive. Never show a blank page when a saved picture exists.
- Draw priority: 0 = on screen, 1 = next spread, 2 = background. Work for pages no longer needed is cancelled. Never let background work delay what is on screen.
- The next spread starts at once on spare workers, so the next turn is already drawn.
- Scores whose first pages aren't saved yet (they came by sync, a backup or an older version) get them saved in the background while the library sits idle (`prepareOpeningPages` in `engine/enginePool.ts`). The order is the cards on screen, then the next screenful down, then the rest of the library, the most recent scores first, up to 300 (`engine/savingOrder.ts`). After someone clears the saved pictures to free space (`StorageCard.tsx`), only scores opened or added since are drawn ahead, or the space would fill again at once. Each is drawn once and kept: up to about 1 MB a score. Heavy scores open as fast as light ones on any device because of this, not because they draw faster. It starts 3 s after the library shows, or as soon as you type in the search box. It looks again 200 ms after scrolling, a search, a sort or filter, or new scores. When the score it is drawing has left the screen and a card on screen has nothing saved, it drops that score and starts on the card. It draws two pages at a time, so the reader keeps the other workers. When the score it is drawing is opened (or pressed, or hovered), the reader takes over its engine with the pages already drawn (`beingSaved` in `enginePool.ts`); any other score opening stops it mid-page.
- A page needed on screen joins its own draw ahead (prefetch) instead of starting again. Draws ahead are cancelled only after every page of the spread has been asked for (`cancelStalePrefetchSoon` in `pdfRenderer.ts`), and a page whose joined draw was cancelled is drawn afresh. Without this, the second of two pages could stay without its picture. `engine/sharedDraws.test.ts` covers it.

**Leaving is free.**
- The library stays mounted under the reader. What it holds is hidden with `content-visibility: hidden` (`html.folio-reading .library-part` in `index.css`), so going back doesn't rebuild it or lose its scroll position. Its header and sort bar are never inside anything hidden that way (see "The bars at the top on iPad"). Refreshing the library after going back waits for idle time (`requestIdleCallback`).
- Saving the reading position and presence is debounced off the page-turn path, and flushed when the reader closes.

**The bars at the top on iPad.** A blur of the scores under the status bar, and a header that vanished in a fast swipe, came back twice while the page itself scrolled under fixed bars: patching the bars doesn't hold. Now nothing can get behind them. `web/e2e/reader.spec.ts` checks it ("the bars at the top, on iPad").
- **The page never scrolls.** The library scrolls in a box of its own (`.library-scroll`, `services/libraryScroll.ts`), which starts below the header. The header is an ordinary part of the page above that box, not `fixed` or `sticky` over what scrolls. Use `libraryScroller()`, never `window.scrollY` or `window.scrollTo`.
- iPadOS colors the status bar strip from the topmost fixed bar at the screen's top edge. So `.ios-top-band` in `index.html` stays above everything, never leaves the page, and nothing gets a higher z-index at the top edge.
- The Select / sort bar starts below the Recently Played shelf, so it does live in the box that scrolls. It is sticky near the top and turns fixed further down, because Safari can drop a sticky bar's picture in a fast swipe. Never put it inside anything with a transform, a filter, containment or `content-visibility: hidden`, even for a moment.
- Tapping the status bar scrolls only the page itself, so it no longer goes to the top of the library. The Folio logo in the header does.

**Nothing in the background while someone scrolls.** Safari has no `requestIdleCallback`, and its timers fire in the middle of a swipe. Saving the picture of the library, preparing pages, starting a sync and tidying the saved pages all wait for `whenCalm()` (`services/calm.ts`): no finger down and nothing scrolling. Use it for any new background work.

**React.**
- Gestures (pan, pinch, live ink) change the DOM directly within a `requestAnimationFrame` and don't re-render React while the gesture runs.
- The library's records are read once and kept in memory (`storage/scoreList.ts`); every save in `storage/db.ts` keeps them up to date and tells other tabs. Never read the `scores` store directly or save to it anywhere else. A read waits for every save asked for before it (`ScoreList.writing`): the library is refreshed just as a score closes, and must never get that score from before its last changes.
- Reading a record makes the browser rebuild every point of every pen stroke in it, so each record has a compact copy (`storage/lightRecord.ts`, the `light` store) whose strokes are only built when asked for. It is written in the same transaction as the record. The record itself is what counts: if a copy is missing or out of step, the record is read. Don't look into `annotations.strokes` for the whole library at once.
- Big libraries lay their cards out in blocks of 60 (`CardBlock` in `LibraryView.tsx`), so a change only touches the blocks it is in, and card places are reused for a new order. Look at a card's cost when adding to it: hundreds are built in a fast scroll. No container queries in cards (they tripled the layout work), and nothing a touch screen never shows.
- Never measure every card. Cards run down the page in order: find the first by halving, and stop below the screen (`cardsAround`, `nextNearRange`). Read sizes before writing styles.
- The overview beside the library is one canvas, and keeps one picture per score at one size. The Recently Played tiles on it reuse the grid's picture: asking for another size for the same score would make the two draw each other away for ever.
- Large lists render lazily (`content-visibility: auto` on library cards). Callbacks passed to cards keep the same identity (`useCallback`, refs), so typing doesn't re-render every card.

## 3. Battery

A device that stays cool and lasts through a concert matters as much as speed.

- **No polling.** React to events (`visibilitychange`, `online`, storage events, pointer and keyboard events). The only timers allowed are ones that do real work for the user: the metronome, auto-scroll, debounced saves, and sync a few seconds after an edit. The one exception is news from Folio's server, which can't call the app: a single check-in (`services/checkIn.ts`) once a minute, every 30 s with a friend online and every 8 s in the Friends window. Anything else to ask the server goes into that same check-in.
- **Stop when hidden.** When the page is hidden, stop sync timers, check-ins, the camera, the microphone and animations (`visibilitychange`). Friends see you go offline.
- **Stop when idle.** After ten minutes without a touch, a key or a pedal, check-ins and the sync timer stop until the next one (`inUse()`). Page-drawing workers shut down after 60 s with nothing to do, except one for each page shown while a score is open: starting it again at every turn of a slow page costs more than keeping it. Those go after ten minutes, or a minute after Folio is hidden. Pages ahead are drawn by no more than twice as many workers as pages shown (at least two). Release cached engines for scores that are no longer open.
- **Don't draw what nobody sees.** Nothing animates under the reader or under a window. Prefetch only the next spread or two, not the whole score.
- **Nothing moves at every screen refresh for long.** A CSS animation costs little for a moment, but one that runs for minutes has the whole screen put together again 60–240 times a second, even if only a line moves. Move long-lasting progress a pixel at a time with a timer (`AutoScrollProgress`), keep playheads at 60 a second, and let a beat switch on and off without a transition.
- **Small updates stay small.** A meter, beat or playhead never redraws the reader: use a `Signal` (`utils/signal.ts`) or write to the element.
- **Let the sound sleep.** A running `AudioContext` keeps the audio hardware on in silence: suspend it when playing stops (`sleepAudioSoon`). Between notes the scheduler sleeps until the next one is due (`nextWakeMs`).
- **One microphone.** Everything that listens shares `services/micInput.ts`. On iPad a second microphone silences the first, and Safari ends the microphone when the page's audio session is set to “playback”, so only `services/audioSession.ts` sets that, and it lets the microphone win. After 3 s of quiet it is looked at a third as often, and it is off while Folio is hidden. `e2e/listening.spec.ts` plays into a microphone that follows these rules.
- **Draw once.** Pages are drawn at the size they are shown and then reused (memory and disk cache). Don't draw the same page twice at the same size.
- **Network.** Make few requests and batch them; nothing is sent in the background except sync, which runs only while the app is open.

Measured with `web/perf/battery.mjs`, per minute, before → after (two rounds, on a computer with a 240 Hz screen; an iPad refreshes 60 or 120 times a second, so animations cost it less to begin with):

| Doing | Requests | Timers | Processor time, whole browser |
|---|---|---|---|
| Reading or in the library, nothing touched | 8–11 → 1–2 | 8–11 → 1–2 | about 0.3 s, mostly the browser itself |
| Hidden | 1 → 0 | 9 → 1 or fewer | about 0.15 s, the browser itself |
| Auto-scroll | | 12 → 490 | 57–71 s → 1.8–2.4 s |
| Metronome at 88 BPM | | 2,500 → 200 | 7–8 s → 1 s |
| Metronome stopped | | | sound left on → off |
| Polyrhythm trainer | | 2,700 → 5,000 | 44–47 s → 11–14 s |
| Turning pages by camera / microphone | | the same | 4.5–5.7 → 3–3.3 s / 2–2.2 → 1.7 s |
| Hidden, with the camera / microphone turned on | | 840 / 1,210 → 0 | 1.9–2.6 / 1 s and left on → 0.1 s and off |

What a person's own actions cost, in processor time of the whole browser, before → after (`ONLY=everyday`, averages of three rounds with old and new side by side). The iPad column has the older version saving JPEG too, as Safari always did:

| Doing | iPad (saving JPEG before too) | Chrome, Edge (saving WebP before, one round) |
|---|---|---|
| Look at a score for 4 s and go back | 1,079 → 1,008 ms | 1,275 → 963 ms |
| Turn a page, 2.5 s apart | 355 → 355 ms | 694 → 356 ms |
| Leaf through, 0.25 s apart, each page | 53 → 34 ms | 98 → 25 ms |
| Turn a page after 65 s on it | 657 → 631 ms | 927 → 699 ms |

## 4. Interface: clear, visible, sharp

Folio is used on a music stand, at arm's length, often in poor light, by someone whose hands are busy.

**Sharp, never blurry.**
- Every canvas has exactly the pixels it covers on the screen (`readerPicture` in `engine/pixelSize.ts`). Never let CSS scale a bitmap, up **or down**: a browser shrinks a picture in a hurry, which leaves ties and slurs jagged and staff lines uneven. (Desktop screens at 1× are the one exception: they get 2 for 1.)
- Pages under 1,100 px wide, such as two side by side on an iPad, are drawn twice as large and halved in the drawing worker with high-quality smoothing. Thin curves come out smooth that way.
- Nothing may take a pixel from a page's box: a line between pages is laid over them, never a border.
- The size drawn ahead must be the size shown, to the pixel, or every page is drawn twice: both come from `pageRoom` in `engine/enginePool.ts`.
- Keep within the 12-megapixel canvas limit on iPad (`computeClampedPixelSize`). Above that, Safari shows a blank canvas.
- After zooming, in or out, draw the page again at the new size. A zoomed old bitmap may show only while the new one draws.
- **Zooming waits for nothing it can do earlier.**
  - The pages are read while the fingers still pinch (`prepareZoom`), and drawn in the same moment the fingers lift (`settleAt` in `ReaderView.tsx`). Only a wheel or trackpad, which never says it has ended, is given 80 ms.
  - The worker that read a page keeps it read (commands and unpacked scans, 40 MB at most, for a minute) and gets every next drawing of it. Other work goes to other workers (`freeWorker` in `engine/pageDrawPool.ts`).
  - A black-and-white scan is never unpacked whole for a part of it: `engine/largeScans.ts` writes out only the pixels seen, looked up 8 to 16 at a time. Enlarged, it must look exactly as PDF.js draws it: compare screenshots of old and new pixel by pixel when changing it.
- **Zoomed in far, only what is on the screen is drawn** (`engine/pagePart.ts`). Past 10 megapixels for all pages up together, a page keeps its ordinary picture and ink, and the part on the screen, with a quarter of a screen around it, lies over them in the screen's own pixels (`SharpPart.tsx`, a second `InkLayers.tsx`, and the canvas under the pen). So notes and ink are sharp at any zoom, for no more memory. A new part starts from what is already drawn of it, never from blank, and never changes while the pen is down. While a pinch shrinks the page the part stays as it is, as the page is still laid out at its old size: all that comes into view would be hundreds of megapixels. Anything drawn on a page works in the page's own pixels, shifted to the part. `e2e/zoom.spec.ts` checks it.
- **Memory has a limit.** An iPad closes a page that takes too much, and all of iPadOS may freeze first (it did: four scores held 1.7 GB of page pictures, and pinching out from 15× made 0.9 GB of canvases at once). `e2e/memory.spec.ts` counts it.
  - All open scores together keep at most 256 MB of page pictures (`PICTURE_BUDGET` in `engine/pdfRenderer.ts`; 512 MB where the browser says there is plenty). No more is drawn ahead than fits. A closed score keeps only the pages it opens on.
  - No canvas over 16.8 megapixels (`CANVAS_PIXELS` in `engine/pagePart.ts`), wherever it is made: an iPad draws nothing on it and gives no error. PDF.js unpacks a scan whole on to one, so a page scanned at 1,200 dpi (154 megapixels) was white on every iPad and fine on a computer. `engine/largeScans.ts` averages such scans straight from memory, only the part shown, and all black-and-white scans, those stored as masks too. `e2e/scans.spec.ts` checks it with canvases limited as on an iPad: use its `likeAnIPad` for anything that makes a canvas from a file.
  - A canvas gives its memory back as it leaves the page: use `hooks/useCanvas.ts`. Safari otherwise holds on to it for a while.
  - Nothing that paints (a canvas, a background, a shadow, a clip, a blend) is laid out larger than about a screen. Something that has to look larger is enlarged with a transform.
- The pages can be enlarged until one is eight times its width when it has the screen to itself, however many are up (`maxZoomFor`). The further in, the finer the pen is followed and saved.
- Icons are vectors (lucide-react or SVG), never bitmaps. Text is real text, never part of an image.
- A saved low-resolution picture may show only until the sharp page arrives, never in its place.
- Ink never changes as the pen lifts. A pen reports pressure 0 as it lands and lifts: that is its lightest touch, not a pen without pressure (`engine/penPressure.ts`). What is saved of a stroke keeps its thickness as well as its path (`simplifyInk`).
- One pen stroke is one even layer, however often it crosses itself. Safari paints a line of more than 256 points in pieces (WebKit bug 223799), and see-through pieces darken where they overlap, so see-through ink goes on solid on a spare canvas and is laid down once (`drawStrokesOnCtx` in `engine/inkRenderer.ts`). What erasing leaves of a stroke keeps `partOf`, so it stays one layer.

**Visible.**
- Text contrast is at least 4.5:1, and 3:1 for large text, icons and control borders (WCAG AA). Check both the light and the dark theme, and the colour themes in `themes/`.
- Colours come from the theme tokens in `index.css` (`var(--text-primary)`, `var(--accent)` and so on), never fixed colours that break in another theme.
- Never use colour alone to show a state. Add an icon, a label or a shape.
- Body text is at least 14 px, and controls at least 12 px. Nothing important is grey on grey.
- The keyboard on iPad never covers the field being typed in, or its results. Toolbars stay clear of the iPad's safe areas (`env(safe-area-inset-*)`).

**Marked scores.** The score opened last, favorites and recently played scores have a colored border in the library and a colored tile on the overview (`services/scoreMarks.ts`).
- Every theme has its own three colors, taken from its own accent and picture, at least 3:1 against its cards and clearly apart from each other (`themes/themes.test.ts` checks it). They stay quiet: a 1 px line, with a soft edge for last opened and favorites only. The music on the cover comes first. The border never says it alone: there is a "Last opened" label, a star or a clock too.
- A mark must tell people something new. On the Recently Played shelf only favorites are marked: its heading already says the rest.
- A score with two marks is split corner to corner, in the library and on the overview. (Last opened is always recent too, so that pair counts as last opened.)
- Each mark can be switched off in the Themes window, or given a color of one's own. A color too faint for the theme is made lighter or darker until it has 3:1 (`markColorOn` in `themes/themes.ts`).

**Recordings** (`RecordingPanel.tsx`, `services/youtube.ts`, `services/youtubePlayer.ts`).
- Nothing is asked of YouTube until someone opens the recordings of a score, and closing them removes the player, and its sound, at once.
- The player lies beside the pages or above them, whichever keeps the pages larger (`recordingPlace` in `engine/enginePool.ts`), and never over a note. Turning the iPad moves it without loading it again. The tools under the pages stay clear of it (`--reader-side`).
- YouTube asks for at least 200 × 200 pixels, nothing over the player, and a referrer. Don't hide the picture while it plays.
- A band to play with is for listening, so play-alongs and backing tracks start with a small player, at YouTube's smallest size, and performances with a large one. Each choice is kept on the device. The small one is offered only where it gives the pages more room: not above them on a wide screen, where 200 points is the least anyway.
- **Start Over** and **Repeat All** are one tap, as hands are on the instrument. Without a part marked, Repeat plays the whole recording again when the player says it is over; with A and B it repeats that part. It is kept with the recording, on or off, like the part. Opening a recording never starts it: with a part to repeat, it goes to A when it is first played.
- Minimized, the video pauses, as YouTube allows none to play out of sight, and the pages get its room. The player is kept and not loaded again, so it comes back where it was. In full screen the button for that stands beside the one that ends it, in the strip the pages leave free anyway (`clearOfExit`).
- YouTube's script isn't loaded, as it would run beside the library and its keys: Folio sends the player the same messages itself. The player says where it is; Folio never asks on a timer. Repeating a part takes one timer, set for its end.
- A press on the player leaves the keyboard with it, and a pedal is a keyboard, so Folio takes it back as soon as the player has done what was asked.
- Page turning by sound rests while a recording plays.
- Only a video's id is kept, never the link. Whatever comes from a friend, a backup or another device goes through `cleanRecordings`.
- Importing a backup again gives the scores already there the recordings they don't have yet, by video. Nothing else on them changes: not their names, notes, or the parts marked to repeat (`addScoreRecordings` in `storage/db.ts`).

**Themes with a picture** (`themes/scenes.ts`, `themes/scenicThemes.ts`).
- A picture must look like the real thing at a glance. If it can't (a violin, a grand piano), leave the theme out.
- The picture is a still vector drawing under 80 KB, in one fixed layer behind the library. It never moves, animates or repaints while scrolling, and it is never behind the music in the reader.
- The drawings load only when a theme with a picture is chosen or the Themes window is open, and the window draws none while its list scrolls. The chosen one is kept on the device, so the first paint has it.
- Words never sit on the picture. They get a plate in the theme's color (`on-scene`), so their contrast doesn't depend on what is drawn there.

**Easy to hit and to understand.**
- Everything in a list can be reached by scrolling down. Don't hide items off to the side.
- Nothing can be done only by holding or right-clicking: those are shortcuts to something with a visible button. Tags and playlists have **Edit** beside their rows (`LabelsModal.tsx`): one for each row, never another inside a chosen chip.
- Tags wrap into rows, from A to Z. With many, the most used ones show first, and Show All shows the rest and is remembered.
- Setting something up for a whole score takes one start, not steps for every page. Folio learns page turns while the piece is played (`LearnTurnsBar.tsx`).
- **A window's X is always in view.** Every window starts with `WindowHeader.tsx`, and only the part under it scrolls (`.folio-window-body`). A window is never taller than `--window-height`, the part of the screen that can be seen: use that or `dvh`, never `vh`, which on a phone counts the space behind the browser's own bars. When the on-screen keyboard comes up, `services/windowFit.ts` keeps the window above it. `e2e/windows.spec.ts` checks every window on a phone, upright and on its side.
- A window with several lists or a search keeps one height, so its buttons don't move under a finger.
- Touch targets are at least 44 × 44 pt, with space between neighbours. Page-turn zones split the screen half and half.
- In full screen nothing that stays on screen lies over a page. The pages leave a corner free for the button that ends it, at the side or the top, whichever keeps them larger (`clearOfExit` in `engine/enginePool.ts`). That is worked out for the layout, never at a page turn, so pages drawn ahead keep their size. The reader is already below the status bar there: don't add `--safe-top` again inside it.
- With the toolbar there, the arrows beside the pages and the full-screen button cover none of them either: where fewer than 56 points are free they are slim tabs at the edge of the stage, still 44 points wide to a finger (`TurnArrow.tsx`).
- Every icon-only button has an `aria-label` and a tooltip (`title`) that says what it does.
- Feedback comes within 100 ms: a button looks pressed, the change shows, or progress appears.
- Keep things where people expect them: Back is top left in the reader, and an action's name matches what it does.
- Destructive actions ask first or can be undone, and say what will be lost. Errors say what happened and what to do, in plain words, with no codes or stack traces.
- The same input works the same way everywhere. Esc closes the top window. On a computer, the mouse's Back button, the keyboard's Back key and Alt+← go back (close the top window, leave the score, or leave an IMSLP preview). Forward and Alt+→ go back into the score you just left, on the page you left. The arrows, Page Up/Down and Space turn pages.
- Every control can be reached by keyboard, with a visible focus ring (`:focus-visible`). Windows are `<dialog>` elements, so focus stays inside them and returns afterwards.

**Nothing can lock the screen.** Whatever covers the screen for something passing (a drag, a hold, a gesture) must also go away when its end is never reported. iPadOS can cancel a drag without a word.
- Files are dropped through `useFileDrop` (`components/useFileDrop.ts`): it shows "Drop…" for files only, never for text or pictures dragged from the page, and a press, a key, leaving the app or 1.5 s of silence ends it.
- A new press always counts, whatever is thought to be under way: never ignore one because the last was not seen to end (the overview beside the library went dead that way).
- On touch screens nothing in the library can be selected as text, so a finger resting there doesn't start a drag. Fields still can.

**One order everywhere.** What is said about an order follows the same rules as the sorting: the overview files Étude under E because the list does (`utils/titleLetter.ts`).

**Calm and tidy.**
- Content doesn't jump: reserve space for pictures and lists before they load. A page turn never shifts the toolbar.
- Motion is short (≤ 200 ms) and helps show what changed; a page turn itself is instant. Honour `prefers-reduced-motion` in any new animation (see gaps below).
- Use one spacing scale, one corner radius per kind of surface, and the existing button styles. Match the screens around the change rather than adding a new style.

## 5. Checking a change

Run these in `web/` before every commit:

```powershell
npx tsc -b
npx vitest run
npx vite build
npx playwright test   # every feature, then the time budgets, on the built app (about 4 minutes)
```

GitHub runs the same tests, and the Rust core's, on every push to `main`. If one fails, the new version does not go live.

**The tests are the standard.** What no test checks will break one day without anyone noticing, so:

- **Every feature has a test** that uses it as a person would: press, type, draw, then look at what is on screen *and* at what was saved, also after a restart. `npm run test:coverage` lists the code no browser test runs.
- **Every fixed bug gets a test** that fails without the fix. Run it against the old code once to see it fail.
- **Every time budget above that can be tested is tested**, in `e2e/speed.spec.ts`: turning pages, zooming, opening, going back, search, windows, scrolling, starting, and doing nothing at rest. A new budget gets a line there. Don't widen a limit to make a test pass: find out what became slow.
- **A new test has to be able to fail.** Break the feature on purpose, see the test fail, and put it back.
- A gap found while writing a test, and not fixed at once, is written as `test.fail` with the reason, and listed under Known gaps.
- Tests reach no real service. The browser in them can't look up any address but this computer's. IMSLP's answers are made up, Dropbox is `services/sync/fakeClouds.ts`, and friends and sharing talk to the server's real code with its database in memory (`web/server/memoryServer.ts`).

| What | Where, in `web/` |
|---|---|
| Rules and calculations; the friends, sharing and IMSLP server code | `src/**/*.test.ts`, `server/*.test.ts` |
| Reading: turns, touch, ink, auto-scroll, full screen, start | `e2e/reader.spec.ts`, `layouts`, `zoom`, `returning` |
| How much picture memory is held, zoomed in and over several scores | `e2e/memory.spec.ts` |
| Scans too large for an iPad's canvas | `e2e/scans.spec.ts`, `src/engine/largeScans.test.ts` |
| Undo, stamps, text, jump buttons, hiding marks, PDF export | `e2e/marks.spec.ts` |
| Library: search, sort, details, favorites, selecting, deleting | `e2e/library.spec.ts` (tags, playlists and themes: `reader`) |
| Backup, friends, sync, IMSLP, no network | `e2e/friends.spec.ts`, `sync`, `imslp`, `offline` |
| Recordings: adding, playing, starting over, repeating and keeping that, small and large, minimizing, pedals, where the player goes | `e2e/recordings.spec.ts` (YouTube is `e2e/fakeYouTube.ts`) |
| Metronome, practice notes, turning by sound, sound and camera off | `e2e/practice.spec.ts`, `listening`, `battery` |
| Every window can be closed, and every control in it has a name | `e2e/windows.spec.ts` |
| Which drawing worker gets what | `src/engine/pageDrawPool.test.ts` |
| Time budgets | `e2e/speed.spec.ts` |

Also check that the built app contains no local API address: `Select-String -Path dist/assets/index-*.js -Pattern '127.0.0.1:8787'` must find nothing.

For anything that affects speed (opening, turning pages, going back, drawing, the library, sync):

1. Run the benchmark before and after the change, on the same machine, with the same library. See `web/perf/README.md`.
2. Run it at full speed and with `THROTTLE=4` (a slow iPad's CPU).
3. Run each at least twice. Compare the longest frame and long tasks, not only averages.
4. Put the before and after numbers in the commit message.

For anything that runs by itself (a timer, an animation, sound, camera, requests), also run `node perf/battery.mjs <file.pdf>` before and after. `e2e/battery.spec.ts` checks that sound, camera and microphone go off.

For anything that changes the interface:

1. Look at it at iPad size (820 × 1180, portrait and landscape) and at desktop size, in the light and the dark theme.
2. Zoom into a screenshot: staff lines and text must be sharp, and nothing may be cut off, overlapping or covered by the keyboard.
3. Use it by touch, by mouse and by keyboard alone.
4. Check contrast of any new colour against its background.

Reader behaviour that can be tested in Chrome gets a Playwright test in `web/e2e/` (see `reader.spec.ts` for helpers that simulate pen, touch and mouse buttons).

## 6. Known gaps

Fix these when you are working nearby.

- Many buttons and fields inside windows are 24 to 38 pt high on a touch screen, under the 44 pt above: most in the metronome, layout, text label and jump button windows. The X of every window is 44 pt, and tested.
- Recordings were tried with YouTube's real player in Chrome, not on an iPad. On an iPhone or iPad, turning by sound being on may make a recording quieter, as Safari does with any sound while the microphone is in use.
- The tests check hands-free turning by camera only for switching the camera off, not that a tilt or blink turns the page. Google Drive sync is tested below the interface, not in the browser.

- At 4× slower CPU, the Themes window takes 270–290 ms to open over a library of 100 scores (205 ms before it had pictures), and Tags & Playlists about 90 ms (worst 144).
- A score's PDF is still unpacked from storage and copied for the drawing workers on the main thread, once after opening: two tasks of about 40 ms each for a large file at 4× slower CPU. The workers could read it from storage themselves.
- New animations don't yet check `prefers-reduced-motion`.
- The first turn after opening a heavy score that was never opened before can take up to about 260 ms while workers start.
- A score opened before its first pages are saved is still drawn from scratch: when it is opened within moments of arriving, or in the first minutes after a restore or a big sync, before the library has been prepared. That takes 0.1–1.4 s, and 1–5 s for heavy scans, inside PDF.js's inline-image painting (`paintInlineImageXObject`).
- With 1,500 scores and a CPU slowed 4×, the live library is ready 0.8–1.2 s after the start (its picture shows after 0.3–0.5 s), the first letter of a search and clearing it take 100–230 ms, a new sort 85–170 ms, and the longest frame of a very fast scroll is 84–150 ms (three rounds).
- If the benchmark ever says `-1` (a page that never appeared), it is a bug, not noise: the two found so far were (a draw cancelled while a page waited for it, and a picture that arrived just before the page looked for it).
- The benchmark's slow CPU setting slows the page's main thread, not the drawing workers, so it flatters scores that still have to be drawn.
- The very first start, and the first after an update or on a new screen size, has no picture of the library yet. After a restart of the browser, reading the app's files from disk comes on top.
- The first open of a visit pays one-time costs of about 150–250 ms: the reader's code running for the first time, and the GPU setting up its first page drawing. The benchmark reports it on its own line.
- At 4× slower CPU, opening two pages side by side takes 110–129 ms, a little over the limit. It took 108–114 ms before the pages were drawn finer, which is within the spread between runs.
- At 4× slower CPU, going back to the library has one main-thread task of about 80 ms, about 20 ms at full speed. It was there before the saving order changed.
- Turning pages by sound was tested with made-up piano music, quiet, noisy, faster, slower and uneven, into a stand-in microphone. A real iPad and a real instrument haven't been tried. When a page's ending comes earlier on the same page, Folio says it may turn early.
- The memory limits were measured in Chrome, sized as a 13-inch iPad. Safari's own use on a real iPad hasn't been measured.
- Pictures emptied while an iPad is off are only imitated in the tests (Chrome keeps its own). A real iPad left off for hours hasn't been tried.
- The first zoom into a page waits for the page to be read if the pinch is shorter than that takes: a 1,200 dpi scan (154 megapixels) is sharp 0.6–0.7 s after it, and 0.05–0.08 s after every zoom from then on. Color scans over 40 MB unpacked (600 dpi) aren't kept, so they are read again for each zoom. A move of more than a quarter of a screen in one go shows softer notes at the edge for a moment.
- Scans too large for an iPad were tried in Chrome with canvases limited as on an iPad, not on one.
- Apple Pencil, Safari and the feel on a real iPad can't be tested automatically. Check them by hand.
