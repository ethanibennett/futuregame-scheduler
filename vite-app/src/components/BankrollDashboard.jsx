import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useToast } from '../contexts/ToastContext.jsx';
import { formatCurrencyAmount, MINUS, getToday } from '../utils/utils.js';
import { BANKROLL_ALL } from '../utils/bankrolls.js';
import { portalTarget } from '../utils/grid-panel.js';
import { useHideBankrollFab } from '../hooks/useBankrollFab.js';
import { goalProgress, ledgerToCsv, fmtRule } from '../utils/bankroll-ledger.js';
import BankrollFab from './BankrollFab.jsx';
import BankrollOverview, { OverviewFrame } from './BankrollOverview.jsx';
import { FirstRun, LoadFailed } from './EmptyState.jsx';
import { SkeletonBlocks } from './SkeletonBankroll.jsx';
import BankrollImport from './BankrollImport.jsx';
import BankrollImportDashboard from './BankrollImportDashboard.jsx';
import BankrollReports from './BankrollReports.jsx';
import BankrollSessions from './BankrollSessions.jsx';
import BankrollLocations from './BankrollLocations.jsx';
import BankrollBackers from './BankrollBackers.jsx';
import TabStrip from './BankrollTabStrip.jsx';
import RecentlyDeleted from './RecentlyDeleted.jsx';
import MonthlyCopy from './MonthlyCopy.jsx';
import './analytics.css';
import './bankroll-dashboard.css';
import { takeImportNext } from '../utils/import-intent.js';

/**
 * The bankroll dashboard — BETA, app admins only (TrackingView mounts the launcher only for
 * admins; every route behind it is requireAppAdmin). A full-height sheet like AnalyticsView,
 * built on the server's combined ledger (lib/bankroll-ledger.js):
 *   Overview (BankrollOverview.jsx): balance and profit, the cumulative graph over a range, grouped
 *     statistics for tournaments, cash and the roll, and the latest sessions;
 *   Rules: the bankroll-management rule, its move up / move down signal, and risk of ruin;
 *   Backers (BankrollBackers.jsx): the owner's backers as their pages show them, read-only;
 *   Goals; Import: CSV export / import.
 * Currency: a bankroll is shown in its own currency; All is shown in USD (as the switcher).
 * Wording is descriptive: what the player's own numbers and own rule say.
 */

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
// The sheet's tabs, in order. Add a tab here and render it below; the strip (BankrollTabStrip.jsx)
// handles any count: one 35g segmented control dividing itself in whole g while every label fits
// (4 tabs 9+9+9+8g, 5 tabs 5 x 7g), else one row of whole-g pills that scrolls sideways.
const TABS = [
  ['balance', 'Overview'],
  ['sessions', 'Sessions'],
  ['locations', 'Locations'],
  ['backers', 'Backers'],
  ['reports', 'Reports'],
  ['rules', 'Rules'],
  ['goals', 'Goals'],
  ['data', 'Import'],
];

function Seg({ cols, options, value, onChange, label }) {
  return (
    <div className={cols} role="radiogroup" aria-label={label}>
      {options.map(([k, text]) => (
        <button key={String(k)} type="button" role="radio" aria-checked={value === k}
          className={'bk-seg-btn' + (value === k ? ' is-on' : '')} onClick={() => onChange(k)}>
          <span>{text}</span>
        </button>
      ))}
    </div>
  );
}

function Stat({ label, value, tone = '', note }) {
  return (
    <div className="an-stat">
      <div className="an-cell an-lbl an-lbl-2 an-clip">{label}</div>
      <div className={'an-cell an-val an-clip' + tone}>{value}</div>
      {note && <div className="an-cell an-note an-clip">{note}</div>}
    </div>
  );
}


