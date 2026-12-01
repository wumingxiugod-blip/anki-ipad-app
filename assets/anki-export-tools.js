(function () {
  'use strict';

  // =========================================================================
  // PURE ANKI PLAIN-TEXT NOTES & CARDS EXPORTERS (Official #headers + CSV Cards)
  // (Testable in Node.js)
  // =========================================================================
  function escapeTsvCell(val, sep) {
    var s = String(val == null ? '' : val).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (s.includes(sep) || s.includes('"') || s.includes('\n')) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function exportNotesToPlainText(data, options) {
    var opts = Object.assign({
      deckId: 'all',
      noteIds: null,
      includeHtml: true,
      includeDeck: true,
      includeNotetype: true,
      includeTags: true,
      separator: '\t'
    }, options || {});

    var decks = Array.isArray(data && data.decks) ? data.decks : [];
    var models = Array.isArray(data && data.models) ? data.models : [];
    var notes = Array.isArray(data && data.notes) ? data.notes : [];
    var cards = Array.isArray(data && data.cards) ? data.cards : [];

    var deckById = new Map(decks.map(function (d) { return [d.id, d]; }));
    var modelById = new Map(models.map(function (m) { return [m.id, m]; }));
    var selectedNoteSet = Array.isArray(opts.noteIds) && opts.noteIds.length > 0
      ? new Set(opts.noteIds.map(Number))
      : null;

    var allowedDeckIds = null;
    if (!selectedNoteSet && opts.deckId !== 'all' && opts.deckId != null) {
      var target = deckById.get(Number(opts.deckId));
      allowedDeckIds = new Set();
      if (target) {
        allowedDeckIds.add(target.id);
        decks.forEach(function (d) {
          if (d.name && target.name && d.name.startsWith(target.name + '::')) {
            allowedDeckIds.add(d.id);
          }
        });
      }
    }

    var noteDeckMap = new Map();
    cards.forEach(function (c) {
      var realDid = c.odid != null ? c.odid : c.did;
      if (allowedDeckIds && !allowedDeckIds.has(realDid) && !allowedDeckIds.has(c.did)) return;
      if (!noteDeckMap.has(c.nid)) {
        var dk = deckById.get(realDid) || deckById.get(c.did);
        noteDeckMap.set(c.nid, dk ? dk.name : '預設牌組');
      }
    });

    var filteredNotes = notes.filter(function (n) {
      if (selectedNoteSet) return selectedNoteSet.has(Number(n.id));
      if (!allowedDeckIds) return true;
      return noteDeckMap.has(n.id);
    });

    var maxFields = 2;
    filteredNotes.forEach(function (n) {
      if (Array.isArray(n.flds) && n.flds.length > maxFields) {
        maxFields = n.flds.length;
      }
    });

    var sep = opts.separator === ',' ? ',' : '\t';
    var sepName = sep === '\t' ? 'tab' : 'comma';
    var headers = [
      '#separator:' + sepName,
      '#html:' + (opts.includeHtml ? 'true' : 'false')
    ];

    var colIdx = 1;
    if (opts.includeNotetype) {
      headers.push('#notetype column:' + colIdx);
      colIdx++;
    }
    if (opts.includeDeck) {
      headers.push('#deck column:' + colIdx);
      colIdx++;
    }
    var tagsCol = colIdx + maxFields;
    if (opts.includeTags) {
      headers.push('#tags column:' + tagsCol);
    }

    var rows = filteredNotes.map(function (n) {
      var cells = [];
      if (opts.includeNotetype) {
        var mo = modelById.get(n.mid);
        cells.push(escapeTsvCell(mo ? mo.name : 'Basic', sep));
      }
      if (opts.includeDeck) {
        cells.push(escapeTsvCell(noteDeckMap.get(n.id) || '預設牌組', sep));
      }
      var flds = Array.isArray(n.flds) ? n.flds : [];
      for (var i = 0; i < maxFields; i++) {
        var raw = String(flds[i] || '');
        var val = opts.includeHtml ? raw : raw.replace(/<[^>]+>/g, '');
        cells.push(escapeTsvCell(val, sep));
      }
      if (opts.includeTags) {
        var tags = Array.isArray(n.tags) ? n.tags.join(' ') : '';
        cells.push(escapeTsvCell(tags, sep));
      }
      return cells.join(sep);
    });

    return {
      text: headers.join('\n') + '\n' + rows.join('\n') + (rows.length ? '\n' : ''),
      noteCount: filteredNotes.length,
      maxFields: maxFields
    };
  }

  function exportCardsToCsv(data, options) {
    var opts = Object.assign({ deckId: 'all', cardIds: null, includeHtml: false }, options || {});
    var decks = Array.isArray(data && data.decks) ? data.decks : [];
    var models = Array.isArray(data && data.models) ? data.models : [];
    var notes = Array.isArray(data && data.notes) ? data.notes : [];
    var cards = Array.isArray(data && data.cards) ? data.cards : [];

    var deckById = new Map(decks.map(function (d) { return [d.id, d]; }));
    var modelById = new Map(models.map(function (m) { return [m.id, m]; }));
    var noteById = new Map(notes.map(function (n) { return [n.id, n]; }));
    var selectedCardSet = Array.isArray(opts.cardIds) && opts.cardIds.length > 0
      ? new Set(opts.cardIds.map(Number))
      : null;

    var allowedDeckIds = null;
    if (!selectedCardSet && opts.deckId !== 'all' && opts.deckId != null) {
      var target = deckById.get(Number(opts.deckId));
      allowedDeckIds = new Set();
      if (target) {
        allowedDeckIds.add(target.id);
        decks.forEach(function (d) {
          if (d.name && target.name && d.name.startsWith(target.name + '::')) allowedDeckIds.add(d.id);
        });
      }
    }

    var filtered = cards.filter(function (c) {
      if (selectedCardSet) return selectedCardSet.has(Number(c.id));
      if (!allowedDeckIds) return true;
      var realDid = c.odid != null ? c.odid : c.did;
      return allowedDeckIds.has(realDid) || allowedDeckIds.has(c.did);
    });

    var header = ['card_id', 'note_id', 'deck', 'notetype', 'card_ord', 'front', 'back', 'tags', 'queue', 'ivl_days', 'reps', 'lapses', 'ease_pct', 'flags'].join(',');
    var rows = filtered.map(function (c) {
      var nt = noteById.get(c.nid) || { flds: [], tags: [] };
      var dk = deckById.get(c.odid != null ? c.odid : c.did) || deckById.get(c.did);
      var mo = modelById.get(nt.mid);
      var clean = function (s) {
        var raw = String(s || '');
        return opts.includeHtml ? raw : raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      };
      var flds = Array.isArray(nt.flds) ? nt.flds : [];
      return [
        c.id,
        c.nid,
        escapeTsvCell(dk ? dk.name : '', ','),
        escapeTsvCell(mo ? mo.name : '', ','),
        (Number(c.ord || 0) + 1),
        escapeTsvCell(clean(flds[0]), ','),
        escapeTsvCell(clean(flds[1]), ','),
        escapeTsvCell(Array.isArray(nt.tags) ? nt.tags.join(' ') : '', ','),
        c.queue,
        Number(c.ivl || 0),
        Number(c.reps || 0),
        Number(c.lapses || 0),
        Math.round((Number(c.factor || 2500)) / 10),
        Number(c.flags || 0)
      ].join(',');
    });

    return {
      text: header + '\n' + rows.join('\n') + (rows.length ? '\n' : ''),
      cardCount: filtered.length
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      exportNotesToPlainText: exportNotesToPlainText,
      exportCardsToCsv: exportCardsToCsv
    };
    return;
  }

  // =========================================================================
  // BROWSER MULTI-FORMAT EXPORT & DESKTOP .COLPKG LOSSLESS EXCHANGE MODAL
  // =========================================================================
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

  async function openExportToolsModal(initialOpts) {
    var old = document.getElementById('anki-export-tools-dlg');
    if (old) old.remove();
    var db = window.__ANKI_DB__;
    if (!db) return;

    var opts = initialOpts || {};
    var selectedNoteIds = Array.isArray(opts.noteIds) && opts.noteIds.length ? opts.noteIds : null;
    var selectedCardIds = Array.isArray(opts.cardIds) && opts.cardIds.length ? opts.cardIds : null;

    var decks = (await db.decks.toArray()).filter(function (d) { return !d.isFiltered; });
    decks.sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant'); });
    var c = theme();

    var ov = document.createElement('div');
    ov.id = 'anki-export-tools-dlg';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10036;background:rgba(0,0,0,0.62);display:flex;align-items:center;justify-content:center;padding:14px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif;';
    ov.onclick = function (e) { if (e.target === ov) ov.remove(); };

    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:560px;max-height:88vh;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.45);display:flex;flex-direction:column;overflow:hidden;';

    var inp = 'width:100%;padding:6px 9px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';';

    win.innerHTML =
      '<div style="padding:10px 14px;background:' + c.bgTitle + ';border-bottom:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;">' +
        '<span style="font-size:13px;font-weight:600;">📤 匯出與桌面版 Anki 無損交換 (.colpkg / .apkg / .csv / .txt)</span>' +
        '<button type="button" id="ex-x" style="border:none;background:transparent;color:' + c.muted + ';font-size:15px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div style="padding:14px 16px;overflow-y:auto;flex:1;min-height:0;font-size:13px;display:flex;flex-direction:column;gap:12px;">' +
        (selectedNoteIds ? '<div style="padding:8px 10px;border-radius:6px;background:rgba(47,101,214,0.14);border:1px solid rgba(47,101,214,0.4);font-size:12px;">已鎖定瀏覽器選取範圍：<strong>' + selectedNoteIds.length + ' 則筆記（' + (selectedCardIds ? selectedCardIds.length : selectedNoteIds.length) + ' 張卡片）</strong></div>' : '') +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;display:flex;flex-direction:column;gap:10px;">' +
          '<div>' +
            '<label for="ex-fmt" style="display:block;font-size:12px;color:' + c.muted + ';margin-bottom:4px;">匯出格式</label>' +
            '<select id="ex-fmt" style="' + inp + '">' +
              (selectedNoteIds
                ? '<option value="apkg" selected>Anki 牌組套件 (*.apkg) — 僅匯出已選取的 ' + selectedNoteIds.length + ' 則筆記（含排程、媒體與標籤）</option>' +
                  '<option value="txt">純文字筆記 (*.txt / TSV) — 僅匯出已選取筆記（含官方 #separator:tab / #html 標頭）</option>' +
                  '<option value="csv_cards">卡片明細試算表 (*.csv) — 僅匯出已選取卡片</option>'
                : '<option value="colpkg">Anki 集合封存檔 (*.colpkg) — Anki 2.1+ 相容 SQLite（collection.anki21 / anki2，含 due 日數、dconf 與 revlog）</option>' +
                  '<option value="apkg">Anki 牌組套件 (*.apkg) — 單一／全部牌組（collection.anki21 / anki2）</option>' +
                  '<option value="txt">純文字筆記 (*.txt / TSV) — 含官方 #separator:tab / #html 標頭</option>' +
                  '<option value="csv_cards">卡片明細試算表 (*.csv) — 含每張卡之排程間隔、複習次數與旗標</option>' +
                  '<option value="json">本機完整備份 (*.json) — 含 FSRS-6 S/D 狀態、21 項權重、選項與內嵌媒體</option>') +
            '</select>' +
          '</div>' +
          '<div id="ex-deck-row" style="' + (selectedNoteIds ? 'display:none;' : '') + '">' +
            '<label for="ex-deck" style="display:block;font-size:12px;color:' + c.muted + ';margin-bottom:4px;">包含牌組</label>' +
            '<select id="ex-deck" style="' + inp + '">' +
              '<option value="all">所有牌組</option>' +
              decks.map(function (d) { return '<option value="' + d.id + '">' + esc(d.name) + '</option>'; }).join('') +
            '</select>' +
          '</div>' +
          '<div id="ex-opts-apkg" style="display:flex;flex-direction:column;gap:6px;font-size:12px;">' +
            '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="checkbox" id="ex-sched" checked style="accent-color:' + c.accent + ';" /><span>包含排程資訊、牌組選項 (dconf) 與複習紀錄 (revlog)</span></label>' +
            '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="checkbox" id="ex-media" checked style="accent-color:' + c.accent + ';" /><span>包含圖片與音訊媒體檔</span></label>' +
          '</div>' +
          '<div id="ex-opts-txt" style="display:none;flex-direction:column;gap:6px;font-size:12px;">' +
            '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="checkbox" id="ex-html" checked style="accent-color:' + c.accent + ';" /><span>包含 HTML 與媒體參考 (#html:true)</span></label>' +
            '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="checkbox" id="ex-tags" checked style="accent-color:' + c.accent + ';" /><span>包含標籤欄位</span></label>' +
            '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="checkbox" id="ex-deck-col" checked style="accent-color:' + c.accent + ';" /><span>包含牌組與筆記類型欄位</span></label>' +
          '</div>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;">' +
          '<div style="font-size:12px;font-weight:600;">🔁 桌面版 Anki 雙向交換（.colpkg / .apkg 合併匯入）</div>' +
          '<div style="font-size:11px;color:' + c.muted + ';line-height:1.5;">從桌面版 Anki 匯出 <code>.colpkg</code> 或 <code>.apkg</code>（匯入支援 <code>anki21b</code> zstd 解壓與 <code>anki21/anki2</code>）後直接在此合併：依 <code>guid</code> 去重、轉換 <code>due</code> 日數與 <code>dconf</code>，並自 <code>revlog</code> 重算 FSRS 記憶狀態（匯入前自動建立本機備份）。</div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
            '<label style="padding:6px 12px;font-size:12px;border-radius:5px;border:1px solid ' + c.accent + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;display:inline-flex;align-items:center;">📥 選擇桌面版 .colpkg / .apkg 合併匯入<input type="file" id="ex-desktop-import" accept=".apkg,.colpkg,.zip,application/octet-stream,application/zip,*/*" style="display:none;" /></label>' +
          '</div>' +
        '</div>' +
        '<div id="ex-status" style="padding:9px 12px;border-radius:6px;background:' + c.bgPanel + ';border:1px solid ' + c.border + ';font-size:12px;color:' + c.muted + ';">說明：匯出 <code>.colpkg / .apkg</code> 採 Anki 2.1 相容 SQLite（同時寫入 <code>collection.anki21</code> 與 <code>collection.anki2</code>，非 zstd <code>anki21b</code>），自動歸還篩選牌組原卡並將 due 轉為標準日數；桌面版匯入後可依 <code>revlog</code> 重算 FSRS（完整 FSRS-6 S/D 快照另存於 JSON 與 Google Drive）。</div>' +
      '</div>' +
      '<div style="padding:10px 16px;background:' + c.bgTitle + ';border-top:1px solid ' + c.border + ';display:flex;justify-content:flex-end;gap:8px;">' +
        '<button type="button" id="ex-cancel" style="padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
        '<button type="button" id="ex-go" style="padding:6px 18px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">開始匯出</button>' +
      '</div>';

    ov.appendChild(win);
    document.body.appendChild(ov);

    var fmtSel = win.querySelector('#ex-fmt');
    var deckRow = win.querySelector('#ex-deck-row');
    var apkgOpts = win.querySelector('#ex-opts-apkg');
    var txtOpts = win.querySelector('#ex-opts-txt');
    var statusEl = win.querySelector('#ex-status');

    function syncUi() {
      var fmt = fmtSel.value;
      deckRow.style.display = (selectedNoteIds || fmt === 'colpkg' || fmt === 'json') ? 'none' : 'block';
      apkgOpts.style.display = (fmt === 'apkg' || fmt === 'colpkg') ? 'flex' : 'none';
      txtOpts.style.display = fmt === 'txt' ? 'flex' : 'none';
    }
    fmtSel.onchange = syncUi;
    syncUi();

    win.querySelector('#ex-x').onclick = function () { ov.remove(); };
    win.querySelector('#ex-cancel').onclick = function () { ov.remove(); };

    win.querySelector('#ex-desktop-import').onchange = async function (ev) {
      var f = ev.target.files && ev.target.files[0];
      if (!f) return;
      try {
        if (typeof window.__ANKI_CREATE_AUTO_BACKUP__ === 'function') {
          statusEl.textContent = '匯入前建立本機安全快照...';
          await window.__ANKI_CREATE_AUTO_BACKUP__('桌面 .colpkg/.apkg 合併匯入前快照');
        }
        if (typeof window.__ANKI_IMPORT_APKG__ === 'function') {
          statusEl.style.color = c.text;
          var res = await window.__ANKI_IMPORT_APKG__(f, function (p) {
            statusEl.textContent = (p && p.stage ? p.stage : '匯入中...') + (p && p.percent != null ? ' (' + p.percent + '%)' : '');
          });
          statusEl.style.color = '#10b981';
          statusEl.textContent = '✅ 桌面合併匯入完成！新增/更新卡片並已同步還原 FSRS 狀態，即將重新整理畫面...';
          setTimeout(function () { window.location.reload(); }, 900);
          return res;
        }
        throw new Error('APKG 匯入引擎尚未就緒，請從主選單「檔案 → 匯入」操作。');
      } catch (err) {
        statusEl.style.color = '#ef4444';
        statusEl.textContent = '❌ 合併匯入失敗：' + (err && err.message ? err.message : String(err));
      }
    };

    win.querySelector('#ex-go').onclick = async function () {
      var fmt = fmtSel.value;
      var deckVal = win.querySelector('#ex-deck').value;
      try {
        if (fmt === 'json') {
          if (typeof window.__ANKI_EXPORT_FULL_BACKUP__ === 'function') {
            var snap = await window.__ANKI_EXPORT_FULL_BACKUP__({ includeMedia: true });
            statusEl.style.color = '#10b981';
            statusEl.textContent = '✅ 已匯出 JSON 完整備份（' + snap.decks.length + ' 牌組、' + snap.cards.length + ' 卡片、' + (snap.media ? snap.media.length : 0) + ' 媒體檔）。';
          }
          return;
        }
        if (fmt === 'txt' || fmt === 'csv_cards') {
          statusEl.style.color = c.text;
          var data = {
            decks: await db.decks.toArray(),
            models: await db.models.toArray(),
            notes: await db.notes.toArray(),
            cards: await db.cards.toArray()
          };
          if (fmt === 'csv_cards') {
            var cRes = exportCardsToCsv(data, {
              deckId: deckVal === 'all' ? 'all' : Number(deckVal),
              cardIds: selectedCardIds,
              includeHtml: false
            });
            var cBlob = new Blob(['\uFEFF' + cRes.text], { type: 'text/csv;charset=utf-8' });
            var ca = document.createElement('a');
            ca.href = URL.createObjectURL(cBlob);
            ca.download = 'Anki_Cards_' + new Date().toISOString().slice(0, 10) + '.csv';
            ca.click();
            setTimeout(function () { URL.revokeObjectURL(ca.href); }, 5000);
            statusEl.style.color = '#10b981';
            statusEl.textContent = '✅ 已匯出 ' + cRes.cardCount + ' 張卡片明細 (.csv)。';
            return;
          }
          var res = exportNotesToPlainText(data, {
            deckId: deckVal === 'all' ? 'all' : Number(deckVal),
            noteIds: selectedNoteIds,
            includeHtml: win.querySelector('#ex-html').checked,
            includeTags: win.querySelector('#ex-tags').checked,
            includeDeck: win.querySelector('#ex-deck-col').checked,
            includeNotetype: win.querySelector('#ex-deck-col').checked
          });
          var blob = new Blob([res.text], { type: 'text/plain;charset=utf-8' });
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'Anki_Notes_' + new Date().toISOString().slice(0, 10) + '.txt';
          a.click();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
          statusEl.style.color = '#10b981';
          statusEl.textContent = '✅ 已匯出 ' + res.noteCount + ' 則筆記為標準純文字 TSV（.txt）。';
          return;
        }
        if (typeof window.__ANKI_EXPORT_APKG__ !== 'function') {
          throw new Error('APKG/COLPKG 封裝引擎尚未就緒');
        }
        statusEl.style.color = c.text;
        var out;
        if (selectedNoteIds && fmt === 'apkg') {
          out = await exportSelectedNotesApkg(selectedNoteIds, {
            includeScheduling: win.querySelector('#ex-sched').checked,
            includeMedia: win.querySelector('#ex-media').checked,
            onProgress: function (p) {
              statusEl.textContent = (p && p.stage ? p.stage : '處理中...') + (p && p.percent != null ? ' (' + p.percent + '%)' : '');
            }
          });
        } else {
          out = await window.__ANKI_EXPORT_APKG__({
            deckId: fmt === 'colpkg' ? 'all' : (deckVal === 'all' ? 'all' : Number(deckVal)),
            includeSubdecks: true,
            includeScheduling: fmt === 'colpkg' ? true : win.querySelector('#ex-sched').checked,
            includeMedia: win.querySelector('#ex-media').checked,
            extension: fmt === 'colpkg' ? '.colpkg' : '.apkg',
            onProgress: function (p) {
              statusEl.textContent = (p && p.stage ? p.stage : '處理中...') + (p && p.percent != null ? ' (' + p.percent + '%)' : '');
            }
          });
        }
        statusEl.style.color = '#10b981';
        statusEl.textContent = '✅ 已封裝完成 ' + out.filename + '（' + out.decksCount + ' 牌組、' + out.notesCount + ' 筆記、' + out.cardsCount + ' 卡片、' + out.mediaCount + ' 媒體）。';
      } catch (err) {
        statusEl.style.color = '#ef4444';
        statusEl.textContent = '❌ 匯出失敗：' + (err && err.message ? err.message : String(err));
      }
    };
  }

  async function exportSelectedNotesApkg(selectedNoteIds, opts) {
    var db = window.__ANKI_DB__;
    if (!db || typeof window.__ANKI_EXPORT_APKG__ !== 'function') {
      throw new Error('APKG 封裝引擎尚未就緒');
    }
    var ids = Array.isArray(selectedNoteIds) ? selectedNoteIds.map(Number).filter(isFinite) : [];
    if (ids.length === 0) {
      throw new Error('尚未選取任何筆記');
    }
    var o = opts || {};
    var allCards = await db.cards.toArray();
    var allDecks = await db.decks.toArray();
    var subset = (window.__ANKI_PHASE1__ && typeof window.__ANKI_PHASE1__.buildScopedExportSubset === 'function')
      ? window.__ANKI_PHASE1__.buildScopedExportSubset(allCards, allDecks, ids)
      : (function () {
          var s = new Set(ids);
          var c = allCards.filter(function (x) { return x && s.has(Number(x.nid)); });
          var dSet = new Set(c.map(function (x) { return Number(x.odid != null ? x.odid : x.did); }));
          var d = allDecks.filter(function (x) { return x && !x.isFiltered && dSet.has(Number(x.id)); });
          return { cards: c, decks: d, noteCount: s.size, cardCount: c.length };
        })();

    if (subset.cards.length === 0 || subset.decks.length === 0) {
      throw new Error('選取的筆記沒有對應的可匯出卡片或牌組');
    }

    var dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    var customName = 'Anki_選取筆記_' + subset.noteCount + '則_' + dateTag + '.apkg';

    var origDecksToArray = db.decks.toArray;
    var origCardsToArray = db.cards.toArray;
    var decksIntercepted = false;
    var cardsIntercepted = false;

    db.decks.toArray = function () {
      if (!decksIntercepted) {
        decksIntercepted = true;
        return Promise.resolve(subset.decks.slice());
      }
      return origDecksToArray.apply(db.decks, arguments);
    };
    db.cards.toArray = function () {
      if (!cardsIntercepted) {
        cardsIntercepted = true;
        return Promise.resolve(subset.cards.slice());
      }
      return origCardsToArray.apply(db.cards, arguments);
    };
    window.__ANKI_EXPORT_OVERRIDE_FILENAME__ = customName;

    try {
      var res = await window.__ANKI_EXPORT_APKG__({
        deckId: 'all',
        includeSubdecks: true,
        includeScheduling: o.includeScheduling !== false,
        includeMedia: o.includeMedia !== false,
        extension: '.apkg',
        onProgress: o.onProgress
      });
      return Object.assign({}, res, { filename: customName });
    } finally {
      db.decks.toArray = origDecksToArray;
      db.cards.toArray = origCardsToArray;
      window.__ANKI_EXPORT_OVERRIDE_FILENAME__ = null;
    }
  }

  window.__ANKI_OPEN_EXPORT_TOOLS__ = openExportToolsModal;
  window.__ANKI_EXPORT_SELECTED_NOTES_APKG__ = exportSelectedNotesApkg;
  window.__ANKI_EXPORT_PLAIN_TEXT__ = exportNotesToPlainText;
  window.__ANKI_EXPORT_CARDS_CSV__ = exportCardsToCsv;
})();
