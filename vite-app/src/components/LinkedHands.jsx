import React, { useEffect, useState } from 'react';
import { API_URL } from '../utils/api.js';
import './edit-history.css';

/*
 * A session's hands (docs/catalogues/bankroll-standard 16, 2026-12-04; lib/linked-hands.js): the hands saved during this
 * cash session, or tagged with this event, each opening in Hands (the 'fg:open-hand' event, App.jsx). Nothing when
 * there are none.
 */
export function openSavedHand(id) {
  try { window.dispatchEvent(new CustomEvent('fg:open-hand', { detail: { id } })); } catch { /* no window */ }
}

export default function LinkedHands({ token, session = null, tournament = null }) {
  const [hands, setHands] = useState(null);
  useEffect(() => {
    if (!token || (!session && !tournament)) return undefined;
    let on = true;
    const q = session ? `session=${session}` : `tournament=${tournament}`;
    fetch(`${API_URL}/hands/linked?${q}`, { headers: { Authorization: 'Bearer ' + token } })
      .then((r) => (r.ok ? r.json() : { hands: [] }))
      .then((j) => { if (on) setHands(j.hands || []); })
      .catch(() => {});
    return () => { on = false; };
  }, [token, session, tournament]);
  if (!hands || !hands.length) return null;
  const when = (s) => { const d = new Date(String(s).replace(' ', 'T') + 'Z'); return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); };
  return (
    <div className="eh lh">
      <span className="eh-toggle lh-head">Hands from {session ? 'this session' : 'this event'} · {hands.length}</span>
      <ol className="eh-list">
        {hands.map((h) => (
          <li key={h.id} className="eh-change">
            <button type="button" className="lh-hand" onClick={() => openSavedHand(h.id)}>
              <span className="eh-field">{h.title || h.game || 'Hand'}</span>
              <span className="eh-when">{[h.game && h.title ? h.game : '', when(h.at)].filter(Boolean).join(' · ')}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
