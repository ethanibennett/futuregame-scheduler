import React, { useState } from 'react';
import { API_URL } from '../utils/api.js';
import './bulk-edit.css';

/*
 * Bulk edit on the desktop (docs/catalogues/bankroll-standard 36): Bankroll > All's Lines, Select, then the selection
 * moved to another bankroll (POST /api/bankrolls/bulk-move, lib/bulk-records.js), tagged (cash sessions, through their
 * own route) or deleted (each through its own delete route, so Recently deleted keeps them 30 days). picked: the keys
 * 'te-<result id>' / 'cs-<session id>'; sessions: the cash sessions on screen (for their tags).
 */
export default function BulkBar({ token, bankrolls, picked, sessions, onAll, onNone, onDone, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [tag, setTag] = useState('');
  const keys = [...picked];
  const results = keys.filter((k) => k.startsWith('te-')).map((k) => Number(k.slice(3)));
  const cash = keys.filter((k) => k.startsWith('cs-')).map((k) => Number(k.slice(3)));
  const n = keys.length;
  const call = async (method, path, body) => {
    const r = await fetch(API_URL + path, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong');
    return j;
  };
  const done = (text) => { setMsg(text); setBusy(false); setConfirm(false); onChanged(); };
  const move = async (to) => {
    if (!n || busy || to === '') return;
    setBusy(true); setMsg('');
    try {
      await call('POST', '/bankrolls/bulk-move', { results, sessions: cash, bankroll: to });
      const name = to === 'main' ? 'Main' : ((bankrolls.find((b) => String(b.id) === String(to)) || {}).name || 'that bankroll');
      done(`Moved ${n} to ${name}.`);
    } catch (e) { setBusy(false); setMsg(e.message); }
  };
  const addTag = async () => {
    const t = tag.trim();
    if (!t || !cash.length || busy) return;
    setBusy(true); setMsg('');
    let ok = 0;
    try {
      for (const id of cash) {
        const s = sessions.find((x) => x.id === id);
        const tags = [...new Set([...((s && s.tags) || []), t])];
        await call('PUT', `/cash-sessions/${id}`, { tags });
        ok++;
      }
      setTag('');
      done(`Tagged ${ok} ${ok === 1 ? 'session' : 'sessions'} "${t}".`);
    } catch (e) { setBusy(false); setMsg(`${ok} tagged, then: ${e.message}`); onChanged(); }
  };
  const remove = async () => {
    if (!n || busy) return;
    setBusy(true); setMsg('');
    let ok = 0;
    try {
      for (const id of results) { await call('DELETE', `/tracking/${id}`); ok++; }
      for (const id of cash) { await call('DELETE', `/cash-sessions/${id}`); ok++; }
      onNone();
      done(`Deleted ${ok}. They stay in Recently deleted (Bankroll > Import) for 30 days.`);
    } catch (e) { setBusy(false); setConfirm(false); setMsg(`${ok} deleted, then: ${e.message}`); onChanged(); }
  };
  const allCash = n > 0 && results.length === 0;
  return (
    <div className="bulk" role="region" aria-label="Edit the selected">
      <div className="bulk-row">
        <span className="an-cell an-td an-clip bulk-count" aria-live="polite">{n ? `${n} selected` : 'Pick lines; shift for a run'}</span>
        <button type="button" className="bk-btn bulk-w6" onClick={onAll} disabled={busy}><span>All</span></button>
        <button type="button" className="bk-btn bulk-w6" onClick={onNone} disabled={busy || !n}><span>None</span></button>
        <button type="button" className="bk-btn bk-w8" onClick={onDone} disabled={busy}><span>Done</span></button>
      </div>
      {n > 0 && !confirm && (
        <div className="bulk-row">
          <select className="bulk-move" value="" disabled={busy} aria-label="Move the selected to a bankroll" onChange={(e) => move(e.target.value)}>
            <option value="">Move to a bankroll</option>
            {bankrolls.map((b) => <option key={b.id} value={String(b.id)}>{b.name}</option>)}
          </select>
          <button type="button" className="bk-btn bk-btn--danger bk-w8" disabled={busy} onClick={() => setConfirm(true)}><span>Delete</span></button>
        </div>
      )}
      {n > 0 && !confirm && allCash && (
        <div className="bulk-row">
          <input className="bulk-tag" value={tag} maxLength={30} placeholder="Tag the sessions" aria-label="Tag the selected sessions"
            onChange={(e) => setTag(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addTag(); }} />
          <button type="button" className="bk-btn bk-w8" disabled={busy || !tag.trim()} onClick={addTag}><span>Tag</span></button>
        </div>
      )}
      {confirm && (
        <div className="bulk-row">
          <span className="an-cell an-td an-clip bulk-ask">{`Delete ${n}? Recently deleted keeps them 30 days.`}</span>
          <button type="button" className="bk-btn bk-btn--danger bk-w8" disabled={busy} onClick={remove}><span>{busy ? 'Deleting' : `Delete ${n}`}</span></button>
          <button type="button" className="bk-btn bk-w8" disabled={busy} onClick={() => setConfirm(false)}><span>Cancel</span></button>
        </div>
      )}
      {msg && <p className="an-p bulk-msg" role="status">{msg}</p>}
    </div>
  );
}
