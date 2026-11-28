import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from './server.js';

function startTestServer() {
  return new Promise((resolve) => {
    const server = http.createServer(createApp());
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}` });
    });
  });
}

test('serves index.html, PNG PWA icons, deduplicated WASM, vendored offline libs, and protects server files', async (t) => {
  const { server, baseUrl } = await startTestServer();
  t.after(() => server.close());

  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type') || '', /text\/html/);
  const homeBody = await home.text();
  assert.match(homeBody, /apple-touch-icon\.png/);
  assert.match(homeBody, /anki-persistence\.js/);
  assert.match(homeBody, /katex\.min\.css/);

  for (const iconPath of ['/apple-touch-icon.png', '/pwa-192x192.png', '/pwa-512x512.png', '/pwa-maskable-512x512.png']) {
    const res = await fetch(`${baseUrl}${iconPath}`);
    assert.equal(res.status, 200, `${iconPath} should return 200`);
    assert.match(res.headers.get('content-type') || '', /image\/png/);
  }

  // Both legacy /sql-wasm.wasm and /assets/sql-wasm-DfANybxk.wasm serve the single deduplicated WASM binary
  const wasm = await fetch(`${baseUrl}/sql-wasm.wasm`);
  assert.equal(wasm.status, 200);
  assert.match(wasm.headers.get('content-type') || '', /application\/wasm/);

  const assetWasm = await fetch(`${baseUrl}/assets/sql-wasm-DfANybxk.wasm`);
  assert.equal(assetWasm.status, 200);
  assert.match(assetWasm.headers.get('content-type') || '', /application\/wasm/);

  // Vendored offline KaTeX & DOMPurify
  const purifyRes = await fetch(`${baseUrl}/assets/vendor/purify.min.js`);
  assert.equal(purifyRes.status, 200);
  const katexRes = await fetch(`${baseUrl}/assets/vendor/katex/katex.min.js`);
  assert.equal(katexRes.status, 200);

  const manifest = await fetch(`${baseUrl}/manifest.json`);
  assert.equal(manifest.status, 200);
  const manifestJson = await manifest.json();
  assert.equal(manifestJson.id, '/');
  assert.equal(manifestJson.display, 'standalone');
  assert.ok(manifestJson.icons.some((i) => i.sizes === '192x192' && i.type === 'image/png'));
  assert.ok(manifestJson.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));

  const spaRoute = await fetch(`${baseUrl}/decks/study`);
  assert.equal(spaRoute.status, 200);
  assert.match(spaRoute.headers.get('content-type') || '', /text\/html/);

  const secretServer = await fetch(`${baseUrl}/server.js`);
  assert.equal(secretServer.status, 404);

  const secretPkg = await fetch(`${baseUrl}/package.json`);
  assert.equal(secretPkg.status, 404);

  const missingAsset = await fetch(`${baseUrl}/assets/does-not-exist.js`);
  assert.equal(missingAsset.status, 404);
});
