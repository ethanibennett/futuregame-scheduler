import React, { useState, useMemo, useCallback, useRef, useEffect, useLayoutEffect } from 'react';
import useBackToClose from '../hooks/useBackToClose.js';
import { isOnline as isOnlineEvent } from '../utils/utils.js';
import { useSwissBoard } from './SwissParts.jsx';
import { createPortal, flushSync } from 'react-dom';
import Icon from './Icon.jsx';
import NewNearYouCard from './NewNearYouCard.jsx';
import './dailies.css';
import DateBreak from './DateBreak.jsx';
import CalendarEventRow, { CalendarEventRowLite } from './CalendarEventRow.jsx';
import LocationDropdown from './LocationDropdown.jsx';
import { ONLINE_SITES, stateName } from '../utils/online-sites.js';
import { Filtered } from './EmptyState.jsx';
import {
  normaliseDate, getToday, fmtShortDate, daysBetween, addDays,
  parseTournamentTime,
  extractConditions, VENUE_TO_SERIES, LOCATION_REGIONS,

  isSideEvent, isDaily,
  matchesLocation,
  matchesOnline,
  matchesGames,
  matchesBuyin,
  siteRuleIsEmpty,
  getVenueInfo,
  lateRegCloseOf,
} from '../utils/utils.js';
import { searchTokens, matchesSearch as matchesSearchText } from '../utils/search.js';
import { activeFilterChips, sectionValues } from '../utils/filter-chips.js';
import ScheduleSwitch from './ScheduleSwitch.jsx';
import { clockAskable } from '../utils/live-clocks.js';
import { readLocalLocation, writeLocalLocation, pushServerLocation,
  fetchServerLocation, sameLocation, writeLocalFilters } from '../utils/location-prefs.js';
import { DEFAULT_FILTERS, useSharedFilters, clearedFilters } from '../utils/shared-filters.js';
import { placesOf, locationTileText, locationTitle } from '../utils/location-places.js';
import { landOn } from '../utils/land-on.js';
import { useToast } from '../contexts/ToastContext.jsx';

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

const GAME_GROUPS = [
  { label: 'NLH', variants: ['NLH'] },
  { label: 'PLO', variants: ['PLO'] },
  { label: 'Omaha', variants: ['O8', 'PLO8', 'Big O'] },
  { label: 'Stud', variants: ['7-Card Stud', 'Razz', 'Stud 8'] },
  { label: 'Draw', variants: ['2-7 Triple Draw', 'Mixed Triple Draw', 'NL 2-7 Single Draw', 'Badugi'] },
  { label: 'Mixed', variants: ['8-Game Mix', '9-Game Mix', 'HORSE', 'TORSE', 'Mixed', "Dealer's Choice", 'Limit Hold\'em'] },
];

/* Per-room online rules — show/hide, a buy-in floor and ceiling, and series-only — as ONE grid,
   rendered by both the Online menu and the Filters sheet so the two can never offer different
   controls. Headers are said once, over their columns, so the room name keeps the width. */
function OnlineRoomRules({ sites, siteRules, setFilters, disabled }) {
  const setRule = (key, patch) => setFilters(f => {
    const next = { ...(f.siteRules || {}) };
    const merged = { ...(next[key] || {}), ...patch };
    if (siteRuleIsEmpty(merged)) delete next[key];
    else next[key] = merged;
    // Switching a room ON while Online is off would change nothing on screen, so it turns Online on.
    return { ...f, siteRules: next, showOnline: patch.hidden === false ? true : f.showOnline };
  });
  return (
    <div className={`online-rules${disabled ? ' is-disabled' : ''}`}>
      <span className="online-rules-h online-rules-h-room">Room</span>
      <span className="online-rules-h">Min $</span>
      <span className="online-rules-h">Max $</span>
      <span className="online-rules-h">Series</span>
      {sites.map(({ key, name, count }) => {
        const rule = (siteRules || {})[key] || {};
        const on = !rule.hidden;
        // Floor, ceiling and series are refinements WITHIN a room: disabled with the room off, but
        // their values are kept, so switching the room back on restores what the user set.
        const live = !disabled && on;
        return (
          <React.Fragment key={key}>
            <label className={`online-rules-room${on ? ' on' : ''}`}>
              <input type="checkbox" checked={on} disabled={disabled}
                     onChange={e => setRule(key, { hidden: !e.target.checked })} />
              <span className="online-rules-name">{name}</span>
              <span className="online-rules-count">{count}</span>
            </label>
            <input className="online-rules-num" type="number" min="0" inputMode="numeric" placeholder="any"
                   disabled={!live} value={rule.minBuyin ?? ''} aria-label={`Minimum buy-in for ${name}`}
                   onChange={e => setRule(key, { minBuyin: e.target.value })} />
            <input className="online-rules-num" type="number" min="0" inputMode="numeric" placeholder="any"
                   disabled={!live} value={rule.maxBuyin ?? ''} aria-label={`Maximum buy-in for ${name}`}
                   onChange={e => setRule(key, { maxBuyin: e.target.value })} />
            <input className="online-rules-series" type="checkbox" disabled={!live}
                   checked={!!rule.seriesOnly} aria-label={`Show only series events for ${name}`}
                   onChange={e => setRule(key, { seriesOnly: e.target.checked })} />
          </React.Fragment>
        );
      })}
    </div>
  );
}

