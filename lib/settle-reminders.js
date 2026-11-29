'use strict';
/*
 * Settling day for backers, by email and push (owner, 2026-11-29: "I don't want anyone to have to join a new
 * server", then "yes build it"). Discord lets a bot DM only people who share a server with it, so the backers'
 * Sunday reminder goes the ways the app already reaches them, and nobody has to do anything:
 *
 *   Sunday 09:00 ET, three hours before settlement (noon ET), each backer whose balance is not $0 gets
 *     - one email, when they have an address on file and take email (the weekly digest's own rule,
 *       backerSurface.digestRecipients), in their own terms with their page's link;
 *     - a push, when they turned on notifications on their page (backer_push_subs).
 *   The words are the Discord noon DM's (lib/discord-settle.js noonBackerText), the figure the one Settled settles
 *   (dueCents, what earlier weeks owe). Once per backer per Sunday (settle_reminders, '<day>#<token>').
 *
 * Gated like every backer delivery (backerSurface.deliveryDecision): on where RENDER is set, so this box never
 * emails or pushes to a backer; every boot logs the decision. The player hears of it in the noon Discord DM
 * ("Emailed this morning: …").
 */
const cron = require('node-cron');
const backerSurface = require('./backer-surface');
const { noonBackerText } = require('./discord-settle');

const TZ = 'America/New_York';
const dayET = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const dueOf = (b) => Math.round(Number(b && b.dueCents != null ? b.dueCents : b && b.cumulativeCents) || 0);
const tokenOf = (b) => (typeof b.link === 'string' && b.link.startsWith(backerSurface.PAGE_LINK_BASE) ? b.link.slice(backerSurface.PAGE_LINK_BASE.length) : null);

function migrate(db) {
  db.run('CREATE TABLE IF NOT EXISTS settle_reminders (key TEXT PRIMARY KEY, sent_at TEXT NOT NULL)');
}

function rows(db, sql, p) {
  const st = db.prepare(sql);
  try { st.bind(p || []); const out = []; while (st.step()) out.push(st.getAsObject()); return out; } finally { st.free(); }
}
// A backer's push subscriptions; none where the table has not been made yet (a fresh database).
function subsOf(db, token) {
  try { return rows(db, 'SELECT endpoint, keys_p256dh, keys_auth FROM backer_push_subs WHERE token = ?', [token]); } catch (_) { return []; }
}

/**
 * Who gets what this Sunday: [{ token, name, dueCents, to, text, subject, html }], every backer not at $0 (to is
 * null for one with no address). Pure over the database; sends nothing.
 */
function plan(db, { source = backerSurface.pageSource(), player = 'Ethan', now = Date.now() } = {}) {
  const addresses = new Map(backerSurface.digestRecipients(db, { source }).map((r) => [r.token, r.to]));
  const out = [];
  for (const b of backerSurface.backersView(db, { source, now })) {
    const token = tokenOf(b);
    if (!token || Math.round(dueOf(b) / 100) === 0) continue;
    const text = noonBackerText(b, { player });
    if (!text) continue;
    const link = backerSurface.PAGE_LINK_BASE + token;
    const esc = backerSurface.escapeHtml;
    const html = `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#111;">
        <h2 style="margin:0 0 12px;">Settling today at noon ET</h2>
        <p style="font-size:15px;line-height:1.5;margin:0 0 16px;">${esc(text)}</p>
        <p style="margin:0;"><a href="${link}" style="display:inline-block;padding:10px 20px;background:#555;color:#fff;text-decoration:none;border-radius:6px">Open your page</a></p>
      </div>`;
    out.push({ token, name: b.name || 'A backer', dueCents: dueOf(b), to: addresses.get(token) || null, text, subject: 'Settling today at noon ET', html });
  }
  return out;
}

/**
 * Send this Sunday's reminders. -> { on, why, emailed: [names], pushed: [names], unreached: [names] }.
 * deps: { sendMail(to, subject, html), webpush, vapidConfigured(), save() }.
 */
