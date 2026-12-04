// ── Is my win rate real? (docs/catalogues/bankroll-standard 27) ─────────────────────────────────
// Pure and dependency-free (node --test). Over Reports' filtered facts:
//   hourlyInterval   the range the player's true cash hourly is likely in: a PERCENTILE BOOTSTRAP over sessions
//                    (resample the sessions, recompute total profit / total hours), the method lib/analytics.js uses
//                    for the tournament ROI, so the two read alike. A session's length weights it, as the hourly does.
//   roiInterval      the same over tournament entries (profit / cost), for the filtered set.
//   simulate         a downswing simulator from the player's own numbers: `runs` futures of `horizon` sessions or
//                    events drawn from their own results (with replacement), each one's deepest peak-to-trough fall
//                    on the running total, and how often it ends below where it began.
// Seeded (mulberry32), so a reload never moves a figure and the tests are exact. A bootstrap cannot see a result the
// sample never had (a first big score, a worst night not yet played): the screen says so beside it.

export const RESAMPLES = 2000;
export const MIN_UNITS = 10;   // below this the interval is shown with "too few to tell"

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// A seed from the data itself, so the same results always give the same answer.
function seedOf(xs) {
  let h = 2166136261;
  for (const x of xs) { h ^= Math.round(x * 100) | 0; h = Math.imul(h, 16777619) >>> 0; }
  return h || 1;
}
const quantile = (sorted, q) => {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)));
  return sorted[i];
};

/** A ratio's 95% percentile-bootstrap interval: units [{ num, den }], the statistic Σnum / Σden. */
function ratioInterval(units, { resamples = RESAMPLES, level = 0.95 } = {}) {
  const n = units.length;
  const den = units.reduce((s, u) => s + u.den, 0);
  if (!n || !(den > 0)) return null;
  const point = units.reduce((s, u) => s + u.num, 0) / den;
  const r = rng(seedOf(units.flatMap((u) => [u.num, u.den])));
  const stats = [];
  for (let k = 0; k < resamples; k++) {
    let a = 0, b = 0;
    for (let i = 0; i < n; i++) { const u = units[Math.floor(r() * n)]; a += u.num; b += u.den; }
    if (b > 0) stats.push(a / b);
  }
  stats.sort((x, y) => x - y);
  const alpha = (1 - level) / 2;
  return { point, low: quantile(stats, alpha), high: quantile(stats, 1 - alpha), n, few: n < MIN_UNITS, resamples, level };
}

/** Cash: facts of kind 'cash' with hours > 0. -> { point, low, high, n, hours, few } or null. */
export function hourlyInterval(facts) {
  const units = (facts || []).filter((f) => f.kind === 'cash' && Number(f.hours) > 0).map((f) => ({ num: Number(f.profit) || 0, den: Number(f.hours) }));
  const out = ratioInterval(units);
  return out && { ...out, hours: units.reduce((s, u) => s + u.den, 0) };
}

/** Tournaments: facts of kind 'tournament' with a cost. -> { point, low, high, n, few } or null. */
export function roiInterval(facts) {
  const units = (facts || []).filter((f) => f.kind === 'tournament' && Number(f.cost) > 0).map((f) => ({ num: Number(f.profit) || 0, den: Number(f.cost) }));
  return ratioInterval(units);
}

/**
 * The downswing simulator. results: each session's or event's profit, in order or not. horizon: how many to play.
 * -> { horizon, runs, median, p90, p95 (the deepest fall in half, 1 in 10, 1 in 20 of the futures), belowStart (the
 *      share of futures that end below where they began), expected (the mean result) } or null with no results.
 */
export function simulate(results, { horizon = 100, runs = 2000 } = {}) {
  const xs = (results || []).map(Number).filter(Number.isFinite);
  if (!xs.length || !(horizon > 0)) return null;
  const r = rng(seedOf([...xs, horizon]));
  const falls = [];
  let below = 0;
  for (let k = 0; k < runs; k++) {
    let run = 0, peak = 0, fall = 0;
    for (let i = 0; i < horizon; i++) {
      run += xs[Math.floor(r() * xs.length)];
      if (run > peak) peak = run;
      if (peak - run > fall) fall = peak - run;
    }
    falls.push(fall);
    if (run < 0) below++;
  }
  falls.sort((a, b) => a - b);
  const mean = xs.reduce((s, v) => s + v, 0) / xs.length;
  return {
    horizon, runs,
    median: quantile(falls, 0.5), p90: quantile(falls, 0.9), p95: quantile(falls, 0.95),
    belowStart: below / runs, expected: mean * horizon,
  };
}
