(function () {
  'use strict';

  var GDRIVE_CFG_KEY = 'anki_ipad_gdrive_cfg_v1';
  var TOMBSTONES_KEY = 'anki_ipad_gdrive_tombstones_v1';
  var CONFLICTS_KEY = 'anki_ipad_sync_conflicts_v1';
  var DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
  var FOLDER_NAME = 'Anki-PWA-Sync';

  // =========================================================================
  // PURE SMART TWO-WAY MERGE, TOMBSTONE, CONFLICT & MEDIA PLAN ENGINE
  // (100% Testable in Node.js)
  // =========================================================================
  function getItemMod(item) {
    if (!item || typeof item !== 'object') return 0;
    var raw = Number(item.mod || item.lastStudiedAt || item.createdAt || 0);
    // Normalize seconds vs milliseconds to milliseconds for uniform comparison
    if (raw > 0 && raw < 1e11) return raw * 1000;
    return raw;
  }

  function normalizeTombstones(raw) {
    var src = raw && typeof raw === 'object' ? raw : {};
    return {
      decks: Object.assign({}, src.decks || {}),
      models: Object.assign({}, src.models || {}),
      notes: Object.assign({}, src.notes || {}),
      cards: Object.assign({}, src.cards || {}),
      media: Object.assign({}, src.media || {})
    };
  }

  function mergeTombstoneMaps(localT, remoteT) {
    var lt = normalizeTombstones(localT);
    var rt = normalizeTombstones(remoteT);
    var out = { decks: {}, models: {}, notes: {}, cards: {}, media: {} };
    ['decks', 'models', 'notes', 'cards', 'media'].forEach(function (tbl) {
      var keys = new Set(Object.keys(lt[tbl]).concat(Object.keys(rt[tbl])));
      keys.forEach(function (k) {
        var a = Number(lt[tbl][k] || 0);
        var b = Number(rt[tbl][k] || 0);
        var mx = Math.max(a, b);
        if (mx > 0) out[tbl][k] = mx;
      });
    });
    return out;
  }

  function contentDiffers(type, lItem, rItem) {
    if (type === 'notes') {
      return JSON.stringify(lItem.flds || []) !== JSON.stringify(rItem.flds || []) ||
        JSON.stringify(lItem.tags || []) !== JSON.stringify(rItem.tags || []);
    }
    if (type === 'decks') {
      return String(lItem.name || '') !== String(rItem.name || '') ||
        String(lItem.description || '') !== String(rItem.description || '');
    }
    if (type === 'cards') {
      return Number(lItem.ivl || 0) !== Number(rItem.ivl || 0) ||
        Number(lItem.queue || 0) !== Number(rItem.queue || 0) ||
        Number(lItem.reps || 0) !== Number(rItem.reps || 0) ||
        Number(lItem.did || 0) !== Number(rItem.did || 0);
    }
    return false;
  }

  function mergeCollectionWithTombstones(type, localArr, remoteArr, keyField, tombMap, lastSyncAt, conflictsOut) {
    var lMap = new Map();
    var rMap = new Map();
    (localArr || []).forEach(function (item) {
      if (item && item[keyField] != null) lMap.set(String(item[keyField]), item);
    });
    (remoteArr || []).forEach(function (item) {
      if (item && item[keyField] != null) rMap.set(String(item[keyField]), item);
    });

    var allKeys = new Set(Array.from(lMap.keys()).concat(Array.from(rMap.keys())));
    var result = [];
    var deletedCount = 0;

    allKeys.forEach(function (k) {
      var lItem = lMap.get(k) || null;
      var rItem = rMap.get(k) || null;
      var delTs = Number((tombMap && tombMap[k]) || 0);

      var lMod = lItem ? getItemMod(lItem) : 0;
      var rMod = rItem ? getItemMod(rItem) : 0;

      // Discard side if deleted strictly at or after that side's mod timestamp
      if (lItem && delTs > 0 && delTs >= lMod) lItem = null;
      if (rItem && delTs > 0 && delTs >= rMod) rItem = null;

      if (!lItem && !rItem) {
        deletedCount++;
        return;
      }

      // If an item survived strictly AFTER deletion, clear its tombstone
      if (delTs > 0 && Math.max(lItem ? lMod : 0, rItem ? rMod : 0) > delTs) {
        delete tombMap[k];
      }

      if (lItem && !rItem) {
        result.push(lItem);
        return;
      }
      if (!lItem && rItem) {
        result.push(rItem);
        return;
      }

      // Both sides exist
      var syncTs = Number(lastSyncAt || 0);
      var bothModifiedSinceSync = syncTs > 0 && lMod > syncTs && rMod > syncTs && contentDiffers(type, lItem, rItem);

      var winner = lItem;
      var winnerSide = 'local';
      if (type === 'cards') {
        var lReps = Number(lItem.reps || 0), rReps = Number(rItem.reps || 0);
        if (rMod > lMod || (rMod === lMod && rReps > lReps)) {
          winner = rItem;
          winnerSide = 'remote';
        }
      } else {
        if (rMod > lMod) {
          winner = rItem;
          winnerSide = 'remote';
        }
      }

      if (bothModifiedSinceSync && Array.isArray(conflictsOut)) {
        var title = type === 'notes'
          ? String((lItem.flds && lItem.flds[0]) || k).replace(/<[^>]+>/g, '').slice(0, 48)
          : String(lItem.name || k);
        conflictsOut.push({
          type: type,
          id: k,
          title: title,
          localMod: lMod,
          remoteMod: rMod,
          winner: winnerSide,
          localCopy: lItem,
          remoteCopy: rItem,
          detectedAt: Date.now()
        });
      }
      result.push(winner);
    });

    return { items: result, deletedCount: deletedCount };
  }

  function mergeReviewLogs(localLogs, remoteLogs) {
    var seen = new Set();
    var out = [];
    (localLogs || []).concat(remoteLogs || []).forEach(function (l) {
      if (!l || l.cardId == null) return;
      var key = String(l.cardId) + '_' + String(l.reviewedAt || 0) + '_' + String(l.rating || 0);
      if (!seen.has(key)) {
        seen.add(key);
        var copy = Object.assign({}, l);
        delete copy.id; // let IndexedDB auto-increment cleanly
        out.push(copy);
      }
    });
    out.sort(function (a, b) { return (a.reviewedAt || 0) - (b.reviewedAt || 0); });
    return out;
  }

  function mergeFsrsStateSmart(localFsrs, remoteFsrs, cardTombstones) {
    var out = {};
    var lObj = localFsrs && typeof localFsrs === 'object' ? localFsrs : {};
    var rObj = remoteFsrs && typeof remoteFsrs === 'object' ? remoteFsrs : {};
    var keys = new Set(Object.keys(lObj).concat(Object.keys(rObj)));
    keys.forEach(function (k) {
      if (cardTombstones && cardTombstones[k]) return;
      var l = lObj[k];
      var r = rObj[k];
      if (!l) { out[k] = r; return; }
      if (!r) { out[k] = l; return; }
      var lTs = Number(l.lastReview || 0);
      var rTs = Number(r.lastReview || 0);
      out[k] = rTs > lTs ? r : l;
    });
    return out;
  }

  function mergeFsrsWeightsSmart(localW, remoteW, localUpdatedAt, remoteUpdatedAt) {
    var lObj = localW && typeof localW === 'object' && !Array.isArray(localW) ? localW : {};
    var rObj = remoteW && typeof remoteW === 'object' && !Array.isArray(remoteW) ? remoteW : {};
    var remoteNewer = Number(remoteUpdatedAt || 0) > Number(localUpdatedAt || 0);
    return remoteNewer ? Object.assign({}, lObj, rObj) : Object.assign({}, rObj, lObj);
  }

  function mergeSyncSnapshots(localSnap, remoteSnap, lastSyncAt) {
    if (!remoteSnap) return localSnap;
    if (!localSnap) return remoteSnap;

    var tombstones = mergeTombstoneMaps(localSnap.tombstones, remoteSnap.tombstones);
    var conflicts = [];

    var decksRes = mergeCollectionWithTombstones('decks', localSnap.decks, remoteSnap.decks, 'id', tombstones.decks, lastSyncAt, conflicts);
    var modelsRes = mergeCollectionWithTombstones('models', localSnap.models, remoteSnap.models, 'id', tombstones.models, lastSyncAt, conflicts);
    var notesRes = mergeCollectionWithTombstones('notes', localSnap.notes, remoteSnap.notes, 'id', tombstones.notes, lastSyncAt, conflicts);
    var cardsRes = mergeCollectionWithTombstones('cards', localSnap.cards, remoteSnap.cards, 'id', tombstones.cards, lastSyncAt, conflicts);

    // Prune orphaned cards whose notes were deleted via tombstone
    var liveNoteIds = new Set(notesRes.items.map(function (n) { return String(n.id); }));
    var filteredCards = cardsRes.items.filter(function (c) {
      if (tombstones.notes[String(c.nid)] && !liveNoteIds.has(String(c.nid))) {
        tombstones.cards[String(c.id)] = tombstones.notes[String(c.nid)];
        return false;
      }
      return true;
    });

    var mediaManifest = {};
    var lMan = localSnap.mediaManifest || {};
    var rMan = remoteSnap.mediaManifest || {};
    var mediaKeys = new Set(Object.keys(lMan).concat(Object.keys(rMan)));
    mediaKeys.forEach(function (name) {
      var delTs = Number(tombstones.media[name] || 0);
      var lm = lMan[name];
      var rm = rMan[name];
      if (lm && delTs >= Number(lm.updatedAt || 0)) lm = null;
      if (rm && delTs >= Number(rm.updatedAt || 0)) rm = null;
      if (!lm && !rm) return;
      if (lm && !rm) mediaManifest[name] = lm;
      else if (!lm && rm) mediaManifest[name] = rm;
      else mediaManifest[name] = Number(rm.updatedAt || 0) > Number(lm.updatedAt || 0) ? rm : lm;
    });

    var remoteNewer = Number(remoteSnap.updatedAt || 0) > Number(localSnap.updatedAt || 0);
    var mergedDeckOptions = remoteNewer
      ? Object.assign({}, localSnap.deckOptions || {}, remoteSnap.deckOptions || {})
      : Object.assign({}, remoteSnap.deckOptions || {}, localSnap.deckOptions || {});
    var mergedPreferences = remoteNewer
      ? Object.assign({}, localSnap.preferences || {}, remoteSnap.preferences || {})
      : Object.assign({}, remoteSnap.preferences || {}, localSnap.preferences || {});
    var mergedAddons = remoteNewer
      ? Object.assign({}, localSnap.addons || {}, remoteSnap.addons || {})
      : Object.assign({}, remoteSnap.addons || {}, localSnap.addons || {});
    var mergedSavedSearches = (function () {
      var byName = new Map();
      (remoteNewer ? [localSnap.savedSearches, remoteSnap.savedSearches] : [remoteSnap.savedSearches, localSnap.savedSearches]).forEach(function (arr) {
        if (!Array.isArray(arr)) return;
        arr.forEach(function (it) {
          if (it && it.name) byName.set(String(it.name), it);
        });
      });
      return Array.from(byName.values());
    })();

    return {
      version: 3,
      profileId: localSnap.profileId || remoteSnap.profileId || 'default',
      updatedAt: Date.now(),
      decks: decksRes.items,
      models: modelsRes.items,
      notes: notesRes.items,
      cards: filteredCards,
      reviewLogs: mergeReviewLogs(localSnap.reviewLogs, remoteSnap.reviewLogs),
      fsrsState: mergeFsrsStateSmart(localSnap.fsrsState, remoteSnap.fsrsState, tombstones.cards),
      fsrsWeights: mergeFsrsWeightsSmart(localSnap.fsrsWeights, remoteSnap.fsrsWeights, localSnap.updatedAt, remoteSnap.updatedAt),
      deckOptions: mergedDeckOptions,
      preferences: mergedPreferences,
      savedSearches: mergedSavedSearches,
      addons: mergedAddons,
      tombstones: tombstones,
      mediaManifest: mediaManifest,
      _meta: {
        conflicts: conflicts,
        deletedCounts: {
          decks: decksRes.deletedCount,
          notes: notesRes.deletedCount,
          cards: cardsRes.deletedCount
        }
      }
    };
  }

  // Pure planner for incremental media sync (handles new, same-name hash-updated, and tombstoned deletions)
  function computeMediaSyncPlan(localMediaMeta, remoteFiles, mediaTombstones, mode) {
    var tomb = mediaTombstones || {};
    var localMap = new Map();
    (localMediaMeta || []).forEach(function (m) {
      if (m && m.name) localMap.set(m.name, m);
    });
    var remoteMap = new Map();
    (remoteFiles || []).forEach(function (f) {
      if (!f || !f.name) return;
      var cleanName = f.name.startsWith('media__') ? f.name.slice(7) : f.name;
      remoteMap.set(cleanName, f);
    });

    var toUpload = [];       // { name, existingFileId: string|null, reason }
    var toDownload = [];     // { name, fileId, mimeType, reason }
    var toDeleteRemote = []; // { name, fileId }
    var toDeleteLocal = [];  // { name }

    var allNames = new Set(Array.from(localMap.keys()).concat(Array.from(remoteMap.keys())));
    allNames.forEach(function (name) {
      var l = localMap.get(name) || null;
      var r = remoteMap.get(name) || null;
      var delTs = Number(tomb[name] || 0);
      var lMod = l ? Number(l.updatedAt || 0) : 0;
      var rMod = r && r.modifiedTime ? (Date.parse(r.modifiedTime) || 0) : 0;

      if (delTs > 0 && delTs >= lMod && delTs >= rMod) {
        if (r && mode !== 'download') toDeleteRemote.push({ name: name, fileId: r.id });
        if (l && mode !== 'upload') toDeleteLocal.push({ name: name });
        return;
      }

      if (l && !r) {
        if (mode !== 'download') toUpload.push({ name: name, existingFileId: null, reason: 'new' });
        else toDeleteLocal.push({ name: name });
      } else if (!l && r) {
        if (mode !== 'upload') toDownload.push({ name: name, fileId: r.id, mimeType: r.mimeType || 'application/octet-stream', reason: 'new' });
      } else if (l && r) {
        var rSize = Number(r.size || 0);
        var lSize = Number(l.size || 0);
        var rHash = r.appProperties && r.appProperties.sha256 ? r.appProperties.sha256 : null;
        var lHash = l.hash || null;
        var changed = (rHash && lHash) ? (rHash !== lHash) : (rSize > 0 && lSize > 0 && rSize !== lSize);
        if (changed) {
          if (mode === 'upload' || (mode === 'merge' && lMod >= rMod)) {
            toUpload.push({ name: name, existingFileId: r.id, reason: 'updated' });
          } else if (mode === 'download' || (mode === 'merge' && rMod > lMod)) {
            toDownload.push({ name: name, fileId: r.id, mimeType: r.mimeType || 'application/octet-stream', reason: 'updated' });
          }
        }
      }
    });

    return {
      toUpload: toUpload,
      toDownload: toDownload,
      toDeleteRemote: toDeleteRemote,
      toDeleteLocal: toDeleteLocal
    };
  }

  // Paginated Google Drive file lister (handles nextPageToken across > 1000 files)
  async function listAllDriveFilesPaginated(folderId, fetchJsonFn) {
    var all = [];
    var pageToken = '';
    var q = encodeURIComponent("'" + folderId + "' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder'");
    var guard = 0;
    do {
      var url = 'https://www.googleapis.com/drive/v3/files?q=' + q +
        '&pageSize=1000&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum,appProperties)' +
        (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
      var data = await fetchJsonFn(url);
      if (data && Array.isArray(data.files)) {
        all = all.concat(data.files);
      }
      pageToken = data && data.nextPageToken ? data.nextPageToken : '';
      guard++;
    } while (pageToken && guard < 100);
    return all;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      mergeSyncSnapshots: mergeSyncSnapshots,
      computeMediaSyncPlan: computeMediaSyncPlan,
      listAllDriveFilesPaginated: listAllDriveFilesPaginated,
      mergeReviewLogs: mergeReviewLogs
    };
    return;
  }

  // =========================================================================
  // BROWSER TOMBSTONE TRACKER (Hooks into Dexie delete events)
  // =========================================================================
  function loadTombstones() {
    try {
      if (window.__ANKI_STORE__ && window.__ANKI_STORE__.getTombstones) {
        return normalizeTombstones(window.__ANKI_STORE__.getTombstones());
      }
      return normalizeTombstones(JSON.parse(localStorage.getItem(TOMBSTONES_KEY) || '{}'));
    } catch (e) {
      return normalizeTombstones({});
    }
  }
  function saveTombstones(t) {
    try {
      var norm = normalizeTombstones(t);
      if (window.__ANKI_STORE__ && window.__ANKI_STORE__.setTombstones) {
        window.__ANKI_STORE__.setTombstones(norm);
      } else {
        localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(norm));
      }
    } catch (e) {}
  }
  function recordTombstone(table, key) {
    if (key == null) return;
    var t = loadTombstones();
    if (!t[table]) t[table] = {};
    t[table][String(key)] = Date.now();
    saveTombstones(t);
  }
  function clearTombstone(table, key) {
    if (key == null) return;
    var t = loadTombstones();
    if (t[table] && t[table][String(key)]) {
      delete t[table][String(key)];
      saveTombstones(t);
    }
  }

  function loadConflicts() {
    try { return JSON.parse(localStorage.getItem(CONFLICTS_KEY) || '[]') || []; } catch (e) { return []; }
  }
  function saveConflicts(list) {
    try { localStorage.setItem(CONFLICTS_KEY, JSON.stringify((list || []).slice(-50))); } catch (e) {}
  }

  function attachTombstoneHooks() {
    var db = window.__ANKI_DB__;
    if (!db || db._ankiTombstoneHooksAttached) return;
    db._ankiTombstoneHooksAttached = true;
    ['decks', 'models', 'notes', 'cards', 'media'].forEach(function (tbl) {
      if (!db[tbl] || typeof db[tbl].hook !== 'function') return;
      try {
        db[tbl].hook('deleting', function (primKey) {
          if (window.__ANKI_GDRIVE_APPLYING__) return;
          recordTombstone(tbl, primKey);
        });
        db[tbl].hook('creating', function (primKey, obj) {
          if (window.__ANKI_GDRIVE_APPLYING__) return;
          var k = primKey != null ? primKey : (obj && (obj.id != null ? obj.id : obj.name));
          if (k != null) clearTombstone(tbl, k);
        });
      } catch (e) {}
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var tries = 0;
    var timer = setInterval(function () {
      if (window.__ANKI_DB__) {
        attachTombstoneHooks();
        clearInterval(timer);
      } else if (++tries > 40) {
        clearInterval(timer);
      }
    }, 150);
  });

  // =========================================================================
  // BROWSER GOOGLE DRIVE OAUTH 2.0 + DRIVE API v3 CLIENT
  // =========================================================================
  var accessToken = null;
  var tokenExpiresAt = 0;

  function loadCfg() {
    try { return JSON.parse(localStorage.getItem(GDRIVE_CFG_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveCfg(cfg) {
    try { localStorage.setItem(GDRIVE_CFG_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  function loadGsiScript() {
    return new Promise(function (resolve, reject) {
      if (window.google && window.google.accounts && window.google.accounts.oauth2) {
        resolve();
        return;
      }
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.defer = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('無法載入 Google 登入元件 (gsi/client)，請檢查網路連線')); };
      document.head.appendChild(s);
    });
  }

  async function requestAccessToken(clientId) {
    if (accessToken && Date.now() < tokenExpiresAt - 60000) return accessToken;
    await loadGsiScript();
    return new Promise(function (resolve, reject) {
      try {
        var client = window.google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: DRIVE_SCOPE,
          callback: function (resp) {
            if (resp.error) {
              reject(new Error('Google 授權失敗：' + resp.error));
            } else {
              accessToken = resp.access_token;
              tokenExpiresAt = Date.now() + (Number(resp.expires_in) || 3500) * 1000;
              resolve(accessToken);
            }
          }
        });
        client.requestAccessToken({ prompt: accessToken ? '' : 'consent' });
      } catch (err) {
        reject(err);
      }
    });
  }

  async function driveFetch(url, options) {
    var opts = Object.assign({}, options || {});
    opts.headers = Object.assign({ Authorization: 'Bearer ' + accessToken }, opts.headers || {});
    var res = await fetch(url, opts);
    if (!res.ok) {
      var txt = await res.text().catch(function () { return ''; });
      throw new Error('Google Drive API 錯誤 (' + res.status + '): ' + txt.slice(0, 180));
    }
    return res;
  }

  async function ensureSyncFolder() {
    var q = encodeURIComponent("name='" + FOLDER_NAME + "' and mimeType='application/vnd.google-apps.folder' and trashed=false");
    var r = await driveFetch('https://www.googleapis.com/drive/v3/files?q=' + q + '&fields=files(id,name)');
    var data = await r.json();
    if (data.files && data.files.length > 0) return data.files[0].id;

    var cr = await driveFetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' })
    });
    var folder = await cr.json();
    return folder.id;
  }

  async function findFileInFolder(folderId, fileName) {
    var q = encodeURIComponent("name='" + fileName.replace(/'/g, "\\'") + "' and '" + folderId + "' in parents and trashed=false");
    var r = await driveFetch('https://www.googleapis.com/drive/v3/files?q=' + q + '&fields=files(id,name,modifiedTime)');
    var data = await r.json();
    return data.files && data.files.length > 0 ? data.files[0] : null;
  }

  async function uploadFile(folderId, existingFileId, fileName, blobOrString, mimeType, appProperties) {
    var metadata = existingFileId ? { name: fileName } : { name: fileName, parents: [folderId] };
    if (appProperties) metadata.appProperties = appProperties;
    var form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    var payload = blobOrString instanceof Blob ? blobOrString : new Blob([blobOrString], { type: mimeType || 'application/json' });
    form.append('file', payload);

    var url = existingFileId
      ? 'https://www.googleapis.com/upload/drive/v3/files/' + existingFileId + '?uploadType=multipart'
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
    var res = await driveFetch(url, { method: existingFileId ? 'PATCH' : 'POST', body: form });
    return await res.json();
  }

  async function computeBlobSha256(blob) {
    try {
      if (!blob || !window.crypto || !window.crypto.subtle) return null;
      var buf = await blob.arrayBuffer();
      var digest = await window.crypto.subtle.digest('SHA-256', buf);
      var bytes = new Uint8Array(digest);
      var hex = '';
      for (var i = 0; i < bytes.length; i++) {
        hex += bytes[i].toString(16).padStart(2, '0');
      }
      return hex;
    } catch (e) {
      return null;
    }
  }

  async function exportLocalSnapshot() {
    var db = window.__ANKI_DB__;
    var prof = window.__ANKI_PROFILE__ || { id: 'default', name: '使用者 1' };
    var store = window.__ANKI_STORE__;
    var fsrsState = store ? store.getFsrsState() : {};
    var fsrsWeights = store ? store.getFsrsWeights() : {};
    var deckOptions = store ? store.getDeckOptionsMap() : {};
    var savedSearches = store ? store.getSavedSearches() : [];
    var preferences = window.__ANKI_PREFS__ || {};
    var addons = {};
    try { addons = JSON.parse(localStorage.getItem('anki_ipad_addons_v1') || '{}') || {}; } catch (e) {}
    return {
      version: 3,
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
      addons: addons,
      tombstones: loadTombstones()
    };
  }

  async function applySnapshotToLocal(snap) {
    var db = window.__ANKI_DB__;
    var store = window.__ANKI_STORE__;
    window.__ANKI_GDRIVE_APPLYING__ = true;
    try {
      await db.transaction('rw', [db.decks, db.models, db.notes, db.cards, db.reviewLogs], async function () {
        await db.decks.clear();
        await db.models.clear();
        await db.notes.clear();
        await db.cards.clear();
        await db.reviewLogs.clear();
        if (snap.decks && snap.decks.length) await db.decks.bulkPut(snap.decks);
        if (snap.models && snap.models.length) await db.models.bulkPut(snap.models);
        if (snap.notes && snap.notes.length) await db.notes.bulkPut(snap.notes);
        if (snap.cards && snap.cards.length) await db.cards.bulkPut(snap.cards);
        if (snap.reviewLogs && snap.reviewLogs.length) await db.reviewLogs.bulkPut(snap.reviewLogs);
      });
      if (snap.fsrsState) {
        if (store) store.setFsrsState(snap.fsrsState);
        else try { localStorage.setItem('anki_ipad_fsrs_state_v1', JSON.stringify(snap.fsrsState)); } catch (e) {}
      }
      if (snap.fsrsWeights && Object.keys(snap.fsrsWeights).length > 0) {
        if (store) store.setFsrsWeights(snap.fsrsWeights);
        else try { localStorage.setItem('anki_ipad_fsrs_weights_v1', JSON.stringify(snap.fsrsWeights)); } catch (e) {}
      }
      if (snap.deckOptions && typeof snap.deckOptions === 'object') {
        if (store) store.setDeckOptionsMap(snap.deckOptions);
      }
      if (Array.isArray(snap.savedSearches)) {
        if (store) store.setSavedSearches(snap.savedSearches);
      }
      if (snap.preferences && typeof snap.preferences === 'object') {
        try {
          localStorage.setItem('anki_ipad_prefs_v1', JSON.stringify(snap.preferences));
          window.__ANKI_PREFS__ = Object.assign({}, window.__ANKI_PREFS__ || {}, snap.preferences);
        } catch (e) {}
      }
      if (snap.addons && typeof snap.addons === 'object') {
        try { localStorage.setItem('anki_ipad_addons_v1', JSON.stringify(snap.addons)); } catch (e) {}
      }
      if (snap.tombstones) {
        saveTombstones(snap.tombstones);
      }
    } finally {
      window.__ANKI_GDRIVE_APPLYING__ = false;
    }
  }

  async function syncMediaIncremental(folderId, mode, mediaTombstones, onStatus) {
    var db = window.__ANKI_DB__;
    var localMedia = await db.media.toArray();
    var localByName = new Map();
    var localMeta = [];
    for (var i = 0; i < localMedia.length; i++) {
      var item = localMedia[i];
      if (!item || !item.name) continue;
      localByName.set(item.name, item);
      var hash = item.blob ? await computeBlobSha256(item.blob) : null;
      localMeta.push({
        name: item.name,
        size: item.blob ? item.blob.size : 0,
        hash: hash,
        updatedAt: Number(item.updatedAt || item.mod || 0)
      });
    }

    onStatus('正在分頁讀取 Google 雲端媒體檔案清單...');
    var allRemote = await listAllDriveFilesPaginated(folderId, async function (url) {
      var r = await driveFetch(url);
      return await r.json();
    });
    var remoteMedia = allRemote.filter(function (f) { return f.name && f.name.startsWith('media__'); });
    var plan = computeMediaSyncPlan(localMeta, remoteMedia, mediaTombstones, mode);

    var uploaded = 0, downloaded = 0, deleted = 0;

    for (var u = 0; u < plan.toUpload.length; u++) {
      var up = plan.toUpload[u];
      var lm = localByName.get(up.name);
      if (!lm || !lm.blob) continue;
      onStatus('正在上傳媒體 (' + (uploaded + 1) + '/' + plan.toUpload.length + ')：' + up.name);
      var sha = await computeBlobSha256(lm.blob);
      await uploadFile(
        folderId,
        up.existingFileId,
        'media__' + up.name,
        lm.blob,
        lm.mimeType || 'application/octet-stream',
        sha ? { sha256: sha } : undefined
      );
      uploaded++;
    }

    for (var d = 0; d < plan.toDownload.length; d++) {
      var dn = plan.toDownload[d];
      onStatus('正在下載媒體 (' + (downloaded + 1) + '/' + plan.toDownload.length + ')：' + dn.name);
      var dl = await driveFetch('https://www.googleapis.com/drive/v3/files/' + dn.fileId + '?alt=media');
      var blob = await dl.blob();
      window.__ANKI_GDRIVE_APPLYING__ = true;
      try {
        await db.media.put({
          name: dn.name,
          blob: blob,
          mimeType: blob.type || dn.mimeType || 'application/octet-stream',
          updatedAt: Date.now()
        });
      } finally {
        window.__ANKI_GDRIVE_APPLYING__ = false;
      }
      downloaded++;
    }

    for (var dr = 0; dr < plan.toDeleteRemote.length; dr++) {
      var delR = plan.toDeleteRemote[dr];
      onStatus('正在清理雲端已刪除媒體：' + delR.name);
      await driveFetch('https://www.googleapis.com/drive/v3/files/' + delR.fileId, { method: 'DELETE' });
      deleted++;
    }

    if (plan.toDeleteLocal.length > 0) {
      window.__ANKI_GDRIVE_APPLYING__ = true;
      try {
        await db.media.bulkDelete(plan.toDeleteLocal.map(function (x) { return x.name; }));
        deleted += plan.toDeleteLocal.length;
      } finally {
        window.__ANKI_GDRIVE_APPLYING__ = false;
      }
    }

    return { uploaded: uploaded, downloaded: downloaded, deleted: deleted };
  }

  async function runGoogleDriveSync(mode, clientId, includeMedia, onStatus) {
    onStatus('正在連線至你的 Google 帳號...');
    await requestAccessToken(clientId);

    // Save a recoverable local auto-backup before modifying local DB
    if (mode !== 'upload' && typeof window.__ANKI_CREATE_AUTO_BACKUP__ === 'function') {
      try {
        onStatus('同步前自動建立本機安全備份...');
        await window.__ANKI_CREATE_AUTO_BACKUP__('Google Drive 同步前安全備份');
      } catch (e) {}
    }

    onStatus('正在定位 Google 雲端硬碟同步資料夾 (' + FOLDER_NAME + ')...');
    var folderId = await ensureSyncFolder();
    var prof = window.__ANKI_PROFILE__ || { id: 'default' };
    var dbFileName = 'anki_db_' + prof.id + '.json';
    var remoteMeta = await findFileInFolder(folderId, dbFileName);

    var cfg = loadCfg();
    var localSnap = await exportLocalSnapshot();
    var remoteSnap = null;
    if (remoteMeta && mode !== 'upload') {
      onStatus('正在從 Google 雲端讀取最新資料庫快照...');
      var dl = await driveFetch('https://www.googleapis.com/drive/v3/files/' + remoteMeta.id + '?alt=media');
      remoteSnap = await dl.json();
    }

    var finalSnap;
    var conflicts = [];
    if (mode === 'upload') {
      finalSnap = localSnap;
      onStatus('正在上傳本機牌組、排程與 FSRS 權重至 Google 雲端...');
      await uploadFile(folderId, remoteMeta ? remoteMeta.id : null, dbFileName, JSON.stringify(finalSnap), 'application/json');
    } else if (mode === 'download') {
      if (!remoteSnap) throw new Error('Google 雲端資料夾中尚未找到此設定檔的備份檔');
      finalSnap = remoteSnap;
      onStatus('正在將雲端資料寫入本機...');
      await applySnapshotToLocal(finalSnap);
    } else {
      onStatus('正在進行雙向智慧合併（含刪除墓碑、衝突偵測與 FSRS 狀態合併）...');
      finalSnap = mergeSyncSnapshots(localSnap, remoteSnap, cfg.lastSyncAt || 0);
      conflicts = (finalSnap._meta && finalSnap._meta.conflicts) || [];
      if (conflicts.length > 0) {
        saveConflicts(loadConflicts().concat(conflicts));
      }
      var cleanToUpload = Object.assign({}, finalSnap);
      delete cleanToUpload._meta;
      await applySnapshotToLocal(cleanToUpload);
      onStatus('正在將合併結果寫回 Google 雲端...');
      await uploadFile(folderId, remoteMeta ? remoteMeta.id : null, dbFileName, JSON.stringify(cleanToUpload), 'application/json');
    }

    var mediaRes = { uploaded: 0, downloaded: 0, deleted: 0 };
    if (includeMedia) {
      var mediaTombs = (finalSnap.tombstones && finalSnap.tombstones.media) || {};
      mediaRes = await syncMediaIncremental(folderId, mode, mediaTombs, onStatus);
    }

    cfg.clientId = clientId;
    cfg.lastSyncAt = Date.now();
    saveCfg(cfg);

    return {
      decks: (finalSnap.decks || []).length,
      notes: (finalSnap.notes || []).length,
      cards: (finalSnap.cards || []).length,
      conflicts: conflicts.length,
      mediaUploaded: mediaRes.uploaded,
      mediaDownloaded: mediaRes.downloaded,
      mediaDeleted: mediaRes.deleted
    };
  }

  // =========================================================================
  // GOOGLE DRIVE SYNC MODAL UI
  // =========================================================================
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function openGoogleDriveSyncModal(openLocalImportCb) {
    var old = document.getElementById('anki-gdrive-sync-modal');
    if (old) old.remove();

    var isDark = document.documentElement.classList.contains('dark');
    var bgWin = isDark ? '#2c2c2c' : '#f0f0f0';
    var bgTitle = isDark ? '#242424' : '#e6e6e6';
    var bgPanel = isDark ? '#323232' : '#ffffff';
    var bgInput = isDark ? '#1e1e1e' : '#ffffff';
    var bgBtn = isDark ? '#3c3c3c' : '#e8e8e8';
    var border = isDark ? '#454545' : '#cccccc';
    var text = isDark ? '#ececec' : '#1a1a1a';
    var muted = isDark ? '#a8a8a8' : '#606060';
    var accent = '#2f65d6';

    var cfg = loadCfg();
    var prefs = window.__ANKI_PREFS__ || {};
    var defaultMediaChecked = prefs.syncAudioImages !== false;
    var prof = window.__ANKI_PROFILE__ || { id: 'default', name: '使用者 1' };
    var lastSyncStr = cfg.lastSyncAt ? new Date(cfg.lastSyncAt).toLocaleString('zh-TW') : '尚未同步';
    var origin = window.location.origin;
    var savedConflicts = loadConflicts();

    var ov = document.createElement('div');
    ov.id = 'anki-gdrive-sync-modal';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10025;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;padding:14px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif;';
    ov.onclick = function (e) { if (e.target === ov) ov.remove(); };

    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:600px;max-height:88vh;background:' + bgWin + ';color:' + text + ';border:1px solid ' + border + ';border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.45);display:flex;flex-direction:column;overflow:hidden;';

    var conflictHtml = savedConflicts.length > 0
      ? '<div style="background:' + bgPanel + ';border:1px solid #f59e0b;border-radius:6px;padding:10px 12px;margin-bottom:12px;font-size:12px;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">' +
            '<strong style="color:#f59e0b;">⚠️ 最近同步衝突紀錄（共 ' + savedConflicts.length + ' 筆）</strong>' +
            '<button type="button" id="gd-clear-conflicts" style="padding:2px 8px;font-size:11px;border-radius:4px;border:1px solid ' + border + ';background:' + bgBtn + ';color:' + text + ';cursor:pointer;">清除紀錄</button>' +
          '</div>' +
          '<div style="color:' + muted + ';max-height:90px;overflow-y:auto;line-height:1.5;">' +
            savedConflicts.slice(-5).reverse().map(function (cf) {
              return '• [' + esc(cf.type) + '] ' + esc(cf.title) + ' — 以' + (cf.winner === 'remote' ? '雲端' : '本機') + '較新版本為主';
            }).join('<br/>') +
          '</div>' +
        '</div>'
      : '';

    win.innerHTML =
      '<div style="padding:10px 14px;background:' + bgTitle + ';border-bottom:1px solid ' + border + ';display:flex;align-items:center;justify-content:space-between;flex-shrink:0;">' +
        '<span style="font-size:13px;font-weight:600;">Google 雲端硬碟個人同步 — ' + esc(prof.name) + '</span>' +
        '<button type="button" id="gd-x" style="border:none;background:transparent;color:' + muted + ';font-size:15px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div style="padding:14px 16px;overflow-y:auto;flex:1;min-height:0;font-size:13px;">' +
        '<div style="background:' + bgPanel + ';border:1px solid ' + border + ';border-radius:6px;padding:12px 14px;margin-bottom:12px;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
            '<strong>連線設定（每位使用者各自同步到自己的 Google Drive）</strong>' +
            '<span style="font-size:11px;color:' + muted + ';">上次同步：' + esc(lastSyncStr) + '</span>' +
          '</div>' +
          '<label style="display:block;font-size:12px;color:' + muted + ';margin-bottom:4px;">Google OAuth 用戶端 ID (Web Client ID)</label>' +
          '<input type="text" id="gd-client-id" placeholder="例如：1234567890-xxxx.apps.googleusercontent.com" value="' + esc(cfg.clientId || '') + '" style="width:100%;padding:6px 10px;font-size:12px;border-radius:5px;border:1px solid ' + border + ';background:' + bgInput + ';color:' + text + ';outline:none;margin-bottom:8px;" />' +
          '<label style="display:flex;align-items:center;gap:8px;font-size:12px;cursor:pointer;">' +
            '<input type="checkbox" id="gd-media" ' + (defaultMediaChecked ? 'checked' : '') + ' style="accent-color:' + accent + ';" />' +
            '<span>同步圖片與音訊媒體檔（支援分頁清單、SHA-256 異動更新與刪除同步）</span>' +
          '</label>' +
          '<details open style="margin-top:8px;font-size:12px;color:' + muted + ';">' +
            '<summary style="cursor:pointer;color:' + accent + ';font-weight:600;">設定教學：4 步驟取得免費 Google OAuth Client ID（含目前網域複製）</summary>' +
            '<ol style="margin:6px 0 0 18px;padding:0;line-height:1.65;">' +
              '<li>前往 <strong>Google Cloud Console</strong> 建立專案並啟用 <strong>Google Drive API</strong>。</li>' +
              '<li>設定「OAuth 同意畫面」（External），在「測試使用者」加入你的 Gmail。</li>' +
              '<li>在「憑證 → 建立憑證 → OAuth 用戶端 ID（網頁應用程式）」的「已授權的 JavaScript 來源」貼入：<br/>' +
                '<code id="gd-origin-code" style="padding:2px 6px;border-radius:4px;background:' + bgInput + ';border:1px solid ' + border + ';">' + esc(origin) + '</code> ' +
                '<button type="button" id="gd-copy-origin" style="padding:2px 8px;font-size:11px;border-radius:4px;border:1px solid ' + border + ';background:' + bgBtn + ';color:' + text + ';cursor:pointer;">複製網域</button></li>' +
              '<li>將產生的 Client ID 貼回上方欄位即可，資料直接存於你的雲端 <code>' + FOLDER_NAME + '</code> 資料夾。</li>' +
            '</ol>' +
            '<div style="margin-top:8px;padding:7px 9px;border-radius:5px;border:1px solid ' + border + ';background:' + bgInput + ';font-size:11px;line-height:1.5;">' +
              '<strong>同步機制說明：</strong>已內建刪除墓碑（避免已刪卡片復活）、雙向衝突偵測、FSRS 狀態／19 項權重同步與同步前本機自動備份。因 AnkiWeb 為官方私有協議，若需與桌面 Anki 交換排程請使用 <code>.apkg</code> / <code>.colpkg</code>。' +
            '</div>' +
          '</details>' +
        '</div>' +
        conflictHtml +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:12px;">' +
          '<button type="button" data-gd-mode="merge" style="padding:9px 12px;font-size:13px;font-weight:600;border-radius:6px;border:none;background:' + accent + ';color:#fff;cursor:pointer;">🔄 智慧雙向同步</button>' +
          '<button type="button" data-gd-mode="upload" style="padding:9px 12px;font-size:12px;border-radius:6px;border:1px solid ' + border + ';background:' + bgBtn + ';color:' + text + ';cursor:pointer;">⬆️ 上傳覆蓋雲端</button>' +
          '<button type="button" data-gd-mode="download" style="padding:9px 12px;font-size:12px;border-radius:6px;border:1px solid ' + border + ';background:' + bgBtn + ';color:' + text + ';cursor:pointer;">⬇️ 下載覆蓋本機</button>' +
        '</div>' +
        '<div id="gd-status" style="padding:10px 12px;border-radius:6px;background:' + bgPanel + ';border:1px solid ' + border + ';font-size:12px;color:' + muted + ';min-height:40px;">選擇上方同步模式以開始，或使用下方本機快照備份。</div>' +
      '</div>' +
      '<div style="padding:10px 16px;background:' + bgTitle + ';border-top:1px solid ' + border + ';display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;flex-shrink:0;">' +
        '<div style="display:flex;gap:6px;">' +
          '<button type="button" id="gd-export-json" style="padding:5px 12px;font-size:12px;border-radius:5px;border:1px solid ' + border + ';background:' + bgBtn + ';color:' + text + ';cursor:pointer;">下載 JSON 同步包</button>' +
          '<button type="button" id="gd-import-apkg" style="padding:5px 12px;font-size:12px;border-radius:5px;border:1px solid ' + border + ';background:' + bgBtn + ';color:' + text + ';cursor:pointer;">匯入本機 .apkg</button>' +
        '</div>' +
        '<button type="button" id="gd-close" style="padding:5px 16px;font-size:13px;border-radius:5px;border:1px solid ' + border + ';background:' + bgBtn + ';color:' + text + ';cursor:pointer;">關閉</button>' +
      '</div>';

    ov.appendChild(win);
    document.body.appendChild(ov);

    var statusEl = win.querySelector('#gd-status');
    function setStatus(msg, isErr) {
      statusEl.style.color = isErr ? '#ef4444' : text;
      statusEl.textContent = msg;
    }

    var clearConfBtn = win.querySelector('#gd-clear-conflicts');
    if (clearConfBtn) {
      clearConfBtn.onclick = function () {
        saveConflicts([]);
        openGoogleDriveSyncModal(openLocalImportCb);
      };
    }

    var copyOriginBtn = win.querySelector('#gd-copy-origin');
    if (copyOriginBtn) {
      copyOriginBtn.onclick = function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(origin).then(function () {
            setStatus('已複製目前網域：' + origin + '，請貼到 Google Cloud Console 的「已授權的 JavaScript 來源」。', false);
          }).catch(function () {});
        }
      };
    }

    win.querySelector('#gd-x').onclick = function () { ov.remove(); };
    win.querySelector('#gd-close').onclick = function () { ov.remove(); };
    win.querySelector('#gd-import-apkg').onclick = function () {
      ov.remove();
      if (typeof openLocalImportCb === 'function') openLocalImportCb();
    };
    win.querySelector('#gd-export-json').onclick = async function () {
      var snap = await exportLocalSnapshot();
      var blob = new Blob([JSON.stringify(snap)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'anki_sync_' + prof.id + '_' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setStatus('已下載本機 JSON 同步快照（含 FSRS 權重、狀態與刪除墓碑）。');
    };

    win.querySelectorAll('[data-gd-mode]').forEach(function (btn) {
      btn.onclick = async function () {
        var cid = (win.querySelector('#gd-client-id').value || '').trim();
        if (!cid) {
          setStatus('請先填入 Google OAuth Web Client ID（可展開上方 4 步驟說明取得）。', true);
          win.querySelector('#gd-client-id').focus();
          return;
        }
        var incMedia = win.querySelector('#gd-media').checked;
        var mode = btn.getAttribute('data-gd-mode');
        try {
          var res = await runGoogleDriveSync(mode, cid, incMedia, function (m) { setStatus(m, false); });
          var confNote = res.conflicts > 0 ? '（偵測到 ' + res.conflicts + ' 筆同時修改衝突，已保留較新版並留存紀錄）' : '';
          setStatus('✅ 同步完成！共 ' + res.decks + ' 個牌組、' + res.notes + ' 則筆記、' + res.cards + ' 張卡片（媒體上傳 ' + res.mediaUploaded + ' / 下載 ' + res.mediaDownloaded + ' / 清理 ' + res.mediaDeleted + '）' + confNote + '。即將重新整理...', false);
          setTimeout(function () { window.location.reload(); }, 1400);
        } catch (err) {
          setStatus('❌ ' + (err && err.message ? err.message : String(err)), true);
        }
      };
    });
  }

  window.__ANKI_OPEN_GDRIVE_SYNC__ = openGoogleDriveSyncModal;
})();
