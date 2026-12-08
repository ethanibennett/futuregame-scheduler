import React, { useState, useMemo, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { API_URL } from '../utils/api.js';
import { HAND_CONFIG } from '../utils/utils.js';
import { findGaps, applyAnswer } from '../utils/quick-add/gaps.js';
import { gameConfig } from '../utils/quick-add/game.js';
import { nameHero, cleanHeroName } from '../utils/quick-add/seats.js';
import { sessionTranscript, joinText, dictationError, MAX_RESTARTS, MAX_LISTEN_MS } from '../utils/quick-add/dictation.js';
import { roomOffers, placeEvent, eventLabel } from '../utils/room-search.js';
import { loadRooms } from './RoomEventField.jsx';
import './quick-add-name.css';

/* Quick Add — describe a hand in words, then answer one question at a time
   until the replayer has what it needs. Contract: docs/quick-add-contract.md.
     1. describe → POST /api/quick-add/parse → a PARTIAL hand (+ notes)
     2. findGaps(hand) → ask the first gap; an option chip merges locally via
        applyAnswer, free text goes to POST /api/quick-add/answer
     3. every answer re-runs findGaps, so a fix that exposes a new gap is asked next
     4. no blocking gaps → save it and open the replayer (or the entry form, saved
        when done); the description is saved as the hand's notes
   Grid: every width is whole g on the 1..36 x-lines, every height whole r; see the
   "Quick Add" section of styles.css for the arithmetic. */

// Valid vertical lines of the 37g screen: 1g margin, then 2g steps inside each 8g column.
const X_LINES = [1, 3, 5, 7, 9, 10, 12, 14, 16, 18, 19, 21, 23, 25, 27, 28, 30, 32, 34, 36];
const BUBBLE_MAX_G = 29;   // 1..30 for the app's bubbles, 7..36 for yours
const BUBBLE_MIN_G = 4;

// Widths a bubble may take, in g: anchored at 1 its right edge must be an x-line;
// anchored at 36 its left edge must be.
const BUBBLE_WIDTHS = {
  app: X_LINES.map(x => x - 1).filter(w => w >= BUBBLE_MIN_G && w <= BUBBLE_MAX_G),
  user: X_LINES.map(x => 36 - x).filter(w => w >= BUBBLE_MIN_G && w <= BUBBLE_MAX_G).sort((a, b) => a - b),
};

function gridUnitPx() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;width:calc(var(--gu) * 100)';
  document.body.appendChild(probe);
  const g = probe.getBoundingClientRect().width / 100;
  probe.remove();
  return g || 1;
}
function subrowPx() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;height:calc(var(--subrow) * 100)';
  document.body.appendChild(probe);
  const r = probe.getBoundingClientRect().height / 100;
  probe.remove();
  return r || 1;
}

// Rendered lines of a text element: distinct line tops of its text fragments.
// Independent of text-box-trim and of the box's own height.
function lineCount(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const tops = new Set();
  for (const b of range.getClientRects()) if (b.height > 0) tops.add(Math.round(b.top));
  return Math.max(1, tops.size);
}

/* Whole-r height for a block of `lead` r to its first baseline, 2r lines, and
   `tail` r under the last: lead + 2(N − 1) + tail. Set once on the box, so the
   height is ONE rounding of a whole-r calc, not a sum of trimmed line boxes (which
   came out 4.997r and let everything below drift). */
function fitHeight(box, text, lead, tail) {
  if (!box || !text) return;
  box.style.height = `calc(var(--subrow) * ${lead + 2 * (lineCount(text) - 1) + tail})`;
}

/* A chat bubble sized to its text: width snapped UP to the nearest step that keeps
   both edges on x-lines (the text is measured on one line in a hidden twin; past 29g
   it wraps inside the 29g bubble), height 3r to the first baseline + 2r per extra
   line + 2r under the last. */
function Bubble({ side = 'app', tone, text }) {
  const box = useRef(null), body = useRef(null), twin = useRef(null);
  useLayoutEffect(() => {
    let live = true;
    const fit = () => {
      if (!live || !box.current || !twin.current) return;
      const need = twin.current.getBoundingClientRect().width / gridUnitPx() + 2; // + 1g each side
      const steps = BUBBLE_WIDTHS[side === 'user' ? 'user' : 'app'];
      box.current.style.width = `calc(var(--gu) * ${steps.find(w => w >= need) || BUBBLE_MAX_G})`;
      fitHeight(box.current, body.current, 3, 2);
    };
    fit();
    document.fonts?.ready?.then(fit);
    window.addEventListener('resize', fit);
    return () => { live = false; window.removeEventListener('resize', fit); };
  }, [text, side, tone]);
  return (
    <div ref={box} className={'qa-bubble is-' + side + (tone ? ' is-' + tone : '')}>
      <p ref={body} className="qa-bubble-text">{text}</p>
      <span ref={twin} className="qa-bubble-twin" aria-hidden="true">{text}</span>
    </div>
  );
}

