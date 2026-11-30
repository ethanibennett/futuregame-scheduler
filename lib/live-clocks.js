// Live tournament clocks: the dashboard reads these in place of estimateBlindLevel().
//
// Three providers, all reverse-engineered from their iOS apps (Bravo and PokerAtlas on 2026-09-29,
// written up in mtt-series-watcher: docs/bravo-tournaments-blocker.md and docs/pokeratlas-clock.md;
// WSOP+ on 2026-10-22, docs/wsop-live-clock.md here).
//
//   PokerAtlas (TableCaptain)  wss://tourn-clock.pokeratlas.com/, one "Instance" query by tc_id.
//                              An event carries its tc_id as tournaments.clock_ref = 'pa:<tc_id>'.
//   WSOP+ (WSOP Live)          lib/wsop-live-clocks.js: the series at the event's room, its flights,
//                              and a SignalR hub that pushes every running clock in the series. The
//                              only source for a WSOP-run series (Circuit stops, Vegas, Paradise).
//   Bravo                      POST www.bravopokerlive.com:2083/AmazonEC2BPL.svc/GetClocksByCasinoDetailID
//                              {mgmtID:'x', casinoID}: every clock running in that room. Events do not
//                              carry a Bravo id, so the room is found from the venue's coordinates and
//                              the event matched to a clock by event number, then by name.
//
// None needs a login. All are cached ~10 s per clock/room/series, so any number of dashboards costs
// one upstream request per clock per 10 s. Everything here is total: a failed or unrecognisable
// answer is null, and the dashboard falls back to its estimate.
//
// clockForEvent returns { clock, answered }: `answered` is true when the provider replied (even with
// no clock for this event) and false on a transport failure. Only an ANSWERED absence can mean a
// tournament has finished — a network blip must never end one (see /api/live-clocks).
//
// The normalised clock (what /api/live-clocks returns per event):
//   { source, name, state, onBreak, level, sb, bb, ante, levelSecs, remainingSecs, fetchedAt,
//     nextBlinds, nextAnte, minsToBreak, entries, playersLeft, placesPaid, avgStack, prizePool, regEndsAt }
// remainingSecs is correct AT fetchedAt (server epoch ms); a client counts down from there only
// while state === 'running'.

'use strict';

const { wsopClockForEvent, probeWsop } = require('./wsop-live-clocks');

const BRAVO_BASE ='https://www.bravopokerlive.com:2083/AmazonEC2BPL.svc/';
const BRAVO_ROSTER = 'https://bravopokerlive.appspot.com/service/getcasinolistbylocation';
const BRAVO_APIKEY = '11111111111'; // public app constant (docs/bravo-decryption.md)
const BRAVO_UA = 'App/417 (iPhone; iOS 27.2; Scale/3.00)';
const PA_CLOCK_WS = 'wss://tourn-clock.pokeratlas.com/';

const CLOCK_TTL_MS = 10 * 1000;
const ROSTER_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

