import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';
import initSqlJs from 'sql.js';
import JSZip from 'jszip';
import { createApp } from '../../server.js';

function findPreinstalledChromium() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    '/ms-playwright',
    path.join(process.env.HOME || '', '.cache', 'ms-playwright')
  ].filter(Boolean);
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    let entries;
    try { entries = fs.readdirSync(root).sort().reverse(); } catch (_) { continue; }
    for (const dir of entries) {
      if (!dir.startsWith('chromium')) continue;
      const candidates = [
        path.join(root, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        path.join(root, dir, 'chrome-linux', 'chrome'),
        path.join(root, dir, 'chrome-linux64', 'chrome')
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
    }
  }
  return null;
}

async function launchChromium() {
  try {
    return await chromium.launch({ headless: true });
  } catch (err) {
    const fallback = findPreinstalledChromium();
    if (fallback) {
      return await chromium.launch({ headless: true, executablePath: fallback });
    }
    throw err;
  }
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer(createApp());
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function buildFilteredDeckApkgBytes() {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  const nowSec = Math.floor(Date.now() / 1000);
  const colCrt = nowSec - 86400 * 100; // collection created 100 days ago

  db.run(`
    CREATE TABLE col (
      id integer primary key, crt integer not null, mod integer not null,
      scm integer not null, ver integer not null, dty integer not null,
      usn integer not null, ls integer not null, conf text not null,
      models text not null, decks text not null, dconf text not null, tags text not null
    );
    CREATE TABLE notes (
      id integer primary key, guid text not null, mid integer not null,
      mod integer not null, usn integer not null, tags text not null,
      flds text not null, sfld integer not null, csum integer not null,
      flags integer not null, data text not null
    );
    CREATE TABLE cards (
      id integer primary key, nid integer not null, did integer not null,
      ord integer not null, mod integer not null, usn integer not null,
      type integer not null, queue integer not null, due integer not null,
      ivl integer not null, factor integer not null, reps integer not null,
      lapses integer not null, left integer not null, odue integer not null,
      odid integer not null, flags integer not null, data text not null
    );
    CREATE TABLE revlog (
      id integer primary key, cid integer not null, usn integer not null,
      ease integer not null, ivl integer not null, lastIvl integer not null,
      factor integer not null, time integer not null, type integer not null
    );
  `);

  const origDeckId = 1700000001001;
  const filteredDeckId = 1700000009999;
  const missingOrigDeckId = 1700000008888;
  const mid = 1700000002001;

  const models = {
    [String(mid)]: {
      id: mid,
      name: 'Basic',
      type: 0,
      flds: [{ name: 'Front', ord: 0 }, { name: 'Back', ord: 1 }],
      tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' }],
      css: '.card { font-size: 20px; }'
    }
  };
  const decks = {
    [String(origDeckId)]: { id: origDeckId, name: '目標原牌組', desc: '', dyn: 0 },
    [String(filteredDeckId)]: { id: filteredDeckId, name: '臨時篩選牌組', desc: '', dyn: 1 }
  };

  db.run(
    'INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, -1, 0, ?, ?, ?, ?, ?)',
    [colCrt, nowSec, nowSec * 1000, '{}', JSON.stringify(models), JSON.stringify(decks), '{}', '{}']
  );

  // Note 1: Card inside filtered deck with valid odid -> should restore to origDeckId, due from odue=115, queue=2 (from type=2)
  db.run(
    'INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, 0, 0, ?)',
    [1700000010001, 'guid_filtered_restore_1', mid, nowSec, ' filtered ', '篩選卡1\x1f答案1', '篩選卡1', '']
  );
  db.run(
    'INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, 2, 1, 999999, 12, 2500, 4, 0, 0, 115, ?, 0, ?)',
    [1700000020001, 1700000010001, filteredDeckId, nowSec, origDeckId, '']
  );

  // Note 2: Card with odid pointing to a non-existent deck -> must fall back to original did (filteredDeckId)
  db.run(
    'INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, 0, 0, ?)',
    [1700000010002, 'guid_filtered_fallback_2', mid, nowSec, ' filtered ', '篩選卡2\x1f答案2', '篩選卡2', '']
  );
  db.run(
    'INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, 2, 2, 105, 8, 2500, 2, 0, 0, 110, ?, 0, ?)',
    [1700000020002, 1700000010002, filteredDeckId, nowSec, missingOrigDeckId, '']
  );

  const sqliteBytes = db.export();
  db.close();

  const zip = new JSZip();
  zip.file('collection.anki21', sqliteBytes);
  zip.file('media', '{}');
  const buf = await zip.generateAsync({ type: 'uint8array' });
  return { bytes: Array.from(buf), colCrt, origDeckId, filteredDeckId };
}

async function run() {
  const { server, baseUrl } = await startServer();
  const browser = await launchChromium();
  const consoleErrors = [];
  const pageErrors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
    const page = await context.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(
      () => Boolean(window.__ANKI_DB__ && window.__ANKI_EXPORT_APKG__ && window.__ANKI_IMPORT_APKG__ && window.__ANKI_PHASE5__),
      null,
      { timeout: 15000 }
    );

    // -----------------------------------------------------------------------
    // 1. P4 + 1.1 Round-trip with spaced filename, URL-encoded, HTML-entity image,
    //    duplicate GUID merge, selected-note .apkg, non-ZIP guard, & blob leak check
    // -----------------------------------------------------------------------
    const roundTripRes = await page.evaluate(async () => {
      const db = window.__ANKI_DB__;
      await db.decks.clear(); await db.models.clear(); await db.notes.clear();
      await db.cards.clear(); await db.reviewLogs.clear(); await db.media.clear();

      // Rule 5 memory check: creating image/audio object URLs must NOT accumulate in export blob registry
      const dummyImgUrl = URL.createObjectURL(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
      const dummyAudUrl = URL.createObjectURL(new Blob([new Uint8Array([4, 5, 6])], { type: 'audio/mpeg' }));
      const trackedAfterMedia = window.__ANKI_PHASE1__.getTrackedExportBlobCount();
      URL.revokeObjectURL(dummyImgUrl);
      URL.revokeObjectURL(dummyAudUrl);

      const now = Date.now();
      const nowSec = Math.floor(now / 1000);
      const deckId = now;
      const basicMid = now + 1;
      const clozeMid = now + 2;
      const n1Id = now + 10;
      const n2Id = now + 20;

      await db.decks.put({ id: deckId, name: 'E2E 驗證牌組', description: 'automated round-trip', createdAt: nowSec });
      await db.models.bulkPut([
        { id: basicMid, name: 'Basic', type: 0, flds: [{ name: 'Front', ord: 0 }, { name: 'Back', ord: 1 }], tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' }], css: '.card{font-size:20px;}' },
        { id: clozeMid, name: 'Cloze', type: 1, flds: [{ name: 'Text', ord: 0 }, { name: 'Extra', ord: 1 }], tmpls: [{ name: 'Cloze', ord: 0, qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>{{Extra}}' }], css: '.card{font-size:20px;}' }
      ]);
      await db.notes.bulkPut([
        {
          id: n1Id,
          mid: basicMid,
          guid: 'guid_e2e_spaced_001',
          flds: [
            '題目 <img src="測試 圖片.png"> <img src="photo%20two.png"> <img src="cat&amp;dog.png"> [sound:語音 測試.mp3]',
            '答案一'
          ],
          tags: ['e2e', 'media'],
          mod: nowSec
        },
        {
          id: n2Id,
          mid: clozeMid,
          guid: 'guid_e2e_cloze_002',
          flds: ['{{c1::FSRS-6}} 演算法', '補充'],
          tags: ['e2e'],
          mod: nowSec
        }
      ]);
      await db.cards.bulkPut([
        { id: n1Id + 1, nid: n1Id, did: deckId, ord: 0, type: 2, queue: 2, due: 123, ivl: 14, factor: 2500, reps: 5, lapses: 1, left: 0, mod: nowSec, flags: 2 },
        { id: n2Id + 1, nid: n2Id, did: deckId, ord: 0, type: 0, queue: 0, due: 1, ivl: 0, factor: 2500, reps: 0, lapses: 0, left: 0, mod: nowSec, flags: 0 }
      ]);
      await db.reviewLogs.put({ id: now + 50, cardId: n1Id + 1, usn: -1, ease: 3, ivl: 14, lastIvl: 6, factor: 2500, time: 3200, type: 1 });
      const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 144, 119, 83, 222]);
      const mp3Bytes = new Uint8Array([73, 68, 51, 3, 0, 0, 0, 0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      await db.media.bulkPut([
        { name: '測試 圖片.png', mimeType: 'image/png', blob: new Blob([pngBytes], { type: 'image/png' }), updatedAt: now },
        { name: 'photo two.png', mimeType: 'image/png', blob: new Blob([pngBytes], { type: 'image/png' }), updatedAt: now },
        { name: 'cat&dog.png', mimeType: 'image/png', blob: new Blob([pngBytes], { type: 'image/png' }), updatedAt: now },
        { name: '語音 測試.mp3', mimeType: 'audio/mpeg', blob: new Blob([mp3Bytes], { type: 'audio/mpeg' }), updatedAt: now }
      ]);

      // Stub iPad standalone Web Share API
      const sharedFiles = [];
      window.__ANKI_FORCE_SHARE_SHEET__ = true;
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d) => !!(d && d.files && d.files.length) });
      Object.defineProperty(navigator, 'share', { configurable: true, value: async (d) => { sharedFiles.push(d.files[0]); } });

      // Full .apkg export via Share Sheet user-gesture button
      await window.__ANKI_EXPORT_APKG__({ deckId: 'all', includeSubdecks: true, includeScheduling: true, includeMedia: true, extension: '.apkg' });
      await new Promise((r) => setTimeout(r, 120));
      const shareBtn = document.getElementById('ss-share-btn');
      if (!shareBtn) throw new Error('Share/Save sheet modal did not appear');
      shareBtn.click();
      await new Promise((r) => setTimeout(r, 150));
      const fullApkg = sharedFiles.shift();
      if (!fullApkg) throw new Error('Full .apkg was not passed to navigator.share');
      const trackedAfterShareClose = window.__ANKI_PHASE1__.getTrackedExportBlobCount();

      // Clear DB and re-import full .apkg
      await db.decks.clear(); await db.models.clear(); await db.notes.clear();
      await db.cards.clear(); await db.reviewLogs.clear(); await db.media.clear();
      await window.__ANKI_IMPORT_APKG__(fullApkg);

      const rtNotes = await db.notes.toArray();
      const rtCards = await db.cards.toArray();
      const rtMedia = await db.media.toArray();
      const rtLogs = await db.reviewLogs.toArray();

      // Re-import SAME .apkg -> verify GUID merge does not duplicate notes
      await window.__ANKI_IMPORT_APKG__(fullApkg);
      const afterDupNotes = await db.notes.toArray();

      // Selected-note .apkg export -> only Note 1
      const n1 = afterDupNotes.find((n) => n.guid === 'guid_e2e_spaced_001');
      await window.__ANKI_EXPORT_SELECTED_NOTES_APKG__([n1.id], { includeScheduling: true, includeMedia: true });
      await new Promise((r) => setTimeout(r, 120));
      document.getElementById('ss-share-btn').click();
      await new Promise((r) => setTimeout(r, 150));
      const selApkg = sharedFiles.shift();

      await db.decks.clear(); await db.models.clear(); await db.notes.clear();
      await db.cards.clear(); await db.reviewLogs.clear(); await db.media.clear();
      await window.__ANKI_IMPORT_APKG__(selApkg);
      const selNotes = await db.notes.toArray();

      // Non-ZIP guard
      let badZipMsg = '';
      try {
        await window.__ANKI_IMPORT_APKG__(new File(['not-a-zip'], 'corrupt.apkg'));
      } catch (e) {
        badZipMsg = String(e.message || e);
      }

      // Destructive deck delete -> must create with-media auto-snapshot
      const curDecks = await db.decks.toArray();
      await db.decks.delete(curDecks[0].id);
      const backups = await window.__ANKI_LIST_AUTO_BACKUPS__();
      const mediaSnap = backups.find((b) => b.includeMedia === true && b.reason.includes('刪除牌組'));

      return {
        trackedAfterMedia,
        trackedAfterShareClose,
        rtNotesCount: rtNotes.length,
        rtCardsCount: rtCards.length,
        rtLogsCount: rtLogs.length,
        rtMediaNames: rtMedia.map((m) => m.name).sort(),
        afterDupNotesCount: afterDupNotes.length,
        selNotesGuids: selNotes.map((n) => n.guid),
        badZipMsg,
        mediaSnapFound: Boolean(mediaSnap && mediaSnap.sizeBytes > 0 && mediaSnap.mediaCount >= 4)
      };
    });

    assert.equal(roundTripRes.trackedAfterMedia, 0, 'Image/audio blobs must NOT be retained in export blob registry');
    assert.equal(roundTripRes.trackedAfterShareClose, 0, 'Export blob registry must be cleared after share sheet closes');
    assert.equal(roundTripRes.rtNotesCount, 2);
    assert.equal(roundTripRes.rtCardsCount, 2);
    assert.equal(roundTripRes.rtLogsCount, 1);
    assert.deepEqual(
      roundTripRes.rtMediaNames,
      ['cat&dog.png', 'photo two.png', '測試 圖片.png', '語音 測試.mp3'],
      'P4 regression: raw spaced, URL-encoded, and HTML-entity image names + spaced sound must all survive round-trip'
    );
    assert.equal(roundTripRes.afterDupNotesCount, 2, 'GUID duplicate merge must keep 2 notes');
    assert.deepEqual(roundTripRes.selNotesGuids, ['guid_e2e_spaced_001'], 'Selected-note .apkg must only export chosen note');
    assert.match(roundTripRes.badZipMsg, /檔案格式無效/);
    assert.equal(roundTripRes.mediaSnapFound, true, 'Deck deletion must create with-media auto-snapshot');

    // -----------------------------------------------------------------------
    // 2. P1 Filtered Deck sql.js Import Test (did <- odid, due <- odue, queue <- type,
    //    no odid/odue stored, fallback when odid missing, message reports N restored)
    // -----------------------------------------------------------------------
    const filteredFixture = await buildFilteredDeckApkgBytes();
    const p1Res = await page.evaluate(async (fixture) => {
      const db = window.__ANKI_DB__;
      await db.decks.clear(); await db.models.clear(); await db.notes.clear();
      await db.cards.clear(); await db.reviewLogs.clear(); await db.media.clear();

      // Pre-seed a deck with the SAME name ('目標原牌組') and a DIFFERENT id to prove odid is remapped via deckIdMap!
      const remappedDeckId = 1799999990001;
      await db.decks.put({ id: remappedDeckId, name: '目標原牌組', description: 'existing', createdAt: Math.floor(Date.now() / 1000) });

      const apkgFile = new File([new Uint8Array(fixture.bytes)], 'filtered-test.apkg', { type: 'application/octet-stream' });
      const stages = [];
      const res = await window.__ANKI_IMPORT_APKG__(apkgFile, (p) => { if (p && p.stage) stages.push(p.stage); });
      const cards = await db.cards.toArray();
      const notes = await db.notes.toArray();
      const c1 = cards.find((c) => c.id === 1700000020001);
      const c2 = cards.find((c) => c.id === 1700000020002);
      return {
        remappedDeckId,
        restoredFilteredCount: res.restoredFilteredCount,
        finalStage: stages[stages.length - 1] || '',
        c1,
        c2,
        notesCount: notes.length
      };
    }, filteredFixture);

    assert.equal(p1Res.restoredFilteredCount, 1, 'Exactly 1 card with valid odid must be restored');
    assert.match(p1Res.finalStage, /1 張條件牌組內的卡片已還原到原牌組/);
    assert.equal(p1Res.c1.did, p1Res.remappedDeckId, 'Card 1 did must be restored to remapped original deck ID');
    assert.equal(p1Res.c1.queue, 2, 'Card 1 queue must be restored from type=2');
    assert.equal(p1Res.c1.odid, undefined, 'DB must NOT retain odid');
    assert.equal(p1Res.c1.odue, undefined, 'DB must NOT retain odue');
    // Expected due date from odue=115 days after colCrt:
    const expectedDueSec = filteredFixture.colCrt + 115 * 86400;
    assert.ok(Math.abs(p1Res.c1.due - expectedDueSec) <= 86400, `Card 1 due (${p1Res.c1.due}) should reflect odue=115 (~${expectedDueSec})`);
    assert.equal(p1Res.c2.did, filteredFixture.filteredDeckId, 'Card 2 with unknown odid must fall back to original did');
    assert.equal(p1Res.c2.odid, undefined, 'DB must NOT retain odid on fallback card either');

    // -----------------------------------------------------------------------
    // 3. Phase 5 Real-Browser Checks (viewport, 16px input, 100dvh, touch-action,
    //    Apple Pencil scratchpad + save-to-field, gesture default OFF, aria-label)
    // -----------------------------------------------------------------------
    const p5Res = await page.evaluate(async () => {
      const vp = document.querySelector('meta[name="viewport"]')?.getAttribute('content') || '';

      // Open Preferences to verify 16px input font-size on iPad width (<= 1024px) & aria-labels on icon buttons
      window.__ANKI_OPEN_PREFS__();
      await new Promise((r) => setTimeout(r, 150));
      const numInput = document.querySelector('#anki-prefs-modal-root input:not([type="checkbox"]):not([type="radio"]):not([type="range"]), #anki-prefs-modal-root select');
      const inputFontSize = numInput ? parseFloat(getComputedStyle(numInput).fontSize) : 0;
      const closeBtn = document.getElementById('anki-prefs-x');
      const closeBtnAria = closeBtn ? closeBtn.getAttribute('aria-label') : '';
      const closeBtnTouchAction = closeBtn ? getComputedStyle(closeBtn).touchAction : '';
      closeBtn?.click();

      // Open iPad Input Controls modal -> verify swipes default OFF
      window.__ANKI_OPEN_INPUT_CFG__();
      await new Promise((r) => setTimeout(r, 120));
      const swipesCheckedByDefault = document.getElementById('ic-swipes')?.checked;
      document.querySelector('#anki-input-cfg-dlg button[aria-label="關閉視窗"], #anki-input-cfg-dlg #ic-save')?.click();

      // Open Scratchpad -> draw with pen, verify auto palm-rejection lock & brush width & save-to-field
      const testField = document.createElement('textarea');
      testField.id = 'p5-test-field';
      testField.value = '原本內容';
      document.body.appendChild(testField);
      testField.focus();

      window.__ANKI_TOGGLE_SCRATCHPAD__();
      await new Promise((r) => setTimeout(r, 100));
      const canvas = document.getElementById('anki-scratchpad-canvas');
      const widthRange = document.getElementById('sp-width-range');
      const palmBtn = document.getElementById('sp-palm-toggle');
      const saveBtn = document.getElementById('sp-save-insert');

      // Change width to 8px
      document.querySelector('[data-sp-w="8"]')?.click();
      const widthText = document.getElementById('sp-width-val')?.textContent;

      // Simulate Apple Pencil stroke -> auto-enables pen-only palm rejection
      canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'pen', clientX: 120, clientY: 160, pressure: 0.8, bubbles: true }));
      canvas.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'pen', clientX: 240, clientY: 220, pressure: 0.8, bubbles: true }));
      canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType: 'pen', clientX: 240, clientY: 220, bubbles: true }));
      const palmLabelAfterPen = palmBtn?.textContent || '';

      // Save sketch and insert into focused field
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 250));
      const fieldAfterInsert = testField.value;
      testField.remove();

      return {
        vp,
        inputFontSize,
        closeBtnAria,
        closeBtnTouchAction,
        swipesCheckedByDefault,
        hasWidthRange: Boolean(widthRange),
        widthText,
        palmLabelAfterPen,
        fieldAfterInsert
      };
    });

    assert.doesNotMatch(p5Res.vp, /maximum-scale|user-scalable/i, 'Viewport must not block pinch zoom');
    assert.ok(p5Res.inputFontSize >= 16, `iPad input font-size must be >= 16px, got ${p5Res.inputFontSize}`);
    assert.ok(p5Res.closeBtnAria && p5Res.closeBtnAria.length > 0, 'Close icon button must receive automatic aria-label');
    assert.equal(p5Res.closeBtnTouchAction, 'manipulation');
    assert.equal(p5Res.swipesCheckedByDefault, false, 'Review swipe gestures must default OFF');
    assert.equal(p5Res.hasWidthRange, true);
    assert.equal(p5Res.widthText, '8px');
    assert.match(p5Res.palmLabelAfterPen, /僅 Apple Pencil/);
    assert.match(p5Res.fieldAfterInsert, /<img src="sketch_\d+\.png"/, 'Scratchpad must save PNG to media and insert <img> into field');

    // Navigate into Reviewer for the imported deck and confirm clickable Scratchpad button exists without keyboard
    await page.evaluate(async (targetDid) => {
      const db = window.__ANKI_DB__;
      const models = await db.models.toArray();
      const mid = models[0]?.id || 1;
      const now = Date.now();
      const nowSec = Math.floor(now / 1000);
      await db.notes.put({ id: now, mid, guid: 'guid_e2e_reviewer_due', flds: ['複習測試題', '複習測試答'], tags: ['e2e'], mod: nowSec });
      await db.cards.put({ id: now + 1, nid: now, did: targetDid, ord: 0, type: 0, queue: 0, due: 1, ivl: 0, factor: 2500, reps: 0, lapses: 0, left: 0, mod: nowSec, flags: 0 });
    }, p1Res.remappedDeckId);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__ANKI_PHASE5__), null, { timeout: 10000 });
    const deckEl = page.locator('text=目標原牌組').first();
    await deckEl.waitFor({ state: 'visible', timeout: 10000 });
    await deckEl.click();
    const studyBtn = page.locator('button:has-text("開始學習"), button:has-text("開始複習"), button:has-text("繼續學習"), button:has-text("現在開始學習"), button:has-text("Study")').first();
    if (await studyBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
      await studyBtn.click();
    }
    const showAnsBtn = page.locator('button:has-text("顯示答案"), button:has-text("Show Answer")').first();
    await showAnsBtn.waitFor({ state: 'visible', timeout: 10000 });

    const reviewerSpBtn = page.locator('#anki-reviewer-scratchpad-btn');
    await reviewerSpBtn.waitFor({ state: 'visible', timeout: 5000 });
    await reviewerSpBtn.click();
    const spOverlay = page.locator('#anki-scratchpad-layer');
    await spOverlay.waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('#sp-close').click();

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);

    console.log('✅ E2E passed: Round-trip (spaced/encoded/entity media + selected .apkg + non-ZIP + media snapshot), P1 Filtered Deck sql.js restore, Rule 5 zero media blob leak, and Phase 5 iPad touch/Pencil/a11y.');
  } finally {
    await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error('❌ E2E failed:', err);
  process.exit(1);
});
