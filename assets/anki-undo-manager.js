(function () {
  'use strict';

  // =========================================================================
  // PURE REVERSIBLE UNDO / REDO TRANSACTION STACK (Testable in Node.js)
  // Covers Dexie tables (decks, models, notes, cards, reviewLogs) + FSRS state
  // =========================================================================
  function cloneRecord(rec) {
    if (rec == null) return null;
    try {
      return JSON.parse(JSON.stringify(rec));
    } catch (e) {
      return Object.assign({}, rec);
    }
  }

  function createUndoStack(maxSize) {
    var limit = Math.max(1, Number(maxSize) || 40);
    var undoList = [];
    var redoList = [];

    return {
      push: function (entry) {
        if (!entry || !Array.isArray(entry.ops) || entry.ops.length === 0) return;
        undoList.push({
          label: String(entry.label || '資料庫變更'),
          timestamp: Number(entry.timestamp || Date.now()),
          fsrsBefore: entry.fsrsBefore !== undefined ? cloneRecord(entry.fsrsBefore) : undefined,
          fsrsAfter: entry.fsrsAfter !== undefined ? cloneRecord(entry.fsrsAfter) : undefined,
          ops: entry.ops.map(function (op) {
            return {
              table: op.table,
              key: op.key,
              before: cloneRecord(op.before),
              after: cloneRecord(op.after)
            };
          })
        });
        if (undoList.length > limit) {
          undoList.shift();
        }
        redoList = [];
      },
      undo: function () {
        if (undoList.length === 0) return null;
        var entry = undoList.pop();
        redoList.push(entry);
        return entry;
      },
      redo: function () {
        if (redoList.length === 0) return null;
        var entry = redoList.pop();
        undoList.push(entry);
        return entry;
      },
      canUndo: function () { return undoList.length > 0; },
      canRedo: function () { return redoList.length > 0; },
      peekUndo: function () { return undoList.length ? undoList[undoList.length - 1] : null; },
      peekRedo: function () { return redoList.length ? redoList[redoList.length - 1] : null; },
      size: function () { return { undo: undoList.length, redo: redoList.length }; },
      clear: function () { undoList = []; redoList = []; }
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createUndoStack: createUndoStack };
    return;
  }

  // =========================================================================
  // BROWSER DEXIE HOOK RECORDER & REAL UNDO / REDO EXECUTOR
  // Captures decks, models, notes, cards, reviewLogs + FSRS S/D state
  // =========================================================================
  var stack = createUndoStack(50);
  var isReplaying = false;
  var pendingOps = [];
  var pendingFsrsBefore = undefined;
  var flushTimer = null;

  function readFsrsSnapshot() {
    if (window.__ANKI_STORE__ && window.__ANKI_STORE__.getFsrsState) {
      return cloneRecord(window.__ANKI_STORE__.getFsrsState());
    }
    try {
      return JSON.parse(localStorage.getItem('anki_ipad_fsrs_state_v1') || '{}');
    } catch (e) {
      return {};
    }
  }

  function writeFsrsSnapshot(snap) {
    if (!snap || typeof snap !== 'object') return;
    if (window.__ANKI_STORE__ && window.__ANKI_STORE__.setFsrsState) {
      window.__ANKI_STORE__.setFsrsState(snap);
    } else {
      try { localStorage.setItem('anki_ipad_fsrs_state_v1', JSON.stringify(snap)); } catch (e) {}
    }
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

  function inferLabel(ops) {
    var tables = new Set(ops.map(function (o) { return o.table; }));
    var hasDel = ops.some(function (o) { return o.before && !o.after; });
    var hasCreate = ops.some(function (o) { return !o.before && o.after; });
    if (tables.has('reviewLogs') && hasCreate) return '複習評分';
    if (tables.has('models')) return '修改筆記類型';
    if (tables.has('notes') && hasDel) return '刪除筆記';
    if (tables.has('notes') && hasCreate) return '新增筆記';
    if (tables.has('notes')) return '編輯筆記';
    if (tables.has('decks') && hasDel) return '刪除牌組';
    if (tables.has('decks') && hasCreate) return '建立牌組';
    if (tables.has('decks')) return '修改牌組';
    if (tables.has('cards')) return '更新卡片狀態';
    return '資料變更';
  }

  function flushPendingOps() {
    flushTimer = null;
    if (pendingOps.length === 0) return;
    var ops = pendingOps.slice();
    pendingOps = [];
    var involvesReview = ops.some(function (o) { return o.table === 'cards' || o.table === 'reviewLogs'; });
    var fsrsBefore = involvesReview ? pendingFsrsBefore : undefined;
    var fsrsAfter = involvesReview ? readFsrsSnapshot() : undefined;
    pendingFsrsBefore = undefined;
    var customLabel = window.__ANKI_UNDO_NEXT_LABEL__;
    window.__ANKI_UNDO_NEXT_LABEL__ = null;
    stack.push({
      label: customLabel ? String(customLabel) : inferLabel(ops),
      timestamp: Date.now(),
      fsrsBefore: fsrsBefore,
      fsrsAfter: fsrsAfter,
      ops: ops
    });
  }

  function queueOp(op) {
    if (isReplaying || window.__ANKI_GDRIVE_APPLYING__ || window.__ANKI_UNDO_SUSPENDED__) return;
    if (pendingOps.length === 0 && (op.table === 'cards' || op.table === 'reviewLogs')) {
      pendingFsrsBefore = window.__ANKI_LAST_FSRS_BEFORE__ !== undefined
        ? cloneRecord(window.__ANKI_LAST_FSRS_BEFORE__)
        : readFsrsSnapshot();
      window.__ANKI_LAST_FSRS_BEFORE__ = undefined;
    }
    pendingOps.push(op);
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(flushPendingOps, 220);
  }

  function attachDexieUndoHooks() {
    var db = window.__ANKI_DB__;
    if (!db || db._ankiUndoHooksAttached) return;
    db._ankiUndoHooksAttached = true;

    ['decks', 'models', 'notes', 'cards', 'reviewLogs'].forEach(function (tbl) {
      if (!db[tbl] || typeof db[tbl].hook !== 'function') return;
      try {
        db[tbl].hook('creating', function (primKey, obj) {
          if (isReplaying || window.__ANKI_GDRIVE_APPLYING__ || window.__ANKI_UNDO_SUSPENDED__) return;
          var afterCopy = cloneRecord(obj);
          var key = primKey != null ? primKey : (afterCopy && afterCopy.id);
          this.onsuccess = function (finalKey) {
            var resolvedKey = finalKey != null ? finalKey : key;
            if (afterCopy && afterCopy.id == null && resolvedKey != null) afterCopy.id = resolvedKey;
            queueOp({ table: tbl, key: resolvedKey, before: null, after: afterCopy });
          };
        });
        db[tbl].hook('updating', function (modifications, primKey, obj) {
          if (isReplaying || window.__ANKI_GDRIVE_APPLYING__ || window.__ANKI_UNDO_SUSPENDED__) return;
          var beforeCopy = cloneRecord(obj);
          var afterCopy = Object.assign(cloneRecord(obj) || {}, cloneRecord(modifications) || {});
          queueOp({ table: tbl, key: primKey, before: beforeCopy, after: afterCopy });
        });
        db[tbl].hook('deleting', function (primKey, obj) {
          if (isReplaying || window.__ANKI_GDRIVE_APPLYING__ || window.__ANKI_UNDO_SUSPENDED__) return;
          queueOp({ table: tbl, key: primKey, before: cloneRecord(obj), after: null });
        });
      } catch (e) {}
    });
  }

  async function applyEntry(entry, direction) {
    var db = window.__ANKI_DB__;
    if (!db || !entry) return false;
    isReplaying = true;
    try {
      var ops = direction === 'undo' ? entry.ops.slice().reverse() : entry.ops.slice();
      var tables = [db.decks, db.models, db.notes, db.cards, db.reviewLogs].filter(Boolean);
      await db.transaction('rw', tables, async function () {
        for (var i = 0; i < ops.length; i++) {
          var op = ops[i];
          var targetState = direction === 'undo' ? op.before : op.after;
          if (!db[op.table]) continue;
          if (targetState) {
            await db[op.table].put(cloneRecord(targetState));
          } else if (op.key != null) {
            await db[op.table].delete(op.key);
          }
        }
      });
      if (direction === 'undo' && entry.fsrsBefore !== undefined) {
        writeFsrsSnapshot(entry.fsrsBefore);
      } else if (direction === 'redo' && entry.fsrsAfter !== undefined) {
        writeFsrsSnapshot(entry.fsrsAfter);
      }
      return true;
    } finally {
      isReplaying = false;
    }
  }

  async function performUndo(refreshCb) {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushPendingOps();
    }
    var entry = stack.undo();
    if (!entry) {
      toast('目前沒有可復原的操作');
      return false;
    }
    try {
      await applyEntry(entry, 'undo');
      toast('↩ 已復原：' + entry.label + '（含排程／複習紀錄，共 ' + entry.ops.length + ' 筆）');
      if (typeof refreshCb === 'function') {
        refreshCb();
      } else {
        window.dispatchEvent(new CustomEvent('anki:db-changed', { detail: { action: 'undo', label: entry.label } }));
      }
      return true;
    } catch (err) {
      toast('復原失敗：' + (err && err.message ? err.message : err));
      return false;
    }
  }

  async function performRedo(refreshCb) {
    var entry = stack.redo();
    if (!entry) {
      toast('目前沒有可重做的操作');
      return false;
    }
    try {
      await applyEntry(entry, 'redo');
      toast('↪ 已重做：' + entry.label + '（共 ' + entry.ops.length + ' 筆）');
      if (typeof refreshCb === 'function') {
        refreshCb();
      } else {
        window.dispatchEvent(new CustomEvent('anki:db-changed', { detail: { action: 'redo', label: entry.label } }));
      }
      return true;
    } catch (err) {
      toast('重做失敗：' + (err && err.message ? err.message : err));
      return false;
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    var tries = 0;
    var timer = setInterval(function () {
      if (window.__ANKI_DB__) {
        attachDexieUndoHooks();
        clearInterval(timer);
      } else if (++tries > 40) {
        clearInterval(timer);
      }
    }, 150);
  });

  // Global Ctrl+Z / Ctrl+Shift+Z when not inside an editable text field
  window.addEventListener('keydown', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    var k = String(e.key || '').toLowerCase();
    if (k === 'z' && !e.shiftKey) {
      e.preventDefault();
      performUndo();
    } else if ((k === 'z' && e.shiftKey) || k === 'y') {
      e.preventDefault();
      performRedo();
    }
  });

  window.__ANKI_UNDO__ = performUndo;
  window.__ANKI_REDO__ = performRedo;
  window.__ANKI_CAPTURE_FSRS_BEFORE__ = function () {
    window.__ANKI_LAST_FSRS_BEFORE__ = readFsrsSnapshot();
  };
  window.__ANKI_UNDO_MANAGER__ = {
    stack: stack,
    undo: performUndo,
    redo: performRedo,
    flushNow: function () {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushPendingOps();
      }
    },
    attachHooks: attachDexieUndoHooks
  };
})();
