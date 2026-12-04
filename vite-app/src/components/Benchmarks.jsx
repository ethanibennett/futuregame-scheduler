import React, { useEffect, useState } from 'react';
import { API_URL } from '../utils/api.js';
import { MINUS } from '../utils/utils.js';
import './benchmarks.css';

/*
 * How you compare (docs/catalogues/bankroll-standard 35; lib/benchmarks.js): at the foot of Reports, not filtered. Off
 * until the player turns it on, and then only their own figures are compared with the other players who did: a level
 * (a cash stake, a tournament buy-in band) shows where 20 or more count, as their middle half, the median and where the
 * player sits. Never anyone else's figure, name or room.
 */
const usd = (v) => `${v > 0 ? '+' : v < 0 ? MINUS : ''}$${Math.abs(Math.round(v)).toLocaleString('en-US')}`;
const pctOf = (v) => `${v > 0 ? '+' : v < 0 ? MINUS : ''}${Math.abs(Math.round(v * 100))}%`;

function Level({ l }) {
  const fig = (v) => (l.kind === 'cash' ? usd(v) + '/h' : pctOf(v));
  const lo = Math.min(l.p25, l.you), hi = Math.max(l.p75, l.you);
  const pad = (hi - lo) * 0.15 || 1;
  const x = (v) => `${(((v - (lo - pad)) / (hi - lo + 2 * pad)) * 100).toFixed(2)}%`;
  const top = Math.round((1 - l.rank) * 100);
  return (
    <li className="bm-level">
      <div className="bm-head">
        <span className="an-cell an-td an-clip bm-name">{l.label}</span>
        <span className="an-cell an-note an-clip an-num bm-n">{l.players} players</span>
      </div>
      <div className="bm-bar" role="img" aria-label={`Middle half ${fig(l.p25)} to ${fig(l.p75)}, median ${fig(l.p50)}, you ${fig(l.you)}`}>
        <span className="bm-band" style={{ left: x(l.p25), width: `calc(${x(l.p75)} - ${x(l.p25)})` }} />
        <span className="bm-mid" style={{ left: x(l.p50) }} />
        <span className="bm-you" style={{ left: x(l.you) }} />
      </div>
      <p className="an-cell an-note an-clip">
        You {fig(l.you)} · middle half {fig(l.p25)} to {fig(l.p75)} · {l.rank >= 0.5 ? `top ${Math.max(1, top)}%` : `ahead of ${Math.round(l.rank * 100)}%`}
      </p>
    </li>
  );
}

export default function Benchmarks({ token }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => fetch(`${API_URL}/benchmarks`, { headers: { Authorization: `Bearer ${token}` } })
    .then((r) => (r.ok ? r.json() : null)).then(setD).catch(() => setD(null));
  useEffect(() => { if (token) load(); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return null;
  const turn = async (on) => {
    setBusy(true);
    try {
      await fetch(`${API_URL}/benchmarks`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) });
      await load();
    } finally { setBusy(false); }
  };
  const levels = [...(d.cash || []), ...(d.mtt || [])];
  return (
    <section className="bd-section bm" aria-labelledby="bm-h">
      <h3 className="an-cell an-sec" id="bm-h">How you compare</h3>
      {!d.on ? (
        <>
          <p className="an-p">
            Compare your hourly at each stake and your ROI at each buy-in with other players at the same level. Only players
            who turn this on are counted, a level shows only where 20 or more of them count, and only as their middle half,
            the median and where you sit: never anyone's name, room or results.
          </p>
          <div className="bd-actions">
            <button type="button" className="bk-btn bk-btn--brand bd-w17" disabled={busy} onClick={() => turn(true)}><span>Compare anonymously</span></button>
          </div>
        </>
      ) : (
        <>
          {levels.length > 0 && <ul className="bm-list">{levels.map((l) => <Level key={l.kind + l.key} l={l} />)}</ul>}
          {levels.length === 0 && (
            <p className="an-p">No level of yours has 20 players counted yet. You count at a stake after {d.minHours} hours there, and in a buy-in band after {d.minEntries} entries.</p>
          )}
          {(d.growing || []).length > 0 && (
            <p className="an-p">Still filling: {d.growing.map((g) => `${g.label} (${g.players} of ${d.minPlayers})`).join(', ')}.</p>
          )}
          <div className="bd-actions">
            <button type="button" className="bk-btn bd-w17" disabled={busy} onClick={() => turn(false)}><span>Stop comparing</span></button>
          </div>
        </>
      )}
    </section>
  );
}
