import React, { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef, Suspense, lazy } from 'react';
import { createPortal } from 'react-dom';
import { BankrollSideContext, SidePortal } from '../hooks/useBankrollSide.js';
import useOpenSpring from '../hooks/useOpenSpring.js';
import Icon from './Icon.jsx';
import { FirstRun, LoadFailed } from './EmptyState.jsx';
import { SkeletonBlocks } from './SkeletonBankroll.jsx';
import ShareMenu from './ShareMenu.jsx';
import WrapUpViewer from './WrapUpViewer.jsx';
import { API_URL } from '../utils/api.js';
import { loadRates } from '../utils/fx.js';
import EditHistory from './EditHistory.jsx';
import LinkedHands from './LinkedHands.jsx';
import MentalNotes from './MentalNotes.jsx';
import { runLine } from '../utils/run-line.js';
import { tournamentPreviewQuery } from '../utils/standing-ui.js';
import {
  getToday, getNow, currencySymbol, nativeCurrency,
  CURRENCY_CONFIG, formatCurrencyAmount, convertAmount, isPOYEligible,
  calculatePOYPoints, ordinalSuffix, parseTournamentTime, getVenueInfo, getVenueBrandColor,
} from '../utils/utils.js';
import { fmtDay } from '../utils/backer-page.js';
import { tournamentCard } from '../utils/session-card.js';
import { moneyHidden } from '../utils/hide-money.js';
import { cssColorHex } from '../utils/live-activity.js';
import './tracking-cards.css';
import { MoneyParts, SwissLines } from './SwissParts.jsx';
import { CardStrip, CardName, CardChevron, MonthBreak, barKeys, stop, BankrollGraph, runningToDate, useListView, ListBar, LinesHead, ResultLine } from './ResultCardParts.jsx';
const ResultsAll = React.lazy(() => import('./ResultsAll.jsx'));
import { BankrollSwitcher, BankrollManager, BankrollPicker } from './Bankrolls.jsx';
import { filterByBankroll, balancesFromSummary, defaultBankrollFor } from '../utils/bankrolls.js';
import ResetResults from './ResetResults.jsx';
import { resetScope } from '../utils/reset-results.js';
import { resultMoney, awaitingResults, eventNo, isoDay } from '../utils/home.js';
import { resolveConditions } from '../utils/home-upnext.js';
import { publishDisplayCurrency } from '../hooks/useDisplayCurrency.js';
import AnalyticsLauncher from './AnalyticsLauncher.jsx';
import BankrollFab from './BankrollFab.jsx';
import { useToast } from '../contexts/ToastContext.jsx';
import { ResultsKindTabs } from './CashLive.jsx';
import { useResultsKind, setResultsKind } from '../hooks/useLiveCashSession.js';
import { useResultsFocus, clearResultsFocus } from '../hooks/useResultsFocus.js';
import { useHideBankrollFab } from '../hooks/useBankrollFab.js';
// BETA cash sessions, admins only: lazy like the tax report.
const CashSessionsView = lazy(() => import('./CashSessions.jsx'));
// The retired bankroll dashboard's tabs, drawn on this page under the section chips (owner, 2026-10-16).
const BankrollDashboard = lazy(() => import('./BankrollDashboard.jsx'));
// BETA tax report, admins only: lazy so nobody else downloads it (or its jsPDF export).
const TaxReportView = lazy(() => import('./TaxReportView.jsx'));
// BETA expenses, income and trips, admins only, lazy for the same reason.
const ExpensesSection = lazy(() => import('./Expenses.jsx'));
// The Backers block on a result's edit form (the Notify tap), the owner's only: lazy likewise.
const BackerNotify = lazy(() => import('./BackerNotify.jsx'));
const PostsToBackers = lazy(() => import('./PostsToBackers.jsx'));

// ── Tracking Entry Form ─────────────────────────────────────
/* The log form's events (UX pick 80): My Schedule's, unlogged, newest first; the one it opens on is the
   most recent that has started (today or before), the event the home's To log offers. The select was
   every tournament without a result, over a thousand on the live feed, My Schedule's oldest first. */
