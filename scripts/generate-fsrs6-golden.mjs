import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const tsFsrs = require('ts-fsrs');
const fsrs6Mod = require('ts-fsrs/models/fsrs-6');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'tests', 'fixtures', 'fsrs6-golden.json');
const tsFsrsPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'ts-fsrs', 'package.json'), 'utf8'));

const { fsrs, generatorParameters, createEmptyCard, Rating } = tsFsrs;
const { FSRS6Algorithm, FSRS6_DEFAULT_WEIGHTS, FSRS6_MODEL_BOUNDS } = fsrs6Mod;

const RATINGS = [1, 2, 3, 4]; // 1=Again, 2=Hard, 3=Good, 4=Easy

export function generateFsrs6GoldenData() {
  const defaultW = Array.from(FSRS6_DEFAULT_WEIGHTS);
  if (defaultW.length !== 21) {
    throw new Error(`Expected FSRS-6 21 weights from ts-fsrs, got ${defaultW.length}`);
  }

  // Custom 21-param vector (within FSRS-6 bounds) with higher w[7] (mean reversion) & different w[20] (decay)
  const customW = [
    0.35, 1.45, 2.8, 9.5,
    6.8, 0.78, 2.6, 0.12,
    1.75, 0.18, 0.85, 1.6,
    0.08, 0.28, 1.5, 0.65,
    1.95, 0.5, 0.12, 0.08,
    0.25
  ];

  // FSRS-5 migrated weight vector (w[19] = 0, w[20] = 0.5) to verify D3 applies g>=2 max(sinc,1) regardless of w[19]
  const zeroW19 = defaultW.slice(0, 19).concat([0.0, 0.5]);

  const algoShort = new FSRS6Algorithm(defaultW, true, FSRS6_MODEL_BOUNDS);
  const algoNoShort = new FSRS6Algorithm(defaultW, false, FSRS6_MODEL_BOUNDS);
  const algoCustom = new FSRS6Algorithm(customW, true, FSRS6_MODEL_BOUNDS);
  const algoZeroW19 = new FSRS6Algorithm(zeroW19, true, FSRS6_MODEL_BOUNDS);

  const schedDefault90Short = fsrs(generatorParameters({
    w: defaultW,
    request_retention: 0.9,
    maximum_interval: 36500,
    enable_fuzz: false,
    enable_short_term: true
  }));

  const schedDefault90NoShort = fsrs(generatorParameters({
    w: defaultW,
    request_retention: 0.9,
    maximum_interval: 36500,
    enable_fuzz: false,
    enable_short_term: false
  }));

  const schedDefault85NoShort = fsrs(generatorParameters({
    w: defaultW,
    request_retention: 0.85,
    maximum_interval: 36500,
    enable_fuzz: false,
    enable_short_term: false
  }));

  const schedCustom90NoShort = fsrs(generatorParameters({
    w: customW,
    request_retention: 0.9,
    maximum_interval: 36500,
    enable_fuzz: false,
    enable_short_term: false
  }));

  const schedCustom90Short = fsrs(generatorParameters({
    w: customW,
    request_retention: 0.9,
    maximum_interval: 36500,
    enable_fuzz: false,
    enable_short_term: true
  }));

  // Helper: trace pure FSRS6Algorithm.next_state() across arbitrary (deltaDays, rating) sequences
  function runAlgoTrace(algo, steps) {
    let mem = null;
    const out = [];
    for (const step of steps) {
      const next = algo.next_state(mem, step.deltaDays, step.rating);
      out.push({
        label: step.label,
        deltaDays: step.deltaDays,
        rating: step.rating,
        stability: next.stability,
        difficulty: next.difficulty,
        nextInterval90: algo.next_interval(next.stability, 0.9)
      });
      mem = next;
    }
    return out;
  }

  // Repeated same-day Again path until stability reaches FSRS6_MODEL_BOUNDS.sMin (0.001) and stays clamped
  const sMinPath = runAlgoTrace(algoShort, [
    { label: 'init->Again', deltaDays: 0, rating: Rating.Again },
    { label: 'sameDay#1->Again', deltaDays: 0, rating: Rating.Again },
    { label: 'sameDay#2->Again', deltaDays: 0, rating: Rating.Again },
    { label: 'sameDay#3->Again', deltaDays: 0, rating: Rating.Again },
    { label: 'sameDay#4->Again', deltaDays: 0, rating: Rating.Again },
    { label: 'sameDay#5->Again', deltaDays: 0, rating: Rating.Again },
    { label: 'sameDay#6->Again', deltaDays: 0, rating: Rating.Again },
    { label: 'sameDay#7->Again(hits S_MIN)', deltaDays: 0, rating: Rating.Again },
    { label: 'sameDay#8->Again(stays S_MIN)', deltaDays: 0, rating: Rating.Again }
  ]);

  // Lapse (Again) states where raw next_forget_stability > s / exp(w[17]*w[18]) so the D5a cap actively binds
  const againCapActive = [
    { wKey: 'default', prevS: 0.212, prevD: 1.0, elapsedDays: 120 },
    { wKey: 'default', prevS: 0.05, prevD: 1.5, elapsedDays: 30 }
  ].map((c) => {
    const r = algoShort.forgetting_curve(c.elapsedDays, c.prevS);
    const rawForgetS = algoShort.next_forget_stability(c.prevD, c.prevS, r);
    const stShort = algoShort.next_state({ stability: c.prevS, difficulty: c.prevD }, c.elapsedDays, Rating.Again);
    const stNoShort = algoNoShort.next_state({ stability: c.prevS, difficulty: c.prevD }, c.elapsedDays, Rating.Again);
    return {
      ...c,
      rating: Rating.Again,
      retrievability: r,
      rawForgetS,
      shortTermCapS: c.prevS / Math.exp(defaultW[17] * defaultW[18]),
      stabilityShortTermOn: stShort.stability,
      stabilityShortTermOff: stNoShort.stability,
      difficulty: stShort.difficulty
    };
  });

  // 1. Pure formula vectors directly from ts-fsrs FSRS6Algorithm
  const pureFormulas = {
    modelBounds: { ...FSRS6_MODEL_BOUNDS },
    decayFactorDefault: algoShort.getDecayFactor(),
    decayFactorCustom: algoCustom.getDecayFactor(),
    forgettingCurve: [
      { wKey: 'default', elapsedDays: 0, stability: 2.3065, expectedR: algoShort.forgetting_curve(0, 2.3065) },
      { wKey: 'default', elapsedDays: 2.3065, stability: 2.3065, expectedR: algoShort.forgetting_curve(2.3065, 2.3065) },
      { wKey: 'default', elapsedDays: 5, stability: 2.3065, expectedR: algoShort.forgetting_curve(5, 2.3065) },
      { wKey: 'default', elapsedDays: 30, stability: 15.0, expectedR: algoShort.forgetting_curve(30, 15.0) },
      { wKey: 'custom', elapsedDays: 10, stability: 8.5, expectedR: algoCustom.forgetting_curve(10, 8.5) }
    ],
    nextInterval: [
      { wKey: 'default', stability: 2.3065, retention: 0.9, expectedDays: algoShort.next_interval(2.3065, 0.9) },
      { wKey: 'default', stability: 18.16785, retention: 0.9, expectedDays: algoShort.next_interval(18.16785, 0.9) },
      { wKey: 'default', stability: 18.16785, retention: 0.85, expectedDays: algoShort.next_interval(18.16785, 0.85) },
      { wKey: 'custom', stability: 12.4, retention: 0.9, expectedDays: algoCustom.next_interval(12.4, 0.9) },
      { wKey: 'custom', stability: 12.4, retention: 0.85, expectedDays: algoCustom.next_interval(12.4, 0.85) }
    ],
    initByRating: RATINGS.map((g) => {
      const st = algoShort.next_state(null, 0, g);
      return {
        rating: g,
        stability: st.stability,
        difficulty: st.difficulty,
        unclampedInitD: algoShort.init_difficulty(g)
      };
    }),
    reviewFromGoodAfter5Days: RATINGS.map((g) => {
      const initGood = algoShort.next_state(null, 0, Rating.Good);
      const r = algoShort.forgetting_curve(5, initGood.stability);
      const stShort = algoShort.next_state(initGood, 5, g);
      const stNoShort = algoNoShort.next_state(initGood, 5, g);
      return {
        rating: g,
        prevS: initGood.stability,
        prevD: initGood.difficulty,
        elapsedDays: 5,
        retrievability: r,
        shortTermOn: {
          stability: stShort.stability,
          difficulty: stShort.difficulty,
          nextInterval90: algoShort.next_interval(stShort.stability, 0.9),
          nextInterval85: algoShort.next_interval(stShort.stability, 0.85)
        },
        shortTermOff: {
          stability: stNoShort.stability,
          difficulty: stNoShort.difficulty,
          nextInterval90: algoNoShort.next_interval(stNoShort.stability, 0.9),
          nextInterval85: algoNoShort.next_interval(stNoShort.stability, 0.85)
        }
      };
    }),
    customWeightsReviewAfter10Days: RATINGS.map((g) => {
      const initGood = algoCustom.next_state(null, 0, Rating.Good);
      const r = algoCustom.forgetting_curve(10, initGood.stability);
      const st = algoCustom.next_state(initGood, 10, g);
      return {
        rating: g,
        prevS: initGood.stability,
        prevD: initGood.difficulty,
        elapsedDays: 10,
        retrievability: r,
        stability: st.stability,
        difficulty: st.difficulty,
        nextInterval90: algoCustom.next_interval(st.stability, 0.9)
      };
    }),
    sameDayShortTermFromAgain: RATINGS.map((g) => {
      const initAgain = algoShort.next_state(null, 0, Rating.Again);
      const st = algoShort.next_state(initAgain, 0, g);
      return {
        rating: g,
        prevS: initAgain.stability,
        prevD: initAgain.difficulty,
        elapsedDays: 0,
        stability: st.stability,
        difficulty: st.difficulty
      };
    }),
    sameDayShortTermZeroW19: RATINGS.map((g) => {
      const initAgain = algoZeroW19.next_state(null, 0, Rating.Again);
      const st = algoZeroW19.next_state(initAgain, 0, g);
      return {
        rating: g,
        prevS: initAgain.stability,
        prevD: initAgain.difficulty,
        elapsedDays: 0,
        stability: st.stability,
        difficulty: st.difficulty
      };
    }),
    againCapActive,
    sMinPath
  };

  // 2. End-to-end scheduler trajectories from ts-fsrs fsrs().repeat() (enable_fuzz: false)
  const t0 = new Date('2026-01-01T12:00:00.000Z');
  function runTrajectory(scheduler, steps) {
    let card = createEmptyCard(t0);
    let now = new Date(t0.getTime());
    const trace = [];
    for (const step of steps) {
      now = new Date(now.getTime() + step.deltaMs);
      const result = scheduler.repeat(card, now)[step.rating];
      card = result.card;
      trace.push({
        label: step.label,
        rating: step.rating,
        deltaDays: step.deltaMs / 86400000,
        scheduledDays: card.scheduled_days,
        state: card.state,
        stability: card.stability,
        difficulty: card.difficulty,
        dueIso: card.due.toISOString()
      });
    }
    return trace;
  }

  const trajectories = {
    reviewLifecycle90NoShort: runTrajectory(schedDefault90NoShort, [
      { label: 'new->Good', rating: Rating.Good, deltaMs: 0 },
      { label: '+5d->Good', rating: Rating.Good, deltaMs: 5 * 86400000 },
      { label: '+18d->Hard', rating: Rating.Hard, deltaMs: 18 * 86400000 },
      { label: '+30d->Easy', rating: Rating.Easy, deltaMs: 30 * 86400000 },
      { label: '+90d->Again(lapse)', rating: Rating.Again, deltaMs: 90 * 86400000 },
      { label: '+2d->Good(recover)', rating: Rating.Good, deltaMs: 2 * 86400000 }
    ]),
    reviewLifecycle85NoShort: runTrajectory(schedDefault85NoShort, [
      { label: 'new->Good', rating: Rating.Good, deltaMs: 0 },
      { label: '+5d->Good', rating: Rating.Good, deltaMs: 5 * 86400000 },
      { label: '+25d->Good', rating: Rating.Good, deltaMs: 25 * 86400000 }
    ]),
    shortTermLearning90: runTrajectory(schedDefault90Short, [
      { label: 'new->Again(1m)', rating: Rating.Again, deltaMs: 0 },
      { label: '+1m->Hard(short-term)', rating: Rating.Hard, deltaMs: 60 * 1000 },
      { label: '+5m->Good(10m)', rating: Rating.Good, deltaMs: 5 * 60 * 1000 },
      { label: '+10m->Good(graduate)', rating: Rating.Good, deltaMs: 10 * 60 * 1000 },
      { label: '+3d->Good(review)', rating: Rating.Good, deltaMs: 3 * 86400000 }
    ]),
    customWeights90NoShort: runTrajectory(schedCustom90NoShort, [
      { label: 'new->Good', rating: Rating.Good, deltaMs: 0 },
      { label: '+10d->Hard', rating: Rating.Hard, deltaMs: 10 * 86400000 },
      { label: '+20d->Easy', rating: Rating.Easy, deltaMs: 20 * 86400000 }
    ]),
    customWeights90Short: runTrajectory(schedCustom90Short, [
      { label: 'new->Good', rating: Rating.Good, deltaMs: 0 },
      { label: '+10d->Hard', rating: Rating.Hard, deltaMs: 10 * 86400000 },
      { label: '+20d->Easy', rating: Rating.Easy, deltaMs: 20 * 86400000 },
      { label: '+45d->Again(lapse)', rating: Rating.Again, deltaMs: 45 * 86400000 },
      { label: '+3d->Good(recover)', rating: Rating.Good, deltaMs: 3 * 86400000 }
    ]),
    // Direct multi-step FSRS6Algorithm (enable_short_term=true) traces for exact copy-by-copy replay
    algoShortMixedLifecycle: runAlgoTrace(algoShort, [
      { label: 'new->Again', deltaDays: 0, rating: Rating.Again },
      { label: 'sameDay->Hard', deltaDays: 0, rating: Rating.Hard },
      { label: 'sameDay->Good', deltaDays: 0, rating: Rating.Good },
      { label: 'sameDay->Easy', deltaDays: 0, rating: Rating.Easy },
      { label: '+5d->Hard', deltaDays: 5, rating: Rating.Hard },
      { label: '+12d->Easy', deltaDays: 12, rating: Rating.Easy },
      { label: '+40d->Again(lapse)', deltaDays: 40, rating: Rating.Again },
      { label: 'sameDay->Again(relearn)', deltaDays: 0, rating: Rating.Again },
      { label: '+1d->Good(recover)', deltaDays: 1, rating: Rating.Good }
    ]),
    algoCustomLifecycle: runAlgoTrace(algoCustom, [
      { label: 'new->Good', deltaDays: 0, rating: Rating.Good },
      { label: '+10d->Hard', deltaDays: 10, rating: Rating.Hard },
      { label: '+20d->Easy', deltaDays: 20, rating: Rating.Easy },
      { label: '+45d->Again(lapse)', deltaDays: 45, rating: Rating.Again },
      { label: '+3d->Good(recover)', deltaDays: 3, rating: Rating.Good }
    ]),
    // Cold-card trajectory where +120d Again actively triggers D5a cap (raw 0.03792 > prevS 0.03485 > cap 0.03317)
    algoAgainCapTrace: runAlgoTrace(algoShort, [
      { label: 'new->Again', deltaDays: 0, rating: Rating.Again },
      { label: 'sameDay#1->Again', deltaDays: 0, rating: Rating.Again },
      { label: 'sameDay#2->Again', deltaDays: 0, rating: Rating.Again },
      { label: '+120d->Again(D5a cap active)', deltaDays: 120, rating: Rating.Again }
    ])
  };

  return {
    generatedBy: 'scripts/generate-fsrs6-golden.mjs',
    tsFsrsVersion: tsFsrsPkg.version,
    algorithm: 'FSRS-6',
    paramCount: defaultW.length,
    enableFuzz: false,
    shortTermMappingNote:
      'App always enables intraday learning/relearning steps (deckOptions.learningSteps="1m 10m", relearningSteps="10m") and same-day short-term stability (W[17..19]), corresponding to ts-fsrs enable_short_term=true. App has no toggle for enable_short_term=false. Review-day (elapsed>=1d) trajectories are also compared against enable_short_term=false to isolate long-term S/D formulas.',
    weights: {
      default: defaultW,
      custom: customW,
      zeroW19
    },
    pureFormulas,
    trajectories
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const data = generateFsrs6GoldenData();
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(data, null, 2) + '\n', 'utf8');
  console.log(`Generated ${path.relative(ROOT, OUT_FILE)} using ts-fsrs@${data.tsFsrsVersion} (${data.algorithm}, ${data.paramCount} params, fuzz=${data.enableFuzz})`);
}
