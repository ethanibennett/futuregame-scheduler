'use strict';
/*
 * Recently deleted (docs/catalogues/bankroll-standard 21, 2026-12-04): a result, a reset's results, a cash session (with
 * its stack updates), an expense or income, a deposit, withdrawal or transfer is kept for 30 days after it is deleted,
 * and can be put back exactly as it was. Each delete route calls keep() with the rows it is about to delete, in one
 * `trash` row per delete (a reset's 200 results are one item); restore() puts them back with their own ids, so links to
 * them (a backer's share, a hand's event) still find them; purge() drops what is older than 30 days, at boot and daily.
 *
 *   keep(db, uid, kind, label, [{ table, where, params }])   before the DELETE; -> the item's id (null when nothing matched)
 *   restore(db, uid, id) -> { kind, tables: { table: [ids] } } | { error, status }
 *   GET /api/trash, POST /api/trash/:id/restore, DELETE /api/trash/:id   (any registered account, its own only)
 */

const KEEP_DAYS = 30;
const KINDS = new Set(['result', 'results', 'cash-session', 'transaction', 'adjustment']);

function migrate(db) {
  db.run(`CREATE TABLE IF NOT EXISTS trash (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    label TEXT,
    payload TEXT NOT NULL,
    deleted_at TEXT NOT NULL
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_trash_user ON trash(user_id, deleted_at)');
  purge(db);
}

function rowsOf(db, sql, params) {
  const st = db.prepare(sql);
  st.bind(params || []);
  const out = [];
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
}

/** Copies the rows about to be deleted into the bin. Call it just before the DELETE. */
function keep(db, uid, kind, label, parts) {
  if (!KINDS.has(kind)) throw new Error('trash: unknown kind ' + kind);
  const payload = [];
  let n = 0;
  for (const p of parts) {
    const rows = rowsOf(db, `SELECT * FROM ${p.table} WHERE ${p.where}`, p.params);
    n += rows.length;
    payload.push({ table: p.table, rows });
  }
  if (!n) return null;
  db.run('INSERT INTO trash (user_id, kind, label, payload, deleted_at) VALUES (?, ?, ?, ?, ?)',
    [uid, kind, String(label || '').slice(0, 200), JSON.stringify(payload), new Date().toISOString()]);
  return db.exec('SELECT last_insert_rowid()')[0].values[0][0];
}

/** Puts an item back, every row with its own id; refused (409) if any of those ids has been taken since. */
function restore(db, uid, id) {
  const item = rowsOf(db, 'SELECT * FROM trash WHERE id = ? AND user_id = ?', [id, uid])[0];
  if (!item) return { status: 404, error: 'Not in Recently deleted' };
  let payload;
  try { payload = JSON.parse(item.payload); } catch { return { status: 500, error: 'That item cannot be read' }; }
  // Every row back as it was, or none: a row whose id is in use again (only possible for a table without
  // AUTOINCREMENT) would come back as something else, so the whole item is refused instead.
  for (const part of payload) {
    for (const r of part.rows) {
      if (r.id != null && rowsOf(db, `SELECT id FROM ${part.table} WHERE id = ?`, [r.id]).length) {
        return { status: 409, error: 'Something else has taken its place since. Add it again by hand.' };
      }
    }
  }
  const tables = {};
  db.run('BEGIN');
  try {
    for (const part of payload) {
      tables[part.table] = [];
      for (const r of part.rows) {
        const cols = Object.keys(r);
        db.run(`INSERT INTO ${part.table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, cols.map((c) => r[c]));
        if (r.id != null) tables[part.table].push(r.id);
      }
    }
    db.run('DELETE FROM trash WHERE id = ?', [id]);
    db.run('COMMIT');
  } catch (e) {
    try { db.run('ROLLBACK'); } catch { /* nothing open */ }
    return { status: 409, error: 'It could not be put back: ' + e.message };
  }
  return { kind: item.kind, label: item.label, tables };
}

function purge(db) {
  const before = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString();
  db.run('DELETE FROM trash WHERE deleted_at < ?', [before]);
}

function list(db, uid) {
  return rowsOf(db, 'SELECT id, kind, label, payload, deleted_at FROM trash WHERE user_id = ? ORDER BY deleted_at DESC, id DESC LIMIT 200', [uid])
    .map((r) => {
      let count = 0;
      try { for (const p of JSON.parse(r.payload)) if (p.table === 'tracking_entries' || p.table === 'cash_sessions' || p.table === 'bankroll_transactions' || p.table === 'bankroll_adjustments') count += p.rows.length; } catch { /* unreadable */ }
      const left = Math.max(0, Math.ceil((Date.parse(r.deleted_at) + KEEP_DAYS * 864e5 - Date.now()) / 864e5));
      return { id: r.id, kind: r.kind, label: r.label, count, deletedAt: r.deleted_at, daysLeft: left };
    });
}

/** deps: { getDb, saveDatabase, authenticateToken, requireRegistered, onRestored(table, ids) } */
function mountRoutes(app, { getDb, saveDatabase, authenticateToken, requireRegistered, onRestored }) {
  const gate = [authenticateToken, requireRegistered];
  app.get('/api/trash', ...gate, (req, res) => {
    try { const db = getDb(); purge(db); res.set('Cache-Control', 'no-store'); res.json({ items: list(db, req.user.id), keepDays: KEEP_DAYS }); }
    catch (e) { console.error('[trash]', e); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });
  app.post('/api/trash/:id/restore', ...gate, async (req, res) => {
    try {
      const out = restore(getDb(), req.user.id, Number(req.params.id));
      if (out.error) return res.status(out.status).json({ error: out.error });
      if (onRestored) for (const [table, ids] of Object.entries(out.tables)) if (ids.length) { try { onRestored(table, ids); } catch (e) { console.error('[trash] after restore', e.message); } }
      await saveDatabase();
      res.json({ restored: true, kind: out.kind, label: out.label });
    } catch (e) { console.error('[trash]', e); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });
  app.delete('/api/trash/:id', ...gate, async (req, res) => {
    try {
      getDb().run('DELETE FROM trash WHERE id = ? AND user_id = ?', [Number(req.params.id), req.user.id]);
      await saveDatabase();
      res.json({ deleted: true });
    } catch (e) { console.error('[trash]', e); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });
}

module.exports = { migrate, keep, restore, purge, list, mountRoutes, KEEP_DAYS };
