'use strict';
/*
 * Mental game notes (docs/catalogues/bankroll-standard 30, 2026-12-04): after a session, three taps: how focused, how
 * tilted, how rested, each on three levels (1 the good end: Sharp, Calm, Rested; 2 OK; 3 the bad end: Off, Tilted,
 * Tired). A note belongs to one cash session or one tournament result, the player's own; Bankroll > Reports groups by
 * each scale (lib/bankroll-reports.js puts them on the facts), so "hourly when tired" is a row of a report.
 *
 *   GET /api/mental-notes?ref=cs:<cash session id> | te:<tracking entry id>   -> { focus, tilt, sleep } (null each unset)
 *   PUT /api/mental-notes { ref, focus?, tilt?, sleep? }                      each 1, 2, 3 or null (cleared)
 *
 * The player's own record only: a ref that is not theirs is a 404, both ways. A note outlives its record's delete, so
 * Recently deleted's Put back (same id) finds it again; it goes with the account (lib/feature-mounts.js USER_TABLES).
 */

const SCALES = ['focus', 'tilt', 'sleep'];
const TABLES = { cs: 'cash_sessions', te: 'tracking_entries' };

const rowsOf = (db, sql, params) => {
  const st = db.prepare(sql);
  st.bind(params || []);
  const out = [];
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
};

function migrate(db) {
  db.run(`CREATE TABLE IF NOT EXISTS mental_notes (
    user_id INTEGER NOT NULL,
    ref_table TEXT NOT NULL,
    ref_id INTEGER NOT NULL,
    focus INTEGER, tilt INTEGER, sleep INTEGER,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, ref_table, ref_id)
  )`);
}

/** 'cs:12' -> { table: 'cash_sessions', id: 12 } (null when it is not a ref). */
function parseRef(ref) {
  const m = /^(cs|te):(\d{1,9})$/.exec(String(ref || ''));
  return m ? { table: TABLES[m[1]], id: Number(m[2]) } : null;
}

function owns(db, uid, r) {
  return rowsOf(db, `SELECT 1 FROM ${r.table} WHERE id = ? AND user_id = ?`, [r.id, uid]).length > 0;
}

function read(db, uid, r) {
  const row = rowsOf(db, 'SELECT focus, tilt, sleep FROM mental_notes WHERE user_id = ? AND ref_table = ? AND ref_id = ?', [uid, r.table, r.id])[0];
  const out = {};
  for (const k of SCALES) out[k] = row && row[k] != null ? Number(row[k]) : null;
  return out;
}

/** Every note of a player, by 'cash_sessions:<id>' / 'tracking_entries:<id>' (the Reports facts read it). */
function notesOf(db, uid) {
  const out = new Map();
  try {
    for (const r of rowsOf(db, 'SELECT ref_table, ref_id, focus, tilt, sleep FROM mental_notes WHERE user_id = ?', [uid])) {
      out.set(`${r.ref_table}:${r.ref_id}`, { focus: r.focus == null ? null : Number(r.focus), tilt: r.tilt == null ? null : Number(r.tilt), sleep: r.sleep == null ? null : Number(r.sleep) });
    }
  } catch (_) { /* a database without the table has no notes */ }
  return out;
}

function mountRoutes(app, { getDb, saveDatabase, authenticateToken, requireRegistered }) {
  app.get('/api/mental-notes', authenticateToken, requireRegistered, (req, res) => {
    const db = getDb();
    const r = parseRef(req.query.ref);
    if (!r) return res.status(400).json({ error: 'ref is cs:<id> or te:<id>' });
    if (!owns(db, req.user.id, r)) return res.status(404).json({ error: 'Not found' });
    res.set('Cache-Control', 'no-store');
    res.json(read(db, req.user.id, r));
  });
  app.put('/api/mental-notes', authenticateToken, requireRegistered, (req, res) => {
    const db = getDb();
    const body = req.body || {};
    const r = parseRef(body.ref);
    if (!r) return res.status(400).json({ error: 'ref is cs:<id> or te:<id>' });
    if (!owns(db, req.user.id, r)) return res.status(404).json({ error: 'Not found' });
    const next = read(db, req.user.id, r);
    for (const k of SCALES) {
      if (body[k] === undefined) continue;
      if (body[k] !== null && ![1, 2, 3].includes(Number(body[k]))) return res.status(400).json({ error: `${k} is 1, 2, 3 or null` });
      next[k] = body[k] === null ? null : Number(body[k]);
    }
    if (SCALES.every((k) => next[k] == null)) {
      db.run('DELETE FROM mental_notes WHERE user_id = ? AND ref_table = ? AND ref_id = ?', [req.user.id, r.table, r.id]);
    } else {
      db.run(`INSERT INTO mental_notes (user_id, ref_table, ref_id, focus, tilt, sleep, updated_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(user_id, ref_table, ref_id) DO UPDATE SET focus = excluded.focus, tilt = excluded.tilt, sleep = excluded.sleep, updated_at = excluded.updated_at`,
      [req.user.id, r.table, r.id, next.focus, next.tilt, next.sleep]);
    }
    saveDatabase();
    res.json(next);
  });
}

module.exports = { SCALES, migrate, parseRef, notesOf, mountRoutes };