// ── Inline Filters (portal-based, matching original) ──
function Filters({ filters, setFilters, setFiltersRaw, tournaments, open, setOpen, toggleRef, shownCount, chipCount, search, setSearch }) {
  const panelRef = useRef(null);
  useBackToClose(open, () => setOpen(false));   // Back closes the panel (App improvements 454)
  // Escape closes the panel as Save & Close does, before the selected event behind it hears the key
  // (App improvements 53); focus goes back to the funnel.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); e.stopPropagation();
      setOpen(false);
      if (toggleRef && toggleRef.current) toggleRef.current.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, setOpen, toggleRef]);
  /* The sheet answers the tap at once (UX pick 30): its frame and first rows paint on the tap and the
     sections mount a frame later. */
  const [sectionsReady, setSectionsReady] = useState(false);
  useEffect(() => {
    if (!open) { setSectionsReady(false); return undefined; }
    const id = requestAnimationFrame(() => setSectionsReady(true));
    return () => cancelAnimationFrame(id);
  }, [open]);
  // The Swiss theme's index of filters shows each one's upcoming count as a superior figure
  // (catalogue item 27; .kt-count is hidden in every other theme).
  const [swissBoard, toggleSwissBoard] = useSwissBoard();
  const kindCounts = useMemo(() => {
    const today = getToday();
    const c = { Satellites: 0, Restarts: 0, 'Side Events': 0, Online: 0, Dailies: 0 };
    for (const t of tournaments || []) {
      if (!t || normaliseDate(t.date) < today) continue;
      if (t.is_satellite) c.Satellites += 1;
      if (t.is_restart) c.Restarts += 1;
      if (isSideEvent(t)) c['Side Events'] += 1;
      if (isOnlineEvent(t)) c.Online += 1;
      if (isDaily(t)) c.Dailies += 1;
    }
    return c;
  }, [tournaments]);
  // A tap on the Online toggle opens the per-room menu (below), anchored under the button. Online
  // itself is switched from the menu's first row, so the tap no longer toggles it directly.
  const onlineBtnRef = useRef(null);
  const [onlineMenu, setOnlineMenu] = useState(null); // null | { top } (viewport px, measured)
  const openOnlineMenu = useCallback(() => {
    const el = onlineBtnRef.current;
    if (!el) return;
    setOnlineMenu({ top: el.getBoundingClientRect().bottom });
  }, []);
  const [whereOpen, setWhereOpen] = useState(false);
  const [onlineOpen, setOnlineOpen] = useState(false);
  const [howMuchOpen, setHowMuchOpen] = useState(false);
  const [whichOpen, setWhichOpen] = useState(false);
  const [specialOpen, setSpecialOpen] = useState(false);

  const dateBounds = useMemo(() => {
    const today = getToday();
    let earliest = null, latestDay1 = null;
    for (const t of (tournaments || [])) {
      const d = normaliseDate(t.date);
      if (!d) continue;
      if (!earliest || d < earliest) earliest = d;
      if (!t.is_restart && (!latestDay1 || d > latestDay1)) latestDay1 = d;
    }
    const minDate = (!earliest || earliest < today) ? today : earliest;
    const maxDate = latestDay1 || today;
    const totalDays = daysBetween(minDate, maxDate);
    return { minDate, maxDate, totalDays };
  }, [tournaments]);

  /* The events the chosen location actually leaves on the table. Every option
     list below is built from THIS rather than from the whole feed, so the panel
     can only ever offer a venue, variant or buy-in band that exists where the
     user is — picking one and getting an empty list is the failure this
     prevents. Date range scopes it too, for the same reason. */
  const locationPool = useMemo(() => {
    const today = getToday();
    return (tournaments || []).filter(t => {
      const d = normaliseDate(t.date);
      if (!d || d < today) return false;
      if (filters.dateFrom && d < filters.dateFrom) return false;
      if (filters.dateTo && d > filters.dateTo) return false;
      return matchesLocation(t, filters) && matchesOnline(t, filters);
    });
  }, [tournaments, filters.dateFrom, filters.dateTo,
      filters.locationRegion, filters.userLocation, filters.maxDistance, filters.moreLocations]);

  const availableVenues = useMemo(() => {
    const countMap = {};
    locationPool.forEach(t => { countMap[t.venue] = (countMap[t.venue] || 0) + 1; });
    return Object.keys(countMap)
      .sort((a, b) => countMap[b] - countMap[a])
      .map(v => ({ venue: v, series: VENUE_TO_SERIES[v] || v, count: countMap[v] }));
  }, [locationPool]);

  const availableGameVariants = useMemo(() => {
    const variantSet = new Set();
    locationPool.forEach(t => { if (t.game_variant) variantSet.add(t.game_variant); });
    return variantSet;
  }, [locationPool]);

  /* Which of the fixed buy-in bands and quick pills have anything behind them
     here. A band with no events is not a choice, it is a dead end. */
  /* Which online rooms are actually represented, and how many events each has.
     Derived from the tournaments in hand rather than from the site registry, so
     the panel offers a control for a room only when that room has events to
     control — and the count tells the user what a floor is about to act on. */
  const onlineSitesInPool = useMemo(() => {
    const counts = new Map();
    for (const t of tournaments || []) {
      if (!t || !t.site) continue;
      counts.set(t.site, (counts.get(t.site) || 0) + 1);
    }
    return [...counts.entries()]
      .map(([key, count]) => ({ key, count, name: (ONLINE_SITES[key] && ONLINE_SITES[key].name) || key }))
      .sort((a, b) => b.count - a.count);
  }, [tournaments]);

  const activeSiteRuleCount = useMemo(() => {
    const r = filters.siteRules || {};
    return Object.keys(r).filter(k => !siteRuleIsEmpty(r[k])).length;
  }, [filters.siteRules]);

  const poolFacts = useMemo(() => {
    const bands = new Set();
    let ladies = false, seniors = false;
    const games = new Set();
    locationPool.forEach(t => {
      const b = Number(t.buyin) || 0;
      if (b < 500) bands.add('0-500');
      else if (b < 1500) bands.add('500-1500');
      else if (b < 5000) bands.add('1500-5000');
      else if (b <= 10000) bands.add('5000-10000');
      else bands.add('10000+');
      const n = t.event_name || '';
      if (/women|ladies/i.test(n)) ladies = true;
      if (/senior/i.test(n)) seniors = true;
      if (t.game_variant) games.add(t.game_variant);
    });
    // Same test the list itself uses: anything that is not NLH or PLO.
    const mixed = [...games].some(g => g !== 'NLH' && g !== 'PLO');
    return { bands, ladies, seniors, games, mixed };
  }, [locationPool]);

  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (panelRef.current && panelRef.current.contains(e.target)) return;
      if (toggleRef.current && toggleRef.current.contains(e.target)) return;
      /* Anything this panel portalled to document.body belongs to the panel
         even though it is not inside it. The location dropdown is rendered
         that way — to escape the stacking context, which is the convention
         here — so contains() said every tap in it was a tap outside, and
         choosing a location closed the filters. */
      if (e.target.closest && e.target.closest('[data-filter-portal]')) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  // What each section holds, shown beside its name (UX pick 28).
  const values = sectionValues(filters, { venueCount: availableVenues.length, onlineRoomCount: onlineSitesInPool.length, siteRuleCount: activeSiteRuleCount });
  const sectionHead = (name, value, isOpen, onToggle) => (
    <button type="button" className={'fs-head' + (isOpen ? ' is-open' : '')} aria-expanded={isOpen} onClick={onToggle}>
      <span className="fs-name">{name}</span>
      <span className="fs-value">{value}</span>
      <span className="fs-caret" aria-hidden="true">{'\u203A'}</span>
    </button>
  );

  /* Series, Dailies or All (owner, 2026-12-01: dailies mixed into the list, a switch to hide them): three 11g x 2r
     toggles, 1g apart, the sheet's 35g, over the kind toggles. Only while the pool holds any daily. */
  const EVENT_KINDS = [['series', 'Series'], ['dailies', 'Dailies'], ['all', 'All']];
  const eventKindRow = kindCounts.Dailies > 0 ? (
    <div className="filter-row fs-event-kind" role="radiogroup" aria-label="Series or dailies">
      {EVENT_KINDS.map(([k, label]) => {
        const on = (filters.eventKind || 'all') === k;
        return (
          <button key={k} type="button" role="radio" aria-checked={on}
                  className={`kind-toggle${on ? ' active' : ''}`}
                  onClick={() => pinListTopAcross(() => setFiltersRaw(f => ({ ...f, eventKind: k })))}>
            <span className="kind-toggle-label">{label}</span>
          </button>
        );
      })}
    </div>
  ) : null;

  // The four kind toggles, the sheet's first row (UX picks 18 and 28: search took their place on the list).
  const kindRow = (
      <div className="filter-row fs-kinds" style={{gap:'0',marginBottom:'calc(var(--subrow) * 2)',width:'100%',alignItems:'center',flexWrap:'nowrap'}}>
        {/* Satellites / Restarts / Side Events / Online as four toggle BUTTONS, one per primary
            column: each exactly 8g x 2r, with the 1g gutters between them, so the four fill the
            35g between the margins (4 x 8g + 3 x 1g) and each button IS a column. aria-pressed
            carries the state. "Available to me" used to sit here; it is gone from the UI — see
            the note on onlyAvailableOnline in DEFAULT_FILTERS. */}
        <div className="kind-toggles">
          {[
            ['Satellites', !filters.hideSatellites, (on) => ({ hideSatellites: !on })],
            ['Restarts', !filters.hideRestarts, (on) => ({ hideRestarts: !on })],
            ['Side Events', !filters.hideSideEvents, (on) => ({ hideSideEvents: !on })],
            ['Online', filters.showOnline !== false, (on) => ({ showOnline: on })],
          ].map(([label, on, patch]) => {
            const toggle = (
              <button key={label} type="button"
                      className={`kind-toggle${on ? ' active' : ''}`} aria-pressed={on}
                      onClick={() => pinListTopAcross(() => setFiltersRaw(f => ({ ...f, ...patch(!on) })))}>
                <span className="kind-toggle-label">{label}<sup className="kt-count">{kindCounts[label]}</sup></span>
              </button>
            );
            // Online is ONE 8g button with two targets: a tap anywhere toggles Online like its
            // neighbours, and the caret in its right-hand 2g cell opens the per-room menu. The
            // label stays centred on the full 8g (it spans ~2g..6g, clear of the caret cell).
            if (label !== 'Online' || onlineSitesInPool.length === 0) return toggle;
            return (
              <div key={label} className="kind-toggle-split" ref={onlineBtnRef}>
                {toggle}
                <button type="button" className={`kind-toggle-caret${on ? ' active' : ''}`}
                        aria-label="Online rooms" aria-haspopup="dialog" aria-expanded={!!onlineMenu}
                        onClick={openOnlineMenu}>
                  <Icon.chevronDown />
                </button>
              </div>
            );
          })}
          {/* The Swiss theme's board/cards density (hidden in every other theme). */}
          <button type="button" className="sw-board-toggle" aria-pressed={swissBoard} onClick={toggleSwissBoard}>{swissBoard ? 'Cards' : 'Board'}</button>
        </div>
      </div>
  );

  return (
    <>

      {onlineMenu && createPortal(
        <>
          <div className="dropdown-backdrop" style={{ zIndex: 'var(--z-scrim)' }} onClick={() => setOnlineMenu(null)} />
          <div className="online-room-menu" role="dialog" aria-label="Online rooms"
               style={{ top: onlineMenu.top, maxHeight: `calc(100dvh - ${onlineMenu.top}px - var(--subrow) * 4)` }}>
            <div className="online-room-head">
              <label className="online-room-master">
                <input type="checkbox" checked={filters.showOnline !== false}
                       onChange={e => { const on = e.target.checked; pinListTopAcross(() => setFiltersRaw(f => ({ ...f, showOnline: on }))); }} />
                <span>Show online events</span>
              </label>
              {/* Only rooms that can serve the state the schedule's location is in. The state is
                  the jurisdiction derived from (or chosen for) that location; with none there is
                  nothing to test against, so the box is disabled and says why rather than
                  filtering on a blank. Offshore rooms that publish no state list stay visible. */}
              {(() => {
                const st = stateName(filters.jurisdiction);
                const usable = !!st && filters.showOnline !== false;
                return (
                  <label className={`online-room-master${st ? '' : ' is-unset'}`}>
                    <input type="checkbox" disabled={!usable} checked={!!st && !!filters.onlyAvailableOnline}
                           onChange={e => setFiltersRaw(f => ({ ...f, onlyAvailableOnline: e.target.checked }))} />
                    <span>{st ? `Available in ${st}, USA` : 'Available in my state (set a location)'}</span>
                  </label>
                );
              })()}
            </div>
            <OnlineRoomRules sites={onlineSitesInPool} siteRules={filters.siteRules}
                             setFilters={setFiltersRaw} disabled={filters.showOnline === false} />
            {activeSiteRuleCount > 0 && (
              <button type="button" className="online-room-clear"
                      onClick={() => setFiltersRaw(f => ({ ...f, siteRules: {} }))}>
                Clear room rules
              </button>
            )}
          </div>
        </>,
        document.body
      )}

      {open && createPortal(
        <div className="dropdown-backdrop" onClick={() => setOpen(false)} />,
        document.body
      )}
      {open && createPortal(
        <div ref={panelRef} className="filter-panel" style={(() => {
          // On the grid: 1r under the filter button (whose foot is an r line), across the 1g
          // margins of the screen or the pane, so every row inside starts on grid lines too.
          const r = toggleRef.current?.getBoundingClientRect();
          if (!r) return { top: 'calc(var(--subrow) * 8)', left: 'var(--gu)', right: 'var(--gu)' };
          const vh = window.innerHeight || document.documentElement.clientHeight || 700;
          // Desktop: the list pane is the phone's 37g canvas, so the panel gets the phone's 35g box
          // from 1g in. It was the pane's measured width less 2g, which a classic scrollbar widens
          // (not the canvas), so the panel ran that much past the pane's 1g margin.
          const pane = toggleRef.current.closest('.dk-pane');
          if (pane) {
            const pr = pane.getBoundingClientRect();
            return { top: `calc(${r.bottom}px + var(--subrow))`, left: `calc(${pr.left}px + var(--gu))`, width: 'calc(var(--gu) * 35)', maxHeight: `calc(${vh - r.bottom}px - var(--subrow) * 3)` };
          }
          return { top: `calc(${r.bottom}px + var(--subrow))`, left: 'var(--gu)', right: 'var(--gu)', maxHeight: `calc(${vh - r.bottom}px - var(--subrow) * 3)` };
        })()}>
          {/* The search, back at the top of the sheet (owner, 2026-11-13: "move the search field back to the filter dropdown"). */}
          <div className="list-search is-in-sheet">
            <Icon.search />
            <input type="search" enterKeyHint="search" value={search} onChange={e => setSearch(e.target.value)}
              placeholder={'Search events, rooms, series, buy-ins…'} aria-label="Search events" />
            {search && <span className="list-search-count" aria-live="polite">{shownCount.toLocaleString()}</span>}
            {search && <button type="button" className="list-search-x" aria-label="Clear search" onClick={() => setSearch('')}><Icon.x /></button>}
          </div>
          {eventKindRow}
          {kindRow}
          {/* Quick filter pills */}
          {(() => {
            const quickFilters = [
              { label: 'NLH', isActive: filters.selectedGames.includes('NLH'),
                toggle: () => setFilters(f => ({ ...f, selectedGames: f.selectedGames.includes('NLH') ? f.selectedGames.filter(g => g !== 'NLH') : [...f.selectedGames, 'NLH'] })) },
              { label: 'PLO', isActive: filters.selectedGames.includes('PLO'),
                toggle: () => setFilters(f => ({ ...f, selectedGames: f.selectedGames.includes('PLO') ? f.selectedGames.filter(g => g !== 'PLO') : [...f.selectedGames, 'PLO'] })) },
              { label: 'Mixed', isActive: !!filters.mixedOnly,
                toggle: () => setFilters(f => ({ ...f, mixedOnly: !f.mixedOnly })) },
              { label: 'Ladies', isActive: !!filters.ladiesOnly,
                toggle: () => setFilters(f => ({ ...f, ladiesOnly: !f.ladiesOnly })) },
              { label: 'Seniors', isActive: !!filters.seniorsOnly,
                toggle: () => setFilters(f => ({ ...f, seniorsOnly: !f.seniorsOnly })) },
            ].filter(qf => {
              /* A pill with nothing behind it here is not a choice. An ACTIVE
                 one always stays, or turning it on would make the control that
                 turns it off disappear. */
              if (qf.isActive) return true;
              if (qf.label === 'NLH') return poolFacts.games.has('NLH');
              if (qf.label === 'PLO') return poolFacts.games.has('PLO');
              if (qf.label === 'Mixed') return poolFacts.mixed;
              if (qf.label === 'Ladies') return poolFacts.ladies;
              if (qf.label === 'Seniors') return poolFacts.seniors;
              return true;
            });
            return (
              <div className="filter-quick-row">
                {quickFilters.map(qf => (
                  <button key={qf.label} className={`filter-chip ${qf.isActive ? 'active' : ''}`}
                    style={{minWidth:0,padding:0}}
                    onClick={qf.toggle}
                  >{qf.label}</button>
                ))}
              </div>
            );
          })()}

          {/* Date Range Slider */}
          {sectionsReady && dateBounds.totalDays > 0 && (() => {
            const { minDate, maxDate, totalDays } = dateBounds;
            const fromIdx = filters.dateFrom ? Math.max(0, daysBetween(minDate, filters.dateFrom)) : 0;
            const toIdx = filters.dateTo ? Math.min(totalDays, daysBetween(minDate, filters.dateTo)) : totalDays;
            const fromDate = addDays(minDate, fromIdx);
            const toDate = addDays(minDate, toIdx);
            const pctL = (fromIdx / totalDays) * 100;
            const pctR = (toIdx / totalDays) * 100;
            return (
              <div className="filter-group filter-row filter-daterange-cell" style={{marginBottom:'var(--subrow)'}}>
                <label style={{fontSize:'calc(var(--gu) * 1.104)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)',marginBottom:0,display:'block',fontWeight: 'var(--fw-bold)',textTransform:'uppercase',letterSpacing:'0.05em'}}>Date Range</label>
                <div style={{padding:'0 calc(var(--subrow) * 0.75)'}}>
                  <div className="date-slider-wrap">
                    <div className="date-slider-track" />
                    <div className="date-slider-fill" style={{left: pctL + '%', right: (100 - pctR) + '%'}} />
                    <input type="range" className="date-slider-input" min={0} max={totalDays} value={fromIdx}
                      onChange={e => {
                        const v = Math.min(Number(e.target.value), toIdx);
                        setFilters(f => ({...f, dateFrom: v <= 0 ? '' : addDays(minDate, v)}));
                      }}
                    />
                    <input type="range" className="date-slider-input" min={0} max={totalDays} value={toIdx}
                      onChange={e => {
                        const v = Math.max(Number(e.target.value), fromIdx);
                        setFilters(f => ({...f, dateTo: v >= totalDays ? '' : addDays(minDate, v)}));
                      }}
                    />
                  </div>
                  <div className="date-slider-labels">
                    <label className="date-slider-date-link">
                      {fmtShortDate(fromDate)}
                      <input type="date" value={fromDate} min={minDate} max={toDate}
                        onChange={e => {
                          const v = e.target.value;
                          if (!v) { setFilters(f => ({...f, dateFrom: ''})); return; }
                          setFilters(f => ({...f, dateFrom: daysBetween(minDate, v) <= 0 ? '' : v}));
                        }}
                      />
                    </label>
                    <label className="date-slider-date-link">
                      {fmtShortDate(toDate)}
                      <input type="date" value={toDate} min={fromDate} max={maxDate}
                        onChange={e => {
                          const v = e.target.value;
                          if (!v) { setFilters(f => ({...f, dateTo: ''})); return; }
                          setFilters(f => ({...f, dateTo: daysBetween(minDate, v) >= totalDays ? '' : v}));
                        }}
                      />
                    </label>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Online rooms — a floor and a series switch, per site.
              Only rendered when online events are actually in the pool and
              showing: a control for rooms that are not on screen is noise, and
              one that cannot change anything reads as broken. */}
          {sectionsReady && filters.showOnline !== false && onlineSitesInPool.length > 0 && (
          <div className="filter-group filter-span2">
            {sectionHead('Online rooms', values.online, onlineOpen, () => setOnlineOpen(o => !o))}
            {onlineOpen && (<div style={{display:'flex',flexDirection:'column',gap:'calc(var(--subrow) * 1)'}}>
              <div style={{fontSize:'calc(var(--gu) * 1.031)',color:'var(--text-muted)',textTransform:'none',letterSpacing:0,lineHeight:1.4}}>
                One buy-in floor cannot fit every room — these run from $1 to $25,500.
              </div>
              <label style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 0.75)',fontSize:'calc(var(--gu) * 1.149)',textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text)'}}>
                <input type="checkbox"
                  checked={onlineSitesInPool.every(s => !(filters.siteRules || {})[s.key]?.hidden)}
                  ref={el => { if (el) {
                    const off = onlineSitesInPool.filter(s => (filters.siteRules || {})[s.key]?.hidden).length;
                    el.indeterminate = off > 0 && off < onlineSitesInPool.length;
                  } }}
                  onChange={e => setFilters(f => {
                    const next = { ...(f.siteRules || {}) };
                    for (const s of onlineSitesInPool) {
                      const merged = { ...(next[s.key] || {}), hidden: !e.target.checked };
                      if (siteRuleIsEmpty(merged)) delete next[s.key];
                      else next[s.key] = merged;
                    }
                    return { ...f, siteRules: next };
                  })}
                  style={{margin:0}} />
                All rooms
              </label>
              <OnlineRoomRules sites={onlineSitesInPool} siteRules={filters.siteRules} setFilters={setFilters} />
              {activeSiteRuleCount > 0 && (
                <button onClick={() => setFilters(f => ({ ...f, siteRules: {} }))} style={{
                  alignSelf:'flex-start',background:'none',border:'none',color:'var(--text-muted)',
                  fontSize:'calc(var(--gu) * 1.149)',cursor:'pointer',padding:0,textTransform:'none',letterSpacing:0,
                }}>
                  Clear room rules
                </button>
              )}
            </div>)}
          </div>
          )}

          {/* Series */}
          {sectionsReady && (<>
          <div className="filter-group filter-span2">
            {sectionHead('Series', values.series, whereOpen, () => setWhereOpen(w => !w))}
            {whereOpen && (<div style={{display:'flex',flexDirection:'column',gap:'calc(var(--subrow) * 0.75)'}}>
              <label style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 1)',fontSize:'calc(var(--gu) * 1.208)',fontWeight: 'var(--fw-bold)',textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text)'}}>
                <input type="checkbox"
                  checked={!filters.hiddenVenues || filters.hiddenVenues.length === 0}
                  ref={el => { if (el) el.indeterminate = filters.hiddenVenues && filters.hiddenVenues.length > 0 && filters.hiddenVenues.length < availableVenues.length; }}
                  onChange={e => setFilters(f => ({...f, hiddenVenues: e.target.checked ? [] : availableVenues.map(v => v.venue)}))}
                  style={{marginTop:'calc(var(--subrow) * 0.125)'}}
                /> All
              </label>
              <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'calc(var(--subrow) * 0.5) calc(var(--subrow) * 1.5)'}}>
                {availableVenues.map(({ venue, series }) => {
                  const hidden = (filters.hiddenVenues || []).includes(venue);
                  return (
                    <label key={venue} style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 0.75)',fontSize:'calc(var(--gu) * 1.208)',fontWeight:400,textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text)'}}>
                      <input type="checkbox" checked={!hidden}
                        onChange={e => setFilters(f => {
                          const hv = f.hiddenVenues || [];
                          return {...f, hiddenVenues: e.target.checked ? hv.filter(v => v !== venue) : [...hv, venue]};
                        })}
                        style={{marginTop:'calc(var(--subrow) * 0.125)',flexShrink:0}}
                      />
                      <span style={{lineHeight:1.3}}>{series}</span>
                    </label>
                  );
                })}
              </div>
            </div>)}
          </div>

          {/* Buy-in / Rake */}
          <div className="filter-group filter-span2">
            {sectionHead('Buy-in / Rake', values.buyin, howMuchOpen, () => setHowMuchOpen(h => !h))}
            {howMuchOpen && (() => {
              /* Only bands that exist here — see poolFacts. */
              const buyinOpts = [
                { key: '0-500', label: 'Under $500' },
                { key: '500-1500', label: '$500 \u2013 $1.5K' },
                { key: '1500-5000', label: '$1.5K \u2013 $5K' },
                { key: '5000-10000', label: '$5K \u2013 $10K' },
                { key: '10000+', label: '$10K+' },
              ].filter(o => poolFacts.bands.has(o.key) || (filters.buyinRanges || []).includes(o.key));
              const rakeOpts = [
                { key: '0-5', label: 'Under 5%' },
                { key: '5-8', label: '5% \u2013 8%' },
                { key: '8-10', label: '8% \u2013 10%' },
                { key: '10-13', label: '10% \u2013 13%' },
                { key: '13+', label: '13%+' },
              ];
              const toggleArr = (arr, key) => arr.includes(key) ? arr.filter(k => k !== key) : [...arr, key];
              const allBuyinChecked = (filters.buyinRanges || []).length === 0;
              const allRakeChecked = (filters.rakeRanges || []).length === 0;
              return (<div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'0 calc(var(--subrow) * 1.5)'}}>
                <div style={{display:'flex',flexDirection:'column',gap:'calc(var(--subrow) * 0.5)'}}>
                  <label style={{fontSize:'calc(var(--gu) * 1.104)',color:'var(--text-muted)',fontWeight: 'var(--fw-bold)',textTransform:'uppercase',letterSpacing:'0.05em',marginBottom:'calc(var(--subrow) * 0.25)'}}>Buy-in</label>
                  <label style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 0.75)',fontSize:'calc(var(--gu) * 1.208)',fontWeight: 'var(--fw-bold)',textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text)'}}>
                    <input type="checkbox" checked={allBuyinChecked}
                      onChange={() => setFilters(f => ({...f, buyinRanges: [], minBuyin: '', maxBuyin: ''}))}
                      style={{marginTop:'calc(var(--subrow) * 0.125)',flexShrink:0}}
                    /><span>All</span>
                  </label>
                  {buyinOpts.map(opt => (
                    <label key={opt.key} style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 0.75)',fontSize:'calc(var(--gu) * 1.208)',fontWeight:400,textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text)'}}>
                      <input type="checkbox" checked={(filters.buyinRanges || []).includes(opt.key)}
                        onChange={() => setFilters(f => ({...f, buyinRanges: toggleArr(f.buyinRanges || [], opt.key), minBuyin: '', maxBuyin: ''}))}
                        style={{marginTop:'calc(var(--subrow) * 0.125)',flexShrink:0}}
                      /><span>{opt.label}</span>
                    </label>
                  ))}
                </div>
                <div style={{display:'flex',flexDirection:'column',gap:'calc(var(--subrow) * 0.5)'}}>
                  <label style={{fontSize:'calc(var(--gu) * 1.104)',color:'var(--text-muted)',fontWeight: 'var(--fw-bold)',textTransform:'uppercase',letterSpacing:'0.05em',marginBottom:'calc(var(--subrow) * 0.25)'}}>Rake</label>
                  <label style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 0.75)',fontSize:'calc(var(--gu) * 1.208)',fontWeight: 'var(--fw-bold)',textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text)'}}>
                    <input type="checkbox" checked={allRakeChecked}
                      onChange={() => setFilters(f => ({...f, rakeRanges: []}))}
                      style={{marginTop:'calc(var(--subrow) * 0.125)',flexShrink:0}}
                    /><span>All</span>
                  </label>
                  {rakeOpts.map(opt => (
                    <label key={opt.key} style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 0.75)',fontSize:'calc(var(--gu) * 1.208)',fontWeight:400,textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text)'}}>
                      <input type="checkbox" checked={(filters.rakeRanges || []).includes(opt.key)}
                        onChange={() => setFilters(f => ({...f, rakeRanges: toggleArr(f.rakeRanges || [], opt.key)}))}
                        style={{marginTop:'calc(var(--subrow) * 0.125)',flexShrink:0}}
                      /><span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>);
            })()}
          </div>

          {/* Variant */}
          <div className="filter-group filter-span2">
            {sectionHead('Variant', values.variant, whichOpen, () => setWhichOpen(w => !w))}
            {whichOpen && (() => {
              const allSelected = filters.selectedGames.length === 0;
              const toggleVariant = (v, checked) => {
                setFilters(f => ({...f, selectedGames: checked ? [...f.selectedGames, v] : f.selectedGames.filter(g => g !== v)}));
              };
              return (<div style={{display:'flex',flexDirection:'column',gap:'calc(var(--subrow) * 0.5)'}}>
                <label style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 1)',fontSize:'calc(var(--gu) * 1.208)',fontWeight: 'var(--fw-bold)',textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text)'}}>
                  <input type="checkbox" checked={allSelected}
                    onChange={() => setFilters(f => ({...f, selectedGames:[]}))}
                    style={{marginTop:'calc(var(--subrow) * 0.125)'}}
                  /> All
                </label>
                <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'calc(var(--subrow) * 0.5) calc(var(--subrow) * 1.5)',paddingLeft:'calc(var(--subrow) * 2.625)'}}>
                {GAME_GROUPS.map(group => {
                  const availVars = group.variants.filter(v => availableGameVariants.has(v));
                  if (availVars.length === 0) return null;
                  const isSingle = availVars.length === 1 && group.variants.length === 1;
                  const groupChecked = availVars.every(v => filters.selectedGames.includes(v));
                  const groupPartial = availVars.some(v => filters.selectedGames.includes(v)) && !groupChecked;
                  if (isSingle) {
                    const v = availVars[0];
                    return (
                      <label key={group.label} style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 1)',fontSize:'calc(var(--gu) * 1.208)',fontWeight:400,textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text)',marginBottom:'calc(var(--subrow) * 0.75)'}}>
                        <input type="checkbox" checked={filters.selectedGames.includes(v)}
                          onChange={e => toggleVariant(v, e.target.checked)}
                          style={{marginTop:'calc(var(--subrow) * 0.125)'}}
                        /> {group.label}
                      </label>
                    );
                  }
                  const needsTopGap = group.label === 'Draw' || group.label === 'Mixed';
                  return (
                    <div key={group.label} style={needsTopGap ? {marginTop:'calc(var(--subrow) * 0.75)'} : undefined}>
                      <label style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 1)',fontSize:'calc(var(--gu) * 1.208)',fontWeight: 'var(--fw-bold)',textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text)'}}>
                        <input type="checkbox" checked={groupChecked}
                          ref={el => { if (el) el.indeterminate = groupPartial; }}
                          onChange={e => {
                            const checked = e.target.checked;
                            setFilters(f => {
                              const without = f.selectedGames.filter(v => !availVars.includes(v));
                              return {...f, selectedGames: checked ? [...without, ...availVars] : without};
                            });
                          }}
                          style={{marginTop:'calc(var(--subrow) * 0.125)'}}
                        /> {group.label}
                      </label>
                      <div style={{display:'flex',flexDirection:'column',gap:'calc(var(--subrow) * 0.25)',paddingLeft:'calc(var(--subrow) * 2.625)',marginTop:'calc(var(--subrow) * 0.25)'}}>
                        {availVars.map(v => (
                          <label key={v} style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 1)',fontSize:'calc(var(--gu) * 1.149)',fontWeight:400,textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text-muted)'}}>
                            <input type="checkbox" checked={filters.selectedGames.includes(v)}
                              onChange={e => toggleVariant(v, e.target.checked)}
                              style={{marginTop:'calc(var(--subrow) * 0.125)'}}
                            /> {v}
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
                </div>
              </div>);
            })()}
          </div>

          {/* Special */}
          <div className="filter-group filter-span2">
            {sectionHead('Special', values.special, specialOpen, () => setSpecialOpen(s => !s))}
            {specialOpen && (
              <div style={{display:'flex',flexDirection:'column',gap:'calc(var(--subrow) * 0.5)',marginTop:'calc(var(--subrow) * 0.5)'}}>
                {[
                  ['bountyOnly', 'Bounty'],
                  ['mysteryBountyOnly', 'Mystery Bounty'],
                  ['headsUpOnly', 'Heads Up'],
                  ['tagTeamOnly', 'Tag Team'],
                  ['employeesOnly', 'Casino Employees'],
                ].map(([key, label]) => (
                  <label key={key} style={{display:'flex',alignItems:'center',gap:'calc(var(--subrow) * 1)',fontSize:'calc(var(--gu) * 1.208)',fontWeight:400,textTransform:'none',letterSpacing:0,cursor:'pointer',color:'var(--text)'}}>
                    <input type="checkbox" checked={!!filters[key]}
                      onChange={() => setFilters(f => ({...f, [key]: !f[key]}))}
                      style={{marginTop:'calc(var(--subrow) * 0.125)'}}
                    /> {label}
                  </label>
                ))}
              </div>
            )}
          </div>

          </>)}

          <div className="filter-group filter-actions fs-actions">
            {/* Clear all keeps the standing choices (the location, the state, the online answers):
                shared-filters.js clearedFilters. Muted while nothing is on. */}
            <button className="btn btn-ghost btn-sm fs-clear" disabled={!chipCount} onClick={() => setFilters(clearedFilters)}>Clear all</button>
            <button className="btn btn-primary btn-sm fs-show" onClick={() => setOpen(false)}>
              {shownCount ? `Show ${shownCount.toLocaleString()} event${shownCount === 1 ? '' : 's'}` : 'Show events'}
            </button>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

