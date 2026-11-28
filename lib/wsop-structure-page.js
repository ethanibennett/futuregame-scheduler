'use strict';
/*
 * futurega.me/structure/wsop/<flightId>: a WSOP-run event's structure sheet, from WSOP+ (owner, 2026-11-28, on WSOP
 * Paradise: "Surely there are WSOP paradise structure sheets as well"). WSOP publishes no structure PDFs for Paradise;
 * its page says "Structures are on WSOP LIVE", the app this reads (lib/wsop-live-clocks.js, docs/wsop-live-clock.md).
 * The MTT watcher's WSOP+ source links each flight here (its structure_sheet_path), so an event card's "View Structure
 * Sheet" opens this page.
 *
 * One page per flight: its name, starting chips, the level registration closes and the clock, then every level with
 * each game's blinds (a mixed event lists every game it deals: "nlHoldemSmallBlind", "ploAnte", "studBringIn",
 * "limitsBigBet" …) and the breaks between. Public, as the schedule is; cached ten minutes.
 */
const { fetchFlightDetail, fetchBlindStructure } = require('./wsop-live-clocks');

// The games a level's blindJson keys start with, longest first ("nlHoldem" before "nl").
const GAMES = [
  ['nlHoldem', "No-Limit Hold'em"],
  ['limits', 'Limit'],
  ['plo', 'Pot-Limit Omaha'],
  ['stud', 'Stud'],
  ['nl', 'No-Limit'],
];
const FIELDS = [
  ['SmallBlind', 'Small blind'], ['BigBlind', 'Big blind'], ['Ante', 'Ante'], ['BringIn', 'Bring-in'],
  ['Completion', 'Complete'], ['SmallBet', 'Small bet'], ['BigBet', 'Big bet'], ['Call', 'Call'], ['MakeIt', 'Make it'],
];

