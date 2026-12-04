// ── The replayer's spring moments ──
// One registry per table owns every spring on it: Map<element, { anim, channels, … }>. Anything
// that starts a new spring on an element first asks the registry where that element is and how
// fast it is moving, so an interrupted motion continues instead of restarting from a keyframe
// origin. The moments themselves (the flop deal and spread, the row yielding to a turn or river,
// a wager pushed out, the street's wagers swept in, the pot shipped to the winner) are built here
// and handed to the compositor as Web Animations — nothing runs per frame.
//
// Read, then write. A press is the frame an old phone can least afford, so the moments never measure
// the DOM themselves: the caller (HandReplayerView's moments effect) reads every rect it needs in one
// pass while the layout React just committed is still clean, and hands the numbers in; the moments
// only create elements and start animations. (Measuring per element between appends forced a layout
// per ghost and per card: 11-16 layouts on a press at a 4x CPU throttle.)
//
// Flag: localStorage.replayerSprings — unset: Set B "snappy", the default (owner, 2026-10-13); '1'
// Set A "house", for an A/B; '2' or 'snappy' Set B; '0' today's code paths unchanged. See
// utils/spring.js for the springs.

import {
  SPRING_SETS, spring, springOf, timeTo, keyframesCached, composeAt, toLinear, prefersReducedMotion,
  channelEnd, cubicBezier,
} from './spring.js';

import { applyChipInserts } from './chip-inserts.js';

export { springSetFor, rateFor } from './spring.js';
export { prefersReducedMotion };

export const SPRINGS_FLAG_KEY = 'replayerSprings';

export function readSpringsFlag() {
  try { return localStorage.getItem(SPRINGS_FLAG_KEY); } catch (e) { return null; }
}

/* The exporters reach the registry through the table element they already hold. */
export function motionFor(tableEl) {
  return (tableEl && tableEl.__replayerMotion) || null;
}

/* The amount and its pill leave FIRST and fast: an ease-out, so most of the label is gone within the
   first 10px of the flight and no figure sits on top of the stakes pill or a board card. */
const EASE_LABEL_OUT = 'cubic-bezier(0.2, 0, 0.4, 1)';
const PROPS = ['x', 'y', 'rotate', 'scale', 'scaleX', 'scaleY', 'opacity'];

/* A single-channel spring can ride CSS linear() as two keyframes where the engine has it (Chrome
   113+, Safari 17.2+); everywhere else the same curve is sampled into keyframes. Either way the
   element follows the identical spring: the linear() form is just fewer keyframes. A test hook
   (localStorage.replayerSpringsLinear = '0') forces the sampled form so it can be exercised in an
   engine that supports linear(). */
let linearSupport = null;
function supportsLinearEasing() {
  if (linearSupport != null) return linearSupport;
  try {
    if (localStorage.getItem('replayerSpringsLinear') === '0') return (linearSupport = false);
  } catch (e) { /* storage unavailable */ }
  try {
    linearSupport = typeof CSS !== 'undefined' && !!CSS.supports
      && CSS.supports('animation-timing-function', 'linear(0, 1)');
  } catch (e) { linearSupport = false; }
  return linearSupport;
}

/* Whether a Web Animation has a start time on the document timeline yet. */
const startedOf = (a) => { try { return a.startTime != null; } catch (e) { return true; } };

export class MotionRegistry {
  constructor() {
    this.entries = new Map();
    this.ticks = [];
    this.capture = false;
    this.captureRate = 1;
    this.captureFps = 0;
    this.captureNow = 0;
    this.momentKind = null;
    // The step the running moment was started for: a moment runs once per step, however many times
    // the layout pass runs, so an award can never be counted into a stack twice.
    this.momentKey = null;
    this.pendingPot = 0;
    this.pendingStacks = new Map();
    // The seats whose stack figure a sampler is counting: a commit's resync leaves their digits alone.
    this.countingStacks = new Set();
    // The opening is building the pot's figure from nothing (the ante, then the blinds): a commit's resync leaves it.
    this.potBuilding = false;
    // Supplied by the component: write the pot / a stack's digits, and one React render when
    // everything pending has landed so React's value matches the DOM again.
    this.writePot = null;
    this.writeStack = null;
    this.onSettled = null;
    this._dirty = false;
    /* Each moment's generation: bumped when a moment begins and when everything is finished. Work a
       moment defers to the frames after its press checks it, so a step back and a step forward
       again inside that wait (the same step, the same step key) can never build that work twice:
       the pot was shipped twice, ten chips, after Back then Forward within two frames of a result. */
    this.gen = 0;
    this.deferred = new Set();
  }

  /**
   * Run `fn` in the frame after the press frame (in its frame callbacks, so what it starts starts
   * with that frame), if the moment that asked is still the one running: the parts of a moment that
   * start later than its first frame are built there, not in the frame an old phone can least
   * afford. At once under an export (the exporter
   * seeks from the press). `fn(late)` is told how far the moment's clock has run (ms), so what it
   * starts keeps its place on it. `release` undoes anything that holds the table still until then;
   * it runs whatever happens to the job (run, flushed, or dropped by finishAll), just before `fn`,
   * in the same task, so nothing is painted between the hold and the springs that take over.
   */
  defer(fn, { frames = 1, release = null } = {}) {
    if (this.capture || typeof requestAnimationFrame !== 'function') {
      if (release) release();
      fn(0);
      return null;
    }
    const job = { gen: this.gen, fn, release, raf: 0, timer: 0, frameAt: null, born: nowMs() };
    /* How late the work is against the moment's clock, at the frame its animations will start in
       (it runs in that frame's callbacks, so they start with it): from the moment's first
       animation's real start, or else from the first frame after the request (the press frame),
       which is when an animation made in the press would have started. Timed from the task after
       a frame instead, the work was a part of a frame early and its springs started 8-14ms late. */
    const late = (ts) => {
      const now = ts != null ? ts : nowMs();
      const from = this.momentStart != null ? this.momentStart : job.frameAt != null ? job.frameAt : job.born;
      return Math.max(0, now - from);
    };
    const run = (ts) => {
      if (!this.deferred.has(job)) return;
      this.deferred.delete(job);
      if (job.release) { try { job.release(); } catch (e) { /* never break the replay */ } }
      if (job.gen !== this.gen) return;
      try { fn(late(ts)); } catch (e) { /* never break the replay */ }
    };
    // frames: how many frames to let by first. From the press, 1 is the frame after the press
    // frame; from inside a frame's callbacks, 0 is the next frame.
    const wait = (n) => {
      job.raf = requestAnimationFrame((ts) => {
        job.raf = 0;
        if (job.frameAt == null) job.frameAt = typeof ts === 'number' ? ts : nowMs();
        if (n > 0) wait(n - 1); else run(typeof ts === 'number' ? ts : null);
      });
    };
    this.deferred.add(job);
    job.run = run;
    wait(frames);
    return job;
  }

  /** The moment's deferred work, now: the next press takes over a moment still being built, so it
      is finished building first (its springs then continue from where they are). */
  flushDeferred() {
    // Until none is left: a job can defer the next part of its work (the ship: where, then what).
    for (let pass = 0; pass < 8 && this.deferred.size; pass++) {
      for (const job of [...this.deferred]) {
        try { cancelAnimationFrame(job.raf); } catch (e) { /* no rAF */ }
        clearTimeout(job.timer);
        job.run();
      }
    }
  }

  _dropDeferred() {
    for (const job of [...this.deferred]) {
      try { cancelAnimationFrame(job.raf); } catch (e) { /* no rAF */ }
      clearTimeout(job.timer);
      this.deferred.delete(job);
      if (job.release) { try { job.release(); } catch (e) { /* never break the replay */ } }
    }
  }

  /* ── Running a spring ── */

  /**
   * A moment starts: its clock starts at 0. Under an export the clock is the seek position, and a
   * moment that kept the last one's (the flop's last seek is at 625ms) was born 625ms late: every
   * later spring of the hand sat parked for that long in its first frames, and the turn's and the
   * river's extents ran past their step, so they were never seeked at all.
   */
  beginMoment(kind) {
    this.gen++;
    this.momentKind = kind;
    this.captureNow = 0;
    // When the moment's first animation really started (live): the press frame's end, on the
    // document's clock. Anything built for the moment later keeps the moment's time from it.
    this.momentStart = null;
  }