async function run(db, { sendMail, webpush, vapidConfigured = () => !!process.env.VAPID_PUBLIC_KEY, save, env = process.env, now = Date.now(), player } = {}) {
  migrate(db);
  const gate = backerSurface.deliveryDecision(env);
  const emailed = [], pushed = [], unreached = [];
  if (!gate.on) return { on: false, why: gate.why, emailed, pushed, unreached };
  const day = dayET(now);
  let wrote = false;
  for (const r of plan(db, { player, now })) {
    const key = `${day}#${r.token}`;
    if (rows(db, 'SELECT 1 AS x FROM settle_reminders WHERE key = ?', [key]).length) continue;
    let reached = false;
    if (r.to && sendMail) {
      try { await sendMail(r.to, r.subject, r.html); emailed.push(r.name); reached = true; } catch (e) { console.error(`[backers] settling email to ${r.name} failed: ${e && e.message}`); }
    }
    if (webpush && vapidConfigured()) {
      let any = false;
      for (const sub of subsOf(db, r.token)) {
        try {
          await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.keys_p256dh, auth: sub.keys_auth } },
            JSON.stringify({ title: 'Settling today at noon ET', body: r.text, url: `/b/${r.token}`, tag: 'settle' }));
          any = true;
        } catch (err) {
          if (err && (err.statusCode === 410 || err.statusCode === 404)) db.run('DELETE FROM backer_push_subs WHERE endpoint = ?', [sub.endpoint]);
        }
      }
      if (any) { pushed.push(r.name); reached = true; }
    }
    if (reached) { db.run('INSERT OR IGNORE INTO settle_reminders (key, sent_at) VALUES (?, ?)', [key, new Date(now).toISOString()]); wrote = true; }
    else unreached.push(r.name);
  }
  if (wrote && save) await save();
  return { on: true, why: gate.why, emailed, pushed, unreached };
}

/** The names reminded by email or push on this day, by page token (the noon Discord DM tells the player). */
function remindedToday(db, now = Date.now()) {
  try {
    migrate(db);
    return new Set(rows(db, 'SELECT key FROM settle_reminders WHERE key LIKE ?', [`${dayET(now)}#%`]).map((r) => String(r.key).split('#')[1]));
  } catch (_) { return new Set(); }
}

/** At boot: say whether this instance reminds backers, and schedule Sunday 09:00 ET where it does. */
function schedule(deps) {
  const gate = backerSurface.deliveryDecision();
  console.log(`[backers] settling-day email and push are ${gate.on ? 'ON' : 'OFF'} (${gate.why})`);
  if (!gate.on) return;
  cron.schedule('0 9 * * 0', () => {
    run(deps.getDb(), { sendMail: deps.sendMail, webpush: deps.webpush, vapidConfigured: deps.vapidConfigured, save: deps.saveDatabase })
      .then((r) => console.log(`[backers] settling day: emailed ${r.emailed.length}, pushed ${r.pushed.length}, not reached ${r.unreached.length}`))
      .catch((e) => console.error('[backers] settling day failed:', e && e.message));
  }, { timezone: TZ });
}

/** The owner's preview in Admin: who would get what this Sunday, addresses half hidden, nothing sent. */
function mountRoutes(app, { getDb, authenticateToken, getOwnerId }) {
  app.get('/api/admin/settle-reminders/preview', authenticateToken, (req, res) => {
    const owner = getOwnerId && getOwnerId();
    if (owner == null || Number(req.user.id) !== Number(owner)) return res.status(403).json({ error: 'Forbidden' });
    try {
      const db = getDb();
      const pushOn = (token) => subsOf(db, token).length > 0;
      const hide = (a) => (a ? a.replace(/^(.).*?(@.*)$/, '$1…$2') : null);
      res.json({ on: backerSurface.deliveryDecision().on, backers: plan(db).map((r) => ({ name: r.name, email: hide(r.to), push: pushOn(r.token), text: r.text })) });
    } catch (e) {
      console.error('[backers] settling preview:', e && e.message);
      res.status(500).json({ error: 'Something went wrong' });
    }
  });
}

module.exports = { migrate, plan, run, remindedToday, schedule, mountRoutes };
