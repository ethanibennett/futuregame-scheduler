// Expenses, non-game income and trips (beta, app admins only). The Results tab mounts the default
// export below the summary when isAdmin; it is a lazy chunk, so nobody else downloads it.
//   ExpensesSection  "Expenses & income": this year's totals for the selected bankroll, the latest
//                    rows, and the way into the sheets below.
//   TxSheet          quick add / edit — amount first (decimal keypad), category chips, done. Built
//                    for one thumb at the table or in a hotel lobby.
//   AllSheet         every row, totals by category, CSV export.
//   TripsSheet       trips: create, and a trip's whole P&L — results and cash sessions dated inside it plus the
//                    expenses and income tagged to it.
// Sheets are portalled to document.body and reuse the bankroll sheet's grid classes (bk-*).
// Data: /api/bankrolls/transactions and /api/bankrolls/trips (lib/bankroll-transactions.js).
// Arithmetic: utils/transactions.js. No receipts: this app keeps uploads only as base64 in the DB
// (avatars, staking proofs), which is not acceptable for receipts, so photos are left out.
import MileageCard from './MileageCard.jsx';
import TicketsCard from './TicketsCard.jsx';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useHideBankrollFab } from '../hooks/useBankrollFab.js';
import './play-extras.css';
import { FirstRun, LoadFailed } from './EmptyState.jsx';
import { Bone } from './SkeletonBankroll.jsx';
import { useToast } from '../contexts/ToastContext.jsx';
import { API_URL } from '../utils/api.js';
import { CURRENCY_CONFIG, convertAmount, nativeCurrency, getToday, normaliseDate, MINUS, formatCurrencyAmount } from '../utils/utils.js';
import { BANKROLL_ALL, BANKROLL_MAIN, bankrollQuery, entryBankrollKey } from '../utils/bankrolls.js';
import {
  EXPENSE_CATEGORIES, INCOME_CATEGORIES, categoryLabel, totalsByCategory, inYear, tripPnl, isOutsideRoll, OUTSIDE_ROLL_LABEL,
  transactionsToCsv, parseAmount, shortDay, tripRange, signedAmount, PLAY_EXTRAS,
} from '../utils/transactions.js';

const CURRENCIES = Object.keys(CURRENCY_CONFIG);
const RECENT = 5;

// Whole units unless there are cents.
function money(v, cur = 'USD') {
  const n = Number(v) || 0;
  const cfg = CURRENCY_CONFIG[cur] || CURRENCY_CONFIG.USD;
  const a = Math.abs(n);
  const cents = Math.round(a * 100) % 100 !== 0;
  const num = a.toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
  const sign = n < 0 ? MINUS : '';
  return cfg.pos === 'suf' ? `${sign}${num} ${cfg.symbol}` : `${sign}${cfg.symbol}${num}`;
}
const signed = (v, cur) => (v > 0 ? '+' : '') + money(v, cur);
// A row's amount with its cents always shown and set apart (Bankroll design 30): the whole units on one
// edge down the column, ".00" quiet.
function CentsAmount({ v, cur }) {
  const n = Number(v) || 0;
  const cfg = CURRENCY_CONFIG[cur] || CURRENCY_CONFIG.USD;
  const a = Math.abs(n);
  const [whole, cents] = a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).split('.');
  const sign = n < 0 ? MINUS : n > 0 ? '+' : '';
  const body = <>{whole}<span className="tx-cents">.{cents}</span></>;
  return cfg.pos === 'suf' ? <>{sign}{body} {cfg.symbol}</> : <>{sign}{cfg.symbol}{body}</>;
}
// A tile's figure (Bankroll design 50): whole units, a step down in size before any ellipsis.
const tileMoney = (v, cur) => money(Math.round(Number(v) || 0), cur);
const tileFit = (text) => (text.length > 12 ? ' is-long' : '');
const tone = (v) => (v < 0 ? ' is-neg' : v > 0 ? ' is-pos' : '');

