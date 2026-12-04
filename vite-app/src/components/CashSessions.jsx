// Cash game sessions (beta, app admins): the Cash half of the Results tab (ResultsKindTabs in
// CashLive.jsx switches to it). Lazy-loaded by TrackingView.
//
// Laid out the way a serious session tracker is (Poker Bankroll Tracker's structure, in this app's
// own type, colours and grid): one screen at a time —
//   list    head (Cash · CSV · Add · Start) · Sessions | Stats strip · the running session's row ·
//           Sessions: the cumulative ("chip") graph with net and per hour over it, then every session
//           grouped by month, each month's net and hours in its header, each row LEADING with the
//           big signed, coloured result (then game, room, date, length, per hour, a line of notes).
//           Stats: label-left / value-right rows, then the breakdown by stakes / game / room.
//   detail  one session: result, what and when, its in-session stack graph, every field as a row,
//           the notes in full; Edit and Delete.
//   form    add a session (few fields, the last session's room/game/stakes/times/buy-in already in,
//           length by end time OR hours, big money inputs; the rest behind More) / edit / start.
//   live    the running session, focused: a large clock, what is in play, the stack now and the
//           swing graph built from STACK UPDATES, rebuy, cash out. Opens by itself while one runs.
// Tournament results are not in this list: they are the Tournaments half of the Results tab, and
// these totals, months and stats are cash-only (mixing them would change what every number means).
// It follows the Results tab's bankroll (bk.selected) like the tournament half does. Server:
// lib/cash-sessions.js. Styles: CashSessions.css (every box whole g x whole r, baselines on r).
import { useLineStyle } from '../utils/line-style.js';
import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBankrollSide } from '../hooks/useBankrollSide.js';
import { suggestStart } from '../utils/cash-rooms.js';
import { API_URL } from '../utils/api.js';
import { useToast } from '../contexts/ToastContext.jsx';
import { CURRENCY_CONFIG, formatCurrencyAmount, getVenueInfo, getVenueBrandColor } from '../utils/utils.js';
import { cashSessionCard } from '../utils/session-card.js';
import { moneyHidden } from '../utils/hide-money.js';
import { cssColorHex } from '../utils/live-activity.js';
import { BANKROLL_MAIN, bankrollQuery, defaultBankrollFor } from '../utils/bankrolls.js';
import { shareOrDownloadBlob } from '../utils/export.js';
import {
  CASH_GAMES, formatClock, formatHours, liveElapsed, localDay, localTime, sessionInstants, sessionGame, clockIn, deviceZone,
  parseTagInput, amountOrUndefined, roomSuggestions, slugForRoom, groupByMonth, monthTotals,
  sessionHourly, sessionDefaults, hoursBetweenTimes, endTimeAfter, instantsFromHours, parseHours, hoursInput,
  swingSeries, swingSummary, chartPath, isPaused,
} from '../utils/cash-sessions.js';
import { cashBbGroups, bbColumn, bbFigures, bbBasis, unitLabel } from '../utils/bb-hr.js';
import { CardStrip, MonthBreak, BankrollGraph, runningToDate, useListView, ListBar, LinesHead, ResultLine } from './ResultCardParts.jsx';
import { MoneyParts, SwissLines } from './SwissParts.jsx';
import { fmtDay } from '../utils/backer-page.js';
import useLiveCashSession, { setLiveSession, setPaused, liveStack, liveRebuy, liveEnd } from '../hooks/useLiveCashSession.js';
import { send as sendOrKeep } from '../utils/write-queue.js';
import { useResultsFocus, clearResultsFocus, revealInScroller } from '../hooks/useResultsFocus.js';
import useTick from '../hooks/useTick.js';
import { useHideBankrollFab } from '../hooks/useBankrollFab.js';
// The Backers block (the Notify tap), the owner's only: on a session's page and its edit screen.
import BackerNotify from './BackerNotify.jsx';
import EditHistory from './EditHistory.jsx';
import LinkedHands from './LinkedHands.jsx';
import MentalNotes from './MentalNotes.jsx';
import PostsToBackers from './PostsToBackers.jsx';
import { cashPreviewQuery } from '../utils/standing-ui.js';
import MoneyField from './MoneyField.jsx';
import { FirstRun, LoadFailed } from './EmptyState.jsx';
import { SkeletonBlocks } from './SkeletonBankroll.jsx';
import { noteInstallMoment } from '../utils/attribution.js';

const money = (v, cur) => formatCurrencyAmount(Math.round(v || 0), cur || 'USD');
const signed = (v, cur) => (v > 0 ? '+' : '') + money(v, cur);
const perHour = (v, cur) => (v == null ? '—' : `${signed(v, cur)}/h`);
const tone = (v) => (v > 0 ? ' is-pos' : v < 0 ? ' is-neg' : '');
const CURRENCIES = Object.keys(CURRENCY_CONFIG);
const asDate = (day) => new Date(day + 'T12:00:00');
const longDay = (day) => {
  const d = asDate(day);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
};
// On the session's own wall clock, with its zone's name when it is not this device's (utils/cash-sessions.js clockIn).
const clockTime = (iso, tz) => clockIn(iso, tz);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function Btn({ kind = 'ghost', w = 8, h = 5, children, ...rest }) {
  return <button type="button" className={`cs-btn cs-btn--${kind}`} style={{ '--w': w, '--h': h }} {...rest}><span>{children}</span></button>;
}
const XIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeLinecap="round" vectorEffect="non-scaling-stroke" /></svg>
);
function Field({ label, wide, big, note, children }) {
  return (
    <label className={'cs-field' + (wide ? ' is-wide' : '') + (big ? ' is-big' : '') + (note ? ' is-note' : '')}>
      <span className="cs-t cs-field-label">{label}</span>
      {children}
    </label>
  );
}
function BankrollSelect({ bk, value, onChange }) {
  const options = bk.bankrolls.filter((b) => !b.archived || b.id === value);
  return (
    <select value={String(value)} onChange={(e) => onChange(e.target.value === BANKROLL_MAIN ? BANKROLL_MAIN : Number(e.target.value))}>
      {options.map((b) => <option key={b.id} value={String(b.id)}>{b.name}{b.archived ? ' (archived)' : ''}</option>)}
    </select>
  );
}
function GameSelect({ value, onChange }) {
  const list = CASH_GAMES.includes(value) || !value ? CASH_GAMES : [value, ...CASH_GAMES];
  return <select value={value} onChange={(e) => onChange(e.target.value)}>{list.map((g) => <option key={g} value={g}>{g}</option>)}</select>;
}
function RoomInput({ value, onChange, rooms }) {
  return (
    <>
      <input value={value} maxLength={60} list="cs-rooms" placeholder="e.g. Borgata" autoComplete="off" onChange={(e) => onChange(e.target.value)} />
      <datalist id="cs-rooms">{rooms.map((r) => <option key={r.name} value={r.name} />)}</datalist>
    </>
  );
}
// Amounts read as every money field does (UX pick 73: "$1,200", "1.2k"); a count stays a number field.
const Num = (props) => <MoneyField {...props} />;
const Count = (props) => <input type="number" inputMode="numeric" min="0" {...props} />;
const Notes = (props) => <textarea maxLength={500} rows={2} placeholder="Optional — the table, a hand, how you played" {...props} />;

