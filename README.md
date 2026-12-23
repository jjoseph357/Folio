# Folio

A sheet music reader that runs in the browser and installs as an app on iPad, phones and computers. Scores live on your device and work offline. Live at <https://jjoseph357.github.io/Folio/>.

## What it does

- **Reading.** One to four pages on screen, side by side or stacked; turn one page or a whole spread at a time. **Half-page turns** (with one page on screen) show the top of the next page over the bottom of this one, so you can read across the turn. **Auto-scroll** turns at a pace you set for each score. On a computer, the mouse's **Back** button (or Alt+←) leaves a score for the library and **Forward** (or Alt+→) goes back into it, on the page you left.
- **Repeats.** A custom page order for repeats, plus tappable D.S., D.C. and Coda jump buttons on the page.
- **Hands-free turning** with the camera (tilt your head, look left or right, or blink) or the microphone (the music, a word you choose, or a tap or clap). For the music, tap **Learn My Turns While I Play**, then play and turn the pages as usual: Folio remembers how each page ends and turns it for you from then on. It all runs on the device.
- **Markings.** Pen, highlighter and eraser with Apple Pencil pressure and palm rejection, stickers and text. Export to PDF with the markings.
- **Library.** Favorites, playlists and tags (Edit, beside their rows, adds, renames and deletes them; so does holding or right-clicking one; choose several tags to see the scores that have them all), composer grouping, sorting, accent-insensitive search, duplicate detection, and a metronome with practice notes.
- **Themes.** Plain light and dark colors, and more than 50 themes with a drawn picture behind the library: skies, seas, landscapes, cities, animals, music and old times. The last opened score, favorites and recent scores have a colored border, in the theme's colors or your own, and each can be switched off.
- **IMSLP.** Search the public-domain library and import a score in a few taps. On iPad and iPhone, the Share sheet can also send downloads straight to Folio.
- **Friends.** Share scores with markings intact, and see what friends are playing.
- **Sync between devices** through your own Dropbox or Google Drive: scores, markings, playlists and tags. Folio keeps them in a "Folio Sync" folder there; its server stores none of it. Edits sync a few seconds after you make them and when the app comes back to the front. When two devices change the same score before syncing, the changes are merged: markings, jump buttons and practice entries from both are kept, and where both changed the same thing the later edit wins. An edit beats a delete.
- **Import and backup.** PDFs and images, Google Drive and Dropbox, and backup files you can restore on another device.

## Limits

- **Sync needs the app open.** It runs while Folio is on screen, not in the background. Dropbox stays signed in. Google Drive stays signed in through Folio's server, which swaps Google's sign-in codes using the app's client secret and stores nothing; if that server is down or not set up, Google sign-ins last an hour and Drive sync pauses until you sign in again.
- **On iPad it is a web app, not an App Store app.** Use Safari's **Share → Add to Home Screen**. The Home Screen app keeps its own storage, apart from Safari, so back up before you delete it. iPadOS may also clear website data when the device runs low on space, so keep a recent backup.
- **IMSLP.** Some files sit behind IMSLP's own checks. Folio opens those on IMSLP and doesn't get around them.
- **Tests** cover the pure logic, sync included (against stand-ins for Dropbox and Drive): the TypeScript unit tests and the Rust core's tests. Reader tests drive page turns, half-page turns, ink and auto-scroll in desktop Chrome with simulated pen and touch input. That is not a real iPad: Apple Pencil, Safari and the feel on the device are still checked by hand, as is the rest of the interface.

## How it is built

- **`web/`**: the app. React, TypeScript, Vite and Tailwind CSS, as an installable PWA. PDF.js draws the pages.
- **`crates/folio-core`**: the Rust core, compiled to WebAssembly via **`crates/folio-wasm`**. It handles page spreads and turns, the repeat order and D.S./D.C./Coda jumps, the order in which pages are drawn ahead of time, smoothing and erasing ink strokes, and building PDFs with your markings.
- **`worker/`**: the API that the live site uses. It runs on Cloudflare Workers with a D1 database and handles IMSLP search, friends, presence, sharing and the Share-sheet drop box.
- **`crates/folio-server`**: an older Rust (Axum) version of the API for local development. `npm run dev` proxies `/api` to it on port 3001.

## Development

```powershell
# Rust core tests
cargo test -p folio-core -p folio-server

# Rebuild the WebAssembly engine (only after changing crates/folio-core or folio-wasm)
.\scripts\build-wasm.ps1

# Web app: unit tests, then the dev server (open it from an iPad on the same network)
cd web
npm install
npm test
npm run test:e2e   # reader tests, in your installed Chrome
npm run dev
```

To work against the Cloudflare API locally, run `npx wrangler dev` in `worker/` and build the app with `VITE_API_BASE=http://127.0.0.1:8787`.

Every change keeps to the speed, battery and interface standard in [`docs/SPEED_AND_UI_STANDARD.md`](docs/SPEED_AND_UI_STANDARD.md). [`web/perf/`](web/perf/README.md) has the benchmark that measures it.

Every push to `main` runs the unit tests, builds the app, runs the reader tests on that build and deploys it to GitHub Pages.
