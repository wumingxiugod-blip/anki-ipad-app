import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { collectPrecacheAssets, computePrecacheAssetHashes, computeManifestHash } from '../scripts/generate-sw-precache.mjs';
import { generateFsrs6GoldenData } from '../scripts/generate-fsrs6-golden.mjs';

const require = createRequire(import.meta.url);
const katex = require('katex');
require('katex/dist/contrib/mhchem.js');

function loadBrowserModule(relPath) {
  const code = fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    Error,
    JSON,
    Promise,
    URLSearchParams,
    encodeURIComponent,
    isFinite,
    parseFloat,
    parseInt
  });
  return mod.exports;
}

const sanitizer = loadBrowserModule('../assets/anki-sanitizer.js');
const mathRenderer = loadBrowserModule('../assets/anki-math-renderer.js');
const fsrsOpt = loadBrowserModule('../assets/anki-fsrs-optimizer.js');
const persistence = loadBrowserModule('../assets/anki-persistence.js');
const ioStudio = loadBrowserModule('../assets/anki-io-studio.js');
const browserMenus = loadBrowserModule('../assets/anki-browser-menus.js');
const gdriveSync = loadBrowserModule('../assets/anki-gdrive-sync.js');
const completeSuite = loadBrowserModule('../assets/anki-complete-suite.js');
const profileStore = loadBrowserModule('../assets/anki-profile-store.js');
const powerFeatures = loadBrowserModule('../assets/anki-power-features.js');
const toolsDialogs = loadBrowserModule('../assets/anki-tools-dialogs.js');
const undoManager = loadBrowserModule('../assets/anki-undo-manager.js');
const exportTools = loadBrowserModule('../assets/anki-export-tools.js');
const phase1 = loadBrowserModule('../assets/anki-phase1-safety.js');
const phase5 = loadBrowserModule('../assets/anki-phase5-ipad-a11y.js');
const editorV33 = loadBrowserModule('../assets/anki-editor-v33.js');
const noteTypesV32 = loadBrowserModule('../assets/anki-notetypes-v32.js');
const buildMeta = loadBrowserModule('../assets/anki-build-meta.js');

test('HTML sanitizer strips XSS scripts, event handlers, and javascript: URIs while preserving Anki markup', () => {
  const dirty =
    '<div class="io-inner"><img src="photo.jpg" onerror="alert(1)"><script>alert("xss")</script>' +
    '<a href="javascript:alert(2)">click</a><iframe src="https://evil.test"></iframe>' +
    '<span class="cloze">答案</span></div>';
  const clean = sanitizer.sanitizeCardHtml(dirty);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /onerror/i);
  assert.doesNotMatch(clean, /javascript:/i);
  assert.doesNotMatch(clean, /<iframe/i);
  assert.match(clean, /class="io-inner"/);
  assert.match(clean, /photo\.jpg/);
  assert.match(clean, /class="cloze"/);
});

test('Offline KaTeX renderer converts Anki MathJax & LaTeX tags without corrupting HTML or currency', () => {
  const sample =
    '<div>Price is $5. Inline: \\(x^2 + y^2 = r^2\\) and [$]\\alpha + \\beta[/$].</div>' +
    '<div>Display: $$\\int_0^1 x\\,dx = \\frac{1}{2}$$ and [latex]E=mc^2[/latex]</div>';
  const rendered = mathRenderer.renderMathInHtml(sample, katex);
  assert.match(rendered, /Price is \$5\./);
  assert.match(rendered, /class="katex"/);
  assert.match(rendered, /katex-display/);
  assert.doesNotMatch(rendered, /\[latex\]/);
  assert.doesNotMatch(rendered, /\[\$\]/);
});

test('FSRS-6 optimizer (21 params) evaluates, migrates 19->21 losslessly, improves Log-Loss, exports revlog CSV, and reschedules existing review cards', () => {
  assert.throws(() => fsrsOpt.parseWeightsString('1,2,3'), /21/);
  const parsed = fsrsOpt.parseWeightsString(fsrsOpt.DEFAULT_W.join(', '));
  assert.equal(parsed.length, 21);
  // 19-param FSRS-5 weights migrate cleanly to 21-param FSRS-6 with [0.0, 0.5]
  const legacy19 = fsrsOpt.DEFAULT_W.slice(0, 19);
  const migrated = fsrsOpt.parseWeightsString(legacy19.join(', '));
  assert.equal(migrated.length, 21);
  assert.equal(migrated[19], 0.0);
  assert.equal(migrated[20], 0.5);

  // Synthetic review history: 60 cards reviewed 3 times each (120 cross-review samples >= 100 min gate, < 1000 warning)
  const logs = [];
  const base = Date.now() - 60 * 86400000;
  for (let c = 1; c <= 60; c++) {
    logs.push({ cardId: c, deckId: 1, rating: 3, reviewedAt: base, lastIvl: 0, timeSpentMs: 2500 });
    logs.push({ cardId: c, deckId: 1, rating: c % 5 === 0 ? 1 : 3, reviewedAt: base + 3 * 86400000, lastIvl: 3, timeSpentMs: 3000 });
    logs.push({ cardId: c, deckId: 1, rating: c % 4 === 0 ? 1 : 4, reviewedAt: base + 12 * 86400000, lastIvl: 9, timeSpentMs: 2200 });
  }

  const res = fsrsOpt.optimizeFsrsWeights(logs, fsrsOpt.DEFAULT_W, 2);
  assert.equal(res.ok, true);
  assert.equal(res.lowSampleWarning, true);
  assert.match(res.warning || '', /結果可能不穩定/);
  assert.equal(res.weights.length, 21);
  assert.ok(res.before.sampleCount === 120);
  assert.ok(res.after.logLoss <= res.before.logLoss + 1e-4);

  const csv = fsrsOpt.exportRevlogCsv(logs.slice(0, 2));
  assert.match(csv, /^card_id,review_time,review_rating,review_state,review_duration\n/);
  assert.equal(csv.split('\n').length, 3);

  // Rescheduling existing cards skips new/unreviewed cards and updates review cards' ivl/due/fsrsState
  const nowSec = Math.floor(Date.now() / 1000);
  const cards = [
    { id: 1, queue: 2, type: 2, ivl: 5, due: nowSec + 5 * 86400, factor: 2500, reps: 3 },
    { id: 99, queue: 0, type: 0, ivl: 0, due: 1, factor: 2500, reps: 0 }
  ];
  const rRes = fsrsOpt.rescheduleCardsWithFsrs(cards, logs, res.weights, 0.9, 36500, nowSec);
  assert.equal(rRes.rescheduledCount, 1);
  assert.equal(rRes.updatedCards[0].id, 1);
  assert.ok(rRes.updatedCards[0].ivl >= 1);
  assert.ok(rRes.fsrsStateUpdates['1'] && rRes.fsrsStateUpdates['1'].s > 0);
  assert.equal(rRes.fsrsStateUpdates['99'], undefined);
});

test('FSRS-6 core formulas in complete-suite match expected golden ranges and monotonicity', () => {
  const w = completeSuite.DEFAULT_W;
  assert.equal(w.length, 21);
  const s1 = completeSuite.initS(1, w);
  const s3 = completeSuite.initS(3, w);
  const s4 = completeSuite.initS(4, w);
  assert.ok(s1 < s3 && s3 < s4, 'Initial stability must increase with rating');

  const d1 = completeSuite.initD(1, w);
  const d4 = completeSuite.initD(4, w);
  assert.ok(d1 > d4, 'Initial difficulty must decrease with higher rating');

  const r0 = completeSuite.retrievability(0, 10);
  const r10 = completeSuite.retrievability(10, 10);
  assert.equal(r0, 1);
  assert.ok(Math.abs(r10 - 0.9) < 0.005, 'Retrievability at t=S should be ~0.90');

  const ivl90 = completeSuite.nextIntervalDays(10, 0.9, 36500);
  const ivl95 = completeSuite.nextIntervalDays(10, 0.95, 36500);
  assert.equal(ivl90, 10);
  assert.ok(ivl95 < ivl90, 'Higher target retention yields shorter interval');

  const sRecall = completeSuite.nextRecallS(5, 10, 0.9, 3, w);
  const sForget = completeSuite.nextForgetS(5, 10, 0.9, w);
  assert.ok(sRecall > 10, 'Successful recall increases stability');
  assert.ok(sForget < 10 && sForget > 0, 'Lapse decreases stability while remaining positive');
});

test('Persistence guard detects overdue backups, data loss, invalid snapshots, and prunes daily/weekly/monthly retention slots', () => {
  const now = 1_700_000_000_000;
  assert.equal(persistence.isBackupOverdue({}, 0, now), false);
  assert.equal(persistence.isBackupOverdue({ lastBackupAt: now - 2 * 86400000, reminderDays: 7 }, 20, now), false);
  assert.equal(persistence.isBackupOverdue({ lastBackupAt: now - 8 * 86400000, reminderDays: 7 }, 20, now), true);

  assert.equal(persistence.detectPossibleDataLoss({ knownCardCount: 42, knownDeckCount: 2 }, 0, 0), true);
  assert.equal(persistence.detectPossibleDataLoss({ knownCardCount: 42, knownDeckCount: 2 }, 1, 10), false);

  assert.throws(() => persistence.validateBackupSnapshot({ decks: [] }), /缺少必要欄位/);
  const polluted = JSON.parse('{"__proto__":{"admin":true},"decks":[],"models":[],"notes":[],"cards":[]}');
  assert.throws(() => persistence.validateBackupSnapshot(polluted), /不安全/);

  const valid = persistence.validateBackupSnapshot({
    decks: [{ id: 1, name: 'Test' }],
    models: [],
    notes: [],
    cards: []
  });
  assert.equal(valid.decks.length, 1);
  assert.equal(valid.reviewLogs.length, 0);

  // Retention rotation: 6 daily backups across 6 days + older backups across weeks & months
  const day = 86400000;
  const backups = [
    { id: 'd1', createdAt: now - 0 * day },
    { id: 'd2', createdAt: now - 1 * day },
    { id: 'd3', createdAt: now - 2 * day },
    { id: 'd4', createdAt: now - 3 * day },
    { id: 'w1', createdAt: now - 10 * day },
    { id: 'w2', createdAt: now - 18 * day },
    { id: 'm1', createdAt: now - 45 * day },
    { id: 'm2', createdAt: now - 80 * day },
    { id: 'old', createdAt: now - 200 * day }
  ];
  const pruned = persistence.pruneAutoBackups(backups, { dailyBackups: 2, weeklyBackups: 2, monthlyBackups: 1 }, now);
  const keepIds = pruned.kept.map((x) => x.id);
  const removeIds = pruned.removed.map((x) => x.id);
  assert.ok(keepIds.includes('d1'));
  assert.ok(keepIds.includes('d2'));
  assert.ok(removeIds.length >= 2);
  assert.equal(keepIds.length + removeIds.length, backups.length);
});

test('Image Occlusion Studio builds percentage-aligned .io-inner front and answer HTML for both rect and ellipse shapes', () => {
  const boxes = [
    { x: 10, y: 20, w: 30, h: 15, shape: 'rect' },
    { x: 50, y: 60, w: 20, h: 10, shape: 'ellipse' }
  ];
  const front = ioStudio.buildIoCardHtml('io_123.png', boxes, 0, true, false);
  const back = ioStudio.buildIoCardHtml('io_123.png', boxes, 0, true, true);
  assert.match(front, /class="io-inner"/);
  assert.match(front, /src="io_123\.png"/);
  assert.match(front, /left:10\.00%/);
  assert.match(front, /#ef4444/);
  assert.match(front, /#f59e0b/);
  assert.match(front, /border-radius:50%/);
  assert.match(back, /io-revealed/);
  assert.match(back, /border-radius:50%/);
});

test('Mobile Card Browser resolves valid panes and auto-switches to list only when filter query changes', () => {
  assert.equal(browserMenus.resolveMobileBrowserPane('sidebar'), 'sidebar');
  assert.equal(browserMenus.resolveMobileBrowserPane('list'), 'list');
  assert.equal(browserMenus.resolveMobileBrowserPane('editor'), 'editor');
  assert.equal(browserMenus.resolveMobileBrowserPane('unknown'), 'list');
  assert.equal(browserMenus.resolveMobileBrowserPane(null), 'list');

  assert.equal(browserMenus.shouldAutoSwitchToListAfterFilter('', 'deck:"Demo"', false), true);
  assert.equal(browserMenus.shouldAutoSwitchToListAfterFilter('is:due', 'is:due', false), false);
  assert.equal(browserMenus.shouldAutoSwitchToListAfterFilter('', 'is:due', true), false);
});

test('Recursive-descent Anki search parser handles boolean grouping, negations, wildcards, field selectors, and syntax errors', () => {
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const model = {
    id: 10,
    name: '基本問答',
    flds: [{ name: '正面', ord: 0 }, { name: '背面', ord: 1 }],
    tmpls: [{ name: '卡片 1', ord: 0 }]
  };
  const items = [
    {
      card: { id: 101, nid: 501, did: 1, ord: 0, queue: 2, type: 2, ivl: 14, reps: 5, lapses: 8, factor: 2500, flags: 1, due: nowSec - 86400 },
      note: { id: 501, mid: 10, flds: ['歐拉公式 Café', 'e^{iπ}+1=0'], tags: ['數學', 'leech', 'marked'], mod: nowSec - 3600 },
      model,
      deck: { id: 1, name: '科學::數學' },
      modelName: '基本問答'
    },
    {
      card: { id: 102, nid: 502, did: 2, ord: 0, queue: -1, type: 0, ivl: 0, reps: 0, lapses: 0, factor: 2500, flags: 0, due: 1 },
      note: { id: 502, mid: 10, flds: ['Apple', '蘋果'], tags: ['英文'], mod: nowSec - 86400 * 10 },
      model,
      deck: { id: 2, name: '語言::英文' },
      modelName: '基本問答'
    }
  ];

  // Grouping + OR + negated term
  assert.equal(completeSuite.evalAnkiSearch('(tag:數學 or tag:英文) -is:suspended', items[0], nowMs), true);
  assert.equal(completeSuite.evalAnkiSearch('(tag:數學 or tag:英文) -is:suspended', items[1], nowMs), false);

  // Negated parenthesized group
  assert.equal(completeSuite.evalAnkiSearch('-(tag:英文 or is:new)', items[0], nowMs), true);
  assert.equal(completeSuite.evalAnkiSearch('-(tag:英文 or is:new)', items[1], nowMs), false);

  // Field-specific selector, note/card/cid/nid, is:leech, is:overdue, prop:due<0
  assert.equal(completeSuite.evalAnkiSearch('正面:歐拉', items[0], nowMs), true);
  assert.equal(completeSuite.evalAnkiSearch('正面:歐拉', items[1], nowMs), false);
  assert.equal(completeSuite.evalAnkiSearch('note:"基本問答" card:"卡片 1" cid:101 nid:501', items[0], nowMs), true);
  assert.equal(completeSuite.evalAnkiSearch('is:leech is:overdue prop:due<0 prop:ivl>=10', items[0], nowMs), true);

  // Wildcards * and _
  assert.equal(completeSuite.evalAnkiSearch('正面:App_e', items[1], nowMs), true);
  assert.equal(completeSuite.evalAnkiSearch('deck:科學*', items[0], nowMs), true);

  // Accent-insensitive matching
  assert.equal(completeSuite.evalAnkiSearch('cafe', items[0], nowMs, { ignoreAccents: true }), true);
  assert.equal(completeSuite.evalAnkiSearch('cafe', items[0], nowMs, { ignoreAccents: false }), false);

  // Syntax errors must be explicitly flagged instead of silently passing
  assert.equal(completeSuite.validateAnkiSearch('(tag:數學').valid, false);
  assert.equal(completeSuite.validateAnkiSearch('OR is:new').valid, false);
  assert.equal(completeSuite.validateAnkiSearch('re:[invalid').valid, false);
  assert.equal(completeSuite.validateAnkiSearch('prop:broken').valid, false);
  assert.equal(completeSuite.validateAnkiSearch('(tag:數學 or tag:英文) -is:suspended').valid, true);
});

test('Google Drive sync merge honors deletion tombstones, detects conflicts, merges FSRS state/weights, and plans paginated media sync', async () => {
  const t0 = 1_700_000_000_000;
  const localSnap = {
    version: 2,
    updatedAt: t0 + 5000,
    decks: [
      { id: 1, name: 'Deck A (Local Edit)', mod: t0 + 4000 },
      { id: 3, name: 'Recreated Deck', mod: t0 + 9000 }
    ],
    models: [],
    notes: [
      { id: 10, flds: ['Local Q', 'Local A'], mod: t0 + 4000 }
    ],
    cards: [
      { id: 100, nid: 10, did: 1, ivl: 5, mod: t0 + 4000 }
    ],
    reviewLogs: [
      { cardId: 100, reviewedAt: t0 + 1000, rating: 3 }
    ],
    fsrsState: {
      '100': { s: 4.2, d: 5.0, lastReview: t0 + 2000 }
    },
    fsrsWeights: { default: [0.4, 0.6] },
    tombstones: {
      decks: { '2': t0 + 6000 },
      models: {},
      notes: { '20': t0 + 6000 },
      cards: {},
      media: { 'deleted.png': t0 + 6000 }
    },
    mediaManifest: {}
  };

  const remoteSnap = {
    version: 2,
    updatedAt: t0 + 7000,
    decks: [
      { id: 1, name: 'Deck A (Remote Edit)', mod: t0 + 6000 },
      { id: 2, name: 'Deleted Deck Should Not Resurrect', mod: t0 + 2000 },
      { id: 3, name: 'Old Deck', mod: t0 + 1000 }
    ],
    models: [],
    notes: [
      { id: 10, flds: ['Remote Q', 'Remote A'], mod: t0 + 6000 },
      { id: 20, flds: ['Deleted Note'], mod: t0 + 1000 }
    ],
    cards: [
      { id: 100, nid: 10, did: 1, ivl: 12, mod: t0 + 6000 },
      { id: 200, nid: 20, did: 1, ivl: 3, mod: t0 + 1000 }
    ],
    reviewLogs: [
      { cardId: 100, reviewedAt: t0 + 1000, rating: 3 }, // duplicate
      { cardId: 100, reviewedAt: t0 + 5000, rating: 4 }
    ],
    fsrsState: {
      '100': { s: 9.5, d: 4.8, lastReview: t0 + 5000 }
    },
    fsrsWeights: { default: [0.5, 0.7] },
    tombstones: {
      decks: { '3': t0 + 3000 }, // Recreated Deck at t0+9000 is newer than tombstone at t0+3000
      models: {},
      notes: {},
      cards: {},
      media: {}
    },
    mediaManifest: {}
  };

  const merged = gdriveSync.mergeSyncSnapshots(localSnap, remoteSnap, t0);
  // Deck 2 must stay deleted; Deck 3 (recreated after tombstone) must survive
  const deckIds = merged.decks.map((d) => d.id);
  assert.ok(!deckIds.includes(2), 'Tombstoned deck must not resurrect');
  assert.ok(deckIds.includes(3), 'Deck recreated after tombstone must survive');
  // Card 200 belonging to tombstoned note 20 must be pruned
  assert.ok(!merged.cards.some((c) => c.id === 200), 'Orphan card of tombstoned note must be pruned');
  // Two-way conflict detected because both local & remote edited Deck 1 / Note 10 after lastSyncAt (t0)
  assert.ok(merged._meta.conflicts.length >= 2, 'Simultaneous edits since lastSyncAt should be logged as conflicts');
  // ReviewLogs deduplicated idempotently
  assert.equal(merged.reviewLogs.length, 2);
  // FSRS state picks newer lastReview timestamp (remote s: 9.5) and newer weights
  assert.equal(merged.fsrsState['100'].s, 9.5);
  assert.deepEqual(JSON.parse(JSON.stringify(merged.fsrsWeights.default)), [0.5, 0.7]);

  // Incremental media sync plan handles new, same-name SHA-256 updated, and tombstoned deletions
  const plan = gdriveSync.computeMediaSyncPlan(
    [
      { name: 'new_local.png', size: 100, hash: 'h1', updatedAt: t0 + 5000 },
      { name: 'same_updated.png', size: 200, hash: 'h_new', updatedAt: t0 + 8000 },
      { name: 'deleted.png', size: 50, hash: 'h_del', updatedAt: t0 + 1000 }
    ],
    [
      { id: 'f1', name: 'media__same_updated.png', size: '200', modifiedTime: new Date(t0 + 2000).toISOString(), appProperties: { sha256: 'h_old' } },
      { id: 'f2', name: 'media__remote_only.mp3', size: '300', modifiedTime: new Date(t0 + 4000).toISOString(), mimeType: 'audio/mpeg' },
      { id: 'f3', name: 'media__deleted.png', size: '50', modifiedTime: new Date(t0 + 1000).toISOString() }
    ],
    { 'deleted.png': t0 + 6000 },
    'merge'
  );
  assert.ok(plan.toUpload.some((x) => x.name === 'new_local.png' && x.existingFileId === null));
  assert.ok(plan.toUpload.some((x) => x.name === 'same_updated.png' && x.existingFileId === 'f1' && x.reason === 'updated'));
  assert.ok(plan.toDownload.some((x) => x.name === 'remote_only.mp3'));
  assert.ok(plan.toDeleteRemote.some((x) => x.name === 'deleted.png' && x.fileId === 'f3'));
  assert.ok(plan.toDeleteLocal.some((x) => x.name === 'deleted.png'));

  // Paginated Drive listing loops nextPageToken across multiple pages
  let calls = 0;
  const listed = await gdriveSync.listAllDriveFilesPaginated('folder-123', async (url) => {
    calls++;
    if (calls === 1) {
      assert.ok(!url.includes('pageToken='));
      return { files: [{ id: '1', name: 'a.png' }], nextPageToken: 'PAGE_2' };
    }
    assert.ok(url.includes('pageToken=PAGE_2'));
    return { files: [{ id: '2', name: 'b.png' }] };
  });
  assert.equal(calls, 2);
  assert.equal(listed.length, 2);
});

test('Check Database integrity audit detects orphan cards, corrupt schedules, empty notes, missing media, and builds safe repair plan', () => {
  const dirtyData = {
    decks: [{ id: 1, name: 'Main' }],
    models: [{ id: 10, name: 'Basic', flds: [{ name: 'Front' }, { name: 'Back' }] }],
    notes: [
      { id: 100, mid: 10, flds: ['Hello <img src="missing.png">', 'World'] },
      { id: 101, mid: 999, flds: ['   ', ''] } // orphan model + empty fields
    ],
    cards: [
      { id: 1000, nid: 100, did: 1, ivl: 5, due: 100, factor: 2500, queue: 2, reps: 2, lapses: 0 },
      { id: 1001, nid: 888, did: 1, ivl: 1, due: 100, factor: 2500, queue: 0, reps: 0, lapses: 0 }, // orphan note
      { id: 1002, nid: 100, did: 777, ivl: -3, due: Number.NaN, factor: 2500, queue: 2, reps: 1, lapses: 0 } // orphan deck + corrupt sched
    ],
    media: []
  };

  const report = toolsDialogs.auditDatabaseIntegrity(dirtyData);
  assert.equal(report.healthy, false);
  assert.deepEqual(JSON.parse(JSON.stringify(report.issues.orphanNoteCards)), [1001]);
  assert.deepEqual(JSON.parse(JSON.stringify(report.issues.orphanDeckCards)), [1002]);
  assert.deepEqual(JSON.parse(JSON.stringify(report.issues.corruptScheduleCards)), [1002]);
  assert.deepEqual(JSON.parse(JSON.stringify(report.issues.orphanModelNotes)), [101]);
  assert.deepEqual(JSON.parse(JSON.stringify(report.issues.emptyFieldNotes)), [101]);
  assert.deepEqual(JSON.parse(JSON.stringify(report.issues.missingMediaRefs)), ['missing.png']);

  const plan = toolsDialogs.buildDatabaseRepairPlan(dirtyData);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.deleteCardIds)), [1001]);
  assert.equal(plan.updatedCards.length, 1);
  assert.equal(plan.updatedCards[0].did, 1);
  assert.ok(plan.updatedCards[0].ivl >= 0);
  assert.ok(Number.isFinite(plan.updatedCards[0].due));
  assert.equal(plan.updatedNotes.length, 1);
  assert.equal(plan.updatedNotes[0].mid, 10);
});