/* Keep the list's top row where it is while a filter adds or removes rows ABOVE it (owner, 2026-10-10:
   turning Online on made the schedule jump; it should hold still and only grow downward). Browser
   scroll anchoring does not hold this list on the phone's WebKit, and the desktop pane is arranged
   like the phone (.dk-pane, styles.css) so it behaves the same, so: before the change, note the
   first event row showing under the sticky filters and its distance from that line; after React
   commits, scroll so the same row is back at the same distance. If that row is gone (Online turned
   OFF while an online event was on top), its date group stands in. Measured both times, nothing
   assumed. */
function pinListTopAcross(apply) {
  const c = document.querySelector('.content-area');
  if (!c) { apply(); return; }
  const sticky = c.querySelector('.sticky-filters');
  const line = sticky ? sticky.getBoundingClientRect().bottom : c.getBoundingClientRect().top;
  const firstBelow = (sel) => [...c.querySelectorAll(sel)].find(el => el.getBoundingClientRect().bottom > line + 1);
  const row = firstBelow('.cal-event-row[data-tid]');
  const group = row ? row.closest('[data-date-group]') : firstBelow('[data-date-group]');
  const tid = row && row.getAttribute('data-tid');
  const day = group && group.getAttribute('data-date-group');
  const offset = (row || group) ? (row || group).getBoundingClientRect().top - line : 0;
  apply();
  if (!tid && !day) return;
  // Two frames: one for React's commit, one for the browser's layout of it.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const target = (tid && c.querySelector(`.cal-event-row[data-tid="${tid}"]`)) ||
      (day && c.querySelector(`[data-date-group="${day}"]`));
    if (!target) return;
    const delta = target.getBoundingClientRect().top - line - offset;
    if (Math.abs(delta) > 0.5) c.scrollTop += delta;
  }));
}