// ── A line chart: the cumulative graph (x = session) and a session's swing (x = time) ────────────
const VW = 1000, VH = 300;
function Chart({ points, x = 't', className = '', label, empty, noSeries = false }) {
  const id = 'cs' + useId().replace(/[^\w-]/g, '');
  const [lineStyle] = useLineStyle();
  // noSeries: nothing known yet (a live session before its first stack update, App improvements 258). A flat
  // line read as "you are even"; the zero line and the sentence say how to get a graph.
  const p = noSeries ? null : chartPath(points, { W: VW, H: VH, x, style: lineStyle });
  // Clip margins reach past the viewBox so round caps at the ends are not cut.
  const sides = p ? [['is-pos', -VH, p.zeroY + VH], ['is-neg', p.zeroY, VH * 2 - p.zeroY]] : [];
  return (
    <div className={'cs-chart ' + className}>
      <svg viewBox={`0 0 ${VW} ${VH}`} preserveAspectRatio="none" role="img" aria-label={label}>
        <defs>
          {sides.map(([k, y, h]) => <clipPath key={k} id={`${id}-${k}`}><rect x={-VW} y={y} width={VW * 3} height={h} /></clipPath>)}
        </defs>
        <line x1="0" x2={VW} y1={p ? p.zeroY : VH / 2} y2={p ? p.zeroY : VH / 2} className="cs-chart-zero" vectorEffect="non-scaling-stroke" />
        {sides.map(([k]) => (
          <g key={k} clipPath={`url(#${id}-${k})`}>
            <path d={`${p.d} L${VW} ${p.zeroY} L0 ${p.zeroY} Z`} className={'cs-chart-area ' + k} />
            <path d={p.d} className={'cs-chart-line ' + k} vectorEffect="non-scaling-stroke" />
          </g>
        ))}
      </svg>
      {!p && empty && <p className="cs-t cs-chart-empty">{empty}</p>}
    </div>
  );
}