test('Undo manager stack pushes, undoes, redoes, clears redo branch on new edit, and enforces maxSize', () => {
  const s = undoManager.createUndoStack(2);
  s.push({ label: 'op1', ops: [{ table: 'notes', key: 1, before: { id: 1, v: 'a' }, after: { id: 1, v: 'b' } }] });
  s.push({ label: 'op2', ops: [{ table: 'notes', key: 1, before: { id: 1, v: 'b' }, after: { id: 1, v: 'c' } }] });
  s.push({ label: 'op3', ops: [{ table: 'notes', key: 1, before: { id: 1, v: 'c' }, after: { id: 1, v: 'd' } }] });

  assert.deepEqual(JSON.parse(JSON.stringify(s.size())), { undo: 2, redo: 0 });
  const u1 = s.undo();
  assert.equal(u1.label, 'op3');
  assert.equal(s.canRedo(), true);
  const r1 = s.redo();
  assert.equal(r1.label, 'op3');
  assert.equal(s.canRedo(), false);

  s.undo();
  s.push({ label: 'op4', ops: [{ table: 'cards', key: 9, before: null, after: { id: 9 } }] });
  assert.equal(s.canRedo(), false);
  assert.equal(s.peekUndo().label, 'op4');
});

test('Plain-text TSV exporter emits official Anki #headers and RFC-4180 escaped rows', () => {
  const result = exportTools.exportNotesToPlainText(
    {
      decks: [{ id: 1, name: '科學::物理' }],
      models: [{ id: 10, name: '基本問答', flds: [{ name: '正面' }, { name: '背面' }] }],
      notes: [
        { id: 1, mid: 10, flds: ['<b>Force</b>', 'F = m\ta\n"Newton"'], tags: ['物理', '力學'] }
      ],
      cards: [{ id: 100, nid: 1, did: 1 }]
    },
    { deckId: 'all', includeHtml: true, includeDeck: true, includeNotetype: true, includeTags: true }
  );

  assert.equal(result.noteCount, 1);
  assert.match(result.text, /^#separator:tab\n#html:true\n#notetype column:1\n#deck column:2\n#tags column:5\n/);
  assert.match(result.text, /基本問答\t科學::物理\t<b>Force<\/b>\t"F = m\ta\n""Newton"""\t物理 力學/);
});

// =========================================================================
// v19 DESKTOP PARITY SUITES (P0 / P1 / P2)
// =========================================================================

test('Profile store isolates keys per profile, migrates legacy keys once, and round-trips APKG due & dconf', () => {
  assert.equal(profileStore.getScopedKey('anki_ipad_fsrs_state_v1', 'default'), 'anki_ipad_fsrs_state_v1__profile_default');
  assert.equal(profileStore.getScopedKey('anki_ipad_fsrs_state_v1', 'med_user'), 'anki_ipad_fsrs_state_v1__profile_med_user');

  const backing = new Map([['anki_ipad_fsrs_state_v1', '{"1":{"s":5,"d":4}}']]);
  const storage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v))
  };
  const migrated = profileStore.migrateLegacyStorage(storage, 'default');
  assert.ok(migrated.migrated.length >= 1);
  assert.equal(backing.get('anki_ipad_fsrs_state_v1__profile_default'), '{"1":{"s":5,"d":4}}');
  // Second migration is idempotent
  assert.equal(profileStore.migrateLegacyStorage(storage, 'default').migrated.length, 0);

  // APKG due conversion round-trip (col.crt -> day offset -> Unix seconds)
  const colCrt = 1700000000;
  const reviewCard = { id: 10, queue: 2, due: colCrt + 15 * 86400 };
  const exportedDue = profileStore.computeDueForApkgExport(reviewCard, colCrt);
  assert.equal(exportedDue, 15);
  const reimportedDue = profileStore.computeDueFromApkgImport({ queue: 2, due: exportedDue }, colCrt);
  assert.equal(reimportedDue, colCrt + 15 * 86400);

  // dconf export -> import round-trip
  const decks = [{ id: 100, name: '生理學' }];
  const optsMap = {
    '100': { newPerDay: 35, revPerDay: 250, learningSteps: '2m 15m', relearningSteps: '12m', maxInterval: 1800, leechThreshold: 6, leechAction: 'suspend', buryNewSiblings: true, buryRevSiblings: false }
  };
  const built = JSON.parse(JSON.stringify(profileStore.buildDconfFromDeckOptions(decks, optsMap)));
  const confId = built.deckConfMap['100'];
  assert.ok(confId > 1);
  assert.equal(built.dconf[String(confId)].new.perDay, 35);
  assert.equal(built.dconf[String(confId)].rev.perDay, 250);
  const rawDecks = { '100': { id: 100, name: '生理學', conf: confId } };
  const extracted = JSON.parse(JSON.stringify(profileStore.extractDeckOptionsFromDconf(built.dconf, rawDecks)));
  assert.equal(extracted['100'].newPerDay, 35);
  assert.equal(extracted['100'].revPerDay, 250);
  assert.equal(extracted['100'].learningSteps, '2m 15m');
  assert.equal(extracted['100'].leechAction, 'suspend');
});

