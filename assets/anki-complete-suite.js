(function () {
  'use strict';

  // =========================================================================
  // 1. FAITHFUL v3 SCHEDULER + FSRS-6 (W[0..20]) + EASY DAYS + SM-2 ENGINE
  // =========================================================================
  var FSRS_STATE_KEY = 'anki_ipad_fsrs_state_v1';
  var DECK_OPTS_KEY = 'anki_ipad_deck_options_v1';
  // Official Anki 25.x FSRS-6 default 21 parameters
  var DEFAULT_W = [
    0.212, 1.2931, 2.3065, 8.2956,
    6.4133, 0.8334, 3.0194, 0.001,
    1.8722, 0.1666, 0.796, 1.4835,
    0.0614, 0.2629, 1.6483, 0.6014,
    1.8729, 0.5425, 0.0912, 0.0658,
    0.1542
  ];
  var W = DEFAULT_W.slice();

  // Lossless migration from legacy FSRS-5 (19 params) to FSRS-6 (21 params):
  // w[19]=0 preserves FSRS-5 short-term stability; w[20]=0.5 preserves decay=-0.5 & factor=19/81.
  function migrateWeightsToFsrs6(arr) {
    if (!Array.isArray(arr)) return DEFAULT_W.slice();
    if (arr.length === 21 && arr.every(function (v) { return isFinite(Number(v)); })) {
      return arr.map(Number);
    }
    if (arr.length === 19 && arr.every(function (v) { return isFinite(Number(v)); })) {
      return arr.map(Number).concat([0.0, 0.5]);
    }
    return DEFAULT_W.slice();
  }

  function fsrsDecayFactor(w) {
    var wt = Array.isArray(w) && (w.length === 21 || w.length === 19) ? migrateWeightsToFsrs6(w) : W;
    var p20 = Math.max(0.05, Math.min(0.8, Number(wt[20] != null ? wt[20] : 0.1542)));
    var decay = -p20;
    var factor = Math.pow(0.9, -1 / p20) - 1;
    return { decay: decay, factor: factor };
  }

  function resolveWeights(did) {
    if (typeof window !== 'undefined' && typeof window.__ANKI_FSRS_GET_WEIGHTS__ === 'function') {
      var cw = window.__ANKI_FSRS_GET_WEIGHTS__(did);
      if (Array.isArray(cw) && (cw.length === 21 || cw.length === 19)) return migrateWeightsToFsrs6(cw);
    }
    return DEFAULT_W.slice();
  }

  function loadFsrsMap() {
    if (typeof window !== 'undefined' && window.__ANKI_STORE__ && window.__ANKI_STORE__.getFsrsState) {
      return window.__ANKI_STORE__.getFsrsState() || {};
    }
    try { return JSON.parse(localStorage.getItem(FSRS_STATE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveFsrsMap(map) {
    if (typeof window !== 'undefined' && window.__ANKI_STORE__ && window.__ANKI_STORE__.setFsrsState) {
      window.__ANKI_STORE__.setFsrsState(map || {});
      return;
    }
    try { localStorage.setItem(FSRS_STATE_KEY, JSON.stringify(map)); } catch (e) {}
  }

  function getStudyDayStartSec(nowMs, nextDayStartsAt) {
    var ts = Number(nowMs) || Date.now();
    var cutoffHour = Math.max(0, Math.min(23, Number(nextDayStartsAt != null ? nextDayStartsAt : 4)));
    var d = new Date(ts);
    var dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), cutoffHour, 0, 0, 0);
    if (ts < dayStart.getTime()) {
      dayStart.setDate(dayStart.getDate() - 1);
    }
    return Math.floor(dayStart.getTime() / 1000);
  }

  function getStudyDayDiff(curMs, prevMs, nextDayStartsAt) {
    var curStart = getStudyDayStartSec(curMs, nextDayStartsAt);
    var prevStart = getStudyDayStartSec(prevMs, nextDayStartsAt);
    if (curStart <= prevStart) return 0;
    return Math.max(0, Math.round((curStart - prevStart) / 86400));
  }

  function parseLearningStepsSec(stepsStr, fallbackSec) {
    var fb = Array.isArray(fallbackSec) && fallbackSec.length ? fallbackSec.slice() : [60, 600];
    var raw = String(stepsStr || '').trim();
    if (!raw) return fb;
    var parts = raw.split(/\s+/).filter(Boolean);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var m = parts[i].match(/^([0-9]+(?:\.[0-9]+)?)(s|m|h|d)?$/i);
      if (!m) continue;
      var val = parseFloat(m[1]);
      var unit = (m[2] || 'm').toLowerCase();
      if (!isFinite(val) || val <= 0) continue;
      if (unit === 's') out.push(Math.max(1, Math.round(val)));
      else if (unit === 'm') out.push(Math.max(1, Math.round(val * 60)));
      else if (unit === 'h') out.push(Math.max(1, Math.round(val * 3600)));
      else if (unit === 'd') out.push(Math.max(1, Math.round(val * 86400)));
    }
    return out.length ? out : fb;
  }

  function applyIntervalFuzz(ivlDays, maxIvl, randFn) {
    var ivl = Math.max(1, Math.round(Number(ivlDays) || 1));
    var cap = Math.max(1, Number(maxIvl) || 36500);
    if (ivl < 3) return Math.min(cap, ivl);
    var delta;
    if (ivl < 7) delta = 1;
    else if (ivl < 20) delta = Math.max(1, Math.round(ivl * 0.15));
    else delta = Math.max(1, Math.round(ivl * 0.05));
    var r = typeof randFn === 'function' ? randFn() : Math.random();
    var minIvl = Math.max(2, ivl - delta);
    var maxOut = Math.min(cap, ivl + delta);
    if (maxOut <= minIvl) return Math.min(cap, ivl);
    return Math.min(cap, Math.max(1, Math.round(minIvl + r * (maxOut - minIvl))));
  }

  // Easy Days (Anki 25.x): easyDays is a 7-number array [Mon, Tue, Wed, Thu, Fri, Sat, Sun] in [0..1]
  // Shifts due interval within a small window away from reduced/minimum days (mult < 1)
  function applyEasyDays(ivlDays, dayStartSec, easyDays, maxIvl) {
    var ivl = Math.max(1, Math.round(Number(ivlDays) || 1));
    var cap = Math.max(1, Number(maxIvl) || 36500);
    if (ivl < 3 || !Array.isArray(easyDays) || easyDays.length !== 7) return Math.min(cap, ivl);
    var hasEasyDay = easyDays.some(function (m) { return Number(m) < 0.99; });
    if (!hasEasyDay) return Math.min(cap, ivl);

    function weekdayMon0(daysAhead) {
      var d = new Date((dayStartSec + daysAhead * 86400 + 43200) * 1000);
      return (d.getDay() + 6) % 7; // Mon=0 .. Sun=6
    }

    var targetMult = Number(easyDays[weekdayMon0(ivl)]);
    if (!isFinite(targetMult)) targetMult = 1;
    if (targetMult >= 0.99) return Math.min(cap, ivl);

    var maxShift = Math.min(3, Math.max(1, Math.round(ivl * 0.15)));
    var bestIvl = ivl;
    var bestMult = targetMult;
    var bestDist = 0;

    for (var shift = 1; shift <= maxShift; shift++) {
      var candidates = [ivl + shift, ivl - shift];
      for (var cIdx = 0; cIdx < candidates.length; cIdx++) {
        var cand = candidates[cIdx];
        if (cand < 2 || cand > cap) continue;
        var cm = Number(easyDays[weekdayMon0(cand)]);
        if (!isFinite(cm)) cm = 1;
        if (cm > bestMult + 0.01 || (Math.abs(cm - bestMult) <= 0.01 && shift < bestDist)) {
          bestMult = cm;
          bestIvl = cand;
          bestDist = shift;
        }
      }
      if (bestMult >= 0.99) break;
    }
    return Math.min(cap, Math.max(1, bestIvl));
  }

  function normalizeEasyDays(raw) {
    if (!Array.isArray(raw) || raw.length !== 7) return [1, 1, 1, 1, 1, 1, 1];
    return raw.map(function (v) {
      var n = Number(v);
      return isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
    });
  }

  function getDeckOptions(did, overrideOpts) {
    var o = {};
    if (overrideOpts && typeof overrideOpts === 'object') {
      o = overrideOpts;
    } else {
      try {
        var all = (typeof window !== 'undefined' && window.__ANKI_STORE__ && window.__ANKI_STORE__.getDeckOptionsMap)
          ? window.__ANKI_STORE__.getDeckOptionsMap()
          : (JSON.parse(localStorage.getItem(DECK_OPTS_KEY) || '{}') || {});
        o = all[String(did)] || all['default'] || {};
      } catch (e) { o = {}; }
    }
    var rawRet = o.fsrsRetention != null ? Number(o.fsrsRetention) : (o.desiredRetention != null ? Number(o.desiredRetention) * 100 : 90);
    if (rawRet > 0 && rawRet < 1.5) rawRet = rawRet * 100;
    var revLimitRaw = o.reviewsPerDay != null ? o.reviewsPerDay : (o.revPerDay != null ? o.revPerDay : 200);
    var revLimit = Math.max(0, Number(revLimitRaw));
    var buryRev = o.buryReviewSiblings != null ? Boolean(o.buryReviewSiblings) : (o.buryRevSiblings !== false);
    var nro = o.newReviewOrder;
    if (nro !== 'new_first' && nro !== 'review_first' && nro !== 'mix') nro = 'mix';
    return {
      fsrsEnabled: o.fsrsEnabled !== false,
      fsrsRetention: Math.max(70, Math.min(97, isFinite(rawRet) ? rawRet : 90)) / 100,
      maxInterval: Math.max(1, Number(o.maxInterval) || 36500),
      learningSteps: String(o.learningSteps || '1m 10m'),
      relearningSteps: String(o.relearningSteps || '10m'),
      newPerDay: Math.max(0, Number(o.newPerDay != null ? o.newPerDay : 20)),
      revPerDay: revLimit,
      reviewsPerDay: revLimit,
      newIgnoreReviewLimit: Boolean(o.newIgnoreReviewLimit),
      graduatingInterval: Math.max(1, Number(o.graduatingInterval) || 1),
      easyInterval: Math.max(1, Number(o.easyInterval) || 4),
      insertionOrder: o.insertionOrder === 'random' ? 'random' : 'sequential',
      startingEase: Math.max(1.3, Number(o.startingEase) || 2.5),
      intervalModifier: Math.max(0.2, Math.min(3.0, Number(o.intervalModifier) || 1.0)),
      hardIntervalFactor: Math.max(0.5, Math.min(2.0, Number(o.hardIntervalFactor) || 1.2)),
      easyBonus: Math.max(1.0, Math.min(3.0, Number(o.easyBonus) || 1.3)),
      newIntervalAfterLapse: Math.max(0, Math.min(1.0, Number(o.newIntervalAfterLapse) || 0)),
      leechThreshold: Math.max(1, Number(o.leechThreshold) || 8),
      leechAction: o.leechAction === 'tag' ? 'tag' : 'suspend',
      buryNewSiblings: o.buryNewSiblings !== false,
      buryRevSiblings: buryRev,
      buryReviewSiblings: buryRev,
      buryInterdaySiblings: Boolean(o.buryInterdaySiblings),
      newReviewOrder: nro,
      newGatherOrder: String(o.newGatherOrder || 'deck'),
      newSortOrder: String(o.newSortOrder || 'gather_order'),
      reviewSortOrder: String(o.reviewSortOrder || 'due'),
      easyDays: normalizeEasyDays(o.easyDays),
      enableFuzz: o.enableFuzz !== false,
      nextDayStartsAt: o.nextDayStartsAt != null ? Number(o.nextDayStartsAt) : ((typeof window !== 'undefined' && window.__ANKI_PREFS__ && window.__ANKI_PREFS__.nextDayStartsAt != null) ? Number(window.__ANKI_PREFS__.nextDayStartsAt) : 4)
    };
  }

  var S_MIN = 0.001;
  var S_MAX = 36500;
  function clampD(d) { return Math.max(1, Math.min(10, d)); }
  function clampS(s) { return Math.max(S_MIN, Math.min(S_MAX, s)); }
  function resolveWArg(w) {
    if (Array.isArray(w) && (w.length === 21 || w.length === 19)) return migrateWeightsToFsrs6(w);
    return W;
  }
  function rawInitD(g, w) {
    var wt = resolveWArg(w);
    return wt[4] - Math.exp(wt[5] * (g - 1)) + 1;
  }
  function initD(g, w) {
    return clampD(rawInitD(g, w));
  }
  function initS(g, w) {
    var wt = resolveWArg(w);
    return clampS(wt[g - 1]);
  }
  function retrievability(elapsedDays, s, w) {
    if (s <= 0) return 0;
    var df = fsrsDecayFactor(w);
    return Math.pow(1 + df.factor * (Math.max(0, elapsedDays) / s), df.decay);
  }
  function nextIntervalDays(s, retention, maxIvl, w) {
    var df = fsrsDecayFactor(w);
    var ivl = (s / df.factor) * (Math.pow(retention, 1 / df.decay) - 1);
    return Math.min(maxIvl, Math.max(1, Math.round(ivl)));
  }
  function nextD(d, g, w) {
    var wt = resolveWArg(w);
    var d0 = rawInitD(4, wt); // D2: unclamped init_difficulty(4) for mean reversion
    var delta = -wt[6] * (g - 3);
    var next = d + delta * ((10 - d) / 9);
    return clampD(wt[7] * d0 + (1 - wt[7]) * next);
  }
  function nextRecallS(d, s, r, g, w) {
    var wt = resolveWArg(w);
    var hardPenalty = g === 2 ? wt[15] : 1;
    var easyBonus = g === 4 ? wt[16] : 1;
    var mult = Math.exp(wt[8]) * (11 - d) * Math.pow(s, -wt[9]) * (Math.exp((1 - r) * wt[10]) - 1) * hardPenalty * easyBonus;
    return clampS(s * (1 + mult));
  }
  function nextForgetS(d, s, r, w) {
    var wt = resolveWArg(w);
    var raw = clampS(wt[11] * Math.pow(d, -wt[12]) * (Math.pow(s + 1, wt[13]) - 1) * Math.exp((1 - r) * wt[14]));
    var cap = s / Math.exp((wt[17] || 0) * (wt[18] || 0)); // D5a: enable_short_term=true upper cap
    return clampS(Math.min(raw, cap));
  }
  // Official FSRS-6 same-day short-term stability update using W[17], W[18], W[19]
  // Note: when migrated from 19-param FSRS-5, W[19]=0 so Math.pow(s, 0) === 1.
  function nextShortTermS(s, g, w) {
    var wt = resolveWArg(w);
    var sinc = Math.exp(wt[17] * (g - 3 + wt[18])) * Math.pow(clampS(s), -(wt[19] || 0));
    if (g >= 2) sinc = Math.max(1, sinc); // D3: Hard/Good/Easy never decrease same-day S, regardless of w[19]
    return clampS(s * sinc);
  }

  function defaultFmtDur(sec) {
    if (sec < 60) return '< 1 分鐘';
    var m = Math.round(sec / 60);
    if (m < 60) return m + ' 分鐘';
    var h = Math.round(m / 60);
    if (h < 24) return h + ' 小時';
    var d = Math.round(h / 24);
    if (d < 30) return d + ' 天';
    var mo = Math.round(d / 30);
    return mo < 12 ? mo + ' 個月' : (d / 365).toFixed(1) + ' 年';
  }

  function computeHardStepSec(stepsSec, currentStepIdx) {
    if (!stepsSec.length) return 360;
    if (currentStepIdx === 0) {
      if (stepsSec.length === 1) return Math.round(stepsSec[0] * 1.5);
      return Math.round((stepsSec[0] + stepsSec[1]) / 2);
    }
    return stepsSec[Math.min(currentStepIdx, stepsSec.length - 1)];
  }

  function decodeStepIndex(card, stepsLen) {
    if (card.queue === 0) return 0;
    var rawLeft = Number(card.left || 0);
    var rem = rawLeft >= 1000 ? (rawLeft % 1000) : rawLeft;
    if (rem <= 0 || rem > stepsLen) return 0;
    return Math.max(0, stepsLen - rem);
  }

  function encodeLeft(remainingSteps) {
    var rem = Math.max(1, Math.min(99, Math.floor(remainingSteps)));
    return 1000 + rem;
  }

  function fsrsScheduleCard(card, formatDurFn, overrideOpts) {
    var opts = getDeckOptions(card.odid != null ? card.odid : card.did, overrideOpts);
    if (!opts.fsrsEnabled) return null;
    W = (overrideOpts && Array.isArray(overrideOpts.weights) && (overrideOpts.weights.length === 21 || overrideOpts.weights.length === 19))
      ? migrateWeightsToFsrs6(overrideOpts.weights)
      : resolveWeights(card.odid != null ? card.odid : card.did);

    var nowMs = (overrideOpts && overrideOpts.nowMs) ? Number(overrideOpts.nowMs) : Date.now();
    var nowSec = Math.floor(nowMs / 1000);
    var dayStartSec = getStudyDayStartSec(nowMs, opts.nextDayStartsAt);
    var map = (overrideOpts && overrideOpts.fsrsMap) ? overrideOpts.fsrsMap : loadFsrsMap();
    var st = map[String(card.id)];
    var isNew = card.queue === 0 || card.reps === 0;
    var isLearn = card.queue === 1;
    var isRelearn = card.queue === 3;
    var fmt = typeof formatDurFn === 'function' ? formatDurFn : defaultFmtDur;
    var randFn = overrideOpts && typeof overrideOpts.randFn === 'function' ? overrideOpts.randFn : null;

    var learnSteps = parseLearningStepsSec(opts.learningSteps, [60, 600]);
    var relearnSteps = parseLearningStepsSec(opts.relearningSteps, [600]);
    var activeSteps = isRelearn ? relearnSteps : learnSteps;
    var curIdx = (isNew || isLearn || isRelearn) ? decodeStepIndex(card, activeSteps.length) : 0;

    var out = {};
    for (var g = 1; g <= 4; g++) {
      var newS, newD;
      if (isNew || !st) {
        newS = initS(g, W);
        newD = initD(g, W);
      } else {
        var hasLastRev = st.lastReview != null && Number(st.lastReview) > 0;
        var lastRevMs = hasLastRev
          ? (Number(st.lastReview) > 1e11 ? Number(st.lastReview) : Number(st.lastReview) * 1000)
          : 0;
        var studyDayDiff = hasLastRev
          ? getStudyDayDiff(nowMs, lastRevMs, opts.nextDayStartsAt)
          : Math.max(0, Number(card.ivl) || 0);
        if (hasLastRev && studyDayDiff === 0) {
          // D5b: Official FSRS-6 same-day short-term stability using study-day diff === 0 (with nextDayStartsAt)
          newD = nextD(st.d, g, W);
          newS = nextShortTermS(st.s, g, W);
        } else {
          var elapsed = studyDayDiff > 0 ? studyDayDiff : Math.max(1, Number(card.ivl) || 1);
          var r = retrievability(elapsed, st.s, W);
          // D1: newD and newS are computed independently from pre-review st.d
          newD = nextD(st.d, g, W);
          newS = g === 1 ? nextForgetS(st.d, st.s, r, W) : nextRecallS(st.d, st.s, r, g, W);
        }
      }

      var newFactor = Math.max(1300, Math.round((11 - newD) * 250));

      if (g === 1) {
        var againSteps = (isNew || isLearn) ? learnSteps : relearnSteps;
        var againSec = againSteps[0] || 60;
        var targetQueue = (isNew || isLearn) ? 1 : 3;
        out[1] = {
          rating: 1,
          label: againSec <= 60 ? '< 1 分鐘' : fmt(againSec),
          intervalDays: 0,
          newDue: nowSec + againSec,
          newQueue: targetQueue,
          newType: targetQueue,
          newFactor: newFactor,
          newLeft: encodeLeft(againSteps.length),
          _fsrs: { s: newS, d: newD, lastReview: nowSec }
        };
      } else if ((isNew || isLearn || isRelearn) && g === 2) {
        var hardSec = computeHardStepSec(activeSteps, curIdx);
        var remAfterHard = Math.max(1, activeSteps.length - curIdx);
        var qHard = isRelearn ? 3 : 1;
        out[2] = {
          rating: 2,
          label: fmt(hardSec),
          intervalDays: 0,
          newDue: nowSec + hardSec,
          newQueue: qHard,
          newType: qHard,
          newFactor: newFactor,
          newLeft: encodeLeft(remAfterHard),
          _fsrs: { s: newS, d: newD, lastReview: nowSec }
        };
      } else if ((isNew || isLearn || isRelearn) && g === 3 && (curIdx + 1) < activeSteps.length) {
        var nextSec = activeSteps[curIdx + 1];
        var remAfterGood = activeSteps.length - (curIdx + 1);
        var qGood = isRelearn ? 3 : 1;
        out[3] = {
          rating: 3,
          label: fmt(nextSec),
          intervalDays: 0,
          newDue: nowSec + nextSec,
          newQueue: qGood,
          newType: qGood,
          newFactor: newFactor,
          newLeft: encodeLeft(remAfterGood),
          _fsrs: { s: newS, d: newD, lastReview: nowSec }
        };
      } else {
        var ivlDays = nextIntervalDays(newS, opts.fsrsRetention, opts.maxInterval, W);
        if (opts.enableFuzz) ivlDays = applyIntervalFuzz(ivlDays, opts.maxInterval, randFn);
        ivlDays = applyEasyDays(ivlDays, dayStartSec, opts.easyDays, opts.maxInterval);
        if (g === 3 && out[2] && out[2].intervalDays >= ivlDays) ivlDays = Math.min(opts.maxInterval, out[2].intervalDays + 1);
        if (g === 4 && out[3] && out[3].intervalDays >= ivlDays) ivlDays = Math.min(opts.maxInterval, out[3].intervalDays + 1);
        out[g] = {
          rating: g,
          label: fmt(ivlDays * 86400),
          intervalDays: ivlDays,
          newDue: dayStartSec + ivlDays * 86400,
          newQueue: 2,
          newType: 2,
          newFactor: newFactor,
          newLeft: 0,
          _fsrs: { s: newS, d: newD, lastReview: nowSec }
        };
      }
    }
    return out;
  }

  function sm2ScheduleCard(card, formatDurFn, overrideOpts) {
    var opts = getDeckOptions(card.odid != null ? card.odid : card.did, overrideOpts);
    var nowMs = (overrideOpts && overrideOpts.nowMs) ? Number(overrideOpts.nowMs) : Date.now();
    var nowSec = Math.floor(nowMs / 1000);
    var dayStartSec = getStudyDayStartSec(nowMs, opts.nextDayStartsAt);
    var fmt = typeof formatDurFn === 'function' ? formatDurFn : defaultFmtDur;
    var randFn = overrideOpts && typeof overrideOpts.randFn === 'function' ? overrideOpts.randFn : null;

    var factor = card.factor && card.factor >= 1300 ? Number(card.factor) : Math.round(opts.startingEase * 1000);
    var learnSteps = parseLearningStepsSec(opts.learningSteps, [60, 600]);
    var relearnSteps = parseLearningStepsSec(opts.relearningSteps, [600]);
    var isNew = card.queue === 0 || card.reps === 0;
    var isLearn = card.queue === 1;
    var isRelearn = card.queue === 3;

    if (isNew || isLearn || isRelearn) {
      var steps = isRelearn ? relearnSteps : learnSteps;
      var idx = decodeStepIndex(card, steps.length);
      var q = isRelearn ? 3 : 1;
      var againSec = steps[0] || 60;
      var hardSec = computeHardStepSec(steps, idx);
      var hasNextStep = (idx + 1) < steps.length;
      var gradIvl = isRelearn
        ? Math.max(1, Math.round((card.ivl || 1) * opts.newIntervalAfterLapse) || 1)
        : opts.graduatingInterval;
      var easyIvl = Math.max(gradIvl + 1, opts.easyInterval);
      gradIvl = applyEasyDays(gradIvl, dayStartSec, opts.easyDays, opts.maxInterval);
      easyIvl = applyEasyDays(easyIvl, dayStartSec, opts.easyDays, opts.maxInterval);
      if (easyIvl <= gradIvl) easyIvl = Math.min(opts.maxInterval, gradIvl + 1);

      return {
        1: { rating: 1, label: againSec <= 60 ? '< 1 分鐘' : fmt(againSec), intervalDays: 0, newDue: nowSec + againSec, newQueue: q, newType: q, newFactor: factor, newLeft: encodeLeft(steps.length) },
        2: { rating: 2, label: fmt(hardSec), intervalDays: 0, newDue: nowSec + hardSec, newQueue: q, newType: q, newFactor: factor, newLeft: encodeLeft(Math.max(1, steps.length - idx)) },
        3: hasNextStep
          ? { rating: 3, label: fmt(steps[idx + 1]), intervalDays: 0, newDue: nowSec + steps[idx + 1], newQueue: q, newType: q, newFactor: factor, newLeft: encodeLeft(steps.length - (idx + 1)) }
          : { rating: 3, label: fmt(gradIvl * 86400), intervalDays: gradIvl, newDue: dayStartSec + gradIvl * 86400, newQueue: 2, newType: 2, newFactor: factor, newLeft: 0 },
        4: { rating: 4, label: fmt(easyIvl * 86400), intervalDays: easyIvl, newDue: dayStartSec + easyIvl * 86400, newQueue: 2, newType: 2, newFactor: factor + 150, newLeft: 0 }
      };
    }

    var curIvl = Math.max(1, Number(card.ivl || 1));
    var mod = opts.intervalModifier;
    var hardIvl = Math.min(opts.maxInterval, Math.max(curIvl + 1, Math.round(curIvl * opts.hardIntervalFactor * mod)));
    var goodIvl = Math.min(opts.maxInterval, Math.max(hardIvl + 1, Math.round(curIvl * (factor / 1000) * mod)));
    var easyIvl2 = Math.min(opts.maxInterval, Math.max(goodIvl + 1, Math.round(goodIvl * opts.easyBonus)));
    if (opts.enableFuzz) {
      hardIvl = applyIntervalFuzz(hardIvl, opts.maxInterval, randFn);
      goodIvl = Math.max(hardIvl + 1, applyIntervalFuzz(goodIvl, opts.maxInterval, randFn));
      easyIvl2 = Math.max(goodIvl + 1, applyIntervalFuzz(easyIvl2, opts.maxInterval, randFn));
    }
    hardIvl = applyEasyDays(hardIvl, dayStartSec, opts.easyDays, opts.maxInterval);
    goodIvl = Math.max(hardIvl + 1, applyEasyDays(goodIvl, dayStartSec, opts.easyDays, opts.maxInterval));
    easyIvl2 = Math.max(goodIvl + 1, applyEasyDays(easyIvl2, dayStartSec, opts.easyDays, opts.maxInterval));
    var relearnSec = relearnSteps[0] || 600;
    var lapseIvl = Math.max(1, Math.round(curIvl * opts.newIntervalAfterLapse));

    return {
      1: { rating: 1, label: fmt(relearnSec), intervalDays: lapseIvl, newDue: nowSec + relearnSec, newQueue: 3, newType: 3, newFactor: Math.max(1300, factor - 200), newLeft: encodeLeft(relearnSteps.length) },
      2: { rating: 2, label: fmt(hardIvl * 86400), intervalDays: hardIvl, newDue: dayStartSec + hardIvl * 86400, newQueue: 2, newType: 2, newFactor: Math.max(1300, factor - 150), newLeft: 0 },
      3: { rating: 3, label: fmt(goodIvl * 86400), intervalDays: goodIvl, newDue: dayStartSec + goodIvl * 86400, newQueue: 2, newType: 2, newFactor: factor, newLeft: 0 },
      4: { rating: 4, label: fmt(easyIvl2 * 86400), intervalDays: easyIvl2, newDue: dayStartSec + easyIvl2 * 86400, newQueue: 2, newType: 2, newFactor: factor + 150, newLeft: 0 }
    };
  }

  function scheduleCardUnified(card, formatDurFn, overrideOpts) {
    var fsrsRes = fsrsScheduleCard(card, formatDurFn, overrideOpts);
    if (fsrsRes) return fsrsRes;
    return sm2ScheduleCard(card, formatDurFn, overrideOpts);
  }

  function fsrsCommitState(cardId, scheduleItem) {
    if (!scheduleItem || !scheduleItem._fsrs) return;
    if (typeof window !== 'undefined' && typeof window.__ANKI_CAPTURE_FSRS_BEFORE__ === 'function') {
      window.__ANKI_CAPTURE_FSRS_BEFORE__();
    }
    var map = loadFsrsMap();
    map[String(cardId)] = scheduleItem._fsrs;
    saveFsrsMap(map);
  }

  // Deterministic pseudo-random rank per study day for reproducible random queue ordering
  function deterministicRank(id, seed) {
    var x = (Math.imul(Number(id) || 0, 2654435761) ^ Math.imul(Number(seed) || 0, 2246822519)) >>> 0;
    x = Math.imul(x ^ (x >>> 15), 2246822507) >>> 0;
    x = Math.imul(x ^ (x >>> 13), 3266489909) >>> 0;
    return (x ^ (x >>> 16)) >>> 0;
  }

  // Enforce daily limits, newIgnoreReviewLimit, learn-ahead, v3 day cutoff,
  // sibling burying (new/review/interday), gather/sort orders, and newReviewOrder.
  function buildStudyQueue(cards, reviewLogs, deckOpts, prefs, nowMs, hardCap) {
    var now = Number(nowMs) || Date.now();
    var nowSec = Math.floor(now / 1000);
    var p = prefs || {};
    var opts = getDeckOptions('default', deckOpts || {});
    var dayStartSec = getStudyDayStartSec(now, p.nextDayStartsAt != null ? p.nextDayStartsAt : opts.nextDayStartsAt);
    var todayDayNum = Math.floor(dayStartSec / 86400);
    var learnAheadSec = Math.max(0, Number(p.learnAheadLimit != null ? p.learnAheadLimit : 20)) * 60;
    var cap = Math.max(1, Number(hardCap) || 500);

    var cardById = new Map();
    (cards || []).forEach(function (c) { cardById.set(c.id, c); });

    // Count today's already-done reviews & new cards, plus track buried sibling note IDs
    var seenNewToday = 0;
    var seenRevToday = 0;
    var buriedSiblingNids = new Set();

    (reviewLogs || []).forEach(function (l) {
      if (!l) return;
      var tsSec = Number(l.reviewedAt || 0);
      if (tsSec > 1e11) tsSec = Math.floor(tsSec / 1000);
      if (tsSec < dayStartSec) return;
      if (Number(l.lastIvl || 0) === 0) seenNewToday++;
      else seenRevToday++;
      var cd = cardById.get(l.cardId);
      if (cd && cd.nid != null) buriedSiblingNids.add(cd.nid);
    });

    var newBudget = Math.max(0, opts.newPerDay - seenNewToday);
    var revBudget = Math.max(0, opts.revPerDay - seenRevToday);

    var intradayLearnQ = [];
    var interdayLearnQ = [];
    var revQ = [];
    var newQ = [];

    (cards || []).forEach(function (c) {
      if (!c) return;
      if (c.queue === -1 || c.queue === -2 || c.queue === -3) return; // suspended or buried
      if (c.queue === 1) {
        if (c.due <= nowSec + learnAheadSec) intradayLearnQ.push(c);
      } else if (c.queue === 3) {
        var interdayDue = c.due > 1e6 ? (c.due <= nowSec + learnAheadSec || c.due < dayStartSec + 86400) : (c.due <= todayDayNum);
        if (interdayDue) interdayLearnQ.push(c);
      } else if (c.queue === 2) {
        var isDue = c.due > 1e6 ? (c.due <= nowSec || c.due < dayStartSec + 86400) : (c.due <= todayDayNum);
        if (isDue) revQ.push(c);
      } else if (c.queue === 0) {
        newQ.push(c);
      }
    });

    intradayLearnQ.sort(function (a, b) { return (a.due || 0) - (b.due || 0); });
    interdayLearnQ.sort(function (a, b) { return (a.due || 0) - (b.due || 0); });

    // Review sort order
    var cardDueDay = function (c) {
      return c.due > 1e6 ? Math.floor((c.due - dayStartSec) / 86400) : (Number(c.due || 0) - todayDayNum);
    };
    revQ.sort(function (a, b) {
      var ord = opts.reviewSortOrder;
      if (ord === 'ascending_ivl') return (a.ivl || 0) - (b.ivl || 0) || (a.due || 0) - (b.due || 0);
      if (ord === 'descending_ivl') return (b.ivl || 0) - (a.ivl || 0) || (a.due || 0) - (b.due || 0);
      if (ord === 'ascending_ease') return (a.factor || 2500) - (b.factor || 2500) || (a.due || 0) - (b.due || 0);
      if (ord === 'descending_ease') return (b.factor || 2500) - (a.factor || 2500) || (a.due || 0) - (b.due || 0);
      if (ord === 'relative_overdueness') {
        var oa = Math.max(0, -cardDueDay(a)) / Math.max(1, a.ivl || 1);
        var ob = Math.max(0, -cardDueDay(b)) / Math.max(1, b.ivl || 1);
        return (ob - oa) || (a.due || 0) - (b.due || 0);
      }
      if (ord === 'due_random') {
        var dd = cardDueDay(a) - cardDueDay(b);
        return dd !== 0 ? dd : (deterministicRank(a.id, dayStartSec) - deterministicRank(b.id, dayStartSec));
      }
      if (ord === 'random') {
        return deterministicRank(a.id, dayStartSec + 19) - deterministicRank(b.id, dayStartSec + 19);
      }
      return (a.due || 0) - (b.due || 0) || (a.id || 0) - (b.id || 0);
    });

    // New card gather order
    newQ.sort(function (a, b) {
      var gOrd = opts.newGatherOrder;
      if (gOrd === 'descending') return (b.due || 0) - (a.due || 0) || (b.id || 0) - (a.id || 0);
      if (gOrd === 'ascending') return (a.due || 0) - (b.due || 0) || (a.id || 0) - (b.id || 0);
      if (gOrd === 'random_notes') {
        var rn = deterministicRank(a.nid, dayStartSec + 3) - deterministicRank(b.nid, dayStartSec + 3);
        return rn !== 0 ? rn : ((a.ord || 0) - (b.ord || 0));
      }
      if (gOrd === 'random_cards') {
        return deterministicRank(a.id, dayStartSec + 5) - deterministicRank(b.id, dayStartSec + 5);
      }
      // 'deck' default: group by deck id then position
      return (Number(a.did || 0) - Number(b.did || 0)) || ((a.due || 0) - (b.due || 0)) || ((a.ord || 0) - (b.ord || 0));
    });

    var learnResult = [];
    var usedNidsInSession = new Set(buriedSiblingNids);

    // 1a. Intraday learning cards always come first
    for (var i = 0; i < intradayLearnQ.length && learnResult.length < cap; i++) {
      learnResult.push(intradayLearnQ[i]);
      usedNidsInSession.add(intradayLearnQ[i].nid);
    }

    // 1b. Interday learning / relearning cards (respect buryInterdaySiblings)
    for (var ii = 0; ii < interdayLearnQ.length && learnResult.length < cap; ii++) {
      var ilc = interdayLearnQ[ii];
      if (opts.buryInterdaySiblings && usedNidsInSession.has(ilc.nid)) continue;
      learnResult.push(ilc);
      usedNidsInSession.add(ilc.nid);
    }

    var remainingCap = Math.max(0, cap - learnResult.length);
    var selectedRev = [];
    var selectedNew = [];

    function gatherRev() {
      for (var j = 0; j < revQ.length && selectedRev.length < revBudget && selectedRev.length < remainingCap; j++) {
        var rc = revQ[j];
        if (opts.buryRevSiblings && usedNidsInSession.has(rc.nid)) continue;
        selectedRev.push(rc);
        usedNidsInSession.add(rc.nid);
      }
    }

    function gatherNew(effectiveNewBudget) {
      for (var k = 0; k < newQ.length && selectedNew.length < effectiveNewBudget && selectedNew.length < remainingCap; k++) {
        var nc = newQ[k];
        if (opts.buryNewSiblings && usedNidsInSession.has(nc.nid)) continue;
        selectedNew.push(nc);
        usedNidsInSession.add(nc.nid);
      }
    }

    if (opts.newReviewOrder === 'new_first') {
      // When newIgnoreReviewLimit is false, due reviews still consume the shared review budget first
      var estRevCount = opts.newIgnoreReviewLimit ? 0 : Math.min(revBudget, revQ.length);
      var effNew1 = opts.newIgnoreReviewLimit ? newBudget : Math.min(newBudget, Math.max(0, revBudget - estRevCount));
      gatherNew(effNew1);
      gatherRev();
    } else {
      gatherRev();
      var effNew2 = opts.newIgnoreReviewLimit ? newBudget : Math.min(newBudget, Math.max(0, revBudget - selectedRev.length));
      gatherNew(effNew2);
    }

    // Apply New Sort Order on the gathered new cards
    if (opts.newSortOrder === 'card_template') {
      selectedNew.sort(function (a, b) { return ((a.ord || 0) - (b.ord || 0)) || ((a.due || 0) - (b.due || 0)); });
    } else if (opts.newSortOrder === 'random_notes') {
      selectedNew.sort(function (a, b) {
        var rn = deterministicRank(a.nid, dayStartSec + 7) - deterministicRank(b.nid, dayStartSec + 7);
        return rn !== 0 ? rn : ((a.ord || 0) - (b.ord || 0));
      });
    } else if (opts.newSortOrder === 'random_cards') {
      selectedNew.sort(function (a, b) {
        return deterministicRank(a.id, dayStartSec + 13) - deterministicRank(b.id, dayStartSec + 13);
      });
    }

    // Combine reviews and new cards according to newReviewOrder
    var combined = [];
    if (opts.newReviewOrder === 'new_first') {
      combined = selectedNew.concat(selectedRev);
    } else if (opts.newReviewOrder === 'review_first') {
      combined = selectedRev.concat(selectedNew);
    } else {
      // 'mix': proportional deterministic interleaving of review and new cards
      var nRev = selectedRev.length;
      var nNew = selectedNew.length;
      if (nRev === 0) combined = selectedNew;
      else if (nNew === 0) combined = selectedRev;
      else {
        var ri = 0, ni = 0;
        while (ri < nRev || ni < nNew) {
          if (ri >= nRev) { combined.push(selectedNew[ni++]); continue; }
          if (ni >= nNew) { combined.push(selectedRev[ri++]); continue; }
          var revPos = (ri + 0.5) / nRev;
          var newPos = (ni + 0.5) / nNew;
          if (newPos < revPos) combined.push(selectedNew[ni++]);
          else combined.push(selectedRev[ri++]);
        }
      }
    }

    return learnResult.concat(combined).slice(0, cap);
  }

  // Compute home-screen New / Learning / Review counts aligned identically with buildStudyQueue
  function computeDeckTodayCounts(cards, reviewLogs, deckOpts, prefs, nowMs) {
    var queue = buildStudyQueue(cards, reviewLogs, deckOpts, prefs, nowMs, { limit: 100000 });
    var newCount = 0, learnCount = 0, revCount = 0;
    for (var i = 0; i < queue.length; i++) {
      var q = queue[i].queue;
      if (q === 0) newCount++;
      else if (q === 1 || q === 3) learnCount++;
      else if (q === 2) revCount++;
    }
    return { newCount: newCount, learnCount: learnCount, dueCount: revCount, revCount: revCount, total: queue.length };
  }

  // Automatic Leech detection on lapse
  function evaluateLeech(origCard, updatedCard, note, rating, deckOpts) {
    if (rating !== 1) return { isLeech: false };
    var wasReview = origCard && (origCard.type === 2 || origCard.queue === 2 || origCard.queue === 3);
    if (!wasReview) return { isLeech: false };
    var opts = getDeckOptions(origCard.did, deckOpts);
    var threshold = Math.max(1, opts.leechThreshold);
    var lapses = Number(updatedCard.lapses || 0);
    var halfStep = Math.max(1, Math.floor(threshold / 2));
    var triggered = lapses >= threshold && (lapses === threshold || ((lapses - threshold) % halfStep === 0));
    if (!triggered) return { isLeech: false };
    var existingTags = (note && Array.isArray(note.tags)) ? note.tags.slice() : [];
    if (existingTags.indexOf('leech') < 0) existingTags.push('leech');
    return {
      isLeech: true,
      shouldSuspend: opts.leechAction !== 'tag',
      updatedTags: existingTags,
      lapses: lapses
    };
  }

  // Filtered deck answer resolution: returns borrowed card cleanly to original deck
  function resolveFilteredCardOnAnswer(origCard, scheduledCard, deck) {
    if (!origCard || origCard.odid == null) return scheduledCard;
    var fc = (deck && (deck.filteredConfig || deck.filterConfig)) || {};
    var reschedule = fc.reschedule !== false;
    var cleanCard = Object.assign({}, scheduledCard);
    if (!reschedule) {
      // Cram / Preview mode: restore original deck & exact original scheduling untouched
      cleanCard.did = origCard.odid;
      cleanCard.due = origCard.odue != null ? origCard.odue : origCard.due;
      cleanCard.queue = origCard.oqueue != null ? origCard.oqueue : origCard.queue;
      cleanCard.type = origCard.otype != null ? origCard.otype : origCard.type;
      cleanCard.ivl = origCard.oivl != null ? origCard.oivl : origCard.ivl;
      cleanCard.factor = origCard.ofactor != null ? origCard.ofactor : origCard.factor;
      cleanCard.reps = origCard.oreps != null ? origCard.oreps : origCard.reps;
      cleanCard.lapses = origCard.olapses != null ? origCard.olapses : origCard.lapses;
      cleanCard.left = origCard.oleft != null ? origCard.oleft : origCard.left;
      delete cleanCard.odid;
      delete cleanCard.odue;
      delete cleanCard.oqueue;
      delete cleanCard.otype;
      delete cleanCard.oivl;
      delete cleanCard.ofactor;
      delete cleanCard.oreps;
      delete cleanCard.olapses;
      delete cleanCard.oleft;
      return cleanCard;
    }
    // Reschedule ON: keep updated schedule; once card leaves learning (queue === 2), return to odid
    if (cleanCard.queue === 2) {
      cleanCard.did = origCard.odid;
      delete cleanCard.odid;
      delete cleanCard.odue;
      delete cleanCard.oqueue;
      delete cleanCard.otype;
      delete cleanCard.oivl;
      delete cleanCard.ofactor;
      delete cleanCard.oreps;
      delete cleanCard.olapses;
      delete cleanCard.oleft;
    }
    return cleanCard;
  }

  // =========================================================================
  // 2. FULL OFFICIAL ANKI SEARCH SYNTAX ENGINE (Recursive-Descent Parser)
  // =========================================================================
  function stripAccents(str) {
    try {
      return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    } catch (e) {
      return String(str || '');
    }
  }

  function normText(str, ignoreAccents) {
    var s = String(str || '').toLowerCase();
    return ignoreAccents ? stripAccents(s) : s;
  }

  function hasWildcards(pattern) {
    return pattern.indexOf('*') >= 0 || pattern.indexOf('_') >= 0;
  }

  function wildcardMatch(text, pattern, fullMatch) {
    var escaped = String(pattern || '').replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/_/g, '.');
    try {
      var re = new RegExp(fullMatch ? ('^' + escaped + '$') : escaped, 'i');
      return re.test(text);
    } catch (e) {
      return false;
    }
  }

  function lexAnkiSearch(query) {
    var src = String(query || '');
    var tokens = [];
    var i = 0;
    var n = src.length;

    while (i < n) {
      while (i < n && /\s/.test(src[i])) i++;
      if (i >= n) break;

      var ch = src[i];
      if (ch === '(') {
        tokens.push({ type: 'LPAREN', raw: '(' });
        i++;
        continue;
      }
      if (ch === ')') {
        tokens.push({ type: 'RPAREN', raw: ')' });
        i++;
        continue;
      }
      if (ch === '-' && i + 1 < n && src[i + 1] === '(') {
        tokens.push({ type: 'NOT', raw: '-' });
        tokens.push({ type: 'LPAREN', raw: '(' });
        i += 2;
        continue;
      }

      // Read a term (which may include quoted substrings like deck:"A B", "正面":*, or -term)
      var neg = false;
      if (ch === '-' && i + 1 < n && !/\s/.test(src[i + 1]) && src[i + 1] !== ')') {
        neg = true;
        i++;
      }

      var raw = '';
      var inQuote = false;
      var hadQuote = false;
      while (i < n) {
        var c = src[i];
        if (inQuote) {
          if (c === '\\' && i + 1 < n && (src[i + 1] === '"' || src[i + 1] === '\\')) {
            raw += src[i + 1];
            i += 2;
            continue;
          }
          if (c === '"') {
            inQuote = false;
            i++;
            continue;
          }
          raw += c;
          i++;
        } else {
          if (c === '"') {
            inQuote = true;
            hadQuote = true;
            i++;
            continue;
          }
          if (/\s/.test(c) || c === '(' || c === ')') {
            break;
          }
          raw += c;
          i++;
        }
      }

      if (inQuote) {
        return { error: '搜尋語法錯誤：引號 " 未閉合' };
      }

      if (!neg && !hadQuote) {
        var up = raw.toUpperCase();
        if (up === 'OR') {
          tokens.push({ type: 'OR', raw: raw });
          continue;
        }
        if (up === 'AND') {
          tokens.push({ type: 'AND', raw: raw });
          continue;
        }
      }

      if (raw.length === 0 && !hadQuote) {
        if (neg) tokens.push({ type: 'TERM', value: '-', neg: false, quoted: false });
        continue;
      }

      // Validate re:, tag:re:, deck:re:, prop:, rated:, introduced:, mid:, is: eagerly
      var lowRaw = raw.toLowerCase();
      if (lowRaw.startsWith('re:')) {
        var pat = raw.slice(3);
        try {
          new RegExp(pat, 'i');
        } catch (err) {
          return { error: '搜尋語法錯誤：無效的正規表示式 re:' + pat };
        }
      } else if (lowRaw.startsWith('tag:re:')) {
        var tpat = raw.slice(7);
        try {
          new RegExp(tpat, 'i');
        } catch (err) {
          return { error: '搜尋語法錯誤：無效的標籤正規表示式 tag:re:' + tpat };
        }
      } else if (lowRaw.startsWith('deck:re:')) {
        var dpat = raw.slice(8);
        try {
          new RegExp(dpat, 'i');
        } catch (err) {
          return { error: '搜尋語法錯誤：無效的牌組正規表示式 deck:re:' + dpat };
        }
      } else if (lowRaw.startsWith('prop:')) {
        var propExpr = lowRaw.slice(5);
        if (!/^(ivl|reps|lapses|ease|due|rated|s|d|r)(>=|<=|!=|>|<|=)(-?[0-9]+(?:\.[0-9]+)?)$/.test(propExpr)) {
          return { error: '搜尋語法錯誤：無效的屬性條件 prop:' + propExpr + '（例：prop:ivl>=10、prop:s>30、prop:r<0.85、prop:rated=0）' };
        }
      } else if (lowRaw.startsWith('rated:')) {
        var ratedExpr = lowRaw.slice(6);
        if (!/^\d+(?::[1-4])?$/.test(ratedExpr)) {
          return { error: '搜尋語法錯誤：無效的評分查詢 rated:' + ratedExpr + '（例：rated:1、rated:7:1）' };
        }
      } else if (lowRaw.startsWith('introduced:')) {
        var introExpr = lowRaw.slice(11);
        if (!/^\d+$/.test(introExpr)) {
          return { error: '搜尋語法錯誤：無效的首次學習查詢 introduced:' + introExpr + '（例：introduced:7）' };
        }
      } else if (lowRaw.startsWith('mid:')) {
        var midExpr = lowRaw.slice(4);
        if (!/^\d+(?:,\d+)*$/.test(midExpr)) {
          return { error: '搜尋語法錯誤：無效的筆記類型 ID mid:' + midExpr };
        }
      } else if (lowRaw.startsWith('is:')) {
        var isVal = lowRaw.slice(3);
        var validIs = { new: 1, learn: 1, review: 1, suspended: 1, buried: 1, 'buried-sibling': 1, 'buried-manually': 1, marked: 1, leech: 1, first_review: 1, again: 1, due: 1, overdue: 1 };
        if (!validIs[isVal]) {
          return { error: '搜尋語法錯誤：未知的狀態篩選 is:' + isVal };
        }
      }

      tokens.push({ type: 'TERM', value: raw, neg: neg, quoted: hadQuote });
    }

    return { tokens: tokens };
  }

  function parseAnkiSearch(query) {
    var trimmed = String(query || '').trim();
    if (!trimmed) return { ok: true, ast: null, error: null };

    var lexed = lexAnkiSearch(trimmed);
    if (lexed.error) return { ok: false, ast: null, error: lexed.error };
    var tokens = lexed.tokens;
    if (tokens.length === 0) return { ok: true, ast: null, error: null };

    var pos = 0;
    function peek() { return tokens[pos] || null; }
    function consume() { return tokens[pos++]; }

    function parseOr() {
      var left = parseAnd();
      if (left.error) return left;
      while (peek() && peek().type === 'OR') {
        consume();
        if (!peek() || peek().type === 'RPAREN' || peek().type === 'OR' || peek().type === 'AND') {
          return { error: '搜尋語法錯誤：OR 右側缺少條件' };
        }
        var right = parseAnd();
        if (right.error) return right;
        left = { type: 'OR', left: left, right: right };
      }
      return left;
    }

    function parseAnd() {
      var left = parseUnary();
      if (left.error) return left;
      while (peek() && peek().type !== 'RPAREN' && peek().type !== 'OR') {
        if (peek().type === 'AND') {
          consume();
          if (!peek() || peek().type === 'RPAREN' || peek().type === 'OR' || peek().type === 'AND') {
            return { error: '搜尋語法錯誤：AND 右側缺少條件' };
          }
        }
        var right = parseUnary();
        if (right.error) return right;
        left = { type: 'AND', left: left, right: right };
      }
      return left;
    }

    function parseUnary() {
      var t = peek();
      if (!t) return { error: '搜尋語法錯誤：預期條件但已結尾' };
      if (t.type === 'OR' || t.type === 'AND') {
        return { error: '搜尋語法錯誤：邏輯運算子 ' + t.raw + ' 左側缺少條件' };
      }
      if (t.type === 'RPAREN') {
        return { error: '搜尋語法錯誤：多餘的右括號 ")"' };
      }
      if (t.type === 'NOT') {
        consume();
        var inner = parseUnary();
        if (inner.error) return inner;
        return { type: 'NOT', expr: inner };
      }
      if (t.type === 'LPAREN') {
        consume();
        if (peek() && peek().type === 'RPAREN') {
          return { error: '搜尋語法錯誤：空的括號 "()"' };
        }
        var sub = parseOr();
        if (sub.error) return sub;
        if (!peek() || peek().type !== 'RPAREN') {
          return { error: '搜尋語法錯誤：括號 "(" 未閉合' };
        }
        consume();
        return sub;
      }
      consume();
      var node = { type: 'TERM', value: t.value, quoted: t.quoted };
      return t.neg ? { type: 'NOT', expr: node } : node;
    }

    var ast = parseOr();
    if (ast.error) return { ok: false, ast: null, error: ast.error };
    if (pos < tokens.length) {
      return { ok: false, ast: null, error: '搜尋語法錯誤：多餘的 "' + tokens[pos].raw + '"' };
    }
    return { ok: true, ast: ast, error: null };
  }

  function validateAnkiSearch(query) {
    var parsed = parseAnkiSearch(query);
    return { valid: parsed.ok, error: parsed.error };
  }

  function evalSingleTerm(rawTerm, item, nowMs, ignoreAccents) {
    var tok = String(rawTerm || '');
    var low = normText(tok, ignoreAccents);
    var cd = item.card || {};
    var nt = item.note || {};
    var model = item.model || null;
    var dName = normText((item.deck && item.deck.name) || item.deckName || '', ignoreAccents);
    var curDeckName = normText(item.currentDeckName || '', ignoreAccents);
    var tags = (nt && Array.isArray(nt.tags) ? nt.tags : []).map(function (t) { return normText(t, ignoreAccents); });
    var rawFields = nt && Array.isArray(nt.flds) ? nt.flds : [];
    var rawText = rawFields.join(' ');
    var plainText = normText(rawText.replace(/<[^>]+>/g, ' '), ignoreAccents);
    var modelName = normText((model && model.name) || item.modelName || '', ignoreAccents);
    var todayDayNum = Math.floor(nowMs / 86400000);
    var nowSec = Math.floor(nowMs / 1000);

    var colonIdx = tok.indexOf(':');
    if (colonIdx > 0) {
      var prefix = tok.slice(0, colonIdx).toLowerCase();
      var valRaw = tok.slice(colonIdx + 1);
      var valNorm = normText(valRaw, ignoreAccents);

      if (prefix === 'deck') {
        if (valRaw.toLowerCase().startsWith('re:')) {
          var rawDeckName = String((item.deck && item.deck.name) || item.deckName || '');
          try { return new RegExp(valRaw.slice(3), 'i').test(rawDeckName); } catch (e) { return false; }
        }
        if (valNorm === '*' || valNorm === '_*' || valNorm === '') return true;
        if (valNorm === 'current') {
          if (!curDeckName) return true;
          return dName === curDeckName || dName.startsWith(curDeckName + '::');
        }
        if (hasWildcards(valNorm)) return wildcardMatch(dName, valNorm, true);
        return dName === valNorm || dName.startsWith(valNorm + '::') || dName.startsWith(valNorm + ' :: ');
      }
      if (prefix === 'tag') {
        if (valRaw.toLowerCase().startsWith('re:')) {
          var rawTags = (nt && Array.isArray(nt.tags)) ? nt.tags : [];
          try {
            var tagRe = new RegExp(valRaw.slice(3), 'i');
            return rawTags.some(function (t) { return tagRe.test(String(t || '')); });
          } catch (e) { return false; }
        }
        if (valNorm === 'none') return tags.length === 0;
        if (valNorm === '*') return tags.length > 0;
        if (hasWildcards(valNorm)) return tags.some(function (t) { return wildcardMatch(t, valNorm, true); });
        return tags.some(function (t) { return t === valNorm || t.startsWith(valNorm + '::'); });
      }
      if (prefix === 'note') {
        if (valNorm === '*') return true;
        if (hasWildcards(valNorm)) return wildcardMatch(modelName, valNorm, true);
        return modelName === valNorm || modelName.includes(valNorm);
      }
      if (prefix === 'card') {
        if (valNorm === '*') return true;
        var ordNum = Number(cd.ord || 0);
        if (/^\d+$/.test(valNorm) && Number(valNorm) === ordNum + 1) return true;
        var tmpls = model && Array.isArray(model.tmpls) ? model.tmpls : [];
        var activeTmpl = tmpls.find(function (t) { return t.ord === ordNum; }) || tmpls[ordNum];
        var tName = normText((activeTmpl && activeTmpl.name) || '', ignoreAccents);
        if (hasWildcards(valNorm)) return wildcardMatch(tName, valNorm, true);
        return tName === valNorm || tName.includes(valNorm);
      }
      if (prefix === 'cid') {
        var cids = valNorm.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        return cids.indexOf(String(cd.id)) >= 0;
      }
      if (prefix === 'nid') {
        var nids = valNorm.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        return nids.indexOf(String(nt.id != null ? nt.id : cd.nid)) >= 0;
      }
      if (prefix === 'mid') {
        var mids = valNorm.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        return mids.indexOf(String(nt.mid != null ? nt.mid : (model && model.id != null ? model.id : ''))) >= 0;
      }
      if (prefix === 'dupe') {
        var noteIdStr = String(nt.id != null ? nt.id : cd.nid);
        if (item.duplicateNoteIdsByField && valNorm) {
          var setF = item.duplicateNoteIdsByField[valNorm];
          if (setF && typeof setF.has === 'function') return setF.has(noteIdStr);
        }
        if (item.duplicateNoteIds && typeof item.duplicateNoteIds.has === 'function') {
          return item.duplicateNoteIds.has(noteIdStr);
        }
        return false;
      }
      if (prefix === 'is') {
        if (valNorm === 'new') return cd.queue === 0;
        if (valNorm === 'learn') return cd.queue === 1 || cd.queue === 3;
        if (valNorm === 'review') return cd.queue === 2;
        if (valNorm === 'suspended') return cd.queue === -1;
        if (valNorm === 'buried') return cd.queue === -2 || cd.queue === -3;
        if (valNorm === 'buried-sibling') return (cd.queue === -2 && cd.buriedBy !== 'manual') || cd.buriedBy === 'sibling';
        if (valNorm === 'buried-manually') return cd.queue === -3 || (cd.queue === -2 && cd.buriedBy === 'manual');
        if (valNorm === 'marked') return tags.indexOf('marked') >= 0;
        if (valNorm === 'leech') return tags.indexOf('leech') >= 0 || Number(cd.lapses || 0) >= 8;
        if (valNorm === 'first_review') return Number(cd.reps || 0) === 1;
        if (valNorm === 'again') return Number(cd.lapses || 0) > 0;
        if (valNorm === 'due') {
          if (cd.queue === 1 || cd.queue === 3) return true;
          if (cd.queue !== 2) return false;
          if (item.dueDateStr === '今天' || item.dueDateStr === '已逾期') return true;
          return cd.due > 1e6 ? cd.due <= nowSec : cd.due <= todayDayNum;
        }
        if (valNorm === 'overdue') {
          if (cd.queue !== 2) return false;
          if (item.dueDateStr === '已逾期') return true;
          return cd.due > 1e6 ? cd.due <= nowSec - 86400 : cd.due < todayDayNum;
        }
        return false;
      }
      if (prefix === 'flag') {
        return Number(cd.flags || 0) === Number(valNorm);
      }
      if (prefix === 'prop') {
        var pm = valNorm.match(/^(ivl|reps|lapses|ease|due|rated|s|d|r)(>=|<=|!=|>|<|=)(-?[0-9]+(?:\.[0-9]+)?)$/);
        if (!pm) return false;
        var prop = pm[1], op = pm[2], num = Number(pm[3]);
        var val;
        if (prop === 'ivl') val = Number(cd.ivl || 0);
        else if (prop === 'reps') val = Number(cd.reps || 0);
        else if (prop === 'lapses') val = Number(cd.lapses || 0);
        else if (prop === 'ease') val = Number(cd.factor || 2500) / 1000;
        else if (prop === 'rated') {
          var latestMs = 0;
          if (Array.isArray(item.reviewLogs) && item.reviewLogs.length) {
            item.reviewLogs.forEach(function (l) {
              var ts = Number(l && l.reviewedAt || 0);
              if (ts > 0 && ts < 1e11) ts *= 1000;
              if (ts > latestMs) latestMs = ts;
            });
          } else if (item.lastReviewedAt) {
            latestMs = Number(item.lastReviewedAt);
          }
          if (!latestMs) return false;
          // 0 = today, -1 = yesterday, etc. (local study-day relative)
          var dayStartMs = getStudyDayStartSec(nowMs, (typeof window !== 'undefined' && window.__ANKI_PREFS__) ? window.__ANKI_PREFS__.nextDayStartsAt : 4) * 1000;
          val = Math.floor((latestMs - dayStartMs) / 86400000);
        } else if (prop === 's' || prop === 'd' || prop === 'r') {
          var fst = item.fsrs || (loadFsrsMap()[String(cd.id)]) || null;
          if (!fst || !isFinite(Number(fst.s)) || !isFinite(Number(fst.d))) return false;
          if (prop === 's') val = Number(fst.s);
          else if (prop === 'd') val = Number(fst.d);
          else {
            var lastRevSec = Number(fst.lastReview || 0);
            if (lastRevSec > 1e11) lastRevSec = Math.floor(lastRevSec / 1000);
            var elapsedD = lastRevSec > 0 ? Math.max(0, (nowSec - lastRevSec) / 86400) : Math.max(0, Number(cd.ivl || 0));
            val = retrievability(elapsedD, Number(fst.s), resolveWeights(cd.did));
          }
        } else {
          // prop:due (days relative to today; negative = overdue)
          if (cd.queue !== 2) return false;
          val = cd.due > 1e6 ? Math.round((cd.due - nowSec) / 86400) : (Number(cd.due || 0) - todayDayNum);
        }
        if (op === '>') return val > num;
        if (op === '>=') return val >= num;
        if (op === '<') return val < num;
        if (op === '<=') return val <= num;
        if (op === '!=') return Math.abs(val - num) >= 0.001;
        return Math.abs(val - num) < 0.001;
      }
      if (prefix === 'added') {
        var daysA = Math.max(0, Number(valNorm) || 1);
        var createdMs = cd.nid > 1e12 ? cd.nid : (cd.id > 1e12 ? cd.id : (cd.mod || 0) * 1000);
        return (nowMs - createdMs) <= daysA * 86400 * 1000;
      }
      if (prefix === 'introduced') {
        var daysI = Math.max(0, Number(valNorm) || 1);
        var firstMs = Number(item.firstReviewedAt || 0);
        if (!firstMs && Array.isArray(item.reviewLogs) && item.reviewLogs.length) {
          item.reviewLogs.forEach(function (l) {
            var ts = Number(l && l.reviewedAt || 0);
            if (ts > 0 && ts < 1e11) ts *= 1000;
            if (ts > 0 && (!firstMs || ts < firstMs)) firstMs = ts;
          });
        }
        if (!firstMs && (cd.reps || 0) > 0 && item.lastReviewedAt) firstMs = Number(item.lastReviewedAt);
        return firstMs > 0 && (nowMs - firstMs) <= daysI * 86400 * 1000;
      }
      if (prefix === 'rated') {
        var rParts = valNorm.split(':');
        var daysR = Math.max(0, Number(rParts[0]) || 1);
        var wantRating = rParts.length > 1 ? Number(rParts[1]) : null;
        var cutoffMs = nowMs - daysR * 86400 * 1000;
        if (Array.isArray(item.reviewLogs) && item.reviewLogs.length) {
          return item.reviewLogs.some(function (l) {
            var ts = Number(l && l.reviewedAt || 0);
            if (ts > 0 && ts < 1e11) ts *= 1000;
            if (ts < cutoffMs) return false;
            return wantRating == null ? true : (Number(l.rating) === wantRating);
          });
        }
        var lastRev = item.lastReviewedAt || ((cd.mod || 0) * 1000);
        if ((cd.reps || 0) <= 0 || lastRev < cutoffMs) return false;
        return wantRating == null ? true : (Number(item.lastRating || 0) === wantRating);
      }
      if (prefix === 'edited') {
        var daysE = Math.max(0, Number(valNorm) || 1);
        var modMs = nt.mod ? (nt.mod > 1e11 ? nt.mod : nt.mod * 1000) : 0;
        return modMs > 0 && (nowMs - modMs) <= daysE * 86400 * 1000;
      }
      if (prefix === 're') {
        try { return new RegExp(valRaw, 'i').test(rawText); } catch (e) { return false; }
      }
      if (prefix === 'w') {
        var wTarget = String(valNorm || '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[\\p{L}\\p{N}_]*').replace(/_/g, '[\\p{L}\\p{N}_]');
        if (!wTarget) return false;
        try {
          var wRe = new RegExp('(?:^|[^\\p{L}\\p{N}_])' + wTarget + '(?:$|[^\\p{L}\\p{N}_])', 'iu');
          return wRe.test(plainText);
        } catch (e) {
          var wFallback = new RegExp('\\b' + String(valNorm || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
          return wFallback.test(plainText);
        }
      }
      if (prefix === 'nc') {
        var ncTarget = stripAccents(String(valRaw || '').toLowerCase());
        var ncPlain = stripAccents(rawText.replace(/<[^>]+>/g, ' ').toLowerCase());
        if (hasWildcards(ncTarget)) return wildcardMatch(ncPlain, ncTarget, false);
        return ncPlain.includes(ncTarget);
      }

      // Field-specific selector (e.g., 正面:歐拉 or front:euler or "正面":*)
      if (model && Array.isArray(model.flds)) {
        var normFieldKey = normText(tok.slice(0, colonIdx), ignoreAccents);
        var fieldIdx = model.flds.findIndex(function (f) {
          return normText(f && f.name, ignoreAccents) === normFieldKey;
        });
        if (fieldIdx >= 0) {
          var fieldPlain = normText(String(rawFields[fieldIdx] || '').replace(/<[^>]+>/g, ' '), ignoreAccents).trim();
          if (valNorm === '*') return fieldPlain.length > 0;
          if (valNorm === '') return fieldPlain.length === 0;
          if (hasWildcards(valNorm)) return wildcardMatch(fieldPlain, valNorm, false);
          return fieldPlain.includes(valNorm);
        }
      }
    }

    if (hasWildcards(low)) {
      return wildcardMatch(plainText, low, false) || wildcardMatch(dName, low, false) ||
        tags.some(function (t) { return wildcardMatch(t, low, false); });
    }
    return plainText.includes(low) || dName.includes(low) || modelName.includes(low) ||
      tags.some(function (t) { return t.includes(low); });
  }

  function evalAst(node, item, nowMs, ignoreAccents) {
    if (!node) return true;
    if (node.type === 'AND') {
      return evalAst(node.left, item, nowMs, ignoreAccents) && evalAst(node.right, item, nowMs, ignoreAccents);
    }
    if (node.type === 'OR') {
      return evalAst(node.left, item, nowMs, ignoreAccents) || evalAst(node.right, item, nowMs, ignoreAccents);
    }
    if (node.type === 'NOT') {
      return !evalAst(node.expr, item, nowMs, ignoreAccents);
    }
    return evalSingleTerm(node.value, item, nowMs, ignoreAccents);
  }

  function evalAnkiSearch(query, item, nowMs, options) {
    var parsed = parseAnkiSearch(query);
    if (!parsed.ok) return false;
    if (!parsed.ast) return true;
    var ts = nowMs || Date.now();
    var ignoreAccents = options && typeof options.ignoreAccents === 'boolean'
      ? options.ignoreAccents
      : (typeof window !== 'undefined' && window.__ANKI_PREFS__ ? !!window.__ANKI_PREFS__.ignoreAccents : false);
    return evalAst(parsed.ast, item, ts, ignoreAccents);
  }

  function computeDuplicateNoteSets(rows) {
    var defaultCounts = new Map();
    var byFieldCounts = {};
    var seenNotes = new Set();
    (rows || []).forEach(function (row) {
      var nt = row && row.note;
      if (!nt || seenNotes.has(String(nt.id))) return;
      seenNotes.add(String(nt.id));
      var flds = Array.isArray(nt.flds) ? nt.flds : [];
      var k0 = String(flds[0] || '').replace(/<[^>]+>/g, '').trim().toLowerCase();
      if (k0) {
        if (!defaultCounts.has(k0)) defaultCounts.set(k0, []);
        defaultCounts.get(k0).push(String(nt.id));
      }
      var model = row.model;
      if (model && Array.isArray(model.flds)) {
        model.flds.forEach(function (fd, idx) {
          var fname = String(fd && fd.name || '').trim().toLowerCase();
          if (!fname) return;
          var kv = String(flds[idx] || '').replace(/<[^>]+>/g, '').trim().toLowerCase();
          if (!kv) return;
          if (!byFieldCounts[fname]) byFieldCounts[fname] = new Map();
          if (!byFieldCounts[fname].has(kv)) byFieldCounts[fname].set(kv, []);
          byFieldCounts[fname].get(kv).push(String(nt.id));
        });
      }
    });
    var dupSet = new Set();
    defaultCounts.forEach(function (ids) { if (ids.length > 1) ids.forEach(function (id) { dupSet.add(id); }); });
    var dupByField = {};
    Object.keys(byFieldCounts).forEach(function (fname) {
      var s = new Set();
      byFieldCounts[fname].forEach(function (ids) { if (ids.length > 1) ids.forEach(function (id) { s.add(id); }); });
      dupByField[fname] = s;
    });
    return { duplicateNoteIds: dupSet, duplicateNoteIdsByField: dupByField };
  }

  function buildAnkiSearchContext(rows, reviewLogs, fsrsMapOverride) {
    var fsrsMap = fsrsMapOverride || loadFsrsMap();
    var logsByCard = {};
    if (Array.isArray(reviewLogs)) {
      reviewLogs.forEach(function (l) {
        if (!l || l.cardId == null) return;
        var k = String(l.cardId);
        if (!logsByCard[k]) logsByCard[k] = [];
        logsByCard[k].push(l);
      });
    } else if (reviewLogs && typeof reviewLogs === 'object') {
      logsByCard = reviewLogs;
    } else if (typeof window !== 'undefined' && window.__ANKI_REVIEW_LOGS_BY_CARD__) {
      logsByCard = window.__ANKI_REVIEW_LOGS_BY_CARD__;
    }
    var dupInfo = computeDuplicateNoteSets(rows || []);
    return {
      fsrsMap: fsrsMap,
      logsByCard: logsByCard,
      duplicateNoteIds: dupInfo.duplicateNoteIds,
      duplicateNoteIdsByField: dupInfo.duplicateNoteIdsByField,
      enrichRow: function (row, currentDeckName) {
        var cidKey = row && row.card ? String(row.card.id) : '';
        return {
          card: row.card,
          note: row.note,
          model: row.model,
          deck: row.deck,
          deckName: row.deckName || (row.deck && row.deck.name) || '',
          modelName: row.modelName || (row.model && row.model.name) || '',
          dueDateStr: row.dueDateStr,
          currentDeckName: currentDeckName || '',
          fsrs: row.fsrs || fsrsMap[cidKey] || null,
          reviewLogs: row.reviewLogs || logsByCard[cidKey] || null,
          duplicateNoteIds: dupInfo.duplicateNoteIds,
          duplicateNoteIdsByField: dupInfo.duplicateNoteIdsByField
        };
      }
    };
  }

  function filterCardsWithAnkiSearch(rows, query, currentDeckName) {
    var parsed = parseAnkiSearch(query);
    if (typeof window !== 'undefined' && typeof window.__ANKI_REPORT_SEARCH_ERROR__ === 'function') {
      window.__ANKI_REPORT_SEARCH_ERROR__(parsed.ok ? null : parsed.error);
    }
    if (!parsed.ok) return [];
    if (!parsed.ast) return rows;
    var nowMs = Date.now();
    var ignoreAccents = typeof window !== 'undefined' && window.__ANKI_PREFS__ ? !!window.__ANKI_PREFS__.ignoreAccents : false;
    var ctx = buildAnkiSearchContext(rows);
    return rows.filter(function (row) {
      return evalAst(parsed.ast, ctx.enrichRow(row, currentDeckName), nowMs, ignoreAccents);
    });
  }

  // =========================================================================
  // 2B. PURE {{type:Field}} ANSWER DIFF ENGINE (Case-insensitive, Trimmed, XSS-Safe)
  // =========================================================================
  function escHtmlPlain(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function compareTypeAnswer(typedRaw, expectedRaw) {
    var typed = String(typedRaw == null ? '' : typedRaw).trim();
    var expected = String(expectedRaw == null ? '' : expectedRaw)
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .trim();

    var exact = typed === expected;
    var ciMatch = typed.toLowerCase() === expected.toLowerCase();

    if (ciMatch) {
      return {
        exact: exact,
        caseInsensitiveMatch: true,
        typed: typed,
        expected: expected,
        html: '<div class="anki-type-result anki-type-correct"><span class="typeGood">' + escHtmlPlain(expected) + '</span></div>'
      };
    }

    // Character-level LCS diff (case-insensitive matching for alignment)
    var a = typed;
    var b = expected;
    var aLow = a.toLowerCase();
    var bLow = b.toLowerCase();
    var m = a.length, n = b.length;
    var dp = [];
    for (var i = 0; i <= m; i++) {
      dp[i] = new Array(n + 1).fill(0);
    }
    for (var i1 = m - 1; i1 >= 0; i1--) {
      for (var j1 = n - 1; j1 >= 0; j1--) {
        if (aLow[i1] === bLow[j1]) dp[i1][j1] = dp[i1 + 1][j1 + 1] + 1;
        else dp[i1][j1] = Math.max(dp[i1 + 1][j1], dp[i1][j1 + 1]);
      }
    }

    var typedParts = [];
    var expectedParts = [];
    var ii = 0, jj = 0;
    while (ii < m && jj < n) {
      if (aLow[ii] === bLow[jj]) {
        typedParts.push('<span class="typeGood">' + escHtmlPlain(a[ii]) + '</span>');
        expectedParts.push('<span class="typeGood">' + escHtmlPlain(b[jj]) + '</span>');
        ii++; jj++;
      } else if (dp[ii + 1][jj] >= dp[ii][jj + 1]) {
        typedParts.push('<span class="typeBad">' + escHtmlPlain(a[ii]) + '</span>');
        ii++;
      } else {
        typedParts.push('<span class="typeMissed">-</span>');
        expectedParts.push('<span class="typeMissed">' + escHtmlPlain(b[jj]) + '</span>');
        jj++;
      }
    }
    while (ii < m) {
      typedParts.push('<span class="typeBad">' + escHtmlPlain(a[ii++]) + '</span>');
    }
    while (jj < n) {
      typedParts.push('<span class="typeMissed">-</span>');
      expectedParts.push('<span class="typeMissed">' + escHtmlPlain(b[jj++]) + '</span>');
    }

    var html =
      '<div class="anki-type-result anki-type-diff">' +
        '<div class="anki-type-typed">' + (typed.length ? typedParts.join('') : '<span class="typeMissed">（未輸入）</span>') + '</div>' +
        '<div class="anki-type-arrow">↓</div>' +
        '<div class="anki-type-expected">' + expectedParts.join('') + '</div>' +
      '</div>';

    return {
      exact: false,
      caseInsensitiveMatch: false,
      typed: typed,
      expected: expected,
      html: html
    };
  }

  // =========================================================================
  // 3B. MULTI-CARD & CLOZE CARD BUILDER FOR CSV / TSV IMPORT
  // =========================================================================
  function buildCsvImportCards(note, model, deckId, startCardId, nowSec) {
    var flds = Array.isArray(note && note.flds) ? note.flds : [];
    var ords = [];
    if (model && Number(model.type) === 1) {
      // Cloze note type: scan all fields for {{cN::...}} ordinals
      var found = new Set();
      var reCloze = /\{\{c(\d+)::/gi;
      flds.forEach(function (val) {
        var str = String(val || '');
        var m;
        reCloze.lastIndex = 0;
        while ((m = reCloze.exec(str)) !== null) {
          var num = Number(m[1]);
          if (num >= 1) found.add(num - 1);
        }
      });
      ords = Array.from(found).sort(function (a, b) { return a - b; });
      if (!ords.length) ords = [0];
    } else if (model && Array.isArray(model.tmpls) && model.tmpls.length > 0) {
      var fldNames = Array.isArray(model.flds) ? model.flds.map(function (f) { return String(f && f.name || '').trim().toLowerCase(); }) : [];
      var specials = { frontside: 1, tags: 1, deck: 1, subdeck: 1, type: 1, card: 1, cardflag: 1 };
      model.tmpls.forEach(function (tmpl, idx) {
        var qfmt = String(tmpl && tmpl.qfmt || '');
        var refs = [];
        var reTag = /\{\{([^}]+)\}\}/g;
        var m;
        while ((m = reTag.exec(qfmt)) !== null) {
          var inner = m[1].trim();
          if (inner.startsWith('#') || inner.startsWith('^') || inner.startsWith('/')) continue;
          var parts = inner.split(':');
          var fieldName = parts[parts.length - 1].trim().toLowerCase();
          if (specials[fieldName]) continue;
          refs.push(fieldName);
        }
        var nonEmpty = refs.length === 0 || refs.some(function (fn) {
          var fi = fldNames.indexOf(fn);
          return fi >= 0 && String(flds[fi] || '').replace(/<[^>]+>/g, '').trim().length > 0;
        });
        if (nonEmpty) {
          ords.push(tmpl.ord != null ? Number(tmpl.ord) : idx);
        }
      });
      if (!ords.length) ords = [0];
    } else {
      ords = [0];
    }

    return ords.map(function (ord, idx) {
      var cid = startCardId + idx;
      return {
        id: cid,
        nid: note.id,
        did: deckId,
        ord: ord,
        type: 0,
        queue: 0,
        due: cid,
        ivl: 0,
        factor: 2500,
        reps: 0,
        lapses: 0,
        left: 0,
        mod: nowSec,
        flags: 0
      };
    });
  }

  // =========================================================================
  // 3. CSV / TSV PLAIN-TEXT IMPORTER (With Official #headers & RFC-4180 Parsing)
  // =========================================================================
  function parseDelimitedText(rawText, forcedSep) {
    var lines = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    var headers = {};
    var bodyLines = [];
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (bodyLines.length === 0 && ln.startsWith('#')) {
        var hm = ln.match(/^#([^:]+):(.*)$/);
        if (hm) headers[hm[1].trim().toLowerCase()] = hm[2].trim();
        continue;
      }
      if (ln.trim() === '' && bodyLines.length === 0) continue;
      bodyLines.push(ln);
    }

    var sep = forcedSep;
    if (!sep || sep === 'auto') {
      var hSep = (headers.separator || '').toLowerCase();
      if (hSep === 'tab' || hSep === '\\t') sep = '\t';
      else if (hSep === 'comma' || hSep === ',') sep = ',';
      else if (hSep === 'semicolon' || hSep === ';') sep = ';';
      else if (hSep === 'pipe' || hSep === '|') sep = '|';
      else {
        var sample = bodyLines[0] || '';
        if (sample.includes('\t')) sep = '\t';
        else if (sample.includes(';')) sep = ';';
        else sep = ',';
      }
    }

    // RFC-4180 state machine parser
    var text = bodyLines.join('\n');
    var rows = [];
    var row = [];
    var cell = '';
    var inQuote = false;
    for (var c = 0; c < text.length; c++) {
      var ch = text[c];
      if (inQuote) {
        if (ch === '"') {
          if (text[c + 1] === '"') { cell += '"'; c++; }
          else inQuote = false;
        } else {
          cell += ch;
        }
      } else {
        if (ch === '"' && cell === '') {
          inQuote = true;
        } else if (ch === sep) {
          row.push(cell);
          cell = '';
        } else if (ch === '\n') {
          row.push(cell);
          if (row.some(function (x) { return x.trim() !== ''; })) rows.push(row);
          row = [];
          cell = '';
        } else {
          cell += ch;
        }
      }
    }
    if (cell !== '' || row.length > 0) {
      row.push(cell);
      if (row.some(function (x) { return x.trim() !== ''; })) rows.push(row);
    }

    return { headers: headers, separator: sep, rows: rows };
  }

  // =========================================================================
  // 4. ADVANCED STATS ENGINE (True Retention, 26-Week Heatmap, Interval Dist, Hourly)
  // =========================================================================
  function computeAdvancedStats(cards, reviewLogs, nowMs) {
    var now = nowMs || Date.now();
    var dayMs = 86400 * 1000;
    var dayKey = function (ms) {
      var d = new Date(ms);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    };

    var periods = [
      { label: '今天', since: now - dayMs },
      { label: '過去 7 天', since: now - 7 * dayMs },
      { label: '過去 30 天', since: now - 30 * dayMs },
      { label: '全部紀錄', since: 0 }
    ];

    var retention = periods.map(function (p) {
      var sub = reviewLogs.filter(function (l) { return l.reviewedAt >= p.since; });
      var yPass = 0, yFail = 0, mPass = 0, mFail = 0;
      sub.forEach(function (l) {
        var isMature = (l.lastIvl || 0) >= 21;
        var passed = l.rating >= 2;
        if (isMature) { if (passed) mPass++; else mFail++; }
        else { if (passed) yPass++; else yFail++; }
      });
      var pct = function (a, b) { return (a + b) === 0 ? '—' : Math.round((a / (a + b)) * 1000) / 10 + '%'; };
      return {
        label: p.label,
        youngPct: pct(yPass, yFail),
        maturePct: pct(mPass, mFail),
        totalPct: pct(yPass + mPass, yFail + mFail),
        total: sub.length
      };
    });

    // Daily heatmap map, Today summary, 30-day reviews/time, forecast, card types, ease & FSRS distributions
    var dailyCounts = {};
    var dailyTimeMs = {};
    var hourlyCounts = new Array(24).fill(0);
    var hourlyPass = new Array(24).fill(0);
    var buttonCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
    var cutoffHour = (typeof window !== 'undefined' && window.__ANKI_PREFS__ && window.__ANKI_PREFS__.nextDayStartsAt != null) ? Number(window.__ANKI_PREFS__.nextDayStartsAt) : 4;
    var todayStartSec = getStudyDayStartSec(now, cutoffHour);
    var todayStats = { count: 0, timeSec: 0, again: 0, hard: 0, good: 0, easy: 0 };

    reviewLogs.forEach(function (l) {
      var tsMs = Number(l.reviewedAt || 0);
      if (tsMs > 0 && tsMs < 1e11) tsMs = tsMs * 1000;
      var dk = dayKey(tsMs);
      dailyCounts[dk] = (dailyCounts[dk] || 0) + 1;
      dailyTimeMs[dk] = (dailyTimeMs[dk] || 0) + Math.max(0, Number(l.timeSpentMs || 0));
      var hr = new Date(tsMs).getHours();
      hourlyCounts[hr]++;
      if (l.rating >= 2) hourlyPass[hr]++;
      if (buttonCounts[l.rating] !== undefined) buttonCounts[l.rating]++;
      if (Math.floor(tsMs / 1000) >= todayStartSec) {
        todayStats.count++;
        todayStats.timeSec += Math.round(Math.max(0, Number(l.timeSpentMs || 0)) / 1000);
        if (l.rating === 1) todayStats.again++;
        else if (l.rating === 2) todayStats.hard++;
        else if (l.rating === 3) todayStats.good++;
        else if (l.rating === 4) todayStats.easy++;
      }
    });

    var streak = 0;
    for (var d = 0; d < 365; d++) {
      var k = dayKey(now - d * dayMs);
      if (dailyCounts[k] > 0) streak++;
      else if (d > 0) break;
    }

    var reviews30 = [];
    for (var rd = 29; rd >= 0; rd--) {
      var rKey = dayKey(now - rd * dayMs);
      reviews30.push({
        dayKey: rKey,
        count: dailyCounts[rKey] || 0,
        minutes: Math.round(((dailyTimeMs[rKey] || 0) / 60000) * 10) / 10
      });
    }

    var forecast30 = [];
    for (var fd = 0; fd < 30; fd++) {
      forecast30.push({ dayOffset: fd, young: 0, mature: 0, total: 0 });
    }

    var cardTypes = { newCount: 0, learnCount: 0, youngCount: 0, matureCount: 0, suspendedBuriedCount: 0 };
    var ivlBuckets = [
      { label: '新卡', count: 0 },
      { label: '1 天', count: 0 },
      { label: '2–7 天', count: 0 },
      { label: '8–30 天', count: 0 },
      { label: '1–3 月', count: 0 },
      { label: '3–12 月', count: 0 },
      { label: '1 年+', count: 0 }
    ];
    var easeBuckets = [
      { label: '<180%', count: 0 },
      { label: '180–210%', count: 0 },
      { label: '210–240%', count: 0 },
      { label: '240–270%', count: 0 },
      { label: '270%+', count: 0 }
    ];
    var fsrsDiffBuckets = [
      { label: '1–2', count: 0 },
      { label: '3–4', count: 0 },
      { label: '5–6', count: 0 },
      { label: '7–8', count: 0 },
      { label: '9–10', count: 0 }
    ];
    var fsrsStabBuckets = [
      { label: '<3天', count: 0 },
      { label: '3–14天', count: 0 },
      { label: '15–60天', count: 0 },
      { label: '61–180天', count: 0 },
      { label: '180天+', count: 0 }
    ];

    var fsrsMap = loadFsrsMap();
    var nowSec = Math.floor(now / 1000);
    var todayDayNum = Math.floor(todayStartSec / 86400);

    cards.forEach(function (c) {
      var ivl = Number(c.ivl || 0);
      if (c.queue === -1 || c.queue === -2) cardTypes.suspendedBuriedCount++;
      else if (c.queue === 0) cardTypes.newCount++;
      else if (c.queue === 1 || c.queue === 3) cardTypes.learnCount++;
      else if (ivl >= 21) cardTypes.matureCount++;
      else cardTypes.youngCount++;

      if (c.queue === 0 || ivl <= 0) ivlBuckets[0].count++;
      else if (ivl === 1) ivlBuckets[1].count++;
      else if (ivl <= 7) ivlBuckets[2].count++;
      else if (ivl <= 30) ivlBuckets[3].count++;
      else if (ivl <= 90) ivlBuckets[4].count++;
      else if (ivl <= 365) ivlBuckets[5].count++;
      else ivlBuckets[6].count++;

      if (c.queue === 2) {
        var easePct = Math.round(Number(c.factor || 2500) / 10);
        if (easePct < 180) easeBuckets[0].count++;
        else if (easePct < 210) easeBuckets[1].count++;
        else if (easePct < 240) easeBuckets[2].count++;
        else if (easePct < 270) easeBuckets[3].count++;
        else easeBuckets[4].count++;

        var deltaDays = c.due > 1e6 ? Math.floor((c.due - todayStartSec) / 86400) : (Number(c.due || 0) - todayDayNum);
        var slot = Math.max(0, deltaDays);
        if (slot >= 0 && slot < 30) {
          if (ivl >= 21) forecast30[slot].mature++;
          else forecast30[slot].young++;
          forecast30[slot].total++;
        }
      }

      var fst = fsrsMap[String(c.id)];
      if (fst && isFinite(Number(fst.d)) && isFinite(Number(fst.s))) {
        var dv = Number(fst.d);
        var sv = Number(fst.s);
        if (dv <= 2.5) fsrsDiffBuckets[0].count++;
        else if (dv <= 4.5) fsrsDiffBuckets[1].count++;
        else if (dv <= 6.5) fsrsDiffBuckets[2].count++;
        else if (dv <= 8.5) fsrsDiffBuckets[3].count++;
        else fsrsDiffBuckets[4].count++;

        if (sv < 3) fsrsStabBuckets[0].count++;
        else if (sv <= 14) fsrsStabBuckets[1].count++;
        else if (sv <= 60) fsrsStabBuckets[2].count++;
        else if (sv <= 180) fsrsStabBuckets[3].count++;
        else fsrsStabBuckets[4].count++;
      }
    });

    return {
      retention: retention,
      dailyCounts: dailyCounts,
      streak: streak,
      hourlyCounts: hourlyCounts,
      hourlyPass: hourlyPass,
      buttonCounts: buttonCounts,
      ivlBuckets: ivlBuckets,
      today: todayStats,
      forecast30: forecast30,
      reviews30: reviews30,
      cardTypes: cardTypes,
      easeBuckets: easeBuckets,
      fsrsDiffBuckets: fsrsDiffBuckets,
      fsrsStabBuckets: fsrsStabBuckets
    };
  }

  // Expose pure engines for automated Node testing & UI consumers
  var API = {
    DEFAULT_W: DEFAULT_W,
    S_MIN: S_MIN,
    S_MAX: S_MAX,
    migrateWeightsToFsrs6: migrateWeightsToFsrs6,
    fsrsDecayFactor: fsrsDecayFactor,
    getStudyDayStartSec: getStudyDayStartSec,
    getStudyDayDiff: getStudyDayDiff,
    parseLearningStepsSec: parseLearningStepsSec,
    applyIntervalFuzz: applyIntervalFuzz,
    applyEasyDays: applyEasyDays,
    getDeckOptions: getDeckOptions,
    rawInitD: rawInitD,
    initD: initD,
    initS: initS,
    retrievability: retrievability,
    nextIntervalDays: nextIntervalDays,
    nextD: nextD,
    nextRecallS: nextRecallS,
    nextForgetS: nextForgetS,
    nextShortTermS: nextShortTermS,
    fsrsScheduleCard: fsrsScheduleCard,
    sm2ScheduleCard: sm2ScheduleCard,
    scheduleCardUnified: scheduleCardUnified,
    fsrsCommitState: fsrsCommitState,
    buildStudyQueue: buildStudyQueue,
    computeDeckTodayCounts: computeDeckTodayCounts,
    evaluateLeech: evaluateLeech,
    resolveFilteredCardOnAnswer: resolveFilteredCardOnAnswer,
    parseAnkiSearch: parseAnkiSearch,
    validateAnkiSearch: validateAnkiSearch,
    evalAnkiSearch: evalAnkiSearch,
    buildAnkiSearchContext: buildAnkiSearchContext,
    filterCardsWithAnkiSearch: filterCardsWithAnkiSearch,
    compareTypeAnswer: compareTypeAnswer,
    buildCsvImportCards: buildCsvImportCards,
    parseDelimitedText: parseDelimitedText,
    computeAdvancedStats: computeAdvancedStats
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = API;
    return;
  }

  window.__ANKI_FSRS_SCHEDULE__ = scheduleCardUnified;
  window.__ANKI_FSRS_COMMIT__ = fsrsCommitState;
  window.__ANKI_SCHEDULE_CARD__ = scheduleCardUnified;
  window.__ANKI_BUILD_STUDY_QUEUE__ = buildStudyQueue;
  window.__ANKI_COMPUTE_DECK_COUNTS__ = computeDeckTodayCounts;
  window.__ANKI_EVAL_LEECH__ = evaluateLeech;
  window.__ANKI_RESOLVE_FILTERED_ANSWER__ = resolveFilteredCardOnAnswer;
  window.__ANKI_GET_DECK_OPTIONS__ = getDeckOptions;
  window.__ANKI_GET_STUDY_DAY_START__ = getStudyDayStartSec;
  window.__ANKI_PARSE_SEARCH__ = parseAnkiSearch;
  window.__ANKI_VALIDATE_SEARCH__ = validateAnkiSearch;
  window.__ANKI_EVAL_SEARCH__ = evalAnkiSearch;
  window.__ANKI_BUILD_SEARCH_CONTEXT__ = buildAnkiSearchContext;
  window.__ANKI_FILTER_BROWSER_CARDS__ = filterCardsWithAnkiSearch;
  window.__ANKI_COMPARE_TYPE_ANSWER__ = compareTypeAnswer;
  window.__ANKI_BUILD_CSV_CARDS__ = buildCsvImportCards;
  window.__ANKI_PARSE_CSV__ = parseDelimitedText;
  window.__ANKI_COMPUTE_STATS__ = computeAdvancedStats;

  // Keep a lightweight cached map of reviewLogs by cardId for rated:N:R and introduced:N search queries
  async function refreshReviewLogsCache() {
    try {
      var db = window.__ANKI_DB__;
      if (!db || !db.reviewLogs) return;
      var logs = await db.reviewLogs.toArray();
      var byCard = {};
      logs.forEach(function (l) {
        if (!l || l.cardId == null) return;
        var k = String(l.cardId);
        if (!byCard[k]) byCard[k] = [];
        byCard[k].push(l);
      });
      window.__ANKI_REVIEW_LOGS_BY_CARD__ = byCard;
    } catch (e) {}
  }
  window.__ANKI_REFRESH_SEARCH_LOGS__ = refreshReviewLogsCache;
  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(refreshReviewLogsCache, 600);
  });

  // Delegated XSS-safe listeners for {{type:Field}} inputs & .anki-sound-play-btn
  // (DOMPurify strips inline on* handlers; delegated listeners restore full interactivity safely)
  ['click', 'mousedown', 'pointerdown', 'touchstart'].forEach(function (evtName) {
    document.addEventListener(evtName, function (e) {
      var t = e.target;
      if (t && typeof t.closest === 'function' && t.closest('#typeans, .anki-type-input, .anki-type-box')) {
        e.stopPropagation();
      }
    }, false);
  });

  function syncTypeInputValue(t) {
    if (!t) return;
    window.__userTypedAnswer = t.value;
    var fname = t.getAttribute('data-type-field');
    if (fname) {
      if (!window.__userTypedAnswersByField || typeof window.__userTypedAnswersByField !== 'object') {
        window.__userTypedAnswersByField = {};
      }
      window.__userTypedAnswersByField[fname] = t.value;
    }
  }

  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t && (t.id === 'typeans' || (t.classList && t.classList.contains('anki-type-input')))) {
      syncTypeInputValue(t);
    }
  }, true);

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && (t.id === 'typeans' || (t.classList && t.classList.contains('anki-type-input')))) {
      syncTypeInputValue(t);
    }
  }, true);

  document.addEventListener('keydown', function (e) {
    var t = e.target;
    if (t && (t.id === 'typeans' || (t.classList && t.classList.contains('anki-type-input')))) {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        syncTypeInputValue(t);
        if (typeof window.__submitAnkiAnswer === 'function') {
          window.__submitAnkiAnswer(t.value);
        } else {
          var saBtn = document.querySelector('.anki-native-show-answer');
          if (saBtn) saBtn.click();
        }
      } else {
        // Keep typing keys (Space, 1-4, letters) from triggering reviewer hotkeys
        e.stopPropagation();
      }
      return;
    }
    // If card front has #typeans and user presses Enter anywhere, only Show Answer (never auto-rate Good)
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var typeInp = document.getElementById('typeans');
      if (typeInp && window.__ANKI_REVIEW_CTX__ && !window.__ANKI_REVIEW_CTX__.isAnswer) {
        e.preventDefault();
        e.stopPropagation();
        window.__userTypedAnswer = typeInp.value || '';
        if (typeof window.__submitAnkiAnswer === 'function') {
          window.__submitAnkiAnswer(typeInp.value || '');
        } else {
          var saBtn2 = document.querySelector('.anki-native-show-answer');
          if (saBtn2) saBtn2.click();
        }
      }
    }
  }, true);

  document.addEventListener('click', function (e) {
    var btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('.anki-sound-play-btn[data-sound-url]') : null;
    if (btn) {
      e.preventDefault();
      e.stopPropagation();
      var url = btn.getAttribute('data-sound-url');
      if (url && typeof window.__playAnkiAudio === 'function') {
        window.__playAnkiAudio(url);
      }
    }
  }, false);

  window.__ANKI_REPORT_SEARCH_ERROR__ = function (errMsg) {
    setTimeout(function () {
      var inp = document.querySelector('input[placeholder*="搜尋卡片"]');
      var badge = document.getElementById('anki-browser-search-error');
      if (!errMsg) {
        if (badge) badge.remove();
        if (inp) inp.style.borderColor = '';
        return;
      }
      if (inp) inp.style.borderColor = '#ef4444';
      if (!badge && inp && inp.parentElement) {
        badge = document.createElement('div');
        badge.id = 'anki-browser-search-error';
        badge.setAttribute('role', 'alert');
        badge.style.cssText = 'position:absolute;left:0;top:100%;margin-top:3px;z-index:40;background:#7f1d1d;color:#fee2e2;border:1px solid #ef4444;border-radius:4px;padding:3px 8px;font-size:11px;box-shadow:0 4px 12px rgba(0,0,0,0.35);white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis;';
        inp.parentElement.appendChild(badge);
      }
      if (badge) badge.textContent = '⚠️ ' + errMsg;
    }, 0);
  };

  // =========================================================================
  // UI HELPERS (Browser Only)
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
  function toast(msg) {
    var el = document.getElementById('anki-pf-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'anki-pf-toast';
      el.style.cssText = 'position:fixed;bottom:76px;left:50%;transform:translateX(-50%);background:#1f2328;color:#fff;font-size:12px;padding:7px 14px;border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,0.35);z-index:10050;transition:opacity 0.15s;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC",sans-serif;';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.style.opacity = '0'; }, 2400);
  }
  function makeModal(id, title, maxWidth) {
    var old = document.getElementById(id);
    if (old) old.remove();
    var c = theme();
    var ov = document.createElement('div');
    ov.id = id;
    ov.style.cssText = 'position:fixed;inset:0;z-index:10015;background:rgba(0,0,0,0.58);display:flex;align-items:center;justify-content:center;padding:14px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif;';
    ov.onclick = function (e) { if (e.target === ov) ov.remove(); };
    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:' + maxWidth + 'px;max-height:88vh;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.45);display:flex;flex-direction:column;overflow:hidden;';
    win.innerHTML =
      '<div style="padding:9px 14px;border-bottom:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;background:' + c.bgTitle + ';flex-shrink:0;">' +
        '<span style="font-size:13px;font-weight:600;">' + esc(title) + '</span>' +
        '<button type="button" data-close="1" style="border:none;background:transparent;color:' + c.muted + ';font-size:15px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div data-body="1" style="padding:14px 16px;overflow-y:auto;flex:1;min-height:0;"></div>' +
      '<div data-foot="1" style="padding:10px 16px;border-top:1px solid ' + c.border + ';display:flex;justify-content:flex-end;gap:8px;background:' + c.bgTitle + ';flex-shrink:0;"></div>';
    win.querySelector('[data-close]').onclick = function () { ov.remove(); };
    ov.appendChild(win);
    document.body.appendChild(ov);
    return { ov: ov, body: win.querySelector('[data-body]'), foot: win.querySelector('[data-foot]'), c: c };
  }

  // =========================================================================
  // UI A: CSV / TSV PLAIN-TEXT IMPORT MODAL
  // =========================================================================
  async function openCsvImportModal() {
    var db = window.__ANKI_DB__;
    if (!db) return;
    var decks = await db.decks.toArray();
    var models = await db.models.toArray();
    var m = makeModal('anki-csv-import-dlg', '匯入純文字 / CSV / TSV 檔案', 680);
    var c = m.c;
    var parsed = null;
    var inp = 'padding:5px 8px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';';

    m.body.innerHTML =
      '<div style="display:flex;flex-direction:column;gap:12px;font-size:13px;">' +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
          '<input type="file" id="csv-file" accept=".csv,.tsv,.txt" style="font-size:12px;" />' +
          '<select id="csv-sep" style="' + inp + '"><option value="auto">自動偵測分隔符</option><option value=",">逗號 (,)</option><option value="\t">Tab (\\t)</option><option value=";">分號 (;)</option></select>' +
          '<select id="csv-dup" style="' + inp + '"><option value="update">重複時更新既有筆記</option><option value="ignore">重複時略過</option><option value="add">一律當作新筆記</option></select>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">' +
          '<div><div style="font-size:11px;color:' + c.muted + ';margin-bottom:4px;">目標牌組（或由 #deck 標頭決定）</div><select id="csv-deck" style="width:100%;' + inp + '">' +
            (decks.length ? decks.map(function (d) { return '<option value="' + d.id + '">' + esc(d.name) + '</option>'; }).join('') : '<option value="new">預設牌組</option>') +
          '</select></div>' +
          '<div><div style="font-size:11px;color:' + c.muted + ';margin-bottom:4px;">筆記類型</div><select id="csv-model" style="width:100%;' + inp + '">' +
            models.map(function (mo) { return '<option value="' + mo.id + '">' + esc(mo.name) + '</option>'; }).join('') +
          '</select></div>' +
        '</div>' +
        '<div id="csv-preview" style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px;min-height:120px;overflow-x:auto;font-size:12px;color:' + c.muted + ';">請選擇 UTF-8 編碼的 .csv / .tsv / .txt 檔案（支援 #separator:、#html:、#tags:、#deck: 官方標頭）</div>' +
      '</div>';

    m.foot.innerHTML =
      '<button type="button" id="csv-cancel" style="padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">取消</button>' +
      '<button type="button" id="csv-go" style="padding:6px 18px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">開始匯入</button>';

    var rawFileText = '';
    function refreshPreview() {
      if (!rawFileText) return;
      var sep = m.body.querySelector('#csv-sep').value;
      parsed = parseDelimitedText(rawFileText, sep);
      var pv = m.body.querySelector('#csv-preview');
      if (!parsed.rows.length) { pv.textContent = '檔案中沒有可匯入的資料列。'; return; }
      var cols = parsed.rows[0].length;
      pv.innerHTML =
        '<div style="margin-bottom:8px;color:' + c.text + ';">偵測到 <strong>' + parsed.rows.length + '</strong> 列、<strong>' + cols + '</strong> 欄（分隔符：<code>' + esc(parsed.separator === '\t' ? 'TAB' : parsed.separator) + '</code>）</div>' +
        '<table style="width:100%;border-collapse:collapse;font-size:12px;color:' + c.text + ';">' +
        parsed.rows.slice(0, 5).map(function (r) {
          return '<tr style="border-top:1px solid ' + c.border + ';">' + r.map(function (cell) {
            return '<td style="padding:4px 8px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(cell) + '</td>';
          }).join('') + '</tr>';
        }).join('') + '</table>';
    }

    m.body.querySelector('#csv-file').onchange = function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      var rd = new FileReader();
      rd.onload = function () { rawFileText = String(rd.result || ''); refreshPreview(); };
      rd.readAsText(f, 'UTF-8');
    };
    m.body.querySelector('#csv-sep').onchange = refreshPreview;
    m.foot.querySelector('#csv-cancel').onclick = function () { m.ov.remove(); };
    m.foot.querySelector('#csv-go').onclick = async function () {
      if (!parsed || !parsed.rows.length) { toast('請先選擇有效的 CSV / TSV 檔案'); return; }
      var dupMode = m.body.querySelector('#csv-dup').value;
      var deckVal = m.body.querySelector('#csv-deck').value;
      var targetMid = Number(m.body.querySelector('#csv-model').value) || (models[0] && models[0].id) || 10001;
      var targetDid = deckVal === 'new' ? Date.now() : Number(deckVal);
      if (deckVal === 'new') {
        var dn = parsed.headers.deck || 'CSV 匯入牌組';
        await db.decks.put({ id: targetDid, name: dn, description: '', createdAt: Math.floor(Date.now() / 1000) });
      }
      var exNotes = await db.notes.toArray();
      var byKey = new Map();
      exNotes.forEach(function (n) {
        byKey.set(n.mid + '\x1f' + String((n.flds && n.flds[0]) || '').trim(), n);
      });
      var hdrTags = parsed.headers.tags ? parsed.headers.tags.split(/\s+/).filter(Boolean) : [];
      var now = Date.now(), nowSec = Math.floor(now / 1000);
      var added = 0, updated = 0, skipped = 0;
      var notesPut = [], cardsPut = [];

      var targetModel = models.find(function (mo) { return mo.id === targetMid; }) || models[0] || null;
      var cardIdCursor = now + parsed.rows.length * 4 + 10;

      parsed.rows.forEach(function (r, idx) {
        var f0 = String(r[0] || '').trim();
        if (!f0) return;
        var key = targetMid + '\x1f' + f0;
        var ex = byKey.get(key);
        if (ex && dupMode === 'ignore') { skipped++; return; }
        if (ex && dupMode === 'update') {
          notesPut.push(Object.assign({}, ex, { flds: r, tags: Array.from(new Set((ex.tags || []).concat(hdrTags))), mod: nowSec }));
          updated++;
        } else {
          var nid = now + idx * 2;
          var newNote = { id: nid, mid: targetMid, flds: r, tags: hdrTags, mod: nowSec, guid: 'csv_' + nid };
          notesPut.push(newNote);
          var genCards = buildCsvImportCards(newNote, targetModel, targetDid, cardIdCursor, nowSec);
          cardIdCursor += genCards.length + 1;
          genCards.forEach(function (gc) { cardsPut.push(gc); });
          added++;
        }
      });

      await db.transaction('rw', [db.notes, db.cards], async function () {
        if (notesPut.length) await db.notes.bulkPut(notesPut);
        if (cardsPut.length) await db.cards.bulkPut(cardsPut);
      });
      m.ov.remove();
      toast('CSV 匯入完成：新增 ' + added + ' 則筆記（' + cardsPut.length + ' 張卡片）、更新 ' + updated + ' 筆、略過 ' + skipped + ' 筆');
      setTimeout(function () { window.location.reload(); }, 500);
    };
  }

  // =========================================================================
  // UI B: COMPLETE DESKTOP-PARITY STATS MODAL (Per-Deck Scope, Forecast, Types, FSRS)
  // =========================================================================
  async function openAdvancedStatsModal(initialDeckId) {
    var db = window.__ANKI_DB__;
    if (!db) return;
    var allDecks = (await db.decks.toArray()).filter(function (d) { return !d.isFiltered; });
    allDecks.sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant'); });
    var allCards = await db.cards.toArray();
    var allLogs = await db.reviewLogs.toArray();

    var m = makeModal('anki-adv-stats-dlg', '完整學習統計報表 (Forecast / True Retention / FSRS / 熱力圖)', 840);
    var c = m.c;
    var selectedScope = initialDeckId != null ? String(initialDeckId) : 'all';

    function renderBars(buckets, colorHex, heightPx) {
      var mx = Math.max(1, Math.max.apply(null, buckets.map(function (b) { return b.count; })));
      return buckets.map(function (b) {
        var hPct = Math.round((b.count / mx) * 100);
        return '<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;">' +
          '<span style="font-size:10px;color:' + c.muted + ';">' + b.count + '</span>' +
          '<div style="width:100%;max-width:44px;height:' + (heightPx || 80) + 'px;display:flex;align-items:flex-end;justify-content:center;">' +
            '<div style="width:100%;height:' + (b.count ? Math.max(6, hPct) : 2) + '%;background:' + (b.count ? colorHex : c.border) + ';border-radius:3px 3px 0 0;"></div>' +
          '</div>' +
          '<span style="font-size:10px;color:' + c.text + ';text-align:center;">' + esc(b.label) + '</span>' +
        '</div>';
      }).join('');
    }

    function renderScope() {
      var scopeCards = allCards;
      var scopeLogs = allLogs;
      if (selectedScope !== 'all') {
        var targetDeck = allDecks.find(function (d) { return String(d.id) === selectedScope; });
        var didSet = new Set();
        if (targetDeck) {
          didSet.add(targetDeck.id);
          allDecks.forEach(function (d) {
            if (d.name && d.name.startsWith(targetDeck.name + '::')) didSet.add(d.id);
          });
        }
        scopeCards = allCards.filter(function (cd) { return didSet.has(cd.did) || (cd.odid != null && didSet.has(cd.odid)); });
        var cidSet = new Set(scopeCards.map(function (cd) { return cd.id; }));
        scopeLogs = allLogs.filter(function (lg) { return didSet.has(lg.deckId) || cidSet.has(lg.cardId); });
      }

      var st = computeAdvancedStats(scopeCards, scopeLogs, Date.now());
      var weeks = 26, cell = 13, gap = 3;
      var today = new Date();
      var rects = '';
      for (var w = weeks - 1; w >= 0; w--) {
        for (var d = 0; d < 7; d++) {
          var offset = w * 7 + (6 - d);
          var dt = new Date(today.getTime() - offset * 86400000);
          var key = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
          var cnt = st.dailyCounts[key] || 0;
          var fill = cnt === 0 ? (c.isDark ? '#2b2b2e' : '#e5e7eb')
            : cnt < 10 ? '#9be9a8'
            : cnt < 30 ? '#40c463'
            : cnt < 60 ? '#30a14e'
            : '#216e39';
          var x = (weeks - 1 - w) * (cell + gap);
          var y = d * (cell + gap);
          rects += '<rect x="' + x + '" y="' + y + '" width="' + cell + '" height="' + cell + '" rx="2" fill="' + fill + '"><title>' + key + '：' + cnt + ' 次複習</title></rect>';
        }
      }

      // 30-day Future Due Forecast stacked bars
      var maxFc = Math.max(1, Math.max.apply(null, st.forecast30.map(function (f) { return f.total; })));
      var fcBars = st.forecast30.map(function (f) {
        var yPct = Math.round((f.young / maxFc) * 100);
        var mPct = Math.round((f.mature / maxFc) * 100);
        return '<div title="+' + f.dayOffset + ' 天：年輕 ' + f.young + ' + 成熟 ' + f.mature + ' = ' + f.total + ' 張" style="flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;">' +
          '<div style="width:100%;height:78px;display:flex;flex-direction:column;justify-content:flex-end;">' +
            (f.mature ? '<div style="width:100%;height:' + Math.max(4, mPct) + '%;background:#10b981;"></div>' : '') +
            (f.young ? '<div style="width:100%;height:' + Math.max(4, yPct) + '%;background:#60a5fa;"></div>' : '') +
            (!f.total ? '<div style="width:100%;height:2px;background:' + c.border + ';"></div>' : '') +
          '</div>' +
          '<span style="font-size:9px;color:' + c.muted + ';">' + (f.dayOffset % 5 === 0 ? ('+' + f.dayOffset) : '') + '</span>' +
        '</div>';
      }).join('');

      // 30-day Review Count & Time bars
      var maxR30 = Math.max(1, Math.max.apply(null, st.reviews30.map(function (r) { return r.count; })));
      var r30Bars = st.reviews30.map(function (r, idx) {
        var hPct = Math.round((r.count / maxR30) * 100);
        return '<div title="' + r.dayKey + '：' + r.count + ' 次（' + r.minutes + ' 分鐘）" style="flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;">' +
          '<div style="width:100%;height:72px;display:flex;align-items:flex-end;">' +
            '<div style="width:100%;height:' + (r.count ? Math.max(6, hPct) : 2) + '%;background:' + (r.count ? '#f59e0b' : c.border) + ';border-radius:2px 2px 0 0;"></div>' +
          '</div>' +
          '<span style="font-size:9px;color:' + c.muted + ';">' + (idx % 6 === 0 ? r.dayKey.slice(5) : '') + '</span>' +
        '</div>';
      }).join('');

      var ct = st.cardTypes;
      var totalCards = Math.max(1, scopeCards.length);
      var seg = function (n, col) { return n > 0 ? '<div style="width:' + ((n / totalCards) * 100).toFixed(1) + '%;background:' + col + ';height:100%;"></div>' : ''; };

      var maxHr = Math.max(1, Math.max.apply(null, st.hourlyCounts));
      var hrBars = st.hourlyCounts.map(function (cnt, hr) {
        var hPct = Math.round((cnt / maxHr) * 100);
        return '<div title="' + hr + ':00 — ' + cnt + ' 次複習" style="flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;">' +
          '<div style="width:100%;height:64px;display:flex;align-items:flex-end;">' +
            '<div style="width:100%;height:' + (cnt ? Math.max(6, hPct) : 2) + '%;background:' + (cnt ? '#34c759' : c.border) + ';border-radius:2px 2px 0 0;"></div>' +
          '</div>' +
          '<span style="font-size:9px;color:' + c.muted + ';">' + (hr % 3 === 0 ? hr : '') + '</span>' +
        '</div>';
      }).join('');

      m.body.innerHTML =
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px;">' +
          '<div style="display:flex;align-items:center;gap:8px;">' +
            '<label for="as-scope" style="font-size:12px;font-weight:600;">統計範圍：</label>' +
            '<select id="as-scope" style="padding:5px 10px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';">' +
              '<option value="all"' + (selectedScope === 'all' ? ' selected' : '') + '>全部集合 (' + allCards.length + ' 張)</option>' +
              allDecks.map(function (dk) { return '<option value="' + dk.id + '"' + (selectedScope === String(dk.id) ? ' selected' : '') + '>' + esc(dk.name) + '</option>'; }).join('') +
            '</select>' +
          '</div>' +
          '<div style="font-size:12px;color:' + c.muted + ';">今日複習 <strong>' + st.today.count + '</strong> 次 · 用時 <strong>' + Math.round(st.today.timeSec / 60) + '</strong> 分 · 連續 <strong>' + st.streak + '</strong> 天</div>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;margin-bottom:12px;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:6px;">' +
            '<strong style="font-size:13px;">卡片類型分佈（共 ' + scopeCards.length + ' 張）</strong>' +
            '<span style="font-size:11px;color:' + c.muted + ';">新卡 ' + ct.newCount + ' · 學習中 ' + ct.learnCount + ' · 年輕 ' + ct.youngCount + ' · 成熟 ' + ct.matureCount + ' · 暫停/擱置 ' + ct.suspendedBuriedCount + '</span>' +
          '</div>' +
          '<div style="display:flex;height:14px;border-radius:7px;overflow:hidden;background:' + c.border + ';">' +
            seg(ct.newCount, '#3b82f6') + seg(ct.learnCount, '#f97316') + seg(ct.youngCount, '#22c55e') + seg(ct.matureCount, '#15803d') + seg(ct.suspendedBuriedCount, '#a1a1aa') +
          '</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:12px;margin-bottom:12px;">' +
          '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
              '<strong style="font-size:13px;">未來 30 天到期預測 (Forecast)</strong>' +
              '<span style="font-size:10px;color:' + c.muted + ';"><span style="color:#60a5fa;">■</span> 年輕 <span style="color:#10b981;">■</span> 成熟</span>' +
            '</div>' +
            '<div style="display:flex;align-items:flex-end;gap:2px;">' + fcBars + '</div>' +
          '</div>' +
          '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
              '<strong style="font-size:13px;">近 30 天複習次數與耗時</strong>' +
              '<span style="font-size:10px;color:' + c.muted + ';">累計 ' + scopeLogs.length + ' 次</span>' +
            '</div>' +
            '<div style="display:flex;align-items:flex-end;gap:2px;">' + r30Bars + '</div>' +
          '</div>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;margin-bottom:12px;">' +
          '<strong style="font-size:13px;display:block;margin-bottom:8px;">複習熱力圖（近 26 週）</strong>' +
          '<div style="overflow-x:auto;"><svg width="' + (weeks * (cell + gap)) + '" height="' + (7 * (cell + gap)) + '">' + rects + '</svg></div>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;margin-bottom:12px;">' +
          '<strong style="font-size:13px;display:block;margin-bottom:8px;">真實記憶保留率 (True Retention) · 今日按鈕：重來 ' + st.today.again + ' / 困難 ' + st.today.hard + ' / 良好 ' + st.today.good + ' / 簡單 ' + st.today.easy + '</strong>' +
          '<table style="width:100%;border-collapse:collapse;font-size:12px;">' +
            '<thead><tr style="border-bottom:1px solid ' + c.border + ';color:' + c.muted + ';"><th style="text-align:left;padding:5px;">區間</th><th>年輕卡片</th><th>成熟卡片 (≥21天)</th><th>總計保留率</th><th>複習次數</th></tr></thead>' +
            '<tbody>' + st.retention.map(function (r) {
              return '<tr style="border-bottom:1px solid ' + c.border + ';"><td style="padding:6px 5px;font-weight:500;">' + r.label + '</td><td style="text-align:center;">' + r.youngPct + '</td><td style="text-align:center;">' + r.maturePct + '</td><td style="text-align:center;font-weight:700;">' + r.totalPct + '</td><td style="text-align:center;">' + r.total + '</td></tr>';
            }).join('') + '</tbody></table>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:12px;">' +
          '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;">' +
            '<strong style="font-size:12px;display:block;margin-bottom:8px;">卡片間隔分佈</strong>' +
            '<div style="display:flex;align-items:flex-end;gap:4px;">' + renderBars(st.ivlBuckets, c.accent, 68) + '</div>' +
          '</div>' +
          '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;">' +
            '<strong style="font-size:12px;display:block;margin-bottom:8px;">FSRS 難度分佈 (Difficulty 1–10)</strong>' +
            '<div style="display:flex;align-items:flex-end;gap:4px;">' + renderBars(st.fsrsDiffBuckets, '#a855f7', 68) + '</div>' +
          '</div>' +
          '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;">' +
            '<strong style="font-size:12px;display:block;margin-bottom:8px;">FSRS 穩定度 (Stability) / 簡易度</strong>' +
            '<div style="display:flex;align-items:flex-end;gap:4px;">' + renderBars(st.fsrsStabBuckets, '#06b6d4', 68) + '</div>' +
          '</div>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px 14px;">' +
          '<strong style="font-size:12px;display:block;margin-bottom:8px;">24 小時複習時段分佈</strong>' +
          '<div style="display:flex;align-items:flex-end;gap:2px;">' + hrBars + '</div>' +
        '</div>';

      var sel = m.body.querySelector('#as-scope');
      if (sel) {
        sel.onchange = function () {
          selectedScope = sel.value;
          renderScope();
        };
      }
    }

    var lastRenderedStats = null;
    var lastScopeCards = allCards;
    var lastScopeLabel = '全部集合';

    var origRenderScope = renderScope;
    renderScope = function () {
      origRenderScope();
      if (selectedScope === 'all') {
        lastScopeCards = allCards;
        lastScopeLabel = '全部集合';
        lastRenderedStats = computeAdvancedStats(allCards, allLogs, Date.now());
      } else {
        var td = allDecks.find(function (d) { return String(d.id) === selectedScope; });
        var ds = new Set();
        if (td) {
          ds.add(td.id);
          allDecks.forEach(function (d) { if (d.name && d.name.startsWith(td.name + '::')) ds.add(d.id); });
        }
        lastScopeCards = allCards.filter(function (cd) { return ds.has(cd.did) || (cd.odid != null && ds.has(cd.odid)); });
        var cs = new Set(lastScopeCards.map(function (cd) { return cd.id; }));
        var sl = allLogs.filter(function (lg) { return ds.has(lg.deckId) || cs.has(lg.cardId); });
        lastScopeLabel = td ? td.name : '牌組';
        lastRenderedStats = computeAdvancedStats(lastScopeCards, sl, Date.now());
      }
    };

    function exportStatsPng() {
      var st = lastRenderedStats;
      if (!st) return;
      var cvs = document.createElement('canvas');
      cvs.width = 1200;
      cvs.height = 760;
      var ctx = cvs.getContext('2d');
      var dark = c.isDark;
      ctx.fillStyle = dark ? '#1e1e22' : '#ffffff';
      ctx.fillRect(0, 0, cvs.width, cvs.height);

      ctx.fillStyle = dark ? '#f3f4f6' : '#111827';
      ctx.font = 'bold 26px -apple-system, BlinkMacSystemFont, "PingFang TC", sans-serif';
      ctx.fillText('Anki 學習統計報表 — ' + lastScopeLabel, 36, 52);

      ctx.fillStyle = dark ? '#9ca3af' : '#4b5563';
      ctx.font = '15px -apple-system, BlinkMacSystemFont, "PingFang TC", sans-serif';
      ctx.fillText('匯出時間：' + new Date().toLocaleString('zh-TW') + '   |   卡片總數：' + lastScopeCards.length + '   |   今日複習：' + st.today.count + ' 次   |   連續天數：' + st.streak + ' 天', 36, 82);

      // Card types stacked bar
      var ct = st.cardTypes;
      var tot = Math.max(1, lastScopeCards.length);
      var bx = 36, by = 112, bw = 1128, bh = 26;
      var segs = [
        { n: ct.newCount, col: '#3b82f6', lbl: '新卡 ' + ct.newCount },
        { n: ct.learnCount, col: '#f97316', lbl: '學習 ' + ct.learnCount },
        { n: ct.youngCount, col: '#22c55e', lbl: '年輕 ' + ct.youngCount },
        { n: ct.matureCount, col: '#15803d', lbl: '成熟 ' + ct.matureCount },
        { n: ct.suspendedBuriedCount, col: '#9ca3af', lbl: '暫停/擱置 ' + ct.suspendedBuriedCount }
      ];
      var curX = bx;
      segs.forEach(function (sg) {
        var w = (sg.n / tot) * bw;
        if (w > 0) {
          ctx.fillStyle = sg.col;
          ctx.fillRect(curX, by, w, bh);
          curX += w;
        }
      });
      ctx.font = '13px -apple-system, BlinkMacSystemFont, "PingFang TC", sans-serif';
      var lx = 36;
      segs.forEach(function (sg) {
        ctx.fillStyle = sg.col;
        ctx.fillRect(lx, by + 36, 12, 12);
        ctx.fillStyle = dark ? '#d1d5db' : '#374151';
        ctx.fillText(sg.lbl, lx + 18, by + 47);
        lx += 160;
      });

      // Forecast 30d bar chart
      ctx.fillStyle = dark ? '#f3f4f6' : '#111827';
      ctx.font = 'bold 17px -apple-system, BlinkMacSystemFont, "PingFang TC", sans-serif';
      ctx.fillText('未來 30 天到期預測 (Forecast)', 36, 206);
      var maxFc = Math.max(1, Math.max.apply(null, st.forecast30.map(function (f) { return f.total; })));
      var fcBaseY = 390, fcH = 160, barW = 14, gap = 4;
      st.forecast30.forEach(function (f, i) {
        var x = 36 + i * (barW + gap);
        var mh = (f.mature / maxFc) * fcH;
        var yh = (f.young / maxFc) * fcH;
        if (mh > 0) { ctx.fillStyle = '#10b981'; ctx.fillRect(x, fcBaseY - mh, barW, mh); }
        if (yh > 0) { ctx.fillStyle = '#60a5fa'; ctx.fillRect(x, fcBaseY - mh - yh, barW, yh); }
        if (i % 5 === 0) {
          ctx.fillStyle = dark ? '#9ca3af' : '#6b7280';
          ctx.font = '11px monospace';
          ctx.fillText('+' + i, x, fcBaseY + 16);
        }
      });

      // Reviews 30d bar chart
      ctx.fillStyle = dark ? '#f3f4f6' : '#111827';
      ctx.font = 'bold 17px -apple-system, BlinkMacSystemFont, "PingFang TC", sans-serif';
      ctx.fillText('近 30 天複習次數', 620, 206);
      var maxR30 = Math.max(1, Math.max.apply(null, st.reviews30.map(function (r) { return r.count; })));
      st.reviews30.forEach(function (r, i) {
        var x = 620 + i * (barW + gap);
        var rh = (r.count / maxR30) * fcH;
        ctx.fillStyle = r.count > 0 ? '#f59e0b' : (dark ? '#374151' : '#e5e7eb');
        ctx.fillRect(x, fcBaseY - Math.max(2, rh), barW, Math.max(2, rh));
        if (i % 6 === 0) {
          ctx.fillStyle = dark ? '#9ca3af' : '#6b7280';
          ctx.font = '11px monospace';
          ctx.fillText(r.dayKey.slice(5), x, fcBaseY + 16);
        }
      });

      // True Retention table
      ctx.fillStyle = dark ? '#f3f4f6' : '#111827';
      ctx.font = 'bold 17px -apple-system, BlinkMacSystemFont, "PingFang TC", sans-serif';
      ctx.fillText('真實記憶保留率 (True Retention)', 36, 460);
      var cols = ['區間', '年輕卡片', '成熟卡片 (≥21天)', '總計保留率', '複習次數'];
      var colX = [36, 260, 480, 720, 960];
      ctx.font = 'bold 14px -apple-system, BlinkMacSystemFont, "PingFang TC", sans-serif';
      ctx.fillStyle = dark ? '#9ca3af' : '#6b7280';
      cols.forEach(function (ch, idx) { ctx.fillText(ch, colX[idx], 492); });
      st.retention.forEach(function (r, rIdx) {
        var ry = 526 + rIdx * 34;
        ctx.strokeStyle = dark ? '#374151' : '#e5e7eb';
        ctx.beginPath(); ctx.moveTo(36, ry - 20); ctx.lineTo(1164, ry - 20); ctx.stroke();
        ctx.font = '14px -apple-system, BlinkMacSystemFont, "PingFang TC", sans-serif';
        ctx.fillStyle = dark ? '#f3f4f6' : '#111827';
        ctx.fillText(r.label, colX[0], ry);
        ctx.fillText(r.youngPct, colX[1], ry);
        ctx.fillText(r.maturePct, colX[2], ry);
        ctx.fillText(r.totalPct, colX[3], ry);
        ctx.fillText(String(r.total), colX[4], ry);
      });

      ctx.fillStyle = dark ? '#9ca3af' : '#6b7280';
      ctx.font = '12px -apple-system, BlinkMacSystemFont, "PingFang TC", sans-serif';
      ctx.fillText('今日評分分佈：重來 ' + st.today.again + ' / 困難 ' + st.today.hard + ' / 良好 ' + st.today.good + ' / 簡單 ' + st.today.easy, 36, 710);

      var a = document.createElement('a');
      a.href = cvs.toDataURL('image/png');
      a.download = 'Anki_Stats_' + new Date().toISOString().slice(0, 10) + '.png';
      a.click();
      toast('已匯出統計圖表 PNG');
    }

    renderScope();
    m.foot.innerHTML =
      '<div style="display:flex;gap:8px;margin-right:auto;flex-wrap:wrap;">' +
        '<button type="button" id="as-export-png" style="padding:6px 12px;font-size:12px;border-radius:5px;border:1px solid ' + c.accent + ';background:rgba(47,101,214,0.14);color:' + c.text + ';cursor:pointer;">🖼️ 匯出 PNG 報表</button>' +
        '<button type="button" id="as-print-pdf" style="padding:6px 12px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">🖨️ 列印 / 存為 PDF</button>' +
      '</div>' +
      '<button type="button" id="as-close" style="padding:6px 18px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">關閉</button>';
    m.foot.querySelector('#as-export-png').onclick = exportStatsPng;
    m.foot.querySelector('#as-print-pdf').onclick = function () { window.print(); };
    m.foot.querySelector('#as-close').onclick = function () { m.ov.remove(); };
  }

  // =========================================================================
  // UI C: iPadOS APPLE PENCIL SCRATCHPAD (手寫塗鴉板, shortcut: W)
  // Supports Retina DPR, Palm Rejection, Brush Width, and Save-as-Image Insert
  // =========================================================================
  function toggleScratchpad() {
    var existing = document.getElementById('anki-scratchpad-layer');
    if (existing) { existing.remove(); return; }

    var layer = document.createElement('div');
    layer.id = 'anki-scratchpad-layer';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-label', 'Apple Pencil 手寫塗鴉板');
    layer.style.cssText = 'position:fixed;inset:0;z-index:9990;pointer-events:auto;touch-action:none;';

    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var cssW = window.innerWidth;
    var cssH = window.innerHeight;
    var canvas = document.createElement('canvas');
    canvas.id = 'anki-scratchpad-canvas';
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.cssText = 'width:100%;height:100%;display:block;background:rgba(0,0,0,0.03);cursor:crosshair;touch-action:none;';
    layer.appendChild(canvas);

    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var color = document.documentElement.classList.contains('dark') ? '#60a5fa' : '#1d4ed8';
    var width = 4;
    var alpha = 1;
    var erasing = false;
    var penOnly = false;
    var palmReject = true;
    var autoLockedPen = false;
    var drawing = false;
    var activePointerId = null;
    var strokes = [];
    var curStroke = null;

    function acceptPointer(e) {
      if (window.__ANKI_PHASE5__ && typeof window.__ANKI_PHASE5__.shouldAcceptScratchpadPointer === 'function') {
        return window.__ANKI_PHASE5__.shouldAcceptScratchpadPointer(
          { pointerType: e.pointerType, width: e.width, height: e.height },
          { penOnly: penOnly, palmReject: palmReject }
        );
      }
      if (e.pointerType === 'touch' && penOnly) return false;
      if (e.pointerType === 'touch' && palmReject && ((e.width || 0) > 34 || (e.height || 0) > 34)) return false;
      return true;
    }

    function redraw() {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);
      strokes.forEach(function (st) {
        if (!st.pts.length) return;
        ctx.save();
        ctx.globalCompositeOperation = st.erase ? 'destination-out' : 'source-over';
        ctx.globalAlpha = st.erase ? 1 : (st.alpha != null ? st.alpha : 1);
        ctx.strokeStyle = st.color;
        ctx.fillStyle = st.color;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (st.pts.length === 1) {
          var r = st.erase ? Math.max(10, st.width * 2) : Math.max(1.5, st.width * 0.6);
          ctx.beginPath();
          ctx.arc(st.pts[0].x, st.pts[0].y, r, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(st.pts[0].x, st.pts[0].y);
          for (var i = 1; i < st.pts.length; i++) {
            var pressure = st.pts[i].p > 0 ? st.pts[i].p : 0.7;
            ctx.lineWidth = st.erase ? Math.max(18, st.width * 3) : Math.max(1.2, st.width * (0.65 + pressure * 0.7));
            ctx.lineTo(st.pts[i].x, st.pts[i].y);
          }
          ctx.stroke();
        }
        ctx.restore();
      });
      ctx.restore();
    }

    function exportTrimmedSketchBlob() {
      return new Promise(function (resolve, reject) {
        if (!strokes.length) {
          reject(new Error('畫布目前是空的，請先繪製內容再儲存'));
          return;
        }
        var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        strokes.forEach(function (st) {
          if (st.erase) return;
          var pad = Math.max(8, st.width * 1.5);
          st.pts.forEach(function (pt) {
            if (pt.x - pad < minX) minX = pt.x - pad;
            if (pt.y - pad < minY) minY = pt.y - pad;
            if (pt.x + pad > maxX) maxX = pt.x + pad;
            if (pt.y + pad > maxY) maxY = pt.y + pad;
          });
        });
        if (!isFinite(minX) || maxX <= minX || maxY <= minY) {
          reject(new Error('沒有可儲存的筆跡'));
          return;
        }
        minX = Math.max(0, Math.floor(minX - 12));
        minY = Math.max(0, Math.floor(minY - 12));
        maxX = Math.min(cssW, Math.ceil(maxX + 12));
        maxY = Math.min(cssH, Math.ceil(maxY + 12));
        var cropW = Math.max(32, maxX - minX);
        var cropH = Math.max(32, maxY - minY);

        var out = document.createElement('canvas');
        var scale = Math.min(2, dpr);
        out.width = Math.round(cropW * scale);
        out.height = Math.round(cropH * scale);
        var octx = out.getContext('2d');
        // Q4: Always export with opaque white background and dark high-contrast ink so images stay legible in both dark theme and Desktop Anki
        octx.fillStyle = '#ffffff';
        octx.fillRect(0, 0, out.width, out.height);
        octx.save();
        octx.scale(scale, scale);
        octx.translate(-minX, -minY);
        var mapInk = (window.__ANKI_PHASE5__ && typeof window.__ANKI_PHASE5__.mapStrokeColorForWhiteBg === 'function')
          ? window.__ANKI_PHASE5__.mapStrokeColorForWhiteBg
          : function (hex) { return String(hex || '').toLowerCase() === '#ffffff' ? '#111827' : (hex || '#111827'); };

        strokes.forEach(function (st) {
          if (!st.pts || !st.pts.length) return;
          octx.save();
          var isHl = !st.erase && st.alpha != null && st.alpha < 1;
          var ink = st.erase ? '#ffffff' : mapInk(st.color, isHl);
          octx.globalCompositeOperation = 'source-over';
          octx.globalAlpha = st.erase ? 1 : (st.alpha != null ? st.alpha : 1);
          octx.strokeStyle = ink;
          octx.fillStyle = ink;
          octx.lineCap = 'round';
          octx.lineJoin = 'round';
          if (st.pts.length === 1) {
            var r = st.erase ? Math.max(10, st.width * 2) : Math.max(1.5, st.width * 0.6);
            octx.beginPath();
            octx.arc(st.pts[0].x, st.pts[0].y, r, 0, Math.PI * 2);
            octx.fill();
          } else {
            octx.beginPath();
            octx.moveTo(st.pts[0].x, st.pts[0].y);
            for (var i = 1; i < st.pts.length; i++) {
              var pressure = st.pts[i].p > 0 ? st.pts[i].p : 0.7;
              octx.lineWidth = st.erase ? Math.max(18, st.width * 3) : Math.max(1.2, st.width * (0.65 + pressure * 0.7));
              octx.lineTo(st.pts[i].x, st.pts[i].y);
            }
            octx.stroke();
          }
          octx.restore();
        });
        octx.restore();

        out.toBlob(function (blob) {
          if (!blob) reject(new Error('無法產生手寫圖片'));
          else resolve(blob);
        }, 'image/png');
      });
    }

    function insertImgTagIntoField(el, imgTag) {
      if (!el || !document.body.contains(el)) return false;
      if (el.isContentEditable) {
        el.focus();
        var html = el.innerHTML || '';
        el.innerHTML = html + (html ? '<br>' : '') + imgTag;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      }
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
        var cur = el.value || '';
        var pos = typeof el.selectionStart === 'number' ? el.selectionStart : cur.length;
        var nextVal = cur.slice(0, pos) + (cur && pos > 0 ? '\n' : '') + imgTag + cur.slice(pos);
        var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        var setter = Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
        if (setter) setter.call(el, nextVal);
        else el.value = nextVal;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      return false;
    }

    async function saveSketchAndInsert() {
      try {
        var blob = await exportTrimmedSketchBlob();
        var fileName = 'sketch_' + Date.now() + '.png';
        var imgTag = '<img src="' + fileName + '" alt="手寫筆記" style="max-width:100%;border-radius:6px;">';
        var db = window.__ANKI_DB__;
        if (db && db.media) {
          await db.media.put({
            name: fileName,
            mimeType: 'image/png',
            blob: blob,
            updatedAt: Date.now()
          });
        }

        // Priority 1: Insert into active / last-focused card editor field
        var candidate = window.__ANKI_LAST_EDIT_FIELD__;
        if (!candidate || !document.body.contains(candidate) || candidate.offsetParent === null) {
          var editors = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]')).filter(function (el) {
            return !el.closest('#anki-scratchpad-layer') && el.offsetParent !== null;
          });
          candidate = editors.length ? editors[editors.length - 1] : null;
        }
        if (candidate && insertImgTagIntoField(candidate, imgTag)) {
          toast('✅ 已將手寫圖片 ' + fileName + ' 插入編輯欄位！');
          layer.remove();
          return;
        }

        // Priority 2: Append to current reviewing card's back/last field with field name + Undo stack button (Q4)
        var ctxRev = window.__ANKI_REVIEW_CTX__;
        if (db && db.notes && ctxRev && ctxRev.card && ctxRev.card.nid) {
          var note = await db.notes.get(ctxRev.card.nid);
          if (note && Array.isArray(note.flds) && note.flds.length > 0) {
            var targetIdx = note.flds.length > 1 ? note.flds.length - 1 : 0;
            var fieldName = '欄位 #' + (targetIdx + 1);
            try {
              if (db.models && note.mid != null) {
                var model = await db.models.get(note.mid);
                if (model && Array.isArray(model.flds) && model.flds[targetIdx] && model.flds[targetIdx].name) {
                  fieldName = model.flds[targetIdx].name;
                }
              }
            } catch (e) {}
            var prev = String(note.flds[targetIdx] || '');
            var nextFlds = note.flds.slice();
            nextFlds[targetIdx] = prev + (prev ? '<div style="margin-top:8px;">' : '<div>') + imgTag + '</div>';
            window.__ANKI_UNDO_NEXT_LABEL__ = '插入手寫圖片（' + fieldName + '）';
            await db.notes.update(note.id, {
              flds: nextFlds,
              mod: Math.floor(Date.now() / 1000)
            });
            if (window.__ANKI_UNDO_MANAGER__ && typeof window.__ANKI_UNDO_MANAGER__.flushNow === 'function') {
              window.__ANKI_UNDO_MANAGER__.flushNow();
            }
            if (typeof ctxRev.reloadCard === 'function') ctxRev.reloadCard();
            showActionToast(
              '✅ 已存圖並插入「' + fieldName + '」欄位（' + fileName + '）',
              '復原',
              async function () {
                if (typeof window.__ANKI_UNDO__ === 'function') {
                  await window.__ANKI_UNDO__(function () {
                    if (ctxRev && typeof ctxRev.reloadCard === 'function') ctxRev.reloadCard();
                  });
                }
              }
            );
            layer.remove();
            return;
          }
        }

        // Priority 3: Fallback save/download image
        if (typeof window.__ANKI_SAVE_OR_SHARE_BLOB__ === 'function') {
          window.__ANKI_SAVE_OR_SHARE_BLOB__(blob, fileName);
        } else {
          var u = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = u;
          a.download = fileName;
          a.click();
          setTimeout(function () { URL.revokeObjectURL(u); }, 5000);
        }
        toast('✅ 已儲存手寫圖片 ' + fileName);
      } catch (err) {
        toast('⚠️ ' + (err && err.message ? err.message : err));
      }
    }

    canvas.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'pen' && palmReject && !penOnly && !autoLockedPen) {
        penOnly = true;
        autoLockedPen = true;
        syncPalmToggleUi();
        toast('✏️ 偵測到 Apple Pencil，已自動啟用防手掌誤觸（僅筆跡）');
      }
      if (!acceptPointer(e)) return;
      e.preventDefault();
      drawing = true;
      activePointerId = e.pointerId;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      curStroke = {
        color: color,
        width: width,
        alpha: alpha,
        erase: erasing,
        pts: [{ x: e.clientX, y: e.clientY, p: e.pressure || 0.7 }]
      };
      strokes.push(curStroke);
      redraw();
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!drawing || !curStroke || (activePointerId != null && e.pointerId !== activePointerId)) return;
      if (!acceptPointer(e)) return;
      e.preventDefault();
      curStroke.pts.push({ x: e.clientX, y: e.clientY, p: e.pressure || 0.7 });
      redraw();
    });
    function endStroke(e) {
      if (activePointerId != null && e && e.pointerId !== activePointerId) return;
      drawing = false;
      activePointerId = null;
      curStroke = null;
    }
    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);

    var bar = document.createElement('div');
    bar.id = 'anki-scratchpad-toolbar';
    bar.style.cssText = 'position:fixed;top:max(10px, env(safe-area-inset-top, 10px));left:50%;transform:translateX(-50%);z-index:9991;display:flex;align-items:center;flex-wrap:wrap;justify-content:center;gap:6px;max-width:calc(100vw - 20px);padding:7px 11px;border-radius:12px;background:rgba(28,28,32,0.94);color:#fff;border:1px solid rgba(255,255,255,0.16);box-shadow:0 8px 24px rgba(0,0,0,0.4);font-size:12px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;touch-action:manipulation;';
    var colors = [
      { hex: '#60a5fa', name: '藍色畫筆' },
      { hex: '#f87171', name: '紅色畫筆' },
      { hex: '#34d399', name: '綠色畫筆' },
      { hex: '#fbbf24', name: '黃色畫筆' },
      { hex: '#ffffff', name: '白色畫筆' },
      { hex: '#111827', name: '黑色畫筆' }
    ];
    bar.innerHTML =
      '<span style="font-weight:600;margin-right:2px;">✏️ 塗鴉板</span>' +
      colors.map(function (cl) {
        return '<button type="button" data-sp-col="' + cl.hex + '" aria-label="' + cl.name + '" title="' + cl.name + '" style="width:22px;height:22px;border-radius:50%;background:' + cl.hex + ';border:1.5px solid rgba(255,255,255,0.55);cursor:pointer;"></button>';
      }).join('') +
      '<span style="display:inline-flex;align-items:center;gap:4px;padding:0 4px;border-left:1px solid rgba(255,255,255,0.2);border-right:1px solid rgba(255,255,255,0.2);">' +
        '<button type="button" data-sp-w="2" aria-label="細筆 2px" style="padding:3px 6px;border-radius:4px;border:1px solid rgba(255,255,255,0.25);background:transparent;color:#fff;cursor:pointer;">細</button>' +
        '<button type="button" data-sp-w="4" aria-label="中筆 4px" style="padding:3px 6px;border-radius:4px;border:1px solid #60a5fa;background:rgba(96,165,250,0.22);color:#fff;cursor:pointer;">中</button>' +
        '<button type="button" data-sp-w="8" aria-label="粗筆 8px" style="padding:3px 6px;border-radius:4px;border:1px solid rgba(255,255,255,0.25);background:transparent;color:#fff;cursor:pointer;">粗</button>' +
        '<button type="button" id="sp-highlighter" aria-label="螢光筆模式" style="padding:3px 6px;border-radius:4px;border:1px solid rgba(255,255,255,0.25);background:transparent;color:#fde047;cursor:pointer;">螢光</button>' +
        '<input type="range" id="sp-width-range" aria-label="筆刷粗細" min="1" max="20" value="4" style="width:62px;accent-color:#60a5fa;cursor:pointer;" />' +
        '<span id="sp-width-val" style="min-width:28px;font-variant-numeric:tabular-nums;">4px</span>' +
      '</span>' +
      '<button type="button" id="sp-palm-toggle" aria-label="切換防手掌誤觸模式" style="padding:4px 8px;border-radius:5px;border:1px solid #34d399;background:rgba(52,211,153,0.16);color:#a7f3d0;cursor:pointer;">✋ 防誤觸: 筆+手</button>' +
      '<button type="button" id="sp-erase" aria-label="切換橡皮擦" style="padding:4px 8px;border-radius:5px;border:1px solid rgba(255,255,255,0.25);background:transparent;color:#fff;cursor:pointer;">橡皮擦</button>' +
      '<button type="button" id="sp-undo" aria-label="復原上一筆" style="padding:4px 8px;border-radius:5px;border:1px solid rgba(255,255,255,0.25);background:transparent;color:#fff;cursor:pointer;">復原</button>' +
      '<button type="button" id="sp-clear" aria-label="清除全部筆跡" style="padding:4px 8px;border-radius:5px;border:1px solid rgba(255,255,255,0.25);background:transparent;color:#fff;cursor:pointer;">清除</button>' +
      '<button type="button" id="sp-save-insert" aria-label="存成圖片並插入欄位" style="padding:4px 10px;border-radius:5px;border:none;background:#059669;color:#fff;font-weight:600;cursor:pointer;">💾 存圖插入欄位</button>' +
      '<button type="button" id="sp-close" aria-label="關閉塗鴉板" style="padding:4px 10px;border-radius:5px;border:none;background:#2f65d6;color:#fff;font-weight:600;cursor:pointer;">完成</button>';

    var widthRange = bar.querySelector('#sp-width-range');
    var widthVal = bar.querySelector('#sp-width-val');
    var palmBtn = bar.querySelector('#sp-palm-toggle');
    var hlBtn = bar.querySelector('#sp-highlighter');

    function syncWidthUi() {
      if (widthRange) widthRange.value = String(width);
      if (widthVal) widthVal.textContent = width + 'px';
      bar.querySelectorAll('[data-sp-w]').forEach(function (b) {
        var active = !erasing && alpha === 1 && Number(b.getAttribute('data-sp-w')) === width;
        b.style.borderColor = active ? '#60a5fa' : 'rgba(255,255,255,0.25)';
        b.style.background = active ? 'rgba(96,165,250,0.22)' : 'transparent';
      });
      if (hlBtn) {
        hlBtn.style.borderColor = (!erasing && alpha < 1) ? '#fde047' : 'rgba(255,255,255,0.25)';
        hlBtn.style.background = (!erasing && alpha < 1) ? 'rgba(253,224,71,0.22)' : 'transparent';
      }
    }

    function syncPalmToggleUi() {
      if (!palmBtn) return;
      if (penOnly) {
        palmBtn.textContent = '✏️ 僅 Apple Pencil';
        palmBtn.style.borderColor = '#60a5fa';
        palmBtn.style.background = 'rgba(96,165,250,0.24)';
        palmBtn.style.color = '#dbeafe';
      } else {
        palmBtn.textContent = '✋ 防誤觸: 筆+手';
        palmBtn.style.borderColor = '#34d399';
        palmBtn.style.background = 'rgba(52,211,153,0.16)';
        palmBtn.style.color = '#a7f3d0';
      }
    }

    bar.querySelectorAll('[data-sp-col]').forEach(function (b) {
      b.onclick = function () {
        color = b.getAttribute('data-sp-col');
        erasing = false;
        syncWidthUi();
      };
    });
    bar.querySelectorAll('[data-sp-w]').forEach(function (b) {
      b.onclick = function () {
        width = Number(b.getAttribute('data-sp-w')) || 4;
        alpha = 1;
        erasing = false;
        syncWidthUi();
      };
    });
    if (hlBtn) {
      hlBtn.onclick = function () {
        width = 14;
        alpha = 0.35;
        erasing = false;
        syncWidthUi();
      };
    }
    if (widthRange) {
      widthRange.oninput = function () {
        width = Math.max(1, Math.min(20, Number(widthRange.value) || 4));
        erasing = false;
        syncWidthUi();
      };
    }
    if (palmBtn) {
      palmBtn.onclick = function () {
        penOnly = !penOnly;
        syncPalmToggleUi();
        toast(penOnly ? '已切換：僅接受 Apple Pencil 筆跡（完全忽略手掌／手指）' : '已切換：允許手指與觸控筆（仍自動忽略大面積手掌誤觸）');
      };
    }
    bar.querySelector('#sp-erase').onclick = function () {
      erasing = !erasing;
      toast(erasing ? '已切換為橡皮擦' : '已切換為畫筆');
      syncWidthUi();
    };
    bar.querySelector('#sp-undo').onclick = function () { strokes.pop(); redraw(); };
    bar.querySelector('#sp-clear').onclick = function () { strokes = []; redraw(); };
    bar.querySelector('#sp-save-insert').onclick = saveSketchAndInsert;
    bar.querySelector('#sp-close').onclick = function () { layer.remove(); };

    layer.appendChild(bar);
    document.body.appendChild(layer);
    syncWidthUi();
    syncPalmToggleUi();
  }

  // =========================================================================
  // UI D: iPadOS GESTURES (REAL 3-DIRECTION SWIPES — DEFAULT OFF) & GAMEPAD
  // =========================================================================
  var INPUT_CFG_KEY = 'anki_ipad_input_cfg_v1';
  function loadInputCfg() {
    var def = { swipesEnabled: false, tapZonesEnabled: false, gamepadEnabled: true, swipesUserSet: false };
    try {
      var parsed = JSON.parse(localStorage.getItem(INPUT_CFG_KEY) || '{}') || {};
      var merged = Object.assign({}, def, parsed);
      // Phase 5: swipes default OFF unless user explicitly enabled them in v23 settings
      if (!parsed.swipesUserSet) merged.swipesEnabled = false;
      return merged;
    } catch (e) {
      return def;
    }
  }
  function saveInputCfg(cfg) {
    try { localStorage.setItem(INPUT_CFG_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  function openInputControlsModal() {
    var cfg = loadInputCfg();
    var m = makeModal('anki-input-cfg-dlg', 'iPad 手勢、點擊區與藍牙手把設定', 520);
    var c = m.c;
    var pads = (navigator.getGamepads ? Array.from(navigator.getGamepads()).filter(Boolean) : []);

    m.body.innerHTML =
      '<div style="display:flex;flex-direction:column;gap:12px;font-size:13px;">' +
        '<label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer;"><input type="checkbox" id="ic-swipes" ' + (cfg.swipesEnabled ? 'checked' : '') + ' style="margin-top:3px;accent-color:' + c.accent + ';" /><span>啟用複習頁滑動手勢（預設關閉；左滑：更多選單、右滑：復原上一步、卡片頂端下滑：開啟手寫塗鴉板；已避開左側邊緣以防與 iPad 返回手勢衝突）</span></label>' +
        '<label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer;"><input type="checkbox" id="ic-taps" ' + (cfg.tapZonesEnabled ? 'checked' : '') + ' style="margin-top:3px;accent-color:' + c.accent + ';" /><span>啟用解答畫面左右點擊區（點最左側 = 重來、點最右側 = 良好，中間忽略）</span></label>' +
        '<label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer;"><input type="checkbox" id="ic-pad" ' + (cfg.gamepadEnabled ? 'checked' : '') + ' style="margin-top:3px;accent-color:' + c.accent + ';" /><span>啟用藍牙遊戲手把控制 (8BitDo / Xbox / DualSense：A=顯示答案/良好、B=重來、X=困難、Y=簡單、L1=語音)</span></label>' +
        '<div style="padding:10px 12px;border-radius:6px;background:' + c.bgPanel + ';border:1px solid ' + c.border + ';font-size:12px;color:' + c.muted + ';">' +
          '目前偵測到的手把：<strong>' + (pads.length ? esc(pads.map(function (p) { return p.id; }).join(', ')) : '尚未連線（請按手把任意鍵喚醒）') + '</strong>' +
        '</div>' +
      '</div>';

    m.foot.innerHTML =
      '<button type="button" id="ic-scratch" style="padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">立即開啟手寫塗鴉板 (W)</button>' +
      '<button type="button" id="ic-save" style="padding:6px 18px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">儲存</button>';

    m.foot.querySelector('#ic-scratch').onclick = function () { m.ov.remove(); toggleScratchpad(); };
    m.foot.querySelector('#ic-save').onclick = function () {
      saveInputCfg({
        swipesEnabled: m.body.querySelector('#ic-swipes').checked,
        swipesUserSet: true,
        tapZonesEnabled: m.body.querySelector('#ic-taps').checked,
        gamepadEnabled: m.body.querySelector('#ic-pad').checked
      });
      m.ov.remove();
      toast('已儲存 iPad 手勢與手把設定');
    };
  }

  function showActionToast(message, actionLabel, onAction) {
    var old = document.getElementById('anki-action-toast');
    if (old) old.remove();
    var box = document.createElement('div');
    box.id = 'anki-action-toast';
    box.setAttribute('role', 'status');
    box.style.cssText = 'position:fixed;bottom:78px;left:50%;transform:translateX(-50%);z-index:10090;display:flex;align-items:center;gap:10px;background:#1f2328;color:#fff;font-size:13px;padding:8px 14px;border-radius:10px;box-shadow:0 10px 26px rgba(0,0,0,0.42);border:1px solid rgba(255,255,255,0.16);max-width:calc(100vw - 24px);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC",sans-serif;';
    var msgSpan = document.createElement('span');
    msgSpan.textContent = message;
    box.appendChild(msgSpan);
    if (actionLabel && typeof onAction === 'function') {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'anki-action-toast-btn';
      btn.textContent = actionLabel;
      btn.style.cssText = 'padding:4px 10px;font-size:12px;font-weight:600;border-radius:6px;border:none;background:#3b82f6;color:#fff;cursor:pointer;white-space:nowrap;';
      btn.onclick = function () {
        box.remove();
        onAction();
      };
      box.appendChild(btn);
    }
    document.body.appendChild(box);
    setTimeout(function () { if (box.parentNode) box.remove(); }, 5500);
  }

  window.addEventListener('anki:db-changed', function (ev) {
    if (ev && ev.detail && (ev.detail.action === 'undo' || ev.detail.action === 'redo')) {
      var ctxRev = window.__ANKI_REVIEW_CTX__;
      if (ctxRev && typeof ctxRev.reloadCard === 'function') {
        ctxRev.reloadCard();
      }
    }
  });

  // Real 3-Direction Touch Swipes in Reviewer (opt-in, default OFF; Q5 hardened)
  var touchStart = null;
  document.addEventListener('touchstart', function (e) {
    if (!window.__ANKI_REVIEW_CTX__ || !window.__ANKI_REVIEW_CTX__.card) return;
    if (document.getElementById('anki-scratchpad-layer')) return;
    if (e.touches.length !== 1) {
      touchStart = null;
      return;
    }
    var blocked = Boolean(
      window.__ANKI_PHASE5__ &&
      typeof window.__ANKI_PHASE5__.isSwipeStartBlocked === 'function' &&
      window.__ANKI_PHASE5__.isSwipeStartBlocked(e.target)
    );
    var scrollEl = document.querySelector('.anki-native-scroll-wrap');
    touchStart = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      t: Date.now(),
      scrollTop: scrollEl ? scrollEl.scrollTop : 0,
      isBlockedTarget: blocked,
      isMultiTouch: false
    };
  }, { passive: true });

  document.addEventListener('touchmove', function (e) {
    if (touchStart && e.touches.length > 1) {
      touchStart.isMultiTouch = true;
    }
  }, { passive: true });

  document.addEventListener('touchend', function (e) {
    if (!touchStart || !window.__ANKI_REVIEW_CTX__ || !window.__ANKI_REVIEW_CTX__.card) return;
    if (document.getElementById('anki-scratchpad-layer')) { touchStart = null; return; }
    var cfg = loadInputCfg();
    var end = e.changedTouches[0];
    var dx = end.clientX - touchStart.x;
    var dy = end.clientY - touchStart.y;
    var dt = Date.now() - touchStart.t;
    var startX = touchStart.x;
    var scrollTop = touchStart.scrollTop;
    var isBlockedTarget = touchStart.isBlockedTarget;
    var isMultiTouch = touchStart.isMultiTouch || (e.touches && e.touches.length > 0);
    touchStart = null;

    var swipeAction = (window.__ANKI_PHASE5__ && typeof window.__ANKI_PHASE5__.classifyReviewSwipe === 'function')
      ? window.__ANKI_PHASE5__.classifyReviewSwipe({
          swipesEnabled: cfg.swipesEnabled,
          dx: dx,
          dy: dy,
          dt: dt,
          startX: startX,
          scrollTop: scrollTop,
          isBlockedTarget: isBlockedTarget,
          isMultiTouch: isMultiTouch
        })
      : null;

    if (swipeAction === 'more' && window.__ANKI_OPEN_MORE_MENU__) {
      var ctx = window.__ANKI_REVIEW_CTX__;
      window.__ANKI_OPEN_MORE_MENU__(ctx.card, ctx.deck, ctx.skipCard, ctx.reloadCard, null);
    } else if (swipeAction === 'undo') {
      if (typeof window.__ANKI_UNDO__ === 'function') {
        Promise.resolve(window.__ANKI_UNDO__()).then(function (ok) {
          if (ok) {
            showActionToast('↩ 已復原', '重做', function () {
              if (typeof window.__ANKI_REDO__ === 'function') window.__ANKI_REDO__();
            });
          }
        });
      } else {
        toast('目前無可復原的操作');
      }
    } else if (swipeAction === 'scratchpad') {
      toggleScratchpad();
    }

    if (!isBlockedTarget && !isMultiTouch && cfg.tapZonesEnabled && dt < 280 && Math.abs(dx) < 12 && Math.abs(dy) < 12 && window.__ANKI_REVIEW_CTX__.isAnswer) {
      var ratio = end.clientX / window.innerWidth;
      if (ratio < 0.18) {
        var againBtn = document.querySelector('.anki-native-rate-btn.rate-again');
        if (againBtn) againBtn.click();
      } else if (ratio > 0.82) {
        var goodBtn = document.querySelector('.anki-native-rate-btn.rate-good');
        if (goodBtn) goodBtn.click();
      }
    }
  }, { passive: true });

  // Gamepad polling (8BitDo / Xbox / DualSense)
  var prevButtons = [];
  function pollGamepad() {
    var cfg = loadInputCfg();
    if (cfg.gamepadEnabled && navigator.getGamepads && window.__ANKI_REVIEW_CTX__ && window.__ANKI_REVIEW_CTX__.card) {
      var pads = navigator.getGamepads();
      var pad = pads && (pads[0] || pads[1]);
      if (pad && pad.buttons) {
        var pressed = function (idx) { return pad.buttons[idx] && pad.buttons[idx].pressed && !prevButtons[idx]; };
        if (pressed(0)) { // A -> Show Answer / Good
          var sa = document.querySelector('.anki-native-show-answer') || document.querySelector('.anki-native-rate-btn.rate-good');
          if (sa) sa.click();
        } else if (pressed(1)) { // B -> Again
          var ag = document.querySelector('.anki-native-rate-btn.rate-again');
          if (ag) ag.click();
        } else if (pressed(2)) { // X -> Hard
          var hd = document.querySelector('.anki-native-rate-btn.rate-hard');
          if (hd) hd.click();
        } else if (pressed(3)) { // Y -> Easy
          var es = document.querySelector('.anki-native-rate-btn.rate-easy');
          if (es) es.click();
        } else if (pressed(4)) { // L1 -> Replay audio
          var au = document.querySelector('.anki-sound-play-btn') || document.querySelector('.anki-tts-play-btn');
          if (au) au.click();
        }
        prevButtons = pad.buttons.map(function (b) { return !!b.pressed; });
      }
    }
    requestAnimationFrame(pollGamepad);
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(pollGamepad);

  // Global 'W' shortcut for Scratchpad when reviewing
  window.addEventListener('keydown', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'w' || e.key === 'W')) {
      if (window.__ANKI_REVIEW_CTX__ && window.__ANKI_REVIEW_CTX__.card) {
        e.preventDefault();
        toggleScratchpad();
      }
    }
  });

  window.__ANKI_OPEN_CSV_IMPORT__ = openCsvImportModal;
  window.__ANKI_OPEN_ADV_STATS__ = openAdvancedStatsModal;
  window.__ANKI_TOGGLE_SCRATCHPAD__ = toggleScratchpad;
  window.__ANKI_OPEN_INPUT_CFG__ = openInputControlsModal;
})();
