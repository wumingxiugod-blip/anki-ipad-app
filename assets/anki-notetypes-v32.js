(function () {
  'use strict';

  // =========================================================================
  // Order C (3.2) — Note Types, Official Field Attributes, Template Editor
  // Live Preview (via window.__ANKI_RENDER_CARD__), & Built-in
  // "Basic (optional reversed card)" with Conditional Card Generation.
  //
  // All mutations affecting existing notes or note types follow:
  //   1) Pre-mutation auto-snapshot (window.__ANKI_CREATE_AUTO_BACKUP__)
  //   2) Single atomic Dexie transaction
  //   3) Single atomic Undo/Redo entry (window.__ANKI_UNDO_MANAGER__)
  // =========================================================================

  var DEFAULT_FIELD_FONT = 'Liberation Sans';
  var DEFAULT_FIELD_SIZE = 20;
  var BASIC_OPTIONAL_REVERSED_NAME = 'Basic (optional reversed card)';
  var SPECIAL_TEMPLATE_FIELDS = {
    frontside: true,
    deck: true,
    subdeck: true,
    cardflag: true,
    tags: true,
    type: true,
    card: true
  };

  function cloneDeep(v) {
    if (v == null) return v;
    return JSON.parse(JSON.stringify(v));
  }

  function stripHtmlToPlainText(html) {
    return String(html || '')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Official Anki field schema normalization
  function normalizeFieldConfig(fld, ord) {
    var src = fld && typeof fld === 'object' ? fld : {};
    var parsedSize = Number(src.size);
    var size = Number.isFinite(parsedSize) ? Math.max(8, Math.min(120, Math.round(parsedSize))) : DEFAULT_FIELD_SIZE;
    var font = typeof src.font === 'string' && src.font.trim() ? src.font.trim() : DEFAULT_FIELD_FONT;
    return {
      name: String(src.name != null ? src.name : ('欄位 ' + (ord + 1))).trim() || ('欄位 ' + (ord + 1)),
      ord: Number.isInteger(ord) ? ord : (Number.isInteger(src.ord) ? src.ord : 0),
      sticky: Boolean(src.sticky),
      rtl: Boolean(src.rtl),
      font: font,
      size: size,
      plainText: Boolean(src.plainText),
      collapsed: Boolean(src.collapsed),
      description: String(src.description != null ? src.description : ''),
      excludeFromSearch: Boolean(src.excludeFromSearch),
      media: Array.isArray(src.media) ? src.media.slice() : []
    };
  }

  function normalizeTemplateConfig(tmpl, ord) {
    var src = tmpl && typeof tmpl === 'object' ? tmpl : {};
    return {
      name: String(src.name != null ? src.name : ('Card ' + (ord + 1))).trim() || ('Card ' + (ord + 1)),
      ord: Number.isInteger(ord) ? ord : (Number.isInteger(src.ord) ? src.ord : 0),
      qfmt: String(src.qfmt != null ? src.qfmt : ''),
      afmt: String(src.afmt != null ? src.afmt : '')
    };
  }

  function normalizeModelConfig(model) {
    var m = cloneDeep(model || {});
    var rawFlds = Array.isArray(m.flds) && m.flds.length > 0 ? m.flds : [{ name: 'Front' }, { name: 'Back' }];
    m.flds = rawFlds.map(function (f, i) { return normalizeFieldConfig(f, i); });
    var rawTmpls = Array.isArray(m.tmpls) && m.tmpls.length > 0
      ? m.tmpls
      : [{ name: 'Card 1', qfmt: '{{' + m.flds[0].name + '}}', afmt: '{{FrontSide}}<hr id=answer>{{' + (m.flds[1] ? m.flds[1].name : m.flds[0].name) + '}}' }];
    m.tmpls = rawTmpls.map(function (t, i) { return normalizeTemplateConfig(t, i); });
    var rawSortf = Number(m.sortf);
    if (!Number.isInteger(rawSortf) || rawSortf < 0 || rawSortf >= m.flds.length) {
      rawSortf = 0;
    }
    m.sortf = rawSortf;
    m.type = Number(m.type) === 1 ? 1 : 0;
    m.css = typeof m.css === 'string' ? m.css : '.card {\n  font-family: -apple-system, "PingFang TC", sans-serif;\n  font-size: 20px;\n  text-align: center;\n}\n';
    return m;
  }

  // =========================================================================
  // C3: Official Built-in "Basic (optional reversed card)"
  // =========================================================================
  function createBasicOptionalReversedModel(id) {
    var modelId = Number.isFinite(Number(id)) && Number(id) > 0 ? Number(id) : (Date.now() + 3201);
    return normalizeModelConfig({
      id: modelId,
      name: BASIC_OPTIONAL_REVERSED_NAME,
      type: 0,
      sortf: 0,
      flds: [
        { name: 'Front', ord: 0, sticky: false, rtl: false, font: DEFAULT_FIELD_FONT, size: DEFAULT_FIELD_SIZE, plainText: false, collapsed: false, description: '', excludeFromSearch: false, media: [] },
        { name: 'Back', ord: 1, sticky: false, rtl: false, font: DEFAULT_FIELD_FONT, size: DEFAULT_FIELD_SIZE, plainText: false, collapsed: false, description: '', excludeFromSearch: false, media: [] },
        { name: 'Add Reverse', ord: 2, sticky: false, rtl: false, font: DEFAULT_FIELD_FONT, size: DEFAULT_FIELD_SIZE, plainText: false, collapsed: false, description: '填入任意非空白內容即會自動產生反向卡片（Card 2）', excludeFromSearch: false, media: [] }
      ],
      tmpls: [
        {
          name: 'Card 1',
          ord: 0,
          qfmt: '{{Front}}',
          afmt: '{{FrontSide}}<hr id=answer>{{Back}}'
        },
        {
          name: 'Card 2',
          ord: 1,
          qfmt: '{{#Add Reverse}}{{Back}}{{/Add Reverse}}',
          afmt: '{{FrontSide}}<hr id=answer>{{Front}}'
        }
      ],
      css: '.card {\n  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", sans-serif;\n  font-size: 20px;\n  text-align: center;\n  color: #1c1917;\n}\n'
    });
  }

  // =========================================================================
  // C3: Official Anki Conditional Card Generation Evaluator
  // =========================================================================
  function isFieldValueNonEmpty(val) {
    var raw = String(val || '');
    if (!raw.trim()) return false;
    // Media tags (img, audio, video, sound) count as non-empty even without visible text
    if (/<(?:img|audio|video|svg|object|iframe)\b/i.test(raw) || /\[sound:[^\]]+\]/i.test(raw)) {
      return true;
    }
    return stripHtmlToPlainText(raw).length > 0;
  }

  function lookupFieldValue(fieldMap, name) {
    if (!fieldMap) return '';
    var key = String(name || '').trim();
    if (Object.prototype.hasOwnProperty.call(fieldMap, key)) return fieldMap[key];
    var lower = key.toLowerCase();
    var keys = Object.keys(fieldMap);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === lower) return fieldMap[keys[i]];
    }
    return '';
  }

  function resolveConditionalBlocks(template, fieldMap) {
    var out = String(template || '');
    var changed = true;
    var guard = 0;
    while (changed && guard < 30) {
      changed = false;
      guard++;
      out = out.replace(/\{\{([#^])([^{}]+)\}\}([\s\S]*?)\{\{\/\2\}\}/g, function (_m, op, fname, inner) {
        changed = true;
        var hasVal = isFieldValueNonEmpty(lookupFieldValue(fieldMap, fname));
        if (op === '#') return hasVal ? inner : '';
        return hasVal ? '' : inner;
      });
    }
    return out;
  }

  function extractReferencedFieldName(rawTag) {
    var tag = String(rawTag || '').trim();
    if (!tag || tag.charAt(0) === '#' || tag.charAt(0) === '^' || tag.charAt(0) === '/' || tag.charAt(0) === '!') {
      return null;
    }
    // Handle filters: {{type:Field}}, {{cloze:Field}}, {{hint:Field}}, {{text:Field}}, {{tts en_US:Field}}, {{type:cloze:Field}}
    var parts = tag.split(':');
    var fieldName = parts[parts.length - 1].trim();
    if (!fieldName) return null;
    if (SPECIAL_TEMPLATE_FIELDS[fieldName.toLowerCase()]) return null;
    return fieldName;
  }

  function evaluateFrontProducesCard(qfmt, fieldMap) {
    var resolved = resolveConditionalBlocks(qfmt, fieldMap);
    var re = /\{\{([^{}]+)\}\}/g;
    var match;
    var foundNonEmptyField = false;
    while ((match = re.exec(resolved)) !== null) {
      var fname = extractReferencedFieldName(match[1]);
      if (!fname) continue;
      if (isFieldValueNonEmpty(lookupFieldValue(fieldMap, fname))) {
        foundNonEmptyField = true;
        break;
      }
    }
    return foundNonEmptyField;
  }

  function computeConditionalCardOrds(model, noteFlds) {
    var m = normalizeModelConfig(model);
    var fldsArr = Array.isArray(noteFlds) ? noteFlds : [];

    // Cloze note type: generate one card per distinct {{cN::...}} number
    if (m.type === 1) {
      var clozeSet = new Set();
      var clozeRe = /\{\{c(\d+)::/gi;
      for (var i = 0; i < fldsArr.length; i++) {
        var str = String(fldsArr[i] || '');
        var cm;
        clozeRe.lastIndex = 0;
        while ((cm = clozeRe.exec(str)) !== null) {
          var num = parseInt(cm[1], 10);
          if (num >= 1) clozeSet.add(num - 1);
        }
      }
      var clozeOrds = Array.from(clozeSet).sort(function (a, b) { return a - b; });
      return clozeOrds.length > 0 ? clozeOrds : [0];
    }

    var fieldMap = {};
    for (var f = 0; f < m.flds.length; f++) {
      fieldMap[m.flds[f].name] = String(fldsArr[f] != null ? fldsArr[f] : '');
    }

    var activeOrds = [];
    for (var t = 0; t < m.tmpls.length; t++) {
      var tmpl = m.tmpls[t];
      var ord = Number.isInteger(tmpl.ord) ? tmpl.ord : t;
      if (evaluateFrontProducesCard(tmpl.qfmt, fieldMap)) {
        activeOrds.push(ord);
      }
    }
    return activeOrds;
  }

  // =========================================================================
  // C1: Field Reorder / Attribute Edit / sortf Plan Builder (Pure & Testable)
  // =========================================================================
  function escapeRegex(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function rewriteTemplateFieldRename(fmt, oldName, newName) {
    if (!oldName || !newName || oldName === newName) return String(fmt || '');
    var escaped = escapeRegex(oldName);
    // Replace {{Old}}, {{#Old}}, {{^Old}}, {{/Old}}, {{filter:Old}}, {{tts lang:Old}}
    var re = new RegExp('(\\{\\{(?:[#^\\/]|(?:[^{}:]+:))*)(' + escaped + ')(\\}\\})', 'g');
    return String(fmt || '').replace(re, '$1' + newName + '$3');
  }

  function validateFieldSpecs(specs) {
    if (!Array.isArray(specs) || specs.length === 0) {
      throw new Error('筆記類型至少必須保留 1 個欄位');
    }
    var seen = new Set();
    for (var i = 0; i < specs.length; i++) {
      var nm = String(specs[i] && specs[i].name != null ? specs[i].name : '').trim();
      if (!nm) throw new Error('第 ' + (i + 1) + ' 個欄位名稱不可為空白');
      var low = nm.toLowerCase();
      if (seen.has(low)) throw new Error('欄位名稱重複：「' + nm + '」');
      seen.add(low);
    }
  }

  /**
   * Builds an atomic migration plan for reordering/editing/adding/removing fields
   * and updating model.sortf + all notes' flds & sfld.
   *
   * Each entry in nextFieldSpecs can include:
   *   { sourceOrd: number|null, name, sticky, rtl, font, size, plainText, collapsed, description, excludeFromSearch, media }
   *   - sourceOrd >= 0: existing field moved from old index `sourceOrd`
   *   - sourceOrd == null / -1: newly added field (defaults to '' on existing notes)
   */
  function buildFieldReorderPlan(model, allNotes, nextFieldSpecs, opts) {
    var options = opts || {};
    var prevModel = normalizeModelConfig(model);
    validateFieldSpecs(nextFieldSpecs);

    var nowSec = Number.isFinite(Number(options.nowSec)) ? Math.floor(Number(options.nowSec)) : Math.floor(Date.now() / 1000);
    var renameInTemplates = options.renameInTemplates !== false;

    var nextFlds = nextFieldSpecs.map(function (spec, newOrd) {
      return normalizeFieldConfig(spec, newOrd);
    });

    // Determine next sortf:
    // If explicit sortf is given, validate & use it.
    // Otherwise track where the previous sortf field moved to (fallback to 0).
    var nextSortf = 0;
    if (options.sortf != null && Number.isInteger(Number(options.sortf))) {
      var explicit = Number(options.sortf);
      if (explicit >= 0 && explicit < nextFlds.length) {
        nextSortf = explicit;
      }
    } else {
      var prevSortf = prevModel.sortf;
      var trackedIdx = nextFieldSpecs.findIndex(function (sp) { return sp.sourceOrd === prevSortf; });
      nextSortf = trackedIdx >= 0 ? trackedIdx : 0;
    }

    var nextTmpls = cloneDeep(prevModel.tmpls);
    if (renameInTemplates) {
      // Two-pass placeholder rename prevents swaps (e.g. Front <-> Back) from colliding
      var renames = [];
      for (var i = 0; i < nextFieldSpecs.length; i++) {
        var sp = nextFieldSpecs[i];
        if (sp.sourceOrd != null && sp.sourceOrd >= 0 && prevModel.flds[sp.sourceOrd]) {
          var oldNm = prevModel.flds[sp.sourceOrd].name;
          var newNm = nextFlds[i].name;
          if (oldNm !== newNm) {
            renames.push({ oldNm: oldNm, newNm: newNm, token: '__ANKI_FLD_RENAME_' + i + '__' });
          }
        }
      }
      if (renames.length > 0) {
        nextTmpls = nextTmpls.map(function (t) {
          var q = t.qfmt;
          var a = t.afmt;
          for (var r = 0; r < renames.length; r++) {
            q = rewriteTemplateFieldRename(q, renames[r].oldNm, renames[r].token);
            a = rewriteTemplateFieldRename(a, renames[r].oldNm, renames[r].token);
          }
          for (var r2 = 0; r2 < renames.length; r2++) {
            q = rewriteTemplateFieldRename(q, renames[r2].token, renames[r2].newNm);
            a = rewriteTemplateFieldRename(a, renames[r2].token, renames[r2].newNm);
          }
          return Object.assign({}, t, { qfmt: q, afmt: a });
        });
      }
    }

    var nextModel = Object.assign({}, prevModel, {
      flds: nextFlds,
      tmpls: nextTmpls,
      sortf: nextSortf,
      mod: nowSec
    });

    // Check if any note field values or sfld need rewriting
    var mapping = nextFieldSpecs.map(function (sp) {
      return (sp.sourceOrd != null && Number.isInteger(Number(sp.sourceOrd)) && Number(sp.sourceOrd) >= 0)
        ? Number(sp.sourceOrd)
        : -1;
    });
    var matchingNotes = (Array.isArray(allNotes) ? allNotes : []).filter(function (n) {
      return n && n.mid === prevModel.id;
    });

    var updatedNotes = [];
    var undoOps = [
      { table: 'models', key: prevModel.id, before: cloneDeep(model), after: cloneDeep(nextModel) }
    ];

    for (var ni = 0; ni < matchingNotes.length; ni++) {
      var note = matchingNotes[ni];
      var oldArr = Array.isArray(note.flds) ? note.flds : [];
      var newArr = new Array(mapping.length);
      var fldsChanged = oldArr.length !== mapping.length;
      for (var k = 0; k < mapping.length; k++) {
        var srcIdx = mapping[k];
        var val = srcIdx >= 0 && srcIdx < oldArr.length ? String(oldArr[srcIdx] != null ? oldArr[srcIdx] : '') : '';
        newArr[k] = val;
        if (!fldsChanged && String(oldArr[k] != null ? oldArr[k] : '') !== val) {
          fldsChanged = true;
        }
      }
      var nextSfld = stripHtmlToPlainText(newArr[nextSortf] || '').slice(0, 120);
      var sfldChanged = String(note.sfld != null ? note.sfld : '') !== nextSfld;

      if (fldsChanged || sfldChanged) {
        var nextNote = Object.assign({}, cloneDeep(note), {
          flds: newArr,
          sfld: nextSfld,
          mod: nowSec
        });
        updatedNotes.push(nextNote);
        undoOps.push({
          table: 'notes',
          key: note.id,
          before: cloneDeep(note),
          after: cloneDeep(nextNote)
        });
      }
    }

    return {
      prevModel: prevModel,
      nextModel: nextModel,
      updatedNotes: updatedNotes,
      affectedNoteCount: updatedNotes.length,
      totalNotesOfModel: matchingNotes.length,
      undoOps: undoOps
    };
  }

  // =========================================================================
  // Atomic Executor: Auto-Snapshot -> Single Dexie Transaction -> Single Undo
  // =========================================================================
  async function executeAtomicModelMutation(db, opts) {
    var options = opts || {};
    var label = String(options.label || '修改筆記類型');
    var snapshotReason = String(options.snapshotReason || (label + '前自動快照'));
    var createAutoBackupFn = options.createAutoBackup || (typeof window !== 'undefined' ? window.__ANKI_CREATE_AUTO_BACKUP__ : null);
    var undoStack = options.undoStack || (typeof window !== 'undefined' && window.__ANKI_UNDO_MANAGER__ ? window.__ANKI_UNDO_MANAGER__.stack : null);
    var onBeforeSuspend = options.onSuspendChange || function (val) {
      if (typeof window !== 'undefined') window.__ANKI_UNDO_SUSPENDED__ = val;
    };

    // 1. Pre-mutation auto-snapshot (mandatory for every mutation touching existing notes/note types)
    var snapshotResult = { ok: true, skipped: true };
    if (typeof createAutoBackupFn === 'function') {
      snapshotResult = await createAutoBackupFn(snapshotReason, { includeMedia: false });
      if (snapshotResult && (snapshotResult.ok === false || snapshotResult.quotaExceeded)) {
        var errMsg = snapshotResult.quotaExceeded
          ? '本機儲存空間不足，無法建立操作前安全快照，已中止修改以保護既有資料。'
          : ('無法建立操作前安全快照：' + (snapshotResult.error || '未知錯誤'));
        throw new Error(errMsg);
      }
    }

    var putModels = Array.isArray(options.putModels) ? options.putModels : [];
    var deleteModelIds = Array.isArray(options.deleteModelIds) ? options.deleteModelIds : [];
    var putNotes = Array.isArray(options.putNotes) ? options.putNotes : [];
    var putCards = Array.isArray(options.putCards) ? options.putCards : [];
    var deleteCardIds = Array.isArray(options.deleteCardIds) ? options.deleteCardIds : [];
    var undoOps = Array.isArray(options.undoOps) ? options.undoOps : [];

    // 2. Single atomic Dexie transaction (suspending per-row Dexie undo hooks so 1,000 rows become 1 atomic entry)
    onBeforeSuspend(true);
    try {
      var tables = [db.models, db.notes, db.cards].filter(Boolean);
      await db.transaction('rw', tables, async function () {
        if (putModels.length === 1) {
          await db.models.put(putModels[0]);
        } else if (putModels.length > 1) {
          await db.models.bulkPut(putModels);
        }
        if (deleteModelIds.length === 1) {
          await db.models.delete(deleteModelIds[0]);
        } else if (deleteModelIds.length > 1) {
          await db.models.bulkDelete(deleteModelIds);
        }
        if (putNotes.length === 1) {
          await db.notes.put(putNotes[0]);
        } else if (putNotes.length > 1) {
          await db.notes.bulkPut(putNotes);
        }
        if (putCards.length === 1) {
          await db.cards.put(putCards[0]);
        } else if (putCards.length > 1) {
          await db.cards.bulkPut(putCards);
        }
        if (deleteCardIds.length === 1) {
          await db.cards.delete(deleteCardIds[0]);
        } else if (deleteCardIds.length > 1) {
          await db.cards.bulkDelete(deleteCardIds);
        }
      });
    } finally {
      onBeforeSuspend(false);
    }

    // 3. Flush any earlier debounced Dexie undo ops first, then push ONE atomic entry to Undo stack
    if (typeof window !== 'undefined' && window.__ANKI_UNDO_MANAGER__ && typeof window.__ANKI_UNDO_MANAGER__.flushNow === 'function') {
      window.__ANKI_UNDO_MANAGER__.flushNow();
    }
    if (undoStack && typeof undoStack.push === 'function' && undoOps.length > 0) {
      undoStack.push({
        label: label,
        timestamp: Date.now(),
        ops: undoOps
      });
    }

    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('anki:db-changed', { detail: { action: 'notetype-mutation', label: label } }));
      } catch (e) {}
    }

    return {
      ok: true,
      snapshot: snapshotResult,
      undoOpsCount: undoOps.length
    };
  }

  // =========================================================================
  // C3: Note Creation & Conditional Card Sync Helper
  // =========================================================================
  function buildNoteAndConditionalCards(params) {
    var model = normalizeModelConfig(params.model);
    var deckId = Number(params.deckId || 1);
    var nowMs = Number.isFinite(Number(params.nowMs)) ? Number(params.nowMs) : Date.now();
    var nowSec = Math.floor(nowMs / 1000);
    var flds = model.flds.map(function (_f, i) {
      return String(params.flds && params.flds[i] != null ? params.flds[i] : '');
    });
    var sfld = stripHtmlToPlainText(flds[model.sortf] || flds[0] || '').slice(0, 120);
    var noteId = Number.isFinite(Number(params.noteId)) ? Number(params.noteId) : nowMs;
    var guid = String(params.guid || ('n' + noteId.toString(36) + Math.random().toString(36).slice(2, 8)));
    var tags = Array.isArray(params.tags) ? params.tags.filter(Boolean) : [];

    var note = {
      id: noteId,
      guid: guid,
      mid: model.id,
      mod: nowSec,
      tags: tags,
      flds: flds,
      sfld: sfld
    };

    var ords = computeConditionalCardOrds(model, flds);
    var cards = ords.map(function (ord, idx) {
      return {
        id: noteId + idx + 1,
        nid: noteId,
        did: deckId,
        ord: ord,
        mod: nowSec,
        type: 0,
        queue: 0,
        due: noteId + idx + 1,
        ivl: 0,
        factor: 2500,
        reps: 0,
        lapses: 0,
        left: 0,
        flags: 0
      };
    });

    return { note: note, cards: cards, ords: ords };
  }

  async function createNoteWithConditionalCards(db, params) {
    var built = buildNoteAndConditionalCards(params);
    var undoOps = [{ table: 'notes', key: built.note.id, before: null, after: cloneDeep(built.note) }];
    built.cards.forEach(function (c) {
      undoOps.push({ table: 'cards', key: c.id, before: null, after: cloneDeep(c) });
    });

    await executeAtomicModelMutation(db, {
      label: '新增筆記（' + params.model.name + '）',
      createAutoBackup: params.skipSnapshot ? null : params.createAutoBackup,
      undoStack: params.undoStack,
      putNotes: [built.note],
      putCards: built.cards,
      undoOps: undoOps
    });
    return built;
  }

  async function syncNoteConditionalCards(db, noteId, opts) {
    var options = opts || {};
    var note = await db.notes.get(noteId);
    if (!note) return { changed: false, added: 0, removed: 0 };
    var model = await db.models.get(note.mid);
    if (!model) return { changed: false, added: 0, removed: 0 };

    var existingCards = await db.cards.where('nid').equals(noteId).toArray();
    var desiredOrds = computeConditionalCardOrds(model, note.flds);
    var desiredSet = new Set(desiredOrds);
    var existingByOrd = new Map();
    existingCards.forEach(function (c) { existingByOrd.set(c.ord, c); });

    var defaultDid = existingCards.length > 0 ? existingCards[0].did : Number(options.defaultDeckId || 1);
    var nowMs = Date.now();
    var nowSec = Math.floor(nowMs / 1000);

    var toAdd = [];
    desiredOrds.forEach(function (ord, idx) {
      if (!existingByOrd.has(ord)) {
        var cid = nowMs + idx + 1;
        while (existingCards.some(function (c) { return c.id === cid; }) || toAdd.some(function (c) { return c.id === cid; })) {
          cid++;
        }
        toAdd.push({
          id: cid,
          nid: noteId,
          did: defaultDid,
          ord: ord,
          mod: nowSec,
          type: 0,
          queue: 0,
          due: cid,
          ivl: 0,
          factor: 2500,
          reps: 0,
          lapses: 0,
          left: 0,
          flags: 0
        });
      }
    });

    var toDelete = [];
    if (desiredOrds.length > 0 || options.allowEmpty) {
      existingCards.forEach(function (c) {
        if (!desiredSet.has(c.ord)) {
          toDelete.push(c);
        }
      });
    }

    if (toAdd.length === 0 && toDelete.length === 0) {
      return { changed: false, added: 0, removed: 0, ords: desiredOrds };
    }

    var undoOps = [];
    toAdd.forEach(function (c) {
      undoOps.push({ table: 'cards', key: c.id, before: null, after: cloneDeep(c) });
    });
    toDelete.forEach(function (c) {
      undoOps.push({ table: 'cards', key: c.id, before: cloneDeep(c), after: null });
    });

    await executeAtomicModelMutation(db, {
      label: '同步條件卡片（' + model.name + '）',
      createAutoBackup: options.skipSnapshot ? null : options.createAutoBackup,
      undoStack: options.undoStack,
      putCards: toAdd,
      deleteCardIds: toDelete.map(function (c) { return c.id; }),
      undoOps: undoOps
    });

    return { changed: true, added: toAdd.length, removed: toDelete.length, ords: desiredOrds };
  }

  // =========================================================================
  // C2: Template Editor Live Preview (Strictly via window.__ANKI_RENDER_CARD__)
  // =========================================================================
  function buildPreviewSampleNote(model) {
    var m = normalizeModelConfig(model);
    var flds = m.flds.map(function (f, i) {
      var nm = String(f.name || '');
      var lower = nm.toLowerCase();
      if (m.type === 1 && i === 0) {
        return '{{c1::海馬迴::腦區}}負責將短期記憶轉化為{{c2::長期記憶}}。';
      }
      if (lower === 'add reverse' || /reverse|反向/.test(lower)) {
        return 'y';
      }
      if (i === 0) return '範例正面（' + nm + '）';
      if (i === 1) return '範例背面（' + nm + '）';
      return '範例內容（' + nm + '）';
    });
    return {
      id: -1,
      guid: '__preview_sample__',
      mid: m.id,
      mod: Math.floor(Date.now() / 1000),
      tags: ['範例標籤', '預覽::測試'],
      flds: flds,
      sfld: stripHtmlToPlainText(flds[m.sortf] || flds[0] || '')
    };
  }

  /**
   * Renders Front and Back preview strictly through the production card renderer
   * (`window.__ANKI_RENDER_CARD__`, i.e. bundle `ti` -> `ni` -> DOMPurify + KaTeX).
   * NEVER implements a duplicate/approximate template renderer.
   */
  async function renderTemplatePreview(params) {
    var p = params || {};
    var renderCardFn = p.renderCardFn || (typeof window !== 'undefined' ? window.__ANKI_RENDER_CARD__ : null);
    if (typeof renderCardFn !== 'function') {
      throw new Error('找不到核心卡片渲染函式（window.__ANKI_RENDER_CARD__），無法進行與複習頁一致的預覽。');
    }
    var model = normalizeModelConfig(p.model);
    var note = p.note || buildPreviewSampleNote(model);
    var cardOrd = Number.isInteger(Number(p.cardOrd)) ? Math.max(0, Number(p.cardOrd)) : 0;
    var userAnswer = p.userAnswer != null ? String(p.userAnswer) : '';
    var deckName = p.deckName || '範例牌組::預覽';

    var frontRes = await renderCardFn({
      model: model,
      note: note,
      cardOrd: cardOrd,
      isAnswer: false,
      userAnswer: userAnswer,
      deckName: deckName
    });
    var backRes = await renderCardFn({
      model: model,
      note: note,
      cardOrd: cardOrd,
      isAnswer: true,
      userAnswer: userAnswer,
      deckName: deckName
    });

    return {
      frontHtml: frontRes && frontRes.html != null ? String(frontRes.html) : '',
      backHtml: backRes && backRes.html != null ? String(backRes.html) : '',
      css: (frontRes && frontRes.css) || model.css || '',
      frontAudio: (frontRes && frontRes.audioSources) || [],
      backAudio: (backRes && backRes.audioSources) || []
    };
  }

  // Scope user card CSS so preview styles do not leak to the surrounding app UI
  function scopePreviewCss(cssText, scopeSelector) {
    var scope = scopeSelector || '.anki-tpl-preview-card';
    return String(cssText || '')
      .replace(/\.card\b/g, scope)
      .replace(/\bbody\b/g, scope);
  }

  // =========================================================================
  // Node.js Export for Automated Unit Tests
  // =========================================================================
  var API = {
    DEFAULT_FIELD_FONT: DEFAULT_FIELD_FONT,
    DEFAULT_FIELD_SIZE: DEFAULT_FIELD_SIZE,
    BASIC_OPTIONAL_REVERSED_NAME: BASIC_OPTIONAL_REVERSED_NAME,
    stripHtmlToPlainText: stripHtmlToPlainText,
    normalizeFieldConfig: normalizeFieldConfig,
    normalizeTemplateConfig: normalizeTemplateConfig,
    normalizeModelConfig: normalizeModelConfig,
    createBasicOptionalReversedModel: createBasicOptionalReversedModel,
    isFieldValueNonEmpty: isFieldValueNonEmpty,
    resolveConditionalBlocks: resolveConditionalBlocks,
    evaluateFrontProducesCard: evaluateFrontProducesCard,
    computeConditionalCardOrds: computeConditionalCardOrds,
    buildFieldReorderPlan: buildFieldReorderPlan,
    executeAtomicModelMutation: executeAtomicModelMutation,
    buildNoteAndConditionalCards: buildNoteAndConditionalCards,
    createNoteWithConditionalCards: createNoteWithConditionalCards,
    syncNoteConditionalCards: syncNoteConditionalCards,
    buildPreviewSampleNote: buildPreviewSampleNote,
    renderTemplatePreview: renderTemplatePreview,
    scopePreviewCss: scopePreviewCss
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = API;
    return;
  }

  // =========================================================================
  // BROWSER RUNTIME & UI DIALOGS (Note Types, C1 Field Manager, C2 Template
  // Live Preview Editor, C3 Built-in Seeder + Editor Field Preferences)
  // =========================================================================

  function isDark() {
    return document.documentElement.classList.contains('dark');
  }

  function theme() {
    var d = isDark();
    return {
      dark: d,
      bg: d ? '#2b2d30' : '#f4f4f5',
      bgCard: d ? '#1e1f22' : '#ffffff',
      bgInput: d ? '#1b1d20' : '#ffffff',
      bgBtn: d ? '#3b3e42' : '#e5e7eb',
      bgSel: d ? '#2f5a9e' : '#dbeafe',
      border: d ? '#45484d' : '#d4d4d8',
      text: d ? '#f1f5f9' : '#18181b',
      muted: d ? '#a1a1aa' : '#52525b',
      accent: '#2563eb',
      danger: '#dc2626',
      ok: '#16a34a'
    };
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg, isError) {
    var el = document.getElementById('anki-pf-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'anki-pf-toast';
      el.style.cssText = 'position:fixed;bottom:76px;left:50%;transform:translateX(-50%);background:#1f2328;color:#fff;font-size:12px;padding:8px 15px;border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,0.35);z-index:10090;transition:opacity 0.15s;pointer-events:none;max-width:90vw;text-align:center;';
      document.body.appendChild(el);
    }
    el.style.background = isError ? '#991b1b' : '#1f2328';
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.style.opacity = '0'; }, 3400);
  }

  function btnCss(c, variant) {
    var bg = variant === 'primary' ? c.accent : (variant === 'danger' ? c.danger : c.bgBtn);
    var fg = (variant === 'primary' || variant === 'danger') ? '#ffffff' : c.text;
    var bd = (variant === 'primary' || variant === 'danger') ? 'none' : ('1px solid ' + c.border);
    return 'padding:7px 12px;font-size:13px;font-weight:600;border-radius:6px;border:' + bd + ';background:' + bg + ';color:' + fg + ';cursor:pointer;touch-action:manipulation;min-height:36px;';
  }

  function inputCss(c) {
    return 'width:100%;padding:7px 9px;font-size:14px;border-radius:6px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';box-sizing:border-box;';
  }

  function createModal(id, title, maxWidth) {
    var old = document.getElementById(id);
    if (old) old.remove();
    var c = theme();
    var overlay = document.createElement('div');
    overlay.id = id;
    overlay.style.cssText = 'position:fixed;inset:0;z-index:10060;background:rgba(0,0,0,0.52);display:flex;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC",sans-serif;';

    var dlg = document.createElement('div');
    dlg.style.cssText = 'width:100%;max-width:' + (maxWidth || 720) + 'px;max-height:92dvh;background:' + c.bg + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:12px;box-shadow:0 20px 55px rgba(0,0,0,0.45);display:flex;flex-direction:column;overflow:hidden;';

    var header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:11px 16px;border-bottom:1px solid ' + c.border + ';font-size:15px;font-weight:700;flex-shrink:0;';
    header.innerHTML = '<span>' + esc(title) + '</span><button type="button" aria-label="關閉視窗" data-modal-x="1" style="border:none;background:transparent;color:' + c.muted + ';font-size:18px;cursor:pointer;padding:4px 8px;min-width:36px;min-height:36px;">✕</button>';

    var body = document.createElement('div');
    body.style.cssText = 'padding:14px 16px;overflow-y:auto;flex:1;min-height:0;display:flex;flex-direction:column;gap:12px;';

    dlg.appendChild(header);
    dlg.appendChild(body);
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);

    header.querySelector('[data-modal-x="1"]').onclick = function () { overlay.remove(); };
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) overlay.remove();
    });

    return { overlay: overlay, dlg: dlg, body: body, c: c };
  }

  // Inline non-blocking input prompt (avoids window.prompt / window.alert in standalone/iframe)
  function openInlinePromptDialog(opts) {
    return new Promise(function (resolve) {
      var m = createModal('anki-inline-prompt-dlg', opts.title || '輸入內容', 420);
      var c = m.c;
      m.body.innerHTML =
        (opts.message ? '<div style="font-size:13px;color:' + c.muted + ';line-height:1.5;">' + esc(opts.message) + '</div>' : '') +
        (opts.input !== false
          ? '<input id="anki-ip-val" type="text" value="' + esc(opts.defaultValue || '') + '" style="' + inputCss(c) + '" />'
          : '') +
        '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">' +
          '<button type="button" id="anki-ip-cancel" style="' + btnCss(c) + '">取消</button>' +
          '<button type="button" id="anki-ip-ok" style="' + btnCss(c, opts.danger ? 'danger' : 'primary') + '">' + esc(opts.okLabel || '確定') + '</button>' +
        '</div>';

      var inp = m.body.querySelector('#anki-ip-val');
      if (inp) setTimeout(function () { inp.focus(); inp.select(); }, 30);

      function finish(val) {
        m.overlay.remove();
        resolve(val);
      }
      m.body.querySelector('#anki-ip-cancel').onclick = function () { finish(null); };
      m.body.querySelector('#anki-ip-ok').onclick = function () {
        finish(opts.input === false ? true : (inp ? inp.value : ''));
      };
      m.overlay.querySelector('[data-modal-x="1"]').onclick = function () { finish(null); };
      if (inp) {
        inp.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') finish(inp.value);
          if (e.key === 'Escape') finish(null);
        });
      }
    });
  }

  // =========================================================================
  // C1 UI: Field Management Dialog
  // =========================================================================
  async function openFieldsManagerDialog(modelId, onSavedCb) {
    var db = window.__ANKI_DB__;
    if (!db) return;
    var rawModel = await db.models.get(modelId);
    if (!rawModel) return;
    var baseModel = normalizeModelConfig(rawModel);
    var modelNotes = await db.notes.where('mid').equals(modelId).toArray();

    var m = createModal('anki-fields-mgr-dlg', '欄位管理 — ' + baseModel.name, 780);
    var c = m.c;

    // Working copy with sourceOrd tracking for field reordering & note migration
    var working = baseModel.flds.map(function (f, i) {
      return Object.assign({}, cloneDeep(f), { sourceOrd: i });
    });
    var selectedIdx = 0;
    var sortfIdx = baseModel.sortf;
    var renameInTemplates = true;

    function render() {
      if (selectedIdx >= working.length) selectedIdx = Math.max(0, working.length - 1);
      if (sortfIdx >= working.length) sortfIdx = 0;
      var cur = working[selectedIdx];

      var listItems = working.map(function (f, idx) {
        var isSel = idx === selectedIdx;
        var badges = [];
        if (idx === sortfIdx) badges.push('排序欄位');
        if (f.plainText) badges.push('HTML');
        if (f.collapsed) badges.push('收合');
        if (f.sticky) badges.push('固定');
        if (f.rtl) badges.push('RTL');
        if (f.excludeFromSearch) badges.push('排除搜尋');
        return (
          '<div data-fld-idx="' + idx + '" style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:8px 10px;border-bottom:1px solid ' + c.border + ';cursor:pointer;background:' + (isSel ? c.bgSel : 'transparent') + ';">' +
            '<div style="min-width:0;flex:1;">' +
              '<div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + (idx + 1) + '. ' + esc(f.name) + '</div>' +
              '<div style="font-size:11px;color:' + c.muted + ';">' + esc(f.font) + ' · ' + f.size + 'px' + (badges.length ? (' · ' + badges.join(' / ')) : '') + '</div>' +
            '</div>' +
          '</div>'
        );
      }).join('');

      m.body.innerHTML =
        '<div style="font-size:12px;color:' + c.muted + ';line-height:1.5;background:' + c.bgCard + ';border:1px solid ' + c.border + ';border-radius:8px;padding:8px 12px;">' +
          '目前共 <strong>' + modelNotes.length + '</strong> 則筆記使用此筆記類型。儲存欄位順序或排序欄位（sortf）時，將自動先建立本機快照，並於單一交易中同步重排所有筆記欄位（支援 Ctrl+Z 復原）。' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:minmax(210px, 260px) 1fr;gap:14px;min-height:330px;">' +
          // Left: Field list + reorder/add/delete controls
          '<div style="display:flex;flex-direction:column;gap:8px;">' +
            '<div style="flex:1;min-height:220px;max-height:360px;overflow-y:auto;background:' + c.bgCard + ';border:1px solid ' + c.border + ';border-radius:8px;">' +
              listItems +
            '</div>' +
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">' +
              '<button type="button" id="fm-up" style="' + btnCss(c) + '">↑ 上移</button>' +
              '<button type="button" id="fm-down" style="' + btnCss(c) + '">↓ 下移</button>' +
              '<button type="button" id="fm-add" style="' + btnCss(c) + '">+ 新增欄位</button>' +
              '<button type="button" id="fm-del" style="' + btnCss(c, 'danger') + '">刪除欄位</button>' +
            '</div>' +
          '</div>' +
          // Right: Selected field official Anki properties
          '<div style="background:' + c.bgCard + ';border:1px solid ' + c.border + ';border-radius:8px;padding:12px;display:flex;flex-direction:column;gap:10px;">' +
            '<div style="font-size:14px;font-weight:700;border-bottom:1px solid ' + c.border + ';padding-bottom:6px;">欄位屬性（官方 Anki 規格）</div>' +
            '<div>' +
              '<label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px;">欄位名稱 (name)</label>' +
              '<input id="fm-name" type="text" value="' + esc(cur.name) + '" style="' + inputCss(c) + '" />' +
            '</div>' +
            '<div style="display:grid;grid-template-columns:2fr 1fr;gap:10px;">' +
              '<div>' +
                '<label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px;">編輯字型 (font)</label>' +
                '<input id="fm-font" type="text" list="fm-font-list" value="' + esc(cur.font) + '" style="' + inputCss(c) + '" />' +
                '<datalist id="fm-font-list"><option value="Liberation Sans"></option><option value="PingFang TC"></option><option value="Helvetica Neue"></option><option value="Hiragino Sans"></option><option value="Georgia"></option><option value="Menlo"></option><option value="Arial"></option></datalist>' +
              '</div>' +
              '<div>' +
                '<label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px;">字級 px (size)</label>' +
                '<input id="fm-size" type="number" min="8" max="120" value="' + esc(cur.size) + '" style="' + inputCss(c) + '" />' +
              '</div>' +
            '</div>' +
            '<div>' +
              '<label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px;">說明文字 (description)</label>' +
              '<input id="fm-desc" type="text" placeholder="顯示於編輯欄位的提示說明（選填）" value="' + esc(cur.description) + '" style="' + inputCss(c) + '" />' +
            '</div>' +
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:13px;padding-top:4px;">' +
              '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="fm-sortf" ' + (selectedIdx === sortfIdx ? 'checked' : '') + ' /> 設為排序欄位 (sortf)</label>' +
              '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="fm-plaintext" ' + (cur.plainText ? 'checked' : '') + ' /> 預設用 HTML 編輯 (plainText)</label>' +
              '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="fm-collapsed" ' + (cur.collapsed ? 'checked' : '') + ' /> 預設收合 (collapsed)</label>' +
              '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="fm-exclude" ' + (cur.excludeFromSearch ? 'checked' : '') + ' /> 搜尋時排除 (excludeFromSearch)</label>' +
              '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="fm-sticky" ' + (cur.sticky ? 'checked' : '') + ' /> 記住上次輸入 (sticky)</label>' +
              '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="fm-rtl" ' + (cur.rtl ? 'checked' : '') + ' /> 由右至左書寫 (rtl)</label>' +
            '</div>' +
            '<label style="display:flex;align-items:center;gap:6px;font-size:12px;color:' + c.muted + ';cursor:pointer;margin-top:2px;">' +
              '<input type="checkbox" id="fm-rename-tmpls" ' + (renameInTemplates ? 'checked' : '') + ' /> 重新命名欄位時同步更新卡片模板中的 {{欄位}} 參照' +
            '</label>' +
          '</div>' +
        '</div>' +
        '<div id="fm-err" style="font-size:12px;color:' + c.danger + ';display:none;"></div>' +
        '<div style="display:flex;justify-content:flex-end;gap:8px;border-top:1px solid ' + c.border + ';padding-top:10px;">' +
          '<button type="button" id="fm-cancel" style="' + btnCss(c) + '">取消</button>' +
          '<button type="button" id="fm-save" style="' + btnCss(c, 'primary') + '">儲存欄位設定</button>' +
        '</div>';

      m.body.querySelectorAll('[data-fld-idx]').forEach(function (el) {
        el.onclick = function () {
          selectedIdx = Number(el.getAttribute('data-fld-idx'));
          render();
        };
      });

      m.body.querySelector('#fm-name').oninput = function (e) { working[selectedIdx].name = e.target.value; };
      m.body.querySelector('#fm-font').oninput = function (e) { working[selectedIdx].font = e.target.value; };
      m.body.querySelector('#fm-size').oninput = function (e) { working[selectedIdx].size = Number(e.target.value) || DEFAULT_FIELD_SIZE; };
      m.body.querySelector('#fm-desc').oninput = function (e) { working[selectedIdx].description = e.target.value; };
      m.body.querySelector('#fm-sortf').onchange = function (e) {
        if (e.target.checked) sortfIdx = selectedIdx;
        else if (sortfIdx === selectedIdx) sortfIdx = 0;
        render();
      };
      m.body.querySelector('#fm-plaintext').onchange = function (e) { working[selectedIdx].plainText = e.target.checked; render(); };
      m.body.querySelector('#fm-collapsed').onchange = function (e) { working[selectedIdx].collapsed = e.target.checked; render(); };
      m.body.querySelector('#fm-exclude').onchange = function (e) { working[selectedIdx].excludeFromSearch = e.target.checked; render(); };
      m.body.querySelector('#fm-sticky').onchange = function (e) { working[selectedIdx].sticky = e.target.checked; render(); };
      m.body.querySelector('#fm-rtl').onchange = function (e) { working[selectedIdx].rtl = e.target.checked; render(); };
      m.body.querySelector('#fm-rename-tmpls').onchange = function (e) { renameInTemplates = e.target.checked; };

      m.body.querySelector('#fm-up').onclick = function () {
        if (selectedIdx <= 0) return;
        var tmp = working[selectedIdx - 1];
        working[selectedIdx - 1] = working[selectedIdx];
        working[selectedIdx] = tmp;
        if (sortfIdx === selectedIdx) sortfIdx = selectedIdx - 1;
        else if (sortfIdx === selectedIdx - 1) sortfIdx = selectedIdx;
        selectedIdx--;
        render();
      };
      m.body.querySelector('#fm-down').onclick = function () {
        if (selectedIdx >= working.length - 1) return;
        var tmp = working[selectedIdx + 1];
        working[selectedIdx + 1] = working[selectedIdx];
        working[selectedIdx] = tmp;
        if (sortfIdx === selectedIdx) sortfIdx = selectedIdx + 1;
        else if (sortfIdx === selectedIdx + 1) sortfIdx = selectedIdx;
        selectedIdx++;
        render();
      };
      m.body.querySelector('#fm-add').onclick = function () {
        var newName = '欄位 ' + (working.length + 1);
        working.push(Object.assign(normalizeFieldConfig({ name: newName }, working.length), { sourceOrd: -1 }));
        selectedIdx = working.length - 1;
        render();
      };
      m.body.querySelector('#fm-del').onclick = function () {
        if (working.length <= 1) {
          toast('至少必須保留 1 個欄位', true);
          return;
        }
        working.splice(selectedIdx, 1);
        if (sortfIdx === selectedIdx) sortfIdx = 0;
        else if (sortfIdx > selectedIdx) sortfIdx--;
        if (selectedIdx >= working.length) selectedIdx = working.length - 1;
        render();
      };

      m.body.querySelector('#fm-cancel').onclick = function () { m.overlay.remove(); };
      m.body.querySelector('#fm-save').onclick = async function () {
        var errBox = m.body.querySelector('#fm-err');
        errBox.style.display = 'none';
        var saveBtn = m.body.querySelector('#fm-save');
        saveBtn.disabled = true;
        saveBtn.textContent = '儲存中...';
        try {
          var freshNotes = await db.notes.where('mid').equals(modelId).toArray();
          var plan = buildFieldReorderPlan(rawModel, freshNotes, working, {
            sortf: sortfIdx,
            renameInTemplates: renameInTemplates
          });
          await executeAtomicModelMutation(db, {
            label: '修改欄位設定（' + plan.nextModel.name + '）',
            snapshotReason: '修改筆記類型欄位設定前快照',
            putModels: [plan.nextModel],
            putNotes: plan.updatedNotes,
            undoOps: plan.undoOps
          });
          m.overlay.remove();
          toast('✅ 已更新「' + plan.nextModel.name + '」欄位設定（同步更新 ' + plan.affectedNoteCount + ' 則筆記，可 Ctrl+Z 復原）');
          if (typeof onSavedCb === 'function') onSavedCb();
        } catch (err) {
          saveBtn.disabled = false;
          saveBtn.textContent = '儲存欄位設定';
          errBox.textContent = '❌ ' + (err && err.message ? err.message : String(err));
          errBox.style.display = 'block';
        }
      };
    }

    render();
  }

  // =========================================================================
  // C2 UI: Template Editor with Live Preview (strictly window.__ANKI_RENDER_CARD__)
  // =========================================================================
  async function openTemplateEditorDialog(modelId, onSavedCb) {
    var db = window.__ANKI_DB__;
    if (!db) return;
    var rawModel = await db.models.get(modelId);
    if (!rawModel) return;
    var workingModel = normalizeModelConfig(rawModel);
    var existingNotes = await db.notes.where('mid').equals(modelId).toArray();

    var m = createModal('anki-tpl-editor-dlg', '卡片模板與即時預覽 — ' + workingModel.name, 980);
    var c = m.c;

    var activeTmplIdx = 0;
    var previewClozeOrd = 0; // For cloze models (c1 = 0, c2 = 1...)
    var previewSource = 'sample'; // 'sample' or note.id string
    var sampleNote = buildPreviewSampleNote(workingModel);
    var previewUserAnswer = '';
    var renderSeq = 0;

    function getActivePreviewNote() {
      if (previewSource === 'sample') return sampleNote;
      var found = existingNotes.find(function (n) { return String(n.id) === String(previewSource); });
      return found || sampleNote;
    }

    async function refreshPreview() {
      var seq = ++renderSeq;
      var frontBox = m.body.querySelector('#te-preview-front');
      var backBox = m.body.querySelector('#te-preview-back');
      var styleEl = m.body.querySelector('#te-preview-style');
      var statusEl = m.body.querySelector('#te-preview-status');
      if (!frontBox || !backBox) return;

      var ord = workingModel.type === 1 ? previewClozeOrd : activeTmplIdx;
      var note = getActivePreviewNote();
      try {
        var res = await renderTemplatePreview({
          model: workingModel,
          note: note,
          cardOrd: ord,
          userAnswer: previewUserAnswer,
          deckName: '預覽牌組'
        });
        if (seq !== renderSeq) return;
        if (styleEl) styleEl.textContent = scopePreviewCss(res.css, '.anki-tpl-preview-card');
        frontBox.innerHTML = res.frontHtml;
        backBox.innerHTML = res.backHtml;
        if (statusEl) {
          statusEl.style.color = c.muted;
          statusEl.textContent = '即時預覽引擎：與複習畫面相同（window.__ANKI_RENDER_CARD__）· ' +
            (previewSource === 'sample' ? '範例資料' : ('現有筆記 #' + note.id));
        }
      } catch (err) {
        if (seq !== renderSeq) return;
        if (statusEl) {
          statusEl.style.color = c.danger;
          statusEl.textContent = '❌ 預覽渲染失敗：' + (err && err.message ? err.message : err);
        }
      }
    }

    function renderLayout() {
      if (activeTmplIdx >= workingModel.tmpls.length) activeTmplIdx = Math.max(0, workingModel.tmpls.length - 1);
      var curTmpl = workingModel.tmpls[activeTmplIdx];
      var tmplOpts = workingModel.tmpls.map(function (t, i) {
        return '<option value="' + i + '" ' + (i === activeTmplIdx ? 'selected' : '') + '>' + (i + 1) + '. ' + esc(t.name) + '</option>';
      }).join('');

      var noteOpts = '<option value="sample" ' + (previewSource === 'sample' ? 'selected' : '') + '>範例資料（可自訂）</option>' +
        existingNotes.slice(0, 100).map(function (n, idx) {
          var label = stripHtmlToPlainText(n.sfld || (n.flds && n.flds[0]) || ('筆記 #' + n.id)).slice(0, 42) || ('筆記 #' + (idx + 1));
          return '<option value="' + n.id + '" ' + (String(previewSource) === String(n.id) ? 'selected' : '') + '>現有筆記：' + esc(label) + '</option>';
        }).join('');

      var fieldChips = workingModel.flds.map(function (f) {
        return '<button type="button" data-insert-fld="' + esc(f.name) + '" style="padding:3px 7px;font-size:11px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">{{' + esc(f.name) + '}}</button>';
      }).join('');

      m.body.innerHTML =
        '<style id="te-preview-style"></style>' +
        // Top toolbar: template picker + add/delete template + preview note source
        '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;background:' + c.bgCard + ';border:1px solid ' + c.border + ';border-radius:8px;padding:8px 10px;">' +
          '<label style="font-size:12px;font-weight:600;">卡片類型：</label>' +
          '<select id="te-tmpl-sel" style="padding:6px 8px;font-size:13px;border-radius:6px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';">' + tmplOpts + '</select>' +
          (workingModel.type === 0
            ? '<button type="button" id="te-add-tmpl" style="' + btnCss(c) + '">+ 新增卡片模板</button>' +
              '<button type="button" id="te-del-tmpl" style="' + btnCss(c, 'danger') + '">刪除模板</button>'
            : '<label style="font-size:12px;">Cloze 預覽序號：<select id="te-cloze-ord" style="padding:5px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';"><option value="0" ' + (previewClozeOrd === 0 ? 'selected' : '') + '>c1</option><option value="1" ' + (previewClozeOrd === 1 ? 'selected' : '') + '>c2</option><option value="2" ' + (previewClozeOrd === 2 ? 'selected' : '') + '>c3</option></select></label>') +
          '<div style="margin-left:auto;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
            '<label style="font-size:12px;font-weight:600;">預覽資料：</label>' +
            '<select id="te-note-src" style="padding:6px 8px;font-size:13px;border-radius:6px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';max-width:240px;">' + noteOpts + '</select>' +
          '</div>' +
        '</div>' +
        // Main 2-column split: Left code editors, Right real Front & Back live preview
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;min-height:420px;">' +
          '<div style="display:flex;flex-direction:column;gap:8px;min-width:0;">' +
            '<div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;"><span style="font-size:11px;color:' + c.muted + ';">欄位標籤：</span>' + fieldChips + '</div>' +
            '<div>' +
              '<label style="display:block;font-size:12px;font-weight:600;margin-bottom:3px;">正面模板 (qfmt)</label>' +
              '<textarea id="te-qfmt" rows="5" style="' + inputCss(c) + 'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;resize:vertical;">' + esc(curTmpl.qfmt) + '</textarea>' +
            '</div>' +
            '<div>' +
              '<label style="display:block;font-size:12px;font-weight:600;margin-bottom:3px;">背面模板 (afmt)</label>' +
              '<textarea id="te-afmt" rows="5" style="' + inputCss(c) + 'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;resize:vertical;">' + esc(curTmpl.afmt) + '</textarea>' +
            '</div>' +
            '<div>' +
              '<label style="display:block;font-size:12px;font-weight:600;margin-bottom:3px;">共用樣式表 (CSS)</label>' +
              '<textarea id="te-css" rows="5" style="' + inputCss(c) + 'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;resize:vertical;">' + esc(workingModel.css) + '</textarea>' +
            '</div>' +
          '</div>' +
          '<div style="display:flex;flex-direction:column;gap:8px;min-width:0;">' +
            '<div style="display:flex;align-items:center;gap:8px;">' +
              '<label style="font-size:12px;font-weight:600;white-space:nowrap;">打字作答測試 ({{type:...}})：</label>' +
              '<input id="te-type-ans" type="text" placeholder="輸入測試作答內容以即時比對..." value="' + esc(previewUserAnswer) + '" style="' + inputCss(c) + 'font-size:13px;" />' +
            '</div>' +
            '<div style="flex:1;display:flex;flex-direction:column;gap:8px;">' +
              '<div style="flex:1;background:' + c.bgCard + ';border:1px solid ' + c.border + ';border-radius:8px;padding:10px;display:flex;flex-direction:column;">' +
                '<div style="font-size:11px;font-weight:700;color:' + c.muted + ';margin-bottom:6px;text-transform:uppercase;">正面預覽 (Front)</div>' +
                '<div id="te-preview-front" class="anki-tpl-preview-card" style="flex:1;overflow:auto;padding:8px;"></div>' +
              '</div>' +
              '<div style="flex:1;background:' + c.bgCard + ';border:1px solid ' + c.border + ';border-radius:8px;padding:10px;display:flex;flex-direction:column;">' +
                '<div style="font-size:11px;font-weight:700;color:' + c.muted + ';margin-bottom:6px;text-transform:uppercase;">背面預覽 (Back)</div>' +
                '<div id="te-preview-back" class="anki-tpl-preview-card" style="flex:1;overflow:auto;padding:8px;"></div>' +
              '</div>' +
            '</div>' +
            '<div id="te-preview-status" style="font-size:11px;color:' + c.muted + ';"></div>' +
          '</div>' +
        '</div>' +
        '<div style="display:flex;justify-content:flex-end;gap:8px;border-top:1px solid ' + c.border + ';padding-top:10px;">' +
          '<button type="button" id="te-cancel" style="' + btnCss(c) + '">取消</button>' +
          '<button type="button" id="te-save" style="' + btnCss(c, 'primary') + '">儲存模板變更</button>' +
        '</div>';

      var qEl = m.body.querySelector('#te-qfmt');
      var aEl = m.body.querySelector('#te-afmt');
      var cssEl = m.body.querySelector('#te-css');
      var lastFocusedTa = qEl;
      qEl.onfocus = function () { lastFocusedTa = qEl; };
      aEl.onfocus = function () { lastFocusedTa = aEl; };

      var debounceTimer = null;
      function schedulePreview() {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(refreshPreview, 40);
      }

      qEl.oninput = function () { workingModel.tmpls[activeTmplIdx].qfmt = qEl.value; schedulePreview(); };
      aEl.oninput = function () { workingModel.tmpls[activeTmplIdx].afmt = aEl.value; schedulePreview(); };
      cssEl.oninput = function () { workingModel.css = cssEl.value; schedulePreview(); };

      m.body.querySelectorAll('[data-insert-fld]').forEach(function (btn) {
        btn.onclick = function () {
          var tag = '{{' + btn.getAttribute('data-insert-fld') + '}}';
          var ta = lastFocusedTa || qEl;
          var s = ta.selectionStart || 0;
          var e = ta.selectionEnd || 0;
          ta.value = ta.value.slice(0, s) + tag + ta.value.slice(e);
          ta.focus();
          ta.setSelectionRange(s + tag.length, s + tag.length);
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        };
      });

      m.body.querySelector('#te-tmpl-sel').onchange = function (e) {
        activeTmplIdx = Number(e.target.value) || 0;
        renderLayout();
      };
      var clozeSel = m.body.querySelector('#te-cloze-ord');
      if (clozeSel) {
        clozeSel.onchange = function (e) {
          previewClozeOrd = Number(e.target.value) || 0;
          refreshPreview();
        };
      }
      m.body.querySelector('#te-note-src').onchange = function (e) {
        previewSource = e.target.value;
        refreshPreview();
      };
      m.body.querySelector('#te-type-ans').oninput = function (e) {
        previewUserAnswer = e.target.value;
        schedulePreview();
      };

      var addTmplBtn = m.body.querySelector('#te-add-tmpl');
      if (addTmplBtn) {
        addTmplBtn.onclick = function () {
          var nextOrd = workingModel.tmpls.length;
          var f0 = workingModel.flds[0] ? workingModel.flds[0].name : 'Front';
          var f1 = workingModel.flds[1] ? workingModel.flds[1].name : f0;
          workingModel.tmpls.push({
            name: 'Card ' + (nextOrd + 1),
            ord: nextOrd,
            qfmt: '{{' + f1 + '}}',
            afmt: '{{FrontSide}}<hr id=answer>{{' + f0 + '}}'
          });
          activeTmplIdx = nextOrd;
          renderLayout();
        };
      }
      var delTmplBtn = m.body.querySelector('#te-del-tmpl');
      if (delTmplBtn) {
        delTmplBtn.onclick = function () {
          if (workingModel.tmpls.length <= 1) {
            toast('至少必須保留 1 個卡片模板', true);
            return;
          }
          workingModel.tmpls.splice(activeTmplIdx, 1);
          workingModel.tmpls.forEach(function (t, i) { t.ord = i; });
          activeTmplIdx = Math.max(0, activeTmplIdx - 1);
          renderLayout();
        };
      }

      m.body.querySelector('#te-cancel').onclick = function () { m.overlay.remove(); };
      m.body.querySelector('#te-save').onclick = async function () {
        var saveBtn = m.body.querySelector('#te-save');
        saveBtn.disabled = true;
        saveBtn.textContent = '儲存中...';
        try {
          var nextModel = Object.assign({}, cloneDeep(workingModel), { mod: Math.floor(Date.now() / 1000) });
          await executeAtomicModelMutation(db, {
            label: '修改卡片模板（' + nextModel.name + '）',
            snapshotReason: '修改卡片模板前快照',
            putModels: [nextModel],
            undoOps: [{ table: 'models', key: nextModel.id, before: cloneDeep(rawModel), after: cloneDeep(nextModel) }]
          });
          m.overlay.remove();
          toast('✅ 已儲存「' + nextModel.name + '」模板變更（可 Ctrl+Z 復原）');
          if (typeof onSavedCb === 'function') onSavedCb();
        } catch (err) {
          saveBtn.disabled = false;
          saveBtn.textContent = '儲存模板變更';
          toast('❌ 儲存失敗：' + (err && err.message ? err.message : err), true);
        }
      };

      refreshPreview();
    }

    renderLayout();
  }

  // =========================================================================
  // Main Note Types Manager Dialog (replaces basic tools-dialogs stub)
  // =========================================================================
  async function openNoteTypesManagerDialog(openFullEditorCb) {
    var db = window.__ANKI_DB__;
    if (!db) {
      if (typeof openFullEditorCb === 'function') openFullEditorCb();
      return;
    }

    var m = createModal('anki-notetypes-dlg', '管理筆記類型 (Note Types)', 620);
    var c = m.c;
    var selectedMid = null;

    async function render() {
      var models = await db.models.toArray();
      var notes = await db.notes.toArray();
      var countByMid = new Map();
      notes.forEach(function (n) { countByMid.set(n.mid, (countByMid.get(n.mid) || 0) + 1); });
      models.sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant'); });

      var sel = models.find(function (x) { return x.id === selectedMid; }) || models[0] || null;
      if (sel) selectedMid = sel.id;
      var hasOptionalRev = models.some(function (x) { return x.name === BASIC_OPTIONAL_REVERSED_NAME; });

      var listHtml = models.map(function (item) {
        var norm = normalizeModelConfig(item);
        var isSel = sel && sel.id === item.id;
        var cnt = countByMid.get(item.id) || 0;
        var sortFld = norm.flds[norm.sortf] ? norm.flds[norm.sortf].name : 'Front';
        return (
          '<div data-nt-id="' + item.id + '" style="padding:8px 10px;border-bottom:1px solid ' + c.border + ';cursor:pointer;background:' + (isSel ? c.bgSel : 'transparent') + ';">' +
            '<div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(item.name) + ' <span style="font-weight:400;color:' + c.muted + ';">[' + cnt + ' 則筆記]</span></div>' +
            '<div style="font-size:11px;color:' + c.muted + ';margin-top:2px;">' + norm.flds.length + ' 欄位 · ' + norm.tmpls.length + ' 模板 · 排序欄位：' + esc(sortFld) + '</div>' +
          '</div>'
        );
      }).join('');

      m.body.innerHTML =
        '<div style="display:grid;grid-template-columns:1fr 164px;gap:12px;min-height:300px;">' +
          '<div style="background:' + c.bgCard + ';border:1px solid ' + c.border + ';border-radius:8px;overflow:auto;max-height:400px;">' +
            (listHtml || '<div style="padding:16px;color:' + c.muted + ';font-size:12px;">尚無筆記類型</div>') +
          '</div>' +
          '<div style="display:flex;flex-direction:column;gap:7px;">' +
            '<button type="button" id="nt-add" style="' + btnCss(c, 'primary') + '">新增類型</button>' +
            (!hasOptionalRev ? '<button type="button" id="nt-add-optrev" style="' + btnCss(c) + '">+ 內建可選反向卡</button>' : '') +
            '<button type="button" id="nt-fields" style="' + btnCss(c) + '">欄位管理...</button>' +
            '<button type="button" id="nt-cards" style="' + btnCss(c) + '">卡片模板預覽...</button>' +
            '<button type="button" id="nt-rename" style="' + btnCss(c) + '">重新命名</button>' +
            '<button type="button" id="nt-del" style="' + btnCss(c, 'danger') + '">刪除類型</button>' +
            '<button type="button" id="nt-close" style="' + btnCss(c) + '">關閉</button>' +
          '</div>' +
        '</div>';

      m.body.querySelectorAll('[data-nt-id]').forEach(function (el) {
        el.onclick = function () {
          selectedMid = Number(el.getAttribute('data-nt-id'));
          render();
        };
      });

      m.body.querySelector('#nt-fields').onclick = function () {
        if (!sel) return;
        openFieldsManagerDialog(sel.id, render);
      };
      m.body.querySelector('#nt-cards').onclick = function () {
        if (!sel) return;
        openTemplateEditorDialog(sel.id, render);
      };

      var addOptBtn = m.body.querySelector('#nt-add-optrev');
      if (addOptBtn) {
        addOptBtn.onclick = async function () {
          var newModel = createBasicOptionalReversedModel(Date.now());
          await executeAtomicModelMutation(db, {
            label: '新增內建筆記類型（' + newModel.name + '）',
            snapshotReason: '新增筆記類型前快照',
            putModels: [newModel],
            undoOps: [{ table: 'models', key: newModel.id, before: null, after: cloneDeep(newModel) }]
          });
          selectedMid = newModel.id;
          toast('✅ 已加入內建筆記類型「' + newModel.name + '」');
          await render();
        };
      }

      m.body.querySelector('#nt-add').onclick = async function () {
        var name = await openInlinePromptDialog({
          title: '新增筆記類型',
          message: sel ? ('將以「' + sel.name + '」為基礎複製建立新筆記類型：') : '請輸入新筆記類型名稱：',
          defaultValue: sel ? (sel.name + ' 副本') : '自訂筆記類型',
          okLabel: '建立'
        });
        if (!name || !name.trim()) return;
        var base = sel ? normalizeModelConfig(sel) : createBasicOptionalReversedModel(Date.now());
        var newModel = Object.assign({}, cloneDeep(base), {
          id: Date.now(),
          name: name.trim(),
          mod: Math.floor(Date.now() / 1000)
        });
        await executeAtomicModelMutation(db, {
          label: '新增筆記類型（' + newModel.name + '）',
          snapshotReason: '新增筆記類型前快照',
          putModels: [newModel],
          undoOps: [{ table: 'models', key: newModel.id, before: null, after: cloneDeep(newModel) }]
        });
        selectedMid = newModel.id;
        toast('✅ 已建立筆記類型「' + newModel.name + '」（可 Ctrl+Z 復原）');
        await render();
      };

      m.body.querySelector('#nt-rename').onclick = async function () {
        if (!sel) return;
        var nextName = await openInlinePromptDialog({
          title: '重新命名筆記類型',
          message: '請輸入新的名稱：',
          defaultValue: sel.name,
          okLabel: '儲存'
        });
        if (!nextName || !nextName.trim() || nextName.trim() === sel.name) return;
        var nextModel = Object.assign({}, cloneDeep(sel), {
          name: nextName.trim(),
          mod: Math.floor(Date.now() / 1000)
        });
        await executeAtomicModelMutation(db, {
          label: '重新命名筆記類型（' + nextModel.name + '）',
          snapshotReason: '重新命名筆記類型前快照',
          putModels: [nextModel],
          undoOps: [{ table: 'models', key: nextModel.id, before: cloneDeep(sel), after: cloneDeep(nextModel) }]
        });
        toast('✅ 已重新命名為「' + nextModel.name + '」（可 Ctrl+Z 復原）');
        await render();
      };

      m.body.querySelector('#nt-del').onclick = async function () {
        if (!sel) return;
        var cnt = countByMid.get(sel.id) || 0;
        if (cnt > 0) {
          toast('無法刪除「' + sel.name + '」：目前仍有 ' + cnt + ' 則筆記使用中。', true);
          return;
        }
        var ok = await openInlinePromptDialog({
          title: '刪除筆記類型',
          message: '確定要刪除筆記類型「' + sel.name + '」嗎？刪除前將自動建立快照，並可透過 Ctrl+Z 復原。',
          input: false,
          danger: true,
          okLabel: '確認刪除'
        });
        if (!ok) return;
        await executeAtomicModelMutation(db, {
          label: '刪除筆記類型（' + sel.name + '）',
          snapshotReason: '刪除筆記類型前快照',
          deleteModelIds: [sel.id],
          undoOps: [{ table: 'models', key: sel.id, before: cloneDeep(sel), after: null }]
        });
        selectedMid = null;
        toast('✅ 已刪除筆記類型「' + sel.name + '」（可 Ctrl+Z 復原）');
        await render();
      };

      m.body.querySelector('#nt-close').onclick = function () { m.overlay.remove(); };
    }

    await render();
  }

  // =========================================================================
  // C3 Built-in Seeder & Add/Edit Note C1 Field Preferences + Conditional Sync
  // =========================================================================
  async function ensureBuiltInOptionalReversedModel(db) {
    var targetDb = db || window.__ANKI_DB__;
    if (!targetDb || !targetDb.models) return null;
    var models = await targetDb.models.toArray();
    var existing = models.find(function (m) { return m && m.name === BASIC_OPTIONAL_REVERSED_NAME; });
    if (existing) return existing;
    var created = createBasicOptionalReversedModel(Date.now() + 3201);
    var prevSuspended = window.__ANKI_UNDO_SUSPENDED__;
    window.__ANKI_UNDO_SUSPENDED__ = true;
    try {
      await targetDb.models.put(created);
    } finally {
      window.__ANKI_UNDO_SUSPENDED__ = prevSuspended;
    }
    return created;
  }

  function applyFieldPreferencesToEditorDom() {
    var firstTa = document.querySelector('textarea.add-card-field-0');
    if (!firstTa || !window.__ANKI_DB__) return;
    var modalRoot = firstTa.closest('[role="dialog"], .fixed, form') || document.body;

    // Resolve currently selected note type from modal <select>
    var selects = modalRoot.querySelectorAll('select');
    var selectedModelName = '';
    for (var s = 0; s < selects.length; s++) {
      var opt = selects[s].options[selects[s].selectedIndex];
      if (opt && /基本|Basic|克漏字|Cloze|筆記/i.test(opt.textContent || '')) {
        selectedModelName = (opt.textContent || '').trim();
        break;
      }
    }

    window.__ANKI_DB__.models.toArray().then(function (models) {
      var model = models.find(function (x) { return x.name === selectedModelName; }) || null;
      if (!model) return;
      var norm = normalizeModelConfig(model);
      norm.flds.forEach(function (f, ord) {
        var ta = modalRoot.querySelector('textarea.add-card-field-' + ord);
        if (!ta) return;
        var sig = [model.id, ord, f.font, f.size, f.plainText, f.collapsed, f.description, f.rtl].join('|');
        if (ta.dataset.ankiFldPrefSig === sig) return;
        ta.dataset.ankiFldPrefSig = sig;

        if (f.font && f.font !== DEFAULT_FIELD_FONT) {
          ta.style.fontFamily = f.font + ', -apple-system, sans-serif';
        }
        if (f.size && f.size !== DEFAULT_FIELD_SIZE) {
          ta.style.fontSize = Math.max(16, f.size) + 'px';
        }
        if (f.rtl) ta.setAttribute('dir', 'rtl');
        else ta.removeAttribute('dir');
        if (f.description) ta.setAttribute('placeholder', f.description);
        if (f.plainText) {
          ta.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, monospace';
          ta.setAttribute('data-anki-plain-html', '1');
        }
        if (f.collapsed && !ta.value) {
          ta.rows = 1;
          ta.style.minHeight = '36px';
          ta.onfocus = function () { ta.rows = 3; ta.style.minHeight = ''; };
        }
      });
    }).catch(function () {});
  }

  function attachUiConditionalCardSyncHook(db) {
    if (!db || !db.notes || db._ankiV32CondHookAttached) return;
    db._ankiV32CondHookAttached = true;

    function scheduleSync(nid) {
      if (window.__ANKI_UNDO_SUSPENDED__ || window.__ANKI_GDRIVE_APPLYING__) return;
      // Only trigger automatic conditional card sync when the user saves from the Add/Edit Note UI
      if (!document.querySelector('textarea.add-card-field-0')) return;
      setTimeout(function () {
        syncNoteConditionalCards(db, nid, { skipSnapshot: true }).catch(function () {});
      }, 60);
    }

    try {
      db.notes.hook('creating', function (primKey, obj) {
        if (window.__ANKI_UNDO_SUSPENDED__ || window.__ANKI_GDRIVE_APPLYING__) return;
        var key = primKey != null ? primKey : (obj && obj.id);
        this.onsuccess = function (finalKey) {
          scheduleSync(finalKey != null ? finalKey : key);
        };
      });
      db.notes.hook('updating', function (_mods, primKey) {
        scheduleSync(primKey);
      });
    } catch (e) {}
  }

  function initBrowserRuntime() {
    var tries = 0;
    var seededOnce = false;
    var timer = setInterval(function () {
      var db = window.__ANKI_DB__;
      if (db && db.models) {
        clearInterval(timer);
        attachUiConditionalCardSyncHook(db);
        if (!seededOnce) {
          seededOnce = true;
          db.models.count().then(function (cnt) {
            if (cnt > 0) return ensureBuiltInOptionalReversedModel(db);
          }).catch(function () {});
        }
      } else if (++tries > 60) {
        clearInterval(timer);
      }
    }, 150);

    // Lightweight debounced DOM observer for applying C1 field prefs in Add/Edit Note modal
    var prefTimer = null;
    if (typeof MutationObserver === 'function' && document.body) {
      var mo = new MutationObserver(function () {
        if (!document.querySelector('textarea.add-card-field-0')) return;
        clearTimeout(prefTimer);
        prefTimer = setTimeout(applyFieldPreferencesToEditorDom, 120);
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initBrowserRuntime);
  } else {
    initBrowserRuntime();
  }

  // Override Note Types dialog entry point with upgraded Order C manager
  window.__ANKI_OPEN_NOTETYPES__ = openNoteTypesManagerDialog;
  window.__ANKI_NOTETYPES_V32__ = Object.assign({}, API, {
    openNoteTypesManagerDialog: openNoteTypesManagerDialog,
    openFieldsManagerDialog: openFieldsManagerDialog,
    openTemplateEditorDialog: openTemplateEditorDialog,
    ensureBuiltInOptionalReversedModel: ensureBuiltInOptionalReversedModel
  });
})();