// An error line: first baseline 2r down, 2r lines.
function Status({ text }) {
  const el = useRef(null);
  useLayoutEffect(() => {
    let live = true;
    const fit = () => { if (live && el.current) fitHeight(el.current, el.current, 2, 0); };
    fit();
    document.fonts?.ready?.then(fit);
    window.addEventListener('resize', fit);
    return () => { live = false; window.removeEventListener('resize', fit); };
  }, [text]);
  return <p ref={el} className="qa-status" role="alert">{text}</p>;
}

// ── Summary formatting ──────────────────────────────────────────────
function chips(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return null;
  if (v >= 1e6) return +(v / 1e6).toFixed(v % 1e6 ? 1 : 0) + 'M';
  if (v >= 1e4) return +(v / 1e3).toFixed(v % 1e3 ? 1 : 0) + 'k';
  return v.toLocaleString();
}
const spacedCards = s => (String(s || '').replace(/\s+/g, '').match(/[2-9TJQKA][hdcsx]?|x/gi) || []).join(' ');

function summarize(hand) {
  if (!hand) return [];
  const cfg = gameConfig(hand.gameType) || HAND_CONFIG[hand.gameType] || {};
  const rows = [];
  const mode = hand.gameMode === 'cash' ? 'Cash' + (hand.currency ? ' ' + hand.currency : '') : hand.gameMode === 'mtt' ? 'Tournament' : null;
  rows.push(['Game', [hand.gameType, mode].filter(Boolean).join(' · ') || null]);
  const bl = hand.blinds || {};
  let stakes = null;
  if (bl.bb) {
    stakes = cfg.betting === 'fl' ? chips(bl.bb) + '/' + chips(bl.bigBet || bl.bb * 2) : (chips(bl.sb) || '?') + '/' + chips(bl.bb);
    if (bl.ante) stakes += ' · ' + chips(bl.ante) + ' ante';
    if (bl.straddle) stakes += ' · ' + chips(bl.straddle) + ' straddle';
  }
  rows.push(['Stakes', stakes]);
  const heroIdx = hand.heroIdx != null ? hand.heroIdx : 0;
  const players = hand.players || [];
  rows.push(['Seats', players.length ? players.map((p, i) =>
    (p?.position || p?.name || 'Seat ' + (i + 1)) + (i === heroIdx ? ' (you)' : '') + ' ' + (chips(p?.startingStack) || '?')
  ).join(' · ') : null]);
  const streets = hand.streets || [];
  rows.push(['Hero', spacedCards(streets[0]?.cards?.hero) || null]);
  const board = streets.map(s => s?.cards?.board || '').join('');
  if (cfg.hasBoard !== false || board) rows.push(['Board', spacedCards(board) || null]);
  const acted = streets.filter(s => (s?.actions || []).length);
  rows.push(['Action', acted.length ? acted.map(s => (s.name || 'Street') + ' ' + s.actions.length).join(' · ') : null]);
  // Where it was played (owner, 2026-12-03): tapped, the question below asks again (PlaceQuestion).
  rows.push(['Played at', eventLabel(hand.event) || '', 'place']);
  // The hero's name, typed over in place (NameField). A hand told by someone watching has no hero to name.
  if (!hand.heroless && players[heroIdx]) rows.push(['Your name', players[heroIdx].name || '', 'name']);
  return rows;
}

/* The name the hero goes by (owner, 2026-12-03: "Need to be able to easily change the hero name in a
   typed/spoken hand"). Changed here, it is this hand's and the next typed or said hand's: it goes to the
   parse as the narrator's name, so a hand that never names the hero gives them it. Back to the account's
   own name, nothing is kept. */
const HERO_NAME_KEY = 'quickAddHeroName';
function keptHeroName() {
  try { return (localStorage.getItem(HERO_NAME_KEY) || '').trim(); } catch { return ''; }
}
function keepHeroName(name, own) {
  try {
    if (!name || name === own) localStorage.removeItem(HERO_NAME_KEY);
    else localStorage.setItem(HERO_NAME_KEY, name);
  } catch { /* storage unavailable: the name is this hand's only */ }
}

/* An input that reads as the summary's value: the name, a hairline under it. Focus selects it so typing
   replaces it; Enter or leaving the field keeps it, Escape puts it back. 20 characters, the entry's own
   name field's limit. A name another seat has is refused (a hand's export tells players by name). */
function NameField({ name, others, onCommit, onClash }) {
  const [value, setValue] = useState(name);
  const editing = useRef(false);
  const cancel = useRef(false);
  const justFocused = useRef(false);
  useEffect(() => { if (!editing.current) setValue(name); }, [name]);
  const commit = () => {
    editing.current = false; justFocused.current = false;
    if (cancel.current) { cancel.current = false; setValue(name); return; }
    const next = value.replace(/\s+/g, ' ').trim();
    if (!next || next === name) { setValue(name); return; }
    const taken = others.find(o => String(o || '').trim().toLowerCase() === next.toLowerCase());
    if (taken) { setValue(name); onClash(String(taken).trim()); return; }
    setValue(next); onCommit(next);
  };
  return (
    <input id="qa-hero-name" type="text" className="qa-summary-name" value={value} maxLength={20}
      placeholder="Your name" autoComplete="off" autoCapitalize="words" spellCheck={false} enterKeyHint="done"
      /* Selected as it takes focus, after the click: the mouseup that follows would put the caret back, so
         the first one is held (as the entry's name fields do). */
      onFocus={e => {
        editing.current = true; justFocused.current = true;
        const el = e.target; const was = el.value;
        setTimeout(() => { try { if (document.activeElement === el && el.value === was) el.setSelectionRange(0, el.value.length); } catch { /* ignore */ } }, 0);
      }}
      onMouseUp={e => { if (justFocused.current) { justFocused.current = false; e.preventDefault(); } }}
      onChange={e => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
        else if (e.key === 'Escape') { cancel.current = true; e.currentTarget.blur(); }
      }} />
  );
}