// ── Add / edit a finished session ───────────────────────────────────────────
function SessionForm({ bk, rooms, sessions, session, onSave, onCancel, busy, token }) {
  const s = session || null;
  const d = useMemo(() => sessionDefaults(sessions), []); // eslint-disable-line react-hooks/exhaustive-deps
  // The times are typed on the session's own wall clock: an edited one's zone, a new one's this device's.
  const zone = (s && s.tz) || deviceZone();
  const [day, setDay] = useState(s ? s.session_date : localDay());
  const [start, setStart] = useState(s ? localTime(s.started_at, zone) : d.start);
  const [end, setEnd] = useState(s && s.ended_at ? localTime(s.ended_at, zone) : d.end);
  const [hours, setHours] = useState(hoursInput(s && s.hours != null ? s.hours : hoursBetweenTimes(d.start, d.end)));
  const [room, setRoom] = useState(s ? s.room : d.room);
  const [game, setGame] = useState(s ? s.game : d.game);
  const [stakes, setStakes] = useState(s ? s.stakes : d.stakes);
  const [buyIn, setBuyIn] = useState(s ? String(s.buy_in) : d.buyIn);
  const [rebuys, setRebuys] = useState(s ? String(s.rebuys) : '0');
  const [cashOut, setCashOut] = useState(s && s.cash_out != null ? String(s.cash_out) : '');
  const [tips, setTips] = useState(s && s.tips ? String(s.tips) : '');
  const [expenses, setExpenses] = useState(s && s.expenses ? String(s.expenses) : '');
  const [bankroll, setBankroll] = useState(s ? s.bankroll_id : defaultBankrollFor(bk.selected, bk.bankrolls));
  const [currency, setCurrency] = useState(s ? s.currency : '');
  const [tags, setTags] = useState(s ? s.tags.join(', ') : '');
  const [notes, setNotes] = useState(s && s.notes ? s.notes : '');
  // The line under the game on a backer's session card (owner, 2026-10-15).
  const [subtitle, setSubtitle] = useState(s && s.subtitle ? s.subtitle : '');
  const bankrollCurrency = (bk.bankrolls.find((b) => b.id === bankroll) || { currency: 'USD' }).currency;
  const [more, setMore] = useState(!!(s && (s.rebuys || s.tips || s.expenses || s.tags.length || s.currency !== bankrollCurrency)));
  // Length by end time OR by hours: typing either fills in the other.
  const onEnd = (v) => { setEnd(v); setHours(hoursInput(hoursBetweenTimes(start, v))); };
  const onHours = (v) => { setHours(v); const e = endTimeAfter(start, parseHours(v)); if (e) setEnd(e); };
  const onStart = (v) => { setStart(v); const e = endTimeAfter(v, parseHours(hours)); if (e) setEnd(e); };
  const h = parseHours(hours);
  const times = h ? instantsFromHours(day, start, h, zone) : sessionInstants(day, start, end, zone);
  const ok = times && Number(buyIn) > 0 && cashOut !== '' && Number(cashOut) >= 0;
  const net = ok ? Number(cashOut) - Number(buyIn) - (Number(tips) || 0) - (Number(expenses) || 0) : null;
  const submit = () => onSave({
    ...times, date: day, room, venueSlug: slugForRoom(room, rooms) || (s && s.room === room ? s.venue_slug : (room === d.room ? d.venueSlug : null)),
    game, stakes, buyIn: Number(buyIn), rebuys: Number(rebuys) || 0, cashOut: Number(cashOut),
    tips: amountOrUndefined(tips) ?? 0, expenses: amountOrUndefined(expenses) ?? 0,
    bankroll, currency: currency || bankrollCurrency, tags: parseTagInput(tags), notes, subtitle: subtitle.trim() || null, tz: zone,
  });
  return (
    <section className="cs-form" aria-label={s ? 'Edit session' : 'Add a session'}>
      <div className="cs-fields">
        <Field label="Buy-in" big><Num value={buyIn} placeholder="0" onChange={(e) => setBuyIn(e.target.value)} /></Field>
        <Field label="Cash-out" big><Num value={cashOut} placeholder="0" autoFocus={!s} onChange={(e) => setCashOut(e.target.value)} /></Field>
        <Field label="Date"><input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
        <Field label="Started"><input type="time" value={start} onChange={(e) => onStart(e.target.value)} /></Field>
        <Field label="Ended"><input type="time" value={end} onChange={(e) => onEnd(e.target.value)} /></Field>
        <Field label="Or hours"><input value={hours} inputMode="decimal" maxLength={8} placeholder="e.g. 4.5" onChange={(e) => onHours(e.target.value)} /></Field>
        <Field label="Room" wide><RoomInput value={room} onChange={setRoom} rooms={rooms} /></Field>
        <Field label="Game"><GameSelect value={game} onChange={setGame} /></Field>
        <Field label="Stakes"><input value={stakes} maxLength={20} placeholder="e.g. 2/5" onChange={(e) => setStakes(e.target.value)} /></Field>
        <Field label="Subheading" wide><input value={subtitle} maxLength={60} placeholder="Shown under the game" onChange={(e) => setSubtitle(e.target.value)} /></Field>
        <Field label="Notes" wide note><Notes value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        {more && (
          <>
            <Field label="Rebuys (count)"><Count value={rebuys} max="999" onChange={(e) => setRebuys(e.target.value)} /></Field>
            <Field label="Bankroll"><BankrollSelect bk={bk} value={bankroll} onChange={setBankroll} /></Field>
            <Field label="Tips"><Num value={tips} placeholder="0" onChange={(e) => setTips(e.target.value)} /></Field>
            <Field label="Expenses"><Num value={expenses} placeholder="0" onChange={(e) => setExpenses(e.target.value)} /></Field>
            <Field label="Currency">
              <select value={currency || bankrollCurrency} onChange={(e) => setCurrency(e.target.value)}>
                {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Tags"><input value={tags} maxLength={200} placeholder="deep, reg table" onChange={(e) => setTags(e.target.value)} /></Field>
          </>
        )}
      </div>
      <div className="cs-form-foot">
        {!more && <Btn w={13} h={4} onClick={() => setMore(true)}>Bankroll, tips, more</Btn>}
        <p className={'cs-t cs-form-net' + tone(net || 0)}>{net == null ? '' : `${signed(net, currency || bankrollCurrency)}${h || times ? ` · ${formatHours(h || hoursBetweenTimes(start, end) || 0)}` : ''}`}</p>
      </div>
      {token && <PostsToBackers token={token} query={cashPreviewQuery({ date: day, room, game, stakes, buyIn, cashOut, tips, expenses, currency: currency || bankrollCurrency })} />}
      <div className="cs-actions">
        <Btn kind="brand" w={11} disabled={!ok || busy} onClick={submit}>{s ? 'Save' : 'Add session'}</Btn>
        <Btn w={8} onClick={onCancel}>Cancel</Btn>
      </div>
      {/* Editing a finished session: its saved shares and the Notify tap (nothing posts on save). */}
      {s && !s.live && token && <BackerNotify token={token} refTable="cash_sessions" refId={s.id} />}
    </section>
  );
}

// ── Start a session ─────────────────────────────────────────────────────────
function StartForm({ bk, rooms, sessions, onStart, onCancel, busy, suggestion = null }) {
  const d = useMemo(() => sessionDefaults(sessions), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [room, setRoom] = useState(d.room);
  const [game, setGame] = useState(d.game);
  const [stakes, setStakes] = useState(d.stakes);
  const [buyIn, setBuyIn] = useState(d.buyIn);
  const [bankroll, setBankroll] = useState(defaultBankrollFor(bk.selected, bk.bankrolls));
  const [slug, setSlug] = useState(null);
  const submit = () => onStart({
    room, venueSlug: slug || slugForRoom(room, rooms) || (room === d.room ? d.venueSlug : null), game, stakes, buyIn: Number(buyIn), bankroll, date: localDay(), tz: deviceZone(),
  });
  // The nearest room running a game, offered in one tap (bankroll catalogue 15): only when it is not what is filled in.
  const s = suggestion;
  const offer = s && !(s.room === room && s.stakes === stakes);
  const take = () => {
    setRoom(s.room); setSlug(s.slug); setStakes(s.stakes);
    if (CASH_GAMES.includes(s.game)) setGame(s.game);
    if (s.buyIn) setBuyIn(String(s.buyIn));
  };
  return (
    <section className="cs-form" aria-label="Start a session">
      {offer && (
        <div className="cs-suggest">
          <p className="cs-t cs-note cs-suggest-what">
            {`Nearest running: ${s.room}${s.miles != null ? ` (${s.miles} mi)` : ''} · ${s.game} ${s.stakes} · ${s.tables} table${s.tables === 1 ? '' : 's'}`}
          </p>
          <Btn w={8} onClick={take}>Use it</Btn>
        </div>
      )}
      <div className="cs-fields">
        <Field label="Buy-in" big><Num value={buyIn} placeholder="0" autoFocus onChange={(e) => setBuyIn(e.target.value)} /></Field>
        <Field label="Stakes" big><input value={stakes} maxLength={20} placeholder="2/5" onChange={(e) => setStakes(e.target.value)} /></Field>
        <Field label="Room" wide><RoomInput value={room} onChange={setRoom} rooms={rooms} /></Field>
        <Field label="Game"><GameSelect value={game} onChange={setGame} /></Field>
        <Field label="Bankroll"><BankrollSelect bk={bk} value={bankroll} onChange={setBankroll} /></Field>
      </div>
      <div className="cs-actions">
        <Btn kind="brand" w={11} disabled={busy || !(Number(buyIn) > 0)} onClick={submit}>Start clock</Btn>
        <Btn w={8} onClick={onCancel}>Cancel</Btn>
      </div>
    </section>
  );
}

// ── The running session, focused ────────────────────────────────────────────
function LiveScreen({ session, stacks, skew, busy, onStack, onUnstack, onRebuy, onEnd, onPause, endAt = null, share = null, onShare = null }) {
  useTick(true);
  const [panel, setPanel] = useState(endAt ? 'end' : null); // null | 'rebuy' | 'end'
  // The home's Cash out (its cash card) opens this screen with the cash-out panel open.
  useEffect(() => { if (endAt) setPanel('end'); }, [endAt]);
  const [stack, setStack] = useState('');
  const [amount, setAmount] = useState('');
  const [cashOut, setCashOut] = useState('');
  const [tips, setTips] = useState('');
  const [expenses, setExpenses] = useState('');
  const [notes, setNotes] = useState(session.notes || '');
  const cur = session.currency;
  const what = [sessionGame(session), session.room].filter(Boolean).join(' · ');
  const firstBuyIn = session.rebuys ? null : session.buy_in;
  const sw = swingSummary(stacks);
  const now = Date.now() + skew;
  const recent = [...stacks].reverse();
  const cashNet = cashOut === '' ? null : Number(cashOut) - session.buy_in - (Number(tips) || 0) - (Number(expenses) || 0);
  const paused = isPaused(session);
  return (
    <section className="cs-livescreen" aria-label="Session running">
      <p className="cs-t cs-live-what">{what || 'Cash game'}</p>
      <p className={'cs-t cs-live-clock' + (paused ? ' is-paused' : '')} role="timer">{formatClock(liveElapsed(session, Date.now(), skew))}</p>
      <p className="cs-t cs-live-sub">{paused ? 'Paused · ' : ''}Started {clockTime(session.started_at, session.tz)} · {session.rebuys ? plural(session.rebuys, 'rebuy') : 'no rebuys'}</p>
      <div className="cs-tiles">
        <div className="cs-tile"><span className="cs-t cs-tile-label">In play</span><span className="cs-t cs-tile-value">{money(session.buy_in, cur)}</span></div>
        <div className="cs-tile"><span className="cs-t cs-tile-label">Stack</span><span className="cs-t cs-tile-value">{sw.last ? money(sw.last.amount, cur) : '—'}</span></div>
        <div className="cs-tile"><span className="cs-t cs-tile-label">Up / down</span><span className={'cs-t cs-tile-value' + tone(sw.last ? sw.last.result : 0)}>{sw.last ? signed(sw.last.result, cur) : '—'}</span></div>
      </div>
      <Chart className="cs-chart--live" points={swingSeries(session, stacks, now)} label="Stack over the session"
        noSeries={!stacks.length} empty={stacks.length ? null : 'Update your stack to draw the swing'} />

      {panel === null && (
        <div className="cs-entry-block">
          <span className="cs-t cs-field-label">Stack now ({cur})</span>
          <div className="cs-entry">
            <Num value={stack} placeholder={sw.last ? String(sw.last.amount) : String(session.buy_in)} onChange={(e) => setStack(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && stack !== '') { onStack(Number(stack)).then((r) => { if (r) setStack(''); }); } }} />
            <Btn kind="brand" w={11} h={6} disabled={busy || stack === '' || !(Number(stack) >= 0)}
              onClick={async () => { if (await onStack(Number(stack))) setStack(''); }}>Update</Btn>
          </div>
        </div>
      )}
      {panel === 'rebuy' && (
        <div className="cs-entry-block">
          <span className="cs-t cs-field-label">Rebuy / add-on ({cur})</span>
          <div className="cs-entry">
            <Num value={amount} placeholder={firstBuyIn ? String(firstBuyIn) : '0'} autoFocus onChange={(e) => setAmount(e.target.value)} />
            <Btn kind="brand" w={11} h={6} disabled={busy || !(Number(amount || firstBuyIn) > 0)}
              onClick={async () => { if (await onRebuy(Number(amount || firstBuyIn))) { setPanel(null); setAmount(''); } }}>Add</Btn>
          </div>
        </div>
      )}
      {panel === 'end' && (
        <div className="cs-fields cs-end">
          <Field label={`Cash-out (${cur})`} big wide><Num value={cashOut} placeholder="0" autoFocus onChange={(e) => setCashOut(e.target.value)} /></Field>
          <Field label="Tips"><Num value={tips} placeholder="0" onChange={(e) => setTips(e.target.value)} /></Field>
          <Field label="Expenses"><Num value={expenses} placeholder="0" onChange={(e) => setExpenses(e.target.value)} /></Field>
          <Field label="Notes" wide note><Notes value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        </div>
      )}
      <div className="cs-actions">
        {panel === null && (
          <>
            {/* A break off the clock (2026-11-29): the hours leave a pause out. */}
            {onPause && <Btn w={8} disabled={busy} aria-pressed={paused} onClick={() => onPause(!paused)}>{paused ? 'Resume' : 'Pause'}</Btn>}
            <Btn w={11} onClick={() => setPanel('rebuy')}>Rebuy</Btn>
            <Btn kind="brand" w={11} onClick={() => setPanel('end')}>Cash out</Btn>
          </>
        )}
        {panel === 'rebuy' && <Btn w={8} onClick={() => setPanel(null)}>Cancel</Btn>}
        {panel === 'end' && (
          <>
            <Btn kind="brand" w={11} disabled={busy || cashOut === '' || !(Number(cashOut) >= 0)}
              onClick={() => onEnd({ cashOut: Number(cashOut), tips: amountOrUndefined(tips), expenses: amountOrUndefined(expenses), notes })}>End session</Btn>
            <Btn w={8} onClick={() => setPanel(null)}>Cancel</Btn>
            <p className={'cs-t cs-actions-net' + tone(cashNet || 0)}>{cashNet == null ? '' : signed(cashNet, cur)}</p>
          </>
        )}
      </div>

      {/* Friends' sweat (bankroll catalogue 17): whether connections can follow this session in Social. One switch for
          every session, off until turned on. */}
      {share != null && onShare && (
        <div className="cs-share">
          <Btn w={8} aria-pressed={share} kind={share ? 'brand' : undefined} onClick={() => onShare(!share)}>{share ? 'Shared' : 'Share'}</Btn>
          <p className="cs-t cs-note cs-share-note">{share ? 'Your friends can follow this session in Social: where, the stakes and your last stack.' : 'Let your friends follow this session in Social.'}</p>
        </div>
      )}
      {recent.length > 0 && (
        <div className="cs-upds">
          <h3 className="cs-t cs-sec-title">Stack updates · {recent.length}{sw.high != null ? ` · high ${signed(sw.high, cur)}, low ${signed(sw.low, cur)}` : ''}</h3>
          {recent.slice(0, 12).map((u) => (
            <div key={u.id} className="cs-upd">
              <span className="cs-t">{clockTime(u.at, session.tz)}</span>
              <span className="cs-t cs-upd-amt">{money(u.amount, cur)}</span>
              <span className={'cs-t cs-upd-amt' + tone(u.result)}>{signed(u.result, cur)}</span>
              {/* An update still waiting for signal (utils/write-queue.js) has no id on the server yet to remove by. */}
              <Btn w={3} h={4} aria-label={u.waiting ? `The ${clockTime(u.at)} update waits for signal` : `Remove the ${clockTime(u.at)} update`}
                disabled={busy || !!u.waiting} onClick={() => onUnstack(u.id)}><XIcon /></Btn>
            </div>
          ))}
          {recent.length > 12 && <p className="cs-t cs-note">and {recent.length - 12} earlier</p>}
        </div>
      )}
    </section>
  );
}

// ── Stats: label-left, value-right ──────────────────────────────────────────
const BREAKDOWNS = [['byStakes', 'Stakes'], ['byGame', 'Game'], ['byRoom', 'Room']];
function Stats({ stats, sessions }) {
  const [by, setBy] = useState('byStakes');
  // bb/hr (utils/bb-hr.js) from the sessions themselves: each session's net over its own big blind.
  const bb = useMemo(() => cashBbGroups(sessions), [sessions]);
  if (!stats || !stats.sessions) return <p className="cs-t cs-note">No finished sessions yet.</p>;
  const o = stats.overall, cur = stats.currency;
  const winPct = stats.sessions ? Math.round((o.wins / stats.sessions) * 100) : 0;
  const bbFigs = bbFigures(bb.overall);
  // The page leads with its net as a session does (Bankroll design 42): a hero of the net and the rate, the
  // bb/hr figures and the count on the two lines under it; the rest as rows.
  const rows = [
    ['Won · lost', `${o.wins} · ${o.losses} (${winPct}%)`],
    ['Avg length', o.avg_hours == null ? '—' : formatHours(o.avg_hours)],
    ['Per session', signed(o.net / stats.sessions, cur), o.net],
    ['Best', o.biggest_win ? signed(o.biggest_win.amount, cur) : '—', o.biggest_win ? 1 : 0],
    ['Worst', o.biggest_loss ? signed(o.biggest_loss.amount, cur) : '—', o.biggest_loss ? -1 : 0],
    ['Bought in', money(o.buy_ins, cur)],
    ['Cashed out', money(o.cash_outs, cur)],
    ['Tips, costs', money(o.tips + o.expenses, cur)],
  ];
  const groups = stats[by] || [];
  const bbBy = bb[{ byStakes: 'stakes', byGame: 'game', byRoom: 'room' }[by]];
  const none = { bb: null, BB: null };
  const col = bbColumn(groups.map((g) => bbBy.get(g.key) || none));
  return (
    <section className="cs-stats" aria-label="Cash stats">
      <div className="cs-hero">
        <span className={'cs-t cs-hero-net' + tone(o.net)}>{signed(o.net, cur)}</span>
        <span className={'cs-t cs-hero-rate cs-r' + tone(o.hourly || 0)}>{perHour(o.hourly, cur)}</span>
      </div>
      <p className="cs-t cs-detail-what">{bbFigs.length ? bbFigs.map((f) => f.text + ' ' + f.label).join(' · ') : `${unitLabel('bb')} —`}</p>
      <p className="cs-t cs-detail-when">{plural(stats.sessions, 'session')} · {formatHours(o.hours)}</p>
      <div className="cs-kv2">
        {rows.map(([label, value, sign]) => (
          <div key={label} className="cs-kv">
            <span className="cs-t cs-kv-label">{label}</span>
            <span className={'cs-t cs-kv-value' + tone(sign || 0)}>{value}</span>
          </div>
        ))}
      </div>
      {stats.mixed && <p className="cs-t cs-note">In {cur}, other currencies at {stats.rates_stale ? 'fallback' : "today's"} rates.</p>}
      <div className="live-update-tabs cash-mode-tabs cs-seg" role="tablist" aria-label="Break down by">
        {BREAKDOWNS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={by === k} className={by === k ? 'active' : ''} onClick={() => setBy(k)}>{label}</button>
        ))}
      </div>
      <div className="cs-brow cs-brow--head" aria-hidden="true">
        <span className="cs-t" />
        <span className="cs-t">Hours</span>
        <span className="cs-t">Net</span>
        <span className="cs-t">Per hour</span>
        <span className="cs-t">{col.label}</span>
      </div>
      {groups.map((g) => {
        const res = bbBy.get(g.key) || none;
        const lines = col.lines(res);
        return (
          <div key={g.key} className={'cs-brow' + (lines.length > 1 ? ' is-2' : '')}>
            <span className="cs-t">{g.label}</span>
            <span className="cs-t">{formatHours(g.hours)}</span>
            <span className={'cs-t' + tone(g.net)}>{signed(g.net, cur)}</span>
            <span className={'cs-t' + tone(g.hourly || 0)}>{g.hourly == null ? '—' : signed(g.hourly, cur)}</span>
            {lines.map((l, i) => (
              <span key={i} className={'cs-t' + (i ? ' cs-bb2' : '') + tone(l.tone)} title={l.unit ? bbBasis(res[l.unit]) : undefined}>{l.text}</span>
            ))}
          </div>
        );
      })}
      {/* The table ends in its total (Bankroll design 42), under a rule; its bb/hr blank, since the column can
          mix two units (the hero carries both). */}
      {groups.length > 1 && (
        <div className="cs-brow is-total">
          <span className="cs-t">All {({ byStakes: 'stakes', byGame: 'games', byRoom: 'rooms' })[by]}</span>
          <span className="cs-t">{formatHours(o.hours)}</span>
          <span className={'cs-t' + tone(o.net)}>{signed(o.net, cur)}</span>
          <span className={'cs-t' + tone(o.hourly || 0)}>{o.hourly == null ? '—' : signed(o.hourly, cur)}</span>
          <span className="cs-t" />
        </div>
      )}
    </section>
  );
}

