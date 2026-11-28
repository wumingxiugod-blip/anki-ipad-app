(function () {
  'use strict';

  function decodeBasicEntities(str) {
    return String(str || '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/<br\s*\/?>/gi, '\n');
  }

  // Handle Anki Cloze spans inside MathJax/LaTeX expressions cleanly:
  // e.g. \( E = <span class="cloze">[...]</span> \) -> \( E = \textcolor{#3b82f6}{\text{[...]}} \)
  // and on answer side: \( E = <span class="cloze">mc^2</span> \) -> \( E = \textcolor{#3b82f6}{mc^2} \)
  function preprocessClozeInMath(expr) {
    return String(expr || '').replace(
      /<span\b[^>]*class=["'][^"']*cloze[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi,
      function (_m, inner) {
        var stripped = decodeBasicEntities(String(inner || '').replace(/<[^>]+>/g, '')).trim();
        if (!stripped) return '\\textcolor{#3b82f6}{\\text{[...]}}';
        // If it looks like a cloze placeholder [...] or [hint], wrap in \text{}
        if (/^\[.*\]$/.test(stripped)) {
          var safeTxt = stripped.replace(/([\\{}$&#^_%~])/g, '\\$1');
          return '\\textcolor{#3b82f6}{\\text{' + safeTxt + '}}';
        }
        // Otherwise preserve LaTeX expression inside colored highlight
        return '\\textcolor{#3b82f6}{' + stripped + '}';
      }
    );
  }

  function renderExpr(expr, displayMode, katexLib) {
    var k = katexLib || (typeof window !== 'undefined' && window.katex);
    var cleaned = decodeBasicEntities(preprocessClozeInMath(expr)).trim();
    if (!cleaned) return '';
    if (k && typeof k.renderToString === 'function') {
      try {
        return k.renderToString(cleaned, {
          displayMode: !!displayMode,
          throwOnError: false,
          strict: 'ignore',
          trust: false,
          macros: {
            '\\R': '\\mathbb{R}',
            '\\N': '\\mathbb{N}',
            '\\Z': '\\mathbb{Z}',
            '\\Q': '\\mathbb{Q}',
            '\\C': '\\mathbb{C}'
          }
        });
      } catch (e) {
        return '<code class="anki-math-fallback">' + cleaned.replace(/</g, '&lt;') + '</code>';
      }
    }
    return '<code class="anki-math-fallback">' + cleaned.replace(/</g, '&lt;') + '</code>';
  }

  // Split HTML by tags so we only parse math in text segments (or explicit [latex] tags),
  // avoiding accidental matches inside HTML attributes or already-rendered .katex blocks.
  function renderMathInHtml(html, katexLib) {
    var input = String(html == null ? '' : html);
    if (!input) return '';
    // Quick bail-out if no math or chemistry delimiters exist
    if (!/(\\\[|\\\(|\[latex\]|\[\$\]|\[\$\$\]|\$\$|\\ce\{|\\pu\{)/i.test(input)) {
      return input;
    }

    // Protect existing <style>, <code>, <pre>, and already-rendered .katex spans
    var placeholders = [];
    function hold(fragment) {
      var token = '\u0000MATHHOLD' + placeholders.length + '\u0000';
      placeholders.push(fragment);
      return token;
    }

    var work = input.replace(/<(style|code|pre)\b[^>]*>[\s\S]*?<\/\1>/gi, function (m) {
      return hold(m);
    });

    // 1. Official Anki explicit LaTeX tags: [$$]...[/$$], [$]...[/$], [latex]...[/latex]
    work = work.replace(/\[\$\$\]([\s\S]*?)\[\/\$\$\]/gi, function (_m, expr) {
      return hold(renderExpr(expr, true, katexLib));
    });
    work = work.replace(/\[latex\]([\s\S]*?)\[\/latex\]/gi, function (_m, expr) {
      return hold(renderExpr(expr, true, katexLib));
    });
    work = work.replace(/\[\$\]([\s\S]*?)\[\/\$\]/gi, function (_m, expr) {
      return hold(renderExpr(expr, false, katexLib));
    });

    // 2. Display math: \[ ... \] and $$ ... $$
    work = work.replace(/\\\[([\s\S]*?)\\\]/g, function (_m, expr) {
      return hold(renderExpr(expr, true, katexLib));
    });
    work = work.replace(/\$\$([\s\S]+?)\$\$/g, function (_m, expr) {
      return hold(renderExpr(expr, true, katexLib));
    });

    // 3. Inline MathJax: \( ... \)
    work = work.replace(/\\\(([\s\S]*?)\\\)/g, function (_m, expr) {
      return hold(renderExpr(expr, false, katexLib));
    });

    // 4. Bare chemistry/units outside math delimiters: \ce{...} and \pu{...}
    work = work.replace(/\\(ce|pu)\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g, function (full) {
      return hold(renderExpr(full, false, katexLib));
    });

    // Restore protected fragments
    work = work.replace(/\u0000MATHHOLD(\d+)\u0000/g, function (_m, idx) {
      return placeholders[Number(idx)] || '';
    });

    return work;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      renderMathInHtml: renderMathInHtml,
      preprocessClozeInMath: preprocessClozeInMath
    };
    return;
  }

  window.__ANKI_RENDER_MATH__ = function (html) {
    return renderMathInHtml(html, window.katex);
  };
})();