/* "Where was this hand played?" (owner, 2026-12-03: "Add 'where was this hand played' if it isn't in the write up,
   and use the same auto populate"): asked when the description named no room, after the questions the replay needs,
   and again from the summary's Played at row. The offers are the replayer setup's Room or event row's
   (utils/room-search.js): with nothing typed, the player's events of today and before, newest first; typing, their
   events that match, then every PokerAtlas room. A pick is the hand's `event`, which the felt prints as the room's
   logo. Typed and sent, the first offer for the words (the first chip), else the words as the room. Skipped, `event: null`, so it is not asked again. */
const PLACE_Q = 'Where was this hand played?';
function PlaceQuestion({ hand, schedule, busy, onPick, onSkip, onKeep }) {
  const [query, setQuery] = useState('');
  const [rooms, setRooms] = useState([]);
  useEffect(() => { let live = true; loadRooms().then(r => { if (live) setRooms(r); }); return () => { live = false; }; }, []);
  // A cash hand is a room's, not one of the player's tournaments.
  const events = hand && hand.gameMode === 'cash' ? [] : (schedule || []);
  const offers = useMemo(() => roomOffers({ query, events, rooms, limit: 6 }), [query, events, rooms]);
  const set = hand && hand.event;
  const items = offers.map(o => ({ label: o.label.length > 44 ? o.label.slice(0, 43).trimEnd() + '…' : o.label, value: o.value, full: o.label }));
  if (set) items.push({ label: 'Keep ' + (eventLabel(set).length > 30 ? eventLabel(set).slice(0, 29).trimEnd() + '…' : eventLabel(set)), keep: true }, { label: 'No room', none: true });
  else items.push({ label: 'Skip', skip: true });
  const typed = query.replace(/\s+/g, ' ').trim();
  return (
    <div className="qa-question" key="place">
      <Bubble side="app" tone="ask" text={'Optional: ' + PLACE_Q} />
      <ChipGrid label={PLACE_Q} items={items} busy={busy} primaryFirst={false}
        onPick={o => (o.keep ? onKeep() : o.skip ? onSkip(false) : o.none ? onSkip(true) : onPick(o.value, o.full))} />
      <form className="qa-reply" onSubmit={e => { e.preventDefault(); const v = placeEvent(typed, { events, rooms }); if (v) onPick(v, eventLabel(v) || typed); }}>
        <input type="text" value={query} disabled={busy} aria-label={PLACE_Q}
          placeholder="Search rooms and your events" autoComplete="off" autoCorrect="off" spellCheck={false}
          onChange={e => setQuery(e.target.value)} />
        <button type="submit" className="qa-chip" disabled={!typed || busy}><span>Use</span></button>
      </form>
    </div>
  );
}

// Structural defaults only — arrays and objects the replayer walks. Values are never guessed.
function toReplayable(hand) {
  const h = { ...hand };
  h.players = Array.isArray(h.players) ? h.players : [];
  h.streets = (Array.isArray(h.streets) ? h.streets : []).map(s => ({
    ...s,
    cards: { hero: '', board: '', ...(s?.cards || {}), opponents: Array.isArray(s?.cards?.opponents) ? s.cards.opponents : [] },
    actions: Array.isArray(s?.actions) ? s.actions : [],
    draws: Array.isArray(s?.draws) ? s.draws : [],
  }));
  h.blinds = h.blinds || {};
  /* TODO(replayer follow-up, owner 2026-10-14): a hero-less hand (hand.heroless, the narrator
     watched) is opened with heroIdx 0 until the replayer can show one with every known card
     face up; the flag travels with the hand. See lib/quick-add/decisions.js, OBSERVER_HANDS. */
  if (h.heroIdx == null) h.heroIdx = 0;
  delete h.quickAddDismissed; // the gaps engine's "don't ask again" list
  // What the parse left pending or asked (docs/quick-add-contract.md, hand.quickAdd) is the
  // quick-add flow's, not the replayer's: its questions and their options must not be saved.
  delete h.quickAdd;
  return h;
}

/* The gaps engine marks some gaps `auto`: a mechanical fix whose first option follows from
   the hand itself (an implied fold, a relabelled action). Those are applied without asking —
   each at most once, so a fix that does not settle its gap cannot loop — and announced in the
   chat so nothing changes silently. `provisional` gaps are previews (asked after the real
   question settles the game or seating), never questions. */