  /**
   * Start a composed spring animation on `el`, replacing any it has. Returns the entry, or null
   * under reduced motion (the caller skips the motion).
   * @param {Element} el
   * @param {object} spec  { channels, size, prefix, axis, tolPx, end, transient, onDone,
   *                         extras: [{ el, frames, options }] }
   */
  run(el, spec) {
    const { channels, size, prefix = '', axis = null, tolPx = 0.25, end, transient = false, onDone = null, extras = [] } = spec;
    /* `key`: what the registry knows this motion by (the element, unless one element carries two
       motions at once: a card turning over on `transform` while it lifts on `translate`).
       `property`: 'individual' plays the same channels on the separate translate / rotate / scale
       properties, which apply in the parent's frame, before the element's own transform (a fanned
       card's rotation), so a lift is straight up whatever the card's tilt. */
    const key = spec.key || el;
    const individual = spec.property === 'individual';
    let kf = null;
    // One channel (or one spring shared by x and y): CSS linear() where supported.
    const single = axis == null && linearForm(channels, prefix, end);
    if (single && supportsLinearEasing()) kf = single;
    if (!kf) kf = keyframesCached(channels, { size, prefix, axis, tolPx, end });
    if (!kf) return null;
    if (individual) kf = toIndividual(kf);
    this.stop(key);
    let anim;
    try {
      /* A transient (a ghost, a shipped chip) holds its last frame until _done removes it (owner, 2026-11-21: "The
         cards are briefly flashing in the seat box after hitting the muck"): with no fill, the frame between the
         animation's end and its finish handler drew the element in its own style, a folded card back in its seat
         at full opacity. Anything else ends on its own style, which its last keyframe already is. */
      anim = el.animate(kf.keyframes, {
        duration: kf.duration, delay: kf.delay, easing: 'linear',
        fill: transient ? 'both' : (kf.delay > 0 ? 'backwards' : 'none'),
      });
    } catch (e) { return null; }
    /* Where the element is visibly at rest (within 0.25px of every channel's rest): the export's
       frame budget is spent up to here, not to the 0.1% settle a linear() easing runs to. */
    const rest = Math.min(kf.end, restOf(channels, size, end));
    // t0: where this spring sits on the moment's clock. Live, every spring of a moment starts with
    // the moment; under an export's seek, a spring born at an arrival (the pot's stacks making room)
    // starts at that arrival.
    const t0 = this.capture ? this.captureNow : 0;
    const entry = {
      el, key, anim, channels, size, prefix, end: kf.end, rest, t0, transient, onDone,
      extras: [], ticks: [], done: false, started: false, timer: 0,
    };
    for (const x of extras) {
      try { entry.extras.push(x.el.animate(x.frames, x.options)); } catch (e) { /* no WAAPI on it */ }
    }
    anim.onfinish = () => this._done(entry);
    this.entries.set(key, entry);
    if (this.capture) {
      for (const a of [anim, ...entry.extras]) { try { a.pause(); a.currentTime = 0; } catch (e) { /* ignore */ } }
      return entry;
    }
    /* Timers count from the animation's REAL start, not from now. A Web Animation starts on the
       first frame after the task that created it, and on a long press frame (an old phone, a 4x CPU
       throttle) that is 100-500ms later: timed from creation, a ghost was removed mid-flight and the
       pot ticked before its chips arrived. `ready` resolves when the start time is set; from there,
       what is left is end - currentTime. A last-resort timer still removes a transient whose
       animation never starts (a document that never paints), well after any real start. */
    if (transient) entry.timer = setTimeout(() => this._done(entry), kf.end + 2000);
    const onStart = () => {
      if (entry.done || entry.started) return;
      entry.started = true;
      let ct = 0;
      try { ct = Math.max(0, anim.currentTime || 0); } catch (e) { ct = 0; }
      entry.startedAt = nowMs() - ct;
      if (this.momentStart == null) this.momentStart = entry.startedAt;
      if (transient) {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => this._done(entry), Math.max(0, kf.end + 50 - ct));
      }
      for (const t of entry.ticks) this._armTick(t, entry);
    };
    if (anim.ready && typeof anim.ready.then === 'function' && !startedOf(anim)) {
      anim.ready.then(onStart, () => { /* cancelled before it started: stop()/_done handle it */ });
    } else {
      onStart();
    }
    return entry;
  }

  /** Where an element under a spring is NOW and how fast it is moving (px or units per second). */
  state(el) {
    const entry = this.entries.get(el);
    if (!entry || entry.done) return null;
    let t;
    try { t = entry.anim.currentTime; } catch (e) { t = null; }
    if (t == null || t >= entry.end) return null;
    const val = composeAt(entry.channels, t);
    const a = composeAt(entry.channels, t - 0.5), b = composeAt(entry.channels, t + 0.5);
    const vel = {};
    for (const p of PROPS) vel[p] = (b[p] - a[p]) * 1000;
    const target = composeAt(entry.channels, Infinity);
    return { t, val, vel, target, entry };
  }

  /**
   * Channels that carry on every motion an element has, except the props in `exclude`, from where
   * it is to where it was going, with its velocity: a card taken over mid-flop keeps settling its
   * drop, scale and squaring while the new spring moves it sideways.
   */
  continuation(el, exclude = []) {
    const s = this.state(el);
    if (!s) return [];
    const out = [];
    for (const p of PROPS) {
      if (exclude.includes(p)) continue;
      const chs = s.entry.channels.filter(c => c.prop === p);
      if (!chs.length) continue;
      const from = s.val[p], to = s.target[p], v = s.vel[p];
      if (Math.abs(to - from) < 1e-4 && Math.abs(v) < 1e-3) continue;
      const springCh = chs.slice().reverse().find(c => c.spring);
      const rampCh = chs.find(c => c.ramp);
      if (springCh) {
        const ts = springCh.timeScale || 1;
        const vp = Math.abs(to - from) > 1e-4 ? v / (to - from) / ts : 0;
        out.push({ prop: p, spring: spring({ ...springCfg(springCh.spring), velocity: vp }), from, to, delay: 0, timeScale: ts });
      } else if (rampCh) {
        const left = Math.max(1, (rampCh.ramp.delay + rampCh.ramp.duration) - s.t);
        out.push({ prop: p, ramp: { from, to, delay: 0, duration: left } });
      }
    }
    return out;
  }

  stop(el) {
    const entry = this.entries.get(el);
    if (!entry) return;
    this.entries.delete(el);
    entry.done = true;
    clearTimeout(entry.timer);
    for (const a of [entry.anim, ...entry.extras]) { try { a.onfinish = null; a.cancel(); } catch (e) { /* gone */ } }
  }

  _done(entry) {
    if (entry.done) return;
    entry.done = true;
    clearTimeout(entry.timer);
    const key = entry.key || entry.el;
    if (this.entries.get(key) === entry) this.entries.delete(key);
    // The element's own style is the end state, so the animation simply ends; a ghost or a
    // shipped chip leaves the felt.
    for (const a of [entry.anim, ...entry.extras]) { try { a.onfinish = null; a.cancel(); } catch (e) { /* gone */ } }
    if (entry.transient && entry.el.parentNode) entry.el.parentNode.removeChild(entry.el);
    // Its arrivals land with it, whatever the timers did.
    for (const t of entry.ticks) this._runTick(t);
    if (entry.onDone) { try { entry.onDone(); } catch (e) { /* never break the replay */ } }
    this._maybeSettle();
  }

  /* ── Sampled figures (Replayer animations 31, 33, 48) ──
     A figure written as a function of the moment's clock (a stack counting down as its chips leave): live,
     once a frame until `end`, then once at `end`; under capture, by seek(); finishing the moment writes its
     end. `fn(ms)` gets ms from the sampler's own start on the moment's clock. */
  sample(fn, { end }) {
    const s = { fn, end: Math.max(0, end || 0), base: this.capture ? this.captureNow : 0, t0: nowMs(), done: false, raf: 0 };
    if (!this.samplers) this.samplers = [];
    this.samplers.push(s);
    try { fn(0); } catch (e) { /* never break the replay */ }
    if (!this.capture && typeof requestAnimationFrame === 'function') {
      const step = () => {
        if (s.done) return;
        const t = nowMs() - s.t0;
        if (t >= s.end) { this._endSampler(s); return; }
        try { s.fn(t); } catch (e) { /* never break the replay */ }
        s.raf = requestAnimationFrame(step);
      };
      s.raf = requestAnimationFrame(step);
    }
    return s;
  }

  _endSampler(s) {
    if (s.done) return;
    s.done = true;
    try { cancelAnimationFrame(s.raf); } catch (e) { /* no rAF */ }
    try { s.fn(s.end); } catch (e) { /* never break the replay */ }
    if (this.samplers) this.samplers = this.samplers.filter(x => x !== s);
  }

  /* ── Arrivals ──
     A tick is something that happens when a flight lands: the pot or a stack takes its chips. It
     belongs to the flight's animation: live, it is timed from that animation's real start (see
     run()), so it can never fire before the chips arrive; under capture, only a seek past its time
     fires it; and finishing the moment early (a step back, an export still) flushes it either way. */
  tick(at, fn, entry) {
    // `at` counts from the flight's own start (live: its animation's real start); `base` is where
    // that start sits on the moment's clock, which is what a seek compares against.
    const base = entry ? entry.t0 : (this.capture ? this.captureNow : 0);
    const t = { at, base, fn, done: false, timer: 0 };
    this.ticks.push(t);
    if (entry) {
      entry.ticks.push(t);
      if (!this.capture && entry.started) this._armTick(t, entry);
    } else if (!this.capture) {
      t.timer = setTimeout(() => this._runTick(t), Math.max(0, at));
    }
    return t;
  }

  _armTick(t, entry) {
    if (t.done) return;
    clearTimeout(t.timer);
    const elapsed = entry.startedAt != null ? nowMs() - entry.startedAt : 0;
    t.timer = setTimeout(() => this._runTick(t), Math.max(0, t.at - elapsed));
  }

  _runTick(t) {
    if (t.done) return;
    t.done = true;
    clearTimeout(t.timer);
    try { t.fn(); } catch (e) { /* a tick must never break the replay */ }
    this.ticks = this.ticks.filter(x => !x.done);
    this._dirty = true;
    this._maybeSettle();
  }

  /* The one React render that puts the component's figures back in step waits until nothing is
     moving at all: re-rendering the whole replayer is the most expensive thing a frame can do, and
     the last arrival is usually mid-moment (a flop is still spreading when its swept chips land). */
  _maybeSettle() {
    if (!this._dirty || this.ticks.length) return;
    for (const e of this.entries.values()) if (!e.done) return;
    this._settle();
  }

  _settle() {
    if (!this._dirty) return;
    this._dirty = false;
    if (this.onSettled) { try { this.onSettled(); } catch (e) { /* unmounted */ } }
  }

  /**
   * Finish every spring now: elements at rest, ghosts and shipped chips gone, ticks landed. Until
   * nothing is left, because an arrival can start springs of its own (the pile's stacks making room
   * for a landed wager): finished in one pass, those stayed paused at their first frame, and an
   * export's still showed a stack doubled at its old place.
   */
  finishAll() {
    // Work the moment deferred past its press is never built now (a new generation), and whatever
    // held the table still for it lets go.
    this.gen++;
    this._dropDeferred();
    for (let pass = 0; pass < 8 && (this.entries.size || this.ticks.length); pass++) {
      for (const entry of [...this.entries.values()]) this._done(entry);
      for (const t of [...this.ticks].sort((a, b) => (a.base + a.at) - (b.base + b.at))) this._runTick(t);
    }
    for (const sm of [...(this.samplers || [])]) this._endSampler(sm);
    this.ticks = [];
    this.pendingPot = 0;
    this.potFloor = 0;
    this.pendingStacks.clear();
    this.countingStacks.clear();
    this.potBuilding = false;
    this.momentKind = null;
    this.momentKey = null;
    this.captureNow = 0;
    this._settle();
  }

  /* ── Export ── */
  setCapture(on, { rate = 1, fps = 0 } = {}) {
    this.finishAll();
    this.capture = !!on;
    this.captureRate = rate;
    this.captureFps = on ? fps : 0;
    this.captureNow = 0;
  }

  /** How long the running moment visibly lasts (ms from its start), 0 when nothing is moving. */
  extentMs() {
    let m = 0;
    for (const e of this.entries.values()) m = Math.max(m, e.t0 + e.rest);
    for (const t of this.ticks) m = Math.max(m, t.base + t.at);
    for (const sm of this.samplers || []) m = Math.max(m, sm.base + sm.end);
    return m;
  }

  /**
   * Under capture: land what has landed by `ms` (in time order, so a spring an arrival starts is
   * born at that arrival), then put every spring of the moment at `ms` from its start.
   */
  seek(ms) {
    for (let guard = 0; guard < 256; guard++) {
      let next = null;
      for (const t of this.ticks) {
        if (t.done || t.base + t.at > ms) continue;
        if (!next || t.base + t.at < next.base + next.at) next = t;
      }
      if (!next) break;
      this.captureNow = next.base + next.at;
      this._runTick(next);
    }
    this.captureNow = ms;
    for (const sm of [...(this.samplers || [])]) {
      const t = ms - sm.base;
      if (t >= sm.end) this._endSampler(sm); else { try { sm.fn(Math.max(0, t)); } catch (e) { /* ignore */ } }
    }
    for (const e of [...this.entries.values()]) {
      // A ghost or a shipped chip whose flight is over leaves the felt, as it does live (it is
      // transparent by then): a frame is not drawn with dead elements in it.
      if (e.transient && ms - e.t0 >= e.end) { this._done(e); continue; }
      for (const a of [e.anim, ...e.extras]) { try { a.pause(); a.currentTime = Math.max(0, ms - e.t0); } catch (err) { /* ignore */ } }
    }
  }

  dispose() {
    // Unmounting: land everything without writing into a table that is going away.
    this.writePot = this.writeStack = this.onSettled = this.setPile = null;
    this.finishAll();
  }
}

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