test('Math renderer supports offline mhchem chemistry equations and Cloze-in-Math safely', () => {
  const chem = mathRenderer.renderMathInHtml('反應式：\\(\\ce{H2O + CO2 -> H2CO3}\\)', katex);
  assert.match(chem, /katex-html/);
  assert.doesNotMatch(chem.replace(/<annotation[\s\S]*?<\/annotation>/g, ''), /\\ce\{/);

  const clozeMath = mathRenderer.renderMathInHtml('\\(<span class="cloze-mask">[...]</span> + y^2 = r^2\\)', katex);
  assert.match(clozeMath, /katex-html/);
  assert.doesNotMatch(clozeMath, /<span class="cloze-mask">/);
});

test('FSRS-5 short-term W[17]/W[18], configurable learning steps, interval fuzz, v3 day cutoff, and SM-2 deckOptions', () => {
  const w = completeSuite.DEFAULT_W;
  const stAgain = completeSuite.nextShortTermS(2.0, 1, w);
  const stGood = completeSuite.nextShortTermS(2.0, 3, w);
  assert.ok(stAgain < 2.0, 'Again rating should decrease short-term stability');
  assert.ok(stGood > 2.0, 'Good rating should increase short-term stability via W[17]/W[18]');

  assert.deepEqual(JSON.parse(JSON.stringify(completeSuite.parseLearningStepsSec('2m 15m 1h'))), [120, 900, 3600]);

  const cardNew = { id: 901, did: 1, queue: 0, type: 0, ivl: 0, factor: 2500, reps: 0, lapses: 0, left: 0 };
  const sched = completeSuite.fsrsScheduleCard(cardNew, null, {
    fsrsEnabled: true,
    learningSteps: '3m 20m',
    relearningSteps: '15m',
    nowMs: 1700000000000,
    fsrsMap: {},
    randFn: () => 0.5
  });
  assert.equal(sched[1].newDue - 1700000000, 180, 'Again should use configured 3m first step');
  assert.equal(sched[3].newDue - 1700000000, 1200, 'Good should advance to configured 20m second step');
  assert.equal(sched[3].newLeft, 1001, 'Remaining steps should decrement to 1 (1001)');

  const fuzzLow = completeSuite.applyIntervalFuzz(30, 36500, () => 0);
  const fuzzHigh = completeSuite.applyIntervalFuzz(30, 36500, () => 0.999);
  assert.ok(fuzzLow < 30 && fuzzHigh > 30, 'Fuzz should spread intervals symmetrically');

  // Local timezone v3 day cutoff
  const cutoff2am = completeSuite.getStudyDayStartSec(new Date(2026, 5, 10, 2, 0, 0).getTime(), 4);
  const cutoff6am = completeSuite.getStudyDayStartSec(new Date(2026, 5, 10, 6, 0, 0).getTime(), 4);
  assert.equal(cutoff6am - cutoff2am, 86400);

  // SM-2 deckOptions when FSRS disabled
  const revCard = { id: 902, did: 1, queue: 2, type: 2, ivl: 10, factor: 2500, reps: 3, lapses: 0, left: 0 };
  const sm2 = completeSuite.scheduleCardUnified(revCard, null, {
    fsrsEnabled: false,
    intervalModifier: 1.5,
    hardIntervalFactor: 1.2,
    easyBonus: 1.4,
    enableFuzz: false,
    nowMs: 1700000000000
  });
  assert.equal(sm2[3].intervalDays, Math.round(10 * 2.5 * 1.5));
  assert.equal(sm2[2].intervalDays, Math.round(10 * 1.2 * 1.5));
});

test('v3 buildStudyQueue enforces daily new/review limits, sibling burying, and learnAheadLimit', () => {
  const nowMs = new Date(2026, 5, 10, 10, 0, 0).getTime();
  const nowSec = Math.floor(nowMs / 1000);
  const cards = [
    { id: 1, nid: 101, did: 1, queue: 1, due: nowSec + 600 }, // learning within 20m learn-ahead
    { id: 2, nid: 102, did: 1, queue: 2, due: nowSec - 100 }, // review due
    { id: 3, nid: 102, did: 1, queue: 2, due: nowSec - 50 },  // review sibling of nid 102 -> buried!
    { id: 4, nid: 103, did: 1, queue: 2, due: nowSec - 20 },  // review due #2
    { id: 5, nid: 201, did: 1, queue: 0, due: 1 },            // new #1
    { id: 6, nid: 201, did: 1, queue: 0, due: 2 },            // new sibling of nid 201 -> buried!
    { id: 7, nid: 202, did: 1, queue: 0, due: 3 },            // new #2
    { id: 8, nid: 203, did: 1, queue: 0, due: 4 }             // new #3 (over newPerDay=2 limit)
  ];
  const queueIgnoreRev = completeSuite.buildStudyQueue(
    cards,
    [],
    { newPerDay: 2, revPerDay: 1, newReviewOrder: 'review_first', newIgnoreReviewLimit: true, buryNewSiblings: true, buryRevSiblings: true, nextDayStartsAt: 4 },
    { learnAheadLimit: 20, nextDayStartsAt: 4 },
    nowMs,
    50
  );
  const idsIgnoreRev = JSON.parse(JSON.stringify(queueIgnoreRev.map((c) => c.id)));
  assert.deepEqual(idsIgnoreRev, [1, 2, 5, 7]);

  // When newIgnoreReviewLimit is false and revPerDay=1 is fully consumed by card 2, new cards are capped to 0
  const queueRespectRev = completeSuite.buildStudyQueue(
    cards,
    [],
    { newPerDay: 2, revPerDay: 1, newIgnoreReviewLimit: false, buryNewSiblings: true, buryRevSiblings: true, nextDayStartsAt: 4 },
    { learnAheadLimit: 20, nextDayStartsAt: 4 },
    nowMs,
    50
  );
  const idsRespectRev = JSON.parse(JSON.stringify(queueRespectRev.map((c) => c.id)));
  assert.deepEqual(idsRespectRev, [1, 2]);
});

test('Leech evaluation tags note and suspends card when leechAction is suspend', () => {
  const orig = { id: 1, nid: 10, lapses: 7, queue: 2 };
  const updated = { id: 1, nid: 10, lapses: 8, queue: 3 };
  const note = { id: 10, tags: ['bio'] };
  const res = completeSuite.evaluateLeech(orig, updated, note, 1, { leechThreshold: 8, leechAction: 'suspend' });
  assert.equal(res.isLeech, true);
  assert.equal(res.shouldSuspend, true);
  assert.ok(res.updatedTags.includes('leech'));
});

test('True Filtered Decks borrow real card IDs with odid/odue, support 2nd filter, and return cleanly on Empty/Answer', () => {
  const data = {
    decks: [{ id: 1, name: '解剖學' }],
    models: [{ id: 10, name: 'Basic', flds: [{ name: 'Front' }, { name: 'Back' }] }],
    notes: [
      { id: 101, mid: 10, flds: ['Q1', 'A1'], tags: ['due'] },
      { id: 102, mid: 10, flds: ['Q2', 'A2'], tags: ['new'] },
      { id: 103, mid: 10, flds: ['Q3', 'A3'], tags: ['suspended'] }
    ],
    cards: [
      { id: 1001, nid: 101, did: 1, queue: 2, type: 2, due: 100, ivl: 12, factor: 2500, reps: 4, lapses: 0, left: 0 },
      { id: 1002, nid: 102, did: 1, queue: 0, type: 0, due: 1, ivl: 0, factor: 2500, reps: 0, lapses: 0, left: 0 },
      { id: 1003, nid: 103, did: 1, queue: -1, type: 0, due: 2, ivl: 0, factor: 2500, reps: 0, lapses: 0, left: 0 }
    ]
  };
  const plan = toolsDialogs.buildFilteredDeckPlan(
    data,
    {
      deckId: 9999,
      name: '考前篩選',
      query1: 'tag:due',
      limit1: 10,
      order1: 'due',
      enableSecond: true,
      query2: 'tag:new',
      limit2: 10,
      order2: 'due',
      reschedule: false
    },
    completeSuite.evalAnkiSearch
  );
  // Real card IDs borrowed, suspended card excluded, zero cloned IDs
  assert.deepEqual(JSON.parse(JSON.stringify(plan.borrowedCards.map((c) => c.id))), [1001, 1002]);
  assert.equal(plan.borrowedCards[0].odid, 1);
  assert.equal(plan.borrowedCards[0].oivl, 12);
  assert.equal(plan.deck.isFiltered, true);

  // Answering when reschedule === false returns original schedule untouched
  const answered = completeSuite.resolveFilteredCardOnAnswer(plan.borrowedCards[0], plan.borrowedCards[0], plan.deck);
  assert.equal(answered.did, 1);
  assert.equal(answered.ivl, 12);
  assert.equal(answered.odid, undefined);

  // Empty filtered deck restores all borrowed cards
  const restored = toolsDialogs.emptyFilteredDeckCards(plan.borrowedCards, 9999);
  assert.equal(restored.length, 2);
  assert.equal(restored[0].did, 1);
  assert.equal(restored[0].ivl, 12);
  assert.equal(restored[1].queue, 0);
});

test('Custom Study ahead mode respects N-day window and cram/preview_new do not reschedule', () => {
  const nowMs = 1700000000000;
  const nowSec = Math.floor(nowMs / 1000);
  const cards = [
    { id: 1, nid: 1, did: 1, queue: 2, due: nowSec + 1 * 86400 },
    { id: 2, nid: 2, did: 1, queue: 2, due: nowSec + 5 * 86400 },
    { id: 3, nid: 3, did: 1, queue: 0, due: 1 },
    { id: 4, nid: 4, did: 1, queue: -1, due: nowSec + 1 * 86400 }
  ];
  const aheadRes = powerFeatures.selectCustomStudyCards(cards, [], [], 'ahead', { days: 2 }, nowMs);
  assert.deepEqual(JSON.parse(JSON.stringify(aheadRes.cards.map((c) => c.id))), [1]);
  assert.equal(aheadRes.reschedule, true);

  const cramRes = powerFeatures.selectCustomStudyCards(cards, [], [], 'cram_all', { limit: 10 }, nowMs);
  assert.deepEqual(JSON.parse(JSON.stringify(cramRes.cards.map((c) => c.id))), [1, 2, 3]);
  assert.equal(cramRes.reschedule, false);
});

test('Empty Cards scanner detects missing cloze ordinals, empty front cards, and orphan cards', () => {
  const data = {
    models: [
      { id: 1, name: 'Basic', type: 0, flds: [{ name: 'Front' }, { name: 'Back' }], tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' }] },
      { id: 2, name: 'Cloze', type: 1, flds: [{ name: 'Text' }], tmpls: [{ name: 'Cloze', ord: 0, qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}' }] }
    ],
    notes: [
      { id: 10, mid: 1, flds: ['Valid Question', 'Ans'] },
      { id: 11, mid: 1, flds: ['   <br> ', 'Ans'] },
      { id: 12, mid: 2, flds: ['Only {{c1::one}} cloze'] }
    ],
    cards: [
      { id: 100, nid: 10, ord: 0 },
      { id: 101, nid: 11, ord: 0 }, // empty front
      { id: 102, nid: 12, ord: 0 }, // valid c1
      { id: 103, nid: 12, ord: 1 }, // missing c2 -> empty!
      { id: 104, nid: 999, ord: 0 } // orphan -> empty!
    ]
  };
  const found = toolsDialogs.findEmptyCards(data);
  assert.deepEqual(JSON.parse(JSON.stringify(found.map((x) => x.card.id).sort((a, b) => a - b))), [101, 103, 104]);
});

test('Native IO studio creates 1 single Note with N Cards and renders polygon SVG + labels', () => {
  const built = ioStudio.buildNativeIoNoteAndCards({
    nowMs: 1700000000000,
    imageName: 'heart.png',
    deckId: 5,
    header: '心臟構造',
    extra: '解剖筆記',
    hideAll: true,
    boxes: [
      { shape: 'rect', x: 10, y: 10, w: 20, h: 15, label: '左心室' },
      { shape: 'polygon', points: [{ x: 40, y: 40 }, { x: 60, y: 40 }, { x: 50, y: 65 }], label: '主動脈' }
    ]
  });
  assert.equal(built.cards.length, 2);
  assert.equal(built.cards[0].nid, built.note.id);
  assert.equal(built.cards[1].nid, built.note.id);
  assert.equal(built.cards[0].ord, 0);
  assert.equal(built.cards[1].ord, 1);

  const frontHtml = ioStudio.renderNativeIoPayload(built.note.flds[2], 1, false, '心臟構造', '解剖筆記', 'hide_all');
  assert.match(frontHtml, /<polygon/);
  assert.match(frontHtml, /主動脈/);
  assert.match(frontHtml, /左心室/);
});

test('Card Browser engines handle Set Due Date (!), Forget keepHistory, Change Note Type remap, Reposition, Duplicates, and Regex Find/Replace', () => {
  const sdKeep = browserMenus.parseSetDueDateInput('3', 20, 1000000);
  assert.equal(sdKeep.patch.ivl, 20, 'Without ! should preserve existing ivl');
  assert.equal(sdKeep.patch.due, 1000000 + 3 * 86400);

  const sdForce = browserMenus.parseSetDueDateInput('5!', 20, 1000000);
  assert.equal(sdForce.patch.ivl, 5, 'With ! should update ivl');

  const fgKeep = browserMenus.buildForgetCardPatch({ reps: 14, lapses: 3 }, true);
  assert.equal(fgKeep.queue, 0);
  assert.equal(fgKeep.reps, 14);
  assert.equal(fgKeep.lapses, 3);

  assert.deepEqual(JSON.parse(JSON.stringify(browserMenus.remapNoteFields(['A', 'B', 'C'], [2, 0, -1]))), ['C', 'A', '']);

  const repos = browserMenus.computeRepositionPlan(
    [{ id: 1, queue: 0, due: 10 }, { id: 2, queue: 0, due: 20 }],
    [{ id: 1, queue: 0, due: 10 }, { id: 2, queue: 0, due: 20 }, { id: 3, queue: 0, due: 0 }],
    { start: 0, step: 2, randomize: false, shift: true }
  );
  const byId = Object.fromEntries(repos.map((c) => [c.id, c.due]));
  assert.equal(byId[1], 0);
  assert.equal(byId[2], 2);
  assert.equal(byId[3], 4, 'Existing new card at due=0 should shift by targets*step');

  const dupGroups = browserMenus.findDuplicateNoteGroups([
    { id: 1, mid: 10, flds: ['Q1', 'SameBack'] },
    { id: 2, mid: 10, flds: ['Q2', 'SameBack'] },
    { id: 3, mid: 20, flds: ['Q3', 'SameBack'] }
  ], 1, true);
  assert.equal(dupGroups.length, 1);
  assert.equal(dupGroups[0].notes.length, 2);

  const fr = browserMenus.applyFindReplaceToNotes(
    [{ id: 1, flds: ['Chapter 12', 'Chapter 99'] }],
    { find: 'Chapter (\\d+)', replace: 'Ch.$1', fieldIndex: 0, useRegex: true, caseSensitive: true }
  );
  assert.equal(fr.updatedNotes.length, 1);
  assert.equal(fr.updatedNotes[0].flds[0], 'Ch.12');
  assert.equal(fr.updatedNotes[0].flds[1], 'Chapter 99', 'Field 1 untouched when fieldIndex=0');
});

test('CSV Cards exporter respects selected cardIds and Advanced Stats computes 30-day forecast, cardTypes, and FSRS distributions', () => {
  const csv = exportTools.exportCardsToCsv(
    {
      decks: [{ id: 1, name: 'DeckA' }],
      models: [{ id: 10, name: 'Basic', flds: [{ name: 'Front' }, { name: 'Back' }] }],
      notes: [{ id: 1, mid: 10, flds: ['Hello', 'World'], tags: ['t1'] }],
      cards: [
        { id: 101, nid: 1, did: 1, ord: 0, queue: 2, ivl: 14, factor: 2500, reps: 5, lapses: 1, flags: 2 },
        { id: 102, nid: 1, did: 1, ord: 1, queue: 0, ivl: 0, factor: 2500, reps: 0, lapses: 0, flags: 0 }
      ]
    },
    { cardIds: [101] }
  );
  assert.equal(csv.cardCount, 1);
  assert.match(csv.text, /101,1,DeckA,Basic,1,Hello,World,t1,2,14,5,1,250,2/);

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const stats = completeSuite.computeAdvancedStats(
    [
      { id: 1, did: 1, queue: 2, ivl: 25, factor: 2500, due: nowSec + 2 * 86400 },
      { id: 2, did: 1, queue: 2, ivl: 5, factor: 2300, due: nowSec + 2 * 86400 }
    ],
    [{ cardId: 1, deckId: 1, rating: 3, lastIvl: 10, newIvl: 25, reviewedAt: nowMs - 1000, timeSpentMs: 4200 }],
    nowMs
  );
  assert.equal(stats.cardTypes.matureCount, 1);
  assert.equal(stats.cardTypes.youngCount, 1);
  assert.equal(stats.forecast30.length, 30);
  assert.equal(stats.forecast30[2].mature, 1);
  assert.equal(stats.forecast30[2].young, 1);
  assert.equal(stats.reviews30.length, 30);
  assert.equal(stats.today.count, 1);
});

// =========================================================================
// v20 REMAINING GAPS CLOSURE SUITES (P0.1 - P2.1)
// =========================================================================

test('P0.1 Queue options: newReviewOrder (mix/new_first/review_first), buryInterdaySiblings, reviewsPerDay/revPerDay, gather/sort orders, and insertionOrder', () => {
  const nowMs = new Date(2026, 5, 10, 10, 0, 0).getTime();
  const nowSec = Math.floor(nowMs / 1000);
  const cards = [
    { id: 10, nid: 100, did: 1, ord: 0, queue: 2, ivl: 30, due: nowSec - 10 * 86400 },
    { id: 11, nid: 101, did: 1, ord: 0, queue: 2, ivl: 5, due: nowSec - 2 * 86400 },
    { id: 12, nid: 102, did: 1, ord: 0, queue: 2, ivl: 12, due: nowSec - 6 * 86400 },
    { id: 20, nid: 200, did: 1, ord: 0, queue: 0, ivl: 0, due: 1 },
    { id: 21, nid: 201, did: 1, ord: 0, queue: 0, ivl: 0, due: 2 },
    { id: 22, nid: 202, did: 1, ord: 0, queue: 0, ivl: 0, due: 3 }
  ];
  const baseOpts = { newPerDay: 3, reviewsPerDay: 3, newIgnoreReviewLimit: true, buryNewSiblings: false, buryRevSiblings: false, buryInterdaySiblings: false };

  const qRevFirst = completeSuite.buildStudyQueue(cards, [], { ...baseOpts, newReviewOrder: 'review_first' }, {}, nowMs, 50).map((c) => c.id);
  const qNewFirst = completeSuite.buildStudyQueue(cards, [], { ...baseOpts, newReviewOrder: 'new_first' }, {}, nowMs, 50).map((c) => c.id);
  const qMix = completeSuite.buildStudyQueue(cards, [], { ...baseOpts, newReviewOrder: 'mix' }, {}, nowMs, 50).map((c) => c.id);

  assert.deepEqual(JSON.parse(JSON.stringify(qRevFirst)), [10, 12, 11, 20, 21, 22]);
  assert.deepEqual(JSON.parse(JSON.stringify(qNewFirst)), [20, 21, 22, 10, 12, 11]);
  assert.notEqual(JSON.stringify(qMix), JSON.stringify(qRevFirst));
  assert.notEqual(JSON.stringify(qMix), JSON.stringify(qNewFirst));
  assert.equal(qMix.length, 6);

  // Interday learning sibling burying (queue === 3)
  const interdayCards = [
    { id: 30, nid: 300, did: 1, queue: 3, due: nowSec - 10 },
    { id: 31, nid: 300, did: 1, queue: 3, due: nowSec - 5 },
    { id: 32, nid: 301, did: 1, queue: 3, due: nowSec - 2 }
  ];
  const qBuryInterday = completeSuite.buildStudyQueue(interdayCards, [], { buryInterdaySiblings: true }, {}, nowMs, 50).map((c) => c.id);
  const qKeepInterday = completeSuite.buildStudyQueue(interdayCards, [], { buryInterdaySiblings: false }, {}, nowMs, 50).map((c) => c.id);
  assert.deepEqual(JSON.parse(JSON.stringify(qBuryInterday)), [30, 32]);
  assert.deepEqual(JSON.parse(JSON.stringify(qKeepInterday)), [30, 31, 32]);

  // Unified reviewsPerDay vs revPerDay
  const qUnified = completeSuite.buildStudyQueue(cards, [], { newPerDay: 0, reviewsPerDay: 2, newIgnoreReviewLimit: true }, {}, nowMs, 50);
  assert.equal(qUnified.length, 2);

  // newGatherOrder descending + newSortOrder card_template
  const multiOrdNew = [
    { id: 40, nid: 400, did: 1, ord: 1, queue: 0, due: 1 },
    { id: 41, nid: 401, did: 1, ord: 0, queue: 0, due: 2 },
    { id: 42, nid: 402, did: 1, ord: 0, queue: 0, due: 3 }
  ];
  const qDesc = completeSuite.buildStudyQueue(multiOrdNew, [], { newPerDay: 2, newIgnoreReviewLimit: true, newGatherOrder: 'descending', newSortOrder: 'gather' }, {}, nowMs, 50).map((c) => c.id);
  assert.deepEqual(JSON.parse(JSON.stringify(qDesc)), [42, 41]);
  const qByTmpl = completeSuite.buildStudyQueue(multiOrdNew, [], { newPerDay: 3, newIgnoreReviewLimit: true, newGatherOrder: 'ascending', newSortOrder: 'card_template' }, {}, nowMs, 50).map((c) => c.id);
  assert.deepEqual(JSON.parse(JSON.stringify(qByTmpl)), [41, 42, 40]);

  // reviewSortOrder ascending_ivl vs descending_ivl
  const qAscIvl = completeSuite.buildStudyQueue(cards.slice(0, 3), [], { reviewsPerDay: 3, reviewSortOrder: 'ascending_ivl' }, {}, nowMs, 50).map((c) => c.id);
  const qDescIvl = completeSuite.buildStudyQueue(cards.slice(0, 3), [], { reviewsPerDay: 3, reviewSortOrder: 'descending_ivl' }, {}, nowMs, 50).map((c) => c.id);
  assert.deepEqual(JSON.parse(JSON.stringify(qAscIvl)), [11, 12, 10]);
  assert.deepEqual(JSON.parse(JSON.stringify(qDescIvl)), [10, 12, 11]);

  // insertionOrder sequential vs random
  const seqDue = powerFeatures.computeInsertionDue({ insertionOrder: 'sequential' }, [{ queue: 0, due: 10 }, { queue: 0, due: 25 }], 999);
  assert.equal(seqDue, 26);
  const randDue = powerFeatures.computeInsertionDue({ insertionOrder: 'random' }, [{ queue: 0, due: 10 }, { queue: 0, due: 25 }], 999, () => 0.5);
  assert.ok(randDue >= 1 && randDue <= 1000000);
  assert.notEqual(randDue, 999);
});

test('P0.2 {{type:Field}} compareTypeAnswer diff and XSS-safe sanitizer preservation of <input id="typeans">', () => {
  const exact = completeSuite.compareTypeAnswer('  Hello World  ', 'hello world');
  assert.equal(exact.caseInsensitiveMatch, true);
  assert.equal(exact.exact, false);
  assert.match(exact.html, /typeGood/);

  const diff = completeSuite.compareTypeAnswer('cat', 'cart');
  assert.equal(diff.caseInsensitiveMatch, false);
  assert.match(diff.html, /typeMissed/);
  assert.match(diff.html, /typeGood/);

  const xssDiff = completeSuite.compareTypeAnswer('<img src=x onerror=alert(1)>', 'safe');
  assert.doesNotMatch(xssDiff.html, /<img/i);
  assert.match(xssDiff.html, /&lt;/);

  // Sanitizer preserves <input id="typeans" ...> while stripping inline event handlers
  const inputHtml = '<div class="anki-type-box"><input type="text" id="typeans" class="anki-type-input" data-type-field="Back" data-expected="abc" oninput="alert(1)" onkeydown="alert(2)" onclick="alert(3)" /></div>';
  const cleanInput = sanitizer.sanitizeCardHtml(inputHtml);
  assert.match(cleanInput, /<input/);
  assert.match(cleanInput, /id="typeans"/);
  assert.match(cleanInput, /class="anki-type-input"/);
  assert.doesNotMatch(cleanInput, /oninput/i);
  assert.doesNotMatch(cleanInput, /onkeydown/i);
  assert.doesNotMatch(cleanInput, /onclick/i);
});

test('P0.3 Google Drive 3-way field-level merge, OAuth redirect flow, resumable upload, and paginated findFileInFolder', async () => {
  // 3-way field-level merge: non-conflicting field edits auto-merge with 0 conflicts
  const baseFlds = ['Original Q', 'Original A', 'Original Extra'];
  const localNote = { id: 10, flds: ['Updated Q (Local)', 'Original A', 'Original Extra'], tags: ['a'], mod: 2000 };
  const remoteNote = { id: 10, flds: ['Original Q', 'Updated A (Remote)', 'Original Extra'], tags: ['b'], mod: 3000 };
  const autoRes = gdriveSync.mergeNoteFields3Way(localNote, remoteNote, baseFlds);
  assert.equal(autoRes.fieldConflicts.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(autoRes.note.flds)), ['Updated Q (Local)', 'Updated A (Remote)', 'Original Extra']);

  // Concurrent edit on same field flags granular field conflict
  const localConflict = { id: 10, flds: ['Local Q', 'Same A'], mod: 2000 };
  const remoteConflict = { id: 10, flds: ['Remote Q', 'Same A'], mod: 3000 };
  const conflictRes = gdriveSync.mergeNoteFields3Way(localConflict, remoteConflict, ['Base Q', 'Same A']);
  assert.equal(conflictRes.fieldConflicts.length, 1);
  assert.equal(conflictRes.fieldConflicts[0].fieldIdx, 0);

  // Wired into mergeSyncSnapshots with baseNoteFldsMap: 0 note conflicts when different fields edited
  const t0 = 1000;
  const mergedSnap = gdriveSync.mergeSyncSnapshots(
    { version: 2, updatedAt: 2000, decks: [], models: [], notes: [localNote], cards: [], reviewLogs: [], tombstones: {} },
    { version: 2, updatedAt: 3000, decks: [], models: [], notes: [remoteNote], cards: [], reviewLogs: [], tombstones: {} },
    t0,
    { '10': baseFlds }
  );
  assert.equal(mergedSnap._meta.conflicts.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(mergedSnap.notes[0].flds)), ['Updated Q (Local)', 'Updated A (Remote)', 'Original Extra']);

  // OAuth full-page redirect URL & hash callback parser
  const authUrl = gdriveSync.buildOAuthRedirectUrl('my-client.apps.googleusercontent.com', 'https://app.example.com/', 'state123');
  assert.match(authUrl, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
  assert.match(authUrl, /response_type=token/);
  assert.match(authUrl, /state=state123/);

  const parsedHash = gdriveSync.parseOAuthHashFragment('#access_token=ya29.TEST&expires_in=3600&state=state123&token_type=Bearer');
  assert.equal(parsedHash.accessToken, 'ya29.TEST');
  assert.equal(parsedHash.expiresIn, 3600);
  assert.equal(parsedHash.state, 'state123');
  assert.ok(!parsedHash.error);

  const parsedErr = gdriveSync.parseOAuthHashFragment('#error=access_denied&error_description=User%20denied');
  assert.equal(parsedErr.error, 'access_denied');

  // Resumable chunked upload: 1MB payload with 512KB chunks -> 308 then 200
  const rawPayload = new Uint8Array(1024 * 1024);
  const fakeBlob = {
    size: rawPayload.length,
    type: 'application/octet-stream',
    slice(start, end) {
      const sub = rawPayload.slice(start, end);
      return { size: sub.length, bytes: sub };
    }
  };
  const calls = [];
  const uploaded = await gdriveSync.uploadFileResumable(
    'folder-1',
    null,
    'big.bin',
    fakeBlob,
    'application/octet-stream',
    {},
    async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers });
      if (calls.length === 1) {
        assert.match(url, /uploadType=resumable/);
        return { ok: true, status: 200, headers: { get: (k) => (k.toLowerCase() === 'location' ? 'https://upload.example/session-1' : null) } };
      }
      if (calls.length === 2) {
        assert.equal(init.headers['Content-Range'], 'bytes 0-524287/1048576');
        return { ok: false, status: 308, headers: { get: () => null } };
      }
      assert.equal(init.headers['Content-Range'], 'bytes 524288-1048575/1048576');
      return { ok: true, status: 200, json: async () => ({ id: 'file-big-1', name: 'big.bin' }) };
    },
    512 * 1024
  );
  assert.equal(calls.length, 3);
  assert.equal(uploaded.id, 'file-big-1');

  // findFileInFolderPaginated walks nextPageToken to page 2
  let findCalls = 0;
  const found = await gdriveSync.findFileInFolderPaginated('folder-1', 'anki_ipad_sync_v2.json', async (url) => {
    findCalls++;
    if (findCalls === 1) return { files: [], nextPageToken: 'NEXT_2' };
    assert.ok(url.includes('pageToken=NEXT_2'));
    return { files: [{ id: 'snap-2', name: 'anki_ipad_sync_v2.json' }] };
  });
  assert.equal(findCalls, 2);
  assert.equal(found.id, 'snap-2');
});

test('P1.1 FSRS-6 lossless 19->21 migration, Easy Days shifting, Workload Simulator, and CMRR', () => {
  // Lossless 19->21 migration: w[20] = 0.5 yields exact FSRS-5 decay=-0.5 and factor=19/81
  const legacy19 = completeSuite.DEFAULT_W.slice(0, 19);
  const migrated21 = completeSuite.migrateWeightsToFsrs6(legacy19);
  assert.equal(migrated21.length, 21);
  assert.equal(migrated21[19], 0.0);
  assert.equal(migrated21[20], 0.5);
  const df = completeSuite.fsrsDecayFactor(migrated21);
  assert.ok(Math.abs(df.decay - (-0.5)) < 1e-9);
  assert.ok(Math.abs(df.factor - (19 / 81)) < 1e-6);

  // Easy Days (Mon=0..Sun=6) shifts a review landing on Sunday (weight 0) to adjacent normal weekday (weight 1)
  // 2026-06-01 is Monday; +6 days = 2026-06-07 (Sunday, Mon0 index 6).
  const monDayStartSec = Math.floor(new Date(2026, 5, 1, 4, 0, 0).getTime() / 1000);
  const easyDays = [1, 1, 1, 1, 1, 0, 0]; // Mon..Fri=1 (normal), Sat=0 & Sun=0 (minimum)
  const shiftedIvl = completeSuite.applyEasyDays(6, monDayStartSec, easyDays, 36500);
  const landedDow = new Date((monDayStartSec + shiftedIvl * 86400 + 43200) * 1000).getDay();
  assert.notEqual(landedDow, 0, 'Easy Days should shift review off Sunday');
  assert.notEqual(landedDow, 6, 'Easy Days should shift review off Saturday');

  // Workload Simulator & CMRR
  const sim = fsrsOpt.simulateFsrsWorkload(fsrsOpt.DEFAULT_W, 0.9, 15, 60, 36500);
  assert.equal(sim.horizonDays, 60);
  assert.ok(sim.avgReviewsPerDay > 0);
  assert.ok(sim.totalReviews > 0);
  assert.ok(sim.expectedMemorized > 0);

  const cmrr = fsrsOpt.computeRecommendedRetention(fsrsOpt.DEFAULT_W, 15, 36500);
  assert.ok(cmrr.recommendedRetentionPct >= 70 && cmrr.recommendedRetentionPct <= 95);
  assert.ok(cmrr.curve.length >= 20);
});