const eventLabel = (t) => (t.event_number ? '#' + t.event_number + ' \u2014 ' : '') + t.event_name;
// Log Result's events (App improvements 207): those on My Schedule that have STARTED and have no result,
// newest first, however old: built from My Schedule itself, not the 3-day feed list, which dropped the
// older ones and offered events not played yet (a result saved four days early, without a word).
const hasStarted = (t) => { const ms = parseTournamentTime(t); return !isNaN(ms) && ms <= Date.now(); };
function myLoggable(tournaments, mySchedule, existingEntryIds) {
  const key = (t) => isoDay(t.date) || '';
  return (mySchedule || [])
    .filter(t => t.venue !== 'Personal' && (!existingEntryIds || !existingEntryIds.has(t.id)) && hasStarted(t))
    .sort((a, b) => key(b).localeCompare(key(a)));
}
function justPlayed(tournaments, mySchedule, existingEntryIds) {
  const today = getToday();
  const t = myLoggable(tournaments, mySchedule, existingEntryIds).find(e => { const d = isoDay(e.date); return d && d <= today; });
  return t ? String(t.id) : '';
}
// isNew with isEdit: a NEW result for one known event (the home's To log), so no event picker,
// but it reads as logging, not editing. conflict: the sentence saying a result is already logged
// for the event (the server refused to log over it); the form keeps what was typed, and its
// submit becomes Replace it (onSubmit's second argument, { replace: true }).
// notify: { token, refId } on an admin's edit of a saved result, for the Backers block under the
// form (components/BackerNotify.jsx: the saved result's backer shares and the Notify tap).
function TrackingEntryForm({ previewToken = null, tournaments, mySchedule, existingEntryIds, initialValues, tournamentLabel, entryForPOY, onSubmit, onCancel, isEdit, isNew = false, bankrolls, conflict = null, notify = null }) {
  const [tournamentId, setTournamentId] = useState(() => initialValues?.tournamentId || (isEdit ? '' : justPlayed(tournaments, mySchedule, existingEntryIds)));
  const [allQuery, setAllQuery] = useState('');
  const [numEntries, setNumEntries] = useState(initialValues?.numEntries || 1);
  const [cashed, setCashed] = useState(initialValues?.cashed || false);
  const [finishPlace, setFinishPlace] = useState(initialValues?.finishPlace || '');
  const [cashAmount, setCashAmount] = useState(initialValues?.cashAmount || '');
  const [notes, setNotes] = useState(initialValues?.notes || '');
  // The line under the game on a backer's session card (owner, 2026-10-15).
  const [subtitle, setSubtitle] = useState(initialValues?.subtitle || '');
  const [totalFieldSize, setTotalFieldSize] = useState(initialValues?.totalEntries || '');
  const [showLfg, setShowLfg] = useState(false);
  const [bankrollId, setBankrollId] = useState(initialValues?.bankrollId || 'main'); // beta: only sent when `bankrolls` is

  const tournamentOptions = useMemo(() => (isEdit ? [] : myLoggable(tournaments, mySchedule, existingEntryIds)), [tournaments, mySchedule, existingEntryIds, isEdit]);
  // Everything else behind a typed search, not a scroll (UX pick 80): two letters or more.
  const otherOptions = useMemo(() => {
    const q = allQuery.trim().toLowerCase();
    if (isEdit || q.length < 2) return [];
    const mine = new Set(tournamentOptions.map(t => t.id));
    return (tournaments || [])
      .filter(t => !mine.has(t.id) && (!existingEntryIds || !existingEntryIds.has(t.id)) && hasStarted(t))
      .filter(t => [t.event_name, t.venue, t.event_number].some(v => String(v || '').toLowerCase().includes(q)))
      .slice(0, 60);
  }, [allQuery, tournaments, tournamentOptions, existingEntryIds, isEdit]);

  const showFieldSize = useMemo(() => {
    if (isEdit && entryForPOY) return isPOYEligible(entryForPOY);
    if (!tournamentId || !tournaments) return false;
    const t = tournaments.find(t => t.id === parseInt(tournamentId));
    return t ? isPOYEligible(t) : false;
  }, [isEdit, entryForPOY, tournamentId, tournaments]);

  // Cashed with no amount is not a $0 cash (App improvements 206): the form asks for it.
  const [cashErr, setCashErr] = useState(false);
  // A save waits for the server (App improvements 202): busy while it runs; a failure keeps the form and what
  // was typed, says so, and the button reads Try again. It closed at once and a failed save was lost.
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState(null);
  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saving) return;
    if (!isEdit && !tournamentId) return;
    if (cashed && !(Number(cashAmount) > 0)) { setCashErr(true); return; }
    setSaving(true); setSaveErr(null);
    const r = await onSubmit({
      tournamentId: parseInt(tournamentId),
      numEntries: parseInt(numEntries) || 1,
      cashed,
      finishPlace: cashed && finishPlace ? parseInt(finishPlace) : null,
      // The cents the room paid stay (App improvements 201: a $1,234.56 cash could not be saved or edited).
      cashAmount: cashed && cashAmount ? Math.round(Number(cashAmount) * 100) / 100 : 0,
      notes: notes || null,
      subtitle: subtitle.trim() || null,
      totalFieldSize: totalFieldSize ? parseInt(totalFieldSize) : null,
      ...(bankrolls ? { bankrollId } : {})
    }, conflict ? { replace: true } : undefined);
    setSaving(false);
    if (r && r.ok === false && r.status !== 409) {
      setSaveErr(r.error ? `Not saved: ${r.error}. What you typed is still here.` : 'Not saved: the server did not answer. What you typed is still here.');
    }
  };

  return (
    <form onSubmit={handleSubmit} className="tracking-card tr-form" style={{marginBottom:'calc(var(--subrow) * 2)'}}>
      {/* In the sheets' hand (Bankroll design 36): sentence-case labels on a 3r line over 4r hairline fields in
          two 16g columns, buy-ins a stepper, Cashed? the one switch, the buttons the sheets'. Every row whole r. */}
      <div className="tr-form-title">
        {isEdit ? `${isNew ? 'Log' : 'Edit'}: ${tournamentLabel}` : 'Log a tournament result'}
      </div>

      {!isEdit && (
        <div className="filter-group" style={{marginBottom:'calc(var(--subrow) * 2)'}}>
          <label>Tournament · from My Schedule, newest first</label>
          <select value={tournamentId} onChange={e => setTournamentId(e.target.value)} required>
            <option value="">Select event...</option>
            {tournamentOptions.map(t => (
              <option key={t.id} value={t.id}>
                {eventLabel(t)} ({t.date}) &mdash; {currencySymbol(t.venue, t.currency)}{Number(t.buyin).toLocaleString()}
              </option>
            ))}
            {otherOptions.length > 0 && (
              <optgroup label={'Matching \u201c' + allQuery.trim() + '\u201d'}>
                {otherOptions.map(t => (
                  <option key={t.id} value={t.id}>
                    {eventLabel(t)} ({t.date}) &mdash; {currencySymbol(t.venue, t.currency)}{Number(t.buyin).toLocaleString()}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <input type="search" className="tr-search-all" value={allQuery} onChange={e => setAllQuery(e.target.value)}
            placeholder="Search all events" aria-label="Search all events" autoComplete="off" />
        </div>
      )}

      <div className="tracking-form-grid">
        <div className="filter-group">
          <label htmlFor="tr-buyins">Buy-ins</label>
          <div className="tr-stepper">
            <button type="button" aria-label="One fewer buy-in" onClick={() => setNumEntries(n => String(Math.max(1, (parseInt(n, 10) || 1) - 1)))}><svg className="tr-step-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" /></svg></button>
            <input id="tr-buyins" type="text" inputMode="numeric" value={numEntries} placeholder="1"
              onChange={e => setNumEntries(e.target.value.replace(/[^0-9]/g, '').slice(0, 2))} />
            <button type="button" aria-label="One more buy-in" onClick={() => setNumEntries(n => String(Math.min(50, (parseInt(n, 10) || 0) + 1)))}><svg className="tr-step-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M8 3v10" /></svg></button>
          </div>
        </div>
        <div className="filter-group">
          <label>Cashed?</label>
          <div className="tr-cashed">
            <div className="tx-seg2 tr-cashed-seg" role="radiogroup" aria-label="Cashed?">
              <button type="button" role="radio" aria-checked={!cashed} className={'bk-seg-btn' + (!cashed ? ' is-on' : '')}
                onClick={() => { setCashed(false); setShowLfg(false); }}><span>No</span></button>
              <button type="button" role="radio" aria-checked={cashed} className={'bk-seg-btn' + (cashed ? ' is-on' : '')}
                onClick={() => { if (!cashed) { setCashed(true); setShowLfg(true); setTimeout(() => setShowLfg(false), 1000); } }}><span>Yes</span></button>
            </div>
            {showLfg && <span className="lfg-burst" style={{fontSize:'calc(var(--gu) * 1.325)',marginLeft:'var(--space-xs)'}}>lfg!</span>}
          </div>
        </div>
      </div>

      {cashed && (
        <div className="tracking-form-grid">
          <div className="filter-group">
            <label>Finish place</label>
            <input type="number" min="1" value={finishPlace}
              onChange={e => setFinishPlace(e.target.value)} placeholder="e.g. 3" />
          </div>
          <div className="filter-group">
            <label>Cash amount ($)</label>
            <MoneyField value={cashAmount}
              onChange={e => { setCashAmount(e.target.value); setCashErr(false); }} placeholder="e.g. 15000" />
            {cashErr && <p className="tr-form-err" role="alert">Type what you cashed, or choose No.</p>}
          </div>
        </div>
      )}

      {showFieldSize && (
        <div className="filter-group" style={{marginBottom:'calc(var(--subrow) * 2)'}}>
          <label>Field size (total entries) · for POY points</label>
          <input type="number" min="1" value={totalFieldSize}
            onChange={e => setTotalFieldSize(e.target.value)} placeholder="e.g. 8500" />
        </div>
      )}

      {bankrolls && <BankrollPicker bankrolls={bankrolls} value={bankrollId} onChange={setBankrollId} />}

      <div className="filter-group" style={{marginBottom:'calc(var(--subrow) * 2)'}}>
        <label>Subheading (optional)</label>
        <input type="text" value={subtitle} maxLength={60} onChange={e => setSubtitle(e.target.value)}
          placeholder="Shown under the game" />
      </div>

      <div className="filter-group" style={{marginBottom:'calc(var(--subrow) * 2)'}}>
        <label>Notes (optional)</label>
        <input type="text" value={notes} onChange={e => setNotes(e.target.value)}
          placeholder="Optional notes about this session" />
      </div>

      {/* Seated like the rest of the card's text (.tr-seat: each line's baseline on a 2r line), so
          the form stays whole r with it. */}
      {conflict && (
        <p className="tr-seat tr-seat-2" role="alert" style={{fontSize:'calc(var(--gu) * 1.104)',color:'var(--text)',margin:'0 0 calc(var(--subrow) * 2)'}}>
          {conflict}
        </p>
      )}

      {saveErr && <p className="tr-form-err tr-form-saveerr" role="alert">{saveErr}</p>}
      <div className="bk-actions tr-form-actions">
        <button type="submit" className="bk-btn bk-btn--brand tr-form-submit" disabled={saving} aria-busy={saving || undefined}><span>{saving ? 'Saving…' : saveErr ? 'Try again' : conflict ? 'Replace it' : isEdit && !isNew ? 'Save changes' : 'Log result'}</span></button>
        <button type="button" className="bk-btn bk-w8" onClick={onCancel}><span>Cancel</span></button>
      </div>

      {/* The owner's cut of what is typed, before it is saved (Phase 8): the server's own figures;
          nothing posts here. Anyone else gets nothing. */}
      {previewToken && (() => {
        /* An edit is opened from the saved result, with no tournaments list (it crashed here, a blank
           screen, from 2026-10-14 to 10-16): the result row carries its event's fields itself. */
        const t = (tournaments || []).find((x) => String(x.id) === String(tournamentId))
          || (isEdit && entryForPOY ? { ...entryForPOY, id: entryForPOY.tournament_id } : null);
        return (
          <Suspense fallback={null}>
            <PostsToBackers token={previewToken} query={tournamentPreviewQuery({
              tournament: t, numEntries, cashed, cashAmount, currency: t ? nativeCurrency(t.venue, t.currency) : 'USD',
            })} />
          </Suspense>
        );
      })()}
      {/* Backers (the owner's): the SAVED result's shares and the Notify tap. Nothing posts on
          save; the block draws nothing for any other account. */}
      {notify && (
        <Suspense fallback={null}>
          <BackerNotify token={notify.token} refTable="tracking_entries" refId={notify.refId} />
        </Suspense>
      )}
    </form>
  );
}

// ── Tracking Entry Row ──────────────────────────────────────
function TrackingEntryRow({ entry, onEdit, onDelete, isEditing, onUpdate, onCancelEdit, displayCurrency, exchangeRates, bankrolls, notifyToken = null, historyToken = null, defaultOpen = false, select = null, onCollapse = null }) {
  const [openState, setOpen] = useState(defaultOpen);
  // Desktop's master and detail (Bankroll design 84): in the list a card selects, and opens in the pane beside it.
  const open = select ? false : openState;
  /* A card opened from a line in Lines closes back to its line (owner, 2026-11-27: "These should return to being lines
     when clicked again, they are currently persisting as cards"): `onCollapse` is the list putting the line back. */
  const toggle = select ? select.pick : () => { if (openState && onCollapse) onCollapse(); else setOpen((v) => !v); };
  const rowRef = useRef(null);
  useOpenSpring(open, rowRef, '.cal-event-detail');
  const from = nativeCurrency(entry.venue, entry.currency);
  const to = displayCurrency === 'NATIVE' ? from : displayCurrency;
  // At the result's own day's rate (utils/fx.js, 2026-12-04), as the server books it.
  const cv = (val) => convertAmount(val, from, to, exchangeRates, isoDay(entry.date));
  const fmt = (val) => formatCurrencyAmount(val, to);
  const fmtSigned = (val) => { const c = cv(val); return (c >= 0 ? '+' : '') + formatCurrencyAmount(c, to); };

  // The ledger's rule (utils/home.js): a cash counts only when the entry cashed.
  const { cost: totalCost, net: profit } = resultMoney(entry);
  const poyEligible = isPOYEligible(entry);
  const poyPoints = poyEligible
    ? calculatePOYPoints(entry.buyin, entry.finish_place, entry.total_entries, !!entry.cashed, entry.event_name)
    : null;
  /* A card of the result to share (utils/session-card.js; 2026-11-29): without its money while Hide money is on. */
  const [sharing, setSharing] = useState(false);
  const shareCard = async () => {
    setSharing(true);
    try {
      const { drawSessionCard, ensureExportFonts, shareOrDownloadCanvas } = await import('../utils/export.js');
      await ensureExportFonts();
      const vi = getVenueInfo(entry.venue, entry.property);
      const data = tournamentCard(entry, {
        hidden: moneyHidden(),
        band: { color: (vi && cssColorHex(getVenueBrandColor(vi.abbr))) || '#3cc8e0', label: entry.venue || (vi && vi.abbr) || 'Tournament' },   // the result's own venue: the room table's longName is a series name (Borgata's reads Spring Poker Open all year)
        money: (v) => fmt(cv(v)), signed: fmtSigned, day: (d) => fmtDay(isoDay(d)),
      });
      const canvas = document.createElement('canvas');
      canvas.width = 1080; canvas.height = 1350;
      drawSessionCard(canvas.getContext('2d'), 1080, 1350, data);
      await shareOrDownloadCanvas(canvas, `result-${isoDay(entry.date) || 'mtt'}.png`);
    } finally { setSharing(false); }
  };

  if (isEditing) {
    return (
      <TrackingEntryForm
        initialValues={{
          tournamentId: entry.tournament_id,
          numEntries: entry.num_entries,
          cashed: !!entry.cashed,
          finishPlace: entry.finish_place,
          cashAmount: entry.cash_amount,
          notes: entry.notes,
          subtitle: entry.subtitle,
          totalEntries: entry.total_entries,
          bankrollId: entry.bankroll_id ?? 'main'
        }}
        bankrolls={bankrolls}
        entryForPOY={entry}
        tournamentLabel={(entry.event_number ? `#${entry.event_number} ` : '') + entry.event_name}
        onSubmit={onUpdate}
        onCancel={onCancelEdit}
        isEdit
        notify={notifyToken ? { token: notifyToken, refId: entry.id } : null}
        previewToken={notifyToken}
      />
    );
  }

  const entries = Number(entry.num_entries) || 1;
  const place = entry.finish_place ? `${entry.finish_place}${ordinalSuffix(entry.finish_place)}` : '';
  const under = entry.cashed
    ? [place, 'cashed ' + fmt(cv(entry.cash_amount))].filter(Boolean).join(' · ')
    : 'cost ' + fmt(cv(totalCost));
  const tone = profit > 0 ? ' is-pos' : profit < 0 ? ' is-neg' : '';
  return (
    <div ref={rowRef} className={'cal-event-row tr-card' + (open ? ' open' : '') + (select && select.on ? ' is-selected' : '')} data-entry={entry.id}>
      <CardStrip venue={entry.venue} property={entry.property} open={open} onToggle={toggle} />
      <div className="cal-event-row-content">
        <div className="cal-event-bar" onClick={toggle} role="button" tabIndex={0} aria-expanded={select ? undefined : open} aria-pressed={select ? !!select.on : undefined} onKeyDown={barKeys(toggle)}>
          <div className="cal-bar-row1">
            <span className="cal-event-time">{[fmtDay(isoDay(entry.date)), entries > 1 ? entries + ' entries' : ''].filter(Boolean).join(' · ')}</span>
            <SwissLines name={entry.event_name} time={[fmtDay(isoDay(entry.date)), entries > 1 ? entries + ' entries' : ''].filter(Boolean).join(' · ')} />
            <span className="cal-event-money">
              <span className="cal-event-gtd">{under}</span>
            </span>
          </div>
          {/* The game and what it paid on one line (Bankroll design 26): the amount on the title's r8, larger;
              its sub-line up on the date's r4. */}
          <div className="cal-bar-row2">
            <CardName name={entry.event_name} />
            <span className="tr-amt-cell"><span className={'cal-event-buyin tr-amt' + tone}>{fmtSigned(profit)}</span></span>
          </div>
        </div>
        <CardChevron open={open} onToggle={toggle} />
        {/* Closed, the detail is inert: its Edit and Delete leave the tab order (App improvements 205). */}
        <div className={'cal-event-detail-wrap' + (open ? ' open' : '')} inert={open ? undefined : ''} aria-hidden={open ? undefined : 'true'}>
          <div className="cal-event-detail-inner">
            <div className="cal-event-detail">
              <div className="cal-detail-grid">
                <div className="cal-detail-item">
                  <span className="cal-detail-label">Cost</span>
                  <span className="cal-detail-value">{fmt(cv(totalCost))}</span>
                </div>
                <div className="cal-detail-item">
                  <span className="cal-detail-label">Entries</span>
                  <span className="cal-detail-value">{entries}</span>
                </div>
                {entry.cashed ? (
                  <React.Fragment>
                    <div className="cal-detail-item">
                      <span className="cal-detail-label">Cashed</span>
                      <span className="cal-detail-value">{fmt(cv(entry.cash_amount))}</span>
                    </div>
                    <div className="cal-detail-item">
                      <span className="cal-detail-label">Finish</span>
                      <span className="cal-detail-value">{place || '\u2014'}</span>
                    </div>
                  </React.Fragment>
                ) : (
                  <div className="cal-detail-item">
                    <span className="cal-detail-label">Result</span>
                    <span className="cal-detail-value" style={{color:'var(--text-muted)'}}>No cash</span>
                  </div>
                )}
                {poyEligible && (
                  <div className="cal-detail-item">
                    <span className="cal-detail-label">POY Pts</span>
                    <span className={`cal-detail-value ${poyPoints > 0 ? 'tracking-poy' : ''}`}>
                      {poyPoints !== null ? poyPoints.toFixed(1) : '\u2014'}
                    </span>
                  </div>
                )}
                {entry.subtitle && (
                  <div className="cal-detail-item">
                    <span className="cal-detail-label">Subheading</span>
                    <span className="cal-detail-value">{entry.subtitle}</span>
                  </div>
                )}
              </div>
              {poyEligible && !entry.total_entries && (
                <p className="tr-seat tr-seat-2" style={{fontSize:'calc(var(--gu) * 1.060)',color:'#d97706',margin:'0 0 var(--space-md)'}}>
                  \u2691 Edit to add field size for POY points
                </p>
              )}
              {entry.notes && <p className="tr-seat tr-seat-2 tr-card-notes">{entry.notes}</p>}
              {/* Where the run started and ended, from the player's live updates and the room's clock (catalogue 11). */}
              {runLine(entry) && <p className="tr-seat tr-seat-2 tr-card-notes tr-run-line">{runLine(entry)}</p>}
              {/* Each change to this result (lib/edit-history.js; bankroll catalogue 22), read when the card opens. */}
              {open && <EditHistory kind="result" id={entry.id} token={historyToken} currency={from} />}
              {/* The hands tagged with this event (lib/linked-hands.js; bankroll catalogue 16). */}
              {open && <LinkedHands token={historyToken} tournament={entry.tournament_id} />}
              {/* Focus, tilt and sleep, three taps (lib/mental-notes.js; bankroll catalogue 30); not on a result still queued. */}
              {open && Number.isInteger(entry.id) && <MentalNotes token={historyToken} refKey={'te:' + entry.id} />}
              <div className="tracking-actions">
                <button className="btn btn-ghost btn-sm" style={{width:'calc(var(--gu) * 5)'}} onClick={stop(onEdit)}>Edit</button>
                <button className="btn btn-ghost btn-sm" style={{width:'calc(var(--gu) * 7)',color:'var(--accent2)'}} onClick={stop(onDelete)}>Delete</button>
                <button className="btn btn-ghost btn-sm" style={{width:'calc(var(--gu) * 6)'}} onClick={stop(shareCard)} disabled={sharing}>Share</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── The Schedule's card (owner, 2026-10-16: "bring the bankroll page more in line with the design
// scheme of the schedule tab") ──
// A result is drawn as the Schedule's event card: CalendarEventRow's markup and classes (styles.css),
// so the room strip, the type, the money column and the opening are the Schedule's own. The day is
// the Schedule's date pill above the cards; the row-1 line is the event's start time (and the
// entries, when more than one); the result takes the buy-in's place, what it is of under it; the
// details and Edit / Delete are behind the chevron. tracking-cards.css holds the little that differs.
// The card parts (strip, name, chevron, month break) live in ResultCardParts.jsx, shared with Cash.

import { isDnpMarker } from '../utils/didnt-play.js';
import MoneyField from './MoneyField.jsx';
import { openImportNext } from '../utils/import-intent.js';

// ── Didn't play (owner, 2026-10-16) ──────────────────────────
// Results' Didn't play: the event stays on the schedule, marked not played
// (user_schedules.not_played, the home's To log action), with the note this card asks for. It is
// not a result, so no buy-in, ROI, ledger or backer figure moves; the card sits in the list among
// the results by its date, and Played it takes it back to awaiting a result.
const dnpLabel = (e) => [eventNo(e.event_number), e.event_name].filter(Boolean).join(' ');

function DidNotPlayForm({ event, initialNote = '', onSave, onCancel }) {
  const [note, setNote] = useState(initialNote || '');
  const [busy, setBusy] = useState(false);
  const id = 'dnp-note-' + event.id;
  return (
    <form className="tracking-card" style={{marginBottom:'calc(var(--subrow) * 2)'}}
      onSubmit={async (e) => { e.preventDefault(); if (busy) return; setBusy(true); await onSave(note); setBusy(false); }}>
      <div style={{fontSize:'calc(var(--gu) * 1.325)',fontWeight:700,color:'var(--text)',lineHeight:'calc(var(--subrow) * 3)',marginBottom:'var(--subrow)',fontFamily:"'Univers Condensed','Univers',sans-serif",overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
        Didn&rsquo;t play: {dnpLabel(event)}
      </div>
      <div className="filter-group" style={{marginBottom:'calc(var(--subrow) * 2)'}}>
        <label htmlFor={id}>Notes (optional)</label>
        <input id={id} type="text" value={note} maxLength={1000} autoFocus onChange={(e) => setNote(e.target.value)}
          placeholder="Why you skipped it, what you did instead"
          style={{padding:'var(--space-ml) var(--space-lg)',border:'var(--bw-1) solid var(--border)',borderRadius:'var(--radius-sm)',
            background:'var(--bg)',color:'var(--text)',fontFamily:"'Univers Condensed','Univers',sans-serif",fontSize:'calc(var(--gu) * 1.325)',width:'100%'}} />
      </div>
      <div style={{display:'flex',gap:'var(--gu)'}}>
        <button type="submit" className="btn btn-primary btn-sm" style={{width:'calc(var(--gu) * 10)',padding:0}} disabled={busy}>Save</button>
        <button type="button" className="btn btn-ghost btn-sm" style={{width:'calc(var(--gu) * 6)',padding:0}} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function DidNotPlayRow({ event, onEdit, onPlayed, onDelete, busy, defaultOpen = false, onCollapse = null }) {
  const [open, setOpen] = useState(defaultOpen);
  // Opened from a line in Lines, closing it puts the line back (as TrackingEntryRow).
  const toggle = () => { if (open && onCollapse) onCollapse(); else setOpen((v) => !v); };
  const note = (event.not_played_note || '').trim();
  // A no-venue marker (utils/didnt-play.js): a blank strip, and Delete where Played it would be.
  const marker = isDnpMarker(event);
  return (
    <div className={'cal-event-row tr-card tr-card-dnp' + (marker ? ' tr-card-dnp-marker' : '') + (open ? ' open' : '')} data-not-played={event.id}>
      {marker
        ? <div className="cal-venue-strip is-neutral" aria-hidden="true" onClick={toggle} style={{ background: 'var(--border-strong)', color: '#ffffff', cursor: 'pointer' }} />
        : <CardStrip venue={event.venue} property={event.property} open={open} onToggle={toggle} />}
      <div className="cal-event-row-content">
        <div className="cal-event-bar" onClick={toggle} role="button" tabIndex={0} aria-expanded={open} onKeyDown={barKeys(toggle)}>
          <div className="cal-bar-row1">
            <span className="cal-event-time">{fmtDay(isoDay(event.date))}</span>
            <SwissLines name={event.event_name} time={fmtDay(isoDay(event.date))} />
            <span className="cal-event-money">
              <span className="cal-event-gtd">{marker ? 'No venue' : 'Didn\u2019t play'}</span>
            </span>
          </div>
          <div className="cal-bar-row2">
            <CardName name={event.event_name} />
          </div>
        </div>
        <CardChevron open={open} onToggle={toggle} />
        {/* Closed, the detail is inert: its Edit and Delete leave the tab order (App improvements 205). */}
        <div className={'cal-event-detail-wrap' + (open ? ' open' : '')} inert={open ? undefined : ''} aria-hidden={open ? undefined : 'true'}>
          <div className="cal-event-detail-inner">
            <div className="cal-event-detail">
              {note && <p className="tr-seat tr-seat-2 tr-card-notes">{note}</p>}
              <div className="tracking-actions">
                <button className="btn btn-ghost btn-sm" style={{width:'calc(var(--gu) * 5)'}} onClick={stop(onEdit)} disabled={busy}>Edit</button>
                {marker ? (
                  <button className="btn btn-ghost btn-sm" style={{width:'calc(var(--gu) * 8)'}} onClick={stop(onDelete)} disabled={busy}
                    aria-label="Delete this Didn\u2019t play day">Delete</button>
                ) : (
                  <button className="btn btn-ghost btn-sm" style={{width:'calc(var(--gu) * 8)'}} onClick={stop(onPlayed)} disabled={busy}
                    aria-label={`Played ${event.event_name}: ask for its result again`}>Played it</button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// A Didn't play day with no venue (owner, 2026-11-01): the day and a note, nothing else. Saved as a
// Personal event already marked not played (POST /api/personal-event, type "Didn't play").
function DidNotPlayDayForm({ onSave, onCancel }) {
  const [date, setDate] = useState(() => getToday());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const field = {padding:'var(--space-ml) var(--space-lg)',border:'var(--bw-1) solid var(--border)',borderRadius:'var(--radius-sm)',
    background:'var(--bg)',color:'var(--text)',fontFamily:"'Univers Condensed','Univers',sans-serif",fontSize:'calc(var(--gu) * 1.325)',width:'100%'};
  return (
    <form className="tracking-card" style={{marginBottom:'calc(var(--subrow) * 2)'}}
      onSubmit={async (e) => { e.preventDefault(); if (busy || !date) return; setBusy(true); await onSave(date, note); setBusy(false); }}>
      <div style={{fontSize:'calc(var(--gu) * 1.325)',fontWeight:700,color:'var(--text)',lineHeight:'calc(var(--subrow) * 3)',marginBottom:'var(--subrow)',fontFamily:"'Univers Condensed','Univers',sans-serif"}}>
        Didn&rsquo;t play
      </div>
      <div className="filter-group" style={{marginBottom:'calc(var(--subrow) * 2)'}}>
        <label htmlFor="dnp-day-date">Day</label>
        <input id="dnp-day-date" type="date" value={date} required onChange={(e) => setDate(e.target.value)} style={field} />
      </div>
      <div className="filter-group" style={{marginBottom:'calc(var(--subrow) * 2)'}}>
        <label htmlFor="dnp-day-note">Notes (optional)</label>
        <input id="dnp-day-note" type="text" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)}
          placeholder="Why you sat out, what you did instead" style={field} />
      </div>
      <div style={{display:'flex',gap:'var(--gu)'}}>
        <button type="submit" className="btn btn-primary btn-sm" style={{width:'calc(var(--gu) * 10)',padding:0}} disabled={busy || !date}>Save</button>
        <button type="button" className="btn btn-ghost btn-sm" style={{width:'calc(var(--gu) * 6)',padding:0}} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

// ── Tracking View (main export) ─────────────────────────────
export default function TrackingView({ trackingData: allTrackingData, tournaments, mySchedule, onAdd, onUpdate, onDelete, onResetResults, myActiveUpdates, isAdmin, bankrollOn = isAdmin, token, bk, intent = null, onIntentDone, onLog, deepLink = null, onSetPlayed = null, onAddDnp = null, onDeleteDnp = null, trackingState = 'ready', onRetryTracking = null, sidePane = null, onSplitChange = null, isGuest = false, onGuestRegister = null }) {
  const toast = useToast();
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [pendingFormId, setPendingFormId] = useState(null);
  // Didn't play (owner, 2026-10-16): the form open for an event ({ event, note }), and a write in flight.
  const [dnpForm, setDnpForm] = useState(null);
  const [dnpBusy, setDnpBusy] = useState(false);
  // What Log Result opens: a result, or a Didn't play day with no venue (owner, 2026-11-01).
  const [addKind, setAddKind] = useState('result');
  const [showShareMenu, setShowShareMenu] = useState(false);
  const [showWrapUp, setShowWrapUp] = useState(false);
  const [showTaxReport, setShowTaxReport] = useState(false);
  const [displayCurrency, setDisplayCurrency] = useState(
    () => localStorage.getItem('trackingCurrency') || 'NATIVE'
  );
  const [exchangeRates, setExchangeRates] = useState(null);
  const [ratesStale, setRatesStale] = useState(false);

  useEffect(() => {
    // Today's rates with this player's history (utils/fx.js): a past result counts at its own day's rate.
    loadRates(token).then(({ rates, stale }) => {
      if (rates) { setExchangeRates(rates); setRatesStale(stale); }
      else { setExchangeRates({ EUR:0.91, GBP:0.79, CAD:1.36, AUD:1.53, JPY:149.5, USD:1 }); setRatesStale(true); }
    });
  }, [token]);

  // Bankrolls (beta, admins only): App's useBankrolls, shared with the home (one summary). For
  // everyone else `bk.selected` is 'all', the filter is the identity, and `formBankrolls` is null
  // so the form neither shows nor sends a bankroll.
  const [showBankrolls, setShowBankrolls] = useState(false);
  // A deep link (§11.5): #bankroll/<tab> opens that section of this page (the dashboard's tabs live
  // here now), #tax the tax report.
  useEffect(() => {
    if (!deepLink) return;
    if (deepLink.bankrollTab && bk.enabled) setResultsKind(deepLink.bankrollTab);
    if (deepLink.tax) setShowTaxReport(true);
  }, [deepLink, bk.enabled]);
  const trackingData = useMemo(() => filterByBankroll(allTrackingData, bk.selected), [allTrackingData, bk.selected]);
  // Balances come from the server's combined ledger (every ledger source), not from summing the
  // results this tab happens to hold — see docs/bankrolls.md "The combined ledger".
  const bankrollBalances = useMemo(() => balancesFromSummary(bk.summary), [bk.summary]);
  const formBankrolls = bk.enabled && bk.bankrolls.length ? bk.bankrolls : null;
  const resultsKind = useResultsKind();
  // "Edit in Results" from the bankroll dashboard's Sessions tab: open that result's edit form and
  // bring it into view (hooks/useResultsFocus.js).
  const focusId = useResultsFocus('tournaments');
  useEffect(() => {
    if (focusId == null || resultsKind !== 'tournaments') return undefined;
    if (!allTrackingData.some((e) => e.id === focusId)) return undefined;   // not loaded yet
    clearResultsFocus();
    setShowAddForm(false);
    setPendingFormId(null);
    setIntentForm(null);
    setEditingId(focusId);
    // Once the form has rendered and the sheet has gone: its top to the top of the tab's scroller
    // (bringIntoView, as the home's intents). No cleanup: clearing the focus above re-runs this
    // effect at once, and cancelling there would cancel the scroll.
    setTimeout(() => bringIntoView(document.querySelector(`.tab-panel[data-tab="tracking"] [data-entry-id="${focusId}"]`), false), 50);
    return undefined;
  }, [focusId, resultsKind, allTrackingData]); // eslint-disable-line react-hooks/exhaustive-deps
  const newEntryBankroll = { bankrollId: defaultBankrollFor(bk.selected, bk.bankrolls) };

  const onCurrencyChange = useCallback((c) => {
    setDisplayCurrency(c);
    // Stored and announced: the home follows this setting, at once (hooks/useDisplayCurrency.js).
    publishDisplayCurrency(c);
  }, []);

  const stats = useMemo(() => {
    let totalBuyins = 0, totalCashes = 0, eventsCashed = 0;
    const poyScores = [];
    for (const e of trackingData) {
      const from = nativeCurrency(e.venue, e.currency);
      // Native is per row; a total of euros and dollars is in no currency, so it sums in USD
      // (which fmtStat labels it).
      const to = displayCurrency === 'NATIVE' ? 'USD' : displayCurrency;
      const cost = (e.buyin || 0) * (e.num_entries || 1);
      const day = isoDay(e.date);   // each at its own day's rate (utils/fx.js)
      totalBuyins += convertAmount(cost, from, to, exchangeRates, day);
      if (e.cashed) { totalCashes += convertAmount(e.cash_amount || 0, from, to, exchangeRates, day); eventsCashed++; }
      if (isPOYEligible(e)) {
        const pts = calculatePOYPoints(e.buyin, e.finish_place, e.total_entries, !!e.cashed, e.event_name);
        if (pts !== null) poyScores.push(pts);
      }
    }
    const profit = totalCashes - totalBuyins;
    const roi = totalBuyins > 0 ? ((profit / totalBuyins) * 100) : 0;
    poyScores.sort((a, b) => b - a);
    const totalPOY = poyScores.slice(0, 15).reduce((s, p) => s + p, 0);
    return { totalBuyins, totalCashes, profit, roi, totalEntries: trackingData.length, eventsCashed,
             totalPOY, poyEventCount: poyScores.length, hasMoreThan15: poyScores.length > 15 };
  }, [trackingData, displayCurrency, exchangeRates]);

  const fmtStat = (val) => {
    const code = displayCurrency === 'NATIVE' ? 'USD' : displayCurrency;
    return formatCurrencyAmount(val, code);
  };

  const existingEntryIds = useMemo(() => new Set(allTrackingData.map(e => e.tournament_id)), [allTrackingData]);

  // The newest scheduled event that is over with no result: the home's To log rule (utils/home.js
  // awaitingResults), so a bagged or running event, today's not yet played, one marked "Didn't
  // play", and a plan's branch that resolved off (never played) are not asked about here either.
  const pendingEvent = useMemo(() => {
    // The plans resolved exactly as the home resolves them (DashboardView: the feed names a parent
    // that is not on the schedule), so the two never disagree about a branch.
    const plans = resolveConditions(mySchedule, myActiveUpdates, allTrackingData, { events: tournaments, startOf: parseTournamentTime });
    const first = awaitingResults(mySchedule, allTrackingData, myActiveUpdates, { today: getToday(), now: getNow(), startOf: parseTournamentTime, plans })[0];
    return first ? first.event : null;
  }, [mySchedule, allTrackingData, myActiveUpdates, tournaments]);

  // Didn't play: user_schedules.not_played and its note (App's setNotPlayed, the home's own call), so
  // the event stops being asked about everywhere; its card joins the list by date.
  const saveDnp = async (note) => {
    if (!onSetPlayed || !dnpForm) return;
    const ok = await onSetPlayed(dnpForm.event.id, true, note);
    if (ok) setDnpForm(null);
    else toast?.error('Could not save it');
  };
  const saveDnpDay = async (date, note) => {
    if (!onAddDnp) return;
    const ok = await onAddDnp(date, note);
    if (ok) { setShowAddForm(false); setAddKind('result'); }
    else toast?.error('Could not save it (one Didn\u2019t play per day)');
  };
  const deleteDnpDay = async (event) => {
    if (!onDeleteDnp || dnpBusy) return;
    setDnpBusy(true);
    try { await onDeleteDnp(event.id); } finally { setDnpBusy(false); }
  };
  const markPlayed = async (event) => {
    if (!onSetPlayed || dnpBusy) return;
    setDnpBusy(true);
    const ok = await onSetPlayed(event.id, false);
    setDnpBusy(false);
    if (!ok) toast?.error('Could not change it');
  };
  // The not-played events, newest first, each placed among the results before the first older one
  // (the results keep the order they come in).
  const notPlayedEvents = useMemo(() => (mySchedule || [])
    .filter((e) => Number(e.not_played) && (e.venue !== 'Personal' || isDnpMarker(e)) && !Number(e.is_restart))
    .sort((a, b) => (isoDay(b.date) || '').localeCompare(isoDay(a.date) || '')), [mySchedule]);
  const listItems = useMemo(() => {
    const out = [];
    let k = 0;
    // Newest first by the real date: the server orders by the stored text ("September 3" after
    // "September 27"), which scrambled days within a month and months within the list.
    const byDate = trackingData.map((e, i) => [e, i]).sort((x, y) => (isoDay(y[0].date) || '').localeCompare(isoDay(x[0].date) || '') || x[1] - y[1]).map((x) => x[0]);
    for (const entry of byDate) {
      const day = isoDay(entry.date) || '';
      while (k < notPlayedEvents.length && (isoDay(notPlayedEvents[k].date) || '') > day) out.push({ dnp: notPlayedEvents[k++] });
      out.push({ entry });
    }
    while (k < notPlayedEvents.length) out.push({ dnp: notPlayedEvents[k++] });
    return out;
  }, [trackingData, notPlayedEvents]);
  // The backer page's interactive graph (owner, 2026-10-16): the running total of these results, one
  // step per result in date order, in dollars (BackerChart / utils/backer-page.js shareSeries).
  const chartEvents = useMemo(() => trackingData
    .map((e) => ({
      date: isoDay(e.date),
      shareCents: Math.round(convertAmount(resultMoney(e).net, nativeCurrency(e.venue, e.currency), 'USD', exchangeRates, isoDay(e.date)) * 100),
      game: e.event_name || null,
    }))
    .filter((e) => e.date), [trackingData, exchangeRates]);
  const netCode = displayCurrency === 'NATIVE' ? 'USD' : displayCurrency;
  const fmtMonthNet = (v) => (v > 0 ? '+' : '') + formatCurrencyAmount(Math.round(v), netCode);
  const months = useMemo(() => {
    const out = [];
    for (const it of listItems) {
      const row = it.dnp || it.entry;
      const key = (isoDay(row.date) || '').slice(0, 7) || 'undated';
      let g = out[out.length - 1];
      if (!g || g.key !== key) { g = { key, items: [], net: 0 }; out.push(g); }
      g.items.push(it);
      if (it.entry) g.net += convertAmount(resultMoney(it.entry).net, nativeCurrency(it.entry.venue, it.entry.currency), netCode, exchangeRates, isoDay(it.entry.date));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listItems, netCode, exchangeRates]);
  const monthsToDate = useMemo(() => runningToDate(months.map((g) => g.net)), [months]);
  const [listView, setListView] = useListView();
  const [openLine, setOpenLine] = useState(null);

  // What the home asked for (App's resultsIntent): a form, an entry, a sheet. The cash and
  // expense ones are handed to the view that owns that form, which reports back itself.
  const [intentForm, setIntentForm] = useState(null); // { tournamentId, label, event, initial, conflict }
  const [focusEntry, setFocusEntry] = useState(null);
  const intentFormRef = React.useRef(null);
  const intentSending = React.useRef(false);
  // The intent form LOGS (ifAbsent): a result already there is refused, not overwritten. Then the
  // form stays open with what was typed, says what is logged, and offers Replace it (a plain
  // upsert) or Cancel (keep the logged one). It used to close as if it had logged, and the cash
  // typed into it was gone without a word.
  const submitIntent = async (data, opts = {}) => {
    if (!intentForm || intentSending.current) return;
    const { tournamentId, label } = intentForm;
    intentSending.current = true;
    try {
      const r = await onAdd({ ...data, tournamentId, ifAbsent: !opts.replace });
      if (r && r.ok) { setIntentForm(null); return; }
      if (r && r.status === 409) {
        setIntentForm((f) => (f && f.tournamentId === tournamentId ? { ...f, conflict: true } : f));
        toast?.info(`${label || 'This event'} already has a result. What you typed is still in the form.`);
      }
      // Anything else: App has said what went wrong; the form stays open with what was typed.
    } finally { intentSending.current = false; }
  };
  // The logged result the conflict sentence describes (the list is refetched on the 409).
  const intentConflict = useMemo(() => {
    if (!intentForm || !intentForm.conflict) return null;
    const e = allTrackingData.find((x) => x.tournament_id === intentForm.tournamentId);
    const n = e ? (e.num_entries || 1) : 0;
    const what = !e ? '' : ` (${e.cashed
      ? `cashed ${formatCurrencyAmount(e.cash_amount || 0, nativeCurrency(e.venue, e.currency))}${e.finish_place ? `, ${e.finish_place}${ordinalSuffix(e.finish_place)}` : ''}`
      : 'no cash'}, ${n} bullet${n === 1 ? '' : 's'})`;
    return `A result is already logged for this event${what}, from another device or a live update's Finish. Replace it with these figures, or Cancel to keep it.`;
  }, [intentForm, allTrackingData]);
  const kind = intent ? intent.kind : null;
  // Cash sessions are every signed-in account's (owner, 2026-12-01: "make all cash features available to all
  // users"): Cash and All beside MTT. The rest of the strip (Overview, Insights, Manage) stays the admins' beta.
  const cashOn = !!token && !isGuest;
  const cashIntent = cashOn && kind && kind.startsWith('cash') ? intent : null;
  const expenseIntent = bankrollOn && (kind === 'expense' || kind === 'trip') ? intent : null;
  useEffect(() => {
    if (!intent) return;
    if (intent.kind.startsWith('cash')) {
      if (cashOn) setResultsKind('cash'); else onIntentDone && onIntentDone();
      return;
    }
    if (intent.kind === 'section') {
      if (bk.enabled) setResultsKind(intent.section);
      onIntentDone && onIntentDone();
      return;
    }
    if (intent.kind !== 'import') setResultsKind('tournaments');
    // Expenses & income (the Log menu's choice) and a trip's page (the home's period block in trip
    // mode) belong to ExpensesSection, which reports back itself.
    if (intent.kind === 'expense' || intent.kind === 'trip') { if (!bankrollOn) onIntentDone && onIntentDone(); return; }
    if (intent.kind === 'tournament') {
      setEditingId(null);
      setPendingFormId(null);
      if (intent.tournamentId) {
        const ev = intent.event || (mySchedule || []).find((t) => t.id === intent.tournamentId) || {};
        setShowAddForm(false);
        setIntentForm({
          tournamentId: intent.tournamentId,
          event: ev,
          label: [eventNo(ev.event_number), ev.event_name].filter(Boolean).join(' '),
          initial: { tournamentId: intent.tournamentId, ...(intent.prefill || {}), ...newEntryBankroll },
        });
      } else {
        setIntentForm(null);
        setShowAddForm(true);
      }
    } else if (intent.kind === 'entry') {
      setFocusEntry({ id: intent.entryId, at: intent.at || Date.now() });
    } else if (intent.kind === 'import') {
      if (bk.enabled) setResultsKind('data');
    } else if (intent.kind === 'awaiting') {
      setFocusEntry({ id: 'pending', at: intent.at || Date.now() });
    }
    onIntentDone && onIntentDone();
  }, [intent]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bring what was asked for into view: the form, or the entry (briefly ringed). The tab's own
  // scroller moves (the content area, or the desktop pane), never the window: scrollIntoView
  // would scroll the document too and slide the top bar off the screen.
  const bringIntoView = (el, centre) => {
    const sc = el && el.closest('.content-area, .dk-scroll');
    if (!sc) return;
    const box = sc.getBoundingClientRect(), r = el.getBoundingClientRect();
    sc.scrollTop += centre ? (r.top + r.height / 2) - (box.top + box.height / 2) : r.top - box.top;
    window.scrollTo(0, 0);
  };
  useEffect(() => {
    if (!intentForm && !showAddForm) return;
    requestAnimationFrame(() => bringIntoView(intentFormRef.current, false));
  }, [intentForm, showAddForm]);
  useEffect(() => {
    if (!focusEntry) return undefined;
    let t1 = 0;
    const t0 = setTimeout(() => {
      const el = document.querySelector(focusEntry.id === 'pending'
        ? '.tab-panel[data-tab="tracking"] .tracking-pending'
        : `.tab-panel[data-tab="tracking"] [data-entry="${focusEntry.id}"]`);
      if (!el) return;
      bringIntoView(el, true);
      el.classList.add('is-focus');
      t1 = setTimeout(() => el.classList.remove('is-focus'), 2000);
    }, 50);
    return () => { clearTimeout(t0); clearTimeout(t1); };
  }, [focusEntry]);

  // The floating + (BankrollFab, mounted by App) steps aside while a form it would open is open here
  // (the Log Result form, however it was opened, or a row in edit; not while the Cash half has the
  // tab, which keeps the form's state but not its screen) and for the tax report, which is the whole
  // tab. Cash sessions and expenses hold it from their own views.
  // Backers is staking's, the admins' only: anyone else asked for it (a stale intent or link) gets the MTT log.
  useEffect(() => { if (!isAdmin && resultsKind === 'backers') setResultsKind('tournaments'); }, [isAdmin, resultsKind]);
  const tournamentsHalf = !(cashOn && resultsKind !== 'tournaments');
  const dashSection = bk.enabled && resultsKind !== 'tournaments' && resultsKind !== 'cash' && resultsKind !== 'all';
  // The + carries the cash choices for every signed-in account (2026-12-01), so it shows here for them too; a guest
  // has none.
  useHideBankrollFab(!cashOn || (tournamentsHalf && (showAddForm || !!intentForm || !!pendingFormId || !!editingId)) || (showTaxReport && bankrollOn));

  // The second pane on desktop (Bankroll design 83-85): App's .dk-pane-side, claimed by the section that
  // wants it (hooks/useBankrollSide.js). MTT claims it here for its list | the selected result and the totals.
  const claimsRef = useRef(0);
  const sideCtx = useMemo(() => (sidePane && onSplitChange ? {
    node: sidePane,
    claim: () => {
      claimsRef.current += 1; onSplitChange(true);
      let done = false;
      return () => { if (done) return; done = true; claimsRef.current = Math.max(0, claimsRef.current - 1); if (!claimsRef.current) onSplitChange(false); };
    },
  } : null), [sidePane, onSplitChange]);
  const mttSplit = !!sideCtx && !showTaxReport && !dashSection && !(cashOn && (resultsKind === 'all' || resultsKind === 'cash'));
  useLayoutEffect(() => (mttSplit ? sideCtx.claim() : undefined), [mttSplit, sideCtx]);
  const [selId, setSelId] = useState(null);
  const sel = mttSplit && selId != null ? trackingData.find((e) => e.id === selId) || null : null;

  // A guest cannot keep a result (App improvements 472: the form took one and threw it away without a word).
  if (isGuest) {
    return (
      <div className="tr-guest">
        <FirstRun block icon="tracking" title="Results are kept for accounts"
          body="An account keeps every result you log, on every device, with your profit and ROI worked out."
          actionLabel="Create account" onAction={onGuestRegister || undefined} />
      </div>
    );
  }

  if (showTaxReport && bankrollOn) {
    return (
      <Suspense fallback={null}>
        <TaxReportView token={token} onClose={() => setShowTaxReport(false)} />
      </Suspense>
    );
  }

  const totals = (
    <>
      {trackingData.length > 0 && (
        <div className="tracking-card" style={{marginBottom:'calc(var(--subrow) * 2)'}}>
          <div className="tracking-summary-head">
            <span className="tr-seat tr-seat-3" style={{fontSize:'calc(var(--gu) * 1.031)',color:'var(--text-muted)',textTransform:'uppercase',letterSpacing:'0.05em'}}>Profit</span>
            {exchangeRates && (
              <select aria-label="Show amounts in" title="Show amounts in" value={displayCurrency} onChange={e => onCurrencyChange(e.target.value)}
                style={{fontSize:'calc(var(--gu) * 1.031)',padding:'0 var(--space-sm)',border:'var(--bw-hair) solid var(--border)',borderRadius:'calc(var(--subrow) * 0.75)',
                  background:'var(--surface)',color:'var(--text)',cursor:'pointer',fontWeight: 'var(--fw-bold)'}}>
                <option value="NATIVE">As played</option>
                {(exchangeRates ? Object.keys(CURRENCY_CONFIG) : ['USD','EUR']).map(c => (
                  <option key={c} value={c}>{(CURRENCY_CONFIG[c]||{}).symbol} {c}</option>
                ))}
              </select>
            )}
          </div>
          {/* The profit first and largest, in the Schedule's money face (owner, 2026-10-16), then what
              it is made of: the events and cashes, and the ROI, on one line. */}
          <div className={'tr-seat tr-sum-net ' + (stats.profit > 0 ? 'is-pos' : stats.profit < 0 ? 'is-neg' : '')}>
            <MoneyParts text={(stats.profit >= 0 ? '+' : '') + fmtStat(stats.profit)} />
          </div>
          <p className="tr-seat tr-seat-2 tr-sum-sub">
            {stats.totalEntries} event{stats.totalEntries !== 1 ? 's' : ''} · {stats.eventsCashed} cash{stats.eventsCashed !== 1 ? 'es' : ''} · ROI {stats.roi >= 0 ? '+' : ''}{stats.roi.toFixed(1)}%
          </p>
          <div className="tracking-stats tr-sum-stats">
            <div className="cal-detail-item">
              <span className="cal-detail-label">Total Buyins</span>
              <span className="cal-detail-value">{fmtStat(stats.totalBuyins)}</span>
            </div>
            <div className="cal-detail-item">
              <span className="cal-detail-label">Total Cashes</span>
              <span className="cal-detail-value">{fmtStat(stats.totalCashes)}</span>
            </div>
            {stats.poyEventCount > 0 && (
              <div className="cal-detail-item">
                <span className="cal-detail-label">POY Pts{stats.hasMoreThan15 ? ' (Top 15)' : ''}</span>
                <span className="cal-detail-value tracking-poy">{stats.totalPOY.toFixed(1)}</span>
              </div>
            )}
          </div>
          <p className="tr-seat tr-seat-2" style={{fontSize:'calc(var(--gu) * 1.104)',color:'var(--text-muted)',margin:0}}>
            {[
              stats.poyEventCount > 0 ? `${stats.poyEventCount} POY event${stats.poyEventCount !== 1 ? 's' : ''}` : '',
              displayCurrency !== 'NATIVE' && exchangeRates ? (ratesStale ? 'fallback rates' : 'live rates') : '',
            ].filter(Boolean).join(' · ')}
          </p>
        </div>
      )}

      {/* The card above already says the profit: the chart under it does not say it again. */}
      <BankrollGraph events={chartEvents} label="Over time" hideTotal={trackingData.length > 0} />

      {/* Analytics: every registered account's since 2026-12-04 (the bankroll's flag). */}
      {bankrollOn && trackingData.length > 0 && <AnalyticsLauncher bankroll={bk.selected} />}
    </>
  );

  return (
    <BankrollSideContext.Provider value={sideCtx}>
    <div>
      {mttSplit && createPortal(
        <div className="bk-side">
          {sel && (
            <section className="bk-side-sec" aria-labelledby="bk-side-sel">
              <h3 className="an-cell an-sec" id="bk-side-sel">Selected result</h3>
              <TrackingEntryRow key={sel.id} entry={sel} defaultOpen
                onEdit={() => setEditingId(sel.id)}
                onDelete={() => { onDelete(sel.id); setSelId(null); }}
                isEditing={editingId === sel.id}
                onUpdate={async (data) => { const r = await onUpdate(sel.id, data); if (!r || r.ok !== false) setEditingId(null); return r; }}
                onCancelEdit={() => setEditingId(null)}
                displayCurrency={displayCurrency} exchangeRates={exchangeRates} bankrolls={formBankrolls}
                notifyToken={isAdmin ? token : null} historyToken={token} />
            </section>
          )}
          {trackingData.length > 0 && (
            <section className="bk-side-sec" aria-labelledby="bk-side-all">
              <h3 className="an-cell an-sec" id="bk-side-all">All tournaments</h3>
              {totals}
            </section>
          )}
        </div>,
        sideCtx.node,
      )}
      {bk.enabled && (
        <BankrollSwitcher bk={bk} balances={bankrollBalances} onManage={() => setShowBankrolls(true)}
          add={onLog ? <BankrollFab variant="bar" scope="page" isAdmin={bankrollOn} onPick={onLog} /> : null} />
      )}
      {showBankrolls && (
        <BankrollManager bk={bk} balances={bankrollBalances} onClose={() => setShowBankrolls(false)} />
      )}
      {/* The sections: every registered account's four groups (Backers, staking's, only for an admin); a guest no strip. */}
      {bankrollOn ? <ResultsKindTabs backers={isAdmin} /> : cashOn && <ResultsKindTabs logsOnly />}
      {dashSection ? (
        <>
          <Suspense fallback={null}><BankrollDashboard inline tab={resultsKind} bk={bk} onLog={onLog} /></Suspense>
          {/* Money in and out (UX pick 77): Expenses & income on the Overview with the other tables. On
              the MTT log it sat between the summary and the results, 20r, so no result showed on arrival. */}
          {bankrollOn && resultsKind === 'balance' && (
            <Suspense fallback={null}>
              <SidePortal>
                <div className="tr-money-inout">
                  <ExpensesSection token={token} bankroll={bk.selected} bankrolls={bk.bankrolls} rates={exchangeRates}
                    events={allTrackingData} onChanged={bk.refresh} intent={expenseIntent} onIntentDone={onIntentDone} />
                </div>
              </SidePortal>
            </Suspense>
          )}
        </>
      ) : cashOn && resultsKind === 'all' ? (
        <Suspense fallback={null}>
          <ResultsAll token={token} bk={bk} entries={trackingData} isoDay={isoDay} exchangeRates={exchangeRates} onLog={onLog}
            resultNet={(e) => Math.round(convertAmount(resultMoney(e).net, nativeCurrency(e.venue, e.currency), 'USD', exchangeRates, isoDay(e.date)) * 100)}
            resultCost={(e) => Math.round(convertAmount(resultMoney(e).cost, nativeCurrency(e.venue, e.currency), 'USD', exchangeRates, isoDay(e.date)) * 100)}
            renderEntry={(entry, opts = {}) => (
              <TrackingEntryRow
                defaultOpen={!!opts.defaultOpen}
                onCollapse={opts.onCollapse || null}
                entry={entry}
                onEdit={() => setEditingId(entry.id)}
                onDelete={() => onDelete(entry.id)}
                isEditing={editingId === entry.id}
                onUpdate={async (data) => { const r = await onUpdate(entry.id, data); if (!r || r.ok !== false) setEditingId(null); return r; }}
                onCancelEdit={() => setEditingId(null)}
                displayCurrency={displayCurrency}
                exchangeRates={exchangeRates}
                bankrolls={formBankrolls}
                notifyToken={isAdmin ? token : null} historyToken={token}
              />
            )} />
        </Suspense>
      ) : cashOn && resultsKind === 'cash' ? (
        <Suspense fallback={null}><CashSessionsView token={token} bk={bk} intent={cashIntent} onIntentDone={onIntentDone} /></Suspense>
      ) : (<>
      {/* One row, as the Schedule's location | filter | calendar (owner, 2026-10-16): Log Result spans
          three primary columns (26g), then a 4g Share square and the 3g Tax report square, 1g apart. */}
      <div className="tr-head-row">
        <button type="button" className={'filter-chip tr-log-btn' + (showAddForm ? ' is-cancel' : '')}
          onClick={() => { setShowAddForm(f => !f); setEditingId(null); }}>
          {showAddForm ? null : <Icon.plus />}
          <span className="tr-log-label">{showAddForm ? 'Cancel' : 'Log Result'}</span>
        </button>
        {trackingData.length > 0 && (
          <button type="button" className="filter-chip filter-chip-square tr-head-square" onClick={() => setShowShareMenu(true)} title="Share & Social" aria-label="Share">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
          </button>
        )}
        {bankrollOn && (
          <button type="button" className="filter-chip filter-chip-square" onClick={() => setShowTaxReport(true)} title="Tax report (beta)" aria-label="Tax report">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>
          </button>
        )}
      </div>

      {/* The totals: in the list's pane, or beside it on desktop (Bankroll design 84). */}
      {!mttSplit && totals}

      {/* Expenses & income BETA: on the Overview now (UX pick 77); here only while the + menu's
          "Expense or income" has its form open. */}
      {bankrollOn && bk.enabled && expenseIntent && (
        <Suspense fallback={null}>
          <ExpensesSection token={token} bankroll={bk.selected} bankrolls={bk.bankrolls} rates={exchangeRates}
            events={allTrackingData} onChanged={bk.refresh} intent={expenseIntent} onIntentDone={onIntentDone} />
        </Suspense>
      )}

      {dnpForm && !dnpForm.fromList && !showAddForm && !intentForm && (
        <DidNotPlayForm key={'dnp-' + dnpForm.event.id} event={dnpForm.event} initialNote={dnpForm.note}
          onSave={saveDnp} onCancel={() => setDnpForm(null)} />
      )}

      {(!dnpForm || dnpForm.fromList) && pendingEvent && !showAddForm && !intentForm && pendingFormId !== pendingEvent.id && (
        /* The Schedule's card too (owner, 2026-10-16), dashed while it waits: the room strip, the day,
           the name over its flight, "Awaiting result" in the money column, the two actions under it. */
        <div className="cal-event-row tr-card tracking-pending">
          <CardStrip venue={pendingEvent.venue} property={pendingEvent.property} open={false} onToggle={() => setPendingFormId(pendingEvent.id)} />
          <div className="cal-event-row-content">
            <div className="cal-event-bar tr-pending-bar">
              <div className="cal-bar-row1">
                <span className="cal-event-time">{fmtDay(isoDay(pendingEvent.date))}</span>
                <SwissLines name={pendingEvent.event_name} time={fmtDay(isoDay(pendingEvent.date))} />
                <span className="cal-event-money"><span className="cal-event-gtd">Awaiting result</span></span>
              </div>
              <div className="cal-bar-row2">
                <CardName name={pendingEvent.event_name} />
              </div>
            </div>
            <div className="tracking-actions tr-pending-actions">
              {onSetPlayed && (
                <button className="btn btn-ghost btn-sm" style={{width:'var(--col)', padding:0}}
                  onClick={() => setDnpForm({ event: pendingEvent, note: '' })} aria-label={`Didn't play ${pendingEvent.event_name}: stop asking for its result`}>
                  Didn&rsquo;t play
                </button>
              )}
              <button className="btn btn-primary btn-sm" style={{width:'var(--col)', padding:0}}
                onClick={() => setPendingFormId(pendingEvent.id)}>
                Log Result
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingFormId && pendingEvent && (
        <TrackingEntryForm
          previewToken={isAdmin ? token : null}
          tournaments={tournaments}
          mySchedule={mySchedule}
          existingEntryIds={existingEntryIds}
          initialValues={{ tournamentId: pendingFormId, ...newEntryBankroll }}
          bankrolls={formBankrolls}
          tournamentLabel={(pendingEvent.event_number ? `#${String(pendingEvent.event_number).replace(/^[A-Za-z]+-/, '')} ` : '') + pendingEvent.event_name}
          entryForPOY={pendingEvent}
          onSubmit={async (data) => { const r = await onAdd({ ...data, tournamentId: pendingFormId }); if (!r || r.ok !== false) setPendingFormId(null); return r; }}
          onCancel={() => setPendingFormId(null)}
          isEdit
        />
      )}

      <div ref={intentFormRef}>
      {/* The home's To log "Cashed": this event's form, prefilled from its bust (bullets, a deal's
          place and payout, the field). It logs and never edits on its own: a result already there
          (another device, the live-update Finish) is refused (ifAbsent), and the form then asks
          before replacing it (submitIntent). */}
      {intentForm && (
        <TrackingEntryForm
          key={'intent-' + intentForm.tournamentId}
          tournaments={tournaments}
          mySchedule={mySchedule}
          existingEntryIds={existingEntryIds}
          initialValues={intentForm.initial}
          bankrolls={formBankrolls}
          tournamentLabel={intentForm.label}
          entryForPOY={intentForm.event}
          onSubmit={submitIntent}
          onCancel={() => setIntentForm(null)}
          isEdit
          isNew
          conflict={intentConflict}
        />
      )}

      {showAddForm && (
        <>
          {/* Result, or a Didn't play day with no venue (owner, 2026-11-01): the Schedule's kind toggles. */}
          {onAddDnp && (
            <div className="kind-toggles tr-add-kind">
              <button type="button" className={'kind-toggle' + (addKind === 'result' ? ' active' : '')} aria-pressed={addKind === 'result'} onClick={() => setAddKind('result')}>
                <span className="kind-toggle-label">Result</span>
              </button>
              <button type="button" className={'kind-toggle' + (addKind === 'dnp' ? ' active' : '')} aria-pressed={addKind === 'dnp'} onClick={() => setAddKind('dnp')}>
                <span className="kind-toggle-label">Didn&rsquo;t play</span>
              </button>
            </div>
          )}
          {addKind === 'dnp' && onAddDnp ? (
            <DidNotPlayDayForm onSave={saveDnpDay} onCancel={() => { setShowAddForm(false); setAddKind('result'); }} />
          ) : (
<TrackingEntryForm
          previewToken={isAdmin ? token : null}
          tournaments={tournaments}
          mySchedule={mySchedule}
          existingEntryIds={existingEntryIds}
          initialValues={newEntryBankroll}
          bankrolls={formBankrolls}
          onSubmit={async (data) => { const r = await onAdd(data); if (!r || r.ok !== false) setShowAddForm(false); return r; }}
          onCancel={() => setShowAddForm(false)}
        />
          )}
        </>
      )}
      </div>

      {trackingState === 'failed' && (
        <LoadFailed inline={trackingData.length > 0} title="Your results did not load" onRetry={onRetryTracking} />
      )}
      {trackingData.length === 0 && trackingState !== 'ready' ? (trackingState === 'loading' ? (
        <SkeletonBlocks label="Loading your results" blocks={[
          { h: 21, card: true, bars: [[4, 1], [12, 2], [20, 1], [8, 1], [8, 1]] }, { h: 27, card: true, bars: [[8, 1]] },
          { h: 10, card: true, bars: [[6, 1], [14, 1], [6, 2, 'end']] }, { h: 10, card: true, bars: [[6, 1], [14, 1], [6, 2, 'end']] },
        ]} />
      ) : null) : trackingData.length === 0 && notPlayedEvents.length === 0 && !showAddForm && !pendingFormId ? (
        <FirstRun
          icon="tracking"
          title="Log your first result"
          body={bankrollOn
            ? 'Use Log Result above after each event. Moving from another app? Bring your history in: export it there and import the file here.'
            : 'Use Log Result above after each event. Cashes and bust-outs both count: your ROI needs a few before it tells you anything.'}
          /* Switching as the pitch (bankroll catalogue 40): the import, with each app's guide, one tap from the empty list. */
          actionLabel={bankrollOn ? 'Import from another app' : undefined}
          onAction={bankrollOn ? () => { openImportNext(); setResultsKind('data'); } : undefined}
        />
      ) : (
        <>
        {bankrollOn && trackingData.length > 0 && <ListBar count={trackingData.length} view={listView} onView={(v) => { setListView(v); setOpenLine(null); }} />}
        <div className={'tr-months' + (bankrollOn && listView === 'lines' ? ' tr-lines' : '')}>
          {bankrollOn && listView === 'lines' && <LinesHead />}
          {months.map((g, gi) => (
            <div key={g.key} className="tr-month">
              <MonthBreak monthKey={g.key} count={g.items.length} net={g.net} fmtNet={fmtMonthNet} toDate={monthsToDate[gi]} />
              {g.items.map(({ entry, dnp }) => (bankrollOn && listView === 'lines' && entry && (mttSplit || openLine !== entry.id)) ? (() => {
                const m = resultMoney(entry);
                const conv = (v) => convertAmount(v, nativeCurrency(entry.venue, entry.currency), netCode, exchangeRates, isoDay(entry.date));
                return (
                  <ResultLine key={'l' + entry.id} date={fmtDay(isoDay(entry.date))} venue={entry.venue} property={entry.property}
                    game={entry.event_name} tone={m.net} played={formatCurrencyAmount(Math.round(conv(m.cost)), netCode)}
                    amount={fmtMonthNet(conv(m.net))} label={`${entry.event_name}, ${fmtDay(isoDay(entry.date))}: ${fmtMonthNet(conv(m.net))}`}
                    onOpen={() => (mttSplit ? setSelId(entry.id) : setOpenLine(entry.id))} selected={mttSplit && selId === entry.id} />
                );
              })() : dnp ? (
                <div key={'dnp-' + dnp.id}>
                  {dnpForm && dnpForm.fromList && dnpForm.event.id === dnp.id ? (
                    <DidNotPlayForm event={dnp} initialNote={dnpForm.note} onSave={saveDnp} onCancel={() => setDnpForm(null)} />
                  ) : bankrollOn && listView === 'lines' && openLine !== 'dnp-' + dnp.id ? (
                    // In Lines a Didn't play day is a line too (owner, 2026-11-16), its label where the amount
                    // goes; a tap opens its card in place, on the desktop as well (the side pane holds results).
                    <ResultLine date={fmtDay(isoDay(dnp.date))} venue={isDnpMarker(dnp) ? undefined : dnp.venue} property={dnp.property}
                      game={dnp.event_name} played="" quiet amount={isDnpMarker(dnp) ? 'No venue' : 'Didn’t play'}
                      label={`${dnp.event_name}, ${fmtDay(isoDay(dnp.date))}: didn’t play`}
                      onOpen={() => setOpenLine('dnp-' + dnp.id)} />
                  ) : (
                    <DidNotPlayRow event={dnp} busy={dnpBusy} defaultOpen={openLine === 'dnp-' + dnp.id}
                      onCollapse={openLine === 'dnp-' + dnp.id ? () => setOpenLine(null) : null}
                      onEdit={() => setDnpForm({ event: dnp, note: dnp.not_played_note || '', fromList: true })}
                      onPlayed={() => markPlayed(dnp)} onDelete={() => deleteDnpDay(dnp)} />
                  )}
                </div>
              ) : (
                <div key={entry.id} data-entry-id={entry.id}>
                  <TrackingEntryRow
                    entry={entry}
                    onEdit={() => setEditingId(entry.id)}
                    onDelete={() => onDelete(entry.id)}
                    isEditing={!mttSplit && editingId === entry.id}
                    onUpdate={async (data) => { const r = await onUpdate(entry.id, data); if (!r || r.ok !== false) setEditingId(null); return r; }}
                    onCancelEdit={() => setEditingId(null)}
                    displayCurrency={displayCurrency}
                    exchangeRates={exchangeRates}
                    bankrolls={formBankrolls}
                    notifyToken={isAdmin ? token : null} historyToken={token}
                    defaultOpen={openLine === entry.id}
                    onCollapse={openLine === entry.id ? () => setOpenLine(null) : null}
                    select={mttSplit ? { on: selId === entry.id, pick: () => setSelId(entry.id) } : null}
                  />
                </div>
              ))}
            </div>
          ))}
        </div>
        </>
      )}

      {/* Delete results: the bankroll on show only, typed confirmation (moved off the home). */}
      {onResetResults && trackingData.length > 0 && (() => {
        const scope = resetScope(bk.selected, { bankrolls: bk.bankrolls, enabled: bk.enabled });
        return (
          <ResetResults
            key={String(scope.key)}
            count={trackingData.length}
            imported={trackingData.reduce((n, e) => n + (Number(e.imported) ? 1 : 0), 0)}
            scope={scope}
            onReset={onResetResults}
          />
        );
      })()}

      {showShareMenu && (
        <ShareMenu
          trackingData={allTrackingData}
          tournaments={tournaments}
          mySchedule={mySchedule}
          myActiveUpdates={myActiveUpdates || []}
          onClose={() => setShowShareMenu(false)}
          onOpenWrapUp={() => setShowWrapUp(true)}
          rates={exchangeRates}
        />
      )}

      {showWrapUp && (
        <WrapUpViewer
          trackingData={allTrackingData}
          tournaments={tournaments}
          rates={exchangeRates}
          onClose={() => setShowWrapUp(false)}
        />
      )}
      </>)}
    </div>
    </BankrollSideContext.Provider>
  );
}
