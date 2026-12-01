// Order B / 3.3 (v24): Smart Image Resize & Lossy Compression, Safe HTML Paste Sanitizer,
// Tag Autocomplete, and Rich Card Editor Toolbar Extensions (Sub/Sup, Lists, Color, Link, Table)
(function () {
  'use strict';

  var DEFAULT_MAX_LONG_EDGE = 1600;
  var DEFAULT_JPEG_QUALITY = 0.85;

  // =========================================================================
  // PURE HELPERS (Testable in Node.js via module.exports)
  // =========================================================================

  /**
   * Computes scaled dimensions keeping aspect ratio so the long edge <= maxLongEdge.
   * Never upscales images already smaller than maxLongEdge.
   */
  function computeScaledDimensions(width, height, maxLongEdge) {
    var w = Math.max(1, Math.round(Number(width) || 1));
    var h = Math.max(1, Math.round(Number(height) || 1));
    var limit = Math.max(64, Math.round(Number(maxLongEdge) || DEFAULT_MAX_LONG_EDGE));
    var longEdge = Math.max(w, h);
    if (longEdge <= limit) {
      return { width: w, height: h, resized: false, scale: 1 };
    }
    var scale = limit / longEdge;
    return {
      width: Math.max(1, Math.round(w * scale)),
      height: Math.max(1, Math.round(h * scale)),
      resized: true,
      scale: scale
    };
  }

  /**
   * Scans an RGBA byte buffer (Uint8ClampedArray / Uint8Array / Array) to detect
   * whether any sampled pixel has meaningful transparency (alpha < 250).
   */
  function hasAlphaTransparency(rgbaData, maxSamples) {
    if (!rgbaData || !rgbaData.length) return false;
    var totalPixels = Math.floor(rgbaData.length / 4);
    if (totalPixels <= 0) return false;
    var samples = Math.max(1, Number(maxSamples) || 40000);
    var step = Math.max(1, Math.floor(totalPixels / samples));
    for (var p = 0; p < totalPixels; p += step) {
      if (rgbaData[p * 4 + 3] < 250) return true;
    }
    return false;
  }

  /**
   * Chooses target output format, dimensions, and quality for a pasted/dropped image:
   * - Animated/vector formats (image/gif, image/svg+xml) are kept untouched (passthrough).
   * - Opaque photos/screenshots -> resized to <= 1600px long edge, JPEG quality 0.85.
   * - Images with transparency (hasAlpha === true) or explicit forcePng -> resized to <= 1600px, PNG.
   */
  function chooseCompressedImageSpec(input) {
    var d = input || {};
    var mime = String(d.mimeType || 'image/png').toLowerCase();
    if (mime === 'image/gif' || mime === 'image/svg+xml') {
      return {
        passthrough: true,
        width: Math.max(1, Math.round(Number(d.width) || 1)),
        height: Math.max(1, Math.round(Number(d.height) || 1)),
        resized: false,
        outputMime: mime,
        ext: mime === 'image/gif' ? 'gif' : 'svg',
        quality: undefined
      };
    }
    var maxLongEdge = Number(d.maxLongEdge) || DEFAULT_MAX_LONG_EDGE;
    var jpegQuality = d.jpegQuality != null ? Math.max(0.3, Math.min(0.98, Number(d.jpegQuality))) : DEFAULT_JPEG_QUALITY;
    var dims = computeScaledDimensions(d.width, d.height, maxLongEdge);
    var keepPng = Boolean(d.hasAlpha || d.forcePng);
    return {
      passthrough: false,
      width: dims.width,
      height: dims.height,
      resized: dims.resized,
      outputMime: keepPng ? 'image/png' : 'image/jpeg',
      ext: keepPng ? 'png' : 'jpg',
      quality: keepPng ? undefined : jpegQuality
    };
  }

  function decodeBasicEntities(str) {
    return String(str || '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'");
  }

  function escapeAttr(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escapeHtmlText(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function sanitizeLinkHref(rawUrl) {
    var u = String(rawUrl || '').trim();
    if (!u) return '';
    if (/^\s*(javascript|vbscript|data|file):/i.test(u)) return '';
    if (/^https?:\/\//i.test(u) || /^mailto:/i.test(u)) return u;
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(u)) return 'https://' + u;
    return '';
  }

  /**
   * Cleans external HTML pasted from web pages, Word, Notion, or Google Docs:
   * - Strips all inline styles, classes, IDs, scripts, style blocks, meta, comments, font/span bloat.
   * - Preserves ONLY safe semantic formatting tags:
   *   b, strong, i, em, u, s, del, sub, sup, code, pre, br, p, ul, ol, li,
   *   blockquote, table, thead, tbody, tr, th, td, safe <a href>, and <img src>.
   * - Unwraps Google Docs fake normal-weight <b style="font-weight:normal"> wrappers.
   * - If no meaningful semantic tags remain, returns clean plain text.
   */
  function sanitizePastedHtml(rawHtml, plainFallback) {
    var src = String(rawHtml || '');
    if (!src.trim()) return String(plainFallback || '').trim();

    // Remove StartFragment / EndFragment markers & HTML comments & dangerous blocks
    var fragMatch = src.match(/<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i);
    if (fragMatch) src = fragMatch[1];

    src = src
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|meta|link|title|head|iframe|object|embed|svg|form|input|button|textarea|select)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<(meta|link|base|input|col)\b[^>]*\/?>/gi, '');

    // Unwrap Google Docs normal-weight outer <b> wrapper before stripping attributes
    src = src.replace(/<b\b[^>]*style\s*=\s*["'][^"']*font-weight\s*:\s*normal[^"']*["'][^>]*>([\s\S]*?)<\/b>/gi, '$1');

    // Convert headings to bold + line break so structure survives without giant external h1/h2 styles
    src = src.replace(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi, '<p><b>$1</b></p>');
    // Convert block <div> containers into <br> boundaries
    src = src
      .replace(/<div\b[^>]*>/gi, '\n')
      .replace(/<\/div>/gi, '\n');

    var ALLOWED_TAGS = {
      b: true, strong: true, i: true, em: true, u: true, s: true, del: true,
      sub: true, sup: true, code: true, pre: true, br: true, p: true,
      ul: true, ol: true, li: true, blockquote: true,
      table: true, thead: true, tbody: true, tr: true, th: true, td: true,
      a: true, img: true
    };
    var VOID_TAGS = { br: true, img: true };

    var aTagStack = [];
    var cleaned = src.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>/g, function (_m, slash, rawTag, rawAttrs) {
      var tag = rawTag.toLowerCase();
      if (!ALLOWED_TAGS[tag]) return '';
      if (slash) {
        if (VOID_TAGS[tag]) return '';
        if (tag === 'a') {
          if (aTagStack.length === 0) return '';
          var wasKept = aTagStack.pop();
          return wasKept ? '</a>' : '';
        }
        return '</' + tag + '>';
      }
      if (tag === 'br') return '<br>';
      if (tag === 'a') {
        var hrefMatch = rawAttrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
        var hrefRaw = hrefMatch ? decodeBasicEntities(hrefMatch[1] || hrefMatch[2] || hrefMatch[3] || '') : '';
        var safeHref = sanitizeLinkHref(hrefRaw);
        if (!safeHref) {
          aTagStack.push(false);
          return '';
        }
        aTagStack.push(true);
        return '<a href="' + escapeAttr(safeHref) + '">';
      }
      if (tag === 'img') {
        var srcMatch = rawAttrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
        var imgSrc = srcMatch ? decodeBasicEntities(srcMatch[1] || srcMatch[2] || srcMatch[3] || '').trim() : '';
        if (!imgSrc || /^\s*(javascript|vbscript):/i.test(imgSrc)) return '';
        return '<img src="' + escapeAttr(imgSrc) + '">';
      }
      return '<' + tag + '>';
    });

    // Clean up redundant whitespace & empty wrappers
    cleaned = cleaned
      .replace(/\r\n?/g, '\n')
      .replace(/<p>\s*<\/p>/gi, '')
      .replace(/<(b|strong|i|em|u|s|del|sub|sup|code)>\s*<\/\1>/gi, '')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/^\s+|\s+$/g, '');

    // If only <p>/<br> wrappers exist around plain text with no rich formatting tags, return clean plain text
    var hasRichTag = /<(b|strong|i|em|u|s|del|sub|sup|code|pre|ul|ol|li|blockquote|table|a|img)\b/i.test(cleaned);
    if (!hasRichTag) {
      var plainFromClean = decodeBasicEntities(
        cleaned
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/p>\s*<p>/gi, '\n')
          .replace(/<\/?p>/gi, '')
      )
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      return plainFromClean || String(plainFallback || '').trim();
    }

    // Collapse newlines around block tags and turn remaining standalone newlines into <br>
    cleaned = cleaned
      .replace(/\n+(<\/?(?:p|ul|ol|li|table|thead|tbody|tr|th|td|blockquote|pre)\b[^>]*>)/gi, '$1')
      .replace(/(<\/?(?:p|ul|ol|li|table|thead|tbody|tr|th|td|blockquote|pre)\b[^>]*>)\n+/gi, '$1')
      .replace(/\n+/g, '<br>')
      .replace(/(?:<br>){3,}/gi, '<br><br>');

    return cleaned;
  }

  /**
   * Computes tag autocomplete suggestions for the token under cursorPos.
   * - Delimiters: whitespace or comma (, / ，).
   * - Excludes tags already present in the input (other than the active token).
   * - Ranks exact prefix matches ahead of substring matches, then by usage count / alphabetical order.
   */
  function extractTagTokenContext(inputValue, cursorPos) {
    var val = String(inputValue || '');
    var pos = cursorPos != null ? Math.max(0, Math.min(val.length, Number(cursorPos))) : val.length;
    var start = pos;
    while (start > 0 && !/[\s,，]/.test(val[start - 1])) start--;
    var end = pos;
    while (end < val.length && !/[\s,，]/.test(val[end])) end++;
    var token = val.slice(start, end);
    var beforeTokens = val.slice(0, start).split(/[\s,，]+/).filter(Boolean);
    var afterTokens = val.slice(end).split(/[\s,，]+/).filter(Boolean);
    var existing = new Set(beforeTokens.concat(afterTokens).map(function (t) { return t.toLowerCase(); }));
    return { token: token, start: start, end: end, existing: existing };
  }

  function suggestTags(allTags, inputValue, cursorPos, limit) {
    var maxItems = Math.max(1, Number(limit) || 10);
    var ctx = extractTagTokenContext(inputValue, cursorPos);
    var query = ctx.token.toLowerCase();

    // Normalize list of strings or { tag, count } objects
    var normalized = [];
    var seen = new Set();
    (allTags || []).forEach(function (item) {
      var tag = typeof item === 'string' ? item.trim() : String(item && item.tag || '').trim();
      if (!tag) return;
      var low = tag.toLowerCase();
      if (seen.has(low) || ctx.existing.has(low)) return;
      seen.add(low);
      normalized.push({
        tag: tag,
        low: low,
        count: typeof item === 'object' && item ? Number(item.count || 0) : 0
      });
    });

    var filtered = normalized.filter(function (entry) {
      if (!query) return true;
      return entry.low.indexOf(query) !== -1;
    });

    filtered.sort(function (a, b) {
      if (query) {
        var aPrefix = a.low.indexOf(query) === 0 ? 0 : 1;
        var bPrefix = b.low.indexOf(query) === 0 ? 0 : 1;
        if (aPrefix !== bPrefix) return aPrefix - bPrefix;
        var aSeg = a.low.indexOf('::' + query) !== -1 ? 0 : 1;
        var bSeg = b.low.indexOf('::' + query) !== -1 ? 0 : 1;
        if (aSeg !== bSeg) return aSeg - bSeg;
      }
      if (b.count !== a.count) return b.count - a.count;
      return a.tag.localeCompare(b.tag, 'zh-Hant');
    });

    return filtered.slice(0, maxItems).map(function (e) { return e.tag; });
  }

  function applyTagSuggestion(inputValue, cursorPos, selectedTag) {
    var val = String(inputValue || '');
    var ctx = extractTagTokenContext(val, cursorPos);
    var tag = String(selectedTag || '').trim();
    if (!tag) return { value: val, cursorPos: cursorPos != null ? cursorPos : val.length };
    var before = val.slice(0, ctx.start);
    var after = val.slice(ctx.end);
    var needsTrailingSpace = after.length === 0 || !/^[\s,，]/.test(after);
    var inserted = tag + (needsTrailingSpace ? ' ' : '');
    var nextVal = before + inserted + after;
    return {
      value: nextVal,
      cursorPos: before.length + inserted.length
    };
  }

  // =========================================================================
  // PURE EDITOR FORMATTING HELPERS (Sup/Sub, Lists, Color, Link, Table)
  // =========================================================================
  function wrapFieldSelection(value, start, end, openTag, closeTag) {
    var val = String(value || '');
    var s = Math.max(0, Math.min(val.length, Number(start) || 0));
    var e = Math.max(s, Math.min(val.length, Number(end) || s));
    var sel = val.slice(s, e);
    var next = val.slice(0, s) + openTag + sel + closeTag + val.slice(e);
    var cursorPos = sel.length > 0 ? (s + openTag.length + sel.length + closeTag.length) : (s + openTag.length);
    return { value: next, cursorPos: cursorPos };
  }

  function formatAsHtmlList(value, start, end, ordered) {
    var val = String(value || '');
    var s = Math.max(0, Math.min(val.length, Number(start) || 0));
    var e = Math.max(s, Math.min(val.length, Number(end) || s));
    var tag = ordered ? 'ol' : 'ul';
    var sel = val.slice(s, e);
    var lines = sel.trim()
      ? sel.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean)
      : ['項目 1', '項目 2'];
    var html = '<' + tag + '>' + lines.map(function (l) { return '<li>' + l + '</li>'; }).join('') + '</' + tag + '>';
    var next = val.slice(0, s) + html + val.slice(e);
    return { value: next, cursorPos: s + html.length };
  }

  function insertHtmlLink(value, start, end, url, label) {
    var safeHref = sanitizeLinkHref(url);
    if (!safeHref) return { error: '請輸入有效的 http://、https:// 或 mailto: 連結網址' };
    var val = String(value || '');
    var s = Math.max(0, Math.min(val.length, Number(start) || 0));
    var e = Math.max(s, Math.min(val.length, Number(end) || s));
    var selectedText = val.slice(s, e).trim();
    var text = String(label || '').trim() || selectedText || safeHref;
    var html = '<a href="' + escapeAttr(safeHref) + '">' + escapeHtmlText(text) + '</a>';
    var next = val.slice(0, s) + html + val.slice(e);
    return { value: next, cursorPos: s + html.length };
  }

  function generateHtmlTable(rows, cols, withHeader) {
    var r = Math.max(1, Math.min(12, Math.round(Number(rows) || 2)));
    var c = Math.max(1, Math.min(8, Math.round(Number(cols) || 2)));
    var header = withHeader !== false;
    var parts = ['<table style="border-collapse:collapse;width:100%;">'];
    if (header) {
      parts.push('<thead><tr>');
      for (var hc = 1; hc <= c; hc++) {
        parts.push('<th style="border:1px solid currentColor;padding:4px 8px;">標題 ' + hc + '</th>');
      }
      parts.push('</tr></thead>');
    }
    parts.push('<tbody>');
    var bodyRows = header ? Math.max(1, r - 1) : r;
    for (var br = 1; br <= bodyRows; br++) {
      parts.push('<tr>');
      for (var bc = 1; bc <= c; bc++) {
        parts.push('<td style="border:1px solid currentColor;padding:4px 8px;">內容 ' + br + '-' + bc + '</td>');
      }
      parts.push('</tr>');
    }
    parts.push('</tbody></table>');
    return parts.join('');
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      DEFAULT_MAX_LONG_EDGE: DEFAULT_MAX_LONG_EDGE,
      DEFAULT_JPEG_QUALITY: DEFAULT_JPEG_QUALITY,
      computeScaledDimensions: computeScaledDimensions,
      hasAlphaTransparency: hasAlphaTransparency,
      chooseCompressedImageSpec: chooseCompressedImageSpec,
      sanitizePastedHtml: sanitizePastedHtml,
      suggestTags: suggestTags,
      applyTagSuggestion: applyTagSuggestion,
      wrapFieldSelection: wrapFieldSelection,
      formatAsHtmlList: formatAsHtmlList,
      insertHtmlLink: insertHtmlLink,
      generateHtmlTable: generateHtmlTable
    };
    return;
  }

  // =========================================================================
  // BROWSER RUNTIME HELPERS
  // =========================================================================
  var lastShiftHeld = false;
  window.addEventListener('keydown', function (e) { if (e.key === 'Shift') lastShiftHeld = true; }, true);
  window.addEventListener('keyup', function (e) { if (e.key === 'Shift') lastShiftHeld = false; }, true);

  function theme() {
    var isDark = document.documentElement.classList.contains('dark');
    return {
      isDark: isDark,
      bgWin: isDark ? '#2c2c2e' : '#ffffff',
      bgPanel: isDark ? '#232325' : '#f5f5f7',
      bgBtn: isDark ? '#3c3c3e' : '#e8e8ea',
      bgInput: isDark ? '#1c1c1e' : '#ffffff',
      border: isDark ? '#48484a' : '#d1d5db',
      text: isDark ? '#f3f4f6' : '#111827',
      muted: isDark ? '#9ca3af' : '#6b7280',
      accent: '#2f65d6'
    };
  }

  function showToast(msg) {
    var el = document.getElementById('anki-pf-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'anki-pf-toast';
      el.style.cssText = 'position:fixed;bottom:76px;left:50%;transform:translateX(-50%);background:#1f2328;color:#fff;font-size:12px;padding:7px 14px;border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,0.35);z-index:10085;transition:opacity 0.15s;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC",sans-serif;';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.style.opacity = '0'; }, 3200);
  }

  function setBusyIndicator(text) {
    var el = document.getElementById('anki-editor-img-busy');
    if (!text) {
      if (el) el.remove();
      return;
    }
    if (!el) {
      el = document.createElement('div');
      el.id = 'anki-editor-img-busy';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.style.cssText = 'position:fixed;bottom:118px;left:50%;transform:translateX(-50%);z-index:10095;display:flex;align-items:center;gap:8px;padding:8px 14px;border-radius:10px;background:rgba(24,24,28,0.94);color:#fff;border:1px solid rgba(96,165,250,0.6);box-shadow:0 8px 24px rgba(0,0,0,0.4);font-size:13px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC",sans-serif;';
      document.body.appendChild(el);
    }
    el.textContent = text;
  }

  function formatKB(bytes) {
    var n = Number(bytes || 0);
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' MB';
    return Math.max(1, Math.round(n / 1024)) + ' KB';
  }

  function yieldToMainThread() {
    return new Promise(function (resolve) {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () { setTimeout(resolve, 0); });
      } else {
        setTimeout(resolve, 0);
      }
    });
  }

  function setReactInputValue(el, nextValue, caretPos) {
    if (!el) return;
    if (el.isContentEditable) {
      el.focus();
      document.execCommand('insertText', false, nextValue);
      return;
    }
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, nextValue);
    else el.value = nextValue;
    if (typeof caretPos === 'number' && typeof el.setSelectionRange === 'function') {
      try { el.setSelectionRange(caretPos, caretPos); } catch (e) {}
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function insertTextAtCaret(target, text) {
    if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') {
      var s = target.selectionStart != null ? target.selectionStart : (target.value || '').length;
      var e = target.selectionEnd != null ? target.selectionEnd : s;
      var v = target.value || '';
      setReactInputValue(target, v.slice(0, s) + text + v.slice(e), s + text.length);
    } else if (target.isContentEditable) {
      document.execCommand('insertText', false, text);
    }
  }

  function isCardFieldTextarea(el) {
    if (!el || el.tagName !== 'TEXTAREA') return false;
    if (el.closest('[id^="anki-"][id$="-dlg"], [id^="anki-"][id$="-modal"]')) return false;
    var cls = String(el.className || '');
    if (/(?:add|edit)-card-field-/.test(cls)) return true;
    if (el.hasAttribute('data-anki-field-ord')) return true;
    var ph = String(el.getAttribute('placeholder') || '');
    if (ph.indexOf('輸入') !== -1 || ph.indexOf('LaTeX') !== -1 || ph.indexOf('填空') !== -1) return true;
    var parent = el.parentElement;
    var lbl = parent && parent.querySelector('label');
    if (lbl && /正面|背面|文字|額外|欄位|Front|Back|Text|Extra/i.test(lbl.textContent || '')) return true;
    return false;
  }

  // =========================================================================
  // 1. NON-BLOCKING IMAGE RESIZE & SMART COMPRESSION (<= 1600px, JPEG 0.85 / Alpha PNG)
  // =========================================================================
  function loadImageViaElement(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = function (err) {
        URL.revokeObjectURL(url);
        reject(err || new Error('無法讀取圖片'));
      };
      img.src = url;
    });
  }

  async function compressImageForCard(file, opts) {
    var cfg = opts || {};
    var origSize = Number(file && file.size || 0);
    var mime = String(file && file.type || 'image/png').toLowerCase();
    var maxLongEdge = Number(cfg.maxLongEdge) || DEFAULT_MAX_LONG_EDGE;
    var jpegQuality = cfg.jpegQuality != null ? Number(cfg.jpegQuality) : DEFAULT_JPEG_QUALITY;
    var forcePng = Boolean(cfg.forcePng);

    if (mime === 'image/gif' || mime === 'image/svg+xml') {
      var passSpec = chooseCompressedImageSpec({ width: 1, height: 1, mimeType: mime });
      return { blob: file, mimeType: passSpec.outputMime, ext: passSpec.ext, width: 0, height: 0, origSize: origSize, finalSize: origSize, resized: false };
    }

    var source = null;
    var origW = 0;
    var origH = 0;
    var usingBitmap = false;

    try {
      if (typeof createImageBitmap === 'function') {
        var initialBmp = await createImageBitmap(file);
        origW = initialBmp.width;
        origH = initialBmp.height;
        var scaledFirst = computeScaledDimensions(origW, origH, maxLongEdge);
        if (scaledFirst.resized) {
          initialBmp.close();
          await yieldToMainThread();
          try {
            source = await createImageBitmap(file, {
              resizeWidth: scaledFirst.width,
              resizeHeight: scaledFirst.height,
              resizeQuality: 'high'
            });
          } catch (resizeErr) {
            source = await createImageBitmap(file);
          }
        } else {
          source = initialBmp;
        }
        usingBitmap = true;
      } else {
        source = await loadImageViaElement(file);
        origW = source.naturalWidth || source.width || 1;
        origH = source.naturalHeight || source.height || 1;
      }

      var dims = computeScaledDimensions(origW, origH, maxLongEdge);
      await yieldToMainThread();

      var cvs = document.createElement('canvas');
      cvs.width = dims.width;
      cvs.height = dims.height;
      var ctx = cvs.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.clearRect(0, 0, dims.width, dims.height);
      ctx.drawImage(source, 0, 0, dims.width, dims.height);

      // Check transparency only for formats that can carry an alpha channel (PNG/WebP/AVIF)
      var canHaveAlpha = mime !== 'image/jpeg' && mime !== 'image/jpg';
      var hasAlpha = false;
      if (canHaveAlpha && !forcePng) {
        try {
          var imgData = ctx.getImageData(0, 0, dims.width, dims.height).data;
          hasAlpha = hasAlphaTransparency(imgData, 40000);
        } catch (e) {
          hasAlpha = false;
        }
      }

      var spec = chooseCompressedImageSpec({
        width: origW,
        height: origH,
        mimeType: mime,
        hasAlpha: hasAlpha,
        maxLongEdge: maxLongEdge,
        jpegQuality: jpegQuality,
        forcePng: forcePng
      });

      // For JPEG output, paint opaque white background first in case of subtle edge alpha
      if (spec.outputMime === 'image/jpeg') {
        var jpgCvs = document.createElement('canvas');
        jpgCvs.width = dims.width;
        jpgCvs.height = dims.height;
        var jctx = jpgCvs.getContext('2d');
        jctx.fillStyle = '#ffffff';
        jctx.fillRect(0, 0, dims.width, dims.height);
        jctx.drawImage(cvs, 0, 0);
        cvs = jpgCvs;
      }

      await yieldToMainThread();

      var outBlob = await new Promise(function (resolve) {
        cvs.toBlob(function (b) { resolve(b || file); }, spec.outputMime, spec.quality);
      });

      // Keep original file if it was not resized and re-encoding produced a larger blob
      if (!spec.resized && outBlob && origSize > 0 && outBlob.size >= origSize && (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp')) {
        var origExt = (mime.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') || 'png';
        return {
          blob: file,
          mimeType: mime,
          ext: origExt,
          width: origW,
          height: origH,
          origSize: origSize,
          finalSize: origSize,
          resized: false
        };
      }

      return {
        blob: outBlob,
        mimeType: spec.outputMime,
        ext: spec.ext,
        width: dims.width,
        height: dims.height,
        origSize: origSize,
        finalSize: outBlob ? outBlob.size : origSize,
        resized: spec.resized
      };
    } finally {
      if (usingBitmap && source && typeof source.close === 'function') {
        try { source.close(); } catch (e) {}
      }
    }
  }

  async function processAndInsertImageFiles(files, target) {
    var db = window.__ANKI_DB__;
    if (!db || !db.media) return;
    var imgFiles = Array.from(files || []).filter(function (f) {
      return f && f.type && f.type.indexOf('image/') === 0;
    });
    if (imgFiles.length === 0) return;

    var prefs = window.__ANKI_PREFS__ || {};
    var insertedTags = [];
    var totalOrig = 0;
    var totalFinal = 0;
    var lastDims = '';

    try {
      for (var i = 0; i < imgFiles.length; i++) {
        setBusyIndicator('🖼️ 正在最佳化並壓縮圖片 (' + (i + 1) + '/' + imgFiles.length + ')...');
        await yieldToMainThread();
        var res = await compressImageForCard(imgFiles[i], {
          maxLongEdge: DEFAULT_MAX_LONG_EDGE,
          jpegQuality: DEFAULT_JPEG_QUALITY,
          forcePng: Boolean(prefs.pasteImagesAsPng)
        });
        totalOrig += res.origSize;
        totalFinal += res.finalSize;
        if (res.width && res.height) lastDims = res.width + '×' + res.height;
        var filename = 'paste_' + Date.now() + '_' + i + '.' + res.ext;
        await db.media.put({
          name: filename,
          blob: res.blob,
          mimeType: res.mimeType,
          updatedAt: Date.now()
        });
        insertedTags.push('<img src="' + filename + '">');
      }
      insertTextAtCaret(target, insertedTags.join('\n'));
      var summary = '✅ 已壓縮儲存 ' + insertedTags.length + ' 張圖片' +
        (lastDims ? '（' + lastDims + '，' + formatKB(totalOrig) + ' → ' + formatKB(totalFinal) + '）' : '');
      showToast(summary);
    } catch (err) {
      showToast('⚠️ 圖片處理失敗：' + (err && err.message ? err.message : err));
    } finally {
      setBusyIndicator('');
    }
  }

  // Capture-phase paste listener: runs BEFORE React's onPaste and legacy power-features listener
  window.addEventListener('paste', function (ev) {
    if (document.getElementById('anki-io-studio-dlg')) return;
    var target = ev.target;
    if (!target) return;
    var isEditable = target.tagName === 'TEXTAREA' || target.isContentEditable;
    if (!isEditable) return;
    var cd = ev.clipboardData;
    if (!cd) return;

    // 1. Pasted image files -> non-blocking resize & smart compression
    var items = cd.items || [];
    var imgFiles = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === 'file' && items[i].type && items[i].type.indexOf('image/') === 0) {
        var f = items[i].getAsFile();
        if (f) imgFiles.push(f);
      }
    }
    if (imgFiles.length > 0) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      processAndInsertImageFiles(imgFiles, target);
      return;
    }

    // 2. HTML paste style cleanup on card fields (unless Shift held)
    if (!lastShiftHeld && isCardFieldTextarea(target)) {
      var prefs = window.__ANKI_PREFS__ || {};
      var htmlData = cd.getData('text/html');
      var plainData = cd.getData('text/plain');
      if (prefs.stripHtmlOnPaste) {
        if (htmlData || (plainData && /<[a-z][\s\S]*>/i.test(plainData))) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          var stripFn = (window.__ANKI_POWER_FEATURES__ && window.__ANKI_POWER_FEATURES__.stripHtmlToPlainText)
            ? window.__ANKI_POWER_FEATURES__.stripHtmlToPlainText
            : function (s) { return decodeBasicEntities(String(s || '').replace(/<[^>]*>/g, '')); };
          insertTextAtCaret(target, plainData ? stripFn(plainData) : stripFn(htmlData));
        }
        return;
      }
      if (htmlData) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        var safeClean = sanitizePastedHtml(htmlData, plainData);
        insertTextAtCaret(target, safeClean);
      }
    }
  }, true);

  // Capture-phase drop listener on card field textareas so dropped images also get smart compression
  window.addEventListener('drop', function (ev) {
    var target = ev.target;
    if (!isCardFieldTextarea(target)) return;
    var files = ev.dataTransfer && ev.dataTransfer.files;
    if (!files || files.length === 0) return;
    var hasImage = Array.from(files).some(function (f) { return f.type && f.type.indexOf('image/') === 0; });
    var allImages = Array.from(files).every(function (f) { return f.type && f.type.indexOf('image/') === 0; });
    if (hasImage && allImages) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      processAndInsertImageFiles(files, target);
    }
  }, true);

  // =========================================================================
  // 2. RICH EDITOR TOOLBAR EXTENSIONS (Sup/Sub, UL/OL, Color, Link, Table)
  // =========================================================================
  var activePopover = null;
  function closeEditorPopover() {
    if (activePopover && activePopover.parentNode) activePopover.parentNode.removeChild(activePopover);
    activePopover = null;
  }

  document.addEventListener('mousedown', function (e) {
    if (activePopover && !activePopover.contains(e.target) && !e.target.closest('.anki-v33-pop-trigger')) {
      closeEditorPopover();
    }
  });

  function openAnchoredPopover(anchorBtn, buildContent) {
    closeEditorPopover();
    var c = theme();
    var pop = document.createElement('div');
    pop.className = 'anki-editor-popover';
    pop.setAttribute('role', 'dialog');
    var rect = anchorBtn.getBoundingClientRect();
    var left = Math.max(10, Math.min(window.innerWidth - 270, rect.left));
    var top = rect.bottom + 6;
    if (top + 220 > window.innerHeight) {
      top = Math.max(10, rect.top - 190);
    }
    pop.style.cssText = 'position:fixed;left:' + left + 'px;top:' + top + 'px;z-index:10065;min-width:236px;max-width:calc(100vw - 20px);padding:10px 12px;border-radius:10px;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';box-shadow:0 12px 32px rgba(0,0,0,0.36);font-size:12px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC",sans-serif;';
    buildContent(pop, c, closeEditorPopover);
    document.body.appendChild(pop);
    activePopover = pop;
  }

  function enhanceRichToolbar(bar, ta) {
    if (!bar || !ta || bar.dataset.ankiV33Extended === '1') return;
    bar.dataset.ankiV33Extended = '1';
    var c = theme();
    var btnCss = 'padding:2px 7px;font-size:11px;font-weight:600;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;line-height:1.4;touch-action:manipulation;';
    var pinBtn = bar.querySelector('.anki-sticky-pin-btn');

    function addToolBtn(html, label, extraClass, onClick) {
      var b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = html;
      b.title = label;
      b.setAttribute('aria-label', label);
      b.className = 'anki-v33-tool-btn' + (extraClass ? ' ' + extraClass : '');
      b.style.cssText = btnCss;
      b.onmousedown = function (e) { e.preventDefault(); };
      b.onclick = onClick;
      if (pinBtn && pinBtn.parentElement === bar) {
        bar.insertBefore(b, pinBtn);
      } else {
        bar.appendChild(b);
      }
      return b;
    }

    function applyWrap(openTag, closeTag) {
      var res = wrapFieldSelection(ta.value, ta.selectionStart, ta.selectionEnd, openTag, closeTag);
      setReactInputValue(ta, res.value, res.cursorPos);
      ta.focus();
    }

    addToolBtn('x<sup>2</sup>', '上標 (<sup>)', '', function () { applyWrap('<sup>', '</sup>'); });
    addToolBtn('x<sub>2</sub>', '下標 (<sub>)', '', function () { applyWrap('<sub>', '</sub>'); });
    addToolBtn('• 清單', '項目符號清單 (<ul>)', '', function () {
      var res = formatAsHtmlList(ta.value, ta.selectionStart, ta.selectionEnd, false);
      setReactInputValue(ta, res.value, res.cursorPos);
      ta.focus();
    });
    addToolBtn('1. 清單', '編號清單 (<ol>)', '', function () {
      var res = formatAsHtmlList(ta.value, ta.selectionStart, ta.selectionEnd, true);
      setReactInputValue(ta, res.value, res.cursorPos);
      ta.focus();
    });

    // Text Color Popover
    var colorBtn = addToolBtn('<span aria-hidden="true">🎨</span> 色', '設定文字顏色', 'anki-v33-pop-trigger', function () {
      var savedStart = ta.selectionStart || 0;
      var savedEnd = ta.selectionEnd || savedStart;
      openAnchoredPopover(colorBtn, function (pop, th, close) {
        var palette = ['#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#2563eb', '#7c3aed', '#db2777', '#6b7280'];
        pop.innerHTML =
          '<div style="font-weight:600;margin-bottom:8px;">文字顏色</div>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">' +
            palette.map(function (hex) {
              return '<button type="button" data-col="' + hex + '" aria-label="顏色 ' + hex + '" style="width:24px;height:24px;border-radius:50%;border:1.5px solid ' + th.border + ';background:' + hex + ';cursor:pointer;"></button>';
            }).join('') +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:6px;">' +
            '<input type="color" id="anki-v33-custom-col" value="#2563eb" aria-label="自訂顏色" style="width:32px;height:28px;border:none;background:transparent;cursor:pointer;" />' +
            '<button type="button" id="anki-v33-apply-col" style="flex:1;padding:5px 8px;border-radius:6px;border:none;background:' + th.accent + ';color:#fff;font-weight:600;cursor:pointer;">套用自訂色</button>' +
          '</div>';
        function applyHex(hex) {
          var res = wrapFieldSelection(ta.value, savedStart, savedEnd, '<span style="color:' + hex + ';">', '</span>');
          setReactInputValue(ta, res.value, res.cursorPos);
          close();
          ta.focus();
        }
        pop.querySelectorAll('[data-col]').forEach(function (sw) {
          sw.onclick = function () { applyHex(sw.getAttribute('data-col')); };
        });
        pop.querySelector('#anki-v33-apply-col').onclick = function () {
          applyHex(pop.querySelector('#anki-v33-custom-col').value || '#2563eb');
        };
      });
    });

    // Link Popover (never uses window.prompt)
    var linkBtn = addToolBtn('<span aria-hidden="true">🔗</span> 連結', '插入超連結 (<a>)', 'anki-v33-pop-trigger', function () {
      var savedStart = ta.selectionStart || 0;
      var savedEnd = ta.selectionEnd || savedStart;
      var selected = (ta.value || '').slice(savedStart, savedEnd).trim();
      openAnchoredPopover(linkBtn, function (pop, th, close) {
        pop.innerHTML =
          '<div style="font-weight:600;margin-bottom:8px;">插入連結</div>' +
          '<div style="display:flex;flex-direction:column;gap:7px;">' +
            '<input type="url" id="anki-v33-link-url" placeholder="https://example.com" style="width:100%;padding:6px 8px;border-radius:6px;border:1px solid ' + th.border + ';background:' + th.bgInput + ';color:' + th.text + ';box-sizing:border-box;" />' +
            '<input type="text" id="anki-v33-link-text" placeholder="顯示文字（選填）" value="' + escapeAttr(selected) + '" style="width:100%;padding:6px 8px;border-radius:6px;border:1px solid ' + th.border + ';background:' + th.bgInput + ';color:' + th.text + ';box-sizing:border-box;" />' +
            '<div id="anki-v33-link-err" style="display:none;color:#ef4444;font-size:11px;"></div>' +
            '<div style="display:flex;justify-content:flex-end;gap:6px;">' +
              '<button type="button" id="anki-v33-link-cancel" style="padding:5px 10px;border-radius:6px;border:1px solid ' + th.border + ';background:' + th.bgBtn + ';color:' + th.text + ';cursor:pointer;">取消</button>' +
              '<button type="button" id="anki-v33-link-ok" style="padding:5px 12px;border-radius:6px;border:none;background:' + th.accent + ';color:#fff;font-weight:600;cursor:pointer;">插入</button>' +
            '</div>' +
          '</div>';
        var urlInp = pop.querySelector('#anki-v33-link-url');
        var txtInp = pop.querySelector('#anki-v33-link-text');
        var errEl = pop.querySelector('#anki-v33-link-err');
        urlInp.focus();
        pop.querySelector('#anki-v33-link-cancel').onclick = close;
        pop.querySelector('#anki-v33-link-ok').onclick = function () {
          var res = insertHtmlLink(ta.value, savedStart, savedEnd, urlInp.value, txtInp.value);
          if (res.error) {
            errEl.textContent = res.error;
            errEl.style.display = 'block';
            return;
          }
          setReactInputValue(ta, res.value, res.cursorPos);
          close();
          ta.focus();
        };
      });
    });

    // Table Popover
    var tblBtn = addToolBtn('<span aria-hidden="true">▦</span> 表格', '插入表格 (<table>)', 'anki-v33-pop-trigger', function () {
      var savedStart = ta.selectionStart || 0;
      var savedEnd = ta.selectionEnd || savedStart;
      openAnchoredPopover(tblBtn, function (pop, th, close) {
        pop.innerHTML =
          '<div style="font-weight:600;margin-bottom:8px;">插入表格</div>' +
          '<div style="display:flex;flex-direction:column;gap:8px;">' +
            '<div style="display:flex;gap:8px;align-items:center;">' +
              '<label style="flex:1;">列數 <input type="number" id="anki-v33-tbl-rows" min="1" max="12" value="3" style="width:56px;padding:4px 6px;border-radius:6px;border:1px solid ' + th.border + ';background:' + th.bgInput + ';color:' + th.text + ';" /></label>' +
              '<label style="flex:1;">欄數 <input type="number" id="anki-v33-tbl-cols" min="1" max="8" value="2" style="width:56px;padding:4px 6px;border-radius:6px;border:1px solid ' + th.border + ';background:' + th.bgInput + ';color:' + th.text + ';" /></label>' +
            '</div>' +
            '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="anki-v33-tbl-head" checked /> 包含標題列 (&lt;thead&gt;)</label>' +
            '<div style="display:flex;justify-content:flex-end;gap:6px;">' +
              '<button type="button" id="anki-v33-tbl-cancel" style="padding:5px 10px;border-radius:6px;border:1px solid ' + th.border + ';background:' + th.bgBtn + ';color:' + th.text + ';cursor:pointer;">取消</button>' +
              '<button type="button" id="anki-v33-tbl-ok" style="padding:5px 12px;border-radius:6px;border:none;background:' + th.accent + ';color:#fff;font-weight:600;cursor:pointer;">插入表格</button>' +
            '</div>' +
          '</div>';
        pop.querySelector('#anki-v33-tbl-cancel').onclick = close;
        pop.querySelector('#anki-v33-tbl-ok').onclick = function () {
          var rows = Number(pop.querySelector('#anki-v33-tbl-rows').value) || 3;
          var cols = Number(pop.querySelector('#anki-v33-tbl-cols').value) || 2;
          var withHeader = pop.querySelector('#anki-v33-tbl-head').checked;
          var html = generateHtmlTable(rows, cols, withHeader);
          var v = ta.value || '';
          var next = v.slice(0, savedStart) + html + v.slice(savedEnd);
          setReactInputValue(ta, next, savedStart + html.length);
          close();
          ta.focus();
        };
      });
    });
  }

  // =========================================================================
  // 3. TAG AUTOCOMPLETE FOR ADD / EDIT / BROWSER TAG INPUTS
  // =========================================================================
  var cachedTagStats = [];
  var lastTagRefreshAt = 0;

  async function refreshTagCache(force) {
    var now = Date.now();
    if (!force && now - lastTagRefreshAt < 4000 && cachedTagStats.length > 0) return cachedTagStats;
    var db = window.__ANKI_DB__;
    if (!db || !db.notes) return cachedTagStats;
    try {
      var notes = await db.notes.toArray();
      var counts = new Map();
      for (var i = 0; i < notes.length; i++) {
        var tags = notes[i] && notes[i].tags;
        if (!Array.isArray(tags)) continue;
        for (var j = 0; j < tags.length; j++) {
          var t = String(tags[j] || '').trim();
          if (!t) continue;
          counts.set(t, (counts.get(t) || 0) + 1);
        }
      }
      cachedTagStats = Array.from(counts.entries()).map(function (kv) {
        return { tag: kv[0], count: kv[1] };
      });
      lastTagRefreshAt = Date.now();
    } catch (e) {}
    return cachedTagStats;
  }

  window.addEventListener('anki:db-changed', function () {
    lastTagRefreshAt = 0;
  });

  function isTagInput(el) {
    if (!el || el.tagName !== 'INPUT') return false;
    var type = String(el.type || 'text').toLowerCase();
    if (type !== 'text' && type !== 'search') return false;
    if (el.closest('#anki-prefs-modal-root, .anki-editor-popover')) return false;
    var ph = String(el.getAttribute('placeholder') || '');
    var parent = el.parentElement;
    var lbl = parent && parent.querySelector('label');
    var lblText = lbl ? String(lbl.textContent || '') : '';
    if (/標籤|Tags/i.test(lblText)) return true;
    if (/例如:\s*醫學|標籤|Tags/i.test(ph) && !/搜尋|search/i.test(ph)) return true;
    return false;
  }

  var activeTagListEl = null;
  function closeTagAutocomplete() {
    if (activeTagListEl && activeTagListEl.parentNode) activeTagListEl.parentNode.removeChild(activeTagListEl);
    activeTagListEl = null;
  }

  function attachTagAutocomplete(input) {
    if (!input || input.dataset.ankiTagAcAttached === '1') return;
    input.dataset.ankiTagAcAttached = '1';
    input.setAttribute('autocomplete', 'off');
    var activeIndex = -1;
    var currentSuggestions = [];

    function renderList() {
      var suggestions = suggestTags(cachedTagStats, input.value, input.selectionStart, 8);
      currentSuggestions = suggestions;
      activeIndex = -1;
      if (!suggestions.length) {
        closeTagAutocomplete();
        return;
      }
      closeTagAutocomplete();
      var rect = input.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      var list = document.createElement('div');
      list.id = 'anki-tag-autocomplete-list';
      list.className = 'anki-tag-ac-dropdown';
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', '標籤建議清單');
      var top = rect.bottom + 4;
      if (top + 220 > window.innerHeight && rect.top > 180) {
        top = Math.max(8, rect.top - Math.min(220, suggestions.length * 38 + 12));
      }
      list.style.left = Math.max(8, rect.left) + 'px';
      list.style.top = top + 'px';
      list.style.width = Math.max(180, Math.min(rect.width, window.innerWidth - 16)) + 'px';

      suggestions.forEach(function (tag, idx) {
        var opt = document.createElement('button');
        opt.type = 'button';
        opt.className = 'anki-tag-ac-item';
        opt.setAttribute('role', 'option');
        opt.setAttribute('aria-selected', 'false');
        opt.dataset.idx = String(idx);
        opt.textContent = '#' + tag;
        opt.onmousedown = function (e) {
          e.preventDefault();
          pickSuggestion(tag);
        };
        list.appendChild(opt);
      });

      document.body.appendChild(list);
      activeTagListEl = list;
    }

    function highlightItem() {
      if (!activeTagListEl) return;
      var items = activeTagListEl.querySelectorAll('.anki-tag-ac-item');
      items.forEach(function (el, idx) {
        var isSel = idx === activeIndex;
        el.classList.toggle('is-active', isSel);
        el.setAttribute('aria-selected', isSel ? 'true' : 'false');
        if (isSel && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
      });
    }

    function pickSuggestion(tag) {
      var res = applyTagSuggestion(input.value, input.selectionStart, tag);
      setReactInputValue(input, res.value, res.cursorPos);
      closeTagAutocomplete();
      input.focus();
    }

    input.addEventListener('focus', function () {
      refreshTagCache(false).then(function () {
        if (document.activeElement === input) renderList();
      });
    });

    input.addEventListener('input', function () {
      renderList();
    });

    input.addEventListener('keydown', function (e) {
      if (!activeTagListEl || !currentSuggestions.length) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activeIndex = (activeIndex + 1) % currentSuggestions.length;
        highlightItem();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        activeIndex = (activeIndex - 1 + currentSuggestions.length) % currentSuggestions.length;
        highlightItem();
      } else if ((e.key === 'Enter' || e.key === 'Tab') && activeIndex >= 0) {
        e.preventDefault();
        pickSuggestion(currentSuggestions[activeIndex]);
      } else if (e.key === 'Escape') {
        closeTagAutocomplete();
      }
    });

    input.addEventListener('blur', function () {
      setTimeout(closeTagAutocomplete, 140);
    });
  }

  // =========================================================================
  // INCREMENTAL DOM SCANNER FOR TOOLBARS & TAG INPUTS
  // =========================================================================
  function scanScope(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var bars = scope.querySelectorAll('.anki-rich-mini-toolbar:not([data-anki-v33-extended="1"])');
    bars.forEach(function (bar) {
      var nextEl = bar.nextElementSibling;
      var ta = (nextEl && nextEl.tagName === 'TEXTAREA') ? nextEl : (bar.parentElement && bar.parentElement.querySelector('textarea'));
      if (ta) enhanceRichToolbar(bar, ta);
    });
    var inputs = scope.querySelectorAll('input:not([data-anki-tag-ac-attached="1"])');
    inputs.forEach(function (inp) {
      if (isTagInput(inp)) attachTagAutocomplete(inp);
    });
  }

  var pendingNodes = new Set();
  var scanTimer = null;
  function flushScan() {
    scanTimer = null;
    var nodes = Array.from(pendingNodes);
    pendingNodes.clear();
    nodes.forEach(function (n) {
      if (!n || !n.isConnected) return;
      if (n.classList && n.classList.contains('anki-rich-mini-toolbar')) {
        var ta = n.nextElementSibling && n.nextElementSibling.tagName === 'TEXTAREA' ? n.nextElementSibling : (n.parentElement && n.parentElement.querySelector('textarea'));
        if (ta) enhanceRichToolbar(n, ta);
      }
      if (n.tagName === 'INPUT' && isTagInput(n)) attachTagAutocomplete(n);
      scanScope(n);
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    scanScope(document);
    var obs = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var added = mutations[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          if (added[j] && added[j].nodeType === 1) pendingNodes.add(added[j]);
        }
      }
      if (pendingNodes.size === 0) return;
      clearTimeout(scanTimer);
      scanTimer = setTimeout(flushScan, 140);
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(function () { scanScope(document); }, 350);
  });

  window.__ANKI_EDITOR_V33__ = {
    DEFAULT_MAX_LONG_EDGE: DEFAULT_MAX_LONG_EDGE,
    DEFAULT_JPEG_QUALITY: DEFAULT_JPEG_QUALITY,
    computeScaledDimensions: computeScaledDimensions,
    hasAlphaTransparency: hasAlphaTransparency,
    chooseCompressedImageSpec: chooseCompressedImageSpec,
    sanitizePastedHtml: sanitizePastedHtml,
    suggestTags: suggestTags,
    applyTagSuggestion: applyTagSuggestion,
    wrapFieldSelection: wrapFieldSelection,
    formatAsHtmlList: formatAsHtmlList,
    insertHtmlLink: insertHtmlLink,
    generateHtmlTable: generateHtmlTable,
    compressImageForCard: compressImageForCard,
    refreshTagCache: refreshTagCache,
    scanScope: scanScope
  };
})();
