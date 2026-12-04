import React, { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { StripLabel, SwissLines } from './SwissParts.jsx';
import Icon from './Icon.jsx';
import Avatar from './Avatar.jsx';
import LateRegBar from './LateRegBar.jsx';
import FlightCompareSheet from './FlightCompareSheet.jsx';
import { flightsOf } from '../utils/flights.js';
import useTick from '../hooks/useTick.js';
import { wsopStructureUrlFor } from '../utils/wsop-structure-pages.js';
import {
  getVenueInfo, getVenueClass, getVenueBrandColor, getStripAbbr, formatGuarantee, shortEventNumber, isBraceletEvent, isRingEvent,
  normaliseDate, parseDateTime, parseDateTimeInTz, parseLateRegEnd, parseTournamentTime, lateRegCtx, lateRegLevel, fmtCloseInRoom, lateRegShare,
  getMaxEntries, isFreezeout, getVenueTzAbbr, getNow, isTbd,
  formatConditionBadge,
  getIfIBustEvents, getIfIBagEvents, describeGame,
  currencySymbol, VENUE_BRAND_VAR, splitEventStage, formatChips, getVenueCoords, getToday, formatBuyin, getVenueTimezone,
  isDaily,
} from '../utils/utils.js';
import { googleCalendarUrl } from '../utils/google-calendar.js';
import { registerClock, useClockStore, liveView, clockRegEnd, clockFieldLabel, lateRegOver, fmtClock, isCompleted, clockAskable } from '../utils/live-clocks.js';
import { API_URL } from '../utils/api.js';
import { useDisplayName } from '../contexts/DisplayNameContext.jsx';
import { useToast } from '../contexts/ToastContext.jsx';
import { hasVenueMap, venueRoomName } from '../utils/venue-place.js';
import { openVenueMap } from '../utils/venue-map/open.js';
import { initialName } from '../utils/names.js';
import TravelDetails from './TravelDetails.jsx';
import { timesOf, routeOf } from '../utils/travel-details.js';
import { poolPerEntry } from '../utils/prize-pool.js';

// ── Format event name: the stage of a multi-flight event goes underneath ──
// splitEventStage is shared with CalendarEventRow and mirrors the server's
// normaliser; the regex that used to live here required the token to be
// dash-separated and last, which 259 of 1,000 stored titles are not.
// A room's daily with no stage of its own says "Daily" where a flight says "Flight C" (owner, 2026-12-01).
function formatEventName(name, daily = false) {
  const { base, stage: own } = splitEventStage(name);
  const stage = own || (daily ? 'Daily' : null);
  if (!stage) return name;
  return (
    <>
      <span className="cal-event-base">{base}</span>
      <span className="cal-event-stage">{stage}</span>
    </>
  );
}

/* The venue strip's behaviour (owner, 2026-10-13). On an event at a real room the strip opens the
   venue map (utils/venue-map/open.js) — where the room is, for names that do not say — and the bar
   keeps opening and closing the card. Online events and Personal days have no place: their strip
   keeps toggling the card, as the bar does.
   It stays a div with role="button" rather than a <button>: its name is set in vertical-rl, and a
   <button> honours writing-mode only from Safari 17.4 (vertical form controls), below the app's
   iOS 15 floor, where the rotated name would lie flat across the strip. The role, tab stop, key
   handling, focus ring (styles.css .cal-venue-strip:focus-visible) and label make it one. */
function venueStripProps(t, toggle, extra = {}) {
  if (!hasVenueMap(t)) {
    return {
      ...extra,
      onClick: toggle,
      role: 'button',
      tabIndex: 0,
      onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e); } },
    };
  }
  const show = e => { e.stopPropagation(); openVenueMap(t, e.currentTarget); };
  return {
    onClick: show,
    role: 'button',
    tabIndex: 0,
    'aria-haspopup': 'dialog',
    'aria-label': `Show ${venueRoomName(t)} on a map`,
    onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(e); } },
  };
}

// Build-29 behavior: sum the bounding heights of every sticky element
// above the card and subtract from the card's absolute top. The natural
// 12-20px gap that falls out of using offsetHeight (which includes the
// sticky's negative margin-top extension) is the "looks right" buffer
// the user signed off on for the Schedule tab. Same code path is used
// by every view; gap scales with that view's sticky stack.
function scrollBelowSticky(el) {
  const container = el.closest('.content-area, .dk-scroll');
  if (!container) return;
  const caTop = container.getBoundingClientRect().top;
  // CRITICAL: every tab-panel lives inside .content-area, just hidden
  // via display:none. Searching from .content-area returns the FIRST
  // matching sticky in document order — which is the HIDDEN Schedule
  // tab's .sticky-filters whenever the user is on My Schedule or
  // Calendar, with offsetHeight = 0. Scope the lookup to the row's
  // own tab-panel so we measure the visible sticky on every view.
  const scope = el.closest('.tab-panel') || container;
  let filtersH = 0;
  const sticky = scope.querySelector('.sticky-filters')
              || scope.querySelector('.schedule-sticky-header');
  // My Schedule's header counts where its bottom sits once STUCK (its sticky top, -1.5r, plus its
  // 8.5r), as its own landing does (App.jsx landMySchedule): counted in flow, a selected row's stop
  // fell half an r off the grid, and every row and date pill in the pane with it. The Schedule's
  // filters keep their in-flow height, the gap signed off above.
  if (sticky) {
    filtersH = sticky.classList.contains('schedule-sticky-header')
      ? Math.max(0, (parseFloat(getComputedStyle(sticky).top) || 0) + sticky.getBoundingClientRect().height)
      : sticky.getBoundingClientRect().height;
  }
  let dateBreakH = 0;
  const dateGroup = el.closest('[data-date-group]');
  if (dateGroup) {
    const db = dateGroup.querySelector('.schedule-date-break');
    if (db) dateBreakH = db.getBoundingClientRect().height;
  }
  const elAbsTop = el.getBoundingClientRect().top - caTop + container.scrollTop;
  // Land the card's top EXACTLY on the bottom edge of the sticky rows. filtersH +
  // dateBreakH are the rows' real rendered heights (the DOM reports layout only in
  // px — that is not a hardcoded grid dimension, it is reading where the grid
  // actually landed, which is immune to any device viewport quirk). Calendar has
  // no date-break and its page-sticky draws a box-shadow half a subrow below its
  // rect; add that back so its stop matches, in r.
  const r = (Math.min(window.innerWidth, 430) / 37) * 0.71; // g freezes at 430px (styles.css --gu)
  const stickyShadowComp = (dateBreakH === 0) ? r * 0.5 : 0;
  const target = elAbsTop - filtersH - dateBreakH - stickyShadowComp;
  if (Math.abs(container.scrollTop - target) <= 2) return;
  container.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
}

// The list's move when the user opens a row: one frame after React commits, the row's top lands
// under the sticky rows (scrollBelowSticky). The phone runs it when a row opens inline (the effect
// on `open` in CalendarEventRow_). A desktop list row selects instead of opening, because its
// details open in the right pane, and runs this same landing on the click (`toggle`, and `expand`
// in CalendarEventRowLite), so the desktop list moves exactly as the phone's does. The landing's
// target depends only on the row's TOP, which opening does not move, so it is the same scroll.
function landRow(el) {
  return requestAnimationFrame(() => {
    const row = el && el.closest('.cal-event-row');
    if (row && row.isConnected) scrollBelowSticky(row);
  });
}

/* The rows a tap has just opened on the phone, by event id, with when: a closed row (CalendarEventRowLite) asks its view
   to swap in the full row, which mounts open and lands (landRow) only if it is here. A full row also mounts open
   whenever its day comes back into the Schedule's window (TournamentsView's activatedIds, UX pick 97), and it used to
   land then too: every card opened earlier smooth-scrolled the list to itself as its day came into view, so scrolling
   was dragged back to card after card (owner, 2026-11-28, on Android: "Scrolling on web on android is a complete
   fucking disaster"). */
const tappedOpen = new Map();
const TAP_LANDS_MS = 3000;

/* An event that starts while an earlier one of the player's is still in late reg (UX pick 21): an amber
   line after the name, and the plan that answers it in one tap ("Only if I bust Flight C"). */
function OverlapLine({ overlap, id, onSetCondition }) {
  const p = overlap.parent;
  const { base, stage } = splitEventStage(p.event_name || '');
  const short = stage || base || p.event_name;
  const planLabel = stage && stage.length <= 9 ? `Only if I bust ${stage}` : 'Only if I bust it';
  return (
    <div className="cal-overlap">
      <span className="cal-overlap-text"><Icon.warn /><span className="cal-overlap-words">Starts while {short} ({p.time}) runs</span></span>
      {onSetCondition && (
        <button type="button" className="cal-overlap-plan snap-g"
          onClick={(e) => { e.stopPropagation(); onSetCondition(id, [{ type: 'IF_BUST', dependsOnId: p.id }], true); }}>
          {planLabel}
        </button>
      )}
    </div>
  );
}

/* Add from the closed card (UX pick 19): a triangle tab in the card's bottom-right corner (owner, 2026-11-13),
   "+" to add, a check on the brand once saved. It does not open the card. */
/* Saved, it takes the venue's colour, as the strip does (owner, 2026-11-14), and taking it off asks first: a tap on a
   saved tab opens "Remove from My Schedule?" over the card's foot, Keep or Remove; a tap anywhere else, or 6 s, keeps it. */
