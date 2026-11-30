'use strict';
/*
 * MTT series action on the backer's own page (owner, 2026-11-29: "up next lists on mtt backer pages", "build a
 * mechanism to create an MTT package with a link to the backer's action", "the existing backer page").
 *
 * A backer with a series agreement (backer_agreements, a package piece or one the player set up in Staking) sees,
 * on the /b/ page their link opens, one card a series: their action (the %, and the markup they paid), what is up
 * next (the player's saved events in the series' dates, from today, the ones the backer is out of left off), what is
 * in play, and the events with results so far with their share, then where the series stands. Every figure is the
 * settlement sheet's own (lib/staking/settlement.js computeSheet: a settled series is its stored rows), so the page
 * and the sheet never disagree. Events only: never a plan, a condition, a note or a travel day.
 *
 *   GET  /api/backer/:token/series         by the link, like the feed: { name, series: [...] }
 *   POST /api/staking/backers/:id/page-link the player (app admins, their own backer): the backer's page link, made
 *                                           the first time (a backer added for a series has none until then)
 *
 * The feed (server.js /api/backer/:token/feed) is untouched, byte for byte; the page asks for this beside it.
 */
const settlement = require('./staking/settlement');
const { newToken } = require('./staking/standing');
const backerSurface = require('./backer-surface');
const backerExtras = require('./backer-extras');
const { normaliseDate } = require('./analytics');

const FINISHED = new Set(['busted', 'cashed', 'cancelled']);
const IN_PLAY = new Set(['bought_in', 'playing']);
const ACTION = new Set(['pay_per_play', 'open_commitment', 'budget_capped', 'flat_package', 'makeup', 'tiered_markup']);
const TYPE_LABEL = { profit_share_only: 'Profit share', swap: 'Swap', crossbook: 'Crossbook' };

function rows(db, sql, p) {
  const st = db.prepare(sql);
  try { st.bind(p || []); const out = []; while (st.step()) out.push(st.getAsObject()); return out; } finally { st.free(); }
}
function hasColumn(db, table, col) {
  try { return rows(db, `PRAGMA table_info(${table})`).some((c) => c.name === col); } catch (_) { return false; }
}
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
// A series' own event number ("10", "1A"), as a player says "Event #10"; a feed's internal key is not one.
const eventNo = (v) => { const s = String(v == null ? '' : v).trim(); return /^\d{1,3}[A-Za-z]?$/.test(s) ? s : null; };

/*
 * Where an event in play stands (owner, 2026-11-30, of the sample WSOP page: in play was a bare list line): the
 * player's live updates on it, unless the latest was a bust ("Show a live event the same way we show a live cash
 * game": the page draws it as the Playing now card). Since when (the run's start where recorded, else its first update),
 * bagged or not, the blinds, the field and when it was last posted always; the chips, their course and the starting
 * stack only where the player turned the sweat on for this link (backer_page_options, as the Playing now card's).
 */
function liveOf(db, ownerId, tournamentId, withChips) {
  try {
    const started = hasColumn(db, 'live_updates', 'play_started_at') ? ', play_started_at' : '';
    // Where the run stands against the money, as the player posted it (owner, 2026-11-30: "show in the live pane whether
    // the player is in the money or how many players away they are if we have that information"); never an amount.
    const money = hasColumn(db, 'live_updates', 'is_itm') ? ', is_itm, bubble, is_final_table, places_left, is_reg_closed' : '';
    const ups = rows(db, `SELECT stack, sb, bb, bb_ante, total_entries, is_busted, is_bagged, created_at${started}${money} FROM live_updates
      WHERE user_id = ? AND tournament_id = ? ORDER BY id`, [Number(ownerId), Number(tournamentId)]);
    const u = ups[ups.length - 1];
    if (!u || Number(u.is_busted)) return null;
    const n = (v) => (Number(v) > 0 ? Number(v) : null);
    const entries = [...ups].reverse().find((x) => n(x.total_entries));
    const out = { at: u.created_at || null, since: u.play_started_at || ups[0].created_at || null, bagged: !!Number(u.is_bagged),
      sb: n(u.sb), bb: n(u.bb), ante: n(u.bb_ante), entries: entries ? n(entries.total_entries) : null,
      itm: !!Number(u.is_itm), bubble: n(u.bubble), finalTable: !!Number(u.is_final_table), placesLeft: n(u.places_left),
      regClosed: !!Number(u.is_reg_closed) };
    // The chips, their course and the starting stack in the sweat's own shape (BackerExtras SweatBlock).
    if (withChips && n(u.stack)) {
      out.stack = n(u.stack);
      out.points = ups.filter((x) => n(x.stack)).map((x) => ({ at: x.created_at, stack: n(x.stack) }));
      const t = rows(db, 'SELECT starting_chips FROM tournaments WHERE id = ?', [Number(tournamentId)])[0];
      out.startingStack = t ? n(t.starting_chips) : null;
    }
    return out;
  } catch (_) { return null; }   // no live updates on this database
}

