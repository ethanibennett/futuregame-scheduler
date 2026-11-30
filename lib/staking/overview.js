'use strict';
/*
 * The deal on each series card of the Staking page (owner, 2026-11-30: "We need to work on this page", then yes to
 * "the deal on each card"): for each of the player's series, how many backers are in it, how much of the player is
 * sold and at what markup, and, once results are in, what is owed either way. Every money figure is the settlement
 * sheet's own (lib/staking/settlement.js computeSheet), so the card and the sheet never disagree.
 *
 *   GET /api/staking/overview -> { series: { [seriesId]: { backers, sold, markupLo, markupHi, finished, owed } } }
 *     sold      the % of the player in the action agreements (a swap, a crossbook or a profit share is not a piece)
 *     markupLo/Hi  the lowest and highest markup among them (equal when there is one), null with none
 *     finished  how many events have a result (cashed or busted) on the sheet
 *     owed      the sheet's amountOwed summed: > 0 the player owes the backers, < 0 they owe the player; null until
 *               an event has a result
 */
const settlement = require('./settlement');

const NOT_A_PIECE = new Set(['profit_share_only', 'swap', 'crossbook']);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

function rows(db, sql, p) {
  const st = db.prepare(sql);
  try { st.bind(p || []); const out = []; while (st.step()) out.push(st.getAsObject()); return out; } finally { st.free(); }
}

function overviewFor(db, userId, { rules = settlement.resolveRules(process.env.STAKING_SETTLEMENT_RULES).rules } = {}) {
  const out = {};
  for (const s of rows(db, 'SELECT id, status FROM staking_series WHERE user_id = ?', [Number(userId)])) {
    const settled = s.status === 'settled';
    const ags = rows(db, 'SELECT backer_id, backer_type, percentage, markup, is_active FROM backer_agreements WHERE series_id = ?', [s.id])
      .filter((a) => settled || Number(a.is_active));
    const pieces = ags.filter((a) => !NOT_A_PIECE.has(a.backer_type));
    const marks = pieces.map((a) => Number(a.markup) || 1);
    let finished = 0, owed = 0;
    try {
      const sheet = settlement.computeSheet(db, Number(s.id), Number(userId), { rules });
      const seen = new Set();
      for (const e of (sheet && sheet.settlements) || []) {
        owed += Number(e.amountOwed) || 0;
        for (const d of e.events || []) if (d.status === 'cashed' || d.status === 'busted') seen.add(d.tournamentId);
      }
      finished = seen.size;
    } catch (_) { /* a series the sheet cannot read: no figures */ }
    out[s.id] = {
      backers: new Set(ags.map((a) => a.backer_id)).size,
      sold: r2(pieces.reduce((t, a) => t + (Number(a.percentage) || 0), 0)),
      markupLo: marks.length ? Math.min(...marks) : null,
      markupHi: marks.length ? Math.max(...marks) : null,
      finished,
      owed: finished ? r2(owed) : null,
    };
  }
  return out;
}

function mountRoutes(app, { getDb, authenticateToken }) {
  app.get('/api/staking/overview', authenticateToken, (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json({ series: overviewFor(getDb(), req.user.id) });
    } catch (e) {
      console.error('[staking] overview:', e && e.message);
      res.status(500).json({ error: 'Something went wrong' });
    }
  });
}

module.exports = { overviewFor, mountRoutes };
