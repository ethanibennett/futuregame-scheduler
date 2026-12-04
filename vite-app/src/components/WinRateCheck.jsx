import React, { useMemo, useState } from 'react';
import { Segmented } from './BankrollOverview.jsx';
import { hourlyInterval, roiInterval, simulate } from '../utils/win-rate.js';
import './bankroll-dashboard.css';
import './win-rate.css';

/*
 * Is my win rate real? (docs/catalogues/bankroll-standard 27; utils/win-rate.js): under Reports' figures, for the facts
 * the filters leave. The range the true cash hourly and tournament ROI are likely in (95%, a percentile bootstrap over
 * the sessions or entries, as Analytics' ROI interval), then a downswing simulator from the player's own results:
 * 2,000 futures of the next 50, 100, 250 or 500 sessions or events drawn from them, the deepest fall in half, 1 in 10
 * and 1 in 20 of those futures, and how often one ends below where it began.
 */
const HORIZONS = [[50, '50'], [100, '100'], [250, '250'], [500, '500']];
const KINDS = [['cash', 'Cash'], ['tournament', 'Tournaments']];
const pct = (v) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 100))}%`);

function Stat({ label, value, tone = '', note }) {
  return (
    <div className="an-stat">
      <div className="an-cell an-lbl an-lbl-2 an-clip">{label}</div>
      <div className={'an-cell an-val an-clip' + tone}>{value}</div>
      {note && <div className="an-cell an-note an-clip">{note}</div>}
    </div>
  );
}

export default function WinRateCheck({ facts, signed, money }) {
  const hourly = useMemo(() => hourlyInterval(facts), [facts]);
  const roi = useMemo(() => roiInterval(facts), [facts]);
  const has = { cash: facts.some((f) => f.kind === 'cash'), tournament: facts.some((f) => f.kind === 'tournament') };
  const [kindPick, setKind] = useState('cash');
  const kind = has[kindPick] ? kindPick : has.cash ? 'cash' : 'tournament';
  const [horizon, setHorizon] = useState(100);
  const sim = useMemo(() => simulate(facts.filter((f) => f.kind === kind).map((f) => f.profit), { horizon }), [facts, kind, horizon]);
  if (!hourly && !roi && !sim) return null;
  const unit = kind === 'cash' ? 'sessions' : 'events';
  const fall = (v) => (v > 0 ? money(-v) : 'None');
  return (
    <section className="bd-section wr" aria-labelledby="wr-h">
      <h3 className="an-cell an-sec" id="wr-h">Is my win rate real?</h3>
      {hourly && (
        <p className="an-p">
          Your true cash hourly is likely between <strong>{signed(hourly.low)}</strong> and <strong>{signed(hourly.high)}</strong> an
          hour (95%), from {Math.round(hourly.hours * 10) / 10} h over {hourly.n} {hourly.n === 1 ? 'session' : 'sessions'}.
          {hourly.low > 0 ? ' The whole range is above break-even.' : hourly.high < 0 ? ' The whole range is below break-even.' : ' The range takes in break-even: these results cannot yet tell a winner from luck.'}
          {hourly.few && ' Too few sessions to say much yet.'}
        </p>
      )}
      {roi && (
        <p className="an-p">
          Your true tournament ROI is likely between <strong>{pct(roi.low)}</strong> and <strong>{pct(roi.high)}</strong> (95%), over {roi.n} {roi.n === 1 ? 'entry' : 'entries'}.
          {roi.low > 0 ? ' The whole range is above break-even.' : roi.high < 0 ? ' The whole range is below break-even.' : ' The range takes in break-even.'}
          {roi.few && ' Too few entries to say much yet.'}
        </p>
      )}
      {sim && (
        <>
          <h4 className="an-cell an-lbl an-lbl-3">Your next {horizon} {unit}, played as you have</h4>
          {has.cash && has.tournament && (
            <Segmented className="wr-kind" label="Results" options={KINDS} value={kind} onChange={setKind} />
          )}
          <Segmented className="wr-horizon" label={`How many ${unit}`} options={HORIZONS} value={horizon} onChange={setHorizon} />
          <div className="an-stats wr-stats">
            <Stat label="Half the time" value={fall(sim.median)} tone={sim.median > 0 ? ' an-neg' : ''} note="a downswing this deep or more" />
            <Stat label="1 in 10" value={fall(sim.p90)} tone={sim.p90 > 0 ? ' an-neg' : ''} note="this deep or more" />
            <Stat label="1 in 20" value={fall(sim.p95)} tone={sim.p95 > 0 ? ' an-neg' : ''} note="this deep or more" />
            <Stat label="Below the start" value={`${Math.round(sim.belowStart * 100)}%`} note={`of futures after ${horizon} ${unit}`} />
          </div>
          <p className="an-p">
            {sim.runs.toLocaleString()} futures, each drawn from your own {facts.filter((f) => f.kind === kind).length} results
            with replacement. A downswing is the deepest fall from a high along the way. It cannot see a result you have not
            had yet, a first big score or a worst night: with few results it reads too calm.
          </p>
        </>
      )}
    </section>
  );
}