/** The player's name for the page's heading: their real name, else null (the page keeps its own). */
function playerName(db, userId) {
  try {
    const u = rows(db, 'SELECT real_name FROM users WHERE id = ?', [Number(userId)])[0];
    const s = u && String(u.real_name || '').trim();
    return s || null;
  } catch (_) { return null; }
}
const daysAgo = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') - n * 864e5).toISOString().slice(0, 10);

/** The series sections for this link: { name, series: [...] }; empty where the link has no series action. */
function seriesFor(db, token, { today = backerSurface.todayET(), rules = settlement.resolveRules(process.env.STAKING_SETTLEMENT_RULES).rules } = {}) {
  if (!hasColumn(db, 'backers', 'public_token')) return { name: null, series: [] };
  const backers = rows(db, 'SELECT id, user_id, name FROM backers WHERE public_token = ?', [String(token)]);
  if (!backers.length) return { name: null, series: [] };
  const ags = rows(db, `SELECT ba.*, ss.user_id AS owner_id, ss.name AS series_name, ss.venue AS series_venue, ss.start_date, ss.end_date,
      ss.status AS series_status, ss.currency AS series_currency
    FROM backer_agreements ba JOIN staking_series ss ON ss.id = ba.series_id
    WHERE ba.backer_id IN (${backers.map(() => '?').join(',')}) ORDER BY COALESCE(ss.start_date, ''), ba.id`, backers.map((b) => b.id));
  const out = [];
  const sheets = new Map();
  const sweatOn = backerExtras.optionsOf(db, token).sweat;
  for (const ag of ags) {
    const settled = ag.series_status === 'settled';
    // A settled series stays on the page for a month after it ends, then leaves it.
    if (settled && ag.end_date && ag.end_date < daysAgo(today, 30)) continue;
    if (!ag.is_active && !settled) continue;
    const key = `${ag.series_id}:${ag.owner_id}`;
    if (!sheets.has(key)) sheets.set(key, settlement.computeSheet(db, Number(ag.series_id), Number(ag.owner_id), { rules }));
    const sheet = sheets.get(key);
    const entry = sheet && sheet.settlements.find((e) => Number(e.agreementId) === Number(ag.id));
    const currency = ag.series_currency || 'USD';

    const overrides = new Map(rows(db, 'SELECT tournament_id, override_percentage, opt_out FROM backer_event_overrides WHERE agreement_id = ?', [ag.id])
      .map((o) => [Number(o.tournament_id), o]));
    const status = new Map(rows(db, 'SELECT tournament_id, status FROM backer_event_status WHERE agreement_id = ?', [ag.id])
      .map((s) => [Number(s.tournament_id), s.status]));
    const pctOf = (tid) => {
      const o = overrides.get(tid);
      return o && o.override_percentage != null ? Number(o.override_percentage) : Number(ag.percentage) || 0;
    };

    // The player's saved events in the series' dates, as the Staking view lists them.
    const planned = [];
    for (const t of rows(db, `SELECT t.id, t.event_name, t.event_number, t.date, t.time, t.venue, t.property, t.buyin, t.currency
        FROM user_schedules us JOIN tournaments t ON t.id = us.tournament_id
        WHERE us.user_id = ? AND t.venue != 'Personal' AND COALESCE(us.not_played, 0) = 0`, [Number(ag.owner_id)])) {
      const d = normaliseDate(t.date);
      if (!d || (ag.start_date && d < ag.start_date) || (ag.end_date && d > ag.end_date)) continue;
      const o = overrides.get(Number(t.id));
      if (o && Number(o.opt_out)) continue;
      planned.push({ id: Number(t.id), name: t.event_name, num: eventNo(t.event_number), date: d, time: t.time || null, room: t.property || t.venue,
        buyin: Number(t.buyin) || 0, status: status.get(Number(t.id)) || null, pct: pctOf(Number(t.id)) });
    }
    planned.sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
    const event = (e) => ({ name: e.name, ...(e.num ? { num: e.num } : {}), date: e.date, time: e.time, room: e.room, buyin: e.buyin,
      ...(e.pct !== (Number(ag.percentage) || 0) ? { pct: e.pct } : {}) });
    const upNext = planned.filter((e) => e.date >= today && !e.status).map(event);
    const inPlay = planned.filter((e) => IN_PLAY.has(e.status)).map((e) => {
      const live = liveOf(db, ag.owner_id, e.id, sweatOn);
      // Its id: the page asks the room's clock for it (POST /api/backer/:token/clocks, which answers only these).
      return { id: e.id, ...event(e), ...(live ? { live } : {}) };
    });

    // Results so far, with the sheet's own share of each.
    const isAction = ACTION.has(ag.backer_type) || !TYPE_LABEL[ag.backer_type];
    const byId = new Map(planned.map((e) => [e.id, e]));
    const results = ((entry && entry.events) || [])
      .filter((d) => d.status === 'cashed' || d.status === 'busted')
      .map((d) => {
        const p = byId.get(Number(d.tournamentId));
        return { name: d.eventName || (p && p.name) || 'Event', ...(p && p.num ? { num: p.num } : {}), date: normaliseDate(d.date) || (p && p.date) || null, result: d.status,
          cash: r2(d.cash), ...(isAction ? { share: r2(d.share) } : {}) };
      })
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

    out.push({
      id: Number(ag.id), series: ag.series_name, room: ag.series_venue || null, start: ag.start_date || null, end: ag.end_date || null,
      currency, type: TYPE_LABEL[ag.backer_type] || null,
      pct: Number(ag.percentage) || 0, markup: Number(ag.markup) || 1,
      upNext, inPlay, results,
      // From the player's side, as the sheet: > 0 the player pays the backer.
      // The pieces' cost so far (the events played or in play, at the markup) and what they have brought back, beside
      // what is owed (owner, 2026-11-30: the page said what was owed and never what the action cost). Action only.
      standing: entry ? { owedToYou: r2(entry.amountOwed), settled: !!(sheet && sheet.isSettled), paid: !!entry.isPaid,
        ...(isAction ? { pieces: r2(entry.grossInvestment), back: r2(entry.grossReturn) } : {}) } : null,
    });
  }
  return { name: backers[0].name || null, player: playerName(db, backers[0].user_id), series: out };
}

