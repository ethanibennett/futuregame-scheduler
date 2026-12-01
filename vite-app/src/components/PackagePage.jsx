import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import GridOverlay from './GridOverlay.jsx';
import useThemeChoice from '../hooks/useThemeChoice.js';
import { API_URL } from '../utils/api.js';
import { TopBar, deviceIsAppAdmin, useDeviceContrast, useScrollbarAllowance, useWide } from './BackerPage.jsx';
import { packageMoney as money, packageDay as day, packageView, QUICK_PCTS } from '../utils/package-page.js';
import './analytics.css';
import './backer-page.css';
import './package-page.css';

/* The page a package link opens, futurega.me/p/<token> (Features 20; owner, 2026-11-30: "let's give this page another
   pass"). A backer's first sight of the player's action, so it is the backer page's own: its shell, top bar (the
   wordmark over "action", the theme button) and hero, the player's name as the heading. Then the offer in figures
   (what is for sale, what 1% costs, the markup, what is left) and how the price is made, the events with their days,
   and the request, labelled, priced as it is typed. A record, never a payment: the page says so where it is sent.
   The arithmetic and wording: utils/package-page.js (tested). Server: lib/staking/packages.js. */

export default function PackagePage({ token }) {
  const wide = useWide();
  useDeviceContrast();
  const theme = useThemeChoice({ followDevice: true, admin: deviceIsAppAdmin() });
  const shellRef = useRef(null);
  useScrollbarAllowance(shellRef);
  const isAdmin = useMemo(deviceIsAppAdmin, []);
  const forcedGrid = useMemo(() => { try { return new URLSearchParams(window.location.search).get('gridOverlay') === '1'; } catch { return false; } }, []);
  const [adminGrid, setAdminGrid] = useState(() => { try { return localStorage.getItem('gridOverlay') === 'on'; } catch { return false; } });
  const toggleGrid = () => setAdminGrid((g) => { const next = !g; try { localStorage.setItem('gridOverlay', next ? 'on' : 'off'); } catch { /* private mode */ } return next; });

  const [pkg, setPkg] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    fetch(`${API_URL}/package/${encodeURIComponent(token)}`, { cache: 'no-store' })
      .then((r) => { if (r.status === 404) throw new Error('gone'); if (!r.ok) throw new Error('down'); return r.json(); })
      .then(setPkg)
      .catch((e) => setFailed(e && e.message === 'gone' ? 'gone' : true));
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const v = useMemo(() => (pkg ? packageView(pkg) : null), [pkg]);
  useEffect(() => {
    document.title = v ? `${v.player}${v.series ? ` · ${v.series}` : ''} · futurega.me` : 'Action · futurega.me';
  }, [v]);

  // chip: the percent came from a quick pick, so the box for any other figure stays empty.
  const [f, setF] = useState({ name: '', contact: '', pct: '', chip: false, note: '' });
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState('');
  const [sent, setSent] = useState(null);
  const pct = Math.round(Number(String(f.pct).replace('%', '').trim()) * 100) / 100;
  const pctOk = v && pct > 0 && pct <= v.left;
  const ready = !!(f.name.trim() && f.contact.trim() && pctOk);
  const ask = async () => {
    if (!ready || sending) return;
    setSending(true); setErr('');
    const r = await fetch(`${API_URL}/package/${encodeURIComponent(token)}/request`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: f.name, contact: f.contact, note: f.note, pct }),
    }).catch(() => null);
    const d = r && (await r.json().catch(() => ({})));
    setSending(false);
    if (!r || !r.ok) { setErr((d && d.error) || 'Not sent: check your connection and try again'); return; }
    setSent({ pct, contact: f.contact.trim() });
  };

  let body = null;
  if (failed === 'gone') {
    body = (
      <section className="bp-message" aria-live="polite">
        <h2 className="an-cell bp-message-title">This link isn&rsquo;t active</h2>
        <p className="an-p">Ask the player who sent it for a new one.</p>
      </section>
    );
  } else if (failed) {
    body = (
      <section className="bp-message" aria-live="polite">
        <h2 className="an-cell bp-message-title">This page did not load</h2>
        <p className="an-p">Check your connection, then try again.</p>
        <button type="button" className="bp-retry" onClick={load}>Try again</button>
      </section>
    );
  } else if (v) {
    const pctPrice = pctOk ? money(pct * v.onePct) : null;
    // What the piece is a share of, once it is a figure the package allows: the buy-ins it covers, then the price.
    const pctLine = !f.pct ? `1% is ${money(v.onePct)}`
      : !pctOk ? `Up to ${v.left}%`
        : v.markup > 1 ? `${money((pct / 100) * v.total)} of buy-ins, ${pctPrice} with the markup` : `${pctPrice} of buy-ins`;
    body = (
      <>
        <div className="bp-left">
        <div className="bp-hero">
          <h2 className="an-cell bp-name an-clip">{v.player}</h2>
          <p className="an-cell bp-stakes an-clip">{v.subline}</p>
        </div>

        {/* The offer: three figures, how much of it is gone, and how 1% is priced. */}
        <section className="pk-offer" aria-label="The offer">
          <div className="pk-stats">
            <div className="pk-stat"><span className="pk-stat-lbl">For sale</span><b className="pk-stat-val">{`${v.pct}%`}</b></div>
            <div className="pk-stat"><span className="pk-stat-lbl">1% costs</span><b className="pk-stat-val">{money(v.onePct)}</b></div>
            <div className="pk-stat"><span className="pk-stat-lbl">Markup</span><b className="pk-stat-val">{v.markupText}</b></div>
          </div>
          <div className="pk-sold">
            <span className="pk-sold-bar" aria-hidden="true"><i style={{ width: `${v.soldShare * 100}%` }} /></span>
            <span className={'pk-sold-text' + (v.open ? '' : ' is-closed')}>{v.soldText}</span>
          </div>
          <p className="pk-math">{v.mathText}</p>
        </section>

        {v.note && (
          <div className="pk-note">
            <div className="bx-label">{`From ${v.first}`}</div>
            <p>{v.note}</p>
          </div>
        )}
        </div>

        {/* On a desktop window the offer stays in view on the left and these take the right (backer-page.css is-wide). */}
        <div className="pk-right">

        <div className="bx-pane" aria-label="Events">
          <div className="bx-label">{`Events · ${v.events.length}`}</div>
          <div className="bx-card pk-events">
            {v.events.map((e, i) => (
              <div key={i} className="bx-row">
                <span className="bx-main">
                  <span className="bx-name">{e.name}</span>
                  <span className="bx-meta">{[day(e.date), e.time, e.bullets > 1 ? `${money(e.buyin)} × ${e.bullets}` : money(e.buyin)].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="pk-ev-total">{money(e.buyin * e.bullets)}</span>
              </div>
            ))}
            <div className="bx-line is-total"><span>{v.bulletsText}</span><b>{money(v.total)}</b></div>
          </div>
        </div>

        <div className="bx-pane" aria-label="Ask for a piece">
          <div className="bx-label">{sent ? 'Sent' : 'Ask for a piece'}</div>
          {sent ? (
            <div className="bx-card pk-sent" aria-live="polite">
              <h3 className="bx-series-name">{`${sent.pct}% for ${money(sent.pct * v.onePct)}`}</h3>
              <p className="bx-meta">{`Your request is with ${v.player}, who will reach you at ${sent.contact} to settle it. Nothing is paid here.`}</p>
            </div>
          ) : !v.open ? (
            <div className="bx-card pk-sent">
              <p className="bx-meta">{v.closed ? `${v.player} closed this package.` : 'All of it is sold.'} Ask {v.first} directly about another piece.</p>
            </div>
          ) : (
            <form className="bx-card pk-ask" onSubmit={(e) => { e.preventDefault(); ask(); }}>
              <label className="pk-field">
                <span className="pk-field-lbl">Your name</span>
                <input autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
              </label>
              <label className="pk-field">
                <span className="pk-field-lbl">{`Phone or email, for ${v.first} only`}</span>
                <input autoComplete="email" inputMode="email" value={f.contact} onChange={(e) => setF({ ...f, contact: e.target.value })} />
              </label>
              <div className="pk-field">
                <span className="pk-field-lbl" id="pk-pct-lbl">{`How much, up to ${v.left}%`}</span>
                <div className="pk-pct-row">
                  {QUICK_PCTS.filter((q) => q <= v.left).map((q) => (
                    <button key={q} type="button" className={'pk-chip ctl' + (pct === q ? ' is-on' : '')} aria-pressed={pct === q}
                      onClick={() => setF({ ...f, pct: String(q), chip: true })}><span>{`${q}%`}</span></button>
                  ))}
                  <span className="pk-pct-input">
                    <input inputMode="decimal" aria-labelledby="pk-pct-lbl" placeholder="Other" value={f.chip ? '' : f.pct}
                      onChange={(e) => setF({ ...f, pct: e.target.value, chip: false })} />
                    <span aria-hidden="true">%</span>
                  </span>
                </div>
                <span className={'pk-price' + (f.pct && !pctOk ? ' is-err' : '')} aria-live="polite">
                  {pctLine}
                </span>
              </div>
              <label className="pk-field">
                <span className="pk-field-lbl">A note, if you like</span>
                <input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
              </label>
              {err && <p className="pk-err" role="alert">{err}</p>}
              <button type="submit" className="btn btn-primary ctl pk-send" disabled={!ready || sending}>
                <span>{sending ? 'Sending' : pctOk ? `Ask for ${pct}% · ${pctPrice}` : 'Ask for a piece'}</span>
              </button>
            </form>
          )}
        </div>
        {!sent && <p className="an-p pk-foot">{`A request, not a payment: ${v.first} answers you directly, and nothing is paid through futurega.me.`}</p>}
        </div>
      </>
    );
  }

  return (
    <div className={'app-shell bp-shell pk-shell' + (wide ? ' is-wide' : '')} ref={shellRef}>
      <TopBar push={null} theme={theme} who={null} />
      <main className="content-area bp-content">{body}</main>
      {(forcedGrid || (isAdmin && adminGrid)) && <GridOverlay showReadout={false} />}
      {isAdmin && (
        <button type="button" className={'grid-dev-toggle bp-grid-toggle' + (adminGrid ? ' is-on' : '')}
          title={`${adminGrid ? 'Hide' : 'Show'} layout grid (admin)`} aria-pressed={adminGrid} onClick={toggleGrid}>#</button>
      )}
    </div>
  );
}
