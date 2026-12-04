import React, { useEffect, useState } from 'react';
import { API_URL } from '../utils/api.js';
import { MIND_SCALES } from '../utils/bankroll-reports.js';
import './bankroll-dashboard.css';
import './mental-notes.css';

/*
 * Mental game notes (docs/catalogues/bankroll-standard 30, 2026-12-04; lib/mental-notes.js): on a cash session's page and
 * a result's open card, three taps: Focus (Sharp, OK, Off), Tilt (Calm, Some, Tilted), Sleep (Rested, OK, Tired). Each
 * tap saves at once; tapping the level already on clears it. Bankroll > Reports groups by each, so the hourly when tired
 * is a row of the Sleep report. refKey: 'cs:<cash session id>' or 'te:<result id>'.
 */
export default function MentalNotes({ token, refKey }) {
  const [v, setV] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    setV(null); setErr('');
    if (!token || !refKey) return undefined;
    fetch(`${API_URL}/mental-notes?ref=${encodeURIComponent(refKey)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null)).then((j) => { if (live && j) setV(j); }).catch(() => {});
    return () => { live = false; };
  }, [token, refKey]);
  if (!v) return null;
  const pick = async (key, level) => {
    const before = v;
    const next = { ...v, [key]: v[key] === level ? null : level };
    setV(next); setErr('');
    try {
      const r = await fetch(`${API_URL}/mental-notes`, {
        method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: refKey, [key]: next[key] }),
      });
      if (!r.ok) throw new Error();
    } catch { setV(before); setErr('Not saved: no connection. Tap again to retry.'); }
  };
  return (
    // A tap here is not a tap on the result card around it (the card opens and closes on its own taps).
    <section className="mn" aria-labelledby={'mn-h-' + refKey} onClick={(e) => e.stopPropagation()}>
      <h4 className="an-cell an-lbl an-lbl-3" id={'mn-h-' + refKey}>How you played</h4>
      {MIND_SCALES.map((sc) => (
        <div className="mn-row" key={sc.key}>
          <span className="an-cell an-td mn-label" id={`mn-${refKey}-${sc.key}`}>{sc.label}</span>
          <div className="bd-seg mn-seg" data-n="3" role="radiogroup" aria-labelledby={`mn-${refKey}-${sc.key}`}>
            {sc.levels.map((label, i) => {
              const on = v[sc.key] === i + 1;
              return (
                <button key={label} type="button" role="radio" aria-checked={on} className={'bd-seg-btn' + (on ? ' is-on' : '')}
                  onClick={() => pick(sc.key, i + 1)}><span>{label}</span></button>
              );
            })}
          </div>
        </div>
      ))}
      {err && <p className="an-cell an-note an-neg" role="alert">{err}</p>}
    </section>
  );
}
