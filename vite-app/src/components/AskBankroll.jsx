import React, { useState } from 'react';
import { DIM_KEYS, optionsFor, yearOptions } from '../utils/bankroll-filters.js';
import { REPORTS } from '../utils/bankroll-reports.js';
import './ask-bankroll.css';

/*
 * Ask your bankroll (docs/catalogues/bankroll-standard 33; lib/bankroll-ask.js): a question in the player's words, typed
 * or dictated with the keyboard's microphone, turned into Reports' filters and report by the server, which sends the
 * model only the player's own filter choices (rooms, games, stakes, years) and never an amount. onAnswer gets
 * { filters, report, metric, note } and Reports works the figure out itself.
 */
const ASKED = ['types', 'rooms', 'games', 'stakes', 'weekdays', 'dayparts', 'formats'];

export default function AskBankroll({ facts, today, call, onAnswer }) {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ask = async (e) => {
    if (e) e.preventDefault();
    const question = q.trim();
    if (!question || busy) return;
    setBusy(true); setErr('');
    const options = {};
    for (const d of ASKED) if (DIM_KEYS.includes(d)) options[d] = optionsFor(facts, d);
    options.reports = REPORTS.map((r) => ({ key: r.key, label: r.label }));
    options.years = yearOptions(facts).map((y) => y.label);
    try {
      const a = await call('POST', '/ask', { question, today, options });
      onAnswer({ ...a, question });
    } catch (x) {
      setErr(x && x.message ? x.message : 'That question could not be read. Use the filters.');
    } finally { setBusy(false); }
  };
  return (
    <form className="ask-bk" onSubmit={ask} role="search" aria-label="Ask your bankroll">
      <input className="ask-bk-input" type="text" value={q} maxLength={200} enterKeyHint="search"
        placeholder="Ask: hourly at Parx on weekends this year" aria-label="Ask your bankroll"
        onChange={(e) => setQ(e.target.value)} />
      <button type="submit" className="bk-btn bk-btn--brand bk-w8" disabled={!q.trim() || busy} aria-busy={busy ? 'true' : undefined}>
        <span>{busy ? 'Asking' : 'Ask'}</span>
      </button>
      {err && <p className="an-p an-neg ask-bk-err" role="alert">{err}</p>}
    </form>
  );
}