function springCfg(sp) {
  return { stiffness: sp.stiffness, damping: sp.damping, mass: sp.mass };
}

/* The latest any channel is still visibly moving: from then on within half a pixel of where it rests
   (scale and rotation weighed by the element's size, opacity by 1/125) — the measuring harness's
   "at rest". A 1.5% overshoot on a 19px push is 0.3px: settled, though still a hair from exact. */
function restOf(channels, size = {}, end) {
  const w = Math.max(1, size.w || 1), h = Math.max(1, size.h || 1);
  const weight = {
    x: 1, y: 1, rotate: Math.hypot(w, h) / 2 * Math.PI / 180,
    scale: Math.max(w, h) / 2, scaleX: w / 2, scaleY: h / 2, opacity: 125,
  };
  let m = 0;
  for (const c of channels) {
    if (c.spring && !c.fn) {
      const travel = Math.abs(c.to - c.from) * (weight[c.prop] || 1);
      const d = c.delay || 0;
      if (travel < 0.5 && !c.spring.velocity) { m = Math.max(m, d); continue; }
      m = Math.max(m, d + c.spring.settleMs(Math.max(1e-5, 0.5 / Math.max(travel, 1e-6))) / (c.timeScale || 1));
    } else {
      m = Math.max(m, channelEnd(c, weight[c.prop] || 1, 0.5));
    }
  }
  return end != null ? Math.min(end, m) : m;
}

/* A spring that moves one thing along one line — a single channel, or x and y on one shared spring
   from one shared start — as two keyframes on a CSS linear() easing. Null when the motion has any
   other shape. */
function linearForm(channels, prefix, end) {
  if (!channels.length || channels.length > 2) return null;
  if (!channels.every(c => c.spring && !c.before && (c.prop === 'x' || c.prop === 'y'))) return null;
  const [a, b] = channels;
  if (b && (b.spring !== a.spring || (b.delay || 0) !== (a.delay || 0) || (b.timeScale || 1) !== (a.timeScale || 1))) return null;
  if (end != null) return null;
  const L = toLinear(a.spring, 0.0015);
  if (!L) return null;
  const ts = a.timeScale || 1;
  const at = (k) => {
    const v = { x: 0, y: 0 };
    for (const c of channels) v[c.prop] = k ? c.to : c.from;
    return (prefix ? prefix + ' ' : '') + `translate(${+v.x.toFixed(2)}px, ${+v.y.toFixed(2)}px)`;
  };
  const duration = L.durationMs / ts;
  return {
    keyframes: [{ offset: 0, transform: at(0), easing: L.easing }, { offset: 1, transform: at(1) }],
    delay: a.delay || 0, duration, end: (a.delay || 0) + duration,
  };
}

/* The same keyframes on the separate translate / rotate / scale properties (no prefix: they apply in
   the parent's frame, before the element's own transform). Pure. */
const TF_RE = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)(?: rotate\(([-\d.e]+)deg\))?(?: scale\(([-\d.e]+), ([-\d.e]+)\))?/;
export function toIndividual(kf) {
  if (!kf) return kf;
  const keyframes = kf.keyframes.map((f) => {
    const m = TF_RE.exec(f.transform || '');
    const out = { offset: f.offset };
    if (f.easing) out.easing = f.easing;
    if (m) {
      out.translate = m[1] + 'px ' + m[2] + 'px';
      if (m[3] != null) out.rotate = m[3] + 'deg';
      if (m[4] != null) out.scale = m[4] + ' ' + m[5];
    }
    if (f.opacity != null) out.opacity = f.opacity;
    return out;
  });
  return { ...kf, keyframes };
}

/* ── The pot's figure while chips are in flight (pure) ─────────────────────────────────────── */

/**
 * What the result press sweeps into the pot from each wager on the felt: the wager less what the
 * showdown hands back to that seat (`uncalled`, the model's whole-hand excess over the second-
 * highest commitment). Without it the ghosts carried more than the pot gains, and the figure, the
 * model's pot less what is still in flight, read LESS than before the press: 122K, 117K, 157K,
 * 197K on the 8-max hand, whose raiser is 5,000 over the caller from preflop.
 * @param {{seat:number, amount:number}[]} wagers
 * @param {number[]} uncalled   per seat
 */
export function collectAtResult(wagers, uncalled = []) {
  return wagers.map(w => ({ ...w, amount: Math.max(0, w.amount - Math.max(0, uncalled[w.seat] || 0)) }));
}

/**
 * The pot's figure: the model's pot less what is still in flight, never below what the table showed
 * before the press (`floor`), unless the model's pot is itself lower (an uncalled over-shove going
 * back to its seat at the result: the figure then reads the pot, at once).
 */
export function potShown(displayPot, inFlight = 0, floor = 0) {
  const v = Math.max(0, displayPot - Math.max(0, inFlight || 0));
  return Math.max(v, Math.min(displayPot, Math.max(0, floor || 0)));
}

/* ── Geometry helpers (pure) ───────────────────────────────────────────────────────────────── */

const tierOf = (set, name, velocity = 0) => springOf({ ...SPRING_SETS[set].tiers[name], velocity });
const stageOf = (set) => SPRING_SETS[set].stage;
export const centreOf = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

/** Liang-Barsky: where the segment a->b is inside rect r, as [uIn, uOut] in [0, 1], or null. */
export function segmentInRect(a, b, r) {
  let u0 = 0, u1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  const clip = (p, q) => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const u = q / p;
    if (p < 0) { if (u > u1) return false; if (u > u0) u0 = u; }
    else { if (u < u0) return false; if (u < u1) u1 = u; }
    return true;
  };
  if (clip(-dx, a.x - r.left) && clip(dx, r.right - a.x) && clip(-dy, a.y - r.top) && clip(dy, r.bottom - a.y)) {
    return u0 <= u1 ? [u0, u1] : null;
  }
  return null;
}

const inflate = (r, dx, dy = dx) => ({ left: r.left - dx, right: r.right + dx, top: r.top - dy, bottom: r.bottom + dy });

