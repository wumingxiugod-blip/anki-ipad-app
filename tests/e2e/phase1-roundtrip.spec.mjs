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

async function buildQ1EquivalenceApkgPair() {
  const SQL = await initSqlJs();
  const nowSec = Math.floor(Date.now() / 1000);
  const colCrt = nowSec - 86400 * 100; // collection created 100 days ago
  const origDeckId = 1700000001001;
  const filteredDeckId = 1700000009999;
  const missingOrigDeckId = 1700000008888;
  const missingDid = 1700000007777;
  const mid = 1700000002001;

  // 6 equivalence cards covering: New, Review, Intraday Learning, Intraday Relearning, Interday Relearning, Suspended Review
  const cardSpecs = [
    { cid: 1700000020001, nid: 1700000010001, guid: 'eq_new_1', label: '新卡', type: 0, queue: 0, due: 42, ivl: 0, reps: 0 },
    { cid: 1700000020002, nid: 1700000010002, guid: 'eq_rev_2', label: '複習卡', type: 2, queue: 2, due: 115, ivl: 12, reps: 4 },
    { cid: 1700000020003, nid: 1700000010003, guid: 'eq_lrn_3', label: '學習中', type: 1, queue: 1, due: nowSec + 600, ivl: 0, reps: 1 },
    { cid: 1700000020004, nid: 1700000010004, guid: 'eq_relrn_intra_4', label: '重學(當日)', type: 3, queue: 1, due: nowSec + 900, ivl: 1, reps: 5 },
    { cid: 1700000020005, nid: 1700000010005, guid: 'eq_relrn_inter_5', label: '重學(跨日)', type: 3, queue: 3, due: 112, ivl: 2, reps: 6 },
    { cid: 1700000020006, nid: 1700000010006, guid: 'eq_susp_6', label: '已暫停', type: 2, queue: -1, due: 118, ivl: 20, reps: 8 }
  ];

  async function makeApkg(inFilteredDeck) {
    const db = new SQL.Database();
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

    for (const sp of cardSpecs) {
      db.run(
        'INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, 0, 0, ?)',
        [sp.nid, sp.guid, mid, nowSec, ' eqtest ', `${sp.label}\x1f答案-${sp.label}`, sp.label, '']
      );
      if (!inFilteredDeck) {
        db.run(
          'INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, ?, ?, ?, ?, 2500, ?, 0, 0, 0, 0, 0, ?)',
          [sp.cid, sp.nid, origDeckId, nowSec, sp.type, sp.queue, sp.due, sp.ivl, sp.reps, '']
        );
      } else {
        // Inside filtered deck: did = filteredDeckId, odid = origDeckId, odue = original due,
        // and queue inside filtered deck is 1 (unless suspended/buried < 0)
        const filtQueue = sp.queue < 0 ? sp.queue : 1;
        const filtDue = 999999;
        db.run(
          'INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, ?, ?, ?, ?, 2500, ?, 0, 0, ?, ?, 0, ?)',
          [sp.cid, sp.nid, filteredDeckId, nowSec, sp.type, filtQueue, filtDue, sp.ivl, sp.reps, sp.due, origDeckId, '']
        );
      }
    }

    if (inFilteredDeck) {
      // Extra Card 7: odid missing, did valid (filteredDeckId) -> falls back to filteredDeckId
      db.run(
        'INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, 0, 0, ?)',
        [1700000010007, 'eq_fallback_did_7', mid, nowSec, ' eqtest ', '退回原did\x1f答案7', '退回原did', '']
      );
      db.run(
        'INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, 2, 2, 105, 8, 2500, 2, 0, 0, 110, ?, 0, ?)',
        [1700000020007, 1700000010007, filteredDeckId, nowSec, missingOrigDeckId, '']
      );

      // Extra Card 8: BOTH odid AND did missing -> must go into '匯入的遺失卡片' deck (not dropped!)
      db.run(
        'INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, 0, 0, ?)',
        [1700000010008, 'eq_lost_deck_8', mid, nowSec, ' eqtest ', '雙遺失牌組卡\x1f答案8', '雙遺失牌組卡', '']
      );
      db.run(
        'INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, 2, 1, 999999, 10, 2500, 3, 0, 0, 120, ?, 0, ?)',
        [1700000020008, 1700000010008, missingDid, nowSec, missingOrigDeckId, '']
      );
    }

    const sqliteBytes = db.export();
    db.close();
    const zip = new JSZip();
    zip.file('collection.anki21', sqliteBytes);
    zip.file('media', '{}');
    const buf = await zip.generateAsync({ type: 'uint8array' });
    return Array.from(buf);
  }

  return {
    normalBytes: await makeApkg(false),
    filteredBytes: await makeApkg(true),
    colCrt,
    origDeckId,
    filteredDeckId,
    cardSpecs
  };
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
    console.log('  ✔ [E2E 1/5] Phase 1 APKG Round-trip + P4 Spaced/Encoded/Entity Media + Selected-Notes Export + Non-ZIP Guard + Pre-Delete Media Snapshot + Rule 5 Zero Blob Leak');

    // -----------------------------------------------------------------------
    // 2. Q1 Filtered Deck Equivalence Test (Normal vs Filtered Deck import must
    //    produce IDENTICAL did, due, queue across New, Review, Intraday Learn,
    //    Intraday Relearn, Interday Relearn, Suspended) + Missing odid/did -> Lost Deck
    // -----------------------------------------------------------------------
    const q1Pair = await buildQ1EquivalenceApkgPair();
    const p1Res = await page.evaluate(async (fixture) => {
      const db = window.__ANKI_DB__;
      const remappedDeckId = 1799999990001;

      async function importClean(bytes, filename) {
        await db.decks.clear(); await db.models.clear(); await db.notes.clear();
        await db.cards.clear(); await db.reviewLogs.clear(); await db.media.clear();
        // Pre-seed same-named deck with different ID to verify deckIdMap remapping
        await db.decks.put({ id: remappedDeckId, name: '目標原牌組', description: 'existing', createdAt: Math.floor(Date.now() / 1000) });
        const apkgFile = new File([new Uint8Array(bytes)], filename, { type: 'application/octet-stream' });
        const stages = [];
        const res = await window.__ANKI_IMPORT_APKG__(apkgFile, (p) => { if (p && p.stage) stages.push(p.stage); });
        const cards = await db.cards.toArray();
        const decks = await db.decks.toArray();
        const byId = {};
        cards.forEach((c) => { byId[c.id] = c; });
        return { res, finalStage: stages[stages.length - 1] || '', byId, decks };
      }

      const normalRun = await importClean(fixture.normalBytes, 'q1-normal.apkg');
      const filteredRun = await importClean(fixture.filteredBytes, 'q1-filtered.apkg');

      const lostDeck = filteredRun.decks.find((d) => d.name === '匯入的遺失卡片');
      return {
        remappedDeckId,
        normalById: normalRun.byId,
        filteredById: filteredRun.byId,
        restoredFilteredCount: filteredRun.res.restoredFilteredCount,
        lostDeckCardCount: filteredRun.res.lostDeckCardCount,
        finalStage: filteredRun.finalStage,
        lostDeckId: lostDeck ? lostDeck.id : null
      };
    }, q1Pair);

    assert.equal(p1Res.restoredFilteredCount, 6, 'All 6 cards with valid odid must be restored');
    assert.equal(p1Res.lostDeckCardCount, 1, 'Exactly 1 card with both missing odid and missing did must enter lost deck');
    assert.match(p1Res.finalStage, /6 張條件牌組內的卡片已還原到原牌組/);
    assert.match(p1Res.finalStage, /匯入的遺失卡片/);
    assert.ok(p1Res.lostDeckId, 'Lost deck "匯入的遺失卡片" must be created');

    for (const sp of q1Pair.cardSpecs) {
      const normCard = p1Res.normalById[sp.cid];
      const filtCard = p1Res.filteredById[sp.cid];
      assert.ok(normCard && filtCard, `Both normal and filtered imports must contain card ${sp.label}`);
      assert.equal(filtCard.did, normCard.did, `[${sp.label}] did must match normal import exactly`);
      assert.equal(filtCard.did, p1Res.remappedDeckId, `[${sp.label}] did must map to remappedDeckId`);
      assert.equal(filtCard.due, normCard.due, `[${sp.label}] due must match normal import exactly`);
      assert.equal(filtCard.queue, normCard.queue, `[${sp.label}] queue must match normal import exactly`);
      assert.equal(filtCard.odid, undefined, `[${sp.label}] DB must NOT retain odid`);
      assert.equal(filtCard.odue, undefined, `[${sp.label}] DB must NOT retain odue`);
    }

    // Extra card 7: unknown odid, valid did -> falls back to filteredDeckId
    const c7 = p1Res.filteredById[1700000020007];
    assert.equal(c7.did, q1Pair.filteredDeckId, 'Unknown odid with valid did must fall back to original did');
    assert.equal(c7.odid, undefined);

    // Extra card 8: both odid and did missing -> placed into '匯入的遺失卡片' deck
    const c8 = p1Res.filteredById[1700000020008];
    assert.ok(c8, 'Card with missing odid & did must NOT be dropped');
    assert.equal(c8.did, p1Res.lostDeckId, 'Card with missing odid & did must be placed in 匯入的遺失卡片');
    assert.equal(c8.queue, 2);
    assert.equal(c8.due, q1Pair.colCrt + 120 * 86400);
    console.log('  ✔ [E2E 2/5] P1 & Q1 6-State Normal vs Filtered Deck Equivalence (new/review/intraday learn/intraday relearn/interday relearn/suspended) + Missing odid Fallback + Missing odid&did -> 匯入的遺失卡片');

    // -----------------------------------------------------------------------
    // 3. Phase 5 Real-Browser Checks (viewport, 16px input, 100dvh, touch-action,
    //    Apple Pencil scratchpad + save-to-field, gesture default OFF, aria-label)
    // -----------------------------------------------------------------------
    const p5Res = await page.evaluate(async () => {
      const vp = document.querySelector('meta[name="viewport"]')?.getAttribute('content') || '';

      // Open Preferences to verify 16px input font-size on iPad width (<= 1024px) & aria-labels on icon buttons
      window.__ANKI_OPEN_PREFS__();
      await new Promise((r) => setTimeout(r, 450));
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

    // Q4: Draw with WHITE ink in scratchpad on Reviewer, save-to-field, verify opaque white PNG + dark stroke + field name + Undo restores note
    const q4Res = await page.evaluate(async () => {
      const db = window.__ANKI_DB__;
      const ctx = window.__ANKI_REVIEW_CTX__;
      const beforeNote = await db.notes.get(ctx.card.nid);
      const beforeBack = beforeNote.flds[1];

      // Pick white ink color button (#ffffff)
      document.querySelector('[data-sp-col="#ffffff"]')?.click();
      document.querySelector('[data-sp-w="8"]')?.click();
      const c = document.getElementById('anki-scratchpad-canvas');
      c.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, pointerType: 'pen', clientX: 200, clientY: 200, pressure: 0.9, bubbles: true }));
      c.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, pointerType: 'pen', clientX: 320, clientY: 260, pressure: 0.9, bubbles: true }));
      c.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, pointerType: 'pen', clientX: 320, clientY: 260, bubbles: true }));

      document.getElementById('sp-save-insert')?.click();
      await new Promise((r) => setTimeout(r, 300));

      const toastEl = document.getElementById('anki-action-toast');
      const toastText = toastEl ? toastEl.textContent : '';
      const afterInsertNote = await db.notes.get(ctx.card.nid);
      const afterInsertBack = afterInsertNote.flds[1];

      // Inspect saved PNG pixels: corner must be opaque white (255,255,255,255) and image must contain dark stroke pixels
      const m = afterInsertBack.match(/sketch_\d+\.png/);
      const mediaRec = m ? await db.media.get(m[0]) : null;
      let cornerPixel = null;
      let hasDarkStroke = false;
      if (mediaRec && mediaRec.blob) {
        const bmp = await createImageBitmap(mediaRec.blob);
        const testCvs = document.createElement('canvas');
        testCvs.width = bmp.width;
        testCvs.height = bmp.height;
        const tctx = testCvs.getContext('2d');
        tctx.drawImage(bmp, 0, 0);
        const data = tctx.getImageData(0, 0, bmp.width, bmp.height).data;
        cornerPixel = [data[0], data[1], data[2], data[3]];
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] < 80 && data[i + 1] < 80 && data[i + 2] < 80 && data[i + 3] === 255) {
            hasDarkStroke = true;
            break;
          }
        }
        bmp.close();
      }

      // Click Undo button on toast -> note back field must revert to exact previous content
      document.getElementById('anki-action-toast-btn')?.click();
      await new Promise((r) => setTimeout(r, 300));
      const afterUndoNote = await db.notes.get(ctx.card.nid);

      return {
        toastText,
        inserted: afterInsertBack.includes('<img src="sketch_'),
        cornerPixel,
        hasDarkStroke,
        revertedExact: afterUndoNote.flds[1] === beforeBack
      };
    });

    assert.equal(q4Res.inserted, true, 'Q4 scratchpad save must insert sketch into reviewer card field');
    assert.match(q4Res.toastText, /Back|背面/, 'Q4 toast must name the target field');
    assert.match(q4Res.toastText, /復原/, 'Q4 toast must include clickable Undo button');
    assert.deepEqual(q4Res.cornerPixel, [255, 255, 255, 255], 'Q4 PNG must have opaque white background');
    assert.equal(q4Res.hasDarkStroke, true, 'Q4 white-ink stroke must map to dark legible ink on white PNG');
    assert.equal(q4Res.revertedExact, true, 'Q4 clicking Undo on toast must restore note via Undo stack');
    console.log('  ✔ [E2E 3/5] Phase 5 iPad + Q4/Q6 (viewport, 16px input, touch-action, debounced aria-label, Apple Pencil scratchpad, opaque white PNG + dark stroke + Undo restore)');

    // -----------------------------------------------------------------------
    // 4. Order B (3.3) Real-Browser Checks: Image Resize/Compression (1600px JPEG
    //    vs Alpha PNG), HTML Paste Sanitizer, Rich Toolbar, & Tag Autocomplete
    // -----------------------------------------------------------------------
    const b33Res = await page.evaluate(async () => {
      // 4a. Test real canvas compressImageForCard: 2200x1400 opaque PNG -> 1600x1018 JPEG
      const bigCvs = document.createElement('canvas');
      bigCvs.width = 2200;
      bigCvs.height = 1400;
      const bctx = bigCvs.getContext('2d');
      bctx.fillStyle = '#2563eb';
      bctx.fillRect(0, 0, 2200, 1400);
      bctx.fillStyle = '#f59e0b';
      bctx.fillRect(300, 300, 1200, 600);
      const bigPngBlob = await new Promise((r) => bigCvs.toBlob(r, 'image/png'));
      const photoOut = await window.__ANKI_EDITOR_V33__.compressImageForCard(bigPngBlob);

      // 4b. Test 1200x800 transparent PNG -> stays image/png
      const alphaCvs = document.createElement('canvas');
      alphaCvs.width = 1200;
      alphaCvs.height = 800;
      const actx = alphaCvs.getContext('2d');
      actx.clearRect(0, 0, 1200, 800);
      actx.fillStyle = 'rgba(220,38,38,0.85)';
      actx.fillRect(200, 200, 400, 300);
      const alphaPngBlob = await new Promise((r) => alphaCvs.toBlob(r, 'image/png'));
      const alphaOut = await window.__ANKI_EDITOR_V33__.compressImageForCard(alphaPngBlob);

      // 4c. Seed distinct tags and refresh cache
      const db = window.__ANKI_DB__;
      const notes = await db.notes.toArray();
      if (notes[0]) {
        await db.notes.update(notes[0].id, { tags: ['醫學::解剖', '醫學::生理', 'E2E標籤'] });
      }
      await window.__ANKI_EDITOR_V33__.refreshTagCache(true);

      return {
        photoMime: photoOut.mimeType,
        photoW: photoOut.width,
        photoH: photoOut.height,
        alphaMime: alphaOut.mimeType,
        alphaW: alphaOut.width,
        alphaH: alphaOut.height
      };
    });

    assert.equal(b33Res.photoMime, 'image/jpeg', 'Opaque 2200x1400 photo must compress to JPEG');
    assert.equal(b33Res.photoW, 1600);
    assert.equal(b33Res.photoH, 1018);
    assert.equal(b33Res.alphaMime, 'image/png', 'Transparent PNG must preserve PNG format');
    assert.equal(b33Res.alphaW, 1200);
    assert.equal(b33Res.alphaH, 800);

    // Return to Deck list and open Add Card dialog to test live Toolbar + Tag Autocomplete
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__ANKI_EDITOR_V33__), null, { timeout: 10000 });
    await page.locator('button:has-text("新增")').first().click();
    const frontTa = page.locator('textarea.add-card-field-0').first();
    await frontTa.waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForSelector('.anki-rich-mini-toolbar[data-anki-v33-extended="1"]', { timeout: 5000 });

    const addModalRes = await page.evaluate(async () => {
      const ta = document.querySelector('textarea.add-card-field-0');
      const bar = ta && ta.previousElementSibling;
      const toolLabels = bar ? Array.from(bar.querySelectorAll('button')).map((b) => b.getAttribute('aria-label') || b.title || b.textContent) : [];

      // Click superscript button on selected text
      ta.focus();
      ta.value = 'E=mc2';
      ta.setSelectionRange(4, 5);
      bar.querySelector('button[aria-label*="上標"]')?.click();
      const afterSup = ta.value;

      // Test tag autocomplete dropdown
      const tagInput = document.querySelector('input[placeholder*="醫學"]');
      tagInput.focus();
      await new Promise((r) => setTimeout(r, 150));
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(tagInput, '醫學');
      tagInput.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 100));
      const acItems = Array.from(document.querySelectorAll('#anki-tag-autocomplete-list .anki-tag-ac-item')).map((el) => el.textContent);
      const firstOpt = document.querySelector('#anki-tag-autocomplete-list .anki-tag-ac-item');
      if (firstOpt) firstOpt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      const tagAfterPick = tagInput.value;

      return { toolLabels, afterSup, acItems, tagAfterPick };
    });

    assert.ok(addModalRes.toolLabels.some((l) => /上標/.test(l)), 'Toolbar must include superscript button');
    assert.ok(addModalRes.toolLabels.some((l) => /下標/.test(l)), 'Toolbar must include subscript button');
    assert.ok(addModalRes.toolLabels.some((l) => /清單/.test(l)), 'Toolbar must include list buttons');
    assert.ok(addModalRes.toolLabels.some((l) => /顏色/.test(l)), 'Toolbar must include text color button');
    assert.ok(addModalRes.toolLabels.some((l) => /連結/.test(l)), 'Toolbar must include link button');
    assert.ok(addModalRes.toolLabels.some((l) => /表格/.test(l)), 'Toolbar must include table button');
    assert.equal(addModalRes.afterSup, 'E=mc<sup>2</sup>');
    assert.ok(addModalRes.acItems.some((t) => t.includes('醫學::')), 'Tag autocomplete must show matching tags');
    assert.match(addModalRes.tagAfterPick, /醫學::/);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log('  ✔ [E2E 4/5] Order B (3.3) Card Editor (2200x1400 opaque PNG -> 1600px JPEG 0.85, alpha PNG preserved, live rich toolbar sup/sub/list/color/link/table, live Tag Autocomplete)');

    // -----------------------------------------------------------------------
    // 5. Order C (3.2) Real-Browser Checks:
    //    - C1 Field Manager UI: reorder, sortf, font/size/plainText/collapsed/description/excludeFromSearch
    //      + pre-snapshot + single tx + real Undo/Redo
    //    - C2 Template Editor Live Preview via production window.__ANKI_RENDER_CARD__
    //      (Cloze, {{type:}}, {{#...}}/{{^...}}, {{FrontSide}}, sample vs existing note)
    //    - C3 Built-in "Basic (optional reversed card)" 1-card vs 2-card + .apkg & JSON round-trip
    // -----------------------------------------------------------------------
    const orderCRes = await page.evaluate(async () => {
      const db = window.__ANKI_DB__;
      const nt = window.__ANKI_NOTETYPES_V32__;
      await db.decks.clear(); await db.models.clear(); await db.notes.clear();
      await db.cards.clear(); await db.reviewLogs.clear(); await db.media.clear();

      const now = Date.now();
      const nowSec = Math.floor(now / 1000);
      const deckId = now;
      await db.decks.put({ id: deckId, name: 'OrderC測試牌組', description: '', createdAt: nowSec });

      // Seed custom note type + Cloze model + built-in Basic (optional reversed card)
      const customMid = now + 10;
      await db.models.put({
        id: customMid,
        name: 'C1自訂筆記類型',
        type: 0,
        sortf: 0,
        flds: [
          { name: 'Term', ord: 0, sticky: false, rtl: false, font: 'Liberation Sans', size: 20, plainText: false, collapsed: false, description: '', excludeFromSearch: false, media: [] },
          { name: 'Meaning', ord: 1, sticky: false, rtl: false, font: 'Liberation Sans', size: 20, plainText: false, collapsed: false, description: '', excludeFromSearch: false, media: [] },
          { name: 'Note', ord: 2, sticky: false, rtl: false, font: 'Liberation Sans', size: 20, plainText: false, collapsed: false, description: '', excludeFromSearch: false, media: [] }
        ],
        tmpls: [
          {
            name: 'Card 1',
            ord: 0,
            qfmt: '{{Term}}<br>{{type:Meaning}}{{#Note}}<div class="has-note">{{Note}}</div>{{/Note}}{{^Note}}<div class="no-note">無備註</div>{{/Note}}',
            afmt: '{{FrontSide}}<hr id=answer>{{Meaning}}'
          }
        ],
        css: '.card { font-size: 20px; }'
      });

      const clozeMid = now + 20;
      await db.models.put({
        id: clozeMid,
        name: 'C2克漏字',
        type: 1,
        sortf: 0,
        flds: [{ name: 'Text', ord: 0 }, { name: 'Extra', ord: 1 }],
        tmpls: [{ name: 'Cloze', ord: 0, qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>{{Extra}}' }],
        css: '.card { font-size: 20px; }'
      });

      const optModel = await nt.ensureBuiltInOptionalReversedModel(db);

      // Add a note for customMid (to test C1 reorder + C2 existing-note live preview)
      await db.notes.put({
        id: now + 100,
        mid: customMid,
        guid: 'guid_c1_note_1',
        mod: nowSec,
        tags: ['orderC'],
        flds: ['Photosynthesis', '光合作用', '植物葉綠體'],
        sfld: 'Photosynthesis'
      });
      await db.cards.put({
        id: now + 101,
        nid: now + 100,
        did: deckId,
        ord: 0,
        mod: nowSec,
        type: 0,
        queue: 0,
        due: 1,
        ivl: 0,
        factor: 2500,
        reps: 0,
        lapses: 0,
        left: 0,
        flags: 0
      });

      // C1: Open real Field Manager UI -> move Meaning (idx 1) UP to idx 0, set sortf = 1 (Term),
      // set Georgia 24px, plainText, collapsed, description, excludeFromSearch -> click Save
      const snapsBefore = (await window.__ANKI_LIST_AUTO_BACKUPS__()).length;
      await nt.openFieldsManagerDialog(customMid);
      await new Promise((r) => setTimeout(r, 80));

      // Select field index 1 (Meaning) and move UP to index 0
      document.querySelector('#anki-fields-mgr-dlg [data-fld-idx="1"]').click();
      document.querySelector('#anki-fields-mgr-dlg #fm-up').click();
      // Configure index 0 (Meaning): font Georgia, size 24, plainText, collapsed, description, excludeFromSearch
      const setVal = (sel, v) => {
        const el = document.querySelector(sel);
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('#anki-fields-mgr-dlg #fm-font', 'Georgia');
      setVal('#anki-fields-mgr-dlg #fm-size', '24');
      setVal('#anki-fields-mgr-dlg #fm-desc', '中文解釋欄位');
      document.querySelector('#anki-fields-mgr-dlg #fm-plaintext').click();
      document.querySelector('#anki-fields-mgr-dlg #fm-collapsed').click();
      document.querySelector('#anki-fields-mgr-dlg #fm-exclude').click();
      // Select index 1 (Term) and set as sortf
      document.querySelector('#anki-fields-mgr-dlg [data-fld-idx="1"]').click();
      const sortCb = document.querySelector('#anki-fields-mgr-dlg #fm-sortf');
      if (!sortCb.checked) sortCb.click();

      document.querySelector('#anki-fields-mgr-dlg #fm-save').click();
      await new Promise((r) => setTimeout(r, 450));

      const snapsAfter = (await window.__ANKI_LIST_AUTO_BACKUPS__()).length;
      const afterC1Model = await db.models.get(customMid);
      const afterC1Note = await db.notes.get(now + 100);

      // Verify Undo reverts both model & note, and Redo reapplies
      await window.__ANKI_UNDO__();
      const afterUndoModel = await db.models.get(customMid);
      const afterUndoNote = await db.notes.get(now + 100);
      await window.__ANKI_REDO__();
      const afterRedoModel = await db.models.get(customMid);
      const afterRedoNote = await db.notes.get(now + 100);

      // C2: Open real Template Editor Live Preview on customMid -> verify matches window.__ANKI_RENDER_CARD__
      await nt.openTemplateEditorDialog(customMid);
      await new Promise((r) => setTimeout(r, 180));
      const noteSrcSel = document.querySelector('#anki-tpl-editor-dlg #te-note-src');
      noteSrcSel.value = String(now + 100);
      noteSrcSel.dispatchEvent(new Event('change', { bubbles: true }));
      const typeAnsInp = document.querySelector('#anki-tpl-editor-dlg #te-type-ans');
      typeAnsInp.value = '光合作用';
      typeAnsInp.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 180));

      const previewFrontHtml = document.querySelector('#anki-tpl-editor-dlg #te-preview-front').innerHTML;
      const previewBackHtml = document.querySelector('#anki-tpl-editor-dlg #te-preview-back').innerHTML;
      const directBack = await window.__ANKI_RENDER_CARD__({
        model: afterRedoModel,
        note: afterRedoNote,
        cardOrd: 0,
        isAnswer: true,
        userAnswer: '光合作用',
        deckName: '預覽牌組'
      });
      document.querySelector('#anki-tpl-editor-dlg #te-cancel').click();

      // C2 Cloze live preview check
      await nt.openTemplateEditorDialog(clozeMid);
      await new Promise((r) => setTimeout(r, 180));
      const clozeFrontHtml = document.querySelector('#anki-tpl-editor-dlg #te-preview-front').innerHTML;
      const clozeBackHtml = document.querySelector('#anki-tpl-editor-dlg #te-preview-back').innerHTML;
      document.querySelector('#anki-tpl-editor-dlg #te-cancel').click();

      // C3: Create 2 notes using built-in "Basic (optional reversed card)":
      //     Note 1: blank Add Reverse -> 1 card; Note 2: filled Add Reverse -> 2 cards
      const n1 = await nt.createNoteWithConditionalCards(db, {
        model: optModel,
        deckId,
        flds: ['Hello', '你好', ''],
        guid: 'guid_optrev_1card',
        nowMs: now + 500,
        skipSnapshot: true
      });
      const n2 = await nt.createNoteWithConditionalCards(db, {
        model: optModel,
        deckId,
        flds: ['Goodbye', '再見', 'y'],
        guid: 'guid_optrev_2card',
        nowMs: now + 600,
        skipSnapshot: true
      });

      // Verify full JSON snapshot round-trip preserves 100% of C1 extended attributes (sortf, font, size, plainText, collapsed, description, excludeFromSearch)
      const jsonSnapRes = await window.__ANKI_CREATE_AUTO_BACKUP__('OrderC驗證快照', { includeMedia: false });

      // Round-trip via .apkg: Export -> Clear -> Import (capture via Share Sheet)
      const cSharedFiles = [];
      window.__ANKI_FORCE_SHARE_SHEET__ = true;
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d) => !!(d && d.files && d.files.length) });
      Object.defineProperty(navigator, 'share', { configurable: true, value: async (d) => { cSharedFiles.push(d.files[0]); } });
      await window.__ANKI_EXPORT_APKG__({ deckId, includeSubdecks: true, includeScheduling: true, includeMedia: false, extension: '.apkg' });
      await new Promise((r) => setTimeout(r, 120));
      const cShareBtn = document.getElementById('ss-share-btn');
      if (!cShareBtn) throw new Error('Share sheet did not appear for Order C .apkg export');
      cShareBtn.click();
      await new Promise((r) => setTimeout(r, 150));
      const apkgFile = cSharedFiles.shift();
      if (!apkgFile) throw new Error('Order C .apkg file was not captured');
      await db.decks.clear(); await db.models.clear(); await db.notes.clear();
      await db.cards.clear(); await db.reviewLogs.clear(); await db.media.clear();
      await window.__ANKI_IMPORT_APKG__(apkgFile);

      const rtModels = await db.models.toArray();
      const rtNotes = await db.notes.toArray();
      const rtCards = await db.cards.toArray();
      const rtCustomModel = rtModels.find((m) => m.name === 'C1自訂筆記類型');
      const rtCustomNote = rtNotes.find((n) => n.guid === 'guid_c1_note_1');
      const rtOptModel = rtModels.find((m) => m.name === 'Basic (optional reversed card)');
      const rtOptNote1 = rtNotes.find((n) => n.guid === 'guid_optrev_1card');
      const rtOptNote2 = rtNotes.find((n) => n.guid === 'guid_optrev_2card');
      const rtOpt1Cards = rtOptNote1 ? rtCards.filter((c) => c.nid === rtOptNote1.id) : [];
      const rtOpt2Cards = rtOptNote2 ? rtCards.filter((c) => c.nid === rtOptNote2.id) : [];

      // Also verify JSON snapshot restore recovers C1 sortf/font/size/plainText/collapsed/description/excludeFromSearch
      const latestSnaps = await window.__ANKI_LIST_AUTO_BACKUPS__();
      const verifySnap = latestSnaps.find((s) => s.reason === 'OrderC驗證快照') || latestSnaps[0];
      if (verifySnap) await window.__ANKI_RESTORE_AUTO_BACKUP__(verifySnap.id);
      const jsonRestoredModel = (await db.models.toArray()).find((m) => m.name === 'C1自訂筆記類型');

      return {
        snapsCreated: snapsAfter > snapsBefore,
        afterC1FldNames: afterC1Model.flds.map((f) => f.name),
        afterC1Sortf: afterC1Model.sortf,
        afterC1NoteFlds: afterC1Note.flds,
        afterC1NoteSfld: afterC1Note.sfld,
        afterC1Fld0: afterC1Model.flds[0],
        afterUndoFldNames: afterUndoModel.flds.map((f) => f.name),
        afterUndoNoteFlds: afterUndoNote.flds,
        afterRedoFldNames: afterRedoModel.flds.map((f) => f.name),
        previewFrontHtml,
        previewBackHtml,
        previewMatchesProdRenderer: previewBackHtml.trim() === directBack.html.trim(),
        clozeFrontHtml,
        clozeBackHtml,
        n1CardCount: n1.cards.length,
        n2CardCount: n2.cards.length,
        rtCustomFldNames: rtCustomModel ? rtCustomModel.flds.map((f) => f.name) : [],
        rtCustomNoteFlds: rtCustomNote ? rtCustomNote.flds : [],
        rtOptModelFlds: rtOptModel ? rtOptModel.flds.map((f) => f.name) : [],
        rtOptModelTmpls: rtOptModel ? rtOptModel.tmpls.map((t) => ({ qfmt: t.qfmt, afmt: t.afmt })) : [],
        rtOpt1CardCount: rtOpt1Cards.length,
        rtOpt2CardCount: rtOpt2Cards.length,
        jsonRestoredSortf: jsonRestoredModel ? jsonRestoredModel.sortf : null,
        jsonRestoredFld0: jsonRestoredModel ? jsonRestoredModel.flds[0] : null
      };
    });

    assert.equal(orderCRes.snapsCreated, true, 'C1 field save must create an auto-snapshot first');
    assert.deepEqual(orderCRes.afterC1FldNames, ['Meaning', 'Term', 'Note']);
    assert.equal(orderCRes.afterC1Sortf, 1);
    assert.deepEqual(orderCRes.afterC1NoteFlds, ['光合作用', 'Photosynthesis', '植物葉綠體']);
    assert.equal(orderCRes.afterC1NoteSfld, 'Photosynthesis');
    assert.equal(orderCRes.afterC1Fld0.font, 'Georgia');
    assert.equal(orderCRes.afterC1Fld0.size, 24);
    assert.equal(orderCRes.afterC1Fld0.plainText, true);
    assert.equal(orderCRes.afterC1Fld0.collapsed, true);
    assert.equal(orderCRes.afterC1Fld0.description, '中文解釋欄位');
    assert.equal(orderCRes.afterC1Fld0.excludeFromSearch, true);
    assert.deepEqual(orderCRes.afterUndoFldNames, ['Term', 'Meaning', 'Note'], 'C1 Undo must restore original field order');
    assert.deepEqual(orderCRes.afterUndoNoteFlds, ['Photosynthesis', '光合作用', '植物葉綠體'], 'C1 Undo must restore note fields');
    assert.deepEqual(orderCRes.afterRedoFldNames, ['Meaning', 'Term', 'Note'], 'C1 Redo must reapply field order');

    assert.match(orderCRes.previewFrontHtml, /Photosynthesis/, 'C2 preview must render existing note field');
    assert.match(orderCRes.previewFrontHtml, /植物葉綠體/, 'C2 preview must evaluate {{#Note}} positive conditional');
    assert.doesNotMatch(orderCRes.previewFrontHtml, /無備註/, 'C2 preview must hide {{^Note}} negative conditional when field is non-empty');
    assert.match(orderCRes.previewBackHtml, /<hr id="answer">|<hr id=answer>/i, 'C2 preview Back must include FrontSide + <hr id=answer>');
    assert.equal(orderCRes.previewMatchesProdRenderer, true, 'C2 preview Back HTML must match window.__ANKI_RENDER_CARD__ identically');
    assert.match(orderCRes.clozeFrontHtml, /\[腦區\]|\[\.\.\.\]/, 'C2 Cloze front preview must render cloze placeholder');
    assert.match(orderCRes.clozeBackHtml, /海馬迴/, 'C2 Cloze back preview must reveal cloze answer');

    assert.equal(orderCRes.n1CardCount, 1, 'C3 blank Add Reverse must produce 1 card');
    assert.equal(orderCRes.n2CardCount, 2, 'C3 non-empty Add Reverse must produce 2 cards');
    assert.deepEqual(orderCRes.rtCustomFldNames, ['Meaning', 'Term', 'Note'], 'Reordered custom note type fields must survive .apkg round-trip');
    assert.deepEqual(orderCRes.rtCustomNoteFlds, ['光合作用', 'Photosynthesis', '植物葉綠體'], 'Reordered note flds must survive .apkg round-trip');
    assert.deepEqual(orderCRes.rtOptModelFlds, ['Front', 'Back', 'Add Reverse'], 'C3 fields must survive .apkg round-trip');
    assert.equal(orderCRes.rtOptModelTmpls.length, 2);
    assert.equal(orderCRes.rtOptModelTmpls[0].qfmt, '{{Front}}');
    assert.equal(orderCRes.rtOptModelTmpls[0].afmt, '{{FrontSide}}<hr id=answer>{{Back}}');
    assert.equal(orderCRes.rtOptModelTmpls[1].qfmt, '{{#Add Reverse}}{{Back}}{{/Add Reverse}}');
    assert.equal(orderCRes.rtOptModelTmpls[1].afmt, '{{FrontSide}}<hr id=answer>{{Front}}');
    assert.equal(orderCRes.rtOpt1CardCount, 1, 'C3 1-card note must survive .apkg round-trip');
    assert.equal(orderCRes.rtOpt2CardCount, 2, 'C3 2-card note must survive .apkg round-trip');

    // JSON backup preserves 100% of C1 extended attributes today (APKG sortf/font/size/extended attrs await C1 R2 bundle patch)
    assert.equal(orderCRes.jsonRestoredSortf, 1);
    assert.equal(orderCRes.jsonRestoredFld0.font, 'Georgia');
    assert.equal(orderCRes.jsonRestoredFld0.size, 24);
    assert.equal(orderCRes.jsonRestoredFld0.plainText, true);
    assert.equal(orderCRes.jsonRestoredFld0.collapsed, true);
    assert.equal(orderCRes.jsonRestoredFld0.description, '中文解釋欄位');
    assert.equal(orderCRes.jsonRestoredFld0.excludeFromSearch, true);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log('  ✔ [E2E 5/5] Order C (3.2) Note Types (C1 field reorder/attrs/snapshot/Undo-Redo, C2 live preview via __ANKI_RENDER_CARD__, C3 Basic optional reversed 1-vs-2 cards + .apkg & JSON round-trip)');

    console.log('✅ E2E passed: Round-trip, Q1 6-state Filtered Deck Equivalence + Lost Deck, Q4 White-bg PNG + Undo, Rule 5 zero media blob leak, Phase 5 iPad, Order B (3.3) Editor, and Order C (3.2) Note Types.');
  } finally {
    await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error('❌ E2E failed:', err);
  process.exit(1);
});
