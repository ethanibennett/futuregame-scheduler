'use strict';
/*
 * A tournament result's run, from the player's own live updates (docs/catalogues/bankroll-standard 11-13, 2026-12-04):
 *   entry_level, entry_bb, start_stack   the first update: the room's level they came in at (when its clock was
 *                                        known), its big blind and the stack they started with
 *   bust_level, bust_sb, bust_bb         the last bust: the level and blinds they went out at
 *   bust_stack, bust_stack_bb            the stack of the last update before that bust, and it in big blinds
 * Each null when the player posted nothing that says it. Added to GET /api/tracking's rows (server.js), read by the
 * result card (the bust line), Analytics' structure splits and the bust curve.
 */

function runFacts(db, userId) {
  const st = db.prepare(`SELECT tournament_id, stack, sb, bb, level, is_busted, is_bagged, id
    FROM live_updates WHERE user_id = ? ORDER BY tournament_id, id`);
  st.bind([userId]);
  const by = new Map();
  while (st.step()) {
    const r = st.getAsObject();
    const k = Number(r.tournament_id);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  st.free();
  const out = new Map();
  for (const [tid, ups] of by) {
    const first = ups[0];
    const f = {
      entry_level: first.level != null ? Number(first.level) : null,
      entry_bb: Number(first.bb) > 0 ? Number(first.bb) : null,
      start_stack: !Number(first.is_busted) && Number(first.stack) > 0 ? Number(first.stack) : null,
      bust_level: null, bust_sb: null, bust_bb: null, bust_stack: null, bust_stack_bb: null,
    };
    let lastBust = -1;
    for (let i = ups.length - 1; i >= 0; i--) if (Number(ups[i].is_busted)) { lastBust = i; break; }
    if (lastBust >= 0) {
      const b = ups[lastBust];
      // The blinds at the bust: the bust's own, else the last update before it that had them.
      let before = null;
      for (let i = lastBust - 1; i >= 0; i--) if (!Number(ups[i].is_busted)) { before = ups[i]; break; }
      const bb = Number(b.bb) > 0 ? Number(b.bb) : before && Number(before.bb) > 0 ? Number(before.bb) : null;
      f.bust_level = b.level != null ? Number(b.level) : before && before.level != null ? Number(before.level) : null;
      f.bust_bb = bb;
      f.bust_sb = Number(b.sb) > 0 ? Number(b.sb) : before && Number(before.sb) > 0 ? Number(before.sb) : null;
      if (before && Number(before.stack) > 0) {
        f.bust_stack = Number(before.stack);
        const bbThen = Number(before.bb) > 0 ? Number(before.bb) : bb;
        f.bust_stack_bb = bbThen ? Math.round((Number(before.stack) / bbThen) * 10) / 10 : null;
      }
    }
    out.set(tid, f);
  }
  return out;
}

module.exports = { runFacts };
