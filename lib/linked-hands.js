'use strict';
/*
 * A session's hands (docs/catalogues/bankroll-standard 16, 2026-12-04): the hands a player saved during a cash session
 * (from its start to an hour after its end, or to now while it runs), and the hands tagged with a tournament (the hand's
 * Played in: hand_data.event.tournamentId), listed on the session's page and the result's card, each opening in Hands.
 *
 *   GET /api/hands/linked?session=<cash session id>   or   ?tournament=<tournament id>
 *     -> { hands: [{ id, title, game, at }] }   the player's own only, oldest first
 */

const rowsOf = (db, sql, params) => {
  const st = db.prepare(sql);
  st.bind(params || []);
  const out = [];
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
};
// saved_hands.created_at is SQLite's CURRENT_TIMESTAMP: "YYYY-MM-DD HH:MM:SS", UTC.
const msOf = (s) => { const t = Date.parse(String(s || '').replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(s || '')) ? '' : 'Z')); return Number.isFinite(t) ? t : NaN; };
const shape = (h) => {
  let game = h.game_type || null;
  if (!game) { try { const d = JSON.parse(h.hand_data); game = d && (d.gameType || d.game) || null; } catch { /* no game */ } }
  return { id: h.id, title: h.title || null, game, at: h.created_at };
};

function linked(db, uid, { session, tournament }) {
  const hands = rowsOf(db, 'SELECT id, title, game_type, hand_data, created_at FROM saved_hands WHERE user_id = ? ORDER BY created_at, id', [uid]);
  if (session != null) {
    const s = rowsOf(db, 'SELECT started_at, ended_at FROM cash_sessions WHERE id = ? AND user_id = ?', [Number(session), uid])[0];
    if (!s) return null;
    const from = Date.parse(s.started_at);
    const to = s.ended_at ? Date.parse(s.ended_at) + 3600e3 : Date.now() + 60e3;
    return hands.filter((h) => { const t = msOf(h.created_at); return t >= from && t <= to; }).map(shape);
  }
  if (tournament != null) {
    const tid = Number(tournament);
    return hands.filter((h) => {
      try { const d = JSON.parse(h.hand_data); const e = d && (d.event || (d.handData && d.handData.event)); return !!e && Number(e.tournamentId) === tid; } catch { return false; }
    }).map(shape);
  }
  return null;
}

function mountRoutes(app, { getDb, authenticateToken, requireRegistered }) {
  app.get('/api/hands/linked', authenticateToken, requireRegistered, (req, res) => {
    const session = req.query.session !== undefined ? Number(req.query.session) : null;
    const tournament = req.query.tournament !== undefined ? Number(req.query.tournament) : null;
    if (!(Number.isInteger(session) && session > 0) && !(Number.isInteger(tournament) && tournament > 0)) {
      return res.status(400).json({ error: 'session or tournament is required' });
    }
    const out = linked(getDb(), req.user.id, { session: session > 0 ? session : null, tournament: tournament > 0 ? tournament : null });
    if (out == null) return res.status(404).json({ error: 'Not found' });
    res.set('Cache-Control', 'no-store');
    res.json({ hands: out });
  });
}

module.exports = { linked, mountRoutes };
