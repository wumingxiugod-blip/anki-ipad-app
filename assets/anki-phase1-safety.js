(function () {
  'use strict';

  // =========================================================================
  // PURE HELPERS (Testable in Node.js via module.exports)
  // =========================================================================
  function formatByteSize(bytes) {
    var n = Number(bytes || 0);
    if (!isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return Math.round(n) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function computeSnapshotSizeBytes(snap) {
    if (!snap || typeof snap !== 'object') return 0;
    try {
      var json = JSON.stringify(snap);
      return json ? json.length : 0;
    } catch (e) {
      return 0;
    }
  }

  function computeSpaFallbackRedirect(urlLike) {
    if (!urlLike) return null;
    var hostname = String(urlLike.hostname || '');
    var pathname = String(urlLike.pathname || '/');
    var search = String(urlLike.search || '');
    var hash = String(urlLike.hash || '');
    var origin = String(urlLike.origin || '');
    var isGhPages = /\.github\.io$/i.test(hostname);
    var segs = pathname.split('/').filter(Boolean);
    var keep = isGhPages && segs.length > 0 ? 1 : 0;
    var base = '/' + segs.slice(0, keep).join('/') + (keep > 0 ? '/' : '');
    var rest = segs.slice(keep).join('/');
    if (!rest || /\.(js|css|wasm|png|svg|woff2?|json|ico|map)$/i.test(rest)) {
      return null;
    }
    return origin + base + '?anki_spa_path=' + encodeURIComponent('/' + rest + search) + hash;
  }

  function shouldUseShareSheet(env) {
    var e = env || {};
    var hasShareApi = typeof e.share === 'function' && typeof e.canShare === 'function';
    if (!hasShareApi) return false;
    if (e.canShareFiles === false) return false;
    if (e.forceShareSheet) return true;
    var isStandalone = Boolean(e.standalone);
    var isIos = Boolean(e.isIos);
    return isStandalone && isIos;
  }

  function classifyDbHealthError(err) {
    var name = String((err && err.name) || '');
    var msg = String((err && (err.message || err.toString && err.toString())) || err || '');
    var lower = (name + ' ' + msg).toLowerCase();
    var isQuotaExceeded = name === 'QuotaExceededError' || /quota|storage.*full|disk.*full|exceeded/i.test(lower);
    var isDbFailure =
      !isQuotaExceeded &&
      (
        name === 'OpenFailedError' ||
        name === 'DatabaseClosedError' ||
        name === 'VersionError' ||
        name === 'InvalidStateError' ||
        name === 'UnknownError' ||
        /indexeddb.*(open|corrupt|backing store|internal error|version|blocked|closed)/i.test(lower) ||
        /backing store|corrupt|unable to open database|idbfactory/i.test(lower)
      );
    return {
      isDbFailure: isDbFailure,
      isQuotaExceeded: isQuotaExceeded,
      code: name || (isQuotaExceeded ? 'QuotaExceededError' : isDbFailure ? 'IndexedDBError' : 'UnknownError'),
      summary: msg.slice(0, 260)
    };
  }

  function buildScopedExportSubset(allCards, allDecks, selectedNoteIds) {
    var noteSet = new Set((Array.isArray(selectedNoteIds) ? selectedNoteIds : []).map(Number));
    var cards = (Array.isArray(allCards) ? allCards : []).filter(function (c) {
      return c && noteSet.has(Number(c.nid));
    });
    var neededDeckIds = new Set();
    cards.forEach(function (c) {
      var targetDid = c.odid != null ? Number(c.odid) : Number(c.did);
      if (isFinite(targetDid)) neededDeckIds.add(targetDid);
    });
    var decks = (Array.isArray(allDecks) ? allDecks : []).filter(function (d) {
      return d && !d.isFiltered && neededDeckIds.has(Number(d.id));
    });
    return {
      cards: cards,
      decks: decks,
      noteCount: noteSet.size,
      cardCount: cards.length
    };
  }

  function isTrackableExportBlob(blob) {
    if (!blob || typeof blob !== 'object') return false;
    var mime = String(blob.type || '').toLowerCase().split(';')[0].trim();
    if (/^(image|audio|video|font)\//.test(mime)) return false;
    if (!mime) return true;
    return (
      mime === 'application/octet-stream' ||
      mime === 'application/zip' ||
      mime === 'application/x-zip-compressed' ||
      mime === 'application/json' ||
      mime === 'text/csv' ||
      mime === 'text/plain' ||
      mime === 'application/pdf'
    );
  }

  /**
   * Pure export-blob TTL registry with Share Sheet pin protection (Q3):
   * - Unpinned export blobs expire after ttlMs (default 30s) or LRU eviction past maxEntries.
   * - Blobs pinned via retain(url) (while Share/Save Sheet is open) are NEVER pruned by TTL
   *   or revoked early even after 1+ minute, until release(url) is called on sheet close.
   */
  function createExportBlobRegistry(opts) {
    var cfg = opts || {};
    var ttlMs = Math.max(1000, Number(cfg.ttlMs != null ? cfg.ttlMs : 30000));
    var maxEntries = Math.max(1, Number(cfg.maxEntries != null ? cfg.maxEntries : 8));
    var onRevoke = typeof cfg.onRevoke === 'function' ? cfg.onRevoke : function () {};
    var entries = new Map();
    var retained = new Set();

    function prune(nowMs) {
      var now = Number(nowMs != null ? nowMs : Date.now());
      entries.forEach(function (entry, key) {
        if (!retained.has(key) && now - entry.createdAt > ttlMs) {
          entries.delete(key);
        }
      });
      if (entries.size > maxEntries) {
        var keys = Array.from(entries.keys());
        for (var i = 0; i < keys.length && entries.size > maxEntries; i++) {
          if (!retained.has(keys[i])) {
            entries.delete(keys[i]);
          }
        }
      }
    }

    return {
      track: function (url, blob, nowMs) {
        if (!url || !blob) return false;
        var now = Number(nowMs != null ? nowMs : Date.now());
        prune(now);
        entries.set(url, { blob: blob, createdAt: now });
        return true;
      },
      get: function (url) {
        var entry = entries.get(url);
        return entry ? entry.blob : null;
      },
      retain: function (url) {
        if (url) retained.add(url);
      },
      isRetained: function (url) {
        return Boolean(url && retained.has(url));
      },
      release: function (url) {
        if (!url) return;
        retained.delete(url);
        entries.delete(url);
        try { onRevoke(url); } catch (e) {}
      },
      revoke: function (url) {
        if (!url) return false;
        if (retained.has(url)) {
          // Deferred until Share Sheet closes so user can still share after 1+ minute
          return false;
        }
        entries.delete(url);
        try { onRevoke(url); } catch (e) {}
        return true;
      },
      prune: prune,
      size: function () { return entries.size; }
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      formatByteSize: formatByteSize,
      computeSnapshotSizeBytes: computeSnapshotSizeBytes,
      computeSpaFallbackRedirect: computeSpaFallbackRedirect,
      shouldUseShareSheet: shouldUseShareSheet,
      classifyDbHealthError: classifyDbHealthError,
      buildScopedExportSubset: buildScopedExportSubset,
      isTrackableExportBlob: isTrackableExportBlob,
      createExportBlobRegistry: createExportBlobRegistry
    };
    return;
  }

  // =========================================================================
  // BROWSER RUNTIME HELPERS
  // =========================================================================
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function theme() {
    var isDark = document.documentElement.classList.contains('dark');
    return {
      isDark: isDark,
      bgWin: isDark ? '#2c2c2e' : '#f5f5f7',
      bgPanel: isDark ? '#232325' : '#ffffff',
      bgTitle: isDark ? '#323234' : '#e6e6e8',
      bgBtn: isDark ? '#3c3c3e' : '#e8e8ea',
      border: isDark ? '#454547' : '#cccccc',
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
      el.style.cssText = 'position:fixed;bottom:76px;left:50%;transform:translateX(-50%);background:#1f2328;color:#fff;font-size:12px;padding:7px 14px;border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,0.35);z-index:10080;transition:opacity 0.15s;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC",sans-serif;';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.style.opacity = '0'; }, 3200);
  }

  function isStandaloneIos() {
    var standalone = Boolean(
      window.navigator.standalone === true ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    );
    var ua = navigator.userAgent || '';
    var isIos = /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    return { standalone: standalone, isIos: isIos };
  }

  // =========================================================================
  // 1.4A: RESTORE SPA PATH FROM 404.html REDIRECT
  // =========================================================================
  (function restoreSpaRedirectPath() {
    try {
      var sp = new URLSearchParams(window.location.search);
      var spaPath = sp.get('anki_spa_path');
      if (!spaPath) return;
      sp.delete('anki_spa_path');
      var remaining = sp.toString();
      var baseDir = window.location.pathname.replace(/\/index\.html$/i, '/');
      if (!baseDir.endsWith('/')) baseDir += '/';
      var cleanUrl = baseDir + (remaining ? '?' + remaining : '') + (window.location.hash || '');
      window.history.replaceState(null, document.title, cleanUrl);
    } catch (e) {}
  })();

  // =========================================================================
  // 1.4B: SERVICE WORKER ATOMIC UPDATE BANNER & CACHE MANAGEMENT
  // =========================================================================
  var waitingWorkerRef = null;
  var reloadingForUpdate = false;

  function showSwUpdateBanner(worker) {
    if (worker) waitingWorkerRef = worker;
    if (document.getElementById('anki-sw-update-banner')) return;
    var c = theme();
    var bar = document.createElement('div');
    bar.id = 'anki-sw-update-banner';
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:10075;display:flex;align-items:center;gap:10px;padding:9px 14px;border-radius:10px;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.accent + ';box-shadow:0 10px 28px rgba(0,0,0,0.4);font-size:13px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC",sans-serif;max-width:calc(100vw - 24px);';
    bar.innerHTML =
      '<span style="font-weight:600;">🆕 有新版本可用，點此更新</span>' +
      '<button type="button" id="anki-sw-apply-btn" style="padding:5px 12px;font-size:12px;font-weight:600;border-radius:6px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;white-space:nowrap;">立即更新</button>' +
      '<button type="button" id="anki-sw-dismiss-btn" aria-label="稍後更新" style="border:none;background:transparent;color:' + c.muted + ';cursor:pointer;font-size:14px;padding:2px 4px;">✕</button>';
    document.body.appendChild(bar);
    bar.querySelector('#anki-sw-apply-btn').onclick = function () {
      applyWaitingUpdate();
    };
    bar.querySelector('#anki-sw-dismiss-btn').onclick = function () {
      bar.remove();
    };
  }

  function applyWaitingUpdate() {
    if (waitingWorkerRef) {
      try {
        waitingWorkerRef.postMessage({ type: 'SKIP_WAITING' });
        toast('正在套用新版本並重新載入...');
        return true;
      } catch (e) {}
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistration().then(function (reg) {
        if (reg && reg.waiting) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        } else {
          window.location.reload();
        }
      }).catch(function () { window.location.reload(); });
    }
    return false;
  }

  async function queryActiveSwVersion() {
    var fallback = window.__ANKI_BUILD_META__ || {
      appVersion: '22.0',
      swCacheName: 'anki-ipad-v22',
      buildTime: '未知',
      precacheCount: 0
    };
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) {
      return Object.assign({ source: 'build-meta', hasWaitingUpdate: Boolean(waitingWorkerRef) }, fallback);
    }
    try {
      var info = await new Promise(function (resolve) {
        var settled = false;
        var timer = setTimeout(function () {
          if (!settled) { settled = true; resolve(null); }
        }, 900);
        try {
          var ch = new MessageChannel();
          ch.port1.onmessage = function (ev) {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(ev.data || null);
            }
          };
          navigator.serviceWorker.controller.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
        } catch (e) {
          if (!settled) { settled = true; clearTimeout(timer); resolve(null); }
        }
      });
      if (info && info.cacheName) {
        return {
          appVersion: info.appVersion || fallback.appVersion,
          swCacheName: info.cacheName,
          buildTime: info.buildTime || fallback.buildTime,
          precacheCount: info.precacheCount || fallback.precacheCount,
          source: 'service-worker',
          hasWaitingUpdate: Boolean(waitingWorkerRef)
        };
      }
    } catch (e) {}
    return Object.assign({ source: 'build-meta', hasWaitingUpdate: Boolean(waitingWorkerRef) }, fallback);
  }

  async function checkForUpdate() {
    if (!('serviceWorker' in navigator)) {
      toast('此瀏覽器不支援 Service Worker');
      return { status: 'unsupported' };
    }
    try {
      var reg = await navigator.serviceWorker.getRegistration();
      if (!reg) {
        reg = await navigator.serviceWorker.register('./sw.js');
      }
      await reg.update();
      if (reg.waiting) {
        showSwUpdateBanner(reg.waiting);
        return { status: 'update-available' };
      }
      if (reg.installing) {
        toast('正在背景下載新版本快取...');
        return { status: 'installing' };
      }
      toast('目前已是最新版本');
      return { status: 'up-to-date' };
    } catch (err) {
      toast('檢查更新失敗（目前可能處於離線模式）');
      return { status: 'error', error: err && err.message ? err.message : String(err) };
    }
  }

  async function clearCacheAndReload() {
    var ok = window.confirm('確定要清除所有離線程式快取並重新載入嗎？\n\n您的卡片、排程與媒體資料保存在 IndexedDB，不會受到影響。');
    if (!ok) return false;
    try {
      if ('caches' in window) {
        var keys = await caches.keys();
        await Promise.all(keys.map(function (k) { return caches.delete(k); }));
      }
      if ('serviceWorker' in navigator) {
        var regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(function (r) { return r.unregister(); }));
      }
    } catch (e) {}
    window.location.reload();
    return true;
  }

  function attachSwLifecycleMonitor() {
    if (!('serviceWorker' in navigator)) return;
    var hadControllerAtBoot = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadControllerAtBoot) {
        hadControllerAtBoot = true;
        return;
      }
      if (reloadingForUpdate) return;
      reloadingForUpdate = true;
      window.location.reload();
    });

    function wireRegistration(reg) {
      if (!reg || reg.__ankiWired) return;
      reg.__ankiWired = true;
      if (reg.waiting && navigator.serviceWorker.controller) {
        showSwUpdateBanner(reg.waiting);
      }
      reg.addEventListener('updatefound', function () {
        var nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', function () {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            showSwUpdateBanner(nw);
          }
        });
      });
    }

    var tries = 0;
    var poll = setInterval(function () {
      navigator.serviceWorker.getRegistration().then(function (reg) {
        if (reg) {
          wireRegistration(reg);
          clearInterval(poll);
        } else if (++tries > 20) {
          clearInterval(poll);
        }
      }).catch(function () {
        if (++tries > 20) clearInterval(poll);
      });
    }, 350);
  }

  // =========================================================================
  // 1.1: iPad STANDALONE BLOB DOWNLOAD INTERCEPTOR + USER-GESTURE SHARE SHEET
  // Does NOT modify compressed bundle Ni; intercepts <a download href="blob:...">
  // =========================================================================
  var MAX_TRACKED_EXPORTS = 8;
  var EXPORT_BLOB_TTL_MS = 30000;
  var origCreateObjectURL = URL.createObjectURL.bind(URL);
  var origRevokeObjectURL = URL.revokeObjectURL.bind(URL);
  var origAnchorClick = HTMLAnchorElement.prototype.click;
  var activeShareSheetCleanup = null;

  var exportBlobRegistry = createExportBlobRegistry({
    ttlMs: EXPORT_BLOB_TTL_MS,
    maxEntries: MAX_TRACKED_EXPORTS,
    onRevoke: function (url) {
      try { origRevokeObjectURL(url); } catch (e) {}
    }
  });

  // Periodic sweep only evicts unpinned export blobs older than 30s; active Share Sheets stay valid indefinitely
  var idlePruneTimer = setInterval(function () {
    exportBlobRegistry.prune(Date.now());
  }, 15000);
  if (idlePruneTimer && typeof idlePruneTimer.unref === 'function') idlePruneTimer.unref();

  URL.createObjectURL = function (obj) {
    var url = origCreateObjectURL(obj);
    try {
      // Rule 5: NEVER retain general card review image/audio/video blobs in RAM.
      // Only briefly track export-eligible blobs, evicted on revokeObjectURL or 30s TTL / max-8 cap.
      if (obj instanceof Blob && isTrackableExportBlob(obj)) {
        exportBlobRegistry.track(url, obj, Date.now());
      }
    } catch (e) {}
    return url;
  };

  URL.revokeObjectURL = function (url) {
    if (exportBlobRegistry.isRetained(url)) {
      return;
    }
    exportBlobRegistry.revoke(url);
  };

  function triggerNativeDownload(blob, filename) {
    var u = origCreateObjectURL(blob);
    var a = document.createElement('a');
    a.href = u;
    a.download = filename;
    document.body.appendChild(a);
    origAnchorClick.call(a);
    document.body.removeChild(a);
    setTimeout(function () { origRevokeObjectURL(u); }, 60000);
  }

  function showShareOrSaveSheet(blob, filename, trackedUrl) {
    if (typeof activeShareSheetCleanup === 'function') {
      activeShareSheetCleanup();
      activeShareSheetCleanup = null;
    }
    var old = document.getElementById('anki-share-save-sheet');
    if (old) old.remove();
    if (trackedUrl) exportBlobRegistry.retain(trackedUrl);

    var c = theme();
    var ov = document.createElement('div');
    ov.id = 'anki-share-save-sheet';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.style.cssText = 'position:fixed;inset:0;z-index:10070;background:rgba(0,0,0,0.62);display:flex;align-items:center;justify-content:center;padding:16px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC",sans-serif;';

    var cleaned = false;
    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      if (activeShareSheetCleanup === cleanup) activeShareSheetCleanup = null;
      ov.remove();
      if (trackedUrl) {
        exportBlobRegistry.release(trackedUrl);
      }
    }
    activeShareSheetCleanup = cleanup;

    ov.onclick = function (e) { if (e.target === ov) cleanup(); };

    var fileObj = null;
    try {
      fileObj = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
    } catch (e) {}
    var canUseShare = Boolean(
      fileObj &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      (function () { try { return navigator.canShare({ files: [fileObj] }); } catch (e) { return false; } })()
    );

    var card = document.createElement('div');
    card.style.cssText = 'width:100%;max-width:420px;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,0.45);overflow:hidden;';
    card.innerHTML =
      '<div style="padding:12px 16px;background:' + c.bgTitle + ';border-bottom:1px solid ' + c.border + ';display:flex;justify-content:space-between;align-items:center;">' +
        '<strong style="font-size:14px;">📦 檔案已打包完成</strong>' +
        '<button type="button" id="ss-close-x" aria-label="關閉" style="border:none;background:transparent;color:' + c.muted + ';font-size:16px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div style="padding:16px;display:flex;flex-direction:column;gap:12px;font-size:13px;">' +
        '<div style="padding:10px 12px;border-radius:8px;background:' + c.bgPanel + ';border:1px solid ' + c.border + ';word-break:break-all;">' +
          '<div style="font-weight:600;margin-bottom:4px;">' + esc(filename) + '</div>' +
          '<div style="font-size:12px;color:' + c.muted + ';">檔案大小：' + esc(formatByteSize(blob.size)) + '</div>' +
        '</div>' +
        '<div style="font-size:12px;color:' + c.muted + ';line-height:1.5;">在 iPad 主畫面模式中，請點擊下方按鈕透過系統分享選單選擇「儲存到檔案」，以確保長時間打包後仍可順利存檔。</div>' +
        '<div id="ss-err" style="display:none;font-size:12px;color:#ef4444;"></div>' +
        '<div style="display:flex;flex-direction:column;gap:8px;">' +
          (canUseShare
            ? '<button type="button" id="ss-share-btn" style="width:100%;padding:10px 14px;font-size:14px;font-weight:600;border-radius:8px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">📤 分享 / 存至「檔案」App</button>'
            : '') +
          '<button type="button" id="ss-dl-btn" style="width:100%;padding:9px 14px;font-size:13px;font-weight:500;border-radius:8px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">⬇️ 直接下載</button>' +
        '</div>' +
      '</div>';

    ov.appendChild(card);
    document.body.appendChild(ov);

    card.querySelector('#ss-close-x').onclick = cleanup;
    card.querySelector('#ss-dl-btn').onclick = function () {
      triggerNativeDownload(blob, filename);
      toast('已開始下載 ' + filename);
      cleanup();
    };
    var shareBtn = card.querySelector('#ss-share-btn');
    if (shareBtn && fileObj) {
      shareBtn.onclick = async function () {
        var errEl = card.querySelector('#ss-err');
        try {
          await navigator.share({ files: [fileObj], title: filename });
          toast('✅ 已透過系統分享儲存 ' + filename);
          cleanup();
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          if (errEl) {
            errEl.textContent = '分享失敗（' + (err && err.message ? err.message : err) + '），可改按「直接下載」。';
            errEl.style.display = 'block';
          }
        }
      };
    }
  }

  function canShareBlobAsFile(blob, filename) {
    try {
      if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
      var f = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
      return Boolean(navigator.canShare({ files: [f] }));
    } catch (e) {
      return false;
    }
  }

  HTMLAnchorElement.prototype.click = function () {
    try {
      var dlName = this.getAttribute('download') || this.download;
      var href = this.getAttribute('href') || this.href || '';
      if (dlName && href.indexOf('blob:') === 0) {
        if (window.__ANKI_EXPORT_OVERRIDE_FILENAME__) {
          dlName = String(window.__ANKI_EXPORT_OVERRIDE_FILENAME__);
          window.__ANKI_EXPORT_OVERRIDE_FILENAME__ = null;
          this.download = dlName;
        }
        var blob = exportBlobRegistry.get(href);
        if (blob) {
          var env = isStandaloneIos();
          var canShareFiles = canShareBlobAsFile(blob, dlName);
          var useSheet = shouldUseShareSheet({
            standalone: env.standalone,
            isIos: env.isIos,
            forceShareSheet: Boolean(window.__ANKI_FORCE_SHARE_SHEET__),
            share: navigator.share,
            canShare: navigator.canShare,
            canShareFiles: canShareFiles
          });
          if (useSheet) {
            showShareOrSaveSheet(blob, dlName, href);
            return;
          }
        }
      }
    } catch (e) {}
    return origAnchorClick.apply(this, arguments);
  };

  function saveOrShareBlob(blob, filename) {
    var env = isStandaloneIos();
    var canShareFiles = canShareBlobAsFile(blob, filename);
    var useSheet = shouldUseShareSheet({
      standalone: env.standalone,
      isIos: env.isIos,
      forceShareSheet: Boolean(window.__ANKI_FORCE_SHARE_SHEET__),
      share: navigator.share,
      canShare: navigator.canShare,
      canShareFiles: canShareFiles
    });
    if (useSheet) {
      showShareOrSaveSheet(blob, filename, null);
      return;
    }
    triggerNativeDownload(blob, filename);
  }

  // =========================================================================
  // 1.2: DESTRUCTIVE OPERATION AUTO-SNAPSHOT WRAPPERS (Import / Delete Deck)
  // =========================================================================
  var lastImportSnapshotAt = 0;

  async function runPreDestructiveSnapshot(reason, includeMedia) {
    if (typeof window.__ANKI_CREATE_AUTO_BACKUP__ !== 'function') return { ok: true, skipped: true };
    try {
      var res = await window.__ANKI_CREATE_AUTO_BACKUP__(reason, { includeMedia: Boolean(includeMedia) });
      if (res && res.quotaExceeded) {
        var proceed = window.confirm(
          '⚠️ 本機空間不足，無法自動建立含媒體的安全快照。\n\n建議先按「取消」，前往「備份防護」手動下載完整備份後再操作。\n確定仍要繼續嗎？'
        );
        return { ok: proceed, quotaExceeded: true, cancelled: !proceed };
      }
      return { ok: true, entry: res };
    } catch (err) {
      var info = classifyDbHealthError(err);
      if (info.isQuotaExceeded) {
        var okProceed = window.confirm(
          '⚠️ 本機儲存空間不足，無法建立安全快照。\n建議先匯出備份再繼續。確定仍要繼續操作嗎？'
        );
        return { ok: okProceed, quotaExceeded: true, cancelled: !okProceed };
      }
      return { ok: true, error: err };
    }
  }

  function wrapDestructiveDbAndImportHooks() {
    var db = window.__ANKI_DB__;
    if (db && db.decks && !db.decks.__ankiPhase1DeleteWrapped) {
      db.decks.__ankiPhase1DeleteWrapped = true;
      var origDeckDelete = db.decks.delete.bind(db.decks);
      db.decks.delete = async function (key) {
        if (!window.__ANKI_UNDO_SUSPENDED__ && !window.__ANKI_GDRIVE_APPLYING__) {
          var guard = await runPreDestructiveSnapshot('刪除牌組前自動快照（含媒體）', true);
          if (guard && guard.cancelled) {
            throw new Error('已取消刪除牌組（請先手動匯出備份）');
          }
        }
        return origDeckDelete(key);
      };
      var origDeckBulkDelete = db.decks.bulkDelete.bind(db.decks);
      db.decks.bulkDelete = async function (keys) {
        if (!window.__ANKI_UNDO_SUSPENDED__ && !window.__ANKI_GDRIVE_APPLYING__ && Array.isArray(keys) && keys.length > 0) {
          var guard = await runPreDestructiveSnapshot('批次刪除牌組前自動快照（含媒體）', true);
          if (guard && guard.cancelled) {
            throw new Error('已取消批次刪除牌組（請先手動匯出備份）');
          }
        }
        return origDeckBulkDelete(keys);
      };
    }

    if (db && db.models && !db.models.__ankiPhase1DeleteWrapped) {
      db.models.__ankiPhase1DeleteWrapped = true;
      var origModelDelete = db.models.delete.bind(db.models);
      db.models.delete = async function (key) {
        if (!window.__ANKI_UNDO_SUSPENDED__ && !window.__ANKI_GDRIVE_APPLYING__) {
          await runPreDestructiveSnapshot('刪除筆記類型前自動快照', false);
        }
        return origModelDelete(key);
      };
    }

    if (typeof window.__ANKI_IMPORT_APKG__ === 'function' && !window.__ANKI_IMPORT_APKG__.__ankiPhase1Wrapped) {
      var origImport = window.__ANKI_IMPORT_APKG__;
      var wrappedImport = async function (file, onProgress) {
        // 1.3: Basic ZIP header check to avoid cryptic errors or crashes on invalid files
        if (file && typeof file.slice === 'function') {
          try {
            var headBuf = await file.slice(0, 4).arrayBuffer();
            var h = new Uint8Array(headBuf);
            var isZip = h.length >= 2 && h[0] === 0x50 && h[1] === 0x4b;
            if (!isZip) {
              throw new Error('檔案格式無效：所選檔案不是標準的 .apkg / .colpkg（ZIP 封裝檔），請確認檔案未損毀。');
            }
          } catch (ve) {
            if (ve && /檔案格式無效/.test(ve.message || '')) throw ve;
          }
        }

        // 1.3: Proactive large-file quota check (> 80 MB)
        if (file && Number(file.size || 0) > 80 * 1024 * 1024) {
          try {
            if (navigator.storage && typeof navigator.storage.estimate === 'function') {
              var est = await navigator.storage.estimate();
              var avail = Number(est.quota || 0) - Number(est.usage || 0);
              if (avail > 0 && file.size * 2.5 > avail) {
                var cont = window.confirm(
                  '⚠️ 匯入檔案較大（' + formatByteSize(file.size) + '），本機剩餘估算空間為 ' + formatByteSize(avail) + '。\n解壓過程可能因記憶體或空間不足失敗。建議先匯出備份，是否仍要繼續匯入？'
                );
                if (!cont) throw new Error('已取消大型檔案匯入');
              }
            }
          } catch (qe) {
            if (qe && /已取消/.test(qe.message || '')) throw qe;
          }
        }

        // 1.2: Auto-snapshot before import (metadata-only by default, deduplicated within 15s)
        var now = Date.now();
        if (now - lastImportSnapshotAt > 15000) {
          lastImportSnapshotAt = now;
          try {
            if (typeof onProgress === 'function') onProgress({ stage: '匯入前建立本機安全快照...', percent: 3 });
            await runPreDestructiveSnapshot('匯入 .apkg/.colpkg 前自動快照', false);
          } catch (e) {}
        }

        try {
          var importResult = await origImport.apply(this, arguments);
          var notesParts = [];
          if (importResult && Number(importResult.restoredFilteredCount) > 0) {
            notesParts.push(importResult.restoredFilteredCount + ' 張條件牌組內的卡片已還原到原牌組');
          }
          if (importResult && Number(importResult.lostDeckCardCount) > 0) {
            notesParts.push(importResult.lostDeckCardCount + ' 張卡片原牌組遺失，已放入「匯入的遺失卡片」');
          }
          if (notesParts.length > 0) {
            toast('ℹ️ ' + notesParts.join('；'));
          }
          return importResult;
        } catch (err) {
          var cls = classifyDbHealthError(err);
          if (cls.isQuotaExceeded) {
            throw new Error('匯入失敗：本機儲存空間不足（QuotaExceededError），請清除未用媒體或釋放裝置空間後重試。');
          }
          if (/out of memory|allocation failed|memory/i.test(String(err && err.message || err))) {
            throw new Error('匯入失敗：檔案過大導致瀏覽器記憶體不足，建議在桌面版 Anki 拆分為較小牌組後再匯入。');
          }
          throw err;
        }
      };
      wrappedImport.__ankiPhase1Wrapped = true;
      window.__ANKI_IMPORT_APKG__ = wrappedImport;
    }
  }

  // =========================================================================
  // 1.2: INDEXEDDB CORRUPTION / OPEN-FAILURE RESCUE SCREEN
  // Never overwrites or deletes any existing database!
  // =========================================================================
  async function salvageRawIndexedDbAndStorage() {
    var out = {
      salvagedAt: new Date().toISOString(),
      note: 'Emergency raw salvage export (read-only; original IndexedDB was NOT modified)',
      localStorage: {},
      databases: {}
    };
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && /anki/i.test(k)) {
          out.localStorage[k] = localStorage.getItem(k);
        }
      }
    } catch (e) {}

    var candidateDbNames = ['AnkiIpadDB', 'AnkiDatabase'];
    try {
      if (window.__ANKI_DB__ && window.__ANKI_DB__.name && candidateDbNames.indexOf(window.__ANKI_DB__.name) === -1) {
        candidateDbNames.unshift(window.__ANKI_DB__.name);
      }
      if (typeof indexedDB.databases === 'function') {
        var list = await indexedDB.databases();
        (list || []).forEach(function (info) {
          if (info && info.name && candidateDbNames.indexOf(info.name) === -1 && info.name !== 'AnkiAutoBackupsDB') {
            candidateDbNames.push(info.name);
          }
        });
      }
    } catch (e) {}

    for (var d = 0; d < candidateDbNames.length; d++) {
      var dbName = candidateDbNames[d];
      try {
        var dump = await new Promise(function (resolve) {
          var req = indexedDB.open(dbName);
          req.onerror = function () { resolve({ error: String(req.error || 'open failed') }); };
          req.onblocked = function () { resolve({ error: 'blocked' }); };
          req.onsuccess = function () {
            var idb = req.result;
            var storeNames = Array.from(idb.objectStoreNames || []);
            if (storeNames.length === 0) {
              idb.close();
              resolve({ stores: {} });
              return;
            }
            var storesOut = {};
            var idx = 0;
            function readNext() {
              if (idx >= storeNames.length) {
                idb.close();
                resolve({ version: idb.version, stores: storesOut });
                return;
              }
              var sName = storeNames[idx++];
              if (sName === 'media') {
                storesOut[sName] = '[skipped binary media blobs in raw salvage]';
                readNext();
                return;
              }
              try {
                var tx = idb.transaction(sName, 'readonly');
                var g = tx.objectStore(sName).getAll();
                g.onsuccess = function () { storesOut[sName] = g.result || []; readNext(); };
                g.onerror = function () { storesOut[sName] = { error: String(g.error) }; readNext(); };
              } catch (se) {
                storesOut[sName] = { error: String(se) };
                readNext();
              }
            }
            readNext();
          };
        });
        out.databases[dbName] = dump;
      } catch (e) {
        out.databases[dbName] = { error: String(e) };
      }
    }
    return out;
  }

  async function showDbRescueScreen(err) {
    if (document.getElementById('anki-db-rescue-screen')) return;
    var errInfo = classifyDbHealthError(err);
    var c = theme();
    var backups = [];
    try {
      if (typeof window.__ANKI_LIST_AUTO_BACKUPS__ === 'function') {
        backups = await window.__ANKI_LIST_AUTO_BACKUPS__();
      }
    } catch (e) {}

    var ov = document.createElement('div');
    ov.id = 'anki-db-rescue-screen';
    ov.setAttribute('role', 'alertdialog');
    ov.setAttribute('aria-modal', 'true');
    ov.style.cssText = 'position:fixed;inset:0;z-index:10090;background:rgba(15,15,18,0.92);color:' + c.text + ';display:flex;align-items:center;justify-content:center;padding:16px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC",sans-serif;';

    var backupHtml = backups.length === 0
      ? '<div style="font-size:12px;color:' + c.muted + ';">目前未找到獨立快照資料庫內的自動快照。</div>'
      : backups.slice(0, 6).map(function (ab) {
          var sizeTxt = ab.sizeBytes ? (' · ' + formatByteSize(ab.sizeBytes)) : '';
          var mediaTxt = ab.includeMedia ? (' · 含 ' + (ab.mediaCount || 0) + ' 個媒體') : '';
          return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid ' + c.border + ';font-size:12px;">' +
            '<div style="min-width:0;">' +
              '<div style="font-weight:600;">' + esc(new Date(ab.createdAt).toLocaleString('zh-TW')) + ' · ' + esc(ab.reason) + '</div>' +
              '<div style="font-size:11px;color:' + c.muted + ';">' + (ab.decksCount || 0) + ' 牌組 · ' + (ab.cardsCount || 0) + ' 卡片' + esc(mediaTxt + sizeTxt) + '</div>' +
            '</div>' +
            '<div style="display:flex;gap:6px;flex-shrink:0;">' +
              '<button type="button" data-rescue-dl="' + esc(ab.id) + '" style="padding:4px 9px;font-size:11px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">下載 JSON</button>' +
              '<button type="button" data-rescue-restore="' + esc(ab.id) + '" style="padding:4px 9px;font-size:11px;font-weight:600;border-radius:4px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">嘗試還原</button>' +
            '</div>' +
          '</div>';
        }).join('');

    var card = document.createElement('div');
    card.style.cssText = 'width:100%;max-width:600px;max-height:90vh;background:' + c.bgWin + ';border:1px solid #ef4444;border-radius:10px;box-shadow:0 24px 64px rgba(0,0,0,0.6);display:flex;flex-direction:column;overflow:hidden;';
    card.innerHTML =
      '<div style="padding:12px 16px;background:#7f1d1d;color:#fff;display:flex;justify-content:space-between;align-items:center;">' +
        '<strong style="font-size:14px;">🚑 資料庫救援模式（未覆蓋任何現有資料）</strong>' +
        '<button type="button" id="rs-close" aria-label="關閉救援畫面" style="border:none;background:transparent;color:#fecaca;font-size:16px;cursor:pointer;">✕</button>' +
      '</div>' +
      '<div style="padding:16px;overflow-y:auto;display:flex;flex-direction:column;gap:12px;font-size:13px;">' +
        '<div style="padding:10px 12px;border-radius:6px;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.4);line-height:1.5;">' +
          '<strong>偵測到本機 IndexedDB 開啟異常：</strong><code>' + esc(errInfo.code) + '</code><br/>' +
          '<span style="font-size:12px;color:' + c.muted + ';">' + esc(errInfo.summary || '資料庫可能遭到鎖定、版本衝突或底層儲存損壞。系統已停止寫入，不會覆蓋您的原始資料。') + '</span>' +
        '</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:8px;">' +
          '<button type="button" id="rs-salvage-raw" style="padding:8px 14px;font-size:12px;font-weight:600;border-radius:6px;border:none;background:#059669;color:#fff;cursor:pointer;">💾 匯出原始可讀資料 (.json)</button>' +
          '<button type="button" id="rs-reload" style="padding:8px 14px;font-size:12px;border-radius:6px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">🔄 重新整理重試開啟</button>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px;">' +
          '<div style="font-weight:600;margin-bottom:6px;">🕒 獨立快照庫內的最近還原點（' + backups.length + ' 份）</div>' +
          backupHtml +
        '</div>' +
        '<div id="rs-status" style="font-size:12px;color:' + c.muted + ';">建議先按「匯出原始可讀資料」或「下載 JSON」保存檔案，再嘗試還原。</div>' +
      '</div>';

    ov.appendChild(card);
    document.body.appendChild(ov);

    var stEl = card.querySelector('#rs-status');
    card.querySelector('#rs-close').onclick = function () { ov.remove(); };
    card.querySelector('#rs-reload').onclick = function () { window.location.reload(); };
    card.querySelector('#rs-salvage-raw').onclick = async function () {
      stEl.textContent = '正在以唯讀模式掃描殘留資料...';
      try {
        var raw = await salvageRawIndexedDbAndStorage();
        var blob = new Blob([JSON.stringify(raw, null, 2)], { type: 'application/json;charset=utf-8' });
        saveOrShareBlob(blob, 'Anki_Emergency_Salvage_' + new Date().toISOString().slice(0, 10) + '.json');
        stEl.style.color = '#10b981';
        stEl.textContent = '✅ 已匯出原始唯讀資料快照！';
      } catch (se) {
        stEl.style.color = '#ef4444';
        stEl.textContent = '❌ 掃描失敗：' + (se && se.message ? se.message : se);
      }
    };

    card.querySelectorAll('[data-rescue-dl]').forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute('data-rescue-dl');
        var found = backups.find(function (x) { return x.id === id; });
        if (!found || !found.snapshot) return;
        var blob = new Blob([JSON.stringify(found.snapshot, null, 2)], { type: 'application/json;charset=utf-8' });
        saveOrShareBlob(blob, 'Anki_Snapshot_' + new Date(found.createdAt).toISOString().slice(0, 10) + '.json');
        stEl.style.color = '#10b981';
        stEl.textContent = '✅ 已下載快照檔案。';
      };
    });

    card.querySelectorAll('[data-rescue-restore]').forEach(function (btn) {
      btn.onclick = async function () {
        var id = btn.getAttribute('data-rescue-restore');
        if (!window.confirm('確定要嘗試從此自動快照還原資料庫嗎？（請確認已先下載原始資料備份）')) return;
        try {
          if (typeof window.__ANKI_RESTORE_AUTO_BACKUP__ !== 'function') throw new Error('還原模組未就緒');
          await window.__ANKI_RESTORE_AUTO_BACKUP__(id);
          stEl.style.color = '#10b981';
          stEl.textContent = '✅ 還原完成，即將重新載入...';
          setTimeout(function () { window.location.reload(); }, 900);
        } catch (re) {
          stEl.style.color = '#ef4444';
          stEl.textContent = '❌ 還原失敗：' + (re && re.message ? re.message : re) + '（請先點「下載 JSON」保存檔案）。';
        }
      };
    });
  }

  async function probeDatabaseHealth() {
    var tries = 0;
    while (!window.__ANKI_DB__ && tries < 30) {
      await new Promise(function (r) { setTimeout(r, 150); });
      tries++;
    }
    wrapDestructiveDbAndImportHooks();
    var db = window.__ANKI_DB__;
    if (!db) return;
    try {
      if (typeof db.open === 'function') await db.open();
      if (db.decks && typeof db.decks.count === 'function') await db.decks.count();
    } catch (err) {
      var info = classifyDbHealthError(err);
      if (info.isDbFailure) {
        showDbRescueScreen(err);
      }
    }
  }

  window.addEventListener('unhandledrejection', function (ev) {
    try {
      var info = classifyDbHealthError(ev && ev.reason);
      if (info.isDbFailure) {
        showDbRescueScreen(ev.reason);
      }
    } catch (e) {}
  });

  document.addEventListener('DOMContentLoaded', function () {
    attachSwLifecycleMonitor();
    probeDatabaseHealth();
    // Re-check wrappers briefly after async bundle execution completes
    setTimeout(wrapDestructiveDbAndImportHooks, 500);
    setTimeout(wrapDestructiveDbAndImportHooks, 1800);
  });

  window.__ANKI_SW_MANAGER__ = {
    checkForUpdate: checkForUpdate,
    applyWaitingUpdate: applyWaitingUpdate,
    clearCacheAndReload: clearCacheAndReload,
    getVersionInfo: queryActiveSwVersion,
    showUpdateBanner: showSwUpdateBanner
  };
  window.__ANKI_SAVE_OR_SHARE_BLOB__ = saveOrShareBlob;
  window.__ANKI_OPEN_DB_RESCUE__ = showDbRescueScreen;
  window.__ANKI_PRE_DESTRUCTIVE_SNAPSHOT__ = runPreDestructiveSnapshot;
  window.__ANKI_PHASE1__ = {
    formatByteSize: formatByteSize,
    computeSnapshotSizeBytes: computeSnapshotSizeBytes,
    computeSpaFallbackRedirect: computeSpaFallbackRedirect,
    shouldUseShareSheet: shouldUseShareSheet,
    classifyDbHealthError: classifyDbHealthError,
    buildScopedExportSubset: buildScopedExportSubset,
    isTrackableExportBlob: isTrackableExportBlob,
    createExportBlobRegistry: createExportBlobRegistry,
    getTrackedExportBlobCount: function () { exportBlobRegistry.prune(Date.now()); return exportBlobRegistry.size(); }
  };
})();