export default function TournamentsView({
  tournaments, mySchedule, onToggle,
  onSetCondition, onRemoveCondition, onToggleAnchor, onSetPlannedEntries,
  buddyEvents, onBuddySwap, isAdmin, onAdminEdit, onClearOverrides,
  token, onOpenCalendarView,
  // The view switch (UX picks 20 and 95): All events | Calendar | My schedule.
  onSwitchView, mineCount = 0,
  // Desktop only (docs/desktop-layout.md): a row click selects the event into
  // the detail pane instead of expanding inline. Absent on the phone.
  onSelectEvent, selectedEventId,
  // App improvements 5: { status: 'ok' | 'failed', at } of the list's last request, and a way to ask again.
  listLoad = null, onRetryList = null,
}) {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const deferredSearch = React.useDeferredValue ? React.useDeferredValue(search) : search;
  // Shared with the Calendar tab (utils/shared-filters.js): one set of filters for both.
  const [filters, setFilters] = useSharedFilters();
  // The list re-filters a beat after a pill flips (UX pick 30): the pill answers at once.
  const deferredFilters = React.useDeferredValue ? React.useDeferredValue(filters) : filters;
  // The forgiving search (utils/search.js; UX pick 16), parsed once per query.
  const searchToks = useMemo(() => searchTokens(deferredSearch), [deferredSearch]);
  // The filters that are on, as chips under the sticky rows (UX pick 17).
  const chips = useMemo(() => activeFilterChips(filters), [filters]);
  // Offered as the way out of the filtered-empty state. Clears the search box
  // and every filter back to defaults, including the saved location — a
  // distance radius is usually the thing hiding everything, and leaving it set
  // would make "clear filters" appear to do nothing.
  const clearAllFilters = () => {
    setSearch('');
    /* Everything except the location, which is a standing choice about where
       the user is rather than a filter on one look at the list. The old
       comment here argued the opposite — that a distance radius is usually
       what hides everything, so clearing had to include it — but that made the
       choice disposable, and it is the one filter a user expects to outlive
       the session. */
    setFilters(clearedFilters);
  };
  // Persist location selection across sessions
  const locationMounted = useRef(false);
  useEffect(() => {
    const { userLocation, locationRegion, maxDistance, locationLabel, moreLocations, jurisdiction, jurisdictionManual } = filters;
    const loc = { userLocation, locationRegion, maxDistance, locationLabel, jurisdiction, jurisdictionManual };
    // The places after the first (utils/location-places.js), only when there are any, so a single
    // place is stored exactly as it always was.
    if (moreLocations && moreLocations.length) loc.moreLocations = moreLocations;
    writeLocalLocation(loc);
    /* Not on mount: what this view starts from is this browser's copy, and a new browser has
       none, so pushing it then cleared the account's location before the sync below could read
       it (the next browser to sign in found nothing to follow). A change made here is pushed; the
       sync below pushes a local value up to an account that has none. */
    if (!locationMounted.current) { locationMounted.current = true; return; }
    // Follows the user: localStorage is per-browser, so without this a region
    // picked on the desktop does not exist on the phone.
    pushServerLocation(token, loc);
  }, [filters.userLocation, filters.locationRegion, filters.maxDistance, filters.locationLabel, filters.moreLocations, filters.jurisdiction, filters.jurisdictionManual]);
  // Persist the standing-preference filters — the online toggle and per-site room
  // rules especially, plus the filter-bar checkboxes and the wizard's game/buy-in
  // answers — so a selection made in the bar survives a reload, not just one made
  // in the onboarding wizard. Only non-default fields are stored (matching the
  // wizard), so the saved blob stays small and a field reset to default really
  // clears. Location has its own persistence above;   // and never stored; a one-look date range stays session-only.
  useEffect(() => {
    const KEYS = ['showOnline', 'siteRules', 'onlyAvailableOnline', 'hideSatellites', 'hideRestarts',
      'hideSideEvents', 'selectedGames', 'mixedOnly', 'buyinRanges', 'eventKind'];
    const out = {};
    for (const k of KEYS) {
      const v = filters[k];
      if (v !== undefined && JSON.stringify(v) !== JSON.stringify(DEFAULT_FILTERS[k])) out[k] = v;
    }
    writeLocalFilters(out);
  }, [filters.showOnline, filters.siteRules, filters.onlyAvailableOnline, filters.hideSatellites, filters.hideRestarts,
    filters.hideSideEvents, filters.selectedGames, filters.mixedOnly, filters.buyinRanges, filters.eventKind]);
  /* The account's copy, once we have a token. localStorage has already painted
     so there is no flash; this only corrects it when the choice was made on
     another device.

     Three cases, and the third is the one that matters. undefined means the
     server has no opinion (guest, offline, failed) — leave the local value
     alone. null means the account explicitly has none — adopt that, because
     the user cleared it somewhere else. And a local value against an empty
     account is the migration case: every existing user has a localStorage
     choice and an empty column, so pushing local UP is right, where clearing
     would throw away a setting they made. */
  const locationSynced = useRef(false);
  useEffect(() => {
    if (locationSynced.current || !token) return;
    locationSynced.current = true;
    let cancelled = false;
    fetchServerLocation(token).then(remote => {
      if (cancelled || remote === undefined) return;
      const local = readLocalLocation();
      if (!remote && local && (local.userLocation || local.locationRegion || local.jurisdiction)) {
        pushServerLocation(token, local);
        return;
      }
      setFilters(f => sameLocation(f, remote) ? f : ({
        ...f,
        userLocation: (remote && remote.userLocation) || null,
        locationRegion: (remote && remote.locationRegion) || null,
        maxDistance: (remote && remote.maxDistance) || '',
        locationLabel: (remote && remote.locationLabel) || null,
        moreLocations: (remote && Array.isArray(remote.moreLocations)) ? remote.moreLocations : [],
        jurisdiction: (remote && remote.jurisdiction) || null,
        jurisdictionManual: !!(remote && remote.jurisdictionManual),
      }));
    });
    return () => { cancelled = true; };
  }, [token]);

  /* First-run setup run again while this view is mounted (the location menu's "Run setup
     again"): it has written storage, and this view's state must take the same answers, or the
     list would not change until a reload and the next filter toggle would write the old state
     back over them. The persistence effects above then rewrite storage with what it already
     holds. `location` is present only when setup decided one (null = everywhere). */
  useEffect(() => {
    const onApplied = (e) => {
      const d = (e && e.detail) || {};
      // Everywhere chosen in setup is an answer, not a gap: no worldwide line for it.
      if (Object.prototype.hasOwnProperty.call(d, 'location') && !(d.location && (d.location.userLocation || d.location.locationRegion))) keepWorldwide();
      setFilters(f => {
        const next = { ...f };
        if (Object.prototype.hasOwnProperty.call(d, 'location')) {
          const l = d.location || {};
          next.userLocation = l.userLocation || null;
          next.maxDistance = l.maxDistance || '';
          next.locationRegion = l.locationRegion || null;
          next.locationLabel = l.locationLabel || null;
          next.moreLocations = Array.isArray(l.moreLocations) ? l.moreLocations : [];
          next.jurisdiction = l.jurisdiction || null;
          next.jurisdictionManual = !!l.jurisdictionManual;
        }
        if (d.filters) {
          for (const k of ['selectedGames', 'mixedOnly', 'buyinRanges', 'showOnline', 'onlyAvailableOnline']) {
            if (Object.prototype.hasOwnProperty.call(d.filters, k)) next[k] = d.filters[k];
          }
        }
        return next;
      });
    };
    window.addEventListener('onboarding-applied', onApplied);
    return () => window.removeEventListener('onboarding-applied', onApplied);
  }, []);

  const [filterPanelOpen, setFilterPanelOpen] = useState(false);
  const filterToggleRef = useRef(null);
  const [focusEventId, setFocusEventId] = useState(null);
  /* The list, windowed by day (UX pick 97). Only the days within a screen and a half of the view carry
     their rows; every other day is a placeholder of its last measured height (an estimate before it was
     ever shown), keeping its data-date-group so Today, Next and the date pills still find it. Every row
     of every day used to stay rendered (474 rows, 13.9k nodes on the scratch feed), and showing the tab
     laid them all out again: 0.9 s on a phone, 1.3 s on desktop. The day's element is the same one
     either way, so the observers follow it across the switch. While the tab is hidden its observers
     see nothing (a zero box) and keep what was live, so the tab comes back as it was left. */
  const [liveDates, setLiveDates] = useState(null);   // null: the first window, worked out from today
  const liveRef = useRef(new Set());
  const groupHeights = useRef(new Map());               // date -> its height in r, while it was live
  const listRef = useRef(null);
  const liveAnchor = useRef(null);                      // the day at the top, held still across a change
  const groupIO = useRef(null);
  const groupRO = useRef(null);
  // Track which rows have been tapped open — only those get the full
  // CalendarEventRow with hooks/context. All others render the zero-hook
  // CalendarEventRowLite shell.
  const [activatedIds, setActivatedIds] = useState(() => new Set());
  const activateRow = useCallback((id) => {
    setActivatedIds(prev => { const s = new Set(prev); s.add(id); return s; });
  }, []);
  const todayScrollRef = useRef(null);
  const hasScrolled = useRef(false);
  const stickyFiltersRef = useRef(null);
  // Past dates aren't visible after the initial scroll-to-today and
  // rendering ~50 days of pre-today rows is the bulk of first-paint cost
  // (~250 rows of DOM + reconciliation). Render today onwards first, then
  // backfill past on the next idle tick — useLayoutEffect re-pins today
  // so the user doesn't see the layout shift.
  const [includePast, setIncludePast] = useState(false);

  // Single source of truth for "scroll a date group to the top of the
  // events area" — same landing y as scrollBelowSticky uses for an
  // expanded card, so an intentional day change drops the first event
  // exactly where it would be if the user had just expanded it.
  // Formula: scrollTo(groupAbsTop - filtersH + 4). The date-break (first child
  // of the group) lands 4px ABOVE filtersH below the scrollport top: with the
  // content-area top at viewport 64 and the sticky filters 100px tall, that is
  // 64 + 100 - 4 = 160 — exactly the block's sticky pin line, the 5th primary
  // row (the overlay grid runs from viewport 0 at 8px). Landing == pin, so the block
  // sits flush under the filters from the first paint and does not jump when
  // the user starts scrolling. filtersH is MEASURED, so a change to the
  // filters' padding moves the landing and the pin together. The old "- 2"
  // landed it 6px shy of the pin, off every grid line.
  const landingRef = useRef(null);
  const scrollDateGroupToTop = useCallback((dateGroupEl, behavior = 'smooth') => {
    const container = document.querySelector('.content-area');
    if (!container || !dateGroupEl) return;
    // A jump to a day outside the window (UX pick 97): that day and the next ones until 40 events get
    // their rows first, so the landing is measured on them and lands on rows, not on a stand-in.
    const day = dateGroupEl.getAttribute && dateGroupEl.getAttribute('data-date-group');
    if (day && !liveRef.current.has(day)) {
      const groups = dateGroupsRef.current || [];
      const at = groups.findIndex(g => g.date === day);
      const next = new Set(liveRef.current);
      for (let k = Math.max(0, at - 1), n = 0; at >= 0 && k < groups.length && (k <= at || n < 40); k++) {
        next.add(groups[k].date);
        if (k >= at) n += groups[k].events.length;
      }
      next.add(day);
      liveRef.current = next;
      flushSync(() => setLiveDates(next));
    }
    // Self-measuring landing that worked on device for months: read the actual
    // sticky height from the DOM and land the group's top 2px below it. Robust to
    // whatever the real device layout/safe-area produces (a computed r-target was
    // not, and floated the whole day off the grid on device).
    // Stop the group's top EXACTLY on the bottom edge of the sticky filter rows —
    // filtersH is that block's real rendered height, so the stop is the exact
    // grid line the CSS drew, on any device. No fudge pixels.
    // Rounded UP to a whole pixel (2026-11-27): WebKit keeps a scroll position in whole pixels and drops the
    // fraction, so the day landed up to 1px low (measured 0.06 to 0.1r at 402 and 1440: 22.06r against the
    // filters' 22r), the day above showing in the sliver under the filters, as the hand entry's seat above did.
    // Up, the day rests under 1px high, its top under the filters.
    // Read again every frame and after it lands (utils/land-on.js; owner, 2026-11-28: "clicking today's date pill
    // scrolls here"): a smooth scrollTo went to where the day was at the press, and a day above that took its rows
    // or its room clock row meanwhile, or after, left today a row below the filters with yesterday pinned over it.
    const sel = day ? '[data-date-group="' + day + '"]' : null;
    const target = () => {
      const el = sel ? container.querySelector(sel) : (dateGroupEl.isConnected ? dateGroupEl : null);
      if (!el) return null;
      const stickyEl = container.querySelector('.sticky-filters');
      const filtersH = stickyEl ? stickyEl.getBoundingClientRect().height : 0;
      const groupAbsTop = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
      return Math.max(0, Math.ceil(groupAbsTop - filtersH - 0.01));
    };
    if (landingRef.current) landingRef.current.stop();
    landingRef.current = landOn(container, { target, smooth: behavior === 'smooth',
      observe: [listRef.current, container.querySelector('.sticky-filters')].filter(Boolean) });
  }, []);
  useEffect(() => () => { if (landingRef.current) landingRef.current.stop(); }, []);
  const [locationDropdownOpen, setLocationDropdownOpen] = useState(false);
  const locationBtnRef = useRef(null);
  /* With no location set, the list says it is worldwide and offers Near me (UX pick 9). The ✕ keeps
     everywhere as a deliberate answer, on this device. */
  const [worldwideOk, setWorldwideOk] = useState(() => { try { return localStorage.getItem('locWorldwide') === '1'; } catch { return false; } });
  const keepWorldwide = () => { setWorldwideOk(true); try { localStorage.setItem('locWorldwide', '1'); } catch { /* storage off */ } };
  const nearMe = () => {
    if (typeof window === 'undefined' || window.isSecureContext === false || !navigator.geolocation) { setLocationDropdownOpen(true); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => setFiltersWithScroll(f => ({ ...f, userLocation: { lat: pos.coords.latitude, lng: pos.coords.longitude }, maxDistance: '100', locationRegion: null, locationLabel: 'Current Location' })),
      () => setLocationDropdownOpen(true),
      { enableHighAccuracy: false, timeout: 10000 }
    );
  };
  const [importDropdownOpen, setImportDropdownOpen] = useState(false);
  const importBtnRef = useRef(null);
  const [dateBreakTop, setDateBreakTop] = useState(0);
  const scrollAnchorRef = useRef(null);
  const fabContainerRef = useRef(null);
  const [collapsedDates, setCollapsedDates] = useState(() => {
    try {
      const raw = localStorage.getItem('tournamentsCollapsedDates');
      return raw ? new Set(JSON.parse(raw)) : new Set();
    } catch { return new Set(); }
  });
  const toggleDateCollapsed = (date) => {
    const wasCollapsed = collapsedDates.has(date);
    setCollapsedDates(prev => {
      const next = new Set(prev);
      if (next.has(date)) next.delete(date); else next.add(date);
      try { localStorage.setItem('tournamentsCollapsedDates', JSON.stringify([...next])); } catch {}
      return next;
    });
    // When collapsing, follow up by scrolling the NEXT date group to the
    // sticky-filter line so the user lands on the next day's events
    // instead of staring at a stack of collapsed headers.
    if (!wasCollapsed) {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const container = document.querySelector('.content-area');
        if (!container) return;
        const groups = [...container.querySelectorAll('[data-date-group]')];
        const idx = groups.findIndex(g => g.getAttribute('data-date-group') === date);
        const nextGroup = groups[idx + 1];
        if (nextGroup) scrollDateGroupToTop(nextGroup);
      }));
    }
  };

  // Scroll to today's date group or the next upcoming one — uses the
  // shared helper so the landing y matches scrollBelowSticky.
  const scrollToTodayOrNext = useCallback(() => {
    const container = document.querySelector('.content-area');
    if (!container) return;
    requestAnimationFrame(() => {
      const todayISO = getToday();
      const groups = container.querySelectorAll('[data-date-group]');
      let target = null;
      for (const g of groups) {
        if (g.getAttribute('data-date-group') >= todayISO) { target = g; break; }
      }
      if (!target && groups.length) target = groups[0];
      if (target) {
        scrollDateGroupToTop(target, 'auto');
      } else {
        container.scrollTop = 0;
      }
    });
  }, [scrollDateGroupToTop]);

  /* The window's observers (UX pick 97): one IntersectionObserver over the days, its margin a screen and
     a half above and below the scroller (a share of the root, which the API takes as it is), and one
     ResizeObserver keeping each live day's height. Created once; each render observes the days on show
     (observing an element twice is a no-op). */
  useEffect(() => {
    const root = document.querySelector('.content-area');
    if (!root || typeof IntersectionObserver !== 'function') return undefined;
    const rPx = () => {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;visibility:hidden;width:0;height:calc(var(--subrow) * 100)';
      document.body.appendChild(probe);
      const r = probe.getBoundingClientRect().height / 100;
      probe.remove();
      return r;
    };
    let r = 0;
    groupIO.current = new IntersectionObserver((entries) => {
      let next = null;
      for (const e of entries) {
        const b = e.boundingClientRect;
        if (!b.width && !b.height) continue;   // the tab is hidden: keep the window it had
        const d = e.target.getAttribute('data-date-group');
        const cur = next || liveRef.current;
        if (e.isIntersecting === cur.has(d)) continue;
        next = next || new Set(liveRef.current);
        if (e.isIntersecting) next.add(d); else next.delete(d);
      }
      if (!next) return;
      // Hold the day at the top of the view still: a day above it changing between its placeholder
      // and its rows must not move what is being read (measured in the content's own coordinates, so
      // a scroll meanwhile is not undone).
      const list = listRef.current;
      if (list) {
        const rt = root.getBoundingClientRect().top;
        for (const el of list.children) {
          if (!el.hasAttribute('data-date-group')) continue;
          const q = el.getBoundingClientRect();
          if (q.bottom > rt) { liveAnchor.current = { date: el.getAttribute('data-date-group'), at: q.top - rt + root.scrollTop }; break; }
        }
      }
      liveRef.current = next;
      setLiveDates(next);
    }, { root, rootMargin: '150% 0px' });
    groupRO.current = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
      if (!r) r = rPx();
      for (const e of entries) {
        const d = e.target.getAttribute('data-date-group');
        if (!liveRef.current.has(d)) continue;
        const h = e.target.getBoundingClientRect().height;
        if (h > 0 && r > 0) groupHeights.current.set(d, h / r);
      }
    }) : null;
    return () => {
      if (groupIO.current) groupIO.current.disconnect();
      if (groupRO.current) groupRO.current.disconnect();
      groupIO.current = null; groupRO.current = null;
    };
  }, []);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    for (const el of list.children) {
      if (!el.hasAttribute('data-date-group')) continue;
      if (groupIO.current) groupIO.current.observe(el);
      if (groupRO.current) groupRO.current.observe(el);
    }
  });
  useLayoutEffect(() => {
    const a = liveAnchor.current;
    liveAnchor.current = null;
    const root = document.querySelector('.content-area');
    const list = listRef.current;
    if (!a || !root || !list) return;
    const el = [...list.children].find(c => c.getAttribute('data-date-group') === a.date);
    if (!el) return;
    const delta = (el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop) - a.at;
    if (Math.abs(delta) > 0.5) root.scrollTop += delta;
  }, [liveDates]);

  // When search changes, scroll to today/next
  const prevSearchRef = useRef(deferredSearch);
  useEffect(() => {
    if (deferredSearch === prevSearchRef.current) return;
    prevSearchRef.current = deferredSearch;
    scrollToTodayOrNext();
  }, [deferredSearch]);

  // Wrap setFilters - after filter change, scroll to today/next
  const filterChangeRef = useRef(false);
  const setFiltersWithScroll = useCallback((updater) => {
    filterChangeRef.current = true;
    setFilters(updater);
  }, []);

  useEffect(() => {
    if (!filterChangeRef.current) return;
    filterChangeRef.current = false;
    scrollToTodayOrNext();
  }, [filters]);

  useEffect(() => {
    // The date-break pins under the filter block, so its sticky `top` is the
    // filter block's height. Use the FRACTIONAL height (getBoundingClientRect),
    // not offsetHeight: the bar's real height is sub-pixel (~91.5px from r-based
    // padding), and offsetHeight rounds it to an integer, so the pill pinned ~0.5px
    // off the bar's true bottom — leaving a hairline seam that any cover painted
    // over the pill's top (the clip). Pinning to the exact fractional bottom seats
    // the pill flush against the bar: no gap to cover, nothing clipping the pill.
    const measure = () => {
      if (stickyFiltersRef.current) {
        const h = stickyFiltersRef.current.getBoundingClientRect().height;
        const style = getComputedStyle(stickyFiltersRef.current);
        const mt = parseFloat(style.marginTop) || 0;
        setDateBreakTop(h + mt);
      }
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [filters, search]);
  /* And whenever the block itself changes height, on whichever node it is now (owner's phone, Swiss,
     2026-10-21): a pin measured off a block that was taller then, or off a node since replaced, stayed
     too low, which pushed the day's date down off its card's lines at rest and, scrolled, left a band
     between the filters and the pinned date where the cards showed through. Every render checks the
     node; the observer re-measures on any change of its size. */
  const filtersObserved = useRef({ node: null, ro: null });
  useEffect(() => {
    const node = stickyFiltersRef.current, cur = filtersObserved.current;
    if (node === cur.node || typeof ResizeObserver === 'undefined') return;
    if (cur.ro) cur.ro.disconnect();
    cur.node = node;
    cur.ro = node ? new ResizeObserver(() => {
      const h = node.getBoundingClientRect().height;
      const mt = parseFloat(getComputedStyle(node).marginTop) || 0;
      setDateBreakTop(h + mt);
    }) : null;
    if (cur.ro) cur.ro.observe(node, { box: 'border-box' });
  });
  useEffect(() => () => { if (filtersObserved.current.ro) filtersObserved.current.ro.disconnect(); }, []);

  const scheduleIds = useMemo(() => new Set(mySchedule.map(t => t.id)), [mySchedule]);
  const anchorSet = useMemo(() => new Set(mySchedule.filter(t => t.is_anchor).map(t => t.id)), [mySchedule]);
  const plannedEntriesMap = useMemo(() => {
    const m = {};
    for (const t of mySchedule) m[t.id] = t.planned_entries || 1;
    return m;
  }, [mySchedule]);
  const conditionMap = useMemo(() => {
    const m = {};
    for (const t of mySchedule) {
      const c = extractConditions(t);
      if (c.length > 0) m[t.id] = c;
    }
    return m;
  }, [mySchedule]);

  // Hide series that have ended
  const endedVenues = useMemo(() => {
    const todayISO = getToday();
    const lastDay1ByVenue = {};
    for (const t of tournaments) {
      if (t.is_restart || t.is_satellite) continue;
      const d = normaliseDate(t.date);
      if (!d) continue;
      if (!lastDay1ByVenue[t.venue] || d > lastDay1ByVenue[t.venue]) lastDay1ByVenue[t.venue] = d;
    }
    const ended = new Set();
    for (const [venue, lastDate] of Object.entries(lastDay1ByVenue)) {
      const cutoff = new Date(lastDate + 'T12:00:00');
      cutoff.setDate(cutoff.getDate() + 2);
      // Local date format — toISOString uses UTC and would roll over.
      const cy = cutoff.getFullYear();
      const cm = String(cutoff.getMonth() + 1).padStart(2, '0');
      const cd = String(cutoff.getDate()).padStart(2, '0');
      const cutoffISO = `${cy}-${cm}-${cd}`;
      if (todayISO > cutoffISO) ended.add(venue);
    }
    return ended;
  }, [tournaments]);

  const filtered = useMemo(() => {
    const filters = deferredFilters;
    const passed = tournaments
      .filter(t => {
        if (endedVenues.has(t.venue)) return false;
        if (searchToks.length && !matchesSearchText(t, searchToks, getVenueInfo)) return false;
        // Shared with first-run setup's live count (utils/onboarding.js), so the two agree.
        if (!matchesBuyin(t, filters)) return false;
        if (filters.rakeRanges && filters.rakeRanges.length > 0) {
          if (t.rake_pct == null) return false;
          const r = Number(t.rake_pct);
          const matchesRake = filters.rakeRanges.some(rng => {
            if (rng === '0-5') return r < 5;
            if (rng === '5-8') return r >= 5 && r < 8;
            if (rng === '8-10') return r >= 8 && r < 10;
            if (rng === '10-13') return r >= 10 && r < 13;
            if (rng === '13+') return r >= 13;
            return true;
          });
          if (!matchesRake) return false;
        }
        if (!matchesGames(t, filters)) return false;
        if (filters.hiddenVenues && filters.hiddenVenues.length > 0 && filters.hiddenVenues.includes(t.venue)) return false;
        // One predicate, shared with the panel that builds the option lists, so
        // the two cannot drift and offer an option the list would refuse.
        if (!matchesLocation(t, filters)) return false;
        if (!matchesOnline(t, filters)) return false;
        {
          const specialActive = filters.bountyOnly || filters.mysteryBountyOnly || filters.headsUpOnly || filters.tagTeamOnly || filters.employeesOnly || filters.ladiesOnly || filters.seniorsOnly;
          if (specialActive) {
            let matchesSpecial = false;
            if (filters.bountyOnly && /bounty|mystery millions/i.test(t.event_name)) matchesSpecial = true;
            if (filters.mysteryBountyOnly && /mystery bounty|mystery millions/i.test(t.event_name)) matchesSpecial = true;
            if (filters.headsUpOnly && /heads.up/i.test(t.event_name)) matchesSpecial = true;
            if (filters.tagTeamOnly && /tag.team/i.test(t.event_name)) matchesSpecial = true;
            if (filters.employeesOnly && /employee/i.test(t.event_name)) matchesSpecial = true;
            if (filters.ladiesOnly && /women|ladies/i.test(t.event_name)) matchesSpecial = true;
            if (filters.seniorsOnly && /senior/i.test(t.event_name)) matchesSpecial = true;
            if (!matchesSpecial) return false;
          }
        }
        if (filters.hideSatellites && t.is_satellite) return false;
        if (filters.hideRestarts && t.is_restart) return false;
        if (filters.hideSideEvents && isSideEvent(t)) return false;
        if (filters.eventKind === 'series' && isDaily(t)) return false;
        if (filters.eventKind === 'dailies' && !isDaily(t)) return false;
        if (filters.hiddenMonths && filters.hiddenMonths.length > 0) {
          const m = new Date(t.date).getMonth();
          if (filters.hiddenMonths.includes(m)) return false;
        }
        if (filters.dateFrom && normaliseDate(t.date) < filters.dateFrom) return false;
        if (filters.dateTo && normaliseDate(t.date) > filters.dateTo) return false;
        return true;
      });
    // parseTournamentTime() → parseDateTimeInTz() calls toLocaleString twice
    // per invocation (~1ms each). Array.sort calls the comparator O(n log n)
    // times — for ~500 events that's ~9000 calls × 2 toLocaleStrings = 4s of
    // main-thread blocking. Decorate-sort-undecorate: compute each event's
    // timestamp ONCE up front, sort by the cached values, drop the wrapper.
    const decorated = passed.map(t => {
      const en = t.event_number || '';
      const num = en.startsWith('SAT')
        ? 10000 + parseInt(en.slice(4))
        : (parseInt(en) || 9999);
      return { t, ts: parseTournamentTime(t), num };
    });
    decorated.sort((a, b) => (a.ts - b.ts) || (a.num - b.num));
    return decorated.map(x => x.t);
  }, [tournaments, searchToks, deferredFilters, endedVenues]);
  // The rooms the list shows, for New near you (Features 8): its location filter decides what is near.
  const newNearVenues = useMemo(() => new Set(filtered.map((t) => t.venue)), [filtered]);

  /* "Showing 140 of 1,892": the upcoming events the list shows, of those its location and online
     choices leave with no filter on (the default kinds: no satellites, no restarts). */
  const { shownCount, baseCount } = useMemo(() => {
    const today = getToday();
    const upcoming = (t) => t.venue !== 'Personal' && normaliseDate(t.date) >= today;
    let shown = 0, base = 0;
    for (const t of filtered) if (upcoming(t)) shown += 1;
    for (const t of tournaments) {
      if (!upcoming(t) || endedVenues.has(t.venue)) continue;
      if ((DEFAULT_FILTERS.hideSatellites && t.is_satellite) || (DEFAULT_FILTERS.hideRestarts && t.is_restart)) continue;
      if (!matchesLocation(t, deferredFilters) || !matchesOnline(t, deferredFilters)) continue;
      base += 1;
    }
    return { shownCount: shown, baseCount: base };
  }, [filtered, tournaments, deferredFilters, endedVenues]);

  // The list's day groups, built once per filtered list rather than on every render. Some
  // tournament rows have legacy non-ISO date strings ("May 4, 2026"). Sort by the NORMALISED ISO
  // form so date groups land in true chronological order — otherwise events past the last
  // ISO-formatted date appear out of sequence and look like the schedule was cut off. The sort is
  // stable, so each day keeps filtered's start-time order.
  const dateGroups = useMemo(() => {
    const sorted = [...filtered].sort((a, b) => {
      const an = normaliseDate(a.date);
      const bn = normaliseDate(b.date);
      if (an !== bn) return an < bn ? -1 : 1;
      return 0;
    });
    const groups = [];
    let cur = null;
    for (const t of sorted) {
      const d = normaliseDate(t.date);
      if (!cur || cur.date !== d) {
        cur = { date: d, events: [] };
        groups.push(cur);
      }
      cur.events.push(t);
    }
    return groups;
  }, [filtered]);
  const dateGroupsRef = useRef(null);
  dateGroupsRef.current = dateGroups;

  // Back-to-today FAB
  useEffect(() => {
    const container = document.querySelector('.content-area');
    if (!container) return;

    const todayISO = getToday();
    const hasTodayEvents = filtered.some(t => normaliseDate(t.date) === todayISO);

    const findTarget = () => {
      if (hasTodayEvents) return container.querySelector('[data-today-scroll]');
      const groups = container.querySelectorAll('[data-date-group]');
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
      if (target) scrollDateGroupToTop(target);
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
        if (pastTarget || beforeTarget) {
          fab.classList.add('visible');
        } else {
          fab.classList.remove('visible');
        }
      });
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    requestAnimationFrame(() => onScroll());
    return () => {
      container.removeEventListener('scroll', onScroll);
      fab.remove();
    };
  }, [filtered]);

  // Auto-scroll to today's date group on first mount. Repeat over a few
  // frames: when past dates backfill (and any contentVisibility:auto rows
  // materialise from their intrinsic placeholder), the absolute position
  // of today shifts down; re-firing the scroll converges on the correct
  // spot before the browser paints.
  useLayoutEffect(() => {
    if (hasScrolled.current || !todayScrollRef.current) return;
    hasScrolled.current = true;
    const settle = (remaining) => {
      const el = todayScrollRef.current;
      if (!el) return;
      scrollDateGroupToTop(el, 'auto');
      if (remaining > 0) requestAnimationFrame(() => settle(remaining - 1));
    };
    settle(4);
  }, [filtered, scrollDateGroupToTop]);

  // Re-pin today after past dates backfill so the just-inserted history
  // above doesn't push the visible content down. Multi-frame settle for
  // the same reason as the initial scroll (contentVisibility rows
  // materialise to real sizes over a few frames).
  useLayoutEffect(() => {
    if (!includePast || !todayScrollRef.current) return;
    const settle = (remaining) => {
      const el = todayScrollRef.current;
      if (!el) return;
      scrollDateGroupToTop(el, 'auto');
      if (remaining > 0) requestAnimationFrame(() => settle(remaining - 1));
    };
    settle(4);
  }, [includePast, scrollDateGroupToTop]);

  // Backfill past dates on next idle tick so they don't block first paint.
  useEffect(() => {
    if (includePast) return;
    const ric = window.requestIdleCallback;
    if (ric) {
      const id = ric(() => setIncludePast(true), { timeout: 400 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(() => setIncludePast(true), 50);
    return () => clearTimeout(id);
  }, [includePast]);

  return (
    <div>
      <div className="sticky-filters" ref={stickyFiltersRef}>
        {onSwitchView && <ScheduleSwitch view="tournaments" mineCount={mineCount} onChange={onSwitchView} desktop={!!onSelectEvent} />}
        <div style={{display:'flex',gap:'var(--gu)',alignItems:'center',flexWrap:'wrap',rowGap:'calc(var(--subrow) * 1)'}}>
          {/* Location | filter | calendar, on the column grid: location spans three
              primary columns (26g, 1-27g), then the 1g gutter, a 4g filter button
              (28-32g), 1g, and the 3g calendar button (33-36g) — 35g, rail to rail. */}
          <button
            ref={locationBtnRef}
            className={`filter-chip loc-tile ${placesOf(filters).length ? 'active' : ''}`}
            onClick={() => setLocationDropdownOpen(o => !o)}
            style={{flex:'0 0 auto',width: onSwitchView ? 'calc(var(--gu) * 30)' : 'calc(var(--col) * 3 + var(--gu) * 2)',minWidth:0,height:'calc(var(--subrow) * 4)',boxSizing:'border-box',display:'flex',alignItems:'center',justifyContent:'center',gap:'calc(var(--subrow) * 1)',padding:'0 var(--gu)'}}
            title={locationTitle(filters, LOCATION_REGIONS) || 'All Locations'}
          >
            {/* The bankroll switcher's tile (owner, 2026-10-20): a caps label over the place, a chevron. */}
            <span className="loc-tile-label">Location</span>
            <span className="loc-tile-value" style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',fontSize:'calc(var(--gu) * 1.149)',fontFamily:'var(--font-condensed)',lineHeight:'calc(var(--subrow) * 2)'}}>
              {/* One place as it always read; several by name ("Philadelphia, Las Vegas, Hollywood"). */}
              {locationTileText(filters, LOCATION_REGIONS) || 'All locations'}
            </span>
            <svg className="loc-tile-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
          </button>
          <button
            ref={filterToggleRef}
            className={`filter-chip filter-chip-square ${filterPanelOpen || chips.length ? 'active' : ''}${chips.length ? ' has-filters' : ''}`}
            onClick={() => setFilterPanelOpen(o => !o)}
            style={{flexShrink:0,width:'calc(var(--gu) * 4)'}}
            aria-label={chips.length ? `Filters, ${chips.length} on` : 'Filters'}
          >
            <Icon.filter />
            {chips.length > 0 && <span className="filter-count" aria-hidden="true">{chips.length}</span>}
          </button>
          {/* Calendar chip: tap → switch to Calendar view. Long-press
              (≥500ms) → open a native date picker scoped to today and
              future dates only. Picking a date scrolls the schedule
              list to that date's group. */}
          {/* Calendar chip: tap → switch to Calendar view. Long-press
              date-picker shortcut was removed — the native <input
              type="date"> picker repeatedly broke scrolling on Firefox
              after dismissal (and earlier on iOS Safari). Users pick
              specific dates from Calendar view's calendar icon, which
              opens the same native picker but from a deliberate single
              tap that doesn't run into the same gesture-capture state. */}
          {!onSwitchView && (
            <button
              type="button"
              className="filter-chip filter-chip-square"
              style={{flexShrink:0}}
              title="Calendar view"
              onClick={() => onOpenCalendarView && onOpenCalendarView()}
            >
              <Icon.calendar />
            </button>
          )}
        </div>

        {/* The filters that are on, each removable (UX pick 17); absent when none is. The search is back in
            the filter sheet (owner, 2026-11-13), so a search that is on shows here as the first chip. */}
        {(chips.length > 0 || search) && (
          <div className="filter-chips-row" role="group" aria-label="Filters on">
            {search && (
              <button type="button" className="filter-chip-on snap-g" aria-label={`Remove search ${search}`} onClick={() => setSearch('')}>
                <span className="filter-chip-on-label">{'\u201c' + search + '\u201d'}</span><Icon.x />
              </button>
            )}
            {chips.slice(0, search ? 1 : 2).map(c => (
              <button key={c.key} type="button" className="filter-chip-on snap-g" aria-label={`Remove ${c.label}`}
                onClick={() => setFiltersWithScroll(c.remove)}>
                <span className="filter-chip-on-label">{c.label}</span><Icon.x />
              </button>
            ))}
            {chips.length > (search ? 1 : 2) && (
              <button type="button" className="filter-chip-on filter-chip-more snap-g" onClick={() => setFilterPanelOpen(true)}>
                +{chips.length - (search ? 1 : 2)} more
              </button>
            )}
            <button type="button" className="filter-chips-clear" onClick={() => { setSearch(''); if (chips.length) setFiltersWithScroll(clearedFilters); }}>Clear all</button>
            <span className="filter-chips-count">{shownCount.toLocaleString()} of {baseCount.toLocaleString()}</span>
          </div>
        )}

        <Filters filters={filters} setFilters={setFiltersWithScroll} setFiltersRaw={setFilters} tournaments={tournaments} open={filterPanelOpen} setOpen={setFilterPanelOpen} toggleRef={filterToggleRef} shownCount={shownCount} chipCount={chips.length + (search ? 1 : 0)} search={search} setSearch={setSearch} />

        {locationDropdownOpen && createPortal(
          /* var(--z-scrim), not 998. The PANEL was moved off a 999 literal onto
             var(--z-panel) — which is 400 — and this backdrop was left behind at
             998, so the thing whose only job is to catch taps OUTSIDE the panel
             was sitting on top of it. Every tap inside the dropdown hit this
             div and closed it, which is not an outside-click bug at all: the
             handler never ran, because the tap never reached the panel.
             The two now sit on the token scale in the order they are meant to:
             scrim 300 under panel 400. The target check is belt and braces — it
             closes only for a tap on the backdrop itself, never one that
             reached it from something drawn above. */
          <div data-filter-portal="" style={{position:'fixed',inset:0,zIndex:'var(--z-scrim)'}}
            onClick={(e) => { if (e.target === e.currentTarget) setLocationDropdownOpen(false); }} />,
          document.body
        )}
        {locationDropdownOpen && (() => {
          const btn = locationBtnRef.current;
          const rect = btn ? btn.getBoundingClientRect() : { left: 60, bottom: 100 };
          return createPortal(
            <LocationDropdown
              rect={rect}
              filters={filters}
              setFilters={setFiltersWithScroll}
              onClose={() => setLocationDropdownOpen(false)}
              toast={toast}
              token={token}
            />,
            document.body
          );
        })()}
      </div>

      {!filters.locationRegion && !filters.userLocation && !worldwideOk && (
        <div className="worldwide-line" role="status">
          <span className="worldwide-text">Showing rooms worldwide</span>
          <button type="button" className="worldwide-near" onClick={nearMe}>Near me</button>
          <button type="button" className="worldwide-x" onClick={keepWorldwide} aria-label="Keep showing every room"><Icon.x /></button>
        </div>
      )}

      {/* New series near you, and at rooms you follow (Features 8). */}
      {filtered.length > 0 && (
        <NewNearYouCard tournaments={tournaments} shownVenues={newNearVenues} token={token} onOpenSeries={(v) => setSearch(v)} />
      )}

      {/* Three states kept apart (App improvements 5): the list failed to load, there is no schedule, or the
          filters hide what there is. Only the last says "your filters". */}
      {filtered.length === 0 && tournaments.length === 0 && listLoad && listLoad.status === 'failed' ? (
        <Filtered icon="alert" title="Couldn't load the schedule"
          hint="Nothing is wrong with your filters. Check the connection and try again."
          actions={onRetryList ? [{ label: 'Try again', onClick: onRetryList }] : []} />
      ) : filtered.length === 0 && tournaments.length === 0 ? (
        <Filtered icon="calendar" title="No events listed yet"
          hint="The schedule is empty right now. New series arrive every hour." />
      ) : filtered.length === 0 ? (
        <Filtered
          title="No events match your filters"
          hint="Every event is still here — the current search, venue, date or location filter is hiding them."
          actions={[{ label: 'Clear filters', onClick: clearAllFilters }]}
        />
      ) : (
        <div className="schedule-list-tail" ref={listRef}>
          {(() => {
            const todayISO = getToday();
            const groups = dateGroups;
            // Find today's group index so we render enough to include it
            const todayGroupIdx = groups.findIndex(g => g.date >= todayISO);
            // First paint: skip past dates so initial reconciliation only
            // covers the rows the user can actually see after scroll-to-today.
            // Past gets backfilled on the next idle tick (see includePast).
            const startIdx = includePast || todayGroupIdx < 0 ? 0 : todayGroupIdx;
            /* The window (UX pick 97): until the observer has spoken, the day before today and today
               onwards until 40 events; then whatever it says is near the view. A placeholder stands
               at its day's last measured height, else at the rows' average measured height. */
            let live = liveDates;
            if (!live) {
              live = new Set();
              const at = todayGroupIdx < 0 ? Math.max(0, groups.length - 1) : todayGroupIdx;
              let n = 0;
              for (let k = Math.max(0, at - 1); k < groups.length && (k <= at || n < 40); k++) {
                live.add(groups[k].date);
                if (k >= at) n += groups[k].events.length;
              }
            }
            liveRef.current = live;
            let seenR = 0, seenRows = 0;
            for (const g of groups) {
              const h = groupHeights.current.get(g.date);
              if (h != null && g.events.length) { seenR += h - 5; seenRows += g.events.length; }
            }
            const rowR = seenRows ? Math.max(4, seenR / seenRows) : 12;
            let scrollRefAssigned = false;
            return groups.slice(startIdx).map((group, gi) => {
              const isToday = group.date === todayISO;
              const past = group.date < todayISO;
              const dateObj = new Date(group.date + 'T12:00:00');
              const monthAbbr = MONTHS[dateObj.getMonth()];
              const dayOfWeek = ['Su','M','Tu','W','Th','F','Sa'][dateObj.getDay()];
              const dayNum = String(dateObj.getDate()).padStart(2, '0');
              const needsRef = !scrollRefAssigned && group.date >= todayISO;
              if (needsRef) scrollRefAssigned = true;
              const dayEventCount = group.events.filter(t => !t.is_restart).length;
              const isCollapsed = collapsedDates.has(group.date);
              const isLive = isCollapsed || live.has(group.date);
              const standIn = isLive ? null : (groupHeights.current.get(group.date) ?? (5 + group.events.length * rowR));
              return (
                <div key={group.date} ref={needsRef ? todayScrollRef : undefined} data-today-scroll={needsRef ? 'true' : undefined} data-date-group={group.date}
                  style={{marginTop: gi === 0 ? 0 : 'var(--subrow)', ...(standIn != null ? { height: `calc(var(--subrow) * ${standIn.toFixed(3)})` } : null)}}>
                  {isLive && <DateBreak date={group.date} top={dateBreakTop} isToday={isToday} eventCount={dayEventCount} collapsed={isCollapsed} onToggle={() => toggleDateCollapsed(group.date)} onPillClick={(e) => { e.stopPropagation(); const grp = e.currentTarget.closest('[data-date-group]'); if (grp) scrollDateGroupToTop(grp); }} />}
                  {isLive && !isCollapsed && group.events.map(t => {
                    // Yesterday's event still running past midnight needs the full row for its live
                    // clock too (clockAskable: started within 18 h, not known complete).
                    // Decided by time, not by the date group (App improvements 3): after the phone's midnight a card
                    // still registering (its close ahead, or its room clock in the 18 h window) keeps its late-reg
                    // line and full colour in yesterday's group.
                    const openNow = past && !t.clock_ended_at && (clockAskable(t) || (() => { const c = lateRegCloseOf(t); return !isNaN(c) && c > Date.now(); })());
                    const rowPast = past && !openNow;
                    const needsFull = isToday || openNow || activatedIds.has(t.id) || focusEventId === t.id || clockAskable(t);
                    return (
                    /* No content-visibility: the window does that job now, and a row it skipped came
                       back 13r tall after every remount, so a live day's measured height was wrong. */
                    <div key={t.id}>
                      {needsFull ? (
                        <CalendarEventRow
                          tournament={t}
                          isInSchedule={scheduleIds.has(t.id)}
                          onToggle={onToggle}
                          isPast={rowPast}
                          showMiniLateReg={isToday || openNow}
                          focusEventId={focusEventId}
                          conditions={conditionMap[t.id] || []}
                          onSetCondition={onSetCondition}
                          onRemoveCondition={onRemoveCondition}
                          allTournaments={tournaments}
                          isAnchor={anchorSet.has(t.id)}
                          onToggleAnchor={onToggleAnchor}
                          plannedEntries={plannedEntriesMap[t.id] || 1}
                          onSetPlannedEntries={onSetPlannedEntries}
                          buddyEvents={buddyEvents}
                          onBuddySwap={onBuddySwap}
                          scheduleIds={scheduleIds}
                          isAdmin={isAdmin}
                          onAdminEdit={onAdminEdit}
                          onClearOverrides={onClearOverrides}
                          initialOpen={activatedIds.has(t.id)}
                          onSelect={onSelectEvent}
                          selected={onSelectEvent ? selectedEventId === t.id : undefined}
                        />
                      ) : (
                        <CalendarEventRowLite
                        onToggle={onToggle}
                          tournament={t}
                          isInSchedule={scheduleIds.has(t.id)}
                          isPast={rowPast}
                          isAnchor={anchorSet.has(t.id)}
                          conditions={conditionMap[t.id]}
                          onExpand={() => activateRow(t.id)}
                          onSelect={onSelectEvent}
                          selected={onSelectEvent ? selectedEventId === t.id : undefined}
                        />
                      )}
                    </div>
                    );
                  })}
                </div>
              );
            });
          })()}
        </div>
      )}

      <div ref={fabContainerRef} />
    </div>
  );
}
