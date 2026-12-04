/**
 * A card for one session, to share (owner, 2026-11-29: "adding everything in the worth taking pile", after the Left
 * Pocket comparison: "A card for one session, cash included, with Hide money respected"). What the card says, built
 * here so the rule for Hide money is tested in Node; utils/export.js drawSessionCard draws it (1080 x 1350, the feed's
 * 4:5) in the share images' own look: the room's band, the game in the display face, the figure, three boxes, the
 * session's swing, the wordmark.
 *
 * With Hide money on (utils/hide-money.js) the card carries no money and nothing money can be worked out from: the
 * figure is the time played, the boxes the game, the stakes and the start, and the swing (its shape is the money's)
 * is left off.
 *
 * cashSessionCard(session, stacks, f): session as GET /api/cash-sessions shapes it (ended), stacks its stack updates,
 * f the screen's own formatters { money(v), signed(v), perHour(v), hours(h), day(iso), time(iso) } and
 * { hidden, band: { color (#rrggbb), label }, swing: [{ t, v }] | null, hourly }.
 */
export function cashSessionCard(s, stacks, f) {
  const hidden = !!f.hidden;
  const game = [s.game, s.stakes].filter(Boolean).join(' ') || 'Cash game';
  const when = [f.day(s.session_date), s.started_at && s.ended_at ? `${f.time(s.started_at)} – ${f.time(s.ended_at)}` : ''].filter(Boolean).join(' · ');
  const net = Number(s.net) || 0;
  const base = {
    band: { color: (f.band && f.band.color) || '#3cc8e0', label: (f.band && f.band.label) || s.room || 'Cash game' },
    title: game,
    sub: when,
    hidden,
  };
  if (hidden) {
    return {
      ...base,
      hero: { text: f.hours(s.hours), label: 'Played', tone: 0 },
      boxes: [
        { value: s.game || 'Cash', label: 'Game' },
        { value: s.stakes || '—', label: 'Stakes' },
        { value: s.started_at ? f.time(s.started_at) : '—', label: 'Started' },
      ],
      swing: null,
    };
  }
  return {
    ...base,
    hero: { text: f.signed(net), label: f.hourly != null ? f.perHour(f.hourly) : 'Net', tone: net > 0 ? 1 : net < 0 ? -1 : 0 },
    boxes: [
      { value: f.money(s.buy_in) + (s.rebuys ? ` (${s.rebuys})` : ''), label: s.rebuys ? 'Buy-in (rebuys)' : 'Buy-in' },
      { value: f.money(s.cash_out), label: 'Cash out' },
      { value: f.hours(s.hours), label: 'Played' },
    ],
    swing: Array.isArray(f.swing) && f.swing.length > 1 ? f.swing : null,
  };
}

/**
 * The same for a tournament result (a tracking entry): the event, the room's band, the finish and the cash.
 * e: { event_name, date, buyin, num_entries, cashed, cash_amount, finish_place, total_entries }, f as above
 * (f.money, f.signed, f.day) with { hidden, band }.
 */
export function tournamentCard(e, f) {
  const hidden = !!f.hidden;
  const entries = Math.max(1, Number(e.num_entries) || 1);
  const cost = (Number(e.buyin) || 0) * entries;
  const cash = Number(e.cash_amount) || 0;
  const net = cash - cost;
  const place = Number(e.finish_place) > 0 ? ordinal(Number(e.finish_place)) : null;
  const field = Number(e.total_entries) > 0 ? Number(e.total_entries).toLocaleString('en-US') : null;
  const finish = place ? (field ? `${place} of ${field}` : place) : (e.cashed ? 'Cashed' : 'Out');
  const base = {
    band: { color: (f.band && f.band.color) || '#3cc8e0', label: (f.band && f.band.label) || e.venue || 'Tournament' },
    title: e.event_name || 'Tournament',
    sub: f.day(e.date),
    hidden,
    swing: null,
  };
  if (hidden) {
    return { ...base, hero: { text: finish, label: 'Finish', tone: 0 },
      boxes: [{ value: String(entries), label: entries === 1 ? 'Entry' : 'Entries' }, { value: field || '—', label: 'Field' }, { value: e.cashed || cash > 0 ? 'Yes' : 'No', label: 'Cashed' }] };
  }
  return { ...base, hero: { text: f.signed(net), label: finish, tone: net > 0 ? 1 : net < 0 ? -1 : 0 },
    boxes: [{ value: f.money(cost) + (entries > 1 ? ` (${entries})` : ''), label: entries > 1 ? 'Cost (entries)' : 'Buy-in' }, { value: f.money(cash), label: 'Cash' }, field ? { value: field, label: 'Field' } : { value: finish, label: 'Finish' }] };
}

