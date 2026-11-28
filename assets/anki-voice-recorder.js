(function () {
  'use strict';

  var lastFocusedField = null;
  document.addEventListener('focusin', function (e) {
    var el = e.target;
    if (!el) return;
    if (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.type === 'text') || el.isContentEditable) {
      if (!el.closest('#anki-voice-rec-dlg')) {
        lastFocusedField = el;
      }
    }
  });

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

  function pickAudioMimeType() {
    if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
      return { mime: 'audio/webm', ext: 'webm' };
    }
    var candidates = [
      { mime: 'audio/mp4', ext: 'm4a' },
      { mime: 'audio/webm;codecs=opus', ext: 'webm' },
      { mime: 'audio/webm', ext: 'webm' },
      { mime: 'audio/ogg;codecs=opus', ext: 'ogg' }
    ];
    for (var i = 0; i < candidates.length; i++) {
      if (MediaRecorder.isTypeSupported(candidates[i].mime)) return candidates[i];
    }
    return { mime: '', ext: 'webm' };
  }

  function insertSoundTagIntoField(tag) {
    var el = lastFocusedField;
    if (!el || !document.body.contains(el)) return false;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      var start = el.selectionStart != null ? el.selectionStart : el.value.length;
      var end = el.selectionEnd != null ? el.selectionEnd : el.value.length;
      var nextVal = el.value.slice(0, start) + tag + el.value.slice(end);
      var nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value') ||
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      if (el.tagName === 'INPUT') {
        nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      }
      if (nativeSetter && nativeSetter.set) {
        nativeSetter.set.call(el, nextVal);
      } else {
        el.value = nextVal;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    if (el.isContentEditable) {
      el.focus();
      document.execCommand('insertText', false, tag);
      return true;
    }
    return false;
  }

  function openVoiceRecorderModal() {
    var old = document.getElementById('anki-voice-rec-dlg');
    if (old) old.remove();
    var c = theme();

    var ov = document.createElement('div');
    ov.id = 'anki-voice-rec-dlg';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10033;background:rgba(0,0,0,0.62);display:flex;align-items:center;justify-content:center;padding:14px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif;';

    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:440px;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.45);overflow:hidden;';

    win.innerHTML =
      '<div style="padding:10px 14px;background:' + c.bgTitle + ';border-bottom:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;">' +
        '<span style="font-size:13px;font-weight:600;">🎙️ 麥克風錄音（附加至卡片）</span>' +
        '<button type="button" id="vr-x" style="border:none;background:transparent;color:' + c.muted + ';font-size:15px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div style="padding:16px;font-size:13px;display:flex;flex-direction:column;gap:12px;">' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:16px;text-align:center;">' +
          '<div id="vr-timer" style="font-size:28px;font-weight:700;font-family:ui-monospace,Menlo,monospace;margin-bottom:10px;">00:00</div>' +
          '<div style="display:flex;justify-content:center;gap:10px;">' +
            '<button type="button" id="vr-start" style="padding:8px 18px;font-size:13px;font-weight:600;border-radius:6px;border:none;background:#dc2626;color:#fff;cursor:pointer;">● 開始錄音</button>' +
            '<button type="button" id="vr-stop" disabled style="padding:8px 18px;font-size:13px;border-radius:6px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;opacity:0.55;">■ 停止</button>' +
          '</div>' +
        '</div>' +
        '<div id="vr-preview-wrap" style="display:none;background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:10px 12px;">' +
          '<div style="font-size:12px;color:' + c.muted + ';margin-bottom:6px;">試聽錄音檔</div>' +
          '<audio id="vr-audio" controls style="width:100%;height:36px;"></audio>' +
        '</div>' +
        '<div id="vr-status" style="font-size:12px;color:' + c.muted + ';line-height:1.5;">點擊「開始錄音」使用裝置麥克風錄製發音，儲存後會存入本機媒體庫並自動產生 <code>[sound:...]</code> 標籤。</div>' +
      '</div>' +
      '<div style="padding:10px 16px;background:' + c.bgTitle + ';border-top:1px solid ' + c.border + ';display:flex;justify-content:flex-end;gap:8px;">' +
        '<button type="button" id="vr-close" style="padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">關閉</button>' +
        '<button type="button" id="vr-save" disabled style="padding:6px 16px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;opacity:0.55;">存入媒體庫並插入標籤</button>' +
      '</div>';

    ov.appendChild(win);
    document.body.appendChild(ov);

    var mediaStream = null;
    var recorder = null;
    var chunks = [];
    var recordedBlob = null;
    var previewUrl = null;
    var timerHandle = null;
    var seconds = 0;
    var chosen = pickAudioMimeType();

    var timerEl = win.querySelector('#vr-timer');
    var startBtn = win.querySelector('#vr-start');
    var stopBtn = win.querySelector('#vr-stop');
    var saveBtn = win.querySelector('#vr-save');
    var previewWrap = win.querySelector('#vr-preview-wrap');
    var audioEl = win.querySelector('#vr-audio');
    var statusEl = win.querySelector('#vr-status');

    function stopTracks() {
      if (timerHandle) { clearInterval(timerHandle); timerHandle = null; }
      if (mediaStream) {
        mediaStream.getTracks().forEach(function (t) { t.stop(); });
        mediaStream = null;
      }
    }

    function cleanup() {
      stopTracks();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      ov.remove();
    }

    ov.onclick = function (e) { if (e.target === ov) cleanup(); };
    win.querySelector('#vr-x').onclick = cleanup;
    win.querySelector('#vr-close').onclick = cleanup;

    startBtn.onclick = async function () {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        statusEl.style.color = '#ef4444';
        statusEl.textContent = '❌ 此瀏覽器環境不支援麥克風錄音（請確認使用 HTTPS 連線與 Safari/Chrome）。';
        return;
      }
      try {
        chunks = [];
        recordedBlob = null;
        seconds = 0;
        timerEl.textContent = '00:00';
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        recorder = chosen.mime ? new MediaRecorder(mediaStream, { mimeType: chosen.mime }) : new MediaRecorder(mediaStream);
        recorder.ondataavailable = function (ev) {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = function () {
          stopTracks();
          recordedBlob = new Blob(chunks, { type: chosen.mime || 'audio/webm' });
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          previewUrl = URL.createObjectURL(recordedBlob);
          audioEl.src = previewUrl;
          previewWrap.style.display = 'block';
          saveBtn.disabled = false;
          saveBtn.style.opacity = '1';
          startBtn.disabled = false;
          startBtn.style.opacity = '1';
          stopBtn.disabled = true;
          stopBtn.style.opacity = '0.55';
          statusEl.style.color = '#10b981';
          statusEl.textContent = '✅ 錄音完成（' + (recordedBlob.size / 1024).toFixed(1) + ' KB），可先試聽再存入卡片。';
        };
        recorder.start();
        startBtn.disabled = true;
        startBtn.style.opacity = '0.55';
        stopBtn.disabled = false;
        stopBtn.style.opacity = '1';
        saveBtn.disabled = true;
        saveBtn.style.opacity = '0.55';
        statusEl.style.color = c.text;
        statusEl.textContent = '🔴 正在錄音中...';
        timerHandle = setInterval(function () {
          seconds++;
          var mm = String(Math.floor(seconds / 60)).padStart(2, '0');
          var ss = String(seconds % 60).padStart(2, '0');
          timerEl.textContent = mm + ':' + ss;
        }, 1000);
      } catch (err) {
        stopTracks();
        statusEl.style.color = '#ef4444';
        statusEl.textContent = '❌ 無法取得麥克風權限：' + (err && err.message ? err.message : String(err));
      }
    };

    stopBtn.onclick = function () {
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
      }
    };

    saveBtn.onclick = async function () {
      var db = window.__ANKI_DB__;
      if (!db || !recordedBlob) return;
      var fname = 'rec_' + Date.now() + '.' + chosen.ext;
      await db.media.put({ name: fname, blob: recordedBlob, mimeType: recordedBlob.type || 'audio/webm' });
      var tag = '[sound:' + fname + ']';
      var inserted = insertSoundTagIntoField(tag);
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(tag);
        }
      } catch (e) {}
      statusEl.style.color = '#10b981';
      statusEl.textContent = inserted
        ? '✅ 已存入本機媒體庫並自動插入欄位：' + tag
        : '✅ 已存入本機媒體庫並複製標籤 ' + tag + '（請直接貼到卡片正面或背面欄位）。';
      setTimeout(cleanup, 1100);
    };
  }

  window.__ANKI_OPEN_VOICE_RECORDER__ = openVoiceRecorderModal;
})();
