/* The package page's arithmetic and wording (components/PackagePage.jsx, futurega.me/p/<token>). Pure, tested by
   package-page.test.mjs. The server's figures (lib/staking/packages.js) are taken as given: 1% costs the events'
   buy-ins x bullets / 100 x the markup, already rounded to the cent. */

export const QUICK_PCTS = [1, 2, 5, 10];

/** Dollars: whole when whole ("$1,200"), else to the cent ("$129.80", never "$129.8"). */
export function packageMoney(n) {
  const c = Math.round((Number(n) || 0) * 100);
  return '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 });
}

const at = (d) => new Date(String(d).slice(0, 10) + 'T12:00:00');
const ok = (d) => /^\d{4}-\d{2}-\d{2}/.test(String(d || ''));

/** "Sat, Dec 12". */
export const packageDay = (d) => (ok(d) ? at(d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '');

/** "Dec 12 – 17", "Dec 30 – Jan 2", "Dec 12" for one day; '' with none. */
export function dateSpan(a, b) {
  if (!ok(a)) return '';
  const md = (d) => at(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (!ok(b) || String(b).slice(0, 10) === String(a).slice(0, 10)) return md(a);
  const sameMonth = String(a).slice(0, 7) === String(b).slice(0, 7);
  return `${md(a)} – ${sameMonth ? at(b).getDate() : md(b)}`;
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const pctText = (n) => `${Math.round((Number(n) || 0) * 100) / 100}`;

/** What the page shows, from GET /api/package/:token. */
export function packageView(p) {
  const events = (Array.isArray(p.events) ? p.events : [])
    .map((e) => ({ name: String(e.name || ''), date: e.date || '', time: e.time || '', buyin: Number(e.buyin) || 0, bullets: Math.max(1, Number(e.bullets) || 1) }))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const total = events.reduce((t, e) => t + e.buyin * e.bullets, 0);
  const bullets = events.reduce((t, e) => t + e.bullets, 0);
  const pct = Number(p.pct) || 0;
  const sold = Math.max(0, Number(p.sold) || 0);
  const left = Math.max(0, Math.round((p.left != null ? Number(p.left) : pct - sold) * 100) / 100);
  const markup = Number(p.markup) || 1;
  const closed = !!p.closed;
  const player = String(p.player || 'The player');
  const first = player.split(/\s+/)[0] || player;
  const dates = dateSpan(events[0] && events[0].date, events.length ? events[events.length - 1].date : '');
  const soldText = closed ? 'Closed'
    : left <= 0 ? `All ${pctText(pct)}% sold`
      : sold > 0 ? `${pctText(sold)}% sold · ${pctText(left)}% left`
        : `Nothing sold yet · ${pctText(left)}% left`;
  const base = packageMoney(total / 100);
  const mathText = `${plural(events.length, 'event')}, ${plural(bullets, 'buy-in')}, ${packageMoney(total)} in all. 1% of that is ${base}`
    + (markup > 1 ? `, times the ${markup} markup.` : ', with no markup.');
  return {
    player, first, series: p.series || null,
    subline: [p.series || 'Selling action', dates].filter(Boolean).join(' · '),
    pct: Number(pctText(pct)), left: Number(pctText(left)), sold, soldShare: pct > 0 ? Math.min(1, sold / pct) : 0,
    onePct: Number(p.onePct) || 0, markup, markupText: markup > 1 ? String(markup) : 'None',
    closed, open: !closed && left > 0, soldText, mathText,
    note: p.note ? String(p.note) : '', events, total, bullets,
    bulletsText: `${plural(bullets, 'buy-in')} in all`,
  };
}
