'use strict';
/*
 * Results that log themselves (docs/catalogues/bankroll-standard 10, 2026-12-04): at 09:00 New York every morning, a
 * player with a saved event from yesterday that has no result, was not marked Didn't play and is not still running
 * (its last live update a bag) gets one push a day's event: "How did it go?" with the event's name. Its tap opens the
 * result form for that event (/?log=<id>, App.jsx), its buy-in, room and number filled from the schedule: the player
 * says busted or cashed and the amount. Home's "How did it go?" (the room's clock says it is over) stays as it was.
 *
 * Through the player push (lib/player-push.js, kind 'results', on by default, switchable in Settings > Notifications;
 * delivery gated as every player push is), once per event (ref `log:<event id>`), at most four a day.
 */

const { normaliseDate } = require('./analytics');

const rowsOf = (db, sql, params) => {
  const st = db.prepare(sql);
  st.bind(params || []);
  const out = [];
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
};

/** The day before `today` (YYYY-MM-DD). */
const dayBefore = (today) => { const t = new Date(today + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() - 1); return t.toISOString().slice(0, 10); };

/**
 * Who to ask about what: [{ userId, tournamentId, name }] for events dated `day` saved by a registered player, with no
 * result, not marked Didn't play, and not bagged (a bag means it goes on another day).
 */
function due(db, day) {
  const saved = rowsOf(db, `SELECT us.user_id, t.id AS tid, t.event_name, t.event_number, t.date
    FROM user_schedules us JOIN tournaments t ON t.id = us.tournament_id
    WHERE COALESCE(us.not_played, 0) = 0
      AND NOT EXISTS (SELECT 1 FROM tracking_entries te WHERE te.user_id = us.user_id AND te.tournament_id = t.id)
      AND t.venue != 'Personal'`, []);
  const out = [];
  for (const r of saved) {
    if (normaliseDate(r.date) !== day) continue;
    const last = rowsOf(db, 'SELECT is_bagged, is_busted FROM live_updates WHERE user_id = ? AND tournament_id = ? ORDER BY id DESC LIMIT 1', [r.user_id, r.tid])[0];
    if (last && Number(last.is_bagged) && !Number(last.is_busted)) continue;
    const no = r.event_number ? `#${String(r.event_number).replace(/^#/, '')} ` : '';
    out.push({ userId: r.user_id, tournamentId: r.tid, name: `${no}${r.event_name || 'your event'}`.trim() });
  }
  return out;
}

/** Sends this morning's asks. push: lib/player-push.js's { send }. -> how many went. */
async function run(db, push, { today } = {}) {
  const t = today || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  let sent = 0;
  for (const d of due(db, dayBefore(t))) {
    const r = await push.send(d.userId, 'results', {
      title: 'How did it go?', body: `${d.name}: log it in one tap`, url: `/?log=${d.tournamentId}`, ref: `log:${d.tournamentId}`,
    });
    if (r && r.sent) sent++;
  }
  return sent;
}

module.exports = { due, run, dayBefore };