function QuickAdd({ saved, onToggle, id, color }) {
  const [asking, setAsking] = useState(false);
  const boxRef = useRef(null);
  useEffect(() => {
    if (!asking) return undefined;
    const away = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setAsking(false); };
    const timer = setTimeout(() => setAsking(false), 6000);
    document.addEventListener('pointerdown', away, true);
    return () => { clearTimeout(timer); document.removeEventListener('pointerdown', away, true); };
  }, [asking]);
  useEffect(() => { if (!saved) setAsking(false); }, [saved]);
  return (
    <>
      <button type="button" className={'cal-quick-add' + (saved ? ' is-saved' : '')} aria-pressed={saved}
        aria-label={saved ? 'In My Schedule. Remove it' : 'Add to My Schedule'}
        style={saved && color ? { '--qa-color': color } : undefined}
        onClick={(e) => { e.stopPropagation(); if (saved) setAsking(a => !a); else onToggle(id); }}>
        {saved ? <Icon.check /> : <Icon.plus />}
      </button>
      {asking && (
        <div ref={boxRef} className="cal-quick-confirm" role="alertdialog" aria-label="Remove from My Schedule?"
          onClick={(e) => e.stopPropagation()}>
          <span className="cal-quick-confirm-q">Remove from My Schedule?</span>
          <button type="button" className="cal-quick-confirm-keep ctl" onClick={() => setAsking(false)}><span>Keep</span></button>
          <button type="button" className="cal-quick-confirm-remove ctl" onClick={() => { setAsking(false); onToggle(id); }}><span>Remove</span></button>
        </div>
      )}
    </>
  );
}

// ── Mini Late Reg Bar (collapsed view) ──
function MiniLateRegBar({ lateRegEnd, date, time, venueAbbr, openOnly, venue, completed, levelMin = null, reentry = null }) {
  const [now, setNow] = useState(getNow());
  useEffect(() => {
    const id = setInterval(() => setNow(getNow()), 30000);
    return () => clearInterval(id);
  }, []);

  if (completed) {
    if (openOnly) return null;
    return (
      <div className="mini-late-reg">
        <span className="mini-late-reg-time event-completed-label">event completed</span>
        <div className="mini-late-reg-track">
          <div className="mini-late-reg-fill" style={{ width: '0%' }} />
        </div>
      </div>
    );
  }

  // No start announced: no countdown to a made-up midnight, and no late-reg line until a time exists (9).
  if (isTbd(time)) {
    if (openOnly) return null;
    return <div className="mini-late-reg"><span className="mini-late-reg-time">start not announced yet</span></div>;
  }
  if (date) {
    const startMs = venue ? parseDateTimeInTz(date, time, venue) : parseDateTime(date, time || '12:00 AM');
    if (now < startMs) {
      if (openOnly) return null;
      const totalSec = Math.floor((startMs - now) / 1000);
      const d = Math.floor(totalSec / 86400);
      const h = Math.floor((totalSec % 86400) / 3600);
      const m = Math.floor((totalSec % 3600) / 60);
      let label;
      if (d > 0) label = `${d}d ${h}h`;
      else if (h > 0) label = `${h}h ${m}m`;
      else label = `${m}m`;
      const diffMs = startMs - now;
      const windowMs = 12 * 60 * 60 * 1000;
      const pct = Math.min(100, Math.max(0, (diffMs / windowMs) * 100));
      const brandColor = getVenueBrandColor(venueAbbr);
      return (
        <div className="mini-late-reg">
          {/* Full --text-muted, the brand inside the last hour (UX pick 23: it was 2.06:1 at half opacity). */}
          <span className={'mini-late-reg-time' + (diffMs < 3600000 ? ' is-soon' : '')}>starts in {label}</span>
          <div className="mini-late-reg-track">
            <div className="mini-late-reg-fill" style={{ width: `${pct}%`, background: brandColor }} />
          </div>
        </div>
      );
    }
  }

  if (!lateRegEnd) return null;
  // The close in the room's zone, a level as the end of that level (App improvements 1, 2).
  const endMs = parseLateRegEnd(lateRegEnd, date, venue, lateRegCtx({ date, time, venue, level_duration: levelMin, reentry }));
  if (isNaN(endMs)) return null;
  const diffMs = endMs - now;
  const diffMin = Math.floor(diffMs / 60000);
  const level = lateRegLevel(lateRegEnd);
  const endClock = (level != null ? `Level ${level}, ≈ ` : '') + fmtCloseInRoom(endMs, venue, date);

  if (diffMs <= 0) {
    if (openOnly) return null;
    return (
      <div className="mini-late-reg">
        <span className="mini-late-reg-time" style={{opacity:0.4}}>late reg closed</span>
        <div className="mini-late-reg-track">
          <div className="mini-late-reg-fill" style={{ width: '0%' }} />
        </div>
      </div>
    );
  }

  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  const timeStr = (h > 0 ? `${h}h ${m}m` : `${m}m`) + ` | ${endClock}`;
  // The share of THIS event's late reg still to come (its start to its close), not of a fixed 12 hours.
  const startMs = !date || isTbd(time) ? NaN : (venue ? parseDateTimeInTz(date, time, venue) : parseDateTime(date, time || '12:00 AM'));
  const pct = lateRegShare(endMs, startMs, now) * 100;
  const brandColor = getVenueBrandColor(venueAbbr);
  const critical = pct <= 15;

  return (
    <div className="mini-late-reg">
      <span className="mini-late-reg-time">late reg {timeStr}</span>
      <div className="mini-late-reg-track">
        <div className={`mini-late-reg-fill ${critical ? 'critical' : ''}`} style={{ width: `${pct}%`, background: critical ? undefined : brandColor }} />
      </div>
    </div>
  );
}

// ── Live clock row (running events) ──
// Everything the room's clock says, on one row at the card's foot (owner, 2026-11-05): the level,
// the blinds, the time left, the entries, and the players left once late reg is over. A break
// shows "Break" in the blinds' place; a paused clock shows "Paused" in the time's. Open, the row
// moves down into the detail, under the late-reg bar.
function ClockRow({ live, tournament }) {
  const blinds = live.onBreak ? 'Break'
    : `${formatChips(live.sb)}/${formatChips(live.bb)}${live.ante ? '/' + formatChips(live.ante) : ''}`;
  const field = clockFieldLabel(live, lateRegOver(tournament, live));
  return (
    <div className="cal-live-row" title="Live tournament clock">
      <span className="cal-live-level">Level {live.level}</span>
      <span className="cal-clock-pt blinds">{blinds}</span>
      <span className="cal-live-time">{live.state === 'paused' ? 'Paused' : fmtClock(live.remaining)}</span>
      {field && <span className="cal-live-field">{field}</span>}
    </div>
  );
}

// Guarantee watch (Features 9, 2026-11-11): while late reg is open, the prize pool against the guarantee.
// The pool is the room clock's when it publishes one, else entries x what each buy-in adds to it (buy-in
// less the house fee and rake) where the feed has the fee; without either it says nothing rather than
// guess. "Covered" or the shortfall, a bar, and how many more entries cover it. Never a word of value.
export function guaranteeWatch(tournament, live) {
  const gtd = Number(tournament && tournament.prize_pool) || 0;
  if (!gtd || !live) return null;
  const entries = Number(live.entries) || 0;
  // The fee once (utils/prize-pool.js): it took the house fee, the rake in dollars and the rake as a share each off.
  const perEntry = poolPerEntry(tournament);
  let pool = Number(live.prizePool) > 0 ? Number(live.prizePool) : null;
  let source = 'clock';
  if (pool == null && entries && perEntry) { pool = entries * perEntry; source = 'entries'; }
  if (pool == null) return null;
  const short = gtd - pool;
  return { gtd, pool, short, covered: short <= 0, share: Math.min(1, pool / gtd), more: short > 0 && perEntry ? Math.ceil(short / perEntry) : null, perEntry, source };
}

function GuaranteeRow({ tournament, live }) {
  const g = guaranteeWatch(tournament, live);
  if (!g) return null;
  const m = (v) => formatBuyin(Math.round(v), tournament.venue);
  return (
    <div className="gw-row">
      <div className="gw-line">
        <span className="gw-what">{`Prize pool ${m(g.pool)} of ${m(g.gtd)} GTD`}</span>
        <span className={'gw-gap' + (g.covered ? ' is-covered' : '')}>{g.covered ? 'covered' : `${m(g.short)} short`}</span>
      </div>
      <div className="gw-bar" aria-hidden="true"><span style={{ width: `${Math.round(g.share * 100)}%` }} /></div>
      <div className="gw-note">
        {g.covered ? (g.source === 'clock' ? 'The room’s clock shows the pool past the guarantee.' : 'Entries so far cover the guarantee.')
          : g.more != null ? `${g.more.toLocaleString('en-US')} more entr${g.more === 1 ? 'y covers' : 'ies cover'} it at ${m(g.perEntry)} each to the pool`
            : 'The room’s clock gives the pool; the fee per entry is not known.'}
      </div>
    </div>
  );
}

// Compare flights (Features 2): a button in an opened Day 1 card when the event has other flights.
function FlightCompareButton({ tournament, allTournaments, scheduleIds, onToggle, onSetCondition }) {
  const [openSheet, setOpenSheet] = useState(false);
  const group = useMemo(() => flightsOf(tournament, allTournaments), [tournament, allTournaments]);
  if (!group) return null;
  const has = (id) => (scheduleIds instanceof Set ? scheduleIds.has(id) : Array.isArray(scheduleIds) && scheduleIds.includes(id));
  const mine = (allTournaments || []).filter((t) => has(t.id));
  return (
    <>
      <button type="button" className="btn btn-ghost ctl flt-open-btn" onClick={(e) => { e.stopPropagation(); setOpenSheet(true); }}>
        <span>{`Compare ${group.flights.length} flights`}</span>
      </button>
      {openSheet && <FlightCompareSheet group={group} mySchedule={mine} onToggle={onToggle} onSetCondition={onSetCondition} onClose={() => setOpenSheet(false)} />}
    </>
  );
}

