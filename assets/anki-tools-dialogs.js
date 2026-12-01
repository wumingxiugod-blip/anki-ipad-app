(function () {
  'use strict';

  // =========================================================================
  // PURE DATABASE INTEGRITY AUDIT & REPAIR PLANNER (Testable in Node.js)
  // =========================================================================
  function auditDatabaseIntegrity(data) {
    var decks = Array.isArray(data && data.decks) ? data.decks : [];
    var models = Array.isArray(data && data.models) ? data.models : [];
    var notes = Array.isArray(data && data.notes) ? data.notes : [];
    var cards = Array.isArray(data && data.cards) ? data.cards : [];
    var media = Array.isArray(data && data.media) ? data.media : [];

    var deckIds = new Set(decks.map(function (d) { return d.id; }));
    var modelIds = new Set(models.map(function (m) { return m.id; }));
    var noteIds = new Set(notes.map(function (n) { return n.id; }));
    var mediaNames = new Set(media.map(function (m) { return m.name; }));

    var orphanNoteCards = [];
    var orphanDeckCards = [];
    var corruptScheduleCards = [];
    var orphanModelNotes = [];
    var emptyFieldNotes = [];
    var missingMediaRefs = new Set();

    var imgRe = /<img[^>]+src=["']([^"']+)["']/gi;
    var sndRe = /\[sound:([^\]]+)\]/gi;

    notes.forEach(function (n) {
      if (!modelIds.has(n.mid)) {
        orphanModelNotes.push(n.id);
      }
      if (!Array.isArray(n.flds) || n.flds.length === 0 || n.flds.every(function (f) { return String(f || '').trim() === ''; })) {
        emptyFieldNotes.push(n.id);
      }
      var joined = Array.isArray(n.flds) ? n.flds.join(' ') : '';
      var m;
      imgRe.lastIndex = 0;
      while ((m = imgRe.exec(joined)) !== null) {
        var src = m[1].trim();
        if (!/^https?:|^data:|^blob:/i.test(src)) {
          try { src = decodeURIComponent(src); } catch (e) {}
          var clean = src.replace(/^[./\\]+/, '');
          if (clean && !mediaNames.has(clean)) missingMediaRefs.add(clean);
        }
      }
      sndRe.lastIndex = 0;
      while ((m = sndRe.exec(joined)) !== null) {
        var sName = m[1].trim();
        if (sName && !mediaNames.has(sName)) missingMediaRefs.add(sName);
      }
    });

    cards.forEach(function (c) {
      if (!noteIds.has(c.nid)) {
        orphanNoteCards.push(c.id);
      }
      if (!deckIds.has(c.did)) {
        orphanDeckCards.push(c.id);
      }
      var numFields = ['ivl', 'due', 'factor', 'queue', 'reps', 'lapses'];
      var badSched = numFields.some(function (f) {
        var v = c[f];
        return v !== undefined && (typeof v !== 'number' || !Number.isFinite(v));
      }) || (typeof c.ivl === 'number' && c.ivl < 0);
      if (badSched) {
        corruptScheduleCards.push(c.id);
      }
    });

    var missingMediaList = Array.from(missingMediaRefs).sort();
    var totalIssues = orphanNoteCards.length + orphanDeckCards.length + corruptScheduleCards.length +
      orphanModelNotes.length + emptyFieldNotes.length + missingMediaList.length;

    return {
      counts: {
        decks: decks.length,
        models: models.length,
        notes: notes.length,
        cards: cards.length,
        media: media.length
      },
      issues: {
        orphanNoteCards: orphanNoteCards,
        orphanDeckCards: orphanDeckCards,
        corruptScheduleCards: corruptScheduleCards,
        orphanModelNotes: orphanModelNotes,
        emptyFieldNotes: emptyFieldNotes,
        missingMediaRefs: missingMediaList
      },
      totalIssues: totalIssues,
      repairableCount: orphanNoteCards.length + orphanDeckCards.length + corruptScheduleCards.length + orphanModelNotes.length,
      healthy: totalIssues === 0
    };
  }

  function buildDatabaseRepairPlan(data) {
    var report = auditDatabaseIntegrity(data);
    var decks = Array.isArray(data && data.decks) ? data.decks : [];
    var models = Array.isArray(data && data.models) ? data.models : [];
    var notes = Array.isArray(data && data.notes) ? data.notes : [];
    var cards = Array.isArray(data && data.cards) ? data.cards : [];

    var now = Date.now();
    var nowSec = Math.floor(now / 1000);
    var recoveryDeck = decks[0] || { id: now, name: '修復恢復牌組 (Recovered)', description: '由檢查資料庫自動建立', createdAt: nowSec };
    var needRecoveryDeck = !decks[0] && report.issues.orphanDeckCards.length > 0;
    var recoveryModel = models[0] || {
      id: now + 1,
      name: '基本問答 (Recovered)',
      type: 0,
      flds: [{ name: '正面', ord: 0 }, { name: '背面', ord: 1 }],
      tmpls: [{ name: '卡片 1', ord: 0, qfmt: '{{正面}}', afmt: '{{背面}}' }],
      css: '.card { font-family: -apple-system, sans-serif; text-align: center; }'
    };
    var needRecoveryModel = !models[0] && report.issues.orphanModelNotes.length > 0;

    var orphanNoteSet = new Set(report.issues.orphanNoteCards);
    var orphanDeckSet = new Set(report.issues.orphanDeckCards);
    var corruptSchedSet = new Set(report.issues.corruptScheduleCards);
    var orphanModelSet = new Set(report.issues.orphanModelNotes);

    var deleteCardIds = report.issues.orphanNoteCards.slice();
    var updatedCards = [];
    cards.forEach(function (c) {
      if (orphanNoteSet.has(c.id)) return;
      var dirty = false;
      var next = Object.assign({}, c);
      if (orphanDeckSet.has(c.id)) {
        next.did = recoveryDeck.id;
        dirty = true;
      }
      if (corruptSchedSet.has(c.id)) {
        if (!Number.isFinite(next.ivl) || next.ivl < 0) next.ivl = 0;
        if (!Number.isFinite(next.due)) next.due = nowSec;
        if (!Number.isFinite(next.factor) || next.factor < 1300) next.factor = 2500;
        if (!Number.isFinite(next.queue)) next.queue = 0;
        if (!Number.isFinite(next.reps) || next.reps < 0) next.reps = 0;
        if (!Number.isFinite(next.lapses) || next.lapses < 0) next.lapses = 0;
        next.mod = nowSec;
        dirty = true;
      }
      if (dirty) updatedCards.push(next);
    });

    var updatedNotes = [];
    notes.forEach(function (n) {
      if (orphanModelSet.has(n.id)) {
        updatedNotes.push(Object.assign({}, n, { mid: recoveryModel.id, mod: nowSec }));
      }
    });

    return {
      report: report,
      createDeck: needRecoveryDeck ? recoveryDeck : null,
      createModel: needRecoveryModel ? recoveryModel : null,
      deleteCardIds: deleteCardIds,
      updatedCards: updatedCards,
      updatedNotes: updatedNotes
    };
  }

  // =========================================================================
  // PURE FILTERED DECK ENGINE (Desktop odid/odue Borrowing + 2nd Filter)
  // =========================================================================
  function sortFilteredMatches(list, order, randFn) {
    var arr = list.slice();
    var rnd = typeof randFn === 'function' ? randFn : Math.random;
    if (order === 'random') {
      for (var i = arr.length - 1; i > 0; i--) {
        var j = Math.floor(rnd() * (i + 1));
        var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
      }
    } else if (order === 'added') {
      arr.sort(function (a, b) { return (b.id || 0) - (a.id || 0); });
    } else if (order === 'lapses') {
      arr.sort(function (a, b) { return (b.lapses || 0) - (a.lapses || 0); });
    } else if (order === 'ivl_asc') {
      arr.sort(function (a, b) { return (a.ivl || 0) - (b.ivl || 0); });
    } else if (order === 'ivl_desc') {
      arr.sort(function (a, b) { return (b.ivl || 0) - (a.ivl || 0); });
    } else if (order === 'due') {
      arr.sort(function (a, b) { return (a.due || 0) - (b.due || 0); });
    } else {
      // oldest seen / due first
      arr.sort(function (a, b) { return (a.due || 0) - (b.due || 0); });
    }
    return arr;
  }

  function borrowCardForFilteredDeck(cd, filteredDeckId, idx, reschedule, nowSec) {
    return Object.assign({}, cd, {
      odid: cd.odid != null ? cd.odid : cd.did,
      odue: cd.odue != null ? cd.odue : cd.due,
      oqueue: cd.oqueue != null ? cd.oqueue : cd.queue,
      otype: cd.otype != null ? cd.otype : cd.type,
      oivl: cd.oivl != null ? cd.oivl : cd.ivl,
      ofactor: cd.ofactor != null ? cd.ofactor : cd.factor,
      oreps: cd.oreps != null ? cd.oreps : cd.reps,
      olapses: cd.olapses != null ? cd.olapses : cd.lapses,
      oleft: cd.oleft != null ? cd.oleft : cd.left,
      did: filteredDeckId,
      due: reschedule ? (cd.due || idx) : (idx + 1),
      queue: reschedule ? (cd.queue === 0 ? 0 : cd.queue) : 1,
      mod: nowSec
    });
  }

  function emptyFilteredDeckCards(allCards, filteredDeckId, nowSec) {
    var ts = nowSec != null ? nowSec : Math.floor(Date.now() / 1000);
    var restored = [];
    (allCards || []).forEach(function (cd) {
      if (cd.did === filteredDeckId && cd.odid != null) {
        var next = Object.assign({}, cd, {
          did: cd.odid,
          due: cd.odue != null ? cd.odue : cd.due,
          queue: cd.oqueue != null ? cd.oqueue : cd.queue,
          type: cd.otype != null ? cd.otype : cd.type,
          ivl: cd.oivl != null ? cd.oivl : cd.ivl,
          factor: cd.ofactor != null ? cd.ofactor : cd.factor,
          reps: cd.oreps != null ? cd.oreps : cd.reps,
          lapses: cd.olapses != null ? cd.olapses : cd.lapses,
          left: cd.oleft != null ? cd.oleft : cd.left,
          mod: ts
        });
        delete next.odid;
        delete next.odue;
        delete next.oqueue;
        delete next.otype;
        delete next.oivl;
        delete next.ofactor;
        delete next.oreps;
        delete next.olapses;
        delete next.oleft;
        restored.push(next);
      }
    });
    return restored;
  }

  function buildFilteredDeckPlan(data, config, evalSearchFn, randFn) {
    var allDecks = Array.isArray(data && data.decks) ? data.decks : [];
    var allModels = Array.isArray(data && data.models) ? data.models : [];
    var allNotes = Array.isArray(data && data.notes) ? data.notes : [];
    var allCards = Array.isArray(data && data.cards) ? data.cards : [];
    var nowMs = (config && config.nowMs) ? Number(config.nowMs) : Date.now();
    var nowSec = Math.floor(nowMs / 1000);
    var deckId = (config && config.deckId) ? Number(config.deckId) : nowMs;
    var name = String((config && config.name) || 'Filtered Deck').trim() || 'Filtered Deck';
    var query1 = String((config && config.query1) != null ? config.query1 : 'is:due').trim();
    var limit1 = Math.max(1, Number((config && config.limit1) || 100));
    var order1 = String((config && config.order1) || 'random');
    var enableSecond = Boolean(config && config.enableSecond);
    var query2 = String((config && config.query2) || '').trim();
    var limit2 = Math.max(1, Number((config && config.limit2) || 50));
    var order2 = String((config && config.order2) || 'random');
    var reschedule = config && config.reschedule !== false;

    // If rebuilding an existing filtered deck, conceptually restore its borrowed cards first
    var restoredPrior = emptyFilteredDeckCards(allCards, deckId, nowSec);
    var restoredMap = new Map(restoredPrior.map(function (c) { return [c.id, c]; }));
    var workingCards = allCards.map(function (c) { return restoredMap.get(c.id) || c; });

    var deckMap = new Map(allDecks.map(function (d) { return [d.id, String(d.name || '')]; }));
    var modelMap = new Map(allModels.map(function (m) { return [m.id, m]; }));
    var noteMap = new Map(allNotes.map(function (n) { return [n.id, n]; }));

    // Only borrow non-suspended/non-buried cards that are not already borrowed by ANOTHER filtered deck
    var eligible = workingCards.filter(function (cd) {
      if (cd.odid != null && cd.did !== deckId) return false;
      if (cd.queue < 0) return false;
      return true;
    });

    // Build shared search context (reviewLogs, fsrs, duplicateNoteIds, duplicateNoteIdsByField)
    var reviewLogs = Array.isArray(data && data.reviewLogs) ? data.reviewLogs : [];
    var fsrsMap = (data && data.fsrsMap && typeof data.fsrsMap === 'object') ? data.fsrsMap : null;
    var logsByCard = {};
    reviewLogs.forEach(function (l) {
      if (!l || l.cardId == null) return;
      var k = String(l.cardId);
      if (!logsByCard[k]) logsByCard[k] = [];
      logsByCard[k].push(l);
    });
    var dupDefaultCounts = new Map();
    var dupFieldCounts = {};
    var seenNoteIds = new Set();
    allNotes.forEach(function (nt) {
      if (!nt || seenNoteIds.has(String(nt.id))) return;
      seenNoteIds.add(String(nt.id));
      var flds = Array.isArray(nt.flds) ? nt.flds : [];
      var k0 = String(flds[0] || '').replace(/<[^>]+>/g, '').trim().toLowerCase();
      if (k0) {
        if (!dupDefaultCounts.has(k0)) dupDefaultCounts.set(k0, []);
        dupDefaultCounts.get(k0).push(String(nt.id));
      }
      var mo = modelMap.get(nt.mid);
      if (mo && Array.isArray(mo.flds)) {
        mo.flds.forEach(function (fd, idx) {
          var fname = String(fd && fd.name || '').trim().toLowerCase();
          if (!fname) return;
          var kv = String(flds[idx] || '').replace(/<[^>]+>/g, '').trim().toLowerCase();
          if (!kv) return;
          if (!dupFieldCounts[fname]) dupFieldCounts[fname] = new Map();
          if (!dupFieldCounts[fname].has(kv)) dupFieldCounts[fname].set(kv, []);
          dupFieldCounts[fname].get(kv).push(String(nt.id));
        });
      }
    });
    var duplicateNoteIds = new Set();
    dupDefaultCounts.forEach(function (ids) { if (ids.length > 1) ids.forEach(function (id) { duplicateNoteIds.add(id); }); });
    var duplicateNoteIdsByField = {};
    Object.keys(dupFieldCounts).forEach(function (fname) {
      var s = new Set();
      dupFieldCounts[fname].forEach(function (ids) { if (ids.length > 1) ids.forEach(function (id) { s.add(id); }); });
      duplicateNoteIdsByField[fname] = s;
    });

    function runFilter(q, pool) {
      if (typeof evalSearchFn === 'function') {
        return pool.filter(function (cd) {
          var nt = noteMap.get(cd.nid);
          var cidKey = String(cd.id);
          return evalSearchFn(q, {
            card: cd,
            note: nt,
            model: nt ? modelMap.get(nt.mid) : null,
            deckName: deckMap.get(cd.did) || '',
            reviewLogs: logsByCard[cidKey] || null,
            fsrs: fsrsMap ? (fsrsMap[cidKey] || null) : null,
            duplicateNoteIds: duplicateNoteIds,
            duplicateNoteIdsByField: duplicateNoteIdsByField
          }, nowMs);
        });
      }
      return pool.slice();
    }

    var matches1 = sortFilteredMatches(runFilter(query1, eligible), order1, randFn).slice(0, limit1);
    var chosenIds = new Set(matches1.map(function (c) { return c.id; }));
    var matches2 = [];
    if (enableSecond && query2) {
      var remainingPool = eligible.filter(function (c) { return !chosenIds.has(c.id); });
      matches2 = sortFilteredMatches(runFilter(query2, remainingPool), order2, randFn).slice(0, limit2);
      matches2.forEach(function (c) { chosenIds.add(c.id); });
    }

    var combined = matches1.concat(matches2);
    var borrowedCards = combined.map(function (cd, idx) {
      return borrowCardForFilteredDeck(cd, deckId, idx, reschedule, nowSec);
    });

    // Any previously borrowed cards that were NOT re-selected remain restored
    var returnedCards = restoredPrior.filter(function (c) { return !chosenIds.has(c.id); });

    var deck = {
      id: deckId,
      name: name,
      description: '篩選牌組：' + query1 + (enableSecond && query2 ? ' ＋ ' + query2 : ''),
      isFiltered: true,
      filteredConfig: {
        query1: query1,
        limit1: limit1,
        order1: order1,
        enableSecond: enableSecond,
        query2: query2,
        limit2: limit2,
        order2: order2,
        reschedule: reschedule
      },
      createdAt: nowSec
    };

    return {
      deck: deck,
      borrowedCards: borrowedCards,
      returnedCards: returnedCards,
      count1: matches1.length,
      count2: matches2.length
    };
  }

  // =========================================================================
  // PURE EMPTY CARDS DETECTOR (Anki Desktop Tools -> Empty Cards)
  // =========================================================================
  function evaluateSimpleTemplateFront(qfmt, note, model) {
    var html = String(qfmt || '');
    var fldNames = (model && Array.isArray(model.flds)) ? model.flds.map(function (f) { return f.name; }) : [];
    var fldVals = {};
    fldNames.forEach(function (nm, i) {
      fldVals[nm] = String((note && Array.isArray(note.flds) && note.flds[i]) || '');
    });
    // Resolve conditional blocks {{#Field}}...{{/Field}} and {{^Field}}...{{/Field}}
    for (var pass = 0; pass < 3; pass++) {
      html = html.replace(/\{\{#([^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, function (_, k, inner) {
        var v = String(fldVals[k.trim()] || '').replace(/<[^>]+>/g, '').trim();
        return v || /<img|\[sound:/i.test(fldVals[k.trim()] || '') ? inner : '';
      });
      html = html.replace(/\{\{\^([^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, function (_, k, inner) {
        var v = String(fldVals[k.trim()] || '').replace(/<[^>]+>/g, '').trim();
        return v || /<img|\[sound:/i.test(fldVals[k.trim()] || '') ? '' : inner;
      });
    }
    html = html.replace(/\{\{(?:[a-zA-Z0-9_-]+:)?([^}]+)\}\}/g, function (_, k) {
      var key = k.trim();
      if (Object.prototype.hasOwnProperty.call(fldVals, key)) return fldVals[key];
      return '';
    });
    return html;
  }

  function findEmptyCards(data) {
    var cards = Array.isArray(data && data.cards) ? data.cards : [];
    var notes = Array.isArray(data && data.notes) ? data.notes : [];
    var models = Array.isArray(data && data.models) ? data.models : [];
    var noteMap = new Map(notes.map(function (n) { return [n.id, n]; }));
    var modelMap = new Map(models.map(function (m) { return [m.id, m]; }));
    var empty = [];

    cards.forEach(function (cd) {
      var nt = noteMap.get(cd.nid);
      if (!nt) {
        empty.push({ card: cd, note: null, model: null, reason: '找不到對應的筆記 (Orphan card)' });
        return;
      }
      var mo = modelMap.get(nt.mid);
      if (!mo) {
        empty.push({ card: cd, note: nt, model: null, reason: '找不到筆記類型 (Missing model)' });
        return;
      }
      var isCloze = mo.type === 1 || (Array.isArray(mo.tmpls) && mo.tmpls.some(function (t) { return /\{\{cloze:/i.test(String(t.qfmt || '')); }));
      if (isCloze) {
        var ordNum = Number(cd.ord || 0) + 1;
        var re = new RegExp('\\{\\{c' + ordNum + '::', 'i');
        var joined = Array.isArray(nt.flds) ? nt.flds.join('\n') : '';
        if (!re.test(joined)) {
          empty.push({ card: cd, note: nt, model: mo, reason: '克漏字 {{c' + ordNum + '::...}} 已不存在' });
        }
        return;
      }
      var tmpl = Array.isArray(mo.tmpls) ? (mo.tmpls[cd.ord || 0] || null) : null;
      if (!tmpl) {
        empty.push({ card: cd, note: nt, model: mo, reason: '卡片範本 #' + ((cd.ord || 0) + 1) + ' 已被移除' });
        return;
      }
      var rendered = evaluateSimpleTemplateFront(tmpl.qfmt, nt, mo);
      var hasMedia = /<img|<svg|<audio|<video|\[sound:/i.test(rendered);
      var visible = rendered.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').trim();
      if (!hasMedia && !visible) {
        empty.push({ card: cd, note: nt, model: mo, reason: '正面渲染結果為空白' });
      }
    });

    return empty;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      auditDatabaseIntegrity: auditDatabaseIntegrity,
      buildDatabaseRepairPlan: buildDatabaseRepairPlan,
      buildFilteredDeckPlan: buildFilteredDeckPlan,
      emptyFilteredDeckCards: emptyFilteredDeckCards,
      findEmptyCards: findEmptyCards
    };
    return;
  }

  var ADDONS_KEY = 'anki_ipad_addons_v1';

  var DEFAULT_ADDONS = [
    {
      id: 'html-sanitizer',
      name: '卡片 HTML 安全消毒引擎 (DOMPurify)',
      enabled: true,
      desc: '過濾匯入 .apkg 中的惡意腳本與不安全連結，防止 XSS 攻擊同時保留卡片格式與圖片遮蔽。',
      url: 'https://github.com/cure53/DOMPurify'
    },
    {
      id: 'math-latex',
      name: '離線數學公式渲染引擎 (KaTeX)',
      enabled: true,
      desc: '支援 \\(...\\)、\\[...\\]、$$...$$、[$]...[/$] 與 [latex]...[/latex] 離線渲染，無需連網。',
      url: 'https://katex.org/'
    },
    {
      id: 'fsrs-optimizer',
      name: 'FSRS-6 個人化參數優化器',
      enabled: true,
      desc: '依本機複習歷史優化 21 項 FSRS-6 權重，並支援 revlog.csv 匯出與外部權重匯入。',
      url: 'https://github.com/open-spaced-repetition/fsrs4anki'
    },
    {
      id: 'io-studio',
      name: '圖片遮擋編輯器 (Image Occlusion Studio)',
      enabled: true,
      desc: '直接在瀏覽器上傳或貼上圖片並拉框建立遮擋記憶卡（支援全部隱藏／單一隱藏模式）。',
      url: 'https://docs.ankiweb.net/editing.html#image-occlusion'
    },
    {
      id: 'voice-recorder',
      name: '麥克風錄音模組 (MediaRecorder)',
      enabled: true,
      desc: '直接錄製發音存入本機 IndexedDB 媒體庫並自動插入 [sound:...] 標籤。',
      url: 'https://docs.ankiweb.net/media.html'
    },
    {
      id: 'zstd-decoder',
      name: 'Zstandard (.anki21b) 解壓核心',
      enabled: true,
      desc: '支援現代 Anki 2.1.50+ 壓縮格式 (.anki21b) 與媒體索引解壓。',
      url: 'https://docs.ankiweb.net/'
    },
    {
      id: 'smart-apkg-merge',
      name: 'APKG 智慧比對與合併更新',
      enabled: true,
      desc: '匯入新版 .apkg 時依 GUID 與首欄自動比對更新，保留既有排程進度。',
      url: 'https://docs.ankiweb.net/importing/packaged-decks.html'
    },
    {
      id: 'web-speech-tts',
      name: 'Web Speech TTS 語音朗讀',
      enabled: true,
      desc: '使用瀏覽器內建語音合成朗讀卡片內容。',
      url: 'https://docs.ankiweb.net/templates/fields.html#text-to-speech-for-individual-fields'
    }
  ];

  function loadAddons() {
    try {
      var raw = localStorage.getItem(ADDONS_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          var byId = new Map(parsed.map(function (a) { return [a.id, a]; }));
          return DEFAULT_ADDONS.map(function (def) {
            var saved = byId.get(def.id);
            return saved ? Object.assign({}, def, { enabled: saved.enabled !== false }) : Object.assign({}, def);
          });
        }
      }
    } catch (e) {}
    return DEFAULT_ADDONS.map(function (a) { return Object.assign({}, a); });
  }

  function saveAddons(list) {
    try {
      localStorage.setItem(ADDONS_KEY, JSON.stringify(list));
    } catch (e) {}
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getThemeColors() {
    var isDark = document.documentElement.classList.contains('dark');
    return {
      isDark: isDark,
      bgWin: isDark ? '#2c2c2c' : '#f0f0f0',
      bgTitle: isDark ? '#242424' : '#e6e6e6',
      bgList: isDark ? '#1e1e1e' : '#ffffff',
      bgBtn: isDark ? '#3c3c3c' : '#e8e8e8',
      bgSel: isDark ? '#5a7796' : '#cce0ff',
      border: isDark ? '#454545' : '#cccccc',
      text: isDark ? '#ececec' : '#1a1a1a',
      muted: isDark ? '#a8a8a8' : '#606060',
      accent: '#2f65d6'
    };
  }

  function makeModalShell(id, title, maxWidth) {
    var old = document.getElementById(id);
    if (old) old.remove();
    var c = getThemeColors();
    var overlay = document.createElement('div');
    overlay.id = id;
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:9997;background:rgba(0,0,0,0.58);display:flex;align-items:center;justify-content:center;padding:14px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif;';
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) overlay.remove();
    });
    var win = document.createElement('div');
    win.style.cssText =
      'width:100%;max-width:' + maxWidth + 'px;max-height:86vh;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.45);display:flex;flex-direction:column;overflow:hidden;';
    win.innerHTML =
      '<div style="padding:9px 14px;border-bottom:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;background:' + c.bgTitle + ';flex-shrink:0;">' +
        '<span style="font-size:13px;font-weight:600;">' + esc(title) + '</span>' +
        '<button type="button" data-dlg-close="1" style="border:none;background:transparent;color:' + c.muted + ';font-size:15px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div data-dlg-body="1" style="padding:14px;display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;"></div>';
    win.querySelector('[data-dlg-close]').onclick = function () { overlay.remove(); };
    overlay.appendChild(win);
    document.body.appendChild(overlay);
    return { overlay: overlay, body: win.querySelector('[data-dlg-body]'), c: c };
  }

  function btnStyle(c, primary) {
    return (
      'width:100%;padding:6px 12px;font-size:13px;border-radius:5px;cursor:pointer;text-align:center;' +
      'background:' + c.bgBtn + ';color:' + c.text + ';' +
      'border:' + (primary ? '1.5px solid ' + c.accent : '1px solid ' + c.border) + ';'
    );
  }

  // =========================================================================
  // 1. 檢查媒體檔 (Check Media — Real IndexedDB Audit + Delete Unused)
  // =========================================================================
  async function openCheckMediaDialog() {
    var shell = makeModalShell('anki-check-media-dlg', '檢查媒體檔', 680);
    var c = shell.c;
    shell.body.innerHTML = '<div style="padding:24px;text-align:center;color:' + c.muted + ';font-size:13px;">正在掃描本機筆記與媒體資料庫...</div>';

    var db = window.__ANKI_DB__;
    if (!db) {
      shell.body.innerHTML = '<div style="padding:24px;text-align:center;color:#ef4444;font-size:13px;">無法存取本機資料庫</div>';
      return;
    }

    async function runAudit() {
      var notes = await db.notes.toArray();
      var mediaList = await db.media.toArray();
      var mediaNames = new Set(mediaList.map(function (m) { return m.name; }));
      var referenced = new Set();

      var imgRe = /<img[^>]+src=["']([^"']+)["']/gi;
      var sndRe = /\[sound:([^\]]+)\]/gi;

      notes.forEach(function (nt) {
        var joined = Array.isArray(nt.flds) ? nt.flds.join(' ') : '';
        var m;
        while ((m = imgRe.exec(joined)) !== null) {
          var src = m[1].trim();
          if (!/^https?:|^data:|^blob:/i.test(src)) {
            try { src = decodeURIComponent(src); } catch (e) {}
            referenced.add(src.replace(/^[./\\]+/, ''));
          }
        }
        while ((m = sndRe.exec(joined)) !== null) {
          referenced.add(m[1].trim());
        }
      });

      var missing = [];
      referenced.forEach(function (name) {
        if (!mediaNames.has(name)) missing.push(name);
      });
      missing.sort();

      var unused = [];
      mediaList.forEach(function (item) {
        if (!referenced.has(item.name)) unused.push(item.name);
      });
      unused.sort();

      var lines = [
        '遺失檔案數：' + missing.length,
        '未使用檔案數：' + unused.length,
        ''
      ];
      if (missing.length > 0) {
        lines.push('下列檔案被卡片引用但不存在於媒體資料庫：');
        missing.forEach(function (f) { lines.push('遺失：' + f); });
        lines.push('');
      }
      if (unused.length > 0) {
        lines.push('媒體資料夾中的這些檔案未被卡片使用：');
        unused.forEach(function (f) { lines.push('未使用：' + f); });
      } else if (missing.length === 0) {
        lines.push('所有本地媒體檔（共 ' + mediaList.length + ' 個）皆正常對應且無多餘檔案。');
      }

      shell.body.innerHTML =
        '<div style="flex:1;min-height:260px;max-height:58vh;overflow-y:auto;background:' + c.bgList + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;font-size:13px;line-height:1.65;white-space:pre-wrap;word-break:break-all;font-family:var(--anki-mono,monospace);">' +
          esc(lines.join('\n')) +
        '</div>' +
        '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;flex-shrink:0;">' +
          '<button type="button" id="cm-view-btn" style="padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">檢視統計</button>' +
          '<button type="button" id="cm-del-btn" ' + (unused.length === 0 ? 'disabled' : '') + ' style="padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + (unused.length === 0 ? c.muted : c.text) + ';cursor:' + (unused.length === 0 ? 'not-allowed' : 'pointer') + ';opacity:' + (unused.length === 0 ? '0.6' : '1') + ';">刪除未使用檔案 (' + unused.length + ')</button>' +
        '</div>';

      shell.body.querySelector('#cm-view-btn').onclick = function () {
        window.alert('目前媒體資料庫共有 ' + mediaList.length + ' 個檔案，其中 ' + (mediaList.length - unused.length) + ' 個使用中、' + unused.length + ' 個未使用、' + missing.length + ' 個遺失。');
      };

      var delBtn = shell.body.querySelector('#cm-del-btn');
      if (delBtn && unused.length > 0) {
        delBtn.onclick = async function () {
          if (!window.confirm('確定要刪除 ' + unused.length + ' 個未使用的媒體檔案以釋放空間嗎？\n（系統將在刪除前嘗試建立含媒體之安全快照）')) return;
          if (typeof window.__ANKI_PRE_DESTRUCTIVE_SNAPSHOT__ === 'function') {
            var guard = await window.__ANKI_PRE_DESTRUCTIVE_SNAPSHOT__('清除未使用媒體前自動快照（含媒體）', true);
            if (guard && guard.cancelled) return;
          }
          await db.media.bulkDelete(unused);
          await runAudit();
        };
      }
    }

    try {
      await runAudit();
    } catch (err) {
      shell.body.innerHTML = '<div style="padding:20px;color:#ef4444;font-size:13px;">掃描失敗：' + esc(err.message || err) + '</div>';
    }
  }

  // =========================================================================
  // 2. 附加元件 (Add-ons Manager, Ctrl+Shift+A)
  // =========================================================================
  function openAddonsDialog() {
    var shell = makeModalShell('anki-addons-dlg', '附加元件', 680);
    var c = shell.c;
    var addons = loadAddons();
    var selectedId = addons[0] ? addons[0].id : null;

    function render() {
      var sel = addons.find(function (a) { return a.id === selectedId; }) || addons[0] || null;
      if (sel) selectedId = sel.id;

      var listHtml = addons.map(function (a) {
        var isSel = sel && sel.id === a.id;
        return (
          '<div data-addon-id="' + esc(a.id) + '" style="padding:6px 10px;font-size:13px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;' +
            'background:' + (isSel ? c.bgSel : 'transparent') + ';color:' + (a.enabled ? c.text : c.muted) + ';' +
            (a.enabled ? '' : 'text-decoration:line-through;') + '">' +
            '<span>' + esc(a.name) + '</span>' +
            '<span style="font-size:11px;opacity:0.8;">' + (a.enabled ? '已啟用' : '已停用') + '</span>' +
          '</div>'
        );
      }).join('');

      shell.body.innerHTML =
        '<div style="font-size:12px;color:' + c.muted + ';margin-bottom:8px;line-height:1.5;background:' + c.bgList + ';border:1px solid ' + c.border + ';border-radius:5px;padding:7px 10px;">' +
          '<strong>說明：</strong>本網頁版（PWA）無法執行桌面版 Python 附加元件（<code>.ankiaddon</code>）。下方清單為本 App 內建之 JavaScript 擴充模組，切換狀態後即時或重新載入生效。' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 148px;gap:12px;flex:1;min-height:320px;">' +
          '<div style="background:' + c.bgList + ';border:1px solid ' + c.border + ';border-radius:6px;overflow-y:auto;">' +
            (listHtml || '<div style="padding:16px;color:' + c.muted + ';font-size:12px;">尚無附加元件</div>') +
          '</div>' +
          '<div style="display:flex;flex-direction:column;justify-content:space-between;gap:12px;">' +
            '<div style="display:flex;flex-direction:column;gap:7px;">' +
              '<button type="button" id="ad-get" style="' + btnStyle(c, true) + '">取得附加元件...</button>' +
              '<button type="button" id="ad-install" style="' + btnStyle(c, false) + '">從檔案安裝...</button>' +
              '<button type="button" id="ad-update" style="' + btnStyle(c, false) + '">檢查更新</button>' +
            '</div>' +
            '<div style="display:flex;flex-direction:column;gap:7px;">' +
              '<button type="button" id="ad-page" style="' + btnStyle(c, false) + '">檢視附加元件頁面</button>' +
              '<button type="button" id="ad-cfg" style="' + btnStyle(c, false) + '">設定</button>' +
              '<button type="button" id="ad-toggle" style="' + btnStyle(c, false) + '">啟用/停用</button>' +
              '<button type="button" id="ad-del" style="' + btnStyle(c, false) + '">刪除</button>' +
            '</div>' +
          '</div>' +
        '</div>';

      shell.body.querySelectorAll('[data-addon-id]').forEach(function (el) {
        el.onclick = function () {
          selectedId = el.getAttribute('data-addon-id');
          render();
        };
      });

      shell.body.querySelector('#ad-get').onclick = function () {
        window.open('https://ankiweb.net/shared/addons', '_blank', 'noopener');
      };
      shell.body.querySelector('#ad-install').onclick = function () {
        window.alert('網頁版不支援直接執行 Python 桌面外掛 (.ankiaddon)，核心擴充功能已內建於清單中。');
      };
      shell.body.querySelector('#ad-update').onclick = function () {
        window.alert('所有內建擴充模組皆為最新版本。');
      };
      shell.body.querySelector('#ad-page').onclick = function () {
        if (sel && sel.url) window.open(sel.url, '_blank', 'noopener');
      };
      shell.body.querySelector('#ad-cfg').onclick = function () {
        if (sel) window.alert(sel.name + '\n\n' + sel.desc);
      };
      shell.body.querySelector('#ad-toggle').onclick = function () {
        if (!sel) return;
        sel.enabled = !sel.enabled;
        saveAddons(addons);
        render();
      };
      shell.body.querySelector('#ad-del').onclick = function () {
        if (!sel) return;
        if (!window.confirm('確定要移除「' + sel.name + '」嗎？')) return;
        addons = addons.filter(function (a) { return a.id !== sel.id; });
        saveAddons(addons);
        selectedId = addons[0] ? addons[0].id : null;
        render();
      };
    }

    render();
  }

  // =========================================================================
  // 3. 筆記類型 (Official Note Types Dialog, Ctrl+Shift+N)
  // =========================================================================
  async function openNoteTypesDialog(openFullEditorCb) {
    var shell = makeModalShell('anki-notetypes-dlg', '筆記類型', 540);
    var c = shell.c;
    var db = window.__ANKI_DB__;
    if (!db) {
      if (openFullEditorCb) { shell.overlay.remove(); openFullEditorCb(); }
      return;
    }

    var selectedMid = null;

    async function render() {
      var models = await db.models.toArray();
      var notes = await db.notes.toArray();
      var countByMid = new Map();
      notes.forEach(function (n) {
        countByMid.set(n.mid, (countByMid.get(n.mid) || 0) + 1);
      });
      models.sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant'); });

      var sel = models.find(function (m) { return m.id === selectedMid; }) || models[0] || null;
      if (sel) selectedMid = sel.id;

      var listHtml = models.map(function (m) {
        var isSel = sel && sel.id === m.id;
        var cnt = countByMid.get(m.id) || 0;
        return (
          '<div data-nt-id="' + m.id + '" style="padding:5px 10px;font-size:13px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' +
            'background:' + (isSel ? c.bgSel : 'transparent') + ';color:' + c.text + ';">' +
            esc(m.name) + ' [' + cnt + ' 則筆記]' +
          '</div>'
        );
      }).join('');

      shell.body.innerHTML =
        '<div style="display:grid;grid-template-columns:1fr 122px;gap:12px;flex:1;min-height:280px;">' +
          '<div style="background:' + c.bgList + ';border:1px solid ' + c.border + ';border-radius:6px;overflow:auto;">' +
            (listHtml || '<div style="padding:16px;color:' + c.muted + ';font-size:12px;">尚無筆記類型</div>') +
          '</div>' +
          '<div style="display:flex;flex-direction:column;gap:7px;">' +
            '<button type="button" id="nt-add" style="' + btnStyle(c, true) + '">新增</button>' +
            '<button type="button" id="nt-rename" style="' + btnStyle(c, false) + '">重新命名</button>' +
            '<button type="button" id="nt-del" style="' + btnStyle(c, false) + '">刪除</button>' +
            '<button type="button" id="nt-fields" style="' + btnStyle(c, false) + '">欄位</button>' +
            '<button type="button" id="nt-cards" style="' + btnStyle(c, false) + '">卡片</button>' +
            '<button type="button" id="nt-opts" style="' + btnStyle(c, false) + '">選項</button>' +
            '<button type="button" id="nt-close" style="' + btnStyle(c, false) + '">關閉</button>' +
            '<button type="button" id="nt-help" style="' + btnStyle(c, false) + '">說明</button>' +
          '</div>' +
        '</div>';

      shell.body.querySelectorAll('[data-nt-id]').forEach(function (el) {
        el.onclick = function () {
          selectedMid = Number(el.getAttribute('data-nt-id'));
          render();
        };
      });

      function openEditor() {
        shell.overlay.remove();
        if (typeof openFullEditorCb === 'function') openFullEditorCb();
      }

      shell.body.querySelector('#nt-add').onclick = openEditor;
      shell.body.querySelector('#nt-fields').onclick = openEditor;
      shell.body.querySelector('#nt-cards').onclick = openEditor;
      shell.body.querySelector('#nt-opts').onclick = function () {
        if (sel) window.alert('筆記類型：' + sel.name + '\n欄位數：' + ((sel.flds || []).length) + '\n卡片樣板數：' + ((sel.tmpls || []).length));
      };
      shell.body.querySelector('#nt-rename').onclick = async function () {
        if (!sel) return;
        var next = window.prompt('請輸入新的筆記類型名稱：', sel.name);
        if (next && next.trim()) {
          sel.name = next.trim();
          await db.models.put(sel);
          await render();
        }
      };
      shell.body.querySelector('#nt-del').onclick = async function () {
        if (!sel) return;
        var cnt = countByMid.get(sel.id) || 0;
        if (cnt > 0) {
          window.alert('無法刪除「' + sel.name + '」：目前仍有 ' + cnt + ' 則筆記使用中。');
          return;
        }
        if (!window.confirm('確定要刪除筆記類型「' + sel.name + '」嗎？')) return;
        await db.models.delete(sel.id);
        selectedMid = null;
        await render();
      };
      shell.body.querySelector('#nt-close').onclick = function () { shell.overlay.remove(); };
      shell.body.querySelector('#nt-help').onclick = function () {
        window.open('https://docs.ankiweb.net/getting-started.html#note-types', '_blank', 'noopener');
      };
    }

    await render();
  }

  // =========================================================================
  // 3B. 檢查資料庫 (Real IndexedDB Integrity Audit & Safe Auto-Repair)
  // =========================================================================
  async function openCheckDatabaseDialog() {
    var shell = makeModalShell('anki-check-db-dlg', '檢查資料庫完整性 (Check Database)', 640);
    var c = shell.c;
    var db = window.__ANKI_DB__;
    if (!db) {
      shell.body.innerHTML = '<div style="padding:20px;color:#ef4444;font-size:13px;">無法存取本機資料庫</div>';
      return;
    }
    shell.body.innerHTML = '<div style="padding:24px;text-align:center;color:' + c.muted + ';font-size:13px;">正在掃描牌組、筆記類型、筆記、卡片排程與媒體索引...</div>';

    async function runCheck() {
      var data = {
        decks: await db.decks.toArray(),
        models: await db.models.toArray(),
        notes: await db.notes.toArray(),
        cards: await db.cards.toArray(),
        media: await db.media.toArray()
      };
      var plan = buildDatabaseRepairPlan(data);
      var r = plan.report;
      var iss = r.issues;

      var rowsHtml = [
        ['孤立卡片（指向不存在的筆記 nid）', iss.orphanNoteCards.length, '修復將安全移除無法還原之孤立卡片'],
        ['無效牌組參照（卡片 did 不存在）', iss.orphanDeckCards.length, '修復將移至現有牌組或恢復牌組'],
        ['無效筆記類型參照（筆記 mid 不存在）', iss.orphanModelNotes.length, '修復將重新指派至預設基本筆記類型'],
        ['異常排程數值（NaN / 負間隔）', iss.corruptScheduleCards.length, '修復將正規化 ivl / due / factor'],
        ['完全空白之筆記欄位', iss.emptyFieldNotes.length, '建議於卡片瀏覽器中檢視或刪除'],
        ['遺失之媒體檔案引用', iss.missingMediaRefs.length, '可透過「檢查媒體檔」檢視明細']
      ].map(function (row) {
        var bad = row[1] > 0;
        return '<tr style="border-bottom:1px solid ' + c.border + ';">' +
          '<td style="padding:7px 8px;">' + esc(row[0]) + '</td>' +
          '<td style="padding:7px 8px;text-align:center;font-weight:700;color:' + (bad ? '#f59e0b' : '#10b981') + ';">' + (bad ? (row[1] + ' 筆') : '正常 (0)') + '</td>' +
          '<td style="padding:7px 8px;font-size:11px;color:' + c.muted + ';">' + esc(row[2]) + '</td>' +
        '</tr>';
      }).join('');

      shell.body.innerHTML =
        '<div style="display:flex;flex-direction:column;gap:12px;overflow-y:auto;flex:1;min-height:0;font-size:13px;">' +
          '<div style="padding:10px 12px;border-radius:6px;background:' + c.bgList + ';border:1px solid ' + (r.healthy ? '#10b981' : '#f59e0b') + ';line-height:1.6;">' +
            (r.healthy
              ? '<strong style="color:#10b981;">✅ 資料庫完整性掃描完成：未發現孤立參照或異常排程資料。</strong>'
              : '<strong style="color:#f59e0b;">⚠️ 掃描發現 ' + r.totalIssues + ' 項異常（其中 ' + r.repairableCount + ' 項可一鍵自動安全修復）。</strong>') +
            '<div style="font-size:12px;color:' + c.muted + ';margin-top:4px;">' +
              '牌組 ' + r.counts.decks + ' 個 · 筆記類型 ' + r.counts.models + ' 種 · 筆記 ' + r.counts.notes + ' 則 · 卡片 ' + r.counts.cards + ' 張 · 媒體檔 ' + r.counts.media + ' 個' +
            '</div>' +
          '</div>' +
          '<div style="background:' + c.bgList + ';border:1px solid ' + c.border + ';border-radius:6px;overflow:hidden;">' +
            '<table style="width:100%;border-collapse:collapse;font-size:12px;">' +
              '<thead><tr style="border-bottom:1px solid ' + c.border + ';color:' + c.muted + ';"><th style="text-align:left;padding:7px 8px;">檢查項目</th><th style="padding:7px 8px;">結果</th><th style="text-align:left;padding:7px 8px;">處理方式</th></tr></thead>' +
              '<tbody>' + rowsHtml + '</tbody>' +
            '</table>' +
          '</div>' +
          '<div id="cdb-status" style="font-size:12px;color:' + c.muted + ';">每次自動修復前皆會先寫入一筆本機自動備份快照，方便隨時還原。</div>' +
        '</div>' +
        '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;flex-shrink:0;">' +
          '<button type="button" id="cdb-rescan" style="padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">重新掃描</button>' +
          (r.repairableCount > 0
            ? '<button type="button" id="cdb-repair" style="padding:6px 16px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">自動修復 (' + r.repairableCount + ' 項)</button>'
            : '') +
          '<button type="button" id="cdb-close" style="padding:6px 16px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">關閉</button>' +
        '</div>';

      shell.body.querySelector('#cdb-close').onclick = function () { shell.overlay.remove(); };
      shell.body.querySelector('#cdb-rescan').onclick = runCheck;

      var repBtn = shell.body.querySelector('#cdb-repair');
      if (repBtn) {
        repBtn.onclick = async function () {
          var st = shell.body.querySelector('#cdb-status');
          try {
            if (typeof window.__ANKI_CREATE_AUTO_BACKUP__ === 'function') {
              await window.__ANKI_CREATE_AUTO_BACKUP__('資料庫修復前安全備份');
            }
            await db.transaction('rw', [db.decks, db.models, db.notes, db.cards], async function () {
              if (plan.createDeck) await db.decks.put(plan.createDeck);
              if (plan.createModel) await db.models.put(plan.createModel);
              if (plan.updatedNotes.length) await db.notes.bulkPut(plan.updatedNotes);
              if (plan.updatedCards.length) await db.cards.bulkPut(plan.updatedCards);
              if (plan.deleteCardIds.length) await db.cards.bulkDelete(plan.deleteCardIds);
            });
            st.style.color = '#10b981';
            st.textContent = '✅ 已完成資料庫修復，正在重新驗證...';
            setTimeout(runCheck, 300);
          } catch (err) {
            st.style.color = '#ef4444';
            st.textContent = '❌ 修復失敗：' + (err && err.message ? err.message : err);
          }
        };
      }
    }

    try {
      await runCheck();
    } catch (err) {
      shell.body.innerHTML = '<div style="padding:20px;color:#ef4444;font-size:13px;">資料庫掃描失敗：' + esc(err && err.message ? err.message : err) + '</div>';
    }
  }

  window.__ANKI_OPEN_CHECK_DB__ = openCheckDatabaseDialog;
  window.__ANKI_OPEN_CHECK_MEDIA__ = openCheckMediaDialog;
  window.__ANKI_OPEN_ADDONS__ = openAddonsDialog;
  window.__ANKI_OPEN_NOTETYPES__ = openNoteTypesDialog;

  // Global Ctrl+Shift+A shortcut (official Anki Add-ons shortcut)
  window.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'A' || e.key === 'a')) {
      e.preventDefault();
      openAddonsDialog();
    }
  });

  // =========================================================================
  // 4. 學習牌組 (Study Deck Quick Switcher, shortcut: /)
  // =========================================================================
  async function openStudyDeckDialog(startStudyCb) {
    var shell = makeModalShell('anki-study-deck-dlg', '學習牌組', 520);
    var c = shell.c;
    var db = window.__ANKI_DB__;
    if (!db) { shell.overlay.remove(); return; }

    var decks = await db.decks.toArray();
    decks.sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant'); });
    var query = '';
    var selectedIdx = 0;

    function getFiltered() {
      var q = query.trim().toLowerCase();
      if (!q) return decks;
      return decks.filter(function (d) { return String(d.name || '').toLowerCase().includes(q); });
    }

    function launchSelected() {
      var list = getFiltered();
      var chosen = list[selectedIdx] || list[0];
      if (!chosen) return;
      shell.overlay.remove();
      var fn = typeof startStudyCb === 'function' ? startStudyCb : window.__ANKI_START_STUDY__;
      if (typeof fn === 'function') fn(chosen);
    }

    function renderList() {
      var list = getFiltered();
      if (selectedIdx >= list.length) selectedIdx = Math.max(0, list.length - 1);
      var listEl = shell.body.querySelector('#sd-list');
      if (!listEl) return;
      listEl.innerHTML = list.length === 0
        ? '<div style="padding:18px;text-align:center;color:' + c.muted + ';font-size:13px;">找不到符合條件的牌組</div>'
        : list.map(function (d, idx) {
            var isSel = idx === selectedIdx;
            return '<div data-sd-idx="' + idx + '" style="padding:6px 10px;font-size:13px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:' + (isSel ? c.bgSel : 'transparent') + ';color:' + c.text + ';">' + esc(d.name) + '</div>';
          }).join('');
      listEl.querySelectorAll('[data-sd-idx]').forEach(function (el) {
        el.onclick = function () {
          selectedIdx = Number(el.getAttribute('data-sd-idx'));
          renderList();
        };
        el.ondblclick = function () {
          selectedIdx = Number(el.getAttribute('data-sd-idx'));
          launchSelected();
        };
      });
    }

    shell.body.innerHTML =
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">' +
        '<label for="sd-filter" style="font-size:13px;white-space:nowrap;">篩選器：</label>' +
        '<input type="text" id="sd-filter" placeholder="輸入牌組名稱關鍵字..." style="flex:1;padding:6px 10px;font-size:13px;border-radius:5px;border:1.5px solid ' + c.accent + ';background:' + c.bgList + ';color:' + c.text + ';outline:none;" />' +
      '</div>' +
      '<div id="sd-list" style="flex:1;min-height:260px;max-height:50vh;overflow:auto;background:' + c.bgList + ';border:1px solid ' + c.border + ';border-radius:6px;margin-bottom:12px;"></div>' +
      '<div style="display:flex;justify-content:center;gap:8px;">' +
        '<button type="button" id="sd-go" style="min-width:86px;padding:6px 14px;font-size:13px;border-radius:5px;border:1.5px solid ' + c.accent + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">學習</button>' +
        '<button type="button" id="sd-add" style="min-width:86px;padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">新增</button>' +
        '<button type="button" id="sd-cancel" style="min-width:86px;padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
        '<button type="button" id="sd-help" style="min-width:86px;padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">說明</button>' +
      '</div>';

    var inp = shell.body.querySelector('#sd-filter');
    inp.oninput = function (e) {
      query = e.target.value;
      selectedIdx = 0;
      renderList();
    };
    inp.onkeydown = function (e) {
      var list = getFiltered();
      if (e.key === 'ArrowDown') { e.preventDefault(); selectedIdx = Math.min(list.length - 1, selectedIdx + 1); renderList(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); selectedIdx = Math.max(0, selectedIdx - 1); renderList(); }
      else if (e.key === 'Enter') { e.preventDefault(); launchSelected(); }
      else if (e.key === 'Escape') { shell.overlay.remove(); }
    };
    shell.body.querySelector('#sd-go').onclick = launchSelected;
    shell.body.querySelector('#sd-add').onclick = async function () {
      var nm = window.prompt('請輸入新牌組名稱（可用 :: 建立子層級）：');
      if (nm && nm.trim()) {
        await db.decks.put({ id: Date.now(), name: nm.trim(), description: '', createdAt: Math.floor(Date.now() / 1000) });
        window.location.reload();
      }
    };
    shell.body.querySelector('#sd-cancel').onclick = function () { shell.overlay.remove(); };
    shell.body.querySelector('#sd-help').onclick = function () { window.open('https://docs.ankiweb.net/studying.html', '_blank', 'noopener'); };

    renderList();
    setTimeout(function () { inp.focus(); }, 30);
  }

  // =========================================================================
  // 5. 建立 / 管理篩選牌組 (True Filtered Decks with odid/odue, 2nd Filter, Rebuild & Empty)
  // =========================================================================
  async function emptyFilteredDeckById(deckId) {
    var db = window.__ANKI_DB__;
    if (!db) return 0;
    var allCards = await db.cards.toArray();
    var restored = emptyFilteredDeckCards(allCards, deckId);
    if (restored.length > 0) {
      await db.cards.bulkPut(restored);
    }
    return restored.length;
  }

  async function rebuildFilteredDeckById(deckId) {
    var db = window.__ANKI_DB__;
    if (!db) return { count: 0 };
    var deck = await db.decks.get(deckId);
    if (!deck || !deck.isFiltered || !deck.filteredConfig) return { count: 0 };
    var data = {
      decks: await db.decks.toArray(),
      models: await db.models.toArray(),
      notes: await db.notes.toArray(),
      cards: await db.cards.toArray(),
      reviewLogs: db.reviewLogs ? await db.reviewLogs.toArray() : [],
      fsrsMap: (window.__ANKI_STORE__ && window.__ANKI_STORE__.getFsrsState) ? window.__ANKI_STORE__.getFsrsState() : null
    };
    var cfg = Object.assign({}, deck.filteredConfig, { deckId: deck.id, name: deck.name });
    var plan = buildFilteredDeckPlan(data, cfg, window.__ANKI_EVAL_SEARCH__);
    await db.transaction('rw', [db.decks, db.cards], async function () {
      await db.decks.put(plan.deck);
      if (plan.returnedCards.length > 0) await db.cards.bulkPut(plan.returnedCards);
      if (plan.borrowedCards.length > 0) await db.cards.bulkPut(plan.borrowedCards);
    });
    return { count: plan.borrowedCards.length, returned: plan.returnedCards.length };
  }

  async function openFilteredDeckDialog(editDeck) {
    var now = new Date();
    var hh = String(now.getHours()).padStart(2, '0');
    var mm = String(now.getMinutes()).padStart(2, '0');
    var isEditing = Boolean(editDeck && editDeck.isFiltered);
    var cfg = (isEditing && editDeck.filteredConfig) ? editDeck.filteredConfig : {};
    var defaultName = isEditing ? editDeck.name : ('Filtered Deck ' + hh + ':' + mm);
    var shell = makeModalShell('anki-filtered-deck-dlg', isEditing ? ('編輯篩選牌組 — ' + defaultName) : '篩選牌組（借用原卡，不重複複製）', 640);
    var c = shell.c;
    var db = window.__ANKI_DB__;
    if (!db) { shell.overlay.remove(); return; }

    var allDecksNow = await db.decks.toArray();
    var allCardsNow = await db.cards.toArray();
    var existingFiltered = allDecksNow.filter(function (d) { return d.isFiltered; });

    var inputStyle = 'width:100%;padding:6px 9px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgList + ';color:' + c.text + ';outline:none;';
    var btnStyle = 'padding:4px 10px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;';

    var existingHtml = existingFiltered.length > 0
      ? '<fieldset style="border:1px solid ' + c.border + ';border-radius:6px;padding:10px 12px;margin:0 0 12px;">' +
          '<legend style="font-size:12px;font-weight:600;padding:0 6px;">現有篩選牌組（可重建或清空歸還原牌組）</legend>' +
          existingFiltered.map(function (fd) {
            var cnt = allCardsNow.filter(function (x) { return x.did === fd.id; }).length;
            return '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 0;border-bottom:1px solid ' + c.border + ';font-size:12px;">' +
              '<div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>' + esc(fd.name) + '</strong> <span style="color:' + c.muted + ';">(' + cnt + ' 張 · ' + (fd.filteredConfig && fd.filteredConfig.reschedule === false ? '僅預覽不改排程' : '重新排程') + ')</span></div>' +
              '<div style="display:flex;gap:5px;flex-shrink:0;">' +
                '<button type="button" data-fd-rebuild="' + fd.id + '" style="' + btnStyle + '">重建</button>' +
                '<button type="button" data-fd-empty="' + fd.id + '" style="' + btnStyle + '">清空歸還</button>' +
                '<button type="button" data-fd-del="' + fd.id + '" style="' + btnStyle + 'color:#f87171;">刪除</button>' +
              '</div>' +
            '</div>';
          }).join('') +
        '</fieldset>'
      : '';

    function orderOptions(selVal) {
      var list = [
        ['random', '隨機'],
        ['oldest', '最久未複習'],
        ['due', '即將到期優先'],
        ['added', '最新加入'],
        ['lapses', '失誤次數最多'],
        ['ivl_asc', '間隔由短到長'],
        ['ivl_desc', '間隔由長到短']
      ];
      return list.map(function (pair) {
        return '<option value="' + pair[0] + '" ' + (selVal === pair[0] ? 'selected' : '') + '>' + pair[1] + '</option>';
      }).join('');
    }

    shell.body.innerHTML =
      '<div style="overflow-y:auto;flex:1;min-height:0;">' +
        existingHtml +
        '<fieldset style="border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;margin:0 0 12px;">' +
          '<legend style="font-size:12px;font-weight:600;padding:0 6px;">牌組</legend>' +
          '<div style="display:grid;grid-template-columns:56px 1fr;align-items:center;gap:8px;font-size:13px;">' +
            '<span>名稱：</span>' +
            '<input type="text" id="fd-name" value="' + esc(defaultName) + '" style="' + inputStyle + '" />' +
          '</div>' +
        '</fieldset>' +
        '<fieldset style="border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;margin:0 0 12px;">' +
          '<legend style="font-size:12px;font-weight:600;padding:0 6px;">主要篩選器 (Filter 1)</legend>' +
          '<div style="display:grid;grid-template-columns:56px 1fr;align-items:center;gap:8px;font-size:13px;margin-bottom:10px;">' +
            '<span>搜尋</span>' +
            '<input type="text" id="fd-query" value="' + esc(cfg.query1 != null ? cfg.query1 : 'is:due') + '" placeholder="例如：deck:生理學 is:due 或 tag:exam" style="' + inputStyle + ';border:1.5px solid ' + c.accent + ';" />' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;">' +
            '<span>上限為</span>' +
            '<input type="number" id="fd-limit" min="1" max="9999" value="' + (cfg.limit1 || 100) + '" style="width:90px;padding:5px 8px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgList + ';color:' + c.text + ';" />' +
            '<span>張卡片，選取方式：</span>' +
            '<select id="fd-order" style="flex:1;min-width:140px;padding:5px 8px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgList + ';color:' + c.text + ';">' +
              orderOptions(cfg.order1 || 'random') +
            '</select>' +
          '</div>' +
        '</fieldset>' +
        '<fieldset id="fd-second-box" style="display:' + (cfg.enableSecond ? 'block' : 'none') + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;margin:0 0 12px;">' +
          '<legend style="font-size:12px;font-weight:600;padding:0 6px;">次要篩選器 (Filter 2)</legend>' +
          '<div style="display:grid;grid-template-columns:56px 1fr;align-items:center;gap:8px;font-size:13px;margin-bottom:10px;">' +
            '<span>搜尋</span>' +
            '<input type="text" id="fd-query2" value="' + esc(cfg.query2 || 'is:new') + '" placeholder="例如：is:new 或 rated:1:1" style="' + inputStyle + '" />' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;">' +
            '<span>上限為</span>' +
            '<input type="number" id="fd-limit2" min="1" max="9999" value="' + (cfg.limit2 || 50) + '" style="width:90px;padding:5px 8px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgList + ';color:' + c.text + ';" />' +
            '<span>張卡片，選取方式：</span>' +
            '<select id="fd-order2" style="flex:1;min-width:140px;padding:5px 8px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgList + ';color:' + c.text + ';">' +
              orderOptions(cfg.order2 || 'random') +
            '</select>' +
          '</div>' +
        '</fieldset>' +
        '<fieldset style="border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;margin:0 0 12px;">' +
          '<legend style="font-size:12px;font-weight:600;padding:0 6px;">選項</legend>' +
          '<label style="display:flex;align-items:center;gap:8px;font-size:13px;margin:6px 0;cursor:pointer;"><input type="checkbox" id="fd-resched" ' + (cfg.reschedule !== false ? 'checked' : '') + ' style="accent-color:' + c.accent + ';" /><span>依在此牌組做出的回答重新排程卡片（取消勾選則僅預覽，歸還時保留原排程）</span></label>' +
          '<label style="display:flex;align-items:center;gap:8px;font-size:13px;margin:6px 0;cursor:pointer;"><input type="checkbox" id="fd-second" ' + (cfg.enableSecond ? 'checked' : '') + ' style="accent-color:' + c.accent + ';" /><span>啟用次要篩選器 (Filter 2)</span></label>' +
          '<label style="display:flex;align-items:center;gap:8px;font-size:13px;margin:6px 0;cursor:pointer;"><input type="checkbox" id="fd-empty" style="accent-color:' + c.accent + ';" /><span>空白時仍建立/更新此牌組</span></label>' +
        '</fieldset>' +
        '<div id="fd-err" style="display:none;margin-bottom:8px;padding:7px 10px;border-radius:6px;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.4);color:#f87171;font-size:12px;"></div>' +
        '<div id="fd-ok-msg" style="display:none;margin-bottom:8px;padding:7px 10px;border-radius:6px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.4);color:#34d399;font-size:12px;"></div>' +
      '</div>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;flex-shrink:0;">' +
        '<button type="button" id="fd-build" style="min-width:86px;padding:6px 16px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">' + (isEditing ? '重建牌組' : '建立篩選牌組') + '</button>' +
        '<button type="button" id="fd-cancel" style="min-width:80px;padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
      '</div>';

    var errEl = shell.body.querySelector('#fd-err');
    var okEl = shell.body.querySelector('#fd-ok-msg');
    function showErr(msg) {
      if (okEl) okEl.style.display = 'none';
      if (errEl) { errEl.textContent = msg; errEl.style.display = 'block'; }
    }
    function showOk(msg) {
      if (errEl) errEl.style.display = 'none';
      if (okEl) { okEl.textContent = msg; okEl.style.display = 'block'; }
    }

    var secondChk = shell.body.querySelector('#fd-second');
    var secondBox = shell.body.querySelector('#fd-second-box');
    if (secondChk && secondBox) {
      secondChk.onchange = function () {
        secondBox.style.display = secondChk.checked ? 'block' : 'none';
      };
    }

    // Wire Rebuild / Empty / Delete for existing filtered decks
    shell.body.querySelectorAll('[data-fd-rebuild]').forEach(function (b) {
      b.onclick = async function () {
        var did = Number(b.getAttribute('data-fd-rebuild'));
        var res = await rebuildFilteredDeckById(did);
        showOk('已重建篩選牌組，納入 ' + res.count + ' 張卡片（歸還 ' + (res.returned || 0) + ' 張）。');
        setTimeout(function () { window.location.reload(); }, 600);
      };
    });
    shell.body.querySelectorAll('[data-fd-empty]').forEach(function (b) {
      b.onclick = async function () {
        var did = Number(b.getAttribute('data-fd-empty'));
        var n = await emptyFilteredDeckById(did);
        showOk('已將 ' + n + ' 張借用卡片歸還至原牌組。');
        setTimeout(function () { window.location.reload(); }, 600);
      };
    });
    shell.body.querySelectorAll('[data-fd-del]').forEach(function (b) {
      b.onclick = async function () {
        var did = Number(b.getAttribute('data-fd-del'));
        var n = await emptyFilteredDeckById(did);
        await db.decks.delete(did);
        showOk('已歸還 ' + n + ' 張卡片並刪除篩選牌組。');
        setTimeout(function () { window.location.reload(); }, 600);
      };
    });

    shell.body.querySelector('#fd-cancel').onclick = function () { shell.overlay.remove(); };
    shell.body.querySelector('#fd-build').onclick = async function () {
      var name = (shell.body.querySelector('#fd-name').value || defaultName).trim();
      var qStr = (shell.body.querySelector('#fd-query').value || '').trim();
      var limit = Math.max(1, Number(shell.body.querySelector('#fd-limit').value) || 100);
      var order = shell.body.querySelector('#fd-order').value;
      var enableSecond = shell.body.querySelector('#fd-second').checked;
      var qStr2 = enableSecond ? (shell.body.querySelector('#fd-query2').value || '').trim() : '';
      var limit2 = Math.max(1, Number(shell.body.querySelector('#fd-limit2').value) || 50);
      var order2 = shell.body.querySelector('#fd-order2').value;
      var reschedule = shell.body.querySelector('#fd-resched').checked;
      var allowEmpty = shell.body.querySelector('#fd-empty').checked;
      if (errEl) errEl.style.display = 'none';

      if (window.__ANKI_VALIDATE_SEARCH__) {
        var check = window.__ANKI_VALIDATE_SEARCH__(qStr);
        if (!check.valid) {
          showErr('⚠ 主要篩選器語法無效：' + (check.error || '請檢查括號或運算子。'));
          return;
        }
        if (enableSecond && qStr2) {
          var check2 = window.__ANKI_VALIDATE_SEARCH__(qStr2);
          if (!check2.valid) {
            showErr('⚠ 次要篩選器語法無效：' + (check2.error || '請檢查括號或運算子。'));
            return;
          }
        }
      }

      var data = {
        decks: await db.decks.toArray(),
        models: await db.models.toArray(),
        notes: await db.notes.toArray(),
        cards: await db.cards.toArray(),
        reviewLogs: db.reviewLogs ? await db.reviewLogs.toArray() : [],
        fsrsMap: (window.__ANKI_STORE__ && window.__ANKI_STORE__.getFsrsState) ? window.__ANKI_STORE__.getFsrsState() : null
      };
      var plan = buildFilteredDeckPlan(data, {
        deckId: isEditing ? editDeck.id : Date.now(),
        name: name,
        query1: qStr,
        limit1: limit,
        order1: order,
        enableSecond: enableSecond,
        query2: qStr2,
        limit2: limit2,
        order2: order2,
        reschedule: reschedule
      }, window.__ANKI_EVAL_SEARCH__);

      if (plan.borrowedCards.length === 0 && !allowEmpty) {
        showErr('找不到符合條件的可借用卡片（已暫停、已擱置或已被其他篩選牌組借用的卡片會自動略過）。');
        return;
      }

      await db.transaction('rw', [db.decks, db.cards], async function () {
        await db.decks.put(plan.deck);
        if (plan.returnedCards.length > 0) await db.cards.bulkPut(plan.returnedCards);
        if (plan.borrowedCards.length > 0) await db.cards.bulkPut(plan.borrowedCards);
      });

      showOk('已' + (isEditing ? '重建' : '建立') + '篩選牌組「' + name + '」（借用 ' + plan.borrowedCards.length + ' 張原卡，不產生重複卡）。');
      setTimeout(function () {
        shell.overlay.remove();
        window.location.reload();
      }, 650);
    };
  }

  // =========================================================================
  // 6. 空白卡片清理工具 (Anki Desktop Tools -> Empty Cards)
  // =========================================================================
  async function openEmptyCardsDialog() {
    var shell = makeModalShell('anki-empty-cards-dlg', '清理空白卡片 (Empty Cards)', 620);
    var c = shell.c;
    var db = window.__ANKI_DB__;
    if (!db) { shell.overlay.remove(); return; }

    var data = {
      cards: await db.cards.toArray(),
      notes: await db.notes.toArray(),
      models: await db.models.toArray()
    };
    var emptyList = findEmptyCards(data);

    if (emptyList.length === 0) {
      shell.body.innerHTML =
        '<div style="padding:26px 14px;text-align:center;font-size:13px;color:' + c.text + ';">' +
          '<div style="font-size:26px;margin-bottom:8px;">✓</div>' +
          '<div style="font-weight:600;margin-bottom:4px;">沒有發現空白卡片</div>' +
          '<div style="font-size:12px;color:' + c.muted + ';">所有卡片皆對應有效的筆記內容與克漏字標記。</div>' +
        '</div>' +
        '<div style="display:flex;justify-content:flex-end;margin-top:8px;">' +
          '<button type="button" id="ec-close" style="padding:6px 16px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">關閉</button>' +
        '</div>';
      shell.body.querySelector('#ec-close').onclick = function () { shell.overlay.remove(); };
      return;
    }

    var rowsHtml = emptyList.map(function (item) {
      var fld0 = item.note && Array.isArray(item.note.flds) ? String(item.note.flds[0] || '').replace(/<[^>]+>/g, '').slice(0, 56) : '(無筆記內容)';
      return '<div style="padding:7px 10px;border-bottom:1px solid ' + c.border + ';display:flex;justify-content:space-between;gap:10px;font-size:12px;">' +
        '<div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>Card #' + item.card.id + '</strong> · ' + esc(fld0) + '</div>' +
        '<span style="color:#f59e0b;flex-shrink:0;">' + esc(item.reason) + '</span>' +
      '</div>';
    }).join('');

    shell.body.innerHTML =
      '<div style="font-size:13px;margin-bottom:10px;">共偵測到 <strong>' + emptyList.length + '</strong> 張空白或失效卡片（例如移除克漏字編號或清空欄位後遺留的卡片）：</div>' +
      '<div style="flex:1;min-height:140px;max-height:46vh;overflow-y:auto;background:' + c.bgList + ';border:1px solid ' + c.border + ';border-radius:6px;margin-bottom:12px;">' + rowsHtml + '</div>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:12px;margin-bottom:10px;cursor:pointer;"><input type="checkbox" id="ec-keep-notes" checked style="accent-color:' + c.accent + ';" /><span>保留原筆記（僅刪除空白卡片，除非筆記已無任何有效卡片）</span></label>' +
      '<div id="ec-status" style="font-size:12px;color:' + c.muted + ';min-height:18px;margin-bottom:8px;"></div>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;">' +
        '<button type="button" id="ec-cancel" style="padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
        '<button type="button" id="ec-del" style="padding:6px 16px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:#dc2626;color:#fff;cursor:pointer;">刪除 ' + emptyList.length + ' 張空白卡片</button>' +
      '</div>';

    shell.body.querySelector('#ec-cancel').onclick = function () { shell.overlay.remove(); };
    shell.body.querySelector('#ec-del').onclick = async function () {
      if (typeof window.__ANKI_PRE_DESTRUCTIVE_SNAPSHOT__ === 'function') {
        var guard = await window.__ANKI_PRE_DESTRUCTIVE_SNAPSHOT__('清理空白卡片前自動快照', false);
        if (guard && guard.cancelled) return;
      }
      var keepNotes = shell.body.querySelector('#ec-keep-notes').checked;
      var delCardIds = emptyList.map(function (x) { return x.card.id; });
      var delSet = new Set(delCardIds);
      var emptyNoteIds = [];
      if (!keepNotes) {
        var affectedNids = Array.from(new Set(emptyList.map(function (x) { return x.card.nid; })));
        var remainingCards = data.cards.filter(function (cd) { return !delSet.has(cd.id); });
        var remainingNids = new Set(remainingCards.map(function (cd) { return cd.nid; }));
        emptyNoteIds = affectedNids.filter(function (nid) { return !remainingNids.has(nid); });
      }
      await db.transaction('rw', [db.cards, db.notes], async function () {
        await db.cards.bulkDelete(delCardIds);
        if (emptyNoteIds.length > 0) await db.notes.bulkDelete(emptyNoteIds);
      });
      var stEl = shell.body.querySelector('#ec-status');
      if (stEl) {
        stEl.style.color = '#34d399';
        stEl.textContent = '✓ 已清除 ' + delCardIds.length + ' 張空白卡片' + (emptyNoteIds.length ? ('（含 ' + emptyNoteIds.length + ' 則空筆記）') : '') + '。';
      }
      setTimeout(function () {
        shell.overlay.remove();
        window.location.reload();
      }, 650);
    };
  }

  window.__ANKI_OPEN_STUDY_DECK__ = openStudyDeckDialog;
  window.__ANKI_OPEN_FILTERED_DECK__ = openFilteredDeckDialog;
  window.__ANKI_EMPTY_FILTERED_DECK__ = emptyFilteredDeckById;
  window.__ANKI_REBUILD_FILTERED_DECK__ = rebuildFilteredDeckById;
  window.__ANKI_OPEN_EMPTY_CARDS__ = openEmptyCardsDialog;
  window.__ANKI_FIND_EMPTY_CARDS__ = findEmptyCards;
  window.__ANKI_TOOLS_ENGINE__ = {
    buildFilteredDeckPlan: buildFilteredDeckPlan,
    emptyFilteredDeckCards: emptyFilteredDeckCards,
    findEmptyCards: findEmptyCards
  };

  // Global '/' (Study Deck) and 'F' (Create Filtered Deck) shortcuts when not typing
  window.addEventListener('keydown', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '/') {
      e.preventDefault();
      openStudyDeckDialog();
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      openFilteredDeckDialog();
    }
  });
})();
