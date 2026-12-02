(function () {
  'use strict';

  var WEIGHTS_KEY = 'anki_ipad_fsrs_weights_v1';
  // Official Anki 25.x FSRS-6 default 21 parameters (w[0..20])
  var DEFAULT_W = [
    0.212, 1.2931, 2.3065, 8.2956,
    6.4133, 0.8334, 3.0194, 0.001,
    1.8722, 0.1666, 0.796, 1.4835,
    0.0614, 0.2629, 1.6483, 0.6014,
    1.8729, 0.5425, 0.0912, 0.0658,
    0.1542
  ];

  var S_MIN = 0.001;
  var S_MAX = 36500;
  function clampS(s) {
    return Math.max(S_MIN, Math.min(S_MAX, s));
  }
  function getDefaultNextDayStartsAt() {
    if (typeof window !== 'undefined' && window.__ANKI_PREFS__ && window.__ANKI_PREFS__.nextDayStartsAt != null) {
      return Number(window.__ANKI_PREFS__.nextDayStartsAt);
    }
    return 4;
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

  // Safe parameter bounds per FSRS-6 specification (21 parameters, sMin=0.001)
  var BOUNDS = [
    [S_MIN, 100], [S_MIN, 100], [S_MIN, 100], [S_MIN, 100],
    [1.0, 10.0], [0.001, 4.0], [0.001, 4.0], [0.001, 0.75],
    [0.0, 4.5], [0.0, 0.8], [0.001, 3.5], [0.001, 5.0],
    [0.001, 0.25], [0.001, 0.9], [0.0, 4.0], [0.0, 1.0],
    [1.0, 6.0], [0.0, 2.0], [0.0, 2.0], [0.0, 0.8],
    [0.1, 0.8]
  ];

  // Losslessly migrate legacy 19-param FSRS-5 weights to 21-param FSRS-6:
  // w[19] = 0.0 (no S^-w19 damping) and w[20] = 0.5 (exact FSRS-5 decay=-0.5, factor=19/81).
  function migrateWeightsToFsrs6(arr) {
    if (!Array.isArray(arr)) return DEFAULT_W.slice();
    var nums = arr.map(Number);
    if (!nums.every(function (v) { return Number.isFinite(v); })) return DEFAULT_W.slice();
    if (nums.length === 21) return nums;
    if (nums.length === 19) return nums.concat([0.0, 0.5]);
    return DEFAULT_W.slice();
  }

  function fsrsDecayFactor(w) {
    var w20 = Math.max(0.1, Math.min(0.8, Number(w && w[20] != null ? w[20] : 0.1542)));
    var decay = -w20;
    var factor = Math.pow(0.9, -1 / w20) - 1;
    return { decay: decay, factor: factor, w20: w20 };
  }

  function parseWeightsString(str) {
    var parts = String(str || '')
      .replace(/[\[\]\s]+/g, ' ')
      .trim()
      .split(/[\s,;]+/)
      .filter(Boolean);
    if (parts.length !== 21 && parts.length !== 19) {
      throw new Error('FSRS-6 需包含 21 個數值權重（亦可貼上舊版 FSRS-5 的 19 個權重自動遷移；目前輸入 ' + parts.length + ' 個）。');
    }
    var nums = [];
    for (var i = 0; i < parts.length; i++) {
      var n = Number(parts[i]);
      if (!Number.isFinite(n)) {
        throw new Error('第 ' + (i + 1) + ' 個權重不是有效數字：' + parts[i]);
      }
      nums.push(n);
    }
    var migrated = migrateWeightsToFsrs6(nums);
    var out = [];
    for (var j = 0; j < 21; j++) {
      var lo = BOUNDS[j][0], hi = BOUNDS[j][1];
      out.push(Math.round(Math.max(lo, Math.min(hi, migrated[j])) * 100000) / 100000);
    }
    return out;
  }

  function loadCustomWeights(deckId) {
    try {
      var map = (typeof window !== 'undefined' && window.__ANKI_STORE__)
        ? window.__ANKI_STORE__.getFsrsWeights()
        : JSON.parse(localStorage.getItem(WEIGHTS_KEY) || 'null');
      if (!map || typeof map !== 'object') return null;
      var w = map[String(deckId)] || map['default'];
      if (Array.isArray(w) && (w.length === 21 || w.length === 19) && w.every(function (v) { return Number.isFinite(Number(v)); })) {
        return migrateWeightsToFsrs6(w);
      }
    } catch (e) {}
    return null;
  }

  function saveCustomWeights(deckId, weights) {
    var map = {};
    try {
      map = (typeof window !== 'undefined' && window.__ANKI_STORE__)
        ? window.__ANKI_STORE__.getFsrsWeights()
        : (JSON.parse(localStorage.getItem(WEIGHTS_KEY) || '{}') || {});
    } catch (e) { map = {}; }
    if (!weights) {
      delete map[String(deckId || 'default')];
    } else {
      map[String(deckId || 'default')] = migrateWeightsToFsrs6(weights);
    }
    if (typeof window !== 'undefined' && window.__ANKI_STORE__) {
      window.__ANKI_STORE__.setFsrsWeights(map);
    } else {
      try { localStorage.setItem(WEIGHTS_KEY, JSON.stringify(map)); } catch (e) {}
    }
  }

  function getActiveWeights(deckId) {
    return loadCustomWeights(deckId) || DEFAULT_W.slice();
  }

  // Group reviewLogs into per-card chronological sequences of { rating (1..4), elapsedDays, sameStudyDay }
  function buildCardSequences(reviewLogs, nextDayStartsAt) {
    var cutoff = nextDayStartsAt != null ? Number(nextDayStartsAt) : getDefaultNextDayStartsAt();
    var byCard = new Map();
    (reviewLogs || []).forEach(function (log) {
      if (!log || !log.cardId || !log.rating || !log.reviewedAt) return;
      var r = Number(log.rating);
      if (r < 1 || r > 4) return;
      var tsMs = Number(log.reviewedAt);
      if (tsMs > 0 && tsMs < 1e11) tsMs = tsMs * 1000;
      var cid = String(log.cardId);
      if (!byCard.has(cid)) byCard.set(cid, []);
      byCard.get(cid).push({
        rating: r,
        reviewedAt: tsMs,
        lastIvl: Number(log.lastIvl || 0)
      });
    });

    var sequences = [];
    byCard.forEach(function (arr) {
      arr.sort(function (a, b) { return a.reviewedAt - b.reviewedAt; });
      if (arr.length >= 2) {
        var steps = [];
        for (var i = 0; i < arr.length; i++) {
          var dayDiff = i === 0 ? 0 : getStudyDayDiff(arr[i].reviewedAt, arr[i - 1].reviewedAt, cutoff);
          steps.push({ rating: arr[i].rating, elapsedDays: dayDiff, sameStudyDay: i > 0 && dayDiff === 0 });
        }
        sequences.push(steps);
      }
    });
    return sequences;
  }

  function evaluateFsrsWeights(weights, sequences) {
    var w = migrateWeightsToFsrs6(weights || DEFAULT_W);
    var df = fsrsDecayFactor(w);
    var clampD = function (d) { return Math.max(1, Math.min(10, d)); };
    var rawInitD = function (g) { return w[4] - Math.exp(w[5] * (g - 1)) + 1; };
    var initD = function (g) { return clampD(rawInitD(g)); };
    var initS = function (g) { return clampS(w[g - 1]); };

    var totalLoss = 0;
    var count = 0;
    var bins = new Array(10).fill(0).map(function () { return { pred: 0, actual: 0, n: 0 }; });
    var finalStates = [];

    for (var sIdx = 0; sIdx < sequences.length; sIdx++) {
      var seq = sequences[sIdx];
      var s = initS(seq[0].rating);
      var d = initD(seq[0].rating);

      for (var i = 1; i < seq.length; i++) {
        var step = seq[i];
        var isSameDay = step.sameStudyDay != null ? Boolean(step.sameStudyDay) : (step.elapsedDays === 0);
        var d0 = rawInitD(4); // D2: unclamped init_difficulty(4)
        var nextD = clampD(w[7] * d0 + (1 - w[7]) * (d - w[6] * (step.rating - 3) * ((10 - d) / 9)));
        var nextS;
        if (isSameDay) {
          // D3 + D4 + D5b: same study day short-term stability
          var sinc = Math.exp(w[17] * (step.rating - 3 + w[18])) * Math.pow(clampS(s), -(w[19] || 0));
          if (step.rating >= 2) sinc = Math.max(1, sinc);
          nextS = clampS(s * sinc);
        } else {
          var elapsed = Math.max(1, Number(step.elapsedDays) || 1);
          var r = Math.pow(1 + df.factor * (elapsed / clampS(s)), df.decay);
          var p = Math.max(1e-6, Math.min(1 - 1e-6, r));
          var y = step.rating === 1 ? 0 : 1;

          totalLoss += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
          count++;

          var bIdx = Math.min(9, Math.floor(p * 10));
          bins[bIdx].pred += p;
          bins[bIdx].actual += y;
          bins[bIdx].n++;

          if (step.rating === 1) {
            // D1 (pre-review d) + D4 (S_MIN/S_MAX) + D5a (s / exp(w17*w18) cap)
            var rawForgetS1 = clampS(w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]));
            var forgetCapS1 = s / Math.exp((w[17] || 0) * (w[18] || 0));
            nextS = clampS(Math.min(rawForgetS1, forgetCapS1));
          } else {
            // D1 (pre-review d) + D4 (S_MIN/S_MAX)
            var hardPen = step.rating === 2 ? w[15] : 1;
            var easyBon = step.rating === 4 ? w[16] : 1;
            var mult = Math.exp(w[8]) * (11 - d) * Math.pow(clampS(s), -w[9]) * (Math.exp((1 - r) * w[10]) - 1) * hardPen * easyBon;
            nextS = clampS(s * (1 + mult));
          }
        }
        d = nextD;
        s = nextS;
      }
      finalStates.push({ s: s, d: d });
    }

    if (count === 0) {
      return { logLoss: 0, rmse: 0, sampleCount: 0, finalStates: finalStates };
    }

    var sqErr = 0;
    bins.forEach(function (b) {
      if (b.n > 0) {
        var diff = (b.pred / b.n) - (b.actual / b.n);
        sqErr += b.n * diff * diff;
      }
    });

    return {
      logLoss: totalLoss / count,
      rmse: Math.sqrt(sqErr / count),
      sampleCount: count,
      finalStates: finalStates
    };
  }

  var MIN_OPTIMIZE_SAMPLES = 100;
  var RECOMMENDED_OPTIMIZE_SAMPLES = 1000;

  // Coordinate-descent optimizer over key FSRS-6 parameters with L2 regularization toward DEFAULT_W
  // Note: Local browser approximation (not official Rust fsrs-rs L-BFGS); export revlog.csv for fsrs-rs if desired.
  function optimizeFsrsWeights(reviewLogs, initialWeights, maxPasses) {
    var sequences = buildCardSequences(reviewLogs);
    var startW = migrateWeightsToFsrs6(initialWeights || DEFAULT_W).slice();
    var before = evaluateFsrsWeights(startW, sequences);
    if (before.sampleCount < MIN_OPTIMIZE_SAMPLES) {
      return {
        ok: false,
        reason: '有效跨次複習樣本數不足（目前僅 ' + before.sampleCount + ' 筆，至少需要 ' + MIN_OPTIMIZE_SAMPLES + ' 筆跨次複習紀錄才能執行 FSRS 參數優化）。',
        lowSampleWarning: true,
        warning: null,
        before: before,
        after: before,
        weights: startW
      };
    }

    var regStrength = 0.002;
    function objective(w) {
      var ev = evaluateFsrsWeights(w, sequences);
      var reg = 0;
      for (var i = 0; i < 21; i++) {
        var diff = (w[i] - DEFAULT_W[i]) / Math.max(0.5, DEFAULT_W[i]);
        reg += diff * diff;
      }
      return ev.logLoss + regStrength * (reg / 21);
    }

    var curW = startW.slice();
    var curObj = objective(curW);
    var activeParams = [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 14, 15, 16, 17, 19, 20];
    var steps = [0.25, 0.1, 0.04];
    var passes = Math.max(1, Math.min(3, Number(maxPasses) || 3));

    for (var pass = 0; pass < passes; pass++) {
      var stepScale = steps[pass] || 0.04;
      for (var pi = 0; pi < activeParams.length; pi++) {
        var idx = activeParams[pi];
        var lo = BOUNDS[idx][0], hi = BOUNDS[idx][1];
        var delta = Math.max(0.01, Math.abs(curW[idx]) * stepScale);
        var improved = false;

        for (var dir = -1; dir <= 1; dir += 2) {
          var cand = curW.slice();
          cand[idx] = Math.max(lo, Math.min(hi, curW[idx] + dir * delta));
          var obj = objective(cand);
          if (obj < curObj - 1e-6) {
            curW = cand;
            curObj = obj;
            improved = true;
            break;
          }
        }
        if (improved) {
          curW[idx] = Math.round(curW[idx] * 100000) / 100000;
        }
      }
    }

    var after = evaluateFsrsWeights(curW, sequences);
    var lowSampleWarning = before.sampleCount < RECOMMENDED_OPTIMIZE_SAMPLES;
    var warning = lowSampleWarning
      ? ('樣本數偏少（目前 ' + before.sampleCount + ' 筆，少於建議的 1,000 筆），結果可能不穩定；建議累積更多複習紀錄後再重新優化。')
      : null;
    return {
      ok: true,
      lowSampleWarning: lowSampleWarning,
      warning: warning,
      before: before,
      after: after,
      weights: curW
    };
  }

  // Genuine day-by-day FSRS-6 cohort workload simulator (uses actual R(t, S) with w[20] decay & optional existingCards)
  function simulateFsrsWorkload(weights, desiredRetention, newPerDay, horizonDays, maxInterval, existingCards) {
    var w = migrateWeightsToFsrs6(weights || DEFAULT_W);
    var df = fsrsDecayFactor(w);
    var ret = Math.max(0.7, Math.min(0.97, Number(desiredRetention) > 1 ? Number(desiredRetention) / 100 : (Number(desiredRetention) || 0.9)));
    var npd = Math.max(0, Math.min(500, Number(newPerDay) != null && !isNaN(Number(newPerDay)) ? Number(newPerDay) : 20));
    var days = Math.max(1, Math.min(365, Number(horizonDays) || 90));
    var maxIvl = Math.max(1, Number(maxInterval) || 36500);
    var clampD = function (d) { return Math.max(1, Math.min(10, d)); };
    var initD = clampD(w[4] - Math.exp(w[5] * 2) + 1);
    var initS = clampS(w[2]);
    var d0 = w[4] - Math.exp(w[5] * 3) + 1; // D2: unclamped init_difficulty(4) for mean reversion
    var calcRawR = function (elapsed, s) {
      return Math.pow(1 + df.factor * (Math.max(0, elapsed) / clampS(s)), df.decay);
    };
    var calcR = function (elapsed, s) {
      return Math.max(0.01, Math.min(0.999, calcRawR(elapsed, s)));
    };
    var nextIvl = function (s) {
      return Math.min(maxIvl, Math.max(1, Math.round((s / df.factor) * (Math.pow(ret, 1 / df.decay) - 1))));
    };

    // Track review cohorts by due day: map of day -> Map(bucketKey -> { count, s, d, lastDay })
    var dueBuckets = {};
    var survivingCohorts = []; // cohorts whose next dueDay >= days (final active state at horizon end)

    function enqueueCohort(dueDay, count, s, d, lastDay, outcome) {
      if (count <= 0.01) return;
      if (dueDay >= days) {
        survivingCohorts.push({ count: count, s: s, d: d, lastDay: lastDay, outcome: outcome || 'init' });
        return;
      }
      var bucketDay = Math.max(0, Math.floor(dueDay));
      if (!dueBuckets[bucketDay]) dueBuckets[bucketDay] = new Map();
      // Quantize (s, d, lastDay) slightly to merge identical cohorts and keep simulation O(days)
      var sBin = Math.round(Math.log(clampS(s)) * 8);
      var dBin = Math.round(d * 2);
      var key = sBin + ':' + dBin + ':' + lastDay;
      var map = dueBuckets[bucketDay];
      var existing = map.get(key);
      if (existing) {
        var total = existing.count + count;
        existing.s = (existing.s * existing.count + s * count) / total;
        existing.d = (existing.d * existing.count + d * count) / total;
        existing.count = total;
      } else {
        map.set(key, { count: count, s: s, d: d, lastDay: lastDay });
      }
    }

    // Seed optional existing deck cards ({ s, d, dueInDays, elapsedDays })
    if (Array.isArray(existingCards) && existingCards.length > 0) {
      for (var ei = 0; ei < existingCards.length; ei++) {
        var ec = existingCards[ei];
        if (!ec) continue;
        var es = clampS(Number(ec.s) || initS);
        var ed = clampD(Number(ec.d) || initD);
        var dueIn = Number.isFinite(Number(ec.dueInDays)) ? Math.max(0, Math.round(Number(ec.dueInDays))) : nextIvl(es);
        var elap = Number.isFinite(Number(ec.elapsedDays)) ? Math.max(0, Number(ec.elapsedDays)) : 0;
        enqueueCohort(dueIn, 1, es, ed, -Math.round(elap), 'seed');
      }
    }

    var dailyReviews = [];
    var totalReviews = 0;

    for (var day = 0; day < days; day++) {
      var revToday = npd; // new cards introduced today (1 initial study step)
      if (npd > 0) {
        var firstIvl = nextIvl(initS);
        enqueueCohort(day + firstIvl, npd, initS, initD, day, 'init');
      }

      var dueMap = dueBuckets[day];
      delete dueBuckets[day];
      if (dueMap) {
        dueMap.forEach(function (b) {
          var elapsed = Math.max(1, day - b.lastDay);
          var r = calcRawR(elapsed, b.s);
          var splitProb = Math.max(0.01, Math.min(0.999, r));
          var passCount = b.count * splitProb;
          var failCount = b.count * (1 - splitProb);
          // Reviewed cards + 1 relearning repetition for lapsed cards
          revToday += b.count + failCount;

          if (passCount > 0.01) {
            // D1 (pre-review b.d) + D2 (unclamped d0) + D4 (S_MIN/S_MAX)
            var nextDPass = clampD(w[7] * d0 + (1 - w[7]) * b.d);
            var mult = Math.exp(w[8]) * (11 - b.d) * Math.pow(clampS(b.s), -w[9]) * (Math.exp((1 - r) * w[10]) - 1);
            var nextSPass = clampS(b.s * (1 + mult));
            var ivlP = nextIvl(nextSPass);
            enqueueCohort(day + ivlP, passCount, nextSPass, nextDPass, day, 'pass');
          }
          if (failCount > 0.01) {
            // D1 (pre-review b.d) + D2 (unclamped d0) + D4 (S_MIN/S_MAX) + D5a (b.s / exp(w17*w18) cap)
            var nextDFail = clampD(w[7] * d0 + (1 - w[7]) * (b.d + w[6] * 2 * ((10 - b.d) / 9)));
            var rawFailS = clampS(w[11] * Math.pow(b.d, -w[12]) * (Math.pow(b.s + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]));
            var failCapS = b.s / Math.exp((w[17] || 0) * (w[18] || 0));
            var nextSFail = clampS(Math.min(rawFailS, failCapS));
            var ivlF = nextIvl(nextSFail);
            enqueueCohort(day + ivlF, failCount, nextSFail, nextDFail, day, 'fail');
          }
        });
      }

      var rounded = Math.round(revToday);
      dailyReviews.push(rounded);
      totalReviews += revToday;
    }

    // True expected retained knowledge at horizon end: sum of count * R(horizonEnd - lastDay, s)
    var expectedMemorizedRaw = 0;
    for (var si = 0; si < survivingCohorts.length; si++) {
      var sc = survivingCohorts[si];
      var ageAtEnd = Math.max(0, (days - 1) - sc.lastDay);
      expectedMemorizedRaw += sc.count * calcR(ageAtEnd, sc.s);
    }
    var expectedMemorized = Math.round(expectedMemorizedRaw);
    var totalRounded = Math.round(totalReviews);

    return {
      desiredRetentionPct: Math.round(ret * 100),
      horizonDays: days,
      newPerDay: npd,
      avgReviewsPerDay: Math.round((totalReviews / days) * 10) / 10,
      finalDayReviews: dailyReviews[dailyReviews.length - 1] || 0,
      totalReviews: totalRounded,
      expectedMemorized: expectedMemorized,
      reviewsPerMemorized: expectedMemorizedRaw > 0 ? Math.round((totalReviews / expectedMemorizedRaw) * 100) / 100 : 0,
      dailyReviews: dailyReviews,
      finalCohorts: survivingCohorts
    };
  }

  // Compute Minimum Recommended Retention (CMRR): minimizes workload per expected retained card
  function computeRecommendedRetention(weights, newPerDay, maxInterval, existingCards) {
    var curve = [];
    var best = null;
    for (var pct = 70; pct <= 95; pct += 1) {
      var sim = simulateFsrsWorkload(weights, pct / 100, newPerDay || 20, 180, maxInterval || 36500, existingCards);
      curve.push({
        retentionPct: pct,
        avgReviewsPerDay: sim.avgReviewsPerDay,
        expectedMemorized: sim.expectedMemorized,
        reviewsPerMemorized: sim.reviewsPerMemorized
      });
      if (!best || sim.reviewsPerMemorized < best.reviewsPerMemorized) {
        best = { retentionPct: pct, avgReviewsPerDay: sim.avgReviewsPerDay, reviewsPerMemorized: sim.reviewsPerMemorized };
      }
    }
    return {
      recommendedRetentionPct: best ? best.retentionPct : 85,
      bestAvgReviewsPerDay: best ? best.avgReviewsPerDay : 0,
      curve: curve
    };
  }

  function exportRevlogCsv(reviewLogs) {
    var lines = ['card_id,review_time,review_rating,review_state,review_duration'];
    (reviewLogs || []).forEach(function (l) {
      if (!l || !l.cardId) return;
      var state = (l.lastIvl || 0) >= 1 ? 2 : 1;
      lines.push([
        l.cardId,
        l.reviewedAt || 0,
        l.rating || 3,
        state,
        Math.min(60000, Math.max(0, Number(l.timeSpentMs) || 3000))
      ].join(','));
    });
    return lines.join('\n');
  }

  // Replay review history under current FSRS-6 weights to reschedule existing review cards
  function rescheduleCardsWithFsrs(cards, reviewLogs, weights, retention, maxInterval, nowSec, nextDayStartsAt) {
    var w = migrateWeightsToFsrs6(weights || DEFAULT_W);
    var df = fsrsDecayFactor(w);
    var ret = Math.max(0.7, Math.min(0.97, Number(retention) || 0.9));
    var maxIvl = Math.max(1, Number(maxInterval) || 36500);
    var now = Number(nowSec) || Math.floor(Date.now() / 1000);
    var cutoff = nextDayStartsAt != null ? Number(nextDayStartsAt) : getDefaultNextDayStartsAt();

    var clampD = function (d) { return Math.max(1, Math.min(10, d)); };
    var rawInitD = function (g) { return w[4] - Math.exp(w[5] * (g - 1)) + 1; };
    var initD = function (g) { return clampD(rawInitD(g)); };
    var initS = function (g) { return clampS(w[g - 1]); };
    var nextIvl = function (s) {
      var ivl = (s / df.factor) * (Math.pow(ret, 1 / df.decay) - 1);
      return Math.min(maxIvl, Math.max(1, Math.round(ivl)));
    };

    var logsByCard = new Map();
    (reviewLogs || []).forEach(function (l) {
      if (!l || l.cardId == null || !l.rating || !l.reviewedAt) return;
      var cid = String(l.cardId);
      if (!logsByCard.has(cid)) logsByCard.set(cid, []);
      logsByCard.get(cid).push(l);
    });

    var updatedCards = [];
    var fsrsStateUpdates = {};
    var changedDueCount = 0;
    var maxDueDeltaDays = 0;

    (cards || []).forEach(function (cd) {
      if (!cd || cd.queue !== 2) return; // only reschedule active review cards
      var seq = logsByCard.get(String(cd.id));
      if (!seq || seq.length === 0) return;
      seq.sort(function (a, b) {
        var ta = Number(a.reviewedAt); if (ta > 0 && ta < 1e11) ta *= 1000;
        var tb = Number(b.reviewedAt); if (tb > 0 && tb < 1e11) tb *= 1000;
        return ta - tb;
      });

      var s = initS(seq[0].rating);
      var d = initD(seq[0].rating);
      for (var i = 1; i < seq.length; i++) {
        var prevMs = Number(seq[i - 1].reviewedAt);
        if (prevMs > 0 && prevMs < 1e11) prevMs *= 1000;
        var curMs = Number(seq[i].reviewedAt);
        if (curMs > 0 && curMs < 1e11) curMs *= 1000;
        var dayDiff = getStudyDayDiff(curMs, prevMs, cutoff);
        var g = Number(seq[i].rating);
        var d0 = rawInitD(4); // D2: unclamped init_difficulty(4)
        var nextD = clampD(w[7] * d0 + (1 - w[7]) * (d - w[6] * (g - 3) * ((10 - d) / 9)));
        var nextS;
        if (dayDiff === 0) {
          // D3 + D4 + D5b: same study day short-term stability
          var sinc = Math.exp(w[17] * (g - 3 + w[18])) * Math.pow(clampS(s), -(w[19] || 0));
          if (g >= 2) sinc = Math.max(1, sinc);
          nextS = clampS(s * sinc);
        } else {
          var r = Math.pow(1 + df.factor * (dayDiff / clampS(s)), df.decay);
          if (g === 1) {
            // D1 (pre-review d) + D4 (S_MIN/S_MAX) + D5a (s / exp(w17*w18) cap)
            var rawForgetS2 = clampS(w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]));
            var forgetCapS2 = s / Math.exp((w[17] || 0) * (w[18] || 0));
            nextS = clampS(Math.min(rawForgetS2, forgetCapS2));
          } else {
            // D1 (pre-review d) + D4 (S_MIN/S_MAX)
            var hardPen = g === 2 ? w[15] : 1;
            var easyBon = g === 4 ? w[16] : 1;
            var mult = Math.exp(w[8]) * (11 - d) * Math.pow(clampS(s), -w[9]) * (Math.exp((1 - r) * w[10]) - 1) * hardPen * easyBon;
            nextS = clampS(s * (1 + mult));
          }
        }
        d = nextD;
        s = nextS;
      }

      var lastMs = Number(seq[seq.length - 1].reviewedAt);
      if (lastMs > 0 && lastMs < 1e11) lastMs *= 1000;
      var lastReviewSec = Math.floor(lastMs / 1000);
      var lastDayStartSec = getStudyDayStartSec(lastMs, cutoff);
      var newIvl = nextIvl(s);
      var newDue = lastDayStartSec + newIvl * 86400;
      var newFactor = Math.max(1300, Math.round((11 - d) * 250));

      var oldDue = Number(cd.due || 0);
      var deltaDays = oldDue > 0
        ? Math.round(Math.abs(newDue - oldDue) / 86400)
        : Math.abs(newIvl - Number(cd.ivl || 0));
      if (deltaDays > 0) {
        changedDueCount++;
        if (deltaDays > maxDueDeltaDays) maxDueDeltaDays = deltaDays;
      }

      fsrsStateUpdates[String(cd.id)] = { s: s, d: d, lastReview: lastReviewSec };
      updatedCards.push(Object.assign({}, cd, {
        ivl: newIvl,
        due: newDue,
        factor: newFactor,
        mod: now
      }));
    });

    return {
      updatedCards: updatedCards,
      fsrsStateUpdates: fsrsStateUpdates,
      rescheduledCount: updatedCards.length,
      summary: {
        totalCards: updatedCards.length,
        changedDueCount: changedDueCount,
        maxDueDeltaDays: maxDueDeltaDays
      }
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      DEFAULT_W: DEFAULT_W,
      S_MIN: S_MIN,
      S_MAX: S_MAX,
      MIN_OPTIMIZE_SAMPLES: MIN_OPTIMIZE_SAMPLES,
      RECOMMENDED_OPTIMIZE_SAMPLES: RECOMMENDED_OPTIMIZE_SAMPLES,
      getStudyDayStartSec: getStudyDayStartSec,
      getStudyDayDiff: getStudyDayDiff,
      migrateWeightsToFsrs6: migrateWeightsToFsrs6,
      parseWeightsString: parseWeightsString,
      buildCardSequences: buildCardSequences,
      evaluateFsrsWeights: evaluateFsrsWeights,
      optimizeFsrsWeights: optimizeFsrsWeights,
      simulateFsrsWorkload: simulateFsrsWorkload,
      computeRecommendedRetention: computeRecommendedRetention,
      rescheduleCardsWithFsrs: rescheduleCardsWithFsrs,
      exportRevlogCsv: exportRevlogCsv
    };
    return;
  }

  window.__ANKI_FSRS_GET_WEIGHTS__ = getActiveWeights;
  window.__ANKI_FSRS_OPTIMIZER__ = {
    DEFAULT_W: DEFAULT_W,
    MIN_OPTIMIZE_SAMPLES: MIN_OPTIMIZE_SAMPLES,
    RECOMMENDED_OPTIMIZE_SAMPLES: RECOMMENDED_OPTIMIZE_SAMPLES,
    migrateWeightsToFsrs6: migrateWeightsToFsrs6,
    getActiveWeights: getActiveWeights,
    saveCustomWeights: saveCustomWeights,
    parseWeightsString: parseWeightsString,
    optimizeFsrsWeights: optimizeFsrsWeights,
    simulateFsrsWorkload: simulateFsrsWorkload,
    computeRecommendedRetention: computeRecommendedRetention,
    rescheduleCardsWithFsrs: rescheduleCardsWithFsrs,
    exportRevlogCsv: exportRevlogCsv
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  async function openFsrsOptimizerModal(deck) {
    var old = document.getElementById('anki-fsrs-opt-dlg');
    if (old) old.remove();

    var isDark = document.documentElement.classList.contains('dark');
    var c = {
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

    var deckId = deck && deck.id ? deck.id : 'default';
    var deckName = deck && deck.name ? deck.name : '全部牌組（預設）';
    var curWeights = getActiveWeights(deckId);
    var isCustom = !!loadCustomWeights(deckId);

    var db = window.__ANKI_DB__;
    var allLogs = db ? await db.reviewLogs.toArray() : [];
    var targetLogs = deck && deck.id
      ? allLogs.filter(function (l) { return l.deckId === deck.id; })
      : allLogs;
    if (evaluateFsrsWeights(curWeights, buildCardSequences(targetLogs)).sampleCount < MIN_OPTIMIZE_SAMPLES && allLogs.length > targetLogs.length) {
      targetLogs = allLogs; // Fall back to collection-wide revlogs when single deck has fewer than 100 samples
    }
    var seqs = buildCardSequences(targetLogs);
    var evalNow = evaluateFsrsWeights(curWeights, seqs);

    var ov = document.createElement('div');
    ov.id = 'anki-fsrs-opt-dlg';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10030;background:rgba(0,0,0,0.62);display:flex;align-items:center;justify-content:center;padding:14px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif;';
    ov.onclick = function (e) { if (e.target === ov) ov.remove(); };

    var win = document.createElement('div');
    win.style.cssText = 'width:100%;max-width:620px;max-height:88vh;background:' + c.bgWin + ';color:' + c.text + ';border:1px solid ' + c.border + ';border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.45);display:flex;flex-direction:column;overflow:hidden;';

    win.innerHTML =
      '<div style="padding:10px 14px;background:' + c.bgTitle + ';border-bottom:1px solid ' + c.border + ';display:flex;align-items:center;justify-content:space-between;">' +
        '<span style="font-size:13px;font-weight:600;">⚡ FSRS-6 個人化參數優化與負載模擬器 — ' + esc(deckName) + '</span>' +
        '<button type="button" id="fsrs-x" style="border:none;background:transparent;color:' + c.muted + ';font-size:15px;cursor:pointer;padding:2px 6px;">✕</button>' +
      '</div>' +
      '<div style="padding:14px 16px;overflow-y:auto;flex:1;min-height:0;font-size:13px;display:flex;flex-direction:column;gap:12px;">' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
            '<strong>目前模型狀態（' + (isCustom ? '已套用自訂/優化 21 權重' : 'Anki 25.x 官方 FSRS-6 預設 21 權重') + '）</strong>' +
            '<span style="font-size:11px;color:' + c.muted + ';">可用複習紀錄：' + targetLogs.length + ' 筆（跨次樣本 ' + evalNow.sampleCount + ' 筆）</span>' +
          '</div>' +
          '<div id="fsrs-metrics" style="font-size:12px;color:' + c.muted + ';margin-bottom:10px;">' +
            (evalNow.sampleCount > 0
              ? '目前評估：Log-Loss = <strong>' + evalNow.logLoss.toFixed(4) + '</strong> · RMSE (校準誤差) = <strong>' + (evalNow.rmse * 100).toFixed(2) + '%</strong>' +
                (evalNow.sampleCount < MIN_OPTIMIZE_SAMPLES
                  ? '（樣本少於 100 筆，尚無法執行本機優化）'
                  : (evalNow.sampleCount < RECOMMENDED_OPTIMIZE_SAMPLES ? '（⚠️ 少於 1,000 筆，優化結果可能不穩定）' : ''))
              : '目前尚無足夠跨次複習樣本進行評估（累積至少 100 筆跨次複習樣本才能執行本機優化；建議 1,000 筆以上較穩定）。') +
          '</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px;">' +
            '<button type="button" id="fsrs-run-opt" style="padding:7px 14px;font-size:12px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">⚡ 依複習紀錄優化參數</button>' +
            '<button type="button" id="fsrs-reschedule" style="padding:7px 12px;font-size:12px;border-radius:5px;border:1px solid ' + c.accent + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">🔄 依目前權重重新排程現有卡片</button>' +
            '<button type="button" id="fsrs-export-revlog" style="padding:7px 12px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">匯出 revlog.csv（供 fsrs-rs 優化）</button>' +
            '<button type="button" id="fsrs-reset-def" style="padding:7px 12px;font-size:12px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">重設為預設 21 權重</button>' +
          '</div>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px;">' +
          '<div style="font-size:12px;font-weight:600;margin-bottom:8px;">📊 未來負載模擬器與建議最低保留率 (CMRR)</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:12px;margin-bottom:8px;">' +
            '<label>目標保留率(%) <input type="number" id="fsrs-sim-ret" min="70" max="97" value="90" style="width:56px;padding:3px 6px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';" /></label>' +
            '<label>每日新卡 <input type="number" id="fsrs-sim-new" min="1" max="300" value="20" style="width:56px;padding:3px 6px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';" /></label>' +
            '<label>天數 <select id="fsrs-sim-days" style="padding:3px 6px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';"><option value="30">30 天</option><option value="90" selected>90 天</option><option value="365">365 天</option></select></label>' +
            '<button type="button" id="fsrs-sim-run" style="padding:5px 10px;font-size:12px;border-radius:4px;border:1px solid ' + c.accent + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">模擬未來負載</button>' +
            '<button type="button" id="fsrs-cmrr-run" style="padding:5px 10px;font-size:12px;border-radius:4px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">計算建議保留率</button>' +
          '</div>' +
          '<div id="fsrs-sim-out" style="font-size:12px;color:' + c.muted + ';line-height:1.5;">點擊「模擬未來負載」預估每日複習量，或點「計算建議保留率」估算每張熟記卡複習次數最低的目標保留率。</div>' +
        '</div>' +
        '<div style="background:' + c.bgPanel + ';border:1px solid ' + c.border + ';border-radius:6px;padding:12px;">' +
          '<label for="fsrs-weights-ta" style="display:block;font-size:12px;font-weight:600;margin-bottom:6px;">FSRS-6 權重向量（21 個逗號分隔數值；貼上舊版 FSRS-5 的 19 權重會自動無損遷移）</label>' +
          '<textarea id="fsrs-weights-ta" rows="3" style="width:100%;padding:8px;font-size:12px;font-family:ui-monospace,Menlo,monospace;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';color:' + c.text + ';resize:vertical;">' + esc(curWeights.join(', ')) + '</textarea>' +
          '<div id="fsrs-opt-status" style="margin-top:8px;font-size:12px;color:' + c.muted + ';">說明：本機優化器採瀏覽器座標下降法 + L2 正則化（不同於桌面版 Rust <code>fsrs-rs</code> 優化器）；需要桌面版同等最佳化時可匯出 <code>revlog.csv</code> 計算後將 21 權重貼回。</div>' +
          '<div style="margin-top:8px;padding:7px 9px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgInput + ';font-size:11px;color:' + c.muted + ';line-height:1.5;">' +
            '<strong>FSRS 相容性說明：</strong>FSRS-6 穩定度/難度 (S/D) 與 21 項個人權重會隨 <strong>Google Drive 同步</strong> 與 <strong>JSON 完整備份</strong> 保存；匯出的 <code>.apkg</code> / <code>.colpkg</code> 未直接寫入桌面版 protobuf <code>card.data</code>，而是保留完整 <code>revlog</code> 讓桌面版 Anki 匯入後重算 FSRS 狀態。' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div style="padding:10px 16px;background:' + c.bgTitle + ';border-top:1px solid ' + c.border + ';display:flex;justify-content:flex-end;gap:8px;">' +
        '<button type="button" id="fsrs-cancel" style="padding:6px 14px;font-size:13px;border-radius:5px;border:1px solid ' + c.border + ';background:' + c.bgBtn + ';color:' + c.text + ';cursor:pointer;">關閉</button>' +
        '<button type="button" id="fsrs-save" style="padding:6px 18px;font-size:13px;font-weight:600;border-radius:5px;border:none;background:' + c.accent + ';color:#fff;cursor:pointer;">套用並儲存 21 權重</button>' +
      '</div>';

    ov.appendChild(win);
    document.body.appendChild(ov);

    var ta = win.querySelector('#fsrs-weights-ta');
    var statusEl = win.querySelector('#fsrs-opt-status');
    var metricsEl = win.querySelector('#fsrs-metrics');
    var simOutEl = win.querySelector('#fsrs-sim-out');

    win.querySelector('#fsrs-x').onclick = function () { ov.remove(); };
    win.querySelector('#fsrs-cancel').onclick = function () { ov.remove(); };

    win.querySelector('#fsrs-sim-run').onclick = function () {
      try {
        var w = parseWeightsString(ta.value);
        var ret = Number(win.querySelector('#fsrs-sim-ret').value) || 90;
        var npd = Number(win.querySelector('#fsrs-sim-new').value) || 20;
        var days = Number(win.querySelector('#fsrs-sim-days').value) || 90;
        var sim = simulateFsrsWorkload(w, ret / 100, npd, days, 36500);
        simOutEl.style.color = c.text;
        simOutEl.innerHTML = '模擬 <strong>' + sim.horizonDays + ' 天</strong>（目標保留率 <strong>' + sim.desiredRetentionPct + '%</strong>、每日 ' + sim.newPerDay + ' 新卡）：平均每日 <strong>' + sim.avgReviewsPerDay + ' 次</strong>複習，期末約 <strong>' + sim.finalDayReviews + ' 次/日</strong>，累計預估熟記 <strong>' + sim.expectedMemorized + ' 張</strong>（每熟記 1 張平均 ' + sim.reviewsPerMemorized + ' 次複習）。';
      } catch (err) {
        simOutEl.style.color = '#ef4444';
        simOutEl.textContent = '❌ ' + (err.message || err);
      }
    };

    win.querySelector('#fsrs-cmrr-run').onclick = function () {
      try {
        var w = parseWeightsString(ta.value);
        var npd = Number(win.querySelector('#fsrs-sim-new').value) || 20;
        var cmrr = computeRecommendedRetention(w, npd, 36500);
        win.querySelector('#fsrs-sim-ret').value = cmrr.recommendedRetentionPct;
        simOutEl.style.color = '#10b981';
        simOutEl.innerHTML = '✅ 建議最低目標保留率 (CMRR)：<strong>' + cmrr.recommendedRetentionPct + '%</strong>（每日 ' + npd + ' 新卡時，180 天平均每日約 ' + cmrr.bestAvgReviewsPerDay + ' 次複習，時間效益最佳；高於此值記憶更牢但複習量會顯著上升）。';
      } catch (err) {
        simOutEl.style.color = '#ef4444';
        simOutEl.textContent = '❌ ' + (err.message || err);
      }
    };

    win.querySelector('#fsrs-run-opt').onclick = function () {
      var res = optimizeFsrsWeights(targetLogs, curWeights, 3);
      if (!res.ok) {
        statusEl.style.color = '#f59e0b';
        statusEl.textContent = '⚠️ ' + res.reason;
        return;
      }
      ta.value = res.weights.join(', ');
      statusEl.style.color = res.warning ? '#f59e0b' : '#10b981';
      statusEl.textContent =
        '✅ 優化完成！Log-Loss：' + res.before.logLoss.toFixed(4) + ' → ' + res.after.logLoss.toFixed(4) +
        ' · RMSE：' + (res.before.rmse * 100).toFixed(2) + '% → ' + (res.after.rmse * 100).toFixed(2) +
        '%。' + (res.warning ? (' ⚠️ ' + res.warning) : '') + ' 請點擊「套用並儲存 21 權重」生效。';
      metricsEl.innerHTML = '優化後評估：Log-Loss = <strong>' + res.after.logLoss.toFixed(4) + '</strong> · RMSE = <strong>' + (res.after.rmse * 100).toFixed(2) + '%</strong>（樣本數 ' + res.after.sampleCount + '）';
    };

    win.querySelector('#fsrs-export-revlog').onclick = function () {
      var csv = exportRevlogCsv(allLogs);
      var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'anki_revlog_' + new Date().toISOString().slice(0, 10) + '.csv';
      a.click();
      statusEl.style.color = c.text;
      statusEl.textContent = '已匯出 ' + allLogs.length + ' 筆複習歷史 (revlog.csv)。';
    };

    win.querySelector('#fsrs-reschedule').onclick = async function () {
      if (!db) return;
      try {
        var weightsToUse = parseWeightsString(ta.value);
        var allCards = await db.cards.toArray();
        var scopeCards = deck && deck.id ? allCards.filter(function (x) { return x.did === deck.id; }) : allCards;
        var optsAll = window.__ANKI_STORE__ ? window.__ANKI_STORE__.getDeckOptionsMap() : {};
        var dOpt = optsAll[String(deckId)] || optsAll['default'] || {};
        var ret = Math.max(70, Math.min(97, Number(dOpt.fsrsRetention || (dOpt.desiredRetention ? dOpt.desiredRetention * 100 : 90)) || 90)) / 100;
        var maxIvl = Math.max(1, Number(dOpt.maxInterval) || 36500);

        var cutoffHour = dOpt.nextDayStartsAt != null ? Number(dOpt.nextDayStartsAt) : getDefaultNextDayStartsAt();
        var plan = rescheduleCardsWithFsrs(scopeCards, allLogs, weightsToUse, ret, maxIvl, undefined, cutoffHour);
        if (plan.rescheduledCount === 0) {
          statusEl.style.color = '#f59e0b';
          statusEl.textContent = '⚠️ 目前範圍內沒有具複習紀錄的已複習卡片（queue=2）需要重新排程。';
          return;
        }
        var sum = plan.summary || { totalCards: plan.rescheduledCount, changedDueCount: 0, maxDueDeltaDays: 0 };
        var confirmMsg =
          '即將依目前 21 項 FSRS-6 權重與 ' + Math.round(ret * 100) + '% 目標保留率，重新排程 ' + plan.rescheduledCount + ' 張複習卡片：\n' +
          '・到期日將變動的卡片：' + sum.changedDueCount + ' / ' + sum.totalCards + ' 張\n' +
          '・單卡到期日最大變化：' + sum.maxDueDeltaDays + ' 天\n\n' +
          '套用前將自動建立含完整複習紀錄（revlog）的本機快照備份。確定繼續？';
        if (!window.confirm(confirmMsg)) {
          return;
        }
        if (typeof window.__ANKI_CREATE_AUTO_BACKUP__ === 'function') {
          var bk = await window.__ANKI_CREATE_AUTO_BACKUP__('FSRS-6 重新排程前自動備份（含 revlog）');
          if (bk && bk.quotaExceeded) {
            throw new Error('建立自動備份快照失敗（儲存空間不足），已中止重新排程以保護資料。');
          }
        }
        saveCustomWeights(deckId, weightsToUse);
        await db.cards.bulkPut(plan.updatedCards);
        var fsrsMap = window.__ANKI_STORE__ ? window.__ANKI_STORE__.getFsrsState() : {};
        Object.assign(fsrsMap, plan.fsrsStateUpdates);
        if (window.__ANKI_STORE__) window.__ANKI_STORE__.setFsrsState(fsrsMap);
        else try { localStorage.setItem('anki_ipad_fsrs_state_v1', JSON.stringify(fsrsMap)); } catch (e) {}
        statusEl.style.color = '#10b981';
        statusEl.textContent = '✅ 已重新排程 ' + plan.rescheduledCount + ' 張卡片（' + sum.changedDueCount + ' 張到期日變動，最大差 ' + sum.maxDueDeltaDays + ' 天）並更新 FSRS-6 穩定度／難度狀態！';
      } catch (err) {
        statusEl.style.color = '#ef4444';
        statusEl.textContent = '❌ 重新排程失敗：' + (err && err.message ? err.message : err);
      }
    };

    win.querySelector('#fsrs-reset-def').onclick = function () {
      ta.value = DEFAULT_W.join(', ');
      saveCustomWeights(deckId, null);
      statusEl.style.color = c.text;
      statusEl.textContent = '已重設為 Anki 25.x 官方 FSRS-6 預設 21 權重。';
    };

    win.querySelector('#fsrs-save').onclick = function () {
      try {
        var parsed = parseWeightsString(ta.value);
        saveCustomWeights(deckId, parsed);
        ta.value = parsed.join(', ');
        statusEl.style.color = '#10b981';
        statusEl.textContent = '✅ 已儲存 21 個 FSRS-6 個人化權重，下次翻卡立即套用！';
        setTimeout(function () { ov.remove(); }, 650);
      } catch (err) {
        statusEl.style.color = '#ef4444';
        statusEl.textContent = '❌ ' + (err.message || err);
      }
    };
  }

  window.__ANKI_OPEN_FSRS_OPTIMIZER__ = openFsrsOptimizerModal;
})();