// ── Buddy Avatar Row ──
// Connected accounts who are also playing this event. Renders each as a
// rounded chip: the proper Avatar component (image if buddy.avatar is set,
// otherwise an initial-colored circle from Avatar's hue fallback) followed by
// their display name. Previously rendered raw <span> elements with classes
// like `.buddy-chip-avatar` that have no matching CSS, which made the chip
// collapse to the bare username text in the flow.
function BuddyAvatarRow({ buddies, onBuddyClick }) {
  if (!buddies || buddies.length === 0) return null;
  return (
    <div
      className="buddy-avatar-row"
      style={{ display: 'flex', gap: 'var(--gu)', flexWrap: 'wrap', alignItems: 'center' }}
    >
      {buddies.map((b, i) => {
        // "J. Buddy", as Social names people, and a swap mark that says what a tap does (UX pick 48).
        const name = initialName(b.real_name, b.username) || '?';
        return (
          <span
            key={b.id ?? i}
            className="buddy-chip snap-g"
            style={{
              cursor: onBuddyClick ? 'pointer' : 'default',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center', /* snap-g rounds the chip to whole g; the face centres in it */
              gap: 'calc(var(--gu) * 0.5)',
              /* A whole 3r chip: the avatar is 2r inside 0.5r of padding each way (it was a
                 22px avatar plus padding and borders = 3.861r, pushing all below off-grid). */
              height: 'calc(var(--subrow) * 3)',
              boxSizing: 'border-box',
              /* Even sides, so the avatar + name pair is centred in the chip as one group (owner
                 rule: icon + label centre together); with 1g on the name's side and 0.5r on the
                 avatar's, the pair sat ~3.9px left of centre. */
              padding: '0 calc(var(--subrow) * 0.5)',
              borderRadius: 'calc(var(--subrow) * 128)',
              background: 'var(--surface)',
              boxShadow: 'inset 0 0 0 var(--bw-hair) var(--border)',
              fontSize: 'calc(var(--gu) * 1.149)',
              color: 'var(--text)',
              userSelect: 'none',
            }}
            onClick={() => onBuddyClick && onBuddyClick(b)}
            title={onBuddyClick ? `Offer ${name} a swap` : name}
          >
            <Avatar src={b.avatar} username={b.username || name} size={0} style={{ width: 'calc(var(--subrow) * 2)', height: 'calc(var(--subrow) * 2)', fontSize: 'var(--fs-2xs)' }} />
            <span className="buddy-chip-name">{name}</span>
            {onBuddyClick && <span className="buddy-chip-swap" aria-hidden="true">{'\u21C4'}</span>}
          </span>
        );
      })}
    </div>
  );
}

// ── ConditionPicker (full version matching original) ──
function ConditionPicker({ tournament, conditions, allTournaments, onSet, onRemove, onClose, scheduleIds }) {
  const existingSat = conditions.find(c => c.type === 'IF_WIN_SEAT' || c.type === 'IF_NO_SEAT');
  const existingProfit = conditions.find(c => c.type === 'PROFIT_THRESHOLD');
  const existingBust = conditions.find(c => c.type === 'IF_BUST');
  const existingBag = conditions.find(c => c.type === 'IF_BAG');

  const [satEnabled, setSatEnabled] = useState(!!existingSat);
  const [satType, setSatType] = useState(existingSat ? existingSat.type : 'IF_WIN_SEAT');
  const [selectedSatId, setSelectedSatId] = useState(existingSat ? existingSat.dependsOnId : null);
  const [satSearch, setSatSearch] = useState('');
  const [profitEnabled, setProfitEnabled] = useState(!!existingProfit);
  const [profitAmount, setProfitAmount] = useState(existingProfit ? existingProfit.profitThreshold : '');
  const [bustEnabled, setBustEnabled] = useState(!!existingBust);
  const [selectedBustId, setSelectedBustId] = useState(existingBust ? existingBust.dependsOnId : null);
  const [bagEnabled, setBagEnabled] = useState(!!existingBag);
  const [selectedBagId, setSelectedBagId] = useState(existingBag ? existingBag.dependsOnId : null);

  const bustEvents = useMemo(() => {
    return getIfIBustEvents(tournament, allTournaments, scheduleIds);
  }, [tournament, allTournaments, scheduleIds]);
  const bagEvents = useMemo(() => {
    return getIfIBagEvents(tournament, allTournaments, scheduleIds);
  }, [tournament, allTournaments, scheduleIds]);
  const [isPublic, setIsPublic] = useState(
    tournament.condition_is_public !== undefined && tournament.condition_is_public !== null
      ? !!tournament.condition_is_public
      : true
  );

  const suggestedSatellites = useMemo(() =>
    allTournaments.filter(t => t.is_satellite && t.target_event === tournament.event_number),
    [allTournaments, tournament.event_number]
  );

  const searchResults = useMemo(() => {
    if (!satSearch.trim()) return [];
    const q = satSearch.toLowerCase();
    return allTournaments.filter(t =>
      t.id !== tournament.id &&
      ((t.event_number || '').toLowerCase().includes(q) || (t.event_name || '').toLowerCase().includes(q))
    ).slice(0, 8);
  }, [allTournaments, satSearch, tournament.id]);

  const canSubmit = (satEnabled && selectedSatId) || (profitEnabled && profitAmount && parseInt(profitAmount) !== 0) || (bustEnabled && selectedBustId) || (bagEnabled && selectedBagId);

  const handleSubmit = () => {
    if (!canSubmit) return;
    const result = [];
    if (satEnabled && selectedSatId) {
      result.push({ type: satType, dependsOnId: selectedSatId });
    }
    if (profitEnabled && profitAmount && parseInt(profitAmount) !== 0) {
      result.push({ type: 'PROFIT_THRESHOLD', profitThreshold: parseInt(profitAmount) });
    }
    if (bustEnabled && selectedBustId) {
      result.push({ type: 'IF_BUST', dependsOnId: selectedBustId });
    }
    if (bagEnabled && selectedBagId) {
      result.push({ type: 'IF_BAG', dependsOnId: selectedBagId });
    }
    onSet(result, isPublic);
  };

  /* One rhythm for the whole picker: a flex column with 1r gaps, and every row a whole-r cell
     whose text is trimmed to cap..baseline and seated on the cell's bottom line. Checkboxes sit
     in 2g cells, so labels start on 7g; sub-sections indent 3g to that same 7g. */
  const Check = ({ checked, onChange, children }) => (
    <label className="cp-check-row">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
  const Eyebrow = ({ children }) => <div className="cp-eyebrow"><span>{children}</span></div>;
  const renderPick = (t, selected, onPick, lead) => (
    <div key={t.id} className={`condition-sat-item ${selected ? 'selected' : ''}`} onClick={onPick}>
      <span className="cp-item-lead">{lead}</span>
      <span className="cp-item-name">{(() => {
        /* What tells the rows apart first (UX pick 24): the stage ("Flight C") or the part after a colon,
           in bold; the name every flight shares after it, muted. */
        let { base, stage } = splitEventStage(t.event_name || '');
        const colon = (t.event_name || '').lastIndexOf(':');
        if (!stage && colon > 0) { stage = t.event_name.slice(colon + 1).trim(); base = t.event_name.slice(0, colon).trim(); }
        return stage ? <><b className="cp-item-stage">{stage}</b> <span className="cp-item-base">{base}</span></> : t.event_name;
      })()}</span>
      <span className="cp-item-price">{currencySymbol(t.venue, t.currency)}{Number(t.buyin).toLocaleString()}</span>
    </div>
  );

  return (
    <div className="condition-picker">
      <div className="cp-title"><span>Set Conditions</span></div>

      <Check checked={satEnabled} onChange={setSatEnabled}>Satellites</Check>
      {satEnabled && (
        <div className="cp-sub">
          <div className="cp-btn-pair">
            <button className={`cp-btn ${satType === 'IF_WIN_SEAT' ? 'active' : ''}`} onClick={() => setSatType('IF_WIN_SEAT')}>
              <span>If I win a seat</span>
            </button>
            <button className={`cp-btn ${satType === 'IF_NO_SEAT' ? 'active' : ''}`} onClick={() => setSatType('IF_NO_SEAT')}>
              <span>If I don't win a seat</span>
            </button>
          </div>
          {suggestedSatellites.length > 0 && (
            <>
              <Eyebrow>Related Satellites</Eyebrow>
              <div className="condition-sat-list">
                {suggestedSatellites.map(t => renderPick(t, selectedSatId === t.id, () => setSelectedSatId(t.id), '#' + t.event_number))}
              </div>
            </>
          )}
          <Eyebrow>{suggestedSatellites.length > 0 ? 'Or search any event' : 'Search for an event'}</Eyebrow>
          <input className="condition-search" placeholder="Event name or number..."
            value={satSearch} onChange={e => setSatSearch(e.target.value)} />
          {searchResults.length > 0 && (
            <div className="condition-sat-list">
              {searchResults.map(t => renderPick(t, selectedSatId === t.id, () => setSelectedSatId(t.id), '#' + t.event_number))}
            </div>
          )}
        </div>
      )}

      <Check checked={profitEnabled} onChange={setProfitEnabled}>Profit / Loss</Check>
      {profitEnabled && (
        <div className="cp-sub">
          <Eyebrow>Profit threshold ($)</Eyebrow>
          <input className="condition-search" type="number" placeholder="e.g. 5000"
            value={profitAmount} onChange={e => setProfitAmount(e.target.value)} />
          <div className="cp-help"><span>I'll play this if I'm up at least this much</span></div>
        </div>
      )}

      {bustEvents.length > 0 && (
        <>
          <Check checked={bustEnabled} onChange={setBustEnabled}>If I Bust</Check>
          {bustEnabled && (
            <div className="cp-sub">
              <Eyebrow>I'll play this if I bust from:</Eyebrow>
              <div className="condition-sat-list">
                {bustEvents.map(t => renderPick(t, selectedBustId === t.id, () => setSelectedBustId(t.id === selectedBustId ? null : t.id), t.time))}
              </div>
            </div>
          )}
        </>
      )}

      {bagEvents.length > 0 && (
        <>
          <Check checked={bagEnabled} onChange={setBagEnabled}>If I Bag</Check>
          {bagEnabled && (
            <div className="cp-sub">
              <Eyebrow>I'll play this if I bag from:</Eyebrow>
              <div className="condition-sat-list">
                {bagEvents.map(t => renderPick(t, selectedBagId === t.id, () => setSelectedBagId(t.id === selectedBagId ? null : t.id), '#' + t.event_number))}
              </div>
            </div>
          )}
        </>
      )}

      {/* Public toggle: a 3g x 2r track in the same 2g-plus-gap lead as the checkboxes. */}
      <div className="cp-toggle-row" role="switch" aria-checked={isPublic} tabIndex={0}
        onClick={() => setIsPublic(p => !p)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setIsPublic(p => !p); } }}>
        <span className={`cp-toggle ${isPublic ? 'on' : ''}`}><span className="cp-toggle-knob" /></span>
        <span className="cp-toggle-text">Show conditions on shared schedule</span>
      </div>

      <div className="cp-actions">
        <button className="cp-btn active" disabled={!canSubmit} onClick={handleSubmit}><span>Set Conditions</span></button>
        <button className="cp-btn" onClick={onClose}><span>Cancel</span></button>
      </div>

      {conditions.length > 0 && (
        <button className="cp-remove snap-g" onClick={onRemove}><span>Remove All Conditions</span></button>
      )}
    </div>
  );
}

