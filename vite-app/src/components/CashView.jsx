import CashAlertsButton from './CashAlerts.jsx';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { API_URL } from '../utils/api.js';
import { deriveVenueInfo } from '../utils/utils.js';
import { readLocalLocation } from '../utils/location-prefs.js';
import { useToast } from '../contexts/ToastContext.jsx';
import LocationDropdown from './LocationDropdown.jsx';
import CashHeatmap from './CashHeatmap.jsx';
import { orderRooms, roomsInRange } from '../utils/cash-rooms.js';
import './cash-board.css';

// ── Cash watcher: Live now ──
// Every signed-in account since 2026-11-24 (owner). Reads the cash-game traffic watcher through the scheduler's
// Bearer-gated proxy (/api/cash/* -> cashwatcher.futurega.me). This screen is
// "what's running right now" per venue, with each game's open duration derived
// from the watcher's history, and a persistent variant filter. An admin's location is the watcher's own; a
// player's is theirs alone, kept by the server (lib/cash-locations.js), and every read answers with its rooms.

// Grid constant: a control is 4 baseline rows tall. Every interactive box is
// sized to a whole number of rows rather than to font + literal padding, so
// heights land on the grid.
const CTRL_H = 'calc(var(--subrow) * 4)';
const HIDDEN_KEY = 'cashHiddenVariants'; // persisted set of variant labels to hide

// How long a game has been open = the length of its current unbroken run. The
// watcher polls every ~10 min, so a gap longer than ~2 polls means the game
// actually stopped and later restarted; anything shorter is just a missed poll.
const GAP_MAX_MS = 25 * 60 * 1000;
const HISTORY_HOURS = 16;
/* The board reloads every 20 s while the tab shows (owner, 2026-12-08: "The cash tab has GOT TO UPDATE FASTER"): the
   watcher asks each room about once a minute while someone looks at it (cash-game-watcher's live board) and its rows
   reach the replica within seconds, so a 5-minute reload was most of the lag. The history behind "running for" is the
   10-minute record: every 5 minutes, and at once when the rooms change. */
const LIVE_RELOAD_MS = 20 * 1000;
const HISTORY_EVERY_MS = 5 * 60 * 1000;
const gameKey = (venueSlug, gameType, stakes) => `${venueSlug}|${gameType}|${stakes}`;

/* The game as the room lists it. The watcher's normalised gameType is for grouping, filters and
   history; shown to a person it can be wrong (Bravo's "BIG O/OE 8" read as PLO5, 2026-10-01),
   so the card shows the room's own label, minus the stakes it starts with ("10-20 …"), which
   have their own column. Falls back to gameType when there is no label. */
const STAKES_PREFIX = /^\s*\$?\d+(?:[.,]\d+)?(?:\s*[-\/]\s*\$?\d+(?:[.,]\d+)?){1,2}\s+/;
function listedGame(g) {
  const raw = String((g && g.gameRaw) || '').trim();
  const name = raw.replace(STAKES_PREFIX, '').trim();
  return name || (g && g.gameType) || '';
}

/* 0-0 stakes are not a game you can sit in: rooms use them for lists and notices ("0-0
   DINNER LIST", "0-0 High Hand") and for interest lists with no stakes set yet ("0-0
   7-CARD STUD H-L", 2026-10-01). Hidden from the live board. */
const ZERO_STAKES = /^\s*\$?0+(?:\.0+)?(?:\s*[-\/]\s*\$?0+(?:\.0+)?)+(?:\s|$)/;
const isZeroStakes = g => ZERO_STAKES.test(String((g && g.gameRaw) || '')) || ZERO_STAKES.test(String((g && g.stakes) || ''));

function ago(iso) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

