'use strict';
/*
 * The Features catalogue's server modules (docs/catalogues/features; owner picks, 2026-11-11), set up in one
 * place so server.js carries only the hooks into its existing routes. server.js calls:
 *
 *   features.init(deps)        once, at load: the senders that need server.js's push and mail plumbing
 *   features.migrateAll(db)    in initDatabase, every boot (each CREATE is IF NOT EXISTS)
 *   features.mountAll(app)     at boot, beside the MCP endpoint
 *
 * and reads features.push / features.notices / features.safety / features.accountSecurity in its hooks.
 */

const playerPush = require('./player-push');
const notices = require('./notices');
const safety = require('./safety');
const accountSecurity = require('./account-security');
const invites = require('./invites');
const feedback = require('./feedback');
const appleSignin = require('./apple-signin');
const dataExport = require('./data-export');
const calendarFeed = require('./calendar-feed');
const eventChanges = require('./event-changes');
const roomFollows = require('./room-follows');
const backerExtras = require('./backer-extras');
const eventPayouts = require('./event-payouts');
const sessionStop = require('./session-stop');
const handSocial = require('./hand-social');
const taxLinks = require('./tax-links');
const tickets = require('./tickets');
const packages = require('./staking/packages');
const cashAlerts = require('./cash-alerts');
const cashLocations = require('./cash-locations');
const watch = require('./watch');
const quickAddLearn = require('./quick-add/learn');
const adminEval = require('./admin-eval');
const playTables = require('./play-tables');
const travelDetails = require('./travel-details');
const settleReminders = require('./settle-reminders');
const backerSeries = require('./backer-series');

/** Tables keyed by user_id that go with a deleted account (server.js deleteUserAccount). */
const USER_TABLES = ['notification_prefs', 'player_push_log', 'player_notices', 'user_sessions', 'email_changes',
  'invite_tokens', 'feedback', 'calendar_tokens', 'event_change_seen', 'room_follows', 'event_payouts', 'cash_session_stops', 'tax_links', 'tickets', 'cash_alerts',
  'watch_pairings', 'watch_tokens', 'quick_add_inbox', 'quick_add_parses', 'play_chips', 'play_chip_moves', 'play_table_members',
  'cash_locations', 'play_push_subs', 'play_push_log', 'travel_details', 'client_refs', 'trash', 'edit_history', 'monthly_export', 'cash_share', 'mental_notes', 'benchmark_optin'];

let deps = null;
let push = null;

function init(d) {
  deps = d;
  push = playerPush.createPlayerPush({
    getDb: d.getDb, saveDatabase: d.saveDatabase, webpush: d.webpush,
    vapidConfigured: d.vapidConfigured, sendApnsOne: d.sendApnsOne, apnsConfigured: d.apnsConfigured,
  });
}

function migrateAll(db) {
  appleSignin.migrate(db);
  playTables.migrate(db);
  playerPush.migrate(db);
  notices.migrate(db);
  safety.migrate(db);
  accountSecurity.migrate(db);
  invites.migrate(db);
  feedback.migrate(db);
  calendarFeed.migrate(db);
  eventChanges.migrate(db);
  roomFollows.migrate(db);
  backerExtras.migrate(db);
  eventPayouts.migrate(db);
  sessionStop.migrate(db);
  handSocial.migrate(db);
  taxLinks.migrate(db);
  tickets.migrate(db);
  packages.migrate(db);
  cashAlerts.migrate(db);
  cashLocations.migrate(db); // players' own cash locations (server.js answers /api/cash for them)
  watch.migrate(db); // its routes are mounted beside quick add's in server.js, which owns the parser's client
  quickAddLearn.migrate(db); // the parse log (quick add's router mounts its routes)
  adminEval.migrate(db); // the parser eval's finished runs (server.js mounts its routes)
  travelDetails.migrate(db); // a Travel Day's flights, stays and cars (its owner's only)
  settleReminders.migrate(db); // backers' settling-day email and push, once each a Sunday
  require('./cash-sessions').ensurePauseColumns(db); // a cash session's pauses (2026-11-29), on a database made before them
  require('./client-ref').migrate(db); // the offline queue's resent writes, answered once (2026-12-04; server.js mounts it)
  require('./fx-history').migrate(db); // the ECB's daily rates, and the history loaded into memory (2026-12-04)
  require('./trash').migrate(db); // Recently deleted, 30 days (2026-12-04; server.js mounts its routes)
  require('./edit-history').migrate(db); // each edit to a result, cash session or expense (2026-12-04)
  require('./monthly-export').migrate(db); // the monthly bankroll copy by email, for players who turn it on (2026-12-04)
  require('./cash-sessions').migrateShare(db); // friends' sweat for cash games, the player's switch (2026-12-04)
  require('./mental-notes').migrate(db); // focus, tilt and sleep after a session (2026-12-04)
  require('./benchmarks').migrate(db); // who shares their figures for benchmarks, opt-in (2026-12-04)
}

