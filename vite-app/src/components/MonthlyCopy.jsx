import React, { useEffect, useState } from 'react';
import { API_URL } from '../utils/api.js';
import { useToast } from '../contexts/ToastContext.jsx';
import './recently-deleted.css';

/*
 * The monthly bankroll copy by email (docs/catalogues/bankroll-standard 25, 2026-12-04; lib/monthly-export.js): one
 * switch under Export and Import. On, the player's results, cash sessions, expenses and moves arrive as CSV files on
 * the 1st of each month. Off by default.
 */
export default function MonthlyCopy({ token }) {
  const toast = useToast();
  const [on, setOn] = useState(null);
  useEffect(() => {
    let live = true;
    fetch(`${API_URL}/account/monthly-export`, { headers: { Authorization: 'Bearer ' + token } })
      .then((r) => (r.ok ? r.json() : null)).then((j) => { if (live && j) setOn(!!j.on); }).catch(() => {});
    return () => { live = false; };
  }, [token]);
  if (on == null) return null;
  const flip = async () => {
    const next = !on;
    setOn(next);
    try {
      const r = await fetch(`${API_URL}/account/monthly-export`, { method: 'PUT', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ on: next }) });
      if (!r.ok) throw new Error();
      toast.success(next ? 'A copy will arrive on the 1st of each month' : 'Monthly copies are off');
    } catch { setOn(!next); toast.error('That did not save. Try again.'); }
  };
  return (
    <div className="bd-actions mc-row">
      <button type="button" role="switch" aria-checked={on} className={'bk-btn bk-w8' + (on ? ' bk-btn--brand' : '')} onClick={flip}>
        <span>{on ? 'Monthly: on' : 'Monthly: off'}</span>
      </button>
      <p className="an-p mc-note">Email me my bankroll records on the 1st of each month, as CSV files.</p>
    </div>
  );
}