function settleAuto(hand) {
  let h = hand; const notes = []; const done = new Set();
  for (let i = 0; i < 25; i++) {
    const g = findGaps(h).find(x => x.auto && !x.provisional && !done.has(x.id) && x.options && x.options.length);
    if (!g) break;
    done.add(g.id);
    h = applyAnswer(h, g, g.options[0].value);
    notes.push({ side: 'app', tone: 'note', text: 'Filled in: ' + g.options[0].label });
  }
  return { hand: h, notes };
}
const isDismiss = o => o && o.value && typeof o.value === 'object' && o.value.op === 'dismiss';

// Plain-English failures. `kind` is 'parse' or 'answer'.
function describeFailure(status, kind) {
  if (status === -1) return 'No answer after a minute. Your description is kept: try again.';
  if (status === 0) return "Couldn't reach the server. Check your connection and try again.";
  if (status === 401) return 'Your session has expired. Sign in again to use quick add.';
  if (status === 403) return 'Quick add is for admins only for now.';
  if (status === 429) return 'Too many hands in a short time. Wait a minute, then try again.';
  if (status === 503) return 'The hand reader is unavailable right now. Try again in a few minutes.';
  if (status === 400 || status === 422) return kind === 'parse'
    ? "Couldn't make a hand out of that. Try adding the game, stakes and the action street by street."
    : "Couldn't use that answer. Try saying it another way, or pick one of the options.";
  return `Something went wrong (error ${status}). Try again.`;
}

/* ⚠️ A deadline, because without one a request the phone never sends waits forever. Seen
   2026-10-01 in the iOS app: "Reading the hand…" for over a minute while the server received
   nothing, then the request went out together with the app's resume traffic and parsed in 7 s.
   A parse takes ~7 s and the server gives the model 90 s, so 60 s means the request is stuck,
   not slow. */
const REQUEST_TIMEOUT_MS = 60000;

async function postJson(path, token, body) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS) : null;
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body),
      signal: ctrl ? ctrl.signal : undefined,
    });
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, status: e && e.name === 'AbortError' ? -1 : 0 };
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty, not JSON, or cut off by the deadline */ }
  clearTimeout(timer);
  return { ok: res.ok, status: res.status, data };
}

/* One-tap answers on the column tracks: four 8g, two 17g or one 35g per row. Starts
   as dense as the count allows and steps wider while any label would be cut off, so
   the choice comes from the rendered text, not a character count. */