// ── Rules ────────────────────────────────────────────────────────────────────────────────
function Rules({ guide, prefs, money, onSave, saving }) {
  const [mtt, setMtt] = useState('');
  const [cash, setCash] = useState('');
  useEffect(() => {
    setMtt(String(prefs ? prefs.rules.mtt.buyins : 100));
    setCash(String(prefs ? prefs.rules.cash.buyins : 30));
  }, [prefs]);
  const g = guide && guide.mtt;
  let signal = null;
  if (g) {
    if (g.signal === 'down') {
      signal = { cls: 'bd-down', head: 'Move down', text: g.reason === 'empty'
        ? 'The roll is at or below zero.'
        : `Your last ${g.recentN} entries averaged ${money(g.recentAvg)}, above the ${money(g.cap)} cap.` };
    } else if (g.signal === 'up') {
      signal = { cls: 'bd-up', head: 'Room to move up', text: `The ${money(g.cap)} cap reaches the ${g.nextTier.label} tier, from ${money(g.nextTier.min)}.` };
    } else if (g.signal === 'hold') {
      signal = { cls: '', head: 'Within your rule', text: `Your last ${g.recentN} entries averaged ${money(g.recentAvg)}; the cap is ${money(g.cap)}.` };
    } else {
      signal = { cls: '', head: 'No signal yet', text: `It compares your last tournament entries with the cap; ${g.recentN} so far, it needs 5.` };
    }
  }
  const custom = prefs ? prefs.custom : { mtt: false, cash: false };
  return (
    <section className="bd-section" aria-labelledby="bd-rules">
      <h3 className="an-cell an-sec" id="bd-rules">Bankroll rule</h3>
      {g && (
        <div className="an-stats">
          <Stat label="MTT max buy-in" value={money(g.cap)}
            note={`${g.buyins} buy-ins · ${fmtRule(g.buyins)} of the roll${custom.mtt ? '' : ' (default)'}`} />
          <Stat label="Cash max buy-in" value={money(guide.cash.cap)}
            note={`${guide.cash.buyins} buy-ins for a stake${custom.cash ? '' : ' (default)'}`} />
        </div>
      )}
      {/* The rule's verdict is the page's answer (Bankroll design 25): a block in the Goals' form, 2r under
          the stats. Its head says the verdict and the two figures it compares; the bar puts the cap at 80%
          of its width with a tick, the average as the fill, and what runs past the cap in --neg (an average
          far over it is clamped at the bar's end, the figure still exact). */}
      {signal && (() => {
        const avg = Number(g.recentAvg) || 0, cap = Number(g.cap) || 0;
        const bar = g.signal !== 'none' && g.reason !== 'empty' && avg > 0 && cap > 0;
        const at = (v) => Math.min(100, (v / cap) * 80);
        return (
          <div className="bd-goal bd-verdict">
            <div className="bd-goal-head bd-verdict-head">
              <span className={'an-cell an-td an-clip bd-verdict-word ' + signal.cls}>{signal.head}</span>
              <span className="an-cell an-td an-num an-clip">{bar ? `${money(avg)} average · cap ${money(cap)}` : `cap ${money(cap)}`}</span>
            </div>
            {bar && (
              <div className="bd-bar" role="img" aria-label={`Average ${money(avg)} against a cap of ${money(cap)}`}>
                <div className={'bd-bar-fill' + (g.signal === 'up' ? ' is-done' : '')} style={{ width: at(Math.min(avg, cap)).toFixed(2) + '%' }} />
                {avg > cap && <div className="bd-bar-over" style={{ left: '80%', width: (at(avg) - 80).toFixed(2) + '%' }} />}
                <div className="bd-bar-pace" style={{ left: '80%' }} />
              </div>
            )}
            <div className="an-cell an-note bd-note-3 an-clip">{signal.text}</div>
          </div>
        );
      })()}
      <div className="bk-fields bd-fields bd-block">
        <label className="bk-field">
          <span className="bk-field-label">MTT: buy-ins in the roll</span>
          <input type="number" inputMode="numeric" min="1" value={mtt} onChange={(e) => setMtt(e.target.value)} />
        </label>
        <label className="bk-field">
          <span className="bk-field-label">Cash: buy-ins in the roll</span>
          <input type="number" inputMode="numeric" min="1" value={cash} onChange={(e) => setCash(e.target.value)} />
        </label>
      </div>
      <div className="bd-actions">
        <button type="button" className="bk-btn bk-btn--brand bk-w8" disabled={saving}
          onClick={() => onSave({ rules: { mtt: { buyins: Number(mtt) }, cash: { buyins: Number(cash) } } })}><span>Save</span></button>
        <button type="button" className="bk-btn bk-w8" disabled={saving || (!custom.mtt && !custom.cash)}
          onClick={() => onSave({ reset: ['mtt', 'cash'] })}><span>Defaults</span></button>
      </div>
      <p className="an-p">
        Defaults: 100 buy-ins for tournaments (at most 1% of the roll per entry) and 30 buy-ins for a cash
        game. They are starting points, not advice; set your own. A move-down signal fires when your last
        20 entries average above the cap; move-up when the cap reaches the next buy-in tier.
      </p>
    </section>
  );
}

