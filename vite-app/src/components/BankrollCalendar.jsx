import React, { useMemo, useState } from 'react';
import Icon from './Icon.jsx';
import {
  dayNets, monthGrid, monthSpan, openingMonth, shiftMonth, cellMoney, monthTitle, shortDay,
} from '../utils/bankroll-calendar.js';
import './bankroll-calendar.css';

/**
 * The Overview's calendar (docs/catalogues/bankroll-standard 28): a month at a time, each played day
 * coloured by its result (green up, red down, stronger with the size of the day against the month's
 * biggest), its figure in the cell. ‹ and › walk the months from the first played to today; a played
 * day opens its results under the grid. Every figure is the ledger's display currency (amount_display),
 * from the same rows as the graph and the tables, so a month's total is the By month table's games.
 * Arithmetic: utils/bankroll-calendar.js (tested).
 */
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

  return (
    <section className={'bd-section bd-cal' + (busy ? ' is-busy' : '')} aria-labelledby="bd-cal-h" aria-busy={busy ? 'true' : undefined}>
      <h3 className="an-cell an-sec" id="bd-cal-h">Calendar</h3>
      <div className="bd-cal-nav">
        <button type="button" className="bk-btn ctl bd-cal-step" onClick={() => go(-1)} disabled={key <= span.first} aria-label="Previous month">
          <Icon.chevronLeft />
        </button>
        <div className="bd-cal-title">
          <span className="an-cell an-td an-clip">{monthTitle(key)}</span>
          <span className={'an-cell an-note an-clip' + (g.total > 0 ? ' an-pos' : g.total < 0 ? ' an-neg' : '')}>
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
              const tone = !c.played ? '' : c.net > 0 ? ' is-up' : c.net < 0 ? ' is-down' : ' is-even';
              const cls = 'bd-cal-cell' + tone + (c.played ? ' is-l' + c.level : '') + (c.date === today ? ' is-today' : '') + (picked === c.date ? ' is-picked' : '');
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