function CalendarEventRow_({ tournament, isInSchedule, onToggle, isPast, overlap, showMiniLateReg, focusEventId, readOnly, conditions: conditionsProp, conditionsJson, onSetCondition, onRemoveCondition, allTournaments, isAnchor, onToggleAnchor, plannedEntries, onSetPlannedEntries, onUpdatePersonalEvent, buddyEvents, onBuddySwap, scheduleIds, isAdmin, onAdminEdit, onClearOverrides, initialOpen, onSelect, selected, detail, onClose }) {
  // Support both conditions array (legacy) and conditionsJson string (memo-friendly)
  const conditions = conditionsProp || React.useMemo(() => {
    if (!conditionsJson) return [];
    try { const c = JSON.parse(conditionsJson); return Array.isArray(c) ? c : []; }
    catch { return []; }
  }, [conditionsJson]);
  const [open, setOpen] = useState(!!initialOpen || !!detail);
  const rowRef = useRef(null);
  // Desktop (docs/desktop-layout.md): a list row with onSelect never expands —
  // it selects, and the detail pane renders the open card (detail), which is
  // held open. The list still moves as the phone's does when a row opens
  // (landRow). A click on the row already selected closes its details, as
  // tapping an open row shuts it on the phone, and like that moves nothing.
  // On the phone neither prop is passed and this is plain setOpen.
  const toggle = useCallback(() => {
    if (onSelect) {
      if (selected) { onSelect(null); return; }
      landRow(rowRef.current);
      onSelect(tournament.id);
      return;
    }
    if (detail) return;
    // A card opened from My Schedule's Lines goes back to its line when it closes (ScheduleView openLineId).
    if (open && onClose) { onClose(); return; }
    setOpen(o => !o);
  }, [onSelect, selected, detail, tournament.id, open, onClose]);
  const [showConditionUI, setShowConditionUI] = useState(false);
  const [showRakeBreakdown, setShowRakeBreakdown] = useState(false);
  const [showMixGames, setShowMixGames] = useState(false);
  const game = useMemo(() => describeGame(tournament.game_variant, tournament.event_name, tournament.mix_games),
    [tournament.game_variant, tournament.event_name, tournament.mix_games]);
  // A Travel Day's flights, stays and cars once its open card has loaded them (TravelDetails), for the route line.
  const [travelItems, setTravelItems] = useState(null);
  const [editing, setEditing] = useState(false);
  const [editFields, setEditFields] = useState({});
  const [saving, setSaving] = useState(false);
  // Per-field messages from a rejected save (400/409), plus a form-level one for errors the server
  // could not attribute to a field (403, network).
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [clearing, setClearing] = useState(false);
  const toast = useToast();
  const displayName = useDisplayName();

  /* Seat the notes (the series name) on the grid however many lines it wraps to: the text is
     trimmed to cap-top..baseline at a 3r line pitch, and its cell is held to 2r + 3r per extra
     line, bottom-aligned — so every baseline lands on an r-line and the block is a whole number of
     r. CSS cannot count wrapped lines, so it is measured after layout (as the dashboard's hero
     name is). */
  const notesCellRef = useRef(null);
  useLayoutEffect(() => {
    const cell = notesCellRef.current;
    if (!open || !cell) return;
    const p = cell.firstElementChild;
    if (!p) return;
    /* r from the cell's own CSS min-height (2r), resolved to px. Reading --subrow off :root
       returned its calc() STRING, which parseFloat turned into NaN, so this returned early on
       every card and wrapped notes sat 0.19-0.23r off the grid. */
    cell.style.minHeight = '';
    const r = parseFloat(getComputedStyle(cell).minHeight) / 2;
    if (!r) return;
    cell.style.minHeight = '0px';
    const lines = Math.max(1, Math.round((p.getBoundingClientRect().height - 1.2 * r) / (3 * r)) + 1);
    cell.style.minHeight = `calc(var(--subrow) * ${2 + (lines - 1) * 3})`;
  }, [open, tournament.notes]);

  /* Live clock (utils/live-clocks.js). A card asks only while it is on screen and its event has
     started within the clock window (18 h, whatever its date group: a Day 1 runs past midnight), so
     a day of 150 events costs the dozen the user can see. Online rooms and Personal events have no
     clock to ask for; an event already known to be complete (clock_ended_at) is not asked again. */
  const [onScreen, setOnScreen] = useState(false);
  const askable = clockAskable(tournament);
  useEffect(() => {
    const el = rowRef.current;
    if (!askable || !el || typeof IntersectionObserver !== 'function') return undefined;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting), { rootMargin: '200px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [askable]);
  const startMsForClock = askable ? parseTournamentTime(tournament) : NaN;
  const clockCandidate = onScreen && askable && Number.isInteger(tournament.id) && Number.isFinite(startMsForClock);
  useEffect(() => {
    if (!clockCandidate) return undefined;
    return registerClock(tournament.id, { ...getVenueCoords(tournament.venue, tournament.property), startMs: startMsForClock });
  }, [clockCandidate, tournament.id]);
  const clockStore = useClockStore();
  const live = clockCandidate ? liveView(clockStore[tournament.id]) : null;
  // Finished (the room's clock ended): dimmed like a previous day's event, and the late-reg line
  // reads "event completed".
  const completed = isCompleted(tournament, clockCandidate ? clockStore[tournament.id] : null);
  useTick(!!live && live.state === 'running');

  // Auto-expand when programmatically focused (e.g. navigating to a
  // related satellite).
  useEffect(() => {
    if (focusEventId && tournament.id === focusEventId) {
      if (onSelect) { onSelect(tournament.id); return; }
      setOpen(true);
    }
  }, [focusEventId]);

  // Always scroll on expand — every view uses the same rule with the
  // build-29 sticky-stack math; the natural gap below the sticky stack
  // scales per view (Schedule = filters + date-break, My Schedule =
  // schedule-header + date-break, Calendar = filters only). A desktop list row
  // selects instead of opening and lands from its click (toggle), same landRow.
  // A row that mounts open lands only when a tap opened it (tappedOpen); one opened or reopened in place always does.
  const openWas = useRef(null);
  useEffect(() => {
    const was = openWas.current;
    openWas.current = open;
    if (!open || detail || !rowRef.current) return;
    if (was === null) {
      const at = tappedOpen.get(tournament.id);
      if (!(at && Date.now() - at < TAP_LANDS_MS)) return;
      tappedOpen.delete(tournament.id);
    }
    const raf = landRow(rowRef.current);
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const tzAbbr = getVenueTzAbbr(tournament.venue, tournament.date);
  const timeLabel = /^\s*tbd\s*$/i.test(tournament.time || '') ? 'Time TBD' : (tournament.time || '\u2014') + (tzAbbr ? ' ' + tzAbbr : '');
  const bracelet = isBraceletEvent(tournament);
  // The summer bracelet PDF's page for this event, only when that PDF is actually its sheet.
  const summerSheet = bracelet ? wsopStructureUrlFor(tournament) : null;
  const venueClass = getVenueClass(tournament);
  const venue = getVenueInfo(tournament.venue, tournament.property);
  const isBounty = /bounty|mystery millions/i.test(tournament.event_name);
  const isSat = !!tournament.is_satellite;
  const isRestart = !!tournament.is_restart;
  const ringEvent = isRingEvent(tournament);

  const quickAdd = !open && !isPast && !completed && !readOnly && !!onToggle && tournament.venue !== 'Personal';
  const rowClasses = [
    'cal-event-row',
    quickAdd ? 'has-quick-add' : '',
    tournament.venue === 'Personal' ? 'is-personal' : '',
    isTravelDay(tournament) ? 'is-travel' : '',
    open ? 'open' : '',
    detail ? 'is-detail' : '',
    selected ? 'is-selected' : '',
    isInSchedule ? 'saved' : '',
    isInSchedule && normaliseDate(tournament.date) === getToday() ? 'is-today' : '',
    isAnchor ? 'anchor' : (conditions && conditions.length > 0 ? 'conditional' : ''),
    venueClass,
    bracelet ? 'bracelet' : '',
    // 'completed' dims every part of the card EXCEPT the "event completed" line, which says why.
    completed ? 'completed' : (isPast ? 'past' : ''),
  ].filter(Boolean).join(' ');

  const stripColor = getVenueBrandColor(venue.abbr);
  // The venue strip is ALWAYS white — every brand swatch is a mid/dark colour (WSOP is #a63030),
  // and a uniform strip reads as one control. The event-number badge keeps its own contrast-aware
  // colour (badgeTextColor) since it can sit on a lighter tint.
  const stripTextColor = '#ffffff';
  const badgeTextColor = venue.abbr === 'WSOP' ? 'var(--bg)' : '#ffffff';

  return (
    <div ref={rowRef} className={rowClasses} data-tid={tournament.id} style={isInSchedule && isAnchor ? {'--anchor-color': stripColor} : undefined}>
      <div
        className={`cal-venue-strip venue-strip-${venue.abbr.toLowerCase().replace(/\s+/g, '-')}`}
        style={{ background: stripColor, '--strip-bg': stripColor, color: stripTextColor, cursor: 'pointer' }}
        {...venueStripProps(tournament, toggle, { 'aria-expanded': open })}
      ><StripLabel text={getStripAbbr(venue.abbr)} long={venue.longName || venue.abbr} />{open && <span className="venue-strip-full">{venue.longName || venue.abbr}</span>}</div>
      <div className="cal-event-row-content" style={isInSchedule ? {'--card-outline': conditions && conditions.length > 0 ? (venue.abbr === 'WSOP' ? 'var(--venue-wsop-cond)' : stripColor) : stripColor} : undefined}>
        {/* Collapsed bar -- always visible */}
        <div className="cal-event-bar" onClick={toggle} role="button" tabIndex={0} aria-expanded={open} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}>
          {tournament.venue === 'Personal' && !open && !isTravelDay(tournament) ? (
            <PersonalBand t={tournament} />
          ) : tournament.venue === 'Personal' ? (
            <PersonalHead t={tournament} travelItems={travelItems} />
          ) : (
            <>
              <div className="cal-bar-row1">
                <span className="cal-event-time">{timeLabel}</span>
                <SwissLines name={tournament.event_name} time={timeLabel} />
                <span className="cal-event-money">
                  <span className="cal-event-buyin">{currencySymbol(tournament.venue, tournament.currency)}{Number(tournament.buyin).toLocaleString()}</span>
                  {Number(tournament.prize_pool) > 0 && (
                    <span className="cal-event-gtd">{formatGuarantee(tournament.prize_pool, tournament.venue)}</span>
                  )}
                </span>
              </div>
              <div className="cal-bar-row2">
                <span className="cal-event-name">{formatEventName(tournament.event_name, isDaily(tournament))}</span>
                {(isBounty || isSat || isRestart || bracelet || ringEvent) && (
                  <span className="cal-accolades">
                    {isBounty && !isSat && <span className="cal-bounty-icon"><Icon.crosshairs /></span>}
                    {isSat && <span className="cal-bounty-icon"><Icon.satellite /></span>}
                    {isRestart && <span className="cal-bounty-icon"><Icon.restart /></span>}
                    {bracelet && <span className="cal-bracelet-icon"><Icon.bracelet /></span>}
                    {ringEvent && <span className="cal-ring-icon"><Icon.ring /></span>}
                  </span>
                )}
              </div>
              {overlap && !open && !readOnly && <OverlapLine overlap={overlap} id={tournament.id} onSetCondition={onSetCondition} />}
              {showMiniLateReg && !open && <MiniLateRegBar completed={completed} lateRegEnd={(live && clockRegEnd(tournament, live)) || tournament.late_reg_end} date={tournament.date} time={tournament.time} venueAbbr={venue.abbr} venue={tournament.venue} levelMin={tournament.level_duration} reentry={tournament.reentry} />}
              {live && !open && <ClockRow live={live} tournament={tournament} />}
            </>
          )}
        </div>
        <div className={`cal-event-chevron ${open ? 'open' : ''}`} onClick={toggle}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="6 9 12 15 18 9"/>
          </svg>
        </div>

        {/* Expanded detail panel -- animated */}
        <div className={`cal-event-detail-wrap ${open ? 'open' : ''}`} onClick={e => {
          const tag = e.target.tagName;
          if (tag === 'A' || tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT') return;
          if (e.target.closest('.badge-clickable') || e.target.closest('.condition-picker') || e.target.closest('.cal-action-row') || e.target.closest('.admin-edit-panel') || e.target.closest('.travel-item')) return;
          if (!detail) setOpen(false);
        }}>
          <div className="cal-event-detail-inner">
            <div className="cal-event-detail">
              {tournament.venue === 'Personal' ? (
                <>
                  {/* A Travel Day's own flights, stays and cars, its owner's only; a Day Off has nothing to add.
                      Read-only (a friend's or a shared schedule) shows one line: what is planned is private. */}
                  {tournament.event_name === 'Travel Day' && !readOnly ? (
                    <TravelDetails tournament={tournament} onItems={setTravelItems}
                      onRemove={() => onToggle(tournament.id)}
                      onNotes={onUpdatePersonalEvent ? (notes) => onUpdatePersonalEvent(tournament.id, notes) : undefined} />
                  ) : readOnly ? (
                    <p className="cal-personal-line"><span>{tournament.event_name === 'Travel Day' ? 'Traveling, no tournaments planned' : 'A day off, no tournaments planned'}</span></p>
                  ) : (
                    <div className="cal-action-row">
                      <button className="cal-action-btn remove" onClick={() => onToggle(tournament.id)}>
                        <span className="cal-action-icon"><Icon.x /></span>
                        <span className="cal-action-label">Remove</span>
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="cal-detail-badges">
                    <div className="cal-badges-left">
                      {/* The event-number pill leads this row, in the strip colour. Back here
                          on the owner's call (2026-10-08) after a few minutes on the title line.
                          Rendered only when shortEventNumber finds a real number: most online
                          rooms publish none. */}
                      {shortEventNumber(tournament.event_number) && (
                        <span className="badge badge-event"
                              style={{ background: stripColor, color: badgeTextColor }}>
                          #{shortEventNumber(tournament.event_number)}
                        </span>
                      )}
                      {/* The game, by name: one label whatever the shape — "NLH", "HORSE",
                          "9-Game Mix". A mix whose games are known is a toggle that lists them
                          below (the rake pill's pattern), rather than every game inline: nine
                          or twenty-one labels wrapped the left half over four ragged lines. */}
                      {game && (game.games.length > 0 ? (
                        <button type="button" className="cal-meta-line cal-game-mix"
                          aria-expanded={showMixGames}
                          onClick={e => { e.stopPropagation(); setShowMixGames(v => !v); }}>
                          {game.label} {showMixGames ? '▾' : '▸'}
                        </button>
                      ) : (
                        <span className="cal-meta-line">{game.label}</span>
                      ))}
                    </div>
                    <div className="cal-badges-right">
                      {tournament.rake_pct != null && tournament.rake_pct > 0 && (
                        <span
                          className={`badge badge-rake badge-clickable ${tournament.rake_pct <= 8 ? 'rake-low' : tournament.rake_pct <= 13 ? 'rake-mid' : 'rake-high'}`}
                          style={{cursor:'pointer'}}
                          onClick={e => { e.stopPropagation(); setShowRakeBreakdown(v => !v); }}
                        >
                          {tournament.rake_pct}% rake{' '}
                          {/* The caret as a drawn triangle, not \u25B8/\u25BE: the glyph's blank side bearing put the
                              label's ink 1.1px left of the pill's centre (check:controls). Its box is its ink. */}
                          <svg className={'badge-rake-caret' + (showRakeBreakdown ? ' is-open' : '')} viewBox={showRakeBreakdown ? '0 0 6 3.6' : '0 0 3.6 6'} aria-hidden="true">
                            <path d={showRakeBreakdown ? 'M0 0 H6 L3 3.6 Z' : 'M0 0 V6 L3.6 3 Z'} fill="currentColor" />
                          </svg>
                        </span>
                      )}
                    </div>
                  </div>

                  {showMixGames && game && game.games.length > 0 && (
                    <div className="cal-mix-games" aria-label={`${game.label} games`}>
                      {game.games.map(g => <span key={g} className={`cal-mix-game${g.length > 12 ? " wide" : ""}`}>{g}</span>)}
                    </div>
                  )}

                  <div className="cal-detail-grid">
                    {tournament.starting_chips && (
                      <div className="cal-detail-item">
                        <span className="cal-detail-label">Starting Chips</span>
                        <span className="cal-detail-value">{Number(tournament.starting_chips).toLocaleString()}</span>
                      </div>
                    )}
                    {tournament.level_duration && (
                      <div className="cal-detail-item">
                        <span className="cal-detail-label">Levels</span>
                        <span className="cal-detail-value">{tournament.level_duration} min</span>
                      </div>
                    )}
                    {tournament.venue !== 'Personal' && (
                      <div className="cal-detail-item">
                        <span className="cal-detail-label">Re-entry</span>
                        <span className="cal-detail-value">{isFreezeout(tournament.reentry) ? 'Freezeout' : getMaxEntries(tournament.reentry) >= 99 && !/unlimited/i.test(tournament.reentry || '') ? 'Unlimited' : tournament.reentry}</span>
                      </div>
                    )}
                    {tournament.late_reg && (
                      <div className="cal-detail-item">
                        <span className="cal-detail-label">Late Reg</span>
                        <span className="cal-detail-value">{tournament.late_reg}</span>
                      </div>
                    )}
                    {/* Derived, not stored. This line is the per-entry split of the
                        buy-in -- it sits beside House Fee and Staff Fee and adds up to
                        the entry -- whereas prize_pool is the advertised GUARANTEE the
                        collapsed row prints as "GTD". Reading the guarantee column here
                        is what let the two meanings share one field, and a $600 event
                        ended up advertising a $504 guarantee. buyin - rake_dollars is
                        exactly this number and cannot drift from the rake beside it. */}
                    {showRakeBreakdown && tournament.buyin > 0 && tournament.rake_dollars > 0 && (
                      <div className="cal-detail-item">
                        <span className="cal-detail-label">Prize Pool</span>
                        <span className="cal-detail-value">{currencySymbol(tournament.venue, tournament.currency)}{(Number(tournament.buyin) - Number(tournament.rake_dollars)).toLocaleString()}</span>
                      </div>
                    )}
                    {showRakeBreakdown && tournament.house_fee > 0 && (
                      <div className="cal-detail-item">
                        <span className="cal-detail-label">House Fee</span>
                        <span className="cal-detail-value">{currencySymbol(tournament.venue, tournament.currency)}{Number(tournament.house_fee).toLocaleString()}</span>
                      </div>
                    )}
                    {showRakeBreakdown && tournament.opt_add_on > 0 && (
                      <div className="cal-detail-item">
                        <span className="cal-detail-label">Staff Fee</span>
                        <span className="cal-detail-value">{currencySymbol(tournament.venue, tournament.currency)}{Number(tournament.opt_add_on).toLocaleString()}</span>
                      </div>
                    )}
                  </div>

                  {conditions && conditions.length > 0 && (
                    <div style={{display:'flex', columnGap:'var(--gu)', rowGap:'var(--subrow)', flexWrap:'wrap'}}>
                      {conditions.map((c, ci) => (
                        <span key={ci} className="badge badge-condition snap-g">
                          {formatConditionBadge(c, allTournaments, tournament)}
                        </span>
                      ))}
                    </div>
                  )}

                  {tournament.notes && (
                    <div className="cal-detail-notes-cell" ref={notesCellRef}>
                      <p className="cal-detail-notes">{tournament.notes}</p>
                    </div>
                  )}

                  {/* Same source as the collapsed card's mini bar: the room's live clock first,
                      then the stored late_reg_end. Reading only late_reg_end, an event whose
                      close came from the clock alone lost its bar the moment it was expanded. */}
                  <LateRegBar completed={completed} lateRegEnd={(live && clockRegEnd(tournament, live)) || tournament.late_reg_end} date={tournament.date} time={tournament.time} venueAbbr={venue.abbr} venue={tournament.venue} levelMin={tournament.level_duration} reentry={tournament.reentry} />
                  {live && open && <ClockRow live={live} tournament={tournament} />}
                  {live && open && !lateRegOver(tournament, live) && <GuaranteeRow tournament={tournament} live={live} />}
                  {open && allTournaments && <FlightCompareButton tournament={tournament} allTournaments={allTournaments} scheduleIds={scheduleIds} onToggle={onToggle} onSetCondition={onSetCondition} />}

                  {buddyEvents && buddyEvents[tournament.id] && buddyEvents[tournament.id].length > 0 && (
                    <BuddyAvatarRow buddies={buddyEvents[tournament.id]}
                      onBuddyClick={isInSchedule && onBuddySwap ? (buddy) => onBuddySwap(buddy, tournament) : undefined} />
                  )}

                  {/* The WSOP.com bracelet structure pages are keyed by bracelet event number, so
                      this link is ONLY valid for a real bracelet event. Gating it on abbr==='WSOP'
                      was wrong: deriveVenueInfo shortens "WSOP Circuit \u2026" and "WSOP Paradise \u2026" to
                      abbr "WSOP" too, so a circuit ring event built a bogus bracelet URL from its
                      own event number. isBraceletEvent already excludes circuit/paradise/rings. */}
                  {summerSheet && (
                    <div className="cal-structure-cell">
                      <a
                        href={summerSheet}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="cal-structure-link"
                      >
                        View Structure Sheet {'\u2197'}
                      </a>
                    </div>
                  )}
                  {!summerSheet && tournament.structure_sheet_path && (() => {
                    // structure_sheet_path may be:
                    //   'schedule-docs/Aria/structures/$X NLH \u2026pdf'                              (per-event PDF on our server)
                    //   'schedule-docs/Wynn Las Vegas/structures/Wynn_Summer_Classic.pdf#page=12' (bundled PDF + page)
                    //   'https://www.venetianlasvegas.com/.../structures/dscps_2026-structure_3.pdf'  (off-site CDN PDF)
                    // For off-site URLs (http/https), use as-is. For our
                    // schedule-docs paths, map to the served API route and
                    // URL-encode each segment so spaces / $ / ( ) / commas
                    // survive routing. The #page=N fragment passes through
                    // unencoded so the browser jumps to the right page.
                    const raw = String(tournament.structure_sheet_path);
                    let url;
                    if (/^https?:\/\//i.test(raw)) {
                      url = raw;
                    } else {
                      const hashIdx = raw.indexOf('#');
                      const pathPart = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
                      const fragPart = hashIdx >= 0 ? raw.slice(hashIdx) : '';
                      const parts = pathPart.split('/');
                      if (parts.length < 4 || parts[0] !== 'schedule-docs') return null;
                      url = `${API_URL}/schedule-docs/${encodeURIComponent(parts[1])}/${encodeURIComponent(parts[2])}/${encodeURIComponent(parts.slice(3).join('/'))}${fragPart}`;
                    }
                    return (
                      <div className="cal-structure-cell">
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="cal-structure-link"
                        >
                          View Structure Sheet {'\u2197'}
                        </a>
                      </div>
                    );
                  })()}

                  {/* Add to Google Calendar (owner, 2026-11-19): Google's new-event page filled in, in the room's own
                      time and zone, ending when late reg closes (else 8 hours), as the calendar feed does. Upcoming
                      events only. */}
                  {(() => {
                    const day = normaliseDate(tournament.date);
                    if (!day || day < getToday()) return null;
                    const sym = currencySymbol(tournament.venue, tournament.currency);
                    const url = googleCalendarUrl({ ...tournament, date: day }, {
                      zone: getVenueTimezone(tournament.venue),
                      number: shortEventNumber(tournament.event_number),
                      money: (n) => `${sym}${Number(n).toLocaleString()}`,
                    });
                    return url && (
                      <div className="cal-structure-cell">
                        <a href={url} target="_blank" rel="noopener noreferrer" className="cal-structure-link cal-gcal-link">
                          Add to Google Calendar {'\u2197'}
                        </a>
                      </div>
                    );
                  })()}

                  {/* Admin edit panel */}
                  {isAdmin && editing && (() => {
                    const f = { ...tournament, ...editFields };
                    // The server's own ownership test (source_pdf === 'mtt-feed'), applied client
                    // side. Feed rows are re-UPSERTed hourly, which is why they behave differently.
                    const feedOwned = tournament.source_pdf === 'mtt-feed';
                    const overridden = new Set(tournament.overridden_fields || []);
                    // venue and event_number are the feed's match key. Editing them does not get
                    // reverted — it makes the feed stop recognising the row — so they are shown as
                    // text rather than offered and refused. The server 409s as the backstop.
                    const locked = key => feedOwned && (key === 'venue' || key === 'event_number');
                    const clearFieldError = key => setFieldErrors(prev => {
                      if (!prev[key]) return prev;
                      const next = { ...prev }; delete next[key]; return next;
                    });
                    const inputStyle = key => ({
                      width:'100%', fontSize:'calc(var(--gu) * 1.222)', padding:'calc(var(--subrow) * 0.5) calc(var(--subrow) * 1)', borderRadius:'calc(var(--subrow) * 0.75)',
                      // Inline rather than a CSS class: the base border is inline too, so a class
                      // would lose the specificity fight and silently do nothing.
                      border:`var(--bw-hair) solid ${fieldErrors[key] ? '#ef4444' : 'var(--border)'}`,
                      background:'var(--surface)', color:'var(--text)',
                    });
                    const field = (label, key, type) => (
                      <div className="cal-detail-item" key={key}>
                        <span className="cal-detail-label">
                          {label}
                          {overridden.has(key) && (
                            <span className="badge badge-override"
                              title="Pinned by an admin edit — survives the feed's hourly sync">override</span>
                          )}
                        </span>
                        {locked(key) ? (
                          <span className="cal-detail-value" title="Set by the feed — this is how the watcher identifies the event">
                            {f[key] || '—'}
                          </span>
                        ) : type === 'select-category' ? (
                          <select value={f[key] || ''}
                            onChange={e => { clearFieldError(key); setEditFields(p => ({...p, [key]: e.target.value})); }}
                            // A 3r face with its value centred in it: appearance none (the native
                            // menulist set the value ~1.7px low) and the caret drawn, as .hs-input's.
                            style={{fontSize:'calc(var(--gu) * 1.222)', height:'calc(var(--subrow) * 3)', boxSizing:'border-box', margin:0, padding:'0 calc(var(--gu) * 2) 0 calc(var(--subrow) * 1)', borderRadius:'calc(var(--subrow) * 0.75)', border:`var(--bw-hair) solid ${fieldErrors[key] ? '#ef4444' : 'var(--border)'}`, color:'var(--text)',
                              WebkitAppearance:'none', appearance:'none',
                              backgroundColor:'var(--surface)',
                              backgroundImage:'linear-gradient(45deg, transparent 50%, var(--text-muted) 50%), linear-gradient(135deg, var(--text-muted) 50%, transparent 50%)',
                              backgroundPosition:'calc(100% - var(--gu) * 1.5) 50%, calc(100% - var(--gu)) 50%',
                              backgroundSize:'calc(var(--gu) * 0.5) calc(var(--gu) * 0.5)', backgroundRepeat:'no-repeat'}}>
                            <option value="primary">Primary</option>
                            <option value="side">Side</option>
                          </select>
                        ) : (
                          <input type={type || 'text'} value={f[key] ?? ''} aria-invalid={!!fieldErrors[key]}
                            onChange={e => { clearFieldError(key); setEditFields(p => ({...p, [key]: e.target.value})); }}
                            className="focus-inset" style={inputStyle(key)} />
                        )}
                        {fieldErrors[key] && <div className="admin-field-error">{fieldErrors[key]}</div>}
                      </div>
                    );
                    return (
                      <div className="admin-edit-panel" onClick={e => e.stopPropagation()}>
                        <div className="cp-title admin-edit-title"><span>Admin Edit</span></div>
                        {formError && <div className="admin-field-error">{formError}</div>}
                        <div className="cal-detail-grid">
                          {field('Event Name', 'event_name')}
                          {field('Event #', 'event_number')}
                          {field('Buy-in', 'buyin', 'number')}
                          {field('Game Variant', 'game_variant')}
                          {field('Date', 'date', 'date')}
                          {field('Time', 'time')}
                          {field('Starting Chips', 'starting_chips', 'number')}
                          {field('Level Duration', 'level_duration')}
                          {field('Re-entry', 'reentry')}
                          {field('Late Reg', 'late_reg')}
                          {field('Venue', 'venue')}
                          {field('Category', 'category', 'select-category')}
                          {field('Notes', 'notes')}
                        </div>
                        {feedOwned && (
                          <div className="admin-edit-note">
                            <div><span>Venue and Event # are the feed&rsquo;s match key;</span></div>
                            <div><span>correct them in mtt-series-watcher.</span></div>
                            <div><span>Everything else is pinned here</span></div>
                            <div><span>and survives the hourly sync.</span></div>
                          </div>
                        )}
                        {/* Clear overrides. Deliberately outside the Save/Cancel transaction: like
                            the strip-color picker below it writes immediately, so it must not look
                            like part of the pending edit. */}
                        {overridden.size > 0 && onClearOverrides && (
                          <div>
                            <button className="admin-revert-btn" disabled={saving || clearing} onClick={async () => {
                              const n = overridden.size;
                              const plural = n === 1 ? '' : 's';
                              if (!window.confirm(`Clear ${n} override${plural} on this event?

The feed's own values return at the next hourly sync — your edits stay visible until then.`)) return;
                              setClearing(true);
                              try { await onClearOverrides(tournament.id); }
                              catch (e) { toast.error(e.message); }
                              setClearing(false);
                            }}>
                              {clearing ? 'Clearing…' : `Clear ${overridden.size} override${overridden.size === 1 ? '' : 's'}`}
                            </button>
                          </div>
                        )}
                        {/* Venue strip color picker */}
                        {(() => {
                          const venueInfo = getVenueInfo(tournament.venue, tournament.property);
                          const abbr = venueInfo.abbr;
                          const cssVar = VENUE_BRAND_VAR[abbr] || `--venue-${abbr.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+$/, '')}`;
                          /* <input type=color> takes #rrggbb only. The brand variable can hold
                             another var() or an rgb(), which the input rejects (it showed the raw
                             "var(--v..." text), so resolve it through a probe to a real colour. */
                          const toHex = (css) => {
                            const probe = document.createElement('span');
                            probe.style.color = css;
                            document.body.appendChild(probe);
                            const m = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g);
                            probe.remove();
                            if (!m || m.length < 3) return null;
                            return '#' + m.slice(0, 3).map(v => Math.round(Number(v)).toString(16).padStart(2, '0')).join('');
                          };
                          const currentColor = toHex(`var(${cssVar}, ${stripColor})`) || '#808080';
                          return (
                            <div className="admin-strip-color">
                              <label><span>Strip Color ({abbr})</span></label>
                              <input type="color" defaultValue={currentColor}
                                onChange={async (e) => {
                                  const color = e.target.value;
                                  if (!VENUE_BRAND_VAR[abbr]) VENUE_BRAND_VAR[abbr] = cssVar;
                                  document.documentElement.style.setProperty(cssVar, color);
                                  try {
                                    await fetch(`${API_URL}/venue-colors/${encodeURIComponent(abbr)}`, {
                                      method: 'PUT',
                                      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('token') || sessionStorage.getItem('token')}` },
                                      body: JSON.stringify({ color })
                                    });
                                  } catch (err) { console.error('Failed to save venue color', err); }
                                }}
                                className="admin-strip-swatch" />
                            </div>
                          );
                        })()}
                        <div className="cp-actions">
                          <button className="cp-btn active" disabled={saving} onClick={async () => {
                            if (Object.keys(editFields).length === 0) { setEditing(false); return; }
                            setSaving(true);
                            setFieldErrors({}); setFormError('');
                            try {
                              await onAdminEdit(tournament.id, editFields);
                              setEditing(false);
                              setEditFields({});
                            } catch(e) {
                              // Prefer the server's key→message map; fall back to painting every
                              // named field with the sentence; fall back again to a form-level line
                              // for errors with no field at all (403, network).
                              const fe = Object.keys(e.fieldErrors || {}).length
                                ? e.fieldErrors
                                : Object.fromEntries((e.fields || []).map(k => [k, e.message]));
                              setFieldErrors(fe);
                              if (!Object.keys(fe).length) setFormError(e.message);
                              toast.error(e.message);
                            }
                            setSaving(false);
                          }}>
                            <span>{saving ? 'Saving\u2026' : 'Save'}</span>
                          </button>
                          <button className="cp-btn" disabled={saving}
                            onClick={() => { setEditing(false); setEditFields({}); setFieldErrors({}); setFormError(''); }}>
                            <span>Cancel</span>
                          </button>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Action row */}
                  {!readOnly && (
                    <div className={'cal-action-row' + (isInSchedule ? ' is-saved-row' : '')}>
                      {!isInSchedule && (
                        /* Saving an event is the step the app is for (UX pick 5): while it is not saved,
                           Add is the card's one filled control, inset 1g and 1r in its 6r row. */
                        <button className="cal-action-btn add-cta" onClick={() => onToggle(tournament.id)}>
                          <span className="cal-add-face">
                            <Icon.plus />
                            <span>{isAdmin && onAdminEdit && !editing ? 'Add' : 'Add to My Schedule'}</span>
                          </span>
                        </button>
                      )}
                      {isInSchedule && onSetCondition && (
                        <button
                          className="cal-action-btn condition-btn"
                          onClick={() => setShowConditionUI(prev => !prev)}
                        >
                          <span className="cal-action-icon"><Icon.condition /></span>
                          <span className="cal-action-label">Condition</span>
                        </button>
                      )}
                      {isInSchedule && onToggleAnchor && (
                        <button
                          className={`cal-action-btn anchor-btn ${isAnchor ? 'locked' : ''}`}
                          onClick={() => onToggleAnchor(tournament.id, !isAnchor)}
                        >
                          <span className="cal-action-icon"><Icon.lock /></span>
                          <span className="cal-action-label">Priority</span>
                        </button>
                      )}
                      {isInSchedule && onSetPlannedEntries && !isFreezeout(tournament.reentry) && (() => {
                        const maxE = getMaxEntries(tournament.reentry);
                        const cur = plannedEntries || 1;
                        return (
                          <div className="cal-entries-counter" onClick={e => e.stopPropagation()}>
                            <div className="cal-entries-stepper">
                              <div className="cal-entries-display">
                                <span className={`minus ${cur <= 1 ? 'disabled' : ''}`}><Icon.minus /></span>
                                <span className="value">{cur}</span>
                                <span className={`plus ${cur >= maxE ? 'disabled' : ''}`}><Icon.plus /></span>
                              </div>
                              <div className="cal-entries-overlay">
                                <button
                                  onClick={() => onSetPlannedEntries(tournament.id, Math.max(1, cur - 1))}
                                  disabled={cur <= 1}
                                  aria-label="Decrease entries"
                                />
                                <button
                                  onClick={() => onSetPlannedEntries(tournament.id, Math.min(maxE, cur + 1))}
                                  disabled={cur >= maxE}
                                  aria-label="Increase entries"
                                />
                              </div>
                            </div>
                            <span className="cal-action-label">Max Entries</span>
                          </div>
                        );
                      })()}
                      {isAdmin && onAdminEdit && !editing && (
                        <button
                          className="cal-action-btn"
                          onClick={() => setEditing(true)}
                        >
                          <span className="cal-action-icon"><Icon.pencil /></span>
                          <span className="cal-action-label">Edit</span>
                        </button>
                      )}
                      {/* Remove last and quiet, red only while pressed; App's toast offers Undo (UX pick 22). */}
                      {isInSchedule && (
                        <button className="cal-action-btn remove" onClick={() => onToggle(tournament.id)}>
                          <span className="cal-action-icon"><Icon.x /></span>
                          <span className="cal-action-label">Remove</span>
                        </button>
                      )}
                    </div>
                  )}

                  {showConditionUI && isInSchedule && onSetCondition && (
                    <ConditionPicker
                      tournament={tournament}
                      conditions={conditions || []}
                      allTournaments={allTournaments || []}
                      onSet={(conditionsArr, pub) => { onSetCondition(tournament.id, conditionsArr, pub); setShowConditionUI(false); }}
                      onRemove={() => { onRemoveCondition(tournament.id); setShowConditionUI(false); }}
                      onClose={() => setShowConditionUI(false)}
                      scheduleIds={scheduleIds}
                    />
                  )}
                </>
              )}
            </div>
          </div>
        </div>
        {/* Last in the card, so the remove confirm opens inside its border at the foot (the tab itself is absolute). */}
        {quickAdd && <QuickAdd saved={!!isInSchedule} onToggle={onToggle} id={tournament.id} color={stripColor} />}
      </div>
    </div>
  );
}

// ── Lightweight collapsed-only renderer ──
// Zero hooks, zero context. ScheduleView renders this for rows that
// haven't been expanded yet, swapping in the full CalendarEventRow on
// first tap. Eliminates ~15 hook calls per row on initial mount.
function CalendarEventRowLite({ tournament, isInSchedule, isPast, isAnchor, conditionsJson, conditions, onExpand, onSelect, selected, onToggle, overlap, onSetCondition }) {
  // The full row's toggle, for a row not yet swapped in: on the phone (no onSelect) a tap asks the
  // view to swap in the full row, which mounts open and lands; on desktop it selects the row into
  // the right pane and lands the same way from the click (landRow), or, already selected, closes
  // its details without moving, as the full row does.
  const expand = (e) => {
    if (!onSelect) { tappedOpen.set(tournament.id, Date.now()); if (onExpand) onExpand(e); return; }
    if (selected) { onSelect(null); return; }
    landRow(e.currentTarget);
    onSelect(tournament.id);
  };
  const venue = getVenueInfo(tournament.venue, tournament.property);
  const venueClass = getVenueClass(tournament);
  const stripColor = getVenueBrandColor(venue.abbr);
  // Opaque, not 0.85. The venue palette is tuned so WHITE text clears 4.5:1
  // on every swatch; the alpha cost ~0.6:1 and bought nothing, and because it
  // was set inline it silently beat the stylesheet rule that removed it.
  const stripTextColor = '#ffffff'; // venue strip is always white (see the full row)
  const bracelet = isBraceletEvent(tournament);
  const isBounty = /bounty|mystery millions/i.test(tournament.event_name);
  const isSat = !!tournament.is_satellite;
  const isRestart = !!tournament.is_restart;
  const ringEvent = isRingEvent(tournament);
  const tzAbbr = getVenueTzAbbr(tournament.venue, tournament.date);
  const timeLabel = /^\s*tbd\s*$/i.test(tournament.time || '') ? 'Time TBD' : (tournament.time || '—') + (tzAbbr ? ' ' + tzAbbr : '');
  let hasConditions = false;
  if (conditions && conditions.length > 0) {
    hasConditions = true;
  } else if (conditionsJson) {
    try { const c = JSON.parse(conditionsJson); hasConditions = Array.isArray(c) && c.length > 0; } catch {}
  }
  const quickAdd = !isPast && !tournament.clock_ended_at && !!onToggle && tournament.venue !== 'Personal';
  const rowClasses = [
    'cal-event-row',
    quickAdd ? 'has-quick-add' : '',
    isInSchedule ? 'saved' : '',
    isInSchedule && normaliseDate(tournament.date) === getToday() ? 'is-today' : '',
    tournament.venue === 'Personal' ? 'is-personal' : '',
    isTravelDay(tournament) ? 'is-travel' : '',
    isAnchor ? 'anchor' : (hasConditions ? 'conditional' : ''),
    venueClass,
    bracelet ? 'bracelet' : '',
    selected ? 'is-selected' : '',
    tournament.clock_ended_at ? 'completed' : (isPast ? 'past' : ''),
  ].filter(Boolean).join(' ');
  return (
    <div className={rowClasses} data-tid={tournament.id} style={isInSchedule && isAnchor ? {'--anchor-color': stripColor} : undefined}>
      <div
        className={`cal-venue-strip venue-strip-${venue.abbr.toLowerCase().replace(/\s+/g, '-')}`}
        style={{ background: stripColor, '--strip-bg': stripColor, color: stripTextColor, cursor: 'pointer' }}
        {...venueStripProps(tournament, expand)}
      ><StripLabel text={getStripAbbr(venue.abbr)} long={venue.longName || venue.abbr} /></div>
      <div className="cal-event-row-content" style={isInSchedule ? {'--card-outline': hasConditions ? (venue.abbr === 'WSOP' ? 'var(--venue-wsop-cond)' : stripColor) : stripColor} : undefined}>
        <div className="cal-event-bar" onClick={expand} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); expand(e); } }}>
          {isTravelDay(tournament) ? (
            <PersonalHead t={tournament} />
          ) : tournament.venue === 'Personal' ? (
            <PersonalBand t={tournament} />
          ) : (
            <>
              <div className="cal-bar-row1">
                <span className="cal-event-time">{timeLabel}</span>
                <SwissLines name={tournament.event_name} time={timeLabel} />
                <span className="cal-event-money">
                  <span className="cal-event-buyin">{currencySymbol(tournament.venue, tournament.currency)}{Number(tournament.buyin).toLocaleString()}</span>
                  {Number(tournament.prize_pool) > 0 && (
                    <span className="cal-event-gtd">{formatGuarantee(tournament.prize_pool, tournament.venue)}</span>
                  )}
                </span>
              </div>
              <div className="cal-bar-row2">
                <span className="cal-event-name">{formatEventName(tournament.event_name, isDaily(tournament))}</span>
                {(isBounty || isSat || isRestart || bracelet || ringEvent) && (
                  <span className="cal-accolades">
                    {isBounty && !isSat && <span className="cal-bounty-icon"><Icon.crosshairs /></span>}
                    {isSat && <span className="cal-bounty-icon"><Icon.satellite /></span>}
                    {isRestart && <span className="cal-bounty-icon"><Icon.restart /></span>}
                    {bracelet && <span className="cal-bracelet-icon"><Icon.bracelet /></span>}
                    {ringEvent && <span className="cal-ring-icon"><Icon.ring /></span>}
                  </span>
                )}
              </div>
              {overlap && <OverlapLine overlap={overlap} id={tournament.id} onSetCondition={onSetCondition} />}
            </>
          )}
        </div>
        <div className="cal-event-chevron" onClick={expand} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); expand(e); } }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="6 9 12 15 18 9"/>
          </svg>
        </div>
        {quickAdd && <QuickAdd saved={!!isInSchedule} onToggle={onToggle} id={tournament.id} color={stripColor} />}
      </div>
    </div>
  );
}

const CalendarEventRow = React.memo(CalendarEventRow_, (prev, next) => {
  // Check props that actually affect the collapsed row render.
  // Skip allTournaments (large, only used when expanded).
  if (prev.tournament !== next.tournament) return false;
  if (prev.isInSchedule !== next.isInSchedule) return false;
  if (prev.isPast !== next.isPast) return false;
  if (prev.overlap !== next.overlap) return false;
  if (prev.isAnchor !== next.isAnchor) return false;
  if (prev.plannedEntries !== next.plannedEntries) return false;
  if (prev.conditionsJson !== next.conditionsJson) return false;
  if (prev.showMiniLateReg !== next.showMiniLateReg) return false;
  if (prev.readOnly !== next.readOnly) return false;
  if (prev.isAdmin !== next.isAdmin) return false;
  // Desktop selection (docs/desktop-layout.md).
  if (prev.selected !== next.selected || prev.detail !== next.detail || !prev.onSelect !== !next.onSelect) return false;
  // focusEventId: only re-render if focus state changed for THIS row
  if ((prev.focusEventId === prev.tournament.id) !== (next.focusEventId === next.tournament.id)) return false;
  // buddyEvents: only check this tournament's entry
  if (prev.buddyEvents?.[prev.tournament.id] !== next.buddyEvents?.[next.tournament.id]) return false;
  // scheduleIds: used for condition picker, check reference
  if (prev.scheduleIds !== next.scheduleIds) return false;
  // Callbacks are all useCallback in App.jsx — stable references, skip check.
  // allTournaments: only used in expanded state, skip.
  return true;
});
/* A Travel Day is a full card, closed as well as open (owner, 2026-12-01: "travel day should get a full normal card"):
   strip, outline and chevron like an event's. A Day Off stays the band below. */
const isTravelDay = (t) => !!t && t.venue === 'Personal' && t.event_name === 'Travel Day';
/* A Personal day's card head (owner, 2026-11-27: "make it look more like a regular event card"; "no emojis, ever"): its
   times where an event's start is ("8:00 AM → 11:00 AM", else "All day"), the day in the event name's face, and
   under it, as a flight's stage line, the way the day's flights go ("PHL → LAS", once the open card has read
   them) or a note that is not the picker's times. */
function PersonalHead({ t, travelItems = null }) {
  const times = t.event_name === 'Travel Day' ? timesOf(t.notes) : null;
  const note = !times && t.event_name === 'Travel Day' ? (t.notes || '').trim() : '';
  const stage = routeOf(travelItems) || note;
  return (
    <>
      <div className="cal-bar-row1">
        <span className="cal-event-time">{times ? `${times.depart} → ${times.arrive}` : 'All day'}</span>
      </div>
      <div className="cal-bar-row2">
        <span className="cal-event-name">
          {stage ? <><span className="cal-event-base">{t.event_name}</span><span className="cal-event-stage">{stage}</span></> : t.event_name}
        </span>
      </div>
    </>
  );
}
/* A Personal day, closed, is a band across the list like a payment on the backer pages (owner, 2026-11-13;
   BackerPage PaymentCard, .bp-payband): 4r on --surface2, no strip, no outline. A Travel Day saved from the
   picker ("Depart 8:00 AM → Arrive 2:00 PM") reads departure | Travel Day | → arrival, the payment's
   date | who | amount; any other note follows the name. Tapping it still opens the card, to edit or remove. */
const TRAVEL_NOTES = /^Depart\s+(.+?)\s*→\s*Arrive\s+(.+)$/;
function PersonalBand({ t }) {
  const m = t.event_name === 'Travel Day' && TRAVEL_NOTES.exec(t.notes || '');
  const note = m ? '' : (t.notes || '').trim();
  return (
    <div className="cal-personal-band">
      {m && <span className="cal-band-cell cal-band-when">{m[1]}</span>}
      <span className="cal-band-cell cal-band-what">{t.event_name}{note && <span className="cal-band-note"> · {note}</span>}</span>
      {m && <span className="cal-band-cell cal-band-end">{'→ ' + m[2]}</span>}
    </div>
  );
}

export { CalendarEventRowLite };
export default CalendarEventRow;