function splitKey(key) {
  const g = GAMES.find(([p]) => key.startsWith(p) && /^[A-Z]/.test(key.slice(p.length)));
  if (g) return { game: g[0], field: key.slice(g[0].length) };
  const m = /^([a-z]+)(.*)$/.exec(key);
  return m ? { game: m[1], field: m[2] } : { game: '', field: key };
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (v) => {
  const n = Number(v);
  return v == null || v === '' ? '' : Number.isFinite(n) ? n.toLocaleString('en-US') : esc(v);
};

/** The page for one flight: { detail, structure } as WSOP+ answers them. Pure, for the test. */
function renderStructure({ detail, structure }) {
  const levels = (structure || []).map((r) => {
    let blinds = {};
    try { blinds = r.blindJson ? (typeof r.blindJson === 'string' ? JSON.parse(r.blindJson) : r.blindJson) : {}; } catch (_) { blinds = {}; }
    // Type 0 is a level; any other is a break (1 a break, 2 the 75-minute one at Level 9: the dinner break).
    return { level: r.level, isBreak: Number(r.type) !== 0, minutes: r.duration, blinds };
  });
  // The columns: every (game, field) any level uses, games in GAMES order, fields in FIELDS order.
  const cols = new Map();
  for (const l of levels) for (const k of Object.keys(l.blinds)) { const s = splitKey(k); cols.set(k, s); }
  const gameRank = (g) => { const i = GAMES.findIndex(([p]) => p === g); return i < 0 ? 99 : i; };
  const fieldRank = (f) => { const i = FIELDS.findIndex(([p]) => p === f); return i < 0 ? 99 : i; };
  const keys = [...cols.keys()].sort((a, b) => gameRank(cols.get(a).game) - gameRank(cols.get(b).game)
    || fieldRank(cols.get(a).field) - fieldRank(cols.get(b).field) || a.localeCompare(b));
  const groups = [];
  for (const k of keys) {
    const g = cols.get(k).game;
    const last = groups[groups.length - 1];
    if (last && last.game === g) last.keys.push(k); else groups.push({ game: g, keys: [k] });
  }
  const gameName = (g) => (GAMES.find(([p]) => p === g) || [g, g])[1];
  const fieldName = (f) => (FIELDS.find(([p]) => p === f) || [f, f.replace(/([a-z])([A-Z])/g, '$1 $2')])[1];
  const many = groups.length > 1;

  const name = detail && detail.fullName
    ? String(detail.fullName).replace(/^\s*#\s*(\d+)\s*:\s*/, 'Event #$1: ').replace(/\bDay(\d)/g, 'Day $1')
    : 'Tournament structure';
  const facts = [];
  if (detail && detail.startingChip) facts.push(`${fmt(detail.startingChip)} starting chips`);
  const firstLevel = levels.find((l) => !l.isBreak);
  if (firstLevel && firstLevel.minutes) facts.push(`${firstLevel.minutes}-minute levels`);
  // As WSOP writes it ("Late Reg. Lvl 13" on wsop.com): the app gives a level and a day, not whether the level is the
  // last open one or the first closed one, so the page does not say either.
  if (detail && detail.lateRegLevel) facts.push(`late registration: Level ${fmt(detail.lateRegLevel)}${Number(detail.lateRegDay) > 1 ? ` of Day ${fmt(detail.lateRegDay)}` : ''}`);
  if (detail && Number(detail.reEntryCount) >= 999) facts.push('unlimited re-entry');
  const about = detail && detail.description ? String(detail.description).trim() : '';

  const head1 = many ? `<tr><th rowspan="2">Level</th><th rowspan="2">Minutes</th>${groups.map((g) => `<th colspan="${g.keys.length}" class="g">${esc(gameName(g.game))}</th>`).join('')}</tr>` : '';
  const head2 = `<tr>${many ? '' : '<th>Level</th><th>Minutes</th>'}${keys.map((k) => `<th>${esc(fieldName(cols.get(k).field))}</th>`).join('')}</tr>`;
  const body = levels.map((l) => (l.isBreak
    ? `<tr class="brk"><td colspan="${keys.length + 2}">Break, ${esc(l.minutes)} minutes</td></tr>`
    : `<tr><td>${esc(l.level)}</td><td>${esc(l.minutes)}</td>${keys.map((k) => `<td>${fmt(l.blinds[k])}</td>`).join('')}</tr>`)).join('');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(name)} · Structure · futurega.me</title>
<style>
:root{color-scheme:light dark;--bg:#111214;--fg:#e9e9ec;--muted:#9a9ca6;--line:#2a2c33;--band:#1a1b20}
@media (prefers-color-scheme: light){:root{--bg:#fafafa;--fg:#16171c;--muted:#5b5e6b;--line:#dcdde3;--band:#f0f0f3}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:960px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:20px;line-height:1.25;margin:0 0 6px}
p{margin:0 0 4px;color:var(--muted)}
.wrap{overflow-x:auto;margin-top:18px;border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{padding:7px 10px;text-align:right;white-space:nowrap;border-bottom:1px solid var(--line)}
th{font-size:12px;font-weight:600;color:var(--muted);background:var(--band);position:sticky;top:0}
th.g{text-align:center;color:var(--fg)}
td:first-child,th:first-child{text-align:left}
tr.brk td{text-align:left;color:var(--muted);background:var(--band);font-size:13px}
footer{margin-top:16px;font-size:12px;color:var(--muted)}
.about{margin-top:10px;font-size:13px}
</style></head><body><main>
<h1>${esc(name)}</h1>
${facts.length ? `<p>${esc(facts.join(' · '))}</p>` : ''}
${about ? `<p class="about">${esc(about).split('\n').join('<br>')}</p>` : ''}
<div class="wrap"><table><thead>${head1}${head2}</thead><tbody>${body}</tbody></table></div>
<footer>From WSOP LIVE, the World Series of Poker's own app. The tournament staff's structure is final.</footer>
</main></body></html>`;
}

function mount(app) {
  app.get('/structure/wsop/:flightId', async (req, res) => {
    const id = String(req.params.flightId || '');
    if (!/^\d{1,9}$/.test(id)) return res.status(404).send('Not found');
    try {
      const [detail, structure] = await Promise.all([fetchFlightDetail(id), fetchBlindStructure(id)]);
      if (!structure || !structure.length) return res.status(404).type('text/plain').send('No structure for this event yet.');
      res.set('Cache-Control', 'public, max-age=600');
      res.type('html').send(renderStructure({ detail, structure }));
    } catch (err) {
      console.error('[wsop-structure] failed:', err && err.message);
      res.status(502).type('text/plain').send('The structure could not be read from WSOP LIVE. Try again in a moment.');
    }
  });
}

module.exports = { mount, renderStructure, splitKey };
