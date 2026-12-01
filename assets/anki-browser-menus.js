(function () {
  'use strict';

  var SAVED_SEARCHES_KEY = 'anki_ipad_saved_searches_v1';

  var FLAGS = [
    { id: 0, name: '無', color: 'transparent' },
    { id: 1, name: '紅', color: '#ef4444' },
    { id: 2, name: '橘', color: '#f97316' },
    { id: 3, name: '綠', color: '#22c55e' },
    { id: 4, name: '藍', color: '#3b82f6' },
    { id: 5, name: '粉', color: '#ec4899' },
    { id: 6, name: '青', color: '#14b8a6' },
    { id: 7, name: '紫', color: '#a855f7' }
  ];

  var MOBILE_BROWSER_PANES = ['sidebar', 'list', 'editor'];

  function resolveMobileBrowserPane(pane) {
    return MOBILE_BROWSER_PANES.indexOf(pane) >= 0 ? pane : 'list';
  }

  function shouldAutoSwitchToListAfterFilter(prevSearch, nextSearch, clickedChevron) {
    if (clickedChevron) return false;
    return String(prevSearch || '') !== String(nextSearch || '');
  }

  // =========================================================================
  // PURE DESKTOP-PARITY CARD BROWSER OPERATIONS (Testable in Node.js)
  // =========================================================================
  // Anki Desktop Set Due Date: "0" or "3" or "1-7" preserves existing ivl;
  // appending "!" (e.g. "5!" or "1-7!") ALSO updates ivl to the chosen days.
  function parseSetDueDateInput(expr, origIvl, nowSec, randFn) {
    var raw = String(expr == null ? '' : expr).trim();
    if (!raw) return null;
    var updateIvl = raw.endsWith('!');
    var body = updateIvl ? raw.slice(0, -1).trim() : raw;
    var rnd = typeof randFn === 'function' ? randFn : Math.random;
    var days = 0;
    var range = body.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      var lo = Number(range[1]);
      var hi = Number(range[2]);
      if (hi < lo) { var t = lo; lo = hi; hi = t; }
      days = lo + Math.floor(rnd() * (hi - lo + 1));
    } else if (/^\d+$/.test(body)) {
      days = Number(body);
    } else {
      return null;
    }
    var baseTs = Number(nowSec) || Math.floor(Date.now() / 1000);
    var curIvl = Math.max(0, Number(origIvl) || 0);
    var nextIvl = updateIvl ? Math.max(1, days) : (curIvl > 0 ? curIvl : Math.max(1, days));
    return {
      days: days,
      updateIvl: updateIvl,
      patch: {
        queue: 2,
        type: 2,
        ivl: nextIvl,
        due: baseTs + days * 86400
      }
    };
  }

  // Anki Desktop Forget: optionally preserve reps & lapses history
  function buildForgetCardPatch(card, keepHistory) {
    var cd = card || {};
    return {
      type: 0,
      queue: 0,
      ivl: 0,
      factor: 2500,
      left: 0,
      reps: keepHistory ? (Number(cd.reps) || 0) : 0,
      lapses: keepHistory ? (Number(cd.lapses) || 0) : 0
    };
  }

  // Change Note Type field remapping: mapping[targetIdx] = sourceIdx (or -1 for empty)
  function remapNoteFields(srcFlds, fieldMapping) {
    var src = Array.isArray(srcFlds) ? srcFlds : [];
    var map = Array.isArray(fieldMapping) ? fieldMapping : [];
    return map.map(function (srcIdx) {
      var i = Number(srcIdx);
      if (!isFinite(i) || i < 0 || i >= src.length) return '';
      return src[i] != null ? String(src[i]) : '';
    });
  }

  // Reposition New Cards (Anki Desktop: start, step, randomize, shift existing)
  function computeRepositionPlan(targetCards, allNewCards, opts, randFn) {
    var o = opts || {};
    var start = Math.max(0, Number(o.start != null ? o.start : 0));
    var step = Math.max(1, Number(o.step != null ? o.step : 1));
    var randomize = Boolean(o.randomize);
    var shift = Boolean(o.shift);
    var rnd = typeof randFn === 'function' ? randFn : Math.random;

    var targets = (targetCards || []).filter(function (c) { return c && c.queue === 0; }).slice();
    if (randomize) {
      for (var i = targets.length - 1; i > 0; i--) {
        var j = Math.floor(rnd() * (i + 1));
        var tmp = targets[i]; targets[i] = targets[j]; targets[j] = tmp;
      }
    } else {
      targets.sort(function (a, b) { return (a.due || a.id || 0) - (b.due || b.id || 0); });
    }

    var targetIds = new Set(targets.map(function (c) { return c.id; }));
    var updates = [];
    targets.forEach(function (c, idx) {
      updates.push(Object.assign({}, c, { due: start + idx * step }));
    });

    if (shift && targets.length > 0) {
      var shiftAmount = targets.length * step;
      (allNewCards || []).forEach(function (c) {
        if (!c || c.queue !== 0 || targetIds.has(c.id)) return;
        if ((Number(c.due) || 0) >= start) {
          updates.push(Object.assign({}, c, { due: (Number(c.due) || 0) + shiftAmount }));
        }
      });
    }
    return updates;
  }

  // Find Duplicates with configurable fieldIndex and optional sameModelOnly
  function findDuplicateNoteGroups(notes, fieldIndex, sameModelOnly) {
    var fi = Math.max(0, Number(fieldIndex) || 0);
    var buckets = new Map();
    (notes || []).forEach(function (n) {
      if (!n || !Array.isArray(n.flds)) return;
      var raw = String(n.flds[fi] || '').replace(/<[^>]+>/g, '').trim().toLowerCase();
      if (!raw) return;
      var key = sameModelOnly ? (String(n.mid) + '::' + raw) : raw;
      if (!buckets.has(key)) buckets.set(key, { key: raw, mid: n.mid, notes: [] });
      buckets.get(key).notes.push(n);
    });
    var groups = [];
    buckets.forEach(function (g) {
      if (g.notes.length > 1) groups.push(g);
    });
    groups.sort(function (a, b) { return b.notes.length - a.notes.length; });
    return groups;
  }

  // Find & Replace with regex, case sensitivity, and specific field selection
  function applyFindReplaceToNotes(notes, opts) {
    var o = opts || {};
    var findStr = String(o.find || '');
    var repStr = String(o.replace != null ? o.replace : '');
    var fieldIndex = o.fieldIndex != null ? Number(o.fieldIndex) : -1;
    var useRegex = Boolean(o.useRegex);
    var caseSensitive = o.caseSensitive !== false;
    if (!findStr) return { updatedNotes: [], totalReplacements: 0 };

    var rx;
    if (useRegex) {
      rx = new RegExp(findStr, caseSensitive ? 'g' : 'gi');
    } else {
      var escaped = findStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      rx = new RegExp(escaped, caseSensitive ? 'g' : 'gi');
    }

    var updatedNotes = [];
    var totalReplacements = 0;

    (notes || []).forEach(function (nt) {
      if (!nt || !Array.isArray(nt.flds)) return;
      var changed = false;
      var nextFlds = nt.flds.map(function (val, idx) {
        if (fieldIndex >= 0 && idx !== fieldIndex) return val;
        var s = String(val == null ? '' : val);
        var count = 0;
        var replaced = s.replace(rx, function () {
          count++;
          if (!useRegex) return repStr;
          // Standard regex replacement with $1/$& support
          var args = Array.prototype.slice.call(arguments);
          var match = args[0];
          var groups = args.slice(1, args.length - 2);
          return repStr.replace(/\$([$&0-9])/g, function (_m, tok) {
            if (tok === '$') return '$';
            if (tok === '&') return match;
            var gi = Number(tok) - 1;
            return groups[gi] != null ? groups[gi] : '';
          });
        });
        if (count > 0 && replaced !== s) {
          changed = true;
          totalReplacements += count;
          return replaced;
        }
        return val;
      });
      if (changed) {
        updatedNotes.push(Object.assign({}, nt, { flds: nextFlds }));
      }
    });

    return { updatedNotes: updatedNotes, totalReplacements: totalReplacements };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      MOBILE_BROWSER_PANES: MOBILE_BROWSER_PANES,
      resolveMobileBrowserPane: resolveMobileBrowserPane,
      shouldAutoSwitchToListAfterFilter: shouldAutoSwitchToListAfterFilter,
      parseSetDueDateInput: parseSetDueDateInput,
      buildForgetCardPatch: buildForgetCardPatch,
      remapNoteFields: remapNoteFields,
      computeRepositionPlan: computeRepositionPlan,
      findDuplicateNoteGroups: findDuplicateNoteGroups,
      applyFindReplaceToNotes: applyFindReplaceToNotes
    };
    return;
  }

  // =========================================================================
  // BROWSER STATE: MULTI-SELECT + SAVED SEARCHES
  // =========================================================================
  var selectedCardIds = new Set();
  var lastCtx = null;
  var lastCheckedIndex = -1;

  function loadSavedSearches() {
    try {
      var raw = (window.__ANKI_STORE__ && window.__ANKI_STORE__.getItem)
        ? window.__ANKI_STORE__.getItem(SAVED_SEARCHES_KEY)
        : localStorage.getItem(SAVED_SEARCHES_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }

  function saveSavedSearches(list) {
    try {
      var str = JSON.stringify(list || []);
      if (window.__ANKI_STORE__ && window.__ANKI_STORE__.setItem) {
        window.__ANKI_STORE__.setItem(SAVED_SEARCHES_KEY, str);
      } else {
        localStorage.setItem(SAVED_SEARCHES_KEY, str);
      }
    } catch (e) {}
  }

  function theme() {
    var isDark = document.documentElement.classList.contains('dark');
    return {
      bg: isDark ? '#2a2a2c' : '#ffffff',
      bgTitle: isDark ? '#222225' : '#f1f3f5',
      bgInput: isDark ? '#1e1e1e' : '#ffffff',
      bgBtn: isDark ? '#3c3c3c' : '#e8e8e8',
      border: isDark ? '#454545' : '#cccccc',
      text: isDark ? '#ececec' : '#1a1a1a',
      muted: isDark ? '#a0a0a6' : '#666666',
      accent: '#2f65d6'
    };
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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
    el._t = setTimeout(function () { el.style.opacity = '0'; }, 2400);
  }

  function makeDialog(id, title, maxWidth) {
    var old = document.getElementById(id);
    if (old) old.remove();
    var c = theme();
    var ov = document.createElement('div');
    ov.id = id;
    ov.style.cssText = 'position:fixed;inset:0;z-index:10012;background:rgba(0,0,0,0.58);display:flex;align-items:center;justify-content:center;padding:16px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC",sans-serif;';
    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:' + (maxWidth || 480) + 'px;max-height:86vh;background:' + c.bg + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 18px 46px rgba(0,0,0,0.45);display:flex;flex-direction:column;overflow:hidden;';
    win.innerHTML =
      '<div style="padding:10px 14px;background:' + c.bgTitle + ';border-bottom:1px solid ' + c.border + ';font-size:13px;font-weight:600;display:flex;justify-content:space-between;align-items:center;flex-shrink:0;">' +
        '<span>' + esc(title) + '</span>' +
        '<button type="button" data-x="1" style="border:none;background:transparent;color:' + c.muted + ';font-size:15px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div data-body="1" style="padding:14px;overflow-y:auto;flex:1;min-height:0;font-size:13px;"></div>' +
      '<div data-foot="1" style="padding:10px 14px;background:' + c.bgTitle + ';border-top:1px solid ' + c.border + ';display:flex;justify-content:flex-end;gap:8px;flex-shrink:0;"></div>';
    ov.onclick = function (e) { if (e.target === ov) ov.remove(); };
    win.querySelector('[data-x]').onclick = function () { ov.remove(); };
    ov.appendChild(win);
    document.body.appendChild(ov);
    return { ov: ov, body: win.querySelector('[data-body]'), foot: win.querySelector('[data-foot]'), c: c };
  }

  function getTargetRows(ctx) {
    var rows = (ctx && Array.isArray(ctx.rows)) ? ctx.rows : [];
    if (selectedCardIds.size > 0) {
      var checked = rows.filter(function (r) { return r && r.card && selectedCardIds.has(r.card.id); });
      if (checked.length > 0) return checked;
    }
    return ctx && ctx.selected ? [ctx.selected] : [];
  }

  function getUniqueNotes(targetRows) {
    var map = new Map();
    targetRows.forEach(function (r) {
      if (r && r.note && !map.has(r.note.id)) map.set(r.note.id, r.note);
    });
    return Array.from(map.values());
  }

  function updateSelectionBadge() {
    var badge = document.getElementById('anki-browser-sel-badge');
    var root = document.querySelector('[data-anki-browser="true"]');
    if (!root || selectedCardIds.size === 0) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'anki-browser-sel-badge';
      badge.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:9980;display:flex;align-items:center;gap:8px;padding:6px 12px;border-radius:999px;background:#2f65d6;color:#fff;font-size:12px;font-weight:600;box-shadow:0 6px 20px rgba(0,0,0,0.32);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC",sans-serif;';
      document.body.appendChild(badge);
    }
    badge.innerHTML =
      '<span>已多選 ' + selectedCardIds.size + ' 張卡片（筆記/卡片選單將批量套用）</span>' +
      '<button type="button" id="anki-sel-clear-btn" style="border:none;background:rgba(255,255,255,0.2);color:#fff;border-radius:999px;padding:2px 8px;font-size:11px;cursor:pointer;">清除選取</button>';
    var clr = badge.querySelector('#anki-sel-clear-btn');
    if (clr) {
      clr.onclick = function () {
        selectedCardIds.clear();
        syncRowCheckboxes();
        updateSelectionBadge();
      };
    }
  }

  function syncRowCheckboxes() {
    var listPane = document.querySelector('[data-anki-pane="list"]');
    if (!listPane) return;
    var rowEls = Array.from(listPane.querySelectorAll('.grid.grid-cols-12')).filter(function (el) {
      return !el.classList.contains('font-semibold');
    });
    rowEls.forEach(function (el, idx) {
      var cid = Number(el.getAttribute('data-anki-cid') || '0');
      var cb = el.querySelector('.anki-ms-cb');
      if (cb && cid) cb.checked = selectedCardIds.has(cid);
      el.style.outline = (cid && selectedCardIds.has(cid)) ? '1.5px solid #2f65d6' : '';
    });
    var hdrCb = listPane.querySelector('.anki-ms-all-cb');
    if (hdrCb && lastCtx && Array.isArray(lastCtx.rows) && lastCtx.rows.length > 0) {
      hdrCb.checked = lastCtx.rows.every(function (r) { return selectedCardIds.has(r.card.id); });
    }
  }

  function injectMultiSelectCheckboxes() {
    var listPane = document.querySelector('[data-anki-pane="list"]');
    if (!listPane) return;
    var allGrids = Array.from(listPane.querySelectorAll('.grid.grid-cols-12'));
    if (allGrids.length === 0) return;

    var headerRow = allGrids.find(function (el) { return el.classList.contains('font-semibold'); });
    var dataRows = allGrids.filter(function (el) { return !el.classList.contains('font-semibold'); });

    if (headerRow && !headerRow.querySelector('.anki-ms-all-cb')) {
      var firstCol = headerRow.children[0];
      if (firstCol) {
        var hcb = document.createElement('input');
        hcb.type = 'checkbox';
        hcb.className = 'anki-ms-all-cb';
        hcb.title = '全選 / 取消全選所有搜尋結果 (Ctrl+A)';
        hcb.style.cssText = 'margin-right:6px;accent-color:#2f65d6;cursor:pointer;vertical-align:middle;';
        hcb.onclick = function (ev) {
          ev.stopPropagation();
          var rows = (lastCtx && lastCtx.rows) || [];
          if (hcb.checked) {
            rows.forEach(function (r) { if (r && r.card) selectedCardIds.add(r.card.id); });
          } else {
            selectedCardIds.clear();
          }
          syncRowCheckboxes();
          updateSelectionBadge();
        };
        firstCol.insertBefore(hcb, firstCol.firstChild);
      }
    }

    var rowsData = (lastCtx && Array.isArray(lastCtx.rows)) ? lastCtx.rows : null;
    dataRows.forEach(function (rowEl, idx) {
      var cid = rowsData && rowsData[idx] && rowsData[idx].card ? rowsData[idx].card.id : 0;
      if (cid) rowEl.setAttribute('data-anki-cid', String(cid));
      var firstCell = rowEl.children[0];
      if (!firstCell) return;
      var cb = firstCell.querySelector('.anki-ms-cb');
      if (!cb) {
        cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'anki-ms-cb';
        cb.style.cssText = 'margin-right:6px;accent-color:#2f65d6;cursor:pointer;flex-shrink:0;';
        cb.onclick = function (ev) {
          ev.stopPropagation();
          var targetCid = Number(rowEl.getAttribute('data-anki-cid') || '0');
          if (!targetCid) return;
          if (ev.shiftKey && lastCheckedIndex >= 0 && rowsData) {
            var lo = Math.min(lastCheckedIndex, idx);
            var hi = Math.max(lastCheckedIndex, idx);
            for (var k = lo; k <= hi; k++) {
              if (rowsData[k] && rowsData[k].card) selectedCardIds.add(rowsData[k].card.id);
            }
          } else {
            if (cb.checked) selectedCardIds.add(targetCid);
            else selectedCardIds.delete(targetCid);
          }
          lastCheckedIndex = idx;
          syncRowCheckboxes();
          updateSelectionBadge();
        };
        firstCell.insertBefore(cb, firstCell.firstChild);
      }
      if (cid) {
        cb.checked = selectedCardIds.has(cid);
        rowEl.style.outline = selectedCardIds.has(cid) ? '1.5px solid #2f65d6' : '';
      }
    });
  }

  // =========================================================================
  // MODALS: FIND & REPLACE / FIND DUPLICATES / CHANGE DECK / SET DUE / FORGET
  //         CHANGE NOTE TYPE / REPOSITION NEW CARDS / SAVED SEARCHES
  // =========================================================================
  function openFindReplaceModal(ctx) {
    var targets = getTargetRows(ctx);
    var d = makeDialog('anki-fr-modal', '尋找與取代 (Find & Replace)', 480);
    var c = d.c;
    var inp = 'width:100%;padding:6px 9px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';outline:none;';

    // Build field name options
    var fieldNames = ['全部欄位'];
    var maxFlds = 0;
    (ctx.rows || []).forEach(function (r) {
      if (r.model && Array.isArray(r.model.flds)) {
        r.model.flds.forEach(function (f, i) {
          if (!fieldNames[i + 1]) fieldNames[i + 1] = '欄位 ' + (i + 1) + ' (' + (f.name || ('Field ' + (i + 1))) + ')';
        });
        maxFlds = Math.max(maxFlds, r.model.flds.length);
      }
    });

    d.body.innerHTML =
      '<div style="display:flex;flex-direction:column;gap:10px;">' +
        '<div><div style="margin-bottom:4px;font-size:12px;color:' + c.muted + ';">尋找文字 / 正規表達式：</div><input id="fr-find" type="text" style="' + inp + '" /></div>' +
        '<div><div style="margin-bottom:4px;font-size:12px;color:' + c.muted + ';">取代為：</div><input id="fr-rep" type="text" style="' + inp + '" /></div>' +
        '<div><div style="margin-bottom:4px;font-size:12px;color:' + c.muted + ';">作用欄位：</div>' +
          '<select id="fr-field" style="' + inp + '">' +
            '<option value="-1">全部欄位</option>' +
            fieldNames.slice(1).map(function (lbl, idx) { return '<option value="' + idx + '">' + esc(lbl) + '</option>'; }).join('') +
          '</select>' +
        '</div>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="checkbox" id="fr-regex" style="accent-color:' + c.accent + ';" /><span>使用正規表達式 (Regular Expression)</span></label>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="checkbox" id="fr-case" checked style="accent-color:' + c.accent + ';" /><span>區分大小寫 (Match case)</span></label>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="checkbox" id="fr-sel-only" ' + (selectedCardIds.size > 0 ? 'checked' : '') + ' style="accent-color:' + c.accent + ';" /><span>僅限已選取筆記（共 ' + getUniqueNotes(targets).length + ' 則；取消勾選則套用於全部篩選結果 ' + getUniqueNotes(ctx.rows || []).length + ' 則）</span></label>' +
        '<div id="fr-err" style="display:none;color:#ef4444;font-size:12px;"></div>' +
      '</div>';

    d.foot.innerHTML =
      '<button type="button" id="fr-cancel" style="padding:5px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
      '<button type="button" id="fr-go" style="padding:5px 16px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">執行取代</button>';

    d.foot.querySelector('#fr-cancel').onclick = function () { d.ov.remove(); };
    d.foot.querySelector('#fr-go').onclick = async function () {
      var db = window.__ANKI_DB__;
      var findStr = d.body.querySelector('#fr-find').value;
      var repStr = d.body.querySelector('#fr-rep').value;
      var fieldIdx = Number(d.body.querySelector('#fr-field').value);
      var useRegex = d.body.querySelector('#fr-regex').checked;
      var caseSens = d.body.querySelector('#fr-case').checked;
      var selOnly = d.body.querySelector('#fr-sel-only').checked;
      var errEl = d.body.querySelector('#fr-err');
      if (!db || !findStr) return;

      var scopeRows = selOnly ? targets : (ctx.rows || []);
      var noteIds = Array.from(new Set(scopeRows.map(function (r) { return r.note.id; })));
      var notes = (await Promise.all(noteIds.map(function (id) { return db.notes.get(id); }))).filter(Boolean);

      var res;
      try {
        res = applyFindReplaceToNotes(notes, {
          find: findStr,
          replace: repStr,
          fieldIndex: fieldIdx,
          useRegex: useRegex,
          caseSensitive: caseSens
        });
      } catch (e) {
        if (errEl) { errEl.textContent = '正規表達式語法錯誤：' + e.message; errEl.style.display = 'block'; }
        return;
      }

      if (res.updatedNotes.length > 0) {
        if (typeof window.__ANKI_PRE_DESTRUCTIVE_SNAPSHOT__ === 'function') {
          var guard = await window.__ANKI_PRE_DESTRUCTIVE_SNAPSHOT__('尋找與取代前自動快照', false);
          if (guard && guard.cancelled) return;
        }
        await db.notes.bulkPut(res.updatedNotes);
      }
      d.ov.remove();
      toast('已於 ' + res.updatedNotes.length + ' 則筆記中完成 ' + res.totalReplacements + ' 處取代');
      if (ctx.reload) ctx.reload();
    };
    setTimeout(function () { d.body.querySelector('#fr-find').focus(); }, 20);
  }

  async function openFindDuplicatesModal(ctx) {
    var db = window.__ANKI_DB__;
    if (!db) return;
    var allNotes = await db.notes.toArray();
    var allModels = await db.models.toArray();
    var maxFlds = allModels.reduce(function (mx, m) { return Math.max(mx, (m.flds || []).length); }, 2);

    var d = makeDialog('anki-dup-modal', '尋找重複項目 (Find Duplicates)', 560);
    var c = d.c;
    var inp = 'padding:5px 8px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';';

    var fieldOpts = [];
    for (var i = 0; i < Math.max(2, maxFlds); i++) {
      fieldOpts.push('<option value="' + i + '">第 ' + (i + 1) + ' 欄位 (Field ' + (i + 1) + ')</option>');
    }

    d.body.innerHTML =
      '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:10px;">' +
        '<label style="font-size:12px;">比對欄位：<select id="dup-field" style="' + inp + '">' + fieldOpts.join('') + '</select></label>' +
        '<label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;"><input type="checkbox" id="dup-same-model" checked style="accent-color:' + c.accent + ';" /><span>僅限相同筆記類型</span></label>' +
        '<button type="button" id="dup-scan" style="padding:5px 12px;font-size:12px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">掃描重複</button>' +
      '</div>' +
      '<div id="dup-results" style="max-height:46vh;overflow-y:auto;border:1px solid ' + c.border + ';border-radius:6px;background:' + c.bgInput + ';"></div>';

    d.foot.innerHTML = '<button type="button" id="dup-close" style="padding:5px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">關閉</button>';
    d.foot.querySelector('#dup-close').onclick = function () { d.ov.remove(); };

    function runScan() {
      var fi = Number(d.body.querySelector('#dup-field').value) || 0;
      var sameM = d.body.querySelector('#dup-same-model').checked;
      var groups = findDuplicateNoteGroups(allNotes, fi, sameM);
      var box = d.body.querySelector('#dup-results');
      if (groups.length === 0) {
        box.innerHTML = '<div style="padding:20px;text-align:center;color:#10b981;font-size:13px;">✓ 沒有發現重複筆記！</div>';
        return;
      }
      box.innerHTML = groups.slice(0, 80).map(function (g, idx) {
        return '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-bottom:1px solid ' + c.border + ';font-size:12px;">' +
          '<div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>(' + g.notes.length + ' 筆)</strong> ' + esc(g.key.slice(0, 70)) + '</div>' +
          '<button type="button" data-dup-idx="' + idx + '" style="padding:3px 9px;font-size:11px;border-radius:4px;border:1px solid ' + c.accent + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;flex-shrink:0;">在瀏覽器篩選</button>' +
        '</div>';
      }).join('');
      box.querySelectorAll('[data-dup-idx]').forEach(function (b) {
        b.onclick = function () {
          var g = groups[Number(b.getAttribute('data-dup-idx'))];
          if (g && ctx.setSearch) ctx.setSearch(g.key.slice(0, 40));
          d.ov.remove();
        };
      });
    }

    d.body.querySelector('#dup-scan').onclick = runScan;
    runScan();
  }

  function openChangeDeckModal(ctx) {
    var targets = getTargetRows(ctx);
    if (targets.length === 0) { toast('請先選取卡片'); return; }
    var d = makeDialog('anki-cd-modal', '更改牌組 (Ctrl+D · 共 ' + targets.length + ' 張卡片)', 420);
    var c = d.c;
    var decks = (ctx.allDecks || []).filter(function (dk) { return !dk.isFiltered; })
      .sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh-Hant'); });

    d.body.innerHTML =
      '<div style="font-size:12px;color:' + c.muted + ';margin-bottom:8px;">將已選取的 ' + targets.length + ' 張卡片移動至：</div>' +
      '<select id="cd-sel" style="width:100%;padding:7px 10px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';">' +
        decks.map(function (dk) { return '<option value="' + dk.id + '" ' + (dk.id === targets[0].card.did ? 'selected' : '') + '>' + esc(dk.name) + '</option>'; }).join('') +
      '</select>';

    d.foot.innerHTML =
      '<button type="button" id="cd-cancel" style="padding:5px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
      '<button type="button" id="cd-ok" style="padding:5px 16px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">移動 ' + targets.length + ' 張卡片</button>';

    d.foot.querySelector('#cd-cancel').onclick = function () { d.ov.remove(); };
    d.foot.querySelector('#cd-ok').onclick = async function () {
      var db = window.__ANKI_DB__;
      var did = Number(d.body.querySelector('#cd-sel').value);
      if (db && did) {
        await db.transaction('rw', [db.cards], async function () {
          for (var i = 0; i < targets.length; i++) {
            await db.cards.update(targets[i].card.id, { did: did });
          }
        });
        toast('已將 ' + targets.length + ' 張卡片移動至目標牌組');
        if (ctx.reload) ctx.reload();
      }
      d.ov.remove();
    };
  }

  function openSetDueDateModal(ctx) {
    var targets = getTargetRows(ctx);
    if (targets.length === 0) { toast('請先選取卡片'); return; }
    var d = makeDialog('anki-setdue-modal', '設定到期日 (Set Due Date · ' + targets.length + ' 張卡片)', 450);
    var c = d.c;
    var inp = 'width:100%;padding:6px 9px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';';
    d.body.innerHTML =
      '<div style="font-size:12px;color:' + c.muted + ';line-height:1.6;margin-bottom:10px;">' +
        '輸入天數或範圍：<br/>' +
        '• <code>0</code> = 今天到期（<strong>保留原間隔 ivl</strong>，與桌面版一致）<br/>' +
        '• <code>3</code> 或 <code>1-7</code> = 3 天後 / 隨機 1~7 天後（保留原間隔）<br/>' +
        '• <code>5!</code> 或 <code>1-7!</code> = 加上驚嘆號 <code>!</code> 同時覆寫間隔 ivl' +
      '</div>' +
      '<input type="text" id="sd-expr" value="0" style="' + inp + '" />' +
      '<div id="sd-err" style="display:none;color:#ef4444;font-size:12px;margin-top:6px;"></div>';

    d.foot.innerHTML =
      '<button type="button" id="sd-cancel" style="padding:5px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
      '<button type="button" id="sd-ok" style="padding:5px 16px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">套用到期日</button>';

    d.foot.querySelector('#sd-cancel').onclick = function () { d.ov.remove(); };
    d.foot.querySelector('#sd-ok').onclick = async function () {
      var db = window.__ANKI_DB__;
      var expr = d.body.querySelector('#sd-expr').value;
      var nowSec = Math.floor(Date.now() / 1000);
      var test = parseSetDueDateInput(expr, targets[0].card.ivl, nowSec);
      if (!test) {
        var eEl = d.body.querySelector('#sd-err');
        if (eEl) { eEl.textContent = '格式無效，請輸入例如 0、3、1-7 或 5!'; eEl.style.display = 'block'; }
        return;
      }
      if (db) {
        await db.transaction('rw', [db.cards], async function () {
          for (var i = 0; i < targets.length; i++) {
            var parsed = parseSetDueDateInput(expr, targets[i].card.ivl, nowSec);
            if (parsed) await db.cards.update(targets[i].card.id, parsed.patch);
          }
        });
        toast('已更新 ' + targets.length + ' 張卡片的到期日' + (test.updateIvl ? '與間隔' : '（原間隔保留）'));
        if (ctx.reload) ctx.reload();
      }
      d.ov.remove();
    };
    setTimeout(function () { d.body.querySelector('#sd-expr').focus(); }, 20);
  }

  function openForgetModal(ctx) {
    var targets = getTargetRows(ctx);
    if (targets.length === 0) { toast('請先選取卡片'); return; }
    var d = makeDialog('anki-forget-modal', '遺忘 / 重置卡片 (Forget · ' + targets.length + ' 張)', 440);
    var c = d.c;
    d.body.innerHTML =
      '<div style="font-size:13px;margin-bottom:10px;">確定要將已選取的 <strong>' + targets.length + '</strong> 張卡片重置為「新卡片」嗎？</div>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">' +
        '<input type="checkbox" id="fg-keep-hist" checked style="accent-color:' + c.accent + ';" />' +
        '<span>保留複習次數 (reps) 與遺忘紀錄 (lapses)</span>' +
      '</label>';
    d.foot.innerHTML =
      '<button type="button" id="fg-cancel" style="padding:5px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
      '<button type="button" id="fg-ok" style="padding:5px 16px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:#dc2626;color:#fff;cursor:pointer;">確認重置</button>';
    d.foot.querySelector('#fg-cancel').onclick = function () { d.ov.remove(); };
    d.foot.querySelector('#fg-ok').onclick = async function () {
      var db = window.__ANKI_DB__;
      var keepHist = d.body.querySelector('#fg-keep-hist').checked;
      if (db) {
        await db.transaction('rw', [db.cards], async function () {
          for (var i = 0; i < targets.length; i++) {
            await db.cards.update(targets[i].card.id, buildForgetCardPatch(targets[i].card, keepHist));
          }
        });
        toast('已重置 ' + targets.length + ' 張卡片為新卡片' + (keepHist ? '（保留歷史次數）' : ''));
        if (ctx.reload) ctx.reload();
      }
      d.ov.remove();
    };
  }

  async function openChangeNoteTypeModal(ctx) {
    var db = window.__ANKI_DB__;
    var targets = getTargetRows(ctx);
    var notes = getUniqueNotes(targets);
    if (!db || notes.length === 0) { toast('請先選取至少一則筆記'); return; }
    var models = await db.models.toArray();
    if (models.length === 0) { toast('找不到可用的筆記類型'); return; }

    var srcModel = models.find(function (m) { return m.id === notes[0].mid; }) || models[0];
    var srcFlds = Array.isArray(srcModel.flds) ? srcModel.flds : [];

    var d = makeDialog('anki-cnt-modal', '變更筆記類型 (Change Note Type · ' + notes.length + ' 則筆記)', 520);
    var c = d.c;
    var inp = 'width:100%;padding:6px 8px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';';

    d.body.innerHTML =
      '<div style="font-size:12px;color:' + c.muted + ';margin-bottom:8px;">來源筆記類型：<strong>' + esc(srcModel.name) + '</strong></div>' +
      '<div style="margin-bottom:12px;">' +
        '<div style="font-size:12px;margin-bottom:4px;">目標筆記類型：</div>' +
        '<select id="cnt-target-model" style="' + inp + '">' +
          models.map(function (m) { return '<option value="' + m.id + '"' + (m.id === srcModel.id ? ' selected' : '') + '>' + esc(m.name) + ' (' + ((m.flds || []).length) + ' 欄位)</option>'; }).join('') +
        '</select>' +
      '</div>' +
      '<div style="font-size:12px;font-weight:600;margin-bottom:6px;">欄位對應 (Field Mapping)：</div>' +
      '<div id="cnt-map-rows" style="display:flex;flex-direction:column;gap:8px;"></div>';

    function renderFieldMapping() {
      var targetMid = Number(d.body.querySelector('#cnt-target-model').value);
      var targetModel = models.find(function (m) { return m.id === targetMid; }) || models[0];
      var tFlds = Array.isArray(targetModel.flds) ? targetModel.flds : [];
      var box = d.body.querySelector('#cnt-map-rows');
      box.innerHTML = tFlds.map(function (tf, tIdx) {
        var defSrc = tIdx < srcFlds.length ? tIdx : -1;
        return '<div style="display:grid;grid-template-columns:150px 1fr;align-items:center;gap:8px;font-size:12px;">' +
          '<span><strong>' + esc(tf.name || ('欄位 ' + (tIdx + 1))) + '</strong> ←</span>' +
          '<select data-cnt-map="' + tIdx + '" style="' + inp + '">' +
            '<option value="-1">（留空）</option>' +
            srcFlds.map(function (sf, sIdx) {
              return '<option value="' + sIdx + '"' + (sIdx === defSrc ? ' selected' : '') + '>' + esc(sf.name || ('來源欄位 ' + (sIdx + 1))) + '</option>';
            }).join('') +
          '</select>' +
        '</div>';
      }).join('');
    }

    d.body.querySelector('#cnt-target-model').onchange = renderFieldMapping;
    renderFieldMapping();

    d.foot.innerHTML =
      '<button type="button" id="cnt-cancel" style="padding:5px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
      '<button type="button" id="cnt-ok" style="padding:5px 16px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">轉換 ' + notes.length + ' 則筆記</button>';

    d.foot.querySelector('#cnt-cancel').onclick = function () { d.ov.remove(); };
    d.foot.querySelector('#cnt-ok').onclick = async function () {
      if (typeof window.__ANKI_PRE_DESTRUCTIVE_SNAPSHOT__ === 'function') {
        var guard = await window.__ANKI_PRE_DESTRUCTIVE_SNAPSHOT__('變更筆記類型前自動快照', false);
        if (guard && guard.cancelled) return;
      }
      var targetMid = Number(d.body.querySelector('#cnt-target-model').value);
      var mapping = Array.from(d.body.querySelectorAll('[data-cnt-map]')).map(function (sel) { return Number(sel.value); });
      var nowSec = Math.floor(Date.now() / 1000);
      await db.transaction('rw', [db.notes], async function () {
        for (var i = 0; i < notes.length; i++) {
          var fresh = await db.notes.get(notes[i].id);
          if (!fresh) continue;
          var nextFlds = remapNoteFields(fresh.flds, mapping);
          await db.notes.update(fresh.id, { mid: targetMid, flds: nextFlds, mod: nowSec });
        }
      });
      d.ov.remove();
      toast('已轉換 ' + notes.length + ' 則筆記的筆記類型與欄位對應');
      if (ctx.reload) ctx.reload();
    };
  }

  async function openRepositionModal(ctx) {
    var db = window.__ANKI_DB__;
    var targets = getTargetRows(ctx).map(function (r) { return r.card; }).filter(function (cd) { return cd && cd.queue === 0; });
    if (!db || targets.length === 0) {
      toast('僅能重新排列「新卡片」(queue = 0)；目前選取中無新卡片');
      return;
    }

    var d = makeDialog('anki-repop-modal', '重新排列新卡片 (Reposition · ' + targets.length + ' 張新卡)', 440);
    var c = d.c;
    var inp = 'width:100%;padding:5px 8px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';';

    d.body.innerHTML =
      '<div style="display:grid;grid-template-columns:130px 1fr;gap:8px;align-items:center;margin-bottom:10px;">' +
        '<span>起始位置 (Start)：</span><input type="number" id="rp-start" min="0" value="0" style="' + inp + '" />' +
        '<span>遞增步長 (Step)：</span><input type="number" id="rp-step" min="1" value="1" style="' + inp + '" />' +
      '</div>' +
      '<label style="display:flex;align-items:center;gap:8px;margin:6px 0;cursor:pointer;"><input type="checkbox" id="rp-rand" style="accent-color:' + c.accent + ';" /><span>隨機打亂順序 (Randomize order)</span></label>' +
      '<label style="display:flex;align-items:center;gap:8px;margin:6px 0;cursor:pointer;"><input type="checkbox" id="rp-shift" checked style="accent-color:' + c.accent + ';" /><span>將現有新卡片位置往後順移 (Shift existing cards)</span></label>';

    d.foot.innerHTML =
      '<button type="button" id="rp-cancel" style="padding:5px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
      '<button type="button" id="rp-ok" style="padding:5px 16px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">套用新卡順序</button>';

    d.foot.querySelector('#rp-cancel').onclick = function () { d.ov.remove(); };
    d.foot.querySelector('#rp-ok').onclick = async function () {
      var allNew = await db.cards.where('queue').equals(0).toArray();
      var updates = computeRepositionPlan(targets, allNew, {
        start: Number(d.body.querySelector('#rp-start').value) || 0,
        step: Number(d.body.querySelector('#rp-step').value) || 1,
        randomize: d.body.querySelector('#rp-rand').checked,
        shift: d.body.querySelector('#rp-shift').checked
      });
      if (updates.length > 0) await db.cards.bulkPut(updates);
      d.ov.remove();
      toast('已重新排列 ' + targets.length + ' 張新卡片位置');
      if (ctx.reload) ctx.reload();
    };
  }

  function openSavedSearchesModal(ctx) {
    var list = loadSavedSearches();
    var searchInp = document.querySelector('input[placeholder*="搜尋卡片"]');
    var curQuery = searchInp ? searchInp.value.trim() : '';

    var d = makeDialog('anki-saved-search-modal', '已儲存的搜尋條件 (Saved Searches)', 500);
    var c = d.c;
    var inp = 'width:100%;padding:5px 8px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';';

    function render() {
      d.body.innerHTML =
        '<div style="background:' + c.bgTitle + ';border:1px solid ' + c.border + ';border-radius:6px;padding:10px;margin-bottom:12px;">' +
          '<div style="font-size:12px;font-weight:600;margin-bottom:6px;">儲存新搜尋條件</div>' +
          '<div style="display:grid;grid-template-columns:1fr 1.5fr auto;gap:6px;">' +
            '<input type="text" id="ss-name" placeholder="名稱（例：考前錯題）" style="' + inp + '" />' +
            '<input type="text" id="ss-query" value="' + esc(curQuery) + '" placeholder="查詢語法（例：prop:lapses>=3）" style="' + inp + '" />' +
            '<button type="button" id="ss-add" style="padding:5px 12px;font-size:12px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">儲存</button>' +
          '</div>' +
        '</div>' +
        '<div style="font-size:12px;font-weight:600;margin-bottom:6px;">已儲存清單 (' + list.length + ')</div>' +
        '<div style="max-height:42vh;overflow-y:auto;border:1px solid ' + c.border + ';border-radius:6px;">' +
          (list.length === 0
            ? '<div style="padding:18px;text-align:center;color:' + c.muted + ';font-size:12px;">尚未儲存任何常用搜尋條件</div>'
            : list.map(function (item, idx) {
                return '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-bottom:1px solid ' + c.border + ';font-size:12px;">' +
                  '<div style="min-width:0;flex:1;"><div style="font-weight:600;">★ ' + esc(item.name) + '</div><div style="color:' + c.muted + ';font-family:monospace;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(item.query) + '</div></div>' +
                  '<div style="display:flex;gap:5px;flex-shrink:0;">' +
                    '<button type="button" data-ss-apply="' + idx + '" style="padding:3px 9px;font-size:11px;border-radius:4px;border:1px solid ' + c.accent + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">套用</button>' +
                    '<button type="button" data-ss-del="' + idx + '" style="padding:3px 8px;font-size:11px;border-radius:4px;border:1px solid ' + c.border + ';background:transparent;color:#ef4444;cursor:pointer;">刪除</button>' +
                  '</div></div>';
              }).join('')) +
        '</div>';

      d.body.querySelector('#ss-add').onclick = function () {
        var nm = (d.body.querySelector('#ss-name').value || '').trim();
        var q = (d.body.querySelector('#ss-query').value || '').trim();
        if (!nm || !q) { toast('請輸入名稱與搜尋語法'); return; }
        list.push({ id: 'ss_' + Date.now(), name: nm, query: q });
        saveSavedSearches(list);
        curQuery = '';
        render();
        toast('已儲存搜尋「' + nm + '」');
      };
      d.body.querySelectorAll('[data-ss-apply]').forEach(function (b) {
        b.onclick = function () {
          var item = list[Number(b.getAttribute('data-ss-apply'))];
          if (item && ctx && ctx.setSearch) ctx.setSearch(item.query);
          d.ov.remove();
        };
      });
      d.body.querySelectorAll('[data-ss-del]').forEach(function (b) {
        b.onclick = function () {
          list.splice(Number(b.getAttribute('data-ss-del')), 1);
          saveSavedSearches(list);
          render();
        };
      });
    }

    render();
    d.foot.innerHTML = '<button type="button" id="ss-close" style="padding:5px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">關閉</button>';
    d.foot.querySelector('#ss-close').onclick = function () { d.ov.remove(); };
  }

  function openTagBatchModal(ctx, mode) {
    var targets = getTargetRows(ctx);
    var notes = getUniqueNotes(targets);
    if (notes.length === 0) { toast('請先選取卡片'); return; }
    var isAdd = mode === 'add';
    var d = makeDialog('anki-tag-batch-modal', (isAdd ? '批量加入標籤' : '批量移除標籤') + ' (' + notes.length + ' 則筆記)', 430);
    var c = d.c;
    var defaultTags = isAdd ? '' : (notes[0].tags || []).join(' ');
    d.body.innerHTML =
      '<div style="font-size:12px;color:' + c.muted + ';margin-bottom:8px;">多個標籤請以空白鍵分隔（將套用於 ' + notes.length + ' 則筆記）：</div>' +
      '<input type="text" id="tb-inp" value="' + esc(defaultTags) + '" placeholder="例如：exam_high_yield ch05" style="width:100%;padding:6px 9px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';" />';
    d.foot.innerHTML =
      '<button type="button" id="tb-cancel" style="padding:5px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
      '<button type="button" id="tb-ok" style="padding:5px 16px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">套用</button>';
    d.foot.querySelector('#tb-cancel').onclick = function () { d.ov.remove(); };
    d.foot.querySelector('#tb-ok').onclick = async function () {
      var db = window.__ANKI_DB__;
      var raw = (d.body.querySelector('#tb-inp').value || '').trim();
      if (!db || !raw) return;
      var tagsList = raw.split(/\s+/).filter(Boolean);
      var rmSet = new Set(tagsList);
      await db.transaction('rw', [db.notes], async function () {
        for (var i = 0; i < notes.length; i++) {
          var cur = await db.notes.get(notes[i].id);
          if (!cur) continue;
          var next = isAdd
            ? Array.from(new Set((cur.tags || []).concat(tagsList)))
            : (cur.tags || []).filter(function (t) { return !rmSet.has(t); });
          await db.notes.update(cur.id, { tags: next });
        }
      });
      d.ov.remove();
      toast((isAdd ? '已為 ' : '已從 ') + notes.length + ' 則筆記' + (isAdd ? '加入' : '移除') + '標籤');
      if (ctx.reload) ctx.reload();
    };
    setTimeout(function () { d.body.querySelector('#tb-inp').focus(); }, 20);
  }

  // =========================================================================
  // BROWSER DROPDOWN MENUS (Full Multi-Select Batch Support)
  // =========================================================================
  function openBrowserMenu(menuId, ctx, anchorEl) {
    lastCtx = ctx;
    injectMultiSelectCheckboxes();
    var old = document.getElementById('anki-browser-dropdown');
    if (old) {
      var same = old.getAttribute('data-menu-id') === menuId;
      old.remove();
      if (same) return;
    }

    var c = theme();
    var rect = anchorEl ? anchorEl.getBoundingClientRect() : { left: 20, bottom: 48 };
    var pop = document.createElement('div');
    pop.id = 'anki-browser-dropdown';
    pop.setAttribute('data-menu-id', menuId);
    pop.style.cssText =
      'position:fixed;top:' + (rect.bottom + 4) + 'px;left:' + Math.min(window.innerWidth - 260, Math.max(8, rect.left)) + 'px;' +
      'z-index:10005;width:254px;background:' + c.bg + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:6px;box-shadow:0 12px 30px rgba(0,0,0,0.38);padding:4px;font-size:12px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC",sans-serif;';

    function addItem(label, kbd, onClick) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.style.cssText = 'width:100%;display:flex;justify-content:space-between;align-items:center;padding:6px 10px;border:none;background:transparent;color:' + c.text + ';border-radius:4px;cursor:pointer;text-align:left;';
      btn.innerHTML = '<span>' + esc(label) + '</span>' + (kbd ? '<span style="color:' + c.muted + ';font-size:11px;font-family:monospace;">' + esc(kbd) + '</span>' : '');
      btn.onmouseenter = function () { btn.style.background = c.accent; btn.style.color = '#fff'; };
      btn.onmouseleave = function () { btn.style.background = 'transparent'; btn.style.color = c.text; };
      btn.onclick = function () { pop.remove(); onClick(); };
      pop.appendChild(btn);
    }
    function addSep() {
      var d = document.createElement('div');
      d.style.cssText = 'height:1px;background:' + c.border + ';margin:4px 2px;';
      pop.appendChild(d);
    }

    var db = window.__ANKI_DB__;
    var sel = ctx.selected;
    var rows = ctx.rows || [];
    var targets = getTargetRows(ctx);
    var cntSuffix = selectedCardIds.size > 1 ? (' (' + targets.length + ')') : '';

    if (menuId === 'edit') {
      addItem('復原變更', 'Ctrl+Z', function () {
        if (typeof window.__ANKI_UNDO__ === 'function') window.__ANKI_UNDO__(ctx.reload);
        else toast('復原引擎尚未就緒');
      });
      addItem('重做變更', 'Ctrl+Shift+Z', function () {
        if (typeof window.__ANKI_REDO__ === 'function') window.__ANKI_REDO__(ctx.reload);
        else toast('重做引擎尚未就緒');
      });
      addSep();
      addItem('全選搜尋結果 (' + rows.length + ')', 'Ctrl+A', function () {
        rows.forEach(function (r) { if (r && r.card) selectedCardIds.add(r.card.id); });
        syncRowCheckboxes();
        updateSelectionBadge();
      });
      addItem('清除多選', 'Esc', function () {
        selectedCardIds.clear();
        syncRowCheckboxes();
        updateSelectionBadge();
      });
      addItem('選取第一張卡片', 'Home', function () { if (rows[0] && ctx.selectRow) ctx.selectRow(rows[0].card.id); });
      addItem('選取最後一張卡片', 'End', function () { if (rows.length && ctx.selectRow) ctx.selectRow(rows[rows.length - 1].card.id); });
      addSep();
      addItem('建立篩選牌組...', 'Ctrl+G', function () { window.__ANKI_OPEN_FILTERED_DECK__ && window.__ANKI_OPEN_FILTERED_DECK__(); });
    } else if (menuId === 'view') {
      addItem('預覽卡片...', 'Ctrl+Shift+P', function () { openPreviewDialog(ctx); });
      addItem('★ 已儲存的搜尋條件...', '', function () { openSavedSearchesModal(ctx); });
      addSep();
      addItem('切換卡片/筆記', 'Ctrl+Alt+T', function () { ctx.toggleMode && ctx.toggleMode(); });
      addItem('切換全螢幕顯示(F)', 'F11', function () {
        document.fullscreenElement ? document.exitFullscreen().catch(function () {}) : document.documentElement.requestFullscreen().catch(function () {});
      });
      addItem('切換側邊欄', '', function () { document.documentElement.classList.toggle('anki-browser-hide-sidebar'); });
      addSep();
      addItem('放大編輯器(I)', '', function () {
        var cur = parseFloat(document.body.style.zoom || '1') || 1;
        document.body.style.zoom = String(Math.min(1.5, Math.round((cur + 0.1) * 10) / 10));
      });
      addItem('縮小編輯器(O)', '', function () {
        var cur = parseFloat(document.body.style.zoom || '1') || 1;
        document.body.style.zoom = String(Math.max(0.7, Math.round((cur - 0.1) * 10) / 10));
      });
      addItem('重置縮放(R)', 'Ctrl+0', function () { document.body.style.zoom = '1'; });
    } else if (menuId === 'notes') {
      addItem('建立複本...', 'Ctrl+Alt+E', async function () {
        if (!db || !sel) { toast('請先選取一張卡片'); return; }
        var now = Date.now();
        var newNote = Object.assign({}, sel.note, { id: now, guid: 'dup_' + now, mod: Math.floor(now / 1000) });
        var newCard = Object.assign({}, sel.card, { id: now + 1, nid: now, type: 0, queue: 0, ivl: 0, reps: 0, lapses: 0, mod: Math.floor(now / 1000) });
        await db.transaction('rw', [db.notes, db.cards], async function () {
          await db.notes.put(newNote);
          await db.cards.put(newCard);
        });
        toast('已建立筆記複本');
        ctx.reload && ctx.reload();
      });
      addItem('變更筆記類型...' + cntSuffix, 'Ctrl+Shift+M', function () { openChangeNoteTypeModal(ctx); });
      addItem('匯出已選取筆記...' + cntSuffix, 'Ctrl+E', function () {
        var notes = getUniqueNotes(targets);
        if (window.__ANKI_OPEN_EXPORT_TOOLS__) {
          window.__ANKI_OPEN_EXPORT_TOOLS__({
            cardIds: targets.map(function (r) { return r.card.id; }),
            noteIds: notes.map(function (n) { return n.id; })
          });
        }
      });
      addSep();
      addItem('加入標籤...' + cntSuffix, 'Ctrl+Shift+A', function () { openTagBatchModal(ctx, 'add'); });
      addItem('移除標籤...' + cntSuffix, 'Ctrl+Alt+Shift+A', function () { openTagBatchModal(ctx, 'remove'); });
      addItem('切換標記 (marked)' + cntSuffix, 'Ctrl+K', async function () {
        var notes = getUniqueNotes(targets);
        if (!db || notes.length === 0) { toast('請先選取卡片'); return; }
        await db.transaction('rw', [db.notes], async function () {
          for (var i = 0; i < notes.length; i++) {
            var cur = await db.notes.get(notes[i].id);
            if (!cur) continue;
            var tags = (cur.tags || []).slice();
            var idx = tags.indexOf('marked');
            if (idx >= 0) tags.splice(idx, 1);
            else tags.push('marked');
            await db.notes.update(cur.id, { tags: tags });
          }
        });
        toast('已切換 ' + notes.length + ' 則筆記的標記狀態');
        ctx.reload && ctx.reload();
      });
      addSep();
      addItem('尋找重複項目(D)...', '', function () { openFindDuplicatesModal(ctx); });
      addItem('尋找與取代(P)...', 'Ctrl+Alt+F', function () { openFindReplaceModal(ctx); });
      addItem('管理筆記類型', '', function () {
        window.__ANKI_OPEN_NOTETYPES__ ? window.__ANKI_OPEN_NOTETYPES__(ctx.openModels) : (ctx.openModels && ctx.openModels());
      });
      addSep();
      addItem('刪除筆記' + cntSuffix, 'Ctrl+Del', async function () {
        var notes = getUniqueNotes(targets);
        if (!db || notes.length === 0) { toast('請先選取卡片'); return; }
        if (!window.confirm('確定要刪除已選取的 ' + notes.length + ' 則筆記及其所有卡片嗎？')) return;
        if (typeof window.__ANKI_PRE_DESTRUCTIVE_SNAPSHOT__ === 'function') {
          var guard = await window.__ANKI_PRE_DESTRUCTIVE_SNAPSHOT__('批次刪除筆記前自動快照', false);
          if (guard && guard.cancelled) return;
        }
        await db.transaction('rw', [db.notes, db.cards], async function () {
          for (var i = 0; i < notes.length; i++) {
            var relCards = await db.cards.where('nid').equals(notes[i].id).toArray();
            await db.notes.delete(notes[i].id);
            if (relCards.length > 0) await db.cards.bulkDelete(relCards.map(function (x) { return x.id; }));
          }
        });
        selectedCardIds.clear();
        updateSelectionBadge();
        toast('已刪除 ' + notes.length + ' 則筆記');
        ctx.reload && ctx.reload();
      });
    } else if (menuId === 'cards') {
      addItem('更改牌組...' + cntSuffix, 'Ctrl+D', function () { openChangeDeckModal(ctx); });
      addItem('重新排列新卡片...' + cntSuffix, 'Ctrl+Shift+S', function () { openRepositionModal(ctx); });
      addItem('設定到期日(D)...' + cntSuffix, 'Ctrl+Shift+D', function () { openSetDueDateModal(ctx); });
      addItem('遺忘 / 重置(R)...' + cntSuffix, 'Ctrl+Alt+N', function () { openForgetModal(ctx); });
      addSep();
      addItem('切換暫停 (Suspend)' + cntSuffix, 'Ctrl+J', async function () {
        if (!db || targets.length === 0) { toast('請先選取卡片'); return; }
        var allSuspended = targets.every(function (r) { return r.card.queue === -1; });
        await db.transaction('rw', [db.cards], async function () {
          for (var i = 0; i < targets.length; i++) {
            var cd = targets[i].card;
            await db.cards.update(cd.id, { queue: allSuspended ? (cd.reps > 0 ? 2 : 0) : -1 });
          }
        });
        toast((allSuspended ? '已取消暫停 ' : '已暫停 ') + targets.length + ' 張卡片');
        ctx.reload && ctx.reload();
      });
      addItem('切換推遲 (Bury)' + cntSuffix, 'Ctrl+Shift+J', async function () {
        if (!db || targets.length === 0) { toast('請先選取卡片'); return; }
        var allBuried = targets.every(function (r) { return r.card.queue === -2 || r.card.queue === -3; });
        await db.transaction('rw', [db.cards], async function () {
          for (var i = 0; i < targets.length; i++) {
            var cd = targets[i].card;
            if (allBuried) {
              var restoredQ = (cd.origQueue != null && Number(cd.origQueue) >= 0)
                ? Number(cd.origQueue)
                : (cd.type === 1 ? 1 : cd.type === 3 ? 3 : (cd.reps > 0 ? 2 : 0));
              await db.cards.update(cd.id, { queue: restoredQ, buriedBy: undefined, origQueue: undefined });
            } else {
              var prevQ = cd.queue >= 0 ? cd.queue : (cd.origQueue != null ? cd.origQueue : (cd.reps > 0 ? 2 : 0));
              await db.cards.update(cd.id, { queue: -3, buriedBy: 'manual', origQueue: prevQ });
            }
          }
        });
        toast((allBuried ? '已解除推遲 ' : '已推遲 ') + targets.length + ' 張卡片');
        ctx.reload && ctx.reload();
      });
      addSep();
      var flagRow = document.createElement('div');
      flagRow.style.cssText = 'padding:5px 8px;display:flex;align-items:center;justify-content:space-between;gap:4px;';
      FLAGS.forEach(function (f) {
        var b = document.createElement('button');
        b.type = 'button';
        b.title = f.name + '旗標' + cntSuffix;
        b.style.cssText = f.id === 0
          ? 'font-size:11px;padding:1px 5px;border:1px solid ' + c.border + ';border-radius:4px;background:transparent;color:' + c.muted + ';cursor:pointer;'
          : 'width:18px;height:18px;border-radius:50%;background:' + f.color + ';border:1px solid rgba(0,0,0,0.2);cursor:pointer;';
        if (f.id === 0) b.textContent = '無';
        b.onclick = async function () {
          pop.remove();
          if (!db || targets.length === 0) { toast('請先選取卡片'); return; }
          await db.transaction('rw', [db.cards], async function () {
            for (var i = 0; i < targets.length; i++) {
              await db.cards.update(targets[i].card.id, { flags: f.id });
            }
          });
          toast((f.id === 0 ? '已清除 ' : '已設定 ') + targets.length + ' 張卡片的' + (f.id === 0 ? '旗標' : f.name + '色旗標'));
          ctx.reload && ctx.reload();
        };
        flagRow.appendChild(b);
      });
      pop.appendChild(flagRow);
      addSep();
      addItem('卡片資訊(I)', 'Ctrl+Shift+I', function () {
        if (!sel) { toast('請先選取一張卡片'); return; }
        window.__ANKI_OPEN_CARD_INFO__ && window.__ANKI_OPEN_CARD_INFO__(sel.card);
      });
    } else if (menuId === 'go') {
      addItem('尋找(F)', 'Ctrl+F', function () {
        var el = document.querySelector('input[placeholder*="搜尋"]');
        if (el) el.focus();
      });
      addItem('側邊欄篩選器(T)', 'Ctrl+Shift+F', function () {
        var el = document.querySelector('input[placeholder*="側邊欄"]');
        if (el) el.focus();
      });
      addItem('★ 已儲存的搜尋條件...', '', function () { openSavedSearchesModal(ctx); });
      addSep();
      addItem('第一張卡片', 'Home', function () { if (rows[0] && ctx.selectRow) ctx.selectRow(rows[0].card.id); });
      addItem('上一張卡片(P)', 'Ctrl+P', function () {
        if (!rows.length || !ctx.selectRow) return;
        var idx = sel ? rows.findIndex(function (r) { return r.card.id === sel.card.id; }) : 0;
        ctx.selectRow(rows[Math.max(0, idx - 1)].card.id);
      });
      addItem('下一張卡片(N)', 'Ctrl+N', function () {
        if (!rows.length || !ctx.selectRow) return;
        var idx = sel ? rows.findIndex(function (r) { return r.card.id === sel.card.id; }) : -1;
        ctx.selectRow(rows[Math.min(rows.length - 1, idx + 1)].card.id);
      });
      addItem('最後一張卡片', 'End', function () { if (rows.length && ctx.selectRow) ctx.selectRow(rows[rows.length - 1].card.id); });
    } else if (menuId === 'help') {
      addItem('快捷鍵總覽', '?', function () { window.__ANKI_OPEN_SHORTCUTS__ && window.__ANKI_OPEN_SHORTCUTS__(); });
      addItem('使用手冊(G)', 'F1', function () { window.open('https://docs.ankiweb.net/browsing.html', '_blank', 'noopener'); });
    }

    document.body.appendChild(pop);
    setTimeout(function () {
      function dismiss(ev) {
        if (!pop.contains(ev.target)) { pop.remove(); document.removeEventListener('mousedown', dismiss); }
      }
      document.addEventListener('mousedown', dismiss);
    }, 10);
  }

  // =========================================================================
  // OFFICIAL BROWSER PREVIEW WINDOW (預覽: 重播音訊 / 僅背面 / < / >)
  // =========================================================================
  async function openPreviewDialog(ctx) {
    var rows = ctx && ctx.rows ? ctx.rows : [];
    if (!rows.length) { toast('目前沒有可預覽的卡片'); return; }
    var renderFn = window.__ANKI_RENDER_CARD__;
    if (!renderFn) { toast('卡片渲染器尚未就緒'); return; }

    var old = document.getElementById('anki-preview-modal');
    if (old) old.remove();

    var idx = ctx.selected ? rows.findIndex(function (r) { return r.card.id === ctx.selected.card.id; }) : 0;
    if (idx < 0) idx = 0;
    var backOnly = false;
    var side = 'front';

    var c = theme();
    var isNarrow = window.innerWidth <= 640;
    var ov = document.createElement('div');
    ov.id = 'anki-preview-modal';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10020;background:rgba(0,0,0,0.62);display:flex;align-items:center;justify-content:center;padding:' + (isNarrow ? '8px' : '16px') + ';font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif;';

    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:860px;height:' + (isNarrow ? '90vh' : '82vh') + ';background:' + (document.documentElement.classList.contains('dark') ? '#0f172a' : '#f8fafc') + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 20px 52px rgba(0,0,0,0.5);display:flex;flex-direction:column;overflow:hidden;';

    win.innerHTML =
      '<div style="padding:10px 14px;background:' + (document.documentElement.classList.contains('dark') ? '#242424' : '#e6e6e6') + ';border-bottom:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;flex-shrink:0;">' +
        '<span id="pv-title" style="font-size:14px;font-weight:600;">預覽</span>' +
        '<button type="button" id="pv-x" style="border:none;background:transparent;color:' + c.muted + ';font-size:16px;cursor:pointer;padding:4px 8px;">✕</button>' +
      '</div>' +
      '<div id="pv-stage" style="flex:1;min-height:0;overflow-y:auto;padding:' + (isNarrow ? '16px 14px' : '24px') + ';display:flex;flex-direction:column;align-items:center;justify-content:flex-start;-webkit-overflow-scrolling:touch;"></div>' +
      '<div style="padding:8px 12px;background:' + (document.documentElement.classList.contains('dark') ? '#262626' : '#ebebeb') + ';border-top:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;">' +
        '<span id="pv-pos" style="font-size:12px;color:' + c.muted + ';"></span>' +
        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
          '<button type="button" id="pv-audio" style="padding:6px 12px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">重播音訊</button>' +
          '<label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:' + c.text + ';cursor:pointer;user-select:none;margin:0 4px;"><input type="checkbox" id="pv-backonly" style="accent-color:' + c.accent + ';" /><span>僅背面</span></label>' +
          '<button type="button" id="pv-prev" style="min-width:52px;padding:6px 12px;font-size:14px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">&lt;</button>' +
          '<button type="button" id="pv-next" style="min-width:52px;padding:6px 12px;font-size:14px;border-radius:5px;border:1.5px solid ' + c.accent + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">&gt;</button>' +
        '</div>' +
      '</div>';

    ov.appendChild(win);
    document.body.appendChild(ov);

    async function renderCard() {
      var row = rows[idx];
      if (!row) return;
      var isAns = backOnly || side === 'back';
      var isDark = document.documentElement.classList.contains('dark');
      win.querySelector('#pv-title').textContent = '預覽 — ' + (isAns ? '背面' : '正面');
      win.querySelector('#pv-pos').textContent = (idx + 1) + ' / ' + rows.length + ' · ' + (row.deck ? row.deck.name : '');

      var rendered = await renderFn({
        model: row.model,
        note: row.note,
        cardOrd: row.card.ord || 0,
        isAnswer: isAns,
        deckName: row.deck ? row.deck.name : ''
      });

      var stage = win.querySelector('#pv-stage');
      stage.innerHTML =
        '<style>' + (rendered.css || '') + ' .anki-preview-card .io-inner img{margin:0!important;border-radius:0!important;max-width:100%!important;max-height:58vh!important;width:auto!important;height:auto!important;}</style>' +
        '<div class="card anki-preview-card ' + (isDark ? 'nightMode night_mode' : '') + '" style="width:100%;max-width:820px;margin:auto 0;background:transparent;">' +
          rendered.html +
        '</div>';

      if (window.__ANKI_IO_ENGINE__ && window.__ANKI_IO_ENGINE__.hydrateNativeIoNodes) {
        window.__ANKI_IO_ENGINE__.hydrateNativeIoNodes();
      }
      if (ctx.selectRow) ctx.selectRow(row.card.id);
    }

    function goNext() {
      if (!backOnly && side === 'front') side = 'back';
      else if (idx < rows.length - 1) { idx++; side = backOnly ? 'back' : 'front'; }
      else { toast('已到達最後一張卡片'); return; }
      renderCard();
    }

    function goPrev() {
      if (!backOnly && side === 'back') side = 'front';
      else if (idx > 0) { idx--; side = 'back'; }
      else { toast('已到達第一張卡片'); return; }
      renderCard();
    }

    function onKey(e) {
      if (!document.getElementById('anki-preview-modal')) { window.removeEventListener('keydown', onKey); return; }
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight' || e.code === 'Space') { e.preventDefault(); goNext(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); goPrev(); }
    }
    function close() {
      window.removeEventListener('keydown', onKey);
      ov.remove();
    }

    window.addEventListener('keydown', onKey);
    ov.onclick = function (e) { if (e.target === ov) close(); };
    win.querySelector('#pv-x').onclick = close;
    win.querySelector('#pv-next').onclick = goNext;
    win.querySelector('#pv-prev').onclick = goPrev;
    win.querySelector('#pv-backonly').onchange = function (e) {
      backOnly = e.target.checked;
      side = backOnly ? 'back' : 'front';
      renderCard();
    };
    win.querySelector('#pv-audio').onclick = function () {
      var btn = win.querySelector('.anki-sound-play-btn') || win.querySelector('.anki-tts-play-btn');
      if (btn) btn.click();
      else toast('此卡片沒有音訊');
    };

    renderCard();
  }

  // =========================================================================
  // MOBILE CARD BROWSER RESPONSIVE CONTROLLER + MULTI-SELECT / SAVED SEARCH HOOK
  // =========================================================================
  function enhanceMobileCardBrowser() {
    var filterInput = document.querySelector('input[placeholder="側邊欄篩選器"]');
    if (!filterInput) {
      var badge = document.getElementById('anki-browser-sel-badge');
      if (badge) badge.remove();
      return;
    }
    var aside = filterInput.closest('aside');
    if (!aside) return;
    var split = aside.parentElement;
    if (!split) return;
    var root = split.parentElement;
    if (!root) return;

    var topBar = root.children[0];
    var panes = Array.from(split.children);
    var resizer = panes[1];
    var listPane = panes[2];
    var editorPane = panes[3];
    if (!topBar || !listPane || !editorPane) return;

    root.setAttribute('data-anki-browser', 'true');
    if (!root.getAttribute('data-mobile-pane')) root.setAttribute('data-mobile-pane', 'list');
    topBar.setAttribute('data-anki-browser-topbar', 'true');
    split.setAttribute('data-anki-browser-split', 'true');
    aside.setAttribute('data-anki-pane', 'sidebar');
    if (resizer) resizer.setAttribute('data-anki-pane', 'resizer');
    listPane.setAttribute('data-anki-pane', 'list');
    editorPane.setAttribute('data-anki-pane', 'editor');

    // Inject quick Saved Searches button in browser top bar
    if (!topBar.querySelector('#anki-browser-saved-search-btn')) {
      var ssBtn = document.createElement('button');
      ssBtn.id = 'anki-browser-saved-search-btn';
      ssBtn.type = 'button';
      ssBtn.textContent = '★ 已儲存搜尋';
      ssBtn.title = '管理或套用已儲存的搜尋條件';
      ssBtn.style.cssText = 'margin-left:6px;padding:3px 9px;font-size:12px;border-radius:4px;border:1px solid rgba(148,163,184,0.4);background:transparent;color:inherit;cursor:pointer;white-space:nowrap;';
      ssBtn.onclick = function () {
        var searchInp = listPane.querySelector('input[placeholder*="搜尋卡片"]');
        var fallbackCtx = lastCtx || {
          setSearch: function (q) {
            if (!searchInp) return;
            var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            if (setter) setter.call(searchInp, q);
            else searchInp.value = q;
            searchInp.dispatchEvent(new Event('input', { bubbles: true }));
          }
        };
        openSavedSearchesModal(fallbackCtx);
      };
      topBar.appendChild(ssBtn);
    }

    injectMultiSelectCheckboxes();
    updateSelectionBadge();

    function setMobilePane(nextPane) {
      var p = resolveMobileBrowserPane(nextPane);
      root.setAttribute('data-mobile-pane', p);
      var tabs = root.querySelectorAll('.anki-mobile-browser-tabs button[data-pane]');
      tabs.forEach(function (b) {
        var active = b.getAttribute('data-pane') === p;
        b.setAttribute('data-active', active ? 'true' : 'false');
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      var qb = root.querySelector('.anki-mobile-browser-quickbar');
      if (qb) {
        var backBtn = qb.querySelector('[data-action="back-list"]');
        var editBtn = qb.querySelector('[data-action="open-editor"]');
        var filterBtn = qb.querySelector('[data-action="open-filter"]');
        if (backBtn) backBtn.style.display = p === 'list' ? 'none' : 'inline-flex';
        if (editBtn) editBtn.style.display = p === 'editor' ? 'none' : 'inline-flex';
        if (filterBtn) filterBtn.style.display = p === 'sidebar' ? 'none' : 'inline-flex';
      }
    }

    if (!root.querySelector('.anki-mobile-browser-tabs')) {
      var tabBar = document.createElement('div');
      tabBar.className = 'anki-mobile-browser-tabs';
      tabBar.setAttribute('role', 'tablist');
      tabBar.setAttribute('aria-label', '卡片瀏覽器分頁');
      tabBar.innerHTML =
        '<button type="button" role="tab" data-pane="sidebar" data-active="false" aria-selected="false">篩選條件</button>' +
        '<button type="button" role="tab" data-pane="list" data-active="true" aria-selected="true">卡片清單</button>' +
        '<button type="button" role="tab" data-pane="editor" data-active="false" aria-selected="false">編輯卡片</button>';
      tabBar.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-pane]') : null;
        if (!btn) return;
        setMobilePane(btn.getAttribute('data-pane'));
      });
      root.appendChild(tabBar);
    }

    if (!root.querySelector('.anki-mobile-browser-quickbar')) {
      var quickBar = document.createElement('div');
      quickBar.className = 'anki-mobile-browser-quickbar';
      quickBar.innerHTML =
        '<button type="button" data-action="back-list">← 返回清單</button>' +
        '<button type="button" data-action="open-filter">篩選牌組 / 標籤</button>' +
        '<button type="button" data-action="open-preview">預覽卡片</button>' +
        '<button type="button" data-action="open-editor" class="is-primary">編輯此卡</button>';
      quickBar.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-action]') : null;
        if (!btn) return;
        var act = btn.getAttribute('data-action');
        if (act === 'back-list') setMobilePane('list');
        else if (act === 'open-filter') setMobilePane('sidebar');
        else if (act === 'open-editor') setMobilePane('editor');
        else if (act === 'open-preview') {
          var previewBtn = topBar.querySelector('button[title*="預覽"]') ||
            Array.from(topBar.querySelectorAll('button')).find(function (b) { return (b.textContent || '').trim() === '預覽'; });
          if (previewBtn) previewBtn.click();
        }
      });
      root.appendChild(quickBar);
      setMobilePane(root.getAttribute('data-mobile-pane') || 'list');
    }

    if (!aside._ankiMobileFilterBound) {
      aside._ankiMobileFilterBound = true;
      aside.addEventListener('click', function (ev) {
        if (window.innerWidth > 900) return;
        var target = ev.target;
        if (!target || target.tagName === 'INPUT') return;
        var text = (target.textContent || '').trim();
        var clickedChevron = text === '▼' || text === '▶';
        var searchInp = listPane.querySelector('input[placeholder*="搜尋卡片"]');
        var prevVal = searchInp ? searchInp.value : '';
        setTimeout(function () {
          var nextVal = searchInp ? searchInp.value : '';
          if (shouldAutoSwitchToListAfterFilter(prevVal, nextVal, clickedChevron)) setMobilePane('list');
        }, 45);
      });
    }

    if (!listPane._ankiMobileRowBound) {
      listPane._ankiMobileRowBound = true;
      listPane.addEventListener('dblclick', function (ev) {
        if (window.innerWidth > 900) return;
        var row = ev.target && ev.target.closest ? ev.target.closest('.grid.grid-cols-12') : null;
        if (row && !row.classList.contains('font-semibold')) setMobilePane('editor');
      });
    }
  }

  // Global browser shortcuts: Ctrl+A (Select All), Escape (Clear Multi-Select)
  window.addEventListener('keydown', function (e) {
    if (!document.querySelector('[data-anki-browser="true"]')) return;
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
    if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A') && lastCtx && Array.isArray(lastCtx.rows)) {
      e.preventDefault();
      lastCtx.rows.forEach(function (r) { if (r && r.card) selectedCardIds.add(r.card.id); });
      syncRowCheckboxes();
      updateSelectionBadge();
      toast('已全選 ' + selectedCardIds.size + ' 張卡片');
    } else if (e.key === 'Escape' && selectedCardIds.size > 0) {
      selectedCardIds.clear();
      syncRowCheckboxes();
      updateSelectionBadge();
    }
  });

  if (typeof window !== 'undefined') {
    window.__ANKI_OPEN_BROWSER_MENU__ = openBrowserMenu;
    window.__ANKI_OPEN_PREVIEW__ = openPreviewDialog;
    window.__ANKI_ENHANCE_MOBILE_BROWSER__ = enhanceMobileCardBrowser;
    window.__ANKI_BROWSER_SET_CTX__ = function (ctx) {
      lastCtx = ctx;
      injectMultiSelectCheckboxes();
    };
    window.__ANKI_BROWSER_OPEN_SAVED_SEARCHES__ = openSavedSearchesModal;
    window.__ANKI_BROWSER_OPEN_CHANGE_NOTETYPE__ = openChangeNoteTypeModal;
    window.__ANKI_BROWSER_OPEN_REPOSITION__ = openRepositionModal;
    window.__ANKI_BROWSER_ENGINE__ = {
      parseSetDueDateInput: parseSetDueDateInput,
      buildForgetCardPatch: buildForgetCardPatch,
      remapNoteFields: remapNoteFields,
      computeRepositionPlan: computeRepositionPlan,
      findDuplicateNoteGroups: findDuplicateNoteGroups,
      applyFindReplaceToNotes: applyFindReplaceToNotes
    };
  }

  if (typeof document !== 'undefined') {
    var startObserver = function () {
      enhanceMobileCardBrowser();
      var obs = new MutationObserver(function () {
        enhanceMobileCardBrowser();
      });
      if (document.body) obs.observe(document.body, { childList: true, subtree: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startObserver);
    else startObserver();
  }
})();
