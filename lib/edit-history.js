'use strict';
/*
 * Edit history (docs/catalogues/bankroll-standard 22, 2026-12-04): every change to a result, a cash session or an
 * expense or income is kept with when it was made and what each changed field was before and after, readable on the
 * record's page. An edit route takes the row before it writes and records the difference after:
 *
 *   const before = history.snapshot(db, uid, 'cash_sessions', id);
 *   ...the UPDATEs...
 *   history.record(db, uid, 'cash_sessions', id, before);
 *
 * Only fields that changed are kept (updated_at and created_at never count); an edit that changed nothing records
 * nothing. Kept as long as the record: a deleted record's history goes with it to Recently deleted and back
 * (lib/trash.js copies rows, so the history rows, keyed by table and id, simply wait).
 *
 *   GET /api/history/:kind/:id   kind: result | cash-session | transaction  -> { changes: [{ at, fields: [{ field, before, after }] }] }
 */

const TABLES = { result: 'tracking_entries', 'cash-session': 'cash_sessions', transaction: 'bankroll_transactions' };
const SKIP = new Set(['updated_at', 'created_at', 'user_id', 'id']);

function migrate(db) {
  db.run(`CREATE TABLE IF NOT EXISTS edit_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    table_name TEXT NOT NULL,
    record_id INTEGER NOT NULL,
    changed_at TEXT NOT NULL,
    fields TEXT NOT NULL
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_edit_history_rec ON edit_history(user_id, table_name, record_id)');
}

function snapshot(db, uid, table, id) {
  if (!Object.values(TABLES).includes(table)) return null;
  const st = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND user_id = ?`);
  st.bind([Number(id), uid]);
  const row = st.step() ? st.getAsObject() : null;
  st.free();
  return row;
}

/** Records what changed since `before` (the row as it was). -> the fields recorded ([] when none). */
function record(db, uid, table, id, before) {
  if (!before) return [];
  const after = snapshot(db, uid, table, id);
  if (!after) return [];
  const fields = [];
  for (const k of Object.keys(after)) {
    if (SKIP.has(k)) continue;
    const a = before[k] === undefined ? null : before[k];
    const b = after[k] === undefined ? null : after[k];
    if (String(a) !== String(b)) fields.push({ field: k, before: a, after: b });
  }
  if (!fields.length) return [];
  db.run('INSERT INTO edit_history (user_id, table_name, record_id, changed_at, fields) VALUES (?, ?, ?, ?, ?)',
    [uid, table, Number(id), new Date().toISOString(), JSON.stringify(fields)]);
  return fields;
}

function list(db, uid, table, id) {
  const st = db.prepare('SELECT changed_at, fields FROM edit_history WHERE user_id = ? AND table_name = ? AND record_id = ? ORDER BY changed_at DESC, id DESC LIMIT 100');
  st.bind([uid, table, Number(id)]);
  const out = [];
  while (st.step()) {
    const r = st.getAsObject();
    let fields = [];
    try { fields = JSON.parse(r.fields); } catch { /* unreadable */ }
    out.push({ at: r.changed_at, fields });
  }
  st.free();
  return out;
}

function mountRoutes(app, { getDb, authenticateToken, requireRegistered }) {
  app.get('/api/history/:kind/:id', authenticateToken, requireRegistered, (req, res) => {
    const table = TABLES[req.params.kind];
    if (!table) return res.status(404).json({ error: 'Not found' });
    const db = getDb();
    if (!snapshot(db, req.user.id, table, req.params.id)) return res.status(404).json({ error: 'Not found' });
    res.set('Cache-Control', 'no-store');
    res.json({ changes: list(db, req.user.id, table, req.params.id) });
  });
}

module.exports = { migrate, snapshot, record, list, mountRoutes, TABLES };