export function ordinal(n) {
  const v = n % 100;
  const s = v >= 11 && v <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return n + s;
}

/**
 * The season card (docs/catalogues/bankroll-standard 37): a year of tournaments and cash sessions in the session card's
 * look, to share. `stats` is utils/bankroll-ledger.js overviewStats over the year's ledger rows, `days` the calendar's
 * played days of that year (utils/bankroll-calendar.js dayNets, cut to the year), f as above with { hidden, today }
 * and f.pct(ratio). The figure is the year's games (tournaments and cash, as the calendar counts them); its line
 * the ROI and the cash hourly where there are any; the boxes events, cash sessions and the best day; the swing the
 * running total through the year.
 *
 * With Hide money on: the days played as the figure, then events, cashes and the cash hours; no best day, no swing.
 */
export function seasonCard(year, stats, days, f) {
  const hidden = !!f.hidden;
  const keys = [...days.keys()].filter((d) => d.startsWith(year + '-')).sort();
  const played = keys.length;
  const m = stats.mtt, c = stats.cash;
  const net = (stats.bySource.tournaments || 0) + (stats.bySource.cash || 0);
  const span = played ? `${f.day(keys[0])} – ${f.day(keys[played - 1])}` : '';
  const base = {
    band: { color: (f.band && f.band.color) || '#3cc8e0', label: `${year} season` },
    title: `The ${year} season`,
    sub: [span, played ? `${played} ${played === 1 ? 'day' : 'days'} played` : 'Nothing played'].filter(Boolean).join(' · '),
    hidden,
  };
  const count = (n) => Math.round(n).toLocaleString('en-US');
  if (hidden) {
    return {
      ...base,
      hero: { text: `${played} ${played === 1 ? 'day' : 'days'}`, label: 'Played', tone: 0 },
      boxes: [
        { value: count(m.events), label: m.events === 1 ? 'Event' : 'Events' },
        { value: count(m.cashes), label: m.cashes === 1 ? 'Cash' : 'Cashes' },
        { value: c.hours > 0 ? f.hours(c.hours) : '—', label: 'Cash hours' },
      ],
      swing: null,
    };
  }
  let best = null, run = 0;
  const swing = [{ t: Date.UTC(Number(year), 0, 1), v: 0 }];
  for (const d of keys) {
    const v = days.get(d).net;
    if (v > 0 && (!best || v > best.net)) best = { day: d, net: v };
    run += v;
    const [y, mo, da] = d.split('-').map(Number);
    swing.push({ t: Date.UTC(y, mo - 1, da), v: Math.round(run * 100) / 100 });
  }
  const line = [m.roi != null ? `ROI ${f.pct(m.roi)}` : null, c.hourly != null ? f.perHour(c.hourly) : null].filter(Boolean).join(' · ');
  return {
    ...base,
    hero: { text: f.signed(net), label: line || 'Net', tone: net > 0 ? 1 : net < 0 ? -1 : 0 },
    boxes: [
      { value: count(m.events), label: m.events === 1 ? 'Event' : 'Events' },
      { value: count(c.sessions), label: c.sessions === 1 ? 'Cash session' : 'Cash sessions' },
      best ? { value: f.signed(best.net), label: 'Best day' } : { value: count(m.cashes), label: m.cashes === 1 ? 'Cash' : 'Cashes' },
    ],
    swing: swing.length > 2 ? swing : null,
  };
}
