// Phase 5 (v23/v24): iPadOS Touch, Apple Pencil Helpers, Swipe Guards, Clickable Reviewer Scratchpad Button & Incremental Accessibility
(function () {
  'use strict';

  // =========================================================================
  // PURE HELPERS (Testable in Node.js via module.exports)
  // =========================================================================

  /**
   * Decides whether a pointer event should draw on the Apple Pencil scratchpad.
   * - Always allows pen & mouse.
   * - In penOnly / palmReject mode:
   *   - Rejects touch when penOnly is active OR a pen has been detected in this session.
   *   - Rejects broad palm contacts (width > 34px or height > 34px) even in finger+pen mode.
   */
  function shouldAcceptScratchpadPointer(ev, state) {
    if (!ev || typeof ev !== 'object') return false;
    var st = state || {};
    var pType = String(ev.pointerType || 'mouse').toLowerCase();
    if (pType === 'pen') return true;
    if (pType === 'mouse') return true;
    if (pType === 'touch') {
      if (st.penOnly) return false;
      var w = Number(ev.width || 0);
      var h = Number(ev.height || 0);
      if (st.palmReject !== false && (w > 34 || h > 34)) return false;
      return true;
    }
    return true;
  }

  /**
   * Maps scratchpad stroke colors onto high-contrast dark/saturated ink suitable
   * for opaque white PNG exports (so white/light strokes remain visible in light theme and Desktop Anki).
   */
  function mapStrokeColorForWhiteBg(hex, isHighlighter) {
    var key = String(hex || '').trim().toLowerCase();
    var map = {
      '#ffffff': '#111827',
      '#fff': '#111827',
      '#60a5fa': '#1d4ed8',
      '#f87171': '#dc2626',
      '#34d399': '#047857',
      '#fbbf24': isHighlighter ? '#eab308' : '#b45309',
      '#fde047': isHighlighter ? '#eab308' : '#a16207',
      '#111827': '#111827'
    };
    if (map[key]) return map[key];
    // Generic luminance fallback for arbitrary #rrggbb hex
    var m = key.match(/^#([0-9a-f]{6})$/);
    if (m) {
      var r = parseInt(m[1].slice(0, 2), 16);
      var g = parseInt(m[1].slice(2, 4), 16);
      var b = parseInt(m[1].slice(4, 6), 16);
      var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (lum > 0.78 && !isHighlighter) {
        return '#1f2937';
      }
    }
    return hex || '#111827';
  }

  /**
   * Pure predicate determining whether a swipe touchstart target (or ancestor chain)
   * should block review swipe gestures (Q5):
   * - Editable controls: INPUT, TEXTAREA, SELECT, contentEditable
   * - Drawing canvas: CANVAS
   * - Horizontally scrollable elements (wide tables, code blocks, wide math formulas,
   *   or any element with horizontal scroll overflow).
   */
  function shouldIgnoreSwipeStartTarget(targetInfo) {
    if (!targetInfo) return false;
    var chain = Array.isArray(targetInfo) ? targetInfo : [targetInfo];
    for (var i = 0; i < chain.length; i++) {
      var node = chain[i];
      if (!node || typeof node !== 'object') continue;
      var tag = String(node.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'CANVAS') return true;
      if (node.isContentEditable) return true;
      var cls = String(node.className || '');
      var scrollW = Number(node.scrollWidth || 0);
      var clientW = Number(node.clientWidth || 0);
      var ovX = String(node.overflowX || '').toLowerCase();
      var hasHorizOverflow = clientW > 0 && scrollW > clientW + 2;
      if (hasHorizOverflow && (ovX === 'auto' || ovX === 'scroll' || ovX === 'overlay')) {
        return true;
      }
      if ((tag === 'TABLE' || tag === 'PRE' || tag === 'CODE' || /\bkatex(?:-display)?\b/.test(cls)) && hasHorizOverflow) {
        return true;
      }
    }
    return false;
  }

  /**
   * Classifies a review-screen swipe gesture into real actions (Q5 hardened):
   * - Rejects when swipes disabled, multi-touch, or touch started on blocked target.
   * - Enforces minimum displacement AND axis-dominance angle ratio (>= 2.2:1, ~24 deg max tilt).
   * - 'more'       : left swipe (dx <= -85, |dy| <= 48, |dx| >= |dy| * 2.2)
   * - 'undo'       : right swipe (dx >= 85, |dy| <= 48, |dx| >= |dy| * 2.2, startX > 28)
   * - 'scratchpad' : downward swipe from top of card (dy >= 95, |dx| <= 48, dy >= |dx| * 2.2, scrollTop <= 4)
   */
  function classifyReviewSwipe(input) {
    var d = input || {};
    if (!d.swipesEnabled) return null;
    if (d.isMultiTouch) return null;
    if (d.isBlockedTarget) return null;
    var dt = Number(d.dt || 0);
    if (dt <= 0 || dt > 480) return null;
    var dx = Number(d.dx || 0);
    var dy = Number(d.dy || 0);
    var absDx = Math.abs(dx);
    var absDy = Math.abs(dy);
    var startX = Number(d.startX != null ? d.startX : 100);
    var scrollTop = Number(d.scrollTop || 0);
    var ANGLE_RATIO = 2.2;

    if (dx <= -85 && absDy <= 48 && absDx >= absDy * ANGLE_RATIO) return 'more';
    if (dx >= 85 && absDy <= 48 && absDx >= absDy * ANGLE_RATIO && startX > 28) return 'undo';
    if (dy >= 95 && absDx <= 48 && dy >= absDx * ANGLE_RATIO && scrollTop <= 4) return 'scratchpad';
    return null;
  }

  /**
   * Infers a meaningful Traditional Chinese aria-label for icon-only / symbol-only buttons.
   */
  function inferButtonAriaLabel(info) {
    if (!info) return null;
    if (info.ariaLabel && String(info.ariaLabel).trim()) return null;
    var title = String(info.title || '').trim();
    if (title) return title;
    var text = String(info.text || '').trim();
    if (text && !/^[✕×✖✘✗+−\-⚙☰≡⋮⋯←→↑↓◀▶🔊🔈🎵✏✏️🖍🖌🗑↻↺↩↪★☆⚑⚐?ⓘℹ🔍🔎]+$/.test(text)) {
      return null; // Already has readable text label
    }
    var id = String(info.id || '').toLowerCase();
    var cls = String(info.className || '').toLowerCase();

    if (/^[✕×✖✘✗]$/.test(text) || /close|dismiss|-x$/.test(id)) return '關閉視窗';
    if (text === '⚙' || /gear|setting|pref|opt/.test(id + ' ' + cls)) return '設定選項';
    if (text === '←' || /back|prev/.test(id)) return '返回上一頁';
    if (text === '→' || /next/.test(id)) return '下一步';
    if (text === '+' || /add|create/.test(id)) return '新增';
    if (text === '−' || text === '-') return '減少';
    if (text === '🔊' || text === '🔈' || /sound|audio|tts/.test(cls + ' ' + id)) return '播放語音';
    if (text === '🗑' || /del|trash|remove/.test(id + ' ' + cls)) return '刪除';
    if (text === '↩' || /undo/.test(id + ' ' + cls)) return '復原';
    if (text === '⋯' || text === '⋮' || text === '☰' || /more|menu/.test(id + ' ' + cls)) return '更多選項';
    if (text === '🔍' || text === '🔎' || /search/.test(id + ' ' + cls)) return '搜尋';
    if (text === '?' || /help|info/.test(id)) return '說明';
    if (info.hasSvg) {
      if (/sun|moon|theme|dark|light/.test(id + ' ' + cls)) return '切換深淺色主題';
      if (/edit|pen|pencil/.test(id + ' ' + cls)) return '編輯';
      if (/flag/.test(id + ' ' + cls)) return '標記旗標';
      if (/star|fav/.test(id + ' ' + cls)) return '標記星號';
      if (/close|x-mark|times/.test(id + ' ' + cls)) return '關閉';
      return '操作按鈕';
    }
    return null;
  }

  /**
   * Collects only unchecked button elements from a batch of newly added DOM nodes (Q6),
   * avoiding full-document querySelectorAll scans on large lists such as Card Browser.
   */
  function collectButtonsFromAddedNodes(addedNodes) {
    var out = [];
    var seen = new Set();
    var list = addedNodes ? Array.from(addedNodes) : [];
    for (var i = 0; i < list.length; i++) {
      var node = list[i];
      if (!node || node.nodeType !== 1) continue;
      if (node.tagName === 'BUTTON' && !seen.has(node)) {
        seen.add(node);
        out.push(node);
      }
      if (typeof node.querySelectorAll === 'function') {
        var nested = node.querySelectorAll('button');
        for (var j = 0; j < nested.length; j++) {
          if (!seen.has(nested[j])) {
            seen.add(nested[j]);
            out.push(nested[j]);
          }
        }
      }
    }
    return out;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      shouldAcceptScratchpadPointer: shouldAcceptScratchpadPointer,
      mapStrokeColorForWhiteBg: mapStrokeColorForWhiteBg,
      shouldIgnoreSwipeStartTarget: shouldIgnoreSwipeStartTarget,
      classifyReviewSwipe: classifyReviewSwipe,
      inferButtonAriaLabel: inferButtonAriaLabel,
      collectButtonsFromAddedNodes: collectButtonsFromAddedNodes
    };
    return;
  }

  // =========================================================================
  // BROWSER RUNTIME: SWIPE TARGET BLOCKER CHECK (Q5)
  // =========================================================================
  function isSwipeStartBlocked(targetEl) {
    if (!targetEl || targetEl.nodeType !== 1) return false;
    var chain = [];
    var cur = targetEl;
    var depth = 0;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 14) {
      var ovX = '';
      try {
        ovX = window.getComputedStyle(cur).overflowX || '';
      } catch (e) {}
      chain.push({
        tagName: cur.tagName,
        isContentEditable: Boolean(cur.isContentEditable),
        className: typeof cur.className === 'string' ? cur.className : '',
        scrollWidth: cur.scrollWidth || 0,
        clientWidth: cur.clientWidth || 0,
        overflowX: ovX
      });
      cur = cur.parentElement;
      depth++;
    }
    return shouldIgnoreSwipeStartTarget(chain);
  }

  // =========================================================================
  // BROWSER RUNTIME: TRACK LAST FOCUSED EDITOR FIELD (FOR SCRATCHPAD INSERT)
  // =========================================================================
  window.__ANKI_LAST_EDIT_FIELD__ = null;

  document.addEventListener('focusin', function (e) {
    var el = e && e.target;
    if (!el || el.nodeType !== 1) return;
    if (el.closest && el.closest('#anki-scratchpad-layer')) return;
    var tag = el.tagName;
    if (
      tag === 'TEXTAREA' ||
      el.isContentEditable ||
      (tag === 'INPUT' && (!el.type || /^(text|search)$/i.test(el.type)))
    ) {
      window.__ANKI_LAST_EDIT_FIELD__ = el;
    }
  }, true);

  // =========================================================================
  // BROWSER RUNTIME: INCREMENTAL DEBOUNCED ICON ARIA-LABEL PATCHER (Q6)
  // =========================================================================
  function patchSingleButton(btn) {
    if (!btn || btn.nodeType !== 1) return;
    if (btn.dataset && btn.dataset.ankiA11yChecked === '1') return;
    if (btn.dataset) btn.dataset.ankiA11yChecked = '1';
    if (btn.getAttribute('aria-label') || btn.getAttribute('aria-labelledby')) return;
    var label = inferButtonAriaLabel({
      ariaLabel: btn.getAttribute('aria-label'),
      title: btn.getAttribute('title'),
      text: btn.textContent,
      id: btn.id,
      className: typeof btn.className === 'string' ? btn.className : '',
      hasSvg: Boolean(btn.querySelector('svg'))
    });
    if (label) {
      btn.setAttribute('aria-label', label);
    }
  }

  function patchIconButtonAriaLabels(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var buttons = scope.querySelectorAll('button:not([data-anki-a11y-checked="1"])');
    for (var i = 0; i < buttons.length; i++) {
      patchSingleButton(buttons[i]);
    }
  }

  // =========================================================================
  // BROWSER RUNTIME: CLICKABLE REVIEWER SCRATCHPAD BUTTON (NO KEYBOARD NEEDED)
  // =========================================================================
  function syncReviewerScratchpadButton() {
    var reviewMain = document.querySelector('.anki-native-review-main');
    var existing = document.getElementById('anki-reviewer-scratchpad-btn');

    if (!reviewMain) {
      if (existing) existing.remove();
      return;
    }

    if (!existing) {
      existing = document.createElement('button');
      existing.id = 'anki-reviewer-scratchpad-btn';
      existing.type = 'button';
      existing.setAttribute('aria-label', '開啟手寫塗鴉板');
      existing.title = '開啟 Apple Pencil 手寫塗鴉板 (快捷鍵 W)';
      existing.innerHTML = '<span aria-hidden="true">✏️</span><span>塗鴉板</span>';
      existing.onclick = function () {
        if (typeof window.__ANKI_TOGGLE_SCRATCHPAD__ === 'function') {
          window.__ANKI_TOGGLE_SCRATCHPAD__();
        }
      };
    }

    var reviewHeader = reviewMain.parentElement && reviewMain.parentElement.querySelector('header');
    if (reviewHeader && reviewHeader.lastElementChild) {
      if (existing.parentElement !== reviewHeader.lastElementChild) {
        existing.classList.remove('anki-scratchpad-floating');
        reviewHeader.lastElementChild.insertBefore(existing, reviewHeader.lastElementChild.firstChild);
      }
    } else {
      existing.classList.add('anki-scratchpad-floating');
      if (existing.parentElement !== document.body) {
        document.body.appendChild(existing);
      }
    }
  }

  // Incremental trailing debounce queue (Q6): only inspects newly added nodes, never scans whole DOM repeatedly
  var pendingAddedNodes = new Set();
  var debounceTimer = null;
  var needReviewBtnSync = false;

  function flushPendingPhase5Work() {
    debounceTimer = null;
    var batch = Array.from(pendingAddedNodes);
    pendingAddedNodes.clear();
    var syncBtn = needReviewBtnSync;
    needReviewBtnSync = false;

    var runWork = function () {
      try {
        var connected = batch.filter(function (n) { return n && n.isConnected; });
        if (connected.length > 0) {
          var buttons = collectButtonsFromAddedNodes(connected);
          for (var i = 0; i < buttons.length; i++) {
            patchSingleButton(buttons[i]);
          }
        }
        if (syncBtn) {
          syncReviewerScratchpadButton();
        }
      } catch (e) {}
    };

    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(runWork, { timeout: 240 });
    } else {
      runWork();
    }
  }

  function onDomMutations(mutations) {
    for (var i = 0; i < mutations.length; i++) {
      var m = mutations[i];
      if (m.addedNodes && m.addedNodes.length) {
        for (var j = 0; j < m.addedNodes.length; j++) {
          var n = m.addedNodes[j];
          if (n && n.nodeType === 1) {
            pendingAddedNodes.add(n);
            needReviewBtnSync = true;
          }
        }
      }
      if (m.removedNodes && m.removedNodes.length) {
        needReviewBtnSync = true;
      }
    }
    if (pendingAddedNodes.size === 0 && !needReviewBtnSync) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flushPendingPhase5Work, 180);
  }

  document.addEventListener('DOMContentLoaded', function () {
    patchIconButtonAriaLabels(document);
    syncReviewerScratchpadButton();
    var observer = new MutationObserver(onDomMutations);
    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(function () {
      patchIconButtonAriaLabels(document);
      syncReviewerScratchpadButton();
    }, 400);
  });

  window.__ANKI_PHASE5__ = {
    shouldAcceptScratchpadPointer: shouldAcceptScratchpadPointer,
    mapStrokeColorForWhiteBg: mapStrokeColorForWhiteBg,
    shouldIgnoreSwipeStartTarget: shouldIgnoreSwipeStartTarget,
    isSwipeStartBlocked: isSwipeStartBlocked,
    classifyReviewSwipe: classifyReviewSwipe,
    inferButtonAriaLabel: inferButtonAriaLabel,
    collectButtonsFromAddedNodes: collectButtonsFromAddedNodes,
    patchIconButtonAriaLabels: patchIconButtonAriaLabels,
    syncReviewerScratchpadButton: syncReviewerScratchpadButton
  };
})();
