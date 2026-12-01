import { ComingUpCard, StatementCard, SweatBlock, SeriesCards } from './BackerExtras.jsx';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Avatar from './Avatar.jsx';
import SettleInline from './SettleInline.jsx';
import useWordmarkFit from '../hooks/useWordmarkFit.js';
import Icon from './Icon.jsx';
import GridOverlay from './GridOverlay.jsx';
import ThemeButton from './ThemeButton.jsx';
import BackerChart, { RangeStrip } from './BackerChart.jsx';
import useBackerPush from '../hooks/useBackerPush.js';
import useInkBalance from '../hooks/useInkBalance.js';
import useThemeChoice from '../hooks/useThemeChoice.js';
import { useToast } from '../contexts/ToastContext.jsx';
import { API_URL } from '../utils/api.js';
import { isAppAdminToken } from '../utils/session-claims.js';
import { settleView, partCents, paymentView, usd } from '../utils/backer-settle.js';
import { VENUE_MAP, getVenueBrandColor, getVenueInfo, getStripAbbr, getVenueCoords } from '../utils/utils.js';
import {
  summarize, groupByMonth, withPayments, shareSeries, rangeOptions, stripFor, monthLabel, RANGE_NOUN,
  fmtSignedCents, fmtHours, fmtDay, plural, tone, bbStats, eventBb, settlementCountdown, weekLines,
} from '../utils/backer-page.js';
import './backer-page.css';
import { SwissLines } from './SwissParts.jsx';

/**
 * A backer's private page, /b/<token> (owner, 2026-10-13: "the full futuregame design treatment.
 * Every session is an event card", and a graph). No login, nav or rail: App.jsx renders this
 * before anything else when the path is a backer link, and the server serves the app shell there
 * (server.js app.get('/b/:token')) with no-store, noindex and no-referrer, since the token in the
 * URL is the backer's whole authentication.
 *
 * Phone first; on a desktop window the same 37g column, centred (.app-shell without is-desktop):
 * this is a page to read, one column wide.
 *
 *   top bar     the wordmark, the notifications pill and the theme
 *               button (8r)
 *   hero        the name (display face) and the stakes summary
 *   total       running total, signed and toned, over sessions · hours · the player's bb/hr (BB/hr for
 *               limit games; computed here from the feed's events, utils/bb-hr.js) · opening (a 12r card)
 *   graph       the share over time (BackerChart), with 1M / 3M / YTD / All when history allows
 *   sessions    month breaks in the Schedule's date-break language, sticky, each session an event
 *               card: the room's strip, the game, the date, hours and bb/hr, the result and the share
 *
 * Themes: the top bar carries the app's own theme button (ThemeButton, hooks/useThemeChoice.js: dark,
 * dusk, light, cloudy, stored as localStorage['theme'] like the app's, so one device has one
 * preference). With nothing stored the page follows the device (prefers-color-scheme); contrast
 * always follows the device (prefers-contrast). Both are set before first paint by index.html's head
 * script and kept in step by the hook and by useDeviceContrast below.
 * Arithmetic and formatting: utils/backer-page.js (tested). Layout: backer-page.css.
 */

/* The admin-only layout grid (owner, 2026-10-15), as the app has it: shown to a device signed in to
   the app as an admin (the app's own token, read here only to decide whether to offer the overlay;
   utils/session-claims.js, as App.jsx reads it), on and off with the app's own setting
   (localStorage gridOverlay), and ?gridOverlay=1 still forces it for anyone (the guards). */
export function deviceIsAppAdmin() {
  try {
    return isAppAdminToken(localStorage.getItem('token') || sessionStorage.getItem('token') || '');
  } catch { return false; }
}

export function useDeviceContrast() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const more = window.matchMedia ? window.matchMedia('(prefers-contrast: more)') : { matches: false, addEventListener() {}, removeEventListener() {} };
    const apply = () => root.setAttribute('data-contrast', more.matches ? 'high' : 'normal');
    apply();
    more.addEventListener('change', apply);
    return () => more.removeEventListener('change', apply);
  }, []);
}

/* A classic scrollbar's width, in g (0 where scrollbars overlay, as on every phone). On a window
   with room for it the shell is widened by that much (backer-page.css --bp-sb-g), so the content
   beside the scrollbar keeps its whole 35g, as the desktop panes do (useDesktopLayout.js). */
export function useScrollbarAllowance(ref) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;visibility:hidden;overflow:scroll;width:calc(var(--gu) * 10);height:calc(var(--gu) * 10)';
      document.body.appendChild(probe);
      const g = probe.getBoundingClientRect().width / 10;
      const px = probe.offsetWidth - probe.clientWidth;
      probe.remove();
      const sbG = px > 0 && g ? Math.round((px / g) * 1e4) / 1e4 : 0;
      const room = g && window.innerWidth / g >= 37 + sbG - 1e-6;
      el.style.setProperty('--bp-sb-g', room ? String(sbG) : '0');
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [ref]);
}

