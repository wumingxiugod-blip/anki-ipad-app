(function () {
  'use strict';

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

  // Build standard .io-inner percentage HTML compatible with the reviewer's IO alignment engine
  function buildIoCardHtml(imageName, boxes, activeIdx, hideAll, isAnswer) {
    var overlays = boxes.map(function (b, idx) {
      var isTarget = idx === activeIdx;
      var radius = b.shape === 'ellipse' ? '50%' : '3px';
      if (isAnswer && isTarget) {
        // Reveal target box on answer side with green dashed highlight
        return '<div class="io-box io-revealed" style="position:absolute;left:' + b.x.toFixed(2) + '%;top:' + b.y.toFixed(2) + '%;width:' + b.w.toFixed(2) + '%;height:' + b.h.toFixed(2) + '%;border:2px dashed #10b981;background:rgba(16,185,129,0.12);box-sizing:border-box;border-radius:' + radius + ';"></div>';
      }
      if (!hideAll && !isTarget) {
        return '';
      }
      var bg = isTarget ? '#ef4444' : '#f59e0b';
      return '<div class="io-box" data-io-idx="' + idx + '" style="position:absolute;left:' + b.x.toFixed(2) + '%;top:' + b.y.toFixed(2) + '%;width:' + b.w.toFixed(2) + '%;height:' + b.h.toFixed(2) + '%;background:' + bg + ';border:1.5px solid rgba(0,0,0,0.45);box-sizing:border-box;border-radius:' + radius + ';display:flex;align-items:center;justify-content:center;color:#fff;font-size:12px;font-weight:700;">' + (idx + 1) + '</div>';
    }).join('');

    return '<div class="io-wrapper" style="display:flex;justify-content:center;"><div class="io-inner" style="position:relative;display:inline-block;max-width:100%;line-height:0;">' +
      '<img src="' + esc(imageName) + '" style="display:block;max-width:100%;height:auto;max-height:58vh;border-radius:6px;" />' +
      overlays +
    '</div></div>';
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { buildIoCardHtml: buildIoCardHtml };
    return;
  }

  async function openImageOcclusionStudio() {
    var old = document.getElementById('anki-io-studio-dlg');
    if (old) old.remove();
    var c = theme();
    var db = window.__ANKI_DB__;
    var decks = db ? await db.decks.toArray() : [];

    var ov = document.createElement('div');
    ov.id = 'anki-io-studio-dlg';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10032;background:rgba(0,0,0,0.65);display:flex;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif;';
    ov.onclick = function (e) { if (e.target === ov) ov.remove(); };

    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:860px;max-height:92vh;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 20px 56px rgba(0,0,0,0.5);display:flex;flex-direction:column;overflow:hidden;';

    var deckOptsHtml = decks.length
      ? decks.map(function (d) { return '<option value="' + d.id + '">' + esc(d.name) + '</option>'; }).join('')
      : '<option value="new">圖片遮擋牌組</option>';

    win.innerHTML =
      '<div style="padding:10px 14px;background:' + c.bgTitle + ';border-bottom:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;flex-shrink:0;">' +
        '<span style="font-size:13px;font-weight:600;">🖼️ 圖片遮擋編輯器 (Image Occlusion Studio)</span>' +
        '<button type="button" id="io-x" style="border:none;background:transparent;color:' + c.muted + ';font-size:15px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div style="padding:12px 16px;overflow-y:auto;flex:1;min-height:0;display:flex;flex-direction:column;gap:10px;font-size:13px;">' +
        '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:10px 12px;">' +
          '<label style="padding:5px 12px;font-size:12px;font-weight:600;border-radius:5px;background:' + c.accent + ';color:#fff;cursor:pointer;">選擇圖片...<input type="file" id="io-file" accept="image/*" style="display:none;" /></label>' +
          '<select id="io-deck" style="padding:5px 8px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';">' + deckOptsHtml + '</select>' +
          '<select id="io-mode" style="padding:5px 8px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';">' +
            '<option value="hide_all">隱藏全部，猜測一個 (Hide All, Guess One)</option>' +
            '<option value="hide_one">僅隱藏一個 (Hide One, Guess One)</option>' +
          '</select>' +
          '<select id="io-shape" aria-label="遮擋形狀" style="padding:5px 8px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';">' +
            '<option value="rect">矩形遮罩</option>' +
            '<option value="ellipse">橢圓遮罩</option>' +
          '</select>' +
          '<input type="text" id="io-header" placeholder="題目標題（可選，例如：心臟解剖圖）" style="flex:1;min-width:160px;padding:5px 8px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';" />' +
          '<button type="button" id="io-undo" style="padding:5px 10px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">復原框</button>' +
          '<button type="button" id="io-clear" style="padding:5px 10px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">清除全部</button>' +
        '</div>' +
        '<div id="io-stage" style="position:relative;min-height:320px;background:' + c.bgInput + ';border:1px dashed ' + c.border + ';border-radius:6px;display:flex;align-items:center;justify-content:center;padding:12px;overflow:auto;user-select:none;">' +
          '<div id="io-placeholder" style="text-align:center;color:' + c.muted + ';font-size:13px;line-height:1.7;">請點擊「選擇圖片」或直接 <strong>Ctrl+V / Cmd+V 貼上截圖</strong><br/>載入圖片後，用滑鼠、手指或 Apple Pencil 拖曳拉出遮擋方塊（每個方塊會自動生成一張卡片）</div>' +
          '<div id="io-canvas-wrap" style="position:relative;display:none;line-height:0;touch-action:none;cursor:crosshair;">' +
            '<img id="io-img" style="display:block;max-width:100%;max-height:52vh;pointer-events:none;border-radius:4px;" />' +
            '<div id="io-overlay" style="position:absolute;inset:0;"></div>' +
          '</div>' +
        '</div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;color:' + c.muted + ';">' +
          '<span id="io-count">已建立 0 個遮擋方塊（點擊方塊可移除）</span>' +
          '<input type="text" id="io-extra" placeholder="背面補充說明（可選）" style="width:260px;padding:4px 8px;font-size:12px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';" />' +
        '</div>' +
      '</div>' +
      '<div style="padding:10px 16px;background:' + c.bgTitle + ';border-top:1px solid ' + c.border + ';display:flex;justify-content:space-between;align-items:center;gap:8px;flex-shrink:0;">' +
        '<span id="io-status" style="font-size:12px;color:' + c.muted + ';">準備就緒</span>' +
        '<div style="display:flex;gap:8px;">' +
          '<button type="button" id="io-cancel" style="padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
          '<button type="button" id="io-create" style="padding:6px 18px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">建立圖片遮擋卡片</button>' +
        '</div>' +
      '</div>';

    ov.appendChild(win);
    document.body.appendChild(ov);

    var imageBlob = null;
    var imageUrl = null;
    var boxes = []; // { x, y, w, h } in percentages 0..100
    var dragStart = null;
    var draftEl = null;

    var wrapEl = win.querySelector('#io-canvas-wrap');
    var imgEl = win.querySelector('#io-img');
    var overlayEl = win.querySelector('#io-overlay');
    var placeholderEl = win.querySelector('#io-placeholder');
    var countEl = win.querySelector('#io-count');
    var statusEl = win.querySelector('#io-status');

    function cleanup() {
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      window.removeEventListener('paste', onPaste);
      ov.remove();
    }

    function loadBlob(blob) {
      if (!blob || !blob.type.startsWith('image/')) return;
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      imageBlob = blob;
      imageUrl = URL.createObjectURL(blob);
      imgEl.src = imageUrl;
      placeholderEl.style.display = 'none';
      wrapEl.style.display = 'inline-block';
      boxes = [];
      renderBoxes();
      statusEl.textContent = '請在圖片上拖曳以繪製遮擋方塊';
    }

    function renderBoxes() {
      overlayEl.innerHTML = '';
      boxes.forEach(function (b, idx) {
        var d = document.createElement('div');
        var rad = b.shape === 'ellipse' ? '50%' : '3px';
        d.style.cssText = 'position:absolute;left:' + b.x.toFixed(2) + '%;top:' + b.y.toFixed(2) + '%;width:' + b.w.toFixed(2) + '%;height:' + b.h.toFixed(2) + '%;background:rgba(245,158,11,0.82);border:2px solid #dc2626;box-sizing:border-box;border-radius:' + rad + ';display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:12px;cursor:pointer;';
        d.textContent = String(idx + 1);
        d.title = '點擊移除遮罩 #' + (idx + 1);
        d.onpointerdown = function (ev) {
          ev.stopPropagation();
          boxes.splice(idx, 1);
          renderBoxes();
        };
        overlayEl.appendChild(d);
      });
      countEl.textContent = '已建立 ' + boxes.length + ' 個遮擋區塊（將生成 ' + boxes.length + ' 張記憶卡；點擊區塊可移除）';
    }

    function relPoint(ev) {
      var r = wrapEl.getBoundingClientRect();
      var x = Math.max(0, Math.min(100, ((ev.clientX - r.left) / r.width) * 100));
      var y = Math.max(0, Math.min(100, ((ev.clientY - r.top) / r.height) * 100));
      return { x: x, y: y };
    }

    wrapEl.onpointerdown = function (ev) {
      if (!imageBlob) return;
      wrapEl.setPointerCapture(ev.pointerId);
      dragStart = relPoint(ev);
      var curShape = win.querySelector('#io-shape') ? win.querySelector('#io-shape').value : 'rect';
      draftEl = document.createElement('div');
      draftEl.style.cssText = 'position:absolute;background:rgba(239,68,68,0.45);border:2px dashed #ef4444;box-sizing:border-box;pointer-events:none;border-radius:' + (curShape === 'ellipse' ? '50%' : '3px') + ';';
      overlayEl.appendChild(draftEl);
    };
    wrapEl.onpointermove = function (ev) {
      if (!dragStart || !draftEl) return;
      var cur = relPoint(ev);
      var x = Math.min(dragStart.x, cur.x);
      var y = Math.min(dragStart.y, cur.y);
      var w = Math.abs(cur.x - dragStart.x);
      var h = Math.abs(cur.y - dragStart.y);
      draftEl.style.left = x + '%';
      draftEl.style.top = y + '%';
      draftEl.style.width = w + '%';
      draftEl.style.height = h + '%';
    };
    wrapEl.onpointerup = function (ev) {
      if (!dragStart) return;
      var cur = relPoint(ev);
      var x = Math.min(dragStart.x, cur.x);
      var y = Math.min(dragStart.y, cur.y);
      var w = Math.abs(cur.x - dragStart.x);
      var h = Math.abs(cur.y - dragStart.y);
      var curShape = win.querySelector('#io-shape') ? win.querySelector('#io-shape').value : 'rect';
      if (draftEl) { draftEl.remove(); draftEl = null; }
      dragStart = null;
      if (w >= 2 && h >= 2) {
        boxes.push({ x: x, y: y, w: w, h: h, shape: curShape });
        renderBoxes();
      }
    };

    function onPaste(ev) {
      var items = ev.clipboardData && ev.clipboardData.items;
      if (!items) return;
      for (var i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          loadBlob(items[i].getAsFile());
          break;
        }
      }
    }
    window.addEventListener('paste', onPaste);

    win.querySelector('#io-file').onchange = function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) loadBlob(f);
    };
    win.querySelector('#io-undo').onclick = function () { boxes.pop(); renderBoxes(); };
    win.querySelector('#io-clear').onclick = function () { boxes = []; renderBoxes(); };
    win.querySelector('#io-x').onclick = cleanup;
    win.querySelector('#io-cancel').onclick = cleanup;

    win.querySelector('#io-create').onclick = async function () {
      if (!db) { statusEl.textContent = '❌ 資料庫尚未初始化'; return; }
      if (!imageBlob) { statusEl.textContent = '⚠️ 請先選擇或貼上一張圖片'; return; }
      if (boxes.length === 0) { statusEl.textContent = '⚠️ 請至少在圖片上拉出一個遮擋方塊'; return; }

      var ext = (imageBlob.type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
      var now = Date.now();
      var nowSec = Math.floor(now / 1000);
      var imgName = 'io_' + now + '.' + ext;
      var hideAll = win.querySelector('#io-mode').value === 'hide_all';
      var header = (win.querySelector('#io-header').value || '').trim();
      var extra = (win.querySelector('#io-extra').value || '').trim();
      var deckVal = win.querySelector('#io-deck').value;
      var targetDid = deckVal === 'new' ? now : Number(deckVal);

      var models = await db.models.toArray();
      var basicModel = models.find(function (m) { return /基本|basic/i.test(m.name || '') && !/克漏|cloze/i.test(m.name || ''); }) || models[0];
      var targetMid = basicModel ? basicModel.id : (now + 5);

      var notesToPut = [];
      var cardsToPut = [];
      boxes.forEach(function (_b, idx) {
        var nid = now + 100 + idx * 10;
        var hdrHtml = header ? '<div style="font-weight:600;margin-bottom:8px;">' + esc(header) + ' (#' + (idx + 1) + ')</div>' : '';
        var extHtml = extra ? '<div style="margin-top:10px;font-size:14px;opacity:0.85;">' + esc(extra) + '</div>' : '';
        var front = hdrHtml + buildIoCardHtml(imgName, boxes, idx, hideAll, false);
        var back = hdrHtml + buildIoCardHtml(imgName, boxes, idx, hideAll, true) + extHtml;
        notesToPut.push({
          id: nid,
          mid: targetMid,
          flds: [front, back],
          tags: ['image-occlusion'],
          mod: nowSec,
          guid: 'io_' + nid
        });
        cardsToPut.push({
          id: nid + 1,
          nid: nid,
          did: targetDid,
          ord: 0,
          type: 0,
          queue: 0,
          due: nid + 1,
          ivl: 0,
          factor: 2500,
          reps: 0,
          lapses: 0,
          left: 0,
          mod: nowSec,
          flags: 0
        });
      });

      await db.transaction('rw', [db.decks, db.models, db.media, db.notes, db.cards], async function () {
        if (deckVal === 'new') {
          await db.decks.put({ id: targetDid, name: '圖片遮擋牌組', description: '由圖片遮擋編輯器建立', createdAt: nowSec });
        }
        if (!basicModel) {
          await db.models.put({
            id: targetMid,
            name: '基本問答 (Basic)',
            type: 0,
            flds: [{ name: '正面', ord: 0 }, { name: '背面', ord: 1 }],
            tmpls: [{ name: '卡片 1', ord: 0, qfmt: '{{正面}}', afmt: '{{背面}}' }],
            css: '.card { font-family: -apple-system, sans-serif; text-align: center; }'
          });
        }
        await db.media.put({ name: imgName, blob: imageBlob, mimeType: imageBlob.type || 'image/png' });
        await db.notes.bulkPut(notesToPut);
        await db.cards.bulkPut(cardsToPut);
      });

      cleanup();
      window.location.reload();
    };
  }

  window.__ANKI_OPEN_IO_STUDIO__ = openImageOcclusionStudio;
})();
