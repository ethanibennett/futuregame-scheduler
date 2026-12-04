import React, { useMemo, useState } from 'react';
import Icon from './Icon.jsx';
import {
  dayNets, monthGrid, monthSpan, openingMonth, shiftMonth, cellMoney, monthTitle, shortDay, yearGrid, monthShort,
} from '../utils/bankroll-calendar.js';
import { Segmented } from './BankrollOverview.jsx';
import { within, overviewStats } from '../utils/bankroll-ledger.js';
import { seasonCard } from '../utils/session-card.js';
import { moneyHidden } from '../utils/hide-money.js';
import { cssColorHex } from '../utils/live-activity.js';
import './bankroll-calendar.css';

/**
 * The Overview's calendar (docs/catalogues/bankroll-standard 28): Month, each played day coloured by its
 * result (green up, red down, stronger with the size of the day against the month's biggest), its figure
 * in the cell, ‹ and › walking the months from the first played to today, a played day opening its
 * results under the grid; or Year, the twelve months as squares on the year's own scale, a month opening
 * as Month. Every figure is the ledger's display currency (amount_display),
 * from the same rows as the graph and the tables, so a month's total is the By month table's games.
 * Arithmetic: utils/bankroll-calendar.js (tested).
 */
const store = {
  get(k, d, ok) { try { const v = localStorage.getItem(k); return ok(v) ? v : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const VIEWS = [['month', 'Month'], ['year', 'Year']];
const toneOf = (c) => (!c.played ? '' : c.net > 0 ? ' is-up' : c.net < 0 ? ' is-down' : ' is-even') + (c.played ? ' is-l' + c.level : '');
const WEEKDAYS = [['S', 'Sunday'], ['M', 'Monday'], ['T', 'Tuesday'], ['W', 'Wednesday'], ['T', 'Thursday'], ['F', 'Friday'], ['S', 'Saturday']];

export default function BankrollCalendar({ entries, today, cfg, signed, fmtDate, busy }) {
  const days = useMemo(() => dayNets(entries), [entries]);
  const span = useMemo(() => monthSpan(days, today), [days, today]);
  const [month, setMonth] = useState(() => openingMonth(days, today));
  const [picked, setPicked] = useState(null);
  // A bankroll switched under it may not reach the month on screen: keep it in the span.
  const key = month < span.first ? span.first : month > span.last ? span.last : month;
  const g = useMemo(() => monthGrid(key, days), [key, days]);
  const go = (delta) => { setMonth(shiftMonth(key, delta)); setPicked(null); };
  const sel = picked && picked.startsWith(key) ? days.get(picked) : null;
  const money = (v) => cellMoney(v, cfg);
  const [view, setViewState] = useState(() => store.get('bankrollCalView', 'month', (v) => v === 'month' || v === 'year'));
  const setView = (v) => { setViewState(v); store.set('bankrollCalView', v); };
  const [yearPicked, setYear] = useState(null);
  const yFirst = Number(span.first.slice(0, 4)), yLast = Number(span.last.slice(0, 4));
  const year = Math.min(yLast, Math.max(yFirst, yearPicked == null ? Number(key.slice(0, 4)) : yearPicked));
  const y = useMemo(() => (view === 'year' ? yearGrid(year, days) : null), [view, year, days]);
  const tone = (v) => (v > 0 ? ' an-pos' : v < 0 ? ' an-neg' : '');
  // The season card (bankroll catalogue 37): the year on screen as one image, in the session card's look,
  // Hide money respected (utils/session-card.js seasonCard).
  const [sharing, setSharing] = useState(false);
  const shareYear = async () => {
    setSharing(true);
    try {
      const { drawSessionCard, ensureExportFonts, shareOrDownloadCanvas } = await import('../utils/export.js');
      await ensureExportFonts();
      const rows = within(entries, { from: `${year}-01-01`, to: `${year}-12-31` });
      const data = seasonCard(year, overviewStats(rows), days, {
        hidden: moneyHidden(),
        band: { color: cssColorHex('var(--brand)') || '#3cc8e0' },
        signed, money: signed,
        perHour: (v) => `${signed(v)}/h`,
        hours: (h) => (h >= 100 ? Math.round(h).toLocaleString('en-US') : String(Math.round(h * 10) / 10)) + 'h',
        pct: (r) => `${Math.round(r * 100)}%`,
        day: shortDay,
      });
      const canvas = document.createElement('canvas');
      canvas.width = 1080; canvas.height = 1350;
      drawSessionCard(canvas.getContext('2d'), 1080, 1350, data);
      await shareOrDownloadCanvas(canvas, `season-${year}.png`);
    } finally { setSharing(false); }
  };

  const head = (
    <div className="bd-cal-head">
      <h3 className="an-cell an-sec" id="bd-cal-h">Calendar</h3>
      <Segmented className="bd-mode bd-cal-mode" label="Calendar" options={VIEWS} value={view}
        onChange={(v) => { if (v === 'year') setYear(Number(key.slice(0, 4))); setView(v); }} />
    </div>
  );

  if (view === 'year') {
    const played = y.months.filter((m) => m.played);
    const best = played.reduce((b, m) => (m.total > 0 && (!b || m.total > b.total) ? m : b), null);
    const worst = played.reduce((b, m) => (m.total < 0 && (!b || m.total < b.total) ? m : b), null);
    return (
      <section className={'bd-section bd-cal' + (busy ? ' is-busy' : '')} aria-labelledby="bd-cal-h" aria-busy={busy ? 'true' : undefined}>
        {head}
        <div className="bd-cal-nav">
          <button type="button" className="bk-btn ctl bd-cal-step" onClick={() => setYear(year - 1)} disabled={year <= yFirst} aria-label="Previous year">
            <Icon.chevronLeft />
          </button>
          <div className="bd-cal-title">
            <span className="an-cell an-td an-clip">{year}</span>
            <span className={'an-cell an-note an-clip' + tone(y.total)}>
              {y.played ? `${signed(y.total)} · ${y.played} ${y.played === 1 ? 'day' : 'days'}` : 'Nothing played'}
            </span>
          </div>
          <button type="button" className="bk-btn ctl bd-cal-step" onClick={() => setYear(year + 1)} disabled={year >= yLast} aria-label="Next year">
            <Icon.chevronRight />
          </button>
        </div>
        <div className="bd-cal-year">
          {y.months.map((m) => (
            <div className="bd-cal-ym" key={m.key}>
              <span className={'an-cell an-lbl an-lbl-2 an-clip' + (m.played ? '' : ' bd-cal-quiet')}>{monthShort(m.key)}</span>
              <button type="button" className="bd-cal-mini"
                aria-label={`${monthTitle(m.key)}: ${m.played ? `${signed(m.total)}, ${m.played} ${m.played === 1 ? 'day' : 'days'} played` : 'nothing played'}`}
                onClick={() => { setMonth(m.key); setPicked(null); setView('month'); }}>
                {m.weeks.map((w, wi) => (
                  <span className="bd-cal-mrow" key={wi}>
                    {w.map((c, i) => <span key={i} className={'bd-cal-sq' + (c.inMonth ? toneOf(c) : ' is-out') + (c.date === today ? ' is-today' : '')} />)}
                  </span>
                ))}
              </button>
            </div>
          ))}
        </div>
        {y.played > 0 && (
          <p className="an-cell an-note an-clip bd-cal-sum">
            {[`${y.up} up`, `${y.down} down`, y.even ? `${y.even} even` : null,
              best ? `best ${monthShort(best.key)} ${signed(best.total)}` : null,
              worst ? `worst ${monthShort(worst.key)} ${signed(worst.total)}` : null].filter(Boolean).join(' · ')}
          </p>
        )}
        {y.played > 0 && (
          <div className="bd-actions">
            <button type="button" className="bk-btn bd-w17" onClick={shareYear} disabled={sharing} aria-busy={sharing ? 'true' : undefined}>
              <span>{sharing ? 'Making the card…' : `Share ${year}`}</span>
            </button>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className={'bd-section bd-cal' + (busy ? ' is-busy' : '')} aria-labelledby="bd-cal-h" aria-busy={busy ? 'true' : undefined}>
      {head}
      <div className="bd-cal-nav">
        <button type="button" className="bk-btn ctl bd-cal-step" onClick={() => go(-1)} disabled={key <= span.first} aria-label="Previous month">
          <Icon.chevronLeft />
        </button>
        <div className="bd-cal-title">
          <span className="an-cell an-td an-clip">{monthTitle(key)}</span>
          <span className={'an-cell an-note an-clip' + tone(g.total)}>
            {g.played ? `${signed(g.total)} · ${g.played} ${g.played === 1 ? 'day' : 'days'}` : 'Nothing played'}
          </span>
        </div>
        <button type="button" className="bk-btn ctl bd-cal-step" onClick={() => go(1)} disabled={key >= span.last} aria-label="Next month">
          <Icon.chevronRight />
        </button>
      </div>
      <div className="bd-cal-grid" role="grid" aria-label={'Results, ' + monthTitle(key)}>
        <div className="bd-cal-row" role="row">
          {WEEKDAYS.map(([s, long], i) => <span key={i} role="columnheader" aria-label={long} className="an-cell an-lbl an-lbl-2 bd-cal-wd">{s}</span>)}
        </div>
        {g.weeks.map((w, wi) => (
          <div className="bd-cal-row" role="row" key={wi}>
            {w.map((c, i) => {
              if (!c.inMonth) return <span key={i} role="gridcell" className="bd-cal-cell is-out" />;
              const cls = 'bd-cal-cell' + toneOf(c) + (c.date === today ? ' is-today' : '') + (picked === c.date ? ' is-picked' : '');
              const label = fmtDate(c.date) + (c.played ? `: ${signed(c.net)}, ${c.n} ${c.n === 1 ? 'result' : 'results'}` : ', nothing played');
              return c.played ? (
                <button key={i} type="button" role="gridcell" className={cls + ' ctl'} aria-label={label} aria-pressed={picked === c.date}
                  onClick={() => setPicked(picked === c.date ? null : c.date)}>
                  <span className="bd-cal-day" aria-hidden="true">{c.day}</span>
                  <span className="bd-cal-fig" aria-hidden="true">{money(c.net)}</span>
                </button>
              ) : (
                <span key={i} role="gridcell" className={cls} aria-label={label}>
                  <span className="bd-cal-day" aria-hidden="true">{c.day}</span>
                  <span className="bd-cal-fig is-none" aria-hidden="true">{' '}</span>
                </span>
              );
            })}
          </div>
        ))}
      </div>
      {g.played > 0 && (
        <p className="an-cell an-note an-clip bd-cal-sum">
          {[`${g.up} up`, `${g.down} down`, g.even ? `${g.even} even` : null,
            g.best ? `best ${shortDay(g.best.date)} ${signed(g.best.net)}` : null,
            g.worst ? `worst ${shortDay(g.worst.date)} ${signed(g.worst.net)}` : null].filter(Boolean).join(' · ')}
        </p>
      )}
      {sel && (
        <ul className="bd-recent bd-cal-list" aria-label={'Results on ' + fmtDate(picked)}>
          {sel.entries.map((e) => (
            <li key={e.source + ':' + e.ref.id} className="bd-recent-row">
              <div className="bd-recent-l">
                <span className="an-cell bd-recent-name an-clip" title={e.label}>{String(e.label || '').replace(/^Cash /, '')}</span>
                <span className="an-cell an-note an-clip">
                  {e.source === 'cash-sessions'
                    ? `Cash${Number(e.hours) > 0 ? ' · ' + (Math.round(Number(e.hours) * 10) / 10) + ' h' : ''}`
                    : `Tournament${Number(e.units) > 1 ? ` · ${e.units} bullets` : ''}`}
                </span>
              </div>
              <div className="bd-recent-r an-num">
                <span className={'an-cell bd-recent-amt an-clip' + (e.amount_display > 0 ? ' an-pos' : e.amount_display < 0 ? ' an-neg' : '')}>{signed(e.amount_display)}</span>
                <span className="an-cell an-note an-clip">{fmtDate(e.date)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