// ── Goals ────────────────────────────────────────────────────────────────────────────────
function Goals({ goals, entries, money, today, onSave, saving, currency }) {
  const [period, setPeriod] = useState('month');
  const [metric, setMetric] = useState('profit');
  const [target, setTarget] = useState('');
  const list = goals || [];
  const save = (next) => onSave({ goals: next });
  return (
    <section className="bd-section" aria-labelledby="bd-goals">
      <h3 className="an-cell an-sec" id="bd-goals">Goals</h3>
      {/* One empty state (Bankroll design 96): the block, its title and one sentence; the form under it is the action. */}
      {list.length === 0 && <FirstRun block icon="star" title="No goals yet" body="A goal is a monthly or yearly target for profit or for volume. Set one below." />}
      {list.map((g) => {
        const p = goalProgress(g, entries, today);
        const what = `${g.period === 'month' ? 'Monthly' : 'Yearly'} ${g.metric === 'profit' ? 'profit' : 'volume'}`;
        const fmt = (v) => (g.metric === 'profit' ? money(v) : `${Math.round(v).toLocaleString()} played`);
        const pct = Math.max(0, Math.min(1, p.fraction));
        // Where it stands (Bankroll design 24): behind its pace, the track from the fill to the tick is drawn
        // in --warn-line, the tick in --warn and the note says so; the achieved figure leads.
        const behind = p.fraction < 1 && p.elapsed < 1 && p.fraction < p.elapsed;
        const pctText = `${Math.round(p.fraction * 100)}`.replace('-', MINUS);
        return (
          <div key={g.id} className="bd-goal">
            <div className="bd-goal-head">
              <span className="an-cell an-td an-clip">{what}</span>
              <span className="an-cell an-td an-num an-clip">
                <strong className={'bd-goal-done' + (p.done < 0 ? ' an-neg' : p.fraction >= 1 ? ' an-pos' : '')}>{fmt(p.done)}</strong>
                <span className="bd-goal-of"> of {fmt(p.target)}</span>
              </span>
              <button type="button" className="bd-x" aria-label={`Remove the ${what.toLowerCase()} goal`} disabled={saving}
                onClick={() => save(list.filter((x) => x.id !== g.id))}>
                <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1 1L9 9M9 1L1 9" /></svg>
              </button>
            </div>
            <div className="bd-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}>
              <div className={'bd-bar-fill' + (p.fraction >= 1 ? ' is-done' : '')} style={{ width: `${pct * 100}%` }} />
              {behind && <div className="bd-bar-gap" style={{ left: `${pct * 100}%`, width: `${(p.elapsed - pct) * 100}%` }} />}
              {p.elapsed < 1 && <div className={'bd-bar-pace' + (behind ? ' is-warn' : '')} style={{ left: `${p.elapsed * 100}%` }} />}
            </div>
            <div className="an-cell an-note an-clip">
              {pctText}% done · {Math.round(p.elapsed * 100)}% of the {g.period} gone
              {p.fraction >= 1 ? <span className="bd-up"> · reached</span> : behind ? <span className="bd-warn"> · behind pace</span> : p.ahead && p.elapsed < 1 ? <span className="bd-up"> · ahead of pace</span> : ''}
            </div>
          </div>
        );
      })}
      <div className="bd-block">
        <Seg cols="bd-seg2" label="Goal period" options={[['month', 'Monthly'], ['year', 'Yearly']]} value={period} onChange={setPeriod} />
      </div>
      <div className="bd-block">
        <Seg cols="bd-seg2" label="Goal measure" options={[['profit', 'Profit'], ['volume', 'Volume']]} value={metric} onChange={setMetric} />
      </div>
      <div className="bk-fields bd-block">
        <label className="bk-field">
          <span className="bk-field-label">{metric === 'profit' ? `Target (${currency})` : 'Target (events + sessions)'}</span>
          <input type="number" inputMode="numeric" min="1" value={target} placeholder="0" onChange={(e) => setTarget(e.target.value)} />
        </label>
      </div>
      <div className="bd-actions">
        <button type="button" className="bk-btn bk-btn--brand bk-w8" disabled={saving || !(Number(target) > 0) || list.length >= 6}
          onClick={() => { save([...list, { period, metric, target: Number(target) }]); setTarget(''); }}><span>Add goal</span></button>
      </div>
      <p className="an-p">
        Profit counts every result in the ledger (tournaments, and cash games and expenses where they are
        recorded), not deposits or transfers. Volume counts tournament entries and cash sessions. The tick on
        the bar is how much of the period has gone.
      </p>
    </section>
  );
}