test('P1.2 CSV multi-card & Cloze card generation and dual collection.anki21/anki2 APKG writer', () => {
  const clozeModel = {
    id: 20,
    name: 'Cloze',
    type: 1,
    flds: [{ name: 'Text' }, { name: 'Extra' }],
    tmpls: [{ name: 'Cloze', ord: 0, qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>{{Extra}}' }]
  };
  const clozeCards = completeSuite.buildCsvImportCards(
    { id: 500, mid: 20, flds: ['{{c1::Mitochondria}} is the {{c2::powerhouse}} of {{c3::cells}}', 'Bio'] },
    clozeModel,
    1,
    1000,
    1700000000
  );
  assert.deepEqual(JSON.parse(JSON.stringify(clozeCards.map((c) => c.ord))), [0, 1, 2]);

  const revModel = {
    id: 21,
    name: 'Basic (and reversed card)',
    type: 0,
    flds: [{ name: 'Front' }, { name: 'Back' }],
    tmpls: [
      { name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' },
      { name: 'Card 2', ord: 1, qfmt: '{{Back}}', afmt: '{{Front}}' }
    ]
  };
  const bothCards = completeSuite.buildCsvImportCards({ id: 501, mid: 21, flds: ['Hello', '你好'] }, revModel, 1, 2000, 1700000000);
  assert.equal(bothCards.length, 2);
  const onlyOneCard = completeSuite.buildCsvImportCards({ id: 502, mid: 21, flds: ['Hello', '   '] }, revModel, 1, 3000, 1700000000);
  assert.equal(onlyOneCard.length, 1);
  assert.equal(onlyOneCard[0].ord, 0);

  // Bundle APKG writer emits both collection.anki21 and collection.anki2
  const bundleCode = fs.readFileSync(new URL('../assets/index-CDBUcjrH.js', import.meta.url), 'utf8');
  assert.match(bundleCode, /T\.file\(`collection\.anki21`,E\),T\.file\(`collection\.anki2`,E\)/);
});

test('P1.3 Extended search syntax: introduced, rated, prop:s/d/r, mid, buried-sibling/manually, dupe, and syntax errors', () => {
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const modelA = { id: 10001, name: 'Basic', flds: [{ name: 'Front' }, { name: 'Back' }], tmpls: [{ name: 'Card 1', ord: 0 }] };
  const items = [
    {
      card: { id: 1, nid: 10, did: 1, ord: 0, queue: 2, type: 2, ivl: 10, reps: 4, lapses: 0, factor: 2500, due: nowSec + 5 * 86400 },
      note: { id: 10, mid: 10001, flds: ['DuplicateKey', 'Ans 1'], tags: [], mod: nowSec - 100 },
      model: modelA,
      deck: { id: 1, name: 'Bio' },
      modelName: 'Basic',
      reviewLogs: [
        { cardId: 1, rating: 3, reviewedAt: nowMs - 2 * 86400000 },
        { cardId: 1, rating: 4, reviewedAt: nowMs - 3600000 }
      ],
      fsrs: { s: 25.0, d: 3.5, lastReview: nowMs - 2 * 86400000 }
    },
    {
      card: { id: 2, nid: 11, did: 1, ord: 0, queue: -2, type: 2, ivl: 3, reps: 2, lapses: 1, factor: 2100, due: nowSec },
      note: { id: 11, mid: 10001, flds: ['DuplicateKey', 'Ans 2'], tags: [], mod: nowSec - 100 },
      model: modelA,
      deck: { id: 1, name: 'Bio' },
      modelName: 'Basic',
      reviewLogs: [{ cardId: 2, rating: 1, reviewedAt: nowMs - 3600000 }],
      fsrs: { s: 2.0, d: 8.2, lastReview: nowMs - 10 * 86400000 }
    },
    {
      card: { id: 3, nid: 12, did: 1, ord: 0, queue: -3, type: 0, ivl: 0, reps: 0, lapses: 0, factor: 2500, due: 1 },
      note: { id: 12, mid: 20002, flds: ['UniqueKey', 'Ans 3'], tags: [], mod: nowSec - 100 },
      model: { ...modelA, id: 20002 },
      deck: { id: 1, name: 'Bio' },
      modelName: 'Basic',
      reviewLogs: []
    }
  ];
  const opts = {};

  assert.equal(completeSuite.evalAnkiSearch('introduced:3', items[0], nowMs, opts), true);
  assert.equal(completeSuite.evalAnkiSearch('introduced:1', items[0], nowMs, opts), false);
  assert.equal(completeSuite.evalAnkiSearch('rated:1:4', items[0], nowMs, opts), true);
  assert.equal(completeSuite.evalAnkiSearch('rated:1:1', items[0], nowMs, opts), false);
  assert.equal(completeSuite.evalAnkiSearch('rated:1:1', items[1], nowMs, opts), true);

  assert.equal(completeSuite.evalAnkiSearch('prop:s>20 prop:d<5 prop:r>0.9', items[0], nowMs, opts), true);
  assert.equal(completeSuite.evalAnkiSearch('prop:s<5 prop:d>7 prop:r<0.85', items[1], nowMs, opts), true);
  assert.equal(completeSuite.evalAnkiSearch('mid:10001', items[0], nowMs, opts), true);
  assert.equal(completeSuite.evalAnkiSearch('mid:10001', items[2], nowMs, opts), false);

  assert.equal(completeSuite.evalAnkiSearch('is:buried-sibling', items[1], nowMs, opts), true);
  assert.equal(completeSuite.evalAnkiSearch('is:buried-manually', items[1], nowMs, opts), false);
  assert.equal(completeSuite.evalAnkiSearch('is:buried-manually', items[2], nowMs, opts), true);
  assert.equal(completeSuite.evalAnkiSearch('is:buried-sibling', items[2], nowMs, opts), false);

  // dupe: via filterCardsWithAnkiSearch
  const duped = completeSuite.filterCardsWithAnkiSearch(items, 'dupe:Front', nowMs, opts);
  assert.deepEqual(JSON.parse(JSON.stringify(duped.map((x) => x.card.id))), [1, 2]);

  // Malformed predicates must fail validation cleanly
  assert.equal(completeSuite.validateAnkiSearch('rated:1:9').valid, false);
  assert.equal(completeSuite.validateAnkiSearch('introduced:abc').valid, false);
  assert.equal(completeSuite.validateAnkiSearch('mid:notnum').valid, false);
  assert.equal(completeSuite.validateAnkiSearch('is:nonexistent').valid, false);
  assert.equal(completeSuite.validateAnkiSearch('prop:s>10 rated:2:3 introduced:5 mid:10001 is:buried-sibling dupe:Front').valid, true);
});

test('P1.4 Rich editing helpers: insertNextClozeTag, sticky field preservation, and stripHtmlToPlainText', () => {
  const c1 = powerFeatures.insertNextClozeTag('The quick brown fox', 4, 9);
  assert.equal(c1.value, 'The {{c1::quick}} brown fox');
  assert.equal(c1.clozeNum, 1);

  const c2 = powerFeatures.insertNextClozeTag(c1.value, 18, 23);
  assert.equal(c2.value, 'The {{c1::quick}} {{c2::brown}} fox');
  assert.equal(c2.clozeNum, 2);

  const nextVals = powerFeatures.getNextFieldValuesWithSticky(
    { id: 10, flds: [{ name: 'Chapter' }, { name: 'Question' }, { name: 'Answer' }] },
    ['Ch. 3', 'What is ATP?', 'Energy currency'],
    { '10:0': true }
  );
  assert.deepEqual(JSON.parse(JSON.stringify(nextVals)), ['Ch. 3', '', '']);

  assert.equal(powerFeatures.stripHtmlToPlainText('<div><b>Hello</b> &amp; <i>World</i><br>Line 2</div>'), 'Hello & World\nLine 2');
});

test('v21 P0.1 APKG/COLPKG dconf full round-trip, key alignment, and bundle SQLite revlog/flags/sticky checks', () => {
  const deck = { id: 42, name: 'Biochemistry' };
  const optsMap = {
    '42': {
      newPerDay: 25,
      reviewsPerDay: 180,
      fsrsRetention: 0.87,
      dontPlayAudioAuto: true,
      showOnScreenTimer: true,
      maxAnswerSeconds: 45,
      buryNewSiblings: true,
      buryReviewSiblings: false,
      buryInterdaySiblings: true,
      newReviewOrder: 'new_first',
      newIgnoreReviewLimit: true,
      newGatherOrder: 'ascending',
      newSortOrder: 'random',
      reviewSortOrder: 'descending_ivl',
      insertionOrder: 'random',
      easyDays: [1, 1, 1, 1, 1, 0.5, 0],
      fsrsWeights: completeSuite.DEFAULT_W.slice()
    }
  };
  const { dconf, deckConfMap } = profileStore.buildDconfFromDeckOptions([deck], optsMap);
  const confId = deckConfMap['42'];
  assert.ok(dconf[confId], 'dconf entry should be created for deck');
  assert.equal(dconf[confId].desiredRetention, 0.87);
  assert.equal(dconf[confId].autoplay, false, 'dontPlayAudioAuto: true maps to Anki autoplay: false');
  assert.equal(dconf[confId].timer, 1, 'showOnScreenTimer: true maps to Anki timer: 1');

  const rawDecks = { '42': { id: 42, name: 'Biochemistry', conf: Number(confId) } };
  const extracted = profileStore.extractDeckOptionsFromDconf(dconf, rawDecks, new Map([[42, 42]]));
  const restored = extracted['42'];
  assert.equal(restored.fsrsRetention, 0.87);
  assert.equal(restored.desiredRetention, 0.87);
  assert.equal(restored.dontPlayAudioAuto, true);
  assert.equal(restored.autoplayAudio, false);
  assert.equal(restored.showOnScreenTimer, true);
  assert.equal(restored.showAnswerTimer, true);
  assert.equal(restored.newReviewOrder, 'new_first');
  assert.equal(restored.newIgnoreReviewLimit, true);
  assert.equal(restored.buryInterdaySiblings, true);
  assert.equal(restored.newGatherOrder, 'ascending');
  assert.equal(restored.newSortOrder, 'random');
  assert.equal(restored.reviewSortOrder, 'descending_ivl');
  assert.equal(restored.insertionOrder, 'random');
  assert.deepEqual(JSON.parse(JSON.stringify(restored.easyDays)), [1, 1, 1, 1, 1, 0.5, 0]);
  assert.equal(restored.fsrsWeights.length, 21);

  // Verify main bundle export writes real flags, sticky/rtl, accurate revlog (id=ms, time=spendMs, type=0..3), and accepts .colpkg
  const bundleCode = fs.readFileSync(new URL('../assets/index-CDBUcjrH.js', import.meta.url), 'utf8');
  assert.match(bundleCode, /sticky:Boolean\(e\.sticky\),rtl:Boolean\(e\.rtl\)/);
  assert.match(bundleCode, /expFlags=Number\(e\.flags\|\|0\)/);
  assert.match(bundleCode, /INSERT INTO revlog VALUES \(\?, \?, -1, \?, \?, \?, \?, \?, \?\)/);
  assert.match(bundleCode, /lowName\.endsWith\(`\.colpkg`\)/);
  assert.match(bundleCode, /window\.__ANKI_COMPARE_TYPE_ANSWER__/);
});

test('v21 P0.4 Preference key unification (anki_ipad_preferences_v1) and legacy key migration', () => {
  const persistSrc = fs.readFileSync(new URL('../assets/anki-persistence.js', import.meta.url), 'utf8');
  const gdriveSrc = fs.readFileSync(new URL('../assets/anki-gdrive-sync.js', import.meta.url), 'utf8');
  assert.doesNotMatch(persistSrc, /anki_ipad_prefs_v1/);
  assert.doesNotMatch(gdriveSrc, /anki_ipad_prefs_v1/);

  // Simulate legacy anki_ipad_prefs_v1 migration in anki-preferences.js
  const store = { anki_ipad_prefs_v1: JSON.stringify({ showRemainingCount: false, timeboxTimeLimit: 15 }) };
  const fakeWindow = {
    addEventListener() {},
    dispatchEvent() {},
    CustomEvent: function (t, d) { this.type = t; this.detail = d && d.detail; }
  };
  const fakeDoc = {
    documentElement: { style: { setProperty() {} }, classList: { toggle() {} }, dataset: {} },
    body: { classList: { toggle() {} } },
    addEventListener() {},
    getElementById() { return null; }
  };
  const prefsCode = fs.readFileSync(new URL('../assets/anki-preferences.js', import.meta.url), 'utf8');
  vm.runInNewContext(prefsCode, {
    window: fakeWindow,
    document: fakeDoc,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    },
    console, Object, Array, Number, String, Boolean, JSON, Math, Date, setTimeout
  });
  assert.equal(fakeWindow.__ANKI_PREFS__.showRemainingCount, false);
  assert.equal(fakeWindow.__ANKI_PREFS__.timeboxTimeLimit, 15);
  assert.equal(store.anki_ipad_prefs_v1, undefined, 'legacy key should be removed after migration');
  assert.ok(store.anki_ipad_preferences_v1, 'migrated preferences should be saved under unified key');
});

test('v21 P0.5 Unified queue -2/-3 bury & origQueue restore, and Home deck count alignment with buildStudyQueue', () => {
  const cards = [
    { id: 1, nid: 100, did: 1, ord: 0, queue: 0, type: 0, due: 1 },
    { id: 2, nid: 100, did: 1, ord: 1, queue: 0, type: 0, due: 2 }, // sibling of #1
    { id: 3, nid: 101, did: 1, ord: 0, queue: 2, type: 2, due: 1, ivl: 5 },
    { id: 4, nid: 101, did: 1, ord: 1, queue: 3, type: 1, due: 1, ivl: 1 }, // interday learn sibling
    { id: 5, nid: 102, did: 1, ord: 0, queue: -3, type: 2, due: 1, origQueue: 2, buriedBy: 'manual' },
    { id: 6, nid: 103, did: 1, ord: 0, queue: -2, type: 0, due: 3, origQueue: 0, buriedBy: 'sibling' },
    { id: 7, nid: 104, did: 1, ord: 0, queue: -1, type: 2, due: 1 } // suspended
  ];

  // Plan sibling bury after answering card #1 (new) with buryNewSiblings: true
  const toBury = powerFeatures.planSiblingBury(cards[0], cards, { buryNewSiblings: true, buryReviewSiblings: true, buryInterdaySiblings: true }, 1700000000);
  assert.equal(toBury.length, 1);
  assert.equal(toBury[0].id, 2);
  assert.equal(toBury[0].queue, -2);
  assert.equal(toBury[0].buriedBy, 'sibling');
  assert.equal(toBury[0].origQueue, 0);

  // Unbury covers BOTH -2 (sibling) and -3 (manual) and restores exact origQueue (never touching -1 suspended)
  const unburied = powerFeatures.planUnburyCards(cards, 1700000000);
  const byId = new Map(unburied.map((c) => [c.id, c]));
  assert.equal(byId.get(5).queue, 2, 'manual buried review card restores origQueue=2');
  assert.equal(byId.get(6).queue, 0, 'sibling buried new card restores origQueue=0');
  assert.equal(byId.has(7), false, 'suspended card (-1) must never be unburied');

  // Home deck counts align with buildStudyQueue (excluding -1/-2/-3 and respecting sibling burying & newIgnoreReviewLimit)
  const nowMs = Date.now();
  const dOpts = { newPerDay: 20, reviewsPerDay: 200, buryNewSiblings: true, buryReviewSiblings: true, buryInterdaySiblings: true };
  const q = completeSuite.buildStudyQueue(cards, [], dOpts, {}, nowMs, 50);
  const counts = completeSuite.computeDeckTodayCounts(cards, [], dOpts, {}, nowMs);
  assert.equal(counts.newCount, q.filter((c) => c.queue === 0).length);
  assert.equal(counts.learnCount, q.filter((c) => c.queue === 1 || c.queue === 3).length);
  assert.equal(counts.dueCount, q.filter((c) => c.queue === 2).length);
});

test('v21 P1.3 FSRS-6 nextForgetS <= s cap, official FSRS-6 21-weight vectors, and genuine Simulator/CMRR weight sensitivity', () => {
  const w6 = completeSuite.DEFAULT_W.slice();
  assert.equal(w6.length, 21);

  // nextForgetS must NEVER exceed pre-lapse stability s
  for (const sVal of [0.2, 0.5, 1.0, 2.5, 10, 50]) {
    const sf = completeSuite.nextForgetS(2.0, sVal, 0.5, w6);
    assert.ok(sf <= Math.max(0.1, sVal) + 1e-9, `nextForgetS(${sVal})=${sf} must be <= ${sVal}`);
  }

  // Official FSRS-6 (fsrs-rs default 21 weights) reference vector check:
  // Initial stability = w[rating-1], initial difficulty = clamp(w[4] - exp(w[5]*(g-1)) + 1, 1, 10)
  // Retrievability R(S, S) = 0.9 exactly for any w[20] > 0 (since factor = 0.9^(-1/w[20]) - 1)
  const sGood = completeSuite.initS(3, w6);
  assert.ok(Math.abs(sGood - w6[2]) < 1e-6);
  const rAtS = completeSuite.retrievability(sGood, sGood, w6);
  assert.ok(Math.abs(rAtS - 0.9) < 1e-5, `R(S, S) should equal 0.90000 (got ${rAtS})`);

  // Same-day short-term stability uses w[17], w[18], w[19]
  const stGood = completeSuite.nextShortTermS(sGood, 3, w6);
  assert.ok(stGood >= sGood, 'Short-term Good stability should not decrease');

  // Genuine FSRS-6 Simulator & CMRR must respond to weight changes (including w[20] forgetting decay)
  const fastForgetW = w6.slice();
  fastForgetW[20] = 0.75; // steeper decay curve
  fastForgetW[8] = 0.9;   // slower stability growth
  const simDefault = fsrsOpt.simulateFsrsWorkload(w6, 0.90, 15, 60, 36500);
  const simHard = fsrsOpt.simulateFsrsWorkload(fastForgetW, 0.90, 15, 60, 36500);
  assert.notEqual(simDefault.totalReviews, simHard.totalReviews, 'Simulator reviews must respond to FSRS-6 weights & w[20]');
  assert.ok(simHard.totalReviews > simDefault.totalReviews, 'Harder forgetting weights must require more daily reviews');

  // Existing cards must also influence workload simulation
  const existing = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, s: 3 + (i % 5), d: 7, dueOffset: i % 10 }));
  const simWithExisting = fsrsOpt.simulateFsrsWorkload(w6, 0.90, 10, 45, 36500, existing);
  const simFreshOnly = fsrsOpt.simulateFsrsWorkload(w6, 0.90, 10, 45, 36500, []);
  assert.ok(simWithExisting.totalReviews > simFreshOnly.totalReviews, 'Existing cards must contribute to simulated workload');
});

test('v21 P1.4 Extended search operators (prop !=, prop:rated, w:, nc:, tag:re:, deck:re:) and Filtered Deck shared context', () => {
  const nowMs = Date.UTC(2026, 5, 15, 14, 0, 0);
  const nowSec = Math.floor(nowMs / 1000);
  const model = { id: 1, name: 'Basic', flds: [{ name: 'Front' }, { name: 'Back' }], tmpls: [{ name: 'Card 1', ord: 0 }] };
  const deck1 = { id: 10, name: 'Biochem::Ch01_Metabolism' };
  const deck2 = { id: 11, name: 'Biochem::Ch02_Lipids' };
  const notes = [
    { id: 100, mid: 1, flds: ['Café enzyme ATP', 'Energy'], tags: ['bio_ch1', 'exam2026'], mod: nowSec },
    { id: 101, mid: 1, flds: ['Café enzyme ATP', 'Duplicate front'], tags: ['bio_ch2'], mod: nowSec },
    { id: 102, mid: 1, flds: ['Catabolism pathway', 'Breakdown'], tags: ['lipids'], mod: nowSec }
  ];
  const cards = [
    { id: 1000, nid: 100, did: 10, ord: 0, queue: 2, type: 2, ivl: 12, reps: 5, lapses: 0, factor: 2500, due: nowSec + 86400 },
    { id: 1001, nid: 101, did: 11, ord: 0, queue: 2, type: 2, ivl: 3, reps: 2, lapses: 1, factor: 2100, due: nowSec + 86400 },
    { id: 1002, nid: 102, did: 11, ord: 0, queue: 2, type: 2, ivl: 20, reps: 7, lapses: 0, factor: 2600, due: nowSec + 86400 }
  ];
  const reviewLogs = [
    { cardId: 1000, rating: 3, reviewedAt: nowMs - 1000 * 60 * 30 }, // rated today (offset 0)
    { cardId: 1001, rating: 1, reviewedAt: nowMs - 1000 * 60 * 60 * 26 } // rated yesterday (offset -1)
  ];
  const fsrsMap = {
    '1000': { s: 18.5, d: 4.0, lastReview: nowMs - 3600000 },
    '1001': { s: 2.2, d: 8.5, lastReview: nowMs - 86400000 }
  };

  const ctx0 = { card: cards[0], note: notes[0], model, deck: deck1, deckName: deck1.name, reviewLogs: [reviewLogs[0]], fsrs: fsrsMap['1000'] };
  const ctx2 = { card: cards[2], note: notes[2], model, deck: deck2, deckName: deck2.name, reviewLogs: [], fsrs: null };

  assert.equal(completeSuite.evalAnkiSearch('prop:ivl!=12', ctx0, nowMs), false);
  assert.equal(completeSuite.evalAnkiSearch('prop:ivl!=12', ctx2, nowMs), true);
  assert.equal(completeSuite.evalAnkiSearch('prop:rated=0', ctx0, nowMs), true);
  assert.equal(completeSuite.evalAnkiSearch('prop:rated=0', ctx2, nowMs), false);
  assert.equal(completeSuite.evalAnkiSearch('w:atp', ctx0, nowMs), true);
  assert.equal(completeSuite.evalAnkiSearch('w:cat', ctx2, nowMs), false, 'w:cat must not match Catabolism');
  assert.equal(completeSuite.evalAnkiSearch('nc:cafe', ctx0, nowMs), true, 'nc:cafe matches Café ignoring accents');
  assert.equal(completeSuite.evalAnkiSearch('tag:re:^bio_ch\\d+$', ctx0, nowMs), true);
  assert.equal(completeSuite.evalAnkiSearch('deck:re:Ch0[12]_', ctx2, nowMs), true);

  // Filtered Deck builder receives reviewLogs & fsrsMap and matches rated:, prop:s>10, and dupe:
  const plan = toolsDialogs.buildFilteredDeckPlan(
    { decks: [deck1, deck2], models: [model], notes, cards, reviewLogs, fsrsMap },
    { deckId: 999, name: 'Filtered Test', query1: 'prop:s>10 rated:1:3 dupe:Front', limit1: 10, reschedule: true, nowMs },
    completeSuite.evalAnkiSearch
  );
  assert.deepEqual(JSON.parse(JSON.stringify(plan.borrowedCards.map((c) => c.id))), [1000]);
});

test('v21 P1.7 Google Drive resolveConflictItemAndBase updates 3-way base so round-2 sync produces 0 conflicts', () => {
  const baseMap = { '77': ['Base Q', 'Base A'] };
  const localNote = { id: 77, flds: ['Local Q', 'Base A'], tags: ['t1'], mod: 2000 };
  const remoteNote = { id: 77, flds: ['Remote Q', 'Base A'], tags: ['t2'], mod: 2500 };

  // Round 1 detects conflict on field 0
  const r1 = gdriveSync.mergeSyncSnapshots(
    { version: 2, updatedAt: 2000, decks: [], models: [], notes: [localNote], cards: [], reviewLogs: [], tombstones: {} },
    { version: 2, updatedAt: 2500, decks: [], models: [], notes: [remoteNote], cards: [], reviewLogs: [], tombstones: {} },
    1000,
    baseMap
  );
  assert.equal(r1._meta.conflicts.length, 1);

  // User resolves conflict choosing merged text -> baseNoteFldsMap updates cleanly
  const resolved = gdriveSync.resolveConflictItemAndBase(
    r1._meta.conflicts[0],
    'merge',
    ['Resolved Q (Merged)', 'Base A'],
    baseMap,
    3000
  );
  assert.deepEqual(JSON.parse(JSON.stringify(resolved.itemToWrite.flds)), ['Resolved Q (Merged)', 'Base A']);
  assert.deepEqual(JSON.parse(JSON.stringify(resolved.baseNoteFlds['77'])), ['Resolved Q (Merged)', 'Base A']);

  // Round 2 sync against previous remote (before push) or pushed cloud must yield 0 conflicts!
  const r2 = gdriveSync.mergeSyncSnapshots(
    { version: 2, updatedAt: 3000, decks: [], models: [], notes: [resolved.itemToWrite], cards: [], reviewLogs: [], tombstones: {} },
    { version: 2, updatedAt: 3000, decks: [], models: [], notes: [resolved.itemToWrite], cards: [], reviewLogs: [], tombstones: {} },
    3000,
    resolved.baseNoteFlds
  );
  assert.equal(r2._meta.conflicts.length, 0);
});