// One open-time PER TABLE, derived from the count time-series: the watcher
// reports a table COUNT per game, not individual tables, so the Nth table's
// start is the last time the count rose to ≥N and stayed there through to now.
// Returns gameKey -> [start times], longest-open first (index 0 = top row).
function buildRunStarts(rows) {
  const byGame = new Map();
  for (const r of (rows || [])) {
    if (!(r.tablesRunning > 0) || r.isInterest) continue;
    const t = Date.parse(r.ts);
    if (Number.isNaN(t)) continue;
    const k = gameKey(r.venueSlug, r.gameType, r.stakes);
    let arr = byGame.get(k);
    if (!arr) { arr = []; byGame.set(k, arr); }
    arr.push({ t, c: r.tablesRunning });
  }
  const starts = new Map();
  for (const [k, snaps] of byGame) {
    snaps.sort((a, b) => a.t - b.t);
    // The current unbroken run: from the latest snapshot back while each gap
    // is a missed poll rather than a genuine close-and-reopen.
    let s = snaps.length - 1;
    for (let i = snaps.length - 1; i > 0; i--) {
      if (snaps[i].t - snaps[i - 1].t <= GAP_MAX_MS) s = i - 1; else break;
    }
    const run = snaps.slice(s);
    const cnt = run[run.length - 1].c;
    // minSuffix[i] = the smallest count from snapshot i through the end, so a
    // level L was open continuously from the earliest i where that stays ≥ L.
    const minSuf = new Array(run.length);
    minSuf[run.length - 1] = run[run.length - 1].c;
    for (let i = run.length - 2; i >= 0; i--) minSuf[i] = Math.min(run[i].c, minSuf[i + 1]);
    const perTable = [];
    for (let L = 1; L <= cnt; L++) {
      let startT = run[run.length - 1].t;
      for (let i = 0; i < run.length; i++) { if (minSuf[i] >= L) { startT = run[i].t; break; } }
      perTable.push(startT);
    }
    perTable.sort((a, b) => a - b); // earliest start = longest open = top row
    starts.set(k, perTable);
  }
  return starts;
}

// "open 2h 10m", with a trailing + when the run reaches the history window edge.
function openLabel(startMs, endMs, windowStartMs) {
  if (startMs == null || endMs == null) return null;
  const mins = Math.floor((endMs - startMs) / 60000);
  const capped = startMs <= windowStartMs + GAP_MAX_MS;
  let s;
  if (mins < 10) return 'just opened';
  else if (mins < 60) s = `${mins}m`;
  else { const h = Math.floor(mins / 60), m = mins % 60; s = `${h}h${m ? ` ${m}m` : ''}`; }
  return 'open ' + s + (capped ? '+' : '');
}