// ── The list's top: the Tournaments half's summary card and graph (owner, 2026-10-16: "Tournament and
// cash pages should have the same structure"): Profit, the net first and largest, what it is made of on
// one line, Total buy-ins | Total cash-outs; then the interactive graph. ──
function Summary({ stats }) {
  if (!stats || !stats.sessions) return null;
  const o = stats.overall, cur = stats.currency;
  return (
    <div className="tracking-card cs-sum-card" style={{ marginBottom: 'calc(var(--subrow) * 2)' }}>
      <div className="tracking-summary-head">
        <span className="tr-seat tr-seat-3" style={{fontSize:'calc(var(--gu) * 1.031)',color:'var(--text-muted)',textTransform:'uppercase',letterSpacing:'0.05em'}}>Profit{stats.mixed ? ` (${cur})` : ''}</span>
      </div>
      <div className={'tr-seat tr-sum-net' + (o.net > 0 ? ' is-pos' : o.net < 0 ? ' is-neg' : '')}><MoneyParts text={signed(o.net, cur)} /></div>
      <p className="tr-seat tr-seat-2 tr-sum-sub">
        {plural(stats.sessions, 'session')} · {formatHours(o.hours)} · {perHour(o.hourly, cur)}
      </p>
      <div className="tracking-stats tr-sum-stats">
        <div className="cal-detail-item">
          <span className="cal-detail-label">Total Buy-ins</span>
          <span className="cal-detail-value">{money(o.buy_ins, cur)}</span>
        </div>
        <div className="cal-detail-item">
          <span className="cal-detail-label">Total Cash-outs</span>
          <span className="cal-detail-value">{money(o.cash_outs, cur)}</span>
        </div>
      </div>
    </div>
  );
}