// ── Risk of ruin ─────────────────────────────────────────────────────────────────────────
function Risk({ risk, money }) {
  const pct = (x) => (x == null ? '—' : x >= 0.995 ? '100%' : x < 0.001 ? '<0.1%' : `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`);
  const sgn = (x) => (x < 0 ? MINUS : '+') + Math.abs(x).toFixed(2);
  const sgnPct = (x) => (x < 0 ? MINUS : '+') + Math.abs(x * 100).toFixed(0) + '%';
  return (
    <section className="bd-section" aria-labelledby="bd-risk">
      <h3 className="an-cell an-sec" id="bd-risk">Risk of ruin (tournaments)</h3>
      {!risk && <SkeletonBlocks label="Working out the risk" blocks={[{ h: 6, bars: [[20, 1], [30, 1]] }]} />}
      {risk && risk.status === 'insufficient' && (
        <p className="an-p"><strong>Not enough data.</strong> The estimate needs {risk.minEntries} tournament entries with a
          buy-in; this bankroll has {risk.n}.</p>
      )}
      {risk && risk.status === 'empty' && <p className="an-p"><strong>No estimate:</strong> the roll is at or below zero.</p>}
      {risk && risk.status === 'ok' && (
        <div className="an-stats">
          <Stat label="Risk of ruin" value={pct(risk.ror)} tone={risk.ror > 0.05 ? ' an-neg' : ''}
            note={`μ ${sgn(risk.mean)} · σ ${risk.sd.toFixed(1)} buy-ins per entry`} />
          <Stat label="At the ROI's low end" value={pct(risk.rorAtLow)}
            note={risk.ci ? `ROI 95% interval from ${sgnPct(risk.ci.low)}` : 'No interval'} />
          <Stat label="Roll in buy-ins" value={risk.bankrollBuyins.toFixed(0)} note={`avg ${money(risk.avgBuyin)} per entry`} />
          <Stat label="Buy-ins for 5% risk" value={risk.buyinsFor.p5 == null ? '—' : Math.ceil(risk.buyinsFor.p5).toLocaleString()}
            note={risk.buyinsFor.p1 == null ? 'Needs a winning record' : `${Math.ceil(risk.buyinsFor.p1).toLocaleString()} for 1%`} />
        </div>
      )}
      <p className="an-p">
        Method: the diffusion approximation, RoR = exp({MINUS}2μB / σ²), with μ and σ your mean and standard
        deviation per entry in buy-ins and B the roll in average buy-ins. It assumes every entry is independent
        at the same average buy-in and the same edge, that your sample's μ and σ are the true ones, and that you
        never top up, withdraw or move down. Tournament results are long-tailed and the sample cannot see a
        tail it has not reached, so treat it as a rough guide. Shown from {risk ? risk.minEntries : 100} entries.
      </p>
    </section>
  );
}

// ── The sheet ────────────────────────────────────────────────────────────────────────────
// initialTab / initialKey: where it opens (the home's bankroll line opens Rules on All).
// onLog: App's hand-off to Results; the floating + inside the sheet closes the sheet and opens the
// chosen form there, as the Overview's latest-sessions buttons do (BankrollOverview open()).
/* inline (owner, 2026-10-16: "retire the bankroll dashboard"): the same tabs drawn on the Bankroll
   page itself, one at a time, chosen by the page's section chips (tab) and following the page's
   bankroll dropdown (bk.selected). No sheet, no Done, no tab strip or bankroll chips of its own, and
   the page's floating + stays. */