function mountAll(app) {
  const base = {
    getDb: deps.getDb, saveDatabase: deps.saveDatabase,
    authenticateToken: deps.authenticateToken, requireRegistered: deps.requireRegistered,
  };
  playerPush.mountRoutes(app, base);
  notices.mountRoutes(app, base);
  require('./mental-notes').mountRoutes(app, base); // focus, tilt and sleep after a session (bankroll catalogue 30)
  require('./bulk-records').mountRoutes(app, base); // Bankroll > All's bulk Move (bankroll catalogue 36)
  require('./benchmarks').mountRoutes(app, { ...base, fetchExchangeRates: deps.fetchExchangeRates }); // bankroll catalogue 35
  require('./widget').mountRoutes(app, { ...base, fetchExchangeRates: deps.fetchExchangeRates }); // home-screen widgets (bankroll catalogue 32)
  safety.mountRoutes(app, { ...base, isAppAdmin: deps.isAppAdmin, sendPushToAdmin: deps.sendPushToAdmin, onMessageRemoved: deps.onMessageRemoved,
    onTableMessageRemoved: (db, msgId) => playTables.removeReportedMessage(db, msgId) });
  accountSecurity.mountRoutes(app, {
    ...base, bcrypt: deps.bcrypt, signSession: deps.signSession, sendMail: deps.sendMail, appUrl: deps.appUrl, limiter: deps.accountLimiter,
  });
  invites.mountRoutes(app, {
    ...base, siteUrl: deps.appUrl, isBlocked: safety.isBlocked, publicLimiter: deps.publicLimiter,
    onRequest: (inviterId, from) => push.send(inviterId, 'requests', { title: 'Connection request', body: `${from.username} scanned your code`, url: '/#/social', ref: `req:${from.id}` }).catch(() => {}),
  });
  feedback.mountRoutes(app, { ...base, isAppAdmin: deps.isAppAdmin, sendPushToAdmin: deps.sendPushToAdmin, notify });
  appleSignin.mountRoutes(app, {
    ...base, jwt: deps.jwt, issueSession: deps.issueSession, deriveUsername: deps.deriveUsername, bcrypt: deps.bcrypt,
    growth: deps.growth, limiter: deps.appleLimiter, setSessionCookie: deps.setSessionCookie, parseOnboarding: deps.parseOnboarding,
    acceptInvite: invites.acceptAtSignup,
  });
  dataExport.mountRoutes(app, { ...base, bcrypt: deps.bcrypt, limiter: deps.accountLimiter });
  calendarFeed.mountRoutes(app, { ...base, siteUrl: deps.appUrl, publicLimiter: deps.publicLimiter });
  eventChanges.mountRoutes(app, { ...base, dismissNotice: notices.dismissRef });
  roomFollows.mountRoutes(app, base);
  travelDetails.mountRoutes(app, base);
  eventPayouts.mountRoutes(app, base);
  sessionStop.mountRoutes(app, base);
  handSocial.mountRoutes(app, {
    ...base, blockSet: safety.blockSet, broadcastToGroup: deps.broadcastToGroup,
    notify: (uid, kind, msg) => notify(uid, kind, msg),
    optionalAuth: handSocial.optionalAuthWith(deps.jwt, deps.jwtSecret),
  });
  // The tax report and the Bankroll import are every registered account's since 2026-12-04 (owner, picks 7 and 9 of
  // docs/catalogues/bankroll-standard), so these two take requireRegistered where they took the admin gate.
  taxLinks.mountRoutes(app, {
    ...base, requireAppAdmin: deps.requireRegistered, taxEntriesFor: deps.taxEntriesFor, siteUrl: deps.appUrl, publicLimiter: deps.publicLimiter,
    listTransactions: require('./bankroll-transactions').listForUser, readSettings: (db, uid) => require('./staking/live').readSettings(db, uid),
  });
  tickets.mountRoutes(app, { ...base, followShares: deps.followShares });
  // Staking for every player (bankroll catalogue 8, 2026-12-04): a package is its own player's (every route scopes by
  // user_id), so any registered account sells one; the standing roster stays the console owner's.
  packages.mountRoutes(app, { ...base, requireAppAdmin: deps.requireRegistered, publicLimiter: deps.publicLimiter, siteUrl: deps.appUrl, notify: (uid, kind, msg) => notify(uid, kind, msg) });
  cashAlerts.mountRoutes(app, {
    ...base, fetchCurrent: deps.fetchCashCurrent, boardFor: deps.cashBoardFor, onAlertsChanged: deps.cashLocationsChanged,
    sendPush: (uid, kind, msg) => push.send(uid, kind, msg), deliveryOn: playerPush.deliveryDecision().on,
  });
  backerExtras.mountRoutes(app, { ...base, requireAppAdmin: deps.requireAppAdmin, getOwnerId: deps.getOwnerId, tokenForViewId: deps.tokenForViewId });
  // Settling day for backers by email and push, Sunday 09:00 ET where backer delivery is on (2026-11-29), and the
  // owner's preview of it in Admin.
  settleReminders.mountRoutes(app, { ...base, getOwnerId: deps.getOwnerId });
  // MTT series action on the backer's page, and the player's link to send them (2026-11-29).
  backerSeries.mountRoutes(app, { ...base, requireAppAdmin: deps.requireRegistered }); // a series backer's page link: the player's own backer
  // The deal on each series card of the Staking page (2026-11-30): backers, sold, markup, owed, the sheet's figures.
  require('./staking/overview').mountRoutes(app, base);
  // A results file's columns read by Claude for Bankroll > Import (2026-11-29).
  require('./csv-columns').mountRoutes(app, { authenticateToken: deps.authenticateToken, requireAppAdmin: deps.requireRegistered });
  // Ask your bankroll (bankroll catalogue 33): a question becomes Reports' filters; the model picks, never states a figure.
  require('./bankroll-ask').mountRoutes(app, { authenticateToken: deps.authenticateToken, requireRegistered: deps.requireRegistered });
  // Players' places for the MTT watcher's crawl of rooms' dailies (2026-12-01), behind SYNC_TOKEN.
  require('./player-places').mountRoutes(app, base);
  settleReminders.schedule({ getDb: deps.getDb, saveDatabase: deps.saveDatabase, sendMail: deps.sendMail, webpush: deps.webpush, vapidConfigured: deps.vapidConfigured });
  // Play-money tables (docs/play-money-platform.md): the scheduler's half; the tables run in tables/server.mjs.
  playTables.mountRoutes(app, { ...base, isAppAdmin: deps.isAppAdmin, jwt: deps.jwt, isBlocked: safety.isBlocked, sendPushToAdmin: deps.sendPushToAdmin, webpush: deps.webpush });
  // Links that open in the app (Features 47): Apple and Android check these before they hand a
  // futurega.me/h/, /shared/ or /i/ link to the installed app. Android's needs the signing key's
  // fingerprint (ANDROID_CERT_SHA256); without it the file is not served and links stay in the browser.
  app.get('/.well-known/apple-app-site-association', (req, res) => {
    const team = process.env.APNS_TEAM_ID || '27TK6846H8';
    const bundle = process.env.APNS_BUNDLE_ID || 'app.futurega.me.beta';
    const id = `${team}.${bundle}`;
    res.set('Cache-Control', 'public, max-age=3600');
    res.type('application/json').send(JSON.stringify({
      applinks: {
        apps: [],
        details: [{
          appID: id, appIDs: [id],
          paths: ['/h/*', '/shared/*', '/i/*'],
          components: [{ '/': '/h/*' }, { '/': '/shared/*' }, { '/': '/i/*' }],
        }],
      },
    }));
  });
  app.get('/.well-known/assetlinks.json', (req, res) => {
    const fp = String(process.env.ANDROID_CERT_SHA256 || '').trim();
    if (!fp) return res.status(404).type('application/json').send('[]');
    res.set('Cache-Control', 'public, max-age=3600');
    res.json([{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: process.env.ANDROID_PACKAGE || 'app.futurega.me.beta', sha256_cert_fingerprints: fp.split(',').map((x) => x.trim()) } }]);
  });
  const g = playerPush.deliveryDecision();
  console.log(`[push] player delivery is ${g.on ? 'ON' : 'OFF'} on this instance (${g.why})`);
}

