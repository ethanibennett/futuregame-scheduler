import React, { useMemo } from 'react';
import { fmtSignedCents } from '../utils/backer-page.js';
import { formatBuyin, formatChips, parseServerStamp } from '../utils/utils.js';
import { fmtClock, clockFieldLabel, liveView } from '../utils/live-clocks.js';
import { shareOrDownloadBlob } from '../utils/export.js';

/* The backer page's Features (2026-11-11): what is coming up in this backer's action (21), a statement to
   keep (22) and, while a run in their action is live, its chips (23). The first and last appear only
   where the player turned them on for this backer; the statement is built here from the feed the page
   already has, so the server is unchanged by it. */

const day = (d) => new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

export function ComingUpCard({ up }) {
  if (!up || (!up.inAction.length && !up.outside)) return null;
  return (
    <section className="bx-card" aria-label="Coming up this week">
      <div className="bx-label">{`Coming up this week · ${up.inAction.length}`}</div>
      {up.inAction.map((e, i) => (
        <div key={i} className="bx-row">
          <span className="bx-main">
            <span className="bx-name">{e.name}</span>
            <span className="bx-meta">{[e.room, `${day(e.date)}${e.time ? ' ' + e.time : ''}`, formatBuyin(e.buyin, e.currency && e.currency !== 'USD' ? e.currency : '')].filter(Boolean).join(' · ')}</span>
          </span>
          <span className="bx-yours">{`Yours · ${e.pct}%${e.format ? ' of ' + e.format : ''}`}</span>
        </div>
      ))}
      {up.outside > 0 && <div className="bx-foot">{`${up.outside} more event${up.outside === 1 ? '' : 's'} this week outside your action`}</div>}
    </section>
  );
}

/* MTT series action (owner, 2026-11-29: "up next lists on mtt backer pages", on "the existing backer page"): one
   card a series the backer is in, from GET /api/backer/:token/series (lib/backer-series.js): their action, what is up
   next and in play, the results so far with their share, and where it stands, all the settlement sheet's figures. */
export function SeriesCards({ data, player = 'The player', Live = null, clocks = {} }) {
  if (!data || !Array.isArray(data.series) || !data.series.length) return null;
  return data.series.map((s) => <SeriesCard key={s.id} s={s} player={player} Live={Live} clocks={clocks} />);
}

/* The clock row a Schedule card carries for a running event (CalendarEventRow ClockRow, the same classes), with the
   player's stack on the right (owner, 2026-11-30: "Show the clock data like normal, with the current stack on the
   right"). The room's clock where it answers; else the blinds and the field from the player's last update. The stack
   only where the player turned the sweat on for this link. */
function LiveClock({ clock, live, regOver = false }) {
  const c = clock && (clock.state === 'running' || clock.state === 'paused') ? clock : null;
  const sb = c ? c.sb : live && live.sb;
  const bb = c ? c.bb : live && live.bb;
  const ante = c ? c.ante : live && live.ante;
  const blinds = c && c.onBreak ? 'Break' : sb && bb ? `${formatChips(sb)}/${formatChips(bb)}${ante ? '/' + formatChips(ante) : ''}` : null;
  // Players left only once registration is over, as the Schedule card's row (clockFieldLabel's regOver).
  const field = c ? clockFieldLabel(c, regOver) : live && live.entries ? clockFieldLabel({ entries: live.entries }) : null;
  const stack = live && live.stack ? formatChips(live.stack) : null;
  if (!c && !blinds && !field && !stack) return null;
  // The Schedule card's row as it is (its 23g grid), the stack beside it on the card's right edge.
  return (
    <div className="bx-clock">
      <div className="cal-live-row" title={c ? 'Live tournament clock' : 'From the last update'}>
        <span className="cal-live-level">{c ? `Level ${c.level}` : ''}</span>
        <span className="cal-clock-pt blinds">{blinds || ''}</span>
        <span className="cal-live-time">{c ? (c.state === 'paused' ? 'Paused' : fmtClock(c.remaining)) : ''}</span>
        {field && <span className="cal-live-field">{field}</span>}
      </div>
      {stack && <span className="bx-clock-stack" title="Stack at the last update">{stack}</span>}
    </div>
  );
}