/** The union's bounding box of a list of rects (empty ones skipped), or null. */
export function unionRect(rects) {
  let u = null;
  for (const r of rects) {
    if (!r || !(r.right > r.left) || !(r.bottom > r.top)) continue;
    u = u ? { left: Math.min(u.left, r.left), right: Math.max(u.right, r.right), top: Math.min(u.top, r.top), bottom: Math.max(u.bottom, r.bottom) }
      : { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }
  return u;
}

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/* ── The moments ───────────────────────────────────────────────────────────────────────────── */

/* Placement: the card (or the flop's stack) is PLACED, not dissolved. It is opaque within two frames
   and enters its drop and scale already moving, at `placeVelocity` progress per second — the ads'
   hit() enters its spring at speed for the same reason: a spring released from rest is at its
   slowest on its first frame, so the card hung there half-transparent with the watermark showing
   through it before its weight arrived. At 5/s about a quarter of the drop is done by the first
   opaque frame, and the overshoot is unchanged (1.58% against 1.5%). */
function placementChannels(set, rate, { t, height, rot }) {
  const st = stageOf(set);
  const hit = tierOf(set, 'hand', st.placeVelocity || 0), inertia = tierOf(set, 'inertia');
  return [
    { prop: 'opacity', ramp: { from: 0, to: 1, delay: t, duration: st.appear / rate } },
    { prop: 'y', spring: hit, from: -st.placeDrop * height, to: 0, delay: t, timeScale: rate },
    { prop: 'scale', spring: hit, from: st.placeScale, to: 1, delay: t, timeScale: rate },
    { prop: 'rotate', spring: inertia, from: rot, to: 0, delay: t, timeScale: rate },
  ];
}

/**
 * The flop, "placed, squared, spread": the cards land as one stack in the first slot with the
 * window card on top (DOM order already paints the last slot over the others), the dealer squares
 * it, it holds a beat, and the window card spreads to its slot with the middle card dragged 40ms
 * behind it. Travel is measured from the real slots, so every table size gets the same choreography.
 *
 * @param {object} p
 * @param {{el:Element, rect:DOMRect}[]} p.cards   in slot order, measured by the caller
 */
export function dealBoard(reg, { set, rate = 1, cards, tPlace = 0, street = 'flop' }) {
  const st = stageOf(set);
  if (!cards.length) return;
  cards.forEach(c => reg.stop(c.el));
  const ch = cards[0].rect.height, cw = cards[0].rect.width;
  const x0 = cards[0].rect.left;
  const dxs = cards.map(c => x0 - c.rect.left);
  const spreadOrder = cards.map((_, i) => i).filter(i => Math.abs(dxs[i]) > 0.5)
    .sort((a, b) => Math.abs(dxs[b]) - Math.abs(dxs[a]));
  // The spread slides on the felt: friction stops it (slide, zeta 0.92), it does not spring back.
  // The placement keeps the hand spring's 1.5% (a card set down has weight).
  const slide = tierOf(set, 'slide');
  const rot = st.rot[street] != null ? st.rot[street] : st.rot.flop;
  cards.forEach((c, i) => {
    const channels = placementChannels(set, rate, { t: tPlace, height: ch, rot });
    const k = spreadOrder.indexOf(i);
    if (k >= 0) {
      channels.push({ prop: 'x', spring: slide, from: dxs[i], to: 0, delay: tPlace + (st.beat + k * st.midLag) / rate, timeScale: rate });
    }
    reg.run(c.el, { channels, size: { w: cw, h: ch }, tolPx: 0.1 });
  });
}

/**
 * The turn or the river, "the row makes room, the card is placed at its end": every card already
 * on the board moves from where it was SEEN to its new slot on the critically damped yield spring
 * (one spring, one start: the row moves as a rigid unit), the new card's x rides the same spring a
 * pitch to the right of the last card, and 30ms later the card is placed — dropped, scaled down,
 * squared — on the hand and inertia springs. A card still moving (a fast turn over a running
 * spread) is taken over from where it is, with its velocity.
 *
 * ONE start for the row. If any card on the board is still moving, the whole row yields at once
 * (no wait for a crossing chip, which flies over it lifted): a row split between cards that moved
 * at once and cards that waited for the chips slid one card over its neighbour and opened a gap
 * beside another (Forward every 100ms, the river: the turn card slid 11px over the flop's last).
 *
 * @param {object} p
 * @param {{el:Element, from:number, rect:DOMRect}[]} p.stayed   from = previous centre + presented shift - new centre
 * @param {{el:Element, rect:DOMRect}[]} p.added                 new cards, in slot order
 * @returns {number} when the row starts to yield (ms)
 */
export function yieldBoard(reg, { set, rate = 1, stayed, added, tYield = 0, street = 'turn' }) {
  const st = stageOf(set);
  const yieldSp = tierOf(set, 'yield');
  // Read every card first: whether any is moving decides the row's one start.
  const read = stayed.map(({ el }) => {
    const s = reg.state(el);
    const cont = s ? reg.continuation(el, ['x']) : [];
    const v = s ? s.vel.x : 0;
    return { s, cont, v, moving: !!s && (Math.abs(v) > 1 || cont.length > 0) };
  });
  const t0 = read.some(r => r.moving) ? 0 : tYield;
  let lastX = null;
  stayed.forEach(({ el, from, rect }, i) => {
    const { cont, v, moving } = read[i];
    if (Math.abs(from) < 0.5 && !moving) { lastX = null; return; }
    // Its velocity as progress per second of the yield spring, bounded: a card passing through
    // its new slot (from near 0, still fast) would otherwise hand over a near-infinite rate.
    const vp = Math.abs(from) > 0.5 ? Math.max(-40, Math.min(40, (-v / from) / rate)) : 0;
    const sp = vp ? spring({ ...SPRING_SETS[set].tiers.yield, velocity: vp }) : yieldSp;
    const xCh = { prop: 'x', spring: sp, from, to: 0, delay: t0, timeScale: rate };
    reg.run(el, { channels: [xCh, ...cont], size: { w: rect.width, h: rect.height }, tolPx: 0.1 });
    lastX = xCh;
  });
  const rot = st.rot[street] != null ? st.rot[street] : 0;
  added.forEach(({ el, rect }, i) => {
    reg.stop(el);
    const tCard = t0 + (st.cardLag + i * st.sweepStagger) / rate;
    const channels = placementChannels(set, rate, { t: tCard, height: rect.height, rot });
    // A pitch right of the last card on every frame: the same channel, so the gap never changes.
    if (lastX) channels.push({ ...lastX });
    reg.run(el, { channels, size: { w: rect.width, h: rect.height }, tolPx: 0.1 });
  });
  return t0;
}

/**
 * A piece that comes out from under its seat (owner, 2026-11-22: "When the chips come out for antes or bets, let's
 * have them originate from behind the cards and seat box"): it starts under the plaque and flies on a level below
 * the seats, so the plaque and the cards cover it, and it is put back over the felt's other pieces once it has left
 * them. Given its flight (`channels`: x and y move `box`, a scale grows it about its centre) and the rects that cover
 * it (the plaque, each card), `peek` is when some of it first shows (0: in sight from the start) and `clear` when it
 * touches none of them nor the seat's other pieces in `also` (the action label and the button, which may still be
 * fading in, so they hide nothing) (null: never, before `end`). ms on the channels' clock, sampled every 1/240 s. Pure.
 */
export function emergeTimes(channels, box, cover, { end, step = 1000 / 240, also = [] } = {}) {
  const ok = (r) => r && r.right > r.left && r.bottom > r.top;
  const rects = (cover || []).filter(ok);
  const touch = [...rects, ...(also || []).filter(ok)];
  const w = box.right - box.left, h = box.bottom - box.top;
  const cx0 = (box.left + box.right) / 2, cy0 = (box.top + box.bottom) / 2;
  const stop = end != null ? end : Math.max(0, ...channels.map(ch => channelEnd(ch)));
  const covered = (x, y) => rects.some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
  const N = 4;   // a 5 x 5 grid of the box's points: seen when one of them is on no cover
  let peek = null;
  for (let t = 0; t <= stop + step; t += step) {
    const v = composeAt(channels, Math.min(t, stop));
    const k = (v.scale || 1);
    const cx = cx0 + v.x, cy = cy0 + v.y, hw = w * k / 2, hh = h * k / 2;
    if (peek == null) {
      let seen = false;
      for (let i = 0; i <= N && !seen; i++) for (let j = 0; j <= N && !seen; j++) {
        if (!covered(cx - hw + (2 * hw * i) / N, cy - hh + (2 * hh * j) / N)) seen = true;
      }
      if (seen) peek = Math.min(t, stop);
    }
    const touches = touch.some(r => cx + hw > r.left && cx - hw < r.right && cy + hh > r.top && cy - hh < r.bottom);
    if (!touches) return { peek: peek == null ? Math.min(t, stop) : peek, clear: Math.min(t, stop) };
  }
  return { peek, clear: null };
}

/**
 * A wager pushed out from its seat: the stack translates from 0.55 card widths back toward the
 * seat to its spot on the flick spring. Fully opaque and legible from the press frame — a wager is
 * a fact, not an event — the motion only says where it came from. An add-on (a raise over chips
 * already out) pushes again from 0.3 card widths, starting from wherever the stack is now.
 *
 * @param {object} p
 * @param {{x:number,y:number}} p.dir  unit vector from the wager toward its seat (px space)
 * @param {number} p.pushPx           already shortened for clearance
 * @param {{w:number,h:number}} p.size the wager's box
 * @param {{x:number,y:number}} [p.from] where a new wager starts, as an offset from its rest (its plaque's centre:
 *   it comes out from under the seat), in place of dir * pushPx
 * @param {{left,top,right,bottom}} [p.box] the wager's box at rest, and [p.cover] the rects of its seat that cover
 *   it: the returned entry's `emerge` says when it shows and when it is clear of them (emergeTimes)
 */
export function pushOut(reg, { set, rate = 1, el, dir, pushPx, addOn = false, size, from: start = null, box = null, cover = null, also = [] }) {
  const s = reg.state(el);
  let from = start && !(addOn && s) ? { x: start.x, y: start.y } : { x: dir.x * pushPx, y: dir.y * pushPx };
  let v = { x: 0, y: 0 };
  if (addOn && s) {
    const p = { x: s.val.x, y: s.val.y };
    const along = p.x * dir.x + p.y * dir.y;
    const extra = Math.max(0, pushPx - along);
    from = { x: p.x + dir.x * extra, y: p.y + dir.y * extra };
    v = { x: s.vel.x, y: s.vel.y };
  }
  const d2 = from.x * from.x + from.y * from.y;
  if (d2 < 0.25) { reg.stop(el); return null; }
  const vp = d2 > 0 ? (-(v.x * from.x + v.y * from.y) / d2) / rate : 0;
  const sp = vp ? spring({ ...SPRING_SETS[set].tiers.flick, velocity: vp }) : tierOf(set, 'flick');
  /* A new wager fades in as it leaves its player's plaque: it was drawn at full on the plaque's edge the frame it was
     made (owner, 2026-11-21: "Every single animation should be ultra smooth"). One already on the felt keeps its
     strength. */
  const fresh = !(addOn && s);
  const xy = [
    { prop: 'x', spring: sp, from: from.x, to: 0, timeScale: rate },
    { prop: 'y', spring: sp, from: from.y, to: 0, timeScale: rate },
  ];
  /* A new wager fades in over `appear` as it comes out, never faster (no fade on the felt is shorter, and the smooth
     audit holds it); one that stays hidden under its seat for longer than that fades until it first shows (`peek`). */
  const emerge = fresh && start && box && cover ? emergeTimes(xy, box, cover, { also, end: Math.max(channelEnd(xy[0]), channelEnd(xy[1])) }) : null;
  const fadeMs = Math.max(stageOf(set).appear / rate, emerge && emerge.peek > 0 ? emerge.peek : 0);
  const entry = reg.run(el, {
    channels: [
      ...xy,
      ...(fresh ? [{ prop: 'opacity', ramp: { from: 0, to: 1, delay: 0, duration: fadeMs, ease: (p) => p * p * (3 - 2 * p) } }] : []),
    ],
    size,
    prefix: 'translate(-50%, -50%)',
  });
  if (entry) entry.emerge = emerge;
  return entry;
}

/**
 * Plan the sweep: where each wager's chips start (where they were SEEN, a push-out still running
 * included), where they land, when they leave and arrive, and whether their straight path crosses
 * the board. Pure: everything comes from the caller's measurements and the registry's state, so the
 * board can be staged after the crossing before anything is written.
 *
 * Each ghost lands ON the pile as it will be once the whole sweep has landed, never on a composition
 * of the amounts in between. (It used to follow the running total, and a pot of 38,000 is three
 * stacks, 50,000 one and 62,000 three again: two stacks vanished while chips were being added to
 * them, and the third slid out from under a stack that reappeared over it.) The caller makes the
 * pile's row that final row as the chips leave (the stacks that stay make room, the new ones are held
 * unseen) and changes the heights once, at the first landing. The pile is a centred row of one stack
 * per colour, so the final row's slots are known without measuring. A ghost lands on its own top
 * chip's colour; one whose colour the final pile does not have lands on a colour that is new to the
 * pile, and a new colour no ghost's own colour brings is brought by a ghost that shares a stack with
 * another (a colour-up), so a new stack never appears without a ghost under it while there are
 * ghosts enough. Otherwise a ghost lands on the stack nearest the centre. Its chips' bottom lands on
 * the pile's bottom. Without a pile (chip stacks off, side pots) it lands on the pot's anchor.
 *
 * @param {object} p
 * @param {{seat:number, amount:number, el:Element, geo:object, topColor:string}[]} p.wagers  collect order
 *        geo: { cx, cy, w, h, chip: { dx, dy, w, h } }  client px: the wager's resting centre and box,
 *        its chips' centre relative to it and size
 * @param {object} p.pile  { cx, cy, bottom, pitch, base, stacksFor(amount) => [{color}], colors } or
 *        { cx, cy }. base: the pot the pile shows now; colors: the colours it shows now.
 * @param {object} [p.board]  the rect a crossing chip must clear before the board moves
 * @returns {object[]} the plan, in leaving order, with `final` ({ colors, fresh, unclaimed }: the
 *          pile once landed, its colours that are not on it now, and those no ghost lands on) and
 *          `color` per ghost (the stack it lands on)
 */
export function planSweep(reg, { set, rate = 1, wagers, pile, board = null }) {
  const st = stageOf(set);
  const n = wagers.length;
  const stagger = n > 1 ? Math.min(st.sweepStagger, st.sweepCap / (n - 1)) : 0;
  const startOf = (w) => {
    const g = w.geo;
    const s = reg.state(w.el);
    const ox = s ? s.val.x : 0, oy = s ? s.val.y : 0;
    return { s, ox, oy, start: { x: g.cx + g.chip.dx + ox, y: g.cy + g.chip.dy + oy } };
  };
  /* The dealer collects in action order, except that a wager whose straight path crosses the board
     goes first: the board waits for those to clear it (up to boardWaitMax), so sending them first
     lets the new card land sooner. Judged against the pile's centre; the stack each lands on is a
     pitch or two from it. */
  const crossing = board ? wagers.map(w => {
    const { start } = startOf(w);
    const span = segmentInRect(start, { x: pile.cx, y: pile.cy }, inflate(board, w.geo.chip.w / 2, w.geo.chip.h / 2));
    return !!(span && span[1] > 0 && span[1] < 1);
  }) : wagers.map(() => false);
  const order = wagers.map((_, i) => i).sort((a, b) => (crossing[b] - crossing[a]) || (a - b));
  // The pile once everything has landed, and which ghost lands on which of its stacks.
  const tracks = !!(pile.stacksFor && pile.pitch > 0);
  const finalColors = tracks ? pile.stacksFor((pile.base || 0) + wagers.reduce((t, w) => t + w.amount, 0)).map(x => x.color) : [];
  const now = new Set(pile.colors || []);
  const fresh = finalColors.filter(c => !now.has(c));
  const claimed = new Set();
  const slotOf = (w) => {
    let idx = finalColors.indexOf(w.topColor);
    if (idx < 0) {
      const c = fresh.find(x => !claimed.has(x) && !wagers.some(o => o.topColor === x));
      if (c) idx = finalColors.indexOf(c);
    }
    if (idx < 0) {
      const mid = (finalColors.length - 1) / 2;
      idx = Math.floor(mid);
    }
    const color = finalColors[idx] || null;
    if (color) claimed.add(color);
    return { idx, color };
  };
  const slots = new Map();
  if (tracks && finalColors.length) {
    for (const wi of order) slots.set(wi, slotOf(wagers[wi]));
    /* A colour-up: a stack new to the pile that no ghost's own colour brings is brought by a ghost
       that shares its stack with another (the later to leave, so it lands last): its chips land in
       the new stack's place and the stack fades in under them as they fade. Only when every ghost
       has a stack of its own does a new stack appear with the first landing, under none. */
    for (const c of fresh.filter(x => !claimed.has(x))) {
      for (let k = order.length - 1; k >= 0; k--) {
        const cur = slots.get(order[k]);
        if (!cur.color || !order.some(o => o !== order[k] && slots.get(o).color === cur.color)) continue;
        slots.set(order[k], { idx: finalColors.indexOf(c), color: c });
        claimed.add(c);
        break;
      }
    }
  }
  const plan = order.map((wi, i) => {
    const w = wagers[wi];
    const g = w.geo;
    const { s, ox, oy, start } = startOf(w);
    const vx = s ? s.vel.x : 0, vy = s ? s.vel.y : 0;
    let target = { x: pile.cx, y: pile.cy };
    let color = null;
    if (slots.has(wi)) {
      const slot = slots.get(wi);
      color = slot.color;
      target = { x: pile.cx + (slot.idx - (finalColors.length - 1) / 2) * pile.pitch, y: pile.bottom - g.chip.h / 2 };
    }
    const dX = target.x - start.x, dY = target.y - start.y, travel = Math.hypot(dX, dY);
    const vAlong = travel > 0.5 ? (vx * dX + vy * dY) / travel : 0;
    const vp = travel > 0.5 ? (vAlong / travel) / rate : 0;
    /* On the arm, not the hand (owner, 2026-11-21: "Every single animation should be ultra smooth"): a swept wager crossed
       the felt at 25-30px a frame on the hand spring; the arm, the pot's own spring to its winner, pushes off with two thirds
       the force. (The name stays: every reader of the plan calls it the wager's hand.) */
    const hand = vp ? spring({ ...SPRING_SETS[set].tiers.arm, velocity: vp }) : tierOf(set, 'arm');
    const d = (i * stagger) / rate;
    const arrive = d + timeTo(hand, 0.98) / rate;
    // A path over the board: the chips are airborne over it (a bigger lift that holds), and the
    // board does not move until they have cleared its far edge.
    let clear = null;
    if (board) {
      const span = segmentInRect(start, target, inflate(board, g.chip.w / 2, g.chip.h / 2));
      if (span && span[1] > 0 && span[1] < 1) clear = d + timeTo(hand, Math.min(0.999, span[1])) / rate;
    }
    return { w, s, start, target, hand, d, arrive, travel, crosses: clear != null, clear, ox, oy, color };
  });
  // A new colour no ghost lands on (fewer ghosts than new stacks) appears with the first landing.
  plan.final = { colors: finalColors, fresh, unclaimed: fresh.filter(c => !claimed.has(c)) };
  return plan;
}

/**
 * The street's wagers swept into the pot, from a plan (planSweep). Each wager that was on the felt
 * becomes a ghost — a copy of the same stack in a wrapper that flies, created in the commit that
 * unmounts the wagers. They leave in the street's action order, 40ms apart (compressed so any number
 * are gone within 160ms). The wager's pill and amount (the copy's face) fade out over the first 40ms
 * on an ease-out, so no figure flies over the board; the chips travel straight to their stack on the
 * hand spring, lifted mid-flight (more, and held longer, over the board); and at arrival (progress
 * 0.98) the pot takes that wager and the ghost touches down on the pile, squashing once as it fades.
 *
 * @param {object} p
 * @param {Element} p.layer                         the motion layer (the table's padding box)
 * @param {object[]} p.plan                         from planSweep
 * @param {(amount:number, last:boolean, item:object) => void} p.onArrive
 * @returns {number} how long the sweep lasts (ms)
 */
export function sweepWagers(reg, { set, rate = 1, layer, plan, onArrive }) {
  const st = stageOf(set);
  const n = plan.length;
  if (!n) return 0;
  const flick = tierOf(set, 'flick');
  const fade = st.arrivalFade / rate;
  let last = 0;
  plan.forEach((p, i) => {
    const { w, s, start, target, hand, d, arrive } = p;
    const g = w.geo;
    if (s) reg.stop(w.el);
    // The ghost: a wrapper at the wager's own left/top, sized by a copy of the wager (its face).
    const ghost = document.createElement('div');
    ghost.className = 'replayer-chip-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.left = w.el.style.left;
    ghost.style.top = w.el.style.top;
    // Scale about the chips, not the wrapper: the lift and the squash happen to the stack itself.
    const ocx = (g.w / 2 + g.chip.dx) / g.w * 100, ocy = (g.h / 2 + g.chip.dy) / g.h * 100;
    ghost.style.transformOrigin = ocx.toFixed(2) + '% ' + ocy.toFixed(2) + '%';
    const face = w.el.cloneNode(true);
    face.classList.add('replayer-chip-ghost-face');
    face.classList.remove('animate-chips');
    face.removeAttribute('data-seat');
    face.style.left = face.style.top = '';
    const chipsEl = face.querySelector('.chip-stack-visual');
    const chips = chipsEl ? chipsEl.cloneNode(true) : null;
    if (chipsEl && chips && chipsEl.children.length > 1) {
      /* The face keeps its layout, not its chips: they fly in the copy over it, and a second set
         left fading in place was drawn twice for the label's fade. One unseen disc holds the
         stack's width, a margin the height of the rest (fewer elements to style on the press). */
      const n = chipsEl.children.length;
      while (chipsEl.children.length > 1) chipsEl.removeChild(chipsEl.lastElementChild);
      chipsEl.classList.add('is-spacer');
      chipsEl.style.setProperty('--rest', String(n - 1));
    }
    ghost.appendChild(face);
    if (chips) {
      chips.classList.add('replayer-chip-ghost-chips');
      chips.style.left = ((g.w / 2 + g.chip.dx - g.chip.w / 2) / g.w * 100).toFixed(3) + '%';
      chips.style.top = ((g.h / 2 + g.chip.dy - g.chip.h / 2) / g.h * 100).toFixed(3) + '%';
      ghost.appendChild(chips);
    }
    ghost.style.transform = 'translate(-50%, -50%)';
    layer.appendChild(ghost);
    const tx = target.x - start.x + p.ox, ty = target.y - start.y + p.oy;
    const lift = p.crosses ? st.crossLift : st.sweepLift;
    // Over the board the lift holds (a flat top: 1 - (2p - 1)^4) and comes down only for the last
    // stretch onto the pile; elsewhere a plain arc.
    const liftOf = p.crosses ? (q) => 1 - Math.pow(2 * q - 1, 4) : (q) => 4 * q * (1 - q);
    const channels = [
      { prop: 'x', spring: hand, from: p.ox, to: tx, delay: d, timeScale: rate },
      { prop: 'y', spring: hand, from: p.oy, to: ty, delay: d, timeScale: rate },
      { prop: 'scale', fn: (t) => { const q = t <= d ? 0 : t === Infinity ? 1 : hand.at((t - d) * rate); return 1 + lift * liftOf(Math.min(1, Math.max(0, q))); }, start: d, end: arrive + fade,
        key: 'lift:' + lift + ':' + (p.crosses ? 'held' : 'arc') + ':' + hand.sig + ':' + rate + ':' + d },
      { prop: 'scaleX', spring: flick, from: st.squash[0], to: 1, before: 1, delay: arrive, timeScale: rate },
      { prop: 'scaleY', spring: flick, from: st.squash[1], to: 1, before: 1, delay: arrive, timeScale: rate },
      { prop: 'opacity', ramp: { from: 1, to: 0, delay: arrive, duration: fade } },
    ];
    // Own style is the end state: invisible. fill: backwards holds the first keyframe until it leaves.
    ghost.style.opacity = '0';
    face.style.opacity = '0';
    const entry = reg.run(ghost, {
      channels, size: { w: g.chip.w, h: g.chip.h }, prefix: 'translate(-50%, -50%)', end: arrive + fade, transient: true,
      extras: [{
        el: face,
        frames: [{ opacity: 1, easing: EASE_LABEL_OUT }, { opacity: 0 }],
        options: { duration: st.labelFade / rate, delay: d, fill: 'backwards' },
      }],
    });
    if (!entry) { ghost.remove(); onArrive(w.amount, i === n - 1, p); return; }
    reg.tick(arrive, () => onArrive(w.amount, i === n - 1, p), entry);
    last = Math.max(last, arrive + fade);
  });
  return last;
}

/**
 * Where a shipped chip lands on a winner's plaque. Owner, 2026-10-12: the chips never cross the
 * winner's name, they land on the edge of the name plaque nearest the table's centre, and the
 * stack takes them there.
 *
 * Aimed at the plaque's centre (as before), a chip met the hole cards first wherever they hang
 * between the pot and the plaque, and vanished into them 10-80px short of it: the hero, the usual
 * winner, every time. So the landing is chosen on the plaque itself. Of the plaque's edges that face
 * the chips' origin, every point a chip can touch without touching a hole card or the dealer button
 * (and come to rest without touching the name) is a candidate; the one nearest the origin wins,
 * unless the straight path to it runs under the cards, the button or the hand's name, which costs
 * it heavily, or it would arrive at a grazing angle. Deterministic: the same table, the same point.
 *
 * @param {{x:number,y:number}} origin             where the chips leave from (the pile)
 * @param {{left,top,right,bottom}} plaque
 * @param {object} o
 * @param {object[]} [o.cards]    each hole card's box
 * @param {object|null} [o.button]   the dealer button's box
 * @param {object[]} [o.covers]   what hides a chip on its way (the flight's clip holes)
 * @param {object|null} [o.name]  the winner's name text
 * @param {number} o.chipD
 * @returns {{x:number, y:number, contact:{x:number,y:number}, edge:string}}  x, y: the chip's
 *          resting centre, half a chip inside the edge (under the plaque); contact: where it
 *          first touches the edge
 */
export function seatLanding(origin, plaque, { cards = [], button = null, covers = [], name = null, chipD = 12 } = {}) {
  /* Room: how far the chip's edge is from the nearest hole card or the button where it lands, and
     from the button all the way in (a straight path: the handful's fan has closed by then, see
     shipPot). A landing keeps half a chip of it where any landing on the plaque can (at 1px the
     hero's pot threaded a one-chip gap between the button and a card on desktop, and a diagonal
     way in grazed the button's corner); where none can (the hero on a phone: the cards leave an
     18px shoulder), a pixel, as before. Within that, a landing with less than a chip of room pays 4
     per px short, so a roomy shoulder beats a slightly nearer crevice. The way in is measured
     against the button only: a chip slipping past the edge of a hole card tucks under it, as it
     does under the plaque, and running under the cards is the hidden-path cost's business; the
     button is a token on the plaque's corner, and a chip grazing it reads as a collision.
     mn: the name's own margin (it is inside the plaque; the chip rests half a chip in from the edge). */
  const P = plaque, r = chipD / 2, mn = 1;
  const edges = [];
  if (origin.y < P.top) edges.push({ edge: 'top', n: { x: 0, y: -1 }, a: { x: P.left, y: P.top }, b: { x: P.right, y: P.top } });
  if (origin.y > P.bottom) edges.push({ edge: 'bottom', n: { x: 0, y: 1 }, a: { x: P.left, y: P.bottom }, b: { x: P.right, y: P.bottom } });
  if (origin.x < P.left) edges.push({ edge: 'left', n: { x: -1, y: 0 }, a: { x: P.left, y: P.top }, b: { x: P.left, y: P.bottom } });
  if (origin.x > P.right) edges.push({ edge: 'right', n: { x: 1, y: 0 }, a: { x: P.right, y: P.top }, b: { x: P.right, y: P.bottom } });
  const diskHits = (c, rad, box) => box && c.x + rad > box.left && c.x - rad < box.right && c.y + rad > box.top && c.y - rad < box.bottom;
  // How far the chip's edge is from a box, along the axes' worst case (the disk test's own measure).
  const roomTo = (c, box) => Math.max(box.left - c.x, c.x - box.right, box.top - c.y, c.y - box.bottom) - r;
  // How far the chip's edge comes to a box along the straight path a -> b (-r where its centre
  // crosses the box).
  const pathRoomTo = (a, b, box) => {
    if (segmentInRect(a, b, box)) return -r;
    const ptBox = (p) => Math.hypot(Math.max(box.left - p.x, 0, p.x - box.right), Math.max(box.top - p.y, 0, p.y - box.bottom));
    const vx = b.x - a.x, vy = b.y - a.y, vv = vx * vx + vy * vy || 1;
    const ptSeg = (p) => { const u = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / vv)); return Math.hypot(a.x + vx * u - p.x, a.y + vy * u - p.y); };
    const corners = [{ x: box.left, y: box.top }, { x: box.right, y: box.top }, { x: box.left, y: box.bottom }, { x: box.right, y: box.bottom }];
    return Math.min(ptBox(a), ptBox(b), ...corners.map(ptSeg)) - r;
  };
  const blockers = [...cards, button].filter(Boolean);
  const hidden = [...covers, P].filter(Boolean);
  const cands = [];
  for (const e of edges) {
    const L = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
    const ux = (e.b.x - e.a.x) / (L || 1), uy = (e.b.y - e.a.y) / (L || 1);
    // Every pixel along the edge, a chip's radius in from each corner, both ends included (every half
    // pixel was twice the work, a few ms of a frame at a 4x CPU throttle, for nothing visible).
    const span = L - 2 * r, steps = Math.max(0, Math.ceil(span));
    for (let k = 0; k <= steps; k++) {
      const s = r + (steps ? span * k / steps : 0);
      const E = { x: e.a.x + ux * s, y: e.a.y + uy * s };
      const T = { x: E.x - e.n.x * r, y: E.y - e.n.y * r };
      const ox = origin.x - E.x, oy = origin.y - E.y, dist = Math.hypot(ox, oy) || 1;
      const cos = (e.n.x * ox + e.n.y * oy) / dist;
      let cost = dist;
      if (cos < 0.3) cost += 1e5;                                     // a grazing arrival
      const room = blockers.length
        ? Math.min(...blockers.map(bx => roomTo(E, bx)), button ? pathRoomTo(origin, E, button) : Infinity) : Infinity;
      if (blockers.length) cost += 4 * Math.max(0, chipD - room);
      if (name && diskHits(T, r + mn, name)) cost += 1e6;             // the name, never
      // Under what hides it on the way, px of path: heavily, the chip would vanish short of the edge.
      const out = { x: E.x + e.n.x * (r + mn), y: E.y + e.n.y * (r + mn) };
      let under = 0;
      for (const h of hidden) {
        const sp = segmentInRect(origin, out, inflate(h, r));
        if (sp) under += (sp[1] - sp[0]) * Math.hypot(out.x - origin.x, out.y - origin.y);
      }
      cost += under * 8;
      cands.push({ cost, room, under, E, T, edge: e.edge });
    }
  }
  /* In tiers: half a chip of room with a way in that is not hidden (at most half a chip of it under
     a card or the button), then a pixel of room with such a way in, then a pixel of room, then the
     cheapest. A way in under the hole cards would have the pot vanish into them and come out the
     other side, at the far end of the plaque from the pile: a pixel of room on the edge nearest the
     pile is better than that. */
  let best = null;
  for (const [need, hide] of [[chipD / 2, r], [1, r], [1, Infinity], [-Infinity, Infinity]]) {
    for (const c of cands) if (c.room >= need && c.under <= hide && (!best || c.cost < best.cost)) best = c;
    if (best && best.cost < 1e5) break;
    best = null;
  }
  if (!best) for (const c of cands) if (!best || c.cost < best.cost) best = c;
  if (!best) {
    const c = { x: (P.left + P.right) / 2, y: (P.top + P.bottom) / 2 };
    return { x: c.x, y: c.y, contact: c, edge: 'centre' };
  }
  return { x: best.T.x, y: best.T.y, contact: best.E, edge: best.edge, room: best.room };
}

