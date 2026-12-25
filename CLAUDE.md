# Folio: notes for coding agents

Folio is a sheet music reader (PWA) for iPad, phones and computers. See `README.md` for what it does and how it is built.

## The standard every change meets

Read `docs/SPEED_AND_UI_STANDARD.md` before changing anything a person sees or waits for. In short:

- **Instant.** Every action shows on the next frame; 100 ms is the hard limit. Page turns, opening a score and going back to the library never stall: no main-thread task over 50 ms while they happen. A change that makes the benchmark worse is a regression, even if it adds a feature.
- **Heavy work off the main thread.** Pages are drawn and encoded in the page-drawing workers (`web/src/engine/pageDrawPool.ts`). Show the saved picture first and sharpen it later. On-screen work goes before prefetch, and prefetch before background work.
- **Battery.** No polling. Stop work when the page is hidden or idle. Draw each page once at the size it is shown, and prefetch only what comes next.
- **Clear and sharp.** Canvases are sized in device pixels (`web/src/engine/pixelSize.ts`); CSS never scales a bitmap up. Text contrast is at least 4.5:1, in the light and dark themes. Use theme tokens, not fixed colours. Touch targets are at least 44 pt. Icon buttons have labels. The same input works the same way everywhere.

For speed work, measure before and after with `web/perf/bench.mjs` (see `web/perf/README.md`), at full speed and with `THROTTLE=4`, twice each. Put the numbers in the commit message.

## Checks before every commit

In `web/`:

```powershell
npx tsc -b
npx vitest run
npx vite build
npx playwright test
```

Also, `dist/assets/index-*.js` must not contain `127.0.0.1:8787` (that would be a local API address built into the live app).

Interface changes: look at iPad size (820 × 1180) and desktop size, in the light and the dark theme, and use them by touch, mouse and keyboard.

Every new feature and every fixed bug gets a test that fails without it (see section 5 of the standard for which file). `npx playwright test library.spec.ts --project app` runs one file; `--project speed --no-deps` runs only the time budgets, which must run alone. Changes in `worker/` also need `npx tsc --noEmit` there.

## Rules

- Commit only the files you changed, by name. Never commit `web/tsconfig.tsbuildinfo`, `.claude/`, or any `.foliolib` library file.
- Stop every process you start (dev servers, Chrome, test runners) by its id, and check that none are left. Leftover processes slow the machine down.
- Tests and benchmarks never reach real services: block the API, IMSLP, Dropbox and Google, and never use real accounts.
- Don't get around IMSLP's own checks (CAPTCHAs, human checks).
- Use the local D1 database (`--local`) for the worker unless told otherwise.
- Pushing to `main` deploys the app to GitHub Pages.