const num = (v) => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};
const str = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());
/** Bravo stamps UTC without an offset ("2026-09-29T22:10:03.211622"). */
const utcMs = (s) => {
  if (!s) return NaN;
  const t = String(s).trim();
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t}Z`);
};

// ── Bravo ────────────────────────────────────────────────────────────────────

/** One Bravo clock object → the normalised clock. Pure. */
function normalizeBravoClock(c, now = Date.now()) {
  if (!c || typeof c !== 'object' || !c.TName) return null;
  const state = c.ClockState === 'R' ? 'running' : c.ClockState === 'P' ? 'paused' : 'unknown';
  // LevelRemainingSecs holds at WebTime, the venue workstation's last report (it stays constant
  // across requests until the next report). Carry it forward to now while the clock runs.
  const asOf = utcMs(c.WebTime);
  const reported = num(c.LevelRemainingSecs);
  let remainingSecs = reported;
  if (reported != null && state === 'running' && Number.isFinite(asOf) && asOf <= now) {
    remainingSecs = Math.max(0, reported - (now - asOf) / 1000);
  }
  const show = (flag) => String(flag).toLowerCase() !== 'false';
  return {
    source: 'bravo',
    name: String(c.TName),
    state,
    // "A" is a playing level, "B" a break: the one "B" captured (JCIN PLO, level 12, MinsToBreak 0,
    // a 30-minute level at 18:10 local) is its dinner break. INFERRED from that one sample.
    onBreak: c.LevelType === 'B',
    level: num(c.LevelCurrent),
    sb: num(c.SmallBlind),
    bb: num(c.BigBlind),
    ante: num(c.Ante) || null,
    levelSecs: num(c.LevelTotalSecs),
    remainingSecs,
    fetchedAt: now,
    nextBlinds: str(c.NextBlinds),
    nextAnte: num(c.NextAnte) || null,
    minsToBreak: num(c.MinsToBreak),
    entries: num(c.NumEntrants),
    playersLeft: num(c.NumRemaining),
    // Places paid (2026-11-30): NumPaid is the places already paid out, NumUnpaid the paid places still to come
    // (JCIN's PLO, 59 entries: 8 left, 0 paid, 6 unpaid, so 6 paid and 2 from the money). A count, never an amount.
    placesPaid: (num(c.NumPaid) || 0) + (num(c.NumUnpaid) || 0) || null,
    avgStack: show(c.ShowAverageChips) ? num(c.AverageChips) : null,
    prizePool: show(c.ShowPrizePool) ? num(c.PrizePool) : null,
    regEndsAt: null, // Bravo's clock does not publish it; the client derives it from the level
  };
}

/** The event number a name or event_number carries: "Event #06" → 6, "6-293602-20260929" → 6. */
function eventNumberOf(s, { leading = false } = {}) {
  if (!s) return null;
  const m = leading ? String(s).match(/^\s*0*(\d{1,3})(?:\D|$)/) : String(s).match(/(?:#|\bevent\s*)\s*0*(\d{1,3})\b/i);
  return m ? Number(m[1]) : null;
}

const STOP = new Set(['the', 'and', 'of', 'event', 'day', 'flight', 'gtd', 'guaranteed', 'tournament',
  'casino', 'poker', 'room', 'series', 'classic', 'championship', 'k', 'x']);
function tokens(s) {
  return new Set(String(s || '').toLowerCase()
    .replace(/\$[\d,.]+k?/g, ' ').replace(/[^a-z0-9]+/g, ' ').split(' ')
    .filter((w) => w && !/^\d+$/.test(w) && !STOP.has(w)));
}
function overlap(a, b) {
  const A = tokens(a), B = tokens(b);
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n;
}

/** Pick the Bravo clock that belongs to this event, or null. Pure.
 *  The event number decides when both sides have one (HRFC "Event #06" ↔ feed "6-293602-…").
 *  Without one, a clock is taken only if it alone shares a game word with the event's name, so a
 *  daily is never shown another event's clock. */
/** When a Bravo clock started, estimated (ms): Bravo sends no start, only the level and the time left
 *  in it, so count the levels back from the last report. Breaks are not counted, so the estimate runs
 *  a little late, the safe side for telling flights apart. null without a level. */
function bravoStartedAt(c, now = Date.now()) {
  const level = num(c.LevelCurrent), total = num(c.LevelTotalSecs), left = num(c.LevelRemainingSecs);
  if (level == null || total == null || total <= 0) return null;
  const asOf = Number.isFinite(utcMs(c.WebTime)) ? utcMs(c.WebTime) : now;
  const elapsed = (Math.max(1, level) - 1) * total + (left != null ? Math.max(0, total - left) : 0);
  return asOf - elapsed * 1000;
}
const FLIGHT_EARLY_MS = 30 * 60 * 1000;     // a flight this far before its start has no running clock yet
const FLIGHT_FAR_MS = 4 * 3600 * 1000;      // a clock begun this long before a flight's start is an earlier flight's

/* Flights (2026-10-15): every flight of an event shares its number, so the number alone gave a
   5:15 PM flight the 10:15 AM flight's running clock. With the event's start (opts.startMs) the clock
   is checked against it: none before the start, the nearest by estimated start when several share
   the number, and none when the only one began hours before this flight. */
function byStart(cands, startMs, now) {
  if (!Number.isFinite(startMs) || !cands.length) return cands;
  if (startMs - now > FLIGHT_EARLY_MS) return [];
  const timed = cands.map((c) => ({ c, d: Math.abs((bravoStartedAt(c, now) ?? startMs) - startMs) }));
  const fit = timed.filter((x) => x.d <= FLIGHT_FAR_MS).sort((a, b) => a.d - b.d);
  return fit.map((x) => x.c);
}

function matchBravoClock(event, clocks, { startMs = NaN, now = Date.now() } = {}) {
  if (!Array.isArray(clocks) || !clocks.length) return null;
  if (Number.isFinite(startMs) && startMs - now > FLIGHT_EARLY_MS) return null;
  const evNum = eventNumberOf(event.event_number, { leading: true }) ?? eventNumberOf(event.event_name);
  if (evNum != null) {
    const numbered = clocks.filter((c) => eventNumberOf(c.TName) === evNum);
    const byNum = byStart(numbered, startMs, now);
    if (byNum.length === 1) return byNum[0];
    if (byNum.length > 1) {
      if (Number.isFinite(startMs)) return byNum[0];   // nearest start first (byStart)
      return byNum.sort((a, b) => overlap(event.event_name, b.TName) - overlap(event.event_name, a.TName))[0];
    }
    if (numbered.length) return null;   // its number is running, but as another flight
    // The event has a number and no clock carries it: a different event is running.
    if (clocks.some((c) => eventNumberOf(c.TName) != null)) return null;
  }
  // An unnumbered event (a daily, a satellite) never takes a numbered series event's clock: on
  // 2026-09-29 "NLH Main Event Satellite" otherwise matched "Event #04 Mini Main" on "main".
  const isSat = (s) => /\bsat(ellite)?s?\b|\bstep\b/i.test(String(s || ''));
  const eligible = clocks.filter((c) =>
    (evNum != null || eventNumberOf(c.TName) == null) && isSat(c.TName) === isSat(event.event_name));
  const timedOk = new Set(byStart(eligible, startMs, now));
  const scored = eligible.filter((c) => !Number.isFinite(startMs) || timedOk.has(c))
    .map((c) => ({ c, s: overlap(event.event_name, c.TName) })).filter((x) => x.s > 0);
  if (scored.length === 1) return scored[0].c;
  if (scored.length > 1) {
    scored.sort((a, b) => b.s - a.s);
    return scored[0].s > scored[1].s ? scored[0].c : null;
  }
  return null;
}

function nameScore(a, b) { return overlap(a, b); }

/** The Bravo room for a venue: the nearest casino in Bravo's roster within 3 miles, preferring one
 *  whose name shares words with the property's when several are close. Pure over the roster. */
function pickBravoCasino(roster, property) {
  if (!Array.isArray(roster)) return null;
  const near = roster
    .filter((c) => c && c.casinoID && !c.hiddenFromList && Number(c.distance) <= 3)
    .sort((a, b) => Number(a.distance) - Number(b.distance));
  if (!near.length) return null;
  if (property) {
    const named = near.filter((c) => nameScore(property, c.description || c.shortName) > 0);
    if (named.length) return named[0];
  }
  return Number(near[0].distance) <= 1 ? near[0] : null;
}

// ── PokerAtlas ───────────────────────────────────────────────────────────────

/** "00:12:34" / "12:34" / 754 → seconds. */
function hmsToSecs(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const parts = String(v).trim().split(':').map(Number);
  if (parts.some((p) => !Number.isFinite(p))) return num(v);
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

/** One TableCaptain clock Data object → the normalised clock. Pure.
 *
 *  Verified against a running clock (Wind Creek, 2026-09-29 23:16Z, pa-watch recording):
 *  - Status 1 = running (0 = not started). CurrentLevel and RemainingTime stay NULL while it runs;
 *    the level is LevelLevel (and LevelName "Level 2"), the time is LevelEndDateTime.
 *  - EVERY instant in Data is on the venue's TableCaptain clock, which ran 2m12s FAST. The reply
 *    envelope's `Updated` is on the true clock at the same moment Data.ServerTime was stamped, so
 *    skew = ServerTime − Updated, and it holds even for a stale (cached) Data. Read raw, every
 *    level would have shown ~2 minutes too much. `updated` is that envelope field (ISO) or null. */
function normalizePaClock(d, now = Date.now(), updated = null) {
  if (!d || typeof d !== 'object' || !d.Name) return null;
  const serverNow = utcMs(d.ServerTime);
  const updatedMs = utcMs(updated);
  const skew = Number.isFinite(serverNow) && Number.isFinite(updatedMs) ? serverNow - updatedMs : 0;
  const trueMs = (s) => { const t = utcMs(s); return Number.isFinite(t) ? t - skew : NaN; };
  const iso = (s) => { const t = trueMs(s); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

  const status = num(d.Status);
  const level = num(d.LevelLevel) ?? num(d.CurrentLevel)
    ?? (/^level\s+(\d+)/i.exec(String(d.LevelName || '')) ? Number(/^level\s+(\d+)/i.exec(String(d.LevelName))[1]) : null);
  const started = (status != null && status >= 1) || level != null;
  const levelEnd = trueMs(d.LevelEndDateTime);
  let remainingSecs = Number.isFinite(levelEnd) ? Math.max(0, (levelEnd - now) / 1000) : hmsToSecs(d.RemainingTime);
  const type = String(d.LevelType || '').toLowerCase();
  // Only 0 and 1 have been seen; a paused or finished clock is UNVERIFIED and read as running.
  const state = !started ? 'not-started' : status === 2 ? 'paused' : status === 3 ? 'ended' : 'running';
  const nextBreak = trueMs(d.NextBreakTime);
  return {
    source: 'pokeratlas',
    name: String(d.Name),
    state,
    onBreak: /break/.test(type) || /break/i.test(String(d.LevelName || '')),
    level,
    sb: num(d.LevelSmallBlind),
    bb: num(d.LevelBigBlind),
    ante: num(d.LevelAnte) || null,
    levelSecs: hmsToSecs(d.LevelDuration),
    remainingSecs: started ? remainingSecs : null,
    fetchedAt: now,
    nextBlinds: str(d.NextSmallBlind10K) && str(d.NextBigBlind10K) ? `${d.NextSmallBlind10K} - ${d.NextBigBlind10K}` : null,
    nextAnte: null,
    minsToBreak: started && Number.isFinite(nextBreak) && nextBreak > now ? Math.round((nextBreak - now) / 60000) : null,
    entries: num(d.Entries),
    playersLeft: num(d.EntriesRemaining),
    placesPaid: num(d.PlacesPaid) || null,   // the room's count of places paid (2026-11-30), never an amount
    avgStack: num(d.ChipsAverage),
    prizePool: d.HidePayoutsOnClock === true ? null : num(d.TotalPrizePool),
    regEndsAt: iso(d.RegistrationEndTime),
    // The clock's own start, which the room can move off the published schedule. Before the start
    // the dashboard counts down to this rather than to the scheduled time.
    startsAt: iso(d.StartTime),
  };
}

// ── transport (cached, never throws) ─────────────────────────────────────────

function makeCache(ttl) {
  const store = new Map();
  return async (key, load) => {
    const hit = store.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.promise;
    const promise = Promise.resolve().then(load).catch(() => null);
    store.set(key, { at: Date.now(), promise });
    if (store.size > 500) store.delete(store.keys().next().value);
    return promise;
  };
}
const clockCache = makeCache(CLOCK_TTL_MS);
const rosterCache = makeCache(ROSTER_TTL_MS);

async function postJson(url, body, headers) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: 'POST', headers, body, signal: ctl.signal });
    if (!res.ok) return null;
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function fetchBravoClocks(casinoID) {
  return clockCache(`bravo:${casinoID}`, async () => {
    const arr = await postJson(`${BRAVO_BASE}GetClocksByCasinoDetailID`,
      JSON.stringify({ mgmtID: 'x', casinoID }),
      { accept: 'application/json', 'content-type': 'application/json', 'user-agent': BRAVO_UA });
    return Array.isArray(arr) ? arr : null;
  });
}

function fetchBravoRoster(lat, lng) {
  // ~100 m buckets: every event at one room shares one roster lookup.
  const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
  return rosterCache(key, async () => {
    const arr = await postJson(BRAVO_ROSTER, `apikey=${BRAVO_APIKEY}&lat=${lat}&lon=${lng}&mile=3`,
      { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': BRAVO_UA });
    return Array.isArray(arr) ? arr : null;
  });
}

function fetchPaClock(tcId) {
  return clockCache(`pa:${tcId}`, () => new Promise((resolve) => {
    if (typeof WebSocket !== 'function') return resolve(null); // Node < 22
    let ws;
    const done = (v) => { clearTimeout(timer); try { ws && ws.close(); } catch (_) {} resolve(v); };
    const timer = setTimeout(() => done(null), FETCH_TIMEOUT_MS);
    try {
      ws = new WebSocket(PA_CLOCK_WS);
    } catch (_) { return done(null); }
    const id = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`).toUpperCase();
    ws.onopen = () => ws.send(JSON.stringify({
      Msg_ObjectId: '', Msg_ClientId: id, Msg_Type: 'Query', Msg_ActionId: tcId,
      Msg_Created: new Date().toISOString(), Msg_SourceId: id, Msg_Action: 'Instance',
    }));
    ws.onmessage = (e) => {
      try {
        const o = JSON.parse(String(e.data));
        if (o.Msg_ActionId && o.Msg_ActionId !== tcId) return;
        const r = Array.isArray(o.Results) ? o.Results[0] : null;
        // { data: null } is an answer with no clock in it; null (below) is no answer at all.
        done(r && r.Data ? { data: typeof r.Data === 'string' ? JSON.parse(r.Data) : r.Data, updated: r.Updated || null } : { data: null });
      } catch (_) { done(null); }
    };
    ws.onerror = () => done(null);
    ws.onclose = () => done(null);
  }));
}

