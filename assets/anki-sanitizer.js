(function () {
  'use strict';

  var ADDONS_KEY = 'anki_ipad_addons_v1';

  function isModuleEnabled(id) {
    try {
      var raw = localStorage.getItem(ADDONS_KEY);
      if (!raw) return true;
      var list = JSON.parse(raw);
      if (!Array.isArray(list)) return true;
      var found = list.find(function (a) { return a && a.id === id; });
      return found ? found.enabled !== false : true;
    } catch (e) {
      return true;
    }
  }

  // Fallback sanitizer used in environments without DOMPurify (e.g. Node unit tests)
  function fallbackSanitizeHtml(html) {
    var s = String(html == null ? '' : html);
    // Strip dangerous container tags and their contents
    s = s.replace(/<\s*(script|iframe|object|embed|applet|meta|link|base|form)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
    s = s.replace(/<\s*(script|iframe|object|embed|applet|meta|link|base|form)\b[^>]*\/?>/gi, '');
    // Strip inline event handlers (onclick=, onerror=, onload=, etc.)
    s = s.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    // Neutralize javascript:, vbscript:, and non-image/audio data: URIs in href/src/xlink:href
    s = s.replace(/\b(href|src|xlink:href|action|formaction)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi, function (match, attr, full, dq, sq, bare) {
      var val = (dq != null ? dq : sq != null ? sq : bare || '').trim();
      var cleaned = val.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
      if (/^(javascript|vbscript):/i.test(cleaned)) {
        return attr + '=""';
      }
      if (/^data:/i.test(cleaned) && !/^data:(image\/(png|jpeg|jpg|gif|webp|avif)|audio\/(mpeg|mp3|ogg|wav|webm|mp4|aac));/i.test(cleaned)) {
        return attr + '=""';
      }
      return match;
    });
    return s;
  }

  var PURIFY_CONFIG = {
    USE_PROFILES: { html: true, svg: true, mathMl: true },
    ADD_TAGS: ['audio', 'source', 'ruby', 'rt', 'rp', 'mark', 'kbd', 'details', 'summary', 'input'],
    ADD_ATTR: [
      'controls', 'preload', 'autoplay', 'data-sound', 'data-sound-url', 'data-tts-text', 'data-tts-lang',
      'data-cloze', 'data-io-mask', 'data-io-idx', 'data-expected', 'data-type-field',
      'placeholder', 'autocomplete', 'autocorrect', 'autocapitalize', 'spellcheck',
      'aria-label', 'aria-hidden', 'role', 'tabindex', 'target', 'rel'
    ],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'applet', 'base', 'meta', 'link', 'form'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'oninput', 'onchange', 'onkeydown', 'onkeyup', 'onmouseover', 'onfocus', 'onanimationstart', 'formaction'],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|blob):|data:(?:image\/(?:png|jpeg|jpg|gif|webp|avif)|audio\/(?:mpeg|mp3|ogg|wav|webm|mp4|aac));|[./#]|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i
  };

  function sanitizeCardHtml(html, purifyInstance) {
    var input = String(html == null ? '' : html);
    if (!input) return '';
    var dp = purifyInstance || (typeof window !== 'undefined' && window.DOMPurify);
    if (dp && typeof dp.sanitize === 'function') {
      return dp.sanitize(input, PURIFY_CONFIG);
    }
    return fallbackSanitizeHtml(input);
  }

  function postprocessCardHtml(html) {
    var out = String(html == null ? '' : html);
    // Step 1: Sanitize raw untrusted card HTML FIRST (before trusted KaTeX rendering)
    if (typeof window === 'undefined' || isModuleEnabled('html-sanitizer')) {
      out = sanitizeCardHtml(out);
    }
    // Step 2: Render Math / LaTeX into trusted KaTeX markup
    if (typeof window !== 'undefined' && typeof window.__ANKI_RENDER_MATH__ === 'function' && isModuleEnabled('math-latex')) {
      out = window.__ANKI_RENDER_MATH__(out);
    }
    return out;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      sanitizeCardHtml: sanitizeCardHtml,
      fallbackSanitizeHtml: fallbackSanitizeHtml,
      PURIFY_CONFIG: PURIFY_CONFIG
    };
    return;
  }

  window.__ANKI_SANITIZE_HTML__ = sanitizeCardHtml;
  window.__ANKI_POSTPROCESS_CARD_HTML__ = postprocessCardHtml;
})();