/** One step per session in date order, its net (BackerChart / utils/backer-page.js). */
function SessionsGraph({ sessions }) {
  const events = useMemo(() => (sessions || []).filter((x) => x.session_date && x.net != null)
    .map((x) => ({ date: x.session_date, shareCents: Math.round(x.net * 100), game: [sessionGame(x) || 'Cash', x.room].filter(Boolean).join(' · ') })), [sessions]);
  return <BankrollGraph events={events} label="Profit" />;
}

// Exported for Bankroll › Logs › All (ResultsAll.jsx), which lists sessions among the results.
export function SessionRow({ s, onOpen, selected = false }) {
  const cur = s.currency;
  const hourly = sessionHourly(s);
  const game = sessionGame(s) || 'Cash';
  // The line under the game is the session's subheading only: its notes stay behind the tap, on the
  // session's own page (owner, 2026-10-17). One line, cut with an ellipsis (tracking-cards.css).
  const stage = (s.subtitle || '').trim();
  return (
    <div className={'cal-event-row tr-card cs-card' + (selected ? ' is-selected' : '')} data-cash-row={s.id} role="button" tabIndex={0} onClick={onOpen} aria-pressed={selected || undefined}
      aria-label={`${game}${s.room ? ', ' + s.room : ''}, ${fmtDay(s.session_date)}: ${signed(s.net, cur)}`}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}>
      <CardStrip room={s.room || ''} open={false} onToggle={() => {}} />
      <div className="cal-event-row-content">
        <div className="cal-event-bar">
          <div className="cal-bar-row1">
            <span className="cal-event-time">{fmtDay(s.session_date)} · {formatHours(s.hours)}</span>
            <SwissLines name={game} stage={stage} time={`${fmtDay(s.session_date)} · ${formatHours(s.hours)}`} />
            <span className="cal-event-money">
              {hourly != null && <span className="cal-event-gtd">{signed(hourly, cur)}/h</span>}
            </span>
          </div>
          <div className="cal-bar-row2">
            <span className="cal-event-name" title={game}>
              {stage ? (<><span className="cal-event-base">{game}</span><span className="cal-event-stage">{stage}</span></>) : game}
            </span>
            <span className="tr-amt-cell"><span className={'cal-event-buyin tr-amt' + tone(s.net)}>{signed(s.net, cur)}</span></span>
          </div>
        </div>
      </div>
    </div>
  );
}

function SessionList({ sessions, stats, onOpen, selectedId = null }) {
  const months = groupByMonth(sessions);
  const byMonth = new Map(((stats && stats.byMonth) || []).map((m) => [m.key, m]));
  const cur = stats ? stats.currency : (sessions[0] && sessions[0].currency) || 'USD';
  const totals = months.map((m) => byMonth.get(m.key) || monthTotals(m.sessions));
  const toDates = runningToDate(totals.map((t) => t.net));
  const [view, setView] = useListView();
  const lines = view === 'lines';
  return (
    <section className={'cs-list' + (lines ? ' tr-lines' : '')} aria-label="Cash sessions">
      <ListBar count={sessions.length} noun="session" view={view} onView={setView} />
      {lines && <LinesHead />}
      {months.map((m, mi) => {
        const t = totals[mi];
        return (
          <div key={m.key} className="tr-month">
            <MonthBreak monthKey={m.key} count={m.sessions.length} net={t.net} fmtNet={(v) => signed(v, cur)} noun="session" toDate={toDates[mi]} />
            {m.sessions.map((s) => (lines
              ? <ResultLine key={s.id} date={fmtDay(s.session_date)} room={s.room || ''} game={sessionGame(s) || 'Cash'} tone={Number(s.net) || 0}
                  played={money(s.buy_in, s.currency)} amount={signed(s.net, s.currency)}
                  label={`${sessionGame(s) || 'Cash'}, ${fmtDay(s.session_date)}: ${signed(s.net, s.currency)}`} onOpen={() => onOpen(s.id)} selected={selectedId === s.id} />
              : <SessionRow key={s.id} s={s} onOpen={() => onOpen(s.id)} selected={selectedId === s.id} />))}
          </div>
        );
      })}
    </section>
  );
}