/** The backer's page link, made the first time. -> { status, link?, minted?, error? } */
function pageLink(db, { userId, backerId, mint = newToken }) {
  if (!hasColumn(db, 'backers', 'public_token')) return { status: 503, error: 'The merged backer tables are not there yet.' };
  const b = rows(db, 'SELECT id, public_token FROM backers WHERE id = ? AND user_id = ?', [Number(backerId), Number(userId)])[0];
  if (!b) return { status: 404, error: 'Backer not found' };
  if (b.public_token) return { status: 200, link: backerSurface.PAGE_LINK_BASE + b.public_token, minted: false };
  const index = backerSurface.consoleIndex(db);
  let fresh = null;
  for (let i = 0; i < 8 && !fresh; i++) {
    const t = mint();
    if (backerSurface.BACKER_TOKEN_RE.test(t) && !index.has(t) && !backerSurface.tokenInUse(db, t)
      && !rows(db, 'SELECT 1 AS x FROM backers WHERE public_token = ?', [t]).length) fresh = t;
  }
  if (!fresh) return { status: 500, error: 'Could not make an unused link. Try again.' };
  db.run('UPDATE backers SET public_token = ? WHERE id = ?', [fresh, b.id]);
  return { status: 200, link: backerSurface.PAGE_LINK_BASE + fresh, minted: true };
}

