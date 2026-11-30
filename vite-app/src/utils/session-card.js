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
