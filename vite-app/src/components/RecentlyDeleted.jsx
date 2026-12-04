import React, { useCallback, useEffect, useState } from 'react';
import { API_URL } from '../utils/api.js';
import { useToast } from '../contexts/ToastContext.jsx';
import './recently-deleted.css';

/*
 * Recently deleted (docs/catalogues/bankroll-standard 21, 2026-12-04; lib/trash.js): what was deleted in the last 30
 * days (a result, a reset's results as one, a cash session with its stack updates, an expense or income, a deposit,
 * withdrawal or transfer), each with Put back and Delete for good. Put back restores it exactly as it was, and the app
 * reads its records again (the 'fg:records-changed' event, App.jsx).
 */
const KIND = { result: 'Result', results: 'Results', 'cash-session': 'Cash session', transaction: 'Expense or income', adjustment: 'Money moved' };

// A stored day in a name ("· 2026-11-20") as the lists write one ("Nov 20").
const niceDays = (s) => String(s || '').replace(/(\d{4})-(\d{2})-(\d{2})/g, (m, y, mo, d) =>
  new Date(Date.UTC(+y, +mo - 1, +d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }));

export function recordsChanged() {
  try { window.dispatchEvent(new Event('fg:records-changed')); } catch { /* no window */ }
}

export default function RecentlyDeleted({ token, onChanged }) {
  const toast = useToast();
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const load = useCallback(() => {
    fetch(`${API_URL}/trash`, { headers: { Authorization: 'Bearer ' + token } })
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((j) => setItems(j.items || []))
      .catch(() => setItems([]));
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const act = async (it, how) => {
    setBusy(it.id);
    try {
      const r = await fetch(`${API_URL}/trash/${it.id}${how === 'restore' ? '/restore' : ''}`, {
        method: how === 'restore' ? 'POST' : 'DELETE', headers: { Authorization: 'Bearer ' + token },
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { toast.error(j.error || 'That did not work'); return; }
      if (how === 'restore') { toast.success('Put back: ' + (it.label || KIND[it.kind])); recordsChanged(); if (onChanged) onChanged(); }
      setConfirm(null);
      load();
    } catch { toast.error('No connection. Try again.'); }
    finally { setBusy(null); }
  };

  return (
    <section className="bd-section rd-section" aria-labelledby="bd-deleted">
      <h3 className="an-cell an-sec" id="bd-deleted">Recently deleted</h3>
      <p className="an-p">A result, session, expense or move you delete stays here for 30 days. Put it back as it was, or delete it for good.</p>
      {items && !items.length && <p className="an-p rd-empty">Nothing deleted in the last 30 days.</p>}
      {items && items.length > 0 && (
        <ul className="rd-list">
          {items.map((it) => (
            <li key={it.id} className="rd-row">
              <span className="rd-what">
                <span className="rd-label">{niceDays(it.label) || KIND[it.kind] || 'Deleted'}</span>
                <span className="rd-meta">{KIND[it.kind] || ''}{it.count > 1 ? ` · ${it.count}` : ''} · {it.daysLeft} day{it.daysLeft === 1 ? '' : 's'} left</span>
              </span>
              {confirm === it.id ? (
                <span className="rd-actions">
                  <button type="button" className="bk-btn bk-btn--danger rd-btn" disabled={busy === it.id} onClick={() => act(it, 'forget')}><span>Delete for good</span></button>
                  <button type="button" className="bk-btn rd-btn" onClick={() => setConfirm(null)}><span>Keep</span></button>
                </span>
              ) : (
                <span className="rd-actions">
                  <button type="button" className="bk-btn bk-btn--brand rd-btn" disabled={busy === it.id} onClick={() => act(it, 'restore')}><span>Put back</span></button>
                  <button type="button" className="bk-btn rd-btn" onClick={() => setConfirm(it.id)}><span>Delete</span></button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
