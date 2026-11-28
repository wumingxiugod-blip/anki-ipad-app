import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const katex = require('katex');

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
const toolsDialogs = loadBrowserModule('../assets/anki-tools-dialogs.js');
const undoManager = loadBrowserModule('../assets/anki-undo-manager.js');
const exportTools = loadBrowserModule('../assets/anki-export-tools.js');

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

test('FSRS-5 optimizer evaluates, improves Log-Loss, exports revlog CSV, and reschedules existing review cards', () => {
  assert.throws(() => fsrsOpt.parseWeightsString('1,2,3'), /19/);
  const parsed = fsrsOpt.parseWeightsString(fsrsOpt.DEFAULT_W.join(', '));
  assert.equal(parsed.length, 19);

  // Synthetic review history: 20 cards reviewed 3 times each
  const logs = [];
  const base = Date.now() - 60 * 86400000;
  for (let c = 1; c <= 20; c++) {
    logs.push({ cardId: c, deckId: 1, rating: 3, reviewedAt: base, lastIvl: 0, timeSpentMs: 2500 });
    logs.push({ cardId: c, deckId: 1, rating: c % 5 === 0 ? 1 : 3, reviewedAt: base + 3 * 86400000, lastIvl: 3, timeSpentMs: 3000 });
    logs.push({ cardId: c, deckId: 1, rating: c % 4 === 0 ? 1 : 4, reviewedAt: base + 12 * 86400000, lastIvl: 9, timeSpentMs: 2200 });
  }

  const res = fsrsOpt.optimizeFsrsWeights(logs, fsrsOpt.DEFAULT_W, 2);
  assert.equal(res.ok, true);
  assert.equal(res.weights.length, 19);
  assert.ok(res.before.sampleCount === 40);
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

test('FSRS-5 core formulas in complete-suite match expected golden ranges and monotonicity', () => {
  const w = completeSuite.DEFAULT_W;
  assert.equal(w.length, 19);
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