// ── One session ─────────────────────────────────────────────────────────────
function SessionDetail({ s, stacks, bk, busy, confirm, onConfirm, onDelete, token }) {
  const cur = s.currency;
  const hourly = sessionHourly(s);
  const bankroll = (bk.bankrolls.find((b) => b.id === s.bankroll_id) || { name: s.bankroll_id === BANKROLL_MAIN ? 'Main' : '—' }).name;
  // A receipt (Bankroll design 40): what went in, what came out, then Net under a rule, drawn as the sum, each
  // figure once (the hero already says the net and the rate; the length joins the when line). At the table
  // stays only where it differs from Net (tips or expenses), above the rule with what made the difference.
  const differs = Math.round((Number(s.result) || 0) * 100) !== Math.round((Number(s.net) || 0) * 100);
  const sum = [
    ['Buy-in', money(s.buy_in, cur) + (s.rebuys ? ` (${plural(s.rebuys, 'rebuy')})` : '')],
    ['Cash-out', money(s.cash_out, cur)],
    differs ? ['At the table', signed(s.result, cur), s.result] : null,
    s.tips ? ['Tips', money(s.tips, cur)] : null,
    s.expenses ? ['Expenses', money(s.expenses, cur)] : null,
  ].filter(Boolean);
  const after = [
    stacks.length ? ['High / low', `${signed(swingSummary(stacks).high, cur)} / ${signed(swingSummary(stacks).low, cur)}`] : null,
    ['Bankroll', bankroll],
    s.tags.length ? ['Tags', s.tags.join(', ')] : null,
  ].filter(Boolean);
  const [sharing, setSharing] = useState(false);
  const shareCard = async () => {
    setSharing(true);
    try {
      const { drawSessionCard, ensureExportFonts, shareOrDownloadCanvas } = await import('../utils/export.js');
      await ensureExportFonts();
      const vi = s.room ? getVenueInfo(s.room) : null;
      const data = cashSessionCard(s, stacks, {
        hidden: moneyHidden(),
        band: { color: (vi && cssColorHex(getVenueBrandColor(vi.abbr))) || '#3cc8e0', label: s.room || 'Cash game' },
        swing: stacks.length ? swingSeries(s, stacks) : null,
        hourly,
        money: (v) => money(v, cur), signed: (v) => signed(v, cur), perHour: (v) => perHour(v, cur),
        hours: formatHours, day: longDay, time: clockTime,
      });
      const canvas = document.createElement('canvas');
      canvas.width = 1080; canvas.height = 1350;
      drawSessionCard(canvas.getContext('2d'), 1080, 1350, data);
      await shareOrDownloadCanvas(canvas, `session-${s.session_date || 'cash'}.png`);
    } finally { setSharing(false); }
  };
  const kv = ([label, value, sign]) => (
    <div key={label} className="cs-kv">
      <span className="cs-t cs-kv-label">{label}</span>
      <span className={'cs-t cs-kv-value' + tone(sign || 0)}>{value}</span>
    </div>
  );
  return (
    <section className="cs-detail" aria-label="Session">
      <div className="cs-hero">
        <span className={'cs-t cs-hero-net' + tone(s.net)}>{signed(s.net, cur)}</span>
        <span className={'cs-t cs-hero-rate cs-r' + tone(hourly || 0)}>{perHour(hourly, cur)}</span>
      </div>
      <p className="cs-t cs-detail-what">{[sessionGame(s) || 'Cash', s.room].filter(Boolean).join(' · ')}</p>
      <p className="cs-t cs-detail-when">{longDay(s.session_date)} · {clockTime(s.started_at, s.tz)} – {clockTime(s.ended_at, s.tz)} · {formatHours(s.hours)}</p>
      {stacks.length > 0 && (
        <>
          <h3 className="cs-t cs-sec-title">Stack over the session · {plural(stacks.length, 'update')}</h3>
          <Chart className="cs-chart--detail" points={swingSeries(s, stacks)} label="Stack over the session" />
        </>
      )}
      <div className="cs-kv1 cs-receipt">
        {sum.map(kv)}
        <div className="cs-kv is-sum">
          <span className="cs-t cs-kv-label">Net</span>
          <span className={'cs-t cs-kv-value' + tone(s.net)}>{signed(s.net, cur)}</span>
        </div>
      </div>
      <div className="cs-kv1 cs-receipt-after">{after.map(kv)}</div>
      {/* A card of the session to share (utils/session-card.js; 2026-11-29): without its money while Hide money is on. */}
      <div className="cs-actions">
        <Btn w={11} disabled={sharing} onClick={shareCard}>Share card</Btn>
      </div>
      <h3 className="cs-t cs-sec-title">Notes</h3>
      <p className={'cs-notes' + (s.notes ? '' : ' is-empty')}>{s.notes || 'No notes. Edit to add some.'}</p>
      {/* Each change to this session (lib/edit-history.js; bankroll catalogue 22). */}
      <EditHistory kind="cash-session" id={s.id} token={token} currency={cur} />
      {/* Focus, tilt and sleep, three taps (lib/mental-notes.js; bankroll catalogue 30). */}
      <MentalNotes token={token} refKey={'cs:' + s.id} />
      {/* The hands saved during it (lib/linked-hands.js; bankroll catalogue 16), each opening in Hands. */}
      <LinkedHands token={token} session={s.id} />
      {token && <BackerNotify token={token} refTable="cash_sessions" refId={s.id} />}
      {confirm && (
        <div className="cs-confirm">
          <p className="cs-t cs-note">Delete this session? It stays in Recently deleted (Bankroll &gt; Import) for 30 days.</p>
          <div className="cs-actions">
            <Btn kind="danger" w={8} disabled={busy} onClick={onDelete}>Delete</Btn>
            <Btn w={8} onClick={() => onConfirm(false)}>Keep</Btn>
          </div>
        </div>
      )}
    </section>
  );
}

