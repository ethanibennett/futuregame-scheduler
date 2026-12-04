'use strict';
/*
 * A Travel Day's flights, stays and rental cars (owner, 2026-11-27: "Add the option to enter flight information,
 * stay information (hotel name, check in time etc), rental car info etc").
 *
 *   travel_details (tournament_id PRIMARY KEY, user_id, data JSON { items: [...] }, updated_at)
 *
 * A table of its own, never a column on the day's tournaments row: that row goes out with the schedule (a share
 * link, a friend, a group, the calendar feed), and these are confirmation numbers and hotels. Only the owner reads
 * them, here, and they go with the day (server.js's DELETE /api/personal-event/:id calls remove) and with the
 * account (feature-mounts USER_TABLES).
 *
 * GET/PUT /api/personal-event/:id/travel { items }. An item is { kind: 'flight' | 'stay' | 'car', ...its fields },
 * every field a short string (FIELDS). A PUT whose flights give a departure and an arrival also writes the day's
 * note as the Travel Day picker does ("Depart 8:00 AM → Arrive 11:00 AM"), which the closed band, the card's times
 * and every other reader of the note already read.
 */

const FIELDS = {
  flight: ['number', 'from', 'to', 'departs', 'arrives', 'conf', 'cost', 'currency'],
  stay: ['name', 'address', 'checkIn', 'checkOut', 'conf', 'cost', 'currency'],
  car: ['company', 'pickUp', 'pickUpAt', 'dropOff', 'dropOffAt', 'conf', 'cost', 'currency'],
};
// What an item cost (docs/catalogues/bankroll-standard 14, 2026-12-04): booked as an expense on the Travel Day's date,
// so every trip, report and the ledger count it. A flight or a car is Travel, a stay Lodging. The expenses carry
// origin 'travel-day' and the day's id, and are written again from the items at every save (the day is their source).
const CATEGORY = { flight: 'travel', stay: 'lodging', car: 'travel' };
const costOf = (v) => { const n = Number(String(v || '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) && n > 0 && n <= 1e6 ? Math.round(n * 100) / 100 : null; };
const labelOf = (it) => (it.kind === 'flight' ? `Flight ${[it.number, it.from && it.to ? `${it.from} to ${it.to}` : ''].filter(Boolean).join(', ')}`.trim()
  : it.kind === 'stay' ? `Stay${it.name ? ': ' + it.name : ''}` : `Rental car${it.company ? ': ' + it.company : ''}`).slice(0, 120);
function syncExpenses(db, uid, dayId, date, items) {
  const has = db.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bankroll_transactions'");
  if (!has.length) return 0;
  db.run("DELETE FROM bankroll_transactions WHERE user_id = ? AND tournament_id = ? AND origin = 'travel-day'", [uid, Number(dayId)]);
  let n = 0;
  for (const it of items || []) {
    const amount = costOf(it.cost);
    if (!amount) continue;
    const cur = /^[A-Za-z]{3}$/.test(String(it.currency || '').trim()) ? String(it.currency).trim().toUpperCase() : 'USD';
    db.run(`INSERT INTO bankroll_transactions (user_id, bankroll_id, occurred_on, kind, category, amount, currency, note, tournament_id, series, trip_id, created_at, origin)
            VALUES (?, NULL, ?, 'expense', ?, ?, ?, ?, ?, NULL, NULL, ?, 'travel-day')`,
    [uid, date, CATEGORY[it.kind] || 'travel', amount, cur, labelOf(it), Number(dayId), new Date().toISOString()]);
    n++;
  }
  return n;
}
const MAX_ITEMS = 12;
const MAX_LEN = 120;

function migrate(db) {
  db.run(`CREATE TABLE IF NOT EXISTS travel_details (
    tournament_id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
}

function one(db, sql, p) {
  const st = db.prepare(sql);
  try { st.bind(p || []); return st.step() ? st.getAsObject() : null; } finally { st.free(); }
}

/** The items as stored: known kinds and fields only, trimmed strings, an item with nothing in it dropped. */
function cleanItems(items) {
  if (!Array.isArray(items)) return null;
  if (items.length > MAX_ITEMS) return null;
  const out = [];
  for (const it of items) {
    if (!it || typeof it !== 'object' || !FIELDS[it.kind]) return null;
    const clean = { kind: it.kind };
    let any = false;
    for (const f of FIELDS[it.kind]) {
      const v = it[f];
      if (v == null || v === '') continue;
      if (typeof v !== 'string') return null;
      const s = v.trim().slice(0, MAX_LEN);
      if (s) { clean[f] = s; any = true; }
    }
    if (any) out.push(clean);
  }
  return out;
}

/** "08:05" (an <input type="time">) or "2026-12-08T08:05" as the picker writes a time: "8:05 AM". */
function clock(v) {
  const m = /(?:^|T)(\d{1,2}):(\d{2})$/.exec(String(v || '').trim());
  if (!m) return null;
  const h = Number(m[1]), min = m[2];
  if (h > 23) return null;
  return `${h % 12 || 12}:${min} ${h < 12 ? 'AM' : 'PM'}`;
}

/** The note the picker writes, from the first flight's departure and the last flight's arrival. */
function notesFor(items) {
  const flights = (items || []).filter((i) => i.kind === 'flight');
  const dep = flights.map((f) => clock(f.departs)).find(Boolean);
  const arr = flights.map((f) => clock(f.arrives)).filter(Boolean).pop();
  return dep && arr ? `Depart ${dep} → Arrive ${arr}` : null;
}

function read(db, id) {
  const r = one(db, 'SELECT data FROM travel_details WHERE tournament_id = ?', [Number(id)]);
  if (!r) return [];
  try { return (JSON.parse(r.data).items || []); } catch (_) { return []; }
}

function remove(db, id) {
  db.run('DELETE FROM travel_details WHERE tournament_id = ?', [Number(id)]);
  // Its costs go with it (they were booked from its items).
  try { db.run("DELETE FROM bankroll_transactions WHERE tournament_id = ? AND origin = 'travel-day'", [Number(id)]); } catch (_) { /* no table */ }
}

function mountRoutes(app, { getDb, saveDatabase, authenticateToken, requireRegistered }) {
  // The owner's own Travel Day, as the personal-event routes check it.
  const own = (db, uid, id) => one(db,
    `SELECT t.id, t.notes, t.date FROM tournaments t JOIN user_schedules us ON t.id = us.tournament_id
     WHERE t.id = ? AND us.user_id = ? AND t.venue = 'Personal' AND t.event_name = 'Travel Day'`, [Number(id), uid]);

  app.get('/api/personal-event/:id/travel', authenticateToken, requireRegistered, (req, res) => {
    const db = getDb();
    if (!own(db, req.user.id, req.params.id)) return res.status(404).json({ error: 'No such travel day' });
    res.set('Cache-Control', 'no-store');
    res.json({ items: read(db, req.params.id) });
  });

  app.put('/api/personal-event/:id/travel', authenticateToken, requireRegistered, async (req, res) => {
    const db = getDb();
    const day = own(db, req.user.id, req.params.id);
    if (!day) return res.status(404).json({ error: 'No such travel day' });
    const items = cleanItems((req.body || {}).items);
    if (!items) return res.status(400).json({ error: `Up to ${MAX_ITEMS} flights, stays and cars, each field a short line of text` });
    if (items.length) {
      db.run('INSERT OR REPLACE INTO travel_details (tournament_id, user_id, data, updated_at) VALUES (?, ?, ?, ?)',
        [Number(req.params.id), req.user.id, JSON.stringify({ items }), Date.now()]);
    } else remove(db, req.params.id);
    const notes = notesFor(items);
    if (notes && notes !== day.notes) db.run('UPDATE tournaments SET notes = ? WHERE id = ?', [notes, Number(req.params.id)]);
    // A Personal day's date is stored as text ("December 8, 2026"): the expenses take it as a day.
    const onDay = require('./analytics').normaliseDate(day.date) || new Date().toISOString().slice(0, 10);
    syncExpenses(db, req.user.id, req.params.id, onDay, items);
    await saveDatabase();
    res.json({ items, notes: notes || day.notes || '' });
  });
}

module.exports = { migrate, mountRoutes, remove, cleanItems, notesFor, clock, syncExpenses, FIELDS, MAX_ITEMS };
