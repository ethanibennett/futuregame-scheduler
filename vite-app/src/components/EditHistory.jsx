import React, { useEffect, useState } from 'react';
import { API_URL } from '../utils/api.js';
import { formatCurrencyAmount } from '../utils/utils.js';
import './edit-history.css';

/*
 * Edit history on a record's page (docs/catalogues/bankroll-standard 22, 2026-12-04; lib/edit-history.js): each change
 * to this result, cash session or expense, newest first, with when and what each field was before and after. Nothing
 * at all when it has never been edited. A disclosure, closed: "Edited 3 times".
 */
const MONEY = new Set(['cash_amount', 'buy_in', 'cash_out', 'tips', 'expenses', 'amount']);
const LABEL = {
  num_entries: 'Bullets', cashed: 'Cashed', finish_place: 'Place', cash_amount: 'Cash', notes: 'Notes', bankroll_id: 'Bankroll',
  subtitle: 'Subheading', started_at: 'Start', ended_at: 'End', session_date: 'Date', room: 'Room', venue_slug: 'Room',
  game: 'Game', stakes: 'Stakes', buy_in: 'Buy-in', rebuys: 'Rebuys', cash_out: 'Cash-out', tips: 'Tips', expenses: 'Expenses',
  currency: 'Currency', tags: 'Tags', occurred_on: 'Date', kind: 'Type', category: 'Category', amount: 'Amount', note: 'Note',
  tournament_id: 'Event', series: 'Series', trip_id: 'Trip', paused_secs: 'Paused', time_known: 'Start time',
};
const WORDY = new Set(['notes', 'note', 'tags', 'subtitle']);
const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

function show(field, v, currency) {
  if (v == null || v === '') return 'none';
  if (MONEY.has(field)) return formatCurrencyAmount(Number(v) || 0, currency || 'USD');
  if (field === 'cashed') return Number(v) ? 'yes' : 'no';
  if (field === 'started_at' || field === 'ended_at') return when(v);
  if (field === 'bankroll_id') return 'another bankroll';
  return String(v);
}

export default function EditHistory({ kind, id, token, currency = 'USD' }) {
  const [changes, setChanges] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!token || id == null || String(id).startsWith('q-')) return undefined;
    let on = true;
    fetch(`${API_URL}/history/${kind}/${id}`, { headers: { Authorization: 'Bearer ' + token } })
      .then((r) => (r.ok ? r.json() : { changes: [] }))
      .then((j) => { if (on) setChanges(j.changes || []); })
      .catch(() => {});
    return () => { on = false; };
  }, [kind, id, token]);
  if (!changes || !changes.length) return null;
  return (
    <div className="eh">
      <button type="button" className="eh-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        Edited {changes.length} time{changes.length === 1 ? '' : 's'}
        <svg viewBox="0 0 12 12" aria-hidden="true" className={open ? 'is-open' : ''}><polyline points="3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <ol className="eh-list">
          {changes.map((c, i) => (
            <li key={i} className="eh-change">
              <span className="eh-when">{when(c.at)}</span>
              {c.fields.map((f) => (
                <span key={f.field} className="eh-field">
                  {LABEL[f.field] || f.field}{WORDY.has(f.field) ? ' changed' : `: ${show(f.field, f.before, currency)} → ${show(f.field, f.after, currency)}`}
                </span>
              ))}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