/*
 * The room's clock for the link's events in play (owner, 2026-11-30: "Show the clock data like normal"): what the app's
 * own POST /api/live-clocks answers a signed-in player, here by the link and only for that link's events in play
 * (any other id is left out), each asked of its provider at most once in 15 s, whoever asks.
 */
const CLOCK_TTL_MS = 15000;
const clockCache = new Map();
async function clocksFor(db, token, asked, { clockForEvent = require('./live-clocks').clockForEvent, now = Date.now() } = {}) {
  const data = seriesFor(db, token);
  const ids = new Set(data.series.flatMap((s) => s.inPlay.map((e) => Number(e.id))));
  const list = (Array.isArray(asked) ? asked : []).filter((e) => e && ids.has(Number(e.id))).slice(0, 6);
  const out = {};
  await Promise.all(list.map(async (e) => {
    const id = Number(e.id);
    const hit = clockCache.get(id);
    if (hit && now - hit.at < CLOCK_TTL_MS) { if (hit.clock) out[id] = hit.clock; return; }
    const row = rows(db, 'SELECT * FROM tournaments WHERE id = ?', [id])[0];
    if (!row || row.clock_ended_at) return;
    const lat = Number(e.lat), lng = Number(e.lng);
    try {
      const { clock } = await clockForEvent(row, Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null, Number(e.startMs));
      clockCache.set(id, { at: now, clock: clock || null });
      if (clock) out[id] = clock;
    } catch (_) { /* no clock this time */ }
  }));
  return out;
}

function mountRoutes(app, { getDb, saveDatabase, authenticateToken, requireAppAdmin }) {
  app.post('/api/backer/:token/clocks', async (req, res) => {
    const token = String(req.params.token || '');
    res.set('Cache-Control', 'no-store');
    if (!backerSurface.BACKER_TOKEN_RE.test(token)) return res.status(404).json({ error: 'Not found' });
    try {
      res.json({ clocks: await clocksFor(getDb(), token, req.body && req.body.events) });
    } catch (e) {
      console.error('[backers] clocks:', e && e.message);
      res.status(500).json({ error: 'Something went wrong' });
    }
  });
  app.get('/api/backer/:token/series', (req, res) => {
    const token = String(req.params.token || '');
    res.set('Cache-Control', 'no-store');
    if (!backerSurface.BACKER_TOKEN_RE.test(token)) return res.status(404).json({ error: 'Not found' });
    try {
      res.json(seriesFor(getDb(), token));
    } catch (e) {
      console.error('[backers] series:', e && e.message);
      res.status(500).json({ error: 'Something went wrong' });
    }
  });
  app.post('/api/staking/backers/:id/page-link', authenticateToken, requireAppAdmin, async (req, res) => {
    try {
      const r = pageLink(getDb(), { userId: req.user.id, backerId: req.params.id });
      if (r.status !== 200) return res.status(r.status).json({ error: r.error });
      if (r.minted && saveDatabase) await saveDatabase();
      res.json({ link: r.link, minted: r.minted });
    } catch (e) {
      console.error('[backers] page link:', e && e.message);
      res.status(500).json({ error: 'Something went wrong' });
    }
  });
}

module.exports = { seriesFor, pageLink, mountRoutes };