/**
 * One thing a player should hear of: a line in the bell (player_notices) and, where they want that
 * kind and delivery is on, a push. Never throws; resolves to the push's answer.
 */
async function notify(userId, kind, { title, body = null, url = null, ref = null, pushKind = kind, groupId = null, mention = false, bell = true } = {}) {
  try {
    if (bell) notices.add(deps.getDb(), userId, { kind, title, body, url, ref });
    return await push.send(userId, pushKind, { title, body, url, ref: ref ? `${kind}:${ref}` : null, groupId, mention });
  } catch (err) {
    console.error('[notify] failed:', err && err.message);
    return { sent: false, why: 'error' };
  }
}

/**
 * After a feed upsert (Features 4), given the snapshot eventChanges.before(db) took before it: tell each
 * player who saved a changed event, in the bell and (for a date, time, buy-in or a cancellation) by push.
 * `carried(row)` says whether the run still holds a row; `venues` which series it covered.
 */
/** What a feed run is compared against (Features 4 and 8): the saved feed rows and the series held. */
function beforeFeedRun(db) {
  let saved = null, venues = null;
  try { saved = eventChanges.before(db); } catch (_) { saved = null; }
  try { venues = roomFollows.venuesNow(db); } catch (_) { venues = null; }
  return { saved, venues };
}

