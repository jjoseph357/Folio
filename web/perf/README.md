# Speed benchmark

`bench.mjs` measures what the speed standard (`docs/SPEED_AND_UI_STANDARD.md`) promises: opening a score, turning pages, and going back to the library, in a real library at iPad size (820 × 1180, 2× pixels, touch).

It runs a headless Chrome of its own with a new, empty profile in the system temp folder. It blocks the internet (the API, IMSLP, Dropbox and Google), imports the library you give it, and deletes the profile when it finishes, even after an error. Your own browser and its data are never touched.

## Running it

You need a Folio backup file (`.foliolib`, from Library → Backup) with real scores in it. Keep it outside the repository: it holds your own scores and markings. PDFs work too: give one or more instead (`node perf/bench.mjs a.pdf b.pdf`), and they are imported as scores.

```powershell
cd web
npx vite build
npx vite preview --port 4173 --strictPort
```

Then, in another terminal:

```powershell
cd web
node perf/bench.mjs "D:\path\to\library.foliolib"
```

```powershell
$env:THROTTLE = "4"; node perf/bench.mjs "D:\path\to\library.foliolib"; Remove-Item Env:THROTTLE
```

Stop the preview server when you are done.

Settings are environment variables:

| Variable | Default | What it does |
|---|---|---|
| `APP` | `http://localhost:4173/` | the app to test |
| `THROTTLE` | `1` | slows the CPU down this many times; `4` is about a slow iPad |
| `COUNT` | `8` | how many scores to open (the first ones by title) |
| `WAIT` | `0` | seconds to stay on the library first, while Folio saves each score's opening pages in the background |
| `WARMUP` | on | `0` skips the warm-up: by default one score (the library's last) is opened first and reported on its own line |
| `REOPEN` | off | also opens each score again in the same visit, then after a reload (saved pages) |
| `SEARCH` | off | opens each score from a search instead: scores past the first two screens are found by typing part of the title (a letter every 90 ms), then tapped (a press, then a tap 90 ms later) |
| `PAUSE` | `800` | with `SEARCH`: milliseconds between the last letter and the tap |
| `START` | off | only measures starting the app, this many times: first paint, cards and covers seen (in the picture of the library or the live one), and the live library ready |
| `UNSAVED` | off | starts with no opening pages saved, as after a sync or a restore from backup |
| `PAGES` | `1` | how many pages every score shows at once; with more than one, the saved pages start afresh, so add `WAIT` |
| `LANDSCAPE` | off | the iPad on its side (1180 × 820) |
| `TRACE` | off | `open:2` or `back:2` saves a DevTools trace of opening, or of going back from, score #2 (counting from 0) |
| `CHROME` | found | the Chrome or Chromium to use |
| `PORT` | `9381` | the DevTools port for that Chrome |

## Reading the numbers

All times are in milliseconds from the tap.

- **open: on screen / picture / sharp**: the reader appears, every page shows a picture (saved or drawn), and every page is drawn at full size. The first line says how many pages are saved. A score with nothing saved yet (just imported) shows its picture only once it is drawn, so use `WAIT` or `REOPEN` to measure everyday opening. `-1` means it hadn't happened after 15 s: that is a bug to find, not noise. With `SEARCH`, times count from the tap, which follows a 90 ms press (a score starts getting ready at the press).
- **first open of the visit**: the warm-up open. It also pays one-time costs: the reader's code running for the first time, and the GPU setting up its first page drawing (about 150–250 ms here). A browser keeps the GPU part between visits, but the benchmark's new profile doesn't, so this line is counted apart from the others.
- **turns every 0.7 s**: a player's pace. *moved* is when the new page number was on screen, *picture* when its picture showed, *sharp* when it was drawn at full size, and *longest frame* the longest gap between frames during the turn. The longest frame should stay at or under 33 ms.
- **turns every 0.12 s**: someone paging through quickly. Pictures may lag here, but frames must not.
- **back**: when the library was on screen, the first frame gaps, and any main-thread tasks over 50 ms (there should be none).
- **median / worst**: the summary to compare before and after a change.

Compare runs only on the same machine, with the same library and the same `THROTTLE`. Run each at least twice, because opening times for scores never opened before vary from run to run. Put the before and after numbers in the commit message.

A trace opens in Chrome DevTools → Performance → Load profile. It shows what each thread, the page-drawing workers included, was doing.

## Battery

`battery.mjs` leaves Folio alone in each kind of use (library, hidden, reading, metronome, polyrhythm trainer, auto-scroll, camera and microphone turning) and counts what it does by itself per minute: server requests, timers, main-thread time, processor time of the whole browser (page, workers, drawing, sound, camera), and what is still on. It takes any PDF, or several, and about six minutes. The lines named `everyday` and `slow pages` count what a person's own actions cost instead: looking at a score and going back, scrolling the library, turning pages at a player's pace, leafing through, and turning after more than a minute on a page. They give processor time per action.

It answers the server's requests itself, so it needs a build made for that. Build it outside `dist`, which must stay the real one:

```powershell
$env:VITE_API_BASE = "https://folio-api.test"; npx vite build --outDir D:\temp\folio-battery --emptyOutDir; Remove-Item Env:VITE_API_BASE
npx vite preview --outDir D:\temp\folio-battery --port 4173 --strictPort
node perf/battery.mjs D:\path\to\score.pdf
```

`SECS` is how long each line is measured (60), and `ONLY` measures just the lines with that in their name (`ONLY=metronome`, `ONLY=everyday`). The camera and microphone are Chrome's pretend ones. The hidden page is only told it is hidden, so it shows what Folio stops by itself, not what the browser stops for it. Animations cost more on a computer with a faster screen, so compare builds on the same one.

## Zooming in

`node perf/zoom.mjs <file.pdf> [more.pdf ...]` pinches in and out with two fingers, moves the page about, and says how soon after the fingers lift every page on the screen is sharp (`sharp ms`: a picture with exactly the screen's pixels is up; 0 is before they lifted, or nothing new to draw). `asked+drawn` lists the last round's drawings: the kind (`p`art or whole page for the `r`eader), when it was asked for, counted from the lift, and how long it took. It also gives the longest frame, the long tasks, and how many megapixels the reader's canvases hold.

It serves the build itself, so no server is needed, and it reaches nothing else. To compare, keep a copy of the old `dist` and take turns: `$env:DIST = "D:\temp\old-dist"`. Settings: `DIST` (`dist`), `THROTTLE`, `PAGES` (`1,2`), `ZOOMS` (`2,5,2.5,1.5,1`, pinched to one after another), `ROUNDS` (`3`) and `START` (the page to zoom, `1`).

## Libraries of every size, scores of every kind

`make-library.py` makes test files out of made-up music (it needs Python with `pymupdf` and `pillow`), and `stress.mjs` puts them through everyday use in a new, empty Chrome profile each time. Write the files outside the repository; the largest are over a gigabyte.

```powershell
python perf/make-library.py D:\temp\folio-test library 10 100 500 1500
python perf/make-library.py D:\temp\folio-test files
node perf/stress.mjs library D:\temp\folio-test\made-500.foliolib
node perf/stress.mjs files D:\temp\folio-test\20-photo-12mp.jpg
```

`library` imports each one, then starts the app, searches, sorts, scrolls from end to end, opens scores, turns pages and goes back; then it waits until the scores are prepared and measures the work done while idle (which should be next to nothing, with no drawing workers left). `files` imports each file on its own, opens it, leafs through it and says how much room it takes. `(frame 80)` is the longest frame and `[task 90]` the longest main-thread task, shown when they are over budget; `-1 ms` means it never happened. `THROTTLE`, `APP`, `IDLE`, `PREPARE` (longest wait for preparing, in seconds) and `SHOTS` (a folder for screenshots) are environment variables.
