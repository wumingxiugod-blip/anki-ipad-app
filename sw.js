const CACHE_NAME = 'anki-ipad-v21';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './favicon.svg',
  './icons.svg',
  './apple-touch-icon.png',
  './pwa-192x192.png',
  './pwa-512x512.png',
  './pwa-maskable-512x512.png',
  './assets/index-CDBUcjrH.js',
  './assets/index-5vqCJfDA.css',
  './assets/anki-native-theme.css',
  './assets/sql-wasm-DfANybxk.wasm',
  './assets/vendor/purify.min.js',
  './assets/vendor/katex/katex.min.js',
  './assets/vendor/katex/mhchem.min.js',
  './assets/vendor/katex/katex.min.css',
  './assets/vendor/katex/fonts/KaTeX_AMS-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Caligraphic-Bold.woff2',
  './assets/vendor/katex/fonts/KaTeX_Caligraphic-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Fraktur-Bold.woff2',
  './assets/vendor/katex/fonts/KaTeX_Fraktur-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Main-Bold.woff2',
  './assets/vendor/katex/fonts/KaTeX_Main-BoldItalic.woff2',
  './assets/vendor/katex/fonts/KaTeX_Main-Italic.woff2',
  './assets/vendor/katex/fonts/KaTeX_Main-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Math-BoldItalic.woff2',
  './assets/vendor/katex/fonts/KaTeX_Math-Italic.woff2',
  './assets/vendor/katex/fonts/KaTeX_SansSerif-Bold.woff2',
  './assets/vendor/katex/fonts/KaTeX_SansSerif-Italic.woff2',
  './assets/vendor/katex/fonts/KaTeX_SansSerif-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Script-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Size1-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Size2-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Size3-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Size4-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Typewriter-Regular.woff2',
  './assets/anki-math-renderer.js',
  './assets/anki-sanitizer.js',
  './assets/anki-profiles.js',
  './assets/anki-profile-store.js',
  './assets/anki-preferences.js',
  './assets/anki-tools-dialogs.js',
  './assets/anki-power-features.js',
  './assets/anki-browser-menus.js',
  './assets/anki-fsrs-optimizer.js',
  './assets/anki-complete-suite.js',
  './assets/anki-gdrive-sync.js',
  './assets/anki-io-studio.js',
  './assets/anki-voice-recorder.js',
  './assets/anki-persistence.js',
  './assets/anki-undo-manager.js',
  './assets/anki-export-tools.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // Never intercept cross-origin API calls (e.g. Google OAuth / Drive API)
  if (url.origin !== self.location.origin) {
    return;
  }

  // Skip caching huge raw apkg/colpkg files inside ServiceWorker CacheStorage
  if (url.pathname.endsWith('.apkg') || url.pathname.endsWith('.colpkg')) {
    return;
  }

  // Deduplicated WASM lookup: serve precached assets/sql-wasm-DfANybxk.wasm for /sql-wasm.wasm too
  if (url.pathname.endsWith('/sql-wasm.wasm') || url.pathname.endsWith('/sql-wasm-DfANybxk.wasm')) {
    event.respondWith(
      caches.match('./assets/sql-wasm-DfANybxk.wasm').then((cached) => {
        if (cached) return cached;
        return fetch('./assets/sql-wasm-DfANybxk.wasm').then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put('./assets/sql-wasm-DfANybxk.wasm', copy));
          }
          return res;
        });
      })
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        // Stale-while-revalidate for background updates when online
        fetch(event.request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              caches.open(CACHE_NAME).then((cache) => cache.put(event.request, networkResponse));
            }
          })
          .catch(() => {});
        return cachedResponse;
      }

      return fetch(event.request)
        .then((networkResponse) => {
          if (!networkResponse || networkResponse.status !== 200 || networkResponse.type === 'opaque') {
            return networkResponse;
          }
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
          return networkResponse;
        })
        .catch(() => {
          if (event.request.mode === 'navigate') {
            return caches.match('./index.html') || caches.match('./');
          }
        });
    })
  );
});