/* Where the series stands, as a graphic at the top of the Results pane (owner, 2026-11-30: "Make this into a graphic
   at the top of the results section"): what is owed in the display face, then what the pieces cost so far and what
   came back as two bars on one scale. */
function StandingGraphic({ st, standing, money }) {
  const pieces = Number(st && st.pieces) || 0;
  const back = Number(st && st.back) || 0;
  const max = Math.max(pieces, back) || 1;
  const bar = (label, v, cls) => (
    <div className={'bx-bar-row ' + cls}>
      <span className="bx-bar-label">{label}</span>
      <span className="bx-bar" aria-hidden="true"><i style={{ width: `${(v / max) * 100}%` }} /></span>
      <span className="bx-bar-value">{money(v)}</span>
    </div>
  );
  return (
    <div className="bx-standing">
      {standing && <div className="bx-standing-head">{standing}</div>}
      {pieces > 0 && bar('Your pieces', pieces, 'is-cost')}
      {pieces > 0 && bar('Back so far', back, 'is-back')}
    </div>
  );
}

/* An event's start as an instant, for "since" on a card with no live update yet (the room's own clock time). */
function startOf(e) {
  const m = /^(\d{1,2}):(\d{2})\s*([AP]M)$/i.exec(String(e.time || '').trim());
  const [y, mo, d] = String(e.date || '').slice(0, 10).split('-').map(Number);
  if (!y || !mo || !d) return null;
  const h = m ? (Number(m[1]) % 12) + (/p/i.test(m[3]) ? 12 : 0) : 12;
  return new Date(y, mo - 1, d, h, m ? Number(m[2]) : 0).toISOString();
}

/* One series in three panes (owner, 2026-11-30: "separate live from upcoming from results in discrete panes"): its
   heading, then Live, each event in play as the Playing now card a live cash game gets ("Show a live event the same
   way we show a live cash game"; Live is BackerPage's LiveBeacon), then Up next, then the Results with where the series
   stands. */