async function afterFeedRun(db, snap, { carried = null, venues = null } = {}) {
  if (!snap) return 0;
  // A new series at a room someone follows (Features 8).
  try {
    const fresh = roomFollows.newSeries(db, snap.venues);
    for (const { userId, series } of roomFollows.followersOf(db, fresh)) {
      await notify(userId, 'follows', {
        title: `New at ${series.room}: ${series.venue}`,
        body: `${series.count} event${series.count === 1 ? '' : 's'}${series.first ? `, from ${series.first}` : ''}`,
        url: `/?find=${encodeURIComponent(series.venue)}`, ref: series.venue,
      });
    }
  } catch (err) { console.error('[follows] new series:', err.message); }
  if (!snap.saved || !snap.saved.size) return 0;
  try {
    const changes = eventChanges.after(db, snap.saved, { carried, venues });
    // A bell line per change, at most one push per player and event (a nudge of a few minutes pushes nothing).
    for (const { userId, bell, push: p } of eventChanges.noticesFor(db, changes)) {
      for (const b of bell) await notify(userId, 'changes', { ...b, url: '/#/schedule/mine', pushKind: 'none' });
      if (p) await notify(userId, 'changes', { ...p, url: '/#/schedule/mine', bell: false });
    }
    if (changes.length) {
      console.log(`[event-changes] ${changes.length} change(s) to saved events`);
      if (deps && deps.saveDatabase) await deps.saveDatabase();
    }
    return changes.length;
  } catch (err) {
    console.error('[event-changes] compare failed:', err.message);
    return 0;
  }
}

module.exports = {
  beforeFeedRun, afterFeedRun, eventChanges,
  init, migrateAll, mountAll, notify, USER_TABLES,
  get push() { return push; },
  notices, safety, accountSecurity, playerPush, invites, feedback, appleSignin, handSocial,
};