test('Phase 1.4 & Q2 Service Worker precache list and SHA-256 content hashes match disk 1:1, atomic install validates response.ok, uses anki-ipad-v27', () => {
  const swCode = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(swCode, /CACHE_NAME\s*=\s*['"]anki-ipad-v27['"]/);
  assert.match(swCode, /APP_VERSION\s*=\s*['"]27\.0['"]/);
  assert.equal(buildMeta.swCacheName, 'anki-ipad-v27', 'anki-build-meta.js swCacheName must match sw.js CACHE_NAME — run npm run precache');
  assert.ok(swCode.includes('./assets/anki-phase1-safety.js'), 'sw.js must precache anki-phase1-safety.js');
  assert.ok(swCode.includes('./assets/anki-phase5-ipad-a11y.js'), 'sw.js must precache anki-phase5-ipad-a11y.js');
  assert.ok(swCode.includes('./assets/anki-editor-v33.js'), 'sw.js must precache anki-editor-v33.js');
  assert.ok(swCode.includes('./assets/anki-notetypes-v32.js'), 'sw.js must precache anki-notetypes-v32.js');
  assert.ok(swCode.includes('./assets/anki-build-meta.js'), 'sw.js must precache anki-build-meta.js');
  assert.equal(swCode.includes('PROJECT_STATE.md'), false, 'R6: PROJECT_STATE.md must NOT be in SW precache');
  const stateLines = fs.readFileSync(new URL('../PROJECT_STATE.md', import.meta.url), 'utf8').split(/\r?\n/).length;
  assert.ok(stateLines <= 150, `R6: PROJECT_STATE.md must stay <= 150 lines (got ${stateLines})`);

  // Rule 3: Exact 1:1 sync check between sw.js PRECACHE_ASSETS and files on disk (catches forgetting npm run precache)
  const precacheMatch = swCode.match(/const PRECACHE_ASSETS = \[([\s\S]*?)\];/);
  assert.ok(precacheMatch, 'sw.js must declare PRECACHE_ASSETS array');
  const swList = Array.from(precacheMatch[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
  const diskList = collectPrecacheAssets();
  assert.deepEqual(
    swList,
    diskList,
    'sw.js PRECACHE_ASSETS 與磁碟檔案清單不一致 — 請執行 npm run precache 並確認是否需要 bump CACHE_NAME'
  );

  // Q2: Per-file SHA-256 content hash check (excluding anki-build-meta.js itself)
  assert.ok(buildMeta.assetHashes && typeof buildMeta.assetHashes === 'object', 'anki-build-meta.js must record assetHashes — run npm run precache');
  assert.equal(buildMeta.assetHashes['./assets/anki-build-meta.js'], undefined, 'assetHashes must NOT include anki-build-meta.js itself');
  const diskHashes = computePrecacheAssetHashes(undefined, diskList);
  const recordedKeys = Object.keys(buildMeta.assetHashes).sort();
  const diskKeys = Object.keys(diskHashes).sort();
  assert.deepEqual(
    recordedKeys,
    diskKeys,
    'anki-build-meta.js 的 assetHashes 檔案清單過期 — 請重新執行 npm run precache 並 bump CACHE_NAME'
  );
  for (const rel of diskKeys) {
    assert.equal(
      buildMeta.assetHashes[rel],
      diskHashes[rel],
      `預快取檔案 ${rel} 的磁碟內容已變更，但尚未重跑 npm run precache（修改預快取檔案後請執行 npm run precache 並 bump scripts/generate-sw-precache.mjs 的 CACHE_NAME）`
    );
  }
  const expectedManifestHash = computeManifestHash(diskHashes);
  assert.equal(buildMeta.manifestHash, expectedManifestHash, 'manifestHash 不一致 — 請執行 npm run precache');
  assert.ok(
    swCode.includes(`ASSET_MANIFEST_HASH = '${expectedManifestHash}'`),
    'sw.js ASSET_MANIFEST_HASH 與磁碟雜湊不一致 — 請執行 npm run precache 並確認已 bump CACHE_NAME'
  );

  // Ensure install handler does NOT silently call self.skipWaiting(), checks response.ok, uses cache: 'reload', and cleans partial cache on failure
  const installMatch = swCode.match(/addEventListener\(\s*['"]install['"][\s\S]*?\n\}\);/);
  assert.ok(installMatch, 'sw.js must register install listener');
  const installNoComments = installMatch[0].replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(installNoComments, /skipWaiting\s*\(/, 'install handler must not silently call skipWaiting()');
  assert.match(installNoComments, /cache:\s*['"]reload['"]/, 'install handler must use new Request(url, { cache: "reload" })');
  assert.match(installNoComments, /!response\s*\|\|\s*!response\.ok/, 'install handler must verify response.ok for every asset');
  assert.match(installNoComments, /caches\.delete\(CACHE_NAME\)/, 'install handler must delete partial cache if install fails');

  // Ensure message listener handles SKIP_WAITING and GET_VERSION
  assert.match(swCode, /SKIP_WAITING/);
  assert.match(swCode, /GET_VERSION/);

  // Ensure no stale-while-revalidate module mixing
  assert.doesNotMatch(swCode, /networkFetch/, 'sw.js must not mix stale-while-revalidate module updates');

  const actualWoff2 = fs.readdirSync(new URL('../assets/vendor/katex/fonts/', import.meta.url)).filter((f) => f.endsWith('.woff2'));
  assert.equal(actualWoff2.length, 20);
  for (const fontFile of actualWoff2) {
    assert.ok(swCode.includes(fontFile), `sw.js must precache KaTeX font ${fontFile}`);
  }
});

test('Phase 1.4 generate-sw-precache script collects WASM, Phase 1 modules, and all KaTeX fonts', () => {
  const assets = collectPrecacheAssets();
  assert.ok(assets.includes('./'));
  assert.ok(assets.includes('./index.html'));
  assert.ok(assets.includes('./manifest.json'));
  assert.ok(assets.includes('./assets/sql-wasm-DfANybxk.wasm'));
  assert.ok(assets.includes('./assets/anki-phase1-safety.js'));
  assert.ok(assets.includes('./assets/anki-build-meta.js'));
  const woff2Count = assets.filter((a) => a.endsWith('.woff2')).length;
  assert.equal(woff2Count, 20);
});

test('Phase 1.4 SPA 404 fallback redirect handles root domain, GitHub Pages repo subpath, and ignores static files', () => {
  const rootRedirect = phase1.computeSpaFallbackRedirect({
    origin: 'https://anki.example.com',
    hostname: 'anki.example.com',
    pathname: '/decks/study',
    search: '?did=42',
    hash: '#top'
  });
  assert.equal(rootRedirect, 'https://anki.example.com/?anki_spa_path=%2Fdecks%2Fstudy%3Fdid%3D42#top');

  const ghRedirect = phase1.computeSpaFallbackRedirect({
    origin: 'https://user.github.io',
    hostname: 'user.github.io',
    pathname: '/anki-ipad-app/decks/study',
    search: '',
    hash: ''
  });
  assert.equal(ghRedirect, 'https://user.github.io/anki-ipad-app/?anki_spa_path=%2Fdecks%2Fstudy');

  const staticAsset = phase1.computeSpaFallbackRedirect({
    origin: 'https://user.github.io',
    hostname: 'user.github.io',
    pathname: '/anki-ipad-app/assets/missing.js',
    search: '',
    hash: ''
  });
  assert.equal(staticAsset, null);
});

test('Phase 1.1 shouldUseShareSheet activates on iPad standalone with Web Share file support and degrades safely', () => {
  const noop = () => {};
  assert.equal(
    phase1.shouldUseShareSheet({ standalone: true, isIos: true, share: noop, canShare: noop, canShareFiles: true }),
    true
  );
  assert.equal(
    phase1.shouldUseShareSheet({ standalone: false, isIos: true, share: noop, canShare: noop, canShareFiles: true }),
    false
  );
  assert.equal(
    phase1.shouldUseShareSheet({ standalone: true, isIos: true, share: noop, canShare: noop, canShareFiles: false }),
    false
  );
  assert.equal(
    phase1.shouldUseShareSheet({ standalone: true, isIos: true, share: null, canShare: null, canShareFiles: true }),
    false
  );
  assert.equal(
    phase1.shouldUseShareSheet({ standalone: false, isIos: false, share: noop, canShare: noop, canShareFiles: true, forceShareSheet: true }),
    true
  );
});

test('Phase 1.1 buildScopedExportSubset isolates selected notes, maps filtered card odid, and excludes filtered decks', () => {
  const decks = [
    { id: 1, name: 'Default' },
    { id: 2, name: 'Physics' },
    { id: 99, name: 'Cram', isFiltered: true }
  ];
  const cards = [
    { id: 101, nid: 10, did: 1 },
    { id: 102, nid: 20, did: 99, odid: 2 },
    { id: 103, nid: 30, did: 1 }
  ];
  const subset = phase1.buildScopedExportSubset(cards, decks, [20]);
  assert.equal(subset.noteCount, 1);
  assert.equal(subset.cardCount, 1);
  assert.equal(subset.cards[0].id, 102);
  assert.deepEqual(subset.decks.map((d) => d.id), [2]);
});

test('Phase 1.2 classifyDbHealthError separates IndexedDB open/corruption failures from QuotaExceededError', () => {
  const openFail = phase1.classifyDbHealthError({ name: 'OpenFailedError', message: 'Unable to open database backing store' });
  assert.equal(openFail.isDbFailure, true);
  assert.equal(openFail.isQuotaExceeded, false);

  const quotaErr = phase1.classifyDbHealthError({ name: 'QuotaExceededError', message: 'Storage quota exceeded' });
  assert.equal(quotaErr.isQuotaExceeded, true);
  assert.equal(quotaErr.isDbFailure, false);

  const minorErr = phase1.classifyDbHealthError(new Error('Network offline'));
  assert.equal(minorErr.isDbFailure, false);
  assert.equal(minorErr.isQuotaExceeded, false);
});

test('Phase 1.2 formatByteSize, computeSnapshotSizeBytes, and validateBackupSnapshot media preservation', () => {
  assert.equal(phase1.formatByteSize(512), '512 B');
  assert.equal(phase1.formatByteSize(2048), '2.0 KB');
  assert.equal(phase1.formatByteSize(1572864), '1.50 MB');

  const snap = {
    decks: [{ id: 1, name: 'Test' }],
    models: [{ id: 2, name: 'Basic' }],
    notes: [{ id: 3, mid: 2, flds: ['Q', 'A'] }],
    cards: [{ id: 4, nid: 3, did: 1 }],
    reviewLogs: [],
    media: [{ name: 'img.png', mimeType: 'image/png', base64: 'AAAA' }]
  };
  assert.ok(phase1.computeSnapshotSizeBytes(snap) > 80);
  const validated = persistence.validateBackupSnapshot(snap);
  assert.equal(Array.isArray(validated.media), true);
  assert.equal(validated.media.length, 1);
  assert.equal(validated.media[0].name, 'img.png');
});

test('R2 Rule 3 & P4/P1 bundle patch verification: new anchors present, old buggy strings removed, Ai() extracts spaced/encoded/HTML-entity images', () => {
  const bundle = fs.readFileSync(new URL('../assets/index-CDBUcjrH.js', import.meta.url), 'utf8');

  // P4 old anchor gone, new anchor present
  assert.equal(bundle.includes('r=/<img[^>]+src=["\']?([^"\'>\\s]+)["\']?[^>]*>/gi'), false, 'Old buggy Ai() regex must be removed');
  assert.equal(bundle.includes('r=/<img[^>]+src=(?:"([^"]+)"|\'([^\']+)\'|([^"\'>\\s]+))[^>]*>/gi'), true, 'New P4 Ai() regex must exist');

  // P1 old anchor gone, new anchor present
  assert.equal(
    bundle.includes('let h;try{h=s.exec(`SELECT id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses, left, mod, flags, data FROM cards`)}catch'),
    false,
    'Old P1 cards SELECT without odid/odue must be replaced'
  );
  assert.equal(
    bundle.includes('SELECT id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses, left, mod, flags, data, odid, odue FROM cards'),
    true,
    'New P1 cards SELECT with odid/odue must exist'
  );
  assert.equal(bundle.includes('張條件牌組內的卡片已還原到原牌組'), true, 'P1 restored filtered-deck count message must exist');

  // Execute actual patched Ai() function directly in VM to verify all 3 matching forms
  const aiMatch = bundle.match(/function Ai\(e\)\{[\s\S]*?return Array\.from\(t\)\}/);
  assert.ok(aiMatch, 'Patched Ai() must be extractable');
  const AiFn = vm.runInNewContext(`(${aiMatch[0]})`, { Set, Array, String, Number, parseInt, decodeURIComponent });
  const extracted = AiFn([
    '<img src="測試 圖片.png">',
    '<img src="my%20photo.jpg">',
    '<img src="cat&amp;dog.png">',
    '<img src="https://example.com/remote.png">',
    '[sound:語音 測試.mp3]'
  ]);
  assert.ok(extracted.includes('測試 圖片.png'));
  assert.ok(extracted.includes('my%20photo.jpg'));
  assert.ok(extracted.includes('my photo.jpg'));
  assert.ok(extracted.includes('cat&amp;dog.png'));
  assert.ok(extracted.includes('cat&dog.png'));
  assert.ok(extracted.includes('語音 測試.mp3'));
  assert.equal(extracted.includes('https://example.com/remote.png'), false);
});

test('Rule 5 isTrackableExportBlob excludes card review images/audio/video and allows export formats', () => {
  assert.equal(phase1.isTrackableExportBlob({ type: 'application/octet-stream' }), true);
  assert.equal(phase1.isTrackableExportBlob({ type: 'application/zip' }), true);
  assert.equal(phase1.isTrackableExportBlob({ type: 'application/json;charset=utf-8' }), true);
  assert.equal(phase1.isTrackableExportBlob({ type: 'text/csv;charset=utf-8' }), true);
  assert.equal(phase1.isTrackableExportBlob({ type: 'text/plain' }), true);
  assert.equal(phase1.isTrackableExportBlob({ type: 'image/png' }), false);
  assert.equal(phase1.isTrackableExportBlob({ type: 'audio/mpeg' }), false);
  assert.equal(phase1.isTrackableExportBlob({ type: 'video/mp4' }), false);
  assert.equal(phase1.isTrackableExportBlob({ type: 'font/woff2' }), false);
});

test('Phase 5 Apple Pencil palm rejection, real 3-direction review swipe classifier, and icon aria-label inference', () => {
  // Palm rejection
  assert.equal(phase5.shouldAcceptScratchpadPointer({ pointerType: 'pen', width: 2, height: 2 }, { penOnly: true }), true);
  assert.equal(phase5.shouldAcceptScratchpadPointer({ pointerType: 'touch', width: 12, height: 12 }, { penOnly: true }), false);
  assert.equal(phase5.shouldAcceptScratchpadPointer({ pointerType: 'touch', width: 48, height: 42 }, { penOnly: false, palmReject: true }), false);
  assert.equal(phase5.shouldAcceptScratchpadPointer({ pointerType: 'touch', width: 14, height: 14 }, { penOnly: false, palmReject: true }), true);

  // Swipe classifier (default OFF when disabled, safe edge margin on right swipe, top-only downward swipe)
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: false, dx: -120, dy: 0, dt: 200 }), null);
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: -120, dy: 10, dt: 200, startX: 300 }), 'more');
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: 120, dy: 5, dt: 200, startX: 100 }), 'undo');
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: 120, dy: 5, dt: 200, startX: 12 }), null); // iOS edge back zone
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: 5, dy: 120, dt: 200, scrollTop: 0 }), 'scratchpad');
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: 5, dy: 120, dt: 200, scrollTop: 80 }), null);

  // Icon button aria-label inference
  assert.equal(phase5.inferButtonAriaLabel({ ariaLabel: '已有標籤', text: '✕' }), null);
  assert.equal(phase5.inferButtonAriaLabel({ title: '切換深色模式', hasSvg: true }), '切換深色模式');
  assert.equal(phase5.inferButtonAriaLabel({ text: '✕', id: 'dlg-x' }), '關閉視窗');
  assert.equal(phase5.inferButtonAriaLabel({ text: '一般文字按鈕' }), null);

  // Viewport & CSS checks
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /maximum-scale|user-scalable\s*=\s*no/i);
  const css = fs.readFileSync(new URL('../assets/anki-native-theme.css', import.meta.url), 'utf8');
  assert.match(css, /100dvh/);
  assert.match(css, /font-size:\s*16px\s*!important/);
  assert.match(css, /touch-action:\s*manipulation/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

test('Q1 APKG due converter aligns queue 2, queue 3 (interday learn), and suspended review cards, and P1 bundle anchors include lost-deck recovery', () => {
  const colCrt = 1700000000;
  assert.equal(profileStore.computeDueFromApkgImport({ type: 2, queue: 2, due: 115 }, colCrt), colCrt + 115 * 86400);
  assert.equal(profileStore.computeDueFromApkgImport({ type: 3, queue: 3, due: 112 }, colCrt), colCrt + 112 * 86400);
  assert.equal(profileStore.computeDueFromApkgImport({ type: 1, queue: 1, due: 1700000600 }, colCrt), 1700000600);
  assert.equal(profileStore.computeDueFromApkgImport({ type: 0, queue: 0, due: 42 }, colCrt), 42);
  assert.equal(profileStore.computeDueFromApkgImport({ type: 2, queue: -1, due: 115 }, colCrt), colCrt + 115 * 86400);
  assert.equal(profileStore.computeDueFromApkgImport({ type: 0, queue: -1, due: 42 }, colCrt), 42);
  assert.equal(profileStore.computeDueForApkgExport({ type: 3, queue: 3, due: colCrt + 112 * 86400 }, colCrt), 112);
  assert.equal(profileStore.computeDueForApkgExport({ type: 2, queue: -1, due: colCrt + 115 * 86400 }, colCrt), 115);

  const bundle = fs.readFileSync(new URL('../assets/index-CDBUcjrH.js', import.meta.url), 'utf8');
  assert.equal(bundle.includes('cObj.type===1||cObj.type===3?(cObj.due>1e9?1:3):cObj.queue'), true, 'Q1 queue 1 vs 3 epoch/day distinction must exist in bundle');
  assert.equal(bundle.includes('匯入的遺失卡片'), true, 'Q1 lost-deck fallback deck name must exist in bundle');
  assert.equal(bundle.includes('lostDeckCardCount'), true, 'Q1 lostDeckCardCount return field must exist in bundle');
});

test('Q3 Share Sheet export blob stays valid past 1 minute while unpinned blobs expire after 30s TTL (fake timers)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const revoked = [];
    const reg = phase1.createExportBlobRegistry({
      ttlMs: 30000,
      maxEntries: 4,
      onRevoke: (u) => revoked.push(u)
    });

    const unpinnedBlob = { size: 128, type: 'application/octet-stream' };
    const sheetBlob = { size: 2048, type: 'application/octet-stream' };

    reg.track('blob:unpinned', unpinnedBlob, Date.now());
    reg.track('blob:sheet-open', sheetBlob, Date.now());
    reg.retain('blob:sheet-open');

    // Simulate caller calling revokeObjectURL right after anchor click
    assert.equal(reg.revoke('blob:sheet-open'), false, 'Revoke must be deferred while Share Sheet is open');
    assert.equal(revoked.length, 0);

    // Advance fake clock by 35 seconds (> 30s TTL)
    t.mock.timers.tick(35000);
    reg.prune(Date.now());
    assert.equal(reg.get('blob:unpinned'), null, 'Unpinned export blob must expire after 30s TTL');
    assert.equal(reg.get('blob:sheet-open'), sheetBlob, 'Active Share Sheet blob must NOT expire after 35s');

    // Advance fake clock another 35 seconds (total 70s > 1 minute!)
    t.mock.timers.tick(35000);
    reg.prune(Date.now());
    assert.equal(reg.get('blob:sheet-open'), sheetBlob, 'Active Share Sheet blob must remain valid past 1 minute (70s)');
    assert.equal(reg.isRetained('blob:sheet-open'), true);

    // User clicks Share or closes sheet -> release immediately cleans and revokes
    reg.release('blob:sheet-open');
    assert.equal(reg.get('blob:sheet-open'), null);
    assert.equal(reg.size(), 0);
    assert.deepEqual(revoked, ['blob:sheet-open']);
  } finally {
    t.mock.timers.reset();
  }
});

test('Q4/Q5/Q6 White-bg dark ink mapper, swipe target/angle/multi-touch guards, and incremental added-node button collector', () => {
  // Q4: White and bright strokes map to dark legible ink on white PNG background
  assert.equal(phase5.mapStrokeColorForWhiteBg('#ffffff', false), '#111827');
  assert.equal(phase5.mapStrokeColorForWhiteBg('#60a5fa', false), '#1d4ed8');
  assert.equal(phase5.mapStrokeColorForWhiteBg('#f87171', false), '#dc2626');
  assert.equal(phase5.mapStrokeColorForWhiteBg('#111827', false), '#111827');

  // Q5: Blocked touchstart targets
  assert.equal(phase5.shouldIgnoreSwipeStartTarget([{ tagName: 'INPUT' }]), true);
  assert.equal(phase5.shouldIgnoreSwipeStartTarget([{ tagName: 'TEXTAREA' }]), true);
  assert.equal(phase5.shouldIgnoreSwipeStartTarget([{ tagName: 'CANVAS' }]), true);
  assert.equal(phase5.shouldIgnoreSwipeStartTarget([{ tagName: 'DIV', isContentEditable: true }]), true);
  assert.equal(
    phase5.shouldIgnoreSwipeStartTarget([{ tagName: 'TD' }, { tagName: 'TABLE', scrollWidth: 900, clientWidth: 400 }]),
    true,
    'Horizontally scrollable table must block review swipe'
  );
  assert.equal(
    phase5.shouldIgnoreSwipeStartTarget([{ tagName: 'CODE' }, { tagName: 'PRE', scrollWidth: 800, clientWidth: 360, overflowX: 'auto' }]),
    true,
    'Horizontally scrollable code block must block review swipe'
  );
  assert.equal(
    phase5.shouldIgnoreSwipeStartTarget([{ tagName: 'SPAN', className: 'katex-display', scrollWidth: 720, clientWidth: 360 }]),
    true,
    'Wide KaTeX formula must block review swipe'
  );
  assert.equal(
    phase5.shouldIgnoreSwipeStartTarget([{ tagName: 'DIV', scrollWidth: 400, clientWidth: 400, overflowX: 'visible' }]),
    false,
    'Non-scrollable plain card div must allow swipe'
  );

  // Q5: Multi-touch, blocked target, minimum displacement, and angle ratio thresholds
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: -130, dy: 0, dt: 180, isMultiTouch: true }), null);
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: 130, dy: 0, dt: 180, startX: 120, isBlockedTarget: true }), null);
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: -70, dy: 0, dt: 180 }), null);
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: -95, dy: 46, dt: 180 }), null);
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: -120, dy: 30, dt: 180 }), 'more');
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: 120, dy: 25, dt: 180, startX: 120 }), 'undo');
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: 55, dy: 100, dt: 180, scrollTop: 0 }), null);
  assert.equal(phase5.classifyReviewSwipe({ swipesEnabled: true, dx: 15, dy: 110, dt: 180, scrollTop: 0 }), 'scratchpad');

  // Q6: Incremental addedNodes collector only touches newly added buttons, never unrelated existing nodes
  const existingBtn = { nodeType: 1, tagName: 'BUTTON', id: 'old' };
  const newBtnA = { nodeType: 1, tagName: 'BUTTON', id: 'new-a' };
  const newBtnB = { nodeType: 1, tagName: 'BUTTON', id: 'new-b' };
  const addedRow = { nodeType: 1, tagName: 'TR', querySelectorAll: (sel) => (sel === 'button' ? [newBtnB] : []) };
  const collected = phase5.collectButtonsFromAddedNodes([newBtnA, addedRow, { nodeType: 3 }]);
  assert.deepEqual(Array.from(collected, (b) => b.id), ['new-a', 'new-b']);
  assert.equal(collected.includes(existingBtn), false);
});

