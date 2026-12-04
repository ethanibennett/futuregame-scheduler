'use strict';
/*
 * Bulk edit on the desktop (docs/catalogues/bankroll-standard 36, 2026-12-04): Bankroll > All's Lines, Select, then
 * Move to another bankroll, Tag (cash sessions) or Delete many at once. Moving is this route, one write for all of
 * them, each row's change kept in its edit history (lib/edit-history.js) as an edit of that row would. Tags go through
 * the cash session's own route and deletes through each record's own delete route, so Recently deleted and a backer's
 * shares follow them exactly as they do one at a time.
 *
 *   POST /api/bankrolls/bulk-move { results: [tracking entry id], sessions: [cash session id], bankroll: 'main' | id }
 *     -> { moved: { results, sessions } }   the player's own rows only; any other id is a 404 and nothing moves
 *
 * A bankroll is the player's own and not archived (as the edit forms). 500 rows at most a request.
 */
const bankrolls = require('./bankrolls');
const editHistory = require('./edit-history');

const MAX = 500;
const ids = (xs) => [...new Set((Array.isArray(xs) ? xs : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0);
const rowsOf = (db, sql, params) => {
  const st = db.prepare(sql);
  st.bind(params || []);
  const out = [];
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
};

function mountRoutes(app, { getDb, saveDatabase, authenticateToken, requireRegistered }) {
  app.post('/api/bankrolls/bulk-move', authenticateToken, requireRegistered, async (req, res) => {
    const db = getDb();
    const uid = req.user.id;
    const body = req.body || {};
    const results = ids(body.results), sessions = ids(body.sessions);
    if (!results.length && !sessions.length) return res.status(400).json({ error: 'Nothing selected' });
    if (results.length + sessions.length > MAX) return res.status(400).json({ error: `At most ${MAX} at once` });
    // Where to: Main, or one of the player's own bankrolls that is not archived.
    let target = null;
    if (body.bankroll !== bankrolls.MAIN && body.bankroll !== null && body.bankroll !== undefined && body.bankroll !== '') {
      const id = Number(body.bankroll);
      const b = Number.isInteger(id) ? rowsOf(db, 'SELECT id, archived FROM bankrolls WHERE id = ? AND user_id = ?', [id, uid])[0] : null;
      if (!b) return res.status(404).json({ error: 'Bankroll not found' });
      if (b.archived) return res.status(400).json({ error: 'That bankroll is archived' });
      target = b.id;
    } else if (body.bankroll === undefined) return res.status(400).json({ error: 'bankroll is "main" or a bankroll id' });
    // Every row must be the player's: one that is not means nothing moves.
    const own = (table, list) => (list.length ? rowsOf(db, `SELECT id FROM ${table} WHERE user_id = ? AND id IN (${list.map(() => '?').join(',')})`, [uid, ...list]).length : 0);
    if (own('tracking_entries', results) !== results.length || own('cash_sessions', sessions) !== sessions.length) {
      return res.status(404).json({ error: 'Some of those were not found' });
    }
    db.run('SAVEPOINT bulk_move');
    try {
      for (const [table, list] of [['tracking_entries', results], ['cash_sessions', sessions]]) {
        for (const id of list) {
          const before = editHistory.snapshot(db, uid, table, id);
          db.run(`UPDATE ${table} SET bankroll_id = ? WHERE id = ? AND user_id = ?`, [target, id, uid]);
          editHistory.record(db, uid, table, id, before);
        }
      }
      db.run('RELEASE bulk_move');
    } catch (e) {
      db.run('ROLLBACK TO bulk_move'); db.run('RELEASE bulk_move');
      console.error('[bulk-move]', e.message);
      return res.status(500).json({ error: 'Something went wrong. Nothing was moved.' });
    }
    await saveDatabase();
    res.json({ moved: { results: results.length, sessions: sessions.length } });
  });
}

module.exports = { mountRoutes, MAX };