/** { clock, answered } for one tournament row. `coords` is {lat, lng} for the venue.
 *  Order: a PokerAtlas clock_ref is authoritative; then WSOP+ when the room is hosting a WSOP series
 *  that lists this event (lib/wsop-live-clocks.js); else Bravo by the room at the coordinates. A
 *  WSOP+ match is final even when its hub fails: Bravo would answer "no clock" for a WSOP event and,
 *  5 min on, that answer would end it. */
async function clockForEvent(t, coords, startMs = NaN) {
  const ref = str(t.clock_ref);
  if (ref && ref.startsWith('pa:')) {
    const got = await fetchPaClock(ref.slice(3));
    if (!got) return { clock: null, answered: false };
    return { clock: got.data ? normalizePaClock(got.data, Date.now(), got.updated) : null, answered: true };
  }
  const wsop = await wsopClockForEvent(t, startMs);
  if (wsop.matched) return { clock: wsop.clock, answered: wsop.answered };
  if (!coords || !Number.isFinite(coords.lat) || !Number.isFinite(coords.lng)) return { clock: null, answered: false };
  const roster = await fetchBravoRoster(coords.lat, coords.lng);
  if (!roster) return { clock: null, answered: false };
  const casino = pickBravoCasino(roster, t.property);
  if (!casino) return { clock: null, answered: true };
  const clocks = await fetchBravoClocks(casino.casinoID);
  if (!clocks) return { clock: null, answered: false };
  const hit = matchBravoClock(t, clocks, { startMs });
  return { clock: hit ? normalizeBravoClock(hit) : null, answered: true };
}

