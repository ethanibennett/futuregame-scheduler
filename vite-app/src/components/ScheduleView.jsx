import React, { useState, useEffect, useMemo, useCallback, useRef, useLayoutEffect, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icon.jsx';
import Avatar from './Avatar.jsx';
import DateBreak from './DateBreak.jsx';
import CalendarEventRow, { CalendarEventRowLite } from './CalendarEventRow.jsx';
import SwipeToRemove from './SwipeToRemove.jsx';
// The export sheet loads when it is opened (2026-10-15), not with the Schedule.
const ScheduleExportModal = lazy(() => import('./ScheduleExportModal.jsx'));
import { FirstRun } from './EmptyState.jsx';
import ScheduleSwitch from './ScheduleSwitch.jsx';
import SavedChangesCard from './SavedChangesCard.jsx';
import TripBudgetCard, { tripRuns } from './TripBudgetCard.jsx';
import { normaliseDate, getToday, parseTournamentTime, detectConflicts, lateRegCloseOf, extractConditions, getVenueInfo, getVenueCoords, isOnline } from '../utils/utils.js';
import { suggestTravelDay } from '../utils/travel-suggest.js';
import { tripBreaks, homeTravelDays } from '../utils/trip-runs.js';
import { readLocalLocation } from '../utils/location-prefs.js';
import { useToast } from '../contexts/ToastContext.jsx';
import { detectOverlaps } from '../utils/overlaps.js';
import { clockAskable } from '../utils/live-clocks.js';
import { useDisplayName } from '../contexts/DisplayNameContext.jsx';
import { landOn } from '../utils/land-on.js';
import ScheduleLine, { ScheduleViewSwitch, useMineView } from './ScheduleLines.jsx';

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

// The series a Travel Day home has been added after (homeTravelDays' keys), so each is added once on this device and
// one the player removes stays removed; and the ones being added now, which both My Schedules (phone and desktop) see.
const AUTO_TRAVEL_KEY = 'autoTravelDays';
const autoTravelInFlight = new Set();
function autoTravelDone() {
  try { return new Set(JSON.parse(localStorage.getItem(AUTO_TRAVEL_KEY) || '[]')); } catch (e) { return new Set(); }
}
function rememberAutoTravel(key) {
  try { localStorage.setItem(AUTO_TRAVEL_KEY, JSON.stringify([...autoTravelDone(), key].slice(-200))); } catch (e) { /* private mode */ }
}

// ── Travel Day Picker ──
// suggestion: the move the schedule implies (utils/travel-suggest.js; UX pick 33), so Save is ready.
function TravelDayPicker({ onSave, onCancel, suggestion = null }) {
  const sg = suggestion;
  const [date, setDate] = useState(sg ? sg.date : '');
  const [depHour, setDepHour] = useState(sg ? sg.depart.hour : 8);
  const [depMinute, setDepMinute] = useState(sg ? sg.depart.minute : 0);
  const [depAmPm, setDepAmPm] = useState(sg ? sg.depart.amPm : 'AM');
  const [arrHour, setArrHour] = useState(sg ? sg.arrive.hour : 2);
  const [arrMinute, setArrMinute] = useState(sg ? sg.arrive.minute : 0);
  const [arrAmPm, setArrAmPm] = useState(sg ? sg.arrive.amPm : 'PM');
  const dateRef = useRef(null);

  const hours = [1,2,3,4,5,6,7,8,9,10,11,12];
  const minutes = [0, 15, 30, 45];
  const fmtTime = (h, m, ap) => `${h}:${String(m).padStart(2,'0')} ${ap}`;

  const handleSave = () => {
    if (!date) return;
    const notes = `Depart ${fmtTime(depHour, depMinute, depAmPm)} → Arrive ${fmtTime(arrHour, arrMinute, arrAmPm)}`;
    onSave(date, notes);
  };

  // The picker on the grid (pills-and-buttons rule): every select and button box is whole g by
  // whole r on grid lines, so the form is too — 2r / 1g padding, its outline an inset ring that
  // takes no room, and every row a whole number of r. Selects 4r tall: 4g (hour, minute), 5g
  // (AM/PM), with the ":" in a 1g cell, so one time is 15g and two plus the arrow's 3g fill the
  // phone's 33g. A select's value is centred in it by the select itself (padding 0).
  const selectStyle = {
    padding: 0, fontSize: 'calc(var(--gu) * 1.252)', borderRadius: 'calc(var(--subrow) * 0.75)',
    border: 'var(--bw-hair) solid var(--border)', background: 'var(--surface)',
    color: 'var(--text)', cursor: 'pointer',
    WebkitAppearance: 'none', MozAppearance: 'none', appearance: 'none',
    textAlign: 'center', boxSizing: 'border-box', margin: 0,
    width: 'calc(var(--gu) * 4)', height: 'calc(var(--subrow) * 4)', flex: '0 0 auto'
  };
  const labelStyle = {fontSize:'calc(var(--gu) * 1.060)', color:'var(--text-muted)', lineHeight:'calc(var(--subrow) * 2)', fontWeight: 'var(--fw-bold)'};

  const TimeSelector = ({ hour, minute, amPm, onHour, onMinute, onAmPm, label }) => (
    <div>
      <div style={labelStyle}>{label}</div>
      <div style={{display:'flex', gap:0, alignItems:'center'}}>
        <select value={hour} onChange={e => onHour(Number(e.target.value))} className="focus-inset" style={selectStyle}>
          {hours.map(h => <option key={h} value={h}>{h}</option>)}
        </select>
        <span style={{color:'var(--text-muted)', fontWeight:700, width:'var(--gu)', textAlign:'center', flex:'0 0 auto'}}>:</span>
        <select value={minute} onChange={e => onMinute(Number(e.target.value))} className="focus-inset" style={selectStyle}>
          {minutes.map(m => <option key={m} value={m}>{String(m).padStart(2,'0')}</option>)}
        </select>
        <select value={amPm} onChange={e => onAmPm(e.target.value)} className="focus-inset" style={{...selectStyle, width:'calc(var(--gu) * 5)', marginLeft:'var(--gu)'}}>
          <option value="AM">AM</option>
          <option value="PM">PM</option>
        </select>
      </div>
    </div>
  );

  return (
    <div style={{
      background: 'var(--surface)', border: 0, boxShadow: 'inset 0 0 0 var(--bw-hair) var(--border)',
      borderRadius: 'calc(var(--subrow) * 1.25)', padding: 'calc(var(--subrow) * 2) var(--gu)', marginBottom: 'calc(var(--subrow) * 2)'
    }}>
      {/* No emoji (owner, 2026-11-27: "no emojis, ever"): the title alone. Flights, a hotel and a car are added
          to the day once it is saved, from its open card (TravelDetails). */}
      <div style={{display:'flex', alignItems:'center', height:'calc(var(--subrow) * 3)', marginBottom:'var(--subrow)'}}>
        <span style={{fontWeight:700, fontSize:'calc(var(--gu) * 1.296)', color:'var(--text)'}}>Add Travel Day</span>
      </div>
      {sg && sg.date === date && <div className="travel-suggest-note">{sg.note}</div>}
      <div style={{marginBottom:'calc(var(--subrow) * 2)'}}>
        <div style={labelStyle}>Date</div>
        <input ref={dateRef} type="date" className="focus-inset" value={date} onChange={e => setDate(e.target.value)}
          // iOS WKWebView frequently fails to open the native date picker
          // for `<input type="date">` inside a fixed-position overlay. Force
          // it with showPicker() — the click handler still counts as a user
          // gesture, and onMouseDown beats the focus race on iOS 17+.
          onMouseDown={e => { try { e.currentTarget.showPicker?.(); } catch {} }}
          onClick={e => { try { e.currentTarget.showPicker?.(); } catch {} }}
          style={{
            padding:'0 calc(var(--subrow) * 1.25)', fontSize:'calc(var(--gu) * 1.252)', borderRadius:'calc(var(--subrow) * 0.75)',
            border:'var(--bw-hair) solid var(--border)', background:'var(--surface)',
            color:'var(--text)', width:'100%', boxSizing:'border-box',
            height:'calc(var(--subrow) * 4)', margin:0
          }}
        />
      </div>
      <div style={{display:'flex', columnGap:'var(--gu)', rowGap:'var(--subrow)', marginBottom:'calc(var(--subrow) * 2)', flexWrap:'wrap'}}>
        <TimeSelector label="DEPART" hour={depHour} minute={depMinute} amPm={depAmPm}
          onHour={setDepHour} onMinute={setDepMinute} onAmPm={setDepAmPm} />
        <div style={{display:'flex', alignItems:'center', justifyContent:'center', alignSelf:'flex-end', width:'var(--gu)', height:'calc(var(--subrow) * 4)'}}>
          <span style={{color:'var(--text-muted)', fontSize:'calc(var(--gu) * 1.325)', lineHeight:1}}>&rarr;</span>
        </div>
        <TimeSelector label="ARRIVE" hour={arrHour} minute={arrMinute} amPm={arrAmPm}
          onHour={setArrHour} onMinute={setArrMinute} onAmPm={setArrAmPm} />
      </div>
      <div style={{display:'flex', gap:'var(--gu)', justifyContent:'flex-end'}}>
        <button className="btn btn-ghost btn-sm" onClick={onCancel}
          style={{fontSize:'calc(var(--gu) * 1.178)', width:'calc(var(--gu) * 7)', padding:0}}>Cancel</button>
        <button className="btn btn-sm" onClick={handleSave}
          style={{
            fontSize:'calc(var(--gu) * 1.178)', background:'var(--accent)', color:'#fff',
            border:'none', borderRadius:'calc(var(--subrow) * 0.75)', padding:0, width:'calc(var(--gu) * 6)', cursor:'pointer',
            opacity: date ? 1 : 0.4
          }}
          disabled={!date}>Save</button>
      </div>
    </div>
  );
}


export default function ScheduleView({
  mySchedule, onToggle, pendingIncoming,
  onAcceptRequest, onRejectRequest, onSetCondition, onRemoveCondition,
  allTournaments, onToggleAnchor, onSetPlannedEntries,
  onAddPersonalEvent, onUpdatePersonalEvent,
  buddyEvents, onBuddySwap, isAdmin, onAdminEdit, onClearOverrides,
  onNavigate, focusTournamentId, onFocusConsumed,
  // The Schedule tab's view switch, on the phone (UX picks 20, 95).
  onSwitchView, mineCount = 0,
  // Desktop only (docs/desktop-layout.md): rows select into the detail pane.
  onSelectEvent, selectedEventId,
  // The Features' My Schedule blocks (2026-11-11): the calendar feed (1), changed events (4), trip budgets (5).
  token = null, isGuestView = false,
  // An account's own schedule: a Travel Day is added after each series away from home (2026-11-29).
  autoTravel = false,
}) {
  // The scroll container is whatever pane this view is mounted in: the phone's
  // .content-area, or a desktop pane's .dk-scroll. Resolved from the view's own
  // root, so two scrollers on one page never answer for each other.
  const rootRef = useRef(null);
  const scroller = () => (rootRef.current && rootRef.current.closest('.content-area, .dk-scroll')) || document.querySelector('.content-area');
  const displayName = useDisplayName();
  // From today on (2026-11-30: the banner counted days already played, "7 events clash · 30 Nov, 2 Dec and 4 Dec" on 3 Dec,
  // after results were logged for events that had run side by side).
  const { conflicts, expectedConflicts } = useMemo(() => {
    const today = getToday();
    return detectConflicts((mySchedule || []).filter((t) => (normaliseDate(t.date) || today) >= today));
  }, [mySchedule]);
  // The clash line's days ("12, 14 and 20 Nov") and the rule that colours the clashing starts (57).
  const clashDays = useMemo(() => {
    const days = [...new Set((mySchedule || []).filter(t => conflicts.has(t.id)).map(t => normaliseDate(t.date)).filter(Boolean))].sort();
    if (!days.length) return '';
    const fmt = (d) => { const x = new Date(d + 'T12:00:00'); return { day: x.getDate(), mon: x.toLocaleDateString('en-US', { month: 'short' }) }; };
    const parts = days.slice(0, 6).map(fmt);
    const sameMonth = parts.every(p => p.mon === parts[0].mon);
    const list = sameMonth ? parts.map(p => String(p.day)) : parts.map(p => `${p.day} ${p.mon}`);
    const joined = list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1] : list[0];
    return (sameMonth ? `${joined} ${parts[0].mon}` : joined) + (days.length > 6 ? ' …' : '');
  }, [mySchedule, conflicts]);
  // Saved events that moved (Features 4): their cards carry a "Moved" tag until the change is seen.
  const [changedIds, setChangedIds] = useState(() => new Set());
  const movedCss = useMemo(() => (changedIds.size
    ? [...changedIds].map(id => `.schedule-clash-scope [data-tid="${String(id).replace(/"/g, '')}"] .cal-event-time::after`).join(',') + '{content:"Moved";margin-left:calc(var(--gu) * 0.5);padding:0 calc(var(--gu) * 0.5);border-radius:var(--radius-xs);background:var(--warn-bg);color:var(--warn);font-size:var(--fs-2xs);font-weight:var(--fw-bold)}'
    : ''), [changedIds]);
  const clashCss = useMemo(() => (conflicts.size
    ? [...conflicts].map(id => `.schedule-clash-scope [data-tid="${String(id).replace(/"/g, '')}"] :is(.cal-event-time, .sched-line-time)`).join(',') + '{color:var(--warn)}'
    : ''), [conflicts]);
  // Desktop's empty My Schedule (App improvements 55): its action brings the list beside it to today and puts
  // focus on today's first card (on the phone it opens the Schedule as before).
  const showTodayInList = useCallback(() => {
    const day = document.querySelector('.dk-pane-main [data-today-scroll]') || document.querySelector('[data-today-scroll]');
    if (!day) return;
    day.scrollIntoView({ block: 'start' });
    const bar = day.querySelector('.cal-event-bar');
    if (bar) bar.focus({ preventScroll: true });
  }, []);
  const nextClash = useCallback(() => {
    const rows = [...document.querySelectorAll('.schedule-clash-scope [data-tid]')].filter(el => conflicts.has(Number(el.getAttribute('data-tid'))) || conflicts.has(el.getAttribute('data-tid')));
    if (!rows.length) return;
    const head = schedHeaderRef.current ? schedHeaderRef.current.getBoundingClientRect().bottom : 0;
    const next = rows.find(el => el.getBoundingClientRect().top > head + 2) || rows[0];
    next.scrollIntoView({ block: 'start' });
    const scroller = next.closest('.dk-scroll, .content-area');
    if (scroller && schedHeaderRef.current) scroller.scrollTop -= schedHeaderRef.current.getBoundingClientRect().height;
  }, [conflicts]);
  // Events that start while an earlier one of yours is still in late reg (utils/overlaps.js; UX pick 21).
  const overlaps = useMemo(() => detectOverlaps(mySchedule, {
    startOf: parseTournamentTime,
    regCloseOf: (t) => lateRegCloseOf(t),
    hasConditions: (t) => extractConditions(t).length > 0,
  }), [mySchedule]);
  const scheduleIds = useMemo(() => new Set(mySchedule.map(t => t.id)), [mySchedule]);
  const todayRef = useRef(null);
  const hasScrolled = useRef(false);
  const dayOffDateRef = useRef(null);
  const schedHeaderRef = useRef(null);
  const [focusEventId, setFocusEventId] = useState(null);
  const [showTravelPicker, setShowTravelPicker] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [schedDateTop, setSchedDateTop] = useState(0);
  const fabContainerRef = useRef(null);
  /* Cards or Lines (owner, 2026-12-01: "add the option to show my schedule as lines like in the bankroll sessions"),
     kept on the device. In Lines, a tapped line opens as its card on the phone (openLineId; closing the card makes it
     a line again) and selects into the detail pane on the desktop, as a card does. */
  const [mineView, setMineView] = useMineView();
  const lines = mineView === 'lines';
  const [openLineId, setOpenLineId] = useState(null);

  /* A date pill pressed: its day scrolled to the top, its date break flush under the sticky header, as the Schedule
     list's pill does (owner, 2026-11-15: "clicking the date pill in my schedule should make it autoscroll to that date,
     just like it does in the regular schedule"). In My Schedule's own scroller: the phone's .content-area or the
     desktop's right pane (.dk-scroll). The landing is App.jsx landMySchedule's: the header's bottom once stuck (its
     sticky top plus its height). Rows off screen stand in at an estimated height (content-visibility), so the day
     moves while the scroll runs: landOn follows it there and holds it until the user takes the scroll. */
  const landingRef = useRef(null);
  const scrollDayToTop = useCallback((group) => {
    const c = group && group.closest('.dk-scroll, .content-area');
    if (!c) return;
    // Read again every frame and held after it lands (utils/land-on.js, 2026-11-28): the smooth scroll went to where
    // the day was at the press and landed again once at rest; a row that grew above it after that still moved it.
    // Rounded up to a whole pixel, as the Schedule list's landing is (WebKit drops a scroll position's fraction).
    const target = () => {
      if (!group.isConnected) return null;
      const sticky = schedHeaderRef.current;
      const stickyH = sticky ? Math.max(0, (parseFloat(getComputedStyle(sticky).top) || 0) + sticky.getBoundingClientRect().height) : 0;
      return Math.max(0, Math.ceil(group.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop - stickyH - 0.01));
    };
    if (landingRef.current) landingRef.current.stop();
    landingRef.current = landOn(c, { target, observe: [group.parentElement, schedHeaderRef.current].filter(Boolean) });
  }, []);
  useEffect(() => () => { if (landingRef.current) landingRef.current.stop(); }, []);

  // Track which rows have been expanded — only those get the full (heavy)
  // CalendarEventRow component. All others render CalendarEventRowLite
  // (zero hooks, zero context subscriptions).
  const [activatedIds, setActivatedIds] = useState(() => new Set());
  const activateRow = useCallback((id) => {
    setActivatedIds(prev => { const s = new Set(prev); s.add(id); return s; });
  }, []);

  // Progressive rendering: mount first batch instantly, then fill in the rest
  // via animation frames so the tab opens immediately.
  // (The matching useEffect that grows visibleCount lives below the `sorted`
  // declaration — it has to, because its dep array reads `sorted.length`,
  // which would be a TDZ ReferenceError if read here.)
  const [visibleCount, setVisibleCount] = useState(3);
  // Only a schedule arriving (empty to rows) starts the progressive render again. An add or a remove replaced
  // the rows and reset it to 3 every time, so the pane fell to a column of date pills and grew back, the day
  // on screen jumping for 300 ms (App improvements 56); the rows are keyed by id and update in place.
  const hadRows = useRef(false);
  useLayoutEffect(() => {
    const has = mySchedule.length > 0;
    if (has && !hadRows.current) { setVisibleCount(3); setActivatedIds(new Set()); }
    hadRows.current = has;
  }, [mySchedule]);

  useEffect(() => {
    const measure = () => {
      const el = schedHeaderRef.current;
      if (!el) return;
      // Mirror TournamentsView: FRACTIONAL height (getBoundingClientRect) +
      // marginTop, so the date break pins flush against the sub-pixel bar bottom.
      // offsetHeight rounds to an integer and leaves a hairline seam that clips
      // the pill's top (see the TournamentsView note).
      const mt = parseFloat(getComputedStyle(el).marginTop) || 0;
      setSchedDateTop(Math.max(0, el.getBoundingClientRect().height + mt));
    };
    measure();
    const t = setTimeout(measure, 60);
    window.addEventListener('resize', measure);
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && schedHeaderRef.current) {
      ro = new ResizeObserver(measure);
      ro.observe(schedHeaderRef.current);
    }
    return () => {
      clearTimeout(t);
      window.removeEventListener('resize', measure);
      if (ro) ro.disconnect();
    };
  }, [mySchedule]);

  const todayISO = getToday();

  const sorted = useMemo(() => {
    // Pre-compute timestamps once (O(n)) instead of per-comparison (O(n log n))
    const withTs = mySchedule.map(t => ({ t, ts: parseTournamentTime(t) }));
    withTs.sort((a, b) => a.ts - b.ts);
    return withTs.map(x => x.t);
  }, [mySchedule]);
  // A trip's budget (Features 5): the run of saved events each upcoming Travel Day opens.
  const trips = useMemo(() => tripRuns(sorted, getToday()), [sorted]);

  // The travel day the schedule implies, offered when Travel opens (UX pick 33).
  const travelSuggestion = useMemo(() => suggestTravelDay(sorted, {
    todayIso: getToday(),
    dateOf: (t) => normaliseDate(t.date),
    placeOf: (t) => { const v = getVenueInfo(t.venue, t.property); return (v && v.longName) || t.property || t.venue; },
    coordsOf: (t) => getVenueCoords(t.venue, t.property),
  }), [sorted]);

  // Grow visibleCount by 10 per frame until we've mounted every event.
  // Lives here (not next to setVisibleCount above) because the dep array
  // reads `sorted.length`, which would TDZ-throw if read earlier.
  useEffect(() => {
    if (visibleCount >= sorted.length) return;
    const id = requestAnimationFrame(() => setVisibleCount(v => Math.min(v + 10, sorted.length)));
    return () => cancelAnimationFrame(id);
  }, [visibleCount, sorted.length]);

  // Memoize the non-restart count so the header doesn't run two
  // identical filters every render (audit finding #3).
  const nonRestartCount = useMemo(() => sorted.filter(t => !t.is_restart).length, [sorted]);

  // Pre-group events by date so the render body doesn't re-run the loop.
  const groups = useMemo(() => {
    const result = [];
    let currentGroup = null;
    let globalIdx = 0;
    for (const t of sorted) {
      const d = normaliseDate(t.date);
      if (!currentGroup || currentGroup.date !== d) {
        currentGroup = { date: d, events: [] };
        result.push(currentGroup);
      }
      currentGroup.events.push({ t, globalIdx });
      globalIdx++;
    }
    return result;
  }, [sorted]);

  /* Where a new block starts (owner, 2026-11-29: "When there are a few days and a different city between events in my
     schedule, make sure there is a gap and put the first day/travel day/summary on the left side"): those days carry
     data-trip-break, which opens a gap above them and, in two columns, starts their row on the left. */
  const tripBreakDays = useMemo(() => tripBreaks(groups.map(g => ({ date: g.date, items: g.events.map(e => e.t) })), {
    coordsOf: (t) => getVenueCoords(t.venue, t.property), isOnline,
  }), [groups]);

  /* A Travel Day after each series away from home (owner, 2026-11-29: "Also add a travel day after each series away
     from home"): a real Travel Day, so it takes flights and stays like any other, added once per series (remembered on
     this device, so one removed stays removed), for an account only. Home is the player's location. */
  const toast = useToast();
  useEffect(() => {
    if (!autoTravel || !onAddPersonalEvent) return;
    const loc = readLocalLocation();
    const wanted = homeTravelDays(sorted, {
      home: loc && loc.userLocation, todayIso: getToday(),
      dateOf: (t) => normaliseDate(t.date),
      placeOf: (t) => { const v = getVenueInfo(t.venue, t.property); return (v && v.longName) || t.property || t.venue; },
      coordsOf: (t) => getVenueCoords(t.venue, t.property), isOnline,
    }).filter(w => !autoTravelDone().has(w.key) && !autoTravelInFlight.has(w.key));
    if (!wanted.length) return;
    wanted.forEach(w => autoTravelInFlight.add(w.key));
    (async () => {
      const added = [];
      for (const w of wanted) {
        // eslint-disable-next-line no-await-in-loop
        if (await onAddPersonalEvent(w.date, 'Travel Day', '')) { rememberAutoTravel(w.key); added.push(w); }
      }
      if (!added.length) return;
      const when = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      toast.info(added.length === 1
        ? `Travel day added on ${when(added[0].date)}, after your events at ${added[0].place}`
        : `${added.length} travel days added, one after each series away from home`);
    })();
  }, [sorted, autoTravel, onAddPersonalEvent]); // eslint-disable-line react-hooks/exhaustive-deps

  // Today/Next FAB — mirrors TournamentsView. Renders a button into
  // fabContainerRef, then toggles its `.visible` class based on whether
  // the target group is on screen.
  useEffect(() => {
    const container = scroller();
    if (!container) return;
    const panel = container.querySelector('.tab-panel[data-tab="schedule"]') || container;
    const hasTodayEvents = sorted.some(t => normaliseDate(t.date) === todayISO);
    const findTarget = () => {
      if (hasTodayEvents) return panel.querySelector('[data-today-scroll]');
      const groups = panel.querySelectorAll('[data-date-group]');
      for (const g of groups) {
        if (g.getAttribute('data-date-group') >= todayISO) return g;
      }
      return groups.length ? groups[groups.length - 1] : null;
    };
    const fabLabel = hasTodayEvents ? 'Today' : 'Next';
    const fab = document.createElement('button');
    fab.className = 'back-to-today-fab';
    fab.dataset.dir = 'up';
    fab.innerHTML = '<svg class="fab-arrow-up" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" style="width:calc(var(--subrow) * 1.75);height:calc(var(--subrow) * 1.75)"><polyline points="18 15 12 9 6 15"/></svg><svg class="fab-arrow-down" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" style="width:calc(var(--subrow) * 1.75);height:calc(var(--subrow) * 1.75)"><polyline points="6 9 12 15 18 9"/></svg><span class="ctl-cap">' + fabLabel + '</span>';
    fab.addEventListener('click', () => {
      const target = findTarget();
      if (!target) return;
      const stickyEl = container.querySelector('.schedule-sticky-header');
      const stickyH = stickyEl ? Math.max(0, stickyEl.getBoundingClientRect().bottom - container.getBoundingClientRect().top) : 0;
      const groupAbsTop = target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
      container.scrollTo({ top: Math.max(0, groupAbsTop - stickyH), behavior: 'smooth' });
    });
    if (fabContainerRef.current) fabContainerRef.current.appendChild(fab);
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        const target = findTarget();
        if (!target) { fab.classList.remove('visible'); return; }
        const rect = target.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        const pastTarget = rect.bottom < containerRect.top + 120;
        const beforeTarget = rect.top > containerRect.bottom - 60;
        fab.dataset.dir = pastTarget ? 'up' : 'down';
        if (pastTarget || beforeTarget) fab.classList.add('visible');
        else fab.classList.remove('visible');
      });
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    requestAnimationFrame(() => onScroll());
    return () => {
      container.removeEventListener('scroll', onScroll);
      fab.remove();
    };
  }, [sorted, todayISO]);

  useEffect(() => {
    if (sorted.length === 0 || hasScrolled.current || !todayRef.current) return;
    // In a desktop pane this view mounts at page load, not on a tap, so the rows
    // above today are still mounting in batches; land once they all exist.
    if (onSelectEvent && visibleCount < sorted.length) return;
    // On the phone too, not before every row ABOVE the day landed on exists: a row not yet mounted takes no
    // height, so landing on the first render (3 rows) left the rows above today to mount afterwards and push it
    // down out of view. With 141 saved events, a login opened on 4 Nov instead of 13 Nov (owner, 2026-11-13).
    {
      const nextIdx = groups.findIndex(g => g.date >= todayISO);
      const anchor = groups[nextIdx >= 0 ? nextIdx : groups.length - 1];
      const firstIdx = anchor && anchor.events.length ? anchor.events[0].globalIdx : 0;
      if (visibleCount <= firstIdx) return;
    }
    hasScrolled.current = true;
    // Re-fire over a few frames: rows use contentVisibility:auto with a
    // 72px intrinsic placeholder, so the first measured offset is short
    // until the browser materialises them. Same pattern as TournamentsView.
    const settle = (remaining) => {
      const el = todayRef.current;
      if (!el) return;
      const container = el.closest('.content-area, .dk-scroll') || document.querySelector('.content-area');
      if (!container) return;
      const cRect = container.getBoundingClientRect();
      const sticky = container.querySelector('.schedule-sticky-header');
      // Where the header's bottom sits once it is STUCK: its sticky `top` plus its height. Measuring
      // its bottom at scrollTop 0 counted whatever sits above it in flow too, and landed the next
      // event 26px low on a phone, with a strip of the past day still showing above it.
      const stuckTop = sticky ? (parseFloat(getComputedStyle(sticky).top) || 0) : 0;
      const stickyH = sticky ? Math.max(0, stuckTop + sticky.getBoundingClientRect().height) : 0;
      const elAbsTop = el.getBoundingClientRect().top - cRect.top + container.scrollTop;
      container.scrollTop = Math.max(0, elAbsTop - stickyH);
      if (remaining > 0) requestAnimationFrame(() => settle(remaining - 1));
    };
    settle(4);
  }, [sorted, groups, todayISO, visibleCount, onSelectEvent]);

  // Arriving from the dashboard's Up Next card. Null first, then the id, so
  // the row's focus effect re-fires when the same event is opened twice in a
  // row; the row handles expanding and scrolling itself.
  useEffect(() => {
    if (!focusTournamentId) return;
    setFocusEventId(null);
    const t = setTimeout(() => setFocusEventId(focusTournamentId), 0);
    if (onFocusConsumed) onFocusConsumed();
    return () => clearTimeout(t);
  }, [focusTournamentId, onFocusConsumed]);

  return (
    <div ref={rootRef}>
      {pendingIncoming && pendingIncoming.length > 0 && (
        <div style={{marginBottom:'calc(var(--subrow) * 2)'}}>
          {/* Whole r, so My Schedule below stays on the grid: a 4r header and a 6r row (1r padding
              round the 4r buttons, the outline an inset ring that takes no room). It was
              3.40r + 6.76r, which put every card, pill and strip under it 0.16r off its line. */}
          <div className="section-header" style={{height:'calc(var(--subrow) * 4)'}}>
            <h2>Share Requests</h2>
          </div>
          {pendingIncoming.map(req => (
            <div key={req.id} style={{display:'flex',justifyContent:'space-between',alignItems:'center',
              background:'var(--surface)',border:0,boxShadow:'inset 0 0 0 var(--bw-hair) var(--border)',
              // 1g sides (it was 1.5r, 1.065g): Accept and Decline, flush right, end on a g line.
              borderRadius:'var(--radius-sm)',padding:'var(--subrow) var(--gu)',marginBottom:'calc(var(--subrow) * 1)',
              fontSize:'calc(var(--gu) * 1.252)',color:'var(--text)'}}>
              <span style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 1)'}}>
                <Avatar src={req.avatar} username={req.username} size={26} />
                <strong>{displayName(req)}</strong>
                <span style={{fontSize:'calc(var(--gu) * 1.031)',color:'var(--text-muted)'}}>wants to share schedules</span>
              </span>
              <span style={{display:'flex',gap:'var(--gu)'}}>
                <button className="btn btn-ghost btn-sm" style={{color:'#22c55e',width:'calc(var(--gu) * 6)',padding:0,fontWeight: 'var(--fw-bold)'}} onClick={() => onAcceptRequest(req.id)}>Accept</button>
                <button className="btn btn-ghost btn-sm" style={{color:'#b91c1c',width:'calc(var(--gu) * 6)',padding:0}} onClick={() => onRejectRequest(req.id)}>Decline</button>
              </span>
            </div>
          ))}
        </div>
      )}

      {sorted.length === 0 && onSwitchView && (
        <div className="sticky-filters"><ScheduleSwitch view="schedule" mineCount={mineCount} onChange={onSwitchView} /></div>
      )}
      {sorted.length === 0 ? (
        /* Named after the real tab, and saying how adding works (UX picks 5 and 10). In the desktop pane
           the list is already open beside it, so there is no button. */
        <FirstRun
          icon="star"
          title="Build your schedule"
          body={onSelectEvent
            ? 'Pick an event in the list on the left and press Add. Your events collect here by date, with travel days in between.'
            : 'Open any event on the Schedule tab and tap Add. Your events collect here by date, with travel days between.'}
          actionLabel={onSelectEvent ? "Show today's events" : 'Open the Schedule'}
          onAction={onSelectEvent ? showTodayInList : (onNavigate ? () => onNavigate('tournaments') : undefined)}
        />
      ) : (
      <div className="schedule-clash-scope">
      <div className="schedule-sticky-header" ref={schedHeaderRef}>
        {onSwitchView && <ScheduleSwitch view="schedule" mineCount={mineCount} onChange={onSwitchView} />}
        <div className="section-header" style={{display:'flex',alignItems:'center',gap:'var(--gu)',marginBottom:0}}>
          {/* The "My Schedule · N events" title is gone (owner, 2026-11-13): the switch above names the view and
              counts it. Where the switch is not shown (the desktop's right pane) the title stays. */}
          {onSwitchView ? <ScheduleViewSwitch view={mineView} onView={setMineView} style={{marginRight:'auto'}} /> : (
          <h2 style={{marginRight:'auto',display:'flex',alignItems:'baseline',gap:'calc(var(--subrow) * 0.75)'}}>
            My Schedule
            <span style={{fontSize:'calc(var(--gu) * 1.060)',fontWeight:400,color:'var(--text-muted)'}}>
              · {nonRestartCount} event{nonRestartCount !== 1 ? 's' : ''}
            </span>
          </h2>
          )}
          {onAddPersonalEvent && (
            <>
              {/* The Schedule's kind toggles' style (Satellites / Restarts): 2r tall, hairline,
                  condensed capitals (owner, 2026-10-23); widths stay 5g / 6g / 7g. */}
              <button type="button" className="kind-toggle sched-hdr-toggle"
                style={{width:'calc(var(--gu) * 5)'}}
                onClick={() => setShowTravelPicker(v => !v)}>
                <span className="kind-toggle-label">Travel</span>
              </button>
              <button type="button" className="kind-toggle sched-hdr-toggle"
                style={{width:'calc(var(--gu) * 6)'}}
                onClick={() => dayOffDateRef.current?.showPicker()}>
                <span className="kind-toggle-label">Day Off</span>
              </button>
              <input ref={dayOffDateRef} type="date"
                style={{position:'absolute', opacity:0, pointerEvents:'none', width:0, height:0}}
                onChange={e => { if (e.target.value) { onAddPersonalEvent(e.target.value, 'Day Off'); e.target.value = ''; }}} />
            </>
          )}
          <button type="button" className="kind-toggle sched-hdr-toggle"
            style={{width:'calc(var(--gu) * 7)'}}
            onClick={() => setShowExportModal(true)}
            title="Export schedule">
            <svg className="sched-hdr-toggle-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            <span className="kind-toggle-label">Export</span>
          </button>
        </div>
        {/* On the desktop the title fills the row when My Schedule is one 35g column: the switch has a row of its own. */}
        {!onSwitchView && (
          <div className="sched-view-row"><ScheduleViewSwitch view={mineView} onView={setMineView} /></div>
        )}
        {/* The clashes where they are seen (App improvements 57): in the sticky header, under the title, with
            their days and a Next that scrolls to the next one. It sat above the past days, out of view. */}
        {conflicts.size > 0 && (
          <div className="sched-clash" role="status">
            <Icon.warn />
            <span className="sched-clash-text">{conflicts.size} event{conflicts.size !== 1 ? 's' : ''} clash · {clashDays}</span>
            <button type="button" className="kind-toggle sched-clash-next" onClick={nextClash}><span className="kind-toggle-label">Next</span></button>
          </div>
        )}
      </div>
      {onAddPersonalEvent && showTravelPicker && createPortal(
        // Rendered into document.body so opening the picker doesn't grow the
        // sticky header's parent container. iOS WKWebView re-runs sticky
        // layout on container resize, which made the Travel button "jump
        // around" instead of revealing an inline picker below it.
        <div
          style={{
            position:'fixed', inset:0, zIndex:9999,
            background:'rgba(0,0,0,0.55)',
            display:'flex', alignItems:'flex-start', justifyContent:'center',
            // 1g sides and a 37g cap (an odd number of g, so centred in the window it still starts
            // on a g line of the centred shell): the picker's controls land on the grid.
            padding:'calc(var(--subrow) * 10) var(--gu) calc(var(--subrow) * 2)', overflowY:'auto'
          }}
          onClick={(e) => { if (e.target === e.currentTarget) setShowTravelPicker(false); }}
        >
          <div style={{width:'100%', maxWidth:'calc(var(--gu) * 37)'}}>
            <TravelDayPicker
              suggestion={travelSuggestion}
              onSave={(date, notes) => {
                onAddPersonalEvent(date, 'Travel Day', notes);
                setShowTravelPicker(false);
              }}
              onCancel={() => setShowTravelPicker(false)}
            />
          </div>
        </div>,
        document.body
      )}
      {/* The clashing cards' start times in --warn (App improvements 57), by id, so the rows' memo is untouched. */}
      {clashCss && <style>{clashCss}</style>}
      {movedCss && <style>{movedCss}</style>}
      {token && (
        <SavedChangesCard token={token} onChangedIds={setChangedIds}
          onRemove={(id) => { const t = (mySchedule || []).find(x => x.id === id); if (t && onToggle) onToggle(t); }} />
      )}
      {overlaps.size > 0 && (
        <div className="overlap-summary" role="status">
          <Icon.warn /> {overlaps.size} event{overlaps.size === 1 ? ' starts' : 's start'} while one of yours is still in late reg
        </div>
      )}
      <div className={'sched-days' + (lines ? ' is-lines' : '')} style={{minHeight:'100vh', paddingBottom:'100vh'}}>
        {(() => {
          // Land on the next event; with nothing upcoming, on the most recent one (the end of the
          // list) rather than leaving the oldest past event on top.
          const nextIdx = groups.findIndex(g => g.date >= todayISO);
          const anchorIdx = nextIdx >= 0 ? nextIdx : groups.length - 1;
          return groups.map((group, gi) => {
            const isGroupToday = group.date === todayISO;
            const dateObj = new Date(group.date + 'T12:00:00');
            const monthAbbr = MONTHS[dateObj.getMonth()];
            const dayOfWeek = ['Su','M','Tu','W','Th','F','Sa'][dateObj.getDay()];
            const dayNum = String(dateObj.getDate()).padStart(2, '0');
            const past = group.date < todayISO;
            const needsRef = gi === anchorIdx;
            return (
              /* A day with a trip's summary starts a block too, and when it holds no event (a Travel Day alone) the trip's
                 first event starts the next row (owner, 2026-11-29: "If there's no event on the travel day, put the first
                 event of the trip on the next line, not beside the summary"). */
              <div key={group.date} ref={needsRef ? todayRef : null} data-today-scroll={needsRef ? 'true' : undefined} data-date-group={group.date}
                data-trip-break={gi > 0 && (tripBreakDays.has(group.date) || group.events.some(e => trips.has(e.t.id))) ? '' : undefined}
                data-trip-solo={group.events.some(e => trips.has(e.t.id)) && !group.events.some(e => e.t.venue !== 'Personal') ? '' : undefined}>
                <DateBreak date={group.date} top={schedDateTop} isToday={isGroupToday}
                  onPillClick={(e) => { e.stopPropagation(); scrollDayToTop(e.currentTarget.closest('[data-date-group]')); }} />
                {group.events.map(({ t, globalIdx: gIdx }) => {
                  if (gIdx >= visibleCount) return null;
                  // Today's rows need the full component for MiniLateRegBar timers, and so does
                  // yesterday's event still running past midnight (its live clock).
                  // Focused rows need full component for auto-expand.
                  // Activated rows have been tapped open at least once.
                  const needsFull = isGroupToday || activatedIds.has(t.id) || focusEventId === t.id || (past && clockAskable(t));
                  // Lines: every row a 4r line, but the one opened on the phone, which is its card.
                  const asLine = lines && openLineId !== t.id;
                  const asOpenLine = lines && openLineId === t.id;
                  return (
                  // A row not yet rendered stands in at a whole 13r (a 12r card and its 1r gap, as
                  // the Schedule tab's list does): at 11.75r every unrendered row above the one
                  // scrolled to put everything under it a fraction of an r off the grid.
                  // A Day Off is a 4r band and its 1r gap, so it stands in at 5r: at 13r, every band off screen above
                  // the view moved the list 8r when it came into view. A Travel Day is a card (2026-12-01); a line is 4r.
                  <div key={t.id} style={trips.has(t.id) ? undefined : {contentVisibility:'auto', containIntrinsicSize: asLine ? 'auto calc(var(--subrow) * 4)' : t.venue === 'Personal' && t.event_name !== 'Travel Day' ? 'auto calc(var(--subrow) * 5)' : 'auto calc(var(--subrow) * 13)'}}>
                    {trips.has(t.id) && <TripBudgetCard trip={trips.get(t.id)} token={token} isAdmin={isAdmin} />}
                    <SwipeToRemove onRemove={() => onToggle(t.id)} label={t.event_name || "this event"} disabled={!onToggle}>
                    {asLine ? (
                      <ScheduleLine t={t} past={past} selected={onSelectEvent ? selectedEventId === t.id : false}
                        onOpen={() => (onSelectEvent ? onSelectEvent(selectedEventId === t.id ? null : t.id) : setOpenLineId(t.id))} />
                    ) : needsFull || asOpenLine ? (
                      <CalendarEventRow
                        tournament={t}
                        isInSchedule={true}
                        onToggle={onToggle}
                        isPast={past}
                        overlap={past ? undefined : overlaps.get(t.id)}
                        showMiniLateReg={isGroupToday}
                        focusEventId={focusEventId}
                        conditionsJson={t.conditions_json}
                        onSetCondition={onSetCondition}
                        onRemoveCondition={onRemoveCondition}
                        allTournaments={allTournaments}
                        isAnchor={!!t.is_anchor}
                        onToggleAnchor={onToggleAnchor}
                        plannedEntries={t.planned_entries || 1}
                        onSetPlannedEntries={onSetPlannedEntries}
                        onUpdatePersonalEvent={onUpdatePersonalEvent}
                        buddyEvents={buddyEvents}
                        onBuddySwap={onBuddySwap}
                        scheduleIds={scheduleIds}
                        isAdmin={isAdmin}
                        onAdminEdit={onAdminEdit}
                        onClearOverrides={onClearOverrides}
                        initialOpen={activatedIds.has(t.id) || asOpenLine}
                        onClose={asOpenLine ? () => setOpenLineId(null) : undefined}
                        onSelect={onSelectEvent}
                        selected={onSelectEvent ? selectedEventId === t.id : undefined}
                      />
                    ) : (
                      <CalendarEventRowLite
                        onToggle={onToggle}
                        tournament={t}
                        isInSchedule={true}
                        isPast={past}
                        overlap={past ? undefined : overlaps.get(t.id)}
                        onSetCondition={onSetCondition}
                        isAnchor={!!t.is_anchor}
                        conditionsJson={t.conditions_json}
                        onExpand={() => activateRow(t.id)}
                        onSelect={onSelectEvent}
                        selected={onSelectEvent ? selectedEventId === t.id : undefined}
                      />
                    )}
                    </SwipeToRemove>
                  </div>
                  );
                })}
              </div>
            );
          });
        })()}
      </div>
      </div>
      )}

      {showExportModal && <Suspense fallback={null}><ScheduleExportModal events={sorted} token={token} onClose={() => setShowExportModal(false)} /></Suspense>}
      <div ref={fabContainerRef} />
    </div>
  );
}