function SeriesCard({ s, player, Live, clocks }) {
  const cur = s.currency && s.currency !== 'USD' ? s.currency : '';
  const money = (v) => formatBuyin(Math.round(Math.abs(Number(v) || 0)), cur);
  const dates = [s.start && day(s.start), s.end && day(s.end)].filter(Boolean).join(' – ');
  const action = s.type || `${s.pct}%${s.markup && s.markup !== 1 ? ` at ${s.markup} markup` : ''}`;
  const st = s.standing;
  const owed = st ? Math.round(Number(st.owedToYou) || 0) : 0;
  const standing = !st ? null
    : st.settled ? (owed === 0 ? 'Settled, even' : `Settled: ${owed > 0 ? `${player} paid you` : `you paid ${player}`} ${money(owed)}${st.paid ? '' : ' (not marked paid yet)'}`)
      : owed === 0 ? 'Even so far' : owed > 0 ? `So far ${player} owes you ${money(owed)}` : `So far you owe ${player} ${money(owed)}`;
  // A row's room only where it says more than the series' heading (owner, 2026-11-30: every line repeated the series),
  // and the event's number first, as a player names a WSOP event.
  const roomOf = (e) => (e.room && e.room !== s.series && e.room !== s.room ? e.room : null);
  const numOf = (e) => (e.num ? `Event #${e.num}` : null);
  const row = (e, i, yours) => (
    <div key={i} className="bx-row">
      <span className="bx-main">
        <span className="bx-name">{e.name}</span>
        <span className="bx-meta">{[numOf(e), roomOf(e), `${day(e.date)}${e.time ? ' ' + e.time : ''}`, e.buyin ? formatBuyin(e.buyin, cur) : null].filter(Boolean).join(' · ')}</span>
      </span>
      {yours && <span className="bx-yours">{yours}</span>}
    </div>
  );
  // Registration over: by the room's clock where it gives the time, else by the player's last update.
  const regOverOf = (l, c) => !!((c && c.regEndsAt && Date.parse(c.regEndsAt) <= Date.now()) || (l && l.regClosed));
  // Against the money: the final table from the player's last update; then, once registration is over, the room's
  // players left against its places paid (owner, 2026-11-30: "Post registration they will typically show payout
  // information which shows the number of places paid"); else what the player's update says.
  const moneyOf = (l, c) => {
    if (l && l.finalTable) return { text: `Final table${l.placesLeft ? ` · ${l.placesLeft} left` : ''}`, itm: true };
    if (c && regOverOf(l, c) && c.placesPaid > 0 && c.playersLeft > 0) {
      const away = c.playersLeft - c.placesPaid;
      if (away <= 0) return { text: 'In the money', itm: true };
      return { text: away === 1 ? 'On the bubble' : `${away.toLocaleString('en-US')} from the money`, itm: false };
    }
    if (!l) return null;
    if (l.itm) return { text: 'In the money', itm: true };
    if (l.bubble > 0) return { text: l.bubble === 1 ? 'On the bubble' : `${l.bubble.toLocaleString('en-US')} from the money`, itm: false };
    return null;
  };
  // The Playing now card as a Schedule card: the event as the title, its number (or a room the heading does not name)
  // as the stage line under it, and the clock row at its foot (owner, 2026-11-30: "Space the live event card the way
  // we ordinarily would space a schedule card").
  const liveCard = (e, i) => {
    const l = e.live || null;
    // The room's clock as the app reads it (its remaining time aged since it was heard).
    const c = liveView(clocks && clocks[e.id]);
    const since = l && l.since ? parseServerStamp(l.since) : NaN;
    const shown = {
      kind: 'tournament', title: e.name, stage: numOf(e) || roomOf(e), room: e.room || s.room,
      since: Number.isFinite(since) ? new Date(since).toISOString() : startOf(e),
      state: l && l.bagged ? 'Bagged' : 'Playing now',
      money: moneyOf(l, c),
    };
    return Live ? <Live key={i} live={shown}><LiveClock clock={c} live={l} regOver={regOverOf(l, c)} /></Live> : row(e, i);
  };
  const empty = !s.inPlay.length && !s.upNext.length && !s.results.length;
  return (
    <section className="bx-series" aria-label={`Your action in ${s.series}`}>
      <div className="bx-series-head">
        <h3 className="bx-series-name">{s.series}</h3>
        <div className="bx-meta">{[s.room, dates, `Your action: ${action}`].filter(Boolean).join(' · ')}</div>
      </div>
      {s.inPlay.length > 0 && (
        <div className="bx-pane" aria-label="Live">
          <div className="bx-label">Live</div>
          {s.inPlay.map(liveCard)}
        </div>
      )}
      {s.upNext.length > 0 && (
        <div className="bx-pane" aria-label="Up next">
          <div className="bx-label">{`Up next · ${s.upNext.length}`}</div>
          <div className="bx-card">{s.upNext.map((e, i) => row(e, `u${i}`, e.pct != null ? `Yours · ${e.pct}%` : null))}</div>
        </div>
      )}
      {(s.results.length > 0 || (st && st.pieces > 0)) && (
        <div className="bx-pane" aria-label="Results">
          <div className="bx-label">{`Results · ${s.results.length}`}</div>
          <div className="bx-card">
            {st && <StandingGraphic st={st} standing={standing} money={money} />}
            {s.results.map((r, i) => (
              <div key={`r${i}`} className="bx-row">
                <span className="bx-main">
                  <span className="bx-name">{r.name}</span>
                  <span className="bx-meta">{[numOf(r), r.date && day(r.date), r.result === 'cashed' ? `Cashed ${money(r.cash)}` : 'Busted'].filter(Boolean).join(' · ')}</span>
                </span>
                {r.share != null && <span className="bx-yours">{r.share ? `Yours ${money(r.share)}` : 'Yours $0'}</span>}
              </div>
            ))}
          </div>
        </div>
      )}
      {empty && <div className="bx-card"><div className="bx-meta">No events in it on the schedule yet.</div></div>}
      {empty && standing && <div className="bx-foot">{standing}</div>}
    </section>
  );
}