// ── The view ────────────────────────────────────────────────────────────────
// intent: what the home's Log menu or Last result card asked for (App's resultsIntent, handed on by
// TrackingView): { kind: 'cash-add' | 'cash-start' | 'cash-live' | 'cash-end' | 'cash-session', id? }.
// Opened once, then reported done. 'cash-end' is the home cash card's Cash out: the live screen with
// its cash-out panel open.
export default function CashSessionsView({ token, bk, intent = null, onIntentDone }) {
  const toast = useToast();
  const { session: live, stacks: liveStacks, skew } = useLiveCashSession({ enabled: true, token });
  const [sessions, setSessions] = useState([]);
  const [stats, setStats] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  // null = automatic (the running session if there is one, else the list) | 'list' | 'live' |
  // 'add' | 'start' | { detail: id } | { edit: id }
  const [screen, setScreen] = useState(null);
  const [tab, setTab] = useState('sessions'); // the list, or its Stats screen (the Stats row opens it)
  const [detailStacks, setDetailStacks] = useState({ id: null, stacks: [] });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [venues, setVenues] = useState([]);
  const [endAt, setEndAt] = useState(null); // the home's Cash out: when it asked
  // Desktop's two panes (Bankroll design 84): the sessions on the left, the chosen session and the totals on
  // the right. On the phone, and without a pane, a session opens as its own screen as before.
  const side = useBankrollSide(true);
  const [selId, setSelId] = useState(null);
  const [twin, setTwin] = useState(null);   // { body, dup }: the session the server says is logged already
  // Friends' sweat (bankroll catalogue 17): the player's one switch, read once.
  const [share, setShare] = useState(null);
  useEffect(() => {
    let on = true;
    fetch(`${API_URL}/cash-sessions/share`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null)).then((j) => { if (on && j) setShare(!!j.on); }).catch(() => {});
    return () => { on = false; };
  }, [token]);
  const setShareOn = async (next) => {
    setShare(next);
    try {
      const r = await fetch(`${API_URL}/cash-sessions/share`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ on: next }) });
      if (!r.ok) throw new Error();
    } catch { setShare(!next); toast.error('That did not save. Try again.'); }
  };

  const call = useCallback(async (method, path, body) => {
    const res = await fetch(`${API_URL}/cash-sessions${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed');
    if (method === 'POST') noteInstallMoment('result');   // a session logged: a milestone of the install (utils/attribution.js)
    return data;
  }, [token]);

  const q = bankrollQuery(bk.selected);
  const load = useCallback(async () => {
    try {
      const [list, st] = await Promise.all([call('GET', q), call('GET', '/stats' + q)]);
      setSessions(list.sessions || []);
      setStats(st);
      setFailed(false);
      setLoaded(true);
    } catch (e) { setFailed(true); }
  }, [call, q]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  // A session ended elsewhere (another device) lands in the list when the live store notices.
  const liveId = live ? live.id : null;
  useEffect(() => { if (loaded) load(); }, [liveId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The cash watcher's rooms, for the room field, and the board as it stands with the player's cash location, for
  // what Start offers (bankroll catalogue 15; offline is fine: nothing is offered).
  const [board, setBoard] = useState({ venues: [], here: null });
  useEffect(() => {
    let on = true;
    fetch(`${API_URL}/cash/current`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!on || !d || !Array.isArray(d.venues)) return;
        setVenues(d.venues.filter((v) => v && v.name).map((v) => ({ slug: v.slug, name: v.name })));
        setBoard((b) => ({ ...b, venues: d.venues }));
      })
      .catch(() => {});
    fetch(`${API_URL}/cash/location`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((l) => { if (on && l && l.lat != null) setBoard((b) => ({ ...b, here: { lat: l.lat, lon: l.lon } })); })
      .catch(() => {});
    return () => { on = false; };
  }, [token]);
  const suggestion = useMemo(() => suggestStart(board.venues, board.here, sessions), [board, sessions]);
  const rooms = useMemo(() => roomSuggestions(venues, sessions), [venues, sessions]);

  // "Edit in Results" from the bankroll dashboard's Sessions tab: that session's edit screen, in view
  // (hooks/useResultsFocus.js). Taken once the session is in the list.
  const focusId = useResultsFocus('cash');
  useEffect(() => {
    if (focusId == null || !sessions.some((s) => s.id === focusId && !s.live)) return undefined;
    clearResultsFocus();
    setScreen({ edit: focusId });
    setConfirmDelete(false);
    // No cleanup: clearing the focus re-runs this effect at once, and would cancel the scroll.
    requestAnimationFrame(() => revealInScroller(document.querySelector('.cs-view'), 0));
    return undefined;
  }, [focusId, sessions]);

  const ended = sessions.filter((s) => !s.live);
  const view = screen || (live ? 'live' : 'list');
  const shown = view === 'live' && !live ? 'list' : view;
  const detailId = shown && shown.detail ? shown.detail : null;
  const editId = shown && shown.edit ? shown.edit : null;
  const current = detailId || editId ? sessions.find((s) => s.id === (detailId || editId)) : null;
  const paneSel = side && selId != null ? sessions.find((s) => s.id === selId && !s.live) || null : null;
  const stacksId = detailId || (paneSel ? paneSel.id : null);

  // A session's stack updates, read when its detail opens.
  useEffect(() => {
    if (!stacksId) return undefined;
    let on = true;
    call('GET', `/${stacksId}`).then((r) => { if (on) setDetailStacks({ id: stacksId, stacks: r.stacks || [] }); }).catch(() => {});
    return () => { on = false; };
  }, [stacksId, call]);
  const stacksOf = (id) => (detailStacks.id === id ? detailStacks.stacks : []);

  // With the pane, a session's page is the right pane: a detail screen asked for becomes the list and that session chosen.
  const go = (next) => {
    if (side && next && next.detail) { setSelId(next.detail); next = 'list'; }
    setScreen(next); setConfirmDelete(false); setEndAt(null);
  };
  useEffect(() => {
    if (!intent) return;
    const k = intent.kind;
    if (k === 'cash-add') go('add');
    else if (k === 'cash-start') go(live ? 'live' : 'start');
    else if (k === 'cash-live') go('live');
    else if (k === 'cash-end') { go('live'); setEndAt(intent.at || Date.now()); }
    else if (k === 'cash-session' && intent.id) go({ detail: intent.id });
    if (onIntentDone) onIntentDone();
  }, [intent]); // eslint-disable-line react-hooks/exhaustive-deps
  // A session started, ended, added, edited or deleted moves the ledger: the list reloads, and so
  // does the shared bankroll summary (App's useBankrolls), which the home's bankroll line, period
  // block and Last result read — they would otherwise show the old balance until a reload.
  // A write kept for later (QUEUED) has said so already, and there is nothing new on the server to read yet.
  const QUEUED = 'queued';
  const act = async (fn, ok) => {
    setBusy(true);
    try {
      const r = await fn();
      if (r === QUEUED) return true;
      if (ok) toast.success(ok);
      await Promise.all([load(), bk && bk.refresh ? bk.refresh() : null]);
      return r || true;
    }
    catch (e) { toast.error(e.message); return false; }
    finally { setBusy(false); }
  };
  const start = (body) => act(async () => {
    const r = await call('POST', '/start', body);
    setLiveSession(r.session, null, []);
    go('live');
  }, 'Clock started');
  // With no signal these are kept on this device and sent when it returns (utils/write-queue.js); the screen shows
  // them at once either way, and says so once when one waits.
  const NO_SIGNAL = 'No signal: saved on this phone. It will sync by itself.';
  const rebuy = (amount) => act(async () => {
    const r = await liveRebuy(token, live, amount);
    if (!r.ok) throw new Error(r.error);
    if (r.queued) { toast.success(NO_SIGNAL); return QUEUED; }
    return true;
  }, 'Rebuy added');
  const pause = async (on) => {
    setBusy(true);
    try { const r = await setPaused(token, live, on); if (!r.ok) toast.error(r.error); else if (r.queued) toast.success(NO_SIGNAL); }
    finally { setBusy(false); }
  };
  const stackUpdate = async (amount) => {
    setBusy(true);
    try {
      const r = await liveStack(token, live, amount);
      if (!r.ok) { toast.error(r.error); return false; }
      if (r.queued) toast.success(NO_SIGNAL);
      return true;
    }
    finally { setBusy(false); }
  };
  const unstack = async (stackId) => {
    setBusy(true);
    try { const r = await call('DELETE', `/${live.id}/stacks/${stackId}`); setLiveSession(r.session, null, r.stacks); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  const end = (body) => act(async () => {
    const id = live.id;
    const r = await liveEnd(token, live, body);
    if (!r.ok) throw new Error(r.error);
    if (r.queued) { toast.success(NO_SIGNAL); go('list'); return QUEUED; }
    go({ detail: id });
    return true;
  }, 'Session saved');
  const save = (body, id) => act(async () => {
    if (id) { await call('PUT', `/${id}`, body); go({ detail: id }); return; }
    // A past session added with no signal waits on this device like a live one's writes.
    const r = await sendOrKeep({ path: '/cash-sessions', body, token, kind: 'cash', label: 'Cash session' });
    // One just like it is logged already (docs/catalogues/bankroll-standard 26): asked above the form, nothing saved.
    if (r.status === 409 && r.data && r.data.duplicate) { setTwin({ body, dup: r.data.duplicate }); return QUEUED; }
    if (r.error) throw new Error(r.error);
    if (r.queued) { toast.success(NO_SIGNAL); go('list'); return QUEUED; }
    noteInstallMoment('result');
    go({ detail: r.data.session.id });
  }, id ? 'Saved' : 'Session added');
  const remove = (id) => act(async () => { await call('DELETE', `/${id}`); go('list'); if (selId === id) setSelId(null); }, 'Deleted');
  const exportCsv = async () => {
    try {
      const res = await fetch(`${API_URL}/cash-sessions/export.csv${q}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error('Export failed');
      const blob = new Blob([await res.text()], { type: 'text/csv;charset=utf-8' });
      await shareOrDownloadBlob(blob, `cash-sessions-${localDay()}.csv`, 'text/csv');
    } catch (e) { toast.error(e.message); }
  };

  const back = <Btn w={9} h={4} onClick={() => go('list')}>‹ Sessions</Btn>;
  const totals = (
    <>
      <Summary stats={stats} />
      <SessionsGraph sessions={ended} />
      {stats && stats.sessions > 0 && (
        <button type="button" className="an-cell an-launch cs-stats-launch" onClick={() => setTab('stats')}>
          <span className="an-launch-name snap-g ctl-cap">Stats</span>
          <span className="an-launch-go" aria-hidden="true">Stakes, games, rooms, bb/hr ›</span>
        </button>
      )}
    </>
  );
  let head, body, focus = true;
  // The floating + (BankrollFab) steps aside on the screens it leads to or would sit over: the live
  // screen, which has the tab to itself, and the add, start and edit forms.
  let fabAway = true;
  let listHead = false;   // the list's head takes the Tournaments row's shape (tr-head-row)
  if (shown === 'live' && live) {
    head = <>{back}<h2 className="cs-t cs-title cs-title--live"><span className="cs-dot" aria-hidden="true">●</span> Live</h2></>;
    body = <LiveScreen key={live.id} session={live} stacks={liveStacks || []} skew={skew} busy={busy}
      onStack={stackUpdate} onUnstack={unstack} onRebuy={rebuy} onEnd={end} onPause={pause} endAt={endAt} share={share} onShare={setShareOn} />;
  } else if (shown === 'add' || shown === 'start' || editId) {
    head = <>{back}<h2 className="cs-t cs-title">{shown === 'start' ? 'Start a session' : editId ? 'Edit session' : 'Add a session'}</h2></>;
    body = shown === 'start'
      ? <StartForm bk={bk} rooms={rooms} sessions={ended} busy={busy} onStart={start} onCancel={() => go('list')} suggestion={suggestion} />
      : editId && !current ? null
        : <>
          {twin && !editId && (
            <div className="cs-twin" role="alert">
              <p className="cs-t cs-note">{`A session on ${fmtDay(twin.dup.session_date)}${twin.dup.room ? ` at ${twin.dup.room}` : ''}${twin.dup.stakes ? `, ${twin.dup.stakes}` : ''}, ${formatCurrencyAmount(twin.dup.buy_in, twin.dup.currency)} in and ${formatCurrencyAmount(twin.dup.cash_out, twin.dup.currency)} out, is already logged. Add this one too?`}</p>
              <div className="cs-actions">
                <Btn kind="brand" w={11} disabled={busy} onClick={() => { const b = twin.body; setTwin(null); save({ ...b, allowDuplicate: true }); }}>Add again</Btn>
                <Btn w={8} onClick={() => setTwin(null)}>Cancel</Btn>
              </div>
            </div>
          )}
          <SessionForm key={editId || 'add'} bk={bk} rooms={rooms} sessions={ended} session={current} busy={busy} token={token}
            onSave={(b) => save(b, editId)} onCancel={() => { setTwin(null); go(editId ? { detail: editId } : 'list'); }} />
        </>;
  } else if (detailId && current) {
    fabAway = false;
    head = (
      <>
        {back}
        <h2 className="cs-t cs-title">Session</h2>
        <Btn w={6} h={4} onClick={() => go({ edit: current.id })}>Edit</Btn>
        <Btn kind="danger" w={7} h={4} onClick={() => setConfirmDelete(true)}>Delete</Btn>
      </>
    );
    body = <SessionDetail s={current} stacks={stacksOf(current.id)} bk={bk} busy={busy} confirm={confirmDelete} token={token}
      onConfirm={setConfirmDelete} onDelete={() => remove(current.id)} />;
  } else if (tab === 'stats') {
    fabAway = false;
    head = <><Btn w={9} h={4} onClick={() => setTab('sessions')}>‹ Sessions</Btn><h2 className="cs-t cs-title">Stats</h2></>;
    body = <Stats stats={stats} sessions={sessions} />;
  } else {
    focus = false;
    fabAway = false;
    listHead = true;
    head = (
      <>
        {/* Start a live session (or open the running one) and Add a past session, each in words, then the CSV
            export as a square (owner, 2026-12-04: "Two buttons on the left seem to do the same thing": Start's +
            beside a calendar with a + read as two ways to add). No title: the toggle above says Cash. */}
        <button type="button" className="filter-chip tr-log-btn cs-start-btn" onClick={() => go(live ? 'live' : 'start')}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="5" fill="currentColor"/></svg>
          <span className="tr-log-label">{live ? 'Open live session' : 'Start live session'}</span>
        </button>
        <button type="button" className="filter-chip cs-past-btn" onClick={() => go('add')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="16" y1="2" x2="16" y2="6"/></svg>
          <span className="tr-log-label">Add past session</span>
        </button>
        <button type="button" className="filter-chip filter-chip-square" disabled={!ended.length} onClick={exportCsv} title="Export sessions as CSV" aria-label="Export sessions as CSV">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        </button>
      </>
    );
    body = (
      <>
        {!side && totals}
        {live && <LiveRow session={live} skew={skew} onOpen={() => go('live')} />}
        {/* Loading holds the list's shape (Bankroll design 46, 95); a failed load says so with Try again (97);
            the empty block only once the answer says there is nothing (45, 96). Start session is above, so
            the block has no action of its own. */}
        {!loaded && !failed && (
          <SkeletonBlocks label="Loading the sessions" blocks={[
            { h: 21, card: true, bars: [[4, 1], [12, 2], [20, 1]] }, { h: 27, card: true, bars: [[8, 1]] },
            { h: 10, card: true, bars: [[6, 1], [14, 1], [6, 2, 'end']] }, { h: 10, card: true, bars: [[6, 1], [14, 1], [6, 2, 'end']] },
          ]} />
        )}
        {failed && !loaded && <LoadFailed title="Your sessions did not load" onRetry={load} />}
        {failed && loaded && <LoadFailed inline title="Your sessions did not load" onRetry={load} />}
        {loaded && !ended.length && !live && (
          <FirstRun block icon="cards" title={`No cash sessions${bk.selected !== 'all' ? ' in this bankroll' : ''} yet`}
            body="Start the clock at the table, or add a past session with the button beside it." />
        )}
        {ended.length > 0 && <SessionList sessions={ended} stats={stats} onOpen={(id) => go({ detail: id })} selectedId={paneSel ? paneSel.id : null} />}
      </>
    );
  }
  useHideBankrollFab(fabAway);
  return (
    <div className={'cs-view' + (focus ? ' is-focus' : '')}>
      <div className={'cs-head' + (listHead ? ' tr-head-row' : '')}>{head}</div>
      {body}
      {side && createPortal(
        <div className="bk-side cs-view">
          {paneSel && (
            <section className="bk-side-sec" aria-labelledby="cs-side-sel">
              <div className="cs-head">
                <h3 className="an-cell an-sec cs-side-title" id="cs-side-sel">Selected session</h3>
                <Btn w={6} h={4} onClick={() => go({ edit: paneSel.id })}>Edit</Btn>
                <Btn kind="danger" w={7} h={4} onClick={() => setConfirmDelete(true)}>Delete</Btn>
              </div>
              <SessionDetail s={paneSel} stacks={stacksOf(paneSel.id)} bk={bk} busy={busy} confirm={confirmDelete} token={token}
                onConfirm={setConfirmDelete} onDelete={() => remove(paneSel.id)} />
            </section>
          )}
          {loaded && (
            <section className="bk-side-sec" aria-labelledby="cs-side-all">
              <h3 className="an-cell an-sec" id="cs-side-all">All sessions</h3>
              {totals}
            </section>
          )}
        </div>,
        side,
      )}
    </div>
  );
}

// The running session at the top of the list: its clock and what is in play; Open goes to it.
function LiveRow({ session, skew, onOpen }) {
  useTick(true);
  const what = [sessionGame(session), session.room].filter(Boolean).join(' · ');
  return (
    <div className="cs-liverow">
      <span className="cs-t cs-bar-text">
        <span className="cs-dot" aria-hidden="true">●</span>{' '}
        <b className="cs-bar-clock">{formatClock(liveElapsed(session, Date.now(), skew))}</b>
        {what ? ` · ${what}` : ''} · {money(session.buy_in, session.currency)} in
      </span>
      <Btn kind="brand" w={6} h={3} onClick={onOpen}>Open</Btn>
    </div>
  );
}