test('Order B (3.3) Image resize (1600px max long edge), alpha detection, and JPEG 0.85 vs PNG selection', () => {
  assert.deepEqual({ ...editorV33.computeScaledDimensions(4000, 3000, 1600) }, { width: 1600, height: 1200, resized: true, scale: 0.4 });
  assert.deepEqual({ ...editorV33.computeScaledDimensions(2400, 3600, 1600) }, { width: 1067, height: 1600, resized: true, scale: 1600 / 3600 });
  assert.deepEqual({ ...editorV33.computeScaledDimensions(800, 600, 1600) }, { width: 800, height: 600, resized: false, scale: 1 });

  const opaqueRgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
  const transparentRgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 0, 0, 0, 255, 255]);
  assert.equal(editorV33.hasAlphaTransparency(opaqueRgba), false);
  assert.equal(editorV33.hasAlphaTransparency(transparentRgba), true);

  const photoSpec = editorV33.chooseCompressedImageSpec({ width: 3200, height: 2400, mimeType: 'image/png', hasAlpha: false });
  assert.equal(photoSpec.outputMime, 'image/jpeg');
  assert.equal(photoSpec.ext, 'jpg');
  assert.equal(photoSpec.quality, 0.85);
  assert.equal(photoSpec.width, 1600);
  assert.equal(photoSpec.height, 1200);

  const alphaSpec = editorV33.chooseCompressedImageSpec({ width: 2000, height: 1000, mimeType: 'image/png', hasAlpha: true });
  assert.equal(alphaSpec.outputMime, 'image/png');
  assert.equal(alphaSpec.ext, 'png');
  assert.equal(alphaSpec.width, 1600);
  assert.equal(alphaSpec.height, 800);

  const gifSpec = editorV33.chooseCompressedImageSpec({ width: 500, height: 500, mimeType: 'image/gif', hasAlpha: true });
  assert.equal(gifSpec.passthrough, true);
  assert.equal(gifSpec.outputMime, 'image/gif');
});

test('Order B (3.3) Safe HTML paste sanitizer strips external styles/scripts and keeps semantic formatting', () => {
  const dirtyHtml =
    '<!--StartFragment-->' +
    '<b style="font-weight:normal" id="docs-internal-guid-1">' +
    '<p style="font-family:Arial;color:rgb(255,0,0);font-size:24px" class="MsoNormal">' +
    '<span style="background:yellow">重要</span> <strong class="x">粗體</strong> <em>斜體</em> H<sub>2</sub>O x<sup>2</sup>' +
    '</p>' +
    '<ul class="list"><li style="margin:0">項目一</li></ul>' +
    '<a href="https://example.com/ref" onclick="evil()">參考連結</a>' +
    '<a href="javascript:alert(1)">惡意連結</a>' +
    '<script>alert("xss")</script><style>body{display:none}</style>' +
    '</b><!--EndFragment-->';

  const clean = editorV33.sanitizePastedHtml(dirtyHtml, 'fallback');
  assert.doesNotMatch(clean, /style=|class=|id=|onclick=|<script|<style|<span|javascript:/i);
  assert.ok(clean.includes('<strong>粗體</strong>'));
  assert.ok(clean.includes('<em>斜體</em>'));
  assert.ok(clean.includes('H<sub>2</sub>O'));
  assert.ok(clean.includes('x<sup>2</sup>'));
  assert.ok(clean.includes('<ul><li>項目一</li></ul>'));
  assert.ok(clean.includes('<a href="https://example.com/ref">參考連結</a>'));
  assert.ok(clean.includes('惡意連結'));

  const plainWrapped = '<div style="font-size:18px;color:#333"><span class="abc">純文字內容</span></div>';
  assert.equal(editorV33.sanitizePastedHtml(plainWrapped, '純文字內容'), '純文字內容');
});

test('Order B (3.3) Tag autocomplete ranking/application and rich editor toolbar helpers (sup/sub, lists, color, link, table)', () => {
  const tags = [
    { tag: '醫學::生化', count: 12 },
    { tag: '醫學::解剖', count: 5 },
    { tag: '內科::醫學常識', count: 20 },
    { tag: 'English::IELTS', count: 8 }
  ];
  const sug1 = editorV33.suggestTags(tags, '醫學', 2, 5);
  assert.deepEqual(Array.from(sug1.slice(0, 2)), ['醫學::生化', '醫學::解剖']);
  assert.equal(sug1[2], '內科::醫學常識');

  const sug2 = editorV33.suggestTags(tags, '醫學::生化 醫', 7, 5);
  assert.equal(sug2.includes('醫學::生化'), false);
  assert.equal(sug2[0], '醫學::解剖');

  const applied = editorV33.applyTagSuggestion('English::IELTS 醫', 16, '醫學::解剖');
  assert.equal(applied.value, 'English::IELTS 醫學::解剖 ');

  assert.equal(editorV33.wrapFieldSelection('H2O', 1, 2, '<sub>', '</sub>').value, 'H<sub>2</sub>O');
  assert.equal(editorV33.wrapFieldSelection('E=mc2', 4, 5, '<sup>', '</sup>').value, 'E=mc<sup>2</sup>');
  assert.equal(
    editorV33.wrapFieldSelection('重點', 0, 2, '<span style="color:#dc2626;">', '</span>').value,
    '<span style="color:#dc2626;">重點</span>'
  );

  assert.equal(editorV33.formatAsHtmlList('A\nB', 0, 3, false).value, '<ul><li>A</li><li>B</li></ul>');
  assert.equal(editorV33.formatAsHtmlList('Step 1\nStep 2', 0, 13, true).value, '<ol><li>Step 1</li><li>Step 2</li></ol>');

  assert.ok(editorV33.insertHtmlLink('看這裡', 0, 3, 'javascript:alert(1)', '看這裡').error);
  assert.equal(
    editorV33.insertHtmlLink('看這裡', 0, 3, 'ankiweb.net', 'AnkiWeb').value,
    '<a href="https://ankiweb.net">AnkiWeb</a>'
  );

  const tbl = editorV33.generateHtmlTable(3, 2, true);
  assert.match(tbl, /^<table[^>]*><thead><tr><th[^>]*>標題 1<\/th><th[^>]*>標題 2<\/th><\/tr><\/thead><tbody>/);
  assert.equal((tbl.match(/<tr>/g) || []).length, 3);
});

test('v26 FSRS-6 strict golden equality (relErr <= 1e-6) against ts-fsrs@6.0.1 across ALL 4 formula copies (scheduler, optimizer, simulator/CMRR, reschedule)', () => {
  // Fixture provenance: generated by scripts/generate-fsrs6-golden.mjs executing ts-fsrs@6.0.1
  const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/fsrs6-golden.json', import.meta.url), 'utf8'));
  const live = generateFsrs6GoldenData();
  assert.equal(golden.tsFsrsVersion, '6.0.1', 'Golden fixture must record exact ts-fsrs version (6.0.1)');
  assert.equal(golden.algorithm, 'FSRS-6');
  assert.equal(golden.paramCount, 21);
  assert.equal(golden.enableFuzz, false);
  assert.deepEqual(golden, live, 'tests/fixtures/fsrs6-golden.json must match live ts-fsrs@6.0.1 output — run npm run generate:fsrs-golden');

  const W = golden.weights.default;
  const customW = golden.weights.custom;
  const zeroW19 = golden.weights.zeroW19;
  const REL_TOL = 1e-6;

  function assertRelClose(actual, expected, label) {
    const denom = Math.max(Math.abs(expected), 1e-12);
    const relErr = Math.abs(actual - expected) / denom;
    assert.ok(relErr <= REL_TOL, `${label}: actual=${actual}, expected=${expected}, relErr=${relErr} > ${REL_TOL}`);
  }

  // Model constants & bounds across both modules
  assert.deepEqual(Array.from(completeSuite.DEFAULT_W), W);
  assert.deepEqual(Array.from(fsrsOpt.DEFAULT_W), W);
  assert.equal(completeSuite.S_MIN, golden.pureFormulas.modelBounds.sMin);
  assert.equal(completeSuite.S_MAX, golden.pureFormulas.modelBounds.sMax);
  assert.equal(fsrsOpt.S_MIN, golden.pureFormulas.modelBounds.sMin);
  assert.equal(fsrsOpt.S_MAX, golden.pureFormulas.modelBounds.sMax);

  // =========================================================================
  // COPY 1: assets/anki-complete-suite.js (pure formulas + fsrsScheduleCard)
  // =========================================================================
  for (const row of golden.pureFormulas.forgettingCurve) {
    const w = row.wKey === 'custom' ? customW : W;
    assertRelClose(completeSuite.retrievability(row.elapsedDays, row.stability, w), row.expectedR, `Copy1 forgetting_curve t=${row.elapsedDays}`);
  }
  for (const row of golden.pureFormulas.nextInterval) {
    const w = row.wKey === 'custom' ? customW : W;
    assert.equal(completeSuite.nextIntervalDays(row.stability, row.retention, 36500, w), row.expectedDays, `Copy1 next_interval s=${row.stability}`);
  }
  for (const row of golden.pureFormulas.initByRating) {
    assertRelClose(completeSuite.initS(row.rating, W), row.stability, `Copy1 initS g=${row.rating}`);
    assertRelClose(completeSuite.initD(row.rating, W), row.difficulty, `Copy1 initD g=${row.rating}`);
    assertRelClose(completeSuite.rawInitD(row.rating, W), row.unclampedInitD, `Copy1 rawInitD g=${row.rating}`);
  }

  // Fixed midday timestamp (12:00 local) so +N*86400s always yields exact N study days
  const tBaseLocal = new Date(2026, 0, 1, 12, 0, 0, 0).getTime();

  // D1 + D2 + D5a: reviewFromGoodAfter5Days (g = 1..4) via both pure formulas & fsrsScheduleCard
  const revCard = { id: 700, did: 1, queue: 2, type: 2, reps: 1, ivl: 2, due: Math.floor(tBaseLocal / 1000) };
  const row0 = golden.pureFormulas.reviewFromGoodAfter5Days[0];
  const appSched5d = completeSuite.fsrsScheduleCard(revCard, null, {
    fsrsEnabled: true, fsrsRetention: 90, maxInterval: 36500, enableFuzz: false, nextDayStartsAt: 4,
    weights: W, nowMs: tBaseLocal + 5 * 86400000,
    fsrsMap: { '700': { s: row0.prevS, d: row0.prevD, lastReview: Math.floor(tBaseLocal / 1000) } }
  });
  for (const row of golden.pureFormulas.reviewFromGoodAfter5Days) {
    const r = completeSuite.retrievability(row.elapsedDays, row.prevS, W);
    const sPure = row.rating === 1
      ? completeSuite.nextForgetS(row.prevD, row.prevS, r, W)
      : completeSuite.nextRecallS(row.prevD, row.prevS, r, row.rating, W);
    const dPure = completeSuite.nextD(row.prevD, row.rating, W);
    assertRelClose(sPure, row.shortTermOn.stability, `Copy1 pure 5d S g=${row.rating}`);
    assertRelClose(dPure, row.shortTermOn.difficulty, `Copy1 pure 5d D g=${row.rating}`);
    assertRelClose(appSched5d[row.rating]._fsrs.s, row.shortTermOn.stability, `Copy1 sched 5d S g=${row.rating}`);
    assertRelClose(appSched5d[row.rating]._fsrs.d, row.shortTermOn.difficulty, `Copy1 sched 5d D g=${row.rating}`);
    if (row.rating >= 2) {
      assert.equal(appSched5d[row.rating].intervalDays, row.shortTermOn.nextInterval90, `Copy1 sched 5d ivl g=${row.rating}`);
    }
  }

  // D2 custom weights (w[7] = 0.12, w[20] = 0.25) review after 10 days (g = 1..4)
  const cRow0 = golden.pureFormulas.customWeightsReviewAfter10Days[0];
  const appSchedCustom10d = completeSuite.fsrsScheduleCard(revCard, null, {
    fsrsEnabled: true, fsrsRetention: 90, maxInterval: 36500, enableFuzz: false, nextDayStartsAt: 4,
    weights: customW, nowMs: tBaseLocal + 10 * 86400000,
    fsrsMap: { '700': { s: cRow0.prevS, d: cRow0.prevD, lastReview: Math.floor(tBaseLocal / 1000) } }
  });
  for (const row of golden.pureFormulas.customWeightsReviewAfter10Days) {
    assertRelClose(appSchedCustom10d[row.rating]._fsrs.s, row.stability, `Copy1 customW 10d S g=${row.rating}`);
    assertRelClose(appSchedCustom10d[row.rating]._fsrs.d, row.difficulty, `Copy1 customW 10d D g=${row.rating}`);
    if (row.rating >= 2) {
      assert.equal(appSchedCustom10d[row.rating].intervalDays, row.nextInterval90, `Copy1 customW 10d ivl g=${row.rating}`);
    }
  }

  // D3 + D4: same-day short-term stability g = 1..4 for both default W (w[19]>0) AND zeroW19 (w[19]=0)
  for (const [label, vec, wt] of [
    ['defaultW', golden.pureFormulas.sameDayShortTermFromAgain, W],
    ['zeroW19', golden.pureFormulas.sameDayShortTermZeroW19, zeroW19]
  ]) {
    const learnCard = { id: 701, did: 1, queue: 1, type: 1, reps: 1, ivl: 0, left: 1002, due: Math.floor(tBaseLocal / 1000) };
    const stSched = completeSuite.fsrsScheduleCard(learnCard, null, {
      fsrsEnabled: true, fsrsRetention: 90, maxInterval: 36500, enableFuzz: false, nextDayStartsAt: 4,
      weights: wt, nowMs: tBaseLocal + 60 * 1000,
      fsrsMap: { '701': { s: vec[0].prevS, d: vec[0].prevD, lastReview: Math.floor(tBaseLocal / 1000) } }
    });
    for (const row of vec) {
      assertRelClose(completeSuite.nextShortTermS(row.prevS, row.rating, wt), row.stability, `Copy1 pure sameDay ${label} S g=${row.rating}`);
      assertRelClose(stSched[row.rating]._fsrs.s, row.stability, `Copy1 sched sameDay ${label} S g=${row.rating}`);
      assertRelClose(stSched[row.rating]._fsrs.d, row.difficulty, `Copy1 sched sameDay ${label} D g=${row.rating}`);
    }
  }

  // D5a: Again cap active (rawForgetS > s / exp(w[17]*w[18]))
  for (const row of golden.pureFormulas.againCapActive) {
    assert.ok(row.rawForgetS > row.shortTermCapS, 'Fixture must actively trigger D5a cap');
    const r = completeSuite.retrievability(row.elapsedDays, row.prevS, W);
    assertRelClose(completeSuite.nextForgetS(row.prevD, row.prevS, r, W), row.stabilityShortTermOn, `Copy1 pure againCap s=${row.prevS}`);
    const capSched = completeSuite.fsrsScheduleCard(revCard, null, {
      fsrsEnabled: true, fsrsRetention: 90, maxInterval: 36500, enableFuzz: false, nextDayStartsAt: 4,
      weights: W, nowMs: tBaseLocal + row.elapsedDays * 86400000,
      fsrsMap: { '700': { s: row.prevS, d: row.prevD, lastReview: Math.floor(tBaseLocal / 1000) } }
    });
    assertRelClose(capSched[1]._fsrs.s, row.stabilityShortTermOn, `Copy1 sched againCap S s=${row.prevS}`);
    assertRelClose(capSched[1]._fsrs.d, row.difficulty, `Copy1 sched againCap D s=${row.prevS}`);
  }

  // Helper to replay a multi-step algo trace through Copy 1 (fsrsScheduleCard), Copy 2 (evaluateFsrsWeights), and Copy 4 (rescheduleCardsWithFsrs)
  function replayTraceAcrossCopies(traceName, trace, weights) {
    let curMs = tBaseLocal;
    let card = { id: 800, did: 1, queue: 0, type: 0, reps: 0, ivl: 0, left: 0, due: 1 };
    const fsrsMap = {};
    const revlogs = [];
    for (let i = 0; i < trace.length; i++) {
      const step = trace[i];
      if (i > 0) {
        curMs += step.deltaDays === 0 ? 60 * 1000 : step.deltaDays * 86400000;
      }
      const sched = completeSuite.fsrsScheduleCard(card, null, {
        fsrsEnabled: true, fsrsRetention: 90, maxInterval: 36500, enableFuzz: false, nextDayStartsAt: 4,
        weights, nowMs: curMs, fsrsMap
      });
      const chosen = sched[step.rating];
      assertRelClose(chosen._fsrs.s, step.stability, `Copy1 trace ${traceName}[${i}:${step.label}] S`);
      assertRelClose(chosen._fsrs.d, step.difficulty, `Copy1 trace ${traceName}[${i}:${step.label}] D`);
      fsrsMap['800'] = chosen._fsrs;
      card = { ...card, reps: card.reps + 1, queue: chosen.newQueue, type: chosen.newType, ivl: chosen.intervalDays, left: chosen.newLeft, due: chosen.newDue };
      revlogs.push({ cardId: 800, deckId: 1, rating: step.rating, reviewedAt: curMs, lastIvl: card.ivl });
    }

    // COPY 2 (buildCardSequences + evaluateFsrsWeights) exact final state match
    const lastStep = trace[trace.length - 1];
    const seqs = fsrsOpt.buildCardSequences(revlogs, 4);
    assert.equal(seqs.length, 1);
    const ev = fsrsOpt.evaluateFsrsWeights(weights, seqs);
    assertRelClose(ev.finalStates[0].s, lastStep.stability, `Copy2 eval ${traceName} final S`);
    assertRelClose(ev.finalStates[0].d, lastStep.difficulty, `Copy2 eval ${traceName} final D`);

    // COPY 4 (rescheduleCardsWithFsrs) exact final state & interval match
    const reschedCard = { id: 800, did: 1, queue: 2, type: 2, reps: trace.length, ivl: 1, due: Math.floor(curMs / 1000) };
    const rPlan = fsrsOpt.rescheduleCardsWithFsrs([reschedCard], revlogs, weights, 0.9, 36500, Math.floor(curMs / 1000), 4);
    assert.equal(rPlan.rescheduledCount, 1);
    assertRelClose(rPlan.fsrsStateUpdates['800'].s, lastStep.stability, `Copy4 reschedule ${traceName} final S`);
    assertRelClose(rPlan.fsrsStateUpdates['800'].d, lastStep.difficulty, `Copy4 reschedule ${traceName} final D`);
    assert.equal(rPlan.updatedCards[0].ivl, lastStep.nextInterval90, `Copy4 reschedule ${traceName} ivl`);
  }

  // Verify ALL multi-step & edge-case traces across Copy 1, Copy 2, AND Copy 4 simultaneously!
  replayTraceAcrossCopies('sMinPath', golden.pureFormulas.sMinPath, W);
  replayTraceAcrossCopies('algoShortMixedLifecycle', golden.trajectories.algoShortMixedLifecycle, W);
  replayTraceAcrossCopies('algoCustomLifecycle', golden.trajectories.algoCustomLifecycle, customW);
  replayTraceAcrossCopies('algoAgainCapTrace', golden.trajectories.algoAgainCapTrace, W);

  // Verify Copy 2 & Copy 4 on ALL 4 single-step ratings (default 5d, custom 10d, same-day default & zeroW19)
  for (const [label, initRating, deltaDays, vec, wt] of [
    ['5d-default', 3, 5, golden.pureFormulas.reviewFromGoodAfter5Days.map((x) => ({ rating: x.rating, stability: x.shortTermOn.stability, difficulty: x.shortTermOn.difficulty })), W],
    ['10d-custom', 3, 10, golden.pureFormulas.customWeightsReviewAfter10Days, customW],
    ['sameDay-default', 1, 0, golden.pureFormulas.sameDayShortTermFromAgain, W],
    ['sameDay-zeroW19', 1, 0, golden.pureFormulas.sameDayShortTermZeroW19, zeroW19]
  ]) {
    for (const row of vec) {
      const t2 = deltaDays === 0 ? tBaseLocal + 5 * 60 * 1000 : tBaseLocal + deltaDays * 86400000;
      const logs = [
        { cardId: 900, deckId: 1, rating: initRating, reviewedAt: tBaseLocal, lastIvl: 0 },
        { cardId: 900, deckId: 1, rating: row.rating, reviewedAt: t2, lastIvl: deltaDays }
      ];
      const seqs = fsrsOpt.buildCardSequences(logs, 4);
      const ev = fsrsOpt.evaluateFsrsWeights(wt, seqs);
      assertRelClose(ev.finalStates[0].s, row.stability, `Copy2 ${label} g=${row.rating} S`);
      assertRelClose(ev.finalStates[0].d, row.difficulty, `Copy2 ${label} g=${row.rating} D`);

      const rPlan = fsrsOpt.rescheduleCardsWithFsrs(
        [{ id: 900, did: 1, queue: 2, type: 2, reps: 2, ivl: 1, due: Math.floor(t2 / 1000) }],
        logs, wt, 0.9, 36500, Math.floor(t2 / 1000), 4
      );
      assertRelClose(rPlan.fsrsStateUpdates['900'].s, row.stability, `Copy4 ${label} g=${row.rating} S`);
      assertRelClose(rPlan.fsrsStateUpdates['900'].d, row.difficulty, `Copy4 ${label} g=${row.rating} D`);
    }
  }

  // Verify ts-fsrs fsrs().repeat() end-to-end trajectories (shortTermLearning90 & customWeights90Short)
  for (const [tName, traj, wt] of [
    ['shortTermLearning90', golden.trajectories.shortTermLearning90, W],
    ['customWeights90Short', golden.trajectories.customWeights90Short, customW]
  ]) {
    let curMs = tBaseLocal;
    let card = { id: 850, did: 1, queue: 0, type: 0, reps: 0, ivl: 0, left: 0, due: 1 };
    const fsrsMap = {};
    for (let i = 0; i < traj.length; i++) {
      const step = traj[i];
      curMs += Math.round(step.deltaDays * 86400000);
      const sched = completeSuite.fsrsScheduleCard(card, null, {
        fsrsEnabled: true, fsrsRetention: 90, maxInterval: 36500, enableFuzz: false, nextDayStartsAt: 4,
        weights: wt, nowMs: curMs, fsrsMap
      });
      const chosen = sched[step.rating];
      assertRelClose(chosen._fsrs.s, step.stability, `Copy1 repeat() ${tName}[${i}:${step.label}] S`);
      assertRelClose(chosen._fsrs.d, step.difficulty, `Copy1 repeat() ${tName}[${i}:${step.label}] D`);
      fsrsMap['850'] = chosen._fsrs;
      card = { ...card, reps: card.reps + 1, queue: chosen.newQueue, type: chosen.newType, ivl: chosen.intervalDays, left: chosen.newLeft, due: chosen.newDue };
    }
  }

  // =========================================================================
  // COPY 3: assets/anki-fsrs-optimizer.js -> simulateFsrsWorkload (also CMRR)
  // =========================================================================
  // 1-day single-card seed simulation captures exact Day-0 pass (Good) & fail (Again) transitions with 0 quantization
  const sim5d = fsrsOpt.simulateFsrsWorkload(W, 0.9, 0, 1, 36500, [
    { s: row0.prevS, d: row0.prevD, dueInDays: 0, elapsedDays: 5 }
  ]);
  const sim5dPass = sim5d.finalCohorts.find((c) => c.outcome === 'pass');
  const sim5dFail = sim5d.finalCohorts.find((c) => c.outcome === 'fail');
  assert.ok(sim5dPass && sim5dFail, 'Copy3 5d simulation must produce both pass and fail cohorts');
  assertRelClose(sim5dPass.s, golden.pureFormulas.reviewFromGoodAfter5Days[2].shortTermOn.stability, 'Copy3 sim 5d Good S');
  assertRelClose(sim5dPass.d, golden.pureFormulas.reviewFromGoodAfter5Days[2].shortTermOn.difficulty, 'Copy3 sim 5d Good D');
  assertRelClose(sim5dFail.s, golden.pureFormulas.reviewFromGoodAfter5Days[0].shortTermOn.stability, 'Copy3 sim 5d Again S');
  assertRelClose(sim5dFail.d, golden.pureFormulas.reviewFromGoodAfter5Days[0].shortTermOn.difficulty, 'Copy3 sim 5d Again D');

  // Copy 3 on customW (w[7]=0.12, w[20]=0.25) 10d review
  const simCustom10d = fsrsOpt.simulateFsrsWorkload(customW, 0.9, 0, 1, 36500, [
    { s: cRow0.prevS, d: cRow0.prevD, dueInDays: 0, elapsedDays: 10 }
  ]);
  const simCustomPass = simCustom10d.finalCohorts.find((c) => c.outcome === 'pass');
  const simCustomFail = simCustom10d.finalCohorts.find((c) => c.outcome === 'fail');
  assertRelClose(simCustomPass.s, golden.pureFormulas.customWeightsReviewAfter10Days[2].stability, 'Copy3 sim customW 10d Good S');
  assertRelClose(simCustomPass.d, golden.pureFormulas.customWeightsReviewAfter10Days[2].difficulty, 'Copy3 sim customW 10d Good D');
  assertRelClose(simCustomFail.s, golden.pureFormulas.customWeightsReviewAfter10Days[0].stability, 'Copy3 sim customW 10d Again S');
  assertRelClose(simCustomFail.d, golden.pureFormulas.customWeightsReviewAfter10Days[0].difficulty, 'Copy3 sim customW 10d Again D');

  // Copy 3 on D5a Again-cap-active states (both s=0.212 and s=0.05)
  for (const row of golden.pureFormulas.againCapActive) {
    const simCap = fsrsOpt.simulateFsrsWorkload(W, 0.9, 0, 1, 36500, [
      { s: row.prevS, d: row.prevD, dueInDays: 0, elapsedDays: row.elapsedDays }
    ]);
    const capFail = simCap.finalCohorts.find((c) => c.outcome === 'fail');
    assert.ok(capFail, `Copy3 sim againCap s=${row.prevS} must produce fail cohort`);
    assertRelClose(capFail.s, row.stabilityShortTermOn, `Copy3 sim againCap s=${row.prevS} S`);
    assertRelClose(capFail.d, row.difficulty, `Copy3 sim againCap s=${row.prevS} D`);
  }
});