/** Can this host reach each provider? Counts and states only — for the admin probe route. */
async function probeProviders(casinoID, tcId, wsopSeriesId = null) {
  const t0 = Date.now();
  let bravo;
  try {
    const res = await fetch(`${BRAVO_BASE}GetClocksByCasinoDetailID`, {
      method: 'POST', body: JSON.stringify({ mgmtID: 'x', casinoID }),
      headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': BRAVO_UA },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const text = await res.text();
    let clocks = null;
    try { const a = JSON.parse(text); clocks = Array.isArray(a) ? a.length : null; } catch (_) {}
    bravo = { status: res.status, clocks, cloudflareChallenge: /challenge|cf-chl|Just a moment/i.test(text), ms: Date.now() - t0 };
  } catch (err) {
    bravo = { error: err.message, ms: Date.now() - t0 };
  }
  let pokeratlas = null;
  if (tcId) {
    const t1 = Date.now();
    const got = await fetchPaClock(tcId);
    const n = got && got.data ? normalizePaClock(got.data, Date.now(), got.updated) : null;
    pokeratlas = { ok: !!n, state: n ? n.state : null, level: n ? n.level : null, ms: Date.now() - t1,
      websocket: typeof WebSocket === 'function' };
  }
  const wsop = await probeWsop(wsopSeriesId);
  return { node: process.version, bravo, pokeratlas, wsop };
}

module.exports = {
  clockForEvent, probeProviders,
  // pure, exported for tests
  normalizeBravoClock, normalizePaClock, matchBravoClock, pickBravoCasino, eventNumberOf, bravoStartedAt,
};