/**
 * The union of a set of rects as rects that do not overlap: vertical slabs at every x edge, each
 * slab's covered y spans merged, and a span carried on across slabs while it stays the same. An
 * evenodd clip fills the overlap of two holes back in, so its holes must not overlap.
 */
export function disjointUnion(rects) {
  const rs = (rects || []).filter(r => r && r.right > r.left && r.bottom > r.top);
  if (!rs.length) return [];
  const xs = [...new Set(rs.flatMap(r => [r.left, r.right]))].sort((a, b) => a - b);
  const out = [];
  let open = [];
  for (let i = 0; i < xs.length - 1; i++) {
    const x1 = xs[i], x2 = xs[i + 1];
    if (x2 - x1 < 1e-6) continue;
    const spans = rs.filter(r => r.left <= x1 && r.right >= x2).map(r => [r.top, r.bottom]).sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const s of spans) {
      const m = merged[merged.length - 1];
      if (m && s[0] <= m[1]) m[1] = Math.max(m[1], s[1]); else merged.push([s[0], s[1]]);
    }
    const next = [];
    for (const [top, bottom] of merged) {
      const prev = open.find(o => o.top === top && o.bottom === bottom && o.right === x1);
      if (prev) { prev.right = x2; next.push(prev); } else { const r = { left: x1, right: x2, top, bottom }; out.push(r); next.push(r); }
    }
    open = next;
  }
  return out;
}