function useApi(token) {
  return useCallback(async (method, path, body) => {
    const res = await fetch(`${API_URL}/bankrolls${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'Request failed'); e.status = res.status; e.duplicate = data.duplicate || null; throw e; }
    return data;
  }, [token]);
}

// A label ending in "1" ("Trips · 1"): Univers Condensed's 1 stands 0.126em in from its right edge
// where the other figures and letters stand ~0.02em, so its ink sat ~1px left of the centre the
// button gives its advance. Class bk-ends-1 balances that bearing (styles.css), as a tracked
// label's text-indent balances its trailing letter-space.
const endsInOne = (children) => /1$/.test(React.Children.toArray(children).filter(c => typeof c === 'string' || typeof c === 'number').join(''));
function Btn({ kind = 'ghost', w = 8, children, ...rest }) {
  return <button type="button" className={`bk-btn bk-btn--${kind} bk-w${w}${endsInOne(children) ? ' bk-ends-1' : ''}`} {...rest}><span>{children}</span></button>;
}
function Field({ label, wide, children }) {
  return (
    <label className={'bk-field' + (wide ? ' is-wide' : '')}>
      <span className="bk-field-label">{label}</span>
      {children}
    </label>
  );
}

// A sheet: scrim + 37g panel, Escape closes.
function Sheet({ title, label, onClose, closeText = 'Done', children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="bk-scrim" onClick={onClose}>
      <div className="bk-sheet tx-sheet" role="dialog" aria-modal="true" aria-label={label || title} onClick={(e) => e.stopPropagation()}>
        <div className="bk-sheet-head">
          <h2 className="bk-sheet-title">{title}</h2>
          <Btn w={6} onClick={onClose}>{closeText}</Btn>
        </div>
        {children}
      </div>
    </div>,
    document.body
  );
}

// One transaction as a row: date | category · note | amount. A button when it can be edited.
function TxRow({ t, onOpen }) {
  // What the money was for leads; the category follows it, quiet (Bankroll design 30).
  const lead = t.note || t.series || t.tournament_name || t.trip_name;
  const cat = [categoryLabel(t.kind, t.category), isOutsideRoll(t) && OUTSIDE_ROLL_LABEL].filter(Boolean).join(' · ');
  const inner = (
    <>
      <span className="tx-row-date">{shortDay(t.occurred_on)}</span>
      <span className="tx-row-what">{lead ? <>{lead}<span className="tx-row-cat"> {cat}</span></> : cat}</span>
      <span className={'tx-row-amt' + tone(signedAmount(t))}><CentsAmount v={signedAmount(t)} cur={t.currency} /></span>
    </>
  );
  return onOpen
    ? <button type="button" className="tx-row" onClick={() => onOpen(t)}>{inner}</button>
    : <div className="tx-row">{inner}</div>;
}

function PlRow({ label, value, cur, total, plain }) {
  return (
    <div className={'tx-pl-row' + (total ? ' is-total' : '')}>
      <span className="tx-pl-label">{label}</span>
      <span className={'tx-pl-val' + (plain ? '' : tone(value))}>{plain ? value : signed(value, cur)}</span>
    </div>
  );
}

// ── Quick add / edit ────────────────────────────────────────────────────────
function TxSheet({ api, toast, tx, preset, bankrolls, trips, events, onSaved, onClose }) {
  const editing = !!tx;
  const start = tx || preset || {};
  const [kind, setKind] = useState(start.kind || 'expense');
  const [amount, setAmount] = useState(tx ? String(tx.amount) : '');
  const [category, setCategory] = useState(start.category || (start.kind === 'income' ? 'rakeback' : 'food'));
  const activeRolls = bankrolls.filter((b) => !b.archived || (tx && b.id === tx.bankroll_id));
  const [bankroll, setBankroll] = useState(start.bankroll_id != null ? start.bankroll_id : (start.bankroll || BANKROLL_MAIN));
  const curOf = (key) => (bankrolls.find((b) => b.id === key) || { currency: 'USD' }).currency;
  const [currency, setCurrency] = useState(tx ? tx.currency : curOf(start.bankroll_id != null ? start.bankroll_id : (start.bankroll || BANKROLL_MAIN)));
  const [currencyTouched, setCurrencyTouched] = useState(editing);
  const [date, setDate] = useState(start.occurred_on || getToday());
  const [tripId, setTripId] = useState(start.trip_id || start.tripId || '');
  const [tournamentId, setTournamentId] = useState(start.tournament_id || '');
  const [series, setSeries] = useState(start.series || '');
  const [note, setNote] = useState(start.note || '');
  const [busy, setBusy] = useState(false);
  const parsed = parseAmount(amount);
  // Rakeback, comps and promos (bankroll catalogue 29): the room they came from, and a rate per hour played there that
  // fills the amount in from the hours of cash logged at that room in the entry's month (Reports' facts).
  const [room, setRoom] = useState(start.room || '');
  const [rate, setRate] = useState('');
  const extra = kind === 'income' && PLAY_EXTRAS.has(category);
  const month = String(date || '').slice(0, 7);
  const [monthCash, setMonthCash] = useState(null);
  useEffect(() => {
    if (!extra || !/^\d{4}-\d{2}$/.test(month)) return undefined;
    let live = true;
    const [y, m] = month.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    setMonthCash(null);
    api('GET', `/reports?bankroll=all&currency=USD&from=${month}-01&to=${month}-${String(last).padStart(2, '0')}`)
      .then((j) => { if (live) setMonthCash((j.facts || []).filter((f) => f.type === 'cash')); })
      .catch(() => { if (live) setMonthCash([]); });
    return () => { live = false; };
  }, [extra, month, api]);
  const monthRooms = useMemo(() => [...new Set((monthCash || []).map((f) => String(f.room || '').trim()).filter(Boolean))], [monthCash]);
  const roomKey = room.trim().toLowerCase();
  const roomHours = monthCash && roomKey ? monthCash.filter((f) => String(f.room || '').trim().toLowerCase() === roomKey).reduce((h, f) => h + (Number(f.hours) || 0), 0) : null;
  const rateN = parseAmount(rate);
  const fill = rateN && roomHours > 0 ? Math.round(rateN * roomHours * 100) / 100 : null;
  const monthName = /^\d{4}-\d{2}$/.test(month) ? new Date(month + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' }) : '';
  const cats = kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;

  const pickKind = (k) => {
    setKind(k);
    if (!(k === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES).some((c) => c.key === category)) setCategory(k === 'income' ? 'rakeback' : 'food');
  };
  const pickBankroll = (raw) => {
    const key = raw === BANKROLL_MAIN ? BANKROLL_MAIN : Number(raw);
    setBankroll(key);
    if (!currencyTouched) setCurrency(curOf(key));
  };
  // The most recent results first, for tagging an expense to an event.
  const eventOptions = useMemo(() => [...(events || [])]
    .map((e) => ({ id: e.tournament_id, date: normaliseDate(e.date), name: e.event_name }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, 60), [events]);

  // A duplicate guard (docs/catalogues/bankroll-standard 26): the server asks when one just like it is logged already.
  const [twin, setTwin] = useState(null);
  const save = async (again = false) => {
    if (!parsed || busy) return;
    setBusy(true);
    const body = {
      kind, category, amount: parsed, currency, date, bankroll,
      tripId: tripId === '' ? null : Number(tripId),
      tournamentId: tournamentId === '' ? null : Number(tournamentId),
      series, note, room: extra ? room.trim() || null : null, ...(again === true ? { allowDuplicate: true } : {}),
    };
    try {
      if (editing) await api('PUT', `/transactions/${tx.id}`, body);
      else await api('POST', '/transactions', body);
      toast.success(editing ? 'Saved' : (kind === 'income' ? 'Income added' : 'Expense added'));
      onSaved();
    } catch (e) {
      if (e.duplicate) { setTwin(e.duplicate); setBusy(false); return; }
      toast.error(e.message); setBusy(false);
    }
  };
  const remove = async () => {
    if (busy) return;
    setBusy(true);
    try { await api('DELETE', `/transactions/${tx.id}`); toast.success('Deleted'); onSaved(); } catch (e) { toast.error(e.message); setBusy(false); }
  };

  return (
    <Sheet title={editing ? 'Edit' : (kind === 'income' ? 'Add income' : 'Add expense')} onClose={onClose} closeText="Cancel">
      <div className="tx-seg2" role="radiogroup" aria-label="Type">
        {[['expense', 'Expense'], ['income', 'Income']].map(([k, l]) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} className={'bk-seg-btn' + (kind === k ? ' is-on' : '')} onClick={() => pickKind(k)}>
            <span>{l}</span>
          </button>
        ))}
      </div>
      <div className="tx-amount">
        <label className="tx-amount-field">
          <span className="bk-field-label">Amount</span>
          {/* The sign and the currency it will be saved with sit in the field, in the kind's colour
              (Bankroll design 35); a code longer than one mark moves the figure 1g further in. */}
          <span className={'tx-amount-wrap' + ((CURRENCY_CONFIG[currency] || CURRENCY_CONFIG.USD).symbol.length > 1 ? ' is-code' : '')}>
            <span className={'tx-amount-mark ' + (kind === 'income' ? 'is-pos' : 'is-neg')} aria-hidden="true">
              {(kind === 'income' ? '+' : MINUS) + (CURRENCY_CONFIG[currency] || CURRENCY_CONFIG.USD).symbol}
            </span>
            <input className="tx-amount-input" type="text" inputMode="decimal" autoComplete="off" placeholder="0"
              value={amount} autoFocus={!editing} onChange={(e) => setAmount(e.target.value)}
              aria-label={`Amount, ${kind === 'income' ? 'money in' : 'money out'}, ${currency}`}
              onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
          </span>
        </label>
        <label className="tx-amount-field">
          <span className="bk-field-label">Currency</span>
          <select className="tx-amount-cur" value={currency} onChange={(e) => { setCurrency(e.target.value); setCurrencyTouched(true); }}>
            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
      </div>
      <span className="tx-label">Category</span>
      <div className="tx-chips" role="radiogroup" aria-label="Category">
        {cats.map((c) => (
          <button key={c.key} type="button" role="radio" aria-checked={category === c.key}
            className={'tx-chip' + (category === c.key ? ' is-on' : '')} onClick={() => setCategory(c.key)}>
            <span>{c.label}</span>
          </button>
        ))}
      </div>
      {extra && (
        <>
          <div className="bk-fields tx-fields">
            <Field label="Room"><input value={room} maxLength={80} list="tx-rooms" placeholder="Where it came from" onChange={(e) => setRoom(e.target.value)} /></Field>
            <Field label="Per hour played"><input value={rate} inputMode="decimal" placeholder="Optional" onChange={(e) => setRate(e.target.value)} /></Field>
          </div>
          <datalist id="tx-rooms">{monthRooms.map((r) => <option key={r} value={r} />)}</datalist>
          <p className="tx-line tx-rate-line">
            {!roomKey ? 'Name the room to fill it in from a rate'
              : roomHours == null ? 'Reading your hours there'
                : roomHours > 0 ? `${Math.round(roomHours * 10) / 10} h of cash at ${room.trim()} in ${monthName}`
                  : `No cash logged at ${room.trim()} in ${monthName}`}
          </p>
          {fill != null && (
            <div className="bk-actions tx-rate-actions">
              <button type="button" className="bk-btn tx-rate-fill" onClick={() => setAmount(String(fill))}><span>{`Fill in ${money(fill, currency)}`}</span></button>
            </div>
          )}
        </>
      )}
      <div className="bk-fields tx-fields">
        <Field label="Note" wide><input value={note} maxLength={200} placeholder="Optional" onChange={(e) => setNote(e.target.value)} /></Field>
        <Field label="Date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Bankroll">
          <select value={String(bankroll)} onChange={(e) => pickBankroll(e.target.value)}>
            {activeRolls.map((b) => <option key={b.id} value={String(b.id)}>{b.name}</option>)}
          </select>
        </Field>
        <Field label="Trip" wide>
          <select value={String(tripId)} onChange={(e) => setTripId(e.target.value)}>
            <option value="">None</option>
            {trips.map((t) => <option key={t.id} value={String(t.id)}>{t.name} · {tripRange(t.start_date, t.end_date)}</option>)}
          </select>
        </Field>
        <Field label="Event" wide>
          <select value={String(tournamentId)} onChange={(e) => setTournamentId(e.target.value)}>
            <option value="">None</option>
            {tx && tx.tournament_id && !eventOptions.some((o) => o.id === tx.tournament_id) && (
              <option value={String(tx.tournament_id)}>{tx.tournament_name || `Event ${tx.tournament_id}`}</option>
            )}
            {eventOptions.map((o) => <option key={o.id} value={String(o.id)}>{shortDay(o.date)} · {o.name}</option>)}
          </select>
        </Field>
        <Field label="Series / venue" wide><input value={series} maxLength={80} placeholder="Optional" onChange={(e) => setSeries(e.target.value)} /></Field>
      </div>
      {twin && (
        <p className="an-p tx-twin" role="alert" style={{ marginTop: 'calc(var(--subrow) * 2)', color: 'var(--text)' }}>
          {`${twin.kind === 'income' ? 'Income' : 'An expense'} of ${formatCurrencyAmount(Math.abs(Number(twin.amount) || 0), twin.currency)} on ${normaliseDate(twin.occurred_on)}${twin.note ? ` (${twin.note})` : ''} is already logged. Add this one too?`}
        </p>
      )}
      <div className="bk-actions">
        {twin
          ? <><Btn kind="brand" disabled={busy} onClick={() => save(true)}>Add again</Btn><Btn disabled={busy} onClick={() => setTwin(null)}>Cancel</Btn></>
          : <Btn kind="brand" disabled={!parsed || busy} onClick={() => save()}>{editing ? 'Save' : 'Add'}</Btn>}
        {editing && <Btn kind="danger" disabled={busy} onClick={remove}>Delete</Btn>}
      </div>
    </Sheet>
  );
}

// ── Every row, totals, CSV ──────────────────────────────────────────────────
function AllSheet({ list, cur, convert, nameOf, onOpen, onClose, toast }) {
  const [kind, setKind] = useState('all');
  const rows = useMemo(() => (kind === 'all' ? list : list.filter((t) => t.kind === kind)), [list, kind]);
  const totals = useMemo(() => totalsByCategory(rows, { currency: cur, convert }), [rows, cur, convert]);
  const [busy, setBusy] = useState(false);
  const exportCsv = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { shareOrDownloadBlob } = await import('../utils/export.js');
      const blob = new Blob([transactionsToCsv(rows, { bankrollName: nameOf })], { type: 'text/csv;charset=utf-8' });
      await shareOrDownloadBlob(blob, `futuregame-expenses-income-${getToday()}.csv`, 'text/csv');
    } catch (e) { toast.error('Export failed'); console.error(e); } finally { setBusy(false); }
  };
  return (
    <Sheet title="Expenses & income" onClose={onClose}>
      <div className="bk-seg tx-seg3" role="radiogroup" aria-label="Show">
        {[['all', 'All'], ['expense', 'Expenses'], ['income', 'Income']].map(([k, l]) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} className={'bk-seg-btn' + (kind === k ? ' is-on' : '')} onClick={() => setKind(k)}>
            <span>{l}</span>
          </button>
        ))}
      </div>
      <section className="bk-section">
        <h3 className="bk-section-title">By category</h3>
        {totals.count === 0 && (
          <FirstRun block icon="dollarSign" title="No expenses or income yet"
            body="Food, travel, rakeback and the rest show here by category, with what they did to the roll." />
        )}
        {totals.expense.map((c) => <PlRow key={'e' + c.key} label={c.label} value={-c.amount} cur={cur} />)}
        {totals.income.map((c) => <PlRow key={'i' + c.key} label={c.label} value={c.amount} cur={cur} />)}
        {totals.count > 0 && <PlRow total label={kind === 'all' ? 'Net' : 'Total'} value={totals.net} cur={cur} />}
      </section>
      <section className="bk-section">
        <h3 className="bk-section-title">{rows.length} row{rows.length === 1 ? '' : 's'}</h3>
        {rows.map((t) => <TxRow key={t.id} t={t} onOpen={onOpen} />)}
      </section>
      <div className="bk-actions">
        <Btn kind="brand" disabled={!rows.length || busy} onClick={exportCsv}>{busy ? 'Saving…' : 'CSV'}</Btn>
      </div>
    </Sheet>
  );
}

// ── Trips ───────────────────────────────────────────────────────────────────
function TripForm({ trip, bankrolls, onSubmit, submitText }) {
  const [name, setName] = useState(trip ? trip.name : '');
  const [startDate, setStart] = useState(trip ? trip.start_date : getToday());
  const [endDate, setEnd] = useState(trip ? trip.end_date : getToday());
  const [bankroll, setBankroll] = useState(trip ? String(trip.bankroll) : BANKROLL_ALL);
  const submit = async () => {
    const ok = await onSubmit({ name, startDate, endDate, bankroll: bankroll === BANKROLL_ALL || bankroll === BANKROLL_MAIN ? bankroll : Number(bankroll) });
    if (ok && !trip) { setName(''); }
  };
  return (
    <>
      <div className="bk-fields">
        <Field label="Name" wide><input value={name} maxLength={60} placeholder="e.g. WSOP 2026" onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="From"><input type="date" value={startDate} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="To"><input type="date" value={endDate} onChange={(e) => setEnd(e.target.value)} /></Field>
        <Field label="Results from" wide>
          <select value={bankroll} onChange={(e) => setBankroll(e.target.value)}>
            <option value={BANKROLL_ALL}>All bankrolls</option>
            {bankrolls.filter((b) => !b.archived || String(b.id) === bankroll).map((b) => <option key={b.id} value={String(b.id)}>{b.name}</option>)}
          </select>
        </Field>
      </div>
      <div className="bk-actions"><Btn kind="brand" disabled={!name.trim() || !startDate || !endDate} onClick={submit}>{submitText}</Btn></div>
    </>
  );
}

function TripDetail({ api, toast, tripId, bankrolls, rates, onAdd, onOpen, onBack, onChanged, version }) {
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(false);
  const load = useCallback(() => {
    api('GET', `/trips/${tripId}`).then(setData).catch((e) => toast.error(e.message));
  }, [api, tripId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load, version]);
  if (!data) return <p className="bk-line bk-muted">Loading…</p>;
  const trip = data.trip;
  const scopeRoll = trip.bankroll === BANKROLL_ALL ? null : bankrolls.find((b) => b.id === trip.bankroll);
  const cur = scopeRoll ? scopeRoll.currency : 'USD';
  const convert = (v, from, to, day) => convertAmount(v, from, to, rates, day);
  const p = tripPnl(data, { currency: cur, convert, nativeCurrency });
  const scopeName = trip.bankroll === BANKROLL_ALL ? 'All bankrolls' : (scopeRoll ? scopeRoll.name : 'Main');
  const update = async (body) => {
    try { await api('PUT', `/trips/${trip.id}`, body); toast.success('Saved'); setEditing(false); load(); onChanged(); return true; } catch (e) { toast.error(e.message); return false; }
  };
  const remove = async () => {
    try { await api('DELETE', `/trips/${trip.id}`); toast.success('Trip deleted'); onChanged(); onBack(); } catch (e) { toast.error(e.message); }
  };
  return (
    <>
      <p className="bk-line bk-muted">{tripRange(trip.start_date, trip.end_date)} · {scopeName}</p>
      <section className="bk-section">
        <h3 className="bk-section-title">Profit and loss</h3>
        {/* Tournaments and the cash sessions played inside the trip (the home's trip block adds up
            the same rows through the same tripPnl, so its net is this page's). */}
        {(p.events > 0 || p.cash.sessions === 0) && (
          <PlRow label={`Tournaments · ${p.events} event${p.events === 1 ? '' : 's'}`} value={p.tournaments.profit} cur={cur} />
        )}
        {p.cash.sessions > 0 && (
          <PlRow label={`Cash games · ${p.cash.sessions} session${p.cash.sessions === 1 ? '' : 's'}`} value={p.cash.profit} cur={cur} />
        )}
        <PlRow label="Expenses" value={-p.expenses} cur={cur} />
        <PlRow label="Income" value={p.income} cur={cur} />
        <PlRow total label="Trip net" value={p.net} cur={cur} />
        {/* Was it worth it (docs/catalogues/bankroll-standard 14): the net said in words, with what the travel and
            stay cost, which a Travel Day's flights, stays and cars book here by themselves. */}
        {(p.events > 0 || p.cash.sessions > 0) && (() => {
          const travel = p.byCategory.expense.filter((c) => c.key === 'travel' || c.key === 'lodging').reduce((a, c) => a + c.amount, 0);
          const costs = travel > 0 ? ` after ${formatCurrencyAmount(Math.round(travel), cur)} of travel and stay` : '';
          return (
            <p className={'bk-line tx-verdict ' + (p.net >= 0 ? 'is-pos' : 'is-neg')} style={{ marginTop: 'var(--subrow)' }}>
              {p.net >= 0 ? `Worth it: up ${formatCurrencyAmount(Math.round(p.net), cur)}${costs}.` : `Not this time: down ${formatCurrencyAmount(Math.round(-p.net), cur)}${costs}.`}
            </p>
          );
        })()}
      </section>
      {p.byCategory.expense.length > 0 && (
        <section className="bk-section">
          <h3 className="bk-section-title">Expenses by category</h3>
          {p.byCategory.expense.map((c) => <PlRow key={c.key} label={c.label} value={-c.amount} cur={cur} />)}
        </section>
      )}
      <section className="bk-section">
        <h3 className="bk-section-title">Results</h3>
        {data.results.length === 0 && <p className="bk-line bk-muted">No tournament results dated inside this trip.</p>}
        {data.results.map((e) => {
          const from = nativeCurrency(e.venue, e.currency);
          const net = (e.cashed ? Number(e.cash_amount) || 0 : 0) - (Number(e.buyin) || 0) * Math.max(1, Number(e.num_entries) || 1);
          return (
            <div key={e.id} className="tx-row">
              <span className="tx-row-date">{shortDay(e.date_iso)}</span>
              <span className="tx-row-what">{e.event_name}</span>
              <span className={'tx-row-amt' + tone(net)}>{signed(net, from)}</span>
            </div>
          );
        })}
      </section>
      {(data.cash_sessions || []).length > 0 && (
        <section className="bk-section">
          <h3 className="bk-section-title">Cash games</h3>
          {data.cash_sessions.map((c) => (
            <div key={c.id} className="tx-row">
              <span className="tx-row-date">{shortDay(c.date)}</span>
              <span className="tx-row-what">{c.label}</span>
              <span className={'tx-row-amt' + tone(c.amount)}>{signed(c.amount, c.currency)}</span>
            </div>
          ))}
        </section>
      )}
      <section className="bk-section">
        <h3 className="bk-section-title">Expenses and income</h3>
        {data.transactions.length === 0 && <p className="bk-line bk-muted">Nothing tagged to this trip yet.</p>}
        {data.transactions.map((t) => <TxRow key={t.id} t={t} onOpen={onOpen} />)}
      </section>
      <div className="bk-actions">
        <Btn kind="brand" onClick={() => onAdd({ kind: 'expense', tripId: trip.id, bankroll: scopeRoll ? scopeRoll.id : BANKROLL_MAIN })}>+ Expense</Btn>
        <Btn onClick={() => onAdd({ kind: 'income', tripId: trip.id, bankroll: scopeRoll ? scopeRoll.id : BANKROLL_MAIN })}>+ Income</Btn>
        <Btn onClick={() => setEditing(!editing)}>{editing ? 'Close' : 'Edit'}</Btn>
        <Btn kind="danger" onClick={remove}>Delete</Btn>
      </div>
      {editing && (
        <section className="bk-section">
          <h3 className="bk-section-title">Edit trip</h3>
          <TripForm trip={trip} bankrolls={bankrolls} onSubmit={update} submitText="Save" />
        </section>
      )}
      <div className="bk-actions"><Btn onClick={onBack}>‹ Trips</Btn></div>
    </>
  );
}

// Each trip's net for the list (Bankroll design 41): the trip page's own sum (tripPnl over GET /trips/:id),
// so the list and the page never differ. Fetched when the list shows; a handful of trips at most.
function useTripNets(api, trips, bankrolls, rates, on, version) {
  const [nets, setNets] = useState({});
  useEffect(() => {
    if (!on) return undefined;
    let live = true;
    Promise.all(trips.map((t) => api('GET', `/trips/${t.id}`).then((data) => {
      const roll = data.trip.bankroll === BANKROLL_ALL ? null : bankrolls.find((b) => b.id === data.trip.bankroll);
      const cur = roll ? roll.currency : 'USD';
      const p = tripPnl(data, { currency: cur, convert: (v, from, to, day) => convertAmount(v, from, to, rates, day), nativeCurrency });
      return [t.id, { net: p.net, cur }];
    }).catch(() => [t.id, null]))).then((list) => { if (live) setNets(Object.fromEntries(list)); });
    return () => { live = false; };
  }, [trips, on, version, rates]); // eslint-disable-line react-hooks/exhaustive-deps
  return nets;
}

function TripsSheet({ api, toast, trips, bankrolls, rates, openId, onOpenTrip, onAdd, onOpen, onChanged, onClose, version }) {
  const nets = useTripNets(api, trips, bankrolls, rates, !openId, version);
  const create = async (body) => {
    try {
      const r = await api('POST', '/trips', body);
      toast.success('Trip created');
      onChanged();
      onOpenTrip(r.trip.id);
      return true;
    } catch (e) { toast.error(e.message); return false; }
  };
  const open = openId ? trips.find((t) => t.id === openId) : null;
  return (
    <Sheet title={open ? open.name : 'Trips'} label="Trips" onClose={onClose}>
      {openId ? (
        <TripDetail api={api} toast={toast} tripId={openId} bankrolls={bankrolls} rates={rates} version={version}
          onAdd={onAdd} onOpen={onOpen} onBack={() => onOpenTrip(null)} onChanged={onChanged} />
      ) : (
        <>
          <section className="bk-section">
            {trips.length === 0 && <p className="bk-line bk-muted">No trips yet. A trip adds up the results dated inside it and the expenses you tag to it.</p>}
            {trips.map((t) => (
              <button key={t.id} type="button" className="tx-trip-row" onClick={() => onOpenTrip(t.id)}>
                <span className="tx-trip-name">{t.name}</span>
                <span className={'tx-trip-count tx-trip-net' + (nets[t.id] ? tone(nets[t.id].net) : '')}>
                  {nets[t.id] ? signed(Math.round(nets[t.id].net * 100) / 100, nets[t.id].cur) : ''}
                </span>
                <span className="tx-trip-meta">{tripRange(t.start_date, t.end_date)} · {t.transaction_count} tagged</span>
              </button>
            ))}
          </section>
          <section className="bk-section">
            <h3 className="bk-section-title">New trip</h3>
            <TripForm bankrolls={bankrolls} onSubmit={create} submitText="Create" />
          </section>
        </>
      )}
    </Sheet>
  );
}

// ── The Results-tab section ─────────────────────────────────────────────────
// intent (App's resultsIntent, handed on by TrackingView): the home's Log menu "Expense or income"
// opens the add sheet; the home's period block in trip mode ({ kind: 'trip', tripId }) opens that
// trip's page. Either once, then it reports done.
export default function ExpensesSection({ token, bankroll = BANKROLL_ALL, bankrolls = [], rates, events, onChanged, intent = null, onIntentDone }) {
  const toast = useToast();
  const api = useApi(token);
  const [list, setList] = useState(null);
  const [failed, setFailed] = useState(false);
  const [trips, setTrips] = useState([]);
  // One sheet at a time: { type: 'add', tx?, preset?, back? } | { type: 'all' } | { type: 'trips', tripId? }
  const [sheet, setSheet] = useState(null);
  const [version, setVersion] = useState(0);
  // The floating + (BankrollFab) steps aside while one of this section's sheets (the add form, the
  // list, trips) is open.
  useHideBankrollFab(!!sheet);
  useEffect(() => {
    if (!intent) return;
    if (intent.kind === 'expense') setSheet({ type: 'add', preset: { kind: 'expense', bankroll: bankroll === BANKROLL_ALL ? BANKROLL_MAIN : bankroll } });
    else if (intent.kind === 'trip') setSheet({ type: 'trips', tripId: intent.tripId || null });
    else return;
    if (onIntentDone) onIntentDone();
  }, [intent]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    try {
      const [t, tr] = await Promise.all([
        api('GET', `/transactions?limit=5000${bankrollQuery(bankroll, '&')}`),
        api('GET', '/trips'),
      ]);
      setList(t.transactions || []);
      setTrips(tr.trips || []);
      setFailed(false);
    } catch (e) { setFailed(true); console.error('Expenses:', e); }
  }, [api, bankroll]);
  useEffect(() => { load(); }, [load]);
  const changed = useCallback(() => { load(); setVersion((v) => v + 1); if (onChanged) onChanged(); }, [load, onChanged]);

  const selectedRoll = bankrolls.find((b) => b.id === bankroll);
  const cur = selectedRoll ? selectedRoll.currency : 'USD';
  const convert = useCallback((v, from, to, day) => convertAmount(v, from, to, rates, day), [rates]);
  const year = getToday().slice(0, 4);
  const yearTotals = useMemo(() => totalsByCategory(inYear(list || [], year), { currency: cur, convert }), [list, year, cur, convert]);
  const nameOf = useCallback((id) => {
    const key = entryBankrollKey({ bankroll_id: id });
    return (bankrolls.find((b) => b.id === key) || { name: key === BANKROLL_MAIN ? 'Main' : String(key) }).name;
  }, [bankrolls]);
  const rolls = bankrolls.length ? bankrolls : [{ id: BANKROLL_MAIN, name: 'Main', currency: 'USD' }];
  const presetBankroll = bankroll === BANKROLL_ALL ? BANKROLL_MAIN : bankroll;

  // Seat the section on an r line. What sits above it in the Results tab (the summary card, the
  // curve, the Analytics launcher) predates the grid and ends a fraction of an r off it (measured
  // 0.06r at 402 wide), so the section's content is pushed down to the next r line counted from the
  // .top-bar (the origin the grid overlay and check:controls use). Padding, not margin: a margin
  // collapses into the launcher's. Re-measured whenever the tab re-lays out.
  const secRef = React.useRef(null);
  React.useLayoutEffect(() => {
    const el = secRef.current;
    if (!el || !el.parentElement) return undefined;
    const apply = () => {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;visibility:hidden;width:0;height:calc(var(--subrow) * 100)';
      el.appendChild(probe);
      const r = probe.getBoundingClientRect().height / 100;
      probe.remove();
      const bar = document.querySelector('.top-bar');
      if (!(r > 0) || !bar) return;
      // Laid-out position: a scrolled content area is added back, as the overlay counts lines.
      const ca = el.closest('.content-area');
      const cur = parseFloat(getComputedStyle(el).paddingTop) || 0;
      const pos = el.getBoundingClientRect().top + (ca ? ca.scrollTop : 0) - bar.getBoundingClientRect().top;
      const frac = pos / r - Math.floor(pos / r);
      const need = frac > 0.005 && frac < 0.995 ? 1 - frac : 0; // in r
      if (Math.abs(need * r - cur) > 0.01) el.style.paddingTop = need ? `calc(var(--subrow) * ${need.toFixed(4)})` : '';
    };
    apply();
    if (typeof ResizeObserver === 'undefined') return undefined;
    let raf = 0;
    const ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(apply); });
    ro.observe(el.parentElement);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, []);

  const openTx = (back) => (t) => setSheet({ type: 'add', tx: t, back });
  const closeAdd = () => setSheet(sheet && sheet.back ? sheet.back : null);

  return (
    <section ref={secRef} className="tx-sec" aria-label="Expenses and income">
      <div className="tx-head">
        <span className="tx-title">Expenses &amp; Income</span>

        <button type="button" className="bk-head-btn" onClick={() => setSheet({ type: 'add', preset: { kind: 'expense', bankroll: presetBankroll } })}>
          <span>+ Add</span>
        </button>
      </div>
      <div className="tx-sum">
        {/* Whole units, a step down in size before any ellipsis (Bankroll design 50); quiet blocks, never
            "$0", until the list has answered (46). */}
        {[['Expenses', money, yearTotals.expenses, ''], ['Income', money, yearTotals.income_total, ''], ['Net', signed, yearTotals.net, tone(yearTotals.net)]].map(([label, f, v, t]) => {
          const text = list ? (f === signed ? (v > 0 ? '+' : '') : '') + tileMoney(v, cur) : '';
          return (
            <div key={label} className="tx-cell">
              <span className="tx-cell-label">{label} {year}</span>
              <span className={'tx-cell-val' + (list ? t + tileFit(text) : '')}>{list ? text : <Bone w={6} h={2} />}</span>
            </div>
          );
        })}
      </div>
      <div className="tx-list">
        {list && list.length === 0 && <p className="tx-line">Log travel, rooms, food, tips and rakeback here.</p>}
        {/* A failed load says so (Bankroll design 97): never the empty text, which means nothing was logged. */}
        {failed && !list && <LoadFailed inline title="Your expenses did not load" onRetry={load} />}
        {!list && !failed && [0, 1, 2].map((i) => <div key={i} className="tx-row is-bone" aria-hidden="true"><Bone w={3} /><Bone w={14} /><Bone w={6} /></div>)}
        {(list || []).slice(0, RECENT).map((t) => <TxRow key={t.id} t={t} onOpen={openTx(null)} />)}
      </div>
      {/* The mileage log (Features 17): every room played this year, from home. */}
      <MileageCard token={token} events={events} year={new Date().getFullYear()} />
      {/* Tickets (Features 16): seats, chips and vouchers, valued and used. */}
      <TicketsCard token={token} events={events} />
      <div className="bk-actions">
        <Btn onClick={() => setSheet({ type: 'trips' })}>Trips{trips.length ? ` · ${trips.length}` : ''}</Btn>
        <Btn disabled={!list || !list.length} onClick={() => setSheet({ type: 'all' })}>All{list && list.length > RECENT ? ` · ${list.length}` : ''}</Btn>
      </div>

      {sheet && sheet.type === 'add' && (
        <TxSheet api={api} toast={toast} tx={sheet.tx} preset={sheet.preset} bankrolls={rolls} trips={trips} events={events}
          onSaved={() => { changed(); closeAdd(); }} onClose={closeAdd} />
      )}
      {sheet && sheet.type === 'all' && (
        <AllSheet list={list || []} cur={cur} convert={convert} nameOf={nameOf} toast={toast}
          onOpen={openTx({ type: 'all' })} onClose={() => setSheet(null)} />
      )}
      {sheet && sheet.type === 'trips' && (
        <TripsSheet api={api} toast={toast} trips={trips} bankrolls={rolls} rates={rates} openId={sheet.tripId || null} version={version}
          onOpenTrip={(id) => setSheet({ type: 'trips', tripId: id })}
          onAdd={(preset) => setSheet({ type: 'add', preset, back: { type: 'trips', tripId: preset.tripId } })}
          onOpen={(t) => setSheet({ type: 'add', tx: t, back: { type: 'trips', tripId: t.trip_id } })}
          onChanged={changed} onClose={() => setSheet(null)} />
      )}
    </section>
  );
}
