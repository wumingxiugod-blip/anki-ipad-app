(function () {
  'use strict';

  var META_KEY = 'anki_ipad_persistence_meta_v1';
  var DEFAULT_REMINDER_DAYS = 7;

  // =========================================================================
  // PURE LOGIC HELPERS (Testable in Node.js)
  // =========================================================================
  function isBackupOverdue(meta, currentCardCount, nowMs) {
    if (!currentCardCount || currentCardCount <= 0) return false;
    var m = meta || {};
    var days = Math.max(1, Number(m.reminderDays) || DEFAULT_REMINDER_DAYS);
    var now = nowMs || Date.now();
    if (m.snoozedUntil && now < Number(m.snoozedUntil)) return false;
    if (!m.lastBackupAt) {
      // Prompt once user has meaningful cards or > 24h after first seen
      var firstSeen = Number(m.firstDataSeenAt) || now;
      return currentCardCount >= 5 || (now - firstSeen) >= 86400000;
    }
    return (now - Number(m.lastBackupAt)) >= days * 86400000;
  }

  function detectPossibleDataLoss(meta, currentDeckCount, currentCardCount) {
    var m = meta || {};
    var prevCards = Number(m.knownCardCount) || 0;
    var prevDecks = Number(m.knownDeckCount) || 0;
    return (prevCards > 0 || prevDecks > 0) && currentDeckCount === 0 && currentCardCount === 0 && !m.lossDismissedAt;
  }

  function hasDangerousKeys(obj) {
    if (!obj || typeof obj !== 'object') return false;
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') return true;
    }
    return false;
  }

  function validateBackupSnapshot(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('備份檔格式無效：必須為 JSON 物件。');
    }
    if (hasDangerousKeys(raw)) {
      throw new Error('備份檔包含不安全的屬性鍵名，已拒絕載入。');
    }
    var requiredArrays = ['decks', 'models', 'notes', 'cards'];
    for (var i = 0; i < requiredArrays.length; i++) {
      var field = requiredArrays[i];
      if (!Array.isArray(raw[field])) {
        throw new Error('備份檔缺少必要欄位：' + field);
      }
    }
    var reviewLogs = Array.isArray(raw.reviewLogs) ? raw.reviewLogs : [];
    var fsrsState = raw.fsrsState && typeof raw.fsrsState === 'object' && !Array.isArray(raw.fsrsState) && !hasDangerousKeys(raw.fsrsState)
      ? raw.fsrsState
      : {};
    var fsrsWeights = raw.fsrsWeights && typeof raw.fsrsWeights === 'object' && !Array.isArray(raw.fsrsWeights) && !hasDangerousKeys(raw.fsrsWeights)
      ? raw.fsrsWeights
      : null;

    var media = Array.isArray(raw.media) ? raw.media : null;
    var deckOptions = raw.deckOptions && typeof raw.deckOptions === 'object' && !Array.isArray(raw.deckOptions) && !hasDangerousKeys(raw.deckOptions) ? raw.deckOptions : null;
    var preferences = raw.preferences && typeof raw.preferences === 'object' && !Array.isArray(raw.preferences) && !hasDangerousKeys(raw.preferences) ? raw.preferences : null;
    var savedSearches = Array.isArray(raw.savedSearches) ? raw.savedSearches : null;
    var addons = raw.addons && typeof raw.addons === 'object' && !Array.isArray(raw.addons) && !hasDangerousKeys(raw.addons) ? raw.addons : null;

    return {
      version: Number(raw.version) || 1,
      profileId: String(raw.profileId || 'default'),
      updatedAt: Number(raw.updatedAt) || Date.now(),
      decks: raw.decks,
      models: raw.models,
      notes: raw.notes,
      cards: raw.cards,
      reviewLogs: reviewLogs,
      fsrsState: fsrsState,
      fsrsWeights: fsrsWeights,
      deckOptions: deckOptions,
      preferences: preferences,
      savedSearches: savedSearches,
      addons: addons,
      media: media
    };
  }

  // Pure daily / weekly / monthly retention rotation for automatic backups
  function pruneAutoBackups(list, policy, nowMs) {
    var items = Array.isArray(list) ? list.slice() : [];
    items.sort(function (a, b) { return Number(b.createdAt || 0) - Number(a.createdAt || 0); });
    var p = policy || {};
    var dailyMax = Math.max(1, Number(p.dailyBackups != null ? p.dailyBackups : 12));
    var weeklyMax = Math.max(0, Number(p.weeklyBackups != null ? p.weeklyBackups : 10));
    var monthlyMax = Math.max(0, Number(p.monthlyBackups != null ? p.monthlyBackups : 9));
    var now = Number(nowMs) || Date.now();
    var dayMs = 86400000;

    var kept = [];
    var keptIds = new Set();
    var seenDays = new Set();
    var seenWeeks = new Set();
    var seenMonths = new Set();

    function keep(item) {
      if (!keptIds.has(item.id)) {
        keptIds.add(item.id);
        kept.push(item);
      }
    }

    // Always keep the most recent backup unconditionally
    if (items.length > 0) keep(items[0]);

    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var ts = Number(it.createdAt || 0);
      var ageDays = Math.max(0, (now - ts) / dayMs);
      var dt = new Date(ts);
      var dKey = dt.getUTCFullYear() + '-' + (dt.getUTCMonth() + 1) + '-' + dt.getUTCDate();
      var wKey = dt.getUTCFullYear() + '-W' + Math.floor((Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()) / dayMs) / 7);
      var mKey = dt.getUTCFullYear() + '-' + (dt.getUTCMonth() + 1);

      if (ageDays <= dailyMax && seenDays.size < dailyMax && !seenDays.has(dKey)) {
        seenDays.add(dKey);
        keep(it);
      } else if (weeklyMax > 0 && seenWeeks.size < weeklyMax && !seenWeeks.has(wKey)) {
        seenWeeks.add(wKey);
        keep(it);
      } else if (monthlyMax > 0 && seenMonths.size < monthlyMax && !seenMonths.has(mKey)) {
        seenMonths.add(mKey);
        keep(it);
      }
    }

    var removed = items.filter(function (it) { return !keptIds.has(it.id); });
    return { kept: kept, removed: removed };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      isBackupOverdue: isBackupOverdue,
      detectPossibleDataLoss: detectPossibleDataLoss,
      validateBackupSnapshot: validateBackupSnapshot,
      pruneAutoBackups: pruneAutoBackups
    };
    return;
  }

  // =========================================================================
  // BROWSER STATE, STORAGE PERSISTENCE & PWA INSTALL
  // =========================================================================
  var deferredInstallPrompt = null;
  var storagePersisted = null;
  var storageEstimate = null;

  function loadMeta() {
    try { return JSON.parse(localStorage.getItem(META_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveMeta(m) {
    try { localStorage.setItem(META_KEY, JSON.stringify(m)); } catch (e) {}
  }

  function isStandaloneMode() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }
  function isIOSDevice() {
    var ua = (navigator.userAgent || '').toLowerCase();
    return /iphone|ipad|ipod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredInstallPrompt = e;
    refreshInstallButtonVisibility();
  });
  window.addEventListener('appinstalled', function () {
    deferredInstallPrompt = null;
    refreshInstallButtonVisibility();
  });

  async function requestPersistentStorage() {
    try {
      if (navigator.storage && typeof navigator.storage.persisted === 'function') {
        storagePersisted = await navigator.storage.persisted();
        if (!storagePersisted && typeof navigator.storage.persist === 'function') {
          storagePersisted = await navigator.storage.persist();
        }
      }
      if (navigator.storage && typeof navigator.storage.estimate === 'function') {
        storageEstimate = await navigator.storage.estimate();
      }
    } catch (e) {}
    return { persisted: storagePersisted, estimate: storageEstimate };
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function theme() {
    var isDark = document.documentElement.classList.contains('dark');
    return {
      isDark: isDark,
      bgWin: isDark ? '#2c2c2c' : '#f0f0f0',
      bgTitle: isDark ? '#242424' : '#e6e6e6',
      bgPanel: isDark ? '#323232' : '#ffffff',
      bgInput: isDark ? '#1e1e1e' : '#ffffff',
      bgBtn: isDark ? '#3c3c3c' : '#e8e8e8',
      border: isDark ? '#454545' : '#cccccc',
      text: isDark ? '#ececec' : '#1a1a1a',
      muted: isDark ? '#a8a8a8' : '#606060',
      accent: '#2f65d6'
    };
  }
  function toast(msg) {
    var el = document.getElementById('anki-pf-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'anki-pf-toast';
      el.style.cssText = 'position:fixed;bottom:76px;left:50%;transform:translateX(-50%);background:#1f2328;color:#fff;font-size:12px;padding:7px 14px;border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,0.35);z-index:10050;transition:opacity 0.15s;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC",sans-serif;';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.style.opacity = '0'; }, 2600);
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () {
        var res = String(fr.result || '');
        var idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      fr.onerror = function () { reject(fr.error); };
      fr.readAsDataURL(blob);
    });
  }

  function base64ToBlob(b64, mimeType) {
    var bin = atob(String(b64 || ''));
    var len = bin.length;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
  }

  async function applyRestoredSettings(snap) {
    var store = window.__ANKI_STORE__;
    if (snap.fsrsState) {
      if (store) store.setFsrsState(snap.fsrsState);
      else try { localStorage.setItem('anki_ipad_fsrs_state_v1', JSON.stringify(snap.fsrsState)); } catch (e) {}
    }
    if (snap.fsrsWeights) {
      if (store) store.setFsrsWeights(snap.fsrsWeights);
      else try { localStorage.setItem('anki_ipad_fsrs_weights_v1', JSON.stringify(snap.fsrsWeights)); } catch (e) {}
    }
    if (snap.deckOptions && store) store.setDeckOptionsMap(snap.deckOptions);
    if (Array.isArray(snap.savedSearches) && store) store.setSavedSearches(snap.savedSearches);
    if (snap.preferences && typeof snap.preferences === 'object') {
      try {
        if (window.__ANKI_PREFS_API__ && typeof window.__ANKI_PREFS_API__.save === 'function') {
          window.__ANKI_PREFS_API__.save(snap.preferences);
        } else {
          localStorage.setItem('anki_ipad_preferences_v1', JSON.stringify(snap.preferences));
          window.__ANKI_PREFS__ = Object.assign({}, window.__ANKI_PREFS__ || {}, snap.preferences);
        }
      } catch (e) {}
    }
    if (snap.addons && typeof snap.addons === 'object') {
      try { localStorage.setItem('anki_ipad_addons_v1', JSON.stringify(snap.addons)); } catch (e) {}
    }
  }

  async function exportFullJsonBackup(options) {
    var includeMedia = !options || options.includeMedia !== false;
    var snap = await buildCurrentSnapshotObject(includeMedia);

    var blob = new Blob([JSON.stringify(snap)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'anki_ipad_backup_' + snap.profileId + '_' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);

    var m = loadMeta();
    m.lastBackupAt = Date.now();
    m.knownDeckCount = snap.decks.length;
    m.knownCardCount = snap.cards.length;
    delete m.snoozedUntil;
    saveMeta(m);
    removeReminderBanner();
    return snap;
  }

  async function restoreFullJsonBackup(file) {
    var db = window.__ANKI_DB__;
    if (!db) throw new Error('資料庫尚未就緒');
    var text = await file.text();
    var parsed = JSON.parse(text);
    var snap = validateBackupSnapshot(parsed);

    window.__ANKI_UNDO_SUSPENDED__ = true;
    try {
      var tables = [db.decks, db.models, db.notes, db.cards, db.reviewLogs];
      var hasMediaPayload = Array.isArray(snap.media);
      if (hasMediaPayload && db.media) tables.push(db.media);

      await db.transaction('rw', tables, async function () {
        await db.decks.clear();
        await db.models.clear();
        await db.notes.clear();
        await db.cards.clear();
        await db.reviewLogs.clear();
        if (snap.decks.length) await db.decks.bulkPut(snap.decks);
        if (snap.models.length) await db.models.bulkPut(snap.models);
        if (snap.notes.length) await db.notes.bulkPut(snap.notes);
        if (snap.cards.length) await db.cards.bulkPut(snap.cards);
        if (snap.reviewLogs.length) await db.reviewLogs.bulkPut(snap.reviewLogs);
        if (hasMediaPayload && db.media) {
          await db.media.clear();
          var mediaItems = [];
          for (var i = 0; i < snap.media.length; i++) {
            var mi = snap.media[i];
            if (!mi || !mi.name || !mi.base64) continue;
            mediaItems.push({
              name: mi.name,
              mimeType: mi.mimeType || 'application/octet-stream',
              blob: base64ToBlob(mi.base64, mi.mimeType),
              updatedAt: Number(mi.updatedAt || Date.now())
            });
          }
          if (mediaItems.length) await db.media.bulkPut(mediaItems);
        }
      });
      await applyRestoredSettings(snap);
    } finally {
      window.__ANKI_UNDO_SUSPENDED__ = false;
    }

    var m = loadMeta();
    m.knownDeckCount = snap.decks.length;
    m.knownCardCount = snap.cards.length;
    m.lastBackupAt = Date.now();
    delete m.lossDismissedAt;
    saveMeta(m);
    return snap;
  }

  // =========================================================================
  // INDEXEDDB ROTATING AUTO-BACKUP ENGINE (Honors Preferences Backup Policy)
  // =========================================================================
  var AUTOBACKUP_DB_NAME = 'AnkiAutoBackupsDB';
  var AUTOBACKUP_STORE = 'snapshots';
  var autoBackupTimer = null;

  function openAutoBackupDb() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB 不可用')); return; }
      var req = indexedDB.open(AUTOBACKUP_DB_NAME, 1);
      req.onupgradeneeded = function (ev) {
        var idb = ev.target.result;
        if (!idb.objectStoreNames.contains(AUTOBACKUP_STORE)) {
          idb.createObjectStore(AUTOBACKUP_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('無法開啟自動備份資料庫')); };
    });
  }

  async function buildCurrentSnapshotObject(includeMedia) {
    var db = window.__ANKI_DB__;
    if (!db) throw new Error('資料庫尚未就緒');
    var prof = window.__ANKI_PROFILE__ || { id: 'default', name: '使用者 1' };
    var store = window.__ANKI_STORE__;
    var fsrsState = store ? store.getFsrsState() : {};
    var fsrsWeights = store ? store.getFsrsWeights() : null;
    var deckOptions = store ? store.getDeckOptionsMap() : {};
    var savedSearches = store ? store.getSavedSearches() : [];
    var preferences = window.__ANKI_PREFS__ || {};
    var addons = {};
    try { addons = JSON.parse(localStorage.getItem('anki_ipad_addons_v1') || '{}') || {}; } catch (e) {}

    var mediaArr = undefined;
    if (includeMedia && db.media) {
      var rawMedia = await db.media.toArray();
      mediaArr = [];
      for (var i = 0; i < rawMedia.length; i++) {
        var rm = rawMedia[i];
        if (!rm || !rm.name || !rm.blob) continue;
        try {
          mediaArr.push({
            name: rm.name,
            mimeType: rm.mimeType || rm.blob.type || 'application/octet-stream',
            size: rm.blob.size,
            updatedAt: rm.updatedAt || Date.now(),
            base64: await blobToBase64(rm.blob)
          });
        } catch (e) {}
      }
    }

    var out = {
      version: 3,
      app: 'anki-ipad-web-pwa',
      profileId: prof.id,
      profileName: prof.name,
      updatedAt: Date.now(),
      decks: await db.decks.toArray(),
      models: await db.models.toArray(),
      notes: await db.notes.toArray(),
      cards: await db.cards.toArray(),
      reviewLogs: await db.reviewLogs.toArray(),
      fsrsState: fsrsState,
      fsrsWeights: fsrsWeights,
      deckOptions: deckOptions,
      preferences: preferences,
      savedSearches: savedSearches,
      addons: addons
    };
    if (mediaArr !== undefined) out.media = mediaArr;
    return out;
  }

  async function listAutoBackups() {
    try {
      var idb = await openAutoBackupDb();
      return await new Promise(function (resolve, reject) {
        var tx = idb.transaction(AUTOBACKUP_STORE, 'readonly');
        var req = tx.objectStore(AUTOBACKUP_STORE).getAll();
        req.onsuccess = function () {
          var arr = Array.isArray(req.result) ? req.result : [];
          arr.sort(function (a, b) { return Number(b.createdAt || 0) - Number(a.createdAt || 0); });
          resolve(arr);
        };
        req.onerror = function () { reject(req.error); };
      });
    } catch (e) {
      return [];
    }
  }

  function estimateSnapshotSize(snap) {
    if (window.__ANKI_PHASE1__ && typeof window.__ANKI_PHASE1__.computeSnapshotSizeBytes === 'function') {
      return window.__ANKI_PHASE1__.computeSnapshotSizeBytes(snap);
    }
    try { return JSON.stringify(snap).length; } catch (e) { return 0; }
  }

  function formatBytesLocal(bytes) {
    if (window.__ANKI_PHASE1__ && typeof window.__ANKI_PHASE1__.formatByteSize === 'function') {
      return window.__ANKI_PHASE1__.formatByteSize(bytes);
    }
    var n = Number(bytes || 0);
    if (!isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return Math.round(n) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function isQuotaError(err) {
    if (!err) return false;
    var nm = String(err.name || '');
    var msg = String(err.message || err || '');
    return nm === 'QuotaExceededError' || /quota|storage.*full|disk.*full/i.test(nm + ' ' + msg);
  }

  async function createAutoBackup(reason, options) {
    var db = window.__ANKI_DB__;
    if (!db) return null;
    var opts = options || {};
    var includeMedia = Boolean(opts.includeMedia);
    var snap;
    try {
      snap = await buildCurrentSnapshotObject(includeMedia);
    } catch (buildErr) {
      if (isQuotaError(buildErr)) return { quotaExceeded: true, error: buildErr };
      throw buildErr;
    }
    if (snap.decks.length === 0 && snap.cards.length === 0) return null;

    var sizeBytes = estimateSnapshotSize(snap);
    if (includeMedia && navigator.storage && typeof navigator.storage.estimate === 'function') {
      try {
        var est = await navigator.storage.estimate();
        var avail = Number(est.quota || 0) - Number(est.usage || 0);
        if (avail > 0 && sizeBytes * 1.25 > avail) {
          return { quotaExceeded: true, sizeBytes: sizeBytes, availableBytes: avail };
        }
      } catch (e) {}
    }

    var now = Date.now();
    var entry = {
      id: 'ab_' + now + '_' + Math.floor(Math.random() * 1000),
      createdAt: now,
      reason: String(reason || '定時自動備份'),
      profileId: snap.profileId,
      decksCount: snap.decks.length,
      notesCount: snap.notes.length,
      cardsCount: snap.cards.length,
      includeMedia: includeMedia,
      mediaCount: Array.isArray(snap.media) ? snap.media.length : 0,
      sizeBytes: sizeBytes,
      snapshot: snap
    };

    var idb = await openAutoBackupDb();
    try {
      await new Promise(function (resolve, reject) {
        var tx = idb.transaction(AUTOBACKUP_STORE, 'readwrite');
        tx.objectStore(AUTOBACKUP_STORE).put(entry);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error || new Error('QuotaExceededError')); };
      });
    } catch (putErr) {
      if (isQuotaError(putErr)) {
        return { quotaExceeded: true, sizeBytes: sizeBytes, error: putErr };
      }
      throw putErr;
    }

    // Apply retention rotation policy from Preferences
    var all = await listAutoBackups();
    var prefs = window.__ANKI_PREFS__ || {};
    var pruned = pruneAutoBackups(all, {
      dailyBackups: prefs.dailyBackups,
      weeklyBackups: prefs.weeklyBackups,
      monthlyBackups: prefs.monthlyBackups
    }, now);

    if (pruned.removed.length > 0) {
      await new Promise(function (resolve, reject) {
        var tx = idb.transaction(AUTOBACKUP_STORE, 'readwrite');
        var store = tx.objectStore(AUTOBACKUP_STORE);
        pruned.removed.forEach(function (r) { store.delete(r.id); });
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    }
    return entry;
  }

  async function restoreAutoBackupById(id) {
    var db = window.__ANKI_DB__;
    if (!db) throw new Error('資料庫尚未就緒');
    var idb = await openAutoBackupDb();
    var record = await new Promise(function (resolve, reject) {
      var tx = idb.transaction(AUTOBACKUP_STORE, 'readonly');
      var req = tx.objectStore(AUTOBACKUP_STORE).get(id);
      req.onsuccess = function () { resolve(req.result || null); };
      req.onerror = function () { reject(req.error); };
    });
    if (!record || !record.snapshot) throw new Error('找不到指定的自動備份快照');
    var snap = validateBackupSnapshot(record.snapshot);

    // Save a safety backup of current state before overwriting (metadata-only to stay fast)
    try { await createAutoBackup('還原自動備份前之安全快照', { includeMedia: false }); } catch (e) {}

    window.__ANKI_UNDO_SUSPENDED__ = true;
    try {
      var hasMediaPayload = Array.isArray(snap.media);
      var tables = [db.decks, db.models, db.notes, db.cards, db.reviewLogs];
      if (hasMediaPayload && db.media) tables.push(db.media);

      await db.transaction('rw', tables, async function () {
        await db.decks.clear();
        await db.models.clear();
        await db.notes.clear();
        await db.cards.clear();
        await db.reviewLogs.clear();
        if (snap.decks.length) await db.decks.bulkPut(snap.decks);
        if (snap.models.length) await db.models.bulkPut(snap.models);
        if (snap.notes.length) await db.notes.bulkPut(snap.notes);
        if (snap.cards.length) await db.cards.bulkPut(snap.cards);
        if (snap.reviewLogs.length) await db.reviewLogs.bulkPut(snap.reviewLogs);
        if (hasMediaPayload && db.media) {
          await db.media.clear();
          var mediaItems = [];
          for (var i = 0; i < snap.media.length; i++) {
            var mi = snap.media[i];
            if (!mi || !mi.name || !mi.base64) continue;
            mediaItems.push({
              name: mi.name,
              mimeType: mi.mimeType || 'application/octet-stream',
              blob: base64ToBlob(mi.base64, mi.mimeType),
              updatedAt: Number(mi.updatedAt || Date.now())
            });
          }
          if (mediaItems.length) await db.media.bulkPut(mediaItems);
        }
      });
      await applyRestoredSettings(snap);
    } finally {
      window.__ANKI_UNDO_SUSPENDED__ = false;
    }
    return snap;
  }

  function startAutoBackupScheduler() {
    if (autoBackupTimer) { clearInterval(autoBackupTimer); autoBackupTimer = null; }
    var prefs = window.__ANKI_PREFS__ || {};
    var mins = Math.max(5, Math.min(1440, Number(prefs.autoBackupInterval) || 30));
    autoBackupTimer = setInterval(function () {
      createAutoBackup('排程自動備份 (每 ' + mins + ' 分鐘)').catch(function () {});
    }, mins * 60 * 1000);
  }

  // =========================================================================
  // BUILT-IN STARTER SAMPLE DECK (English + LaTeX Math + Cloze)
  // =========================================================================
  async function loadStarterSampleDeck() {
    var db = window.__ANKI_DB__;
    if (!db) { toast('資料庫尚未初始化'); return; }
    var existingDecks = await db.decks.toArray();
    var sampleName = '快速體驗示範牌組 (數學 / 單字 / 克漏字)';
    if (existingDecks.some(function (d) { return d.name === sampleName; })) {
      toast('示範牌組已存在於牌組清單中');
      return;
    }

    var now = Date.now();
    var nowSec = Math.floor(now / 1000);
    var deckId = now;
    var models = await db.models.toArray();
    var basicModel = models.find(function (m) { return /基本|basic/i.test(m.name || '') && !/克漏|cloze/i.test(m.name || ''); }) || models[0];
    var clozeModel = models.find(function (m) { return /克漏|cloze/i.test(m.name || ''); });

    var basicMid = basicModel ? basicModel.id : (now + 10);
    var clozeMid = clozeModel ? clozeModel.id : (now + 11);

    var modelsToPut = [];
    if (!basicModel) {
      modelsToPut.push({
        id: basicMid,
        name: '基本問答 (Basic)',
        type: 0,
        flds: [{ name: '正面', ord: 0 }, { name: '背面', ord: 1 }],
        tmpls: [{ name: '卡片 1', ord: 0, qfmt: '{{正面}}', afmt: '{{FrontSide}}<hr id=answer>{{背面}}' }],
        css: '.card { font-family: -apple-system, sans-serif; font-size: 20px; text-align: center; line-height: 1.6; }'
      });
    }
    if (!clozeModel) {
      modelsToPut.push({
        id: clozeMid,
        name: '克漏字填空 (Cloze)',
        type: 1,
        flds: [{ name: '文字', ord: 0 }, { name: '補充說明', ord: 1 }],
        tmpls: [{ name: '克漏字', ord: 0, qfmt: '{{cloze:文字}}', afmt: '{{cloze:文字}}<br><div style="margin-top:12px;font-size:15px;opacity:0.85;">{{補充說明}}</div>' }],
        css: '.card { font-family: -apple-system, sans-serif; font-size: 20px; text-align: center; line-height: 1.6; } .cloze { font-weight: 700; color: #2563eb; }'
      });
    }

    var sampleItems = [
      {
        mid: basicMid,
        flds: [
          '<div><strong>歐拉恆等式 (Euler\'s Identity)</strong></div><div style="margin-top:10px;">請寫出連結 \\(e, i, \\pi, 1, 0\\) 的恆等式：</div>',
          '<div>$$e^{i\\pi} + 1 = 0$$</div><div style="margin-top:8px;font-size:14px;opacity:0.85;">由歐拉公式 \\(e^{i\\theta} = \\cos\\theta + i\\sin\\theta\\) 代入 \\(\\theta = \\pi\\) 得證。</div>'
        ],
        tags: ['示範', '數學', 'LaTeX']
      },
      {
        mid: basicMid,
        flds: [
          '<div><strong>高斯積分 (Gaussian Integral)</strong></div><div style="margin-top:10px;">計算定積分：$$\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx$$</div>',
          '<div>$$\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}$$</div><div style="margin-top:8px;font-size:14px;opacity:0.85;">常態分佈機率密度函數歸一化的核心積分。</div>'
        ],
        tags: ['示範', '微積分', 'LaTeX']
      },
      {
        mid: basicMid,
        flds: [
          '<div><strong>Spaced Repetition</strong><div style="font-size:14px;opacity:0.75;margin-top:4px;">/speɪst ˌrep.ɪˈtɪʃ.ən/</div></div>',
          '<div><strong>間隔重複</strong><div style="font-size:14px;opacity:0.85;margin-top:6px;">依據遺忘曲線在記憶即將衰退前安排複習；本 App 內建 FSRS-6 演算法自動計算最佳複習間隔。</div></div>'
        ],
        tags: ['示範', '英文']
      },
      {
        mid: clozeMid,
        flds: [
          'FSRS-6 排程演算法以穩定度 \\(S\\) 與難度 \\(D\\) 預測記憶保留率 {{c1::Retrievability (R)}}，並可透過 {{c2::個人化參數優化器}} 依複習紀錄調整 21 項權重。',
          '可在牌組選項中開啟「⚡ 優化 FSRS 參數」調整保留率與權重。'
        ],
        tags: ['示範', 'FSRS', '克漏字']
      }
    ];

    var notesToPut = [];
    var cardsToPut = [];
    sampleItems.forEach(function (item, idx) {
      var nid = now + 100 + idx * 10;
      notesToPut.push({
        id: nid,
        mid: item.mid,
        flds: item.flds,
        tags: item.tags,
        mod: nowSec,
        guid: 'sample_' + nid
      });
      if (item.mid === clozeMid) {
        cardsToPut.push({ id: nid + 1, nid: nid, did: deckId, ord: 0, type: 0, queue: 0, due: idx * 2 + 1, ivl: 0, factor: 2500, reps: 0, lapses: 0, left: 0, mod: nowSec, flags: 0 });
        cardsToPut.push({ id: nid + 2, nid: nid, did: deckId, ord: 1, type: 0, queue: 0, due: idx * 2 + 2, ivl: 0, factor: 2500, reps: 0, lapses: 0, left: 0, mod: nowSec, flags: 0 });
      } else {
        cardsToPut.push({ id: nid + 1, nid: nid, did: deckId, ord: 0, type: 0, queue: 0, due: idx * 2 + 1, ivl: 0, factor: 2500, reps: 0, lapses: 0, left: 0, mod: nowSec, flags: 0 });
      }
    });

    await db.transaction('rw', [db.decks, db.models, db.notes, db.cards], async function () {
      if (modelsToPut.length) await db.models.bulkPut(modelsToPut);
      await db.decks.put({
        id: deckId,
        name: sampleName,
        description: '內建快速體驗示範牌組，包含離線 KaTeX 數學公式、英文單字與克漏字範例。',
        createdAt: nowSec
      });
      await db.notes.bulkPut(notesToPut);
      await db.cards.bulkPut(cardsToPut);
    });

    toast('已載入示範牌組（含 5 張體驗卡片），即將更新畫面...');
    setTimeout(function () { window.location.reload(); }, 450);
  }

  // =========================================================================
  // UI: PWA INSTALL GUIDE MODAL (iOS Safari / Desktop)
  // =========================================================================
  function openInstallGuideModal() {
    var old = document.getElementById('anki-pwa-install-dlg');
    if (old) old.remove();
    var c = theme();
    var ov = document.createElement('div');
    ov.id = 'anki-pwa-install-dlg';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10040;background:rgba(0,0,0,0.62);display:flex;align-items:center;justify-content:center;padding:14px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif;';
    ov.onclick = function (e) { if (e.target === ov) ov.remove(); };

    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:460px;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:10px;box-shadow:0 18px 48px rgba(0,0,0,0.45);overflow:hidden;';
    win.innerHTML =
      '<div style="padding:11px 16px;background:' + c.bgTitle + ';border-bottom:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;">' +
        '<span style="font-size:14px;font-weight:600;">安裝 Anki iPad Web (PWA 離線版)</span>' +
        '<button type="button" id="pwa-x" style="border:none;background:transparent;color:' + c.muted + ';font-size:15px;cursor:pointer;">✕</button>' +
      '</div>' +
      '<div style="padding:16px;font-size:13px;line-height:1.65;">' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:8px;padding:12px 14px;margin-bottom:12px;">' +
          '<div style="font-weight:600;margin-bottom:6px;">iPad / iPhone Safari 安裝步驟</div>' +
          '<ol style="margin:0 0 0 18px;padding:0;">' +
            '<li>使用 <strong>Safari</strong> 開啟本網站（須為 HTTPS 網址）。</li>' +
            '<li>點擊工具列的 <strong>分享按鈕（方框加向上箭頭）</strong>。</li>' +
            '<li>捲動並點選 <strong>「加入主畫面」</strong>，確認後即可全螢幕離線啟動。</li>' +
          '</ol>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:8px;padding:12px 14px;font-size:12px;color:' + c.muted + ';">' +
          '提示：本 App 已內建 PNG 主畫面圖示（180/192/512px）與完整 Service Worker 離線預快取（' + esc((window.__ANKI_BUILD_META__ && window.__ANKI_BUILD_META__.swCacheName) || 'anki-ipad-v22') + '），安裝後開啟飛航模式仍可複習卡片與使用 FSRS-6 排程。' +
        '</div>' +
      '</div>' +
      '<div style="padding:10px 16px;background:' + c.bgTitle + ';border-top:1px solid ' + c.border + ';display:flex;justify-content:flex-end;gap:8px;">' +
        '<button type="button" id="pwa-close" style="padding:6px 16px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">知道了</button>' +
      '</div>';

    ov.appendChild(win);
    document.body.appendChild(ov);
    win.querySelector('#pwa-x').onclick = function () { ov.remove(); };
    win.querySelector('#pwa-close').onclick = function () { ov.remove(); };
  }

  async function triggerPwaInstall() {
    if (deferredInstallPrompt) {
      await deferredInstallPrompt.prompt();
      var choice = await deferredInstallPrompt.userChoice;
      if (choice && choice.outcome === 'accepted') {
        deferredInstallPrompt = null;
        refreshInstallButtonVisibility();
        toast('已開始安裝 Anki iPad Web App！');
      }
      return;
    }
    openInstallGuideModal();
  }

  // =========================================================================
  // UI: STORAGE PERSISTENCE & BACKUP GUARD MODAL
  // =========================================================================
  async function openPersistenceModal(isRecoveryAlert) {
    var old = document.getElementById('anki-persistence-dlg');
    if (old) old.remove();
    var c = theme();
    var info = await requestPersistentStorage();
    var db = window.__ANKI_DB__;
    var deckCount = db ? await db.decks.count() : 0;
    var cardCount = db ? await db.cards.count() : 0;
    var mediaCount = db ? await db.media.count() : 0;
    var m = loadMeta();
    var lastBackupText = m.lastBackupAt ? new Date(m.lastBackupAt).toLocaleString('zh-TW') : '尚未備份';
    var usageMb = info.estimate && info.estimate.usage ? (info.estimate.usage / (1024 * 1024)).toFixed(2) : '0.00';
    var quotaMb = info.estimate && info.estimate.quota ? Math.round(info.estimate.quota / (1024 * 1024)) : '—';

    var ov = document.createElement('div');
    ov.id = 'anki-persistence-dlg';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10035;background:rgba(0,0,0,0.62);display:flex;align-items:center;justify-content:center;padding:14px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif;';
    ov.onclick = function (e) { if (e.target === ov) ov.remove(); };

    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:580px;max-height:88vh;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.45);display:flex;flex-direction:column;overflow:hidden;';

    var alertBanner = isRecoveryAlert
      ? '<div style="background:#7f1d1d;color:#fee2e2;border:1px solid #ef4444;border-radius:6px;padding:12px 14px;font-size:12px;line-height:1.6;">' +
          '<strong>⚠️ 偵測到本機牌組資料庫已被清空！</strong><br/>' +
          '先前紀錄顯示此瀏覽器曾存有 <strong>' + (m.knownDeckCount || 0) + '</strong> 個牌組、<strong>' + (m.knownCardCount || 0) + '</strong> 張卡片。iOS Safari 若長時間未開啟或手動清除網站資料可能回收 IndexedDB。<br/>' +
          '請使用下方「還原 JSON 備份」或「開啟 Google 雲端同步」取回學習進度。' +
        '</div>'
      : '';

    var buildMeta = window.__ANKI_BUILD_META__ || { appVersion: '22.0', swCacheName: 'anki-ipad-v22', buildTime: '' };
    var autoBackups = await listAutoBackups();
    var autoBackupRowsHtml = autoBackups.length === 0
      ? '<div style="font-size:12px;color:' + c.muted + ';padding:6px 0;">尚無自動備份紀錄（點擊下方按鈕立即建立，或於匯入／刪除／尋找取代／變更筆記類型等操作前自動建立）。</div>'
      : autoBackups.slice(0, 12).map(function (ab) {
          var sz = ab.sizeBytes || estimateSnapshotSize(ab.snapshot);
          var mediaTag = ab.includeMedia ? (' · 含 ' + (ab.mediaCount || 0) + ' 媒體') : ' · 不含媒體';
          return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid ' + c.border + ';font-size:12px;">' +
            '<div style="min-width:0;">' +
              '<div style="font-weight:500;">' + esc(new Date(ab.createdAt).toLocaleString('zh-TW')) + ' · ' + esc(ab.reason) + '</div>' +
              '<div style="font-size:11px;color:' + c.muted + ';">' + ab.decksCount + ' 牌組 · ' + ab.notesCount + ' 筆記 · ' + ab.cardsCount + ' 卡片 · ' + esc(formatBytesLocal(sz)) + esc(mediaTag) + '</div>' +
            '</div>' +
            '<button type="button" data-restore-ab="' + esc(ab.id) + '" data-ab-desc="' + esc(new Date(ab.createdAt).toLocaleString('zh-TW') + '（' + ab.decksCount + ' 牌組 / ' + ab.cardsCount + ' 卡片 / ' + formatBytesLocal(sz) + '）') + '" style="padding:4px 10px;font-size:11px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;white-space:nowrap;">還原</button>' +
          '</div>';
        }).join('');

    win.innerHTML =
      '<div style="padding:10px 14px;background:' + c.bgTitle + ';border-bottom:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;">' +
        '<span style="font-size:13px;font-weight:600;">🛡️ 資料持久化與備份防護 (v' + esc(buildMeta.appVersion) + ')</span>' +
        '<button type="button" id="pg-x" style="border:none;background:transparent;color:' + c.muted + ';font-size:15px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div style="padding:14px 16px;overflow-y:auto;flex:1;min-height:0;font-size:13px;display:flex;flex-direction:column;gap:12px;">' +
        alertBanner +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;">' +
          '<div style="font-weight:600;margin-bottom:8px;">本機儲存健康狀態</div>' +
          '<div style="display:grid;grid-template-columns:140px 1fr;row-gap:6px;font-size:12px;">' +
            '<span style="color:' + c.muted + ';">持久化保護狀態</span><span>' + (info.persisted ? '<strong style="color:#10b981;">已核准 (Persistent Storage)</strong>' : '<strong style="color:#f59e0b;">一般模式（建議加入主畫面並定期備份）</strong>') + '</span>' +
            '<span style="color:' + c.muted + ';">目前資料量</span><span>' + deckCount + ' 個牌組 · ' + cardCount + ' 張卡片 · ' + mediaCount + ' 個媒體檔</span>' +
            '<span style="color:' + c.muted + ';">空間用量 / 配額</span><span>' + esc(usageMb) + ' MB / ' + esc(quotaMb) + ' MB</span>' +
            '<span style="color:' + c.muted + ';">上次完整備份</span><span>' + esc(lastBackupText) + '</span>' +
            '<span style="color:' + c.muted + ';">離線快取版本</span><span>Service Worker <code>' + esc(buildMeta.swCacheName) + '</code>（原子版本鎖定 + IDB 雙層保護）</span>' +
          '</div>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;">' +
          '<div style="font-weight:600;margin-bottom:8px;">一鍵備份、匯出與還原</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px;">' +
            '<button type="button" id="pg-backup-now" style="padding:7px 14px;font-size:12px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">⬇️ 下載完整備份 (.json)</button>' +
            '<button type="button" id="pg-export-multi" style="padding:7px 12px;font-size:12px;border-radius:5px;border:1px solid ' + c.accent + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">📤 匯出 / 桌面無損交換</button>' +
            '<label style="padding:7px 14px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;display:inline-flex;align-items:center;">⬆️ 從 JSON 還原<input type="file" id="pg-restore-file" accept=".json,application/json" style="display:none;" /></label>' +
            '<button type="button" id="pg-gdrive" style="padding:7px 12px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">☁️ Google Drive 同步</button>' +
          '</div>' +
          '<label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;margin-bottom:8px;cursor:pointer;"><input type="checkbox" id="pg-include-media" checked style="accent-color:' + c.accent + ';" /><span>JSON 備份內嵌圖片與音訊媒體檔（含 FSRS 狀態、牌組選項與偏好設定）</span></label>' +
          '<div style="display:flex;align-items:center;gap:8px;font-size:12px;color:' + c.muted + ';">' +
            '<span>定期備份提醒週期：</span>' +
            '<select id="pg-interval" style="padding:4px 8px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';font-size:12px;">' +
              '<option value="3" ' + ((m.reminderDays || 7) === 3 ? 'selected' : '') + '>每 3 天</option>' +
              '<option value="7" ' + ((m.reminderDays || 7) === 7 ? 'selected' : '') + '>每 7 天（建議 iPad）</option>' +
              '<option value="14" ' + ((m.reminderDays || 7) === 14 ? 'selected' : '') + '>每 14 天</option>' +
              '<option value="30" ' + ((m.reminderDays || 7) === 30 ? 'selected' : '') + '>每 30 天</option>' +
            '</select>' +
          '</div>' +
          '<div id="pg-status" style="margin-top:8px;font-size:12px;color:' + c.muted + ';">提醒：FSRS 狀態與牌組選項已依設定檔隔離並同步鏡像至 IndexedDB；定期下載含媒體備份或 Google Drive 同步可確保萬無一失。</div>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap;">' +
            '<strong>🕒 本機輪替自動備份與還原點（目前 ' + autoBackups.length + ' 份）</strong>' +
            '<div style="display:flex;gap:6px;">' +
              '<button type="button" id="pg-create-ab" style="padding:4px 10px;font-size:11px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">+ 建立文字快照</button>' +
              '<button type="button" id="pg-create-ab-media" style="padding:4px 10px;font-size:11px;border-radius:4px;border:1px solid ' + c.accent + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">+ 建立含媒體快照</button>' +
            '</div>' +
          '</div>' +
          '<div style="max-height:170px;overflow-y:auto;">' + autoBackupRowsHtml + '</div>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">' +
          '<div style="font-size:12px;"><strong>初次使用？</strong> 一鍵匯入含 LaTeX 數學公式、化學式、英文單字與克漏字的體驗牌組。</div>' +
          '<button type="button" id="pg-sample" style="padding:6px 12px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">✨ 載入示範牌組</button>' +
        '</div>' +
      '</div>' +
      '<div style="padding:10px 16px;background:' + c.bgTitle + ';border-top:1px solid ' + c.border + ';display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
        '<span style="font-size:11px;color:' + c.muted + ';">非官方 Anki 相容 PWA (v' + esc(buildMeta.appVersion) + ') · 與 AnkiWeb 無隸屬關係</span>' +
        '<button type="button" id="pg-close" style="padding:6px 16px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">關閉</button>' +
      '</div>';

    ov.appendChild(win);
    document.body.appendChild(ov);

    var statusEl = win.querySelector('#pg-status');
    win.querySelector('#pg-x').onclick = function () {
      if (isRecoveryAlert) { var cur = loadMeta(); cur.lossDismissedAt = Date.now(); saveMeta(cur); }
      ov.remove();
    };
    win.querySelector('#pg-close').onclick = function () {
      if (isRecoveryAlert) { var cur = loadMeta(); cur.lossDismissedAt = Date.now(); saveMeta(cur); }
      ov.remove();
    };
    win.querySelector('#pg-interval').onchange = function (e) {
      var cur = loadMeta();
      cur.reminderDays = Number(e.target.value) || 7;
      saveMeta(cur);
      toast('已更新備份提醒週期為每 ' + cur.reminderDays + ' 天');
    };
    win.querySelector('#pg-backup-now').onclick = async function () {
      try {
        var incMedia = !!(win.querySelector('#pg-include-media') && win.querySelector('#pg-include-media').checked);
        var snap = await exportFullJsonBackup({ includeMedia: incMedia });
        statusEl.style.color = '#10b981';
        var mCount = Array.isArray(snap.media) ? snap.media.length : 0;
        statusEl.textContent = '✅ 備份成功！已下載 ' + snap.decks.length + ' 牌組、' + snap.cards.length + ' 卡片、' + mCount + ' 媒體檔、FSRS 狀態與牌組選項。';
      } catch (err) {
        statusEl.style.color = '#ef4444';
        statusEl.textContent = '❌ 備份失敗：' + (err.message || err);
      }
    };
    win.querySelector('#pg-export-multi').onclick = function () {
      ov.remove();
      if (window.__ANKI_OPEN_EXPORT_TOOLS__) window.__ANKI_OPEN_EXPORT_TOOLS__();
    };
    win.querySelector('#pg-create-ab').onclick = async function () {
      try {
        var ab = await createAutoBackup('手動建立本機快照', { includeMedia: false });
        if (!ab) { toast('目前尚無牌組資料可快照'); return; }
        if (ab.quotaExceeded) {
          statusEl.style.color = '#f59e0b';
          statusEl.textContent = '⚠️ 本機空間不足，無法建立快照，建議先按上方「下載完整備份 (.json)」。';
          return;
        }
        toast('✅ 已建立本機文字快照');
        openPersistenceModal(false);
      } catch (err) {
        statusEl.style.color = '#ef4444';
        statusEl.textContent = '❌ 建立快照失敗：' + (err.message || err);
      }
    };
    var createAbMediaBtn = win.querySelector('#pg-create-ab-media');
    if (createAbMediaBtn) {
      createAbMediaBtn.onclick = async function () {
        try {
          statusEl.style.color = c.muted;
          statusEl.textContent = '正在封裝含媒體本機快照...';
          var ab = await createAutoBackup('手動建立含媒體快照', { includeMedia: true });
          if (!ab) { toast('目前尚無牌組資料可快照'); return; }
          if (ab.quotaExceeded) {
            statusEl.style.color = '#f59e0b';
            statusEl.textContent = '⚠️ 本機空間不足，無法寫入含媒體快照，請改用「下載完整備份 (.json)」匯出。';
            return;
          }
          toast('✅ 已建立含媒體本機快照');
          openPersistenceModal(false);
        } catch (err) {
          statusEl.style.color = '#ef4444';
          statusEl.textContent = '❌ 建立含媒體快照失敗：' + (err.message || err);
        }
      };
    }
    win.querySelectorAll('[data-restore-ab]').forEach(function (btn) {
      btn.onclick = async function () {
        var id = btn.getAttribute('data-restore-ab');
        var desc = btn.getAttribute('data-ab-desc') || id;
        var ok = window.confirm('還原預覽確認：\n\n目前資料：' + deckCount + ' 個牌組 / ' + cardCount + ' 張卡片\n將替換為：' + desc + '\n\n系統在覆蓋前會先自動保存一份目前狀態的快照。確定要還原嗎？');
        if (!ok) return;
        try {
          var snap = await restoreAutoBackupById(id);
          statusEl.style.color = '#10b981';
          statusEl.textContent = '✅ 已還原自動備份（' + snap.decks.length + ' 牌組 / ' + snap.cards.length + ' 卡片），即將重新載入...';
          setTimeout(function () { window.location.reload(); }, 900);
        } catch (err) {
          statusEl.style.color = '#ef4444';
          statusEl.textContent = '❌ 還原失敗：' + (err.message || err);
        }
      };
    });
    win.querySelector('#pg-restore-file').onchange = async function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        var snap = await restoreFullJsonBackup(f);
        statusEl.style.color = '#10b981';
        statusEl.textContent = '✅ 還原完成！已恢復 ' + snap.decks.length + ' 個牌組、' + snap.cards.length + ' 張卡片。即將重新載入...';
        setTimeout(function () { window.location.reload(); }, 900);
      } catch (err) {
        statusEl.style.color = '#ef4444';
        statusEl.textContent = '❌ 還原失敗：' + (err.message || err);
      }
    };
    win.querySelector('#pg-gdrive').onclick = function () {
      ov.remove();
      if (window.__ANKI_OPEN_GDRIVE_SYNC__) window.__ANKI_OPEN_GDRIVE_SYNC__();
    };
    win.querySelector('#pg-sample').onclick = function () {
      ov.remove();
      loadStarterSampleDeck();
    };
  }

  // =========================================================================
  // NON-INTRUSIVE BACKUP REMINDER BANNER & OFFLINE INDICATOR
  // =========================================================================
  function isInActiveReview() {
    return !!(document.querySelector('.anki-native-review-main') || document.querySelector('[data-anki-browser="true"]'));
  }

  function syncReminderBannerVisibility() {
    var b = document.getElementById('anki-backup-reminder-banner');
    if (!b) return;
    b.style.display = isInActiveReview() ? 'none' : 'flex';
  }

  function removeReminderBanner() {
    var b = document.getElementById('anki-backup-reminder-banner');
    if (b) b.remove();
  }

  function showBackupReminderBanner(cardCount) {
    if (document.getElementById('anki-backup-reminder-banner')) {
      syncReminderBannerVisibility();
      return;
    }
    var c = theme();
    var bar = document.createElement('div');
    bar.id = 'anki-backup-reminder-banner';
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;bottom:14px;right:14px;z-index:9980;max-width:380px;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.accent + ';border-radius:8px;padding:10px 12px;box-shadow:0 10px 28px rgba(0,0,0,0.35);font-size:12px;display:' + (isInActiveReview() ? 'none' : 'flex') + ';flex-direction:column;gap:8px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC",sans-serif;';
    bar.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
        '<strong>🛡️ 定期備份提醒</strong>' +
        '<button type="button" id="br-snooze" style="border:none;background:transparent;color:' + c.muted + ';cursor:pointer;font-size:13px;" aria-label="稍後提醒">✕</button>' +
      '</div>' +
      '<div style="color:' + c.muted + ';line-height:1.5;">本機目前存有 <strong>' + cardCount + '</strong> 張卡片。為避免瀏覽器自動清除網站資料，建議立即備份。</div>' +
      '<div style="display:flex;gap:6px;justify-content:flex-end;">' +
        '<button type="button" id="br-later" style="padding:4px 10px;font-size:11px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">明天再提醒</button>' +
        '<button type="button" id="br-now" style="padding:4px 12px;font-size:11px;font-weight:600;border-radius:4px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">立即下載備份</button>' +
      '</div>';
    document.body.appendChild(bar);
    var snooze = function () {
      var m = loadMeta();
      m.snoozedUntil = Date.now() + 86400000;
      saveMeta(m);
      bar.remove();
    };
    bar.querySelector('#br-snooze').onclick = snooze;
    bar.querySelector('#br-later').onclick = snooze;
    bar.querySelector('#br-now').onclick = async function () {
      try {
        await exportFullJsonBackup();
        toast('✅ 已完成本機 JSON 完整備份！');
      } catch (e) {
        toast('備份失敗：' + (e.message || e));
      }
    };
  }

  function updateOfflineIndicator() {
    var existing = document.getElementById('anki-offline-indicator');
    if (navigator.onLine) {
      if (existing) existing.remove();
      return;
    }
    if (!existing) {
      existing = document.createElement('div');
      existing.id = 'anki-offline-indicator';
      existing.setAttribute('role', 'status');
      existing.style.cssText = 'position:fixed;bottom:14px;left:14px;z-index:9985;display:inline-flex;align-items:center;gap:7px;padding:6px 12px;border-radius:6px;background:#b45309;color:#fff;font-size:12px;font-weight:500;box-shadow:0 6px 20px rgba(0,0,0,0.35);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC",sans-serif;';
      existing.innerHTML = '<span style="width:7px;height:7px;border-radius:50%;background:#fef3c7;display:inline-block;"></span><span>離線模式 — 正在使用本機快取資料</span>';
      document.body.appendChild(existing);
    }
  }

  // =========================================================================
  // INTEGRATE COMPACT ACTION BUTTONS INTO EXISTING HEADER & EMPTY STATE
  // =========================================================================
  function refreshInstallButtonVisibility() {
    var btn = document.getElementById('anki-pwa-install-btn');
    if (!btn) return;
    btn.style.display = isStandaloneMode() ? 'none' : 'inline-flex';
  }

  function injectHeaderEnhancements() {
    if (document.getElementById('anki-suite-v17-controls')) return;
    // Find the top bar right group (next to "手機介面" button)
    var buttons = Array.from(document.querySelectorAll('button'));
    var mobileBtn = buttons.find(function (b) { return (b.textContent || '').trim() === '手機介面'; });
    if (!mobileBtn || !mobileBtn.parentElement) return;

    var wrap = document.createElement('div');
    wrap.id = 'anki-suite-v17-controls';
    wrap.style.cssText = 'display:inline-flex;align-items:center;gap:4px;margin-right:4px;';

    function mkBtn(id, label, title, onClick) {
      var b = document.createElement('button');
      b.id = id;
      b.type = 'button';
      b.title = title;
      b.textContent = label;
      b.style.cssText = 'display:inline-flex;align-items:center;gap:4px;padding:3px 8px;font-size:11px;font-weight:500;border-radius:4px;border:1px solid rgba(148,163,184,0.35);background:transparent;color:inherit;cursor:pointer;white-space:nowrap;line-height:1.4;';
      b.onmouseenter = function () { b.style.background = 'rgba(47,101,214,0.18)'; };
      b.onmouseleave = function () { b.style.background = 'transparent'; };
      b.onclick = onClick;
      return b;
    }

    var ioBtn = mkBtn('anki-io-studio-btn', '圖片遮擋', '開啟圖片遮擋編輯器 (Image Occlusion Studio)', function () {
      if (window.__ANKI_OPEN_IO_STUDIO__) window.__ANKI_OPEN_IO_STUDIO__();
    });
    var recBtn = mkBtn('anki-voice-rec-btn', '錄音', '麥克風錄音並插入 [sound:...]', function () {
      if (window.__ANKI_OPEN_VOICE_RECORDER__) window.__ANKI_OPEN_VOICE_RECORDER__();
    });
    var fsrsBtn = mkBtn('anki-fsrs-opt-btn', 'FSRS 優化', 'FSRS-6 個人化參數優化器與權重匯出入', function () {
      if (window.__ANKI_OPEN_FSRS_OPTIMIZER__) window.__ANKI_OPEN_FSRS_OPTIMIZER__();
    });
    var guardBtn = mkBtn('anki-backup-guard-btn', '備份防護', '資料持久化狀態、完整備份與還原', function () {
      openPersistenceModal(false);
    });
    var installBtn = mkBtn('anki-pwa-install-btn', isIOSDevice() ? '加入主畫面' : '安裝 App', '安裝為離線 PWA App（含 iPad Safari 步驟）', triggerPwaInstall);
    installBtn.style.borderColor = '#2f65d6';

    wrap.appendChild(ioBtn);
    wrap.appendChild(recBtn);
    wrap.appendChild(fsrsBtn);
    wrap.appendChild(guardBtn);
    wrap.appendChild(installBtn);

    mobileBtn.parentElement.insertBefore(wrap, mobileBtn);
    refreshInstallButtonVisibility();
  }

  function injectEmptyStateSampleButton() {
    if (document.getElementById('anki-load-sample-deck-btn')) return;
    var paragraphs = Array.from(document.querySelectorAll('p'));
    var emptyP = paragraphs.find(function (p) { return (p.textContent || '').trim() === '尚無任何牌組'; });
    if (!emptyP || !emptyP.parentElement) return;

    var btn = document.createElement('button');
    btn.id = 'anki-load-sample-deck-btn';
    btn.type = 'button';
    btn.textContent = '載入示範牌組（含數學公式與克漏字）';
    btn.style.cssText = 'display:block;margin:10px auto 0;padding:5px 12px;font-size:12px;border-radius:5px;border:1px solid rgba(47,101,214,0.55);background:rgba(47,101,214,0.12);color:#60a5fa;cursor:pointer;';
    btn.onclick = loadStarterSampleDeck;
    emptyP.parentElement.appendChild(btn);
  }

  async function runStartupAudit() {
    await requestPersistentStorage();
    updateOfflineIndicator();

    // Wait briefly for Dexie DB to be ready
    var tries = 0;
    while (!window.__ANKI_DB__ && tries < 25) {
      await new Promise(function (r) { setTimeout(r, 120); });
      tries++;
    }
    var db = window.__ANKI_DB__;
    if (!db) return;

    try {
      var deckCount = await db.decks.count();
      var cardCount = await db.cards.count();
      var m = loadMeta();

      if (detectPossibleDataLoss(m, deckCount, cardCount)) {
        openPersistenceModal(true);
        return;
      }

      if (deckCount > 0 || cardCount > 0) {
        if (!m.firstDataSeenAt) m.firstDataSeenAt = Date.now();
        m.knownDeckCount = Math.max(deckCount, m.knownDeckCount || 0);
        m.knownCardCount = Math.max(cardCount, m.knownCardCount || 0);
        delete m.lossDismissedAt;
        saveMeta(m);
      }

      if (isBackupOverdue(m, cardCount, Date.now())) {
        showBackupReminderBanner(cardCount);
      }

      startAutoBackupScheduler();
    } catch (e) {}
  }

  window.addEventListener('online', updateOfflineIndicator);
  window.addEventListener('offline', updateOfflineIndicator);

  document.addEventListener('DOMContentLoaded', function () {
    updateOfflineIndicator();
    runStartupAudit();
    var observer = new MutationObserver(function () {
      injectHeaderEnhancements();
      injectEmptyStateSampleButton();
      syncReminderBannerVisibility();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(function () {
      injectHeaderEnhancements();
      injectEmptyStateSampleButton();
      syncReminderBannerVisibility();
    }, 300);
  });

  window.__ANKI_OPEN_PERSISTENCE__ = function () { openPersistenceModal(false); };
  window.__ANKI_EXPORT_FULL_BACKUP__ = exportFullJsonBackup;
  window.__ANKI_CREATE_AUTO_BACKUP__ = createAutoBackup;
  window.__ANKI_LIST_AUTO_BACKUPS__ = listAutoBackups;
  window.__ANKI_RESTORE_AUTO_BACKUP__ = restoreAutoBackupById;
  window.__ANKI_RESTART_AUTO_BACKUP_TIMER__ = startAutoBackupScheduler;
  window.__ANKI_LOAD_SAMPLE_DECK__ = loadStarterSampleDeck;
  window.__ANKI_OPEN_INSTALL_GUIDE__ = openInstallGuideModal;
})();
