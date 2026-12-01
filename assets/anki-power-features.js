(function () {
  'use strict';

  var DECK_OPTS_KEY = 'anki_ipad_deck_options_v1';
  var DECK_PRESETS_KEY = 'anki_ipad_deck_presets_v1';

  var DEFAULT_DECK_OPTS = {
    newPerDay: 20,
    revPerDay: 200,
    reviewsPerDay: 200,
    newIgnoreReviewLimit: false,
    learningSteps: '1m 10m',
    graduatingInterval: 1,
    easyInterval: 4,
    insertionOrder: 'sequential',
    relearningSteps: '10m',
    minInterval: 1,
    leechThreshold: 8,
    leechAction: 'tag',
    newGatherOrder: 'deck',
    newSortOrder: 'gather_order',
    newReviewOrder: 'mix',
    reviewSortOrder: 'due',
    fsrsEnabled: true,
    fsrsRetention: 90,
    maxInterval: 36500,
    enableFuzz: true,
    easyDays: [1, 1, 1, 1, 1, 1, 1],
    startingEase: 2.5,
    intervalModifier: 1.0,
    hardIntervalFactor: 1.2,
    easyBonus: 1.3,
    newIntervalAfterLapse: 0.0,
    buryNewSiblings: true,
    buryRevSiblings: true,
    buryReviewSiblings: true,
    buryInterdaySiblings: false,
    maxAnswerSeconds: 60,
    showOnScreenTimer: false,
    stopTimerOnAnswer: true,
    dontPlayAudioAuto: false,
    skipQuestionReplay: false
  };

  var DEFAULT_PRESETS = {
    '預設 (FSRS-6 90%)': Object.assign({}, DEFAULT_DECK_OPTS, { fsrsEnabled: true, fsrsRetention: 90 }),
    '考前衝刺 (FSRS-6 94%)': Object.assign({}, DEFAULT_DECK_OPTS, { fsrsEnabled: true, fsrsRetention: 94, newPerDay: 40, revPerDay: 400, reviewsPerDay: 400 }),
    '傳統 SM-2 預設': Object.assign({}, DEFAULT_DECK_OPTS, { fsrsEnabled: false, startingEase: 2.5, intervalModifier: 1.0, hardIntervalFactor: 1.2, easyBonus: 1.3 })
  };

  var FLAGS = [
    { id: 0, name: '無旗標', color: 'transparent' },
    { id: 1, name: '紅色旗標', color: '#ef4444' },
    { id: 2, name: '橘色旗標', color: '#f97316' },
    { id: 3, name: '綠色旗標', color: '#22c55e' },
    { id: 4, name: '藍色旗標', color: '#3b82f6' },
    { id: 5, name: '粉紅旗標', color: '#ec4899' },
    { id: 6, name: '青色旗標', color: '#14b8a6' },
    { id: 7, name: '紫色旗標', color: '#a855f7' }
  ];

  // Pure helper for Custom Study selection (testable in Node.js)
  function selectCustomStudyCards(cards, notes, reviewLogs, mode, params, nowMs) {
    var now = Number(nowMs) || Date.now();
    var nowSec = Math.floor(now / 1000);
    var noteMap = new Map((notes || []).map(function (n) { return [n.id, n]; }));
    // Exclude suspended (-1), buried (-2), or already borrowed (odid != null) cards
    var pool = (cards || []).filter(function (cd) { return cd.queue >= 0 && cd.odid == null; });
    var p = params || {};

    if (mode === 'forgotten') {
      var days = Math.max(1, Number(p.days) || 1);
      var since = now - days * 86400 * 1000;
      var lapsedIds = new Set((reviewLogs || []).filter(function (l) { return l.rating === 1 && l.reviewedAt >= since; }).map(function (l) { return l.cardId; }));
      return {
        cards: pool.filter(function (cd) { return lapsedIds.has(cd.id); }),
        reschedule: false
      };
    }
    if (mode === 'ahead') {
      var aheadDays = Math.max(1, Number(p.days) || 2);
      var cutoffSec = nowSec + aheadDays * 86400;
      return {
        cards: pool.filter(function (cd) {
          return cd.queue === 2 && Number(cd.due || 0) > nowSec && Number(cd.due || 0) <= cutoffSec;
        }).sort(function (a, b) { return (a.due || 0) - (b.due || 0); }),
        reschedule: true
      };
    }
    if (mode === 'preview_new') {
      var limN = Math.max(1, Number(p.limit) || 20);
      return {
        cards: pool.filter(function (cd) { return cd.queue === 0; }).slice(0, limN),
        reschedule: false
      };
    }
    if (mode === 'cram_all') {
      var limC = Math.max(1, Number(p.limit) || 100);
      return {
        cards: pool.slice(0, limC),
        reschedule: false
      };
    }
    if (mode === 'by_tag') {
      var tv = String(p.tag || '').trim().toLowerCase();
      return {
        cards: pool.filter(function (cd) {
          var nt = noteMap.get(cd.nid);
          return nt && Array.isArray(nt.tags) && nt.tags.some(function (t) { return String(t).toLowerCase().includes(tv); });
        }),
        reschedule: Boolean(p.reschedule)
      };
    }
    if (mode === 'flagged') {
      return {
        cards: pool.filter(function (cd) {
          var nt = noteMap.get(cd.nid);
          var hasMark = nt && Array.isArray(nt.tags) && nt.tags.includes('marked');
          return (cd.flags && cd.flags > 0) || hasMark;
        }),
        reschedule: Boolean(p.reschedule)
      };
    }
    return { cards: [], reschedule: false };
  }

  // Pure helpers for Rich Editor Cloze insertion, Sticky Fields, and Insertion Order (testable in Node.js)
  function insertNextClozeTag(text, selStart, selEnd, sameNumber) {
    var str = String(text || '');
    var s = Math.max(0, Math.min(str.length, Number(selStart) || 0));
    var e = Math.max(s, Math.min(str.length, Number(selEnd) || s));
    var maxN = 0;
    var re = /\{\{c(\d+)::/gi;
    var m;
    while ((m = re.exec(str)) !== null) {
      var n = Number(m[1]);
      if (n > maxN) maxN = n;
    }
    var nextN = sameNumber ? Math.max(1, maxN) : (maxN + 1);
    var selected = str.slice(s, e);
    var replacement = '{{c' + nextN + '::' + (selected || '填空') + '}}';
    return {
      value: str.slice(0, s) + replacement + str.slice(e),
      cursorPos: s + replacement.length,
      clozeNum: nextN
    };
  }

  function getNextFieldValuesWithSticky(model, prevValues, stickyMap) {
    var flds = (model && Array.isArray(model.flds)) ? model.flds : [];
    var prev = Array.isArray(prevValues) ? prevValues : [];
    var sm = stickyMap && typeof stickyMap === 'object' ? stickyMap : {};
    var mid = model && model.id != null ? String(model.id) : 'default';
    return flds.map(function (f, idx) {
      var key = mid + ':' + idx;
      var pinned = sm[key] !== undefined ? Boolean(sm[key]) : Boolean(f && f.sticky);
      return pinned ? String(prev[idx] || '') : '';
    });
  }

  function computeInsertionDue(deckOpts, existingNewCards, fallbackDue, randFn) {
    var order = deckOpts && deckOpts.insertionOrder === 'random' ? 'random' : 'sequential';
    if (order === 'random') {
      var r = typeof randFn === 'function' ? randFn() : Math.random();
      return Math.max(1, Math.floor(r * 1000000) + 1);
    }
    var maxDue = 0;
    (existingNewCards || []).forEach(function (c) {
      if (c && c.queue === 0 && Number(c.due || 0) > maxDue && Number(c.due || 0) < 1e9) {
        maxDue = Number(c.due);
      }
    });
    return maxDue > 0 ? (maxDue + 1) : (Number(fallbackDue) || Date.now());
  }

  function stripHtmlToPlainText(raw) {
    return String(raw || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function computeRestoredQueuePure(c) {
    if (c && c.origQueue != null && Number.isFinite(Number(c.origQueue)) && Number(c.origQueue) >= 0) {
      return Number(c.origQueue);
    }
    if (!c) return 0;
    if (c.type === 0) return 0;
    if (c.type === 1 || c.type === 3) return Number(c.ivl || 0) >= 1 ? 3 : 1;
    return 2;
  }

  function planSiblingBury(answeredCard, allCards, deckOpts, nowSec) {
    if (!answeredCard || answeredCard.nid == null || !Array.isArray(allCards)) return [];
    var opts = Object.assign({}, DEFAULT_DECK_OPTS, deckOpts || {});
    var buryNew = opts.buryNewSiblings !== false;
    var buryRev = (opts.buryRevSiblings !== false) && (opts.buryReviewSiblings !== false);
    var buryInterday = Boolean(opts.buryInterdaySiblings);
    if (!buryNew && !buryRev && !buryInterday) return [];
    var ts = Number.isFinite(Number(nowSec)) ? Number(nowSec) : Math.floor(Date.now() / 1000);
    return allCards.filter(function (c) {
      if (!c || c.nid !== answeredCard.nid || c.id === answeredCard.id) return false;
      if (c.queue < 0) return false;
      if (c.queue === 0) return buryNew;
      if (c.queue === 2) return buryRev;
      if (c.queue === 3) return buryInterday;
      return false;
    }).map(function (c) {
      return Object.assign({}, c, { queue: -2, buriedBy: 'sibling', origQueue: c.queue, mod: ts });
    });
  }

  function planUnburyCards(allCards, nowSec) {
    if (!Array.isArray(allCards)) return [];
    var ts = Number.isFinite(Number(nowSec)) ? Number(nowSec) : Math.floor(Date.now() / 1000);
    return allCards.filter(function (c) {
      return c && (c.queue === -2 || c.queue === -3);
    }).map(function (c) {
      var next = Object.assign({}, c, { queue: computeRestoredQueuePure(c), mod: ts });
      delete next.buriedBy;
      delete next.origQueue;
      return next;
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      DEFAULT_DECK_OPTS: DEFAULT_DECK_OPTS,
      selectCustomStudyCards: selectCustomStudyCards,
      insertNextClozeTag: insertNextClozeTag,
      getNextFieldValuesWithSticky: getNextFieldValuesWithSticky,
      computeInsertionDue: computeInsertionDue,
      stripHtmlToPlainText: stripHtmlToPlainText,
      computeRestoredQueue: computeRestoredQueuePure,
      planSiblingBury: planSiblingBury,
      planUnburyCards: planUnburyCards
    };
    return;
  }

  function loadAllDeckOpts() {
    if (window.__ANKI_STORE__ && window.__ANKI_STORE__.getDeckOptionsMap) {
      return window.__ANKI_STORE__.getDeckOptionsMap() || {};
    }
    try {
      var raw = localStorage.getItem(DECK_OPTS_KEY);
      if (raw) return JSON.parse(raw) || {};
    } catch (e) {}
    return {};
  }

  function normalizeDeckOpts(raw) {
    var merged = Object.assign({}, DEFAULT_DECK_OPTS, raw || {});
    if (raw && raw.reviewsPerDay != null && raw.revPerDay == null) merged.revPerDay = Number(raw.reviewsPerDay);
    if (raw && raw.revPerDay != null && raw.reviewsPerDay == null) merged.reviewsPerDay = Number(raw.revPerDay);
    if (raw && raw.buryReviewSiblings != null && raw.buryRevSiblings == null) merged.buryRevSiblings = Boolean(raw.buryReviewSiblings);
    if (raw && raw.buryRevSiblings != null && raw.buryReviewSiblings == null) merged.buryReviewSiblings = Boolean(raw.buryRevSiblings);
    if (!Array.isArray(merged.easyDays) || merged.easyDays.length !== 7) {
      merged.easyDays = [1, 1, 1, 1, 1, 1, 1];
    } else {
      merged.easyDays = merged.easyDays.map(function (v) { var n = Number(v); return isFinite(n) ? Math.max(0, Math.min(1, n)) : 1; });
    }
    return merged;
  }

  function getDeckOpts(deckId) {
    var all = loadAllDeckOpts();
    return normalizeDeckOpts(all[String(deckId)] || all['default'] || {});
  }

  function saveDeckOpts(deckId, opts) {
    var all = loadAllDeckOpts();
    var norm = normalizeDeckOpts(opts);
    norm.revPerDay = norm.reviewsPerDay;
    norm.buryRevSiblings = norm.buryReviewSiblings;
    all[String(deckId || 'default')] = norm;
    if (window.__ANKI_STORE__ && window.__ANKI_STORE__.setDeckOptionsMap) {
      window.__ANKI_STORE__.setDeckOptionsMap(all);
      return;
    }
    try { localStorage.setItem(DECK_OPTS_KEY, JSON.stringify(all)); } catch (e) {}
  }

  function loadPresets() {
    var stored = {};
    try {
      var raw = window.__ANKI_STORE__ ? window.__ANKI_STORE__.getItem(DECK_PRESETS_KEY) : localStorage.getItem(DECK_PRESETS_KEY);
      if (raw) stored = JSON.parse(raw) || {};
    } catch (e) {}
    return Object.assign({}, DEFAULT_PRESETS, stored);
  }

  function savePresets(map) {
    try {
      if (window.__ANKI_STORE__) window.__ANKI_STORE__.setItem(DECK_PRESETS_KEY, JSON.stringify(map || {}));
      else localStorage.setItem(DECK_PRESETS_KEY, JSON.stringify(map || {}));
    } catch (e) {}
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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

  var toastTimer = null;
  function showToast(msg) {
    var el = document.getElementById('anki-pf-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'anki-pf-toast';
      el.style.cssText = 'position:fixed;bottom:76px;left:50%;transform:translateX(-50%);background:#1f2328;color:#fff;font-size:12px;padding:7px 14px;border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,0.35);z-index:10050;transition:opacity 0.15s;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC",sans-serif;';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.style.opacity = '0'; }, 2400);
  }

  function makeModal(id, title, maxWidth) {
    var old = document.getElementById(id);
    if (old) old.remove();
    var c = theme();
    var overlay = document.createElement('div');
    overlay.id = id;
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9996;background:rgba(0,0,0,0.58);display:flex;align-items:center;justify-content:center;padding:14px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif;';
    overlay.addEventListener('click', function (e) { if (e.target === overlay) overlay.remove(); });
    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:' + maxWidth + 'px;max-height:88vh;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.45);display:flex;flex-direction:column;overflow:hidden;';
    win.innerHTML =
      '<div style="padding:9px 14px;border-bottom:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;background:' + c.bgTitle + ';flex-shrink:0;">' +
        '<span style="font-size:13px;font-weight:600;">' + esc(title) + '</span>' +
        '<button type="button" data-close="1" style="border:none;background:transparent;color:' + c.muted + ';font-size:15px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div data-body="1" style="padding:14px 16px;overflow-y:auto;flex:1;min-height:0;"></div>' +
      '<div data-foot="1" style="padding:10px 16px;border-top:1px solid ' + c.border + ';display:flex;justify-content:flex-end;gap:8px;background:' + c.bgTitle + ';flex-shrink:0;"></div>';
    win.querySelector('[data-close]').onclick = function () { overlay.remove(); };
    overlay.appendChild(win);
    document.body.appendChild(overlay);
    return { overlay: overlay, body: win.querySelector('[data-body]'), foot: win.querySelector('[data-foot]'), c: c };
  }

  // =========================================================================
  // 1. 牌組選項 (Deck Options + Option Group Presets + FSRS + SM-2 Fine-Tuning)
  // =========================================================================
  function openDeckOptionsDialog(deck) {
    var deckId = deck && deck.id ? deck.id : 'default';
    var deckName = deck && deck.name ? deck.name : '預設牌組';
    var opts = getDeckOpts(deckId);
    var m = makeModal('anki-deck-opts-dlg', '牌組選項 — ' + deckName, 700);
    var c = m.c;
    var inp = 'width:100%;padding:5px 9px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';outline:none;';
    var smallBtn = 'padding:5px 10px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;';

    function sec(title, inner) {
      return '<fieldset style="border:1px solid ' + c.border + ';border-radius:6px;padding:10px 14px 12px;margin:0 0 12px;background:' + c.bgPanel + ';"><legend style="font-size:12px;font-weight:600;padding:0 6px;">' + title + '</legend>' + inner + '</fieldset>';
    }
    function row(lbl, ctrl) {
      return '<div style="display:grid;grid-template-columns:1fr 180px;align-items:center;gap:10px;margin:6px 0;font-size:13px;"><span>' + lbl + '</span>' + ctrl + '</div>';
    }
    function chk(id, lbl, val) {
      return '<label style="display:flex;align-items:center;gap:8px;font-size:13px;margin:6px 0;cursor:pointer;"><input type="checkbox" data-do-chk="' + id + '" ' + (val ? 'checked' : '') + ' style="accent-color:' + c.accent + ';" /><span>' + lbl + '</span></label>';
    }

    function readFormIntoOpts() {
      var out = Object.assign({}, opts);
      m.body.querySelectorAll('[data-do-num]').forEach(function (el) { out[el.getAttribute('data-do-num')] = Number(el.value); });
      m.body.querySelectorAll('[data-do-txt]').forEach(function (el) { out[el.getAttribute('data-do-txt')] = el.value.trim(); });
      m.body.querySelectorAll('[data-do-sel]').forEach(function (el) { out[el.getAttribute('data-do-sel')] = el.value; });
      m.body.querySelectorAll('[data-do-chk]').forEach(function (el) { out[el.getAttribute('data-do-chk')] = el.checked; });
      var edEls = m.body.querySelectorAll('[data-do-ed]');
      if (edEls.length === 7) {
        var edArr = [1, 1, 1, 1, 1, 1, 1];
        edEls.forEach(function (el) {
          var idx = Number(el.getAttribute('data-do-ed'));
          if (idx >= 0 && idx < 7) edArr[idx] = Number(el.value);
        });
        out.easyDays = edArr;
      }
      out.revPerDay = out.reviewsPerDay;
      out.buryRevSiblings = out.buryReviewSiblings;
      return out;
    }

    function renderForm(curOpts) {
      var presets = loadPresets();
      var presetNames = Object.keys(presets);
      var ed = Array.isArray(curOpts.easyDays) && curOpts.easyDays.length === 7 ? curOpts.easyDays : [1, 1, 1, 1, 1, 1, 1];
      var dayLabels = ['週一', '週二', '週三', '週四', '週五', '週六', '週日'];
      var easyDaysGrid =
        '<div style="margin-top:8px;">' +
          '<div style="font-size:12px;margin-bottom:5px;">輕鬆日排程倍率 (Easy Days — 避開假日或忙碌日堆積)</div>' +
          '<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px;">' +
            dayLabels.map(function (dl, idx) {
              var v = Number(ed[idx]);
              return '<div style="display:flex;flex-direction:column;align-items:center;gap:2px;">' +
                '<span style="font-size:11px;color:' + c.muted + ';">' + dl + '</span>' +
                '<select data-do-ed="' + idx + '" style="width:100%;padding:3px 2px;font-size:11px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';">' +
                  '<option value="1"' + (v >= 0.9 ? ' selected' : '') + '>正常</option>' +
                  '<option value="0.5"' + (v >= 0.25 && v < 0.9 ? ' selected' : '') + '>減量</option>' +
                  '<option value="0"' + (v < 0.25 ? ' selected' : '') + '>最低</option>' +
                '</select>' +
              '</div>';
            }).join('') +
          '</div>' +
        '</div>';

      m.body.innerHTML =
        sec('選項群組預設集 (Option Group Presets)',
          '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;">' +
            '<select id="do-preset-sel" style="flex:1;min-width:170px;padding:5px 8px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';">' +
              presetNames.map(function (nm) { return '<option value="' + esc(nm) + '">' + esc(nm) + '</option>'; }).join('') +
            '</select>' +
            '<button type="button" id="do-preset-load" style="' + smallBtn + '">套用預設集</button>' +
            '<button type="button" id="do-preset-save" style="' + smallBtn + '">另存新預設集</button>' +
            '<button type="button" id="do-apply-sub" style="' + smallBtn + '">套用至子牌組</button>' +
            '<button type="button" id="do-apply-all" style="' + smallBtn + '">套用至全部牌組</button>' +
          '</div>' +
          '<div id="do-preset-save-row" style="display:none;margin-top:8px;gap:6px;align-items:center;">' +
            '<input type="text" id="do-preset-name" placeholder="輸入預設集名稱（例如：醫科考前）" style="flex:1;padding:5px 8px;font-size:12px;border-radius:5px;border:1px solid ' + c.accent + ';background:' + c.bgInput + ';color:' + c.text + ';" />' +
            '<button type="button" id="do-preset-save-ok" style="padding:5px 12px;font-size:12px;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">儲存</button>' +
          '</div>'
        ) +
        sec('每日上限 (Daily Limits)',
          row('每日新卡片上限', '<input type="number" min="0" max="9999" data-do-num="newPerDay" value="' + curOpts.newPerDay + '" style="' + inp + '" />') +
          row('每日複習上限', '<input type="number" min="0" max="9999" data-do-num="reviewsPerDay" value="' + curOpts.reviewsPerDay + '" style="' + inp + '" />') +
          chk('newIgnoreReviewLimit', '新卡片忽略每日複習上限（勾選時新卡額度不受複習上限擠壓）', curOpts.newIgnoreReviewLimit)
        ) +
        sec('新卡片與遺忘 (New Cards & Lapses)',
          row('學習步驟 (Learning Steps)', '<input type="text" data-do-txt="learningSteps" value="' + esc(curOpts.learningSteps) + '" style="' + inp + '" />') +
          row('畢業間隔（天）', '<input type="number" min="1" data-do-num="graduatingInterval" value="' + curOpts.graduatingInterval + '" style="' + inp + '" />') +
          row('簡單間隔（天）', '<input type="number" min="1" data-do-num="easyInterval" value="' + curOpts.easyInterval + '" style="' + inp + '" />') +
          row('新增卡片插入順序 (Insertion Order)', '<select data-do-sel="insertionOrder" style="' + inp + '"><option value="sequential" ' + (curOpts.insertionOrder !== 'random' ? 'selected' : '') + '>依序新增 (Sequential)</option><option value="random" ' + (curOpts.insertionOrder === 'random' ? 'selected' : '') + '>隨機位置 (Random)</option></select>') +
          row('重新學習步驟 (Relearning)', '<input type="text" data-do-txt="relearningSteps" value="' + esc(curOpts.relearningSteps) + '" style="' + inp + '" />') +
          row('難卡門檻 (Leech 失誤次數)', '<input type="number" min="1" data-do-num="leechThreshold" value="' + curOpts.leechThreshold + '" style="' + inp + '" />') +
          row('難卡處理動作', '<select data-do-sel="leechAction" style="' + inp + '"><option value="tag" ' + (curOpts.leechAction === 'tag' ? 'selected' : '') + '>僅加上 leech 標籤</option><option value="suspend" ' + (curOpts.leechAction === 'suspend' ? 'selected' : '') + '>暫停卡片並標記</option></select>')
        ) +
        sec('FSRS-6 記憶演算法與輕鬆日 (Free Spaced Repetition Scheduler)',
          chk('fsrsEnabled', '啟用 FSRS-6 演算法（21 項參數，建議搭配 <1d 學習步驟）', curOpts.fsrsEnabled) +
          row('目標記憶保留率 (Desired Retention %)', '<input type="number" min="70" max="97" data-do-num="fsrsRetention" value="' + curOpts.fsrsRetention + '" style="' + inp + '" />') +
          row('最大間隔（天）', '<input type="number" min="1" max="36500" data-do-num="maxInterval" value="' + curOpts.maxInterval + '" style="' + inp + '" />') +
          chk('enableFuzz', '啟用間隔隨機抖動 (Interval Fuzz，避免同日堆積)', curOpts.enableFuzz !== false) +
          easyDaysGrid +
          '<div style="margin-top:10px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
            '<span style="font-size:12px;color:' + c.muted + ';">個人化 FSRS-6 21 項權重、CMRR 建議保留率與工作量模擬器</span>' +
            '<button type="button" id="do-open-fsrs-opt" style="padding:5px 12px;font-size:12px;font-weight:600;border-radius:5px;border:1px solid ' + c.accent + ';background:rgba(47,101,214,0.14);color:' + c.text + ';cursor:pointer;">⚡ FSRS-6 優化器 / 模擬器</button>' +
          '</div>'
        ) +
        sec('進階 SM-2 參數（關閉 FSRS 時生效）',
          row('起始容易度 (Starting Ease)', '<input type="number" step="0.05" min="1.3" max="5" data-do-num="startingEase" value="' + (curOpts.startingEase || 2.5) + '" style="' + inp + '" />') +
          row('間隔修飾係數 (Interval Modifier)', '<input type="number" step="0.05" min="0.2" max="3" data-do-num="intervalModifier" value="' + (curOpts.intervalModifier || 1.0) + '" style="' + inp + '" />') +
          row('困難係數 (Hard Interval Factor)', '<input type="number" step="0.05" min="0.5" max="2" data-do-num="hardIntervalFactor" value="' + (curOpts.hardIntervalFactor || 1.2) + '" style="' + inp + '" />') +
          row('簡單獎勵 (Easy Bonus)', '<input type="number" step="0.05" min="1.0" max="3" data-do-num="easyBonus" value="' + (curOpts.easyBonus || 1.3) + '" style="' + inp + '" />') +
          row('遺忘後新間隔比例 (New Interval)', '<input type="number" step="0.05" min="0" max="1" data-do-num="newIntervalAfterLapse" value="' + (curOpts.newIntervalAfterLapse || 0) + '" style="' + inp + '" />')
        ) +
        sec('顯示順序與擱置兄弟卡 (Display Order & Burying)',
          row('新卡片收集順序 (Gather Order)', '<select data-do-sel="newGatherOrder" style="' + inp + '"><option value="deck" ' + (curOpts.newGatherOrder === 'deck' ? 'selected' : '') + '>依牌組順序</option><option value="ascending" ' + (curOpts.newGatherOrder === 'ascending' ? 'selected' : '') + '>依建立位置升冪</option><option value="descending" ' + (curOpts.newGatherOrder === 'descending' ? 'selected' : '') + '>依建立位置降冪</option><option value="random_notes" ' + (curOpts.newGatherOrder === 'random_notes' ? 'selected' : '') + '>隨機筆記</option><option value="random_cards" ' + (curOpts.newGatherOrder === 'random_cards' ? 'selected' : '') + '>隨機卡片</option></select>') +
          row('新卡片排序方式 (New Sort Order)', '<select data-do-sel="newSortOrder" style="' + inp + '"><option value="gather_order" ' + (curOpts.newSortOrder === 'gather_order' ? 'selected' : '') + '>依收集順序</option><option value="card_template" ' + (curOpts.newSortOrder === 'card_template' ? 'selected' : '') + '>依卡片範本順序</option><option value="random_notes" ' + (curOpts.newSortOrder === 'random_notes' ? 'selected' : '') + '>隨機筆記</option><option value="random_cards" ' + (curOpts.newSortOrder === 'random_cards' ? 'selected' : '') + '>隨機卡片</option></select>') +
          row('新卡片與複習順序', '<select data-do-sel="newReviewOrder" style="' + inp + '"><option value="mix" ' + (curOpts.newReviewOrder === 'mix' ? 'selected' : '') + '>與複習卡片混合</option><option value="new_first" ' + (curOpts.newReviewOrder === 'new_first' ? 'selected' : '') + '>先顯示新卡片</option><option value="review_first" ' + (curOpts.newReviewOrder === 'review_first' ? 'selected' : '') + '>先顯示複習卡片</option></select>') +
          row('複習卡片排序 (Review Sort)', '<select data-do-sel="reviewSortOrder" style="' + inp + '"><option value="due" ' + (curOpts.reviewSortOrder === 'due' ? 'selected' : '') + '>到期日升冪（預設）</option><option value="due_random" ' + (curOpts.reviewSortOrder === 'due_random' ? 'selected' : '') + '>同日隨機</option><option value="ascending_ivl" ' + (curOpts.reviewSortOrder === 'ascending_ivl' ? 'selected' : '') + '>間隔由短到長</option><option value="descending_ivl" ' + (curOpts.reviewSortOrder === 'descending_ivl' ? 'selected' : '') + '>間隔由長到短</option><option value="ascending_ease" ' + (curOpts.reviewSortOrder === 'ascending_ease' ? 'selected' : '') + '>容易度由低到高</option><option value="descending_ease" ' + (curOpts.reviewSortOrder === 'descending_ease' ? 'selected' : '') + '>容易度由高到低</option><option value="relative_overdueness" ' + (curOpts.reviewSortOrder === 'relative_overdueness' ? 'selected' : '') + '>相對逾期比例（優先搶救）</option><option value="random" ' + (curOpts.reviewSortOrder === 'random' ? 'selected' : '') + '>完全隨機</option></select>') +
          chk('buryNewSiblings', '擱置同筆記的新卡片兄弟卡（直到隔日）', curOpts.buryNewSiblings) +
          chk('buryReviewSiblings', '擱置同筆記的複習兄弟卡（直到隔日）', curOpts.buryReviewSiblings) +
          chk('buryInterdaySiblings', '擱置跨日學習兄弟卡', curOpts.buryInterdaySiblings)
        ) +
        sec('計時器與音訊 (Timers & Audio)',
          row('最大作答記錄秒數', '<input type="number" min="10" max="600" data-do-num="maxAnswerSeconds" value="' + curOpts.maxAnswerSeconds + '" style="' + inp + '" />') +
          chk('showOnScreenTimer', '在複習畫面顯示即時作答計時器', curOpts.showOnScreenTimer) +
          chk('stopTimerOnAnswer', '顯示答案時停止畫面計時器', curOpts.stopTimerOnAnswer) +
          chk('dontPlayAudioAuto', '不自動播放音訊', curOpts.dontPlayAudioAuto)
        );

      var optBtn = m.body.querySelector('#do-open-fsrs-opt');
      if (optBtn) {
        optBtn.onclick = function () {
          if (window.__ANKI_OPEN_FSRS_OPTIMIZER__) window.__ANKI_OPEN_FSRS_OPTIMIZER__(deck);
        };
      }
      var loadBtn = m.body.querySelector('#do-preset-load');
      if (loadBtn) {
        loadBtn.onclick = function () {
          var nm = m.body.querySelector('#do-preset-sel').value;
          var pMap = loadPresets();
          if (pMap[nm]) {
            opts = normalizeDeckOpts(pMap[nm]);
            renderForm(opts);
            showToast('已套用預設集「' + nm + '」（按儲存選項生效）');
          }
        };
      }
      var savePBtn = m.body.querySelector('#do-preset-save');
      var savePRow = m.body.querySelector('#do-preset-save-row');
      if (savePBtn && savePRow) {
        savePBtn.onclick = function () {
          savePRow.style.display = savePRow.style.display === 'flex' ? 'none' : 'flex';
          var nmInp = m.body.querySelector('#do-preset-name');
          if (nmInp) nmInp.focus();
        };
      }
      var savePOk = m.body.querySelector('#do-preset-save-ok');
      if (savePOk) {
        savePOk.onclick = function () {
          var nm = (m.body.querySelector('#do-preset-name').value || '').trim();
          if (!nm) return;
          var pMap = loadPresets();
          pMap[nm] = readFormIntoOpts();
          savePresets(pMap);
          opts = pMap[nm];
          renderForm(opts);
          showToast('已儲存選項群組預設集「' + nm + '」');
        };
      }
      var applySubBtn = m.body.querySelector('#do-apply-sub');
      if (applySubBtn) {
        applySubBtn.onclick = async function () {
          var db = window.__ANKI_DB__;
          var cur = readFormIntoOpts();
          saveDeckOpts(deckId, cur);
          if (db && deck && deck.name) {
            var allD = await db.decks.toArray();
            var pref = deck.name + '::';
            var cnt = 0;
            allD.forEach(function (d) {
              if (d.id === deck.id || String(d.name || '').startsWith(pref)) {
                saveDeckOpts(d.id, cur);
                cnt++;
              }
            });
            showToast('已套用設定至 ' + cnt + ' 個牌組（含子牌組）');
          }
        };
      }
      var applyAllBtn = m.body.querySelector('#do-apply-all');
      if (applyAllBtn) {
        applyAllBtn.onclick = async function () {
          var db = window.__ANKI_DB__;
          var cur = readFormIntoOpts();
          saveDeckOpts('default', cur);
          if (db) {
            var allD = await db.decks.toArray();
            allD.forEach(function (d) { saveDeckOpts(d.id, cur); });
            showToast('已套用設定至全部 ' + allD.length + ' 個牌組');
          }
        };
      }
    }

    renderForm(opts);

    m.foot.innerHTML =
      '<button type="button" id="do-cancel" style="padding:6px 16px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
      '<button type="button" id="do-save" style="padding:6px 18px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">儲存選項</button>';

    m.foot.querySelector('#do-cancel').onclick = function () { m.overlay.remove(); };
    m.foot.querySelector('#do-save').onclick = function () {
      opts = readFormIntoOpts();
      saveDeckOpts(deckId, opts);
      m.overlay.remove();
      showToast('已儲存「' + deckName + '」的牌組選項');
      updateTimerVisibility();
    };
  }

  // =========================================================================
  // 2. 自訂學習 (True Filtered-Deck Borrowing Custom Study 6-Mode Dialog)
  // =========================================================================
  function openCustomStudyDialog(deck) {
    var deckName = deck && deck.name ? deck.name : '';
    var m = makeModal('anki-custom-study-dlg', '自訂學習 — ' + (deckName || '全部牌組'), 560);
    var c = m.c;
    var numStyle = 'width:70px;padding:3px 6px;font-size:13px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';margin:0 4px;';

    m.body.innerHTML =
      '<div style="font-size:12px;color:' + c.muted + ';margin-bottom:10px;line-height:1.5;">使用桌面版相同的「借用原卡 (Filtered Deck)」機制，不會複製重複卡片；預覽與考前衝刺模式不會破壞原始排程。</div>' +
      '<div style="display:flex;flex-direction:column;gap:10px;font-size:13px;">' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="cs-mode" value="forgotten" checked style="accent-color:' + c.accent + ';" /><span>複習最近遺忘的卡片（過去 <input type="number" id="cs-forgot-days" value="1" min="1" max="30" style="' + numStyle + '" /> 天內按過「重來」，僅練習不重排）</span></label>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="cs-mode" value="ahead" style="accent-color:' + c.accent + ';" /><span>提前複習（將未來 <input type="number" id="cs-ahead-days" value="2" min="1" max="30" style="' + numStyle + '" /> 天內到期卡片提前加入，依回答重排）</span></label>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="cs-mode" value="preview_new" style="accent-color:' + c.accent + ';" /><span>預覽新卡片（取此牌組最多 <input type="number" id="cs-new-cnt" value="20" min="1" max="500" style="' + numStyle + '" /> 張新卡，僅預覽不改排程）</span></label>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="cs-mode" value="cram_all" style="accent-color:' + c.accent + ';" /><span>考前衝刺（納入此牌組所有卡片，上限 <input type="number" id="cs-cram-cnt" value="100" min="1" max="2000" style="' + numStyle + '" /> 張，不破壞原排程）</span></label>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="cs-mode" value="by_tag" style="accent-color:' + c.accent + ';" /><span>依標籤集中學習：<input type="text" id="cs-tag" placeholder="輸入標籤關鍵字" style="width:160px;padding:4px 8px;font-size:13px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';" /></span></label>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="cs-mode" value="flagged" style="accent-color:' + c.accent + ';" /><span>複習已加旗標或標示 (marked) 的重點卡片</span></label>' +
      '</div>';

    m.foot.innerHTML =
      '<button type="button" id="cs-cancel" style="padding:6px 16px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
      '<button type="button" id="cs-ok" style="padding:6px 18px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">建立自訂學習階段</button>';

    m.foot.querySelector('#cs-cancel').onclick = function () { m.overlay.remove(); };
    m.foot.querySelector('#cs-ok').onclick = async function () {
      var db = window.__ANKI_DB__;
      if (!db) return;
      var mode = (m.body.querySelector('input[name="cs-mode"]:checked') || {}).value || 'cram_all';
      var allDecks = await db.decks.toArray();
      var targetIds = null;
      if (deck && deck.name) {
        var pref = deck.name + '::';
        targetIds = new Set(allDecks.filter(function (d) { return d.id === deck.id || String(d.name || '').startsWith(pref); }).map(function (d) { return d.id; }));
      }
      var cards = (await db.cards.toArray()).filter(function (cd) { return !targetIds || targetIds.has(cd.did); });
      var notes = await db.notes.toArray();
      var logs = mode === 'forgotten' ? await db.reviewLogs.toArray() : [];

      var params = {
        days: mode === 'ahead'
          ? Math.max(1, Number(m.body.querySelector('#cs-ahead-days').value) || 2)
          : Math.max(1, Number(m.body.querySelector('#cs-forgot-days').value) || 1),
        limit: mode === 'preview_new'
          ? Math.max(1, Number(m.body.querySelector('#cs-new-cnt').value) || 20)
          : Math.max(1, Number(m.body.querySelector('#cs-cram-cnt').value) || 100),
        tag: (m.body.querySelector('#cs-tag').value || '').trim(),
        reschedule: false
      };

      var result = selectCustomStudyCards(cards, notes, logs, mode, params, Date.now());
      if (result.cards.length === 0) {
        showToast('找不到符合此自訂學習條件的卡片');
        return;
      }

      var newId = Date.now();
      var nowSec = Math.floor(newId / 1000);
      var title = '自訂學習階段 (' + (deckName ? deckName.split('::').pop() : '全部') + ')';
      var newDeck = {
        id: newId,
        name: title,
        description: 'Custom Study: ' + mode,
        isFiltered: true,
        filteredConfig: {
          query1: deckName ? ('deck:"' + deckName + '"') : '',
          limit1: result.cards.length,
          order1: 'due',
          enableSecond: false,
          reschedule: result.reschedule,
          customStudyMode: mode
        },
        createdAt: nowSec
      };
      // True odid borrowing (no duplicate cards created!)
      var borrowed = result.cards.map(function (cd, idx) {
        return Object.assign({}, cd, {
          odid: cd.did,
          odue: cd.due,
          oqueue: cd.queue,
          otype: cd.type,
          oivl: cd.ivl,
          ofactor: cd.factor,
          oreps: cd.reps,
          olapses: cd.lapses,
          oleft: cd.left,
          did: newId,
          due: result.reschedule ? cd.due : (idx + 1),
          queue: result.reschedule ? cd.queue : 1,
          mod: nowSec
        });
      });

      await db.transaction('rw', [db.decks, db.cards], async function () {
        await db.decks.put(newDeck);
        await db.cards.bulkPut(borrowed);
      });
      m.overlay.remove();
      showToast('已建立自訂學習階段（借用 ' + borrowed.length + ' 張原卡，不產生重複）');
      setTimeout(function () { window.location.reload(); }, 450);
    };
  }

  // =========================================================================
  // 3. 卡片資訊 (Official Card Info Modal, shortcut: I)
  // =========================================================================
  async function openCardInfoDialog(card) {
    var db = window.__ANKI_DB__;
    if (!db || !card) { showToast('目前沒有正在複習的卡片'); return; }
    var freshCard = (await db.cards.get(card.id)) || card;
    var note = await db.notes.get(freshCard.nid);
    var deck = await db.decks.get(freshCard.did);
    var logs = (await db.reviewLogs.where('cardId').equals(freshCard.id).toArray()).sort(function (a, b) { return b.reviewedAt - a.reviewedAt; });

    var m = makeModal('anki-card-info-dlg', '卡片資訊 (Card Info)', 560);
    var c = m.c;
    var qLabel = { '-3': '已擱置 — 手動 (Buried Manually)', '-2': '已擱置 — 兄弟卡 (Buried Sibling)', '-1': '已暫停 (Suspended)', '0': '新卡片 (New)', '1': '學習中 (Learning)', '2': '複習中 (Review)', '3': '跨日學習' }[String(freshCard.queue)] || String(freshCard.queue);
    var flagObj = FLAGS[freshCard.flags || 0] || FLAGS[0];
    var totalSec = Math.round(logs.reduce(function (s, l) { return s + (l.timeSpentMs || 0); }, 0) / 1000);
    var addedStr = new Date(freshCard.nid > 1e12 ? freshCard.nid : freshCard.id).toLocaleString('zh-TW');

    var logsHtml = logs.length === 0
      ? '<div style="padding:10px;color:' + c.muted + ';font-size:12px;">尚無複習紀錄</div>'
      : '<table style="width:100%;border-collapse:collapse;font-size:12px;"><thead><tr style="border-bottom:1px solid ' + c.border + ';color:' + c.muted + ';"><th style="text-align:left;padding:4px 6px;">日期</th><th>評分</th><th>間隔</th><th>容易度</th><th>耗時</th></tr></thead><tbody>' +
        logs.slice(0, 20).map(function (l) {
          var rTxt = ['', '重來', '困難', '良好', '簡單'][l.rating] || l.rating;
          return '<tr style="border-bottom:1px solid ' + c.border + ';"><td style="padding:4px 6px;">' + new Date(l.reviewedAt).toLocaleString('zh-TW') + '</td><td style="text-align:center;">' + rTxt + '</td><td style="text-align:center;">' + (l.newIvl || 0) + ' 天</td><td style="text-align:center;">' + Math.round((l.newFactor || 2500) / 10) + '%</td><td style="text-align:center;">' + ((l.timeSpentMs || 0) / 1000).toFixed(1) + 's</td></tr>';
        }).join('') + '</tbody></table>';

    m.body.innerHTML =
      '<div style="display:grid;grid-template-columns:120px 1fr;row-gap:6px;column-gap:10px;font-size:13px;margin-bottom:14px;background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px;">' +
        '<span style="color:' + c.muted + ';">牌組</span><span>' + esc(deck ? deck.name : freshCard.did) + '</span>' +
        '<span style="color:' + c.muted + ';">狀態</span><span>' + esc(qLabel) + '</span>' +
        '<span style="color:' + c.muted + ';">旗標</span><span><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:' + flagObj.color + ';border:1px solid ' + c.border + ';margin-right:6px;"></span>' + esc(flagObj.name) + '</span>' +
        '<span style="color:' + c.muted + ';">間隔 / 容易度</span><span>' + (freshCard.ivl || 0) + ' 天 / ' + Math.round((freshCard.factor || 2500) / 10) + '%</span>' +
        '<span style="color:' + c.muted + ';">複習 / 遺忘次數</span><span>' + (freshCard.reps || 0) + ' 次 / ' + (freshCard.lapses || 0) + ' 次</span>' +
        '<span style="color:' + c.muted + ';">總花費時間</span><span>' + totalSec + ' 秒</span>' +
        '<span style="color:' + c.muted + ';">標籤</span><span>' + esc(note && note.tags ? note.tags.join(', ') || '（無）' : '（無）') + '</span>' +
        '<span style="color:' + c.muted + ';">建立時間</span><span>' + esc(addedStr) + '</span>' +
        '<span style="color:' + c.muted + ';">Card / Note ID</span><span style="font-family:monospace;font-size:12px;">' + freshCard.id + ' / ' + freshCard.nid + '</span>' +
      '</div>' +
      '<div style="font-size:12px;font-weight:600;margin-bottom:6px;">最近複習紀錄</div>' +
      '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;overflow:hidden;">' + logsHtml + '</div>';

    m.foot.innerHTML = '<button type="button" id="ci-ok" style="padding:6px 18px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">關閉</button>';
    m.foot.querySelector('#ci-ok').onclick = function () { m.overlay.remove(); };
  }

  // =========================================================================
  // 4. CARD ACTIONS: Flag (Ctrl+1..7), Mark (*), Bury (-/=), Suspend (@/!), Set Due Date (Ctrl+Shift+D), Forget (Ctrl+Alt+N)
  // =========================================================================
  async function setCardFlag(card, flagNum) {
    var db = window.__ANKI_DB__;
    if (!db || !card) return;
    var next = (card.flags === flagNum) ? 0 : flagNum;
    card.flags = next;
    await db.cards.update(card.id, { flags: next });
    renderFlagBadge(next);
    showToast(next === 0 ? '已清除卡片旗標' : '已標記為「' + FLAGS[next].name + '」');
  }

  async function toggleMarkNote(card) {
    var db = window.__ANKI_DB__;
    if (!db || !card) return;
    var note = await db.notes.get(card.nid);
    if (!note) return;
    var tags = Array.isArray(note.tags) ? note.tags.slice() : [];
    var idx = tags.indexOf('marked');
    if (idx >= 0) { tags.splice(idx, 1); showToast('已取消標示筆記'); }
    else { tags.push('marked'); showToast('已標示筆記（加入 marked 標籤）'); }
    await db.notes.update(note.id, { tags: tags });
  }

  function computeRestoredQueue(cd) {
    if (cd && cd.origQueue != null && Number(cd.origQueue) >= 0) return Number(cd.origQueue);
    if (cd && cd.type === 1) return 1;
    if (cd && cd.type === 3) return 3;
    return (cd && cd.reps > 0) ? 2 : 0;
  }

  async function buryCardOrNote(card, wholeNote, skipCb) {
    var db = window.__ANKI_DB__;
    if (!db || !card) return;
    if (wholeNote) {
      var siblings = await db.cards.where('nid').equals(card.nid).toArray();
      await Promise.all(siblings.map(function (c) {
        var oq = c.queue >= 0 ? c.queue : (c.origQueue != null ? c.origQueue : (c.reps > 0 ? 2 : 0));
        return db.cards.update(c.id, { queue: -3, buriedBy: 'manual', origQueue: oq });
      }));
      showToast('已擱置此筆記的所有卡片（共 ' + siblings.length + ' 張）');
    } else {
      var oq1 = card.queue >= 0 ? card.queue : (card.origQueue != null ? card.origQueue : (card.reps > 0 ? 2 : 0));
      await db.cards.update(card.id, { queue: -3, buriedBy: 'manual', origQueue: oq1 });
      showToast('已擱置此卡片（今日不再出現）');
    }
    try { window.dispatchEvent(new CustomEvent('anki:db-changed', { detail: { source: 'bury' } })); } catch (e) {}
    if (typeof skipCb === 'function') skipCb();
  }

  async function burySiblingsAfterAnswer(answeredCard, updatedOrOpts, maybeDeckOpts) {
    var db = window.__ANKI_DB__;
    if (!db || !answeredCard || answeredCard.nid == null) return [];
    var deckOpts = maybeDeckOpts !== undefined ? maybeDeckOpts : (updatedOrOpts && updatedOrOpts.id == null ? updatedOrOpts : null);
    var opts = deckOpts || getDeckOpts(answeredCard.did);
    var siblings = await db.cards.where('nid').equals(answeredCard.nid).toArray();
    var toBury = planSiblingBury(answeredCard, siblings, opts);
    if (!toBury.length) return [];
    await Promise.all(toBury.map(function (c) {
      return db.cards.update(c.id, { queue: -2, buriedBy: 'sibling', origQueue: c.origQueue });
    }));
    return toBury.map(function (c) { return c.id; });
  }

  async function autoUnburyOnNewDay() {
    var db = window.__ANKI_DB__;
    if (!db || !db.cards) return 0;
    var prefs = window.__ANKI_PREFS__ || {};
    var dayStartSec = (typeof window.__ANKI_GET_STUDY_DAY_START__ === 'function')
      ? window.__ANKI_GET_STUDY_DAY_START__(Date.now(), prefs.nextDayStartsAt)
      : Math.floor(Date.now() / 86400000) * 86400;
    var profId = (window.__ANKI_PROFILE__ && window.__ANKI_PROFILE__.id) || 'default';
    var key = 'anki_ipad_last_unbury_day_' + profId;
    var prevDay = 0;
    try { prevDay = Number(localStorage.getItem(key) || 0); } catch (e) {}
    if (prevDay >= dayStartSec) return 0;
    var all = await db.cards.toArray();
    var buried = all.filter(function (c) { return c.queue === -2 || c.queue === -3; });
    if (buried.length > 0) {
      await Promise.all(buried.map(function (c) {
        return db.cards.update(c.id, { queue: computeRestoredQueue(c), buriedBy: undefined, origQueue: undefined });
      }));
      try { window.dispatchEvent(new CustomEvent('anki:db-changed', { detail: { source: 'auto-unbury-new-day', count: buried.length } })); } catch (e) {}
    }
    try { localStorage.setItem(key, String(dayStartSec)); } catch (e) {}
    return buried.length;
  }

  async function suspendCardOrNote(card, wholeNote, skipCb) {
    var db = window.__ANKI_DB__;
    if (!db || !card) return;
    if (wholeNote) {
      var siblings = await db.cards.where('nid').equals(card.nid).toArray();
      await Promise.all(siblings.map(function (c) { return db.cards.update(c.id, { queue: -1 }); }));
      showToast('已暫停此筆記的所有卡片（共 ' + siblings.length + ' 張）');
    } else {
      await db.cards.update(card.id, { queue: -1 });
      showToast('已暫停此卡片（可於工具選單或瀏覽器解除）');
    }
    if (typeof skipCb === 'function') skipCb();
  }

  async function setDueDatePrompt(card) {
    var db = window.__ANKI_DB__;
    if (!db || !card) return;
    var input = window.prompt('設定到期日（預設保留原間隔 ivl；加 ! 可同時改寫間隔，例如 0、3、1-7 或 5!）：', '0');
    if (input == null) return;
    var raw = input.trim();
    var alsoUpdateIvl = raw.endsWith('!');
    var expr = alsoUpdateIvl ? raw.slice(0, -1).trim() : raw;
    var days = 0;
    var range = expr.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      var lo = Number(range[1]), hi = Number(range[2]);
      days = lo + Math.floor(Math.random() * (Math.max(lo, hi) - lo + 1));
    } else {
      days = Math.max(0, Number(expr) || 0);
    }
    var dueTs = Math.floor(Date.now() / 1000) + days * 86400;
    var nextIvl = alsoUpdateIvl ? Math.max(1, days) : (Number(card.ivl) > 0 ? Number(card.ivl) : Math.max(1, days));
    await db.cards.update(card.id, { queue: 2, type: 2, ivl: nextIvl, due: dueTs });
    showToast('已將到期日設為 ' + (days === 0 ? '今天' : days + ' 天後') + (alsoUpdateIvl ? ('（同時更新間隔為 ' + nextIvl + ' 天）') : '（已保留原本間隔）'));
  }

  async function forgetCard(card, reloadCb) {
    var db = window.__ANKI_DB__;
    if (!db || !card) return;
    if (!window.confirm('確定要將此卡片重設為「新卡片」（遺忘學習進度）嗎？')) return;
    await db.cards.update(card.id, { type: 0, queue: 0, ivl: 0, reps: 0, lapses: 0, factor: 2500, left: 0 });
    showToast('已將卡片重設為新卡片');
    if (typeof reloadCb === 'function') reloadCb();
  }

  // =========================================================================
  // 5. REVIEWER "更多 (More)" POPOVER MENU
  // =========================================================================
  function openMoreMenu(card, deck, skipCb, reloadCb, anchorEl) {
    var old = document.getElementById('anki-more-popover');
    if (old) { old.remove(); return; }
    var c = theme();
    var pop = document.createElement('div');
    pop.id = 'anki-more-popover';
    var rect = anchorEl ? anchorEl.getBoundingClientRect() : { right: window.innerWidth - 16, bottom: 56 };
    pop.style.cssText =
      'position:fixed;top:' + Math.min(window.innerHeight - 360, rect.bottom + 6) + 'px;right:' + Math.max(12, window.innerWidth - rect.right) + 'px;' +
      'z-index:9995;width:240px;background:' + c.bgPanel + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 12px 32px rgba(0,0,0,0.35);padding:5px;font-size:12px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC",sans-serif;';

    var flagDots = FLAGS.slice(1).map(function (f) {
      return '<button type="button" data-m-flag="' + f.id + '" title="' + f.name + ' (Ctrl+' + f.id + ')" style="width:20px;height:20px;border-radius:50%;background:' + f.color + ';border:' + (card && card.flags === f.id ? '2px solid #fff' : '1px solid rgba(0,0,0,0.2)') + ';cursor:pointer;"></button>';
    }).join('');

    function item(act, label, kbd) {
      return '<button type="button" data-m-act="' + act + '" style="width:100%;display:flex;justify-content:space-between;align-items:center;padding:6px 9px;border:none;background:transparent;color:' + c.text + ';border-radius:4px;cursor:pointer;text-align:left;"><span>' + label + '</span><span style="color:' + c.muted + ';font-size:11px;font-family:monospace;">' + kbd + '</span></button>';
    }

    pop.innerHTML =
      '<div style="padding:4px 8px 6px;border-bottom:1px solid ' + c.border + ';margin-bottom:4px;">' +
        '<div style="font-size:11px;color:' + c.muted + ';margin-bottom:5px;">旗標卡片 (Ctrl+1~7)</div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;">' + flagDots +
          '<button type="button" data-m-flag="0" title="清除旗標" style="font-size:11px;border:1px solid ' + c.border + ';background:transparent;color:' + c.muted + ';border-radius:4px;padding:1px 5px;cursor:pointer;">無</button>' +
        '</div>' +
      '</div>' +
      item('mark', '標示筆記 (Mark)', '*') +
      item('bury-card', '擱置卡片 (Bury)', '-') +
      item('bury-note', '擱置筆記', '=') +
      item('suspend-card', '暫停卡片 (Suspend)', '@') +
      item('suspend-note', '暫停筆記', '!') +
      '<div style="height:1px;background:' + c.border + ';margin:4px 2px;"></div>' +
      item('info', '卡片資訊 (Card Info)', 'I') +
      item('due', '設定到期日...', 'Ctrl+Shift+D') +
      item('forget', '遺忘 / 重設卡片', 'Ctrl+Alt+N') +
      '<div style="height:1px;background:' + c.border + ';margin:4px 2px;"></div>' +
      item('opts', '牌組選項 (FSRS / 計時器)', 'O') +
      item('shortcuts', '快捷鍵總覽', '?');

    pop.querySelectorAll('[data-m-flag]').forEach(function (b) {
      b.onclick = function () { pop.remove(); setCardFlag(card, Number(b.getAttribute('data-m-flag'))); };
    });
    pop.querySelectorAll('[data-m-act]').forEach(function (b) {
      b.onmouseenter = function () { b.style.background = c.accent; b.style.color = '#fff'; };
      b.onmouseleave = function () { b.style.background = 'transparent'; b.style.color = c.text; };
      b.onclick = function () {
        var a = b.getAttribute('data-m-act');
        pop.remove();
        if (a === 'mark') toggleMarkNote(card);
        else if (a === 'bury-card') buryCardOrNote(card, false, skipCb);
        else if (a === 'bury-note') buryCardOrNote(card, true, skipCb);
        else if (a === 'suspend-card') suspendCardOrNote(card, false, skipCb);
        else if (a === 'suspend-note') suspendCardOrNote(card, true, skipCb);
        else if (a === 'info') openCardInfoDialog(card);
        else if (a === 'due') setDueDatePrompt(card);
        else if (a === 'forget') forgetCard(card, reloadCb);
        else if (a === 'opts') openDeckOptionsDialog(deck);
        else if (a === 'shortcuts') openShortcutsDialog();
      };
    });

    document.body.appendChild(pop);
    setTimeout(function () {
      function dismiss(ev) {
        if (!pop.contains(ev.target)) { pop.remove(); document.removeEventListener('mousedown', dismiss); }
      }
      document.addEventListener('mousedown', dismiss);
    }, 10);
  }

  // =========================================================================
  // 6. UNBURY ALL / SUSPENDED & FLAGGED MANAGER / SHORTCUTS CHEAT SHEET
  // =========================================================================
  async function unburyAllCards() {
    var db = window.__ANKI_DB__;
    if (!db) return;
    var all = await db.cards.toArray();
    var buried = all.filter(function (c) { return c.queue === -2 || c.queue === -3; });
    if (buried.length === 0) { showToast('目前沒有已擱置的卡片'); return; }
    await Promise.all(buried.map(function (c) {
      return db.cards.update(c.id, { queue: computeRestoredQueue(c), buriedBy: undefined, origQueue: undefined });
    }));
    showToast('已解除 ' + buried.length + ' 張擱置卡片');
    try { window.dispatchEvent(new CustomEvent('anki:db-changed', { detail: { source: 'unbury-all' } })); } catch (e) {}
    setTimeout(function () { window.location.reload(); }, 400);
  }

  async function openSuspendedFlaggedDialog() {
    var db = window.__ANKI_DB__;
    if (!db) return;
    var cards = await db.cards.toArray();
    var notes = await db.notes.toArray();
    var noteMap = new Map(notes.map(function (n) { return [n.id, n]; }));
    var special = cards.filter(function (c) { return c.queue === -1 || c.queue === -2 || c.queue === -3 || (c.flags && c.flags > 0); });

    var m = makeModal('anki-sf-dlg', '已暫停 / 已擱置 / 已旗標卡片 (' + special.length + ')', 640);
    var c = m.c;
    if (special.length === 0) {
      m.body.innerHTML = '<div style="padding:24px;text-align:center;color:' + c.muted + ';font-size:13px;">目前沒有已暫停、已擱置或加上旗標的卡片。</div>';
    } else {
      m.body.innerHTML = special.map(function (cd) {
        var nt = noteMap.get(cd.nid);
        var preview = nt && nt.flds ? String(nt.flds[0] || '').replace(/<[^>]+>/g, '').slice(0, 60) : 'Card #' + cd.id;
        var st = cd.queue === -1 ? '已暫停' : cd.queue === -2 ? '已推遲(兄弟卡)' : cd.queue === -3 ? '已推遲(手動)' : FLAGS[cd.flags || 0].name;
        return '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 10px;border-bottom:1px solid ' + c.border + ';font-size:13px;">' +
          '<div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>[' + esc(st) + ']</strong> ' + esc(preview) + '</div>' +
          '<button type="button" data-restore-cid="' + cd.id + '" style="padding:3px 10px;font-size:12px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;flex-shrink:0;">恢復正常</button>' +
        '</div>';
      }).join('');
      m.body.querySelectorAll('[data-restore-cid]').forEach(function (b) {
        b.onclick = async function () {
          var cid = Number(b.getAttribute('data-restore-cid'));
          var target = special.find(function (x) { return x.id === cid; });
          await db.cards.update(cid, { queue: computeRestoredQueue(target), buriedBy: undefined, origQueue: undefined, flags: 0 });
          b.parentElement.remove();
          showToast('已恢復卡片狀態');
          try { window.dispatchEvent(new CustomEvent('anki:db-changed', { detail: { source: 'restore-special' } })); } catch (e) {}
        };
      });
    }
    m.foot.innerHTML = '<button type="button" id="sf-close" style="padding:6px 16px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">關閉</button>';
    m.foot.querySelector('#sf-close').onclick = function () { m.overlay.remove(); };
  }

  function openShortcutsDialog() {
    var m = makeModal('anki-shortcuts-dlg', 'Anki 快捷鍵總覽', 520);
    var c = m.c;
    var rows = [
      ['Space / Enter', '顯示答案 / 評分為「良好」'],
      ['1 / 2 / 3 / 4', '重來 / 困難 / 良好 / 簡單'],
      ['Ctrl + 1 ~ 7', '標記紅 / 橘 / 綠 / 藍 / 粉 / 青 / 紫旗標'],
      ['*', '標示 / 取消標示筆記 (marked)'],
      ['- / =', '擱置卡片 / 擱置整則筆記'],
      ['@ / !', '暫停卡片 / 暫停整則筆記'],
      ['I', '檢視卡片資訊 (Card Info)'],
      ['Ctrl + Shift + D', '設定到期日 (Set Due Date)'],
      ['Ctrl + Alt + N', '遺忘並重設為新卡片'],
      ['E / R / Z', '編輯卡片 / 重播語音 / 復原'],
      ['/ / F', '快速切換學習牌組 / 建立篩選牌組'],
      ['Ctrl + P', '開啟偏好設定（7 分頁）'],
      ['Ctrl + Shift + P', '切換 / 新增使用者設定檔'],
      ['Ctrl + Shift + N / A', '筆記類型 / 附加元件']
    ];
    m.body.innerHTML = '<div style="display:grid;grid-template-columns:155px 1fr;row-gap:7px;column-gap:12px;font-size:13px;">' +
      rows.map(function (r) {
        return '<code style="background:' + c.bgInput + ';border:1px solid ' + c.border + ';padding:2px 6px;border-radius:4px;font-size:12px;text-align:center;">' + esc(r[0]) + '</code><span>' + esc(r[1]) + '</span>';
      }).join('') + '</div>';
    m.foot.innerHTML = '<button type="button" id="sc-close" style="padding:6px 16px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">關閉</button>';
    m.foot.querySelector('#sc-close').onclick = function () { m.overlay.remove(); };
  }

  // =========================================================================
  // 7. LIVE FLAG BADGE & ON-SCREEN STOPWATCH TIMER
  // =========================================================================
  function renderFlagBadge(flagNum) {
    var el = document.getElementById('anki-live-flag-badge');
    if (!flagNum || flagNum <= 0) {
      if (el) el.remove();
      return;
    }
    var f = FLAGS[flagNum];
    if (!f) return;
    if (!el) {
      el = document.createElement('div');
      el.id = 'anki-live-flag-badge';
      el.style.cssText = 'position:fixed;top:58px;right:18px;z-index:45;display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:600;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,0.22);pointer-events:none;';
      document.body.appendChild(el);
    }
    el.style.background = f.color;
    el.textContent = '⚑ ' + f.name;
  }

  var timerSec = 0;
  var lastCardId = null;
  function updateTimerVisibility() {
    var ctx = window.__ANKI_REVIEW_CTX__;
    var el = document.getElementById('anki-live-timer');
    if (!ctx || !ctx.card) {
      if (el) el.remove();
      renderFlagBadge(0);
      lastCardId = null;
      return;
    }
    renderFlagBadge(ctx.card.flags || 0);
    var opts = getDeckOpts(ctx.deck && ctx.deck.id);
    if (!opts.showOnScreenTimer) {
      if (el) el.remove();
      return;
    }
    if (lastCardId !== ctx.card.id) {
      lastCardId = ctx.card.id;
      timerSec = 0;
    }
    if (!el) {
      el = document.createElement('div');
      el.id = 'anki-live-timer';
      el.style.cssText = 'position:fixed;top:58px;left:18px;z-index:45;padding:3px 9px;border-radius:5px;font-size:12px;font-family:ui-monospace,Menlo,monospace;background:rgba(30,30,34,0.75);color:#e5e7eb;border:1px solid rgba(255,255,255,0.12);pointer-events:none;';
      document.body.appendChild(el);
    }
    var mm = String(Math.floor(timerSec / 60)).padStart(2, '0');
    var ss = String(timerSec % 60).padStart(2, '0');
    el.textContent = '⏱ ' + mm + ':' + ss;
  }

  setInterval(function () {
    var ctx = window.__ANKI_REVIEW_CTX__;
    if (!ctx || !ctx.card) { updateTimerVisibility(); return; }
    var opts = getDeckOpts(ctx.deck && ctx.deck.id);
    if (!opts.showOnScreenTimer) { updateTimerVisibility(); return; }
    if (!(opts.stopTimerOnAnswer && ctx.isAnswer)) {
      if (timerSec < (opts.maxAnswerSeconds || 60)) timerSec++;
    }
    updateTimerVisibility();
  }, 1000);

  // Global Reviewer & Power Shortcuts
  window.addEventListener('keydown', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;

    if (e.key === '?' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      openShortcutsDialog();
      return;
    }

    var ctx = window.__ANKI_REVIEW_CTX__;
    if (!ctx || !ctx.card) return;

    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key >= '0' && e.key <= '7') {
      e.preventDefault();
      setCardFlag(ctx.card, Number(e.key));
    } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'D' || e.key === 'd')) {
      e.preventDefault();
      setDueDatePrompt(ctx.card);
    } else if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 'N' || e.key === 'n')) {
      e.preventDefault();
      forgetCard(ctx.card, ctx.reloadCard);
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === '*') { e.preventDefault(); toggleMarkNote(ctx.card); }
      else if (e.key === '-') { e.preventDefault(); buryCardOrNote(ctx.card, false, ctx.skipCard); }
      else if (e.key === '=') { e.preventDefault(); buryCardOrNote(ctx.card, true, ctx.skipCard); }
      else if (e.key === '@') { e.preventDefault(); suspendCardOrNote(ctx.card, false, ctx.skipCard); }
      else if (e.key === '!') { e.preventDefault(); suspendCardOrNote(ctx.card, true, ctx.skipCard); }
      else if (e.key === 'i' || e.key === 'I') { e.preventDefault(); openCardInfoDialog(ctx.card); }
      else if (e.key === 'o' || e.key === 'O') { e.preventDefault(); openDeckOptionsDialog(ctx.deck); }
    }
  });

  // =========================================================================
  // 8. EDITOR PASTE (pasteImagesAsPng + stripHtmlOnPaste) + MINI-TOOLBAR + STICKY FIELDS
  // =========================================================================
  var STICKY_KEY = 'anki_ipad_sticky_fields_v1';
  function loadStickyMap() {
    try { return JSON.parse(localStorage.getItem(STICKY_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveStickyMap(map) {
    try { localStorage.setItem(STICKY_KEY, JSON.stringify(map || {})); } catch (e) {}
  }

  var lastShiftHeld = false;
  window.addEventListener('keydown', function (e) { if (e.key === 'Shift') lastShiftHeld = true; });
  window.addEventListener('keyup', function (e) { if (e.key === 'Shift') lastShiftHeld = false; });

  function setTextareaValueReact(target, nextVal, caretPos) {
    var setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    if (setter) setter.call(target, nextVal);
    else target.value = nextVal;
    if (caretPos != null) {
      target.selectionStart = target.selectionEnd = caretPos;
    }
    target.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function convertImageBlobToPng(blob) {
    return new Promise(function (resolve) {
      try {
        var url = URL.createObjectURL(blob);
        var img = new Image();
        img.onload = function () {
          try {
            var cvs = document.createElement('canvas');
            cvs.width = img.naturalWidth || img.width || 1;
            cvs.height = img.naturalHeight || img.height || 1;
            cvs.getContext('2d').drawImage(img, 0, 0);
            URL.revokeObjectURL(url);
            cvs.toBlob(function (pngBlob) {
              resolve(pngBlob || blob);
            }, 'image/png');
          } catch (e) {
            URL.revokeObjectURL(url);
            resolve(blob);
          }
        };
        img.onerror = function () { URL.revokeObjectURL(url); resolve(blob); };
        img.src = url;
      } catch (e) {
        resolve(blob);
      }
    });
  }

  window.addEventListener('paste', async function (ev) {
    if (window.__ANKI_EDITOR_V33__) return;
    if (ev.defaultPrevented) return;
    if (document.getElementById('anki-io-studio-dlg')) return;
    var target = ev.target;
    if (!target) return;
    var isEditable = target.tagName === 'TEXTAREA' || target.isContentEditable;
    if (!isEditable) return;
    var prefs = window.__ANKI_PREFS__ || {};
    var cd = ev.clipboardData;
    if (!cd) return;

    // 1. Check pasted image
    var items = cd.items || [];
    var imgFile = null;
    for (var i = 0; i < items.length; i++) {
      if (items[i].type && items[i].type.startsWith('image/')) {
        imgFile = items[i].getAsFile();
        break;
      }
    }
    if (imgFile) {
      var db = window.__ANKI_DB__;
      if (!db || !db.media) return;
      ev.preventDefault();
      var saveBlob = imgFile;
      var saveMime = imgFile.type || 'image/png';
      var ext = (saveMime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
      if (prefs.pasteImagesAsPng && saveMime !== 'image/png') {
        saveBlob = await convertImageBlobToPng(imgFile);
        saveMime = 'image/png';
        ext = 'png';
      }
      var filename = 'paste_' + Date.now() + '.' + ext;
      try {
        await db.media.put({ name: filename, blob: saveBlob, mimeType: saveMime, updatedAt: Date.now() });
        var tagHtml = '<img src="' + filename + '">';
        if (target.tagName === 'TEXTAREA') {
          var start = target.selectionStart || 0;
          var end = target.selectionEnd || 0;
          var val = target.value || '';
          setTextareaValueReact(target, val.slice(0, start) + tagHtml + val.slice(end), start + tagHtml.length);
        } else if (target.isContentEditable) {
          document.execCommand('insertText', false, tagHtml);
        }
        showToast('已自動儲存剪貼簿圖片至媒體庫：' + filename + (prefs.pasteImagesAsPng ? ' (PNG)' : ''));
      } catch (e) {
        showToast('圖片貼上儲存失敗');
      }
      return;
    }

    // 2. Strip HTML on paste when preference is enabled (and Shift not held)
    if (prefs.stripHtmlOnPaste && !lastShiftHeld) {
      var htmlData = cd.getData('text/html');
      var plainData = cd.getData('text/plain');
      if (htmlData || (plainData && /<[a-z][\s\S]*>/i.test(plainData))) {
        ev.preventDefault();
        var cleaned = plainData ? stripHtmlToPlainText(plainData) : stripHtmlToPlainText(htmlData);
        if (target.tagName === 'TEXTAREA') {
          var s0 = target.selectionStart || 0;
          var e0 = target.selectionEnd || 0;
          var v0 = target.value || '';
          setTextareaValueReact(target, v0.slice(0, s0) + cleaned + v0.slice(e0), s0 + cleaned.length);
        } else if (target.isContentEditable) {
          document.execCommand('insertText', false, cleaned);
        }
      }
    }
  });

  // Rich Editing Mini-Toolbar (Bold / Italic / Underline / Next Cloze) + Sticky Field Pin
  function enhanceCardEditorFields() {
    // Only enhance card field textareas inside the main Add/Edit card editor (not dialogs like CSV/NoteType/FSRS)
    var textareas = document.querySelectorAll('textarea');
    textareas.forEach(function (ta, idx) {
      if (ta.dataset.ankiToolbarAttached === '1') return;
      if (ta.closest('[id^="anki-"][id$="-dlg"], [id^="anki-"][id$="-modal"]')) return;
      var ph = String(ta.getAttribute('placeholder') || '');
      // Identify Add/Edit card field textareas by placeholder or parent structure
      var parent = ta.parentElement;
      if (!parent) return;
      var labelEl = parent.querySelector('label');
      var looksLikeField = ph.includes('輸入') || ph.includes('LaTeX') || ph.includes('填空') || (labelEl && /正面|背面|文字|額外|欄位|Front|Back|Text|Extra/i.test(labelEl.textContent || ''));
      if (!looksLikeField) return;

      ta.dataset.ankiToolbarAttached = '1';
      var editorHost = ta.closest('[data-anki-model-id]');
      var resolvedMid = editorHost ? String(editorHost.getAttribute('data-anki-model-id') || '') : '';
      var fieldOrdAttr = ta.getAttribute('data-anki-field-ord');
      var fieldOrd = fieldOrdAttr != null && fieldOrdAttr !== '' ? Number(fieldOrdAttr) : idx;
      if (!resolvedMid) {
        var allSelects = Array.from(document.querySelectorAll('select'));
        allSelects.forEach(function (s) {
          if (!resolvedMid && s.value && /^\d{4,}$/.test(s.value) && s.options && s.options[s.selectedIndex] && /基本|填空|Basic|Cloze|輸入|反轉|Image Occlusion/i.test(s.options[s.selectedIndex].text || '')) {
            resolvedMid = String(s.value);
          }
        });
      }
      var fieldKey = (resolvedMid || 'default') + ':' + fieldOrd;

      var c = theme();
      var bar = document.createElement('div');
      bar.className = 'anki-rich-mini-toolbar';
      bar.style.cssText = 'display:flex;align-items:center;gap:4px;margin-bottom:5px;flex-wrap:wrap;';
      var btnCss = 'padding:2px 7px;font-size:11px;font-weight:600;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;line-height:1.4;';

      function mkBtn(html, title, onClick) {
        var b = document.createElement('button');
        b.type = 'button';
        b.innerHTML = html;
        b.title = title;
        b.style.cssText = btnCss;
        b.onmousedown = function (e) { e.preventDefault(); }; // preserve textarea selection
        b.onclick = onClick;
        return b;
      }

      function wrapSelection(openTag, closeTag) {
        var s = ta.selectionStart || 0;
        var e = ta.selectionEnd || 0;
        var val = ta.value || '';
        var sel = val.slice(s, e);
        var next = val.slice(0, s) + openTag + sel + closeTag + val.slice(e);
        setTextareaValueReact(ta, next, s + openTag.length + sel.length + closeTag.length);
        ta.focus();
      }

      bar.appendChild(mkBtn('<b>B</b>', '粗體 (<b>)', function () { wrapSelection('<b>', '</b>'); }));
      bar.appendChild(mkBtn('<i>I</i>', '斜體 (<i>)', function () { wrapSelection('<i>', '</i>'); }));
      bar.appendChild(mkBtn('<u>U</u>', '底線 (<u>)', function () { wrapSelection('<u>', '</u>'); }));
      bar.appendChild(mkBtn('{{cN::}}', '插入下一個填空 (Cloze)', function (ev) {
        var res = insertNextClozeTag(ta.value, ta.selectionStart, ta.selectionEnd, ev.altKey);
        setTextareaValueReact(ta, res.value, res.cursorPos);
        ta.focus();
      }));

      // Per-field Sticky pin button bound to modelId:fieldOrd and synced to model.flds[ord].sticky in IndexedDB
      var stickyMap = loadStickyMap();
      var isSticky = Boolean(stickyMap[fieldKey]);
      var pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'anki-sticky-pin-btn';
      pinBtn.setAttribute('data-sticky-key', fieldKey);
      pinBtn.title = '釘選欄位 (Sticky)：按下「儲存並繼續新增」後保留此欄內容，並同步寫入筆記類型';
      function syncPinStyle() {
        pinBtn.textContent = isSticky ? '📌 已釘選' : '📌 釘選';
        pinBtn.style.cssText = btnCss + (isSticky ? ('margin-left:auto;border-color:' + c.accent + ';background:rgba(47,101,214,0.22);color:' + (c.isDark ? '#93c5fd' : '#1d4ed8') + ';') : 'margin-left:auto;opacity:0.8;');
      }
      syncPinStyle();

      // Hydrate initial sticky state from IndexedDB model.flds[fieldOrd].sticky when not yet explicitly toggled
      if (resolvedMid && window.__ANKI_DB__ && window.__ANKI_DB__.models) {
        window.__ANKI_DB__.models.get(Number(resolvedMid)).then(function (mo) {
          if (mo && Array.isArray(mo.flds) && mo.flds[fieldOrd] && stickyMap[fieldKey] === undefined) {
            isSticky = Boolean(mo.flds[fieldOrd].sticky);
            syncPinStyle();
          }
        }).catch(function () {});
      }

      pinBtn.onclick = async function () {
        var curMap = loadStickyMap();
        var liveHost = ta.closest('[data-anki-model-id]');
        var liveMid = (liveHost && liveHost.getAttribute('data-anki-model-id')) || resolvedMid || 'default';
        var liveKey = liveMid + ':' + fieldOrd;
        isSticky = !isSticky;
        curMap[liveKey] = isSticky;
        saveStickyMap(curMap);
        pinBtn.setAttribute('data-sticky-key', liveKey);
        syncPinStyle();
        if (liveMid !== 'default' && window.__ANKI_DB__ && window.__ANKI_DB__.models) {
          try {
            var mo = await window.__ANKI_DB__.models.get(Number(liveMid));
            if (mo && Array.isArray(mo.flds) && mo.flds[fieldOrd]) {
              var nextFlds = mo.flds.map(function (f, fi) {
                return fi === fieldOrd ? Object.assign({}, f, { sticky: isSticky }) : f;
              });
              await window.__ANKI_DB__.models.update(mo.id, { flds: nextFlds });
            }
          } catch (e) {}
        }
        showToast(isSticky ? '已釘選此欄位（已同步至筆記類型）' : '已取消釘選此欄位');
      };
      bar.appendChild(pinBtn);

      parent.insertBefore(bar, ta);
    });
  }

  if (typeof MutationObserver === 'function') {
    var edObsTimer = null;
    var edObs = new MutationObserver(function () {
      clearTimeout(edObsTimer);
      edObsTimer = setTimeout(enhanceCardEditorFields, 120);
    });
    document.addEventListener('DOMContentLoaded', function () {
      enhanceCardEditorFields();
      edObs.observe(document.body, { childList: true, subtree: true });
      // Auto-unbury buried cards when local study day rolls over (respecting nextDayStartsAt)
      setTimeout(function () { autoUnburyOnNewDay().catch(function () {}); }, 700);
    });
  }

  window.__ANKI_GET_NEXT_FIELD_VALUES__ = function (model, prevValues) {
    var sm = loadStickyMap();
    return getNextFieldValuesWithSticky(model, prevValues, sm);
  };
  window.__ANKI_GET_INSERTION_DUE__ = function (deckId, existingNewCards, fallbackDue) {
    var opts = getDeckOpts(deckId);
    return computeInsertionDue(opts, existingNewCards, fallbackDue);
  };
  window.__ANKI_INSERT_CLOZE_TAG__ = insertNextClozeTag;
  window.__ANKI_BURY_SIBLINGS_AFTER_ANSWER__ = burySiblingsAfterAnswer;
  window.__ANKI_AUTO_UNBURY_ON_NEW_DAY__ = autoUnburyOnNewDay;
  window.__ANKI_AUTO_UNBURY_CHECK__ = autoUnburyOnNewDay;

  window.__ANKI_GET_DECK_OPTS__ = getDeckOpts;
  window.__ANKI_OPEN_DECK_OPTIONS__ = openDeckOptionsDialog;
  window.__ANKI_OPEN_CUSTOM_STUDY__ = openCustomStudyDialog;
  window.__ANKI_CUSTOM_STUDY_SELECT__ = selectCustomStudyCards;
  window.__ANKI_OPEN_MORE_MENU__ = openMoreMenu;
  window.__ANKI_OPEN_CARD_INFO__ = openCardInfoDialog;
  window.__ANKI_UNBURY_ALL__ = unburyAllCards;
  window.__ANKI_OPEN_SUSPENDED_FLAGGED__ = openSuspendedFlaggedDialog;
  window.__ANKI_OPEN_SHORTCUTS__ = openShortcutsDialog;
  window.__ANKI_SYNC_REVIEW_CTX__ = function (ctx) {
    window.__ANKI_REVIEW_CTX__ = ctx;
    updateTimerVisibility();
  };
})();
