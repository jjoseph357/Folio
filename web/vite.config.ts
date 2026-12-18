import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

const apiProxy = {
  '/api': {
    target: 'http://127.0.0.1:3001',
    changeOrigin: true,
  },
  '/ws': {
    target: 'ws://127.0.0.1:3001',
    ws: true,
  },
};

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      // Registered by src/services/appUpdate.ts, which also picks a good moment to reload.
      injectRegister: false,
      includeAssets: ['icon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png'],
      manifest: {
        name: 'Folio — Sheet Music Reader',
        short_name: 'Folio',
        description: 'Fast, low-battery Rust-powered sheet music reader and annotator.',
        theme_color: '#000000',
        background_color: '#000000',
        display: 'standalone',
        start_url: './',
        scope: './',
        orientation: 'any',
        icons: [
          {
            src: 'icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: 'icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
        ],
      },
      workbox: {
        // A new version takes over as soon as it has downloaded, instead of waiting until every
        // Folio window is closed (a Home Screen app on iPad is mostly suspended, never closed).
        // src/services/appUpdate.ts then reloads at a moment that can't disturb anything.
        skipWaiting: true,
        clientsClaim: true,
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,svg,wasm,mjs}'],
        globIgnores: ['pdfjs/**'],
        navigateFallbackDenylist: [/\/api\//, /\/ws/, /\/pdfjs\//, /\/privacy\.html$/, /\/terms\.html$/],
        runtimeCaching: [
          {
            urlPattern: /\/pdfjs\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'folio-pdfjs-assets',
              expiration: { maxEntries: 240, maxAgeSeconds: 60 * 60 * 24 * 90 },
            },
          },
        ],
      },
    }),
  ],
  build: {
    target: 'esnext',
  },
  optimizeDeps: {
    exclude: ['pdfjs-dist'],
  },
  server: {
    proxy: apiProxy,
    fs: {
      allow: ['..'],
    },
  },
  preview: {
    proxy: apiProxy,
  },
});