/* The flight layer for the ship: ONE box with one evenodd clip (the box minus the plaques and the
   hands' names, the hole cards and the dealer button, merged into holes that do not overlap), so
   what flies inside is hidden wherever any of them is. The box spans only the flights' bounding
   box, not the felt: a clip-path over moving children is a mask the size of its box, and at full
   size the result press added four table-sized layers (+62% drawn area), which desktop WebKit
   rasterised at one frame a second. It used to be three nested boxes, one per kind of hole (they
   overlap each other), each its own mask; merged, it is one. */
function shipClip(layer, L, B, holes) {
  const pct = (v, o, s) => ((v - o) / s * 100).toFixed(3) + '%';
  const W = Math.max(1, B.right - B.left), H = Math.max(1, B.bottom - B.top);
  const inBox = [];
  for (const set of holes || []) {
    for (const r of set || []) {
      if (!r || !(r.right > B.left && r.left < B.right && r.bottom > B.top && r.top < B.bottom)) continue;
      inBox.push({ left: Math.max(r.left, B.left), right: Math.min(r.right, B.right), top: Math.max(r.top, B.top), bottom: Math.min(r.bottom, B.bottom) });
    }
  }
  const el = document.createElement('div');
  el.className = 'replayer-ship-clip';
  el.style.left = pct(B.left, L.left, L.width);
  el.style.top = pct(B.top, L.top, L.height);
  el.style.width = (W / L.width * 100).toFixed(3) + '%';
  el.style.height = (H / L.height * 100).toFixed(3) + '%';
  const cut = disjointUnion(inBox);
  if (cut.length) {
    const pts = ['0% 0%', '100% 0%', '100% 100%', '0% 100%', '0% 0%'];
    for (const r of cut) {
      const x1 = pct(r.left, B.left, W), x2 = pct(r.right, B.left, W);
      const y1 = pct(r.top, B.top, H), y2 = pct(r.bottom, B.top, H);
      pts.push(`${x1} ${y1}`, `${x2} ${y1}`, `${x2} ${y2}`, `${x1} ${y2}`, `${x1} ${y1}`, '0% 0%');
    }
    el.style.clipPath = 'polygon(evenodd, ' + pts.join(', ') + ')';
    el.style.webkitClipPath = el.style.clipPath;
  }
  layer.appendChild(el);
  return { outer: el, inner: el, box: { left: B.left, top: B.top, width: W, height: H } };
}