// The persistent location the watcher polls around (SPEC §5). Sticky until
// changed, independent of the scheduler's own location filter. Reads/writes
// through the cash proxy → hosted watcher; the box picks it up within a cycle.
// Same auto-populating location picker as the MTT Schedule tab: the shared
// filter chip + LocationDropdown (pointOnly — no region/jurisdiction, since the
// cash location is a single poll point the watcher steers around). It seeds from
// the user's saved scheduler location so it is never empty, then the watcher's
// own /cash/location (if set) overrides that, and picking a point POSTs it back.
function CashLocationPicker({ token, onSaved, onPending, onPlace, trailing = null }) {
  const toast = useToast();
  const [filters, setFiltersState] = useState(() => {
    const saved = readLocalLocation() || {};
    return {
      userLocation: saved.userLocation || null,
      maxDistance: saved.maxDistance || '100',
      locationRegion: null,
      locationLabel: saved.locationLabel || null,
      jurisdiction: saved.jurisdiction || null,
      jurisdictionManual: !!saved.jurisdictionManual,
    };
  });
  const [open, setOpen] = useState(false);
  const btnRef = useRef(null);

  // The watcher's own cash location wins over the scheduler default when set. A player's is their own (`own`);
  // one who has never picked one starts on the location the Schedule tab keeps, saved as their pick so the board
  // has rooms to show at once, and a switch still on its way when the tab opens is waited on as a pick's is.
  useEffect(() => {
    (async () => {
      try {
        const r = await fetch(`${API_URL}/cash/location`, { headers: { Authorization: 'Bearer ' + token } });
        if (r.ok) {
          const loc = await r.json();
          if (loc && loc.lat != null) {
            const next = { ...filtersRef.current, userLocation: { lat: loc.lat, lng: loc.lon }, maxDistance: String(loc.radiusMiles || 100), locationLabel: loc.label || 'Location' };
            filtersRef.current = next;
            lastSavedKey.current = `${loc.lat}|${loc.lon}|${next.maxDistance}`;
            setFiltersState(next);
            if (loc.own && loc.pending && onPending) onPending();
          } else if (loc && !loc.lat && filtersRef.current.userLocation) {
            saveToCash(filtersRef.current);
          }
        }
      } catch { /* keep the scheduler default */ }
    })();
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps -- once per account, not per pick

  // A point selection steers the watcher; region/jurisdiction are hidden here so
  // there is always a point to save.
  /* A save that did not land says so and the picker goes back to the watcher's location (2026-11-21: a pick of
     Philadelphia made while the hosted watcher was redeploying failed, the picker kept showing Philadelphia,
     and the board stayed on Austin with nothing saying why). */
  const saveToCash = useCallback((f) => {
    if (!f.userLocation) return;
    const body = { lat: f.userLocation.lat, lon: f.userLocation.lng, radiusMiles: Math.max(5, Math.min(1000, Number(f.maxDistance) || 100)), label: f.locationLabel || 'Location' };
    const failed = async () => {
      lastSavedKey.current = ''; // the same place can be picked again
      if (toast) toast.error('The cash location was not saved. Try again in a moment.');
      try {
        const r = await fetch(`${API_URL}/cash/location`, { headers: { Authorization: 'Bearer ' + token } });
        const loc = r.ok ? await r.json() : null;
        if (loc && loc.lat != null) setFiltersState(p => ({ ...p, userLocation: { lat: loc.lat, lng: loc.lon }, maxDistance: String(loc.radiusMiles || 100), locationLabel: loc.label || 'Location' }));
      } catch { /* keep what is shown */ }
    };
    fetch(`${API_URL}/cash/location`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(async (r) => {
        if (!r.ok) {
          if (r.status === 429 && toast) { lastSavedKey.current = ''; toast.error('Too many location changes. Try again in a few minutes.'); return; }
          failed(); return;
        }
        // A player's search is held to 150 miles by the server: show the radius it kept.
        const saved = await r.json().catch(() => null);
        if (saved && saved.own && saved.radiusMiles && filtersRef.current.userLocation && String(saved.radiusMiles) !== String(f.maxDistance)) {
          const next = { ...filtersRef.current, maxDistance: String(saved.radiusMiles) };
          filtersRef.current = next;
          lastSavedKey.current = `${next.userLocation.lat}|${next.userLocation.lng}|${next.maxDistance}`;
          setFiltersState(next);
        }
        if (onSaved) onSaved();
      })
      .catch(failed);
  }, [token, onSaved, toast]);

  /* The save runs once per pick, OUTSIDE the state updater, and only for a location that changed (2026-11-21:
     a pick of Philadelphia was applied at 19:29:57 and Austin, the previous search, was posted again at 19:30:30
     with no pick). A side effect inside an updater can run again: React re-applies queued updaters when a later
     update rebases over them (tab presses are transitions), which replays an old pick's save. */
  const filtersRef = useRef(filters);
  useEffect(() => { filtersRef.current = filters; }, [filters]);
  // The board orders its rooms by distance from the location shown here, and shows only the rooms within its radius.
  const placeLat = filters.userLocation && filters.userLocation.lat, placeLng = filters.userLocation && filters.userLocation.lng;
  const placeMiles = Number(filters.maxDistance) || null;
  useEffect(() => { if (onPlace) onPlace(placeLat != null && placeLng != null ? { lat: placeLat, lng: placeLng, miles: placeMiles } : null); }, [placeLat, placeLng, placeMiles, onPlace]);
  const lastSavedKey = useRef('');
  const setFilters = useCallback((updater) => {
    const prev = filtersRef.current;
    const next = typeof updater === 'function' ? updater(prev) : updater;
    filtersRef.current = next;
    setFiltersState(next);
    const key = next && next.userLocation ? `${next.userLocation.lat}|${next.userLocation.lng}|${next.maxDistance}` : '';
    if (key && key !== lastSavedKey.current) {
      lastSavedKey.current = key;
      saveToCash(next);
    }
  }, [saveToCash]);

  const label = filters.userLocation && filters.maxDistance
    ? `${filters.locationLabel || 'Location'} · ${filters.maxDistance} mi`
    : 'Set location';

  return (
    /* Where the Schedule tab's location field is, and the same field: 2r under the header,
       26g wide (three columns, 1g..27g) and 4r tall, lit when a point is set. Shown on Live
       and History alike, above the mode strip. `trailing` (the Refresh button) takes the
       fourth column of the same row: 1g gutter, then 8g. */
    <div style={{ marginTop: 'calc(var(--subrow) * 2)', marginBottom: 'var(--subrow)', display: 'flex', alignItems: 'center', gap: 'var(--gu)' }}>
      <button ref={btnRef} type="button" className={'filter-chip cb-loc loc-tile' + (filters.userLocation ? ' active' : '')} onClick={() => setOpen(o => !o)}
        style={{ width: 'calc(var(--col) * 3 + var(--gu) * 2)', minWidth: 0, height: 'calc(var(--subrow) * 4)', boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'calc(var(--subrow) * 1)', padding: '0 var(--gu)' }}>
        <span className="loc-tile-label">Location</span>
        <span className="loc-tile-value" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'calc(var(--gu) * 1.149)', fontFamily: 'var(--font-condensed)', lineHeight: 'calc(var(--subrow) * 2)' }}>{label}</span>
        <svg className="loc-tile-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
      </button>
      {trailing}
      {open && createPortal(<div className="dropdown-backdrop" onClick={() => setOpen(false)} />, document.body)}
      {open && btnRef.current && createPortal(
        <LocationDropdown rect={btnRef.current.getBoundingClientRect()} filters={filters} setFilters={setFilters} onClose={() => setOpen(false)} toast={toast} token={token} pointOnly />,
        document.body
      )}
    </div>
  );
}

/* sidePane (desktop, UX picks 107 and the proposal's Cash pane): the shell's second pane. Given one,
   Live stays in the main pane and the heatmaps sit beside it, so the two need no switch. */
export default function CashView({ token, onModeChange, sidePane = null, active = true }) {
  const [data, setData] = useState(null);
  // The games whose per-table rows are open (UX pick 96), by room and game.
  const [openGames, setOpenGames] = useState(() => new Set());
  const toggleGame = (k) => setOpenGames((prev) => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  // Bumped each time the cash location is saved, so the heatmap re-reads which rooms are near it.
  const [locationVersion, setLocationVersion] = useState(0);
  const bumpLocation = useCallback(() => setLocationVersion(v => v + 1), []);
  // The cash location's point, for the board's order: the nearest room first.
  const [place, setPlace] = useState(null);
  const [status, setStatus] = useState('loading'); // loading | ok | error
  const [errMsg, setErrMsg] = useState('');
  const [fetchedAt, setFetchedAt] = useState(null);
  const [runStarts, setRunStarts] = useState(new Map());
  const [windowStartMs, setWindowStartMs] = useState(0);
  // Persistent variant filter — the SET OF HIDDEN variants, so a variant we've
  // never seen defaults to visible. Survives until the user toggles it.
  const [hidden, setHidden] = useState(() => {
    try { const s = localStorage.getItem(HIDDEN_KEY); return new Set(s ? JSON.parse(s) : []); } catch { return new Set(); }
  });
  const [storedMode, setMode] = useState(() => localStorage.getItem('cashMode') || 'live'); // 'live' | 'heatmap'
  const split = !!sidePane;
  const mode = split ? 'live' : storedMode;
  const setModePersist = useCallback((m) => {
    setMode(m);
    try { localStorage.setItem('cashMode', m); } catch { /* ignore */ }
    if (onModeChange) onModeChange(m); // the top bar's subtitle names the mode
  }, [onModeChange]);
  // Split, the subtitle names Live (the main pane); back on the phone layout, the stored mode again.
  useEffect(() => { if (onModeChange) onModeChange(mode); }, [mode, onModeChange]);
  // Refresh in the split reloads both: the board, and the heatmaps' room list.
  const [heatBump, setHeatBump] = useState(0);

  const toggleVariant = useCallback((variant) => {
    setHidden(prev => {
      const n = new Set(prev);
      if (n.has(variant)) n.delete(variant); else n.add(variant);
      try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...n])); } catch { /* ignore */ }
      return n;
    });
  }, []);

  const lastLoadAt = useRef(0);
  const lastGoodAt = useRef(0);
  const histAt = useRef(0);
  const histKey = useRef(null);
  const load = useCallback(async () => {
    const headers = { Authorization: 'Bearer ' + token };
    const fromMs = Date.now() - HISTORY_HOURS * 3600 * 1000;
    const fromIso = new Date(fromMs).toISOString();
    lastLoadAt.current = Date.now();
    // A reload that fails while the board on screen is under 2 minutes old keeps the board: the next one, 20 s on,
    // will likely answer, and the room lines say how old they are.
    const keepBoard = () => Date.now() - lastGoodAt.current < 2 * 60 * 1000;
    try {
      const curRes = await fetch(`${API_URL}/cash/current`, { headers });
      if (!curRes.ok) {
        if (keepBoard()) return;
        let msg = 'HTTP ' + curRes.status;
        if (curRes.status === 403) msg = 'Sign in to see live cash games.';
        else if (curRes.status === 503) msg = 'Cash watcher is offline.';
        else if (curRes.status === 502) msg = 'Cash watcher rejected the session.';
        else { try { const j = await curRes.json(); if (j && j.error) msg = j.error; } catch { /* keep */ } }
        setErrMsg(msg);
        setStatus('error');
        return;
      }
      const json = await curRes.json();
      setData(json);
      setFetchedAt(Date.now());
      setStatus('ok');
      lastGoodAt.current = Date.now();
      // The board shows as soon as it is in; the history (how long each game has been running) fills in after it.
      const roomsKey = json && Array.isArray(json.venues) ? json.venues.map(v => v.slug).join(',') : '';
      if (roomsKey === histKey.current && Date.now() - histAt.current < HISTORY_EVERY_MS) return;
      histKey.current = roomsKey;
      histAt.current = Date.now();
      fetch(`${API_URL}/cash/history?from=${encodeURIComponent(fromIso)}&limit=10000`, { headers }).catch(() => null).then(async (histRes) => {
        if (!histRes || !histRes.ok) return;
        try {
          const h = await histRes.json();
          setRunStarts(buildRunStarts(h && h.rows));
          setWindowStartMs(fromMs);
        } catch { /* leave durations as-is */ }
      });
    } catch (e) {
      if (keepBoard()) return;
      setErrMsg('Could not reach the server.');
      setStatus('error');
    }
  }, [token]);

  // Every 20 s while the tab shows and the page is in view, and at once on coming back to either after a while. A
  // hidden tab asks nothing, so its rooms leave the watcher's list of rooms someone is looking at.
  useEffect(() => {
    if (!active) return undefined;
    const stale = () => Date.now() - lastLoadAt.current > LIVE_RELOAD_MS / 2;
    if (stale()) load();
    const id = setInterval(() => { if (document.visibilityState === 'visible') load(); }, LIVE_RELOAD_MS);
    const onVisible = () => { if (document.visibilityState === 'visible' && stale()) load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
  }, [active, load]);

  // After a location save the board must change, but the new room list only exists once the box
  // has pulled the location, re-derived and pushed it back (about 30-60 s). The board used to keep
  // its old rooms until the 5-minute refresh, so the picker looked like it did nothing. Now it
  // checks every second until the watcher reports the new location applied, then reloads every 1.5 s for the
  // first 12 s as the rows arrive (owner, 2026-11-21: "Can we get the update to be any faster?").
  const [switchingTo, setSwitchingTo] = useState(null);
  // While any room has no first poll yet, look again every 1.5 s (up to ~30 s), so a new location's games fill
  // in the moment their rows land rather than at the next scheduled reload.
  const awaitTries = useRef(0);
  useEffect(() => {
    const waiting = data && Array.isArray(data.venues) && data.venues.some(v => v.ok === null);
    if (!waiting) { awaitTries.current = 0; return undefined; }
    if (awaitTries.current >= 20) return undefined;
    const id = setTimeout(() => { awaitTries.current += 1; load(); }, 1500);
    return () => clearTimeout(id);
  }, [data, load]);
  useEffect(() => {
    if (!locationVersion) return undefined;
    let live = true, tries = 0, timer = null;
    const followUps = [];
    const check = async () => {
      tries += 1;
      try {
        const r = await fetch(`${API_URL}/cash/location`, { headers: { Authorization: 'Bearer ' + token } });
        const loc = r.ok ? await r.json() : null;
        if (!live) return;
        if (loc && !loc.pending) {
          setSwitchingTo(null);
          load();
          /* The new rooms' first polls land over the next half minute (the box polls them three at a time the
             moment their list is derived and pushes rows every 3 s; owner, 2026-11-21: "We have to get this to
             update much faster to a new location"), so the board reloads as they arrive. */
          for (const ms of [1500, 3000, 4500, 6000, 7500, 9000, 10500, 12000, 15000, 20000, 25000, 30000, 45000, 60000, 90000, 120000]) followUps.push(setTimeout(() => { if (live) load(); }, ms));
          return;
        }
        if (loc) setSwitchingTo((loc.requested && loc.requested.label) || loc.label || 'the new location');
      } catch { /* try again */ }
      // Every 1 s (it was 8, then 2): the switch now applies about a second after the pick.
      if (live && tries < 180) timer = setTimeout(check, 1000);
      else if (live) setSwitchingTo(null);
    };
    timer = setTimeout(check, 500);
    return () => { live = false; clearTimeout(timer); followUps.forEach(clearTimeout); };
  }, [locationVersion, token, load]);

  const snapMs = (data && Date.parse(data.ts)) || Date.now();
  // Never a room outside the location in the picker: mid-switch the watcher still answers with the old location's rooms.
  const rawVenues = roomsInRange(data && Array.isArray(data.venues) ? data.venues : [], place);

  // The variant chips are every variant currently seen anywhere, so the filter
  // offers exactly what's on the table.
  const availableVariants = [...new Set(
    rawVenues.flatMap(v => (v.games || []).filter(g => !isZeroStakes(g)).map(g => g.gameType)).filter(Boolean)
  )].sort();

  const sortGames = (games) => [...(games || [])].sort((a, b) =>
    (b.tablesRunning || 0) - (a.tablesRunning || 0) ||
    (b.waitlistLen || 0) - (a.waitlistLen || 0) ||
    String(a.stakes).localeCompare(String(b.stakes)));

  const filterActive = hidden.size > 0;
  const venues = orderRooms(rawVenues.map(v => {
    const games = sortGames(v.games).filter(g => !hidden.has(g.gameType) && !isZeroStakes(g));
    const running = games.filter(g => (g.tablesRunning || 0) > 0);
    const interest = games.filter(g => !(g.tablesRunning > 0) && (g.isInterest || (g.waitlistLen || 0) > 0));
    const totalTables = running.reduce((s, g) => s + (g.tablesRunning || 0), 0);
    return { ...v, _running: running, _interest: interest, _totalTables: totalTables };
  })
    // With a filter on, drop venues that no longer have anything to show. With
    // no filter, keep them all (an idle-but-watched room is informative).
    .filter(v => v.ok === false || !filterActive || v._running.length || v._interest.length), place);

  return (
    <div className="cash-view" style={{ maxWidth: 'calc(var(--gu) * 60)', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', height: mode === 'heatmap' ? '100%' : undefined }}>
      {/* The cash location, in the Schedule tab's location-field spot, on both views. */}
      {/* Refresh shares the location field's row (owner, 2026-10-10), in its fourth column, on both
          views: Live reloads the board, History re-reads its room list. */}
      <CashLocationPicker token={token} onSaved={bumpLocation} onPending={bumpLocation} onPlace={setPlace} trailing={
        <button type="button" className="cb-refresh" onClick={split ? () => { load(); setHeatBump(b => b + 1); } : mode === 'heatmap' ? bumpLocation : load}
          style={{ width: 'var(--col)', flex: '0 0 auto', height: CTRL_H, boxSizing: 'border-box', border: 'var(--bw-hair) solid var(--border, #333)', background: 'transparent', color: 'var(--text-muted, #aaa)', borderRadius: 'var(--radius-sm)', padding: 0, cursor: 'pointer', fontSize: 'calc(var(--gu) * 1.060)', whiteSpace: 'nowrap' }}>
          {mode === 'live' && status === 'loading' ? 'Loading…' : 'Refresh'}
        </button>
      } />

      {/* Live / History (named Heatmaps until 2026-11-29, owner: "change heatmaps to history"): the same segmented strip as the hand entry's MTT / Cash, 1r under the
          location row on BOTH views, so it never moves when you switch. */}
      {!split && (
      <div className="live-update-tabs cash-mode-tabs" style={{ marginTop: 0, marginBottom: 'var(--space-xl)' }}>
        {[['live', 'Live'], ['heatmap', 'History']].map(([m, lbl]) => (
          <button key={m} type="button" className={mode === m ? 'active' : ''} aria-pressed={mode === m}
            onClick={() => setModePersist(m)}>{lbl}</button>
        ))}
      </div>
      )}

      {mode === 'heatmap' && (
        <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <CashHeatmap token={token} locationVersion={locationVersion} />
        </div>
      )}
      {split && createPortal(
        <div className="cash-side">
          <div className="dk-side-title"><span>History</span></div>
          <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <CashHeatmap token={token} locationVersion={locationVersion + heatBump} />
          </div>
        </div>,
        sidePane
      )}

      {mode === 'live' && (<>


      {/* The variant filter: one chip per variant on the board, spread margin to margin with 1g between
          (owner, 2026-10-17); cash-board.css. */}
      {availableVariants.length > 0 && (
        /* Whole-g chips (UX pick 100): the widest whole g that fits n across 35g with 1g between, from the
           left margin; they were (35g - gaps) / n, 6.2g for five. */
        <div className="cb-variants" style={{ '--n': Math.min(availableVariants.length, 6), '--cw': Math.floor((35 - (Math.min(availableVariants.length, 6) - 1)) / Math.min(availableVariants.length, 6)) }}>
          {availableVariants.map(vt => {
            const on = !hidden.has(vt);
            return (
              <button key={vt} type="button" className={'cb-chip ctl' + (on ? ' is-on' : '')} aria-pressed={on} onClick={() => toggleVariant(vt)}>
                <span>{vt}</span>
              </button>
            );
          })}
        </div>
      )}

      {switchingTo && (
        <div style={{ height: 'calc(var(--subrow) * 3)', lineHeight: 'calc(var(--subrow) * 3)', fontSize: 'var(--fs-sm)', color: 'var(--text-muted, #aaa)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginBottom: 'var(--space-md)' }}>
          Updating rooms for {switchingTo}…
        </div>
      )}

      {status === 'error' && (
        <div style={{ boxShadow: 'inset 0 0 0 calc(var(--subrow) * 0.125) var(--border, #333)', borderRadius: 'calc(var(--subrow) * 1.25)', padding: 'calc(var(--subrow) * 2) var(--gu)', lineHeight: 'calc(var(--subrow) * 3)', color: 'var(--text-muted, #aaa)' }}>
          {errMsg || 'Something went wrong.'}
          <div style={{ marginTop: 'var(--subrow)', display: 'flex' }}>
            <button className="ctl" onClick={load} style={{ width: 'var(--col)', height: CTRL_H, boxSizing: 'border-box', border: 'var(--bw-hair) solid var(--border,#333)', background: 'transparent', color: 'var(--text,#fff)', borderRadius: 'var(--radius-sm)', padding: 0, cursor: 'pointer', fontSize: 'calc(var(--gu) * 1.149)' }}>Try again</button>
          </div>
        </div>
      )}

      {status === 'loading' && !data && (
        <div style={{ color: 'var(--text-muted, #aaa)', padding: 'var(--space-2xl)', textAlign: 'center' }}>Loading live traffic…</div>
      )}

      {status !== 'error' && data && (
        <>
          {/* A player with no location yet has no board to date or alert on (the prompt below asks for one). */}
          {!data.needsLocation && (
          <div className="ca-line">
            <p className="cb-snap">Snapshot {ago(data.ts) || '—'}{fetchedAt ? ` · refreshed ${ago(new Date(fetchedAt).toISOString())}` : ''}</p>
            {/* Tell me when my game opens (Features 14). */}
            {token && <CashAlertsButton token={token} venues={data.venues} />}
          </div>
          )}

          {/* Rooms with no first poll yet (a new location, its rows a second or two away) are loading, not empty
              (owner, 2026-11-21: "it ... initially said nothing was running at all"). */}
          {venues.length === 0 && (
            <div style={{ color: 'var(--text-muted, #aaa)', padding: 'var(--space-2xl)', textAlign: 'center' }}>
              {switchingTo ? 'Getting the rooms near you…'
                : data.needsLocation ? 'Pick a location to see the live games near you.'
                : rawVenues.some(v => v.ok === null) ? 'Getting the live games…'
                : filterActive ? 'Nothing running in the selected variants.' : 'No rooms near this location report live games.'}
            </div>
          )}
          {venues.length > 0 && rawVenues.some(v => v.ok === null) && (
            <p className="cb-snap">{`Getting the live games for ${rawVenues.filter(v => v.ok === null).length} more room${rawVenues.filter(v => v.ok === null).length === 1 ? '' : 's'}…`}</p>
          )}

          <div className="cb-venues">
            {venues.map(v => {
              const color = deriveVenueInfo(v.name).color;
              const running = v._running, interest = v._interest;
              return (
                <section key={v.slug} className="cb-venue" style={{ '--venue': color }}>
                  {/* The room's band, as the Up Next banner. */}
                  <div className="cb-venue-name">{v.name}</div>
                  {/* No data source is named anywhere in the app (owner, 2026-10-15). Only the freshness. */}
                  <div className="cb-venue-meta">{v.ok === false ? 'poll failed' : v.ok === null ? 'no data yet' : (ago(v.lastPollTs) || '')}</div>
                  {v.ok === false ? (
                    <p className="cb-note">Couldn’t read this room’s feed.</p>
                  ) : running.length === 0 && interest.length === 0 ? (
                    <p className="cb-note">Nothing running.</p>
                  ) : (
                    <div className="cb-games">
                      {running.map((g, gi) => {
                        /* One row per game (UX pick 96, Chunking): its stakes, the game, how many tables
                           and how long the longest has been open, the waiting list. A room's nine 1-3
                           tables were nine rows. A tap opens the per-table rows, each with its own time. */
                        const key = gameKey(v.slug, g.gameType, g.stakes);
                        const starts = runStarts.get(key) || [];
                        const n = Math.max(g.tablesRunning || 0, starts.length) || 1;
                        const at = (x) => (typeof x === 'number' ? x : Date.parse(x) || Infinity);
                        const earliest = starts.length ? starts.slice().sort((a, b) => at(a) - at(b))[0] : undefined;
                        const longest = openLabel(earliest, snapMs, windowStartMs);
                        const isOpen = n > 1 && openGames.has(key);
                        // "2 tables · 15h 54m+": the word "open" once is enough (owner, 2026-11-19: the summary ran
                        // under the WL pill).
                        const sum = n > 1 ? `${n} tables${longest ? ' \u00b7 ' + longest.replace(/^open /, '') : ''}` : (longest || '');
                        return (
                          <React.Fragment key={gi}>
                            <div className={'cb-row is-top' + (n > 1 ? ' is-game' : '') + (isOpen ? ' is-open' : '')}
                              {...(n > 1 ? { role: 'button', tabIndex: 0, 'aria-expanded': isOpen, onClick: () => toggleGame(key),
                                onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleGame(key); } } } : {})}>
                              <span className="cb-stakes">{g.stakes}</span>
                              <span className="cb-game">{listedGame(g)}</span>
                              <span className="cb-open">{sum}</span>
                              <span className="cb-wl-cell">
                                {(g.waitlistLen || 0) > 0 && <span className="cb-wl">WL {g.waitlistLen}</span>}
                                <span className="cb-chev" aria-hidden="true">{n > 1 ? (isOpen ? '\u2304' : '\u203A') : ''}</span>
                              </span>
                            </div>
                            {isOpen && Array.from({ length: n }, (_, ti) => (
                              <div key={gi + '-' + ti} className="cb-row">
                                <span className="cb-stakes" />
                                <span className="cb-game">{'Table ' + (ti + 1)}</span>
                                <span className="cb-open">{openLabel(starts.slice().sort((a, b) => at(a) - at(b))[ti], snapMs, windowStartMs) || ''}</span>
                                <span className="cb-wl-cell" />
                              </div>
                            ))}
                          </React.Fragment>
                        );
                      })}
                      {interest.length > 0 && (
                        <div className="cb-interest">
                          <span className="cb-interest-label">Interest</span>
                          <span className="cb-int-list">
                            {interest.map((g, i) => (
                              <span key={'i' + i} className="cb-int">{g.stakes} {listedGame(g)}{(g.waitlistLen || 0) > 0 ? ` · WL ${g.waitlistLen}` : ''}</span>
                            ))}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}

      </>)}
    </div>
  );
}