const CHIP_LAYOUTS = ['is-4', 'is-2', 'is-1'];
function ChipGrid({ label, items, busy, primaryFirst, onPick }) {
  const grid = useRef(null);
  const [layout, setLayout] = useState(items.length >= 3 ? 'is-4' : 'is-2');
  useLayoutEffect(() => {
    const cut = [...(grid.current?.querySelectorAll('.qa-chip > span') || [])].some(s => s.scrollWidth > s.clientWidth + 0.5);
    const i = CHIP_LAYOUTS.indexOf(layout);
    if (cut && i < CHIP_LAYOUTS.length - 1) setLayout(CHIP_LAYOUTS[i + 1]);
  }, [layout, items]);
  return (
    <div ref={grid} className={'qa-chips ' + layout} role="group" aria-label={label}>
      {items.map((o, i) => (
        <button key={i} type="button" disabled={busy}
          className={'qa-chip' + (i === 0 && primaryFirst && !o.skip ? ' is-best' : '') + (o.skip ? ' is-skip' : '')}
          onClick={() => onPick(o)}>
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/* The unfinished hand survives leaving the screen (Back, another tab, an app restart): the
   description and every answer so far. Cleared once the hand is opened (and saved) or the
   user starts over. Per-device convenience only, so every access is guarded. */
const DRAFT_KEY = 'quickadd_draft';
function loadDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    return d && typeof d === 'object' ? d : null;
  } catch { return null; }
}
function clearDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch { /* storage unavailable */ } }

/* Say (owner, 2026-10-16): the browser's own recogniser (Web Speech: Safari, Chrome, the iOS and
   Mac apps' WebKit), dictating into the description; where there is none, the field takes focus so
   the keyboard's mic is one tap away. The transcript is the same text a typed hand is, read the same
   way (the parser already reads recogniser output: lib/quick-add/speech.js). */
const Recognition = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition || null) : null;

/* 2026-11-19 (owner: "make the shorthand and voice add more robust"): a pause no longer ends
   listening (the recogniser ends a session on its own after a few seconds of silence; it restarts
   until Stop), words still being recognised when a session ends are kept, a result the recogniser
   sends twice is written once (utils/quick-add/dictation.js), every failure says what happened, and
   `onSpoke` marks the description as dictated, so it is parsed as speech. */
function useDictation(getText, setText, onSpoke) {
  const recRef = useRef(null);
  // `text`: the description as committed so far; each session's words go after it.
  const live = useRef({ wanted: false, restarts: 0, since: 0, text: '' });
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [failed, setFailed] = useState(null);   // null | { kind, message }
  const stop = useCallback(() => {
    live.current.wanted = false;
    try { if (recRef.current) recRef.current.stop(); } catch { /* already stopped */ }
  }, []);
  const session = useCallback(() => {
    const rec = new Recognition();
    rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true;
    const base = live.current.text;
    let said = { final: '', interim: '' };
    rec.onresult = (e) => {
      const list = [];
      for (let i = 0; i < e.results.length; i++) list.push({ transcript: e.results[i][0].transcript, isFinal: e.results[i].isFinal });
      said = sessionTranscript(list);
      if (said.final) { setText(joinText(base, said.final)); onSpoke(); }
      setInterim(said.interim);
    };
    rec.onerror = (e) => {
      const err = dictationError(e && e.error);
      if (err.stop) { live.current.wanted = false; setFailed({ kind: err.kind, message: err.message }); }
    };
    rec.onend = () => {
      // Words still being recognised when the session ended are what was said: keep them.
      const done = joinText(joinText(base, said.final), said.interim);
      if (said.interim) { setText(done); onSpoke(); }
      live.current.text = done;
      setInterim('');
      recRef.current = null;
      const l = live.current;
      if (l.wanted && l.restarts < MAX_RESTARTS && Date.now() - l.since < MAX_LISTEN_MS) {
        l.restarts++;
        try { session(); return; } catch { /* fall through: stopped */ }
      }
      l.wanted = false;
      setListening(false);
    };
    recRef.current = rec;
    rec.start();
  }, [setText, onSpoke]);
  const start = useCallback(() => {
    if (!Recognition) return false;
    try {
      live.current = { wanted: true, restarts: 0, since: Date.now(), text: getText() };
      setFailed(null);
      session();
      setListening(true);
      return true;
    } catch {
      live.current.wanted = false;
      setFailed({ kind: 'error', message: dictationError('').message });
      return false;
    }
  }, [session, getText]);
  useEffect(() => () => { live.current.wanted = false; try { if (recRef.current) recRef.current.abort(); } catch { /* gone */ } }, []);
  return { supported: !!Recognition, listening, interim, failed, start, stop };
}

/* A hand said on the Watch (lib/watch.js), opened from Hands › From your Watch: read already, it opens on its
   questions; not read yet, on its words, ready for Read hand. Its words were dictated, so they are parsed as speech. */
function seedDraft(seed) {
  const text = String(seed.text || '');
  if (!seed.hand) return { phase: 'describe', text, dictated: true };
  const settled = settleAuto(seed.hand);
  const notes = (Array.isArray(seed.notes) ? seed.notes : []).filter(Boolean).map(n => ({ side: 'app', tone: 'note', text: n }));
  return { phase: 'chat', text, hand: settled.hand, log: [{ side: 'user', text }, ...notes, ...settled.notes], dictated: true };
}

export default function QuickAddView({ token, heroName, onBack, onOpen, voice = false, seed = null, schedule = null }) {
  const draft = useMemo(() => (seed ? seedDraft(seed) : loadDraft()), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [phase, setPhase] = useState(() => (draft && draft.phase === 'chat' && draft.hand ? 'chat' : 'describe'));
  const [text, setText] = useState(() => (draft && typeof draft.text === 'string' ? draft.text : ''));
  // Any of the description said through Speak: it is parsed as speech (lib/quick-add/prompt.js).
  const [dictated, setDictated] = useState(() => !!(draft && draft.dictated));
  const textNow = useRef(text);
  textNow.current = text;
  const getText = useCallback(() => textNow.current, []);
  const onSpoke = useCallback(() => setDictated(true), []);
  const [hand, setHand] = useState(() => (draft && draft.phase === 'chat' ? draft.hand || null : null));
  const [log, setLog] = useState(() => (draft && draft.phase === 'chat' && Array.isArray(draft.log) ? draft.log : []));   // { side, tone?, text }
  const [busy, setBusy] = useState(null);               // null | 'parse' | 'answer'
  const [error, setError] = useState(null);
  const [reply, setReply] = useState('');
  const [skipped, setSkipped] = useState(() => new Set());
  /* The hero's name, set where the hand is typed (owner, 2026-12-08: "in the type a hand section we need to add a
     field for hero's name"): the name kept from the last hand, else the account's. It goes to the parse as the
     narrator's name and is the read hand's hero's name; the summary's Your name row changes it afterwards. */
  const [heroField, setHeroField] = useState(() => keptHeroName() || heroName || '');
  const activeRef = useRef(null);
  const textRef = useRef(null);
  const dict = useDictation(getText, setText, onSpoke);
  // Opened by Say: listen at once (on the describe step), or hand the keyboard's mic the field.
  useEffect(() => {
    if (!voice || phase !== 'describe') return;
    if (!dict.start() && textRef.current) textRef.current.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const gaps = useMemo(() => (hand ? findGaps(hand).filter(g => !g.provisional) : []), [hand]);
  const open = useMemo(() => gaps.filter(g => !skipped.has(g.id)), [gaps, skipped]);
  const blocking = gaps.filter(g => g.blocking);
  const ready = phase === 'chat' && hand && blocking.length === 0;
  const current = open[0] || null;
  const summary = useMemo(() => summarize(hand), [hand]);
  /* Where it was played: a place the description named is found among the player's events and the rooms
     (placeEvent) as soon as the hand is read; with none named it is asked once the replay has what it needs, and
     from the summary's Played at row whenever (placeOpen). */
  const [placeOpen, setPlaceOpen] = useState(false);
  const saidPlace = hand && hand.event === undefined && hand.quickAdd && typeof hand.quickAdd.place === 'string' ? hand.quickAdd.place : null;
  useEffect(() => {
    if (!saidPlace) return undefined;
    let live = true;
    loadRooms().then(rooms => {
      if (!live) return;
      setHand(h => (h && h.event === undefined && h.quickAdd && h.quickAdd.place === saidPlace
        ? { ...h, event: placeEvent(saidPlace, { events: h.gameMode === 'cash' ? [] : (schedule || []), rooms }) } : h));
    });
    return () => { live = false; };
  }, [saidPlace]); // eslint-disable-line react-hooks/exhaustive-deps
  const askPlace = phase === 'chat' && !!hand && (placeOpen || (ready && hand.event === undefined && !saidPlace));
  const setPlace = (event, label) => {
    say({ side: 'app', text: PLACE_Q }, { side: 'user', tone: event ? undefined : 'skip', text: label });
    setHand(h => (h ? { ...h, event } : h));
    setPlaceOpen(false); setError(null);
  };

  const say = useCallback((...entries) => setLog(l => [...l, ...entries]), []);

  useEffect(() => {
    if (seed) return; // a Watch hand waits on the server, not in this device's draft
    try {
      if (!text.trim() && !hand) localStorage.removeItem(DRAFT_KEY);
      else localStorage.setItem(DRAFT_KEY, JSON.stringify({ phase, text, hand, log, dictated }));
    } catch { /* storage unavailable or full: the draft is a convenience */ }
  }, [phase, text, hand, log, dictated, seed]);

  // A Watch hand is done once it is saved, or thrown away: it leaves Hands › From your Watch.
  const doneWithSeed = useCallback(() => {
    if (!seed || !token) return;
    fetch(`${API_URL}/quick-add/inbox/${seed.id}/done`, { method: 'POST', headers: { Authorization: 'Bearer ' + token } }).catch(() => {});
  }, [seed, token]);

  // The description goes with the hand (saved as its notes); the draft is done with.
  const openHand = target => {
    const description = text.trim() || (log.find(m => m.side === 'user') || {}).text || '';
    if (seed) doneWithSeed(); else clearDraft();
    onOpen(toReplayable(hand), target, description);
  };

  // handIndex: a post that tells several hands, and the player asked for another one (decision F).
  const parse = async (handIndex) => {
    const again = Number.isInteger(handIndex) ? handIndex : null;
    const description = again ? ((log.find(m => m.side === 'user') || {}).text || text).trim() : text.trim();
    if (!description || busy) return;
    setBusy('parse'); setError(null);
    const typed = cleanHeroName(heroField);
    if (!again) keepHeroName(typed, heroName);
    const name = typed || keptHeroName() || heroName;
    const hints ={ ...(name ? { heroName: name } : {}), ...(again ? { handIndex: again } : {}) };
    const { ok, status, data } = await postJson('/quick-add/parse', token, {
      text: description, source: dictated ? 'speech' : 'text', hints: Object.keys(hints).length ? hints : undefined,
    });
    setBusy(null);
    if (!ok || !data?.hand) { setError(describeFailure(ok ? 500 : status, 'parse')); return; }
    const notes = Array.isArray(data.notes) ? data.notes.filter(Boolean) : [];
    const settled = settleAuto(data.hand);
    setHand(nameHero(settled.hand, name));
    setLog([{ side: 'user', text: description }, ...notes.map(n => ({ side: 'app', tone: 'note', text: n })), ...settled.notes]);
    setSkipped(new Set());
    setPhase('chat');
  };

  // After any answer: if the same gap still leads, say so instead of silently re-asking.
  const afterAnswer = (gap, nextHand) => {
    const next = findGaps(nextHand).filter(g => !g.provisional && !skipped.has(g.id))[0];
    if (next && next.id === gap.id) say({ side: 'app', tone: 'note', text: "That didn't settle it. Try another way." });
  };

  const choose = (gap, option) => {
    if (busy) return;
    if (option.value && option.value.op === 'reparse') { parse(option.value.handIndex); return; }
    const settled = settleAuto(applyAnswer(hand, gap, option.value));
    say({ side: 'app', text: gap.question }, { side: 'user', tone: isDismiss(option) ? 'skip' : undefined, text: option.label }, ...settled.notes);
    setHand(settled.hand); setError(null); setReply('');
    if (!isDismiss(option)) afterAnswer(gap, settled.hand);
  };

  const skip = gap => {
    say({ side: 'app', text: gap.question }, { side: 'user', tone: 'skip', text: 'Skip' });
    setSkipped(s => new Set(s).add(gap.id));
    setReply(''); setError(null);
  };

  const sendReply = async gap => {
    const answer = reply.trim();
    if (!answer || busy) return;
    setBusy('answer'); setError(null);
    const { ok, status, data } = await postJson('/quick-add/answer', token, { hand, gap, answer });
    setBusy(null);
    if (!ok || !data?.hand) { setError(describeFailure(ok ? 500 : status, 'answer')); return; }
    const settled = settleAuto(data.hand);
    say({ side: 'app', text: gap.question }, { side: 'user', text: answer }, ...settled.notes);
    setHand(settled.hand); setReply('');
    afterAnswer(gap, settled.hand);
  };

  const renameHero = name => {
    setHand(h => {
      const hi = h && h.heroIdx != null ? h.heroIdx : 0;
      if (!h || !h.players?.[hi]) return h;
      const players = h.players.slice();
      players[hi] = { ...players[hi], name };
      return { ...h, players };
    });
    setError(null);
    setHeroField(name);
    keepHeroName(name, heroName);
  };
  const heroSeat = hand ? (hand.heroIdx != null ? hand.heroIdx : 0) : 0;
  const otherNames = hand && Array.isArray(hand.players) ? hand.players.filter((_, i) => i !== heroSeat).map(p => p?.name) : [];

  const startOver = () => {
    setPhase('describe'); setHand(null); setLog([]); setError(null); setReply(''); setBusy(null);
    setSkipped(new Set()); setPlaceOpen(false);
  };

  /* Keep the live question in view. The target is a whole r (content starts on a whole
     r, so the scrolled content stays on the overlay's r-lines) — and because the
     browser lands scrollTop on whole pixels, the whole r chosen, from the first that
     is far enough to the next three, is the one nearest a whole pixel. */
  useEffect(() => {
    const el = activeRef.current;
    if (!el || phase !== 'chat') return;
    const scroller = el.closest('.content-area');
    if (!scroller) return;
    const r = subrowPx();
    const box = scroller.getBoundingClientRect();
    const target = el.getBoundingClientRect();
    const visibleBottom = box.bottom - r;
    let delta = target.bottom - visibleBottom;
    delta = Math.min(delta, target.top - box.top - r); // a tall block shows its top first
    if (delta <= 0) return;
    const first = Math.ceil((scroller.scrollTop + delta) / r);
    let k = first;
    for (let c = first + 1; c <= first + 3; c++) {
      const off = n => Math.abs(n * r - Math.round(n * r));
      if (off(c) < off(k) - 0.01) k = c;
    }
    const top = k * r;
    scroller.scrollTo({ top, behavior: 'smooth' });
  }, [log.length, phase, current?.id, ready, busy, error, askPlace]);

  const question = gap => {
    if (!gap) return null;
    const options = (gap.options || []).slice();
    const all = options.map(o => ({ ...o }));
    if (!gap.blocking && !options.some(isDismiss)) all.push({ label: 'Skip', value: undefined, skip: true });
    // One filled action per region: once the Open button exists, it is the one.
    /* A fallback ("I don't remember", "mucked", "I don't know") is never the brand-filled best guess:
       it was, and one tap on a card question filled the board with face-down cards (seen
       2026-10-01). When every tap answer is a fallback, typing the cards is the primary
       action instead. */
    const real = options.filter(o => !o.fallback && !isDismiss(o));
    const firstIsReal = real.length > 0 && options[0] === real[0];
    const sendIsPrimary = !ready && !real.length && !!gap.allowFree;
    const cardsField = /cards|board/.test(String(gap.field || ''));
    return (
      <div className="qa-question" key={gap.id}>
        <Bubble side="app" tone="ask" text={(gap.blocking ? '' : 'Optional: ') + gap.question} />
        {all.length > 0 && (
          <ChipGrid label={gap.question} items={all} busy={!!busy} primaryFirst={!ready && firstIsReal}
            onPick={o => (o.skip ? skip(gap) : choose(gap, o))} />
        )}
        {gap.allowFree && (
          <form className="qa-reply" onSubmit={e => { e.preventDefault(); sendReply(gap); }}>
            <input type="text" value={reply} disabled={busy === 'answer'}
              aria-label={'Answer: ' + gap.question}
              placeholder={cardsField ? (/board/.test(String(gap.field)) ? 'Type the cards, e.g. 9d 8d 2c' : 'Type the cards, e.g. Qd Jd') : (real.length ? 'Or type your answer' : 'Type your answer')}
              onChange={e => setReply(e.target.value)} />
            <button type="submit" className={'qa-chip' + (sendIsPrimary ? ' is-best' : '')}
              disabled={!reply.trim() || !!busy}>
              <span>{busy === 'answer' ? 'Sending' : 'Send'}</span>
            </button>
          </form>
        )}
      </div>
    );
  };

  return (
    <div className="qa-view">
      <div className="qa-head">
        <button type="button" className="qa-chip qa-head-back" onClick={onBack}><span>Back</span></button>
        <div className="qa-head-title"><span>Quick Add</span></div>
        {phase === 'chat' && (
          <button type="button" className="qa-chip qa-head-reset" onClick={startOver}><span>Start over</span></button>
        )}
      </div>

      {phase === 'describe' ? (
        <div className="qa-describe">
          <Bubble side="app" text="Describe the hand: game, stakes, positions, stacks, your cards and the action street by street. Leave out what you don't remember and I'll ask." />
          <div className="qa-field qa-name-field">
            <label htmlFor="qa-describe-name">Your name</label>
            <input id="qa-describe-name" type="text" className="qa-name-input" value={heroField} maxLength={20}
              placeholder="Your name" autoComplete="off" autoCapitalize="words" spellCheck={false} enterKeyHint="next"
              disabled={busy === 'parse'}
              onChange={e => setHeroField(e.target.value)}
              onBlur={() => {
                const next = cleanHeroName(heroField) || heroName || '';
                setHeroField(next); keepHeroName(next, heroName);
              }}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (textRef.current) textRef.current.focus(); } }} />
          </div>
          <div className="qa-field">
            <label htmlFor="qa-describe-text">Describe the hand</label>
            <textarea id="qa-describe-text" ref={textRef} value={dict.interim ? (text ? text + ' ' : '') + dict.interim : text} disabled={busy === 'parse'}
              readOnly={dict.listening}
              placeholder={'e.g. 200/400 400 ante, I open AKs on the button to 1000, BB calls. Flop Q72 rainbow, check, I bet 1200, call. Turn 5s…'}
              onChange={e => { setText(e.target.value); if (!e.target.value.trim()) setDictated(false); }} />
            <p className="qa-hint">{dict.failed
              ? dict.failed.message
              : dict.listening ? 'Listening. Say the hand street by street; pauses are fine. Tap Stop when done.'
                : dict.supported ? 'Type it, or tap Speak and say it.' : 'Type it, or tap the mic on your keyboard and say it.'}</p>
          </div>
          {dict.supported && (
            <button type="button" className={'qa-chip qa-wide qa-speak' + (dict.listening ? ' is-live' : '')} disabled={!!busy}
              onClick={() => (dict.listening ? dict.stop() : dict.start())}>
              <svg className="qa-mic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="22"/></svg>
              <span>{dict.listening ? 'Stop' : text.trim() ? 'Speak more' : 'Speak'}</span>
            </button>
          )}
          <button type="button" className="qa-chip is-best qa-wide" disabled={!text.trim() || !!busy || dict.listening} onClick={parse}>
            <span>{busy === 'parse' ? 'Reading the hand…' : 'Read hand'}</span>
          </button>
          {seed && (
            <button type="button" className="qa-chip qa-wide" disabled={!!busy} onClick={() => { doneWithSeed(); onBack(); }}>
              <span>Discard this Watch hand</span>
            </button>
          )}
          {error && <Status text={error} />}
        </div>
      ) : (
        <div className="qa-chat">
          <div className="qa-log" aria-live="polite">
            {log.map((m, i) => <Bubble key={i} side={m.side} tone={m.tone} text={m.text} />)}
          </div>

          <div className="qa-summary" aria-label="What's known so far"
            style={{ height: `calc(var(--subrow) * ${3 + 2 * summary.length})` }}>
            {summary.map(([label, value, kind]) => (kind === 'name' ? (
              <div className="qa-summary-row" key={label}>
                <label className="qa-summary-label" htmlFor="qa-hero-name">{label}</label>
                <NameField name={value} others={otherNames} onCommit={renameHero}
                  onClash={n => setError(`Another player in this hand is called ${n}. Pick another name.`)} />
              </div>
            ) : kind === 'place' ? (
              <div className="qa-summary-row" key={label}>
                <span className="qa-summary-label" id="qa-place-label">{label}</span>
                {/* A value that opens the question, not a 5r control like Your name's: under it, Your name's
                    field reaches 1r up into this row (quick-add-name.css). */}
                <div role="button" tabIndex={busy ? -1 : 0} className="qa-summary-place"
                  aria-labelledby="qa-place-label" aria-expanded={askPlace} aria-disabled={busy ? true : undefined}
                  onClick={() => { if (!busy) setPlaceOpen(o => !o); }}
                  onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && !busy) { e.preventDefault(); setPlaceOpen(o => !o); } }}>
                  <span className={'qa-summary-value' + (value ? '' : ' is-unknown')}>{value || 'Add where'}</span>
                </div>
              </div>
            ) : (
              <div className="qa-summary-row" key={label}>
                <span className="qa-summary-label">{label}</span>
                <span className={'qa-summary-value' + (value ? '' : ' is-unknown')}>{value || '—'}</span>
              </div>
            )))}
          </div>

          <div className="qa-active" ref={activeRef}>
            {ready && (
              <div className="qa-ready">
                <p className="qa-ready-text">{open.length || askPlace
                  ? "That's enough to replay it. The rest is optional."
                  : "That's everything. Ready to replay."}</p>
                <div className="qa-ready-actions">
                  <button type="button" className="qa-chip is-best" onClick={() => openHand('replay')}>
                    <span>Save &amp; replay</span>
                  </button>
                  <button type="button" className="qa-chip" onClick={() => openHand('entry')}>
                    <span>Review &amp; save</span>
                  </button>
                </div>
              </div>
            )}
            {busy === 'answer' && <Bubble side="app" tone="note" text="Reading your answer…" />}
            {askPlace
              ? <PlaceQuestion key={placeOpen ? 'again' : 'first'} hand={hand} schedule={schedule} busy={!!busy}
                  onPick={(event, label) => setPlace(event, label)}
                  onSkip={none => setPlace(null, none ? 'No room' : 'Skip')}
                  onKeep={() => setPlaceOpen(false)} />
              : question(current)}
            {error && <Status text={error} />}
          </div>
        </div>
      )}
    </div>
  );
}