test('Order D (2.2) FSRS optimizer enforces <100 sample rejection, 100..999 instability warning, and >=1000 clean optimization', () => {
  assert.equal(fsrsOpt.MIN_OPTIMIZE_SAMPLES, 100);
  assert.equal(fsrsOpt.RECOMMENDED_OPTIMIZE_SAMPLES, 1000);

  function makeSyntheticLogs(targetSamples) {
    // Each card with 3 reviews contributes 2 cross-review transition samples; add 1 final 2-review card if odd.
    const logs = [];
    const base = Date.parse('2026-01-01T08:00:00Z');
    const fullCards = Math.floor(targetSamples / 2);
    const hasExtra = targetSamples % 2 === 1;
    let cid = 1;
    for (let i = 0; i < fullCards; i++, cid++) {
      logs.push({ cardId: cid, deckId: 1, rating: 3, reviewedAt: base + i * 1000, lastIvl: 0 });
      logs.push({ cardId: cid, deckId: 1, rating: cid % 6 === 0 ? 1 : 3, reviewedAt: base + i * 1000 + 3 * 86400000, lastIvl: 3 });
      logs.push({ cardId: cid, deckId: 1, rating: cid % 5 === 0 ? 1 : 4, reviewedAt: base + i * 1000 + 12 * 86400000, lastIvl: 9 });
    }
    if (hasExtra) {
      logs.push({ cardId: cid, deckId: 1, rating: 3, reviewedAt: base, lastIvl: 0 });
      logs.push({ cardId: cid, deckId: 1, rating: 3, reviewedAt: base + 4 * 86400000, lastIvl: 4 });
    }
    return logs;
  }

  // 0 samples & 99 samples -> rejected with actionable message
  const res0 = fsrsOpt.optimizeFsrsWeights([], fsrsOpt.DEFAULT_W, 1);
  assert.equal(res0.ok, false);
  assert.match(res0.reason, /100/);

  const res99 = fsrsOpt.optimizeFsrsWeights(makeSyntheticLogs(99), fsrsOpt.DEFAULT_W, 1);
  assert.equal(res99.ok, false);
  assert.equal(res99.before.sampleCount, 99);
  assert.match(res99.reason, /99.*100/);

  // 100 samples & 500 samples -> accepted with "結果可能不穩定" warning
  const res100 = fsrsOpt.optimizeFsrsWeights(makeSyntheticLogs(100), fsrsOpt.DEFAULT_W, 1);
  assert.equal(res100.ok, true);
  assert.equal(res100.before.sampleCount, 100);
  assert.equal(res100.lowSampleWarning, true);
  assert.match(res100.warning || '', /結果可能不穩定/);
  assert.match(res100.warning || '', /1,000/);

  const res500 = fsrsOpt.optimizeFsrsWeights(makeSyntheticLogs(500), fsrsOpt.DEFAULT_W, 1);
  assert.equal(res500.ok, true);
  assert.equal(res500.before.sampleCount, 500);
  assert.equal(res500.lowSampleWarning, true);
  assert.match(res500.warning || '', /結果可能不穩定/);

  // 1,000 samples -> accepted cleanly without low-sample warning
  const res1000 = fsrsOpt.optimizeFsrsWeights(makeSyntheticLogs(1000), fsrsOpt.DEFAULT_W, 1);
  assert.equal(res1000.ok, true);
  assert.equal(res1000.before.sampleCount, 1000);
  assert.equal(res1000.lowSampleWarning, false);
  assert.equal(res1000.warning, null);
});

test('Order D (2.2) Day rollover, multi-timezone (Asia/Taipei & America/New_York DST), and app-restart minute-level learning card due checks', () => {
  // 1. Multi-timezone & DST day-cutoff checks executed in real TZ-scoped Node subprocesses
  const tzProbeScript = `
    const fs = require('fs');
    const vm = require('vm');
    const code = fs.readFileSync('./assets/anki-complete-suite.js', 'utf8');
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, console, Date, Math, Number, String, Array, Object, Map, Set, RegExp, Error, JSON, isFinite, parseFloat, parseInt });
    const cs = mod.exports;
    const payload = JSON.parse(process.argv[1]);
    const out = {};
    for (const [k, v] of Object.entries(payload.points)) {
      out[k] = cs.getStudyDayStartSec(Date.parse(v.iso), v.cutoff);
    }
    // Also verify buildStudyQueue daily limit reset & review due flip across rollover
    const beforeMs = Date.parse(payload.rollover.beforeIso);
    const afterMs = Date.parse(payload.rollover.afterIso);
    const todayStartAfter = cs.getStudyDayStartSec(afterMs, 4);
    const cards = [
      { id: 101, nid: 1, did: 1, queue: 2, type: 2, due: todayStartAfter, ivl: 5, reps: 2 },
      { id: 102, nid: 2, did: 1, queue: 0, type: 0, due: 1, ivl: 0, reps: 0 }
    ];
    const logs = [
      { cardId: 999, reviewedAt: beforeMs - 600000, lastIvl: 0 }, // 1 new card studied 10m before rollover
      { cardId: 998, reviewedAt: beforeMs - 300000, lastIvl: 5 }  // 1 review studied 5m before rollover
    ];
    const opts = { newPerDay: 1, revPerDay: 1, newIgnoreReviewLimit: true, nextDayStartsAt: 4 };
    const qBefore = cs.buildStudyQueue(cards, logs, opts, { nextDayStartsAt: 4, learnAheadLimit: 20 }, beforeMs, 50);
    const qAfter = cs.buildStudyQueue(cards, logs, opts, { nextDayStartsAt: 4, learnAheadLimit: 20 }, afterMs, 50);
    out.beforeIds = qBefore.map((c) => c.id);
    out.afterIds = qAfter.map((c) => c.id);
    console.log(JSON.stringify(out));
  `;

  function runInTz(tz, payload) {
    const stdout = execFileSync(process.execPath, ['-e', tzProbeScript, JSON.stringify(payload)], {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, TZ: tz },
      encoding: 'utf8'
    });
    return JSON.parse(stdout.trim());
  }

  // Asia/Taipei (UTC+8): 2026-06-15T19:59:59Z is 2026-06-16 03:59:59+08 (still June 15 study day);
  // 2026-06-15T20:00:00Z is 2026-06-16 04:00:00+08 (rolls over to June 16 study day).
  const taipei = runInTz('Asia/Taipei', {
    points: {
      beforeCutoff: { iso: '2026-06-15T19:59:59Z', cutoff: 4 },
      atCutoff: { iso: '2026-06-15T20:00:00Z', cutoff: 4 }
    },
    rollover: { beforeIso: '2026-06-15T19:59:59Z', afterIso: '2026-06-15T20:00:00Z' }
  });
  assert.equal(taipei.beforeCutoff, Date.parse('2026-06-14T20:00:00Z') / 1000);
  assert.equal(taipei.atCutoff, Date.parse('2026-06-15T20:00:00Z') / 1000);
  assert.equal(taipei.atCutoff - taipei.beforeCutoff, 86400);
  // Before rollover: yesterday's daily new/rev budgets (1/1) are exhausted AND card 101 is scheduled for next study day -> empty queue
  assert.deepEqual(taipei.beforeIds, []);
  // At 04:00:00 Taipei rollover: daily limits reset AND card 101 becomes immediately due alongside new card 102
  assert.deepEqual(taipei.afterIds.sort((a, b) => a - b), [101, 102]);

  // America/New_York DST spring-forward on 2026-03-08 (02:00 EST -> 03:00 EDT; study day is 23h = 82800s):
  // 2026-03-08 03:59:59 EDT = 2026-03-08T07:59:59Z; 2026-03-08 04:00:00 EDT = 2026-03-08T08:00:00Z.
  const nyDst = runInTz('America/New_York', {
    points: {
      beforeDstCutoff: { iso: '2026-03-08T07:59:59Z', cutoff: 4 },
      atDstCutoff: { iso: '2026-03-08T08:00:00Z', cutoff: 4 }
    },
    rollover: { beforeIso: '2026-03-08T07:59:59Z', afterIso: '2026-03-08T08:00:00Z' }
  });
  assert.equal(nyDst.beforeDstCutoff, Date.parse('2026-03-07T09:00:00Z') / 1000); // Mar 7 04:00 EST (UTC-5)
  assert.equal(nyDst.atDstCutoff, Date.parse('2026-03-08T08:00:00Z') / 1000);     // Mar 8 04:00 EDT (UTC-4)
  assert.equal(nyDst.atDstCutoff - nyDst.beforeDstCutoff, 82800, 'DST spring-forward study day spans 23 hours (82800s)');
  assert.deepEqual(nyDst.beforeIds, []);
  assert.deepEqual(nyDst.afterIds.sort((a, b) => a - b), [101, 102]);

  // 2. App restart with persisted minute-level learning cards (queue=1, UTC epoch seconds due)
  const tStart = Date.parse('2026-06-15T10:00:00Z');
  const newCardA = { id: 501, nid: 501, did: 1, queue: 0, type: 0, due: 1, ivl: 0, reps: 0, left: 0 };
  const newCardB = { id: 502, nid: 502, did: 1, queue: 0, type: 0, due: 2, ivl: 0, reps: 0, left: 0 };
  const newCardC = { id: 503, nid: 503, did: 1, queue: 0, type: 0, due: 3, ivl: 0, reps: 0, left: 0 };

  const schedA = completeSuite.fsrsScheduleCard(newCardA, null, {
    fsrsEnabled: true, enableFuzz: false, learningSteps: '1m 10m', nowMs: tStart, fsrsMap: {}
  });
  const schedB = completeSuite.fsrsScheduleCard(newCardB, null, {
    fsrsEnabled: true, enableFuzz: false, learningSteps: '1m 10m', nowMs: tStart, fsrsMap: {}
  });
  const schedC = completeSuite.fsrsScheduleCard(newCardC, null, {
    fsrsEnabled: true, enableFuzz: false, learningSteps: '45m 2h', nowMs: tStart, fsrsMap: {}
  });

  // Persist rated cards as JSON (simulating IndexedDB persistence before iPad Safari kills the PWA)
  const persistedJson = JSON.stringify([
    { ...newCardA, queue: schedA[1].newQueue, type: schedA[1].newType, due: schedA[1].newDue, left: schedA[1].newLeft, reps: 1 }, // +1m (60s)
    { ...newCardB, queue: schedB[3].newQueue, type: schedB[3].newType, due: schedB[3].newDue, left: schedB[3].newLeft, reps: 1 }, // +10m (600s)
    { ...newCardC, queue: schedC[1].newQueue, type: schedC[1].newType, due: schedC[1].newDue, left: schedC[1].newLeft, reps: 1 }, // +45m (2700s)
    { id: 504, nid: 504, did: 1, queue: 2, type: 2, due: Math.floor(tStart / 1000) - 3600, ivl: 5, reps: 3 } // due Review card
  ]);

  // Reload into a brand-new module instance (simulating cold App restart)
  const freshSuite = loadBrowserModule('../assets/anki-complete-suite.js');
  const reloadedCards = JSON.parse(persistedJson);
  const baseOpts = { newPerDay: 20, revPerDay: 200, nextDayStartsAt: 4 };

  // Restart +20s with learnAheadLimit=0: NONE of the minute-level learning cards are due yet; only Review card 504 appears
  const q20sNoAhead = freshSuite.buildStudyQueue(reloadedCards, [], baseOpts, { learnAheadLimit: 0, nextDayStartsAt: 4 }, tStart + 20 * 1000, 50);
  assert.deepEqual(Array.from(q20sNoAhead, (c) => c.id), [504]);

  // Restart +61s with learnAheadLimit=0: +1m card 501 is now due and precedes Review card 504; +10m & +45m wait
  const q61sNoAhead = freshSuite.buildStudyQueue(reloadedCards, [], baseOpts, { learnAheadLimit: 0, nextDayStartsAt: 4 }, tStart + 61 * 1000, 50);
  assert.deepEqual(Array.from(q61sNoAhead, (c) => c.id), [501, 504]);

  // Restart +20s with learnAheadLimit=20m: +1m (501) and +10m (502) are within 20m window, sorted earliest-due first; +45m (503) is NOT shown prematurely
  const q20sAhead20 = freshSuite.buildStudyQueue(reloadedCards, [], baseOpts, { learnAheadLimit: 20, nextDayStartsAt: 4 }, tStart + 20 * 1000, 50);
  assert.deepEqual(Array.from(q20sAhead20, (c) => c.id), [501, 502, 504]);

  // Restart +2 hours after iPad background eviction (learnAheadLimit=0): all 3 overdue minute-level cards appear first in due order, ahead of Review card 504
  const q2hOverdue = freshSuite.buildStudyQueue(reloadedCards, [], baseOpts, { learnAheadLimit: 0, nextDayStartsAt: 4 }, tStart + 7200 * 1000, 50);
  assert.deepEqual(Array.from(q2hOverdue, (c) => c.id), [501, 502, 503, 504]);

  // Verify minute-level learning due timestamps are timezone-invariant (UTC epoch seconds) across TZ jump (Asia/Taipei -> America/Los_Angeles)
  const tzRestartCheck = execFileSync(
    process.execPath,
    [
      '-e',
      `const fs=require('fs'),vm=require('vm');const m={exports:{}};vm.runInNewContext(fs.readFileSync('./assets/anki-complete-suite.js','utf8'),{module:m,exports:m.exports,console,Date,Math,Number,String,Array,Object,Map,Set,RegExp,Error,JSON,isFinite,parseFloat,parseInt});const cards=JSON.parse(process.argv[1]);const t=Number(process.argv[2]);console.log(JSON.stringify(m.exports.buildStudyQueue(cards,[],{newPerDay:20,revPerDay:200,nextDayStartsAt:4},{learnAheadLimit:0,nextDayStartsAt:4},t,50).map(c=>c.id)));`,
      persistedJson,
      String(tStart + 65 * 1000)
    ],
    { cwd: new URL('..', import.meta.url), env: { ...process.env, TZ: 'America/Los_Angeles' }, encoding: 'utf8' }
  );
  assert.deepEqual(JSON.parse(tzRestartCheck.trim()), [501, 504], 'Minute-level learning card due must remain invariant across timezone changes');
});

