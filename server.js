import express from 'express';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PUBLIC_ROOT_FILES = new Map([
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/404.html', { file: '404.html', type: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/manifest.json', { file: 'manifest.json', type: 'application/manifest+json; charset=utf-8', cache: 'no-cache' }],
  ['/sw.js', { file: 'sw.js', type: 'application/javascript; charset=utf-8', cache: 'no-cache' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml', cache: 'public, max-age=3600' }],
  ['/icons.svg', { file: 'icons.svg', type: 'image/svg+xml', cache: 'public, max-age=3600' }],
  ['/apple-touch-icon.png', { file: 'apple-touch-icon.png', type: 'image/png', cache: 'public, max-age=86400' }],
  ['/pwa-192x192.png', { file: 'pwa-192x192.png', type: 'image/png', cache: 'public, max-age=86400' }],
  ['/pwa-512x512.png', { file: 'pwa-512x512.png', type: 'image/png', cache: 'public, max-age=86400' }],
  ['/pwa-maskable-512x512.png', { file: 'pwa-maskable-512x512.png', type: 'image/png', cache: 'public, max-age=86400' }],
  // Deduplicated single WASM copy served under both legacy /sql-wasm.wasm and /assets/sql-wasm-DfANybxk.wasm
  ['/sql-wasm.wasm', { file: 'assets/sql-wasm-DfANybxk.wasm', type: 'application/wasm', cache: 'public, max-age=86400' }],
]);

export function createApp(rootDir = __dirname) {
  const app = express();
  app.disable('x-powered-by');

  const assetsDir = path.join(rootDir, 'assets');
  const indexHtmlPath = path.join(rootDir, 'index.html');

  app.use(
    '/assets',
    express.static(assetsDir, {
      dotfiles: 'ignore',
      index: false,
      fallthrough: false,
      setHeaders(res, filePath) {
        if (filePath.endsWith('.wasm')) {
          res.setHeader('Content-Type', 'application/wasm');
        }
      },
    }),
  );

  // Handle missing files under /assets cleanly with 404
  app.use('/assets', (_err, _req, res, _next) => {
    res.status(404).type('text/plain').send('Not Found');
  });

  const sendRootFile = (res, filePath) => {
    res.sendFile(filePath, { dotfiles: 'allow' });
  };

  app.get('/', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('text/html; charset=utf-8');
    sendRootFile(res, indexHtmlPath);
  });

  for (const [routePath, meta] of PUBLIC_ROOT_FILES.entries()) {
    app.get(routePath, (_req, res) => {
      res.setHeader('Cache-Control', meta.cache);
      res.type(meta.type);
      sendRootFile(res, path.join(rootDir, meta.file));
    });
  }

  // SPA fallback matching _redirects (`/* /index.html 200`) for navigation routes,
  // while keeping non-HTML file requests (e.g., server.js, package.json, missing .js/.wasm) and dot-paths as 404.
  app.use((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }
    if (req.path.split('/').some((seg) => seg.startsWith('.'))) {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }
    const ext = path.extname(req.path);
    if (ext && ext !== '.html') {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.type('text/html; charset=utf-8');
    sendRootFile(res, indexHtmlPath);
  });

  return app;
}

const isMainModule =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMainModule) {
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = '0.0.0.0';
  const app = createApp(__dirname);
  app.listen(PORT, HOST, () => {
    console.log(`Server listening on http://${HOST}:${PORT}`);
  });
}