export default function BankrollDashboard({ bk, onClose = () => {}, initialTab = 'balance', initialKey = null, onLog, inline = false, tab: tabProp = null }) {
  const toast = useToast();
  const closeRef = useRef(null);
  const [keyState, setKey] = useState(initialKey ?? bk.selected);
  const key = inline ? bk.selected : keyState;
  const [tabState, setTab] = useState(initialTab);
  const tab = inline && tabProp ? tabProp : tabState;
  const [ledger, setLedger] = useState({ status: 'loading', data: null });
  const [prefsAll, setPrefsAll] = useState(null);
  const [risk, setRisk] = useState(null);
  const [saving, setSaving] = useState(false);
  // The empty results list's "Import from another app" opens the importer itself (utils/import-intent.js).
  const [importing, setImporting] = useState(takeImportNext);
  const [version, setVersion] = useState(0);
  const today = getToday();
  // The sheet covers the Results tab's floating + and has its own; that one steps aside on the CSV
  // import screen, which is a form of its own.
  useHideBankrollFab(!inline, 'page');
  useHideBankrollFab(importing, 'sheet');

  const b = key === BANKROLL_ALL ? null : bk.bankrolls.find((x) => x.id === key);
  const currency = b ? b.currency : 'USD';
  // Rules, Risk and Goals format in the chip's currency; the Overview formats in the currency of
  // the ledger in hand, which lags the chip by a round trip (BankrollOverview, ledgerScope).
  const money = useCallback((v) => formatCurrencyAmount(Math.round(v || 0), currency), [currency]);

  useEffect(() => {
    let live = true;
    setLedger((s) => ({ status: 'loading', data: s.data }));
    setRisk(null);
    const q = `bankroll=${encodeURIComponent(String(key))}&currency=${currency}`;
    bk.call('GET', `/ledger?${q}`).then((d) => { if (live) setLedger({ status: 'ready', data: d }); })
      .catch(() => { if (live) setLedger({ status: 'error', data: null }); });
    bk.call('GET', `/risk?${q}`).then((d) => { if (live) setRisk(d); }).catch(() => {});
    return () => { live = false; };
  }, [key, currency, version]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    bk.call('GET', '/prefs').then((d) => setPrefsAll(d.prefs || {})).catch(() => {});
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (inline) return undefined;
    closeRef.current && closeRef.current.focus();
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const prefs = prefsAll ? prefsAll[String(key)] : null;
  const guide = bk.summary && bk.summary.guide ? bk.summary.guide.byKey[String(key)] : null;

  const savePrefs = async (body) => {
    setSaving(true);
    try {
      const r = await bk.call('PUT', `/prefs/${encodeURIComponent(String(key))}`, body);
      setPrefsAll((p) => ({ ...(p || {}), [String(key)]: { rules: r.rules, custom: r.custom, goals: r.goals } }));
      await bk.refresh(); // the guide (in the summary) follows the rule
      toast.success('Saved');
    } catch (e) { toast.error(e.message); } finally { setSaving(false); }
  };

  const d = ledger.data;
  const entries = d ? d.entries : [];
  const exportCsv = async () => {
    try {
      const names = new Map(bk.bankrolls.map((x) => [x.id, x.name]));
      const csv = ledgerToCsv(entries, { currency, bankrollName: (id) => names.get(id) || String(id) });
      const { shareOrDownloadBlob } = await import('../utils/export.js');
      const label = b ? b.name.replace(/[^\w-]+/g, '-').toLowerCase() : 'all';
      await shareOrDownloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `futuregame-ledger-${label}-${today}.csv`, 'text/csv');
    } catch (e) { toast.error('Export failed'); console.error('Ledger export:', e); }
  };

  const chips = [[BANKROLL_ALL, 'All'], ...bk.visible.map((x) => [x.id, x.name])];
  // The + inside the sheet: Results shows the roll this sheet showed, the sheet closes, and the form
  // opens there (the same hand-off as the Overview's buttons).
  const addFromSheet = (intent) => {
    if (bk.setSelected) bk.setSelected(key);
    onClose();
    if (onLog) onLog(intent);
  };

  const body = (
    <>
          {importing ? (
            <BankrollImport bk={bk} toast={toast} defaultKey={key}
              onDone={() => { setImporting(false); setVersion((v) => v + 1); bk.refresh(); }} />
          ) : (
            <>
              {!inline && <Seg cols="bd-seg4" label="Bankroll" options={chips} value={key} onChange={setKey} />}
              {!inline && <TabStrip className="bd-tabs" label="Show" options={TABS} value={tab} onChange={setTab} btnClass="bk-seg-btn bd-tab" />}
              {ledger.status === 'error' && (
                <div className="bd-block">
                  <LoadFailed title="Your bankroll did not load" onRetry={() => setVersion((v) => v + 1)} />
                </div>
              )}
              {d && d.sources.some((s) => !s.ok) && (
                <p className="an-p">Not included (a ledger source failed): {d.sources.filter((s) => !s.ok).map((s) => s.name).join(', ')}.</p>
              )}
              {tab === 'balance' && !d && ledger.status === 'loading' && <OverviewFrame today={today} fmtDate={fmtDate} />}
              {tab === 'balance' && d && (
                <BankrollOverview d={d} risk={risk} bk={bk} bkKey={key} currency={currency}
                  today={today} fmtDate={fmtDate} onClose={onClose} />
              )}
              {/* One line per further tab, keyed as in TABS above. */}
              {tab === 'sessions' && <BankrollSessions bk={bk} bankrollKey={key} currency={currency} onClose={onClose} />}

              {tab === 'locations' && <BankrollLocations bk={bk} bankrollKey={key} currency={currency} />}
              {tab === 'backers' && <BankrollBackers bk={bk} />}
              {tab === 'reports' && <BankrollReports bk={bk} bankrollKey={key} currency={currency} />}
              {tab === 'rules' && <Rules guide={guide} prefs={prefs} money={money} onSave={savePrefs} saving={saving} />}
              {tab === 'rules' && <Risk risk={risk} money={money} />}
              {tab === 'goals' && (
                <Goals goals={prefs ? prefs.goals : []} entries={entries} money={money} today={today}
                  onSave={savePrefs} saving={saving} currency={currency} />
              )}

              {/* The dashboard import's review (owner only: hidden on a 403), above the CSV import. */}
              {tab === 'data' && <BankrollImportDashboard bk={bk} onClose={onClose}
                onChanged={() => { setVersion((v) => v + 1); bk.refresh(); }} />}
              {tab === 'data' && <section className="bd-section" aria-labelledby="bd-data">
                <h3 className="an-cell an-sec" id="bd-data">Import and export</h3>
                <p className="an-p">Export: every ledger entry of {b ? b.name : 'every bankroll'} with its running balance, as CSV.
                  Import: past tournament results and deposits from a CSV, previewed before anything is saved.</p>
                <div className="bd-actions">
                  <button type="button" className="bk-btn bk-btn--brand bk-w8" disabled={!entries.length} onClick={exportCsv}><span>Export CSV</span></button>
                  <button type="button" className="bk-btn bk-w8" onClick={() => setImporting(true)}><span>Import CSV</span></button>
                </div>
                {bk.token && <MonthlyCopy token={bk.token} />}
              </section>}
              {/* What was deleted in the last 30 days, to put back (docs/catalogues/bankroll-standard 21). */}
              {tab === 'data' && bk.token && <RecentlyDeleted token={bk.token} onChanged={() => { setVersion((v) => v + 1); bk.refresh(); }} />}
            </>
          )}
    </>
  );
  if (inline) {
    return (
      <div className="bd-inline">
        {importing && (
          <div className="bd-actions">
            <button type="button" className="bk-btn bk-w8" onClick={() => setImporting(false)}><span>Back</span></button>
          </div>
        )}
        {body}
      </div>
    );
  }

  return createPortal(
    <>
      <div className="an-scrim" onClick={onClose} />
      <div className="an-sheet bd-sheet" role="dialog" aria-modal="true" aria-labelledby="bd-title">
        <header className="an-head">
          <h2 className="an-title-row" id="bd-title"><span className="an-cell an-title snap-g">Bankroll</span><span className="an-beta">Beta</span></h2>
          <button ref={closeRef} type="button" className="bk-btn bk-w8 bd-close" onClick={importing ? () => setImporting(false) : onClose}>
            <span>{importing ? 'Back' : 'Done'}</span>
          </button>
        </header>
        <div className="an-body">
          {body}
        </div>
        {onLog && <BankrollFab scope="sheet" isAdmin={bk.enabled} onPick={addFromSheet} />}
      </div>
    </>,
    portalTarget(),
  );
}