const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** The graph's range: one 35g x 4r strip of whole-g segments (the bankroll overview's segmented
 *  strip, drawn here so the page does not load the bankroll chunk). A radio group. */
/* The live beacon (owner, 2026-10-16): the player is at a table now, and what. From
   GET /api/backer/:token/live (lib/backer-live.js), polled each minute while the page is visible.
   A card under the name, before the running total: "Playing now" with a pulsing dot, the game or the
   event in the display face, the room and when it started. Nothing about money. */
const LIVE_POLL_MS = 60000;
function useLiveSession(token) {
  const [live, setLive] = useState(null);
  useEffect(() => {
    let off = false;
    const check = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetch(`${API_URL}/backer/${token}/live`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (!off) setLive(d && d.live ? d.live : null); })
        .catch(() => {});
    };
    check();
    const id = setInterval(check, LIVE_POLL_MS);
    const onVis = () => { if (!document.hidden) check(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { off = true; clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
  }, [token]);
  return live;
}
function liveSince(since, now = Date.now()) {
  const t = Date.parse(since);
  if (!Number.isFinite(t)) return '';
  const clock = new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const mins = Math.max(0, Math.round((now - t) / 60000));
  const run = mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ''}`;
  return `since ${clock} · ${run}`;
}
/** The minutes past the hour since the session started, as an angle (the Swiss theme draws the
 *  beacon as a filling clock face from it; catalogue item 44). */
function liveSweep(since) {
  const t = Date.parse(since);
  if (!Number.isFinite(t)) return '0deg';
  const min = Math.max(0, (Date.now() - t) / 60000) % 60;
  return Math.round((min / 60) * 360) + 'deg';
}

/* Playing now in the session card's form (Bankroll design 74): the room's strip, the pulsing dot and
   "Playing now · Cash game" where the date goes, the game as the title, and the time at the table where a
   finished session shows the share, "since 3:51 AM" under it. Never money. A room with the neutral strip
   keeps its name as the stage line. */
function LiveBeacon({ live, children }) {
  const what = live.kind === 'cash' ? 'Cash game' : 'Tournament';
  // A series' event in play comes here too (BackerExtras SeriesCard): it may be bagged, and says how it stands.
  // "Playing now" alone for a tournament (owner, 2026-11-30: "No need for tournament after playing now"); a cash game keeps its word.
  const state = live.state || 'Playing now';
  const strip = stripFor(live.room || '', VENUE_MAP);
  const abbr = strip.abbr || (live.room ? getVenueInfo(live.room).abbr : null) || null;
  const since = liveSince(live.since);
  const [clock, run] = since ? [since.replace(/^since /, '').split(' · ')[0], since.split(' · ')[1]] : ['', ''];
  return (
    <section className="cal-event-row bp-session bp-live anchor" aria-live="polite" aria-label={`Playing now: ${live.title}${live.room ? ', ' + live.room : ''}`}
      // The Schedule's priority outline (owner, 2026-11-30: "give the live pane the priority outline"): the anchor ring
      // in the room's colour, over the strip and the content.
      style={{ '--anchor-color': abbr ? getVenueBrandColor(abbr) : 'var(--border-strong)' }}>
      <div className={'cal-venue-strip' + (abbr ? '' : ' is-neutral')} aria-hidden="true"
        style={{ background: abbr ? getVenueBrandColor(abbr) : 'var(--border-strong)', color: '#ffffff' }}>
        <span className="venue-strip-abbr">{abbr ? getStripAbbr(abbr) : ''}</span>
      </div>
      <div className="cal-event-row-content">
        <div className="cal-event-bar">
          <div className="cal-bar-row1">
            <span className="cal-event-time bp-live-when">
              {state === 'Playing now' && <span className="bp-live-dot" aria-hidden="true" style={{ '--sweep': liveSweep(live.since) }} />}<span>{state}{live.kind === 'cash' ? ` · ${what}` : ''}{live.money && <> · <span className={'bp-live-money' + (live.money.itm ? ' is-itm' : '')}>{live.money.text}</span></>}</span>
            </span>
            <span className="cal-event-money">
              <span className="cal-event-buyin bp-live-run">{run}</span>
              {clock && <span className="cal-event-gtd">since {clock}</span>}
            </span>
          </div>
          <div className="cal-bar-row2">
            <span className="cal-event-name" title={live.title}>
              {live.stage ? (<><span className="cal-event-base">{live.title}</span><span className="cal-event-stage">{live.stage}</span></>)
                : !abbr && live.room ? (<><span className="cal-event-base">{live.title}</span><span className="cal-event-stage">{live.room}</span></>) : live.title}
            </span>
          </div>
          {/* Where they sit (Features 12), and the run's chips where the player shares them (23). */}
          {live.seat && <div className="bx-seat">{live.seat}</div>}
          {live.sweat && <SweatBlock sweat={live.sweat} />}
          {children}
        </div>
      </div>
    </section>
  );
}

function PushPill({ push }) {
  const { state } = push;
  if (state === 'unsupported' || state === 'unavailable' || state === 'checking') return null;
  const on = state === 'on';
  const blocked = state === 'blocked';
  const busy = state === 'busy';
  const label = blocked ? 'Notifications blocked' : on ? 'Notifications on' : busy ? 'One moment' : 'Notify me';
  return (
    <button type="button" className={'bp-push snap-g' + (on ? ' is-on' : '') + (blocked ? ' is-blocked' : '')}
      aria-pressed={blocked ? undefined : on} disabled={blocked || busy}
      title={blocked ? 'Allow notifications for futurega.me in your browser settings to get them' : on ? 'Turn notifications off' : 'Get a notification after each session'}
      onClick={on ? push.disable : push.enable}>
      <Icon.bell /><span className="bp-push-label">{label}</span>
    </button>
  );
}

/* The player's full name, the page's heading (owner, 2026-11-30: "put the player's name at the top of the page that
   the backer sees"; until then the heading was the backer's own name and the player's sat small in the top bar).
   One player today; when backers belong to other players, this comes from the feed. */
const PLAYER = 'Ethan Bennett';

/* The backer as the signed-in person, as the app's own top bar shows its user (owner, 2026-11-30: "just put the normal
   upper right menu with M. Goulet logged in"): the avatar and the name, opening the app's menu with who it is and the
   page's notifications. The link is the sign-in, so there is nothing to sign out of. */
function UserChip({ who, push }) {
  const [open, setOpen] = useState(false);
  const st = push ? push.state : 'unavailable';
  const pushRow = !!push && !['unsupported', 'unavailable', 'checking'].includes(st);
  const on = st === 'on', blocked = st === 'blocked', busy = st === 'busy';
  return (
    <>
      <button type="button" className="username-chip snap-g bp-user" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Avatar username={who} size={22} style={{ flexShrink: 0 }} />
        <span>{who}</span>
      </button>
      {open && createPortal(
        <>
          <div className="bp-um-scrim" onClick={() => setOpen(false)} />
          <div className="bp-um" role="menu">
            <div className="um-head">
              <Avatar username={who} size={0} style={{ width: 'calc(var(--subrow) * 4)', height: 'calc(var(--subrow) * 4)', fontSize: 'var(--fs-xs)' }} />
              <span className="um-who">
                <span className="um-name">{who}</span>
                <span className="um-handle">Backer · Signed in</span>
              </span>
            </div>
            {pushRow && (
              <button type="button" className="um-row" role="menuitem" disabled={blocked || busy}
                title={blocked ? 'Allow notifications for futurega.me in your browser settings to get them' : undefined}
                onClick={() => { setOpen(false); (on ? push.disable : push.enable)(); }}>
                <span className="um-icon" aria-hidden="true"><Icon.bell /></span>
                <span className="um-label">{blocked ? 'Notifications blocked' : on ? 'Turn notifications off' : busy ? 'One moment' : 'Notify me'}</span>
              </button>
            )}
          </div>
        </>,
        document.body
      )}
    </>
  );
}

export function TopBar({ push, theme, who }) {
  const wordmarkRef = useRef(null);
  useWordmarkFit(wordmarkRef);
  return (
    <header className="top-bar bp-top">
      {/* The wordmark over "action" (owner, 2026-11-30: "under futuregame put the subtitle action"). */}
      <div className="top-bar-title">
        <h1 ref={wordmarkRef}>futurega.me</h1>
        <small>action</small>
      </div>
      {/* The theme button, then the backer as the app shows its signed-in user, right-aligned on the 1g margin and
          centred on the bar's 4r line. Before the name is known, the notifications pill as before. */}
      <div className="bp-top-actions">
        {!who && push && <PushPill push={push} />}
        <ThemeButton theme={theme.theme} nextThemeLabel={theme.nextThemeLabel} onToggle={theme.toggleTheme} />
        {who && <UserChip who={who} push={push} />}
      </div>
    </header>
  );
}

/** One session, as the Schedule's event card (owner, 2026-10-15: "as close to the schedule card as
 *  possible, just swapping out information"). The same markup and classes as CalendarEventRow, so
 *  it is the same card on the same grid: the room's strip down the left (its full name when open),
 *  the date and hours where the start time goes, the backer's share where the buy-in goes and what
 *  it is a share of where the guarantee goes, the game as the title with the room under it as a
 *  flight's stage line, and the bb/hr where the late-reg line goes. A tap opens it like the
 *  Schedule's: the session's figures in the detail grid, then the owner's notes in the notes line. */
function SessionCard({ e }) {
  const strip = stripFor(e.venue, VENUE_MAP);
  const share = Number(e.shareCents) || 0;
  const result = Number(e.sessionResultCents) || 0;
  const pct = Number(e.pct) || 0;
  const pctText = (Math.round(pct * 100) / 100).toString();
  // The player's bb/hr for this session, when its game names a big blind (utils/bb-hr.js).
  const bb = eventBb(e);
  // A room VENUE_MAP doesn't name takes the Schedule's derived code (getVenueInfo).
  const abbr = strip.abbr || (strip.name ? getVenueInfo(strip.name).abbr : null) || null;
  const notes = typeof e.notes === 'string' ? e.notes.trim() : '';
  const subtitle = typeof e.subtitle === 'string' ? e.subtitle.trim() : '';
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((v) => !v);
  // The notes line seated on the grid however many lines it wraps to, as CalendarEventRow seats
  // its own: the cell is 2r + 3r per extra line, measured after layout.
  const notesCellRef = useRef(null);
  useLayoutEffect(() => {
    const cell = notesCellRef.current;
    if (!open || !cell) return;
    const p = cell.firstElementChild;
    if (!p) return;
    cell.style.minHeight = '';
    const r = parseFloat(getComputedStyle(cell).minHeight) / 2;
    if (!r) return;
    cell.style.minHeight = '0px';
    const lines = Math.max(1, Math.round((p.getBoundingClientRect().height - 1.2 * r) / (3 * r)) + 1);
    cell.style.minHeight = `calc(var(--subrow) * ${2 + (lines - 1) * 3})`;
  }, [open, notes]);
  return (
    <li className={'cal-event-row bp-session' + (open ? ' open' : '')}>
      <div className={'cal-venue-strip' + (abbr ? '' : ' is-neutral')} aria-hidden="true" onClick={toggle}
        style={{ background: abbr ? getVenueBrandColor(abbr) : 'var(--border-strong)', color: '#ffffff', cursor: 'pointer' }}>
        <span className="venue-strip-abbr">{abbr ? getStripAbbr(abbr) : ''}</span>
        {open && <span className="venue-strip-full">{(strip.name && getVenueInfo(strip.name).longName) || strip.name || strip.label}</span>}
      </div>
      <div className="cal-event-row-content">
        <div className="cal-event-bar" onClick={toggle} role="button" tabIndex={0} aria-expanded={open}
          onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); } }}>
          <div className="cal-bar-row1">
            <span className="cal-event-time">{fmtDay(e.date)} · {fmtHours(e.hours)}</span>
            <SwissLines name={e.game || 'Session'} stage={subtitle || ''} time={`${fmtDay(e.date)} · ${fmtHours(e.hours)}`} />
            <span className="cal-event-money">
              <span className={'cal-event-buyin bp-amt ' + tone(share)}>{fmtSignedCents(share)}</span>
              <span className="cal-event-gtd">{pctText}% of {fmtSignedCents(result)}</span>
            </span>
          </div>
          <div className="cal-bar-row2">
            {/* The game as the title; the owner's subheading for the session under it, as a flight's
                stage line, typed in the result's or the session's form (owner, 2026-10-15). */}
            <span className="cal-event-name" title={e.game || ''}>
              {subtitle ? (
                <>
                  <span className="cal-event-base">{e.game || 'Session'}</span>
                  <span className="cal-event-stage">{subtitle}</span>
                </>
              ) : (e.game || 'Session')}
            </span>
            {/* bb/hr under the share and what it is of (owner, 2026-10-15), in the money column on
                the title's line, as the Schedule's accolades sit under its guarantee. */}
            {bb && (
              <span className="bp-bb-cell">
                <span className={'cal-event-gtd bp-bb ' + bb.tone}>{bb.text}</span>
              </span>
            )}
          </div>
        </div>
        <div className={'cal-event-chevron' + (open ? ' open' : '')} onClick={toggle}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </div>
        <div className={'cal-event-detail-wrap' + (open ? ' open' : '')} onClick={() => setOpen(false)}>
          <div className="cal-event-detail-inner">
            <div className="cal-event-detail bp-detail">
              {/* The note leads (Bankroll design 75): at reading size, upright, in --text, 2r under the top; the
                  four figures follow in one row. */}
              {notes && <p className="bp-note-lead">{notes}</p>}
              <div className="cal-detail-grid bp-figrow">
                <div className="cal-detail-item">
                  <span className="cal-detail-label">Session</span>
                  <span className={'cal-detail-value bp-amt ' + tone(result)}>{fmtSignedCents(result)}</span>
                </div>
                <div className="cal-detail-item">
                  <span className="cal-detail-label">Your piece</span>
                  <span className="cal-detail-value">{pctText}%</span>
                </div>
                <div className="cal-detail-item">
                  <span className="cal-detail-label">Hours</span>
                  <span className="cal-detail-value">{fmtHours(e.hours)}</span>
                </div>
                {bb && (
                  <div className="cal-detail-item">
                    <span className="cal-detail-label">Win rate</span>
                    <span className={'cal-detail-value bp-bb ' + bb.tone}>{bb.text}</span>
                  </div>
                )}
              </div>

            </div>
          </div>
        </div>
      </div>
    </li>
  );
}

/** A payment in the session list (owner, 2026-10-24): the session card's form, so it sits in the list
 *  like one: a neutral strip reading SENT (owner, 2026-10-25: "Sent", not "Paid"), the date where the time goes, who paid whom as the title, the
 *  amount where the share goes and what it was (Settled, Partial payment, Payout) under it. It is not a
 *  result, so it carries no tone and opens nothing. */
/* A payment is a band across the list (Bankroll design 53), not one more session: 35g x 4r on --surface2,
   the date, an arrow and who sent whom with what it was, the amount in --text (neither gain nor loss). */
function PaymentCard({ p }) {
  const v = paymentView(p, { side: 'backer' });
  return (
    <li className="bp-payband" aria-label={`${v.kind}: ${v.title} ${v.amount}`}>
      <span className="an-cell an-td an-clip bp-pay-date">{fmtDay(p.date)}</span>
      <span className="an-cell an-td an-clip bp-pay-what"><span className="bp-pay-arrow" aria-hidden="true">{'\u2192'}</span> {v.title}<span className="bp-pay-kind"> · {v.kind}</span></span>
      <span className="an-cell an-td an-num an-clip bp-pay-amt">{v.amount}</span>
    </li>
  );
}

/** The time until settlement (owner, 2026-10-15: "we settle on Sundays at noon"), at the foot of the
 *  running total card: the Schedule's late-reg bar (styles.css .late-reg-*), its label and countdown on
 *  one 2r row and the bar under it, draining from a full week to empty at Sunday noon, Eastern. */
function SettlementBar({ waiting = false }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(id); }, []);
  const c = settlementCountdown(now);
  /* UX pick 81 (Goal-Gradient, Parkinson): the bar fills with the week gone, in seven day segments,
     toward a deadline it names; it drained before, grey, labelled only "Settle". While one side has
     pressed Settled it says the handshake is half done, so the open task stays in view. */
  return (
    <div className="late-reg-wrap bp-settle is-filling" aria-label={`Settlement in ${c.text}, Sunday at noon Eastern`}>
      <div className="late-reg-label-row">
        <span className="late-reg-label open">Settles Sun 12 PM ET</span>
        <span className="late-reg-sep" />
        <span className="late-reg-time open">{waiting ? '1 of 2 confirmed' : c.text + ' left'}</span>
      </div>
      <div className="late-reg-bar-bg">
        <div className="late-reg-bar-fill open" style={{ width: `${Math.max(0, Math.min(100, 100 - c.pct))}%` }} />
      </div>
    </div>
  );
}

/** The card's large figure: the running total, and under it the weeks (and payments) that add up to it, newest
 *  first (utils/backer-page.js weekLines; owner, 2026-11-14: "the total up top and then lines for each week that
 *  adds up to it"); one line alone is the total, so then only the total. Re-checked every 30 s, so Sunday noon starts
 *  a new week on an open page. */
function TotalFigures({ feed, total }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(id); }, []);
  const w = weekLines(feed, now);
  /* Who pays whom, in words (UX pick 74): the sign was the owner's convention ("+" = Ethan pays you),
     and a red "-$573" read as "you lost $573". The label carries the direction; the figure loses its
     sign and keeps the reader's colour, green for money coming to them. */
  const who = (c) => (c > 0 ? 'Ethan pays you' : c < 0 ? 'You pay Ethan' : '');
  const bare = (c) => fmtSignedCents(Math.abs(Math.round(Number(c) || 0))).replace(/^\+/, '');
  if (w.lines.length < 2) {
    return (
      <>
        <div className="an-cell an-lbl an-lbl-3">{who(total) || 'Running total'}</div>
        <div className={'an-cell bp-total-val ' + tone(total)}>{bare(total)}</div>
      </>
    );
  }
  return (
    /* The total on top, then the weeks (and payments) that make it up, newest first, adding up to it (owner,
       2026-11-14; utils/backer-page.js weekLines). */
    <div className="bp-total-rows">
      <div className="an-cell an-lbl an-lbl-3">{who(w.totalCents) || 'Running total'}</div>
      <div className={'an-cell bp-total-val bp-total-due ' + tone(w.totalCents)}>{bare(w.totalCents)}</div>
      {w.lines.map(l => (
        <div key={l.key} className="bp-week-line">
          <span className="an-cell an-lbl an-lbl-3">{l.label}</span>
          <span className={'an-cell bp-week-val ' + tone(l.cents)}>{fmtSignedCents(l.cents)}</span>
        </div>
      ))}
    </div>
  );
}

/** Settled (owner, 2026-10-19): the backer's half of the handshake, under the settlement bar. The
 *  balance goes to $0 once the player has pressed it too (Bankroll > Backers); either side can undo
 *  its press until then. utils/backer-settle.js words it; lib/staking/backer-settle.js keeps it. */
function SettleRow({ token, feed, onChange }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // What a press settles: the whole balance (owner, 2026-11-14: "show the full amount owed"). The server
  // works the same figure out (lib/staking/backer-settle.js dueCents) and refuses a different one.
  const total = Math.round(Number(feed.cumulativeCents) || 0);
  const running = Math.round(Number(feed.cumulativeCents) || 0);
  const v = settleView({ settlement: feed.settlement, totalCents: total, runningCents: running, side: 'backer' });
  if (!v) return null;
  // amountCents: the balance this side was shown (the server refuses another); settleCents: a partial
  // payment's amount (owner, 2026-10-24: either side, any time).
  const send = async (action, amountCents, settleCents) => {
    setBusy(true);
    try {
      const r = await fetch(`${API_URL}/backer/${token}/settle`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ action, amountCents, ...(settleCents != null ? { settleCents } : {}) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { if (toast) toast.error(d.error || 'That did not go through. Try again.'); }
      else if (d.completed && toast) {
        toast.success(d.partial ? `${usd(d.amountCents)} payment recorded. The balance is now ${fmtSignedCents(d.balanceCents)}.`
          : 'Settled. The balance is cleared.');
      } else if (settleCents != null && toast) toast.success(`${usd(settleCents)} payment marked. It counts once Ethan confirms.`);
      onChange();
    } catch { if (toast) toast.error('That did not go through. Check your connection.'); }
    finally { setBusy(false); }
  };
  // The handshake in the card (UX pick 79): Settled asks there, Partial payment opens a field there.
  return (
    <div className="bp-settled-row is-inline">
      <SettleInline view={v} busy={busy} btnClass="bp-settled-btn"
        onSend={({ part, settleCents }) => (part ? send('confirm', running, settleCents) : send(v.button.action, v.sendCents))} />
    </div>
  );
}

/** A month break: the Schedule's date-break pill and count (styles.css .schedule-date-break),
 *  sticky at the scroller's top, the month's share at its right end. Its label, "Oct 2026", is
 *  centred on its ink like the Schedule's "DD Mon" (utils/ink-balance.js): a month name starts on
 *  a letter whose bearing differs by month (J reaches left of its origin, A sits on it), ends on
 *  the year's figure, and some rise above the cap height (the l of Jul, the b of Feb). */
function MonthBreak({ g }) {
  const { mon, year } = monthLabel(g.key);
  const labelRef = useRef(null);
  useInkBalance(labelRef, [mon, year]);
  return (
    <div className="schedule-date-break bp-month-break" style={{ top: 0 }}>
      <span className="date-break-pill bp-month-pill">
        <span className="date-break-label bp-month-label" ref={labelRef}>
          <b className="date-break-day">{mon}</b>
          <span className="date-break-mon">{year}</span>
        </span>
      </span>
      <span className="date-break-count">{plural(g.events.length, 'session')}</span>
      <span className="date-break-end bp-month-end">
        <span className={'date-break-dow bp-month-net ' + tone(g.shareCents)}>{fmtSignedCents(g.shareCents)}</span>
      </span>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="bp-skeleton" aria-busy="true" aria-label="Loading your page">
      <div className="bp-hero">
        <div className="skeleton bp-sk-name" />
        <div className="skeleton bp-sk-stakes" />
      </div>
      <div className="skeleton bp-sk-total" />
      <div className="skeleton bp-sk-chart" />
      <ul className="bp-cards">
        {[0, 1, 2].map((i) => (
          <li key={i} className="bp-card bp-sk-card">
            <div className="skeleton bp-sk-strip" style={{ animationDelay: `${i * 90}ms` }} />
            <div className="bp-card-body">
              <div className="skeleton bp-sk-line" style={{ animationDelay: `${i * 90 + 60}ms` }} />
              <div className="skeleton bp-sk-line is-short" style={{ animationDelay: `${i * 90 + 120}ms` }} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* The backer's page on a desktop window (Bankroll design 72): the app's own threshold (useDesktopLayout's
   1024 wide), as a class, so the CSS stays in g and r. */
export function useWide() {
  const q = '(min-width: 1024px)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia && window.matchMedia(q).matches);
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const m = window.matchMedia(q);
    const on = () => setWide(m.matches);
    m.addEventListener ? m.addEventListener('change', on) : m.addListener(on);
    return () => { m.removeEventListener ? m.removeEventListener('change', on) : m.removeListener(on); };
  }, []);
  return wide;
}

export default function BackerPage({ token }) {
  const wide = useWide();
  useDeviceContrast();
  const theme = useThemeChoice({ followDevice: true, admin: deviceIsAppAdmin() });
  const shellRef = useRef(null);
  useScrollbarAllowance(shellRef);
  const toast = useToast();
  const push = useBackerPush(token);
  const [feed, setFeed] = useState(null);
  const [failed, setFailed] = useState(false);
  // The series action (lib/backer-series.js), asked beside the feed; null until it answers (or if it fails).
  const [seriesData, setSeriesData] = useState(null);
  const [seriesDone, setSeriesDone] = useState(false);
  const [range, setRange] = useState('all');
  const today = useMemo(todayISO, []);
  const isAdmin = useMemo(deviceIsAppAdmin, []);
  const forcedGrid = useMemo(() => {
    try { return new URLSearchParams(window.location.search).get('gridOverlay') === '1'; } catch { return false; }
  }, []);
  const [adminGrid, setAdminGrid] = useState(() => { try { return localStorage.getItem('gridOverlay') === 'on'; } catch { return false; } });
  const gridOverlay = forcedGrid || (isAdmin && adminGrid);
  const toggleGrid = () => setAdminGrid((g) => { const next = !g; try { localStorage.setItem('gridOverlay', next ? 'on' : 'off'); } catch { /* private mode */ } return next; });

  const live = useLiveSession(token);
  const load = useCallback(() => {
    setFailed(false);
    setFeed(null);
    fetch(`${API_URL}/backer/${token}/feed`, { cache: 'no-store' })
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((d) => setFeed(d))
      .catch((e) => setFailed(e && e.message === '404' ? 'gone' : true));
    setSeriesDone(false);
    fetch(`${API_URL}/backer/${token}/series`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null)).then((d) => setSeriesData(d)).catch(() => setSeriesData(null))
      .finally(() => setSeriesDone(true));
  }, [token]);
  useEffect(() => { load(); }, [load]);
  // After a Settled press: the feed again, without the skeleton in between.
  const reload = useCallback(() => {
    fetch(`${API_URL}/backer/${token}/feed`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (d) setFeed(d); }).catch(() => {});
  }, [token]);

  useEffect(() => { if (push.error && toast) toast.error(push.error); }, [push.error, toast]);

  // The room's clock for each series event in play (POST /api/backer/:token/clocks), asked with the live session.
  const [clocks, setClocks] = useState({});
  const inPlayKey = ((seriesData && seriesData.series) || []).flatMap((x) => (x.inPlay || []).map((e) => e.id)).join(',');
  useEffect(() => {
    const events = ((seriesData && seriesData.series) || []).flatMap((x) => (x.inPlay || []).map((e) => {
      const c = getVenueCoords(e.room) || null;
      const m = /^(\d{1,2}):(\d{2})\s*([AP]M)$/i.exec(String(e.time || '').trim());
      const [y, mo, d] = String(e.date || '').split('-').map(Number);
      const startMs = y && m ? new Date(y, mo - 1, d, (Number(m[1]) % 12) + (/p/i.test(m[3]) ? 12 : 0), Number(m[2])).getTime() : null;
      return { id: e.id, lat: c ? c.lat : null, lng: c ? c.lng : null, startMs };
    }));
    if (!events.length) { setClocks({}); return undefined; }
    let off = false;
    const ask = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetch(`${API_URL}/backer/${token}/clocks`, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events }) })
        .then((r) => (r.ok ? r.json() : null)).then((d) => {
          if (off || !d || !d.clocks) return;
          // When each was heard, which liveView ages the level's remaining time from (utils/live-clocks.js).
          const at = Date.now();
          setClocks(Object.fromEntries(Object.entries(d.clocks).map(([k, v]) => [k, { ...v, receivedAt: at }])));
        }).catch(() => {});
    };
    ask();
    const id = setInterval(ask, 30000);
    return () => { off = true; clearInterval(id); };
  }, [token, inPlayKey]);   // eslint-disable-line react-hooks/exhaustive-deps

  const view = useMemo(() => {
    if (!feed) return null;
    const events = Array.isArray(feed.events) ? feed.events : [];
    const sum = summarize(feed);
    const options = rangeOptions(events, today);
    const r = options.some(([k]) => k === range) ? range : 'all';
    const series = shareSeries(events, { base: sum.base, range: r, today });
    // The player's bb/hr over the sessions the page holds (the newest 200), from the feed as it is.
    return { events, sum, options, range: r, series, months: withPayments(groupByMonth(events), feed.payments), bbs: bbStats(events) };
  }, [feed, range, today]);

  const hasSeries = !!(seriesData && Array.isArray(seriesData.series) && seriesData.series.length);
  useEffect(() => {
    const name = (feed && feed.name) || (seriesData && seriesData.name);
    document.title = name ? `${name} · futurega.me` : 'Your action · futurega.me';
  }, [feed, seriesData]);

  let body;
  // A link no roster knows, usually one replaced by a new link. The feed answers it as 200 with no name
  // and no sessions (a real backer always has a name), and an ill-formed one as 404: nothing to retry.
  // A backer whose only action is a series has no sessions and, on the old roster, no name: the series keeps the page.
  if (failed === 'gone' || (feed && seriesDone && !feed.name && !(feed.events || []).length && !hasSeries)) {
    body = (
      <section className="bp-message" aria-live="polite">
        <h2 className="an-cell bp-message-title">This link isn&rsquo;t active</h2>
        <p className="an-p">Ask the player who sent it for a new one.</p>
      </section>
    );
  } else if (failed) {
    body = (
      <section className="bp-message" aria-live="polite">
        <h2 className="an-cell bp-message-title">This page did not load</h2>
        <p className="an-p">Your sessions could not be fetched just now. Check your connection, then try again. Nothing is lost.</p>
        <button type="button" className="bp-retry" onClick={load}>Try again</button>
      </section>
    );
  } else if (!view || (!feed.name && !(feed.events || []).length && !seriesDone)) {
    body = <Skeleton />;
  } else {
    const { events, sum, options, series, months, bbs } = view;
    const name = feed.name || (seriesData && seriesData.name) || 'Your action';
    // The player's own name where the server gives it (the series route), else the page's.
    const playerFull = (seriesData && seriesData.player) || PLAYER;
    // A series' event in play is drawn in the series' Live pane, so the Playing now card leaves it to that pane.
    const seriesLive = new Set(((seriesData && seriesData.series) || []).flatMap((x) => (x.inPlay || []).map((e) => e.name)));
    const beacon = live && !(live.kind === 'tournament' && seriesLive.has(live.title)) ? live : null;
    const baseNote = view.range !== 'all' ? 'start' : !sum.complete ? 'carried in' : sum.opening ? 'opening' : 'start';
    const label = view.range === 'all' ? 'Balance' : `Change, ${RANGE_NOUN[view.range]}`;
    body = (
      <>
        <div className="bp-left">
        <div className="bp-hero">
          <h2 className="an-cell bp-name an-clip">{playerFull}</h2>
          {feed.stakes ? <p className="an-cell bp-stakes an-clip">{feed.stakes}</p> : null}
        </div>

        {beacon && <LiveBeacon live={beacon} />}
        {feed.comingUp && <ComingUpCard up={feed.comingUp} />}
        <SeriesCards data={seriesData} player={playerFull.split(' ')[0]} Live={LiveBeacon} clocks={clocks} />

        {(events.length > 0 || sum.opening !== 0) && (
          <section className="bp-total" aria-label="Running total">
            <TotalFigures feed={feed} total={sum.total} />
            <div className="an-cell an-note an-clip">
              {events.length > 0 ? (
                <>
                  {`${plural(sum.sessions, 'session')} · ${fmtHours(sum.hours)}`}
                  {/* The player's bb/hr (BB/hr for limit games), over the cash sessions that name a big blind. */}
                  {bbs.map((f) => (
                    <React.Fragment key={f.unit}>
                      {' · '}
                      <span className={'bp-bb ' + f.tone}
                        title={`${plural(f.n, 'session')}, ${fmtHours(f.hours)}${sum.sessions > events.length ? `; the newest ${events.length} of ${sum.sessions}` : ''}`}>{f.full}</span>
                    </React.Fragment>
                  ))}
                  {sum.opening ? ` · opening ${fmtSignedCents(sum.opening)}` : ''}
                  {sum.paid ? ` · paid ${fmtSignedCents(-sum.paid)}` : ''}
                </>
              ) : `Opening balance · no sessions yet`}
            </div>
            <SettlementBar waiting={!!(feed.settlement && feed.settlement.open && (feed.settlement.open.ownerAt || feed.settlement.open.backerAt) && !(feed.settlement.open.ownerAt && feed.settlement.open.backerAt))} />
            <SettleRow token={token} feed={feed} onChange={reload} />
          </section>
        )}

        {events.length > 0 && (
          <BackerChart series={series} label={label} today={today} baseNote={baseNote} headFigure={view.range === 'all' ? 'end' : 'change'}
            control={options.length > 0 && (
              <RangeStrip options={options} value={view.range} onChange={setRange} />
            )} />
        )}
        </div>
        {/* A backer whose action is only a series has no sessions to wait for: the series card is the page. */}
        {events.length === 0 ? (hasSeries ? null : (
          <section className="bp-message bp-empty">
            <h3 className="an-cell bp-message-title">No sessions yet</h3>
            <p className="an-p">Sessions will appear here after the next one is logged.</p>
          </section>
        )) : (
          <>
            {/* No heading row: the month breaks lead straight in (owner, 2026-10-14). */}
            <StatementCard feed={feed} name={name} />
            <section className="bp-sessions" aria-label="Sessions, newest first">
              {months.map((g) => (
                <div key={g.key} className="bp-month">
                  <MonthBreak g={g} />
                  <ul className="bp-cards">
                    {g.items.map((it, i) => (it.type === 'payment'
                      ? <PaymentCard key={'p:' + (it.p.at || it.p.date) + ':' + i} p={it.p} />
                      : <SessionCard key={(it.e.ts || '') + ':' + it.e.date + ':' + i} e={it.e} />))}
                  </ul>
                </div>
              ))}
            </section>
          </>
        )}
      </>
    );
  }

  return (
    <div className={'app-shell bp-shell' + (wide ? ' is-wide' : '')} ref={shellRef}>
      <TopBar push={failed ? null : push} theme={theme} who={(feed && feed.name) || (seriesData && seriesData.name) || null} />
      <main className="content-area bp-content">
        {body}
      </main>
      {gridOverlay && <GridOverlay showReadout={false} />}
      {isAdmin && (
        <button type="button" className={'grid-dev-toggle bp-grid-toggle' + (adminGrid ? ' is-on' : '')}
          title={`${adminGrid ? 'Hide' : 'Show'} layout grid (admin)`} aria-pressed={adminGrid} onClick={toggleGrid}>#</button>
      )}
    </div>
  );
}
