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

  // Build standard .io-inner percentage/SVG HTML supporting rect, ellipse, and polygon masks + optional labels
  function buildIoCardHtml(imageName, boxes, activeIdx, hideAll, isAnswer, imgSrcOverride) {
    var list = Array.isArray(boxes) ? boxes : [];
    var hasPolygon = list.some(function (b) { return b && b.shape === 'polygon' && Array.isArray(b.points) && b.points.length >= 3; });

    var svgParts = [];
    var divParts = [];

    list.forEach(function (b, idx) {
      if (!b) return;
      var isTarget = idx === activeIdx;
      var textLbl = b.label ? esc(b.label) : String(idx + 1);

      if (b.shape === 'polygon' && Array.isArray(b.points) && b.points.length >= 3) {
        if (!hideAll && !isTarget) return;
        var ptsAttr = b.points.map(function (p) { return Number(p.x).toFixed(2) + ',' + Number(p.y).toFixed(2); }).join(' ');
        var cx = b.points.reduce(function (s, p) { return s + Number(p.x); }, 0) / b.points.length;
        var cy = b.points.reduce(function (s, p) { return s + Number(p.y); }, 0) / b.points.length;
        if (isAnswer && isTarget) {
          svgParts.push('<polygon class="io-poly io-revealed" points="' + ptsAttr + '" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="0.9" stroke-dasharray="2,1.5" />');
        } else {
          var fill = isTarget ? '#ef4444' : '#f59e0b';
          svgParts.push(
            '<polygon class="io-poly" data-io-idx="' + idx + '" points="' + ptsAttr + '" fill="' + fill + '" fill-opacity="0.92" stroke="rgba(0,0,0,0.55)" stroke-width="0.7" />' +
            '<text x="' + cx.toFixed(2) + '" y="' + cy.toFixed(2) + '" text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-size="3.6" font-weight="700">' + textLbl + '</text>'
          );
        }
        return;
      }

      var radius = b.shape === 'ellipse' ? '50%' : '3px';
      if (isAnswer && isTarget) {
        divParts.push('<div class="io-box io-revealed" style="position:absolute;left:' + Number(b.x).toFixed(2) + '%;top:' + Number(b.y).toFixed(2) + '%;width:' + Number(b.w).toFixed(2) + '%;height:' + Number(b.h).toFixed(2) + '%;border:2px dashed #10b981;background:rgba(16,185,129,0.12);box-sizing:border-box;border-radius:' + radius + ';"></div>');
        return;
      }
      if (!hideAll && !isTarget) return;
      var bg = isTarget ? '#ef4444' : '#f59e0b';
      divParts.push('<div class="io-box" data-io-idx="' + idx + '" style="position:absolute;left:' + Number(b.x).toFixed(2) + '%;top:' + Number(b.y).toFixed(2) + '%;width:' + Number(b.w).toFixed(2) + '%;height:' + Number(b.h).toFixed(2) + '%;background:' + bg + ';border:1.5px solid rgba(0,0,0,0.45);box-sizing:border-box;border-radius:' + radius + ';display:flex;align-items:center;justify-content:center;color:#fff;font-size:12px;font-weight:700;overflow:hidden;text-align:center;padding:2px;">' + textLbl + '</div>');
    });

    var svgOverlay = (hasPolygon && svgParts.length > 0)
      ? '<svg class="io-svg-layer" viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;">' + svgParts.join('') + '</svg>'
      : '';

    var srcAttr = imgSrcOverride || imageName;
    return '<div class="io-wrapper" style="display:flex;justify-content:center;"><div class="io-inner" style="position:relative;display:inline-block;max-width:100%;line-height:0;">' +
      '<img src="' + esc(srcAttr) + '" data-io-media="' + esc(imageName) + '" style="display:block;max-width:100%;height:auto;max-height:58vh;border-radius:6px;" />' +
      divParts.join('') +
      svgOverlay +
    '</div></div>';
  }

  function buildIoTemplate(ord) {
    var n = ord + 1;
    return {
      name: 'Occlusion ' + n,
      ord: ord,
      qfmt: '<div class="anki-io-native" data-io-ord="' + ord + '" data-io-side="front" data-io-mode="{{Mode}}"><div class="anki-io-hdr">{{Header}}</div><div class="anki-io-img-src" style="display:none;">{{Image}}</div><div class="anki-io-json" style="display:none;">{{Occlusion}}</div></div>',
      afmt: '<div class="anki-io-native" data-io-ord="' + ord + '" data-io-side="back" data-io-mode="{{Mode}}"><div class="anki-io-hdr">{{Header}}</div><div class="anki-io-img-src" style="display:none;">{{Image}}</div><div class="anki-io-json" style="display:none;">{{Occlusion}}</div><div class="anki-io-extra">{{Back Extra}}</div></div>'
    };
  }

  // Pure builder: 1 single Note + N Cards (Anki 25.x Native Image Occlusion architecture)
  function buildNativeIoNoteAndCards(params) {
    var p = params || {};
    var now = Number(p.nowMs) || Date.now();
    var nowSec = Math.floor(now / 1000);
    var boxes = Array.isArray(p.boxes) ? p.boxes : [];
    var imgName = String(p.imageName || ('io_' + now + '.png'));
    var hideAll = p.hideAll !== false;
    var header = String(p.header || '').trim();
    var extra = String(p.extra || '').trim();
    var targetDid = Number(p.deckId) || now;
    var existingModel = p.existingModel || null;

    var neededTmpls = Math.max(1, boxes.length);
    var model;
    if (existingModel) {
      var curTmpls = Array.isArray(existingModel.tmpls) ? existingModel.tmpls.slice() : [];
      while (curTmpls.length < neededTmpls) {
        curTmpls.push(buildIoTemplate(curTmpls.length));
      }
      model = Object.assign({}, existingModel, { tmpls: curTmpls });
    } else {
      var tmpls = [];
      for (var t = 0; t < neededTmpls; t++) tmpls.push(buildIoTemplate(t));
      model = {
        id: Number(p.modelId) || (now + 5),
        name: 'Image Occlusion (Native)',
        type: 0,
        flds: [
          { name: 'Header', ord: 0 },
          { name: 'Image', ord: 1 },
          { name: 'Occlusion', ord: 2 },
          { name: 'Back Extra', ord: 3 },
          { name: 'Mode', ord: 4 }
        ],
        tmpls: tmpls,
        css: '.card { font-family: -apple-system, BlinkMacSystemFont, sans-serif; text-align: center; } .anki-io-hdr { font-weight: 600; margin-bottom: 8px; } .anki-io-extra { margin-top: 10px; font-size: 14px; opacity: 0.88; }'
      };
    }

    var nid = now + 100;
    var payloadJson = JSON.stringify({
      version: 2,
      image: imgName,
      hideAll: hideAll,
      boxes: boxes
    });

    var note = {
      id: nid,
      mid: model.id,
      flds: [
        header,
        '<img src="' + imgName + '" />',
        payloadJson,
        extra,
        hideAll ? 'hide_all' : 'hide_one'
      ],
      tags: ['image-occlusion'],
      mod: nowSec,
      guid: 'ion_' + nid
    };

    var cards = boxes.map(function (_b, idx) {
      return {
        id: nid + 1 + idx,
        nid: nid,
        did: targetDid,
        ord: idx,
        type: 0,
        queue: 0,
        due: nid + 1 + idx,
        ivl: 0,
        factor: 2500,
        reps: 0,
        lapses: 0,
        left: 0,
        mod: nowSec,
        flags: 0
      };
    });

    return { model: model, note: note, cards: cards };
  }

  function renderNativeIoPayload(jsonStr, ord, isAnswer, headerHtml, extraHtml, modeStr, imgSrcOverride) {
    var parsed;
    try { parsed = JSON.parse(String(jsonStr || '{}')); } catch (e) { parsed = null; }
    if (!parsed || !Array.isArray(parsed.boxes)) return '';
    var hideAll = modeStr ? (modeStr !== 'hide_one') : (parsed.hideAll !== false);
    var hdr = headerHtml ? '<div class="anki-io-hdr" style="font-weight:600;margin-bottom:8px;">' + headerHtml + ' (#' + (Number(ord) + 1) + ')</div>' : '';
    var ext = (isAnswer && extraHtml) ? '<div class="anki-io-extra" style="margin-top:10px;font-size:14px;opacity:0.88;">' + extraHtml + '</div>' : '';
    return hdr + buildIoCardHtml(parsed.image || '', parsed.boxes, Number(ord) || 0, hideAll, Boolean(isAnswer), imgSrcOverride) + ext;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      buildIoCardHtml: buildIoCardHtml,
      buildNativeIoNoteAndCards: buildNativeIoNoteAndCards,
      renderNativeIoPayload: renderNativeIoPayload
    };
    return;
  }

  // Hydrate .anki-io-native nodes rendered by Image Occlusion (Native) templates
  var blobUrlCache = new Map();
  async function resolveMediaSrc(imageName, fallbackSrc) {
    if (fallbackSrc && (fallbackSrc.startsWith('blob:') || fallbackSrc.startsWith('data:'))) return fallbackSrc;
    if (blobUrlCache.has(imageName)) return blobUrlCache.get(imageName);
    var db = window.__ANKI_DB__;
    if (db && db.media && imageName) {
      try {
        var row = await db.media.get(imageName);
        if (row && row.blob) {
          var u = URL.createObjectURL(row.blob);
          blobUrlCache.set(imageName, u);
          return u;
        }
      } catch (e) {}
    }
    return fallbackSrc || imageName;
  }

  function hydrateNativeIoNodes() {
    var nodes = document.querySelectorAll('.anki-io-native:not([data-io-hydrated="1"])');
    nodes.forEach(function (el) {
      el.setAttribute('data-io-hydrated', '1');
      var ord = Number(el.getAttribute('data-io-ord') || '0');
      var isAns = el.getAttribute('data-io-side') === 'back';
      var modeStr = el.getAttribute('data-io-mode') || 'hide_all';
      var jsonEl = el.querySelector('.anki-io-json');
      var hdrEl = el.querySelector('.anki-io-hdr');
      var extEl = el.querySelector('.anki-io-extra');
      var imgEl = el.querySelector('.anki-io-img-src img');
      var rawJson = jsonEl ? jsonEl.textContent : '';
      var hdrHtml = hdrEl ? hdrEl.innerHTML : '';
      var extHtml = extEl ? extEl.innerHTML : '';
      var fallbackSrc = imgEl ? imgEl.getAttribute('src') : '';
      var parsed = null;
      try { parsed = JSON.parse(rawJson || '{}'); } catch (e) {}
      if (!parsed || !Array.isArray(parsed.boxes)) return;
      resolveMediaSrc(parsed.image, fallbackSrc).then(function (resolvedSrc) {
        el.innerHTML = renderNativeIoPayload(rawJson, ord, isAns, hdrHtml, extHtml, modeStr, resolvedSrc);
      });
    });
  }

  if (typeof document !== 'undefined') {
    var startObs = function () {
      hydrateNativeIoNodes();
      var obs = new MutationObserver(function () { hydrateNativeIoNodes(); });
      if (document.body) obs.observe(document.body, { childList: true, subtree: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startObs);
    else startObs();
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
    ov.onclick = function (e) { if (e.target === ov) cleanup(); };

    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:920px;max-height:92vh;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 20px 56px rgba(0,0,0,0.5);display:flex;flex-direction:column;overflow:hidden;';

    var deckOptsHtml = decks.length
      ? decks.map(function (d) { return '<option value="' + d.id + '">' + esc(d.name) + '</option>'; }).join('')
      : '<option value="new">圖片遮擋牌組</option>';

    var btnStyle = 'padding:5px 10px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;';
    var selStyle = 'padding:5px 8px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';';

    win.innerHTML =
      '<div style="padding:10px 14px;background:' + c.bgTitle + ';border-bottom:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;flex-shrink:0;">' +
        '<span style="font-size:13px;font-weight:600;">🖼️ 圖片遮擋編輯器 (Native 單一筆記多卡 · 可移動/縮放/多邊形)</span>' +
        '<button type="button" id="io-x" style="border:none;background:transparent;color:' + c.muted + ';font-size:15px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div style="padding:12px 16px;overflow-y:auto;flex:1;min-height:0;display:flex;flex-direction:column;gap:10px;font-size:13px;">' +
        '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:10px 12px;">' +
          '<label style="padding:5px 12px;font-size:12px;font-weight:600;border-radius:5px;background:' + c.accent + ';color:#fff;cursor:pointer;">選擇圖片...<input type="file" id="io-file" accept="image/*" style="display:none;" /></label>' +
          '<select id="io-deck" style="' + selStyle + '">' + deckOptsHtml + '</select>' +
          '<select id="io-mode" style="' + selStyle + '">' +
            '<option value="hide_all">隱藏全部，猜測一個 (Hide All, Guess One)</option>' +
            '<option value="hide_one">僅隱藏一個 (Hide One, Guess One)</option>' +
          '</select>' +
          '<select id="io-shape" aria-label="遮擋形狀" style="' + selStyle + '">' +
            '<option value="rect">矩形遮罩 (Rect)</option>' +
            '<option value="ellipse">橢圓遮罩 (Ellipse)</option>' +
            '<option value="polygon">多邊形遮罩 (Polygon)</option>' +
          '</select>' +
          '<button type="button" id="io-finish-poly" style="' + btnStyle + ';display:none;border-color:' + c.accent + ';">✓ 完成多邊形</button>' +
          '<input type="text" id="io-header" placeholder="題目標題（可選，例如：心臟解剖圖）" style="flex:1;min-width:150px;padding:5px 8px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';" />' +
          '<button type="button" id="io-undo" style="' + btnStyle + '">復原</button>' +
          '<button type="button" id="io-clear" style="' + btnStyle + '">清除全部</button>' +
        '</div>' +
        '<div id="io-sel-bar" style="display:none;flex-wrap:wrap;gap:8px;align-items:center;background:rgba(47,101,214,0.12);border:1px solid rgba(47,101,214,0.45);border-radius:6px;padding:7px 12px;font-size:12px;">' +
          '<strong id="io-sel-title">已選取遮罩 #1</strong>' +
          '<input type="text" id="io-sel-label" placeholder="遮罩標籤文字（選填，預設為編號）" style="flex:1;min-width:140px;padding:4px 8px;font-size:12px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';" />' +
          '<span style="color:' + c.muted + ';">拖曳遮罩可移動，拖曳右下角白點可縮放</span>' +
          '<button type="button" id="io-sel-del" style="padding:4px 10px;font-size:12px;border-radius:4px;border:none;background:#dc2626;color:#fff;cursor:pointer;">刪除此遮罩</button>' +
        '</div>' +
        '<div id="io-stage" style="position:relative;min-height:320px;background:' + c.bgInput + ';border:1px dashed ' + c.border + ';border-radius:6px;display:flex;align-items:center;justify-content:center;padding:12px;overflow:auto;user-select:none;">' +
          '<div id="io-placeholder" style="text-align:center;color:' + c.muted + ';font-size:13px;line-height:1.7;">請點擊「選擇圖片」或直接 <strong>Ctrl+V / Cmd+V 貼上截圖</strong><br/>載入圖片後拖曳繪製矩形/橢圓，或切換「多邊形」點選頂點；點擊任一遮罩可選取、拖移、縮放與加入標籤</div>' +
          '<div id="io-canvas-wrap" style="position:relative;display:none;line-height:0;touch-action:none;cursor:crosshair;">' +
            '<img id="io-img" style="display:block;max-width:100%;max-height:50vh;pointer-events:none;border-radius:4px;" />' +
            '<svg id="io-svg-overlay" viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;"></svg>' +
            '<div id="io-overlay" style="position:absolute;inset:0;"></div>' +
          '</div>' +
        '</div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;color:' + c.muted + ';flex-wrap:wrap;">' +
          '<span id="io-count">已建立 0 個遮罩（將以 1 則 Native IO 筆記生成 0 張卡片）</span>' +
          '<input type="text" id="io-extra" placeholder="背面補充說明（可選）" style="width:260px;padding:4px 8px;font-size:12px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';" />' +
        '</div>' +
      '</div>' +
      '<div style="padding:10px 16px;background:' + c.bgTitle + ';border-top:1px solid ' + c.border + ';display:flex;justify-content:space-between;align-items:center;gap:8px;flex-shrink:0;">' +
        '<span id="io-status" style="font-size:12px;color:' + c.muted + ';">準備就緒</span>' +
        '<div style="display:flex;gap:8px;">' +
          '<button type="button" id="io-cancel" style="padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
          '<button type="button" id="io-create" style="padding:6px 18px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">建立圖片遮擋筆記</button>' +
        '</div>' +
      '</div>';

    ov.appendChild(win);
    document.body.appendChild(ov);

    var imageBlob = null;
    var imageUrl = null;
    var boxes = []; // { x, y, w, h, shape: 'rect'|'ellipse', label } or { shape: 'polygon', points: [{x,y}], label }
    var selectedIdx = -1;
    var polyPoints = [];
    var dragMode = null; // null | 'draw' | 'move' | 'resize'
    var dragStart = null;
    var origBox = null;
    var draftEl = null;

    var wrapEl = win.querySelector('#io-canvas-wrap');
    var imgEl = win.querySelector('#io-img');
    var overlayEl = win.querySelector('#io-overlay');
    var svgEl = win.querySelector('#io-svg-overlay');
    var placeholderEl = win.querySelector('#io-placeholder');
    var countEl = win.querySelector('#io-count');
    var statusEl = win.querySelector('#io-status');
    var selBarEl = win.querySelector('#io-sel-bar');
    var selTitleEl = win.querySelector('#io-sel-title');
    var selLabelEl = win.querySelector('#io-sel-label');
    var finishPolyBtn = win.querySelector('#io-finish-poly');
    var shapeSel = win.querySelector('#io-shape');

    function cleanup() {
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('keydown', onKey);
      ov.remove();
    }

    function onKey(ev) {
      if (!document.getElementById('anki-io-studio-dlg')) return;
      var tag = ev.target && ev.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((ev.key === 'Delete' || ev.key === 'Backspace') && selectedIdx >= 0 && selectedIdx < boxes.length) {
        ev.preventDefault();
        boxes.splice(selectedIdx, 1);
        selectedIdx = -1;
        renderBoxes();
      } else if (ev.key === 'Escape') {
        if (polyPoints.length > 0) { polyPoints = []; renderBoxes(); }
        else if (selectedIdx >= 0) { selectedIdx = -1; renderBoxes(); }
        else cleanup();
      }
    }
    window.addEventListener('keydown', onKey);

    function loadBlob(blob) {
      if (!blob || !blob.type.startsWith('image/')) return;
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      imageBlob = blob;
      imageUrl = URL.createObjectURL(blob);
      imgEl.src = imageUrl;
      placeholderEl.style.display = 'none';
      wrapEl.style.display = 'inline-block';
      boxes = [];
      polyPoints = [];
      selectedIdx = -1;
      renderBoxes();
      statusEl.textContent = '請在圖片上拖曳繪製遮罩（或點選既有遮罩以移動/縮放）';
    }

    function updateSelBar() {
      if (selectedIdx >= 0 && selectedIdx < boxes.length) {
        var b = boxes[selectedIdx];
        selBarEl.style.display = 'flex';
        selTitleEl.textContent = '已選取遮罩 #' + (selectedIdx + 1) + ' (' + (b.shape || 'rect') + ')';
        selLabelEl.value = b.label || '';
      } else {
        selBarEl.style.display = 'none';
      }
      finishPolyBtn.style.display = polyPoints.length >= 3 ? 'inline-block' : 'none';
    }

    function renderBoxes() {
      overlayEl.innerHTML = '';
      var svgHtml = '';

      boxes.forEach(function (b, idx) {
        var isSel = idx === selectedIdx;
        var lbl = b.label ? esc(b.label) : String(idx + 1);
        if (b.shape === 'polygon' && Array.isArray(b.points) && b.points.length >= 3) {
          var pts = b.points.map(function (p) { return p.x.toFixed(2) + ',' + p.y.toFixed(2); }).join(' ');
          var cx = b.points.reduce(function (s, p) { return s + p.x; }, 0) / b.points.length;
          var cy = b.points.reduce(function (s, p) { return s + p.y; }, 0) / b.points.length;
          svgHtml += '<polygon points="' + pts + '" fill="' + (isSel ? 'rgba(59,130,246,0.72)' : 'rgba(245,158,11,0.82)') + '" stroke="' + (isSel ? '#2563eb' : '#dc2626') + '" stroke-width="0.9" />';
          // Clickable handle at polygon centroid to select/move
          var handle = document.createElement('div');
          handle.style.cssText = 'position:absolute;left:' + cx.toFixed(2) + '%;top:' + cy.toFixed(2) + '%;transform:translate(-50%,-50%);padding:2px 6px;border-radius:999px;background:' + (isSel ? '#2563eb' : 'rgba(0,0,0,0.65)') + ';color:#fff;font-size:11px;font-weight:700;cursor:move;white-space:nowrap;';
          handle.textContent = b.label || String(idx + 1);
          handle.onpointerdown = function (ev) {
            ev.stopPropagation();
            selectedIdx = idx;
            dragMode = 'move';
            dragStart = relPoint(ev);
            origBox = JSON.parse(JSON.stringify(b));
            wrapEl.setPointerCapture(ev.pointerId);
            renderBoxes();
          };
          overlayEl.appendChild(handle);
          return;
        }

        var d = document.createElement('div');
        var rad = b.shape === 'ellipse' ? '50%' : '3px';
        d.style.cssText = 'position:absolute;left:' + b.x.toFixed(2) + '%;top:' + b.y.toFixed(2) + '%;width:' + b.w.toFixed(2) + '%;height:' + b.h.toFixed(2) + '%;background:' + (isSel ? 'rgba(59,130,246,0.75)' : 'rgba(245,158,11,0.82)') + ';border:2px solid ' + (isSel ? '#2563eb' : '#dc2626') + ';box-sizing:border-box;border-radius:' + rad + ';display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:12px;cursor:move;';
        d.textContent = b.label || String(idx + 1);
        d.onpointerdown = function (ev) {
          ev.stopPropagation();
          selectedIdx = idx;
          dragMode = 'move';
          dragStart = relPoint(ev);
          origBox = Object.assign({}, b);
          wrapEl.setPointerCapture(ev.pointerId);
          renderBoxes();
        };

        if (isSel) {
          var rz = document.createElement('div');
          rz.title = '拖曳縮放遮罩';
          rz.style.cssText = 'position:absolute;right:-5px;bottom:-5px;width:12px;height:12px;border-radius:50%;background:#ffffff;border:2px solid #2563eb;cursor:nwse-resize;';
          rz.onpointerdown = function (ev) {
            ev.stopPropagation();
            dragMode = 'resize';
            dragStart = relPoint(ev);
            origBox = Object.assign({}, b);
            wrapEl.setPointerCapture(ev.pointerId);
          };
          d.appendChild(rz);
        }
        overlayEl.appendChild(d);
      });

      if (polyPoints.length > 0) {
        var draftPts = polyPoints.map(function (p) { return p.x.toFixed(2) + ',' + p.y.toFixed(2); }).join(' ');
        svgHtml += '<polyline points="' + draftPts + '" fill="rgba(239,68,68,0.22)" stroke="#ef4444" stroke-width="0.8" stroke-dasharray="1.5,1" />';
        polyPoints.forEach(function (p) {
          svgHtml += '<circle cx="' + p.x.toFixed(2) + '" cy="' + p.y.toFixed(2) + '" r="1.2" fill="#ef4444" stroke="#ffffff" stroke-width="0.4" />';
        });
      }

      svgEl.innerHTML = svgHtml;
      updateSelBar();
      countEl.textContent = '已建立 ' + boxes.length + ' 個遮罩（將以 1 則 Native IO 筆記生成 ' + boxes.length + ' 張卡片）';
    }

    function relPoint(ev) {
      var r = wrapEl.getBoundingClientRect();
      var x = Math.max(0, Math.min(100, ((ev.clientX - r.left) / r.width) * 100));
      var y = Math.max(0, Math.min(100, ((ev.clientY - r.top) / r.height) * 100));
      return { x: x, y: y };
    }

    function finishPolygon() {
      if (polyPoints.length < 3) return;
      boxes.push({ shape: 'polygon', points: polyPoints.slice(), label: '' });
      polyPoints = [];
      selectedIdx = boxes.length - 1;
      renderBoxes();
    }

    finishPolyBtn.onclick = finishPolygon;
    wrapEl.ondblclick = function () {
      if (shapeSel.value === 'polygon' && polyPoints.length >= 3) finishPolygon();
    };

    wrapEl.onpointerdown = function (ev) {
      if (!imageBlob) return;
      var pt = relPoint(ev);
      if (shapeSel.value === 'polygon') {
        polyPoints.push(pt);
        selectedIdx = -1;
        renderBoxes();
        statusEl.textContent = '多邊形已點選 ' + polyPoints.length + ' 個頂點（滿 3 點可雙擊或按「完成多邊形」）';
        return;
      }
      selectedIdx = -1;
      dragMode = 'draw';
      dragStart = pt;
      wrapEl.setPointerCapture(ev.pointerId);
      var curShape = shapeSel.value;
      draftEl = document.createElement('div');
      draftEl.style.cssText = 'position:absolute;background:rgba(239,68,68,0.42);border:2px dashed #ef4444;box-sizing:border-box;pointer-events:none;border-radius:' + (curShape === 'ellipse' ? '50%' : '3px') + ';';
      overlayEl.appendChild(draftEl);
    };

    wrapEl.onpointermove = function (ev) {
      if (!dragStart || !dragMode) return;
      var cur = relPoint(ev);
      if (dragMode === 'draw' && draftEl) {
        draftEl.style.left = Math.min(dragStart.x, cur.x) + '%';
        draftEl.style.top = Math.min(dragStart.y, cur.y) + '%';
        draftEl.style.width = Math.abs(cur.x - dragStart.x) + '%';
        draftEl.style.height = Math.abs(cur.y - dragStart.y) + '%';
      } else if (dragMode === 'move' && selectedIdx >= 0 && origBox) {
        var dx = cur.x - dragStart.x;
        var dy = cur.y - dragStart.y;
        var b = boxes[selectedIdx];
        if (b.shape === 'polygon') {
          b.points = origBox.points.map(function (p) {
            return { x: Math.max(0, Math.min(100, p.x + dx)), y: Math.max(0, Math.min(100, p.y + dy)) };
          });
        } else {
          b.x = Math.max(0, Math.min(100 - origBox.w, origBox.x + dx));
          b.y = Math.max(0, Math.min(100 - origBox.h, origBox.y + dy));
        }
        renderBoxes();
      } else if (dragMode === 'resize' && selectedIdx >= 0 && origBox) {
        var rb = boxes[selectedIdx];
        rb.w = Math.max(2, Math.min(100 - origBox.x, origBox.w + (cur.x - dragStart.x)));
        rb.h = Math.max(2, Math.min(100 - origBox.y, origBox.h + (cur.y - dragStart.y)));
        renderBoxes();
      }
    };

    wrapEl.onpointerup = function (ev) {
      if (!dragMode) return;
      var cur = relPoint(ev);
      if (dragMode === 'draw' && dragStart) {
        var x = Math.min(dragStart.x, cur.x);
        var y = Math.min(dragStart.y, cur.y);
        var w = Math.abs(cur.x - dragStart.x);
        var h = Math.abs(cur.y - dragStart.y);
        if (draftEl) { draftEl.remove(); draftEl = null; }
        if (w >= 2 && h >= 2) {
          boxes.push({ x: x, y: y, w: w, h: h, shape: shapeSel.value, label: '' });
          selectedIdx = boxes.length - 1;
        }
        renderBoxes();
      }
      dragMode = null;
      dragStart = null;
      origBox = null;
    };

    selLabelEl.oninput = function () {
      if (selectedIdx >= 0 && selectedIdx < boxes.length) {
        boxes[selectedIdx].label = selLabelEl.value;
        renderBoxes();
      }
    };
    win.querySelector('#io-sel-del').onclick = function () {
      if (selectedIdx >= 0 && selectedIdx < boxes.length) {
        boxes.splice(selectedIdx, 1);
        selectedIdx = -1;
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
    win.querySelector('#io-undo').onclick = function () {
      if (polyPoints.length > 0) polyPoints.pop();
      else { boxes.pop(); if (selectedIdx >= boxes.length) selectedIdx = -1; }
      renderBoxes();
    };
    win.querySelector('#io-clear').onclick = function () { boxes = []; polyPoints = []; selectedIdx = -1; renderBoxes(); };
    win.querySelector('#io-x').onclick = cleanup;
    win.querySelector('#io-cancel').onclick = cleanup;

    win.querySelector('#io-create').onclick = async function () {
      if (!db) { statusEl.textContent = '❌ 資料庫尚未初始化'; return; }
      if (!imageBlob) { statusEl.textContent = '⚠️ 請先選擇或貼上一張圖片'; return; }
      if (polyPoints.length >= 3) finishPolygon();
      if (boxes.length === 0) { statusEl.textContent = '⚠️ 請至少在圖片上建立一個遮罩'; return; }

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
      var existingIoModel = models.find(function (m) { return m && m.name === 'Image Occlusion (Native)'; }) || null;

      var built = buildNativeIoNoteAndCards({
        nowMs: now,
        imageName: imgName,
        boxes: boxes,
        hideAll: hideAll,
        header: header,
        extra: extra,
        deckId: targetDid,
        existingModel: existingIoModel
      });

      await db.transaction('rw', [db.decks, db.models, db.media, db.notes, db.cards], async function () {
        if (deckVal === 'new') {
          await db.decks.put({ id: targetDid, name: '圖片遮擋牌組', description: '由圖片遮擋編輯器建立', createdAt: nowSec });
        }
        await db.models.put(built.model);
        await db.media.put({ name: imgName, blob: imageBlob, mimeType: imageBlob.type || 'image/png' });
        await db.notes.put(built.note);
        await db.cards.bulkPut(built.cards);
      });

      cleanup();
      window.location.reload();
    };
  }

  window.__ANKI_OPEN_IO_STUDIO__ = openImageOcclusionStudio;
  window.__ANKI_IO_ENGINE__ = {
    buildIoCardHtml: buildIoCardHtml,
    buildNativeIoNoteAndCards: buildNativeIoNoteAndCards,
    renderNativeIoPayload: renderNativeIoPayload,
    hydrateNativeIoNodes: hydrateNativeIoNodes
  };
})();