/* An event in play, from the player's latest live update (lib/backer-series.js liveOf): bagged or the blinds, the
   field and when it was posted; the chips (and big blinds) only where the player turned the sweat on. */
const count = (v) => Number(v).toLocaleString('en-US');
export function liveLine(l, { state = true } = {}) {
  const chips = l.stack ? `${count(l.stack)} chips${l.bb ? ` (${Math.round(l.stack / l.bb)} BB)` : ''}` : null;
  const blinds = l.sb && l.bb ? `Blinds ${count(l.sb)}/${count(l.bb)}${l.ante ? `/${count(l.ante)}` : ''}` : null;   // small/big/ante, as a structure sheet writes it
  const ms = l.at ? parseServerStamp(l.at) : NaN;   // milliseconds (a server stamp is UTC)
  const when = Number.isFinite(ms) ? `updated ${new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : null;
  return [state ? (l.bagged ? 'Bagged' : 'Playing') : null, chips, l.bagged ? null : blinds, l.entries ? `${count(l.entries)} entries` : null, when].filter(Boolean).join(' · ');
}

const csvCell = (v) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const dollars = (c) => (Math.round(Number(c) || 0) / 100).toFixed(2);

/** The rows of the statement: sessions and payments in date order, with the running total. */
export function statementRows(feed) {
  const events = Array.isArray(feed && feed.events) ? feed.events : [];
  const pays = Array.isArray(feed && feed.payments) ? feed.payments : [];
  const items = [
    ...events.map((e) => ({ date: String(e.date || '').slice(0, 10), kind: 'Session', what: [e.game, e.venue].filter(Boolean).join(' · '), pct: e.pct, resultCents: e.sessionResultCents, cents: Number(e.shareCents) || 0 })),
    // A payment's amount is from the player's side (+ = the player paid): on the backer's balance it is the other sign.
    ...pays.map((p) => ({ date: String(p.date || p.at || '').slice(0, 10), kind: p.kind === 'part' ? 'Partial payment' : p.kind === 'payout' ? 'Payout' : 'Settled', what: '', pct: null, resultCents: null, cents: -(Number(p.amountCents) || 0) })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  let run = Number(feed && feed.openingCents) || 0;
  return { opening: run, rows: items.map((it) => { run += it.cents; return { ...it, runCents: run }; }), closing: run };
}

export function StatementCard({ feed, name }) {
  const st = useMemo(() => statementRows(feed), [feed]);
  if (!feed || !st.rows.length) return null;
  const year = new Date().getFullYear();
  const shares = st.rows.filter((r) => r.kind === 'Session');
  const paid = st.rows.filter((r) => r.kind !== 'Session').reduce((a, r) => a + r.cents, 0);
  const csv = () => {
    const lines = [['Date', 'Kind', 'Session', 'Your %', 'Session result', 'Your share or payment', 'Running total'].join(',')];
    if (st.opening) lines.push(['', 'Opening balance', '', '', '', dollars(st.opening), dollars(st.opening)].map(csvCell).join(','));
    for (const r of st.rows) lines.push([r.date, r.kind, r.what, r.pct == null ? '' : r.pct, r.resultCents == null ? '' : dollars(r.resultCents), dollars(r.cents), dollars(r.runCents)].map(csvCell).join(','));
    lines.push('', csvCell(`The player's own record, not an audited statement. ${feed.events && feed.events.length >= 200 ? 'The newest 200 sessions; older ones are in the opening balance.' : ''}`));
    const blob = new Blob(['﻿' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
    shareOrDownloadBlob(blob, `statement-${year}.csv`, 'text/csv', { mode: 'download' });
  };
  const pdf = async () => {
    const { default: jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    doc.setFontSize(14);
    doc.text(`Statement · ${name || 'Backer'} · ${year}`, 14, 16);
    doc.setFontSize(9);
    doc.text('From the player’s own records in futurega.me; not an audited statement.', 14, 22);
    autoTable(doc, {
      startY: 27, styles: { fontSize: 8 }, headStyles: { fillColor: [40, 40, 40] },
      head: [['Date', 'Kind', 'Session', '%', 'Share / payment', 'Running total']],
      body: [
        ...(st.opening ? [['', 'Opening balance', '', '', fmtSignedCents(st.opening), fmtSignedCents(st.opening)]] : []),
        ...st.rows.map((r) => [r.date, r.kind, r.what, r.pct == null ? '' : `${r.pct}%`, fmtSignedCents(r.cents), fmtSignedCents(r.runCents)]),
      ],
    });
    const blob = doc.output('blob');
    shareOrDownloadBlob(blob, `statement-${year}.pdf`, 'application/pdf', { mode: 'download' });
  };
  return (
    <section className="bx-card" aria-label="Statement">
      <div className="bx-label">{`Statement · ${year} so far`}</div>
      {st.opening !== 0 && <div className="bx-line"><span>Opening balance</span><b>{fmtSignedCents(st.opening)}</b></div>}
      <div className="bx-line"><span>{`Shares · ${shares.length}`}</span><b>{fmtSignedCents(shares.reduce((a, r) => a + r.cents, 0))}</b></div>
      {paid !== 0 && <div className="bx-line"><span>Payments settled</span><b>{fmtSignedCents(paid)}</b></div>}
      <div className="bx-line is-total"><span>Running total</span><b>{fmtSignedCents(st.closing)}</b></div>
      <div className="bx-btns">
        <button type="button" className="btn btn-ghost ctl bx-btn" onClick={csv}><span>Download CSV</span></button>
        <button type="button" className="btn btn-ghost ctl bx-btn" onClick={pdf}><span>Printable PDF</span></button>
      </div>
      <div className="bx-foot">The full-year statement is ready on January 1.</div>
    </section>
  );
}

/** The run's chips (23): "36,200 · 90 BB", the level's blinds and entries, and the stack line. */
export function SweatBlock({ sweat }) {
  if (!sweat) return null;
  const pts = sweat.points || [];
  const W = 100, H = 24;
  const max = Math.max(sweat.startingStack || 0, ...pts.map((p) => p.stack)) || 1;
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${(pts.length === 1 ? W : (i / (pts.length - 1)) * W).toFixed(2)} ${(H - (p.stack / max) * H).toFixed(2)}`).join(' ');
  const sY = sweat.startingStack ? (H - (sweat.startingStack / max) * H).toFixed(2) : null;
  const bbs = sweat.bb ? Math.round(sweat.stack / sweat.bb) : null;
  return (
    <div className="bx-sweat">
      <div className="bx-sweat-line">
        <b>{`${Number(sweat.stack).toLocaleString('en-US')}${bbs ? ` · ${bbs} BB` : ''}`}</b>
        <span>{[sweat.bb ? `${Number(sweat.sb || sweat.bb / 2).toLocaleString('en-US')}/${Number(sweat.bb).toLocaleString('en-US')}` : null, sweat.entries ? `${Number(sweat.entries).toLocaleString('en-US')} entries` : null].filter(Boolean).join(' · ')}</span>
      </div>
      {pts.length > 1 && (
        <svg className="bx-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          {sY && <line x1="0" x2={W} y1={sY} y2={sY} className="bx-spark-start" />}
          <path d={path} className="bx-spark-line" />
        </svg>
      )}
    </div>
  );
}
