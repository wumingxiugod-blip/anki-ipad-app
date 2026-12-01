(function () {
  'use strict';

  // =========================================================================
  // PROFILE-SCOPED STORAGE + INDEXEDDB MIRROR + APKG DUE / DCONF CONVERTERS
  // Pure functions exported for Node.js unit testing
  // =========================================================================

  var LEGACY_KEYS = {
    fsrsState: 'anki_ipad_fsrs_state_v1',
    fsrsWeights: 'anki_ipad_fsrs_weights_v1',
    deckOptions: 'anki_ipad_deck_options_v1',
    savedSearches: 'anki_ipad_saved_searches_v1',
    tombstones: 'anki_ipad_gdrive_tombstones_v1',
    deckPresets: 'anki_ipad_deck_presets_v1'
  };

  function getScopedKey(baseKey, profileId) {
    var pid = String(profileId || 'default').trim() || 'default';
    return baseKey + '__profile_' + pid;
  }

  function migrateLegacyStorage(storage, profileId) {
    if (!storage) return { migrated: [] };
    var pid = String(profileId || 'default').trim() || 'default';
    var migrated = [];
    // Only migrate legacy un-scoped keys into the 'default' profile to prevent cross-profile leakage
    if (pid !== 'default') return { migrated: migrated };

    Object.keys(LEGACY_KEYS).forEach(function (logicalName) {
      var legacyKey = LEGACY_KEYS[logicalName];
      var scopedKey = getScopedKey(legacyKey, pid);
      var existingScoped = storage.getItem(scopedKey);
      var legacyVal = storage.getItem(legacyKey);
      if (existingScoped == null && legacyVal != null) {
        storage.setItem(scopedKey, legacyVal);
        migrated.push(logicalName);
      }
    });
    return { migrated: migrated };
  }

  // Official Anki SQLite due semantics:
  // - queue === 2 (review) & queue === 3 (interday day-learn): days since col.crt (0..N), whereas this PWA stores Unix seconds (> 1e6).
  // - queue < 0 (suspended/buried) with type === 2: also stores days since col.crt in Anki SQLite.
  // - queue === 0 (new): card position / order (small integer).
  // - queue === 1 (intraday learning): Unix seconds timestamp.
  function usesCollectionDayDue(card) {
    if (!card) return false;
    return card.queue === 2 || card.queue === 3 || (card.queue < 0 && card.type === 2);
  }

  function computeDueForApkgExport(card, colCrtSec) {
    if (!card) return 0;
    var crt = Math.floor(Number(colCrtSec) || Math.floor(Date.now() / 1000));
    if (usesCollectionDayDue(card)) {
      var rawDue = Number(card.due || 0);
      if (rawDue > 1e6) {
        return Math.round((rawDue - crt) / 86400);
      }
      // Already a day-number relative to epoch or crt
      var crtDays = Math.floor(crt / 86400);
      return rawDue > 15000 ? (rawDue - crtDays) : rawDue;
    }
    return Math.floor(Number(card.due || 0));
  }

  function computeDueFromApkgImport(card, colCrtSec) {
    if (!card) return 0;
    var crt = Math.floor(Number(colCrtSec) || Math.floor(Date.now() / 1000));
    if (usesCollectionDayDue(card)) {
      var rawDue = Number(card.due || 0);
      // Desktop Anki stores review / interday-learn due as integer days since col.crt (typically -3650 .. +36500)
      if (rawDue > -50000 && rawDue < 100000) {
        return crt + Math.round(rawDue) * 86400;
      }
      return Math.floor(rawDue);
    }
    return Math.floor(Number(card.due || 0));
  }

  function parseStepsToMinutes(stepsStr, fallback) {
    var raw = String(stepsStr || '').trim();
    if (!raw) return fallback.slice();
    var parts = raw.split(/\s+/).filter(Boolean);
    var out = [];
    parts.forEach(function (p) {
      var m = p.match(/^([0-9]+(?:\.[0-9]+)?)(s|m|h|d)?$/i);
      if (!m) return;
      var val = parseFloat(m[1]);
      var unit = (m[2] || 'm').toLowerCase();
      if (!isFinite(val) || val <= 0) return;
      if (unit === 's') out.push(Math.max(0.1, val / 60));
      else if (unit === 'm') out.push(val);
      else if (unit === 'h') out.push(val * 60);
      else if (unit === 'd') out.push(val * 1440);
    });
    return out.length ? out : fallback.slice();
  }

  function formatMinutesToSteps(arr, fallback) {
    if (!Array.isArray(arr) || !arr.length) return fallback;
    return arr.map(function (mins) {
      var n = Number(mins);
      if (!isFinite(n) || n <= 0) return '1m';
      if (n >= 1440 && n % 1440 === 0) return (n / 1440) + 'd';
      if (n >= 60 && n % 60 === 0) return (n / 60) + 'h';
      if (n < 1) return Math.max(1, Math.round(n * 60)) + 's';
      return Math.round(n) + 'm';
    }).join(' ');
  }

  function buildDconfFromDeckOptions(decks, deckOptionsMap) {
    var dconf = {
      '1': {
        id: 1, name: 'Default', mod: Math.floor(Date.now() / 1000), usn: 0,
        maxTaken: 60, autoplay: true, timer: 0, replayq: true,
        new: { bury: true, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 7], order: 1, perDay: 20, separate: true },
        rev: { bury: true, ease4: 1.3, fuzz: 0.05, ivlFct: 1, maxIvl: 36500, minSpace: 1, perDay: 100, hardFactor: 1.2 },
        lapse: { delays: [10], leechAction: 0, leechFails: 8, minInt: 1, mult: 0 }
      }
    };
    var deckConfMap = {};
    var optsMap = deckOptionsMap && typeof deckOptionsMap === 'object' ? deckOptionsMap : {};
    var nextId = 2;

    (decks || []).forEach(function (dk) {
      var o = optsMap[String(dk.id)];
      if (!o) {
        deckConfMap[String(dk.id)] = 1;
        return;
      }
      var cid = nextId++;
      deckConfMap[String(dk.id)] = cid;
      var retention = Number(o.fsrsRetention != null ? o.fsrsRetention : (o.desiredRetention != null ? o.desiredRetention : 0.90));
      var autoplay = o.dontPlayAudioAuto !== undefined ? !o.dontPlayAudioAuto : (o.autoplayAudio !== false);
      var showTimer = o.showOnScreenTimer !== undefined ? !!o.showOnScreenTimer : !!o.showAnswerTimer;
      var revDay = Number(o.reviewsPerDay != null ? o.reviewsPerDay : (o.revPerDay != null ? o.revPerDay : 200));
      dconf[String(cid)] = {
        id: cid,
        name: (o.presetName || (dk.name + ' 選項')),
        mod: Math.floor(Date.now() / 1000),
        usn: -1,
        maxTaken: Number(o.maxAnswerSeconds || 60),
        autoplay: autoplay,
        timer: showTimer ? 1 : 0,
        replayq: true,
        new: {
          bury: o.buryNewSiblings !== false,
          delays: parseStepsToMinutes(o.learningSteps, [1, 10]),
          initialFactor: Math.round((Number(o.startingEase || 2.5)) * 1000),
          ints: [Number(o.graduatingInterval || 1), Number(o.easyInterval || 4), 7],
          order: o.insertionOrder === 'random' ? 0 : 1,
          perDay: Number(o.newPerDay != null ? o.newPerDay : 20),
          separate: true
        },
        rev: {
          bury: o.buryRevSiblings !== false,
          ease4: Number(o.easyBonus || 1.3),
          fuzz: 0.05,
          ivlFct: Number(o.intervalModifier || 1.0),
          hardFactor: Number(o.hardIntervalFactor || 1.2),
          maxIvl: Number(o.maxInterval || 36500),
          minSpace: 1,
          perDay: revDay
        },
        lapse: {
          delays: parseStepsToMinutes(o.relearningSteps, [10]),
          leechAction: o.leechAction === 'tag' ? 1 : 0,
          leechFails: Number(o.leechThreshold || 8),
          minInt: 1,
          mult: Number(o.newIntervalAfterLapse || 0)
        },
        // Extension metadata preserved cleanly for lossless Anki iPad round-trips
        fsrsEnabled: o.fsrsEnabled !== undefined ? !!o.fsrsEnabled : true,
        desiredRetention: retention,
        fsrsRetention: retention,
        newReviewOrder: o.newReviewOrder || 'mix',
        newIgnoreReviewLimit: !!o.newIgnoreReviewLimit,
        buryInterdaySiblings: !!o.buryInterdaySiblings,
        newGatherOrder: o.newGatherOrder || 'deck',
        newSortOrder: o.newSortOrder || 'gather',
        reviewSortOrder: o.reviewSortOrder || 'due_asc',
        insertionOrder: o.insertionOrder === 'random' ? 'random' : 'sequential',
        easyDays: Array.isArray(o.easyDays) && o.easyDays.length === 7 ? o.easyDays.slice() : [1, 1, 1, 1, 1, 1, 1],
        fsrsWeights: Array.isArray(o.fsrsWeights) && (o.fsrsWeights.length === 19 || o.fsrsWeights.length === 21) ? o.fsrsWeights.slice() : undefined
      };
    });

    return { dconf: dconf, deckConfMap: deckConfMap };
  }

  function extractDeckOptionsFromDconf(dconfObj, decksColObj, deckIdMap) {
    var out = {};
    if (!dconfObj || typeof dconfObj !== 'object' || !decksColObj || typeof decksColObj !== 'object') return out;
    Object.keys(decksColObj).forEach(function (rawDid) {
      var dk = decksColObj[rawDid];
      if (!dk || !dk.conf) return;
      var conf = dconfObj[String(dk.conf)];
      if (!conf) return;
      var mappedDid = deckIdMap && deckIdMap.get ? (deckIdMap.get(Number(dk.id)) || Number(dk.id)) : Number(dk.id);
      var ret = Number(conf.fsrsRetention != null ? conf.fsrsRetention : (conf.desiredRetention != null ? conf.desiredRetention : 0.90));
      var autoplay = conf.autoplay !== false;
      var showTimer = !!(conf.timer && Number(conf.timer) > 0);
      var revDay = Number(conf.rev && conf.rev.perDay != null ? conf.rev.perDay : 200);
      var insOrder = conf.insertionOrder || ((conf.new && conf.new.order === 0) ? 'random' : 'sequential');
      out[String(mappedDid)] = {
        newPerDay: Number(conf.new && conf.new.perDay != null ? conf.new.perDay : 20),
        revPerDay: revDay,
        reviewsPerDay: revDay,
        learningSteps: formatMinutesToSteps(conf.new && conf.new.delays, '1m 10m'),
        relearningSteps: formatMinutesToSteps(conf.lapse && conf.lapse.delays, '10m'),
        graduatingInterval: Number(conf.new && conf.new.ints && conf.new.ints[0] != null ? conf.new.ints[0] : 1),
        easyInterval: Number(conf.new && conf.new.ints && conf.new.ints[1] != null ? conf.new.ints[1] : 4),
        startingEase: Number(conf.new && conf.new.initialFactor ? (conf.new.initialFactor / 1000) : 2.5),
        intervalModifier: Number(conf.rev && conf.rev.ivlFct != null ? conf.rev.ivlFct : 1.0),
        hardIntervalFactor: Number(conf.rev && conf.rev.hardFactor != null ? conf.rev.hardFactor : 1.2),
        easyBonus: Number(conf.rev && conf.rev.ease4 != null ? conf.rev.ease4 : 1.3),
        newIntervalAfterLapse: Number(conf.lapse && conf.lapse.mult != null ? conf.lapse.mult : 0),
        leechThreshold: Number(conf.lapse && conf.lapse.leechFails != null ? conf.lapse.leechFails : 8),
        leechAction: (conf.lapse && conf.lapse.leechAction === 1) ? 'tag' : 'suspend',
        fsrsEnabled: conf.fsrsEnabled !== undefined ? !!conf.fsrsEnabled : true,
        desiredRetention: ret,
        fsrsRetention: ret,
        maxInterval: Number(conf.rev && conf.rev.maxIvl != null ? conf.rev.maxIvl : 36500),
        buryNewSiblings: conf.new && conf.new.bury !== undefined ? !!conf.new.bury : true,
        buryRevSiblings: conf.rev && conf.rev.bury !== undefined ? !!conf.rev.bury : true,
        buryInterdaySiblings: !!conf.buryInterdaySiblings,
        newReviewOrder: conf.newReviewOrder || 'mix',
        newIgnoreReviewLimit: !!conf.newIgnoreReviewLimit,
        newGatherOrder: conf.newGatherOrder || 'deck',
        newSortOrder: conf.newSortOrder || 'gather',
        reviewSortOrder: conf.reviewSortOrder || 'due_asc',
        insertionOrder: insOrder,
        easyDays: Array.isArray(conf.easyDays) && conf.easyDays.length === 7 ? conf.easyDays.slice() : [1, 1, 1, 1, 1, 1, 1],
        fsrsWeights: Array.isArray(conf.fsrsWeights) && (conf.fsrsWeights.length === 19 || conf.fsrsWeights.length === 21) ? conf.fsrsWeights.slice() : undefined,
        showAnswerTimer: showTimer,
        showOnScreenTimer: showTimer,
        maxAnswerSeconds: Number(conf.maxTaken || 60),
        autoplayAudio: autoplay,
        dontPlayAudioAuto: !autoplay,
        presetName: conf.name || 'Default'
      };
    });
    return out;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      LEGACY_KEYS: LEGACY_KEYS,
      getScopedKey: getScopedKey,
      migrateLegacyStorage: migrateLegacyStorage,
      computeDueForApkgExport: computeDueForApkgExport,
      computeDueFromApkgImport: computeDueFromApkgImport,
      parseStepsToMinutes: parseStepsToMinutes,
      buildDconfFromDeckOptions: buildDconfFromDeckOptions,
      extractDeckOptionsFromDconf: extractDeckOptionsFromDconf
    };
    return;
  }

  // =========================================================================
  // BROWSER RUNTIME: PROFILE-SCOPED STORE + IDB MIRROR (SAFARI EVICTION GUARD)
  // =========================================================================
  var IDB_NAME = 'AnkiProfileMetaDB';
  var IDB_STORE = 'kv';
  var idbPromise = null;

  function activeProfileId() {
    return (window.__ANKI_ACTIVE_PROFILE_ID__ && String(window.__ANKI_ACTIVE_PROFILE_ID__)) || 'default';
  }

  function openMetaDb() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise(function (resolve) {
      if (typeof indexedDB === 'undefined') return resolve(null);
      try {
        var req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = function (ev) {
          var db = ev.target.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: 'key' });
          }
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { resolve(null); };
      } catch (e) {
        resolve(null);
      }
    });
    return idbPromise;
  }

  function mirrorToIdb(scopedKey, rawJson) {
    openMetaDb().then(function (db) {
      if (!db) return;
      try {
        var tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put({ key: scopedKey, value: rawJson, updatedAt: Date.now() });
      } catch (e) {}
    });
  }

  function hydrateFromIdbIfMissing() {
    var pid = activeProfileId();
    openMetaDb().then(function (db) {
      if (!db) return;
      try {
        var tx = db.transaction(IDB_STORE, 'readonly');
        var store = tx.objectStore(IDB_STORE);
        Object.keys(LEGACY_KEYS).forEach(function (logicalName) {
          var scopedKey = getScopedKey(LEGACY_KEYS[logicalName], pid);
          if (localStorage.getItem(scopedKey) != null) return;
          var req = store.get(scopedKey);
          req.onsuccess = function () {
            if (req.result && typeof req.result.value === 'string') {
              try {
                localStorage.setItem(scopedKey, req.result.value);
              } catch (e) {}
            }
          };
        });
      } catch (e) {}
    });
  }

  // Run migration immediately on boot for the active profile
  try {
    migrateLegacyStorage(localStorage, activeProfileId());
    hydrateFromIdbIfMissing();
  } catch (e) {}

  function readJson(logicalName, fallback) {
    var baseKey = LEGACY_KEYS[logicalName] || logicalName;
    var pid = activeProfileId();
    var scopedKey = getScopedKey(baseKey, pid);
    try {
      var raw = localStorage.getItem(scopedKey);
      if (raw == null && pid === 'default' && LEGACY_KEYS[logicalName]) {
        raw = localStorage.getItem(baseKey);
      }
      return raw ? JSON.parse(raw) : (typeof fallback === 'function' ? fallback() : fallback);
    } catch (e) {
      return typeof fallback === 'function' ? fallback() : fallback;
    }
  }

  function writeJson(logicalName, value) {
    var baseKey = LEGACY_KEYS[logicalName] || logicalName;
    var pid = activeProfileId();
    var scopedKey = getScopedKey(baseKey, pid);
    var raw = JSON.stringify(value);
    try {
      localStorage.setItem(scopedKey, raw);
    } catch (e) {}
    mirrorToIdb(scopedKey, raw);
    return value;
  }

  window.__ANKI_STORE__ = {
    activeProfileId: activeProfileId,
    getScopedKey: getScopedKey,
    readJson: readJson,
    writeJson: writeJson,
    getFsrsState: function () { return readJson('fsrsState', function () { return {}; }); },
    setFsrsState: function (v) { return writeJson('fsrsState', v || {}); },
    getFsrsWeights: function () { return readJson('fsrsWeights', function () { return {}; }); },
    setFsrsWeights: function (v) { return writeJson('fsrsWeights', v || {}); },
    getDeckOptionsMap: function () { return readJson('deckOptions', function () { return {}; }); },
    setDeckOptionsMap: function (v) { return writeJson('deckOptions', v || {}); },
    getDeckPresets: function () { return readJson('deckPresets', function () { return {}; }); },
    setDeckPresets: function (v) { return writeJson('deckPresets', v || {}); },
    getSavedSearches: function () { return readJson('savedSearches', function () { return []; }); },
    setSavedSearches: function (v) { return writeJson('savedSearches', Array.isArray(v) ? v : []); },
    getTombstones: function () {
      return readJson('tombstones', function () {
        return { decks: {}, models: {}, notes: {}, cards: {}, media: {} };
      });
    },
    setTombstones: function (v) { return writeJson('tombstones', v || { decks: {}, models: {}, notes: {}, cards: {}, media: {} }); },
    computeDueForApkgExport: computeDueForApkgExport,
    computeDueFromApkgImport: computeDueFromApkgImport,
    buildDconfFromDeckOptions: buildDconfFromDeckOptions,
    extractDeckOptionsFromDconf: extractDeckOptionsFromDconf,
    parseStepsToMinutes: parseStepsToMinutes,
    hydrateFromIdbIfMissing: hydrateFromIdbIfMissing
  };
})();