test('v26 D5b study-day same-day boundary (cross-4AM = different day; 23:00->01:00 = same day) across scheduler, optimizer & reschedule + reschedule summary/backup guard', () => {
  const W = completeSuite.DEFAULT_W;

  // Run in explicit Asia/Taipei timezone so local 02:30 / 05:30 / 23:00 / 01:00 are unambiguous
  const d5bProbe = `
    const fs = require('fs'), vm = require('vm');
    function load(p) {
      const m = { exports: {} };
      vm.runInNewContext(fs.readFileSync(p, 'utf8'), { module: m, exports: m.exports, console, Date, Math, Number, String, Array, Object, Map, Set, RegExp, Error, JSON, isFinite, parseFloat, parseInt });
      return m.exports;
    }
    const cs = load('./assets/anki-complete-suite.js');
    const opt = load('./assets/anki-fsrs-optimizer.js');
    const cutoff = 4;

    // Case A: Cross 4:00 AM rollover within +-2h (02:30 -> 05:30, only 3h apart) => DIFFERENT study day (diff === 1)
    const t0230 = new Date(2026, 5, 16, 2, 30, 0, 0).getTime();
    const t0530 = new Date(2026, 5, 16, 5, 30, 0, 0).getTime();
    const diffCross4am = cs.getStudyDayDiff(t0530, t0230, cutoff);
    const diffCross4amOpt = opt.getStudyDayDiff(t0530, t0230, cutoff);

    const initS = cs.initS(3, cs.DEFAULT_W);
    const initD = cs.initD(3, cs.DEFAULT_W);
    const cardA = { id: 1, did: 1, queue: 2, type: 2, reps: 1, ivl: 2, due: Math.floor(t0230 / 1000) };
    const schedCross = cs.fsrsScheduleCard(cardA, null, {
      fsrsEnabled: true, fsrsRetention: 90, maxInterval: 36500, enableFuzz: false, nextDayStartsAt: cutoff,
      nowMs: t0530, fsrsMap: { '1': { s: initS, d: initD, lastReview: Math.floor(t0230 / 1000) } }
    });
    const r1 = cs.retrievability(1, initS, cs.DEFAULT_W);
    const expectedCrossGoodS = cs.nextRecallS(initD, initS, r1, 3, cs.DEFAULT_W);

    const logsCross = [
      { cardId: 1, deckId: 1, rating: 3, reviewedAt: t0230, lastIvl: 0 },
      { cardId: 1, deckId: 1, rating: 3, reviewedAt: t0530, lastIvl: 1 }
    ];
    const seqsCross = opt.buildCardSequences(logsCross, cutoff);
    const evCross = opt.evaluateFsrsWeights(opt.DEFAULT_W, seqsCross);
    const rCross = opt.rescheduleCardsWithFsrs([cardA], logsCross, opt.DEFAULT_W, 0.9, 36500, Math.floor(t0530 / 1000), cutoff);

    // Case B: 23:00 -> next-day 01:00 (crosses calendar midnight, STILL same study day before 4:00 AM) => SAME study day (diff === 0)
    const t2300 = new Date(2026, 5, 15, 23, 0, 0, 0).getTime();
    const t0100 = new Date(2026, 5, 16, 1, 0, 0, 0).getTime();
    const diffLateNight = cs.getStudyDayDiff(t0100, t2300, cutoff);
    const diffLateNightOpt = opt.getStudyDayDiff(t0100, t2300, cutoff);

    const schedSame = cs.fsrsScheduleCard(cardA, null, {
      fsrsEnabled: true, fsrsRetention: 90, maxInterval: 36500, enableFuzz: false, nextDayStartsAt: cutoff,
      nowMs: t0100, fsrsMap: { '1': { s: initS, d: initD, lastReview: Math.floor(t2300 / 1000) } }
    });
    const expectedSameGoodS = cs.nextShortTermS(initS, 3, cs.DEFAULT_W);

    const logsSame = [
      { cardId: 1, deckId: 1, rating: 3, reviewedAt: t2300, lastIvl: 0 },
      { cardId: 1, deckId: 1, rating: 3, reviewedAt: t0100, lastIvl: 0 }
    ];
    const seqsSame = opt.buildCardSequences(logsSame, cutoff);
    const evSame = opt.evaluateFsrsWeights(opt.DEFAULT_W, seqsSame);
    const rSame = opt.rescheduleCardsWithFsrs([cardA], logsSame, opt.DEFAULT_W, 0.9, 36500, Math.floor(t0100 / 1000), cutoff);

    console.log(JSON.stringify({
      diffCross4am, diffCross4amOpt,
      expectedCrossGoodS,
      schedCrossS: schedCross[3]._fsrs.s,
      seqCrossStep: seqsCross[0][1],
      evCrossS: evCross.finalStates[0].s,
      rCrossS: rCross.fsrsStateUpdates['1'].s,
      diffLateNight, diffLateNightOpt,
      expectedSameGoodS,
      schedSameS: schedSame[3]._fsrs.s,
      seqSameStep: seqsSame[0][1],
      evSameS: evSame.finalStates[0].s,
      rSameS: rSame.fsrsStateUpdates['1'].s
    }));
  `;

  const res = JSON.parse(execFileSync(process.execPath, ['-e', d5bProbe], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, TZ: 'Asia/Taipei' },
    encoding: 'utf8'
  }).trim());

  // Cross 4:00 AM (02:30 -> 05:30): MUST be different day (diff = 1, sameStudyDay = false) across ALL copies
  assert.equal(res.diffCross4am, 1);
  assert.equal(res.diffCross4amOpt, 1);
  assert.equal(res.seqCrossStep.elapsedDays, 1);
  assert.equal(res.seqCrossStep.sameStudyDay, false);
  assert.ok(Math.abs(res.schedCrossS - res.expectedCrossGoodS) < 1e-6, 'Scheduler must use cross-day recall formula across 4AM rollover');
  assert.ok(Math.abs(res.evCrossS - res.expectedCrossGoodS) < 1e-6, 'Optimizer evaluator must use cross-day recall formula across 4AM rollover');
  assert.ok(Math.abs(res.rCrossS - res.expectedCrossGoodS) < 1e-6, 'Rescheduler must use cross-day recall formula across 4AM rollover');
  assert.ok(res.schedCrossS > res.expectedSameGoodS, 'Cross-day 1d recall S must differ meaningfully from same-day short-term S');

  // 23:00 -> next-day 01:00 (same study day before 4:00 AM): MUST be same day (diff = 0, sameStudyDay = true) across ALL copies
  assert.equal(res.diffLateNight, 0);
  assert.equal(res.diffLateNightOpt, 0);
  assert.equal(res.seqSameStep.elapsedDays, 0);
  assert.equal(res.seqSameStep.sameStudyDay, true);
  assert.ok(Math.abs(res.schedSameS - res.expectedSameGoodS) < 1e-6, 'Scheduler must use same-day short-term formula for 23:00->01:00');
  assert.ok(Math.abs(res.evSameS - res.expectedSameGoodS) < 1e-6, 'Optimizer evaluator must use same-day short-term formula for 23:00->01:00');
  assert.ok(Math.abs(res.rSameS - res.expectedSameGoodS) < 1e-6, 'Rescheduler must use same-day short-term formula for 23:00->01:00');

  // Reschedule pre-apply summary (changedDueCount, maxDueDeltaDays) & auto-backup with revlog verification
  const tDay0 = new Date(2026, 0, 1, 12, 0, 0, 0).getTime();
  const tDay5 = tDay0 + 5 * 86400000;
  const day5StartSec = fsrsOpt.getStudyDayStartSec(tDay5, 4);
  const logs = [
    // Card 1: Good -> +5d Good (newIvl = 18d -> newDue = day5StartSec + 18*86400)
    { cardId: 1, deckId: 1, rating: 3, reviewedAt: tDay0, lastIvl: 0 },
    { cardId: 1, deckId: 1, rating: 3, reviewedAt: tDay5, lastIvl: 5 },
    // Card 2: Good -> +5d Hard (newIvl = 12d -> newDue = day5StartSec + 12*86400)
    { cardId: 2, deckId: 1, rating: 3, reviewedAt: tDay0, lastIvl: 0 },
    { cardId: 2, deckId: 1, rating: 2, reviewedAt: tDay5, lastIvl: 5 }
  ];
  const cards = [
    // Card 1 already has exact due = day5StartSec + 18*86400 (0 days delta)
    { id: 1, did: 1, queue: 2, type: 2, ivl: 18, due: day5StartSec + 18 * 86400, factor: 2500, reps: 2 },
    // Card 2 has old due = day5StartSec + 9*86400 (3 days delta vs fixed 12d)
    { id: 2, did: 1, queue: 2, type: 2, ivl: 9, due: day5StartSec + 9 * 86400, factor: 2500, reps: 2 }
  ];
  const plan = fsrsOpt.rescheduleCardsWithFsrs(cards, logs, W, 0.9, 36500, Math.floor(tDay5 / 1000), 4);
  assert.equal(plan.rescheduledCount, 2);
  assert.equal(plan.summary.totalCards, 2);
  assert.equal(plan.summary.changedDueCount, 1);
  assert.equal(plan.summary.maxDueDeltaDays, 3);

  // Confirm UI reschedule handler surfaces summary before confirm and creates auto-backup snapshot (with reviewLogs)
  const optSrc = fs.readFileSync(new URL('../assets/anki-fsrs-optimizer.js', import.meta.url), 'utf8');
  assert.match(optSrc, /sum\.changedDueCount/, 'Reschedule confirm dialog must display changedDueCount');
  assert.match(optSrc, /sum\.maxDueDeltaDays/, 'Reschedule confirm dialog must display maxDueDeltaDays');
  assert.match(optSrc, /__ANKI_CREATE_AUTO_BACKUP__/, 'Reschedule handler must create auto-backup before writing');
  const persistSrc = fs.readFileSync(new URL('../assets/anki-persistence.js', import.meta.url), 'utf8');
  assert.match(persistSrc, /reviewLogs:\s*await db\.reviewLogs\.toArray\(\)/, 'Auto-backup snapshot must include reviewLogs');
});

test('Order C1: Field reorder, official Anki field attributes, sortf, pre-snapshot, single transaction, and atomic Undo/Redo across 1,000 notes', async () => {
  // Build mock Dexie-compatible in-memory store that counts transactions and records call order
  function makeMockDb(initialModels, initialNotes, initialCards) {
    const stores = {
      models: new Map(initialModels.map((m) => [m.id, JSON.parse(JSON.stringify(m))])),
      notes: new Map(initialNotes.map((n) => [n.id, JSON.parse(JSON.stringify(n))])),
      cards: new Map((initialCards || []).map((c) => [c.id, JSON.parse(JSON.stringify(c))]))
    };
    const callOrder = [];
    let txCount = 0;

    function makeTable(name) {
      return {
        get: async (id) => stores[name].get(id),
        toArray: async () => Array.from(stores[name].values()),
        put: async (rec) => { stores[name].set(rec.id, JSON.parse(JSON.stringify(rec))); },
        bulkPut: async (arr) => { arr.forEach((rec) => stores[name].set(rec.id, JSON.parse(JSON.stringify(rec)))); },
        delete: async (id) => { stores[name].delete(id); },
        bulkDelete: async (ids) => { ids.forEach((id) => stores[name].delete(id)); },
        where: (field) => ({
          equals: (val) => ({
            toArray: async () => Array.from(stores[name].values()).filter((r) => r[field] === val)
          })
        })
      };
    }

    return {
      models: makeTable('models'),
      notes: makeTable('notes'),
      cards: makeTable('cards'),
      transaction: async (_mode, _tables, fn) => {
        txCount++;
        callOrder.push('transaction');
        return fn();
      },
      _stores: stores,
      _getTxCount: () => txCount,
      _callOrder: callOrder
    };
  }

  const baseModel = noteTypesV32.normalizeModelConfig({
    id: 9001,
    name: '自訂詞彙卡',
    type: 0,
    sortf: 0,
    flds: [
      { name: 'Word', ord: 0 },
      { name: 'Reading', ord: 1 },
      { name: 'Meaning', ord: 2 }
    ],
    tmpls: [
      { name: 'Card 1', ord: 0, qfmt: '{{Word}}', afmt: '{{FrontSide}}<hr id=answer>{{Reading}}<br>{{Meaning}}' }
    ]
  });

  // Create 1,000 notes for this note type + 5 unrelated notes of another note type
  const initialNotes = [];
  for (let i = 0; i < 1000; i++) {
    initialNotes.push({
      id: 100000 + i,
      mid: 9001,
      guid: `g_${i}`,
      mod: 1700000000,
      tags: ['batch'],
      flds: [`<b>Word_${i}</b>`, `Read_${i}`, `Mean_${i}`],
      sfld: `Word_${i}`
    });
  }
  for (let j = 0; j < 5; j++) {
    initialNotes.push({
      id: 200000 + j,
      mid: 9999,
      guid: `other_${j}`,
      mod: 1700000000,
      tags: [],
      flds: [`OtherA_${j}`, `OtherB_${j}`],
      sfld: `OtherA_${j}`
    });
  }

  // Reorder: [Meaning (old 2), Word -> Term (old 0), Reading (old 1), Extra (new -1)] + set sortf = 2 (Reading) + official Anki attrs
  const nextSpecs = [
    { sourceOrd: 2, name: 'Meaning', font: 'PingFang TC', size: 22, plainText: false, collapsed: false, description: '中文釋義', excludeFromSearch: false, sticky: false, rtl: false },
    { sourceOrd: 0, name: 'Term', font: 'Georgia', size: 26, plainText: true, collapsed: false, description: '原文單字', excludeFromSearch: false, sticky: true, rtl: false },
    { sourceOrd: 1, name: 'Reading', font: 'Hiragino Sans', size: 18, plainText: false, collapsed: true, description: '讀音', excludeFromSearch: true, sticky: false, rtl: false },
    { sourceOrd: -1, name: 'Extra', font: 'Menlo', size: 14, plainText: true, collapsed: true, description: '補充備註', excludeFromSearch: true, sticky: false, rtl: false }
  ];

  const plan = noteTypesV32.buildFieldReorderPlan(baseModel, initialNotes, nextSpecs, {
    sortf: 2,
    renameInTemplates: true,
    nowSec: 1750000000
  });

  assert.equal(plan.affectedNoteCount, 1000);
  assert.equal(plan.totalNotesOfModel, 1000);
  assert.equal(plan.nextModel.sortf, 2);
  assert.deepEqual(plan.nextModel.flds.map((f) => f.name), ['Meaning', 'Term', 'Reading', 'Extra']);
  assert.deepEqual(plan.nextModel.flds.map((f) => f.ord), [0, 1, 2, 3]);
  assert.equal(plan.nextModel.flds[1].font, 'Georgia');
  assert.equal(plan.nextModel.flds[1].size, 26);
  assert.equal(plan.nextModel.flds[1].plainText, true);
  assert.equal(plan.nextModel.flds[1].sticky, true);
  assert.equal(plan.nextModel.flds[2].collapsed, true);
  assert.equal(plan.nextModel.flds[2].excludeFromSearch, true);
  assert.equal(plan.nextModel.flds[3].description, '補充備註');
  assert.equal(plan.nextModel.tmpls[0].qfmt, '{{Term}}', 'Field rename Word -> Term must update template reference');

  // Guard check: if pre-snapshot fails due to quotaExceeded, DB must NOT be modified
  const failDb = makeMockDb([baseModel], initialNotes);
  await assert.rejects(
    () => noteTypesV32.executeAtomicModelMutation(failDb, {
      label: '重排欄位',
      createAutoBackup: async () => ({ ok: false, quotaExceeded: true }),
      putModels: [plan.nextModel],
      putNotes: plan.updatedNotes,
      undoOps: plan.undoOps
    }),
    /儲存空間不足/
  );
  assert.equal(failDb._getTxCount(), 0, 'Aborted snapshot must prevent DB transaction');

  // Execute with valid pre-snapshot + Undo stack
  const db = makeMockDb([baseModel], initialNotes);
  const stack = undoManager.createUndoStack(20);
  const suspendLog = [];
  await noteTypesV32.executeAtomicModelMutation(db, {
    label: '修改欄位設定（自訂詞彙卡）',
    createAutoBackup: async (reason) => {
      db._callOrder.push(`snapshot:${reason}`);
      return { ok: true, id: 1 };
    },
    undoStack: stack,
    onSuspendChange: (v) => suspendLog.push(v),
    putModels: [plan.nextModel],
    putNotes: plan.updatedNotes,
    undoOps: plan.undoOps
  });

  assert.equal(db._getTxCount(), 1, '1,000-note reorder must execute in ONE single Dexie transaction');
  assert.equal(db._callOrder[0].startsWith('snapshot:'), true, 'Pre-mutation snapshot must run BEFORE transaction');
  assert.equal(db._callOrder[1], 'transaction');
  assert.deepEqual(suspendLog, [true, false]);
  assert.equal(stack.size().undo, 1, '1,000-note reorder must push ONE atomic Undo entry');

  // Verify sample notes (first, middle, last) & untouched other-model note
  const n0 = await db.notes.get(100000);
  const n500 = await db.notes.get(100500);
  const n999 = await db.notes.get(100999);
  const other0 = await db.notes.get(200000);
  assert.deepEqual(n0.flds, ['Mean_0', '<b>Word_0</b>', 'Read_0', '']);
  assert.equal(n0.sfld, 'Read_0');
  assert.deepEqual(n500.flds, ['Mean_500', '<b>Word_500</b>', 'Read_500', '']);
  assert.equal(n500.sfld, 'Read_500');
  assert.deepEqual(n999.flds, ['Mean_999', '<b>Word_999</b>', 'Read_999', '']);
  assert.equal(n999.sfld, 'Read_999');
  assert.deepEqual(other0.flds, ['OtherA_0', 'OtherB_0'], 'Notes of other models must stay untouched');

  // Replay atomic Undo -> all 1,000 notes and original model must restore verbatim
  const undoEntry = stack.undo();
  assert.equal(undoEntry.ops.length, 1001);
  for (const op of undoEntry.ops.slice().reverse()) {
    await db[op.table].put(op.before);
  }
  const restoredModel = await db.models.get(9001);
  const restoredN0 = await db.notes.get(100000);
  const restoredN999 = await db.notes.get(100999);
  assert.equal(restoredModel.sortf, 0);
  assert.deepEqual(restoredModel.flds.map((f) => f.name), ['Word', 'Reading', 'Meaning']);
  assert.deepEqual(restoredN0.flds, ['<b>Word_0</b>', 'Read_0', 'Mean_0']);
  assert.equal(restoredN0.sfld, 'Word_0');
  assert.deepEqual(restoredN999.flds, ['<b>Word_999</b>', 'Read_999', 'Mean_999']);
  assert.equal(restoredN999.sfld, 'Word_999');

  // Replay atomic Redo -> all 1,000 notes and new model reapplied
  const redoEntry = stack.redo();
  for (const op of redoEntry.ops) {
    await db[op.table].put(op.after);
  }
  assert.equal((await db.models.get(9001)).sortf, 2);
  assert.deepEqual((await db.notes.get(100999)).flds, ['Mean_999', '<b>Word_999</b>', 'Read_999', '']);
});

test('Order C2 & C3: Template live preview delegates strictly to __ANKI_RENDER_CARD__; Basic (optional reversed card) matches official schema and conditional 1-vs-2 card generation', async () => {
  // C2: Must reject if production renderCardFn is missing (never silently fake a renderer)
  await assert.rejects(
    () => noteTypesV32.renderTemplatePreview({ model: noteTypesV32.createBasicOptionalReversedModel(1) }),
    /__ANKI_RENDER_CARD__/
  );

  // C2: Delegates Front (isAnswer:false) and Back (isAnswer:true) to renderCardFn with exact args
  const calls = [];
  const stubRenderCard = async (args) => {
    calls.push(args);
    return {
      html: args.isAnswer ? `BACK:${args.note.flds[0]}:${args.userAnswer}` : `FRONT:${args.note.flds[0]}`,
      css: '.card { font-size: 22px; }',
      audioSources: []
    };
  };
  const clozeModel = noteTypesV32.normalizeModelConfig({
    id: 500,
    name: '克漏字',
    type: 1,
    flds: [{ name: 'Text' }, { name: 'Back Extra' }],
    tmpls: [{ name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>{{Back Extra}}' }]
  });
  const sampleCloze = noteTypesV32.buildPreviewSampleNote(clozeModel);
  assert.match(sampleCloze.flds[0], /\{\{c1::/);
  const preview = await noteTypesV32.renderTemplatePreview({
    renderCardFn: stubRenderCard,
    model: clozeModel,
    cardOrd: 1,
    userAnswer: 'typed-val',
    deckName: '測試牌組'
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].isAnswer, false);
  assert.equal(calls[1].isAnswer, true);
  assert.equal(calls[0].cardOrd, 1);
  assert.equal(calls[1].userAnswer, 'typed-val');
  assert.match(preview.frontHtml, /^FRONT:/);
  assert.match(preview.backHtml, /typed-val$/);
  assert.equal(noteTypesV32.scopePreviewCss('.card { color: red; }', '.anki-tpl-preview-card'), '.anki-tpl-preview-card { color: red; }');

  // C3: Exact official Basic (optional reversed card) structure
  const optModel = noteTypesV32.createBasicOptionalReversedModel(7777);
  assert.equal(optModel.name, 'Basic (optional reversed card)');
  assert.equal(optModel.type, 0);
  assert.equal(optModel.sortf, 0);
  assert.deepEqual(optModel.flds.map((f) => f.name), ['Front', 'Back', 'Add Reverse']);
  assert.equal(optModel.tmpls.length, 2);
  assert.equal(optModel.tmpls[0].name, 'Card 1');
  assert.equal(optModel.tmpls[0].qfmt, '{{Front}}');
  assert.equal(optModel.tmpls[0].afmt, '{{FrontSide}}<hr id=answer>{{Back}}');
  assert.equal(optModel.tmpls[1].name, 'Card 2');
  assert.equal(optModel.tmpls[1].qfmt, '{{#Add Reverse}}{{Back}}{{/Add Reverse}}');
  assert.equal(optModel.tmpls[1].afmt, '{{FrontSide}}<hr id=answer>{{Front}}');

  // Conditional card generation: blank Add Reverse -> 1 card [0]; filled Add Reverse -> 2 cards [0, 1]
  assert.deepEqual(Array.from(noteTypesV32.computeConditionalCardOrds(optModel, ['Apple', '蘋果', ''])), [0]);
  assert.deepEqual(Array.from(noteTypesV32.computeConditionalCardOrds(optModel, ['Apple', '蘋果', '   <br>  '])), [0]);
  assert.deepEqual(Array.from(noteTypesV32.computeConditionalCardOrds(optModel, ['Apple', '蘋果', 'y'])), [0, 1]);
  assert.deepEqual(Array.from(noteTypesV32.computeConditionalCardOrds(optModel, ['Apple', '蘋果', '<img src="ok.png">'])), [0, 1]);
  // Inverted conditional {{^Flag}} verification
  const invModel = noteTypesV32.normalizeModelConfig({
    id: 7778,
    name: 'Inverted Test',
    flds: [{ name: 'Q' }, { name: 'Skip' }],
    tmpls: [{ name: 'Card 1', qfmt: '{{^Skip}}{{Q}}{{/Skip}}', afmt: '{{FrontSide}}' }]
  });
  assert.deepEqual(Array.from(noteTypesV32.computeConditionalCardOrds(invModel, ['Hello', ''])), [0]);
  assert.deepEqual(Array.from(noteTypesV32.computeConditionalCardOrds(invModel, ['Hello', '1'])), []);

  // Verify buildNoteAndConditionalCards produces 1 card vs 2 cards
  const built1 = noteTypesV32.buildNoteAndConditionalCards({ model: optModel, deckId: 10, flds: ['Q1', 'A1', ''], nowMs: 1700001000000 });
  const built2 = noteTypesV32.buildNoteAndConditionalCards({ model: optModel, deckId: 10, flds: ['Q2', 'A2', '1'], nowMs: 1700002000000 });
  assert.equal(built1.cards.length, 1);
  assert.equal(built1.cards[0].ord, 0);
  assert.equal(built2.cards.length, 2);
  assert.deepEqual(Array.from(built2.cards.map((c) => c.ord)), [0, 1]);
});








