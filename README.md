# Folio — Rust-Powered Sheet Music Reader

A fast, low-battery, offline-first sheet music app built with a shared **Rust core (`folio-core`)** compiled to **WebAssembly (`folio-wasm`)**, a lightweight **Rust server (`folio-server`)** for IMSLP & Friends/Sharing, and an installable **PWA frontend** designed for iPad Pro 12.9" (Apple Pencil) and every desktop/mobile device.

## Architecture

- **`crates/folio-core`**: Pure Rust engine (reusable by WebAssembly and a future Tauri v2 native shell):
  - `navigation`: Multi-page spreads (`1–4` pages on screen), capped `flipStep` (`1..=pagesPerView`), horizontal/vertical spreads, custom repeat/flip-order timelines, and `D.S.`/`D.C.`/`Coda` jump resolution.
  - `prefetch`: Priority pre-render scheduler caching visible spreads, next/previous turns, **and** jump target pages.
  - `ink`: Ramer-Douglas-Peucker stroke simplification, Catmull-Rom curve smoothing, and AABB + segment-distance eraser hit-testing.
  - `pdf_engine`: Image(s) → PDF compilation, lossless vector annotation PDF export (with real PDF Multiply highlighters and optional flip-order flattening), and demo score generation.
- **`crates/folio-wasm`**: `wasm-bindgen` bridge compiling `folio-core` to WebAssembly.
- **`crates/folio-server`**: Axum + WebSocket Rust server (port `3001`) powering:
  - CORS-free **IMSLP search & direct PDF download** (`/api/imslp/*`)
  - **Friends list & live "Currently Playing" presence** (`/api/profile`, `/api/friends`, `/ws`)
  - **Direct in-app score sharing** with preserved annotations, jump buttons, flip timeline, and tags (`/api/shares/*`)
- **`web/`**: Vite + React + TypeScript + Tailwind CSS v4 PWA featuring:
  - Bulletproof PDF.js multi-PDF & image batch upload + prominent 440px Retina sheet music thumbnails
  - Configurable **Recently Played** cache, one-tap **Favorites**, **Playlists**, rich metadata (`composer`, `arranger`, `artist`, `instrumentation`, `tags`, dates), and multi-field search/sort
  - **Visual Custom Flip Order Timeline** with miniature page thumbnails, drag-and-drop reordering, and one-tap page duplication for repeats
  - **Hands-Free Page Turning**: On-device low-battery **Camera gestures** (12 fps) and **Microphone** (offline Tap/Sound Peak + Voice commands)
  - **Google Drive & Dropbox** client-side OAuth 2.0 import & PDF export

## Quick Start

```powershell
# 1. Run all Rust tests (core + server)
cargo test -p folio-core -p folio-server

# 2. Build the Rust WebAssembly engine (only needed after editing crates/folio-core or folio-wasm)
.\scripts\build-wasm.ps1

# 3. Start the Rust backend server (IMSLP + Friends + Score Sharing) on :3001
cargo run -p folio-server

# 4. Start the PWA frontend (in a second terminal; proxied to :3001 and exposed to LAN for iPad)
cd web
npm install
npm run dev
```

## Installing on iPad Pro (or Any Device)

1. Open the app URL in Safari on your iPad Pro.
2. Tap **Share → Add to Home Screen** for a full-screen, offline-capable standalone app with Apple Pencil pressure, palm rejection, and zero idle battery drain.
