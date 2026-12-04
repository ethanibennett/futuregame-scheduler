import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { API_URL } from '../utils/api.js';
import { normaliseDate } from '../utils/utils.js';
import { useToast } from '../contexts/ToastContext.jsx';

/* Sell a package (Features 20, 2026-11-11). The owner's panel under Staking's series; the page a link opens is
   PackagePage.jsx. A record, not a marketplace: payment is between the player and the backer, outside the app. */
const money = (n) => `$${(Math.round(Number(n) * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const hdr = (token) => ({ Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' });

export function PackagesPanel({ token, series, mySchedule }) {
  const toast = useToast();
  const [list, setList] = useState(null);
  const [making, setMaking] = useState(false);
  const [f, setF] = useState({ seriesId: '', pct: '40', markup: '1.1', note: '' });
  const load = useCallback(() => {
    fetch(`${API_URL}/staking/packages`, { headers: hdr(token) }).then((r) => (r.ok ? r.json() : null)).then((d) => d && setList(d.packages || [])).catch(() => {});
  }, [token]);
  useEffect(() => { load(); }, [load]);
  // Packages shared to a group (bankroll catalogue 18): the player's own groups, and a message there with the package's
  // line and link (the group's own messages route, which checks membership); members ask for a piece on the page.
  const [groups, setGroups] = useState([]);
  useEffect(() => {
    fetch(`${API_URL}/groups`, { headers: hdr(token) }).then((r) => (r.ok ? r.json() : [])).then((g) => setGroups(Array.isArray(g) ? g : [])).catch(() => {});
  }, [token]);
  const shareTo = async (pkg, groupId) => {
    if (!groupId) return;
    const name = ((series || []).find((x) => String(x.id) === String(pkg.seriesId)) || {}).name;
    const text = `Selling ${pkg.pct}% of my ${name || 'series'} action at ${pkg.markup} markup, 1% ${money(pkg.onePct)}. Ask for a piece: ${pkg.url}`;
    const r = await fetch(`${API_URL}/groups/${groupId}/messages`, { method: 'POST', headers: hdr(token), body: JSON.stringify({ message: text.slice(0, 500) }) }).catch(() => null);
    const g = groups.find((x) => String(x.id) === String(groupId));
    if (toast) (r && r.ok ? toast.success(`Shared to ${g ? g.name : 'the group'}`) : toast.error('Not shared'));
  };
  const s = (series || []).find((x) => String(x.id) === String(f.seriesId));
  // The saved events inside the series' dates, with their planned bullets.
  const events = useMemo(() => (mySchedule || []).filter((t) => t.venue !== 'Personal' && s && (!s.start_date || (normaliseDate(t.date) || '') >= s.start_date) && (!s.end_date || (normaliseDate(t.date) || '') <= s.end_date))
    .map((t) => ({ name: t.event_name, date: normaliseDate(t.date), time: t.time || '', buyin: Number(t.buyin) || 0, bullets: Number(t.planned_entries) || 1 })), [mySchedule, s]);
  const total = events.reduce((a, e) => a + e.buyin * e.bullets, 0);
  const one = (total / 100) * (Number(f.markup) || 1);
  const make = async () => {
    const r = await fetch(`${API_URL}/staking/packages`, { method: 'POST', headers: hdr(token), body: JSON.stringify({ seriesId: Number(f.seriesId) || null, pct: Number(f.pct), markup: Number(f.markup), note: f.note, events }) }).catch(() => null);
    const d = r && (await r.json().catch(() => ({})));
    if (!r || !r.ok) { if (toast) toast.error((d && d.error) || 'Not made'); return; }
    setMaking(false);
    navigator.clipboard.writeText(d.package.url).then(() => toast && toast.success('Package link copied'), () => {});
    load();
  };
  const decide = async (pkg, req, status) => {
    let agreementId = null;
    if (status === 'accepted' && pkg.seriesId) {
      // The backer and the series agreement the player would have typed, through the usual routes.
      const b = await fetch(`${API_URL}/staking/backers`, { method: 'POST', headers: hdr(token), body: JSON.stringify({ name: req.name, notes: req.contact }) }).then((r) => r.json()).catch(() => null);
      const backerId = b && (b.id || (b.backer && b.backer.id));
      if (backerId) {
        const a = await fetch(`${API_URL}/staking/series/${pkg.seriesId}/agreements`, { method: 'POST', headers: hdr(token), body: JSON.stringify({ backerId, backerType: 'pay_per_play', percentage: req.pct, markup: pkg.markup }) }).then((r) => r.json()).catch(() => null);
        agreementId = a && (a.id || (a.agreement && a.agreement.id)) || null;
      }
    }
    await fetch(`${API_URL}/staking/package-requests/${req.id}`, { method: 'PUT', headers: hdr(token), body: JSON.stringify({ status, agreementId }) }).catch(() => {});
    if (toast) toast.success(status === 'accepted' ? `${req.name}'s ${req.pct}% is an agreement in the series` : 'Declined');
    load();
  };
  return (
    <section className="pk-panel">
      <div className="pk-head"><span className="pk-title">Packages</span>
        {!making && <button type="button" className="btn btn-primary ctl pk-btn snap-g" onClick={() => setMaking(true)}><span>+ Package</span></button>}
      </div>
      {/* What a package is, while there is none (owner, 2026-11-30: the section was a lone button over empty space). */}
      {!making && list && list.length === 0 && (
        <p className="mi-note pk-empty">Sell pieces of a series with one link: pick the series, set the share and the markup, and send it. Backers ask for a piece there, and you accept or decline.</p>
      )}
      {making && (
        <div className="pk-form">
          <select value={f.seriesId} onChange={(e) => setF({ ...f, seriesId: e.target.value })} aria-label="Series">
            <option value="">Choose the series</option>
            {(series || []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          <div className="pk-two">
            <label><span>For sale, %</span><input inputMode="decimal" value={f.pct} onChange={(e) => setF({ ...f, pct: e.target.value })} /></label>
            <label><span>Markup</span><input inputMode="decimal" value={f.markup} onChange={(e) => setF({ ...f, markup: e.target.value })} /></label>
          </div>
          <p className="mi-note">{s ? `${events.length} saved event${events.length === 1 ? '' : 's'} in its dates · ${money(total)} in buy-ins · 1% costs ${money(one)}` : 'The series’ dates choose the events from My Schedule.'}</p>
          <input placeholder="A line for backers (optional): PLO and HORSE only" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          <p className="mi-note">The page lists the events and the price; anyone can ask for a share, and you accept or decline. Payment is between you, outside the app.</p>
          <div className="mi-btns">
            <button type="button" className="btn btn-ghost ctl mi-btn" onClick={() => setMaking(false)}><span>Cancel</span></button>
            <button type="button" className="btn btn-primary ctl mi-btn" disabled={!s || !events.length} onClick={make}><span>Make the link</span></button>
          </div>
        </div>
      )}
      {(list || []).map((p) => (
        <div key={p.id} className="pk-card">
          <div className="pk-line"><b>{`Selling ${p.pct}%`}</b><span>{`1% ${money(p.onePct)}`}</span></div>
          <div className="gw-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, Math.round((p.sold / p.pct) * 100))}%`, background: 'var(--brand)' }} /></div>
          <div className="pk-line"><span>{`${p.sold}% sold`}</span>
            <button type="button" className="tq-mark" onClick={() => navigator.clipboard.writeText(p.url).then(() => toast && toast.success('Link copied'), () => {})}><span>Copy link</span></button>
          </div>
          {groups.length > 0 && !p.closed && (
            <select className="pk-share" value="" aria-label="Share this package to a group" onChange={(e) => shareTo(p, e.target.value)}>
              <option value="">Share to a group</option>
              {groups.map((g) => <option key={g.id} value={String(g.id)}>{g.name}</option>)}
            </select>
          )}
          {p.requests.filter((r) => r.status === 'new').map((r) => (
            <div key={r.id} className="tk-row">
              <span className="tk-main"><b>{`${r.name} · ${r.pct}%`}</b><span>{[r.contact, r.note].filter(Boolean).join(' · ')}</span></span>
              <span className="tk-acts">
                <button type="button" className="tq-mark" onClick={() => decide(p, r, 'accepted')}><span>Accept</span></button>
                <button type="button" className="tq-mark" onClick={() => decide(p, r, 'declined')}><span>Decline</span></button>
              </span>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