/**
 * When the pot leaves for the winner (ms from the result press): at once, or, when the river's
 * wagers are swept in first, once the last of them has landed on the pile and faded. The same
 * number in render (the plaque's gold is timed from it) and in the moment.
 */
/** When the sweep's last wager lands in the pot (ms after the sweep starts): its stagger and the arm spring
    (planSweep). 0 with nothing to sweep. */
export function sweepLandsAt(set, rate = 1, nWagers = 0) {
  if (!nWagers) return 0;
  const st = stageOf(set);
  const stagger = nWagers > 1 ? Math.min(st.sweepStagger, st.sweepCap / (nWagers - 1)) : 0;
  return ((nWagers - 1) * stagger + timeTo(tierOf(set, 'arm'), 0.98)) / rate;
}

/** When the next street is dealt after a sweep of nWagers (owner, 2026-12-04: "a small beat of time between the last
    betting action and the next street"): the bets land, then dealAfterSweep. 0 with nothing to sweep (the press, or
    autoplay's own wait, is the beat). */
export function dealAfterSweepAt(set, rate = 1, nWagers = 0) {
  if (!nWagers) return 0;
  return sweepLandsAt(set, rate, nWagers) + (stageOf(set).dealAfterSweep || 0) / rate;
}

export function shipStartAfterSweep(set, rate = 1, nWagers = 0) {
  if (!nWagers) return 0;
  const st = stageOf(set);
  return sweepLandsAt(set, rate, nWagers) + (st.arrivalFade + (st.shipAfterSweep || 0)) / rate;
}

/**
 * The pot shipped to the winner on the arm spring: the pile's own chips (five at most per winner,
 * ten at most in all, split pots in parallel), a handful pushed across the felt rather than a file
 * of coins. Each is a copy of one chip of the pile (`discs`: where it sits, its colour, its edge
 * pattern), shown where that chip is as the pile empties (onDepart), so the pot that leaves is the
 * pile itself: it used to be five gold coins in place of the stacks, the pot changing identity on
 * its departure frame. They leave 5-6ms apart, each on its own weight (arm, with the mass 1.55, 1.6
 * or 1.65 on the same stiffness and damping ratio, so they land within about 30ms of each other),
 * fanning out to alternate sides and closing up again, lifted over the board and set down a little
 * smaller, stretched along the path while fast (in place of the motion blur the ads have), fully
 * opaque from the pile to the landing. They land on the plaque's edge nearest the pile
 * (seatLanding) and tuck under it; onArrive is called at each landing, in the order they land.
 *
 * It flies in the sweep's layer: over the board and the seats, under the pot's figure, the wagers
 * and the button, so it never covers a figure on its way.
 *
 * @param {object} p
 * @param {DOMRect} p.layerRect
 * @param {{x:number,y:number}} p.origin          the pile's centre, client px
 * @param {{x:number, y:number, color?:string, pip?:number, z?:number}[]} [p.discs]  the pile's chips:
 *        offsets of each one's centre from `origin`, its colour and edge pattern, and its paint order
 *        (the higher chip of a stack is drawn over the one below it). Without colours, gold coins.
 * @param {number[]} [p.starts]                   (older form) x offsets of the pile's stacks
 * @param {{seat:number, x:number, y:number}[]} p.dests   landings (seatLanding), client px
 * @param {object[][]} p.holes                    what the chips tuck under, as lists of boxes
 * @param {number} p.chipD                        the flying chip's diameter
 * @param {number} [p.landD]                      the diameter its landing was chosen for, when smaller
 *        (a big table's pile chip): it is set down to that size, less shipShrink, on the way
 * @param {number} p.cardW                        a board card's width (the bow is a share of it)
 * @param {number} [p.tStart]                     when the first chip leaves (ms, already at rate)
 * @param {(seat:number, k:number, n:number) => void} p.onArrive   the k-th arrival of n at that seat
 * @param {() => void} [p.onDepart]               the pot leaves the pile (at tStart)
 * @returns {{ end:number, firstArrive:number, lastArrive:Map<number, number> }}
 */
export function shipPot(reg, { set, rate = 1, layer, layerRect, origin, discs = null, starts = [0], dests, holes, chipD, landD = null, cardW, tStart = 0, onArrive, onDepart = null }) {
  const st = stageOf(set);
  const out = { end: 0, firstArrive: Infinity, lastArrive: new Map() };
  if (!dests.length) return out;
  const from = discs && discs.length ? discs : starts.map(x => ({ x, y: 0 }));
  // One winner takes the pile's own chips, one flight each (the pile has five at most); a split pot
  // sends each winner a handful of copies.
  let per = Math.max(1, Math.min(5, Math.floor(10 / dests.length)));
  if (discs && discs.length && dests.length === 1) per = Math.min(per, discs.length);
  const L = layerRect;
  const fade = st.arrivalFade / rate;
  /* The flights' bounding box: the pile's chips, every landing, the widest bow either side, and a
     chip at its largest (lifted, stretched) with a pixel to spare. */
  const bowMax = Math.max(...st.shipBows.map(Math.abs)) * st.shipBow * cardW;
  const pad = bowMax + chipD * (1 + st.shipLift) * (1 + st.stretchMax) + 2;
  const xs = [...from.map(s => origin.x + s.x), ...dests.map(d => d.x)], ys = [...from.map(s => origin.y + s.y), ...dests.map(d => d.y)];
  const bounds = {
    left: Math.max(L.left, Math.min(...xs) - pad), right: Math.min(L.right != null ? L.right : L.left + L.width, Math.max(...xs) + pad),
    top: Math.max(L.top, Math.min(...ys) - pad), bottom: Math.min(L.bottom != null ? L.bottom : L.top + L.height, Math.max(...ys) + pad),
  };
  const clip = shipClip(layer, L, bounds, holes);
  const C = clip.box;
  // Under an export the frames are 42ms (video) or 80ms (GIF) apart, not 17: the stretch is sized to
  // the distance a chip covers between two of them (a 180-degree shutter, at most three diameters),
  // or five dots strobe across the table instead of a handful of chips in flight.
  const fps = reg.capture && reg.captureFps > 0 ? reg.captureFps : 0;
  let alive = 0;
  const onDone = () => { if (--alive <= 0 && clip.outer.parentNode) clip.outer.parentNode.removeChild(clip.outer); };
  const landed = new Map();
  let k = 0, firstEntry = null;
  /* A dest can leave later than the first (`delay`, ms at rate: a side pot after the one formed after it, the low
     half after the high, an odd chip after the shares) and carry its own number of chips (`per`); its landings are
     counted per dest, so a seat paid twice (a scoop's two halves) counts each. */
  dests.forEach((dest, di) => {
    const perD = dest.per || per;
    for (let i = 0; i < perD; i++) {
      const src = from[i % from.length] || { x: 0, y: 0 };
      const sx = src.x || 0, sy = src.y || 0;
      const chip = document.createElement('div');
      chip.className = 'replayer-flying-chip to-winner is-spring' + (src.color ? ' is-disc' : '');
      chip.setAttribute('aria-hidden', 'true');
      chip.dataset.fly = String(k++);   // a stable name for a measuring harness; they leave one by one
      chip.style.left = ((origin.x - C.left) / C.width * 100).toFixed(4) + '%';
      chip.style.top = ((origin.y - C.top) / C.height * 100).toFixed(4) + '%';
      chip.style.transform = 'translate(-50%, -50%)';
      if (src.z != null) chip.style.zIndex = String(src.z);
      if (src.color) {
        // The pile's own chip: the same element its stack draws, the same colour and edge pattern.
        const face = document.createElement('div');
        face.className = 'replayer-pot-chip-disc';
        face.style.setProperty('--chip', src.color);
        applyChipInserts(face, src.pip ?? 0, src.color);
        chip.appendChild(face);
      }
      clip.inner.appendChild(chip);
      const dx = dest.x - origin.x, dy = dest.y - origin.y;
      const cx = dx - sx, cy = dy - sy, len = Math.hypot(cx, cy) || 1;
      const arm = tierOf(set, st.shipTiers[i % st.shipTiers.length]);
      const d = tStart + (dest.delay || 0) + (i * st.shipStagger) / rate;
      const arrive = d + timeTo(arm, 0.98) / rate;
      // Set down a little smaller, and at the size its landing was chosen for when that is smaller.
      const lift = st.shipLift, shrink = st.shipShrink * (landD > 0 && chipD > 0 ? Math.min(1, landD / chipD) : 1);
      const bow = st.shipBows[i % st.shipBows.length] * st.shipBow * cardW;
      const nx = -cy / len, ny = cx / len;
      const prog = (t) => (t <= d ? 0 : t === Infinity ? 1 : arm.at((t - d) * rate));
      // The handful fans out as it leaves and has closed up by three quarters of the way: the bow
      // peaks a quarter of the way (27u(1-u)^2/4, u = q/0.75) and is nothing from there on, so the
      // last stretch past the winner's cards and the button is the straight path seatLanding
      // cleared. (Closing at the landing, as 27q(1-q)^2/4 did, a wider fan was still 3-6px off that
      // path there and grazed the button.)
      const arc = (t) => { const u = Math.min(1, prog(t) / 0.75); return bow * 6.75 * u * (1 - u) * (1 - u); };
      // Live, in diameters per 60fps frame: 1 below about 0.6 (the chip reads as itself), up to
      // 1 + stretchMax along the path at about two diameters a frame (the peak is ~3.7).
      // Under an export: half the distance between two output frames, at most 2.2:1 (at three
      // diameters the five fused into one opaque gold bar in a 24fps frame).
      const stretch = (t) => {
        if (t <= d || t === Infinity) return 1;
        const v = Math.abs(len * arm.velocityAt((t - d) * rate) * rate);
        if (fps) return 1 + Math.min(1.2, 0.5 * (v / fps) / chipD);
        return 1 + st.stretchMax * smoothstep(0.6, 2, v / (60 * chipD));
      };
      const channels = [
        { prop: 'x', spring: arm, from: sx, to: dx, delay: d, timeScale: rate },
        { prop: 'y', spring: arm, from: sy, to: dy, delay: d, timeScale: rate },
        { prop: 'x', fn: (t) => nx * arc(t), start: d, end: arrive },
        { prop: 'y', fn: (t) => ny * arc(t), start: d, end: arrive },
        { prop: 'scale', fn: (t) => { const q = prog(t); return (1 + lift * 4 * q * (1 - q)) * (1 + (shrink - 1) * q); }, start: d, end: arrive + fade },
        { prop: 'stretch', fn: stretch, start: d, end: arrive },
        // Shown where its chip of the pile is as the pile empties (tStart: every stack goes then,
        // emptyPile), so the pile going is the chips appearing, and it waits there until it leaves.
        // Unseen before (it waits under a pile that may not have that stack yet). Gone into the
        // plaque after it lands.
        { prop: 'opacity', ramp: { from: 0, to: 1, delay: tStart, duration: 0.5 } },
        { prop: 'opacity', ramp: { from: 1, to: 0, delay: arrive, duration: fade } },
      ];
      chip.style.opacity = '0';
      alive++;
      const entry = reg.run(chip, {
        channels, size: { w: chipD, h: chipD }, prefix: 'translate(-50%, -50%)',
        axis: Math.atan2(cy, cx) * 180 / Math.PI, end: arrive + fade, transient: true, onDone,
      });
      out.firstArrive = Math.min(out.firstArrive, arrive);
      out.lastArrive.set(dest.seat, Math.max(out.lastArrive.get(dest.seat) || 0, arrive));
      out.end = Math.max(out.end, arrive + fade);
      if (!entry) { chip.remove(); onDone(); onArrive(dest.seat, i, perD, di); continue; }
      if (!firstEntry) firstEntry = entry;
      reg.tick(arrive, () => {
        const nth = (landed.get(di) || 0) + 1;
        landed.set(di, nth);
        onArrive(dest.seat, nth - 1, perD, di);
      }, entry);
    }
  });
  if (onDepart) {
    // On the first chip's own clock (its animation starts with the moment), so a long press frame
    // cannot empty the pile before the chips are under it.
    if (firstEntry) reg.tick(tStart, onDepart, firstEntry); else onDepart();
  }
  if (!alive && clip.outer.parentNode) clip.outer.parentNode.removeChild(clip.outer);
  return out;
}

