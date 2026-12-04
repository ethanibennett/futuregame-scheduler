'use strict';
/*
 * Your data, always yours (docs/catalogues/bankroll-standard 25, 2026-12-04): a player who turns it on gets their
 * bankroll records by email on the 1st of every month, as one zip of CSV files: results, cash sessions, expenses and
 * income, bankrolls and the money moved between them. Not the whole account's file (Settings > Download everything):
 * that holds backers' page links, which are their sign-in, and they do not go into an email.
 *
 * On where RENDER is set (MONTHLY_EXPORT=1|0 overrides; every boot logs `[export] monthly copy is ON|OFF`), so a scratch
 * server never mails anyone. Once per player per month (`monthly_export.last_month`).
 *
 *   GET /api/account/monthly-export -> { on }      PUT { on: true|false }
 */

const { toCsv } = require('./data-export');

const TABLES = ['tracking_entries', 'cash_sessions', 'bankroll_transactions', 'bankrolls', 'bankroll_adjustments', 'bankroll_trips'];

function migrate(db) {
  db.run(`CREATE TABLE IF NOT EXISTS monthly_export (
    user_id INTEGER PRIMARY KEY,
    on_ INTEGER NOT NULL DEFAULT 0,
    last_month TEXT
  )`);
}

const rowsOf = (db, sql, params) => {
  const st = db.prepare(sql);
  st.bind(params || []);
  const out = [];
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
};
const hasTable = (db, t) => rowsOf(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [t]).length > 0;

/** The bankroll records as files: [{ name, data }]. Results carry their event's name, day and buy-in. */
function bankrollFiles(db, uid) {
  const files = [];
  if (hasTable(db, 'tracking_entries')) {
    const rows = rowsOf(db, `SELECT te.*, t.event_name, t.date AS event_date, t.buyin AS event_buyin, t.venue, t.currency AS event_currency
      FROM tracking_entries te JOIN tournaments t ON t.id = te.tournament_id WHERE te.user_id = ? ORDER BY t.date, te.id`, [uid]);
    if (rows.length) files.push({ name: 'results.csv', data: toCsv(rows) });
  }
  for (const t of TABLES.slice(1)) {
    if (!hasTable(db, t)) continue;
    const rows = rowsOf(db, `SELECT * FROM ${t} WHERE user_id = ? ORDER BY id`, [uid]);
    if (rows.length) files.push({ name: `${t.replace(/_/g, '-')}.csv`, data: toCsv(rows) });
  }
  return files;
}

/** Sends this month's copies that have not gone. deps: { getDb, saveDatabase, sendMail, zip }. -> how many sent. */
async function sendDue(deps, { now = new Date() } = {}) {
  const { getDb, saveDatabase, sendMail, zip } = deps;
  const db = getDb();
  const month = now.toISOString().slice(0, 7);
  const due = rowsOf(db, `SELECT u.id, u.email, u.username FROM monthly_export m JOIN users u ON u.id = m.user_id
    WHERE m.on_ = 1 AND (m.last_month IS NULL OR m.last_month < ?) AND u.email IS NOT NULL AND u.email != ''`, [month]);
  let sent = 0;
  for (const u of due) {
    const files = bankrollFiles(db, u.id);
    try {
      if (files.length) {
        const readme = ['futurega.me: your bankroll records', `Made ${now.toISOString()} for @${u.username}.`, '',
          'results.csv                 tournament results with their event', 'cash-sessions.csv           cash sessions',
          'bankroll-transactions.csv   expenses and income', 'bankrolls.csv, bankroll-adjustments.csv, bankroll-trips.csv',
          '', 'Turn these emails off in Bankroll > Import.'].join('\r\n');
        await sendMail(u.email, `Your futurega.me bankroll, ${month}`,
          `<p>Your bankroll records as of ${now.toISOString().slice(0, 10)} are attached: every result, cash session, expense and move, as CSV files.</p><p>You get this on the 1st of each month because you turned it on in Bankroll &gt; Import, where you can turn it off.</p>`,
          `(${files.length} files)`, [{ filename: `futuregame-bankroll-${month}.zip`, content: zip([{ name: 'README.txt', data: readme }, ...files]) }]);
        sent++;
      }
      db.run('UPDATE monthly_export SET last_month = ? WHERE user_id = ?', [month, u.id]);
    } catch (e) { console.error('[export] monthly copy to user', u.id, 'failed:', e.message); }
  }
  if (due.length) await saveDatabase();
  return sent;
}

function decision(env = process.env) {
  if (env.MONTHLY_EXPORT === '1') return { on: true, why: 'MONTHLY_EXPORT=1' };
  if (env.MONTHLY_EXPORT === '0') return { on: false, why: 'MONTHLY_EXPORT=0' };
  return env.RENDER ? { on: true, why: 'RENDER is set' } : { on: false, why: 'not production' };
}

function mountRoutes(app, { getDb, saveDatabase, authenticateToken, requireRegistered }) {
  app.get('/api/account/monthly-export', authenticateToken, requireRegistered, (req, res) => {
    const r = rowsOf(getDb(), 'SELECT on_ FROM monthly_export WHERE user_id = ?', [req.user.id])[0];
    res.json({ on: !!(r && r.on_) });
  });
  app.put('/api/account/monthly-export', authenticateToken, requireRegistered, async (req, res) => {
    const on = !!(req.body && req.body.on);
    getDb().run('INSERT INTO monthly_export (user_id, on_) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET on_ = excluded.on_', [req.user.id, on ? 1 : 0]);
    await saveDatabase();
    res.json({ on });
  });
}

module.exports = { migrate, bankrollFiles, sendDue, decision, mountRoutes, TABLES };
