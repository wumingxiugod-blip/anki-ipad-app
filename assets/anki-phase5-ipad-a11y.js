// Phase 5 (v23): iPadOS Touch, Apple Pencil Helpers, Clickable Reviewer Scratchpad Button & Accessibility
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
   * Classifies a review-screen swipe gesture into real actions:
   * - 'more'  : left swipe (dx < -85, |dy| < 48)
   * - 'undo'  : right swipe (dx > 85, |dy| < 48, startX > 28 to avoid iOS Safari edge-back conflict)
   * - 'scratchpad' : downward swipe from top of card (dy > 95, |dx| < 48, scrollTop <= 4)
   * Returns null if gesture does not qualify or swipes are disabled.
   */
  function classifyReviewSwipe(input) {
    var d = input || {};
    if (!d.swipesEnabled) return null;
    var dt = Number(d.dt || 0);
    if (dt <= 0 || dt > 480) return null;
    var dx = Number(d.dx || 0);
    var dy = Number(d.dy || 0);
    var startX = Number(d.startX != null ? d.startX : 100);
    var scrollTop = Number(d.scrollTop || 0);

    if (dx < -85 && Math.abs(dy) < 48) return 'more';
    if (dx > 85 && Math.abs(dy) < 48 && startX > 28) return 'undo';
    if (dy > 95 && Math.abs(dx) < 48 && scrollTop <= 4) return 'scratchpad';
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

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      shouldAcceptScratchpadPointer: shouldAcceptScratchpadPointer,
      classifyReviewSwipe: classifyReviewSwipe,
      inferButtonAriaLabel: inferButtonAriaLabel
    };
    return;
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
  // BROWSER RUNTIME: ICON BUTTON AUTO ARIA-LABEL ACCESSIBILITY PATCHER
  // =========================================================================
  function patchIconButtonAriaLabels(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var buttons = scope.querySelectorAll('button');
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      if (btn.getAttribute('aria-label') || btn.getAttribute('aria-labelledby')) continue;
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

    // Prefer placing cleanly inside the reviewer's own top header bar when available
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

  // Also add a convenient "手寫塗鴉" trigger inside the global header toolbar if desired?
  // Reviewer button above covers review screen without cluttering home screen.

  var patchScheduled = false;
  function schedulePhase5Sync() {
    if (patchScheduled) return;
    patchScheduled = true;
    setTimeout(function () {
      patchScheduled = false;
      try {
        patchIconButtonAriaLabels(document);
        syncReviewerScratchpadButton();
      } catch (e) {}
    }, 80);
  }

  document.addEventListener('DOMContentLoaded', function () {
    schedulePhase5Sync();
    var observer = new MutationObserver(schedulePhase5Sync);
    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(schedulePhase5Sync, 350);
  });

  window.__ANKI_PHASE5__ = {
    shouldAcceptScratchpadPointer: shouldAcceptScratchpadPointer,
    classifyReviewSwipe: classifyReviewSwipe,
    inferButtonAriaLabel: inferButtonAriaLabel,
    patchIconButtonAriaLabels: patchIconButtonAriaLabels,
    syncReviewerScratchpadButton: syncReviewerScratchpadButton
  };
})();