/** When the first shipped chip lands (ms from the result press): the winner's plaque takes its gold. */
export function shipFirstArrival(set, rate = 1) {
  const st = stageOf(set);
  return timeTo(tierOf(set, st.shipTiers[0]), 0.98) / rate;
}

/**
 * The pile empties as the pot leaves it: every stack goes at once, in a frame (stackOut), as the
 * shipped chips are shown where its chips were (shipPot: each flight is a copy of one chip of the
 * pile, in its place until it leaves), so the pile going is the pot appearing as chips. The pile is
 * drawn shipped from then on (its own style is the end state); a stack still making room keeps
 * moving while it goes.
 * @param {{el:Element, size:{w:number,h:number}}[]} p.stacks   left to right
 */
export function emptyPile(reg, { set, rate = 1, stacks }) {
  const st = stageOf(set);
  stacks.forEach(({ el, size }) => {
    const cont = reg.continuation(el, ['opacity']);
    reg.run(el, {
      channels: [{ prop: 'opacity', ramp: { from: 1, to: 0, delay: 0, duration: (st.stackOut || 16) / rate } }, ...cont],
      size, tolPx: 0.1,
    });
  });
}

/**
 * The pile changing as a sweep comes in. As the chips leave the seats (delay: the sweep's
 * yieldAfterSweep, as the board's row), a stack that stays moves from its old place in the centred
 * row to its place in the final row on the critically damped yield spring: it makes room, it does
 * not bounce. A stack new to the pile is held unseen until a ghost lands on it, then fades in under
 * it in two frames (pileIn). One spring per stack, so a stack that both moves and appears does both.
 * @param {{el:Element, dx:number, size:object}[]} p.moves
 * @param {{el:Element, size:object}[]} p.reveals
 * @param {number} [p.delay]  ms before the moves start (at rate 1)
 */
/* fade: how long a new stack takes to come in (ms), where no landing chip covers it (the opening's blinds); the stage's
   pileIn otherwise. */
export function settlePile(reg, { set, rate = 1, moves = [], reveals = [], delay = 0, fade = 0 }) {
  const st = stageOf(set);
  const sp = tierOf(set, 'yield');
  const byEl = new Map();
  for (const { el, dx, size } of moves) {
    if (Math.abs(dx) < 0.25) continue;
    const s = reg.state(el);
    const from = dx + (s ? s.val.x : 0);
    byEl.set(el, { size, channels: [{ prop: 'x', spring: sp, from, to: 0, timeScale: rate, delay: delay / rate }] });
  }
  for (const { el, size } of reveals) {
    const e = byEl.get(el) || { size, channels: reg.continuation(el, ['opacity']) };
    e.channels.push({ prop: 'opacity', ramp: fade > 0
      ? { from: 0, to: 1, delay: 0, duration: fade / rate, ease: (p) => p * p * (3 - 2 * p) }
      : { from: 0, to: 1, delay: 0, duration: (st.pileIn || 33) / rate } });
    byEl.set(el, e);
  }
  for (const [el, { size, channels }] of byEl) reg.run(el, { channels, size, tolPx: 0.1 });
}

/**
 * Stacks leaving the pile (its colours change as it grows, the smallest chips coloured up): a copy
 * of each, where it is, fades out over pileOut in the sweep's layer, from `delay`, while the pile is
 * redrawn without it and the stacks that stay close up, instead of vanishing.
 * @param {{el:Element, rect:DOMRect}[]} p.stacks   the stacks going, measured where they are seen
 * @param {number} [p.delay]  ms before the fade starts (at rate 1)
 */
export function fadePileOut(reg, { set, rate = 1, layer, layerRect, stacks, delay = 0, duration = 0 }) {
  const st = stageOf(set);
  const L = layerRect;
  for (const { el, rect } of stacks) {
    const wrap = document.createElement('div');
    wrap.className = 'replayer-pile-leaving';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.style.left = ((rect.left - L.left) / L.width * 100).toFixed(4) + '%';
    wrap.style.top = ((rect.top - L.top) / L.height * 100).toFixed(4) + '%';
    wrap.style.width = (rect.width / L.width * 100).toFixed(4) + '%';
    wrap.style.height = (rect.height / L.height * 100).toFixed(4) + '%';
    const copy = el.cloneNode(true);
    copy.removeAttribute('data-color');
    wrap.appendChild(copy);
    wrap.style.opacity = '0';
    layer.appendChild(wrap);
    const entry = reg.run(wrap, {
      channels: [{ prop: 'opacity', ramp: duration > 0
        ? { from: 1, to: 0, delay: delay / rate, duration: duration / rate, ease: (p) => p * p * (3 - 2 * p) }
        : { from: 1, to: 0, delay: delay / rate, duration: (st.pileOut || 50) / rate } }],
      size: { w: rect.width, h: rect.height }, transient: true,
    });
    if (!entry) wrap.remove();
  }
}

/**
 * How far a wager can be pushed back toward its seat without its start box touching that seat's
 * hole cards or action badge: the full distance where it is clear, shorter where it is not.
 * @param {DOMRect} box        the wager's box at rest
 * @param {{x:number,y:number}} dir
 * @param {number} pushPx
 * @param {DOMRect[]} obstacles
 */
/**
 * How far a point travels along a unit direction before it meets a rect: the distance to where the ray (x, y) + t·dir
 * enters it, or null when it never does (or starts inside it, 0). A wager's push-out starts at its seat's plaque so
 * (owner, 2026-11-21: "They should always come from the player"). Pure.
 */
export function rayToRect(x, y, dir, rect) {
  let tIn = -Infinity, tOut = Infinity;
  for (const [p, d, lo, hi] of [[x, dir.x, rect.left, rect.right], [y, dir.y, rect.top, rect.bottom]]) {
    if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) return null; continue; }
    const a = (lo - p) / d, b = (hi - p) / d;
    tIn = Math.max(tIn, Math.min(a, b));
    tOut = Math.min(tOut, Math.max(a, b));
  }
  if (tOut < 0 || tIn > tOut) return null;
  return Math.max(0, tIn);
}

export function clearPush(box, dir, pushPx, obstacles, margin = 1) {
  const hits = (k) => obstacles.some(o => {
    const dx = dir.x * pushPx * k, dy = dir.y * pushPx * k;
    return box.left + dx < o.right + margin && box.right + dx > o.left - margin
      && box.top + dy < o.bottom + margin && box.bottom + dy > o.top - margin;
  });
  for (let k = 1; k > 0.001; k -= 0.1) if (!hits(k)) return pushPx * k;
  return 0;
}

export { cubicBezier };
