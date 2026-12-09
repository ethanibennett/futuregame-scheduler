require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const fs = require('fs').promises;
const fsSync = require('fs'); // the synchronous API, for boot-time and small reads
const path = require('path');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const compression = require('compression');
const { createSlidingWindowLimiter, authLimitMiddleware, ipKey, accountKey, resolveTrustProxy } = require('./lib/auth-limiter');
const { PDFParse } = require('pdf-parse');
const initSqlJs = require('sql.js');
const { parseWSOP2025Schedule, getWSOPRake } = require('./parsers/wsop-parser');
const { parseGenericSchedule, detectFormat } = require('./parsers/generic-parser');
const nodemailer = require('nodemailer');
const webpush = require('web-push');
const sampleTournaments = require('./sample-data');
const Anthropic = require('@anthropic-ai/sdk');

// ── Schedule document archiving ──
// Folder layout: schedule-docs/<Venue>/schedules/  — event listings, PDFs, images
//                schedule-docs/<Venue>/structures/ — blind structures, level sheets
const SCHEDULE_DOCS_DIR = path.join(__dirname, 'schedule-docs');
async function archiveScheduleDoc(venue, filename, buffer, docType) {
  try {
    const safeVenue = (venue || 'unknown').replace(/[^a-zA-Z0-9 _\-\/]/g, '').trim();
    const subDir = docType === 'structure' ? 'structures' : 'schedules';
    const venueDir = path.join(SCHEDULE_DOCS_DIR, safeVenue, subDir);
    await fs.mkdir(venueDir, { recursive: true });
    const safeName = filename.replace(/[^a-zA-Z0-9._\-]/g, '_');
    const ts = new Date().toISOString().slice(0, 10);
    const dest = path.join(venueDir, `${ts}_${safeName}`);
    await fs.writeFile(dest, buffer);
    console.log(`[ScheduleDocs] Archived ${(buffer.length / 1024).toFixed(0)}KB ${subDir} → ${dest}`);
    return dest;
  } catch (err) {
    console.error('[ScheduleDocs] Archive failed:', err.message);
    return null;
  }
}

// ── Web Push (VAPID) setup ──
if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:admin@futurega.me',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
  console.log('Web Push configured');
} else {
  console.log('Web Push not configured — VAPID keys missing');
}

const app = express();
const PORT = process.env.PORT || 3001;

// Behind Render's proxy every connection comes from the proxy, so without this
// req.ip is the proxy's address and every IP-keyed limiter (auth, admin,
// staking) is one bucket shared by all users. One hop on Render by default;
// TRUST_PROXY overrides. See resolveTrustProxy in lib/auth-limiter.js.
app.set('trust proxy', resolveTrustProxy());

// ── Exchange rate cache ─────────────────────────────────────
const SUPPORTED_CURRENCIES = ['USD','EUR','GBP','CAD','AUD','JPY','CHF','SEK','DKK','NOK','CZK','PLN','HKD','SGD','BRL','MXN','INR','CNY'];
const RATE_CACHE_TTL = 6 * 60 * 60 * 1000; // 6 hours
const exchangeRateCache = { rates: null, base: 'USD', fetchedAt: 0, stale: false };
const FALLBACK_RATES = { EUR:0.91, GBP:0.79, CAD:1.36, AUD:1.53, JPY:149.5, CHF:0.88, SEK:10.3, DKK:6.8, NOK:10.5, CZK:23.1, PLN:4.0, HKD:7.8, SGD:1.34, BRL:5.0, MXN:17.2, INR:83.1, CNY:7.24, USD:1 };
// Every rates object handed out carries the ECB history as rates.on(day) (lib/fx-history.js, 2026-12-04), so
// lib/analytics.js convert(…, rates, day) counts a dated amount at its own day's rate. Not enumerable: never in JSON.
const fxHistory = require('./lib/fx-history');
async function fetchExchangeRates() {
  const out = await fetchCurrentRates();
  if (out && out.rates) fxHistory.attach(out.rates);
  return out;
}
async function fetchCurrentRates() {
  if (exchangeRateCache.rates && Date.now() - exchangeRateCache.fetchedAt < RATE_CACHE_TTL) {
    return exchangeRateCache;
  }
  try {
    const resp = await fetch('https://open.er-api.com/v6/latest/USD');
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    const filtered = {};
    for (const c of SUPPORTED_CURRENCIES) {
      if (data.rates[c]) filtered[c] = data.rates[c];
    }
    exchangeRateCache.rates = filtered;
    exchangeRateCache.fetchedAt = Date.now();
    exchangeRateCache.stale = false;
    console.log('Exchange rates updated');
    return exchangeRateCache;
  } catch (e) {
    console.log('Exchange rate fetch failed:', e.message);
    if (exchangeRateCache.rates) {
      exchangeRateCache.stale = true;
      return exchangeRateCache;
    }
    exchangeRateCache.rates = { ...FALLBACK_RATES };
    exchangeRateCache.fetchedAt = 0;
    exchangeRateCache.stale = true;
    return exchangeRateCache;
  }
}
// Pre-fetch on startup (non-blocking)
fetchExchangeRates().catch(() => {});

// ── Secrets ──────────────────────────────────────────────────
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('FATAL: JWT_SECRET environment variable is required.');
  process.exit(1);
}

// ── Security middleware ──────────────────────────────────────

// Helmet — security headers, with Content-Security-Policy off (the app does not define one).
app.use(helmet({
  contentSecurityPolicy: false,
}));

// CORS — every origin is allowed (the app is public; the native app, curl and same-origin requests
// send none). The request's origin is reflected, with credentials.
app.use(cors({ origin: true, credentials: true }));

// Response compression. Server-Sent Events are excluded: compression buffers
// its output until a chunk fills, so a gzipped event stream would deliver
// nothing until ~16 KB of events had queued (the 30 s heartbeat alone would
// take hours). text/event-stream IS compressible by default, so it has to be
// excluded explicitly; the Content-Type is set before flushHeaders(), which is
// when this filter runs.
app.use(compression({
  filter: (req, res) => {
    const type = String(res.getHeader('Content-Type') || '');
    if (type.startsWith('text/event-stream')) return false;
    return compression.filter(req, res);
  },
}));

// Brute-force protection for the credential routes: 10 attempts per 15 minutes,
// sliding window, counted per client IP AND per account (the email named in the
// request), with each route family keeping its own windows. A correct password
// gives its attempt back and clears the account's window, so only failures
// accumulate. 429 + Retry-After when any key is full. See lib/auth-limiter.js.
const AUTH_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 };
const authAttempts = createSlidingWindowLimiter(AUTH_LIMIT);
const authKeys = (scope, accountField) => (req) => {
  const ip = ipKey(req);
  const acct = accountField ? accountKey(req.body && req.body[accountField]) : null;
  return [ip && `${scope}:${ip}`, acct && `${scope}:${acct}`];
};
const loginLimit = authLimitMiddleware(authAttempts, authKeys('login', 'email'), { label: 'login' });
const registerLimit = authLimitMiddleware(authAttempts, authKeys('register'), { label: 'register' });
const forgotLimit = authLimitMiddleware(authAttempts, authKeys('forgot', 'email'), { label: 'forgot-password' });
const resetLimit = authLimitMiddleware(authAttempts, authKeys('reset'), { label: 'reset-password' });
// A password or email change in Settings (Features 42): the same windows, per address.
const accountLimit = authLimitMiddleware(authAttempts, authKeys('account'), { label: 'account-change' });

// Rate limiters for sensitive endpoints (applied per-route below)
const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts.' },
});

// ── Email transporter (password resets) ──────────────────────
let mailTransporter = null;
if (process.env.SMTP_HOST) {
  mailTransporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: parseInt(process.env.SMTP_PORT || '587', 10) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
  console.log('Mail transporter configured');
} else {
  console.log('SMTP not configured — password reset emails will be logged to console');
}

/** One email (Features 42: an address change). Logged instead where SMTP is not set up. */
// attachments: nodemailer's [{ filename, content }] (the monthly bankroll copy, lib/monthly-export.js).
async function sendMail(toEmail, subject, html, devLine, attachments) {
  if (mailTransporter) {
    await mailTransporter.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to: toEmail, subject, html, ...(attachments ? { attachments } : {}) });
  } else {
    console.log(`[DEV] mail to ${toEmail}: ${subject}${devLine ? ' ' + devLine : ''}`);
  }
}

async function sendResetEmail(toEmail, resetToken) {
  const appUrl = process.env.APP_URL || `http://localhost:${PORT}`;
  const resetLink = `${appUrl}/#reset?token=${resetToken}`;
  const subject = 'Password Reset - futuregame';
  const html = `
    <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
      <h2>Password Reset</h2>
      <p>You requested a password reset for your futuregame account.</p>
      <p><a href="${resetLink}" style="display:inline-block;padding:12px 24px;background:#555;color:#fff;text-decoration:none;border-radius:6px;">Reset Password</a></p>
      <p style="color:#888;font-size:0.85em;">This link expires in 1 hour. If you didn't request this, ignore this email.</p>
    </div>
  `;

  if (mailTransporter) {
    await mailTransporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: toEmail,
      subject,
      html,
    });
  } else {
    console.log(`[DEV] Password reset link for ${toEmail}: ${resetLink}`);
  }
}

app.use(express.json({ limit: '50mb' }));

// Health check for zero-downtime deploys
app.get('/health', (req, res) => res.json({ status: 'ok' }));

// The two sites keep their own pages (play.futurega.me, below): the play page's files (its page, its service worker,
// which shows "your turn" pushes, and its manifest) are not served on futurega.me, and no page of the app's is served
// on the play host.
const PLAY_HOSTS = new Set(String(process.env.PLAY_HOSTS || 'play.futurega.me').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean));
const isPlayHost = (req) => PLAY_HOSTS.has(String(req.hostname || '').toLowerCase());
const PLAY_FILES = new Set(['/play.html', '/play-sw.js', '/play-manifest.json']);
app.use((req, res, next) => {
  if (!isPlayHost(req)) return PLAY_FILES.has(req.path) ? res.status(404).end() : next();
  if (req.path.endsWith('.html') && req.path !== '/play.html') return res.redirect(302, '/');
  return next();
});

// Serve frontend — now the Vite build output in public-vite/.
// Vite fingerprints bundled JS/CSS under /assets/*, so those are safe to cache
// aggressively; HTML stays uncached so new deploys pick up new asset hashes.
app.use(express.static(path.join(__dirname, 'public-vite'), {
  index: false, // Don't auto-serve index.html — we handle it explicitly below
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.set('Pragma', 'no-cache');
      res.set('Expires', '0');
      res.set('Surrogate-Control', 'no-store');
    } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
      // Hashed filenames — safe to cache forever
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.set('Cache-Control', 'no-cache'); // always revalidate un-hashed scripts
    }
  }
}));

// ── play.futurega.me: the play-money tables' own site (owner, 2026-11-22: "deploy to play.futurega.me, no effect on the
// mobile app"). The same server and API on another host: every page there is play.html (vite-app/src/play-main.jsx, the
// sign-in and the tables; an invite is /join/<token>), never the app. The build's files were answered above, the API is
// below. PLAY_HOSTS (above) lists the hosts (comma separated; a scratch server's test names its own). Not indexed.
function servePlay(req, res) {
  let html;
  try { html = fsSync.readFileSync(path.join(__dirname, 'public-vite', 'play.html'), 'utf8'); }
  catch (err) { console.error('Play page: no play.html in public-vite:', err.message); return res.status(503).send('Unavailable'); }
  html = html.replace('</head>', `<meta name="build-version" content="${BUILD_VERSION}">\n<meta name="robots" content="noindex">\n</head>`);
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  res.type('html').send(html);
}
app.use((req, res, next) => {
  if (!isPlayHost(req)) return next();
  if (req.path.startsWith('/api/') || req.path === '/health') return next();
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(404).end();
  return servePlay(req, res);
});

// ── The owner's gate (requireHamBasic) and the shared session cookie ──
// requireHamBasic guards what a browser reaches by navigation or the dashboard calls server to server,
// neither of which carries the app's bearer token: the /cash watcher proxy and the backer routes kept
// at /console/api/backers/* (seam #1). Only the owner passes. The main app authenticates via a Bearer
// JWT in localStorage (header-only, so it never rides a plain navigation), so we ALSO issue that same
// JWT as an httpOnly cookie at login, and the gate accepts a valid cookie for the owner. HTTP Basic
// Auth (verified with bcrypt against the owner's row; "ham" or ham's email as the username) stays as
// a fallback (native app + first-time seed).
const SESSION_COOKIE = 'fg_session';
const SESSION_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000; // match the JWT's 90d expiry
function setSessionCookie(res, token) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,   // JS can't read it → XSS can't exfiltrate (unlike localStorage)
    secure: true,     // HTTPS only
    sameSite: 'lax',  // sent on top-level navigation, NOT on cross-site POST (CSRF-safe)
    path: '/',
    maxAge: SESSION_MAX_AGE_MS,
  });
}
function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (_) { return null; }
    }
  }
  return null;
}
// True iff a valid, unexpired session cookie belongs to the console owner (ham).
// The console owner's STABLE user id — resolved once at boot. Authorizing on the
// id (not the mutable, case-variant `username` string) is what prevents a
// look-alike account like 'HAM' from being treated as the owner. Resolves to the
// ORIGINAL 'ham' (lowest id whose username case-insensitively equals 'ham');
// env CONSOLE_OWNER_USER_ID overrides.
let HAM_OWNER_ID = null;
function resolveHamOwnerId() {
  const envId = Number(process.env.CONSOLE_OWNER_USER_ID);
  if (Number.isInteger(envId) && envId > 0) { HAM_OWNER_ID = envId; console.log(`[console] owner id = ${envId} (env)`); return; }
  try {
    const s = db.prepare("SELECT id FROM users WHERE LOWER(username) = 'ham' ORDER BY id ASC LIMIT 1");
    let id = null; while (s.step()) id = s.getAsObject().id; s.free();
    HAM_OWNER_ID = id != null ? Number(id) : null;
  } catch (e) { console.error('[console] resolveHamOwnerId:', e && e.message); }
  console.log(HAM_OWNER_ID != null
    ? `[console] owner id = ${HAM_OWNER_ID}`
    : '[console] owner id UNRESOLVED — /console cookie SSO disabled (Basic Auth only)');
}
function consoleSessionOk(req) {
  if (HAM_OWNER_ID == null) return false; // owner unknown → never trust a cookie
  const tok = readCookie(req, SESSION_COOKIE);
  if (!tok) return false;
  try {
    // Pin HS256 so a forged alg:none / algorithm-confusion token can't verify.
    const decoded = jwt.verify(tok, JWT_SECRET, { algorithms: ['HS256'] });
    // Authorize on the STABLE id, never the username string. Exclude guests.
    return !!decoded && !decoded.isGuest && Number(decoded.id) === HAM_OWNER_ID && !sessionRefusal(decoded);
  } catch (_) {
    return false;
  }
}

async function requireHamBasic(req, res, next) {
  const challenge = () => {
    res.set('WWW-Authenticate', 'Basic realm="WSOP 2027 Console", charset="UTF-8"');
    res.status(401).type('txt').send('Authentication required — WSOP 2027 Console is private.');
  };
  // (1) Accept a valid futurega.me session cookie for the owner — no popup.
  if (consoleSessionOk(req)) return next();
  // (2) Fall back to Basic Auth (native app, or first-time seed of the cookie).
  try {
    const [scheme, encoded] = (req.headers['authorization'] || '').split(' ');
    if (scheme !== 'Basic' || !encoded) return challenge();
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    const login = sep >= 0 ? decoded.slice(0, sep) : decoded;
    const password = sep >= 0 ? decoded.slice(sep + 1) : '';

    if (HAM_OWNER_ID == null) return challenge(); // owner unresolved → deny
    // Load the OWNER by stable id — NOT by the client-supplied login string — so
    // a look-alike account ('HAM', or a row matching by email) can't be used to
    // authenticate. The password is checked against the owner's hash only.
    const stmt = db.prepare('SELECT id, username, email, password FROM users WHERE id = ?');
    stmt.bind([HAM_OWNER_ID]);
    let owner = null;
    while (stmt.step()) owner = stmt.getAsObject();
    stmt.free();
    if (!owner) return challenge();

    // Basic Auth checks the OWNER's password on every request that carries it,
    // so it is a password oracle for the most privileged account and gets the
    // same brute-force limit as /api/login: per IP and for the owner account.
    // Only presented credentials count, a correct password gives its attempt
    // back, and the session-cookie path above never reaches this point — so a
    // flood of bad guesses cannot lock the owner out of a browser that is
    // already signed in.
    const basicKeys = [ipKey(req), 'acct:console-owner'].filter(Boolean).map((k) => `console:${k}`);
    let wait = 0;
    for (const k of basicKeys) wait = Math.max(wait, authAttempts.retryAfter(k));
    if (wait > 0) {
      console.warn(`[auth-limit] console basic 429 (${basicKeys.join(' ')}) retry in ${wait}s`);
      res.set('Retry-After', String(wait));
      return res.status(429).type('txt').send('Too many attempts, please try again later.');
    }
    const basicStamps = basicKeys.map((k) => [k, authAttempts.hit(k)]);

    const loginNamesOwner =
      String(login).toLowerCase() === String(owner.username || '').toLowerCase() ||
      String(login).toLowerCase() === String(owner.email || '').toLowerCase();
    const ok = loginNamesOwner && (await bcrypt.compare(password, owner.password));
    if (!ok) return challenge();
    for (const [k, stamp] of basicStamps) authAttempts.refund(k, stamp);
    authAttempts.clear('console:acct:console-owner');
    // Seed the shared session cookie so subsequent requests (and the main app)
    // recognise the session without re-prompting — this is what stops the popup
    // recurring, and unifies with the futurega.me login.
    try {
      setSessionCookie(res, signSession(owner));
    } catch (_) { /* non-fatal: auth still succeeds without the cookie */ }
    next();
  } catch (err) {
    console.error('[console] basic-auth error:', err);
    return challenge();
  }
}

// ── Live cash-game watcher (futurega.me/cash) ────────────────────────────────
// The watcher is its own project (D:\projects\cash-game-watcher) on its own Render
// service at cashwatcher.futurega.me. We do NOT duplicate its data — this is a
// read-only reverse proxy so the page is SAME-ORIGIN with futurega.me.
//
// Why a proxy and not just a link: `fg_session` is a HOST-ONLY cookie —
// setSessionCookie() sets no `domain`, so it is scoped to futurega.me exactly and
// never reaches cashwatcher.futurega.me. That subdomain therefore always fell back
// to a Basic prompt, and "logged into futurega.me" never carried. Serving under
// /cash puts the page on the origin the cookie is already scoped to. (The
// alternative — widening the cookie to .futurega.me — would send the session to
// every present and future subdomain for one page's benefit.)
//
// Auth: requireHamBasic gates the edge exactly like /console, then the SAME
// fg_session cookie is forwarded upstream; cashwatcher verifies the identical
// HS256 JWT against the shared JWT_SECRET. No new secret is introduced.
const CASHWATCHER_URL = (process.env.CASHWATCHER_URL || 'https://cashwatcher.futurega.me').replace(/\/$/, '');

app.use('/cash', requireHamBasic, async (req, res) => {
  // Read-only. The upstream ingest routes take a different bearer (INGEST_TOKEN)
  // and must never be reachable behind a browser session, so they are refused here
  // rather than relying on the upstream to reject them.
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).type('txt').send('method not allowed');
  }
  const upstreamPath = req.url || '/';
  if (/^\/api\/(sweep\/)?ingest/.test(upstreamPath)) {
    return res.status(404).type('txt').send('not found');
  }

  let upstream;
  try {
    upstream = await fetch(`${CASHWATCHER_URL}${upstreamPath}`, {
      method: req.method,
      headers: {
        ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
        accept: req.headers.accept || '*/*',
        // Tells the page it is mounted under a path, so its own fetches become
        // /cash/api/... instead of hitting THIS host's /api.
        'x-cgw-base': '/cash',
      },
      redirect: 'manual',
    });
  } catch (err) {
    console.error('[cash] upstream unreachable:', err && err.message);
    return res.status(503).type('txt').send('cash watcher offline');
  }

  // A 401 here means the edge accepted a session the upstream refused — a config
  // mismatch, not a user problem. Forwarding it would pop a Basic dialog in the
  // browser for a page the user is already authenticated for, so say what happened.
  if (upstream.status === 401) {
    console.error('[cash] upstream rejected a session the edge accepted — check JWT_SECRET / CONSOLE_OWNER_USER_ID parity');
    return res.status(502).type('txt').send('cash watcher rejected the session');
  }

  const body = Buffer.from(await upstream.arrayBuffer());
  const type = upstream.headers.get('content-type');
  if (type) res.type(type);
  res.status(upstream.status).send(body);
});

// ── Cash watcher, IN-APP (Bearer-gated JSON proxy) ───────────────────────────
// The /cash proxy above hands the watcher's own status PAGE to a browser
// session (the fg_session cookie, or Basic). The native app has neither — it
// carries a Bearer JWT — and it wants the DATA rendered inside its own UI, not
// the status page. So this sibling accepts the app's Bearer token, gates it to
// the app-admin usernames, and forwards the read API upstream under a freshly
// minted OWNER session: the watcher is single-user and only authorises the
// owner id, and the chosen policy is that every app admin sees the owner's cash
// data. Read-only, and the ingest routes are refused here as under /cash.
const APP_ADMIN_USERNAMES = new Set(['ham', 'ham5', 'claude']);
// The same list as a SQL IN-list, for the admin-alert recipient queries. Constants, never input.
const ADMIN_USERNAMES_SQL = [...APP_ADMIN_USERNAMES].map((u) => `'${u.replace(/'/g, "''")}'`).join(', ');

// The write allowlist for SHARED tournament data, mounted on every admin write route (event edit,
// overrides, venue colours, export and sync, the users list, subscription grant) and on the
// schedule-import routes, which once had only requireRegistered: any signed-up user could upsert
// over the shared schedule and spend the server's Anthropic key. Mount it BEFORE multer so a
// refused request never writes its upload to disk.
const EVENT_EDITOR_USERNAMES = new Set(['ham', 'ham5']);
function requireEventEditor(req, res, next) {
  const u = String((req.user && req.user.username) || '').toLowerCase();
  if (!req.user || req.user.isGuest || !EVENT_EDITOR_USERNAMES.has(u)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
}

// App admins only (the APP_ADMIN_USERNAMES the client also gates on). For whole feature areas the
// app shows only to admins: the solver/trainer API and staking. Those routes used to check just
// for a token, so a guest token could drive the solver and any account could use staking; the UI
// hid them but the server didn't (owner decision 2026-10-08: gate them).
function requireAppAdmin(req, res, next) {
  const u = String((req.user && req.user.username) || '').toLowerCase();
  if (!req.user || req.user.isGuest || !APP_ADMIN_USERNAMES.has(u)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
}
app.use('/api/solver', authenticateToken, requireAppAdmin);
// Staking for every player (owner, 2026-12-04, docs/catalogues/bankroll-standard 8): a registered account's own series,
// backers, agreements, settlement sheets and packages (every route below scopes by user_id); a guest is still refused.
// The standing roster (/api/staking/standing/*, the backers' payouts and page options) keeps its own requireAppAdmin and
// console-owner check per route: it is the dashboard's one person's.
app.use('/api/staking', authenticateToken, requireRegistered);

// Every admin check in this file (the two sets above and the quick-add gate) trusts the USERNAME
// in the JWT. Registration already refuses case-insensitive
// duplicates, so an admin name is safe once its account exists — but a name in the list with no
// account behind it is free for anyone to sign up as. Reserve them all outright.
const RESERVED_USERNAMES = new Set([...APP_ADMIN_USERNAMES, ...EVENT_EDITOR_USERNAMES]);

/* A username made from a sign-up's name: lower case, accents dropped, words joined by dots, only
   the characters a username allows, at most 16 before a number. A reserved or taken name gets the
   first free number from 2 (pat.player2). */
function deriveUsername(realName) {
  const base = String(realName || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 16).replace(/\.+$/, '') || 'player';
  const stem = base.length >= 2 ? base : 'player';
  const free = (name) => {
    if (RESERVED_USERNAMES.has(name) || APP_ADMIN_USERNAMES.has(name)) return false;
    const r = db.exec('SELECT 1 FROM users WHERE LOWER(username) = ?', [name]);
    return !(r.length && r[0].values.length);
  };
  if (free(stem)) return stem;
  for (let n = 2; n < 10000; n++) if (free(stem + n)) return stem + n;
  return stem + Date.now().toString(36).slice(-4);
}

// /cash/games is the heatmap's catalog: every (room, game, stakes) the watcher has ever recorded,
// a full scan of its history (over a second on the box, longer on the hosted copy). It changes only
// by a few counts between polls, so it is kept here and served at once, refreshed in the background
// once it is a minute old (owner, 2026-10-17: "the heat map just took too long to load"; five minutes until
// 2026-11-21, which kept a new location's rooms off the heatmap's list that long: "It's VERY slow"). A location
// change drops it, so the next read waits for the new rooms rather than serving the old ones, and for two
// minutes after it the cache is refreshed every 5 s: the new rooms' sweep games (weeks of history the box sends
// a few seconds after the room list) would otherwise stay off the list a minute or more ("no heatmaps for
// columbus, oh", 2026-11-21).
const CASH_GAMES_TTL_MS = 60 * 1000;
const CASH_GAMES_SWITCH_TTL_MS = 5 * 1000;
const CASH_GAMES_SWITCH_WINDOW_MS = 2 * 60 * 1000;
let cashGamesCache = null; // { at, type, body }
let cashGamesRefresh = null;
let cashLocationAt = 0; // when the location was last written
const cashGamesTtl = () => (Date.now() - cashLocationAt < CASH_GAMES_SWITCH_WINDOW_MS ? CASH_GAMES_SWITCH_TTL_MS : CASH_GAMES_TTL_MS);

// Every player since 2026-11-24 (owner: "Bring the cash tab online for non-admin users", each with a location of their
// own; lib/cash-locations.js). The admins steer and read the watcher's own location, exactly as before. A player's
// pick is kept here, the watcher is sent only the set of rounded points, and their reads go up with near= their point.
const cashLocations = require('./lib/cash-locations');
const mintCashOwnerCookie = () => `${SESSION_COOKIE}=${encodeURIComponent(jwt.sign({ id: HAM_OWNER_ID, username: 'ham' }, JWT_SECRET, { expiresIn: '10m' }))}`;
const cashSyncGate = cashLocations.syncDecision();
console.log(`[cash-players] sending players' locations to the watcher is ${cashSyncGate.on ? 'ON' : 'OFF'} (${cashSyncGate.why})`);
const cashPlayerSync = cashLocations.createSync({
  getDb: () => db,
  on: cashSyncGate.on,
  put: async (points) => {
    if (HAM_OWNER_ID == null) return null;
    const r = await fetch(`${CASHWATCHER_URL}/api/player-locations`, {
      method: 'PUT', redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: { cookie: mintCashOwnerCookie(), 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ points }),
    });
    if (!r.ok) { console.error(`[cash-players] the watcher refused the locations: HTTP ${r.status}`); return null; }
    return r.json();
  },
  fetchState: async () => {
    if (HAM_OWNER_ID == null) return null;
    const r = await fetch(`${CASHWATCHER_URL}/api/player-locations`, { headers: { cookie: mintCashOwnerCookie(), accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(10000) });
    return r.ok ? r.json() : null;
  },
  log: (m) => console.log(`[cash-players] ${m}`),
});
const cashPlayer = cashLocations.createPlayerHandler({
  getDb: () => db, saveDatabase, sync: cashPlayerSync, allowWrite: cashLocations.createWriteLimiter(),
  upstream: (pathAndQuery) => fetch(`${CASHWATCHER_URL}${pathAndQuery}`, { headers: { cookie: mintCashOwnerCookie(), accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(20000) }),
});
/** Whose board a user's cash alerts read: undefined = the owner's (an admin), a near= string = their own, null = none. */
function cashBoardFor(d, userId) {
  const r = d.exec('SELECT username FROM users WHERE id = ?', [userId]);
  const username = r.length && r[0].values.length ? String(r[0].values[0][0] || '') : '';
  if (APP_ADMIN_USERNAMES.has(username.toLowerCase())) return undefined;
  const loc = cashLocations.get(d, userId);
  return loc ? cashLocations.nearParam(loc) : null;
}

app.use('/api/cash', authenticateToken, (req, res) => {
  const u = String((req.user && req.user.username) || '').toLowerCase();
  const sub = req.url || '/'; // path AFTER /api/cash, e.g. '/current' or '/location'
  if (!APP_ADMIN_USERNAMES.has(u)) {
    if (!req.user || req.user.isGuest || !req.user.id) return res.status(403).json({ error: 'Sign in to see live cash games.' });
    if (HAM_OWNER_ID == null) return res.status(503).json({ error: 'cash watcher owner unresolved' });
    // The games catalog is the same for everyone (the heatmap offers only the rooms /venues names), so a player
    // reads it from the cache below; everything else is theirs.
    if (!(req.method === 'GET' && /^\/games(\?|$)/.test(sub))) {
      return void cashPlayer(req, res, sub).catch((err) => {
        console.error('[cash-players] request failed:', err && err.message);
        if (!res.headersSent) res.status(500).json({ error: 'cash request failed' });
      });
    }
  }
  // Reads are open; the one write we proxy is the location picker (SPEC §5).
  const isLocationWrite = req.method === 'POST' && /^\/location(\?|$)/.test(sub);
  if (req.method !== 'GET' && req.method !== 'HEAD' && !isLocationWrite) {
    return res.status(405).json({ error: 'method not allowed' });
  }
  if (/(^|\/)(sweep\/)?ingest/.test(sub)) {
    return res.status(404).json({ error: 'not found' });
  }
  if (HAM_OWNER_ID == null) {
    return res.status(503).json({ error: 'cash watcher owner unresolved' });
  }
  let ownerCookie;
  try {
    const tok = jwt.sign({ id: HAM_OWNER_ID, username: 'ham' }, JWT_SECRET, { expiresIn: '10m' });
    ownerCookie = `${SESSION_COOKIE}=${encodeURIComponent(tok)}`;
  } catch (e) {
    return res.status(500).json({ error: 'cash auth mint failed' });
  }
  const isGamesRead = req.method === 'GET' && /^\/games(\?|$)/.test(sub);
  const fetchGames = () => fetch(`${CASHWATCHER_URL}/api/games`, { headers: { cookie: ownerCookie, accept: 'application/json' }, redirect: 'manual' })
    .then(async (r) => {
      if (!r.ok) return null;
      const body = Buffer.from(await r.arrayBuffer());
      cashGamesCache = { at: Date.now(), type: r.headers.get('content-type'), body };
      return cashGamesCache;
    })
    .catch(() => null)
    .finally(() => { cashGamesRefresh = null; });
  // Within a switch's first two minutes a stale list is not served while it refreshes: the read waits, so the new
  // rooms' games show at the app's next look rather than the one after (served stale, each look got the list as it
  // was one refresh earlier, and the swept games arrived ~15 s late).
  const switchWindow = Date.now() - cashLocationAt < CASH_GAMES_SWITCH_WINDOW_MS;
  if (isGamesRead && cashGamesCache) {
    const stale = Date.now() - cashGamesCache.at > cashGamesTtl();
    if (stale && !cashGamesRefresh) cashGamesRefresh = fetchGames();
    if (!(stale && switchWindow)) {
      if (cashGamesCache.type) res.type(cashGamesCache.type);
      return res.status(200).send(cashGamesCache.body);
    }
  }
  if (isGamesRead && cashGamesRefresh) {
    const held = cashGamesCache;
    return cashGamesRefresh.then((c) => {
      if (!c) c = held; // a failed refresh falls back to the list already held
      if (!c) return res.status(503).json({ error: 'cash watcher offline' });
      if (c.type) res.type(c.type);
      res.status(200).send(c.body);
    });
  }
  (async () => {
    let upstream;
    try {
      const init = {
        method: req.method,
        headers: { cookie: ownerCookie, accept: 'application/json' },
        redirect: 'manual',
      };
      if (isLocationWrite) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(req.body || {});
      }
      upstream = await fetch(`${CASHWATCHER_URL}/api${sub}`, init);
    } catch (err) {
      console.error('[cash-app] upstream unreachable:', err && err.message);
      return res.status(503).json({ error: 'cash watcher offline' });
    }
    if (upstream.status === 401) {
      console.error('[cash-app] upstream rejected the minted owner session — check JWT_SECRET / CONSOLE_OWNER_USER_ID parity');
      return res.status(502).json({ error: 'cash watcher rejected the session' });
    }
    const body = Buffer.from(await upstream.arrayBuffer());
    const type = upstream.headers.get('content-type');
    if (type) res.type(type);
    if (isGamesRead && upstream.ok) cashGamesCache = { at: Date.now(), type, body };
    // A new location: the cached games are the old rooms', so the next read fetches afresh.
    if (isLocationWrite && upstream.ok) { cashGamesCache = null; cashLocationAt = Date.now(); }
    res.status(upstream.status).send(body);
  })();
});

// ── Backer-facing public surface (NOT under /console — backers have no creds) ──
// Access is gated purely by the unguessable token in the URL; each token sees
// only its own feed.
const { checkDashboardToken, makePreviousTokenWarner } = require('./lib/dashboard-token');
const { clockForEvent, probeProviders } = require('./lib/live-clocks');
const { retainsPastFeedRow, RETAIN_DAYS } = require('./lib/feed-prune');
const feedDuplicates = require('./lib/feed-duplicates');
const bankrolls = require('./lib/bankrolls');
const bankrollLedger = require('./lib/bankroll-ledger');
const bankrollManagement = require('./lib/bankroll-management');
const bankrollImport = require('./lib/bankroll-import');
const cashSessions = require('./lib/cash-sessions');
const growth = require('./lib/growth');   // first-party growth measurement (launch plan, action 5)
const registrationCodes = require('./lib/registration-codes');   // Create Account's optional code (BTG's card back)
const features = require('./lib/feature-mounts');   // the Features catalogue's modules (docs/catalogues/features)
const appleBilling = require('./lib/billing/apple');   // App Store purchases on the account (launch plan, action 10)
const attribution = require('./lib/attribution');   // SKAdNetwork / AdAttributionKit postback copies, Apple Ads (launch plan §13)
const billingFeatures = require('./lib/billing/features');   // what each plan unlocks; PAYWALL_LIVE off = all open
const bankrollTransactions = require('./lib/bankroll-transactions');
const { validateHomeLayout, parseStoredHomeLayout } = require('./lib/home-layout');
const moneyMerge = require('./lib/money-merge');
// The dashboard import (docs/bankroll-merge.md §8-9, Phase 5): pull, stage, plan, commit, undo, delta.
const moneyImport = require('./lib/money-import');
// Series staking settlement (docs/bankroll-merge.md §10): the calculator, settle, paid -> ledger.
const stakingSettlement = require('./lib/staking/settlement');
// The rules where a backer type's meaning is a choice (§10, open questions). Defaults are the
// standard staking-market meanings; STAKING_SETTLEMENT_RULES (JSON) overrides any of them. Read
// once at boot; the boot log says which are live.
const STAKING_RULES = stakingSettlement.resolveRules(process.env.STAKING_SETTLEMENT_RULES || null);
// The backer surface (feed, digest, delivery gate and sweep, link rotation): lib/backer-surface.js.
const backerSurface = require('./lib/backer-surface');
// The Notify tap: a result's backer shares, sent by the owner's tap and followed silently after
// (lib/staking/notify.js; docs/bankroll-merge.md "Notify tap").
const notifyTap = require('./lib/staking/notify');
const standingLive = require('./lib/staking/live');
const ownerApi = require('./lib/owner-api');
const moneyHomes = require('./lib/money-homes');
const standingPayouts = require('./lib/staking/payouts');
// Every write to a result runs this after its own write and before the save: a result some backer
// was notified of carries its shares with it (owner Q2: nobody is told), a deleted one voids them.
// A result nobody notified costs one indexed lookup and is never touched. A failure here is logged
// and never fails the write it follows. The log names the result, never a backer or a token.
function followShares(table, ids) {
  let owned = null;
  for (const raw of ids) {
    const id = Number(raw);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    try {
      if (ids.length > 1) { owned = owned || notifyTap.refsWithShares(db, table); if (!owned.has(id)) continue; }
      const r = notifyTap.follow(db, { table, id }, { rates: exchangeRateCache.rates || FALLBACK_RATES });
      if (r.revised || r.voided) {
        console.log(`[backers] ${table} #${id} changed after its backers were notified: ${r.revised} share(s) followed it, ${r.voided} voided. Nobody was told.`);
      }
    } catch (err) {
      console.error(`[backers] could not carry ${table} #${id}'s shares with it:`, err && err.message);
    }
  }
}
const { fmtSignedCents, fmtHours, escapeHtml } = backerSurface;
const warnPreviousDashboardToken = makePreviousTokenWarner();

const BACKER_TOKEN_RE = backerSurface.BACKER_TOKEN_RE; // short base62 codes + legacy 32-hex

// Push service worker for the backer page (scope /b/). Must be registered
// before /b/:token so 'sw.js' isn't captured as a token.
app.get('/b/sw.js', (req, res) => {
  res.set('Content-Type', 'application/javascript; charset=utf-8');
  res.set('Cache-Control', 'no-cache');
  res.send(
    "self.addEventListener('push',function(e){var d={};try{d=e.data.json();}catch(_){}" +
    "e.waitUntil(self.registration.showNotification(d.title||'Update',{body:d.body||'',data:{url:d.url||'/'},tag:d.tag||'action'}));});" +
    "self.addEventListener('notificationclick',function(e){e.notification.close();" +
    "var u=(e.notification.data&&e.notification.data.url)||'/';" +
    "e.waitUntil(clients.matchAll({type:'window'}).then(function(cl){for(var i=0;i<cl.length;i++){if(cl[i].url.indexOf(u)>-1&&'focus'in cl[i])return cl[i].focus();}return clients.openWindow(u);}));});"
  );
});

// Public VAPID key so a backer's browser can subscribe.
app.get('/api/backer/vapid', (req, res) => {
  res.json({ key: process.env.VAPID_PUBLIC_KEY || null });
});

// A backer's own feed (their name, running share, per-session log).
app.get('/api/backer/:token/feed', (req, res) => {
  const token = String(req.params.token || '');
  if (!BACKER_TOKEN_RE.test(token)) return res.status(404).json({ error: 'Not found' });
  try {
    // lib/backer-surface.js buildFeed. BACKER_PAGE_SOURCE decides where the name, stakes and
    // opening come from: 'console' (the default, the dashboard-era roster in console_records,
    // exactly as before) or 'sql' (the backers table, console_records as the fallback). The
    // history is backer_events either way. docs/bankroll-merge.md §7.6; check
    // GET /api/staking/standing/parity before flipping it.
    // After the money cutover (standing_live cutover 'live', §11.4) the SQL source is the only one:
    // a token no backers row owns is not served from the old roster any more.
    const feed = backerSurface.buildFeed(db, token, { source: backerSurface.pageSource(), strict: backerSurface.pageSource() === 'sql' && standingLive.cutoverLive(db) });
    // Coming up this week (Features 21): only when the player turned it on for this backer, so a page
    // without it gets the feed byte for byte as before.
    const extras = require('./lib/backer-extras');
    if (feed && !feed.error && extras.optionsOf(db, token).comingUp) {
      const player = backerSurface.pagePlayer(db, token, { strict: backerSurface.pageSource() === 'sql' && standingLive.cutoverLive(db) });
      const up = extras.comingUp(db, player == null ? HAM_OWNER_ID : player, token, { source: backerSurface.pageSource() });
      if (up) feed.comingUp = up;
    }
    res.set('Cache-Control', 'no-store');
    res.json(feed);
  } catch (err) {
    console.error('Backer feed error:', err);
    res.status(500).json({ error: 'feed failed' });
  }
});

// The live beacon (lib/backer-live.js; owner, 2026-10-16): whether the player is at a table now, and
// what. The page polls it each minute while it is open; a token no roster knows is a 404, as a page.
app.get('/api/backer/:token/live', (req, res) => {
  const token = String(req.params.token || '');
  if (!BACKER_TOKEN_RE.test(token)) return res.status(404).json({ error: 'Not found' });
  try {
    const strict = backerSurface.pageSource() === 'sql' && standingLive.cutoverLive(db);
    const player = backerSurface.pagePlayer(db, token, { strict });
    if (player === undefined) return res.status(404).json({ error: 'Not found' });
    res.set('Cache-Control', 'no-store');
    const ownerOf = player == null ? HAM_OWNER_ID : player;
    let live = require('./lib/backer-live').liveSession(db, ownerOf, Date.now(), { withRun: true });
    const extras = require('./lib/backer-extras');
    // Only for a backer with action in what is being played (owner, 2026-11-15): a stake in its game, or a series
    // piece of the event. Anyone else's page shows no Playing now card at all.
    if (live && !extras.hasAction(db, ownerOf, token, live, { source: backerSurface.pageSource() })) live = null;
    if (live) {
      const runId = live.tournamentId;
      delete live.tournamentId;
      delete live.cashSessionId;
      // Sweat a run (Features 23): chips only, only where the player turned it on for this backer, only
      // for a run inside their stakes.
      if (live.kind === 'tournament' && runId && extras.optionsOf(db, token).sweat) {
        const sw = extras.sweat(db, ownerOf, token, runId, { source: backerSurface.pageSource() });
        if (sw) live.sweat = sw;
      }
    }
    res.json({ live });
  } catch (err) {
    console.error('Backer live error:', err);
    res.status(500).json({ error: 'live failed' });
  }
});

// The backer presses Settled on their page (or withdraws it): lib/staking/backer-settle.js. The link is
// the whole authentication, as for the feed. { action: 'confirm' | 'undo', amountCents: the balance shown }.
// The balance resets to $0 once the owner has pressed it too (Bankroll > Backers).
// Who hears about a Settled press (owner, 2026-10-19): the player ALWAYS hears of the backer's (the
// admin push: web push and the native app), and the backer hears of the player's when they turned
// notifications on for their page (sendBackerPush: their subscriptions, and only where backer
// delivery is on). Nobody is told of their own press, or of a repeated tap that changed nothing.
// The message names the backer and the amount, never a token.
function notifySettle(token, notice) {
  if (!notice) return;
  const usd = (c) => '$' + Math.round(Math.abs(Number(c) || 0) / 100).toLocaleString('en-US');
  const amt = usd(notice.amountCents);
  // A part (owner, 2026-10-23): "marked $500 of $1,200 settled"; cleared, "$700 remains".
  const of = notice.partial ? ` of ${usd(notice.balanceCents)}` : '';
  const left = notice.partial ? ` ${usd(notice.remainingCents)} remains.` : '';
  const who = notice.name || 'Your backer';
  if (notice.side === 'backer') {
    const [title, body] = notice.action === 'undo' ? ['Settled withdrawn', `${who} withdrew Settled (${amt}).`]
      : notice.completed ? ['Settled', notice.partial ? `${who} confirmed: ${amt} settled.${left}` : `${who} confirmed: ${amt} settled. Their balance is back to $0.`]
        : ['Settled?', `${who} marked ${amt}${of} settled. Confirm in Bankroll › Backers.`];
    sendPushToAdmin(title, body, '/#bankroll/backers').catch((err) => console.error('[backers] settle notice to the player failed:', err && err.message));
  } else {
    const [title, body] = notice.action === 'undo' ? ['Settled withdrawn', `Ethan withdrew Settled (${amt}).`]
      : notice.completed ? ['Settled', notice.partial ? `${amt} settled.${left}` : `${amt} settled. Your balance is back to $0.`]
        : ['Settled?', `Ethan marked ${amt}${of} settled. Confirm on your page.`];
    sendBackerPush(token, title, body, `/b/${token}`)
      .then((r) => { if (r && r.changed) saveDatabase().catch(() => {}); })
      .catch((err) => console.error('[backers] settle notice to the backer failed:', err && err.message));
  }
}

const backerSettleLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests, please try again later.' } });
app.post('/api/backer/:token/settle', backerSettleLimiter, async (req, res) => {
  const token = String(req.params.token || '');
  if (!BACKER_TOKEN_RE.test(token)) return res.status(404).json({ error: 'Not found' });
  try {
    res.set('Cache-Control', 'no-store');
    const out = backerSurface.settleOnPage(db, token, 'backer', req.body, { ownerId: HAM_OWNER_ID });
    if (out.status === 200) {
      await saveDatabase();
      if (out.body.completed) console.log('[backers] a settlement was confirmed by both sides (backer last)');
      notifySettle(token, out.notice);
    }
    res.status(out.status).json(out.body);
  } catch (err) {
    console.error('Backer settle error:', err && err.message);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// A backer enables push from their page.
app.post('/api/backer/:token/subscribe', async (req, res) => {
  const token = String(req.params.token || '');
  if (!BACKER_TOKEN_RE.test(token)) return res.status(404).json({ error: 'Not found' });
  try {
    const { subscription } = req.body || {};
    if (!subscription || !subscription.endpoint || !subscription.keys ||
        !subscription.keys.p256dh || !subscription.keys.auth) {
      return res.status(400).json({ error: 'Invalid subscription' });
    }
    db.run('DELETE FROM backer_push_subs WHERE endpoint = ?', [subscription.endpoint]);
    db.run(
      'INSERT INTO backer_push_subs (token, endpoint, keys_p256dh, keys_auth) VALUES (?, ?, ?, ?)',
      [token, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth]
    );
    await saveDatabase();
    res.json({ message: 'Subscribed' });
  } catch (err) {
    console.error('Backer subscribe error:', err);
    res.status(500).json({ error: 'Failed to subscribe' });
  }
});

// A backer turns push off from their page.
app.post('/api/backer/:token/unsubscribe', async (req, res) => {
  const token = String(req.params.token || '');
  if (!BACKER_TOKEN_RE.test(token)) return res.status(404).json({ error: 'Not found' });
  try {
    const { endpoint } = req.body || {};
    if (endpoint) db.run('DELETE FROM backer_push_subs WHERE token = ? AND endpoint = ?', [token, endpoint]);
    else db.run('DELETE FROM backer_push_subs WHERE token = ?', [token]);
    await saveDatabase();
    res.json({ message: 'Unsubscribed' });
  } catch (err) {
    console.error('Backer unsubscribe error:', err);
    res.status(500).json({ error: 'Failed to unsubscribe' });
  }
});

// The backer's private page: the app shell (public-vite/index.html), whose client renders
// components/BackerPage.jsx for a /b/<token> path with no login (App.jsx Root). The token in the
// URL is the backer's whole authentication, so the page is never cached or indexed, and the
// browser is told to send no Referer anywhere (no-referrer: a link out of the page cannot carry
// the token to another site). The manifest link is dropped: its start_url is the app's "/", and a
// backer who adds the page to their Home Screen (which iOS requires for web push) must come back
// to this page, not to the app's login.
function backerShell(html) {
  return html
    .replace(/\s*<link rel="manifest"[^>]*>/, '')
    .replace(/<title>[^<]*<\/title>/, '<title>Your action · futurega.me</title>')
    .replace('</head>',
      '<meta name="robots" content="noindex,nofollow">\n'
      + '<meta name="referrer" content="no-referrer">\n'
      + `<meta name="build-version" content="${BUILD_VERSION}">\n</head>`);
}
// A link that could never be a backer's: a person followed it, so a page, not a bare "Not found". Says
// the same as the page does for a link no roster knows (BackerPage.jsx).
const BACKER_GONE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer"><meta name="color-scheme" content="dark light"><title>futurega.me</title>
<style>body{margin:0;padding:3rem 1.5rem;background:#f5f5f5;color:#1a1a1a;font-family:system-ui,sans-serif;line-height:1.5}
h1{margin:0 0 .5rem;font:400 1.5rem Georgia,serif}p{margin:0;color:#666}
@media(prefers-color-scheme:dark){body{background:#111;color:#eee}p{color:#999}}</style></head>
<body><h1>This link isn&rsquo;t active</h1><p>Ask the player who sent it for a new one.</p></body></html>`;
app.get('/b/:token', (req, res) => {
  const token = String(req.params.token || '');
  if (!BACKER_TOKEN_RE.test(token)) {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.set('Referrer-Policy', 'no-referrer');
    return res.status(404).type('html').send(BACKER_GONE_HTML);
  }
  let html;
  try {
    html = fsSync.readFileSync(path.join(__dirname, 'public-vite', 'index.html'), 'utf8');
  } catch (err) {
    console.error('Backer page: no app shell to serve (public-vite/index.html):', err.message);
    return res.status(503).send('Unavailable');
  }
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.set('Referrer-Policy', 'no-referrer');
  res.type('html').send(backerShell(html));
});

// ── Dashboard seam #2 (departures board) ──
// The dashboard itself (summary/series/screensaver page) moved to the standalone
// service at dashboard.futurega.me (cutover 2026-08-09). It has no
// user_schedules/tournaments tables, so it fetches the dashboard user's upcoming
// schedule here, gated by the shared DASHBOARD_TOKEN (404 on mismatch, matching
// the backer routes' posture). The response is the already-mapped events array
// from computeDashboardEvents.
app.get('/api/schedule/:token/upcoming', (req, res) => {
  const token = String(req.params.token || '');
  if (!dashboardTokenOk(token)) return res.status(404).json({ error: 'Not found' });
  res.set('Cache-Control', 'no-store');
  try {
    res.json(computeDashboardEvents(new Date()));
  } catch (err) {
    console.error('Dashboard upcoming error:', err);
    res.status(500).json({ error: 'upcoming failed' });
  }
});

// Backer routes kept under their historical /console/api/backers/* paths (the
// standalone dashboard POSTs here over HTTP — seam #1) — each ham-gated
// directly now that the blanket /console gate is gone.

// Backer notifications (gated — only ham can send). The client sends a
// session summary + the computed per-backer cuts; we append each backer's
// event (dedup on token+session), recompute their running share, and fire
// their web-push. Returns per-recipient delivery + running total.
app.post('/console/api/backers/notify', requireHamBasic, async (req, res) => {
  try {
    const { session, recipients } = req.body || {};
    if (!session || typeof session.id !== 'string' || !Array.isArray(recipients)) {
      return res.status(400).json({ error: 'Bad payload' });
    }
    const ts = Date.now();
    const results = [];
    let changed = false;
    for (const r of recipients) {
      if (!r || typeof r.token !== 'string' || !/^[A-Za-z0-9]{6,64}$/.test(r.token)) continue;
      const pct = Number(r.pct) || 0;
      const shareCents = Math.round(Number(r.shareCents) || 0);
      db.run(
        `INSERT INTO backer_public (token, name, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(token) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`,
        [r.token, String(r.name || '').slice(0, 80), ts]
      );
      // A relayed share is delivered INLINE by this request (the push and text below), so it is
      // born delivered: source 'dashboard' and notified_* = its own share. The delivery sweep
      // (lib/backer-surface.js) only ever takes source 'ledger' rows, and these columns say the
      // same thing a second way, so a relayed share can never be delivered twice. Without the
      // columns (a database whose money-merge migration failed) the insert is the old one.
      const born = backerEventsHaveDeliveryColumns();
      db.run(
        `INSERT OR IGNORE INTO backer_events
           (id, token, session_id, ts, date, game, venue, hours, session_result_cents, pct, share_cents${born ? ', source, notified_share_cents, notified_at' : ''})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${born ? ", 'dashboard', ?, ?" : ''})`,
        [
          `${r.token}:${session.id}`, r.token, session.id, ts,
          String(session.date || ''), String(session.game || '').slice(0, 120),
          String(session.venue || '').slice(0, 80), Number(session.hours) || 0,
          Math.round(Number(session.resultCents) || 0), pct, shareCents,
          ...(born ? [shareCents, ts] : []),
        ]
      );
      const inserted = db.getRowsModified() > 0;
      if (inserted) changed = true;
      // Cumulative is computed AFTER the insert-or-ignore, so it reflects this
      // session once (a re-send finds the row already there and the sum is
      // unchanged — never double-counted). Add the backer's carry-in so the
      // "Running" figure matches their page.
      const cum = backerCumulativeCents(r.token) + Math.round(Number(r.openingCents) || 0);
      // Always attempt the push (not only on first record): a backer who
      // enabled notifications AFTER the first send still gets reached on a
      // re-send, while the dedup above keeps their running total correct.
      const title = `${session.game} — ${fmtSignedCents(shareCents)}`;
      const body =
        `${session.venue} · ${fmtHours(session.hours)} · session ${fmtSignedCents(session.resultCents)}. ` +
        `Your ${pct}% = ${fmtSignedCents(shareCents)}. Running: ${fmtSignedCents(cum)}.`;
      const out = await sendBackerPush(r.token, title, body, `/b/${r.token}`);
      if (out.changed) changed = true;
      // Per-session text (Twilio), if this backer has a phone on file.
      let smsStatus = 'none';
      if (r.sms && typeof r.sms === 'string') {
        smsStatus = await sendBackerSms(
          r.sms,
          `${session.game} at ${session.venue}: session ${fmtSignedCents(session.resultCents)} over ${fmtHours(session.hours)}. ` +
          `Your ${pct}% = ${fmtSignedCents(shareCents)}. Running ${fmtSignedCents(cum)}. futurega.me/b/${r.token}`
        );
      }
      results.push({
        token: r.token, name: r.name, sent: out.sent, subs: out.subs, cumulativeCents: cum, duplicate: !inserted, sms: smsStatus,
        // Only where delivery is off (not Render, BACKER_DELIVERY unset): nothing was sent, and the answer says so.
        ...(out.off ? { delivery: 'off' } : {}),
      });
    }
    if (changed) await saveDatabase();
    res.json({ results });
  } catch (err) {
    console.error('Backer notify error:', err);
    res.status(500).json({ error: 'notify failed' });
  }
});

// A backer's recorded shares (gated) — so the console can review + remove
// events (e.g. a test/miscategorised session). Includes session_id (the delete
// key) that the public feed omits.
app.get('/console/api/backers/:token/events', requireHamBasic, (req, res) => {
  try {
    const token = String(req.params.token || '');
    if (!/^[A-Za-z0-9]{6,64}$/.test(token)) return res.status(400).json({ error: 'bad token' });
    // Same order as the backer's own page (see the feed route) so the review
    // list here matches what they see.
    const s = db.prepare(
      'SELECT session_id, date, game, venue, hours, session_result_cents, pct, share_cents, ts FROM backer_events WHERE token = ? ORDER BY date DESC, ts DESC LIMIT 500'
    );
    s.bind([token]);
    const events = [];
    while (s.step()) {
      const r = s.getAsObject();
      events.push({
        sessionId: r.session_id, date: r.date, game: r.game, venue: r.venue,
        hours: r.hours, resultCents: r.session_result_cents, pct: r.pct,
        shareCents: r.share_cents, ts: r.ts,
      });
    }
    s.free();
    res.json({ events });
  } catch (err) {
    console.error('Backer events error:', err);
    res.status(500).json({ error: 'events failed' });
  }
});

// Un-notify (gated): remove a backer's recorded share for a session — the
// reverse of notify. Deletes the (token, session_id) event so the backer's
// page + running total (SUM(share_cents)) self-correct. No push is sent.
app.post('/console/api/backers/unnotify', requireHamBasic, async (req, res) => {
  try {
    const { token, sessionId } = req.body || {};
    if (!token || !/^[A-Za-z0-9]{6,64}$/.test(String(token))) return res.status(400).json({ error: 'bad token' });
    if (!sessionId || typeof sessionId !== 'string') return res.status(400).json({ error: 'sessionId required' });
    db.run('DELETE FROM backer_events WHERE token = ? AND session_id = ?', [String(token), sessionId]);
    const removed = db.getRowsModified();
    if (removed) await saveDatabase();
    res.json({ ok: true, removed, cumulativeCents: backerCumulativeCents(String(token)) });
  } catch (err) {
    console.error('Backer unnotify error:', err);
    res.status(500).json({ error: 'unnotify failed' });
  }
});

// Serve index.html with injected build version to bust any cache
const BUILD_VERSION = Date.now().toString();
// The Schedule header's date range (lib/season-label.js), for the screens before sign-in. Ten minutes is
// plenty for a range in months, and every page load asks.
let seasonLabelCache = null;
function currentSeasonLabel() {
  const now = Date.now();
  if (seasonLabelCache && now - seasonLabelCache.at < 10 * 60e3) return seasonLabelCache.label;
  let label = '';
  try { label = require('./lib/season-label').currentSeasonLabel(db, hiddenFeedIds); } catch (e) { return ''; } // the database is not up yet
  if (label) seasonLabelCache = { at: now, label };
  return label;
}
function serveIndex(req, res) {
  let html = fsSync.readFileSync(path.join(__dirname, 'public-vite', 'index.html'), 'utf8');
  html = html.replace('</head>', `<meta name="build-version" content="${BUILD_VERSION}">\n</head>`);
  // In the page itself, so a first-time visitor's tab, splash and sign-in are right from the first paint.
  const season = currentSeasonLabel();
  if (season) {
    html = html.replace(/<title>[^<]*<\/title>/, `<title>futurega.me | ${season}</title>`)
      .replace(/(id="splash-season"[^>]*>)[^<]*/, `$1${season}`)
      .replace('</head>', `<meta name="season-label" content="${season}">\n</head>`);
  }
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  res.set('ETag', BUILD_VERSION);
  res.type('html').send(html);
}
app.get('/', serveIndex);

// ── futurega.me/live: the live-only landing page (launch plan, action 3; 2026-10-15) ──
// What ads link to: the app shell (vite-app LivePage.jsx), with its own title and description for
// link previews. It names no online room and no data source (Meta, Google and Apple all treat a page
// that promotes online rooms as online gambling). Its counts come from /api/public/live-summary.
const LIVE_TITLE = "futurega.me · Your whole poker calendar";
const LIVE_DESC = "Every live poker series near you, in each room's own time. Plan for bagging and busting, see where your crew is playing, and keep your results beside the plan.";
function serveLive(req, res) {
  let html;
  // The landing page's own small build (vite-app/src/live-main.jsx -> public-vite/live.html), about a
  // fifth of the app's JavaScript; the app shell (which also renders /live) if a build lacks it.
  const shell = fsSync.existsSync(path.join(__dirname, 'public-vite', 'live.html')) ? 'live.html' : 'index.html';
  try { html = fsSync.readFileSync(path.join(__dirname, 'public-vite', shell), 'utf8'); }
  catch (err) { console.error('Live page: no app shell (public-vite/index.html):', err.message); return res.status(503).send('Unavailable'); }
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${LIVE_TITLE}</title>`)
    .replace('</head>', `<meta name="description" content="${LIVE_DESC}">
`
      + `<meta property="og:title" content="${LIVE_TITLE}">
<meta property="og:description" content="${LIVE_DESC}">
`
      + `<meta property="og:url" content="https://futurega.me/live">
<meta property="og:type" content="website">
`
      + `<meta name="build-version" content="${BUILD_VERSION}">
</head>`);
  // The figures in the page, so the card paints with it (LivePage.jsx reads #live-summary first).
  try {
    const json = JSON.stringify(liveSummary()).replace(/</g, '\\u003c');
    html = html.replace('</head>', `<script id="live-summary" type="application/json">${json}</script>
</head>`);
  } catch (e) { /* the database is not up yet: the page asks for them */ }
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(html);
}
app.get('/live', serveLive);

// Install postback copies (lib/attribution.js): Apple posts them here when Info.plist names this domain
// (NSAdvertisingAttributionReportEndpoint; AttributionCopyEndpoint for AdAttributionKit). Anonymous by
// design. Public, so capped at 60 a minute per address; anything that is not a postback is a 400.
const postbackHits = new Map();
function postbackRoute(kind) {
  return async (req, res) => {
    const ip = req.ip || 'x', minute = Math.floor(Date.now() / 60000), key = ip + ':' + minute;
    const n = (postbackHits.get(key) || 0) + 1;
    postbackHits.set(key, n);
    if (postbackHits.size > 5000) postbackHits.clear();
    if (n > 60) return res.status(429).end();
    try {
      attribution.storePostback(db, kind, req.body);
      await saveDatabase();
      res.status(200).end();
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  };
}
app.post(['/.well-known/skadnetwork/report-attribution', '/.well-known/skadnetwork/report-attribution/'], postbackRoute('skadnetwork'));
app.post(['/.well-known/appattribution/report-attribution', '/.well-known/appattribution/report-attribution/'], postbackRoute('adattributionkit'));
// Apple Ads: the app posts AAAttribution.attributionToken() after sign-in; the campaign is recorded once.
app.post('/api/growth/apple-ads', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const r = await attribution.resolveAppleAds(db, growth, req.user.id, req.body && req.body.token);
    if (r.recorded) await saveDatabase();
    res.json({ ok: true, attribution: r.attribution });
  } catch (e) {
    if (/bad token/.test(e.message)) return res.status(400).json({ error: 'token required' });
    console.error('[apple-ads]', e.message);
    res.status(502).json({ error: 'Apple did not answer' });
  }
});

// The hand parser's live eval, run by the server with its own key (lib/admin-eval.js): app admins only.
// POST starts one run (409 while one runs, 503 without ANTHROPIC_API_KEY), its body { model, effort, corpus,
// sample } picking what to measure, or { resume: id } finishing a run a restart cut off; GET is its status
// and report; /runs the kept runs (done, running, interrupted) side by side.
const adminEval = require('./lib/admin-eval');
const quickAddLearn = require('./lib/quick-add/learn');
adminEval.init({ getDb: () => db, saveDatabase: () => saveDatabase() });
app.post('/api/admin/quick-add-eval', authenticateToken, requireAppAdmin, (req, res) => {
  const body = req.body || {};
  const r = adminEval.start({ options: body, resume: body.resume != null ? Number(body.resume) : null, rescore: body.rescore != null ? Number(body.rescore) : null });
  if (r.error) return res.status(r.status).json({ error: r.error });
  console.log('[quick-add eval] started by', req.user.username, JSON.stringify(r.options), r.resumed ? `resuming run ${r.runId} (${r.resumed} hands kept)` : '', r.rescored ? `rescoring ${r.rescored} kept parses` : '');
  res.status(202).json(adminEval.status());
});
app.get('/api/admin/quick-add-eval', authenticateToken, requireAppAdmin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(adminEval.status());
});
app.get('/api/admin/quick-add-eval/runs', authenticateToken, requireAppAdmin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ runs: adminEval.runs(), options: adminEval.OPTIONS, estimates: adminEval.estimates() });
});
app.get('/api/admin/quick-add-eval/runs/:id', authenticateToken, requireAppAdmin, (req, res) => {
  const run = adminEval.run(Number(req.params.id));
  if (!run) return res.status(404).json({ error: 'Not found' });
  res.set('Cache-Control', 'no-store');
  res.json(run);
});
// A kept run's parses (the newest few runs, and an interrupted one): the list, and one in full.
app.get('/api/admin/quick-add-eval/runs/:id/cases', authenticateToken, requireAppAdmin, (req, res) => {
  const list = adminEval.runCases(Number(req.params.id));
  if (!list) return res.status(404).json({ error: 'Not found' });
  res.set('Cache-Control', 'no-store');
  res.json({ cases: list });
});
app.get('/api/admin/quick-add-eval/runs/:id/cases/:caseId', authenticateToken, requireAppAdmin, (req, res) => {
  const c = adminEval.runCase(Number(req.params.id), String(req.params.caseId));
  if (!c) return res.status(404).json({ error: 'Not found' });
  res.set('Cache-Control', 'no-store');
  res.json(c);
});

// The weekly cohort report (lib/growth.js report): app admins only. ?weeks= up to 52 (default 13).
app.get('/api/admin/growth', authenticateToken, requireAppAdmin, (req, res) => {
  try {
    const weeks = Math.max(1, Math.min(52, Number(req.query.weeks) || 13));
    res.set('Cache-Control', 'no-store');
    res.json(growth.report(db, { weeks }));
  } catch (e) {
    console.error('[growth] report:', e.message);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// The Monday scorecard (lib/growth.js scorecard; launch plan v2, sections 7 and 12): app admins only.
app.get('/api/admin/growth/scorecard', authenticateToken, requireAppAdmin, (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(growth.scorecard(db));
  } catch (e) {
    console.error('[growth] scorecard:', e.message);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// One week's ad spend for one channel, as read off the platform: { week: 'YYYY-MM-DD' (a Monday),
// channel, cents } (0 removes it). The scorecard's cost per activated user divides it.
app.put('/api/admin/growth/spend', authenticateToken, requireAppAdmin, async (req, res) => {
  const { week, channel, cents } = req.body || {};
  try {
    growth.setSpend(db, week, channel, cents);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  try {
    await saveDatabase();
    res.json(growth.scorecard(db));
  } catch (e) {
    console.error('[growth] spend:', e.message);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// The landing page's figures: live events in the next 30 days (not online, not a Day 2 restart, not
// a player's Personal day), the series they belong to and the rooms. Public and cached ten minutes.
// appStore is the store link's parts once the app is listed (APP_STORE_ID and the campaign provider
// token APP_STORE_PT, both unset until launch); the page adds the ad's campaign (?ct=) to it.
let liveSummaryCache = null;
/* The landing page's figures: live events, series and rooms in the next 30 days, cached ten minutes.
   Served at /api/public/live-summary and written into /live itself (serveLive), so the figure card
   paints with the page (UX pick 13). */
function liveSummary() {
    const now = Date.now();
    if (!liveSummaryCache || now - liveSummaryCache.at > 10 * 60e3) {
      const from = new Date(now).toISOString().slice(0, 10);
      const to = new Date(now + 30 * 864e5).toISOString().slice(0, 10);
      // Event dates are stored as text ("October 16, 2026"), so the window is applied here, by day.
      const q = db.exec(`SELECT date, venue, property FROM tournaments
        WHERE COALESCE(is_online, 0) = 0 AND venue != 'Personal' AND COALESCE(is_restart, 0) = 0`);
      let events = 0;
      const seriesSet = new Set(), roomSet = new Set();
      for (const [date, venue, property] of (q[0] ? q[0].values : [])) {
        const ms = Date.parse(`${date} 12:00 UTC`);
        if (!Number.isFinite(ms)) continue;
        const day = new Date(ms).toISOString().slice(0, 10);
        if (day < from || day > to) continue;
        events += 1;
        seriesSet.add(venue);
        if (property && String(property).trim()) roomSet.add(String(property).trim());
      }
      const series = seriesSet.size, rooms = roomSet.size;
      liveSummaryCache = { at: now, body: { from, to, events, series, rooms } };
    }
    const id = String(process.env.APP_STORE_ID || '').trim(), pt = String(process.env.APP_STORE_PT || '').trim();
    const appStore = /^\d{6,12}$/.test(id) && /^[A-Za-z0-9]{3,32}$/.test(pt) ? { id, pt } : null;
    // seasonLabel: for the native app's sign-in, whose page ships in the app and so has none in it.
    return { ...liveSummaryCache.body, appStore, seasonLabel: currentSeasonLabel() };
}
app.get('/api/public/live-summary', (req, res) => {
  try {
    const body = liveSummary();
    res.set('Cache-Control', 'public, max-age=600');
    res.json(body);
  } catch (e) {
    console.error('[live-summary]', e.message);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// File upload configuration
const upload = multer({ dest: 'uploads/' });

// Database initialization
let db;
let SQL;
const DB_PATH = process.env.DB_PATH || 'poker-tournaments.db';

// ── Re-entry normalization ──
function normalizeLevelDuration(val) {
  if (val == null) return val;
  return String(val).replace(/\s*min(ute)?s?\s*$/i, '').trim();
}

function normalizeReentry(val) {
  if (!val) return val;
  const v = val.trim();
  const lower = v.toLowerCase();
  if (lower === 'n/a' || lower === 'none' || lower === 'freezeout') return 'Freezeout';
  if (lower === 'unlimited re-entry' || lower === 'unlimited re entry'
      || lower === 'unlimited reentry' || lower === 'unlimited') return 'Unlimited';
  if (lower === 'single re-entry' || lower === 'single re entry'
      || lower === 'single reentry' || lower === 're-entry'
      || lower === 'reentry' || lower === '1 re-entry') return '1';
  // Already normalized: "1", "2", "1 Per Flight", "2 Per Flight", "Bust A Play B", etc.
  return v;
}

// ── Event name normalization (WSOP format) ──
// gameVariant is optional — when provided, ensures name starts with the variant abbreviation
function normalizeEventName(name, gameVariant) {
  if (!name) return name;
  let n = name;

  // Strip venue/series prefixes (venue is already a separate column)
  const prefixes = [
    'Aria Poker Classic ', 'Golden Nugget Grand ',
    'MGM Grand Poker Championship ', 'Orleans Open ',
    'Resorts World Summer Series ', 'South Point Summer Poker ',
    'Wynn Summer Classic ',
  ];
  for (const p of prefixes) {
    if (n.startsWith(p)) { n = n.slice(p.length); break; }
  }

  // Strip "Ring Event" marker — it's a category label, not part of the name
  n = n.replace(/\s+Ring\s+Event\b/gi, '');

  // Normalize "PLO/NLH" → "NLH/PLO"
  n = n.replace(/\bPLO\/NLH\b/g, 'NLH/PLO');

  // De-dot acronyms: "H.O.R.S.E." → "HORSE" (convention: no periods in acronyms).
  n = n.replace(/\b(?:[A-Za-z]\.){2,}[A-Za-z]?\.?/g, (m) => m.replace(/\./g, ''));

  // Abbreviate spelled-out game types. These arrive from the WSOP upload path, which does not
  // share the MTT feed's normalizer, and they sit alongside rows that already use the short form —
  // "Daily Deepstack: No Limit Hold'em" next to 97 rows of "Daily Deepstack: NLH Turbo".
  // Replaced rather than stripped: the variant is the only distinguishing part of those names, so
  // removing it would collapse three different events onto one title.
  // "No" is required before "Limit Hold'em" so the Limit Hold'em variant is left alone.
  n = n.replace(/\bNo[\s-]?Limit\s+Hold\s*'?\s*em\b/gi, 'NLH');
  n = n.replace(/\bPot[\s-]?Limit\s+Omaha(?:\s+Hi[\s-]?Lo)?\b/gi, 'PLO');
  n = n.replace(/\bLimit\s+HORSE\b/gi, 'HORSE');

  // Strip ALL re-entry policies (dash optional — catches "Single Re-Entry" anywhere)
  n = n.replace(/\s*[-–]?\s*(Single|Unlimited)\s+Re[\s-]?Entr(y|ies)\s*(per Flight)?\s*/gi, ' ');

  // Strip GTD amounts (€ or $)
  n = n.replace(/\s*[-–]\s*[€$][\d,]+\s*(GTD|Guaranteed)\s*/gi, ' ');
  n = n.replace(/\s*[€$][\d,]+\s*(GTD|Guaranteed)\s*/gi, ' ');

  // Strip "Milestone 50K/100K" noise
  n = n.replace(/\s*[-–]\s*Milestone\s+\d+K\s*/gi, ' ');

  // Strip "N Seats GTD" / "N Seats Gtd"
  n = n.replace(/\s*[-–]\s*\d+\s+Seats?\s+GTD?\s*/gi, ' ');

  // Strip "(Capped N)" annotations
  n = n.replace(/\s*\(Capped\s+\d+\)\s*/gi, ' ');

  // Strip "(Open to all Players)" and similar parenthetical notes
  n = n.replace(/\s*\(Open to all Players\)\s*/gi, ' ');

  // Convert "Day 1/A" → "Flight A" (IPO format → WSOP format)
  n = n.replace(/Day\s*1\s*\/\s*([A-Z])/gi, (_, letter) => `Flight ${letter.toUpperCase()}`);

  // Normalize "Final Day" → "Final"
  n = n.replace(/\bFinal Day\b/gi, 'Final');

  // Convert "8-Handed" → "8-Max", "6-Handed" → "6-Max"
  n = n.replace(/(\d)-Handed\b/gi, '$1-Max');

  // Normalize age qualifiers: "(50 Years Young)" → "(50+)", "(60 Years Young)" → "(60+)"
  n = n.replace(/\((\d+)\s+Years?\s+Young\)/gi, '($1+)');

  // Normalize "Deuce-to-Seven Triple Draw" → "2-7 Triple Draw"
  n = n.replace(/Deuce-to-Seven Triple Draw/gi, '2-7 Triple Draw');

  // Clean satellite target format: "Satellite to #14 €3,000 ..." → "Satellite - ..."
  n = n.replace(/Satellite to\s+#\d+\s*[€$][\d,]+\s*/gi, 'Satellite - ');
  n = n.replace(/Satellite to\s+#\d+\s+/gi, 'Satellite - ');
  n = n.replace(/Satellite to\s+/gi, 'Satellite - ');

  // Fix inconsistent dash styles (en-dash → hyphen-minus)
  n = n.replace(/\s*–\s*/g, ' – ');

  // Collapse multiple spaces and trim
  n = n.replace(/\s{2,}/g, ' ').trim();

  // Clean trailing/leading dashes
  n = n.replace(/\s*[-–]\s*$/, '').replace(/^\s*[-–]\s*/, '');

  // Clean "- -" artifacts
  n = n.replace(/\s*[-–]\s+[-–]\s*/g, ' - ');

  // Ensure " - " before Flight/Day/Final/Round suffixes (WSOP format)
  n = n.replace(/([^\s-])\s+(Flight\s+[A-Z])/g, '$1 - $2');
  n = n.replace(/([^\s-])\s+(Day\s+\d)/g, '$1 - $2');
  n = n.replace(/([^\s-])\s+(Final)\s*$/g, '$1 - $2');
  n = n.replace(/([^\s-])\s+(Round\s+\d)/g, '$1 - $2');

  // Prepend variant abbreviation if name doesn't already start with a known one
  if (gameVariant) {
    const VARIANT_MAP = {
      'NLH': 'NLH', 'PLO': 'PLO', 'PLO8': 'PLO8', 'O8': 'O8',
      'HORSE': 'HORSE', 'Mixed': 'Mixed', 'Big O': 'Big O',
      'Razz': 'Razz', 'Badugi': 'Badugi', 'Stud 8': 'Stud 8',
      '7-Card Stud': '7-Card Stud', 'Limit Hold\'em': 'Limit Hold\'em',
      'NL 2-7 Single Draw': 'NL 2-7 Single Draw',
      'NL 2-7 Triple Draw': '2-7 Triple Draw',
      'OFC Pineapple': 'OFC Pineapple', 'Sviten Special': 'Sviten Special',
      'TORSE': 'TORSE', 'Dealer\'s Choice': 'Dealer\'s Choice',
    };
    const abbrev = VARIANT_MAP[gameVariant] || gameVariant;
    const KNOWN_STARTS = [
      'NLH', 'PLO8', 'PLO', 'O8', 'HORSE', 'Mixed', 'Big O', 'Razz',
      'Badugi', 'Stud 8', '7-Card', 'Limit', 'NL 2-7', '2-7', 'OFC',
      'Sviten', 'TORSE', 'Dealer', '5-Card', '8-Game', '9-Game',
      'Pick Your', 'Daily Deepstack', 'WSOP',
    ];
    const startsWithKnown = KNOWN_STARTS.some(s => n.startsWith(s));
    if (!startsWithKnown) {
      // Before prepending, strip redundant variant from middle of name
      // e.g. "Cuatro NLH High Roller" → prepend NLH → "NLH Cuatro High Roller"
      const variantWord = abbrev.split(' ')[0]; // "NLH", "PLO", etc.
      n = n.replace(new RegExp('\\b' + variantWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b\\s*', 'g'), '');
      n = abbrev + ' ' + n.trim();
    }
  }

  // Deduplicate variant in name: "NLH Cuatro NLH High Roller" → "NLH Cuatro High Roller"
  // "PLO Irish Open PLO Deaf" → "PLO Irish Open Deaf"
  const DEDUP_VARIANTS = ['NLH', 'PLO8', 'PLO', 'O8'];
  for (const v of DEDUP_VARIANTS) {
    const re = new RegExp('^(' + v + '\\b.+?)\\b' + v + '\\b\\s*', 'i');
    if (re.test(n)) {
      n = n.replace(re, '$1');
    }
  }

  // Strip "PLO HR" step/landmark satellite noise with redundant variant
  // "PLO High Roller PLO/NL Landmark Satellite" → "PLO High Roller Landmark Satellite"
  n = n.replace(/(\bHigh Roller)\s+(?:PLO|NLH|NL)\/(?:PLO|NLH|NL)\s+/g, '$1 ');

  // Final cleanup. The trailing-separator strip has to run HERE, after the variant prepend and
  // dedup, not just in the "Clean trailing/leading dashes" step above: those rules can empty the tail of a name and strand the
  // separator that preceded it. "Satellite to NLH" becomes "Satellite - NLH", then the prepend
  // strips the now-redundant NLH from the middle and leaves "NLH Satellite -". Looped because one
  // pass only removes the outermost.
  n = n.replace(/\s{2,}/g, ' ').trim();
  for (let i = 0; i < 3; i++) {
    const before = n;
    n = n.replace(/\s*[-–—:,]\s*$/, '').trim();
    if (n === before) break;
  }

  return n;
}

async function initDatabase() {
  SQL = await initSqlJs();

  // Try to load existing database
  try {
    const filebuffer = await fs.readFile(DB_PATH);
    db = new SQL.Database(filebuffer);
    console.log(`Loaded database from ${DB_PATH}`);
  } catch (err) {
    // Create new database
    db = new SQL.Database();
    console.log(`Created new database (will save to ${DB_PATH})`);
  }

  // Create tables
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS tournaments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_number TEXT,
      event_name TEXT NOT NULL,
      date TEXT NOT NULL,
      time TEXT NOT NULL,
      buyin INTEGER NOT NULL,
      starting_chips INTEGER,
      level_duration TEXT,
      reentry TEXT,
      late_reg TEXT,
      late_reg_end TEXT,
      game_variant TEXT NOT NULL,
      venue TEXT NOT NULL,
      notes TEXT,
      category TEXT,
      is_satellite INTEGER DEFAULT 0,
      target_event TEXT,
      is_restart INTEGER DEFAULT 0,
      parent_event TEXT,
      day_length TEXT,
      structure_sheet_path TEXT,
      source_pdf TEXT,
      uploaded_by INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (uploaded_by) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS user_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      tournament_id INTEGER NOT NULL,
      added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (tournament_id) REFERENCES tournaments(id),
      UNIQUE(user_id, tournament_id)
    )
  `);
  growth.migrate(db);   // growth_events + user_days (lib/growth.js), every boot, idempotent
  features.migrateAll(db);   // the Features catalogue's tables (lib/feature-mounts.js)
  appleBilling.migrate(db);   // users.app_account_token + apple_notifications (lib/billing/apple.js)
  attribution.migrate(db);    // attribution_postbacks (lib/attribution.js)
  // The line under the game on a backer's session card (owner, 2026-10-15): a result's and a cash
  // session's own `subtitle`, typed in their forms. Checked every boot, so any database gets it.
  for (const t of ['tracking_entries', 'cash_sessions']) {
    const info = db.exec(`PRAGMA table_info(${t})`);
    if (info[0] && !info[0].values.some((v) => v[1] === 'subtitle')) db.run(`ALTER TABLE ${t} ADD COLUMN subtitle TEXT`);
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS schedule_permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL,
      viewer_id INTEGER NOT NULL,
      granted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (owner_id) REFERENCES users(id),
      FOREIGN KEY (viewer_id) REFERENCES users(id),
      UNIQUE(owner_id, viewer_id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS share_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_user_id INTEGER NOT NULL,
      to_user_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      responded_at DATETIME,
      FOREIGN KEY (from_user_id) REFERENCES users(id),
      FOREIGN KEY (to_user_id) REFERENCES users(id),
      UNIQUE(from_user_id, to_user_id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS share_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER UNIQUE NOT NULL,
      token TEXT UNIQUE NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token TEXT UNIQUE NOT NULL,
      expires_at DATETIME NOT NULL,
      used INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS schedule_conditions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      tournament_id INTEGER NOT NULL,
      depends_on_tournament_id INTEGER,
      condition_type TEXT NOT NULL,
      is_public INTEGER NOT NULL DEFAULT 1,
      profit_threshold INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (tournament_id) REFERENCES tournaments(id),
      FOREIGN KEY (depends_on_tournament_id) REFERENCES tournaments(id),
      UNIQUE(user_id, tournament_id)
    )
  `);

  // Replayer short links: a hand shared as futurega.me/h/<id>. The `title`
  // (e.g. "NLH 300/500/500") is stored so /h/:id can emit a per-hand preview,
  // which a #h/ fragment link never could (the server never sees the fragment).
  db.run(`
    CREATE TABLE IF NOT EXISTS shared_hands (
      id TEXT PRIMARY KEY,
      shorthand TEXT NOT NULL,
      title TEXT,
      uploaded_by INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Migrate: add profit_threshold column if missing (existing DBs)
  try {
    db.run('ALTER TABLE schedule_conditions ADD COLUMN profit_threshold INTEGER');
  } catch (e) {
    // Column already exists — ignore
  }

  // Migrate: add total_entries column for POY points calculation
  try {
    db.run('ALTER TABLE tournaments ADD COLUMN total_entries INTEGER');
  } catch (e) {
    // Column already exists — ignore
  }

  // Migrate: add conditions JSON column for multi-condition support
  try {
    db.run('ALTER TABLE schedule_conditions ADD COLUMN conditions TEXT');
  } catch (e) {
    // Column already exists — ignore
  }

  // Migrate legacy single-condition rows to JSON conditions column
  try {
    const migStmt = db.prepare('SELECT id, condition_type, depends_on_tournament_id, profit_threshold FROM schedule_conditions WHERE conditions IS NULL AND condition_type IS NOT NULL');
    const legacyRows = [];
    while (migStmt.step()) legacyRows.push(migStmt.getAsObject());
    migStmt.free();
    for (const row of legacyRows) {
      const cond = { type: row.condition_type };
      if (row.depends_on_tournament_id) cond.dependsOnId = row.depends_on_tournament_id;
      if (row.profit_threshold) cond.profitThreshold = row.profit_threshold;
      db.run('UPDATE schedule_conditions SET conditions = ? WHERE id = ?', [JSON.stringify([cond]), row.id]);
    }
    if (legacyRows.length > 0) {
      await saveDatabase();
      console.log(`Migrated ${legacyRows.length} legacy condition rows to JSON format`);
    }
  } catch (e) {
    // ignore migration errors
  }

  // Migrate: add is_anchor column for must-play events
  try {
    db.run('ALTER TABLE user_schedules ADD COLUMN is_anchor INTEGER DEFAULT 0');
  } catch (e) {
    // Column already exists — ignore
  }

  // Migrate: add planned_entries column for max entries per event
  try {
    db.run('ALTER TABLE user_schedules ADD COLUMN planned_entries INTEGER DEFAULT 1');
  } catch (e) {
    // Column already exists — ignore
  }

  // Migrate: not_played — the home's To log "Didn't play" (components/HomeToLog.jsx). The event
  // stays on the schedule; the app just stops asking for its result. Synced here, not kept in the
  // browser, so a row cleared on the phone is cleared on the iPad too.
  try {
    db.run('ALTER TABLE user_schedules ADD COLUMN not_played INTEGER DEFAULT 0');
  } catch (e) {
    // Column already exists — ignore
  }
  // ...and why (owner, 2026-10-16): Results' Didn't play opens a card with a note.
  try { db.run('ALTER TABLE user_schedules ADD COLUMN not_played_note TEXT'); } catch (e) { /* exists */ }

  // Migrate: add rake breakdown columns for tournament cost analysis
  const rakeColumns = [
    ['prize_pool', 'INTEGER'],
    ['house_fee', 'INTEGER'],
    ['opt_add_on', 'INTEGER'],
    ['rake_pct', 'REAL'],
    ['rake_dollars', 'INTEGER']
  ];
  for (const [col, type] of rakeColumns) {
    try {
      db.run(`ALTER TABLE tournaments ADD COLUMN ${col} ${type}`);
    } catch (e) {
      // Column already exists — ignore
    }
  }

  // Backfill rake data for existing WSOP events that are missing it
  try {
    const backfillStmt = db.prepare(
      `SELECT id, event_number, buyin FROM tournaments
       WHERE buyin > 0 AND rake_pct IS NULL
       AND (venue LIKE '%WSOP%' OR venue LIKE '%Horseshoe%' OR venue LIKE '%Paris Las Vegas%')
       AND venue != 'WSOP Europe'
       AND venue NOT LIKE '%WSOPC%'`
    );
    let backfillCount = 0;
    while (backfillStmt.step()) {
      const row = backfillStmt.getAsObject();
      const rake = getWSOPRake(row.buyin, row.event_number);
      if (rake.rakePct !== null) {
        db.run(
          // NOT prize_pool. getWSOPRake().prizePool is the per-entry split of a
          // buy-in (buyin - rake), and prize_pool is the advertised GUARANTEE --
          // the card renders it as "$504 GTD". Writing one into the other put a
          // $600 event on the board guaranteeing $504. The per-entry figure is
          // derivable from buyin - rake_dollars wherever it is wanted, so it is
          // no longer stored at all.
          `UPDATE tournaments SET house_fee = ?, opt_add_on = ?,
           rake_pct = ?, rake_dollars = ? WHERE id = ?`,
          [rake.houseFee, rake.optAddOn, rake.rakePct, rake.rakeDollars, row.id]
        );
        backfillCount++;
      }
    }
    backfillStmt.free();
    if (backfillCount > 0) {
      console.log(`Backfilled rake data for ${backfillCount} WSOP events`);
    }
  } catch (e) {
    console.log('Rake backfill skipped:', e.message);
  }

  // Migrate: add is_deepstack column
  try {
    db.run('ALTER TABLE tournaments ADD COLUMN is_deepstack INTEGER DEFAULT 0');
  } catch (e) {
    // Column already exists — ignore
  }

  // Migrate: add satellite/restart/category columns for filtering
  const tourneyMigCols = [
    ['is_satellite', 'INTEGER DEFAULT 0'],
    ['target_event', 'TEXT'],
    ['is_restart', 'INTEGER DEFAULT 0'],
    ['parent_event', 'TEXT'],
    ['category', 'TEXT'],
    ['late_reg_end', 'TEXT']
  ];
  for (const [col, type] of tourneyMigCols) {
    try {
      db.run(`ALTER TABLE tournaments ADD COLUMN ${col} ${type}`);
      console.log(`Added column tournaments.${col}`);
    } catch (e) {
      // Column already exists — ignore
    }
  }

  // Migrate: add last_seen_shares to users
  try {
    db.run('ALTER TABLE users ADD COLUMN last_seen_shares DATETIME');
  } catch (e) {
    // Column already exists — ignore
  }

  // Migrate: add avatar to users
  try {
    db.run('ALTER TABLE users ADD COLUMN avatar TEXT');
  } catch (e) {
    // Column already exists — ignore
  }

  // Migrate: add real_name to users
  try {
    db.run('ALTER TABLE users ADD COLUMN real_name TEXT');
  } catch (e) {
    // Column already exists — ignore
  }

  // Migrate: add hand_replayer_access to users
  try {
    db.run('ALTER TABLE users ADD COLUMN hand_replayer_access INTEGER DEFAULT 0');
  } catch (e) {
    // Column already exists — ignore
  }

  // Migrate: addresses in lower case (sign-in and reset match in any case). A pair that differs only
  // in case is left as it is and logged; sign-in tries each of them.
  try {
    const twins = db.exec("SELECT LOWER(TRIM(email)) FROM users GROUP BY LOWER(TRIM(email)) HAVING COUNT(*) > 1");
    if (twins.length && twins[0].values.length) console.warn(`[auth] ${twins[0].values.length} email(s) differ only in case; left as typed`);
    db.run(`UPDATE users SET email = LOWER(TRIM(email)) WHERE email != LOWER(TRIM(email))
              AND LOWER(TRIM(email)) NOT IN (SELECT LOWER(TRIM(email)) FROM users GROUP BY LOWER(TRIM(email)) HAVING COUNT(*) > 1)`);
  } catch (e) {
    console.error('[auth] email case migration:', e.message);
  }

  // Migrate: the session version (sessionRefusal below). A password reset bumps it, which ends
  // every session signed before; 0 is what a token minted before the column existed reads as.
  try {
    db.run('ALTER TABLE users ADD COLUMN token_version INTEGER DEFAULT 0');
  } catch (e) {
    // Column already exists — ignore
  }

  /* Migrate: the chosen location follows the user, not the browser.
     It lived only in localStorage, so a region picked on the desktop did not
     exist on the phone. Stored as the same JSON blob the client already keeps
     — userLocation, locationRegion, maxDistance, locationLabel — so the two
     sides agree on shape and neither has to know the other's field list. */
  try {
    db.run('ALTER TABLE users ADD COLUMN saved_location TEXT');
  } catch (e) {
    // Column already exists — ignore
  }

  // Migrate: move schedule_permissions into share_requests
  try {
    const migChk = db.prepare("SELECT COUNT(*) as cnt FROM share_requests");
    migChk.step();
    const { cnt: srCount } = migChk.getAsObject();
    migChk.free();
    if (srCount === 0) {
      const oldPerms = db.prepare("SELECT owner_id, viewer_id, granted_at FROM schedule_permissions");
      let migrated = 0;
      while (oldPerms.step()) {
        const { owner_id, viewer_id, granted_at } = oldPerms.getAsObject();
        db.run(
          "INSERT OR IGNORE INTO share_requests (from_user_id, to_user_id, status, created_at, responded_at) VALUES (?, ?, 'accepted', ?, ?)",
          [owner_id, viewer_id, granted_at, granted_at]
        );
        migrated++;
      }
      oldPerms.free();
      if (migrated > 0) {
        console.log(`Migrated ${migrated} old permissions to share_requests`);
        await saveDatabase();
      }
    }
  } catch (e) {
    console.log('Permission migration skipped:', e.message);
  }

  // Cleanup: remove pending share requests from users with email-like usernames
  try {
    const cleaned = db.run(
      `DELETE FROM share_requests WHERE status = 'pending'
       AND from_user_id IN (SELECT id FROM users WHERE username LIKE '%@%')`
    );
    const chkClean = db.prepare("SELECT changes() AS cnt");
    chkClean.step();
    const { cnt: cleanCount } = chkClean.getAsObject();
    chkClean.free();
    if (cleanCount > 0) {
      console.log(`Cleaned ${cleanCount} pending requests from email-username accounts`);
      await saveDatabase();
    }
  } catch (e) {
    console.log('Cleanup skipped:', e.message);
  }

  // Auto-seed extra venue data from JSON seed files
  const seedFiles = [
    { file: 'deepstack-events.json', label: 'deepstacks', check: "is_deepstack = 1" },
    { file: 'ipo-events.json', label: 'Irish Poker Open', check: "venue = 'Irish Poker Open'" },
    // irishpokeropen.com's own schedule feed (wp-json/api/v2/kholdem/yearly-schedule?year=2027) and the
    // Marrakech schedule PDF, added 2026-10-20 (owner). Each seeds once, when its venue has no rows.
    { file: 'ipo-2027-events.json', label: 'Irish Poker Open 2027', check: "venue = 'Irish Poker Open 2027'" },
    { file: 'iom-2026-events.json', label: 'Irish Open Marrakech 2026', check: "venue = 'Irish Open Marrakech 2026'" },
    { file: 'turning-stone-events.json', label: 'Turning Stone', check: "venue = 'Turning Stone Casino'" },
    { file: 'tch-events.json', label: 'Texas Card House', check: "venue = 'Texas Card House'" },
    { file: 'wsope-events.json', label: 'WSOP Europe', check: "venue = 'WSOP Europe'" },
    { file: 'wynn-events.json', label: 'Wynn Summer Classic', check: "venue = 'Wynn Las Vegas'" },
  ];
  for (const seed of seedFiles) {
    try {
      const chk = db.prepare(`SELECT COUNT(*) as cnt FROM tournaments WHERE ${seed.check}`);
      chk.step();
      const { cnt } = chk.getAsObject();
      chk.free();
      if (cnt === 0) {
        const seedPath = path.join(__dirname, seed.file);
        if (fsSync.existsSync(seedPath)) {
          const rows = JSON.parse(fsSync.readFileSync(seedPath, 'utf8'));
          for (const t of rows) {
            db.run(
              `INSERT INTO tournaments (event_number, event_name, date, time, buyin,
               starting_chips, level_duration, reentry, late_reg, late_reg_end,
               game_variant, venue, notes, category, is_satellite, target_event,
               is_restart, parent_event, prize_pool, house_fee, opt_add_on,
               rake_pct, rake_dollars, source_pdf, is_deepstack, stable_id, property)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                t.event_number || '', t.event_name, t.date, t.time, t.buyin,
                t.starting_chips, t.level_duration, t.reentry,
                t.late_reg, t.late_reg_end, t.game_variant, t.venue,
                t.notes, t.category, t.is_satellite || 0, t.target_event,
                t.is_restart || 0, t.parent_event, t.prize_pool, t.house_fee,
                t.opt_add_on, t.rake_pct, t.rake_dollars, t.source_pdf,
                // stable_id and property when the seed carries them (the newer seeds do).
                t.is_deepstack || 0, t.stable_id || null, t.property || null
              ]
            );
          }
          console.log(`Seeded ${rows.length} ${seed.label} events`);
          await saveDatabase();
        }
      }
    } catch (e) {
      console.log(`${seed.label} seeding skipped:`, e.message);
    }
  }

  // ── Venue colors table ──
  db.run(`CREATE TABLE IF NOT EXISTS venue_colors (
    venue_abbr TEXT PRIMARY KEY,
    color TEXT NOT NULL
  )`);

  // ── Venue coordinates resolved from source data (see resolveVenueCoords) ──
  // Keyed by the tournaments.venue string — the one thing every row has. lat NULL records a miss
  // (detail says why) so a venue the sources cannot place is not re-geocoded every hour.
  db.run(`CREATE TABLE IF NOT EXISTS venue_coords (
    venue TEXT PRIMARY KEY,
    lat REAL,
    lng REAL,
    region TEXT,
    source TEXT NOT NULL,
    detail TEXT,
    updated_at TEXT NOT NULL
  )`);

  // ── Data migrations (for updating existing persistent-disk DBs) ──
  db.run(`CREATE TABLE IF NOT EXISTS _applied_migrations (
    name TEXT PRIMARY KEY,
    applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  const dataMigrations = [
    {
      name: 'ipo-rake-2026-02',
      fn: () => {
        // Update IPO events with rake data from the updated seed file
        const seedPath = path.join(__dirname, 'ipo-events.json');
        if (!fsSync.existsSync(seedPath)) return;
        const rows = JSON.parse(fsSync.readFileSync(seedPath, 'utf8'));
        for (const t of rows) {
          // Update rake + fixes by event_number
          db.run(
            `UPDATE tournaments SET
              rake_pct = ?, rake_dollars = ?, house_fee = ?, prize_pool = ?,
              event_name = ?, buyin = ?, time = ?
            WHERE venue = 'Irish Poker Open' AND event_number = ?`,
            [t.rake_pct, t.rake_dollars, t.house_fee, t.prize_pool,
             t.event_name, t.buyin, t.time, t.event_number]
          );
        }
        // Insert any new IPO events not in DB yet (e.g. Mini Irish Open Day 1/I, Select Invitational)
        for (const t of rows) {
          const chk = db.prepare(`SELECT COUNT(*) as cnt FROM tournaments WHERE venue = 'Irish Poker Open' AND event_number = ?`);
          chk.bind([t.event_number]);
          chk.step();
          const { cnt } = chk.getAsObject();
          chk.free();
          if (cnt === 0) {
            db.run(
              `INSERT INTO tournaments (event_number, event_name, date, time, buyin,
               starting_chips, level_duration, reentry, late_reg, late_reg_end,
               game_variant, venue, notes, category, is_satellite, target_event,
               is_restart, parent_event, prize_pool, house_fee, opt_add_on,
               rake_pct, rake_dollars, source_pdf, is_deepstack)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [t.event_number || '', t.event_name, t.date, t.time, t.buyin,
               t.starting_chips, t.level_duration, t.reentry, t.late_reg, t.late_reg_end,
               t.game_variant, t.venue, t.notes, t.category, t.is_satellite || 0, t.target_event,
               t.is_restart || 0, t.parent_event, t.prize_pool, t.house_fee, t.opt_add_on,
               t.rake_pct, t.rake_dollars, t.source_pdf, t.is_deepstack || 0]
            );
          }
        }
        console.log(`Applied IPO rake data to ${rows.length} events`);
      }
    },
    {
      name: 'ipo-cleanup-finals-2026-02',
      fn: () => {
        // Delete duplicate IPO entries (same event_number + date + time)
        const dupStmt = db.prepare(
          `SELECT event_number, date, time, MIN(id) as keep_id, GROUP_CONCAT(id) as all_ids
           FROM tournaments WHERE venue = 'Irish Poker Open'
           GROUP BY event_number, date, time HAVING COUNT(*) > 1`
        );
        let deletedDups = 0;
        while (dupStmt.step()) {
          const d = dupStmt.getAsObject();
          const ids = d.all_ids.split(',').map(Number).filter(id => id !== d.keep_id);
          for (const id of ids) {
            db.run('DELETE FROM tournaments WHERE id = ?', [id]);
            deletedDups++;
          }
        }
        dupStmt.free();

        // Mark "Final Day" / "Final Round" / "Final" events as restarts
        db.run(
          `UPDATE tournaments SET is_restart = 1, parent_event = event_number
           WHERE venue = 'Irish Poker Open'
           AND (event_name LIKE '%- Final Day' OR event_name LIKE '%- Final Round'
                OR event_name LIKE '%- Final' OR event_name LIKE '%- Final day')`
        );

        console.log(`IPO cleanup: deleted ${deletedDups} duplicates, marked finals as restarts`);
      }
    },
    {
      name: 'ipo-full-reconcile-2026-02',
      fn: () => {
        // Full reconciliation from IPO API data — inserts missing events, updates existing
        const seedPath = path.join(__dirname, 'ipo-events.json');
        if (!fsSync.existsSync(seedPath)) return;
        const rows = JSON.parse(fsSync.readFileSync(seedPath, 'utf8'));

        // Build lookup of existing IPO events keyed by event_number + date
        const existingStmt = db.prepare(
          `SELECT id, event_number, event_name, date, time, buyin, starting_chips,
                  level_duration, late_reg_end, is_restart, is_satellite,
                  rake_dollars, rake_pct, game_variant, reentry
           FROM tournaments WHERE venue = 'Irish Poker Open'`
        );
        const existingMap = new Map();
        while (existingStmt.step()) {
          const row = existingStmt.getAsObject();
          const key = `${row.event_number}|${row.date}`;
          // For multi-flight same-day events, append flight from name
          let flight = null;
          const fm = row.event_name.match(/Day\s*1\s*\/\s*([A-Z])/i);
          if (fm) flight = fm[1].toUpperCase();
          const fullKey = flight ? `${key}|${flight}` : key;
          if (!existingMap.has(fullKey)) existingMap.set(fullKey, row);
        }
        existingStmt.free();

        let inserted = 0, updated = 0;

        for (const t of rows) {
          // Build match key
          let flight = t.flight || null;
          if (!flight) {
            const fm = (t.event_name || '').match(/Day\s*1\s*\/\s*([A-Z])/i);
            if (fm) flight = fm[1].toUpperCase();
          }
          const key = flight
            ? `${t.event_number}|${t.date}|${flight}`
            : `${t.event_number}|${t.date}`;

          const existing = existingMap.get(key);

          if (existing) {
            // Update
            db.run(
              `UPDATE tournaments SET
                event_name = ?, buyin = ?, starting_chips = ?,
                level_duration = ?, late_reg_end = ?, is_restart = ?,
                is_satellite = ?, rake_dollars = ?, rake_pct = ?,
                game_variant = ?, reentry = ?
              WHERE id = ?`,
              [t.event_name, t.buyin, t.starting_chips,
               t.level_duration, t.late_reg_end, t.is_restart || 0,
               t.is_satellite || 0, t.rake_dollars, t.rake_pct,
               t.game_variant, t.reentry || null, existing.id]
            );
            updated++;
          } else {
            // Insert
            db.run(
              `INSERT INTO tournaments (event_number, event_name, date, time, buyin,
               starting_chips, level_duration, reentry, late_reg_end,
               game_variant, venue, is_satellite, is_restart,
               rake_pct, rake_dollars, source_pdf)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [t.event_number, t.event_name, t.date, t.time, t.buyin,
               t.starting_chips, t.level_duration, t.reentry || null,
               t.late_reg_end, t.game_variant, 'Irish Poker Open',
               t.is_satellite || 0, t.is_restart || 0,
               t.rake_pct, t.rake_dollars, 'IPO 2026 API']
            );
            inserted++;
          }
        }
        console.log(`IPO full reconcile: inserted ${inserted}, updated ${updated} events`);
      }
    },
    {
      name: 'ipo-dedup-stale-2026-02',
      fn: () => {
        // Delete old "Final Day/Final" entries that overlap with proper API entries
        const oldFinals = db.prepare(
          `SELECT id, event_number, date FROM tournaments
           WHERE venue = 'Irish Poker Open'
           AND (event_name LIKE '%Final Day%' OR event_name LIKE '%- Final')
           AND late_reg_end IS NULL`
        );
        let deletedFinals = 0;
        const finalsToDelete = [];
        while (oldFinals.step()) {
          const r = oldFinals.getAsObject();
          const chk = db.prepare(
            `SELECT COUNT(*) as cnt FROM tournaments
             WHERE venue = 'Irish Poker Open' AND event_number = ? AND date = ? AND id != ?
             AND event_name NOT LIKE '%Final Day%' AND event_name NOT LIKE '%- Final'`
          );
          chk.bind([r.event_number, r.date, r.id]);
          chk.step();
          if (chk.getAsObject().cnt > 0) finalsToDelete.push(r.id);
          chk.free();
        }
        oldFinals.free();
        for (const id of finalsToDelete) {
          db.run('DELETE FROM tournaments WHERE id = ?', [id]);
          deletedFinals++;
        }

        // Delete old "Guaranteed" entries with NULL late_reg_end duplicated by API entries
        const oldGuaranteed = db.prepare(
          `SELECT id, event_number, date FROM tournaments
           WHERE venue = 'Irish Poker Open'
           AND event_name LIKE '%Guaranteed%'
           AND late_reg_end IS NULL`
        );
        let deletedOld = 0;
        const oldToDelete = [];
        while (oldGuaranteed.step()) {
          const r = oldGuaranteed.getAsObject();
          const chk = db.prepare(
            `SELECT COUNT(*) as cnt FROM tournaments
             WHERE venue = 'Irish Poker Open' AND event_number = ? AND date = ? AND id != ?
             AND late_reg_end IS NOT NULL`
          );
          chk.bind([r.event_number, r.date, r.id]);
          chk.step();
          if (chk.getAsObject().cnt > 0) oldToDelete.push(r.id);
          chk.free();
        }
        oldGuaranteed.free();
        for (const id of oldToDelete) {
          db.run('DELETE FROM tournaments WHERE id = ?', [id]);
          deletedOld++;
        }

        // Delete exact duplicate entries (same event_number + date + time + event_name)
        const dups = db.prepare(
          `SELECT MIN(id) as keep_id, GROUP_CONCAT(id) as all_ids
           FROM tournaments WHERE venue = 'Irish Poker Open'
           GROUP BY event_number, date, time, event_name HAVING COUNT(*) > 1`
        );
        let deletedDups = 0;
        while (dups.step()) {
          const r = dups.getAsObject();
          const ids = r.all_ids.split(',').map(Number).filter(id => id !== r.keep_id);
          for (const id of ids) {
            db.run('DELETE FROM tournaments WHERE id = ?', [id]);
            deletedDups++;
          }
        }
        dups.free();

        console.log(`IPO dedup: deleted ${deletedFinals} stale finals, ${deletedOld} old Guaranteed, ${deletedDups} exact dups`);
      }
    },
    {
      name: 'tch-normalize-names-2026-02',
      fn: () => {
        const nameMap = {
          'The First Lone Star Ring': 'NLH The First Lone Star',
          'Mini Main Ring Event - Flight A': 'NLH Mini Main - Flight A',
          'Mini Main Ring Event - Flight B': 'NLH Mini Main - Flight B',
          'Mini Main Ring Event - Flight C': 'NLH Mini Main - Flight C',
          'Mini Main Ring Event - Flight D': 'NLH Mini Main - Flight D',
          'Mini Main Ring Event - Flight E': 'NLH Mini Main - Flight E',
          'Big O Ring Event': 'Big O',
          'Ladies NLH Ring Event': 'NLH Ladies',
          'The Showdown At The Capitol NLH Ring Event': 'NLH The Showdown At The Capitol',
          'Seniors 50+ NLH Ring Event': 'NLH Seniors (50+)',
          'Big Tex High Roller Ring Event': 'NLH Big Tex High Roller',
          '8-Game Mix Ring Event': '8-Game Mix',
          'Monster Stack Ring Event - Flight A': 'NLH Monster Stack - Flight A',
          'Monster Stack Ring Event - Flight B': 'NLH Monster Stack - Flight B',
          'Monster Stack Ring Event - Flight C': 'NLH Monster Stack - Flight C',
          'H.O.R.S.E. Ring Event': 'HORSE',
          'Texas Trailblazer Ring Event': 'NLH Texas Trailblazer',
          'No Limit 2-7 Single Draw Ring Event': 'NL 2-7 Single Draw',
          'Pot Limit Omaha Ring Event': 'PLO',
          'Black Chip Bounty Turbo Ring Event': 'NLH Black Chip Bounty Turbo',
          'The Texas Stack Ring Event': 'NLH The Texas Stack',
          'Double Board Bomb Pot Ring Event': 'NLH Double Board Bomb Pot',
          'The Final Lone Star Ring Event': 'NLH The Final Lone Star',
          'WSOPC $1,700 Main Event - Flight A': 'NLH Main Event - Flight A',
          'WSOPC $1,700 Main Event - Flight B': 'NLH Main Event - Flight B',
          'WSOPC $1,700 Main Event - Flight C': 'NLH Main Event - Flight C',
          'The First Lone Star Ring Event Restart Livestream FT': 'NLH The First Lone Star - Final',
          'Mini Main Event Day 2 Restart': 'NLH Mini Main - Day 2',
          'Mini Main Event Day 3 Restart FT Livestream': 'NLH Mini Main - Final',
          'Big Tex High Roller Restart FT Livestream': 'NLH Big Tex High Roller - Final',
          'Monster Stack Ring Event Day 2 Restart': 'NLH Monster Stack - Day 2',
          'Texas Trailblazer Ring Event Restart Livestream FT': 'NLH Texas Trailblazer - Final',
          'WSOPC $1,700 Main Event Day 2 Restart': 'NLH Main Event - Day 2',
          'WSOPC $1,700 Main Event Day 3 Restart FT Stream': 'NLH Main Event - Final',
          '$600 Ring Event Milestone Satellite 1:6': 'NLH Satellite - $600 Ring Event',
          '$1,100 Texas Trailblazer Mega Satellite': 'NLH Satellite - Texas Trailblazer',
          '$1,700 Main Event Milestone Satellite 1:8': 'NLH Satellite - Main Event',
        };
        let updated = 0;
        for (const [oldName, newName] of Object.entries(nameMap)) {
          const result = db.run(
            `UPDATE tournaments SET event_name = ? WHERE event_name = ? AND venue = 'Texas Card House'`,
            [newName, oldName]
          );
          updated += db.getRowsModified();
        }
        console.log(`TCH name normalization: ${updated} rows updated`);
      }
    },
    {
      name: 'normalize-all-event-names-2026-02',
      fn: () => {
        const stmt = db.prepare('SELECT id, event_name FROM tournaments');
        const updates = [];
        while (stmt.step()) {
          const { id, event_name } = stmt.getAsObject();
          const normalized = normalizeEventName(event_name);
          if (normalized !== event_name) {
            updates.push([normalized, id]);
          }
        }
        stmt.free();
        for (const [name, id] of updates) {
          db.run('UPDATE tournaments SET event_name = ? WHERE id = ?', [name, id]);
        }
        console.log(`Event name normalization: ${updates.length} rows updated`);
      }
    },
    {
      name: 'normalize-variant-prefix-2026-02',
      fn: () => {
        const stmt = db.prepare('SELECT id, event_name, game_variant FROM tournaments WHERE venue != \'Personal\'');
        const updates = [];
        while (stmt.step()) {
          const { id, event_name, game_variant } = stmt.getAsObject();
          const normalized = normalizeEventName(event_name, game_variant);
          if (normalized !== event_name) {
            updates.push([normalized, id]);
          }
        }
        stmt.free();
        for (const [name, id] of updates) {
          db.run('UPDATE tournaments SET event_name = ? WHERE id = ?', [name, id]);
        }
        console.log(`Variant prefix normalization: ${updates.length} rows updated`);
      }
    },
    {
      name: 'normalize-dedup-variant-v2-2026-02',
      fn: () => {
        const stmt = db.prepare('SELECT id, event_name, game_variant FROM tournaments WHERE venue != \'Personal\'');
        const updates = [];
        while (stmt.step()) {
          const { id, event_name, game_variant } = stmt.getAsObject();
          const normalized = normalizeEventName(event_name, game_variant);
          if (normalized !== event_name) {
            updates.push([normalized, id]);
          }
        }
        stmt.free();
        for (const [name, id] of updates) {
          db.run('UPDATE tournaments SET event_name = ? WHERE id = ?', [name, id]);
        }
        console.log(`Variant dedup normalization: ${updates.length} rows updated`);
      }
    },
    {
      // Re-runs normalizeEventName after adding the de-dot and spelled-out-variant rules above.
      // Skips MTT-feed rows on purpose: those are owned by mtt-series-watcher, which emits them
      // pre-normalized and UPSERTs hourly, so anything rewritten here would be reverted at :20.
      // Their equivalent fix lives in that repo's src/normalize/event-name.ts.
      name: 'normalize-spelled-out-variants-2026-08',
      fn: () => {
        const stmt = db.prepare(
          "SELECT id, event_name, game_variant FROM tournaments WHERE venue != 'Personal' AND (stable_id IS NULL OR stable_id NOT LIKE 'MTT-%')",
        );
        const updates = [];
        while (stmt.step()) {
          const { id, event_name, game_variant } = stmt.getAsObject();
          const normalized = normalizeEventName(event_name, game_variant);
          if (normalized !== event_name) updates.push([normalized, id]);
        }
        stmt.free();
        for (const [name, id] of updates) {
          db.run('UPDATE tournaments SET event_name = ? WHERE id = ?', [name, id]);
        }
        console.log(`Spelled-out variant normalization: ${updates.length} rows updated`);
      }
    },
    {
      name: 'normalize-reentry-2026-02',
      fn: () => {
        const stmt = db.prepare('SELECT id, reentry FROM tournaments WHERE reentry IS NOT NULL');
        let updated = 0;
        const updates = [];
        while (stmt.step()) {
          const { id, reentry } = stmt.getAsObject();
          const normalized = normalizeReentry(reentry);
          if (normalized !== reentry) {
            updates.push([normalized, id]);
          }
        }
        stmt.free();
        for (const [val, id] of updates) {
          db.run('UPDATE tournaments SET reentry = ? WHERE id = ?', [val, id]);
        }
        console.log(`Reentry normalization: ${updates.length} rows updated`);
      }
    },
    {
      name: 'normalize-handed-to-max-2026-02',
      fn: () => {
        db.run("UPDATE tournaments SET event_name = REPLACE(event_name, '-Handed', '-Max') WHERE event_name LIKE '%-Handed%'");
        const updated = db.getRowsModified();
        console.log(`Handed→Max normalization: ${updated} rows updated`);
      }
    },
    {
      name: 'live-updates-structured-fields-2026-02',
      fn: () => {
        db.run('ALTER TABLE live_updates ADD COLUMN stack INTEGER');
        db.run('ALTER TABLE live_updates ADD COLUMN sb INTEGER');
        db.run('ALTER TABLE live_updates ADD COLUMN bb INTEGER');
        db.run('ALTER TABLE live_updates ADD COLUMN bb_ante INTEGER');
        db.run('ALTER TABLE live_updates ADD COLUMN is_itm INTEGER DEFAULT 0');
        db.run('ALTER TABLE live_updates ADD COLUMN total_entries INTEGER');
        db.run('ALTER TABLE live_updates ADD COLUMN is_bagged INTEGER DEFAULT 0');
        db.run('ALTER TABLE live_updates ADD COLUMN bag_day INTEGER');
        console.log('Added structured fields to live_updates table');
      }
    },
    {
      name: 'live-updates-itm-ft-fields-2026-02',
      fn: () => {
        db.run('ALTER TABLE live_updates ADD COLUMN locked_amount INTEGER');
        db.run('ALTER TABLE live_updates ADD COLUMN is_final_table INTEGER DEFAULT 0');
        db.run('ALTER TABLE live_updates ADD COLUMN places_left INTEGER');
        db.run('ALTER TABLE live_updates ADD COLUMN first_place_prize INTEGER');
        console.log('Added ITM locked/FT fields to live_updates table');
      }
    },
    {
      name: 'live-updates-busted-deal-bubble-2026-02',
      fn: () => {
        db.run('ALTER TABLE live_updates ADD COLUMN is_reg_closed INTEGER DEFAULT 0');
        db.run('ALTER TABLE live_updates ADD COLUMN bubble INTEGER');
        db.run('ALTER TABLE live_updates ADD COLUMN is_busted INTEGER DEFAULT 0');
        db.run('ALTER TABLE live_updates ADD COLUMN is_deal INTEGER DEFAULT 0');
        db.run('ALTER TABLE live_updates ADD COLUMN deal_place INTEGER');
        db.run('ALTER TABLE live_updates ADD COLUMN deal_payout INTEGER');
        console.log('Added busted/deal/bubble/reg_closed fields to live_updates table');
      }
    },
    {
      name: 'flag-side-events-global-2026-02',
      fn: () => {
        // Flag all events with no event_number (that aren't already sats/restarts) as side events
        db.run(`UPDATE tournaments SET is_deepstack = 1
                WHERE (event_number = '' OR event_number IS NULL)
                AND is_satellite = 0 AND is_restart = 0 AND is_deepstack = 0`);
        const updated = db.getRowsModified();
        console.log(`Side events flagged globally: ${updated} rows updated`);
      }
    },
    {
      name: 'staking-system-tables-2026-02',
      fn: () => {
        // ── Staking Series ──
        db.run(`CREATE TABLE IF NOT EXISTS staking_series (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          venue TEXT,
          start_date TEXT,
          end_date TEXT,
          currency TEXT NOT NULL DEFAULT 'USD',
          currency_conversion_method TEXT NOT NULL DEFAULT 'at_cash',
          status TEXT NOT NULL DEFAULT 'pre',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id)
        )`);

        // ── Backers ──
        db.run(`CREATE TABLE IF NOT EXISTS backers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          email TEXT,
          phone TEXT,
          notes TEXT,
          app_user_id INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id),
          FOREIGN KEY (app_user_id) REFERENCES users(id)
        )`);

        // ── Backer Agreements ──
        db.run(`CREATE TABLE IF NOT EXISTS backer_agreements (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          series_id INTEGER NOT NULL,
          backer_id INTEGER NOT NULL,
          backer_type TEXT NOT NULL,
          percentage REAL NOT NULL DEFAULT 0,
          markup REAL NOT NULL DEFAULT 1.0,
          swap_user_id INTEGER,
          swap_my_pct REAL,
          swap_their_pct REAL,
          crossbook_user_id INTEGER,
          crossbook_my_pct REAL,
          crossbook_their_pct REAL,
          budget_cap INTEGER,
          makeup_balance REAL DEFAULT 0,
          tiered_rules TEXT,
          buyin_range_min INTEGER,
          buyin_range_max INTEGER,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (series_id) REFERENCES staking_series(id),
          FOREIGN KEY (backer_id) REFERENCES backers(id),
          FOREIGN KEY (swap_user_id) REFERENCES users(id),
          FOREIGN KEY (crossbook_user_id) REFERENCES users(id)
        )`);

        // ── Backer Event Overrides ──
        db.run(`CREATE TABLE IF NOT EXISTS backer_event_overrides (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          agreement_id INTEGER NOT NULL,
          tournament_id INTEGER NOT NULL,
          override_percentage REAL,
          override_markup REAL,
          opt_out INTEGER NOT NULL DEFAULT 0,
          notes TEXT,
          FOREIGN KEY (agreement_id) REFERENCES backer_agreements(id),
          FOREIGN KEY (tournament_id) REFERENCES tournaments(id),
          UNIQUE(agreement_id, tournament_id)
        )`);

        // ── Backer Event Status ──
        db.run(`CREATE TABLE IF NOT EXISTS backer_event_status (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          agreement_id INTEGER NOT NULL,
          tournament_id INTEGER NOT NULL,
          bullets_used INTEGER NOT NULL DEFAULT 1,
          buyin_amount INTEGER,
          cash_amount INTEGER,
          proof_image TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          tip_amount INTEGER DEFAULT 0,
          currency_rate REAL DEFAULT 1.0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (agreement_id) REFERENCES backer_agreements(id),
          FOREIGN KEY (tournament_id) REFERENCES tournaments(id)
        )`);

        // ── Backer Settlements ──
        db.run(`CREATE TABLE IF NOT EXISTS backer_settlements (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          series_id INTEGER NOT NULL,
          backer_id INTEGER NOT NULL,
          gross_investment REAL NOT NULL DEFAULT 0,
          gross_return REAL NOT NULL DEFAULT 0,
          markup_amount REAL NOT NULL DEFAULT 0,
          net_pnl REAL NOT NULL DEFAULT 0,
          amount_owed REAL NOT NULL DEFAULT 0,
          is_paid INTEGER NOT NULL DEFAULT 0,
          paid_at DATETIME,
          notes TEXT,
          FOREIGN KEY (series_id) REFERENCES staking_series(id),
          FOREIGN KEY (backer_id) REFERENCES backers(id)
        )`);

        // ── Backer Tokens ──
        db.run(`CREATE TABLE IF NOT EXISTS backer_tokens (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          agreement_id INTEGER NOT NULL,
          token TEXT NOT NULL UNIQUE,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (agreement_id) REFERENCES backer_agreements(id)
        )`);

        console.log('Created all staking system tables');
      }
    },
    {
      name: 'swap-suggestions-table-2026-03',
      fn: () => {
        db.run(`CREATE TABLE IF NOT EXISTS swap_suggestions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          from_user_id INTEGER NOT NULL,
          to_user_id INTEGER NOT NULL,
          tournament_id INTEGER NOT NULL,
          type TEXT NOT NULL,
          my_pct REAL NOT NULL,
          their_pct REAL NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          responded_at DATETIME,
          FOREIGN KEY (from_user_id) REFERENCES users(id),
          FOREIGN KEY (to_user_id) REFERENCES users(id),
          FOREIGN KEY (tournament_id) REFERENCES tournaments(id)
        )`);
        console.log('Created swap_suggestions table');
      }
    },
    {
      name: 'live-updates-play-time-2026-02',
      fn: () => {
        db.run('ALTER TABLE live_updates ADD COLUMN play_started_at DATETIME');
        console.log('Added play_started_at column to live_updates table');
      }
    },
    {
      name: 'groups-tables-2026-03',
      fn: () => {
        db.run(`CREATE TABLE IF NOT EXISTS groups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          created_by INTEGER NOT NULL,
          avatar TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (created_by) REFERENCES users(id)
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS group_members (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          group_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          role TEXT NOT NULL DEFAULT 'member',
          joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (group_id) REFERENCES groups(id),
          FOREIGN KEY (user_id) REFERENCES users(id),
          UNIQUE(group_id, user_id)
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS group_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          group_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          message TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (group_id) REFERENCES groups(id),
          FOREIGN KEY (user_id) REFERENCES users(id)
        )`);

        console.log('Created groups, group_members, group_messages tables');
      }
    },
    {
      name: 'group-invites-2026-03',
      fn: () => {
        db.run(`CREATE TABLE IF NOT EXISTS group_invites (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          group_id INTEGER NOT NULL,
          invited_by INTEGER NOT NULL,
          invited_user_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          responded_at DATETIME,
          FOREIGN KEY (group_id) REFERENCES groups(id),
          FOREIGN KEY (invited_by) REFERENCES users(id),
          FOREIGN KEY (invited_user_id) REFERENCES users(id),
          UNIQUE(group_id, invited_user_id)
        )`);

        // Add last_seen_notifications column to users
        try {
          db.run('ALTER TABLE users ADD COLUMN last_seen_notifications DATETIME');
        } catch (e) {
          // Column may already exist
        }

        console.log('Created group_invites table, added last_seen_notifications column');
      }
    },
    {
      name: 'group-leaderboard-2026-03',
      fn: () => {
        try {
          db.run('ALTER TABLE groups ADD COLUMN leaderboard_enabled INTEGER NOT NULL DEFAULT 0');
        } catch (e) {
          // Column may already exist
        }
        console.log('Added leaderboard_enabled column to groups');
      }
    },
    {
      name: 'staking-agreement-enhancements-2026-03',
      fn: () => {
        const cols = [
          ['start_date', 'TEXT'],
          ['end_date', 'TEXT'],
          ['variant_filter', 'TEXT'],
          ['scope', "TEXT DEFAULT 'series'"],
          ['buyin_min', 'INTEGER'],
          ['buyin_max', 'INTEGER'],
        ];
        for (const [col, type] of cols) {
          try { db.run(`ALTER TABLE backer_agreements ADD COLUMN ${col} ${type}`); } catch(e) {}
        }
        console.log('Added scope/date/variant/buyin columns to backer_agreements');
      }
    },
    {
      name: 'staking-sell-params-2026-03',
      fn: () => {
        db.run(`CREATE TABLE IF NOT EXISTS staking_sell_params (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          param_type TEXT NOT NULL,
          param_key TEXT NOT NULL,
          sell_pct REAL NOT NULL DEFAULT 50,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id),
          UNIQUE(user_id, param_type, param_key)
        )`);
        console.log('Created staking_sell_params table');
      }
    },
    {
      name: 'staking-markup-settings-2026-03',
      fn: () => {
        db.run(`CREATE TABLE IF NOT EXISTS staking_markup_settings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          setting_type TEXT NOT NULL,
          setting_key TEXT NOT NULL,
          markup REAL NOT NULL DEFAULT 1.0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id),
          UNIQUE(user_id, setting_type, setting_key)
        )`);
        console.log('Created staking_markup_settings table');
      }
    },
    {
      name: 'backfill-satellite-restart-flags-2026-03',
      fn: () => {
        // Flag satellites by name keywords
        const satResult = db.run(
          `UPDATE tournaments SET is_satellite = 1
           WHERE is_satellite = 0
           AND (event_name LIKE '%Satellite%' OR event_name LIKE '%Super Sat%'
                OR event_name LIKE '%Mega Sat%' OR event_name LIKE '%Qualifier%')`
        );
        const satCount = db.getRowsModified();

        // Flag restarts (Day 2+, Final Table, etc.)
        const rstResult = db.run(
          `UPDATE tournaments SET is_restart = 1
           WHERE is_restart = 0
           AND (event_name LIKE '%Day 2%' OR event_name LIKE '%Day 3%'
                OR event_name LIKE '%Day 4%' OR event_name LIKE '%Day 5%'
                OR event_name LIKE '%Final Table%' OR event_name LIKE '%RESTART%')`
        );
        const rstCount = db.getRowsModified();

        console.log(`Backfill: flagged ${satCount} satellites, ${rstCount} restarts`);
      }
    },
    {
      name: 'tch-reentry-unlimited-2026-03',
      fn: () => {
        db.run(
          `UPDATE tournaments SET reentry = 'Unlimited' WHERE venue = 'Texas Card House' AND (reentry IS NULL OR reentry = '')`
        );
        const updated = db.getRowsModified();
        console.log(`TCH re-entry: set ${updated} events to Unlimited`);
      }
    },
    {
      name: 'wsope-rename-events-2026-03',
      fn: () => {
        // Re-read seed file and update event names to match WSOP naming format
        const seedPath = path.join(__dirname, 'wsope-events.json');
        if (!fsSync.existsSync(seedPath)) return;
        const rows = JSON.parse(fsSync.readFileSync(seedPath, 'utf8'));
        let updated = 0;
        for (const t of rows) {
          db.run(
            `UPDATE tournaments SET event_name = ?
             WHERE venue = 'WSOP Europe' AND event_number = ? AND date = ? AND time = ?`,
            [t.event_name, t.event_number, t.date, t.time]
          );
          updated += db.getRowsModified();
        }
        console.log(`WSOPE event rename: ${updated} rows updated`);
      }
    },
    {
      // prize_pool has carried two meanings and the card only ever showed one.
      // The feed writes an advertised GUARANTEE; the WSOP rake backfill, the
      // structure-sheet parser and the seed all wrote the per-entry split of
      // the buy-in. A $600 event came out reading "$504 GTD" -- 600 minus 96
      // of rake -- which is not a guarantee at all.
      //
      // Identified arithmetically, not by a threshold: prize_pool is exactly
      // buyin - rake_dollars. Measured on the live DB, 270 of 1,444 rows with
      // a prize_pool matched, and they were precisely the rows whose
      // prize_pool was below their buy-in -- no exceptions in either
      // direction. A real guarantee below the buy-in does not exist.
      //
      // The writers are fixed above, so this runs once and stays fixed.
      name: 'prize-pool-guarantee-only-2026-09',
      fn: () => {
        db.run(
          `UPDATE tournaments SET prize_pool = NULL
            WHERE prize_pool > 0 AND buyin > 0 AND rake_dollars IS NOT NULL
              AND ABS(prize_pool - (buyin - rake_dollars)) < 1`
        );
        const updated = db.getRowsModified();
        console.log(`prize_pool: cleared the per-entry split from ${updated} events (it is a guarantee column)`);
      }
    },
    {
      name: 'wsope-clear-wrong-rake-2026-03',
      fn: () => {
        db.run(
          `UPDATE tournaments SET rake_pct = NULL, rake_dollars = NULL,
           house_fee = NULL, prize_pool = NULL, opt_add_on = NULL
           WHERE venue = 'WSOP Europe'`
        );
        const updated = db.getRowsModified();
        console.log(`WSOPE: cleared incorrect rake data from ${updated} events`);
      }
    },
    {
      name: 'fix-1149-buyin-2026-03',
      fn: () => {
        db.run(`UPDATE tournaments SET buyin = 1150 WHERE buyin = 1149`);
        const updated = db.getRowsModified();
        console.log(`Fixed $1149 → $1150 buyin: ${updated} events`);
      }
    },
    {
      name: 'stud8-to-stud-8-2026-03',
      fn: () => {
        db.run(`UPDATE tournaments SET game_variant = 'Stud 8' WHERE game_variant = 'Stud8'`);
        const v = db.getRowsModified();
        db.run(`UPDATE tournaments SET event_name = REPLACE(event_name, 'Stud8', 'Stud 8') WHERE event_name LIKE '%Stud8%'`);
        const n = db.getRowsModified();
        console.log(`Stud8 → Stud 8: ${v} variants, ${n} event names updated`);
      }
    },
    {
      name: 'remove-non-wsop-venues-2026-03',
      fn: () => {
        const venues = ['Wynn Las Vegas', 'Wynn', 'Aria Resort & Casino', 'Aria', 'Golden Nugget', 'MGM Grand', 'Orleans', 'Resorts World'];
        let total = 0;
        for (const v of venues) {
          db.run('DELETE FROM tournaments WHERE venue = ?', [v]);
          total += db.getRowsModified();
        }
        console.log(`Removed ${total} events from non-WSOP Vegas venues`);
      }
    },
    {
      name: 'remove-south-point-2026-03',
      fn: () => {
        db.run("DELETE FROM tournaments WHERE venue = 'South Point'");
        const d = db.getRowsModified();
        console.log(`Removed ${d} South Point events`);
      }
    },
    {
      name: 'push-subscriptions-table-2026-03',
      fn: () => {
        db.run(`CREATE TABLE IF NOT EXISTS push_subscriptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          endpoint TEXT NOT NULL UNIQUE,
          keys_p256dh TEXT NOT NULL,
          keys_auth TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id)
        )`);
        console.log('Created push_subscriptions table');
      }
    },
    {
      name: 'console-records-sync-2026-07',
      fn: () => {
        // Cross-device sync store for the single-user (ham) console. One generic
        // table holds every client store's records + delete tombstones; the
        // client full-state pushes and the server last-write-wins merges.
        db.run(`CREATE TABLE IF NOT EXISTS console_records (
          store TEXT NOT NULL,
          id TEXT NOT NULL,
          data TEXT,
          updated_at INTEGER NOT NULL,
          deleted INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (store, id)
        )`);
        console.log('Created console_records table');
      }
    },
    {
      name: 'backer-notifications-2026-07',
      fn: () => {
        // Backer-facing notification system. Ethan's backers aren't console
        // users — each has an unguessable token that keys their private page
        // (/b/<token>) and their web-push subscription. backer_public holds
        // their display name; backer_events is the append-only per-session log
        // (unique on token+session so a re-send never double-counts); their
        // running share = SUM(share_cents).
        db.run(`CREATE TABLE IF NOT EXISTS backer_public (
          token TEXT PRIMARY KEY,
          name TEXT,
          updated_at INTEGER
        )`);
        db.run(`CREATE TABLE IF NOT EXISTS backer_events (
          id TEXT PRIMARY KEY,
          token TEXT NOT NULL,
          session_id TEXT NOT NULL,
          ts INTEGER NOT NULL,
          date TEXT,
          game TEXT,
          venue TEXT,
          hours REAL,
          session_result_cents INTEGER,
          pct REAL,
          share_cents INTEGER,
          UNIQUE (token, session_id)
        )`);
        db.run('CREATE INDEX IF NOT EXISTS idx_backer_events_token ON backer_events(token, ts)');
        db.run(`CREATE TABLE IF NOT EXISTS backer_push_subs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          token TEXT NOT NULL,
          endpoint TEXT NOT NULL UNIQUE,
          keys_p256dh TEXT NOT NULL,
          keys_auth TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);
        db.run('CREATE INDEX IF NOT EXISTS idx_backer_subs_token ON backer_push_subs(token)');
        console.log('Created backer notification tables');
      }
    },
    {
      name: 'ipo-full-rebuild-2026-03',
      fn: () => {
        db.run("DELETE FROM tournaments WHERE venue = 'Irish Poker Open'");
        const deleted = db.getRowsModified();
        const events = [
["IPO-1","NLH Luxon Mystery Bounty - Flight A","March 26, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-3","NLH Irish Open Deaf Championship - Flight A","March 26, 2026","1:00 PM",200,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-2","Satellite to Luxon Mystery Bounty","March 26, 2026","1:00 PM",255,25000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-4","Big O Championship","March 26, 2026","2:00 PM",350,25000,"20","Unlimited","Big O",0,0,0,0,0,0,"",""],
["IPO-5","Super Seniors Championships (60 Years Young)","March 26, 2026","3:00 PM",250,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-6","NLH Mini Irish Open - Flight A","March 26, 2026","6:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-102","Spin n' Go - On Demand","March 26, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-8","PLO Irish Open Deaf Championship","March 26, 2026","7:00 PM",120,10000,"20","1","PLO",0,0,0,0,0,0,"",""],
["IPO-7","Satellite to #14 €3,000 Cuatro PLO High Roller","March 26, 2026","7:00 PM",650,30000,"20","Unlimited","PLO",0,0,0,0,1,0,"",""],
["IPO-9","Satellite to Luxon Mystery Bounty","March 26, 2026","8:00 PM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-501","Spin n' Go - On Demand","March 26, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-10","Satellite to Luxon Mystery Bounty","March 27, 2026","11:00 AM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-1","NLH Luxon Mystery Bounty - Flight B","March 27, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-3","NLH Irish Open Deaf Championship - Flight B","March 27, 2026","1:00 PM",200,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-11","Satellite to #14 €3,000 Cuatro PLO High Roller","March 27, 2026","1:00 PM",650,30000,"20","","PLO",0,0,0,0,1,0,"",""],
["IPO-14","PLO Cuatro High Roller 8-Max - Day 1","March 27, 2026","2:00 PM",3000,50000,"30","Unlimited","PLO",0,0,0,0,0,0,"",""],
["IPO-13","Satellite to Luxon Mystery Bounty","March 27, 2026","2:00 PM",255,25000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-12","Sviten Special Championship","March 27, 2026","2:00 PM",350,25000,"20","Unlimited","Sviten Special",0,0,0,0,0,0,"",""],
["IPO-15","NLH APAT Championship - Day 1","March 27, 2026","3:00 PM",250,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-16","Flutter Invitational Tournament","March 27, 2026","6:00 PM",0,10000,"20","","NLH",0,0,0,0,0,0,"",""],
["IPO-6","NLH Mini Irish Open - Flight B","March 27, 2026","6:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-102","Spin n' Go - On Demand","March 27, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-17","NLH Irish Open Deaf Championship","March 27, 2026","7:00 PM",120,10000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-18","Satellite to Luxon Mystery Bounty","March 27, 2026","8:00 PM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-502","Spin n' Go - On Demand","March 27, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-19","Satellite to Luxon Mystery Bounty","March 28, 2026","11:00 AM",255,25000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-15","NLH APAT Championship - Final","March 28, 2026","12:00 PM",250,25000,"20","1","NLH",0,0,0,0,0,1,"IPO-15",""],
["IPO-3","NLH Irish Open Deaf Championship - Final","March 28, 2026","12:00 PM",200,25000,"20","1","NLH",0,0,0,0,0,1,"IPO-3",""],
["IPO-1","NLH Luxon Mystery Bounty - Flight C","March 28, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-14","PLO Cuatro High Roller 8-Max - Final","March 28, 2026","1:00 PM",3000,50000,"30","Unlimited","PLO",0,0,0,0,0,1,"IPO-14",""],
["IPO-20","PLO 7-Max","March 28, 2026","1:00 PM",1150,50000,"30","1","PLO",0,0,0,0,0,0,"",""],
["IPO-22","NLH Irish Open Deaf Mystery Bounty","March 28, 2026","2:00 PM",150,10000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-23","Mixed 8-Game Championship - Day 1","March 28, 2026","2:00 PM",350,25000,"20","Unlimited","Mixed",0,0,0,0,0,0,"",""],
["IPO-21","Satellite to Luxon Mystery Bounty","March 28, 2026","2:00 PM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-24","Satellite to Luxon Mystery Bounty","March 28, 2026","5:00 PM",255,25000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-6","NLH Mini Irish Open - Flight C","March 28, 2026","6:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-102","Spin n' Go - On Demand","March 28, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-1","NLH Luxon Mystery Bounty - Flight D","March 28, 2026","8:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-503","Spin n' Go - On Demand","March 28, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-25","Satellite to Irish Open","March 29, 2026","11:00 AM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-101","Select Invitational Tournament","March 29, 2026","11:00 AM",0,10000,"20","","NLH",0,0,0,0,0,0,"",""],
["IPO-26","NLH Irish Open Main Event - Flight A","March 29, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-1","NLH Luxon Mystery Bounty - Day 2","March 29, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,1,"IPO-1",""],
["IPO-23","Mixed 8-Game Championship - Final","March 29, 2026","12:00 PM",350,25000,"20","Unlimited","Mixed",0,0,0,0,0,1,"IPO-23",""],
["IPO-27","Satellite to #31 €3,000 Cuatro NLH High Roller","March 29, 2026","1:00 PM",650,30000,"20","","NLH",0,0,0,0,1,0,"",""],
["IPO-31","NLH Cuatro High Roller 8-Max - Day 1","March 29, 2026","2:00 PM",3000,50000,"30","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-28","HORSE Championship - Day 1","March 29, 2026","2:00 PM",350,25000,"20","Unlimited","HORSE",0,0,0,0,0,0,"",""],
["IPO-30","NLH Irish Open Deaf High Roller","March 29, 2026","2:00 PM",350,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-29","Satellite to Irish Open","March 29, 2026","2:00 PM",255,25000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-32","Kings and Queens - Flight A","March 29, 2026","3:00 PM",250,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-32","Kings and Queens - Flight B","March 29, 2026","6:00 PM",250,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-6","NLH Mini Irish Open - Flight D","March 29, 2026","6:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-102","Spin n' Go - On Demand","March 29, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-33","Satellite to Irish Open","March 29, 2026","8:00 PM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-504","Spin n' Go - On Demand","March 29, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-34","NLH Flip and Go - Day 1","March 29, 2026","9:00 PM",115,10000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-35","2-7 Triple Draw Championship","March 30, 2026","12:00 PM",350,25000,"20","Unlimited","2-7 Triple Draw",0,0,0,0,0,0,"",""],
["IPO-34","NLH Flip and Go - Final","March 30, 2026","12:00 PM",115,10000,"20","Unlimited","NLH",0,0,0,0,0,1,"IPO-34",""],
["IPO-28","HORSE Championship - Final","March 30, 2026","12:00 PM",350,25000,"20","Unlimited","HORSE",0,0,0,0,0,1,"IPO-28",""],
["IPO-32","Kings and Queens - Final","March 30, 2026","12:00 PM",250,25000,"20","","NLH",0,0,0,0,0,1,"IPO-32",""],
["IPO-1","NLH Luxon Mystery Bounty - Day 3","March 30, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,1,"IPO-1",""],
["IPO-31","NLH Cuatro High Roller 8-Max - Final","March 30, 2026","1:00 PM",3000,50000,"30","Unlimited","NLH",0,0,0,0,0,1,"IPO-31",""],
["IPO-36","Satellite to #38 PLO High Roller","March 30, 2026","1:00 PM",550,30000,"20","Unlimited","PLO",0,0,0,0,1,0,"",""],
["IPO-37","NLH 6-Max Championship - Day 1","March 30, 2026","2:00 PM",350,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-38","PLO High Roller 8-Max - Day 1","March 30, 2026","2:00 PM",5000,100000,"40","Unlimited","PLO",0,0,0,0,0,0,"",""],
["IPO-39","Satellite to Irish Open Main Event","March 30, 2026","5:00 PM",255,25000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-6","NLH Mini Irish Open - Flight E","March 30, 2026","6:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-102","Spin n' Go - On Demand","March 30, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-40","NLH 8-Max - Day 1","March 30, 2026","7:00 PM",1150,50000,"30","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-41","Satellite to Irish Open","March 30, 2026","8:00 PM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-505","Spin n' Go - On Demand","March 30, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-43","NLH Irish Open Heads-Up Championship Event - Round 1","March 31, 2026","12:00 PM",350,25000,"20","","NLH",0,0,0,0,0,0,"",""],
["IPO-42","Mixed 8-Game Championship High Roller - Day 1","March 31, 2026","12:00 PM",1150,50000,"30","Unlimited","Mixed",0,0,0,0,0,0,"",""],
["IPO-37","NLH 6-Max Championship - Final","March 31, 2026","12:00 PM",350,25000,"20","1","NLH",0,0,0,0,0,1,"IPO-37",""],
["IPO-1","NLH Luxon Mystery Bounty - Final","March 31, 2026","1:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,1,"IPO-1",""],
["IPO-40","NLH 8-Max - Final","March 31, 2026","1:00 PM",1150,50000,"30","Unlimited","NLH",0,0,0,0,0,1,"IPO-40",""],
["IPO-38","PLO High Roller 8-Max - Final","March 31, 2026","1:00 PM",5000,100000,"40","Unlimited","PLO",0,0,0,0,0,1,"IPO-38",""],
["IPO-44","Satellite to #46 NLH High Roller","March 31, 2026","1:00 PM",550,30000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-46","NLH High Roller 8-Max - Day 1","March 31, 2026","2:00 PM",5000,100000,"40","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-45","NLH The Hendon Mob Championship \"THMC\" - Day 1","March 31, 2026","2:00 PM",350,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-43","NLH Irish Open Heads-Up Championship Event - Round 2","March 31, 2026","3:00 PM",350,25000,"20","","NLH",0,0,0,0,0,1,"IPO-43",""],
["IPO-47","Satellite to Irish Open Main Event","March 31, 2026","5:00 PM",255,25000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-43","NLH Irish Open Heads-Up Championship Event - Round 3","March 31, 2026","6:00 PM",350,25000,"20","","NLH",0,0,0,0,0,1,"IPO-43",""],
["IPO-6","NLH Mini Irish Open - Flight F","March 31, 2026","6:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-102","Spin n' Go - On Demand","March 31, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-49","PLO 8-Max - Day 1","March 31, 2026","7:00 PM",1150,50000,"30","Unlimited","PLO",0,0,0,0,0,0,"",""],
["IPO-50","Satellite to Irish Open","March 31, 2026","8:00 PM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-506","Spin n' Go - On Demand","March 31, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-43","NLH Irish Open Heads-Up Championship Event - Round 4","March 31, 2026","9:00 PM",350,25000,"20","","NLH",0,0,0,0,0,1,"IPO-43",""],
["IPO-51","Satellite to Irish Open Main Event","April 1, 2026","11:00 AM",255,25000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-26","NLH Irish Open Main Event - Flight B","April 1, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-43","NLH Irish Open Heads-Up Championship Event - Quarter-Final","April 1, 2026","12:00 PM",350,25000,"20","","NLH",0,0,0,0,0,1,"IPO-43",""],
["IPO-42","Mixed 8-Game Championship High Roller - Final","April 1, 2026","12:00 PM",1150,50000,"30","Unlimited","Mixed",0,0,0,0,0,1,"IPO-42",""],
["IPO-52","OFC Pineapple Championship","April 1, 2026","12:00 PM",350,25000,"20","Unlimited","OFC Pineapple",0,0,0,0,0,0,"",""],
["IPO-49","PLO 8-Max - Final","April 1, 2026","12:00 PM",1150,50000,"30","Unlimited","PLO",0,0,0,0,0,1,"IPO-49",""],
["IPO-45","NLH The Hendon Mob Championship \"THMC\" - Final","April 1, 2026","12:00 PM",350,25000,"20","1","NLH",0,0,0,0,0,1,"IPO-45",""],
["IPO-46","NLH High Roller 8-Max - Final","April 1, 2026","1:00 PM",5000,100000,"40","Unlimited","NLH",0,0,0,0,0,1,"IPO-46",""],
["IPO-54","NLH Super High Roller 8-Max - Day 1","April 1, 2026","1:00 PM",10000,100000,"40","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-53","Satellite to #54 NLH Super High Roller","April 1, 2026","1:00 PM",1050,50000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-55","NLH America's Cup - Day 1","April 1, 2026","2:00 PM",350,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-43","NLH Irish Open Heads-Up Championship Event - Semi-Final","April 1, 2026","3:00 PM",350,25000,"20","","NLH",0,0,0,0,0,1,"IPO-43",""],
["IPO-56","Satellite to Irish Open","April 1, 2026","4:00 PM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-43","NLH Irish Open Heads-Up Championship Event - Final","April 1, 2026","6:00 PM",350,25000,"20","","NLH",0,0,0,0,0,1,"IPO-43",""],
["IPO-6","NLH Mini Irish Open - Flight G","April 1, 2026","6:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-57","PLO 6-Max Championship - Day 1","April 1, 2026","6:00 PM",350,25000,"20","1","PLO",0,0,0,0,0,0,"",""],
["IPO-102","Spin n' Go - On Demand","April 1, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-58","Satellite to Irish Open","April 1, 2026","8:00 PM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-507","Spin n' Go - On Demand","April 1, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-59","NLH Flip and Go - Day 1","April 1, 2026","9:00 PM",115,10000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-60","Satellite to Irish Open Main Event","April 2, 2026","11:00 AM",255,25000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-55","NLH America's Cup - Final","April 2, 2026","12:00 PM",350,25000,"20","1","NLH",0,0,0,0,0,1,"IPO-55",""],
["IPO-59","NLH Flip and Go - Final","April 2, 2026","12:00 PM",115,10000,"20","Unlimited","NLH",0,0,0,0,0,1,"IPO-59",""],
["IPO-26","NLH Irish Open Main Event - Flight C","April 2, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-61","Ladies Championship - Day 1","April 2, 2026","1:00 PM",250,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-54","NLH Super High Roller 8-Max - Final","April 2, 2026","1:00 PM",10000,100000,"40","Unlimited","NLH",0,0,0,0,0,1,"IPO-54",""],
["IPO-57","PLO 6-Max Championship - Final","April 2, 2026","1:00 PM",350,25000,"20","1","PLO",0,0,0,0,0,1,"IPO-57",""],
["IPO-62","NLH Spraggy Mystery Bounty","April 2, 2026","2:00 PM",550,30000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-63","Seniors High Roller Championship (50 Years Young) - Day 1","April 2, 2026","3:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-64","Satellite to Irish Open","April 2, 2026","4:00 PM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-102","Spin n' Go - On Demand","April 2, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-6","NLH Mini Irish Open - Flight H","April 2, 2026","7:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-65","Satellite to Irish Open","April 2, 2026","8:00 PM",140,10000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-508","Spin n' Go - On Demand","April 2, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-66","Satellite to Irish Open Main Event","April 3, 2026","11:00 AM",255,25000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-26","NLH Irish Open Main Event - Flight D","April 3, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-61","Ladies Championship - Final","April 3, 2026","12:00 PM",250,25000,"20","1","NLH",0,0,0,0,0,1,"IPO-61",""],
["IPO-63","Seniors High Roller Championship (50 Years Young) - Final","April 3, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,1,"IPO-63",""],
["IPO-67","NLH Shoot-out Championship - Round 1","April 3, 2026","12:00 PM",550,30000,"30","","NLH",0,0,0,0,0,0,"",""],
["IPO-68","Turbo Satellite to Irish Open","April 3, 2026","2:00 PM",140,10000,"15","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-69","PLO 5 Card","April 3, 2026","3:00 PM",550,30000,"30","1","PLO",0,0,0,0,0,0,"",""],
["IPO-67","NLH Shoot-out Championship - Round 2","April 3, 2026","3:00 PM",550,30000,"30","","NLH",0,0,0,0,0,1,"IPO-67",""],
["IPO-70","Turbo Satellite to Irish Open","April 3, 2026","4:00 PM",255,25000,"15","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-71","Hyper Turbo Satellite to Irish Open","April 3, 2026","6:00 PM",255,25000,"15","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-6","NLH Mini Irish Open - Flight I","April 3, 2026","6:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-102","Spin n' Go - On Demand","April 3, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-67","NLH Shoot-out Championship - Final","April 3, 2026","7:00 PM",550,30000,"30","","NLH",0,0,0,0,0,1,"IPO-67",""],
["IPO-26","NLH Irish Open Main Event - Flight E","April 3, 2026","8:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-509","Spin n' Go - On Demand","April 3, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-6","NLH Mini Irish Open - Flight J","April 4, 2026","11:00 AM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-26","NLH Irish Open Main Event - Day 2","April 4, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,1,"IPO-26",""],
["IPO-72","Satellite to #74 €3,000 High Roller","April 4, 2026","1:00 PM",650,30000,"20","Unlimited","NLH",0,0,0,0,1,0,"",""],
["IPO-73","NLH JP Poker Masters - Day 1","April 4, 2026","2:00 PM",550,30000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-74","NLH High Roller 8-Max - Day 1","April 4, 2026","4:00 PM",3000,50000,"30","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-6","NLH Mini Irish Open - Flight K","April 4, 2026","6:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-102","Spin n' Go - On Demand","April 4, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-75","Old Dogs and Young Pups - Flight A","April 4, 2026","7:00 PM",250,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-75","Old Dogs and Young Pups - Flight B","April 4, 2026","7:00 PM",250,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-76","PLO Mystery Bounty 8-Max - Day 1","April 4, 2026","8:00 PM",1150,50000,"30","Unlimited","PLO",0,0,0,0,0,0,"",""],
["IPO-510","Spin n' Go - On Demand","April 4, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-6","NLH Mini Irish Open - Flight L","April 5, 2026","11:00 AM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-74","NLH High Roller 8-Max - Final","April 5, 2026","12:00 PM",3000,50000,"30","Unlimited","NLH",0,0,0,0,0,1,"IPO-74",""],
["IPO-26","NLH Irish Open Main Event - Day 3","April 5, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,1,"IPO-26",""],
["IPO-73","NLH JP Poker Masters - Final","April 5, 2026","12:00 PM",550,30000,"30","1","NLH",0,0,0,0,0,1,"IPO-73",""],
["IPO-77","NLH Mystery Bounty - Day 1","April 5, 2026","12:00 PM",1150,50000,"30","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-75","Old Dogs and Young Pups - Final","April 5, 2026","1:00 PM",250,25000,"20","1","NLH",0,0,0,0,0,1,"IPO-75",""],
["IPO-76","PLO Mystery Bounty 8-Max - Final","April 5, 2026","1:00 PM",1150,50000,"30","Unlimited","PLO",0,0,0,0,0,1,"IPO-76",""],
["IPO-78","Ladies High Roller Championship - Day 1","April 5, 2026","2:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,0,"",""],
["IPO-6","NLH Mini Irish Open - Flight M","April 5, 2026","3:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-79","PLO 4/5/6","April 5, 2026","4:00 PM",550,30000,"30","1","PLO",0,0,0,0,0,0,"",""],
["IPO-80","Seniors Championship - Day 1","April 5, 2026","6:00 PM",350,25000,"20","1","NLH",0,0,0,0,0,0,"",""],
["IPO-102","Spin n' Go - On Demand","April 5, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-6","NLH Mini Irish Open - Flight N","April 5, 2026","8:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-511","Spin n' Go - On Demand","April 5, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-81","NLH Flip and Go - Day 1","April 5, 2026","9:00 PM",115,10000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-81","NLH Flip and Go - Final","April 6, 2026","12:00 PM",115,10000,"20","Unlimited","NLH",0,0,0,0,0,1,"IPO-81",""],
["IPO-78","Ladies High Roller Championship - Final","April 6, 2026","12:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,1,"IPO-78",""],
["IPO-6","NLH Mini Irish Open - Final","April 6, 2026","12:00 PM",250,25000,"20","Unlimited","NLH",0,0,0,0,0,1,"IPO-6",""],
["IPO-77","NLH Mystery Bounty - Final","April 6, 2026","12:00 PM",1150,50000,"30","Unlimited","NLH",0,0,0,0,0,1,"IPO-77",""],
["IPO-83","PLO 6-Max","April 6, 2026","12:00 PM",550,30000,"30","1","PLO",0,0,0,0,0,0,"",""],
["IPO-82","NLH Triathlon Championship","April 6, 2026","12:00 PM",350,25000,"20","Unlimited","NLH",0,0,0,0,0,0,"",""],
["IPO-26","NLH Irish Open Main Event - Final","April 6, 2026","1:00 PM",1150,50000,"30","1","NLH",0,0,0,0,0,1,"IPO-26",""],
["IPO-80","Seniors Championship - Final","April 6, 2026","1:00 PM",350,25000,"20","1","NLH",0,0,0,0,0,1,"IPO-80",""],
["IPO-84","NLH Turbo 8-Max","April 6, 2026","2:00 PM",1150,50000,"15","1","NLH",0,0,0,0,0,0,"",""],
["IPO-85","NLH Liam Flood Memorial 6-Max Turbo","April 6, 2026","4:00 PM",350,25000,"15","1","NLH",0,0,0,0,0,0,"",""],
["IPO-86","NLH Turbo","April 6, 2026","6:00 PM",250,25000,"15","1","NLH",0,0,0,0,0,0,"",""],
["IPO-512","Spin n' Go - On Demand","April 6, 2026","8:00 PM",50,10000,"20","","NLH",0,0,0,0,0,0,"","side"],
["IPO-102","Spin n' Go - Final","April 7, 2026","6:00 PM",50,10000,"20","","NLH",0,0,0,0,0,1,"IPO-102","side"]
        ];
        const ins = db.prepare("INSERT INTO tournaments (event_number, event_name, date, time, buyin, starting_chips, level_duration, reentry, game_variant, venue, source_pdf, house_fee, rake_pct, rake_dollars, is_deepstack, is_satellite, is_restart, parent_event, category) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
        for (const e of events) {
          ins.run([e[0],e[1],e[2],e[3],e[4],e[5],e[6],e[7],e[8],'Irish Poker Open','IPO Website 2026',e[9],e[10],e[11],e[12],e[13],e[14],e[15],e[16]]);
        }
        ins.free();
        console.log('IPO rebuild: deleted ' + deleted + ', inserted ' + events.length + ' events');
      }
    },
    {
      name: 'ipo-spinandgo-side-2026-03',
      fn: () => {
        db.run("UPDATE tournaments SET category = 'side' WHERE venue = 'Irish Poker Open' AND event_name LIKE 'Spin n%'");
        console.log(`IPO Spin n Go set to side: ${db.getRowsModified()} rows`);
      }
    },
    {
      name: 'rename-triathlon-2026-03',
      fn: () => {
        db.run(`UPDATE tournaments SET event_name = 'NLH Triathlon Championship - Unlimited Re-Entry' WHERE event_name LIKE '%Triathlon Championship%' AND venue = 'Irish Poker Open'`);
        console.log(`Renamed Triathlon Championship: ${db.getRowsModified()} rows`);
      }
    },
    {
      name: 'add-stable-id-2026-03',
      fn: () => {
        // Add column if not exists
        try { db.run(`ALTER TABLE tournaments ADD COLUMN stable_id TEXT`); } catch (e) { /* already exists */ }

        // Build venue abbreviation map (server-side copy)
        const VENUE_ABBR = {
          'Horseshoe / Paris Las Vegas': 'WSOP',
          'Horseshoe Las Vegas': 'WSOP',
          'Paris Las Vegas': 'PRS',
          'Wynn Las Vegas': 'WYNN',
          'Wynn': 'WYNN',
          'Aria': 'ARIA',
          'Aria Resort & Casino': 'ARIA',
          'Resorts World': 'RW',
          'Venetian': 'VEN',
          'Golden Nugget': 'GN',
          'South Point': 'SP',
          'Orleans': 'ORL',
          'MGM Grand': 'MGM',
          'MGM National Harbor': 'MGMNH',
          'Irish Poker Open': 'IPO',
          'Personal': 'PERSONAL',
          'Turning Stone Casino': 'WSOPC-TS',
          'Texas Card House': 'WSOPC-TCH',
          'Caesars Palace': 'CAESARS',
          'Seminole Hard Rock': 'SHR',
          'WSOP Europe': 'WSOPE',
          'WSOPC Horseshoe Las Vegas': 'WSOPC-LV',
        };

        function generateStableId(row) {
          const abbr = VENUE_ABBR[row.venue] || row.venue.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase();
          const date = row.date; // already YYYY-MM-DD

          // Extract event number
          let evNum = String(row.event_number || '').replace(/^(IPO-|WSOP-|#)/i, '').trim();

          // Extract flight letter from event name
          const flightMatch = row.event_name.match(/Flight\s+([A-Z])\b/i) || row.event_name.match(/- ([A-Z])$/);
          const flight = flightMatch ? flightMatch[1].toUpperCase() : '';

          // Extract Day number for restarts
          const dayMatch = row.event_name.match(/Day\s+(\d+)/i);
          const day = dayMatch ? 'D' + dayMatch[1] : '';

          if (evNum) {
            return `${abbr}-${evNum}${flight}${day}-${date}`;
          }

          // No event number — use sanitized event name
          const namePart = row.event_name
            .replace(/[^a-zA-Z0-9 ]/g, '')
            .trim()
            .replace(/\s+/g, '-')
            .slice(0, 40)
            .toUpperCase();
          return `${abbr}-${namePart}${flight}${day}-${date}`;
        }

        // Backfill all tournaments
        const stmt = db.prepare('SELECT id, event_number, event_name, date, venue FROM tournaments WHERE stable_id IS NULL');
        const rows = [];
        while (stmt.step()) rows.push(stmt.getAsObject());
        stmt.free();

        const update = db.prepare('UPDATE tournaments SET stable_id = ? WHERE id = ?');
        const usedIds = new Set();
        let count = 0;
        for (const row of rows) {
          let sid = generateStableId(row);
          // Ensure uniqueness — append row id if collision
          if (usedIds.has(sid)) sid = sid + '-' + row.id;
          usedIds.add(sid);
          update.run([sid, row.id]);
          count++;
        }
        update.free();

        // Create unique index
        try { db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_tournaments_stable_id ON tournaments(stable_id)`); } catch (e) { console.log('stable_id index:', e.message); }

        console.log(`Backfilled stable_id for ${count} tournaments`);
      }
    },
    {
      name: 'ipo-chips-levels-fix-2026-03',
      fn: () => {
        // Fix IPO starting chips and level durations to match 2026 website data
        const fixes = [
          ["UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-1A-March 26, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-3A-March 26, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-2-March 26, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-4-March 26, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '25' WHERE stable_id = 'IPO-5-March 26, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6A-March 26, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-March 26, 2026'"],
          ["UPDATE tournaments SET starting_chips = 20000 WHERE stable_id = 'IPO-8-March 26, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-7-March 26, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-501-March 26, 2026'"],
          ["UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-1B-March 27, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-3B-March 27, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-11-March 27, 2026'"],
          ["UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-14D1-March 27, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-13-March 27, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-12-March 27, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '25' WHERE stable_id = 'IPO-15D1-March 27, 2026'"],
          ["UPDATE tournaments SET level_duration = '10' WHERE stable_id = 'IPO-16-March 27, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6B-March 27, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-March 27, 2026'"],
          ["UPDATE tournaments SET starting_chips = 20000 WHERE stable_id = 'IPO-17-March 27, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-502-March 27, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-19-March 28, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '25' WHERE stable_id = 'IPO-15-March 28, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-3-March 28, 2026'"],
          ["UPDATE tournaments SET level_duration = '20' WHERE stable_id = 'IPO-1C-March 28, 2026'"],
          ["UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-14-March 28, 2026'"],
          ["UPDATE tournaments SET level_duration = '25' WHERE stable_id = 'IPO-20-March 28, 2026'"],
          ["UPDATE tournaments SET starting_chips = 20000 WHERE stable_id = 'IPO-22-March 28, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-23D1-March 28, 2026'"],
          ["UPDATE tournaments SET level_duration = '15' WHERE stable_id = 'IPO-21-March 28, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000, level_duration = '15' WHERE stable_id = 'IPO-24-March 28, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6C-March 28, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-March 28, 2026'"],
          ["UPDATE tournaments SET level_duration = '20' WHERE stable_id = 'IPO-1D-March 28, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-503-March 28, 2026'"],
          ["UPDATE tournaments SET level_duration = '10' WHERE stable_id = 'IPO-101-March 29, 2026'"],
          ["UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-26A-March 29, 2026'"],
          ["UPDATE tournaments SET level_duration = '60' WHERE stable_id = 'IPO-1D2-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-23-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-27-March 29, 2026'"],
          ["UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-31D1-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-28D1-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '25' WHERE stable_id = 'IPO-30-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-29-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '25' WHERE stable_id = 'IPO-32A-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '25' WHERE stable_id = 'IPO-32B-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6D-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-504-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-34D1-March 29, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-35-March 30, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-34-March 30, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-28-March 30, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '25' WHERE stable_id = 'IPO-32-March 30, 2026'"],
          ["UPDATE tournaments SET level_duration = '60' WHERE stable_id = 'IPO-1D3-March 30, 2026'"],
          ["UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-31-March 30, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-36-March 30, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-37D1-March 30, 2026'"],
          ["UPDATE tournaments SET starting_chips = 50000 WHERE stable_id = 'IPO-38D1-March 30, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-39-March 30, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6E-March 30, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-March 30, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-505-March 30, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-37-March 31, 2026'"],
          ["UPDATE tournaments SET level_duration = '60' WHERE stable_id = 'IPO-1-March 31, 2026'"],
          ["UPDATE tournaments SET starting_chips = 50000 WHERE stable_id = 'IPO-38-March 31, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-44-March 31, 2026'"],
          ["UPDATE tournaments SET starting_chips = 50000 WHERE stable_id = 'IPO-46D1-March 31, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-45D1-March 31, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-47-March 31, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6F-March 31, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-March 31, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-506-March 31, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-51-April 1, 2026'"],
          ["UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-26B-April 1, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-52-April 1, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-45-April 1, 2026'"],
          ["UPDATE tournaments SET starting_chips = 50000 WHERE stable_id = 'IPO-46-April 1, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-53-April 1, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-55D1-April 1, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6G-April 1, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '25' WHERE stable_id = 'IPO-57D1-April 1, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-April 1, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-507-April 1, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-60-April 2, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-55-April 2, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-59-April 2, 2026'"],
          ["UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-26C-April 2, 2026'"],
          ["UPDATE tournaments SET level_duration = '30' WHERE stable_id = 'IPO-61D1-April 2, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-57-April 2, 2026'"],
          ["UPDATE tournaments SET level_duration = '25' WHERE stable_id = 'IPO-62-April 2, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-April 2, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6H-April 2, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-508-April 2, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-66-April 3, 2026'"],
          ["UPDATE tournaments SET level_duration = '20' WHERE stable_id = 'IPO-26D-April 3, 2026'"],
          ["UPDATE tournaments SET level_duration = '30' WHERE stable_id = 'IPO-61-April 3, 2026'"],
          ["UPDATE tournaments SET starting_chips = 20000, level_duration = '20' WHERE stable_id = 'IPO-67-April 3, 2026'"],
          ["UPDATE tournaments SET starting_chips = 20000, level_duration = '20' WHERE stable_id = 'IPO-67-April 3, 2026-1507'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-70-April 3, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000, level_duration = '10' WHERE stable_id = 'IPO-71-April 3, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6I-April 3, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-April 3, 2026'"],
          ["UPDATE tournaments SET starting_chips = 20000, level_duration = '20' WHERE stable_id = 'IPO-67-April 3, 2026-1512'"],
          ["UPDATE tournaments SET level_duration = '20' WHERE stable_id = 'IPO-26E-April 3, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-509-April 3, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6J-April 4, 2026'"],
          ["UPDATE tournaments SET level_duration = '60' WHERE stable_id = 'IPO-26D2-April 4, 2026'"],
          ["UPDATE tournaments SET starting_chips = 10000 WHERE stable_id = 'IPO-72-April 4, 2026'"],
          ["UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-74D1-April 4, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6K-April 4, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-April 4, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '25' WHERE stable_id = 'IPO-75A-April 4, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '25' WHERE stable_id = 'IPO-75B-April 4, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-510-April 4, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '15' WHERE stable_id = 'IPO-6L-April 5, 2026'"],
          ["UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-74-April 5, 2026'"],
          ["UPDATE tournaments SET level_duration = '60' WHERE stable_id = 'IPO-26D3-April 5, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '25' WHERE stable_id = 'IPO-75-April 5, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '15' WHERE stable_id = 'IPO-6M-April 5, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-80D1-April 5, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-April 5, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '15' WHERE stable_id = 'IPO-6N-April 5, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-511-April 5, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-6-April 6, 2026'"],
          ["UPDATE tournaments SET level_duration = '25' WHERE stable_id = 'IPO-83-April 6, 2026'"],
          ["UPDATE tournaments SET level_duration = '60' WHERE stable_id = 'IPO-26-April 6, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000, level_duration = '30' WHERE stable_id = 'IPO-80-April 6, 2026'"],
          ["UPDATE tournaments SET level_duration = '20' WHERE stable_id = 'IPO-84-April 6, 2026'"],
          ["UPDATE tournaments SET starting_chips = 30000 WHERE stable_id = 'IPO-85-April 6, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-512-April 6, 2026'"],
          ["UPDATE tournaments SET starting_chips = 4000, level_duration = '4' WHERE stable_id = 'IPO-102-April 7, 2026'"],
        ];
        let count = 0;
        for (const [sql] of fixes) {
          db.run(sql);
          count++;
        }
        console.log(`Fixed IPO chips/levels for ${count} events`);
      }
    },
    {
      name: 'ipo-chips-levels-fix2-2026-03',
      fn: () => {
        db.run("UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-1C-March 28, 2026'");
        db.run("UPDATE tournaments SET level_duration = '40' WHERE stable_id = 'IPO-26D-April 3, 2026'");
        db.run("UPDATE tournaments SET level_duration = '20' WHERE stable_id = 'IPO-6L-April 5, 2026'");
        db.run("UPDATE tournaments SET level_duration = '20' WHERE stable_id = 'IPO-6M-April 5, 2026'");
        console.log('Fixed 4 remaining IPO level mismatches');
        // Fix TCH Deepstack events - should be side events
        db.run("UPDATE tournaments SET category = 'side' WHERE stable_id = 'WSOPC-TCH-NLH-DEEPSTACK-April 26, 2026'");
        db.run("UPDATE tournaments SET category = 'side' WHERE stable_id = 'WSOPC-TCH-NLH-DEEPSTACK-May 2, 2026'");
        console.log('Fixed TCH Deepstack categories to side');
      }
    },
    {
      name: 'wynn-summer-classic-2026-03',
      fn: () => {
        // Clear any old Wynn placeholder events and re-seed with full schedule
        db.run("DELETE FROM tournaments WHERE venue = 'Wynn Las Vegas' OR venue = 'Wynn'");
        const d = db.getRowsModified();
        if (d > 0) console.log(`Cleared ${d} old Wynn events`);
        // Re-seed from wynn-events.json
        const seedPath = path.join(__dirname, 'wynn-events.json');
        if (fsSync.existsSync(seedPath)) {
          const rows = JSON.parse(fsSync.readFileSync(seedPath, 'utf8'));
          for (const t of rows) {
            db.run(
              `INSERT INTO tournaments (event_number, event_name, date, time, buyin,
               starting_chips, level_duration, reentry, late_reg, late_reg_end,
               game_variant, venue, notes, category, is_satellite, target_event,
               is_restart, parent_event, prize_pool, house_fee, opt_add_on,
               rake_pct, rake_dollars, source_pdf, is_deepstack)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                t.event_number || '', t.event_name, t.date, t.time, t.buyin,
                t.starting_chips, t.level_duration, t.reentry,
                t.late_reg, t.late_reg_end, t.game_variant, t.venue,
                t.notes, t.category, t.is_satellite || 0, t.target_event,
                t.is_restart || 0, t.parent_event, t.prize_pool, t.house_fee,
                t.opt_add_on, t.rake_pct, t.rake_dollars, t.source_pdf,
                t.is_deepstack || 0
              ]
            );
          }
          console.log(`Seeded ${rows.length} Wynn Summer Classic events`);
        }
      }
    },
    {
      name: 'wynn-naming-conventions-2026-03',
      fn: () => {
        // Remove "Mixed " prefix from Wynn event names to match WSOP conventions
        db.run("UPDATE tournaments SET event_name = REPLACE(event_name, 'Mixed TORSE', 'TORSE') WHERE venue = 'Wynn Las Vegas' AND event_name LIKE '%Mixed TORSE%'");
        db.run("UPDATE tournaments SET event_name = REPLACE(event_name, 'Mixed TOE', 'TOE') WHERE venue = 'Wynn Las Vegas' AND event_name LIKE '%Mixed TOE%'");
        db.run("UPDATE tournaments SET event_name = REPLACE(event_name, 'Mixed Wynn Mix', 'Wynn Mix') WHERE venue = 'Wynn Las Vegas' AND event_name LIKE '%Mixed Wynn Mix%'");
        console.log('Fixed Wynn event naming conventions (removed Mixed prefix from TORSE, TOE, Wynn Mix)');
      }
    },
    {
      name: 'remove-borgata-2026-04',
      fn: () => {
        db.run("DELETE FROM tournaments WHERE venue LIKE '%Borgata%' OR venue LIKE '%borgata%'");
        const d = db.getRowsModified();
        if (d > 0) console.log(`Removed ${d} Borgata events`);
      }
    },
    {
      name: 'remove-deepstack-category-2026-04',
      fn: () => {
        // Convert all deepstack category events to side events
        db.run("UPDATE tournaments SET category = 'side' WHERE category = 'deepstack'");
        const d = db.getRowsModified();
        if (d > 0) console.log(`Converted ${d} deepstack events to side`);
      }
    },
    {
      name: 'remove-borgata-before-2026-04-03',
      fn: () => {
        db.run("DELETE FROM tournaments WHERE (venue LIKE '%Borgata%' OR venue LIKE '%borgata%') AND date < '2026-04-03'");
        const d = db.getRowsModified();
        if (d > 0) console.log(`Removed ${d} Borgata events before 2026-04-03`);
      }
    },
    {
      name: 'nuke-all-borgata-2026-04-03',
      fn: () => {
        // All Borgata imports had bad data from AI hallucinating wrong years — wipe clean for re-import
        db.run("DELETE FROM tournaments WHERE venue LIKE '%Borgata%' OR venue LIKE '%borgata%'");
        const d = db.getRowsModified();
        if (d > 0) console.log(`Nuked all ${d} remaining Borgata events for clean re-import`);
      }
    },
    {
      name: 'fix-all-past-year-dates-2026-04',
      fn: () => {
        // AI hallucinated years like 2020, 2023 from PDF headers — fix all dates before 2025 to 2026
        const rows = db.exec("SELECT id, date FROM tournaments WHERE date < '2025-01-01'");
        if (!rows.length || !rows[0].values.length) return;
        let fixed = 0;
        for (const [id, date] of rows[0].values) {
          if (date && /^\d{4}-/.test(date)) {
            const newDate = '2026' + date.slice(4);
            db.run("UPDATE tournaments SET date = ? WHERE id = ?", [newDate, id]);
            fixed++;
          }
        }
        if (fixed > 0) console.log(`Fixed ${fixed} tournament dates from past years to 2026`);
      }
    },
    {
      name: 'delete-events-before-april-2026',
      fn: () => {
        // After fixing years, remove any events that are still before April 2026 (clearly wrong)
        db.run("DELETE FROM tournaments WHERE date < '2026-04-01' AND venue NOT IN ('Horseshoe / Paris Las Vegas', 'Personal')");
        const d = db.getRowsModified();
        if (d > 0) console.log(`Removed ${d} events dated before April 2026`);
      }
    },
    {
      name: 'smart-category-detection-2026-04',
      fn: () => {
        // Re-detect Main Events per venue instead of trusting AI category
        // First reset all non-WSOP to side (WSOP seed data has correct categories)
        db.run("UPDATE tournaments SET category = 'side' WHERE venue NOT IN ('Horseshoe / Paris Las Vegas') AND category = 'main'");
        const reset = db.getRowsModified();

        // For each non-WSOP venue, find the Main Event
        const venueRows = db.exec("SELECT DISTINCT venue FROM tournaments WHERE venue NOT IN ('Horseshoe / Paris Las Vegas', 'Personal') AND venue IS NOT NULL");
        if (!venueRows.length) return;
        let mainCount = 0;
        for (const [venue] of venueRows[0].values) {
          // Check for explicitly named Main Event
          const explicit = db.exec("SELECT event_number FROM tournaments WHERE venue = ? AND event_name LIKE '%Main Event%' AND is_satellite = 0 AND is_restart = 0 LIMIT 1", [venue]);
          let mainNum = null;
          if (explicit.length && explicit[0].values.length) {
            mainNum = explicit[0].values[0][0];
          } else {
            // Pick highest buy-in event that has flights
            const best = db.exec("SELECT event_number, buyin FROM tournaments WHERE venue = ? AND is_satellite = 0 AND is_restart = 0 AND (event_name LIKE '%Flight%' OR event_name LIKE '%Day 1%') ORDER BY buyin DESC LIMIT 1", [venue]);
            if (best.length && best[0].values.length) {
              mainNum = best[0].values[0][0];
            } else {
              // Fallback: highest buy-in event
              const fallback = db.exec("SELECT event_number, buyin FROM tournaments WHERE venue = ? AND is_satellite = 0 AND is_restart = 0 ORDER BY buyin DESC LIMIT 1", [venue]);
              if (fallback.length && fallback[0].values.length) {
                mainNum = fallback[0].values[0][0];
              }
            }
          }
          if (mainNum) {
            db.run("UPDATE tournaments SET category = 'main' WHERE venue = ? AND (event_number = ? OR (is_restart = 1 AND parent_event = ?))", [venue, mainNum, mainNum]);
            mainCount += db.getRowsModified();
          }
        }
        if (reset > 0 || mainCount > 0) console.log(`Smart category: reset ${reset} to side, marked ${mainCount} as main`);
      }
    },
    {
      name: 'primary-side-categories-2026-04',
      fn: () => {
        // Reclassify: numbered events → primary, unnumbered → side
        // Satellites stay side, restarts → primary (continuation of numbered events)
        db.run("UPDATE tournaments SET category = 'primary' WHERE event_number IS NOT NULL AND event_number != '' AND is_satellite = 0");
        const primary = db.getRowsModified();
        db.run("UPDATE tournaments SET category = 'side' WHERE (event_number IS NULL OR event_number = '') AND is_satellite = 0 AND is_restart = 0");
        const side = db.getRowsModified();
        db.run("UPDATE tournaments SET category = 'primary' WHERE is_restart = 1");
        const restarts = db.getRowsModified();
        db.run("UPDATE tournaments SET category = 'side' WHERE is_satellite = 1");
        const sats = db.getRowsModified();
        console.log(`Categories: ${primary} primary, ${side} side, ${restarts} restarts→primary, ${sats} satellites→side`);
      }
    },
    {
      name: 'orleans-summer-open-2026-04',
      fn: () => {
        // Rename "Orleans Open" → "Orleans Summer Open" in event names
        db.run("UPDATE tournaments SET event_name = REPLACE(event_name, 'Orleans Open', 'Orleans Summer Open') WHERE event_name LIKE '%Orleans Open%'");
        const renamed = db.getRowsModified();
        console.log(`Orleans Open → Orleans Summer Open: ${renamed} events renamed`);

        // All Orleans events except "Bankroll Builder" are primary (not side events)
        db.run("UPDATE tournaments SET category = 'primary' WHERE venue LIKE '%Orleans%' AND event_name NOT LIKE '%Bankroll%' AND is_satellite = 0 AND is_restart = 0");
        const primary = db.getRowsModified();

        // Bankroll Builder events stay as side events
        db.run("UPDATE tournaments SET category = 'side' WHERE venue LIKE '%Orleans%' AND event_name LIKE '%Bankroll%'");
        const side = db.getRowsModified();
        console.log(`Orleans categories: ${primary} → primary, ${side} bankroll builders → side`);
      }
    },
    {
      name: 'strip-side-from-notes-2026-04',
      fn: () => {
        // Remove ", side" suffix from tournament notes (e.g. "$5,000 Guaranteed, side" → "$5,000 Guaranteed")
        db.run(`UPDATE tournaments SET notes = TRIM(REPLACE(REPLACE(notes, ', side', ''), ',side', '')) WHERE LOWER(notes) LIKE '%side%'`);
        // Clear notes that were just "side" alone
        db.run(`UPDATE tournaments SET notes = NULL WHERE LOWER(TRIM(notes)) = 'side' OR TRIM(notes) = ''`);
        const modified = db.getRowsModified();
        console.log(`Stripped 'side' from ${modified} tournament notes`);
      }
    },
    {
      name: 'wsopc-cherokee-venue-2026-04',
      fn: () => {
        // Events between May 7-18 were incorrectly assigned to Horseshoe/Paris by the schedule parser.
        // They are actually WSOPC Cherokee events.
        const mayDays = [];
        for (let d = 7; d <= 18; d++) mayDays.push(`May ${d}, 2026`);
        const isoStart = '2026-05-07';
        const isoEnd = '2026-05-18';
        // Handle human-readable date format
        const humanPlaceholders = mayDays.map(() => '?').join(',');
        db.run(
          `UPDATE tournaments SET venue = 'WSOPC Cherokee'
           WHERE venue = 'Horseshoe / Paris Las Vegas'
           AND (date IN (${humanPlaceholders}) OR (date >= ? AND date <= ?))`,
          [...mayDays, isoStart, isoEnd]
        );
        const changed = db.getRowsModified();
        console.log(`Reassigned ${changed} events from Horseshoe/Paris to WSOPC Cherokee (May 7-18)`);
      }
    },
    {
      name: 'strip-primary-notes-2026-04',
      fn: () => {
        // Remove "primary" from notes (case-insensitive), e.g. "Primary" → null
        // If notes is exactly "primary" (any case), set to null
        db.run(`UPDATE tournaments SET notes = NULL WHERE LOWER(TRIM(notes)) = 'primary'`);
        const exact = db.getRowsModified();
        // If notes contains "primary" among other text, strip it out
        db.run(`UPDATE tournaments SET notes = TRIM(REPLACE(REPLACE(notes, 'Primary', ''), 'primary', '')) WHERE notes LIKE '%primary%' OR notes LIKE '%Primary%'`);
        const partial = db.getRowsModified();
        // Clean up any notes that became empty after stripping
        db.run(`UPDATE tournaments SET notes = NULL WHERE TRIM(notes) = ''`);
        console.log(`Stripped "primary" from notes: ${exact} exact, ${partial} partial matches`);
      }
    },
    {
      name: 'retire-is-deepstack-2026-04',
      fn: () => {
        // Deepstacks are just side events — ensure all is_deepstack=1 events have category='side', then clear the flag
        db.run("UPDATE tournaments SET category = 'side' WHERE is_deepstack = 1 AND (category IS NULL OR category != 'side')");
        const c1 = db.getRowsModified();
        db.run("UPDATE tournaments SET is_deepstack = 0 WHERE is_deepstack = 1");
        const c2 = db.getRowsModified();
        if (c1 > 0 || c2 > 0) console.log(`Retired is_deepstack: ${c1} recategorized to side, ${c2} flags cleared`);
      }
    },
    {
      name: 'clear-cherokee-rake-2026-04',
      fn: () => {
        // The schedule parser hallucinated rake data for WSOPC Cherokee events —
        // the wsop.com schedule page has no rake information at all.
        db.run(`UPDATE tournaments SET rake_pct = NULL, rake_dollars = NULL, house_fee = NULL WHERE venue = 'WSOPC Cherokee'`);
        const changed = db.getRowsModified();
        console.log(`Cleared hallucinated rake data from ${changed} WSOPC Cherokee events`);
      }
    },
    {
      name: 'dedup-daily-deepstacks-2026-04',
      fn: () => {
        db.run(`DELETE FROM tournaments WHERE venue = 'Horseshoe / Paris Las Vegas' AND event_name LIKE '%Daily Deepstack%' AND stable_id IS NULL`);
        const deleted = db.getRowsModified();
        db.run(`UPDATE tournaments SET is_deepstack = 1 WHERE venue = 'Horseshoe / Paris Las Vegas' AND event_name LIKE '%Daily Deepstack%'`);
        console.log(`Removed ${deleted} duplicate Daily Deepstack events`);
      }
    },
    {
      name: 'strip-ring-event-titles-2026-04',
      fn: () => {
        db.run(`UPDATE tournaments SET event_name = TRIM(REPLACE(event_name, ' Ring Event', '')) WHERE event_name LIKE '%Ring Event%'`);
        const updated = db.getRowsModified();
        console.log(`Stripped "Ring Event" from ${updated} tournament titles`);
      }
    },
    {
      // Online events ride the feed shape rather than becoming a second kind of entity, so
      // they need two things the venue string cannot carry. `is_online` because the existing
      // test is a string compare against two names (utils.js isBraceletEvent) and will not
      // survive seven sites and their series. `site` because availability is per OPERATOR --
      // WSOP.com is licensed in four states, ClubWPT Gold is a sweepstakes model with a deny
      // list, GGPoker is neither -- and `property` is a display name, not a key.
      name: 'tournaments-online-columns-2026-09',
      fn: () => {
        db.run('ALTER TABLE tournaments ADD COLUMN is_online INTEGER DEFAULT 0');
        db.run('ALTER TABLE tournaments ADD COLUMN site TEXT');
        console.log('Added tournaments.is_online and tournaments.site');
      }
    },
    {
      // 'pa:<tc_id>': the event's PokerAtlas/TableCaptain live clock, carried by the MTT feed.
      // The dashboard reads the real clock through /api/live-clocks instead of estimating one.
      name: 'tournaments-clock-ref-2026-09',
      fn: () => {
        db.run('ALTER TABLE tournaments ADD COLUMN clock_ref TEXT');
        console.log('Added tournaments.clock_ref');
      }
    },
    {
      // A mixed event's games as its structure sheet lists them, in its tables' order (JSON text), carried by the
      // MTT feed as `mix_games` (owner, 2026-11-21: "When we have a structure that says which games are in the mix
      // the expanded card should show them in the same way horse does"). The card's describeGame reads it.
      name: 'tournaments-mix-games-2026-11',
      fn: () => {
        db.run('ALTER TABLE tournaments ADD COLUMN mix_games TEXT');
        console.log('Added tournaments.mix_games');
      }
    },
    {
      // The registration code an account was made with (lib/registration-codes.js): BTG unlocks its card back.
      name: 'users-registration-code-2026-11',
      fn: () => {
        db.run('ALTER TABLE users ADD COLUMN registration_code TEXT');
        console.log('Added users.registration_code');
      }
    },
    {
      // When the room's clock showed the tournament finished: set by /api/live-clocks once a clock
      // it had seen running is gone from its provider (Bravo drops finished events). Stored, so it
      // survives restarts and reaches every client in the tournament list.
      name: 'tournaments-clock-ended-2026-09',
      fn: () => {
        db.run('ALTER TABLE tournaments ADD COLUMN clock_ended_at TEXT');
        // First time a running clock was seen. Written once per event, so a restart (which forgets
        // the in-memory sighting) can still conclude a vanished clock means a finished event.
        db.run('ALTER TABLE tournaments ADD COLUMN clock_seen_at TEXT');
        console.log('Added tournaments.clock_ended_at, clock_seen_at');
      }
    },
    {
      // The IANA zone a feed row's date/time are WRITTEN in. The MTT watcher used to write every
      // event in Eastern while the app read `time` as the venue's local time, so a 2:15 PM Central
      // start in Austin showed as "3:15 PM PDT". It now writes the room's own zone and says which;
      // the client trusts this over any guess from the venue name. Null on rows that predate it.
      name: 'tournaments-timezone-2026-09',
      fn: () => {
        db.run('ALTER TABLE tournaments ADD COLUMN timezone TEXT');
        console.log('Added tournaments.timezone');
      }
    },
    {
      // ISO 4217 of a feed row's buyin/prize_pool/house_fee. The watcher keeps amounts in the room's
      // own units, and before this every one of them displayed as dollars — Middelkerke's €550
      // Knockout read "$550", Liechtenstein's Swiss-franc prices too. Null = USD (rows before it).
      name: 'tournaments-currency-2026-11',
      fn: () => {
        db.run('ALTER TABLE tournaments ADD COLUMN currency TEXT');
        console.log('Added tournaments.currency');
      }
    },
    {
      // The feed's `venue` is a SERIES title; `property` is the hosting poker room's name
      // (from the watcher's PokerAtlas directory data). The venue strip shows it for series
      // with no curated VENUE_MAP entry, instead of abbreviating the series title.
      name: 'tournaments-property-column-2026-08',
      fn: () => {
        db.run('ALTER TABLE tournaments ADD COLUMN property TEXT');
        console.log('Added tournaments.property');
      }
    },
    {
      // Native (Capacitor/TestFlight) devices can't use web push inside WKWebView; they
      // register an APNs device token instead. env is 'production' for TestFlight/App Store
      // builds (TestFlight uses PRODUCTION APNs) and 'sandbox' only for Xcode dev builds.
      name: 'apns-tokens-table-2026-08',
      fn: () => {
        db.run(`CREATE TABLE IF NOT EXISTS apns_tokens (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          token TEXT NOT NULL UNIQUE,
          env TEXT NOT NULL DEFAULT 'production',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id)
        )`);
        console.log('Created apns_tokens table');
      }
    },
    {
      // Multiple bankrolls (beta, app admins only): bankrolls + bankroll_adjustments, and a
      // nullable tracking_entries.bankroll_id (NULL = the user's Main). See lib/bankrolls.js.
      name: 'bankrolls-beta-2026-10',
      fn: () => {
        bankrolls.migrate(db);
        console.log('Created bankrolls tables');
      }
    },
    {
      // The combined ledger's own state (beta, app admins): per-bankroll rules and goals
      // (lib/bankroll-management.js) and the CSV import's dedupe keys (lib/bankroll-import.js).
      name: 'bankroll-ledger-2026-10',
      fn: () => {
        bankrollManagement.migrate(db);
        bankrollImport.migrate(db);
        console.log('Created bankroll_prefs and bankroll_import_keys');
      }
    },
    {
      // Cash game sessions (beta, app admins only): one row per sitting, live while ended_at is
      // NULL; bankroll_id NULL = Main. See lib/cash-sessions.js.
      name: 'cash-sessions-2026-10',
      fn: () => {
        cashSessions.migrate(db);
        console.log('Created cash_sessions table');
      }
    },
    {
      // In-session stack updates for cash sessions (beta, app admins): one row per "my stack is now
      // N", with the buy-in at that moment, for the live screen's swing graph. See lib/cash-sessions.js.
      name: 'cash-session-stacks-2026-10',
      fn: () => {
        cashSessions.migrateStacks(db);
        console.log('Created cash_session_stacks table');
      }
    },
    {
      // Expenses, non-game income and trips (beta, app admins only): bankroll_transactions +
      // bankroll_trips. See lib/bankroll-transactions.js.
      name: 'bankroll-transactions-2026-10',
      fn: () => {
        bankrollTransactions.migrate(db);
        console.log('Created bankroll_transactions + bankroll_trips tables');
      }
    },
    {
      // Edit home: which Dashboard sections a user shows and in what order, as the client's own
      // JSON document (lib/home-layout.js checks its shape; vite-app/src/utils/home-layout.js owns
      // it). NULL is the default home. Idempotent: a DB that already has the column is left alone.
      name: 'users-home-layout-2026-10',
      fn: () => {
        const t = db.exec('PRAGMA table_info(users)');
        if (!(t.length && t[0].values.some((r) => r[1] === 'home_layout'))) db.run('ALTER TABLE users ADD COLUMN home_layout TEXT');
        console.log('Added users.home_layout');
      }
    },
    {
      // First-run setup is the account's, not the browser's (docs/onboarding.md): users.onboarding
      // is NULL until the account finishes or skips setup, then {"v":2,"at","skipped","filters"}.
      // Every account that exists when this runs is marked legacy, so no existing user is ever
      // asked again. Runs once (_applied_migrations), so accounts registered afterwards stay NULL.
      name: 'users-onboarding-2026-10',
      fn: () => {
        try { db.run('ALTER TABLE users ADD COLUMN onboarding TEXT'); } catch (e) { /* already there */ }
        db.run(`UPDATE users SET onboarding = '{"v":1,"legacy":true}' WHERE onboarding IS NULL`);
      }
    },
    {
      // The bankroll merge (docs/bankroll-merge.md §4): standing agreements, session extras, the
      // import's staging tables, and the additive columns the merge reads. Additive and idempotent,
      // all-or-nothing (one savepoint). See lib/money-merge.js.
      name: moneyMerge.MIGRATION_NAME,
      fn: () => {
        const r = moneyMerge.migrate(db);
        console.log(`Money merge schema: ${r.tables.length} tables, ${r.columns.length} columns added, ${r.backfilled} backer events marked delivered`);
      }
    },
    {
      // Phase 2 of the bankroll merge (docs/bankroll-merge.md §7.3): how many legacy per-agreement
      // backer links exist? A COUNT, never the rows (they are credentials). Zero is the expected
      // answer and lets Phase 13 remove the routes that mint and read them; any other number is the
      // owner's question (§17 Q14). GET /api/staking/standing/parity reports it again.
      name: 'backer-tokens-audit-2026-10',
      fn: () => {
        const q = db.exec('SELECT COUNT(*) FROM backer_tokens');
        const n = q.length ? q[0].values[0][0] : 0;
        console.log(`Legacy backer_tokens: ${n} row(s)${n ? ' - the owner decides what happens to these links (docs/bankroll-merge.md Q14)' : ' - none, as expected'}`);
      }
    },
    {
      // Phase 3 of the bankroll merge (docs/bankroll-merge.md §10): settlements become one row per
      // agreement with a snapshot of the sheet as settled; rows the old code wrote are linked to
      // their agreement where that is unambiguous; makeup moves from makeup_balance to an opening
      // and a closing figure; one ledger row per paid settlement. Additive, one savepoint, and it
      // logs counts only. See lib/staking/settlement.js migrate().
      name: stakingSettlement.MIGRATION_NAME,
      fn: () => {
        const r = stakingSettlement.migrate(db);
        console.log(`Staking settlement: ${r.legacyRows} settlement row(s) from before (${r.agreementLinked} linked to their agreement, ${r.agreementAmbiguous} left unlinked: a backer with two agreements in one series, or none); makeup agreements moved to opening/closing: ${r.makeupUnsettled} unsettled, ${r.makeupSettled} settled`);
      }
    },
    {
      // Phase 5 of the bankroll merge (docs/bankroll-merge.md §8.2): the import's staging columns
      // (source hash, cursor, the write journal an undo replays, the dashboard state a delta
      // reconciles against) and backer_agreements.notes for slate deals. Additive, one savepoint.
      name: moneyImport.MIGRATION_NAME,
      fn: () => {
        const added = moneyImport.migrate(db);
        console.log(`Money import: ${added.length} column(s) added`);
      }
    },
    {
      // Phase 7 of the bankroll merge: where the owner's Q7 answer and a per-backer exclusion live
      // (standing_result_answers). Additive, one savepoint. lib/staking/live.js.
      name: standingLive.MIGRATION_NAME,
      fn: () => { standingLive.migrate(db); console.log('Standing shares live: answers table ready'); }
    },
    {
      // Phase 14 of the bankroll merge: standing payouts (lib/staking/payouts.js). Additive.
      name: standingPayouts.MIGRATION_NAME,
      fn: () => { standingPayouts.migrate(db); console.log('Standing payouts: table ready'); }
    },
    {
      // The Settled handshake on a backer's page (lib/staking/backer-settle.js; owner, 2026-10-19). Additive.
      name: require('./lib/staking/backer-settle').MIGRATION_NAME,
      fn: () => { require('./lib/staking/backer-settle').migrate(db); console.log('Backer settlements: table ready'); }
    },
    {
      // The dashboard import left posting 'off' and the plain cutover never turned it on, so the
      // Notify tap was refused (owner, 2026-10-17). Once: clear that write (lib/staking/live.js).
      name: '2026-10-17-posting-after-import',
      fn: () => { const n = standingLive.clearImportedPostingOff(db); console.log(`[staking] posting: cleared the import's 'off' for ${n} owner(s); Notify is on`); }
    },
  ];

  for (const mig of dataMigrations) {
    try {
      const chk = db.prepare('SELECT COUNT(*) as cnt FROM _applied_migrations WHERE name = ?');
      chk.bind([mig.name]);
      chk.step();
      const { cnt } = chk.getAsObject();
      chk.free();
      if (cnt === 0) {
        mig.fn();
        db.run('INSERT INTO _applied_migrations (name) VALUES (?)', [mig.name]);
        await saveDatabase();
        console.log(`Migration "${mig.name}" applied`);
      }
    } catch (e) {
      console.log(`Migration "${mig.name}" failed:`, e.message);
    }
  }

  // ── Admin overrides ──
  // Corrections an admin makes to feed-owned events. 100% of upcoming events come from the
  // watcher and are re-UPSERTed at boot and hourly at :20, so an edit written straight to
  // `tournaments` is silently reverted within the hour — the edit UI worked, the row just did not
  // keep the value. Overrides are recorded here and re-applied after every ingest, which is what
  // makes an admin correction durable.
  //
  // Keyed by stable_id (deterministic from venue+event_number) rather than tournaments.id,
  // because a prune-and-reinsert cycle gives the row a NEW id and an id-keyed override would be
  // orphaned. Local rows have no stable_id and use 'id:<n>' — nothing overwrites them anyway, so
  // the key only has to be unique.
  db.run(`
    CREATE TABLE IF NOT EXISTS admin_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_key TEXT NOT NULL,
      field TEXT NOT NULL,
      value TEXT,
      updated_by TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(target_key, field)
    )
  `);

  // NOTE: this table must exist BEFORE ingestMttFeed() below, which re-applies overrides as its
  // last step. Created after it, the boot ingest logs 'no such table' and silently skips the
  // re-apply — the hourly run then fixes it, but the window between boot and :20 shows feed values.

  // ── MTT feed sync (mtt-series-watcher) ──
  // Runs after dataMigrations so the added columns (prize_pool/house_fee/rake_*) already
  // exist. Also re-runs hourly at :20 via cron (see app.listen) so the schedule tracks the
  // watcher's :15 emits without needing a restart.
  await ingestMttFeed();
  await ingestOnlineFeed();
  // Place the live venues (background: a first pass geocodes, and boot must not wait on it).
  resolveVenueCoords('VenueCoords:boot').catch((e) => console.error('[VenueCoords] boot pass failed:', e.message));
  refreshHandImportTwins('Dedupe:boot');

  db.run(`
    CREATE TABLE IF NOT EXISTS tracking_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      tournament_id INTEGER NOT NULL,
      num_entries INTEGER NOT NULL DEFAULT 1,
      cashed INTEGER NOT NULL DEFAULT 0,
      finish_place INTEGER,
      cash_amount INTEGER DEFAULT 0,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      bankroll_id INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (tournament_id) REFERENCES tournaments(id),
      UNIQUE(user_id, tournament_id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS live_updates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      tournament_id INTEGER NOT NULL,
      update_text TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (tournament_id) REFERENCES tournaments(id)
    )
  `);
  // Every column live_updates has gained, checked here as well: the migrations that add them run before
  // this CREATE, so a fresh database got the bare table and every live update failed on it. Table and seat
  // (Features 12) are the newest.
  {
    const have = new Set();
    const info = db.exec('PRAGMA table_info(live_updates)');
    if (info.length) for (const r of info[0].values) have.add(r[1]);
    for (const [c, type] of [['stack', 'INTEGER'], ['sb', 'INTEGER'], ['bb', 'INTEGER'], ['bb_ante', 'INTEGER'], ['is_itm', 'INTEGER DEFAULT 0'],
      ['total_entries', 'INTEGER'], ['is_bagged', 'INTEGER DEFAULT 0'], ['bag_day', 'INTEGER'], ['locked_amount', 'INTEGER'],
      ['is_final_table', 'INTEGER DEFAULT 0'], ['places_left', 'INTEGER'], ['first_place_prize', 'INTEGER'], ['is_reg_closed', 'INTEGER DEFAULT 0'],
      ['bubble', 'INTEGER'], ['is_busted', 'INTEGER DEFAULT 0'], ['is_deal', 'INTEGER DEFAULT 0'], ['deal_place', 'INTEGER'], ['deal_payout', 'INTEGER'],
      ['play_started_at', 'DATETIME'], ['table_no', 'TEXT'], ['seat_no', 'INTEGER'],
      // The room's clock level when the update was made (2026-12-04, docs/catalogues/bankroll-standard 11).
      ['level', 'INTEGER']]) {
      if (!have.has(c)) db.run(`ALTER TABLE live_updates ADD COLUMN ${c} ${type}`);
    }
  }

  // ── Saved Hands (Hand Replayer) ──
  db.run(`
    CREATE TABLE IF NOT EXISTS saved_hands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      hand_data TEXT NOT NULL,
      game_type TEXT NOT NULL,
      title TEXT,
      notes TEXT,
      is_public INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  // ── Custom Game Definitions (Hand Replayer) ──
  db.run(`
    CREATE TABLE IF NOT EXISTS replayer_games (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      definition TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  // ── Trainer graded hands (durable per-hand record for the mixed-games
  // trainer). The localStorage scoreboard stays the per-device session
  // aggregate; this table is the durable, cross-device record of every
  // graded hand so it can be reviewed later. per_round_json/hand_json hold
  // the per-street EV-loss array and the full graded-hand object the /step
  // route already produces (enough to re-display the hand). ──
  db.run(`
    CREATE TABLE IF NOT EXISTS trainer_hands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      game TEXT NOT NULL,
      played_at INTEGER NOT NULL,
      ev_loss_total REAL NOT NULL,
      per_round_json TEXT,
      hand_json TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_trainer_hands_user_game ON trainer_hands(user_id, game, played_at)');

  // Auto-seed WSOP 2026 schedule if tournaments table is empty
  const countStmt = db.prepare('SELECT COUNT(*) as count FROM tournaments');
  countStmt.step();
  const { count } = countStmt.getAsObject();
  countStmt.free();

  if (count === 0) {
    console.log(`Seeding ${sampleTournaments.length} WSOP 2026 tournaments...`);
    for (const t of sampleTournaments) {
      db.run(
        `INSERT INTO tournaments (
          event_number, event_name, date, time, buyin,
          starting_chips, level_duration, reentry, late_reg, late_reg_end,
          game_variant, venue, notes, category, is_satellite, target_event,
          is_restart, parent_event, prize_pool, house_fee, opt_add_on,
          rake_pct, rake_dollars, source_pdf
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          t.eventNumber, normalizeEventName(t.eventName, t.gameVariant), t.date, t.time, t.buyin,
          t.startingChips || null, normalizeLevelDuration(t.levelDuration) || null,
          normalizeReentry(t.reentry) || null, t.lateReg || null, t.lateRegEnd || null,
          t.gameVariant, t.venue, t.notes || null,
          t.category || null, t.isSatellite ? 1 : 0, t.targetEvent || null,
          t.isRestart ? 1 : 0, t.parentEvent || null,
          null, t.houseFee || null, t.optAddOn || null,  // prize_pool: guarantee only, never the per-entry split
          t.rakePct || null, t.rakeDollars || null,
          'WSOP 2026 Official Schedule'
        ]
      );
    }
    await saveDatabase();
    console.log('WSOP 2026 schedule seeded successfully');
  }

  // Enable foreign key enforcement
  db.run('PRAGMA foreign_keys = ON');

  // Performance indexes for common tournament queries
  db.run('CREATE INDEX IF NOT EXISTS idx_tournaments_date ON tournaments(date)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tournaments_buyin ON tournaments(buyin)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tournaments_game_variant ON tournaments(game_variant)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tournaments_venue ON tournaments(venue)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tournaments_venue_date ON tournaments(venue, date)');
  db.run('CREATE INDEX IF NOT EXISTS idx_user_schedules_user_id ON user_schedules(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_user_schedules_tournament_id ON user_schedules(tournament_id)');

  // ── Subscriptions (monetization foundation) ──
  // One table holds every subscription event from every source (Apple,
  // Stripe, manual). The user's "current" tier is derived by querying
  // active rows and picking the highest-rank one. See MONETIZATION-PLAN
  // §11 for the design rationale.
  db.run(`
    CREATE TABLE IF NOT EXISTS subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      tier TEXT NOT NULL,
      status TEXT NOT NULL,
      source TEXT NOT NULL,
      source_id TEXT,
      starts_at INTEGER NOT NULL,
      ends_at INTEGER,
      trial_ends_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_subscriptions_active ON subscriptions(user_id, status, ends_at)');

  // Track whether the user has ever started a trial — one trial per user lifetime.
  try {
    db.run('ALTER TABLE users ADD COLUMN trial_used_at INTEGER');
  } catch (e) { /* already exists */ }

  // ── Admin notification batches ──
  // Every admin alert that goes out (today: the MTT watcher's new-series push) is kept as one
  // batch, and the notification links to /?batch=<id> — an admin-only list of exactly what that
  // alert added. A batched alert used to link to '/', so "6 new series" opened the dashboard and
  // left the admin to go find six series by hand. `payload` is the entries as the caller sent
  // them (sanitised); the matching scheduler events are looked up at READ time, because the feed
  // ingests after the alert (local :20, prod after the push) and a stored match would be empty.
  // created_at is ISO-8601 UTC with a 'Z' — CURRENT_TIMESTAMP's bare 'YYYY-MM-DD HH:MM:SS' parses
  // as LOCAL time in the browser.
  db.run(`
    CREATE TABLE IF NOT EXISTS admin_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT,
      body TEXT,
      payload TEXT NOT NULL
    )
  `);

  console.log('Database initialized');
}

// Save database to file
async function saveDatabase() {
  const data = db.export();
  const buffer = Buffer.from(data);
  await fs.writeFile(DB_PATH, buffer);
}

// ── Stable ID generation (server-side) ──
const VENUE_ABBR_MAP = {
  'Horseshoe / Paris Las Vegas': 'WSOP', 'Horseshoe Las Vegas': 'WSOP',
  'Paris Las Vegas': 'PRS', 'Wynn Las Vegas': 'WYNN', 'Wynn': 'WYNN',
  'Aria': 'ARIA', 'Aria Resort & Casino': 'ARIA', 'Resorts World': 'RW',
  'Venetian': 'VEN', 'Golden Nugget': 'GN', 'South Point': 'SP',
  'Orleans': 'ORL', 'MGM Grand': 'MGM', 'MGM National Harbor': 'MGMNH',
  'Irish Poker Open': 'IPO', 'Personal': 'PERSONAL',
  'Turning Stone Casino': 'WSOPC-TS', 'Texas Card House': 'WSOPC-TCH',
  'Caesars Palace': 'CAESARS', 'Seminole Hard Rock': 'SHR', 'WSOP Europe': 'WSOPE',
  'Foxwoods': 'FOX', 'Thunder Valley': 'TV', 'Bellagio': 'BEL',
  'Lodge Poker Club': 'LODGE', 'bestbet Jacksonville': 'BESTBET',
  "Bally's Lake Tahoe": 'BALLY', "Harrah's Cherokee": 'CHEROKEE',
  'Choctaw Casino': 'CHOCTAW', 'Horseshoe Tunica': 'TUNICA',
  'WSOPC Horseshoe Las Vegas': 'WSOPC-LV',
};

function generateStableId(venue, eventNumber, eventName, date, time, buyin) {
  const abbr = VENUE_ABBR_MAP[venue] || (venue || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase();
  let evNum = String(eventNumber || '').replace(/^(IPO-|WSOP-|#)/i, '').trim();
  const flightMatch = eventName.match(/Flight\s+([A-Z])\b/i) || eventName.match(/- ([A-Z])$/);
  const flight = flightMatch ? flightMatch[1].toUpperCase() : '';
  const dayMatch = eventName.match(/Day\s+(\d+)/i);
  const day = dayMatch ? 'D' + dayMatch[1] : '';
  // With event number: deterministic key regardless of AI-generated name
  if (evNum) return `${abbr}-${evNum}${flight}${day}-${date}`;
  // Without event number: use date + time + buyin as objective identifiers
  // This stays stable across re-parses even if the AI names things differently
  const timeKey = (time || '').replace(/[^0-9APMapm]/g, '').toUpperCase() || 'NOTIME';
  const buyinKey = buyin ? String(buyin) : '0';
  return `${abbr}-${date}-${timeKey}-${buyinKey}${flight}${day}`;
}

// Authentication middleware
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access denied' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(401).json({ error: 'Invalid token' });
    }
    const refused = sessionRefusal(user);
    if (refused) return res.status(401).json({ error: refused });
    req.user = user;
    // An active day for the cohort report (lib/growth.js): one write per account per day.
    if (user && !user.isGuest) growth.touchDay(db, user.id);
    next();
  });
}
// Sessions end when the password changes (owner, 2026-11-10). Every account JWT carries `tv`, the
// account's users.token_version when it was signed; a password reset bumps the column, so every
// token signed before it is refused. A token with no `tv` (signed before this, or by a test) reads
// as 0, the column's default. The account's row is read once per request either way: a token
// outlives a deleted account (90-day expiry), and must not keep its username-based rights.
function tokenVersionOf(id) {
  try {
    const r = db.exec('SELECT token_version FROM users WHERE id = ?', [Number(id)]);
    return r.length && r[0].values.length ? (Number(r[0].values[0][0]) || 0) : null;
  } catch (_) {
    return undefined; // DB not ready: fall back to the signature check alone
  }
}
/** A 90-day account session for { id, username }, stamped with the account's session version. */
function signSession(user, expiresIn = '90d', extra = null) {
  return jwt.sign({ id: user.id, username: user.username, tv: tokenVersionOf(user.id) || 0, ...(extra || {}) }, JWT_SECRET, { expiresIn });
}
/** A sign-in on a device (Features 42): a user_sessions row, its sid carried in the token. */
function issueSession(user, req) {
  let sid = null;
  try { sid = features.accountSecurity.newSession(db, user.id, features.accountSecurity.deviceLabel(req.headers['user-agent'], req.body && req.body.device)); } catch (e) { console.error('[account] session row:', e.message); }
  return signSession(user, '90d', sid ? { sid } : null);
}
/** A verified token's payload -> null when its session stands, else why it does not. */
function sessionRefusal(user) {
  if (!user || user.isGuest) return null;
  const v = tokenVersionOf(user.id);
  if (v === undefined) return null;
  if (v === null) return 'Account no longer exists';
  if ((Number(user.tv) || 0) !== v) return 'Signed out: the password was changed. Please sign in again.';
  if (user.sid && features.accountSecurity.sessionRevoked(db, user.sid, user.id) === true) return 'Signed out on this device. Please sign in again.';
  return null;
}

function requireRegistered(req, res, next) {
  if (req.user && req.user.isGuest) {
    return res.status(403).json({ error: 'Sign up to use this feature' });
  }
  next();
}

// ── SSE: real-time buddy updates ─────────────────────────────
// Map<userId: number, Set<http.ServerResponse>>
const sseClients = new Map();

function getBuddyIds(userId) {
  const stmt = db.prepare(`
    SELECT CASE WHEN sr.from_user_id = ? THEN sr.to_user_id ELSE sr.from_user_id END AS buddy_id
    FROM share_requests sr
    WHERE sr.status = 'accepted'
      AND (sr.from_user_id = ? OR sr.to_user_id = ?)
  `);
  stmt.bind([userId, userId, userId]);
  const ids = [];
  while (stmt.step()) ids.push(stmt.getAsObject().buddy_id);
  stmt.free();
  return ids;
}

function broadcastToBuddies(userId, eventType, payload) {
  const buddyIds = getBuddyIds(userId);
  const message = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const buddyId of buddyIds) {
    const clients = sseClients.get(buddyId);
    if (clients) {
      for (const res of clients) {
        res.write(message);
      }
    }
  }
}

function getGroupMemberIds(groupId) {
  const stmt = db.prepare('SELECT user_id FROM group_members WHERE group_id = ?');
  stmt.bind([groupId]);
  const ids = [];
  while (stmt.step()) ids.push(stmt.getAsObject().user_id);
  stmt.free();
  return ids;
}

function getUserGroupIds(userId) {
  const stmt = db.prepare('SELECT group_id FROM group_members WHERE user_id = ?');
  stmt.bind([userId]);
  const ids = [];
  while (stmt.step()) ids.push(stmt.getAsObject().group_id);
  stmt.free();
  return ids;
}

function broadcastToGroup(groupId, eventType, payload, excludeUserId) {
  const memberIds = getGroupMemberIds(groupId);
  const message = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const memberId of memberIds) {
    if (excludeUserId && memberId === excludeUserId) continue;
    const clients = sseClients.get(memberId);
    if (clients) {
      for (const res of clients) {
        res.write(message);
      }
    }
  }
}

// Broadcast an event to every connected SSE client (all users).
// Used for tournament data changes that affect the global schedule view.
function broadcastToAll(eventType, payload) {
  const message = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const [userId, clients] of sseClients) {
    for (const res of clients) {
      try {
        res.write(message);
      } catch (err) {
        // Connection is dead — drop it from the set
        try { clients.delete(res); } catch {}
      }
    }
    if (clients.size === 0) sseClients.delete(userId);
  }
}

// ── SSE tickets ──────────────────────────────────────────────
// EventSource cannot send an Authorization header, so the stream used to take
// the user's 90-day JWT as ?token= — and request logs (Render) record full URLs,
// which put every user's login token in the logs. Instead the client POSTs for a
// ticket WITH its Authorization header and opens the stream with ?ticket=. A
// ticket is 32 random bytes, lives 60 s, and is deleted on first use, so the
// one that lands in a log is already spent. Kept in memory on purpose: the SSE
// clients themselves are in-memory, and a restart drops every stream anyway.
// SSE_TICKET_TTL_MS exists only so the test can exercise expiry quickly; it can
// shorten the lifetime but never lengthen it past 60 s.
const SSE_TICKET_TTL_MS = Math.max(1000, Math.min(60000, Number(process.env.SSE_TICKET_TTL_MS) || 60000));
const SSE_TICKET_MAX = 20000; // memory backstop; Map order = issue order, oldest goes first
const sseTickets = new Map(); // ticket -> { user: { id, username, isGuest? }, expiresAt }

function sweepSseTickets(now = Date.now()) {
  for (const [ticket, t] of sseTickets) {
    if (t.expiresAt <= now) sseTickets.delete(ticket);
  }
}
setInterval(sweepSseTickets, 60000).unref();

app.post('/api/events/ticket', authenticateToken, (req, res) => {
  if (sseTickets.size >= SSE_TICKET_MAX) sweepSseTickets();
  while (sseTickets.size >= SSE_TICKET_MAX) sseTickets.delete(sseTickets.keys().next().value);
  const ticket = crypto.randomBytes(32).toString('base64url');
  // Carry exactly the identity fields the JWT path produced (the decoded payload's
  // id/username/isGuest), so sseClients and every broadcast see the same user.
  const { id, username, isGuest } = req.user;
  const user = isGuest ? { id, username, isGuest } : { id, username };
  sseTickets.set(ticket, { user, expiresAt: Date.now() + SSE_TICKET_TTL_MS });
  res.set('Cache-Control', 'no-store');
  res.json({ ticket, expiresIn: Math.floor(SSE_TICKET_TTL_MS / 1000) });
});

app.get('/api/events', (req, res) => {
  let user;
  const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : null;
  if (ticket) {
    const t = sseTickets.get(ticket);
    sseTickets.delete(ticket); // single use — spent even if it turns out to be expired
    if (!t || t.expiresAt <= Date.now()) {
      return res.status(401).json({ error: 'Invalid or expired ticket' });
    }
    user = t.user;
  } else if (typeof req.query.token === 'string' && req.query.token) {
    // DEPRECATED: ?token=<JWT>. Only installed iOS/Android builds that predate the
    // ticket flow still send this — the native app bundles its own JS, so they keep
    // doing it until they update. Remove once those builds have aged out. Never log
    // req.url / req.query here: that is the leak this path exists to retire.
    try {
      user = jwt.verify(req.query.token, JWT_SECRET);
    } catch {
      return res.status(401).json({ error: 'Invalid token' });
    }
  } else {
    return res.status(401).json({ error: 'Ticket required' });
  }
  const refused = sessionRefusal(user);
  if (refused) return res.status(401).json({ error: refused });

  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  if (!sseClients.has(user.id)) sseClients.set(user.id, new Set());
  sseClients.get(user.id).add(res);

  const heartbeat = setInterval(() => res.write(':heartbeat\n\n'), 30000);

  req.on('close', () => {
    clearInterval(heartbeat);
    const set = sseClients.get(user.id);
    if (set) {
      set.delete(res);
      if (set.size === 0) sseClients.delete(user.id);
    }
  });
});

// API Routes

// users.onboarding (first-run setup, docs/onboarding.md): the stored object, or null for NULL and
// for anything that does not parse to one.
function parseOnboarding(raw) {
  if (raw == null || raw === '') return null;
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch (_) { return null; }
}
const ONBOARDING_BUYIN_RANGES = new Set(['0-500', '500-1500', '1500-5000', '5000-10000', '10000+']);
// Setup's five filter keys, each checked for its type; anything else is dropped. Null for a body
// that is not a filters object.
function sanitizeOnboardingFilters(f) {
  if (f == null) return {};
  if (typeof f !== 'object' || Array.isArray(f)) return null;
  const out = {};
  if (Array.isArray(f.selectedGames)) {
    out.selectedGames = f.selectedGames.filter(g => typeof g === 'string' && g.length > 0 && g.length <= 40).slice(0, 30);
  } else if (f.selectedGames !== undefined) return null;
  for (const k of ['mixedOnly', 'showOnline', 'onlyAvailableOnline']) {
    if (typeof f[k] === 'boolean') out[k] = f[k];
    else if (f[k] !== undefined) return null;
  }
  if (Array.isArray(f.buyinRanges)) {
    out.buyinRanges = [...new Set(f.buyinRanges.filter(r => ONBOARDING_BUYIN_RANGES.has(r)))];
  } else if (f.buyinRanges !== undefined) return null;
  return out;
}

// User registration
app.post('/api/register', registerLimit, async (req, res) => {
  // A sign-up refused for its input created nothing, so it does not spend the address's attempts (App
  // improvements 405: ten typos locked the next person on that Wi-Fi out for 15 minutes).
  res.on('finish', () => { if (res.statusCode === 400 && req.authLimit) req.authLimit.refund(); });
  try {
    const { password, realName } = req.body;
    // An address is matched in any case (sign-in, reset), so it is kept in lower case.
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';

    // Validate real name
    if (!realName || realName.trim().length < 1 || realName.trim().length > 40) {
      return res.status(400).json({ error: 'Full name is required (max 40 characters)' });
    }

    // Sign-up asks for a name, an email and a password (owner, 2026-11-10): with no username given,
    // one is made from the name ("Pat Player" -> pat.player, pat.player2 when taken). Settings can
    // change it; sign-in is by email.
    const username = req.body.username ? String(req.body.username) : deriveUsername(realName);

    // Validate username
    if (!username || username.length < 2 || username.length > 20) {
      return res.status(400).json({ error: 'Username must be 2–20 characters' });
    }
    if (/@/.test(username)) {
      return res.status(400).json({ error: 'Username cannot be an email address' });
    }
    if (!/^[a-zA-Z0-9_.-]+$/.test(username)) {
      return res.status(400).json({ error: 'Username can only contain letters, numbers, underscores, hyphens, and dots' });
    }
    // Admin names are authorisation, not just names (APP_ADMIN_USERNAMES and EVENT_EDITOR_USERNAMES;
    // see RESERVED_USERNAMES), so they must never be claimable by sign-up, not even after the
    // account deletes itself through DELETE /api/account. Same answer as a taken name.
    const lowerName = String(username).toLowerCase();
    if (RESERVED_USERNAMES.has(lowerName) || APP_ADMIN_USERNAMES.has(lowerName)) {
      return res.status(409).json({ error: 'Username or email already taken' });
    }

    // Validate email
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Valid email address required' });
    }

    // Validate password
    if (!password || password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }

    // An optional registration code; one we do not know is refused, never dropped (lib/registration-codes.js).
    const reg = registrationCodes.checkCode(req.body.code);
    if (reg.error) return res.status(400).json({ error: reg.error });

    // Reject case-insensitive duplicate username/email. The UNIQUE index is
    // BINARY-collated, so without this a look-alike account (e.g. 'HAM' vs 'ham')
    // could be registered — which is exactly what would defeat username-based
    // owner/admin checks elsewhere. Case-fold the namespace here.
    const dup = db.prepare('SELECT 1 FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)');
    dup.bind([username, email]);
    let exists = false;
    if (dup.step()) exists = true;
    dup.free();
    if (exists) return res.status(409).json({ error: 'Username or email already taken' });

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Insert user
    db.run(
      'INSERT INTO users (username, email, password, real_name, registration_code) VALUES (?, ?, ?, ?, ?)',
      [username, email, hashedPassword, realName.trim(), reg.code]
    );
    const idRow = db.exec('SELECT id FROM users WHERE username = ?', [username]);
    const userId = idRow.length && idRow[0].values.length ? idRow[0].values[0][0] : null;
    // An invite link (Features 37): the new account is connected to the inviter, as the card above the
    // form said it would be. The sign-up's source records it.
    let inviterId = null;
    if (userId != null && req.body.invite) {
      try { inviterId = features.invites.acceptAtSignup(db, userId, req.body.invite); } catch (e) { console.error('[invite] connect:', e.message); }
    }
    // Where the sign-up came from (the browser's first touch and "How did you hear about us?").
    if (userId != null) {
      const source = inviterId ? { ...(req.body.source || {}), src: 'invite', inviter: inviterId } : req.body.source;
      try { growth.recordSignup(db, userId, source); } catch (e) { console.error('[growth] signup:', e.message); }
    }

    await saveDatabase();

    // Notify admin of new registration
    sendPushToAdmin('New User', `${username} (${realName.trim()}) just registered`).catch(() => {});

    // Create Account signs you in: the same session /api/login issues (an older client reads only
    // the 201 and its message, and asks the user to sign in as before). onboarding is null: a new
    // account has not been through first-run setup.
    if (userId == null) return res.status(201).json({ message: 'User created successfully' });
    const token = issueSession({ id: userId, username }, req);
    setSessionCookie(res, token);
    res.status(201).json({
      message: 'User created successfully',
      token, username, userId, avatar: null, realName: realName.trim(), handReplayerAccess: false, onboarding: null,
      invitedBy: inviterId || null, cardBacks: registrationCodes.cardBacksFor(reg.code),
    });
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE')) {
      return res.status(409).json({ error: 'Username or email already taken' });
    }
    console.error('Register error:', error);
    res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

// User login
app.post('/api/login', loginLimit, async (req, res) => {
  try {
    const { email, password } = req.body;

    // The address in any case (owner, 2026-11-10: "an email signs in whatever its case").
    const stmt = db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?) ORDER BY id');
    stmt.bind([typeof email === 'string' ? email.trim() : '']);
    const candidates = [];
    while (stmt.step()) candidates.push(stmt.getAsObject());
    stmt.free();

    let user = null;
    for (const c of candidates) {
      if (typeof password === 'string' && await bcrypt.compare(password, c.password)) { user = c; break; }
    }
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // A correct password: this attempt does not count, and the account's
    // earlier failures are forgiven. The IP's earlier failures stand.
    if (req.authLimit) {
      req.authLimit.refund();
      req.authLimit.clear(`login:${accountKey(email)}`);
    }

    const token = issueSession(user, req);

    // Also drop the JWT as an httpOnly session cookie so a same-origin navigation
    // to /console carries it (shared login with the console). Header-based
    // Bearer auth for the main app is unchanged.
    setSessionCookie(res, token);

    res.json({ token, username: user.username, userId: user.id, avatar: user.avatar || null, realName: user.real_name || null, handReplayerAccess: !!user.hand_replayer_access, onboarding: parseOnboarding(user.onboarding),
      cardBacks: registrationCodes.cardBacksFor(user.registration_code) });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

// Guest login — browse-only access, no account required
app.post('/api/guest-login', (req, res) => {
  const token = jwt.sign({ id: 0, username: 'Guest', isGuest: true }, JWT_SECRET, {
    expiresIn: '4h'
  });
  res.json({ token, username: 'Guest', userId: 0, avatar: null, isGuest: true });
});

// Sign out: the device forgets its token, and this drops the httpOnly session cookie that /console
// trusts, which the app cannot reach from JavaScript.
app.post('/api/logout', async (req, res) => {
  // The device's session row is ended too (Features 42), so Settings stops listing it.
  try {
    const h = req.headers['authorization'];
    const t = h && h.split(' ')[1];
    const p = t ? jwt.verify(t, JWT_SECRET) : null;
    if (p && p.sid && !p.isGuest) { features.accountSecurity.revoke(db, p.id, p.sid); await saveDatabase(); }
  } catch (_) { /* an expired or foreign token: nothing to end */ }
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
});

// Update user profile (real name)
app.put('/api/profile', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { realName } = req.body;
    if (!realName || realName.trim().length < 1 || realName.trim().length > 40) {
      return res.status(400).json({ error: 'Full name is required (max 40 characters)' });
    }
    db.run('UPDATE users SET real_name = ? WHERE id = ?', [realName.trim(), req.user.id]);
    await saveDatabase();
    res.json({ realName: realName.trim() });
  } catch (error) {
    console.error('Profile update error:', error);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

// ── Account deletion (App Store Guideline 5.1.1(v)) ──
// Removes every row the user owns, then the users row, in one transaction.
// Ownership by table:
//   - deleted outright: user_schedules, schedule_conditions, tracking_entries,
//     live_updates, saved_hands, replayer_games, trainer_hands, shared_hands
//     (uploaded_by), share_tokens, password_resets, push_subscriptions,
//     apns_tokens, subscriptions, staking_sell_params, staking_markup_settings,
//     share_requests and schedule_permissions (both directions), swap_suggestions
//     (both directions), group_messages and group_invites they wrote/received,
//     their group memberships, and their Personal events (tournaments with
//     venue 'Personal' they created, plus anything pointing at them).
//   - staking tree: their staking_series and backers, every backer_agreements
//     row under either, and the agreements' backer_event_overrides,
//     backer_event_status and backer_tokens; backer_settlements by series or backer.
//   - groups they own are deleted with all their members, messages and invites
//     (no transfer: an ownerless group has no one who can manage it).
//   - OTHER users' rows that merely point at this user are kept and unlinked:
//     backer_agreements.swap_user_id / crossbook_user_id, backers.app_user_id
//     and tournaments.uploaded_by (shared events stay; only the pointer goes).
//   - money merge: their standing_agreements (with the stakes and exclusions under them, leaves
//     first), session_extras, money_locations, money_settings and money_import_runs.
// Not touched: backer_public / backer_events / backer_event_revisions / backer_push_subs and
// console_records are keyed by dashboard backer tokens, not app users;
// admin_overrides.updated_by is an admin audit field on shared events.
function tableExists(name) {
  const r = db.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [name]);
  return !!(r.length && r[0].values.length);
}
function columnIds(sql, args) {
  const r = db.exec(sql, args);
  return r.length ? r[0].values.map(v => Number(v[0])) : [];
}
function deleteUserAccount(userId) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) throw new Error('invalid user id');
  const has = {};
  const need = (t) => (has[t] === undefined ? (has[t] = tableExists(t)) : has[t]);
  const counts = {};
  const run = (table, sql, args) => {
    if (!need(table)) return;
    db.run(sql, args);
    counts[table] = (counts[table] || 0) + db.getRowsModified();
  };
  const inList = (ids) => ids.length ? ids.join(',') : 'NULL'; // ids are Number()-coerced integers

  // Collect the id sets first; deletes below would otherwise erase the evidence.
  const ownedGroups = need('groups') ? columnIds(
    `SELECT id FROM groups WHERE created_by = ?
     UNION SELECT group_id FROM group_members WHERE user_id = ? AND role = 'owner'`, [uid, uid]) : [];
  const memberGroups = need('group_members')
    ? columnIds('SELECT group_id FROM group_members WHERE user_id = ?', [uid]).filter(g => !ownedGroups.includes(g))
    : [];
  const ownedGroupMembers = {};
  for (const g of ownedGroups) ownedGroupMembers[g] = getGroupMemberIds(g).filter(m => m !== uid);
  const series = need('staking_series') ? columnIds('SELECT id FROM staking_series WHERE user_id = ?', [uid]) : [];
  const backerIds = need('backers') ? columnIds('SELECT id FROM backers WHERE user_id = ?', [uid]) : [];
  const agreements = need('backer_agreements') ? columnIds(
    `SELECT id FROM backer_agreements WHERE series_id IN (${inList(series)}) OR backer_id IN (${inList(backerIds)})`, []) : [];
  const standing = need('standing_agreements') ? columnIds(
    `SELECT id FROM standing_agreements WHERE user_id = ? OR backer_id IN (${inList(backerIds)})`, [uid]) : [];
  const personal = columnIds(
    `SELECT id FROM tournaments WHERE venue = 'Personal' AND (uploaded_by = ? OR stable_id LIKE ?)`,
    [uid, `PERSONAL-${uid}-%`]);
  /* The Features catalogue's tables keyed otherwise than by user_id (2026-11-27: test/account-delete.test.js had not
     been told of them, and these kept the account's rows): hands it shared (hand_shares, and the replies and answers on
     its own links), its staking packages and the requests buyers sent for them, the play-money tables it hosted. */
  const textIds = (sql, args) => { const r = db.exec(sql, args); return r.length ? r[0].values.map(v => String(v[0])) : []; };
  const sharedLinks = need('shared_hands') ? textIds('SELECT id FROM shared_hands WHERE uploaded_by = ?', [uid]) : [];
  const packages = need('staking_packages') ? columnIds('SELECT id FROM staking_packages WHERE user_id = ?', [uid]) : [];
  const hostedTables = need('play_tables') ? textIds('SELECT id FROM play_tables WHERE host_id = ?', [uid]) : [];
  const quoted = (list) => (list.length ? list.map(s => `'${s.replace(/'/g, "''")}'`).join(',') : 'NULL');

  db.run('BEGIN');
  try {
    // Staking, leaves first (FKs are enforced).
    const ag = inList(agreements);
    run('backer_event_overrides', `DELETE FROM backer_event_overrides WHERE agreement_id IN (${ag})`, []);
    run('backer_event_status', `DELETE FROM backer_event_status WHERE agreement_id IN (${ag})`, []);
    run('backer_tokens', `DELETE FROM backer_tokens WHERE agreement_id IN (${ag})`, []);
    run('backer_settlements', `DELETE FROM backer_settlements WHERE series_id IN (${inList(series)}) OR backer_id IN (${inList(backerIds)})`, []);
    run('backer_agreements', `DELETE FROM backer_agreements WHERE id IN (${ag})`, []);
    run('backer_agreements', 'UPDATE backer_agreements SET swap_user_id = NULL WHERE swap_user_id = ?', [uid]);
    run('backer_agreements', 'UPDATE backer_agreements SET crossbook_user_id = NULL WHERE crossbook_user_id = ?', [uid]);
    // Standing agreements reference backers (FK): exclusions and stakes, then the agreements.
    const sa = inList(standing);
    run('standing_exclusions', `DELETE FROM standing_exclusions WHERE agreement_id IN (${sa})`, []);
    run('standing_payments', `DELETE FROM standing_payments WHERE agreement_id IN (${sa})`, []);
    run('standing_stakes', `DELETE FROM standing_stakes WHERE agreement_id IN (${sa})`, []);
    run('standing_agreements', `DELETE FROM standing_agreements WHERE id IN (${sa})`, []);
    run('backers', 'UPDATE backers SET app_user_id = NULL WHERE app_user_id = ?', [uid]);
    run('backers', 'DELETE FROM backers WHERE user_id = ?', [uid]);
    run('staking_series', 'DELETE FROM staking_series WHERE user_id = ?', [uid]);
    run('staking_sell_params', 'DELETE FROM staking_sell_params WHERE user_id = ?', [uid]);
    run('staking_markup_settings', 'DELETE FROM staking_markup_settings WHERE user_id = ?', [uid]);
    run('swap_suggestions', 'DELETE FROM swap_suggestions WHERE from_user_id = ? OR to_user_id = ?', [uid, uid]);

    // Groups: owned ones go entirely; elsewhere only the user's own traces.
    const og = inList(ownedGroups);
    run('group_invites', `DELETE FROM group_invites WHERE group_id IN (${og}) OR invited_by = ? OR invited_user_id = ?`, [uid, uid]);
    run('group_messages', `DELETE FROM group_messages WHERE group_id IN (${og}) OR user_id = ?`, [uid]);
    run('group_members', `DELETE FROM group_members WHERE group_id IN (${og}) OR user_id = ?`, [uid]);
    run('groups', `DELETE FROM groups WHERE id IN (${og})`, []);

    // Buddies and sharing.
    run('share_requests', 'DELETE FROM share_requests WHERE from_user_id = ? OR to_user_id = ?', [uid, uid]);
    run('schedule_permissions', 'DELETE FROM schedule_permissions WHERE owner_id = ? OR viewer_id = ?', [uid, uid]);
    run('share_tokens', 'DELETE FROM share_tokens WHERE user_id = ?', [uid]);

    // Personal events are tournaments rows only this user can see: clear anything
    // that references them (whoever's it is), then the rows themselves.
    if (personal.length) {
      const pe = inList(personal);
      // FEED_REF_TABLES is the canonical list of tables that reference tournaments.
      for (const t of FEED_REF_TABLES) run(t, `DELETE FROM ${t} WHERE tournament_id IN (${pe})`, []);
      run('schedule_conditions', `DELETE FROM schedule_conditions WHERE depends_on_tournament_id IN (${pe})`, []);
      run('tournaments', `DELETE FROM tournaments WHERE id IN (${pe}) AND venue = 'Personal'`, []);
    }

    // Schedules, results, hands, devices, billing.
    for (const t of ['user_schedules', 'schedule_conditions', 'tracking_entries', 'live_updates',
                     'saved_hands', 'replayer_games', 'trainer_hands', 'password_resets',
                     'push_subscriptions', 'apns_tokens', 'subscriptions',
                     'cash_session_stacks', 'cash_sessions', 'bankroll_transactions', 'bankroll_trips', 'bankroll_adjustments', 'bankrolls',
                     'bankroll_prefs', 'bankroll_import_keys',
                     'session_extras', 'money_locations', 'money_settings', 'money_import_runs',
                     'growth_events', 'user_days', 'apple_notifications', ...features.USER_TABLES]) {   // growth (lib/growth.js) and App Store notices go with the account
      run(t, `DELETE FROM ${t} WHERE user_id = ?`, [uid]);
    }
    // Hands shared in the app: what it sent or was sent, in the groups it owned or on links it shared; its replies
    // anywhere and its answers ('u:<id>'), and the replies and answers on its own links, which go with them.
    const links = quoted(sharedLinks);
    run('hand_shares', `DELETE FROM hand_shares WHERE from_user_id = ? OR to_user_id = ? OR group_id IN (${og}) OR link_id IN (${links})`, [uid, uid]);
    run('hand_replies', `DELETE FROM hand_replies WHERE user_id = ? OR link_id IN (${links})`, [uid]);
    run('hand_answers', `DELETE FROM hand_answers WHERE who = ? OR link_id IN (${links})`, [`u:${uid}`]);
    // Its staking packages, and the requests buyers sent for them (their names and how to reach them).
    run('package_requests', `DELETE FROM package_requests WHERE package_id IN (${inList(packages)})`, []);
    run('staking_packages', 'DELETE FROM staking_packages WHERE user_id = ?', [uid]);
    // The play-money tables it hosted and who sat at them; the route closes them in the tables service.
    run('play_table_members', `DELETE FROM play_table_members WHERE table_id IN (${quoted(hostedTables)})`, []);
    run('play_tables', 'DELETE FROM play_tables WHERE host_id = ?', [uid]);
    run('shared_hands', 'DELETE FROM shared_hands WHERE uploaded_by = ?', [uid]);
    // Blocks either way, and the reports this account filed (a report ABOUT it stays for the record).
    run('user_blocks', 'DELETE FROM user_blocks WHERE user_id = ? OR blocked_id = ?', [uid, uid]);
    run('reports', 'DELETE FROM reports WHERE reporter_id = ?', [uid]);

    // Shared events they imported stay; only the pointer to them goes.
    run('tournaments', 'UPDATE tournaments SET uploaded_by = NULL WHERE uploaded_by = ?', [uid]);

    run('users', 'DELETE FROM users WHERE id = ?', [uid]);
    db.run('COMMIT');
  } catch (err) {
    try { db.run('ROLLBACK'); } catch (_) { /* the BEGIN may not have landed */ }
    throw err;
  }
  return { counts, ownedGroups, ownedGroupMembers, memberGroups, hostedTables };
}

app.delete('/api/account', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const uid = Number(req.user && req.user.id);
    const row = db.exec('SELECT username FROM users WHERE id = ?', [uid]);
    const username = row.length && row[0].values.length ? String(row[0].values[0][0]) : null;
    if (!username) return res.status(404).json({ error: 'Account not found' });
    // Re-confirmation: the typed username must match the account's own (case-
    // insensitively, as login names are), so a stray or replayed request can't delete.
    const confirm = String((req.body && req.body.confirm) || '').trim().replace(/^@/, '');
    if (!confirm || confirm.toLowerCase() !== username.toLowerCase()) {
      return res.status(400).json({ error: 'Type your username to confirm' });
    }

    const result = deleteUserAccount(uid);
    await saveDatabase();
    if (HAM_OWNER_ID === uid) HAM_OWNER_ID = null; // the console must not trust a deleted owner's cookie
    // The tables it hosted, closed in the play-money service too (best effort; their rows are already gone).
    if (result.hostedTables.length) require('./lib/play-tables').closeTablesInService(result.hostedTables).catch(() => {});

    // Groups that went with the account: tell their remaining members (ids only).
    for (const [gid, members] of Object.entries(result.ownedGroupMembers)) {
      const msg = `event: group-deleted\ndata: ${JSON.stringify({ groupId: Number(gid) })}\n\n`;
      for (const m of members) {
        const clients = sseClients.get(m);
        if (clients) for (const c of clients) { try { c.write(msg); } catch (_) {} }
      }
    }
    for (const gid of result.memberGroups) {
      broadcastToGroup(gid, 'group-updated', { groupId: gid, action: 'member-removed', userId: uid });
    }
    // Drop the account's own live connections.
    const own = sseClients.get(uid);
    if (own) { for (const c of own) { try { c.end(); } catch (_) {} } sseClients.delete(uid); }

    res.clearCookie(SESSION_COOKIE, { path: '/' });
    const total = Object.values(result.counts).reduce((a, b) => a + b, 0);
    console.log(`[account] deleted user ${uid} (${total} rows)`);
    res.json({ deleted: true });
  } catch (error) {
    console.error('Account delete error:', error && error.message);
    res.status(500).json({ error: 'Could not delete the account. Nothing was removed.' });
  }
});

// Forgot password — request reset link
app.post('/api/forgot-password', forgotLimit, async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }

    const successMsg = { message: 'If an account with that email exists, a reset link has been sent.' };

    const stmt = db.prepare('SELECT id, email FROM users WHERE LOWER(email) = ? ORDER BY id');
    stmt.bind([String(email).trim().toLowerCase()]);
    let user = null;
    if (stmt.step()) { user = stmt.getAsObject(); }
    stmt.free();

    if (!user) {
      return res.json(successMsg);
    }

    // Invalidate any existing unused tokens for this user
    db.run('UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0', [user.id]);

    // Generate new token
    const resetToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    db.run(
      'INSERT INTO password_resets (user_id, token, expires_at) VALUES (?, ?, ?)',
      [user.id, resetToken, expiresAt]
    );
    await saveDatabase();

    sendResetEmail(user.email, resetToken).catch(err => {
      console.error('Failed to send reset email:', err);
    });

    res.json(successMsg);
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Reset password — validate token and update password
app.post('/api/reset-password', resetLimit, async (req, res) => {
  try {
    const { token, password } = req.body;

    if (!token || !password) {
      return res.status(400).json({ error: 'Token and new password are required' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }

    const stmt = db.prepare(
      'SELECT id, user_id, expires_at, used FROM password_resets WHERE token = ?'
    );
    stmt.bind([token]);
    let resetRecord = null;
    if (stmt.step()) { resetRecord = stmt.getAsObject(); }
    stmt.free();

    if (!resetRecord) {
      return res.status(400).json({ error: 'Invalid or expired reset link' });
    }
    if (resetRecord.used) {
      return res.status(400).json({ error: 'This reset link has already been used' });
    }
    if (new Date(resetRecord.expires_at) < new Date()) {
      return res.status(400).json({ error: 'This reset link has expired' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    // A new password ends every session signed with the old one (sessionRefusal).
    db.run('UPDATE users SET password = ?, token_version = COALESCE(token_version, 0) + 1 WHERE id = ?', [hashedPassword, resetRecord.user_id]);
    db.run('UPDATE password_resets SET used = 1 WHERE id = ?', [resetRecord.id]);
    await saveDatabase();

    res.json({ message: 'Password updated successfully. You can now sign in.' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Upload and parse PDF
app.post('/api/upload-schedule', authenticateToken, requireRegistered, requireEventEditor, upload.single('pdf'), async (req, res) => {
  try {
    const dataBuffer = await fs.readFile(req.file.path);
    const uint8Array = new Uint8Array(dataBuffer);
    const parser = new PDFParse(uint8Array);
    const result = await parser.getText();
    const pdfText = result.text;

    // Auto-detect format and parse with appropriate parser
    const format = detectFormat(pdfText);
    const userVenue = req.body && req.body.venue ? req.body.venue : null;
    let tournaments;

    if (format === 'wsop') {
      tournaments = parseWSOP2025Schedule(pdfText, 2026);
    } else {
      tournaments = parseGenericSchedule(pdfText, { venue: userVenue });
    }

    // Insert tournaments into database
    for (const tournament of tournaments) {
      const evName = normalizeEventName(tournament.eventName || 'Unknown Event', tournament.gameVariant);
      const evVenue = tournament.venue || 'Horseshoe / Paris Las Vegas';
      const sid = generateStableId(evVenue, tournament.eventNumber, evName, tournament.date, tournament.time, tournament.buyin);
      db.run(
        `INSERT INTO tournaments (stable_id, event_number, event_name, date, time, buyin, starting_chips, level_duration, reentry, late_reg, game_variant, venue, notes, is_satellite, target_event, is_restart, parent_event, prize_pool, house_fee, opt_add_on, rake_pct, rake_dollars, uploaded_by, source_pdf, is_deepstack)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(stable_id) DO UPDATE SET
           event_name=excluded.event_name, date=excluded.date, time=excluded.time,
           buyin=excluded.buyin, starting_chips=excluded.starting_chips, level_duration=excluded.level_duration,
           reentry=excluded.reentry, late_reg=excluded.late_reg, game_variant=excluded.game_variant,
           venue=excluded.venue, notes=excluded.notes, is_satellite=excluded.is_satellite,
           target_event=excluded.target_event, is_restart=excluded.is_restart, parent_event=excluded.parent_event`,
        [
          sid,
          tournament.eventNumber || '',
          evName,
          tournament.date,
          tournament.time || '12:00PM',
          tournament.buyin,
          tournament.startingChips || null,
          normalizeLevelDuration(tournament.levelDuration) || null,
          normalizeReentry(tournament.reentry) || null,
          tournament.lateReg || null,
          tournament.gameVariant,
          evVenue,
          tournament.notes || null,
          tournament.isSatellite ? 1 : 0,
          tournament.targetEvent || null,
          tournament.isRestart ? 1 : 0,
          tournament.parentEvent || null,
          null,  // prize_pool is the guarantee; a structure sheet carries the per-entry split, not one
          tournament.houseFee || null,
          tournament.optAddOn || null,
          tournament.rakePct || null,
          tournament.rakeDollars || null,
          req.user.id,
          req.file.originalname,
          (!tournament.eventNumber && !tournament.isSatellite && !tournament.isRestart) ? 1 : 0
        ]
      );
    }

    await saveDatabase();

    if (tournaments.length > 0) {
      broadcastToAll('schedule-refetch', { source: 'upload-schedule', count: tournaments.length });
    }

    // Archive the uploaded file instead of deleting
    const detectedVenue = tournaments.length > 0 ? (tournaments[0].venue || 'unknown') : 'unknown';
    await archiveScheduleDoc(detectedVenue, req.file.originalname, dataBuffer);
    await fs.unlink(req.file.path);

    res.json({
      message: 'Schedule uploaded successfully',
      format: format,
      tournamentsCount: tournaments.length,
      tournaments: tournaments.slice(0, 5) // Return first 5 as preview
    });
  } catch (error) {
    console.error('Upload error:', error);
    if (req.file?.path) {
      try { await fs.unlink(req.file.path); } catch (_) {}
    }
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Live tournament clocks for the dashboard (lib/live-clocks.js): the real level, blinds, time left
// and registration close, in place of estimateBlindLevel(). The client names the started events on
// its dashboard and the venue coordinates it already knows (getVenueCoords), which is how a Bravo
// room is found; a PokerAtlas event carries its own clock_ref from the feed; a WSOP-run series is
// found on WSOP+ by the room's name and the event by its number (lib/wsop-live-clocks.js). Capped at
// 40 events a call, and upstream answers are cached per clock, so polling is cheap however many are
// open.
//
// Completion: Bravo drops a tournament's clock when it finishes, so a clock seen running and then
// ABSENT from an answering provider for 5 minutes marks the event completed (clock_ended_at). A
// failed request never counts, and a sighting older than 12 h is too stale to conclude from.
const clockSeen = new Map(); // tournament id -> ms last seen running/paused
const CLOCK_ENDED_AFTER_MS = 5 * 60 * 1000;
const CLOCK_SEEN_MAX_MS = 12 * 60 * 60 * 1000;
let clockEndSaveTimer = null;
function saveClockStateSoon() {
  clearTimeout(clockEndSaveTimer);
  clockEndSaveTimer = setTimeout(() => saveDatabase().catch(() => {}), 2000);
}
function markClockSeen(id, atMs, alreadyStored) {
  clockSeen.set(id, atMs);
  if (alreadyStored) return;
  db.run('UPDATE tournaments SET clock_seen_at = ? WHERE id = ? AND clock_seen_at IS NULL', [new Date(atMs).toISOString(), id]);
  if (db.getRowsModified() > 0) saveClockStateSoon();
}
function markClockEnded(id, atMs) {
  const iso = new Date(atMs).toISOString();
  db.run('UPDATE tournaments SET clock_ended_at = ? WHERE id = ? AND clock_ended_at IS NULL', [iso, id]);
  clockSeen.delete(id);
  if (db.getRowsModified() > 0) {
    console.log(`[LiveClocks] tournament ${id} completed (clock gone since ${iso})`);
    saveClockStateSoon();
  }
  return iso;
}
app.post('/api/live-clocks', authenticateToken, async (req, res) => {
  const list = Array.isArray(req.body && req.body.events) ? req.body.events.slice(0, 40) : [];
  const clocks = {};
  await Promise.all(list.map(async (e) => {
    const id = Number(e && e.id);
    if (!Number.isInteger(id)) return;
    let row = null;
    const sel = db.prepare('SELECT id, event_number, event_name, venue, property, buyin, clock_ref, clock_ended_at, clock_seen_at FROM tournaments WHERE id = ?');
    sel.bind([id]);
    if (sel.step()) row = sel.getAsObject();
    sel.free();
    if (!row) return;
    if (row.clock_ended_at) { clocks[id] = { state: 'ended', endedAt: row.clock_ended_at }; return; }
    const lat = Number(e.lat), lng = Number(e.lng);
    const coords = Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
    try {
      // The event's start (the client's own parse of date + time in the room's zone) tells flights of
      // one event apart on Bravo, which numbers them alike (lib/live-clocks.js matchBravoClock).
      const { clock, answered } = await clockForEvent(row, coords, Number(e.startMs));
      const now = Date.now();
      if (clock && clock.state === 'ended') {
        clocks[id] = { state: 'ended', endedAt: markClockEnded(id, now) };
      } else if (clock) {
        if (clock.state === 'running' || clock.state === 'paused') markClockSeen(id, now, !!row.clock_seen_at);
        clocks[id] = clock;
      } else if (answered) {
        const seen = clockSeen.get(id) ?? (row.clock_seen_at ? Date.parse(row.clock_seen_at) : undefined);
        if (seen && now - seen >= CLOCK_ENDED_AFTER_MS && now - seen <= CLOCK_SEEN_MAX_MS) {
          clocks[id] = { state: 'ended', endedAt: markClockEnded(id, seen) };
        }
      }
    } catch (err) {
      console.error('[LiveClocks]', id, err.message);
    }
  }));
  res.json({ clocks, serverNow: Date.now() });
});

// Reachability probe for the three clock providers, FROM WHEREVER THIS RUNS. Bravo sits behind
// Cloudflare, which answered the Windows box but may treat Render's datacentre addresses
// differently, and nothing else would say so: a blocked provider just reads as "no clock". Gated
// like the feed seam (x-sync-token), and it returns only counts and states, never payloads.
app.get('/api/admin/live-clocks/probe', async (req, res) => {
  const expected = process.env.SYNC_TOKEN;
  if (!expected || req.get('x-sync-token') !== expected) return res.status(403).json({ error: 'Forbidden' });
  const casino = String(req.query.casino || 'JCIN').slice(0, 12);
  const tc = String(req.query.tc || '').slice(0, 64);
  const series = /^\d{1,6}$/.test(String(req.query.series || '')) ? Number(req.query.series) : null;
  res.json(await probeProviders(casino, tc || null, series));
});

// Get all tournaments with filters
app.get('/api/tournaments', authenticateToken, (req, res) => {
  try {
    const { minBuyin, maxBuyin, gameVariant, venue, startDate, endDate } = req.query;
    
    let query = "SELECT * FROM tournaments WHERE venue != 'Personal'";
    const params = [];
    
    if (minBuyin) {
      query += ' AND buyin >= ?';
      params.push(parseInt(minBuyin));
    }
    
    if (maxBuyin) {
      query += ' AND buyin <= ?';
      params.push(parseInt(maxBuyin));
    }
    
    if (gameVariant && gameVariant !== 'all') {
      query += ' AND game_variant = ?';
      params.push(gameVariant);
    }
    
    if (venue && venue !== 'all') {
      query += ' AND venue = ?';
      params.push(venue);
    }
    
    query += ' ORDER BY date, time';
    
    // Default to UPCOMING events when the caller gives no explicit window.
    // This endpoint had been returning the whole table — 6,530 rows, more than
    // HALF of them already in the past — ~5.6MB shipped to every client at boot,
    // enough to run an iOS webview out of memory and crash the app on open. A
    // browse/schedule endpoint should return the schedule AHEAD, not months of
    // finished events. Nothing on screen depends on stale rows being here: a
    // user's scheduled or tracked past events carry their own full tournament
    // rows from /my-schedule and /tracking. Unparseable dates are kept rather
    // than dropped; a 3-day grace keeps just-finished events for late results.
    // A startDate or endDate turns the window off; neither is applied as a filter.
    const windowed = !startDate && !endDate;
    const cutoff = Date.now() - 3 * 86400000;

    // Every client asks for this list at once after each hourly feed sync, so the loop is kept cheap:
    // the column names are read once (getAsObject() re-reads all of them for every row), and a row
    // is skipped before its object is built (more than half the table is past events).
    const stmt = db.prepare(query);
    stmt.bind(params);
    const names = stmt.getColumnNames();
    const idCol = names.indexOf('id');
    const dateCol = names.indexOf('date');
    const out = [];
    while (stmt.step()) {
      const v = stmt.get();
      // A feed row that duplicates a hand-imported event (refreshHandImportTwins) is not listed.
      if (hiddenFeedIds.has(v[idCol])) continue;
      if (windowed) {
        const ms = Date.parse(v[dateCol]);
        if (!Number.isNaN(ms) && ms < cutoff) continue;
      }
      const row = {};
      for (let i = 0; i < names.length; i++) row[names[i]] = v[i];
      out.push(row);
    }
    stmt.free();
    attachOverrideFields(out);
    res.json(out);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Add tournament to user's schedule
app.post('/api/schedule', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { tournamentId } = req.body;
    
    db.run(
      'INSERT OR IGNORE INTO user_schedules (user_id, tournament_id) VALUES (?, ?)',
      [req.user.id, tournamentId]
    );
    // Activation: the account's first saved event, once, so a later delete cannot erase it.
    if (!req.user.isGuest) { try { growth.recordOnce(db, req.user.id, 'activated', { tournamentId: Number(tournamentId) || null }); } catch (e) { console.error('[growth] activated:', e.message); } }

    await saveDatabase();
    broadcastToBuddies(req.user.id, 'buddy-schedule-change', {
      buddyId: req.user.id, username: req.user.username, action: 'added', tournamentId
    });

    res.json({ message: 'Tournament added to schedule' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Remove tournament from user's schedule
app.delete('/api/schedule/:tournamentId', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { tournamentId } = req.params;

    db.run(
      'DELETE FROM schedule_conditions WHERE user_id = ? AND tournament_id = ?',
      [req.user.id, tournamentId]
    );
    db.run(
      'DELETE FROM user_schedules WHERE user_id = ? AND tournament_id = ?',
      [req.user.id, tournamentId]
    );

    await saveDatabase();
    broadcastToBuddies(req.user.id, 'buddy-schedule-change', {
      buddyId: req.user.id, username: req.user.username, action: 'removed', tournamentId: Number(tournamentId)
    });

    res.json({ message: 'Tournament removed from schedule' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Set or update a condition on a scheduled event
app.put('/api/schedule/:tournamentId/condition', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { tournamentId } = req.params;
    const { conditions, isPublic, dependsOnTournamentId, conditionType, profitThreshold } = req.body;
    const publicFlag = isPublic === undefined ? 1 : (isPublic ? 1 : 0);

    // Verify event is on user's schedule
    const checkStmt = db.prepare('SELECT 1 FROM user_schedules WHERE user_id = ? AND tournament_id = ?');
    checkStmt.bind([req.user.id, tournamentId]);
    const onSchedule = checkStmt.step();
    checkStmt.free();
    if (!onSchedule) {
      return res.status(400).json({ error: 'Event not on your schedule' });
    }

    // Build conditions JSON — support new array format or legacy single-condition format
    let conditionsJson;
    if (Array.isArray(conditions)) {
      conditionsJson = JSON.stringify(conditions);
    } else if (conditionType) {
      // Backward compat: construct array from legacy fields
      const cond = { type: conditionType };
      if (dependsOnTournamentId) cond.dependsOnId = dependsOnTournamentId;
      if (profitThreshold) cond.profitThreshold = profitThreshold;
      conditionsJson = JSON.stringify([cond]);
    } else {
      return res.status(400).json({ error: 'No conditions provided' });
    }

    // Upsert: delete existing then insert
    db.run('DELETE FROM schedule_conditions WHERE user_id = ? AND tournament_id = ?', [req.user.id, tournamentId]);
    db.run(
      'INSERT INTO schedule_conditions (user_id, tournament_id, condition_type, is_public, conditions) VALUES (?, ?, ?, ?, ?)',
      [req.user.id, tournamentId, 'MULTI', publicFlag, conditionsJson]
    );

    await saveDatabase();
    res.json({ message: 'Condition set' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Toggle anchor/must-play status on a scheduled event
app.put('/api/schedule/:tournamentId/anchor', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { tournamentId } = req.params;
    const { isAnchor } = req.body;
    db.run(
      'UPDATE user_schedules SET is_anchor = ? WHERE user_id = ? AND tournament_id = ?',
      [isAnchor ? 1 : 0, req.user.id, tournamentId]
    );
    await saveDatabase();
    res.json({ message: isAnchor ? 'Event locked in' : 'Event unlocked' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Update planned entries for a scheduled event
app.put('/api/schedule/:tournamentId/entries', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { tournamentId } = req.params;
    const { plannedEntries } = req.body;
    const entries = Math.max(1, Math.min(99, parseInt(plannedEntries) || 1));
    db.run(
      'UPDATE user_schedules SET planned_entries = ? WHERE user_id = ? AND tournament_id = ?',
      [entries, req.user.id, tournamentId]
    );
    await saveDatabase();
    res.json({ message: 'Planned entries updated', plannedEntries: entries });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// The home's To log "Didn't play", and its Undo: { notPlayed: true | false, note? }. The event stays
// on the schedule (user_schedules.not_played); the home and Results stop asking for its result.
// note (Results' Didn't play card, 2026-10-16): stored with it, up to 1,000 characters, '' clears it;
// left out, the note stands. Marking it played again clears the note. 404 when the event is not on
// the caller's schedule.
app.put('/api/schedule/:tournamentId/played', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const tid = Number(req.params.tournamentId);
    if (!Number.isInteger(tid) || tid <= 0) return res.status(400).json({ error: 'Unknown event' });
    const flag = req.body && req.body.notPlayed ? 1 : 0;
    const hasNote = req.body && typeof req.body.note === 'string';
    const note = hasNote ? (req.body.note.trim().slice(0, 1000) || null) : null;
    if (!flag) {
      db.run('UPDATE user_schedules SET not_played = 0, not_played_note = NULL WHERE user_id = ? AND tournament_id = ?', [req.user.id, tid]);
    } else if (hasNote) {
      db.run('UPDATE user_schedules SET not_played = 1, not_played_note = ? WHERE user_id = ? AND tournament_id = ?', [note, req.user.id, tid]);
    } else {
      db.run('UPDATE user_schedules SET not_played = 1 WHERE user_id = ? AND tournament_id = ?', [req.user.id, tid]);
    }
    if (!db.getRowsModified()) return res.status(404).json({ error: 'Event not on your schedule' });
    await saveDatabase();
    res.json({ tournamentId: tid, notPlayed: !!flag, ...(flag && hasNote ? { note } : {}) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Remove condition from a scheduled event (make it firm)
app.delete('/api/schedule/:tournamentId/condition', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { tournamentId } = req.params;
    db.run('DELETE FROM schedule_conditions WHERE user_id = ? AND tournament_id = ?', [req.user.id, tournamentId]);
    await saveDatabase();
    res.json({ message: 'Condition removed' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Create a personal event (Travel Day / Day Off)
app.post('/api/personal-event', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { date, type, notes } = req.body;
    // "Didn't play" (owner, 2026-11-01): a no-venue Didn't play card for the Results list, kept as a
    // Personal event already marked not played, its note in not_played_note (the card's Edit path,
    // PUT /api/schedule/:id/played). vite-app/src/utils/didnt-play.js keeps it off every other screen.
    const isDnp = type === "Didn't play";
    if (!['Travel Day', 'Day Off'].includes(type) && !isDnp) {
      return res.status(400).json({ error: 'Invalid event type' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: 'Invalid date format' });
    }

    // Convert ISO to human-readable format
    const dateObj = new Date(date + 'T12:00:00');
    const months = ['January','February','March','April','May','June',
                    'July','August','September','October','November','December'];
    const humanDate = `${months[dateObj.getMonth()]} ${dateObj.getDate()}, ${dateObj.getFullYear()}`;

    // Check for duplicate
    const dupStmt = db.prepare(
      `SELECT t.id FROM tournaments t
       JOIN user_schedules us ON t.id = us.tournament_id
       WHERE us.user_id = ? AND t.event_name = ? AND t.date = ? AND t.venue = 'Personal'`
    );
    dupStmt.bind([req.user.id, type, humanDate]);
    const isDup = dupStmt.step();
    dupStmt.free();
    if (isDup) {
      return res.status(409).json({ error: `${type} already exists on this date` });
    }

    // Insert synthetic tournament
    const personalSid = `PERSONAL-${req.user.id}-${Date.now()}`;
    db.run(
      `INSERT INTO tournaments (stable_id, event_number, event_name, date, time, buyin, game_variant, venue, notes, uploaded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [personalSid, '', type, humanDate, '12:00 AM', 0, 'Personal', 'Personal', isDnp ? '' : (notes || ''), req.user.id]
    );

    const idStmt = db.prepare('SELECT last_insert_rowid() as id');
    idStmt.step();
    const { id: tournamentId } = idStmt.getAsObject();
    idStmt.free();

    // Add to user's schedule (a Didn't play marker is born not played, with its note).
    if (isDnp) {
      const note = typeof notes === 'string' ? (notes.trim().slice(0, 1000) || null) : null;
      db.run('INSERT INTO user_schedules (user_id, tournament_id, not_played, not_played_note) VALUES (?, ?, 1, ?)',
        [req.user.id, tournamentId, note]);
    } else {
      db.run('INSERT INTO user_schedules (user_id, tournament_id) VALUES (?, ?)',
        [req.user.id, tournamentId]);
    }

    await saveDatabase();
    res.status(201).json({ message: `${type} created`, tournamentId });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Update a personal event (e.g. travel time notes)
app.put('/api/personal-event/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;
    const { notes } = req.body;

    // Verify this is a personal event owned by this user
    const checkStmt = db.prepare(
      `SELECT t.id FROM tournaments t
       JOIN user_schedules us ON t.id = us.tournament_id
       WHERE t.id = ? AND us.user_id = ? AND t.venue = 'Personal'`
    );
    checkStmt.bind([id, req.user.id]);
    const isOwned = checkStmt.step();
    checkStmt.free();

    if (!isOwned) {
      return res.status(404).json({ error: 'Personal event not found' });
    }

    db.run('UPDATE tournaments SET notes = ? WHERE id = ?', [notes || '', id]);
    await saveDatabase();
    res.json({ message: 'Personal event updated' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Delete a personal event (removes tournament row + schedule link)
app.delete('/api/personal-event/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;

    // Verify this is a personal event owned by this user
    const checkStmt = db.prepare(
      `SELECT t.id FROM tournaments t
       JOIN user_schedules us ON t.id = us.tournament_id
       WHERE t.id = ? AND us.user_id = ? AND t.venue = 'Personal'`
    );
    checkStmt.bind([id, req.user.id]);
    const isOwned = checkStmt.step();
    checkStmt.free();

    if (!isOwned) {
      return res.status(404).json({ error: 'Personal event not found' });
    }

    // Its results stay behind with no event row, so they leave every list and the ledger: any of
    // them some backer was notified of voids its shares (silently), as a deleted result does.
    const orphanStmt = db.prepare('SELECT id FROM tracking_entries WHERE tournament_id = ?');
    const orphans = [];
    orphanStmt.bind([id]);
    while (orphanStmt.step()) orphans.push(orphanStmt.getAsObject().id);
    orphanStmt.free();
    db.run('DELETE FROM schedule_conditions WHERE tournament_id = ? AND user_id = ?', [id, req.user.id]);
    db.run('DELETE FROM user_schedules WHERE tournament_id = ? AND user_id = ?', [id, req.user.id]);
    db.run("DELETE FROM tournaments WHERE id = ? AND venue = 'Personal'", [id]);
    require('./lib/travel-details').remove(db, id); // a Travel Day's flights, stays and cars go with it
    followShares('tracking_entries', orphans);

    await saveDatabase();
    res.json({ message: 'Personal event deleted' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Get user's schedule
app.get('/api/my-schedule', authenticateToken, (req, res) => {
  // Every guest token is id 0, so the server holds no schedule of a guest's own: a guest's picks
  // stay on their device (App.jsx guestPicks), and the rows older builds wrote under id 0, one
  // list for every guest, are never served.
  if (req.user.isGuest) return res.json([]);
  try {
    const query = `
      SELECT t.*, us.added_at, us.is_anchor, us.planned_entries, us.not_played, us.not_played_note,
             sc.conditions AS conditions_json,
             sc.is_public AS condition_is_public
      FROM tournaments t
      JOIN user_schedules us ON t.id = us.tournament_id
      LEFT JOIN schedule_conditions sc ON sc.tournament_id = t.id AND sc.user_id = us.user_id
      WHERE us.user_id = ?
      ORDER BY t.date, t.time
    `;

    const stmt = db.prepare(query);
    stmt.bind([req.user.id]);

    const tournaments = [];
    while (stmt.step()) {
      tournaments.push(stmt.getAsObject());
    }
    stmt.free();
    
    attachOverrideFields(tournaments);
    res.json(tournaments);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Avatar Endpoints ─────────────────────────────────────────

const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 200 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp)$/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Only JPEG, PNG, and WebP images are allowed'));
  }
});

// multer's refusals as JSON a player can read (App improvements 422), not an HTML error page.
const avatarSingle = (req, res, next) => avatarUpload.single('avatar')(req, res, (err) => {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'That photo is too large' });
  return res.status(415).json({ error: 'Use a JPEG, PNG or WebP photo' });
});
app.put('/api/avatar', authenticateToken, requireRegistered, avatarSingle, async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No image provided' });
    const dataUri = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
    db.run('UPDATE users SET avatar = ? WHERE id = ?', [dataUri, req.user.id]);
    await saveDatabase();
    res.json({ avatar: dataUri });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.delete('/api/avatar', authenticateToken, requireRegistered, async (req, res) => {
  try {
    db.run('UPDATE users SET avatar = NULL WHERE id = ?', [req.user.id]);
    await saveDatabase();
    res.json({ message: 'Avatar removed' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Share Request Endpoints ───────────────────────────────────

/* The user's chosen location, so it follows them between devices. localStorage
   remains the immediate source on load — it paints without a round trip and is
   the only store a guest has — and this is the copy that survives a new
   browser. Last write wins; the client pushes on change. */
app.get('/api/user/location', authenticateToken, (req, res) => {
  try {
    if (!req.user || !req.user.id) return res.json({ location: null });
    const r = db.exec('SELECT saved_location FROM users WHERE id = ?', [req.user.id]);
    const raw = r && r[0] && r[0].values[0] && r[0].values[0][0];
    if (!raw) return res.json({ location: null });
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
    res.json({ location: parsed });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

app.put('/api/user/location', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { location } = req.body;
    // null clears it, which is what choosing "All Locations" means.
    const blob = location ? JSON.stringify(location) : null;
    db.run('UPDATE users SET saved_location = ? WHERE id = ?', [blob, req.user.id]);
    await saveDatabase();
    res.json({ message: 'Location saved' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/* Edit home (the Dashboard's sections, which show and in what order), so a layout follows the
   user between devices. The client keeps a localStorage copy that paints first and is pushed when
   it changed offline; this is the copy every device converges on. Last write wins, as location.
   The document is the client's (vite-app/src/utils/home-layout.js); only its shape is checked
   here (lib/home-layout.js), so an id this server does not know is stored as sent. A guest has
   no row: GET answers null, PUT is refused by requireRegistered. */
app.get('/api/user/home-layout', authenticateToken, (req, res) => {
  try {
    if (!req.user || !req.user.id || req.user.isGuest) return res.json({ layout: null });
    const r = db.exec('SELECT home_layout FROM users WHERE id = ?', [req.user.id]);
    const raw = r && r[0] && r[0].values[0] && r[0].values[0][0];
    res.json({ layout: parseStoredHomeLayout(raw) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/* First-run setup, per account (docs/onboarding.md). GET answers whether this account has finished
   or skipped it — null means never — and what it answered; a guest has no account, so null. PUT
   records a finish or a skip with setup's five filter keys (location is not duplicated here:
   saved_location already follows the account). */
app.get('/api/user/onboarding', authenticateToken, (req, res) => {
  try {
    if (!req.user || !req.user.id) return res.json({ onboarding: null });
    const r = db.exec('SELECT onboarding FROM users WHERE id = ?', [req.user.id]);
    const raw = r && r[0] && r[0].values[0] ? r[0].values[0][0] : null;
    res.json({ onboarding: parseOnboarding(raw) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

app.put('/api/user/home-layout', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const body = req.body;
    if (!body || typeof body !== 'object' || !('layout' in body)) return res.status(400).json({ error: 'Invalid home layout' });
    const v = validateHomeLayout(body.layout);
    if (!v.ok) return res.status(400).json({ error: 'Invalid home layout' });
    // null clears it: Reset to default, so a later change to the default reaches this user.
    db.run('UPDATE users SET home_layout = ? WHERE id = ?', [v.layout ? JSON.stringify(v.layout) : null, req.user.id]);
    await saveDatabase();
    res.json({ layout: v.layout });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

app.put('/api/user/onboarding', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const body = req.body || {};
    // Setup's answers are a few hundred bytes; anything far past that is not a setup answer.
    if (body.filters != null && Buffer.byteLength(JSON.stringify(body.filters)) > 16 * 1024) return res.status(400).json({ error: 'filters too large' });
    const filters = sanitizeOnboardingFilters(body.filters);
    if (!filters) return res.status(400).json({ error: 'filters must be an object of setup answers' });
    if (Buffer.byteLength(JSON.stringify(filters)) > 2048) return res.status(400).json({ error: 'filters too large' });
    // liveDefaults: written under the live-only defaults (2026-10-15), where an absent showOnline means
    // OFF and an absent onlyAvailableOnline means ON. A record without it was written when they meant
    // the opposite, and the device reads it that way (vite-app utils/onboarding.js adoptServerOnboarding).
    const onboarding = { v: 2, at: Date.now(), skipped: body.skipped === true, filters, liveDefaults: true };
    const blob = JSON.stringify(onboarding);
    db.run('UPDATE users SET onboarding = ? WHERE id = ?', [blob, req.user.id]);
    try { growth.recordOnce(db, req.user.id, 'onboarded'); } catch (e) { console.error('[growth] onboarded:', e.message); }   // growth: finished setup (lib/growth.js)
    await saveDatabase();
    res.json({ onboarding });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Search users by username or real_name (prefix match)
app.get('/api/users/search', authenticateToken, requireRegistered, (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (q.length < 2) return res.json([]);
    const pattern = q + '%';
    // A connection is left out (the page filters those itself); someone with a request waiting is
    // returned flagged, 'incoming' or 'outgoing', so the page can say so instead of nothing (UX pick 43).
    const stmt = db.prepare(`
      SELECT u.id, u.username, u.real_name, u.avatar,
        (SELECT CASE WHEN sr.from_user_id = ? THEN 'outgoing' ELSE 'incoming' END FROM share_requests sr
          WHERE sr.status = 'pending'
            AND ((sr.from_user_id = ? AND sr.to_user_id = u.id) OR (sr.to_user_id = ? AND sr.from_user_id = u.id))
          LIMIT 1) AS pending
      FROM users u
      WHERE (u.username LIKE ? OR u.real_name LIKE ?) AND u.id != ?
        AND u.id NOT IN (
          SELECT CASE WHEN from_user_id = ? THEN to_user_id ELSE from_user_id END
          FROM share_requests
          WHERE (from_user_id = ? OR to_user_id = ?)
            AND status = 'accepted'
        )
      LIMIT 10
    `);
    const me = req.user.id;
    stmt.bind([me, me, me, pattern, pattern, me, me, me, me]);
    const results = [];
    while (stmt.step()) results.push(stmt.getAsObject());
    stmt.free();
    // Anyone blocked either way is left out (Features 38).
    const hidden = features.safety.blockSet(db, me);
    res.json(hidden.size ? results.filter((u) => !hidden.has(Number(u.id))) : results);
  } catch (err) {
    console.error('User search error:', err);
    res.status(500).json({ error: 'Search failed' });
  }
});

// Send a share request to another user
app.post('/api/share-request', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { username } = req.body;
    const stmt = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)');
    stmt.bind([username]);
    let target = null;
    if (stmt.step()) target = stmt.getAsObject();
    stmt.free();

    if (!target) return res.status(404).json({ error: 'User not found' });
    if (target.id === req.user.id) return res.status(400).json({ error: "Can't share with yourself" });
    // Blocked either way: answered as sent, and nothing is (Features 38: they are not told).
    if (features.safety.isBlocked(db, req.user.id, target.id)) return res.json({ message: `Request sent to ${username}` });

    // Check if already connected or pending (either direction)
    const chk = db.prepare(
      `SELECT id, status FROM share_requests
       WHERE (from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)`
    );
    chk.bind([req.user.id, target.id, target.id, req.user.id]);
    let existing = null;
    if (chk.step()) existing = chk.getAsObject();
    chk.free();

    if (existing) {
      if (existing.status === 'accepted') return res.status(400).json({ error: 'Already connected' });
      if (existing.status === 'pending') return res.status(400).json({ error: 'Request already pending' });
    }

    db.run(
      "INSERT INTO share_requests (from_user_id, to_user_id, status) VALUES (?, ?, 'pending')",
      [req.user.id, target.id]
    );
    try { growth.recordOnce(db, req.user.id, 'followed'); } catch (e) { console.error('[growth] followed:', e.message); }   // growth: first buddy request
    await saveDatabase();
    // The bell lists requests itself; this is the push (Features 39).
    features.push.send(target.id, 'requests', { title: 'Connection request', body: `${req.user.username} wants to connect`, url: '/#/social', ref: `req:${req.user.id}` }).catch(() => {});
    res.json({ message: `Request sent to ${username}` });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Get share buddies + pending counts
app.get('/api/share-buddies', authenticateToken, (req, res) => {
  try {
    const uid = req.user.id;

    // Accepted buddies (either direction)
    const buddyStmt = db.prepare(`
      SELECT u.id, u.username, u.avatar, u.real_name, sr.responded_at AS since
      FROM share_requests sr
      JOIN users u ON u.id = CASE WHEN sr.from_user_id = ? THEN sr.to_user_id ELSE sr.from_user_id END
      WHERE sr.status = 'accepted'
        AND (sr.from_user_id = ? OR sr.to_user_id = ?)
    `);
    buddyStmt.bind([uid, uid, uid]);
    const buddies = [];
    while (buddyStmt.step()) buddies.push(buddyStmt.getAsObject());
    buddyStmt.free();

    // Pending incoming
    const pendStmt = db.prepare(`
      SELECT sr.id, u.id AS from_user_id, u.username, u.avatar, u.real_name, sr.created_at
      FROM share_requests sr
      JOIN users u ON sr.from_user_id = u.id
      WHERE sr.to_user_id = ? AND sr.status = 'pending'
    `);
    pendStmt.bind([uid]);
    const pendingIncoming = [];
    while (pendStmt.step()) pendingIncoming.push(pendStmt.getAsObject());
    pendStmt.free();

    // Pending outgoing
    const outStmt = db.prepare(`
      SELECT sr.id, u.id AS to_user_id, u.username, u.avatar, u.real_name, sr.created_at
      FROM share_requests sr
      JOIN users u ON sr.to_user_id = u.id
      WHERE sr.from_user_id = ? AND sr.status = 'pending'
    `);
    outStmt.bind([uid]);
    const pendingOutgoing = [];
    while (outStmt.step()) pendingOutgoing.push(outStmt.getAsObject());
    outStmt.free();

    // Last seen shares
    const lss = db.prepare('SELECT last_seen_shares FROM users WHERE id = ?');
    lss.bind([uid]);
    let lastSeenShares = null;
    if (lss.step()) lastSeenShares = lss.getAsObject().last_seen_shares;
    lss.free();

    // Build map of tournament_id -> buddies playing it.
    // ⚠️ The avatar rides along only when it is a short URL. Avatars are stored as data: URIs,
    // and copying one onto every event a buddy registered for made this response 17 MB (seen
    // 2026-10-01, fetched on every app open and resume). The client restores it from `buddies`.
    const buddyEvents = {};
    for (const b of buddies) {
      const eventAvatar = b.avatar && !/^data:/i.test(String(b.avatar)) && String(b.avatar).length < 500 ? b.avatar : null;
      const bsStmt = db.prepare('SELECT tournament_id, is_anchor FROM user_schedules WHERE user_id = ?');
      bsStmt.bind([b.id]);
      while (bsStmt.step()) {
        const row = bsStmt.getAsObject();
        const tid = row.tournament_id;
        if (!buddyEvents[tid]) buddyEvents[tid] = [];
        buddyEvents[tid].push({ id: b.id, username: b.username, avatar: eventAvatar, isAnchor: !!row.is_anchor });
      }
      bsStmt.free();
    }

    // Live updates from buddies (today only)
    const buddyLiveUpdates = {};
    for (const b of buddies) {
      const luStmt = db.prepare(`
        SELECT lu.tournament_id, lu.stack, lu.sb, lu.bb, lu.bb_ante,
               lu.is_reg_closed, lu.bubble, lu.is_itm, lu.locked_amount,
               lu.is_final_table, lu.places_left, lu.first_place_prize,
               lu.is_deal, lu.deal_place, lu.deal_payout, lu.is_busted,
               lu.total_entries, lu.is_bagged, lu.bag_day, lu.play_started_at,
               lu.update_text, lu.created_at,
               t.event_name, t.venue
        FROM live_updates lu
        JOIN tournaments t ON lu.tournament_id = t.id
        WHERE lu.user_id = ? AND lu.created_at >= date('now', 'start of day')
        ORDER BY lu.created_at DESC LIMIT 1
      `);
      luStmt.bind([b.id]);
      if (luStmt.step()) {
        const row = luStmt.getAsObject();
        buddyLiveUpdates[b.id] = {
          tournamentId: row.tournament_id,
          eventName: row.event_name,
          venue: row.venue,
          stack: row.stack,
          sb: row.sb,
          bb: row.bb,
          bbAnte: row.bb_ante,
          isItm: row.is_itm,
          totalEntries: row.total_entries,
          isRegClosed: row.is_reg_closed,
          bubble: row.bubble,
          lockedAmount: row.locked_amount,
          isFinalTable: row.is_final_table,
          placesLeft: row.places_left,
          firstPlacePrize: row.first_place_prize,
          isDeal: row.is_deal,
          dealPlace: row.deal_place,
          dealPayout: row.deal_payout,
          isBusted: row.is_busted,
          isBagged: row.is_bagged,
          bagDay: row.bag_day,
          playStartedAt: row.play_started_at,
          updateText: row.update_text,
          updatedAt: row.created_at
        };
      }
      luStmt.free();
    }

    // Friends' sweat for cash games (bankroll catalogue 17): the running cash session of each connection who shares it.
    const buddyCash = cashSessions.friendsCash(db, buddies.map((b) => b.id));
    res.json({ buddies, pendingIncoming, pendingOutgoing, lastSeenShares, buddyEvents, buddyLiveUpdates, buddyCash });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Accept a share request
app.put('/api/share-request/:id/accept', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const sr = db.prepare('SELECT * FROM share_requests WHERE id = ? AND to_user_id = ? AND status = ?');
    sr.bind([req.params.id, req.user.id, 'pending']);
    let row = null;
    if (sr.step()) row = sr.getAsObject();
    sr.free();
    if (!row) return res.status(404).json({ error: 'Request not found' });

    db.run("UPDATE share_requests SET status = 'accepted', responded_at = CURRENT_TIMESTAMP WHERE id = ?", [row.id]);
    await saveDatabase();

    // SSE: notify the sender that their request was accepted
    const senderClients = sseClients.get(row.from_user_id);
    if (senderClients) {
      const msg = `event: buddy-request\ndata: ${JSON.stringify({ action: 'accepted', byUserId: req.user.id })}\n\n`;
      for (const client of senderClients) client.write(msg);
    }

    res.json({ message: 'Request accepted' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Reject a share request (deletes so sender can retry)
app.put('/api/share-request/:id/reject', authenticateToken, requireRegistered, async (req, res) => {
  try {
    db.run('DELETE FROM share_requests WHERE id = ? AND to_user_id = ? AND status = ?',
      [req.params.id, req.user.id, 'pending']);
    await saveDatabase();
    res.json({ message: 'Request rejected' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Cancel an outgoing share request
app.delete('/api/share-request/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    db.run('DELETE FROM share_requests WHERE id = ? AND from_user_id = ? AND status = ?',
      [req.params.id, req.user.id, 'pending']);
    await saveDatabase();
    res.json({ message: 'Request cancelled' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Remove a share buddy (both directions)
app.delete('/api/share-buddy/:userId', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const other = req.params.userId;
    db.run(
      "DELETE FROM share_requests WHERE status = 'accepted' AND ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?))",
      [req.user.id, other, other, req.user.id]
    );
    await saveDatabase();
    res.json({ message: 'Removed' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Groups ─────────────────────────────────────────────────────

// Create a group
app.post('/api/groups', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { name } = req.body;
    if (!name || name.trim().length < 1 || name.trim().length > 40) {
      return res.status(400).json({ error: 'Group name must be 1–40 characters' });
    }

    db.run('INSERT INTO groups (name, created_by) VALUES (?, ?)', [name.trim(), req.user.id]);
    const groupId = db.exec('SELECT last_insert_rowid() AS id')[0].values[0][0];

    // Auto-add creator as owner
    db.run('INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, ?)', [groupId, req.user.id, 'owner']);
    await saveDatabase();

    res.status(201).json({ id: groupId, name: name.trim(), message: 'Group created' });
  } catch (error) {
    console.error('Create group error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// List user's groups
app.get('/api/groups', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare(`
      SELECT g.id, g.name, g.avatar, g.created_by, g.created_at, g.leaderboard_enabled,
             (SELECT COUNT(*) FROM group_members gm2 WHERE gm2.group_id = g.id) + CASE WHEN NOT EXISTS (SELECT 1 FROM group_members gm_chk WHERE gm_chk.group_id = g.id AND gm_chk.user_id = g.created_by) THEN 1 ELSE 0 END AS member_count,
             (SELECT gm3.role FROM group_members gm3 WHERE gm3.group_id = g.id AND gm3.user_id = ?) AS my_role,
             (SELECT m.message FROM group_messages m WHERE m.group_id = g.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
             (SELECT u2.username FROM group_messages m2 JOIN users u2 ON m2.user_id = u2.id WHERE m2.group_id = g.id ORDER BY m2.created_at DESC LIMIT 1) AS last_message_by,
             (SELECT m3.created_at FROM group_messages m3 WHERE m3.group_id = g.id ORDER BY m3.created_at DESC LIMIT 1) AS last_message_at,
             (SELECT u_owner.username FROM users u_owner WHERE u_owner.id = g.created_by) AS owner_name
      FROM groups g
      JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ?
      ORDER BY COALESCE(
        (SELECT m4.created_at FROM group_messages m4 WHERE m4.group_id = g.id ORDER BY m4.created_at DESC LIMIT 1),
        g.created_at
      ) DESC
    `);
    stmt.bind([req.user.id, req.user.id]);
    const groups = [];
    while (stmt.step()) groups.push(stmt.getAsObject());
    stmt.free();

    res.json(groups);
  } catch (error) {
    console.error('List groups error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Delete a group (owner only)
app.delete('/api/groups/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const groupId = Number(req.params.id);

    // Verify ownership
    const chk = db.prepare('SELECT role FROM group_members WHERE group_id = ? AND user_id = ?');
    chk.bind([groupId, req.user.id]);
    const row = chk.step() ? chk.getAsObject() : null;
    chk.free();
    if (!row || row.role !== 'owner') return res.status(403).json({ error: 'Only the group owner can delete this group' });

    // Get member IDs for SSE broadcast before deleting
    const memberIds = getGroupMemberIds(groupId);

    db.run('DELETE FROM group_invites WHERE group_id = ?', [groupId]);
    db.run('DELETE FROM group_messages WHERE group_id = ?', [groupId]);
    db.run('DELETE FROM group_members WHERE group_id = ?', [groupId]);
    db.run('DELETE FROM groups WHERE id = ?', [groupId]);
    await saveDatabase();

    // Broadcast to all former members (including owner)
    const message = `event: group-deleted\ndata: ${JSON.stringify({ groupId })}\n\n`;
    for (const memberId of memberIds) {
      const clients = sseClients.get(memberId);
      if (clients) {
        for (const c of clients) c.write(message);
      }
    }

    res.json({ message: 'Group deleted' });
  } catch (error) {
    console.error('Delete group error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Invite buddy to group (sends invite instead of direct-add)
app.post('/api/groups/:id/members', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const { username } = req.body;
    if (!username) return res.status(400).json({ error: 'Username is required' });

    // Verify caller is a member of this group
    const memChk = db.prepare('SELECT role FROM group_members WHERE group_id = ? AND user_id = ?');
    memChk.bind([groupId, req.user.id]);
    const callerRow = memChk.step() ? memChk.getAsObject() : null;
    memChk.free();
    if (!callerRow) return res.status(403).json({ error: 'You are not a member of this group' });

    // Look up the target user
    const uStmt = db.prepare('SELECT id, username FROM users WHERE LOWER(username) = LOWER(?)');
    uStmt.bind([username]);
    const targetUser = uStmt.step() ? uStmt.getAsObject() : null;
    uStmt.free();
    if (!targetUser) return res.status(404).json({ error: 'User not found' });

    // Check they are an existing buddy
    const buddyIds = getBuddyIds(req.user.id);
    if (!buddyIds.includes(targetUser.id)) {
      return res.status(400).json({ error: 'You can only invite your existing connections to a group' });
    }

    // Check not already a member
    const existChk = db.prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
    existChk.bind([groupId, targetUser.id]);
    const already = existChk.step();
    existChk.free();
    if (already) return res.status(400).json({ error: 'User is already a member' });

    // Check not already invited (pending)
    const invChk = db.prepare('SELECT id FROM group_invites WHERE group_id = ? AND invited_user_id = ? AND status = ?');
    invChk.bind([groupId, targetUser.id, 'pending']);
    const alreadyInvited = invChk.step();
    invChk.free();
    if (alreadyInvited) return res.status(400).json({ error: 'Invite already pending for this user' });

    db.run(
      "INSERT INTO group_invites (group_id, invited_by, invited_user_id, status) VALUES (?, ?, ?, 'pending')",
      [groupId, req.user.id, targetUser.id]
    );
    // Before saving, which resets it (above): the invite's id goes out with the notification.
    const lastId = db.exec('SELECT last_insert_rowid() as id')[0].values[0][0];
    await saveDatabase();

    // Get group name for the SSE payload
    const gStmt = db.prepare('SELECT name FROM groups WHERE id = ?');
    gStmt.bind([groupId]);
    const group = gStmt.step() ? gStmt.getAsObject() : null;
    gStmt.free();

    // SSE: notify the invited user
    const invitedClients = sseClients.get(targetUser.id);
    if (invitedClients) {
      const msg = `event: group-invite\ndata: ${JSON.stringify({
        inviteId: lastId,
        groupId,
        groupName: group ? group.name : 'Unknown',
        invitedBy: req.user.username
      })}\n\n`;
      for (const client of invitedClients) client.write(msg);
    }
    features.push.send(targetUser.id, 'requests', { title: 'Group invite', body: `${req.user.username} invited you to ${group ? group.name : 'a group'}`, url: '/#/social', ref: `ginv:${lastId}` }).catch(() => {});

    res.status(201).json({ message: `Invite sent to ${targetUser.username}` });
  } catch (error) {
    console.error('Invite group member error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// List group members
app.get('/api/groups/:id/members', authenticateToken, (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const memChk = db.prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
    memChk.bind([groupId, req.user.id]);
    const isMember = memChk.step();
    memChk.free();
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });

    const stmt = db.prepare(`
      SELECT u.id, u.username, u.avatar, u.real_name, gm.role
      FROM group_members gm
      JOIN users u ON gm.user_id = u.id
      WHERE gm.group_id = ?
      ORDER BY gm.role DESC, u.username
    `);
    stmt.bind([groupId]);
    const members = [];
    while (stmt.step()) members.push(stmt.getAsObject());
    stmt.free();
    res.json(members);
  } catch (error) {
    console.error('List group members error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Remove member from group (owner removes, or self-leave)
app.delete('/api/groups/:id/members/:userId', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const targetUserId = Number(req.params.userId);

    // Verify caller is a member
    const memChk = db.prepare('SELECT role FROM group_members WHERE group_id = ? AND user_id = ?');
    memChk.bind([groupId, req.user.id]);
    const callerRow = memChk.step() ? memChk.getAsObject() : null;
    memChk.free();
    if (!callerRow) return res.status(403).json({ error: 'You are not a member of this group' });

    if (targetUserId === req.user.id) {
      // Self-leave
      if (callerRow.role === 'owner') {
        return res.status(400).json({ error: 'Owners cannot leave their group. Delete it instead.' });
      }
      db.run('DELETE FROM group_members WHERE group_id = ? AND user_id = ?', [groupId, req.user.id]);
    } else {
      // Only owner can remove others
      if (callerRow.role !== 'owner') {
        return res.status(403).json({ error: 'Only the group owner can remove members' });
      }
      db.run('DELETE FROM group_members WHERE group_id = ? AND user_id = ?', [groupId, targetUserId]);
    }
    await saveDatabase();

    broadcastToGroup(groupId, 'group-updated', { groupId, action: 'member-removed', userId: targetUserId });

    // Also notify the removed user directly if they were removed by owner
    if (targetUserId !== req.user.id) {
      const removedClients = sseClients.get(targetUserId);
      if (removedClients) {
        const msg = `event: group-deleted\ndata: ${JSON.stringify({ groupId })}\n\n`;
        for (const c of removedClients) c.write(msg);
      }
    }

    res.json({ message: 'Member removed' });
  } catch (error) {
    console.error('Remove group member error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Get group feed (messages + live-update entries, paginated)
app.get('/api/groups/:id/feed', authenticateToken, (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const before = req.query.before; // ISO timestamp for pagination

    // Verify membership
    const memChk = db.prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
    memChk.bind([groupId, req.user.id]);
    const isMember = memChk.step();
    memChk.free();
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });

    // Get messages
    let msgSql = `
      SELECT gm.id, 'message' AS type, gm.user_id, u.username, u.avatar, u.real_name,
             gm.message AS content, gm.created_at, gm.kind, gm.hand_link_id
      FROM group_messages gm
      JOIN users u ON gm.user_id = u.id
      WHERE gm.group_id = ?
    `;
    const msgParams = [groupId];

    if (before) {
      msgSql += ' AND gm.created_at < ?';
      msgParams.push(before);
    }
    msgSql += ' ORDER BY gm.created_at DESC LIMIT ?';
    msgParams.push(limit);

    const msgStmt = db.prepare(msgSql);
    msgStmt.bind(msgParams);
    const feed = [];
    while (msgStmt.step()) feed.push(msgStmt.getAsObject());
    msgStmt.free();

    // Sort chronologically (oldest first) for display
    feed.sort((a, b) => a.created_at < b.created_at ? -1 : 1);

    // Messages from anyone blocked either way are hidden (Features 38).
    const hidden = features.safety.blockSet(db, req.user.id);
    res.json(hidden.size ? feed.filter((m) => !hidden.has(Number(m.user_id))) : feed);
  } catch (error) {
    console.error('Group feed error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Post a message to group
app.post('/api/groups/:id/messages', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const { message } = req.body;
    if (!message || message.trim().length < 1 || message.trim().length > 500) {
      return res.status(400).json({ error: 'Message must be 1–500 characters' });
    }

    // Verify membership
    const memChk = db.prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
    memChk.bind([groupId, req.user.id]);
    const isMember = memChk.step();
    memChk.free();
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });

    db.run('INSERT INTO group_messages (group_id, user_id, message) VALUES (?, ?, ?)',
      [groupId, req.user.id, message.trim()]);
    // Before saving, which resets it: the id travels with the message, so it can be reported (Features 38).
    const msgId = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
    await saveDatabase();

    // Get avatar from DB (not in JWT)
    const avStmt = db.prepare('SELECT avatar, real_name FROM users WHERE id = ?');
    avStmt.bind([req.user.id]);
    const avRow = avStmt.step() ? avStmt.getAsObject() : {};
    avStmt.free();

    const now = new Date().toISOString();
    broadcastToGroup(groupId, 'group-message', {
      groupId,
      userId: req.user.id,
      username: req.user.username,
      // The name a fetched message shows (App improvements 351).
      realName: avRow.real_name || null,
      avatar: avRow.avatar || null,
      message: message.trim(),
      createdAt: now,
      id: msgId,
    });

    // Push to the other members, each by their own Group messages switch: all, mentions only, off, or
    // this group muted (Features 39). Anyone who blocked the sender, or whom the sender blocked, is skipped.
    try {
      const gRow = db.exec('SELECT name FROM groups WHERE id = ?', [groupId]);
      const gName = gRow.length && gRow[0].values.length ? gRow[0].values[0][0] : 'Your group';
      const hidden = features.safety.blockSet(db, req.user.id);
      const st = db.prepare('SELECT u.id, u.username FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = ? AND gm.user_id != ?');
      st.bind([groupId, req.user.id]);
      const others = [];
      while (st.step()) others.push(st.getAsObject());
      st.free();
      const text = message.trim();
      for (const o of others) {
        if (hidden.has(Number(o.id))) continue;
        features.push.send(o.id, 'groups', {
          title: gName, body: `${req.user.username}: ${text.length > 120 ? text.slice(0, 119) + '…' : text}`,
          url: '/#/social', groupId, mention: features.playerPush.mentions(text, o.username),
        }).catch(() => {});
      }
    } catch (e) { console.error('[push] group message:', e.message); }

    res.status(201).json({ message: 'Sent' });
  } catch (error) {
    console.error('Post group message error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Get merged group schedule
app.get('/api/groups/:id/schedule', authenticateToken, (req, res) => {
  try {
    const groupId = Number(req.params.id);

    // Verify membership
    const memChk = db.prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
    memChk.bind([groupId, req.user.id]);
    const isMember = memChk.step();
    memChk.free();
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });

    // Get all member schedules with tournament data
    const stmt = db.prepare(`
      SELECT t.id AS tournament_id, t.event_number, t.event_name, t.date, t.time,
             t.buyin, t.game_variant, t.venue, t.notes, t.currency,
             u.id AS user_id, u.username, u.avatar, u.real_name
      FROM user_schedules us
      JOIN tournaments t ON us.tournament_id = t.id
      JOIN users u ON us.user_id = u.id
      JOIN group_members gm ON gm.user_id = us.user_id AND gm.group_id = ?
      ORDER BY t.date, t.time
    `);
    stmt.bind([groupId]);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();

    // Group by tournament, in a Map so the order holds (App improvements 358: Object.values put them in event-id
    // order, so 14 Nov came before 13 Nov): events from yesterday on (the client puts them in start order), no
    // Personal days, no past days.
    const byTournament = new Map();
    const { normaliseDate: normDay } = require('./lib/analytics');
    const since = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const hiddenIds = features.safety.blockSet(db, req.user.id);   // Features 38
    for (const row of scheduleForOthers(rows)) {
      if (row.venue === 'Personal') continue;
      if (hiddenIds.has(Number(row.user_id))) continue;
      const day = normDay(row.date);
      if (day && day < since) continue;
      if (!byTournament.has(row.tournament_id)) {
        byTournament.set(row.tournament_id, {
          id: row.tournament_id,
          event_number: row.event_number,
          event_name: row.event_name,
          date: row.date,
          time: row.time,
          buyin: row.buyin,
          game_variant: row.game_variant,
          venue: row.venue,
          currency: row.currency || null,
          notes: row.notes,
          members: []
        });
      }
      byTournament.get(row.tournament_id).members.push({
        id: row.user_id,
        username: row.username,
        avatar: row.avatar
      });
    }

    res.json([...byTournament.values()]);
  } catch (error) {
    console.error('Group schedule error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// ── Group Leaderboard Endpoints ───────────────────────────────

// Get leaderboard data for a group
app.get('/api/groups/:id/leaderboard', authenticateToken, (req, res) => {
  try {
    const groupId = Number(req.params.id);

    // Verify caller is a member
    const memChk = db.prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
    memChk.bind([groupId, req.user.id]);
    const isMember = memChk.step();
    memChk.free();
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });

    // Check leaderboard is enabled
    const grpChk = db.prepare('SELECT leaderboard_enabled FROM groups WHERE id = ?');
    grpChk.bind([groupId]);
    const grp = grpChk.step() ? grpChk.getAsObject() : null;
    grpChk.free();
    if (!grp) return res.status(404).json({ error: 'Group not found' });
    if (!grp.leaderboard_enabled) return res.status(403).json({ error: 'Leaderboard is not enabled for this group' });

    const stmt = db.prepare(`
      SELECT u.id, u.username, u.avatar, u.real_name,
             COUNT(te.id) as events_played,
             SUM(CASE WHEN te.cashed = 1 THEN 1 ELSE 0 END) as cashes,
             SUM(COALESCE(t.buyin, 0) * COALESCE(te.num_entries, 1)) as total_buyins,
             SUM(CASE WHEN te.cashed = 1 THEN COALESCE(te.cash_amount, 0) ELSE 0 END) as total_won,
             SUM(CASE WHEN te.finish_place = 1 THEN 1 ELSE 0 END) as wins,
             SUM(CASE WHEN te.finish_place IS NOT NULL AND te.finish_place <= 9 AND te.cashed = 1 THEN 1 ELSE 0 END) as final_tables
      FROM group_members gm
      JOIN users u ON gm.user_id = u.id
      LEFT JOIN tracking_entries te ON te.user_id = u.id
      LEFT JOIN tournaments t ON te.tournament_id = t.id
      WHERE gm.group_id = ?
      GROUP BY u.id, u.username, u.avatar, u.real_name
    `);
    stmt.bind([groupId]);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();

    // Compute net_pl and roi, sort by net_pl DESC
    const leaderboard = rows.map(r => ({
      id: r.id,
      username: r.username,
      avatar: r.avatar,
      events_played: r.events_played || 0,
      cashes: r.cashes || 0,
      total_buyins: r.total_buyins || 0,
      total_won: r.total_won || 0,
      wins: r.wins || 0,
      final_tables: r.final_tables || 0,
      net_pl: (r.total_won || 0) - (r.total_buyins || 0),
      roi: r.total_buyins > 0 ? Math.round(((r.total_won - r.total_buyins) / r.total_buyins) * 100) : 0
    })).sort((a, b) => b.net_pl - a.net_pl);

    res.json(leaderboard);
  } catch (error) {
    console.error('Group leaderboard error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Toggle leaderboard on/off (owner only)
app.put('/api/groups/:id/leaderboard', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const { enabled } = req.body;

    // Verify ownership
    const chk = db.prepare('SELECT role FROM group_members WHERE group_id = ? AND user_id = ?');
    chk.bind([groupId, req.user.id]);
    const row = chk.step() ? chk.getAsObject() : null;
    chk.free();
    if (!row || row.role !== 'owner') return res.status(403).json({ error: 'Only the group owner can toggle the leaderboard' });

    db.run('UPDATE groups SET leaderboard_enabled = ? WHERE id = ?', [enabled ? 1 : 0, groupId]);
    await saveDatabase();

    // Broadcast to all group members
    const memberIds = getGroupMemberIds(groupId);
    const message = `event: group-updated\ndata: ${JSON.stringify({ groupId, leaderboard_enabled: enabled ? 1 : 0 })}\n\n`;
    for (const memberId of memberIds) {
      const clients = sseClients.get(memberId);
      if (clients) {
        for (const c of clients) c.write(message);
      }
    }

    res.json({ message: `Leaderboard ${enabled ? 'enabled' : 'disabled'}`, leaderboard_enabled: enabled ? 1 : 0 });
  } catch (error) {
    console.error('Toggle leaderboard error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// ── Group Invite Endpoints ────────────────────────────────────

// Get pending invites for a specific group (visible to group members)
app.get('/api/groups/:id/invites', authenticateToken, (req, res) => {
  try {
    const groupId = Number(req.params.id);

    // Verify caller is a member
    const memChk = db.prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
    memChk.bind([groupId, req.user.id]);
    const isMember = memChk.step();
    memChk.free();
    if (!isMember) return res.status(403).json({ error: 'Not a member of this group' });

    const stmt = db.prepare(`
      SELECT gi.id, gi.invited_user_id, gi.invited_by, gi.created_at,
             u.username, u.avatar, u.real_name,
             inv.username AS invited_by_username, inv.real_name AS invited_by_real_name
      FROM group_invites gi
      JOIN users u ON gi.invited_user_id = u.id
      JOIN users inv ON gi.invited_by = inv.id
      WHERE gi.group_id = ? AND gi.status = 'pending'
      ORDER BY gi.created_at DESC
    `);
    stmt.bind([groupId]);
    const invites = [];
    while (stmt.step()) invites.push(stmt.getAsObject());
    stmt.free();

    res.json(invites);
  } catch (error) {
    console.error('Get group invites error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Accept a group invite
app.put('/api/group-invites/:id/accept', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const inviteId = Number(req.params.id);
    const stmt = db.prepare('SELECT * FROM group_invites WHERE id = ? AND invited_user_id = ? AND status = ?');
    stmt.bind([inviteId, req.user.id, 'pending']);
    let invite = null;
    if (stmt.step()) invite = stmt.getAsObject();
    stmt.free();

    if (!invite) return res.status(404).json({ error: 'Invite not found' });

    // Update invite status
    db.run("UPDATE group_invites SET status = 'accepted', responded_at = CURRENT_TIMESTAMP WHERE id = ?", [inviteId]);

    // Add user to group_members
    db.run('INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, ?)', [invite.group_id, req.user.id, 'member']);
    await saveDatabase();

    // Broadcast group-updated to all group members (including the new member)
    broadcastToGroup(invite.group_id, 'group-updated', { groupId: invite.group_id, action: 'member-added', username: req.user.username });

    // SSE: notify the inviter that invite was accepted
    const inviterClients = sseClients.get(invite.invited_by);
    if (inviterClients) {
      const msg = `event: group-invite-response\ndata: ${JSON.stringify({
        groupId: invite.group_id,
        username: req.user.username,
        action: 'accepted'
      })}\n\n`;
      for (const client of inviterClients) client.write(msg);
    }

    res.json({ message: 'Invite accepted' });
  } catch (error) {
    console.error('Accept group invite error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Decline a group invite (deletes so they can be re-invited)
app.put('/api/group-invites/:id/decline', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const inviteId = Number(req.params.id);
    const stmt = db.prepare('SELECT * FROM group_invites WHERE id = ? AND invited_user_id = ? AND status = ?');
    stmt.bind([inviteId, req.user.id, 'pending']);
    let invite = null;
    if (stmt.step()) invite = stmt.getAsObject();
    stmt.free();

    if (!invite) return res.status(404).json({ error: 'Invite not found' });

    // Delete the invite so they can be re-invited later
    db.run('DELETE FROM group_invites WHERE id = ?', [inviteId]);
    await saveDatabase();

    // SSE: notify the inviter that invite was declined
    const inviterClients = sseClients.get(invite.invited_by);
    if (inviterClients) {
      const msg = `event: group-invite-response\ndata: ${JSON.stringify({
        groupId: invite.group_id,
        username: req.user.username,
        action: 'declined'
      })}\n\n`;
      for (const client of inviterClients) client.write(msg);
    }

    res.json({ message: 'Invite declined' });
  } catch (error) {
    console.error('Decline group invite error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// ── Notifications Endpoints ──────────────────────────────────

// Get all notifications for the authenticated user
app.get('/api/notifications', authenticateToken, (req, res) => {
  try {
    const uid = req.user.id;

    // Pending group invites
    const giStmt = db.prepare(`
      SELECT gi.id, gi.group_id, gi.invited_by, gi.created_at,
             g.name AS group_name,
             u.username AS invited_by_username, u.avatar AS invited_by_avatar, u.real_name AS invited_by_real_name
      FROM group_invites gi
      JOIN groups g ON gi.group_id = g.id
      JOIN users u ON gi.invited_by = u.id
      WHERE gi.invited_user_id = ? AND gi.status = 'pending'
      ORDER BY gi.created_at DESC
    `);
    giStmt.bind([uid]);
    const groupInvites = [];
    while (giStmt.step()) groupInvites.push(giStmt.getAsObject());
    giStmt.free();

    // Pending incoming buddy requests
    const brStmt = db.prepare(`
      SELECT sr.id, u.id AS from_user_id, u.username, u.avatar, u.real_name, sr.created_at
      FROM share_requests sr
      JOIN users u ON sr.from_user_id = u.id
      WHERE sr.to_user_id = ? AND sr.status = 'pending'
      ORDER BY sr.created_at DESC
    `);
    brStmt.bind([uid]);
    const buddyRequests = [];
    while (brStmt.step()) buddyRequests.push(brStmt.getAsObject());
    brStmt.free();

    // Recently accepted buddy requests (ones the user sent that were accepted)
    const lsnStmt = db.prepare('SELECT last_seen_notifications FROM users WHERE id = ?');
    lsnStmt.bind([uid]);
    let lastSeen = null;
    if (lsnStmt.step()) lastSeen = lsnStmt.getAsObject().last_seen_notifications;
    lsnStmt.free();

    let acceptedBuddies = [];
    if (lastSeen) {
      const abStmt = db.prepare(`
        SELECT sr.id, u.id AS user_id, u.username, u.avatar, u.real_name, sr.responded_at
        FROM share_requests sr
        JOIN users u ON sr.to_user_id = u.id
        WHERE sr.from_user_id = ? AND sr.status = 'accepted' AND sr.responded_at > ?
        ORDER BY sr.responded_at DESC
      `);
      abStmt.bind([uid, lastSeen]);
      while (abStmt.step()) acceptedBuddies.push(abStmt.getAsObject());
      abStmt.free();
    } else {
      // If never seen, show all recently accepted (last 7 days)
      const abStmt = db.prepare(`
        SELECT sr.id, u.id AS user_id, u.username, u.avatar, u.real_name, sr.responded_at
        FROM share_requests sr
        JOIN users u ON sr.to_user_id = u.id
        WHERE sr.from_user_id = ? AND sr.status = 'accepted'
          AND sr.responded_at > datetime('now', '-7 days')
        ORDER BY sr.responded_at DESC
      `);
      abStmt.bind([uid]);
      while (abStmt.step()) acceptedBuddies.push(abStmt.getAsObject());
      abStmt.free();
    }

    // Pending incoming swap suggestions
    const swapStmt = db.prepare(`
      SELECT ss.*, u.username AS from_username, u.avatar AS from_avatar, u.real_name AS from_real_name,
             t.event_name, t.date, t.time, t.buyin, t.venue
      FROM swap_suggestions ss
      JOIN users u ON ss.from_user_id = u.id
      JOIN tournaments t ON ss.tournament_id = t.id
      WHERE ss.to_user_id = ? AND ss.status = 'pending'
      ORDER BY ss.created_at DESC
    `);
    swapStmt.bind([uid]);
    const swapSuggestions = [];
    while (swapStmt.step()) swapSuggestions.push(swapStmt.getAsObject());
    swapStmt.free();

    // The Features' own items (lib/notices.js): a saved event that moved, a hand sent to you, a reply.
    let notices = [];
    if (!req.user.isGuest) { try { notices = features.notices.list(db, uid); } catch (e) { console.error('[notices] list:', e.message); } }
    res.json({ groupInvites, buddyRequests, acceptedBuddies, swapSuggestions, notices, lastSeenNotifications: lastSeen });
  } catch (error) {
    console.error('Get notifications error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Mark notifications as seen
app.put('/api/seen-notifications', authenticateToken, requireRegistered, async (req, res) => {
  try {
    db.run('UPDATE users SET last_seen_notifications = CURRENT_TIMESTAMP WHERE id = ?', [req.user.id]);
    await saveDatabase();
    res.json({ message: 'ok' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Get specific user's schedule (if share buddy or own)
// What anyone but the player sees of their schedule (owner, 2026-11-10): a plan marked private is
// private in the data, not only on screen; a Didn't play marker (a note to self that only Results
// shows, vite-app/src/utils/didnt-play.js) is left out; and a Personal day's note, which can hold a
// flight and a booking code, stays the player's. Used by the share link, a friend's view and a
// group's schedule.
function scheduleForOthers(rows) {
  const out = [];
  for (const t of rows) {
    if (t.venue === 'Personal' && t.event_name === "Didn't play") continue;
    const row = { ...t };
    if (row.venue === 'Personal') row.notes = null;
    if ('conditions_json' in row && !row.condition_is_public) { row.conditions_json = null; row.condition_is_public = null; }
    out.push(row);
  }
  return out;
}

app.get('/api/schedule/:userId', authenticateToken, (req, res) => {
  try {
    const { userId } = req.params;
    const isOwn = parseInt(userId) === req.user.id;

    // Check permission via share_requests
    if (!isOwn) {
      const permStmt = db.prepare(
        `SELECT id FROM share_requests
         WHERE status = 'accepted'
           AND ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?))`
      );
      permStmt.bind([userId, req.user.id, req.user.id, userId]);
      let hasPermission = false;
      if (permStmt.step()) hasPermission = true;
      permStmt.free();

      if (!hasPermission) {
        return res.status(403).json({ error: 'No permission to view this schedule' });
      }
    }

    const query = `
      SELECT t.*, us.is_anchor, us.planned_entries,
             sc.conditions AS conditions_json,
             sc.is_public AS condition_is_public
      FROM tournaments t
      JOIN user_schedules us ON t.id = us.tournament_id
      LEFT JOIN schedule_conditions sc ON sc.tournament_id = t.id AND sc.user_id = us.user_id
      WHERE us.user_id = ?
      ORDER BY t.date, t.time
    `;

    const stmt = db.prepare(query);
    stmt.bind([userId]);

    const tournaments = [];
    while (stmt.step()) tournaments.push(stmt.getAsObject());
    stmt.free();

    res.json(isOwn ? tournaments : scheduleForOthers(tournaments));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Share Token Endpoints ─────────────────────────────────────

// Public shared schedule view (no auth required)
app.get('/api/shared/:token', (req, res) => {
  try {
    const { token } = req.params;
    const tokenStmt = db.prepare(
      'SELECT st.user_id, u.username, u.avatar, u.real_name FROM share_tokens st JOIN users u ON st.user_id = u.id WHERE st.token = ?'
    );
    tokenStmt.bind([token]);
    let tokenRow = null;
    if (tokenStmt.step()) { tokenRow = tokenStmt.getAsObject(); }
    tokenStmt.free();

    if (!tokenRow) {
      return res.status(404).json({ error: 'Share link not found' });
    }

    const schedStmt = db.prepare(`
      SELECT t.*, us.is_anchor, us.planned_entries,
             sc.conditions AS conditions_json,
             sc.is_public AS condition_is_public
      FROM tournaments t
      JOIN user_schedules us ON t.id = us.tournament_id
      LEFT JOIN schedule_conditions sc ON sc.tournament_id = t.id AND sc.user_id = us.user_id
      WHERE us.user_id = ?
      ORDER BY t.date, t.time
    `);
    schedStmt.bind([tokenRow.user_id]);
    const tournaments = [];
    while (schedStmt.step()) { tournaments.push(schedStmt.getAsObject()); }
    schedStmt.free();

    res.json({ username: tokenRow.username, avatar: tokenRow.avatar || null, tournaments: scheduleForOthers(tournaments) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Get current user's share token
app.get('/api/share-token', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare('SELECT token FROM share_tokens WHERE user_id = ?');
    stmt.bind([req.user.id]);
    let existing = null;
    if (stmt.step()) { existing = stmt.getAsObject(); }
    stmt.free();
    res.json({ token: existing ? existing.token : null });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Generate share token
app.post('/api/share-token', authenticateToken, requireRegistered, async (req, res) => {
  try {
    try { growth.recordOnce(db, req.user.id, 'share_sent'); } catch (e) { console.error('[growth] share_sent:', e.message); }   // growth: took the schedule's share link (saved with the next write)
    const stmt = db.prepare('SELECT token FROM share_tokens WHERE user_id = ?');
    stmt.bind([req.user.id]);
    let existing = null;
    if (stmt.step()) { existing = stmt.getAsObject(); }
    stmt.free();

    if (existing) { return res.json({ token: existing.token }); }

    const token = crypto.randomBytes(16).toString('hex');
    db.run('INSERT INTO share_tokens (user_id, token) VALUES (?, ?)', [req.user.id, token]);
    await saveDatabase();
    res.json({ token });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Revoke share token
app.delete('/api/share-token', authenticateToken, requireRegistered, async (req, res) => {
  try {
    db.run('DELETE FROM share_tokens WHERE user_id = ?', [req.user.id]);
    await saveDatabase();
    res.json({ message: 'Share link revoked' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Get available game variants
app.get('/api/game-variants', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare("SELECT DISTINCT game_variant FROM tournaments WHERE venue != 'Personal' ORDER BY game_variant");
    
    const variants = [];
    while (stmt.step()) {
      const row = stmt.getAsObject();
      variants.push(row.game_variant);
    }
    stmt.free();
    
    res.json(variants);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Get available venues
app.get('/api/venues', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare("SELECT DISTINCT venue FROM tournaments WHERE venue != 'Personal' ORDER BY venue");
    
    const venues = [];
    while (stmt.step()) {
      const row = stmt.getAsObject();
      venues.push(row.venue);
    }
    stmt.free();
    
    res.json(venues);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Tournament field size (for POY calculation) ─────────────

// Field size is written onto the SHARED event and broadcast to everyone, so only admins set it
// (owner decision 2026-10-08). A non-admin's result logging still calls this; it gets 403 and
// the shared row keeps whatever an admin entered.
app.put('/api/tournaments/:id/total-entries', authenticateToken, requireRegistered, requireAppAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { totalEntries } = req.body;
    if (!totalEntries || totalEntries < 1) {
      return res.status(400).json({ error: 'totalEntries must be a positive integer' });
    }
    const checkStmt = db.prepare('SELECT id FROM tournaments WHERE id = ?');
    checkStmt.bind([id]);
    const exists = checkStmt.step();
    checkStmt.free();
    if (!exists) return res.status(404).json({ error: 'Tournament not found' });

    const parsedEntries = parseInt(totalEntries);
    db.run('UPDATE tournaments SET total_entries = ? WHERE id = ?', [parsedEntries, id]);
    await saveDatabase();
    broadcastToAll('tournament-changed', { id: parseInt(id), fields: { total_entries: parsedEntries } });
    res.json({ message: 'Total entries updated' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Exchange rates endpoint ─────────────────────────────────
app.get('/api/exchange-rates', async (req, res) => {
  const cache = await fetchExchangeRates();
  res.json({
    base: 'USD',
    rates: cache.rates,
    currencies: SUPPORTED_CURRENCIES,
    fetchedAt: cache.fetchedAt ? new Date(cache.fetchedAt).toISOString() : null,
    stale: cache.stale
  });
});

// The ECB rates of the days the caller's own records need (docs/catalogues/bankroll-standard 20): each non-USD
// currency they have used, from its first date, as { days: [...], rates: { CUR: [...] } }. Empty for a player who has
// only ever played in USD. The app attaches it to the current rates as on(day) (vite-app/src/utils/fx.js).
app.get('/api/exchange-rates/history', authenticateToken, requireRegistered, (req, res) => {
  try {
    res.set('Cache-Control', 'private, max-age=3600');
    res.json(fxHistory.historyFor(db, req.user.id, require('./lib/analytics').nativeCurrency));
  } catch (error) {
    console.error('[fx]', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Bankrolls ── lib/bankrolls.js; docs/bankrolls.md for the ?bankroll= filter.
// Every registered account's since 2026-12-04 (owner, picks 1-7 and 9 of docs/catalogues/bankroll-standard: the
// Overview, Reports, Locations, several bankrolls, expenses and trips, goals and rules, the CSV import, the tax report);
// a guest has none. Each module still takes the gate as `requireAppAdmin`, so requireBankroll is passed in its place.
// Every query is scoped by req.user.id. The dashboard import and the money cutover keep their owner-only checks, and
// staking (/api/staking) stays the admins'.
const requireBankroll = requireRegistered;
// Logging with no signal (docs/catalogues/bankroll-standard 19): a write the app's queue resends carries an
// X-Client-Ref, and is answered with the first answer instead of running twice (lib/client-ref.js). Before every route
// it covers: results, live updates, cash sessions, expenses and income.
app.use(['/api/tracking', '/api/live-update', '/api/cash-sessions', '/api/bankrolls/transactions'],
  require('./lib/client-ref').middleware({ getDb: () => db, saveDatabase, authenticateToken }));
// Recently deleted (docs/catalogues/bankroll-standard 21; lib/trash.js): results, cash sessions, expenses and moves are
// kept 30 days after a delete and can be put back; a restored result's or session's backer shares follow it again.
const trash = require('./lib/trash');
// Edit history (docs/catalogues/bankroll-standard 22; lib/edit-history.js): each change to a result, cash session or
// expense, field by field, readable on its page.
const editHistory = require('./lib/edit-history');
editHistory.mountRoutes(app, { getDb: () => db, authenticateToken, requireRegistered });
// A session's hands (docs/catalogues/bankroll-standard 16): saved during a cash session, or tagged with an event.
require('./lib/linked-hands').mountRoutes(app, { getDb: () => db, authenticateToken, requireRegistered });
// The monthly bankroll copy by email, for a player who turns it on (docs/catalogues/bankroll-standard 25).
const monthlyExport = require('./lib/monthly-export');
monthlyExport.mountRoutes(app, { getDb: () => db, saveDatabase, authenticateToken, requireRegistered });
trash.mountRoutes(app, { getDb: () => db, saveDatabase, authenticateToken, requireRegistered,
  onRestored: (table, ids) => { if (table === 'tracking_entries' || table === 'cash_sessions') followShares(table, ids); } });
// Who may file a result under a bankroll: whoever may hold one (lib/bankrolls.js resolveEntryBankroll).
const isBankrollReq = (req) => !!req.user && !req.user.isGuest;
bankrolls.mountRoutes(app, { getDb: () => db, saveDatabase, authenticateToken, requireAppAdmin: requireBankroll, currencies: SUPPORTED_CURRENCIES });
// The combined ledger (every lib/ledger-sources/*.js), rules / goals / risk, and CSV import.
// docs/bankrolls.md "The combined ledger".
{
  const deps = { getDb: () => db, saveDatabase, authenticateToken, requireAppAdmin: requireBankroll, currencies: SUPPORTED_CURRENCIES, fetchExchangeRates };
  bankrollLedger.mountRoutes(app, { ...deps, management: bankrollManagement });
  bankrollManagement.mountRoutes(app, deps);
  bankrollImport.mountRoutes(app, deps);
  // The dashboard import (Phase 5), owner only: /api/bankrolls/import/dashboard/*. lib/money-import/routes.js.
  // The base URL is read per request (DASHBOARD_BASE_URL is declared further down this file).
  require('./lib/money-import/routes').mountRoutes(app, { ...deps, requireAppAdmin, getOwnerId: () => HAM_OWNER_ID, getDashboardBaseUrl: () => DASHBOARD_BASE_URL });
}
// ── Cash game sessions (beta, app admins) ── lib/cash-sessions.js. /api/cash-sessions, not /api/cash (the watcher proxy).
cashSessions.mountRoutes(app, {
  getDb: () => db, saveDatabase, authenticateToken, requireAppAdmin, currencies: SUPPORTED_CURRENCIES, getRates: fetchExchangeRates,
  // An edit, end or delete of a session some backer was notified of carries its shares (silently).
  onResultChanged: (id) => followShares('cash_sessions', [id]),
});
// Expenses, income and trips (the bankrolls' gate) — lib/bankroll-transactions.js. After the line above.
bankrollTransactions.mountRoutes(app, { getDb: () => db, saveDatabase, authenticateToken, requireAppAdmin: requireBankroll, currencies: SUPPORTED_CURRENCIES });
// Reports: one fact per result / session / expense with its room, game, stakes, start and length,
// for the dashboard's filters and breakdowns (the bankrolls' gate) — lib/bankroll-reports.js.
require('./lib/bankroll-reports').mountRoutes(app, { getDb: () => db, authenticateToken, requireAppAdmin: requireBankroll, currencies: SUPPORTED_CURRENCIES, fetchExchangeRates });

// ── Tracking endpoints ──────────────────────────────────────

app.get('/api/tracking', authenticateToken, (req, res) => {
  try {
    const bk = bankrolls.filterFromQuery(db, req.user.id, req.query.bankroll, 'te.bankroll_id');
    if (bk.error) return res.status(bk.status).json({ error: bk.error });
    // property: the room, for a venue strip on a series VENUE_MAP does not curate (getVenueInfo).
    // imported: the row came from a CSV import (lib/bankroll-import.js), so Results' reset can say
    // how much imported history it would delete.
    const stmt = db.prepare(`
      SELECT te.*,
             t.event_number, t.event_name, t.date, t.time, t.buyin,
             t.game_variant, t.venue, t.property, t.is_satellite, t.total_entries, t.is_online, t.currency,
             CASE WHEN t.source_pdf = 'bankroll-import' THEN 1 ELSE 0 END AS imported
      FROM tracking_entries te
      JOIN tournaments t ON te.tournament_id = t.id
      WHERE te.user_id = ?${bk.sql}
      ORDER BY t.date DESC, t.time DESC
    `);
    stmt.bind([req.user.id, ...bk.params]);
    const entries = [];
    while (stmt.step()) { entries.push(stmt.getAsObject()); }
    stmt.free();
    // Each result's run from the player's own live updates (lib/run-facts.js; bankroll catalogue 11-13): the level
    // they came in at, where they went out, and the stack before it in big blinds.
    const runs = require('./lib/run-facts').runFacts(db, req.user.id);
    for (const e of entries) Object.assign(e, runs.get(Number(e.tournament_id)) || {});
    res.json(entries);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.post('/api/tracking', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { tournamentId, numEntries, cashed, finishPlace, cashAmount, notes, subtitle } = req.body;
    // A cash has an amount (App improvements 206): cashed with 0 made "In the money 100%" beside "No cashes yet".
    if (cashed && !(Number(cashAmount) > 0)) return res.status(400).json({ error: 'A cash needs the amount cashed' });
    const checkStmt = db.prepare('SELECT id FROM tournaments WHERE id = ?');
    checkStmt.bind([tournamentId]);
    const exists = checkStmt.step();
    checkStmt.free();
    if (!exists) return res.status(400).json({ error: 'Tournament not found' });

    // Upsert: update existing entry if one exists for this user+tournament
    const existStmt = db.prepare('SELECT id, bankroll_id FROM tracking_entries WHERE user_id = ? AND tournament_id = ?');
    existStmt.bind([req.user.id, tournamentId]);
    const existing = existStmt.step() ? existStmt.getAsObject() : null;
    existStmt.free();
    // ifAbsent: the home's To log (one-tap Busted, and the Cashed form it opens) LOGS a result, it
    // never edits one. A result already there (logged on another device, or by the live-update
    // Finish) is a 409 that changes nothing, not an overwrite with a stale guess.
    if (existing && req.body.ifAbsent) {
      return res.status(409).json({ error: 'A result is already logged for this event', entryId: existing.id });
    }
    const bk = bankrolls.resolveEntryBankroll(db, req, req.body.bankrollId, existing ? existing.bankroll_id : undefined, isBankrollReq);
    if (bk.error) return res.status(bk.status).json({ error: bk.error });

    if (existing) {
      db.run(
        'UPDATE tracking_entries SET num_entries = ?, cashed = ?, finish_place = ?, cash_amount = ?, notes = ? WHERE id = ? AND user_id = ?',
        [numEntries || 1, cashed ? 1 : 0, finishPlace || null, cashAmount || 0, notes || null, existing.id, req.user.id]
      );
      if (bk.set) db.run('UPDATE tracking_entries SET bankroll_id = ? WHERE id = ? AND user_id = ?', [bk.value, existing.id, req.user.id]);
      if (subtitle !== undefined) db.run('UPDATE tracking_entries SET subtitle = ? WHERE id = ? AND user_id = ?', [cashSessions.cleanSubtitle(subtitle), existing.id, req.user.id]);
      followShares('tracking_entries', [existing.id]); // a notified result's shares follow it, silently
      await saveDatabase();
      broadcastToBuddies(req.user.id, 'buddy-tracking', { buddyId: req.user.id, username: req.user.username, tournamentId });
      res.json({ message: 'Entry updated' });
    } else {
      db.run(
        'INSERT INTO tracking_entries (user_id, tournament_id, num_entries, cashed, finish_place, cash_amount, notes) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [req.user.id, tournamentId, numEntries || 1, cashed ? 1 : 0, finishPlace || null, cashAmount || 0, notes || null]
      );
      const newId = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
      try { growth.recordOnce(db, req.user.id, 'result_logged'); } catch (e) { console.error('[growth] result_logged:', e.message); }   // growth: first result logged
      if (bk.set) db.run('UPDATE tracking_entries SET bankroll_id = ? WHERE user_id = ? AND tournament_id = ?', [bk.value, req.user.id, tournamentId]);
      if (subtitle !== undefined) db.run('UPDATE tracking_entries SET subtitle = ? WHERE id = ? AND user_id = ?', [cashSessions.cleanSubtitle(subtitle), newId, req.user.id]);
      await saveDatabase();
      broadcastToBuddies(req.user.id, 'buddy-tracking', { buddyId: req.user.id, username: req.user.username, tournamentId });
      res.status(201).json({ message: 'Entry tracked', id: newId });
    }
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.put('/api/tracking/:entryId', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { entryId } = req.params;
    const { numEntries, cashed, finishPlace, cashAmount, notes, subtitle } = req.body;
    if (cashed && !(Number(cashAmount) > 0)) return res.status(400).json({ error: 'A cash needs the amount cashed' });
    const checkStmt = db.prepare('SELECT id, bankroll_id FROM tracking_entries WHERE id = ? AND user_id = ?');
    checkStmt.bind([entryId, req.user.id]);
    const owned = checkStmt.step() ? checkStmt.getAsObject() : null;
    checkStmt.free();
    if (!owned) return res.status(404).json({ error: 'Entry not found' });
    const bk = bankrolls.resolveEntryBankroll(db, req, req.body.bankrollId, owned.bankroll_id, isBankrollReq);
    if (bk.error) return res.status(bk.status).json({ error: bk.error });

    // Edit history (lib/edit-history.js): the row before, and what changed after the writes below.
    const before = editHistory.snapshot(db, req.user.id, 'tracking_entries', entryId);
    db.run(
      'UPDATE tracking_entries SET num_entries = ?, cashed = ?, finish_place = ?, cash_amount = ?, notes = ? WHERE id = ? AND user_id = ?',
      [numEntries || 1, cashed ? 1 : 0, finishPlace || null, cashAmount || 0, notes || null, entryId, req.user.id]
    );
    if (bk.set) db.run('UPDATE tracking_entries SET bankroll_id = ? WHERE id = ? AND user_id = ?', [bk.value, entryId, req.user.id]);
    if (subtitle !== undefined) db.run('UPDATE tracking_entries SET subtitle = ? WHERE id = ? AND user_id = ?', [cashSessions.cleanSubtitle(subtitle), entryId, req.user.id]);
    editHistory.record(db, req.user.id, 'tracking_entries', entryId, before);
    followShares('tracking_entries', [owned.id]); // a notified result's shares follow it, silently
    await saveDatabase();
    res.json({ message: 'Entry updated' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.delete('/api/tracking/:entryId', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { entryId } = req.params;
    // Kept 30 days in Recently deleted (lib/trash.js), named by its event.
    const ev = db.exec('SELECT t.event_name, t.date FROM tracking_entries te JOIN tournaments t ON t.id = te.tournament_id WHERE te.id = ? AND te.user_id = ?', [entryId, req.user.id]);
    const evRow = ev.length && ev[0].values.length ? ev[0].values[0] : null;
    trash.keep(db, req.user.id, 'result', evRow ? `${evRow[0] || 'Result'} · ${evRow[1] || ''}`.replace(/ · $/, '') : 'Result',
      [{ table: 'tracking_entries', where: 'id = ? AND user_id = ?', params: [entryId, req.user.id] }]);
    db.run('DELETE FROM tracking_entries WHERE id = ? AND user_id = ?', [entryId, req.user.id]);
    // Only when a row of the caller's went: its notified shares are voided (nobody is told).
    if (db.getRowsModified() > 0) followShares('tracking_entries', [entryId]);
    await saveDatabase();
    res.json({ message: 'Entry removed' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Bulk-delete the caller's results — Results' "Delete results" (components/ResetResults.jsx),
// behind a typed confirmation. It used to sit on the home and wipe every result in every
// bankroll, imported history included, after one inline confirm; now it is always SCOPED:
//   ?bankroll=main|<id>   that bankroll's results (the shared filter, lib/bankrolls.js: 404 for a
//                         bankroll that is not the caller's)
//   ?all=true             every bankroll's — only when asked for in so many words
// Neither (or ?bankroll=all without all=true) is a 400 and deletes nothing.
//   ?expect=<n>           the count the confirmation showed ("type DELETE 214 RESULTS"). When the
//                         scope now holds a different number (a result logged on another device
//                         meanwhile) it is a 409 with the current count, and nothing is deleted.
// Cash sessions, expenses, deposits and transfers are other tables and are never touched.
// Returns { count, scope } because the client reports how many were deleted.
app.delete('/api/tracking', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const q = req.query || {};
    const all = q.all === 'true' || q.all === '1';
    const raw = q.bankroll;
    const scoped = raw !== undefined && raw !== '' && raw !== bankrolls.ALL;
    if (all && scoped) return res.status(400).json({ error: 'Pass a bankroll or all=true, not both' });
    if (!all && !scoped) {
      return res.status(400).json({ error: 'Say which results to delete: ?bankroll=main or a bankroll id, or ?all=true for every bankroll' });
    }
    const bk = all ? { sql: '', params: [] } : bankrolls.filterFromQuery(db, req.user.id, raw, 'te.bankroll_id');
    if (bk.error) return res.status(bk.status).json({ error: bk.error });
    const scope = all ? 'all' : (bk.ref.kind === bankrolls.MAIN ? bankrolls.MAIN : String(bk.ref.id));

    // The results the confirmation counted are the ones GET /api/tracking lists: joined to their
    // event, so a result whose event row is gone (old migrations deleted tournaments without their
    // results) is neither counted nor deleted here. Counting it made ?expect= disagree with the
    // phrase the user typed, and every reset was then a 409 for good.
    const visibleRows = `SELECT te.id FROM tracking_entries te JOIN tournaments t ON te.tournament_id = t.id
      WHERE te.user_id = ?${bk.sql}`;
    const countStmt = db.prepare(`SELECT COUNT(*) AS n FROM (${visibleRows})`);
    countStmt.bind([req.user.id, ...bk.params]);
    countStmt.step();
    const count = countStmt.getAsObject().n || 0;
    countStmt.free();

    if (q.expect !== undefined) {
      const want = Number(q.expect);
      if (!/^\d{1,9}$/.test(String(q.expect)) || !Number.isInteger(want)) return res.status(400).json({ error: 'expect must be a whole number' });
      if (want !== count) {
        return res.status(409).json({ error: `There are now ${count} result${count === 1 ? '' : 's'} to delete, not ${want}. Nothing was deleted.`, count, scope });
      }
    }

    // Only touch the DB when there is something to remove, so a no-op reset
    // does not rewrite the database file.
    if (count > 0) {
      // The ids first: a deleted result some backer was notified of voids its shares (silently).
      const goneStmt = db.prepare(visibleRows);
      const gone = [];
      goneStmt.bind([req.user.id, ...bk.params]);
      while (goneStmt.step()) gone.push(goneStmt.getAsObject().id);
      goneStmt.free();
      // The whole reset is one item in Recently deleted (lib/trash.js): put back together, or not at all.
      trash.keep(db, req.user.id, 'results', `${count} result${count === 1 ? '' : 's'} (${all ? 'every bankroll' : scope === bankrolls.MAIN ? 'Main' : 'one bankroll'})`,
        [{ table: 'tracking_entries', where: `user_id = ? AND id IN (${visibleRows})`, params: [req.user.id, req.user.id, ...bk.params] }]);
      db.run(`DELETE FROM tracking_entries WHERE user_id = ? AND id IN (${visibleRows})`, [req.user.id, req.user.id, ...bk.params]);
      followShares('tracking_entries', gone);
      await saveDatabase();
    }
    res.json({ message: 'Results deleted', count, scope });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Results analytics (BETA): breakdowns, variance and "where the edge is", from the
// caller's own results. Every registered account's since 2026-12-04 (the bankrolls' gate). The math is lib/analytics.js.
//   ?currency=EUR  display currency (default USD; anything unsupported → USD)
//   ?bankroll=<id> reserved for multiple bankrolls: a no-op until tracking_entries
//                  carries bankroll_id (te.* below picks it up when it does).
//   ?from=&to=     YYYY-MM-DD, both or neither: adds `window`, the events dated in that
//                  span (inclusive) set against the whole history — the home's
//                  signal-or-noise line (lib/analytics.js windowStats). &venue= narrows
//                  the window (not the history) to one series title.
app.get('/api/analytics', authenticateToken, requireBankroll, async (req, res) => {
  try {
    const DAY = /^\d{4}-\d{2}-\d{2}$/;
    const from = req.query.from, to = req.query.to;
    let win = null;
    if (from !== undefined || to !== undefined) {
      if (typeof from !== 'string' || typeof to !== 'string' || !DAY.test(from) || !DAY.test(to)) {
        return res.status(400).json({ error: 'from and to must both be YYYY-MM-DD' });
      }
      if (from > to) return res.status(400).json({ error: 'from is after to' });
      const venue = typeof req.query.venue === 'string' ? req.query.venue.trim().slice(0, 200) : '';
      win = { from, to, venue: venue || null };
    } else if (req.query.venue !== undefined) {
      return res.status(400).json({ error: 'venue needs from and to' });
    }
    const stmt = db.prepare(`
      SELECT te.*, t.event_name, t.date, t.time, t.buyin, t.game_variant, t.venue,
             t.property, t.total_entries, t.is_online, t.site, t.currency
      FROM tracking_entries te
      JOIN tournaments t ON te.tournament_id = t.id
      WHERE te.user_id = ?
    `);
    stmt.bind([req.user.id]);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    // Each result's run (lib/run-facts.js), for the splits by structure (bankroll catalogue 12).
    const runs = require('./lib/run-facts').runFacts(db, req.user.id);
    for (const r of rows) Object.assign(r, runs.get(Number(r.tournament_id)) || {});
    const cur = String(req.query.currency || 'USD').toUpperCase();
    const currency = SUPPORTED_CURRENCIES.includes(cur) ? cur : 'USD';
    const { rates } = await fetchExchangeRates(); // cached 6 h; falls back to fixed rates offline
    res.json(require('./lib/analytics').computeAnalytics(rows, { currency, rates, bankroll: req.query.bankroll, window: win }));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Tax-ready year-end report (every registered account's since 2026-12-04, the bankrolls' gate) ─────
// The caller's tracking rows with what a session log needs that GET /api/tracking leaves out: the
// room (property), online flag + site, and the room's city/state from the PokerAtlas directory
// (else the venue's region from venue_coords). All years: the client picks the year and does the
// math (vite-app/src/utils/tax-report.js). te.* carries bankroll_id once that column exists.
/** A player's results as the tax report reads them (also the preparer link's, Features 19). */
function taxEntriesFor(userId) {
    const stmt = db.prepare(`
      SELECT te.*,
             t.event_number, t.event_name, t.date, t.time, t.buyin, t.game_variant,
             t.venue, t.property, t.is_online, t.site, vc.region,
             t.currency   -- the event's own when it names one (bankroll catalogue 23: never the venue's alone)
      FROM tracking_entries te
      JOIN tournaments t ON te.tournament_id = t.id
      LEFT JOIN venue_coords vc ON vc.venue = t.venue
      WHERE te.user_id = ?
      ORDER BY t.date, t.time
    `);
    stmt.bind([userId]);
    const dir = getVenueDirectory();
    const entries = [];
    while (stmt.step()) {
      const row = stmt.getAsObject();
      const stop = dir.wsopStop(row.venue);
      const room = row.property || (stop && stop.property) || null;
      const hit = !row.is_online && room ? dir.lookup(room, row.venue) : null;
      entries.push({
        ...row,
        property: room,
        city_state: row.is_online ? null : ((hit && hit.cityState) || (stop && stop.location) || null),
        country: (stop && stop.country) || null,
      });
    }
    stmt.free();
    return entries;
}
app.get('/api/tax-report/entries', authenticateToken, requireBankroll, (req, res) => {
  try {
    res.json({ entries: taxEntriesFor(req.user.id) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Live Updates ──────────────────────────────────────────

app.post('/api/live-update', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { tournamentId, stack, sb, bb, bbAnte, isRegClosed, bubble, isItm, lockedAmount, isFinalTable, placesLeft, firstPlacePrize, isDeal, dealPlace, dealPayout, isBusted, totalEntries, isBagged, bagDay, playStartedAt } = req.body;
    if (!tournamentId) return res.status(400).json({ error: 'Tournament is required' });
    // Table and seat (Features 12): kept with the run. A post that does not say carries the last pair on.
    const cleanTable = (v) => (v == null || v === '' ? null : String(v).replace(/[^A-Za-z0-9-]/g, '').slice(0, 8) || null);
    const cleanSeat = (v) => { const n = Math.round(Number(v)); return n >= 1 && n <= 12 ? n : null; };
    let tableNo = req.body.tableNo !== undefined ? cleanTable(req.body.tableNo) : undefined;
    let seatNo = req.body.seatNo !== undefined ? cleanSeat(req.body.seatNo) : undefined;
    if (tableNo === undefined && seatNo === undefined) {
      try {
        const prev = db.exec('SELECT table_no, seat_no FROM live_updates WHERE user_id = ? AND tournament_id = ? ORDER BY id DESC LIMIT 1', [req.user.id, Number(tournamentId)]);
        if (prev.length && prev[0].values.length) { tableNo = prev[0].values[0][0]; seatNo = prev[0].values[0][1]; }
      } catch (_) { /* no columns on an old DB */ }
    }
    tableNo = tableNo === undefined ? null : tableNo;
    seatNo = seatNo === undefined ? null : seatNo;
    if (!isBusted && (!stack || stack < 0)) return res.status(400).json({ error: 'Stack is required' });
    // { at? }: when the update was made (2026-12-04). An update made with no signal is sent later by the app's queue
    // (vite-app/src/utils/write-queue.js) and keeps its own time: within the last two days, never ahead of now.
    let madeAt = null;
    if (req.body.at !== undefined && req.body.at !== null) {
      const t = Date.parse(String(req.body.at));
      if (!Number.isFinite(t)) return res.status(400).json({ error: 'at must be a date and time' });
      if (t < Date.now() - 2 * 864e5) return res.status(400).json({ error: 'That update is more than two days old' });
      madeAt = new Date(Math.min(t, Date.now())).toISOString().replace('T', ' ').slice(0, 19);
    }

    const checkStmt = db.prepare('SELECT id FROM tournaments WHERE id = ?');
    checkStmt.bind([tournamentId]);
    const exists = checkStmt.step();
    checkStmt.free();
    if (!exists) return res.status(400).json({ error: 'Tournament not found' });

    const schedCheck = db.prepare('SELECT id FROM user_schedules WHERE user_id = ? AND tournament_id = ?');
    schedCheck.bind([req.user.id, tournamentId]);
    const inSchedule = schedCheck.step();
    schedCheck.free();
    if (!inSchedule) return res.status(400).json({ error: 'Tournament not in your schedule' });

    db.run(
      `INSERT INTO live_updates (user_id, tournament_id, update_text, stack, sb, bb, bb_ante, is_reg_closed, bubble, is_itm, locked_amount, is_final_table, places_left, first_place_prize, is_deal, deal_place, deal_payout, is_busted, total_entries, is_bagged, bag_day, play_started_at, table_no, seat_no, created_at, level)
       VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?)`,
      [req.user.id, tournamentId,
       Math.round(Number(stack)) || 0,
       sb ? Math.round(Number(sb)) : null,
       bb ? Math.round(Number(bb)) : null,
       bbAnte ? Math.round(Number(bbAnte)) : null,
       isRegClosed ? 1 : 0,
       isRegClosed && !isItm && bubble ? Math.round(Number(bubble)) : null,
       isItm ? 1 : 0,
       isItm && lockedAmount ? Math.round(Number(lockedAmount)) : null,
       isFinalTable ? 1 : 0,
       isFinalTable && placesLeft ? Math.round(Number(placesLeft)) : null,
       isFinalTable && firstPlacePrize ? Math.round(Number(firstPlacePrize)) : null,
       isDeal ? 1 : 0,
       isDeal && dealPlace ? Math.round(Number(dealPlace)) : null,
       isDeal && dealPayout ? Math.round(Number(dealPayout)) : null,
       isBusted ? 1 : 0,
       totalEntries ? Math.round(Number(totalEntries)) : null,
       isBagged ? 1 : 0,
       isBagged && bagDay ? Math.round(Number(bagDay)) : null,
       playStartedAt || null,
       // A bust ends the seat; a bag keeps it as the next day's (Features 12).
       isBusted ? null : tableNo, isBusted ? null : seatNo,
       madeAt,
       // The room's clock level the app saw (1 to 200), else none.
       (Number.isInteger(Number(req.body.level)) && Number(req.body.level) >= 1 && Number(req.body.level) <= 200) ? Number(req.body.level) : null]
    );
    await saveDatabase();

    // SSE: broadcast to buddies
    const tStmt = db.prepare('SELECT event_name, venue FROM tournaments WHERE id = ?');
    tStmt.bind([tournamentId]);
    const tInfo = tStmt.step() ? tStmt.getAsObject() : {};
    tStmt.free();
    broadcastToBuddies(req.user.id, 'buddy-live-update', {
      buddyId: req.user.id,
      username: req.user.username,
      tournamentId,
      eventName: tInfo.event_name || null,
      venue: tInfo.venue || null,
      stack: Math.round(Number(stack)) || 0,
      sb: sb ? Math.round(Number(sb)) : null,
      bb: bb ? Math.round(Number(bb)) : null,
      bbAnte: bbAnte ? Math.round(Number(bbAnte)) : null,
      isItm: !!isItm, isRegClosed: !!isRegClosed,
      bubble: isRegClosed && !isItm && bubble ? Math.round(Number(bubble)) : null,
      lockedAmount: isItm && lockedAmount ? Math.round(Number(lockedAmount)) : null,
      isFinalTable: !!isFinalTable,
      placesLeft: isFinalTable && placesLeft ? Math.round(Number(placesLeft)) : null,
      firstPlacePrize: isFinalTable && firstPlacePrize ? Math.round(Number(firstPlacePrize)) : null,
      isDeal: !!isDeal,
      dealPlace: isDeal && dealPlace ? Math.round(Number(dealPlace)) : null,
      dealPayout: isDeal && dealPayout ? Math.round(Number(dealPayout)) : null,
      isBusted: !!isBusted,
      totalEntries: totalEntries ? Math.round(Number(totalEntries)) : null,
      isBagged: !!isBagged,
      bagDay: isBagged && bagDay ? Math.round(Number(bagDay)) : null,
      playStartedAt: playStartedAt || null,
      // Where they sit, only while the run is live (Features 12): never on a shared schedule link.
      tableNo: isBusted ? null : tableNo, seatNo: isBusted ? null : seatNo,
      updatedAt: new Date().toISOString()
    });
    // A connection's bust or bag reaches the phones of those who asked for it (Features 39; off by default).
    if (isBusted || isBagged) {
      const what = isBusted ? 'busted' : (bagDay ? `bagged for Day ${Math.round(Number(bagDay))}` : 'bagged');
      for (const b of getBuddyIds(req.user.id)) {
        features.push.send(b, 'friends', { title: `${req.user.username} ${what}`, body: tInfo.event_name || '', url: '/#/social', ref: `lu:${req.user.id}:${tournamentId}:${isBusted ? 'b' : 'g'}` }).catch(() => {});
      }
    }

    // SSE: broadcast to user's groups
    const userGroups = getUserGroupIds(req.user.id);
    for (const gid of userGroups) {
      broadcastToGroup(gid, 'group-live-update', {
        groupId: gid,
        userId: req.user.id,
        username: req.user.username,
        tournamentId,
        eventName: tInfo.event_name || null,
        venue: tInfo.venue || null,
        stack: Math.round(Number(stack)) || 0,
        isItm: !!isItm, isBusted: !!isBusted, isBagged: !!isBagged,
        isFinalTable: !!isFinalTable,
        updatedAt: new Date().toISOString()
      }, req.user.id);
    }

    res.status(201).json({ message: 'Update posted' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

app.get('/api/live-updates/active', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare(`
      SELECT lu.id, lu.tournament_id, lu.stack, lu.sb, lu.bb, lu.bb_ante,
             lu.is_reg_closed, lu.bubble, lu.is_itm, lu.locked_amount,
             lu.is_final_table, lu.places_left, lu.first_place_prize,
             lu.is_deal, lu.deal_place, lu.deal_payout, lu.is_busted,
             lu.total_entries, lu.is_bagged, lu.bag_day, lu.play_started_at,
             lu.table_no, lu.seat_no,
             lu.created_at, t.event_name, t.venue, t.date,
             (SELECT COUNT(*) FROM live_updates b WHERE b.user_id = lu.user_id AND b.tournament_id = lu.tournament_id AND b.is_busted = 1) AS bust_count,
             -- The event's bag history: the latest update alone forgets a Day 1 bag once Day 2
             -- brings a bust, and the home's plans ("If bust #12" vs "If bag #12") turn on it.
             (SELECT COUNT(*) FROM live_updates b WHERE b.user_id = lu.user_id AND b.tournament_id = lu.tournament_id AND b.is_bagged = 1) AS bag_count
      FROM live_updates lu
      JOIN tournaments t ON lu.tournament_id = t.id
      WHERE lu.user_id = ?
        AND lu.id IN (
          SELECT MAX(id) FROM live_updates WHERE user_id = ? GROUP BY tournament_id
        )
      ORDER BY lu.created_at DESC
    `);
    stmt.bind([req.user.id, req.user.id]);
    const results = [];
    while (stmt.step()) results.push(stmt.getAsObject());
    stmt.free();
    res.json(results);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

app.delete('/api/live-update/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const id = Number(req.params.id);
    // The row, or a 404: it answered 200 "Update removed" for an id that matched nothing (App improvements 112).
    const fStmt = db.prepare('SELECT tournament_id FROM live_updates WHERE id = ? AND user_id = ?');
    fStmt.bind([id, req.user.id]);
    const found = fStmt.step() ? fStmt.getAsObject() : null;
    fStmt.free();
    if (!found) return res.status(404).json({ error: 'No such update' });
    // ?all=1 (Undo start): every update of that event for this player, not only the latest.
    if (req.query.all === '1') db.run('DELETE FROM live_updates WHERE tournament_id = ? AND user_id = ?', [found.tournament_id, req.user.id]);
    else db.run('DELETE FROM live_updates WHERE id = ? AND user_id = ?', [id, req.user.id]);
    await saveDatabase();
    // Buddies and groups hear "cleared" only when nothing is left of that event; else the latest that is.
    const lStmt = db.prepare(`SELECT lu.*, t.event_name, t.venue FROM live_updates lu LEFT JOIN tournaments t ON t.id = lu.tournament_id
      WHERE lu.tournament_id = ? AND lu.user_id = ? ORDER BY lu.created_at DESC, lu.id DESC LIMIT 1`);
    lStmt.bind([found.tournament_id, req.user.id]);
    const left = lStmt.step() ? lStmt.getAsObject() : null;
    lStmt.free();
    const n = (v) => (v == null || v === '' ? null : Math.round(Number(v)) || null);
    const latest = left ? {
      tournamentId: left.tournament_id, eventName: left.event_name || null, venue: left.venue || null,
      stack: Math.round(Number(left.stack)) || 0, sb: n(left.sb), bb: n(left.bb), bbAnte: n(left.bb_ante),
      isItm: !!left.is_itm, isRegClosed: !!left.is_reg_closed, isBusted: !!left.is_busted, isBagged: !!left.is_bagged,
      bagDay: n(left.bag_day), totalEntries: n(left.total_entries), playStartedAt: left.play_started_at || null,
      updatedAt: left.created_at || new Date().toISOString(),
    } : { cleared: true, tournamentId: found.tournament_id };
    broadcastToBuddies(req.user.id, 'buddy-live-update', { buddyId: req.user.id, username: req.user.username, ...latest });

    // SSE: broadcast to user's groups
    const userGroups = getUserGroupIds(req.user.id);
    for (const gid of userGroups) {
      broadcastToGroup(gid, 'group-live-update', {
        groupId: gid, userId: req.user.id, username: req.user.username, ...latest
      }, req.user.id);
    }

    res.json({ message: 'Update removed', left: left ? 1 : 0 });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Fetch all update history for a tournament (for stack graph overlay)
app.get('/api/live-updates/history/:tournamentId', authenticateToken, (req, res) => {
  try {
    const tournamentId = Number(req.params.tournamentId);
    if (!tournamentId) return res.status(400).json({ error: 'Invalid tournament ID' });

    const stmt = db.prepare(`
      SELECT stack, sb, bb, bb_ante, total_entries, places_left,
             is_itm, is_final_table, is_busted, created_at
      FROM live_updates
      WHERE user_id = ? AND tournament_id = ?
      ORDER BY created_at ASC
    `);
    stmt.bind([req.user.id, tournamentId]);
    const results = [];
    while (stmt.step()) results.push(stmt.getAsObject());
    stmt.free();
    res.json(results);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// ── Staking System ────────────────────────────────────────────

// Rate limiter for staking (slightly more generous than auth)
const stakingLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many staking requests, please try again later.' },
});

// Standing-% agreements (docs/bankroll-merge.md §6.10). Phase 2 mounts the parity route and "New
// link" only; lib/staking/standing-routes.js. Under the /api/staking admin gate above.
require('./lib/staking/standing-routes').mountRoutes(app, {
  getDb: () => db, saveDatabase, authenticateToken, requireAppAdmin, requireRegistered, limiter: stakingLimiter,
  getOwnerId: () => HAM_OWNER_ID,
  notifySettle,
  // The Notify tap (POST /api/staking/standing/notify): a non-USD result converts at these rates,
  // and a recorded share is told to its backer through the gated senders below (lib/staking/notify.js
  // calls this only where delivery is on; the senders check the gate again).
  getRates: fetchExchangeRates,
  deliverShare: async ({ token, sms, messages }) => {
    const push = await sendBackerPush(token, messages.title, messages.body, `/b/${token}`);
    const text = sms ? await sendBackerSms(sms, messages.sms) : 'none';
    return { push, sms: text };
  },
});

// The owner API (docs/bankroll-merge.md §11; lib/owner-api): what the dashboard app reads and
// writes once this app owns the money, behind LEDGER_TOKEN (never a cookie). Off until the token is
// set on both Render services; the boot line says which.
const ledgerSourcesLoaded = require('./lib/bankroll-ledger').loadSources();
ownerApi.mountRoutes(app, {
  getDb: () => db, saveDatabase, getOwnerId: () => HAM_OWNER_ID, getRates: fetchExchangeRates,
  loaded: ledgerSourcesLoaded, followShares,
});
// Standing payouts (Phase 14, lib/staking/payouts.js): the player's own, under the /api/staking gate.
standingPayouts.mountRoutes(app, { getDb: () => db, saveDatabase, authenticateToken, requireAppAdmin, requireRegistered, limiter: stakingLimiter, todayET: () => backerSurface.todayET() });
// Money homes (Phase 10, lib/money-homes.js): the fund's target and pace, "Where's the money", the tax
// set-aside rate, for the bankroll dashboard and the tax report. The signed-in player's own (the bankrolls' gate).
moneyHomes.mountRoutes(app, {
  getDb: () => db, saveDatabase, authenticateToken, requireAppAdmin: requireBankroll, getRates: fetchExchangeRates,
  loaded: ledgerSourcesLoaded, todayET: () => backerSurface.todayET(),
});
console.log(ownerApi.checkLedgerToken('x').why === 'unset'
  ? '[owner-api] /api/owner/* is OFF: LEDGER_TOKEN is not set (the dashboard app cannot read the money or log a session here)'
  : '[owner-api] /api/owner/* is open to LEDGER_TOKEN holders');

// ── Staking Series CRUD ──────────────────────────────────────

// List user's staking series
app.get('/api/staking/series', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare('SELECT * FROM staking_series WHERE user_id = ? ORDER BY start_date DESC');
    stmt.bind([req.user.id]);
    const series = [];
    while (stmt.step()) series.push(stmt.getAsObject());
    stmt.free();
    res.json(series);
  } catch (error) {
    console.error('Staking series list error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// staking_series.bankroll_id (docs/bankroll-merge.md §4.2, §10 item 7): the bankroll a paid
// settlement posts to. undefined = leave it alone; null, '' or 'main' = Main (NULL); otherwise one of
// the caller's own bankrolls. -> { set, value } | { status, error }
function stakingSeriesBankroll(raw, userId) {
  if (raw === undefined) return { set: false };
  if (raw === null || raw === '' || raw === 'main') return { set: true, value: null };
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) return { status: 400, error: 'bankrollId must be "main" or a bankroll id' };
  const s = db.prepare('SELECT id FROM bankrolls WHERE id = ? AND user_id = ?');
  let found = false;
  try { s.bind([id, userId]); found = s.step(); } finally { s.free(); }
  if (!found) return { status: 404, error: 'Bankroll not found' };
  return { set: true, value: id };
}

// Create staking series
app.post('/api/staking/series', authenticateToken, requireRegistered, stakingLimiter, async (req, res) => {
  try {
    const { name, venue, startDate, endDate, currency, currencyConversionMethod } = req.body;
    const bankrollRef = stakingSeriesBankroll(req.body.bankrollId, req.user.id);
    if (bankrollRef.error) return res.status(bankrollRef.status).json({ error: bankrollRef.error });
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Series name is required' });
    }

    const validCurrencies = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CNY', 'JPY', 'CHF', 'SEK', 'NOK', 'DKK', 'MXN', 'BRL'];
    const cur = currency || 'USD';
    if (!validCurrencies.includes(cur)) {
      return res.status(400).json({ error: 'Invalid currency' });
    }

    const validMethods = ['at_buyin', 'at_cash', 'at_settlement'];
    const method = currencyConversionMethod || 'at_cash';
    if (!validMethods.includes(method)) {
      return res.status(400).json({ error: 'Invalid currency conversion method' });
    }

    db.run(
      `INSERT INTO staking_series (user_id, name, venue, start_date, end_date, currency, currency_conversion_method, bankroll_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [req.user.id, name.trim(), venue || null, startDate || null, endDate || null, cur, method, bankrollRef.set ? bankrollRef.value : null]
    );

    const idStmt = db.prepare('SELECT last_insert_rowid() as id');
    idStmt.step();
    const { id } = idStmt.getAsObject();
    idStmt.free();

    await saveDatabase();
    res.status(201).json({ message: 'Series created', id });
  } catch (error) {
    console.error('Create staking series error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Update staking series
app.put('/api/staking/series/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, venue, startDate, endDate, currency, currencyConversionMethod, status } = req.body;

    // Verify ownership
    const chk = db.prepare('SELECT id, status, currency FROM staking_series WHERE id = ? AND user_id = ?');
    chk.bind([id, req.user.id]);
    const current = chk.step() ? chk.getAsObject() : null;
    chk.free();
    if (!current) return res.status(404).json({ error: 'Series not found' });

    const validStatuses = ['pre', 'active', 'settled'];
    if (status && !validStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    // Settling is POST /settle, which computes and stores the sheet (docs/bankroll-merge.md §10);
    // a bare status flip would leave a settled series with no rows. Reopening a settled series is
    // refused while a payment is marked, and otherwise drops its stored rows.
    if (status === 'settled' && current.status !== 'settled') {
      return res.status(400).json({ error: 'Finalize the settlement to settle a series' });
    }
    if (current.status === 'settled' && currency && currency !== current.currency) {
      return res.status(409).json({ error: 'A settled series keeps its currency: its settlement is in it' });
    }
    const bankrollRef = stakingSeriesBankroll(req.body.bankrollId, req.user.id);
    if (bankrollRef.error) return res.status(bankrollRef.status).json({ error: bankrollRef.error });
    if (current.status === 'settled' && status && status !== 'settled') {
      const r = stakingSettlement.reopenSeries(db, current.id);
      if (r.error) return res.status(r.status).json({ error: r.error });
    }
    if (bankrollRef.set) db.run('UPDATE staking_series SET bankroll_id = ? WHERE id = ? AND user_id = ?', [bankrollRef.value, id, req.user.id]);

    db.run(
      `UPDATE staking_series SET name = COALESCE(?, name), venue = COALESCE(?, venue),
       start_date = COALESCE(?, start_date), end_date = COALESCE(?, end_date),
       currency = COALESCE(?, currency), currency_conversion_method = COALESCE(?, currency_conversion_method),
       status = COALESCE(?, status) WHERE id = ? AND user_id = ?`,
      [name || null, venue || null, startDate || null, endDate || null,
       currency || null, currencyConversionMethod || null, status || null, id, req.user.id]
    );

    await saveDatabase();
    res.json({ message: 'Series updated' });
  } catch (error) {
    console.error('Update staking series error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Delete staking series (cascades: agreements, overrides, event status, settlements, tokens)
app.delete('/api/staking/series/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;

    // Verify ownership
    const chk = db.prepare('SELECT id FROM staking_series WHERE id = ? AND user_id = ?');
    chk.bind([id, req.user.id]);
    const owns = chk.step();
    chk.free();
    if (!owns) return res.status(404).json({ error: 'Series not found' });

    // Deleting a series deletes everything under it. Get all agreement IDs for this series
    const agStmt = db.prepare('SELECT id FROM backer_agreements WHERE series_id = ?');
    agStmt.bind([id]);
    const agIds = [];
    while (agStmt.step()) agIds.push(agStmt.getAsObject().id);
    agStmt.free();

    for (const agId of agIds) {
      db.run('DELETE FROM backer_tokens WHERE agreement_id = ?', [agId]);
      db.run('DELETE FROM backer_event_overrides WHERE agreement_id = ?', [agId]);
      db.run('DELETE FROM backer_event_status WHERE agreement_id = ?', [agId]);
    }
    db.run('DELETE FROM backer_agreements WHERE series_id = ?', [id]);
    db.run('DELETE FROM backer_settlements WHERE series_id = ?', [id]);
    db.run('DELETE FROM staking_series WHERE id = ? AND user_id = ?', [id, req.user.id]);

    await saveDatabase();
    res.json({ message: 'Series deleted' });
  } catch (error) {
    console.error('Delete staking series error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Backers CRUD ─────────────────────────────────────────────

// List user's backers
app.get('/api/staking/backers', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare(
      `SELECT b.*, u.username AS app_username
       FROM backers b
       LEFT JOIN users u ON b.app_user_id = u.id
       WHERE b.user_id = ?
       ORDER BY b.name`
    );
    stmt.bind([req.user.id]);
    const backers = [];
    while (stmt.step()) backers.push(stmt.getAsObject());
    stmt.free();
    res.json(backers);
  } catch (error) {
    console.error('List backers error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Create backer profile
app.post('/api/staking/backers', authenticateToken, requireRegistered, stakingLimiter, async (req, res) => {
  try {
    const { name, email, phone, notes, appUsername } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Backer name is required' });
    }

    // An appUsername links the backer to that app account
    let appUserId = null;
    if (appUsername) {
      const uStmt = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)');
      uStmt.bind([appUsername]);
      if (uStmt.step()) appUserId = uStmt.getAsObject().id;
      uStmt.free();
      if (!appUserId) {
        return res.status(404).json({ error: `App user "${appUsername}" not found` });
      }
    }

    db.run(
      'INSERT INTO backers (user_id, name, email, phone, notes, app_user_id) VALUES (?, ?, ?, ?, ?, ?)',
      [req.user.id, name.trim(), email || null, phone || null, notes || null, appUserId]
    );

    const idStmt = db.prepare('SELECT last_insert_rowid() as id');
    idStmt.step();
    const { id } = idStmt.getAsObject();
    idStmt.free();

    await saveDatabase();
    res.status(201).json({ message: 'Backer created', id });
  } catch (error) {
    console.error('Create backer error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Update backer profile
app.put('/api/staking/backers/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, email, phone, notes, appUsername } = req.body;

    const chk = db.prepare('SELECT id FROM backers WHERE id = ? AND user_id = ?');
    chk.bind([id, req.user.id]);
    const owns = chk.step();
    chk.free();
    if (!owns) return res.status(404).json({ error: 'Backer not found' });

    let appUserId = undefined; // undefined = don't update
    if (appUsername !== undefined) {
      if (appUsername) {
        const uStmt = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)');
        uStmt.bind([appUsername]);
        if (uStmt.step()) appUserId = uStmt.getAsObject().id;
        uStmt.free();
        if (!appUserId) return res.status(404).json({ error: `App user "${appUsername}" not found` });
      } else {
        appUserId = null; // Explicitly unlink
      }
    }

    db.run(
      `UPDATE backers SET name = COALESCE(?, name), email = COALESCE(?, email),
       phone = COALESCE(?, phone), notes = COALESCE(?, notes)
       ${appUserId !== undefined ? ', app_user_id = ?' : ''}
       WHERE id = ? AND user_id = ?`,
      appUserId !== undefined
        ? [name || null, email || null, phone || null, notes || null, appUserId, id, req.user.id]
        : [name || null, email || null, phone || null, notes || null, id, req.user.id]
    );

    await saveDatabase();
    res.json({ message: 'Backer updated' });
  } catch (error) {
    console.error('Update backer error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Delete backer profile
// Refused while the backer has active agreements (deactivate them first)
app.delete('/api/staking/backers/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;

    const chk = db.prepare('SELECT id FROM backers WHERE id = ? AND user_id = ?');
    chk.bind([id, req.user.id]);
    const owns = chk.step();
    chk.free();
    if (!owns) return res.status(404).json({ error: 'Backer not found' });

    // Check for active agreements
    const agChk = db.prepare('SELECT COUNT(*) as cnt FROM backer_agreements WHERE backer_id = ? AND is_active = 1');
    agChk.bind([id]);
    agChk.step();
    const { cnt } = agChk.getAsObject();
    agChk.free();
    if (cnt > 0) {
      return res.status(400).json({ error: 'Cannot delete backer with active agreements. Deactivate agreements first.' });
    }

    db.run('DELETE FROM backers WHERE id = ? AND user_id = ?', [id, req.user.id]);
    await saveDatabase();
    res.json({ message: 'Backer deleted' });
  } catch (error) {
    console.error('Delete backer error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Agreements CRUD ──────────────────────────────────────────

const VALID_BACKER_TYPES = [
  'pay_per_play', 'open_commitment', 'budget_capped', 'flat_package',
  'profit_share_only', 'makeup', 'tiered_markup', 'swap', 'crossbook'
];

// List agreements for a series
app.get('/api/staking/series/:seriesId/agreements', authenticateToken, (req, res) => {
  try {
    const { seriesId } = req.params;

    // Verify series ownership
    const sChk = db.prepare('SELECT id FROM staking_series WHERE id = ? AND user_id = ?');
    sChk.bind([seriesId, req.user.id]);
    const ownsSeries = sChk.step();
    sChk.free();
    if (!ownsSeries) return res.status(404).json({ error: 'Series not found' });

    const stmt = db.prepare(
      `SELECT ba.*, b.name AS backer_name, b.email AS backer_email,
              su.username AS swap_username, cu.username AS crossbook_username
       FROM backer_agreements ba
       JOIN backers b ON ba.backer_id = b.id
       LEFT JOIN users su ON ba.swap_user_id = su.id
       LEFT JOIN users cu ON ba.crossbook_user_id = cu.id
       WHERE ba.series_id = ?
       ORDER BY ba.created_at`
    );
    stmt.bind([seriesId]);
    const agreements = [];
    while (stmt.step()) agreements.push(stmt.getAsObject());
    stmt.free();
    res.json(agreements);
  } catch (error) {
    console.error('List agreements error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Create agreement (with validation)
app.post('/api/staking/series/:seriesId/agreements', authenticateToken, requireRegistered, stakingLimiter, async (req, res) => {
  try {
    const { seriesId } = req.params;
    const {
      backerId, backerType, percentage, markup,
      swapUsername, swapMyPct, swapTheirPct,
      crossbookUsername, crossbookMyPct, crossbookTheirPct,
      budgetCap, makeupBalance, makeupOpening, tieredRules,
      buyinRangeMin, buyinRangeMax,
      scope, startDate, endDate, variantFilter, buyinMin, buyinMax
    } = req.body;

    // Verify series ownership
    const sChk = db.prepare('SELECT id FROM staking_series WHERE id = ? AND user_id = ?');
    sChk.bind([seriesId, req.user.id]);
    const ownsSeries = sChk.step();
    sChk.free();
    if (!ownsSeries) return res.status(404).json({ error: 'Series not found' });

    // Verify backer ownership
    const bChk = db.prepare('SELECT id FROM backers WHERE id = ? AND user_id = ?');
    bChk.bind([backerId, req.user.id]);
    const ownsBacker = bChk.step();
    bChk.free();
    if (!ownsBacker) return res.status(404).json({ error: 'Backer not found' });

    // Validate backer type
    if (!VALID_BACKER_TYPES.includes(backerType)) {
      return res.status(400).json({ error: `Invalid backer type. Must be one of: ${VALID_BACKER_TYPES.join(', ')}` });
    }

    // Type-specific validation
    const pct = parseFloat(percentage) || 0;
    const mkp = parseFloat(markup) || 1.0;

    if (backerType !== 'swap' && backerType !== 'crossbook' && backerType !== 'profit_share_only') {
      if (pct <= 0 || pct > 100) {
        return res.status(400).json({ error: 'Percentage must be between 0 and 100' });
      }
    }

    if (mkp < 1.0) {
      return res.status(400).json({ error: 'Markup must be >= 1.0 (1.0 = no markup)' });
    }

    // Resolve swap/crossbook users
    let swapUserId = null;
    if (backerType === 'swap' && swapUsername) {
      const uStmt = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)');
      uStmt.bind([swapUsername]);
      if (uStmt.step()) swapUserId = uStmt.getAsObject().id;
      uStmt.free();
      if (!swapUserId) return res.status(404).json({ error: `Swap user "${swapUsername}" not found` });
    }

    let crossbookUserId = null;
    if (backerType === 'crossbook' && crossbookUsername) {
      const uStmt = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)');
      uStmt.bind([crossbookUsername]);
      if (uStmt.step()) crossbookUserId = uStmt.getAsObject().id;
      uStmt.free();
      if (!crossbookUserId) return res.status(404).json({ error: `Crossbook user "${crossbookUsername}" not found` });
    }

    // Swap-specific validation
    if (backerType === 'swap') {
      const mySwapPct = parseFloat(swapMyPct) || 0;
      const theirSwapPct = parseFloat(swapTheirPct) || 0;
      if (mySwapPct <= 0 || mySwapPct > 100) return res.status(400).json({ error: 'Swap: your percentage must be 1-100' });
      if (theirSwapPct <= 0 || theirSwapPct > 100) return res.status(400).json({ error: 'Swap: their percentage must be 1-100' });
    }

    // Crossbook-specific validation
    if (backerType === 'crossbook') {
      const myCbPct = parseFloat(crossbookMyPct) || 50;
      const theirCbPct = parseFloat(crossbookTheirPct) || 50;
      if (myCbPct <= 0 || myCbPct > 100) return res.status(400).json({ error: 'Crossbook: your percentage must be 1-100' });
      if (theirCbPct <= 0 || theirCbPct > 100) return res.status(400).json({ error: 'Crossbook: their percentage must be 1-100' });
    }

    // Tiered-specific validation
    let tieredRulesJson = null;
    if (backerType === 'tiered_markup') {
      if (!tieredRules || !Array.isArray(tieredRules) || tieredRules.length === 0) {
        return res.status(400).json({ error: 'Tiered markup requires at least one tier rule' });
      }
      for (const rule of tieredRules) {
        if (typeof rule.minBuyin !== 'number' || typeof rule.maxBuyin !== 'number' || typeof rule.markup !== 'number') {
          return res.status(400).json({ error: 'Each tiered rule must have minBuyin, maxBuyin, and markup (numbers)' });
        }
      }
      tieredRulesJson = JSON.stringify(tieredRules);
    }

    // Budget cap validation
    if (backerType === 'budget_capped' && (!budgetCap || budgetCap <= 0)) {
      return res.status(400).json({ error: 'Budget-capped type requires a positive budget_cap amount' });
    }

    // Makeup (docs/bankroll-merge.md §10 item 6): the balance this agreement opens with. Given
    // (makeupOpening, or the older makeupBalance), it is that; otherwise the backer's makeup carries
    // over from their last settled makeup series (its closing figure; 0 if none). Negative = the
    // backer's loss being carried. makeup_balance is still written for older readers, never read.
    let makeupOpeningValue = null;
    if (backerType === 'makeup') {
      const given = makeupOpening !== undefined && makeupOpening !== null && makeupOpening !== '' ? makeupOpening : makeupBalance;
      if (given !== undefined && given !== null && given !== '') {
        const n = Number(given);
        if (!Number.isFinite(n)) return res.status(400).json({ error: 'Makeup opening must be a number' });
        makeupOpeningValue = n;
      } else {
        makeupOpeningValue = stakingSettlement.lastMakeupClosing(db, req.user.id, Number(backerId));
      }
    }

    db.run(
      `INSERT INTO backer_agreements (
        series_id, backer_id, backer_type, percentage, markup,
        swap_user_id, swap_my_pct, swap_their_pct,
        crossbook_user_id, crossbook_my_pct, crossbook_their_pct,
        budget_cap, makeup_balance, makeup_opening, tiered_rules,
        buyin_range_min, buyin_range_max,
        scope, start_date, end_date, variant_filter, buyin_min, buyin_max
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        seriesId, backerId, backerType, pct, mkp,
        swapUserId, backerType === 'swap' ? (parseFloat(swapMyPct) || 0) : null,
        backerType === 'swap' ? (parseFloat(swapTheirPct) || 0) : null,
        crossbookUserId, backerType === 'crossbook' ? (parseFloat(crossbookMyPct) || 50) : null,
        backerType === 'crossbook' ? (parseFloat(crossbookTheirPct) || 50) : null,
        backerType === 'budget_capped' ? budgetCap : null,
        backerType === 'makeup' ? makeupOpeningValue : 0,
        makeupOpeningValue,
        tieredRulesJson,
        buyinRangeMin || null, buyinRangeMax || null,
        scope || 'series', startDate || null, endDate || null,
        variantFilter ? JSON.stringify(variantFilter) : null,
        buyinMin || null, buyinMax || null
      ]
    );

    const idStmt = db.prepare('SELECT last_insert_rowid() as id');
    idStmt.step();
    const { id } = idStmt.getAsObject();
    idStmt.free();

    await saveDatabase();
    res.status(201).json({ message: 'Agreement created', id, ...(backerType === 'makeup' ? { makeupOpening: makeupOpeningValue } : {}) });
  } catch (error) {
    console.error('Create agreement error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Update agreement
app.put('/api/staking/agreements/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;
    const {
      percentage, markup, backerType,
      swapMyPct, swapTheirPct, crossbookMyPct, crossbookTheirPct,
      budgetCap, makeupBalance, makeupOpening, tieredRules,
      buyinRangeMin, buyinRangeMax, isActive,
      scope, startDate, endDate, variantFilter, buyinMin, buyinMax
    } = req.body;

    // Verify ownership through series
    const chk = db.prepare(
      `SELECT ba.id FROM backer_agreements ba
       JOIN staking_series ss ON ba.series_id = ss.id
       WHERE ba.id = ? AND ss.user_id = ?`
    );
    chk.bind([id, req.user.id]);
    const owns = chk.step();
    chk.free();
    if (!owns) return res.status(404).json({ error: 'Agreement not found' });

    // Build dynamic update
    const fields = [];
    const params = [];

    if (percentage !== undefined) { fields.push('percentage = ?'); params.push(parseFloat(percentage)); }
    if (markup !== undefined) { fields.push('markup = ?'); params.push(parseFloat(markup)); }
    if (backerType !== undefined) {
      if (!VALID_BACKER_TYPES.includes(backerType)) {
        return res.status(400).json({ error: 'Invalid backer type' });
      }
      fields.push('backer_type = ?'); params.push(backerType);
    }
    if (swapMyPct !== undefined) { fields.push('swap_my_pct = ?'); params.push(parseFloat(swapMyPct)); }
    if (swapTheirPct !== undefined) { fields.push('swap_their_pct = ?'); params.push(parseFloat(swapTheirPct)); }
    if (crossbookMyPct !== undefined) { fields.push('crossbook_my_pct = ?'); params.push(parseFloat(crossbookMyPct)); }
    if (crossbookTheirPct !== undefined) { fields.push('crossbook_their_pct = ?'); params.push(parseFloat(crossbookTheirPct)); }
    if (budgetCap !== undefined) { fields.push('budget_cap = ?'); params.push(budgetCap); }
    // makeupOpening is the figure the settlement reads (§10 item 6); the older makeupBalance sets both.
    if (makeupOpening !== undefined) {
      const n = makeupOpening === null || makeupOpening === '' ? null : Number(makeupOpening);
      if (n !== null && !Number.isFinite(n)) return res.status(400).json({ error: 'Makeup opening must be a number' });
      fields.push('makeup_opening = ?'); params.push(n);
    }
    if (makeupBalance !== undefined) {
      fields.push('makeup_balance = ?'); params.push(parseFloat(makeupBalance));
      if (makeupOpening === undefined) { fields.push('makeup_opening = ?'); params.push(Number.isFinite(parseFloat(makeupBalance)) ? parseFloat(makeupBalance) : null); }
    }
    if (tieredRules !== undefined) { fields.push('tiered_rules = ?'); params.push(JSON.stringify(tieredRules)); }
    if (buyinRangeMin !== undefined) { fields.push('buyin_range_min = ?'); params.push(buyinRangeMin); }
    if (buyinRangeMax !== undefined) { fields.push('buyin_range_max = ?'); params.push(buyinRangeMax); }
    if (isActive !== undefined) { fields.push('is_active = ?'); params.push(isActive ? 1 : 0); }
    if (scope !== undefined) { fields.push('scope = ?'); params.push(scope); }
    if (startDate !== undefined) { fields.push('start_date = ?'); params.push(startDate || null); }
    if (endDate !== undefined) { fields.push('end_date = ?'); params.push(endDate || null); }
    if (variantFilter !== undefined) { fields.push('variant_filter = ?'); params.push(variantFilter ? JSON.stringify(variantFilter) : null); }
    if (buyinMin !== undefined) { fields.push('buyin_min = ?'); params.push(buyinMin || null); }
    if (buyinMax !== undefined) { fields.push('buyin_max = ?'); params.push(buyinMax || null); }

    if (fields.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    params.push(id);
    db.run(`UPDATE backer_agreements SET ${fields.join(', ')} WHERE id = ?`, params);

    await saveDatabase();
    res.json({ message: 'Agreement updated' });
  } catch (error) {
    console.error('Update agreement error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Delete agreement (cascades overrides, event status, tokens)
app.delete('/api/staking/agreements/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;

    const chk = db.prepare(
      `SELECT ba.id FROM backer_agreements ba
       JOIN staking_series ss ON ba.series_id = ss.id
       WHERE ba.id = ? AND ss.user_id = ?`
    );
    chk.bind([id, req.user.id]);
    const owns = chk.step();
    chk.free();
    if (!owns) return res.status(404).json({ error: 'Agreement not found' });

    db.run('DELETE FROM backer_tokens WHERE agreement_id = ?', [id]);
    db.run('DELETE FROM backer_event_overrides WHERE agreement_id = ?', [id]);
    db.run('DELETE FROM backer_event_status WHERE agreement_id = ?', [id]);
    db.run('DELETE FROM backer_agreements WHERE id = ?', [id]);

    await saveDatabase();
    res.json({ message: 'Agreement deleted' });
  } catch (error) {
    console.error('Delete agreement error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Event Status ─────────────────────────────────────────────

// Get event status across all backers for a series
app.get('/api/staking/series/:seriesId/events', authenticateToken, (req, res) => {
  try {
    const { seriesId } = req.params;

    const sChk = db.prepare('SELECT id FROM staking_series WHERE id = ? AND user_id = ?');
    sChk.bind([seriesId, req.user.id]);
    const ownsSeries = sChk.step();
    sChk.free();
    if (!ownsSeries) return res.status(404).json({ error: 'Series not found' });

    const stmt = db.prepare(
      `SELECT bes.*, ba.backer_type, ba.percentage, ba.markup,
              b.name AS backer_name,
              t.event_name, t.buyin, t.date, t.venue
       FROM backer_event_status bes
       JOIN backer_agreements ba ON bes.agreement_id = ba.id
       JOIN backers b ON ba.backer_id = b.id
       JOIN tournaments t ON bes.tournament_id = t.id
       WHERE ba.series_id = ?
       ORDER BY t.date, t.time, b.name`
    );
    stmt.bind([seriesId]);
    const events = [];
    while (stmt.step()) events.push(stmt.getAsObject());
    stmt.free();

    res.json(events);
  } catch (error) {
    console.error('List event status error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Update event status for a specific agreement + tournament
app.post('/api/staking/events/:agreementId/:tournamentId/status', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { agreementId, tournamentId } = req.params;
    const { bulletsUsed, buyinAmount, cashAmount, status, tipAmount, currencyRate } = req.body;

    // Verify ownership
    const chk = db.prepare(
      `SELECT ba.id FROM backer_agreements ba
       JOIN staking_series ss ON ba.series_id = ss.id
       WHERE ba.id = ? AND ss.user_id = ?`
    );
    chk.bind([agreementId, req.user.id]);
    const owns = chk.step();
    chk.free();
    if (!owns) return res.status(404).json({ error: 'Agreement not found' });

    // Verify tournament exists
    const tChk = db.prepare('SELECT id FROM tournaments WHERE id = ?');
    tChk.bind([tournamentId]);
    const tExists = tChk.step();
    tChk.free();
    if (!tExists) return res.status(404).json({ error: 'Tournament not found' });

    const validStatuses = ['pending', 'bought_in', 'playing', 'busted', 'cashed', 'cancelled'];
    if (status && !validStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    // Upsert: check if record exists
    const existing = db.prepare(
      'SELECT id FROM backer_event_status WHERE agreement_id = ? AND tournament_id = ?'
    );
    existing.bind([agreementId, tournamentId]);
    const hasExisting = existing.step();
    let existingId = null;
    if (hasExisting) existingId = existing.getAsObject().id;
    existing.free();

    if (existingId) {
      // Update
      db.run(
        `UPDATE backer_event_status SET
         bullets_used = COALESCE(?, bullets_used),
         buyin_amount = COALESCE(?, buyin_amount),
         cash_amount = COALESCE(?, cash_amount),
         status = COALESCE(?, status),
         tip_amount = COALESCE(?, tip_amount),
         currency_rate = COALESCE(?, currency_rate)
         WHERE id = ?`,
        [bulletsUsed || null, buyinAmount || null, cashAmount || null,
         status || null, tipAmount !== undefined ? tipAmount : null,
         currencyRate || null, existingId]
      );
    } else {
      // Insert
      db.run(
        `INSERT INTO backer_event_status (agreement_id, tournament_id, bullets_used, buyin_amount, cash_amount, status, tip_amount, currency_rate)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [agreementId, tournamentId,
         bulletsUsed || 1, buyinAmount || null, cashAmount || null,
         status || 'pending', tipAmount || 0, currencyRate || 1.0]
      );
    }

    await saveDatabase();
    res.json({ message: 'Event status updated' });
  } catch (error) {
    console.error('Update event status error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Settlement ───────────────────────────────────────────────
// The sheet, preview, settle and paid -> ledger (docs/bankroll-merge.md §10): routes in
// lib/staking/settlement-routes.js, the arithmetic and the writes in lib/staking/settlement.js.
// One calculator for all three; settle recomputes on the server and stores one row per agreement;
// a settled series is read back from its stored rows, never recomputed.
require('./lib/staking/settlement-routes').mountRoutes(app, {
  getDb: () => db, saveDatabase, authenticateToken, requireRegistered, getRules: () => STAKING_RULES.rules,
});

// ── Backer Tokens (private shareable links) ──────────────────

// Generate private backer link
app.post('/api/staking/agreements/:id/token', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;

    // Verify ownership
    const chk = db.prepare(
      `SELECT ba.id FROM backer_agreements ba
       JOIN staking_series ss ON ba.series_id = ss.id
       WHERE ba.id = ? AND ss.user_id = ?`
    );
    chk.bind([id, req.user.id]);
    const owns = chk.step();
    chk.free();
    if (!owns) return res.status(404).json({ error: 'Agreement not found' });

    // Check for existing token
    const tokStmt = db.prepare('SELECT token FROM backer_tokens WHERE agreement_id = ?');
    tokStmt.bind([id]);
    let existingToken = null;
    if (tokStmt.step()) existingToken = tokStmt.getAsObject().token;
    tokStmt.free();

    if (existingToken) {
      return res.json({ token: existingToken });
    }

    const token = crypto.randomBytes(16).toString('hex');
    db.run('INSERT INTO backer_tokens (agreement_id, token) VALUES (?, ?)', [id, token]);

    await saveDatabase();
    res.json({ token });
  } catch (error) {
    console.error('Generate backer token error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// PUBLIC endpoint: backer's view via private token (no auth)
app.get('/api/backer/:token', (req, res) => {
  try {
    const { token } = req.params;

    // Look up token
    const tokStmt = db.prepare(
      `SELECT bt.agreement_id, ba.series_id, ba.backer_id, ba.backer_type,
              ba.percentage, ba.markup, ba.swap_my_pct, ba.swap_their_pct,
              ba.crossbook_my_pct, ba.crossbook_their_pct,
              ba.buyin_range_min, ba.buyin_range_max,
              b.name AS backer_name,
              ss.name AS series_name, ss.venue AS series_venue,
              ss.start_date, ss.end_date, ss.currency, ss.status AS series_status,
              u.username AS player_username
       FROM backer_tokens bt
       JOIN backer_agreements ba ON bt.agreement_id = ba.id
       JOIN backers b ON ba.backer_id = b.id
       JOIN staking_series ss ON ba.series_id = ss.id
       JOIN users u ON ss.user_id = u.id
       WHERE bt.token = ?`
    );
    tokStmt.bind([token]);
    let info = null;
    if (tokStmt.step()) info = tokStmt.getAsObject();
    tokStmt.free();

    if (!info) return res.status(404).json({ error: 'Invalid or expired backer link' });

    // Get event statuses for this agreement
    const esStmt = db.prepare(
      `SELECT bes.*, t.event_name, t.buyin, t.date, t.time, t.venue, t.game_variant,
              t.is_satellite, t.reentry
       FROM backer_event_status bes
       JOIN tournaments t ON bes.tournament_id = t.id
       WHERE bes.agreement_id = ?
       ORDER BY t.date, t.time`
    );
    esStmt.bind([info.agreement_id]);
    const events = [];
    while (esStmt.step()) {
      const ev = esStmt.getAsObject();
      events.push({
        tournamentId: ev.tournament_id,
        eventName: ev.event_name,
        buyin: ev.buyin,
        date: ev.date,
        time: ev.time,
        venue: ev.venue,
        gameVariant: ev.game_variant,
        isSatellite: ev.is_satellite,
        reentry: ev.reentry,
        bulletsUsed: ev.bullets_used,
        buyinAmount: ev.buyin_amount,
        cashAmount: ev.cash_amount,
        // The receipt image, so the backer can check it
        proofImage: ev.proof_image,
        status: ev.status,
        tipAmount: ev.tip_amount,
        currencyRate: ev.currency_rate,
        createdAt: ev.created_at
      });
    }
    esStmt.free();

    // Get event overrides (opt-outs, adjusted percentages)
    const ovStmt = db.prepare(
      `SELECT beo.tournament_id, beo.override_percentage, beo.override_markup, beo.opt_out, beo.notes
       FROM backer_event_overrides beo
       WHERE beo.agreement_id = ?`
    );
    ovStmt.bind([info.agreement_id]);
    const overridesArr = [];
    while (ovStmt.step()) overridesArr.push(ovStmt.getAsObject());
    ovStmt.free();

    // Get settlement if exists: this agreement's row (one per agreement since the bankroll merge's
    // Phase 3), else a row the old code wrote per backer before agreements were told apart.
    const settStmt = db.prepare(
      `SELECT * FROM backer_settlements WHERE series_id = ? AND (agreement_id = ? OR (agreement_id IS NULL AND backer_id = ?))
       ORDER BY (agreement_id IS NULL), id LIMIT 1`
    );
    settStmt.bind([info.series_id, info.agreement_id, info.backer_id]);
    let settlement = null;
    if (settStmt.step()) settlement = settStmt.getAsObject();
    settStmt.free();

    res.json({
      playerUsername: info.player_username,
      backerName: info.backer_name,
      series: {
        name: info.series_name,
        venue: info.series_venue,
        startDate: info.start_date,
        endDate: info.end_date,
        currency: info.currency,
        status: info.series_status
      },
      agreement: {
        type: info.backer_type,
        percentage: info.percentage,
        markup: info.markup,
        swapMyPct: info.swap_my_pct,
        swapTheirPct: info.swap_their_pct,
        crossbookMyPct: info.crossbook_my_pct,
        crossbookTheirPct: info.crossbook_their_pct,
        buyinRangeMin: info.buyin_range_min,
        buyinRangeMax: info.buyin_range_max
      },
      events,
      overrides: overridesArr,
      settlement
    });
  } catch (error) {
    console.error('Public backer view error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Staking Sell Params ──────────────────────────────────

app.get('/api/staking/sell-params', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare('SELECT * FROM staking_sell_params WHERE user_id = ?');
    stmt.bind([req.user.id]);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    res.json(rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

app.put('/api/staking/sell-params', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { params } = req.body; // Array of { param_type, param_key, sell_pct }
    if (!Array.isArray(params)) return res.status(400).json({ error: 'params must be an array' });

    for (const p of params) {
      if (!p.param_type || !p.param_key || p.sell_pct == null) continue;
      db.run(
        `INSERT INTO staking_sell_params (user_id, param_type, param_key, sell_pct) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, param_type, param_key) DO UPDATE SET sell_pct = excluded.sell_pct`,
        [req.user.id, p.param_type, p.param_key, p.sell_pct]
      );
    }
    await saveDatabase();
    res.json({ message: 'Sell params updated' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// ── Staking Markup Settings ─────────────────────────────

app.get('/api/staking/markup-settings', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare('SELECT * FROM staking_markup_settings WHERE user_id = ?');
    stmt.bind([req.user.id]);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    res.json(rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

app.put('/api/staking/markup-settings', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { settings } = req.body; // Array of { setting_type, setting_key, markup }
    if (!Array.isArray(settings)) return res.status(400).json({ error: 'settings must be an array' });

    for (const s of settings) {
      if (!s.setting_type || !s.setting_key || s.markup == null) continue;
      db.run(
        `INSERT INTO staking_markup_settings (user_id, setting_type, setting_key, markup) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, setting_type, setting_key) DO UPDATE SET markup = excluded.markup`,
        [req.user.id, s.setting_type, s.setting_key, s.markup]
      );
    }
    await saveDatabase();
    res.json({ message: 'Markup settings updated' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// ── Backer Summary (P&L + 1099 tracking) ─────────────────
// Returns per-backer aggregate stats across ALL series for this user.
// YTD winnings = gross_return - gross_investment summed over settled series
// where the settlement year matches the current calendar year.
app.get('/api/staking/backers/summary', authenticateToken, (req, res) => {
  try {
    const userId = req.user.id;
    const currentYear = new Date().getFullYear();

    // Get all backers for this user
    const backerStmt = db.prepare(
      `SELECT id, name, email, phone, notes FROM backers WHERE user_id = ? ORDER BY name`
    );
    backerStmt.bind([userId]);
    const backers = [];
    while (backerStmt.step()) backers.push(backerStmt.getAsObject());
    backerStmt.free();

    if (backers.length === 0) return res.json([]);

    // Get all settled backer_settlements for this user (across all series)
    const settledStmt = db.prepare(
      `SELECT bs.backer_id, bs.gross_investment, bs.gross_return, bs.net_pnl,
              ss.end_date, ss.start_date
       FROM backer_settlements bs
       JOIN staking_series ss ON bs.series_id = ss.id
       WHERE ss.user_id = ?`
    );
    settledStmt.bind([userId]);
    const allSettlements = [];
    while (settledStmt.step()) allSettlements.push(settledStmt.getAsObject());
    settledStmt.free();

    // Get active (non-settled) agreements with their series info for "active_count"
    const activeStmt = db.prepare(
      `SELECT ba.backer_id, ba.percentage, ba.backer_type,
              ss.name AS series_name, ss.id AS series_id
       FROM backer_agreements ba
       JOIN staking_series ss ON ba.series_id = ss.id
       WHERE ss.user_id = ? AND ba.is_active = 1 AND ss.status != 'settled'`
    );
    activeStmt.bind([userId]);
    const activeAgreements = [];
    while (activeStmt.step()) activeAgreements.push(activeStmt.getAsObject());
    activeStmt.free();

    // Get event statuses for active (unsettled) series to calculate unsettled invested/returned
    const unsettledEventsStmt = db.prepare(
      `SELECT ba.backer_id, ba.percentage, ba.markup, ba.backer_type,
              bes.buyin_amount, bes.cash_amount, bes.bullets_used, bes.tip_amount,
              bes.currency_rate, bes.status,
              t.event_name, t.date, ss.name AS series_name, ss.id AS series_id,
              t.buyin AS t_buyin
       FROM backer_event_status bes
       JOIN backer_agreements ba ON bes.agreement_id = ba.id
       JOIN staking_series ss ON ba.series_id = ss.id
       JOIN tournaments t ON bes.tournament_id = t.id
       WHERE ss.user_id = ? AND ss.status != 'settled' AND bes.status != 'cancelled'`
    );
    unsettledEventsStmt.bind([userId]);
    const unsettledEvents = [];
    while (unsettledEventsStmt.step()) unsettledEvents.push(unsettledEventsStmt.getAsObject());
    unsettledEventsStmt.free();

    // Build summary per backer
    const result = backers.map(b => {
      const backerSettlements = allSettlements.filter(s => s.backer_id === b.id);

      // All-time totals from settled series
      const totalInvested = backerSettlements.reduce((sum, s) => sum + (s.gross_investment || 0), 0);
      const totalReturned = backerSettlements.reduce((sum, s) => sum + (s.gross_return || 0), 0);

      // YTD winnings: sum of (gross_return - gross_investment) for series that ended/started this year
      // We consider a settlement "this year" if the series end_date (or start_date) falls in current year
      let ytdWinnings = 0;
      for (const s of backerSettlements) {
        const yearStr = (s.end_date || s.start_date || '').substring(0, 4);
        if (parseInt(yearStr, 10) === currentYear) {
          const profit = (s.gross_return || 0) - (s.gross_investment || 0);
          if (profit > 0) ytdWinnings += profit;
        }
      }

      // Unsettled: compute running invested/returned from event statuses
      const backerEvents = unsettledEvents.filter(e => e.backer_id === b.id);
      let unsettledInvested = 0;
      let unsettledReturned = 0;
      for (const ev of backerEvents) {
        const pct = (ev.percentage || 0) / 100;
        const markup = ev.markup || 1.0;
        const buyin = (ev.buyin_amount || ev.t_buyin || 0) * (ev.bullets_used || 1);
        const cash = ev.cash_amount || 0;
        const tip = ev.tip_amount || 0;
        const rate = ev.currency_rate || 1.0;
        const buyinC = buyin * rate;
        const cashC = cash * rate;
        const tipC = tip * rate;

        if (ev.backer_type === 'profit_share_only') {
          const net = cashC - buyinC - tipC;
          if (net > 0) unsettledReturned += net * pct;
        } else {
          unsettledInvested += buyinC * pct * markup;
          unsettledReturned += (cashC - tipC) * pct;
        }
      }

      const grandTotalInvested = totalInvested + unsettledInvested;
      const grandTotalReturned = totalReturned + unsettledReturned;
      const netPl = grandTotalReturned - grandTotalInvested;

      // Active agreements (de-duped by series)
      const backerActive = activeAgreements.filter(a => a.backer_id === b.id);
      const activeCount = backerActive.length;

      // Build agreement list for active deals — include series name + estimated $ amount
      // Dollar amount = percentage * (typical or last known buyin) — we don't have a single buyin here,
      // so we just return pct and series context. Client can format as needed.
      const agreements = backerActive.map(a => ({
        series_name: a.series_name,
        series_id: a.series_id,
        pct: a.percentage,
        backer_type: a.backer_type,
      }));

      return {
        id: b.id,
        name: b.name,
        email: b.email || null,
        phone: b.phone || null,
        notes: b.notes || null,
        total_invested: Math.round(grandTotalInvested * 100) / 100,
        total_returned: Math.round(grandTotalReturned * 100) / 100,
        net_pl: Math.round(netPl * 100) / 100,
        ytd_winnings: Math.round(ytdWinnings * 100) / 100,
        active_count: activeCount,
        agreements,
      };
    });

    res.json(result);
  } catch (error) {
    console.error('Backer summary error:', error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Saved Hands (Hand Replayer) ──────────────────────────

app.get('/api/hands', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare(`
      SELECT id, game_type, title, notes, is_public, created_at
      FROM saved_hands
      WHERE user_id = ?
      ORDER BY created_at DESC
    `);
    stmt.bind([req.user.id]);
    const hands = [];
    while (stmt.step()) hands.push(stmt.getAsObject());
    stmt.free();
    res.json(hands);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.post('/api/hands', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { handData, gameType, title, notes, isPublic } = req.body;
    if (!handData || !gameType) return res.status(400).json({ error: 'Hand data and game type are required' });

    db.run(
      'INSERT INTO saved_hands (user_id, hand_data, game_type, title, notes, is_public) VALUES (?, ?, ?, ?, ?, ?)',
      [req.user.id, typeof handData === 'string' ? handData : JSON.stringify(handData), gameType, title || null, notes || null, isPublic ? 1 : 0]
    );
    // Read the new id BEFORE saving: db.export() resets last_insert_rowid() to 0 (sql.js), and a hand saved with
    // id 0 looks unsaved to the app, so the next edit made a second copy of it.
    const idStmt = db.prepare('SELECT last_insert_rowid() as id');
    idStmt.step();
    const { id } = idStmt.getAsObject();
    idStmt.free();
    await saveDatabase();
    res.status(201).json({ message: 'Hand saved', id });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.get('/api/hands/public', (req, res) => {
  try {
    const stmt = db.prepare(`
      SELECT sh.id, sh.game_type, sh.title, sh.notes, sh.hand_data, sh.created_at,
             u.username
      FROM saved_hands sh
      JOIN users u ON sh.user_id = u.id
      WHERE sh.is_public = 1
      ORDER BY sh.created_at DESC
      LIMIT 50
    `);
    const hands = [];
    while (stmt.step()) hands.push(stmt.getAsObject());
    stmt.free();
    res.json(hands);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.get('/api/hands/:id', authenticateToken, (req, res) => {
  try {
    const { id } = req.params;
    const stmt = db.prepare(`
      SELECT sh.*, u.username
      FROM saved_hands sh
      JOIN users u ON sh.user_id = u.id
      WHERE sh.id = ? AND (sh.user_id = ? OR sh.is_public = 1)
    `);
    stmt.bind([id, req.user.id]);
    if (!stmt.step()) {
      stmt.free();
      return res.status(404).json({ error: 'Hand not found' });
    }
    const hand = stmt.getAsObject();
    stmt.free();
    res.json(hand);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.put('/api/hands/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;
    const { handData, gameType, title, notes, isPublic } = req.body;
    const checkStmt = db.prepare('SELECT id FROM saved_hands WHERE id = ? AND user_id = ?');
    checkStmt.bind([id, req.user.id]);
    const owns = checkStmt.step();
    checkStmt.free();
    if (!owns) return res.status(404).json({ error: 'Hand not found' });

    db.run(
      'UPDATE saved_hands SET hand_data = ?, game_type = ?, title = ?, notes = ?, is_public = ? WHERE id = ? AND user_id = ?',
      [typeof handData === 'string' ? handData : JSON.stringify(handData), gameType, title || null, notes || null, isPublic ? 1 : 0, id, req.user.id]
    );
    await saveDatabase();
    res.json({ message: 'Hand updated' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.delete('/api/hands/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;
    db.run('DELETE FROM saved_hands WHERE id = ? AND user_id = ?', [id, req.user.id]);
    await saveDatabase();
    res.json({ message: 'Hand deleted' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// SPA catch-all for backer view
app.get('/backer/:token', serveIndex);

// ── Hand Replayer API ──────────────────────────────────

// /replayer used to serve a standalone replayer.html; the Vite SPA now owns that
// view, so we just serve the SPA shell and let the client route to it.
app.get('/replayer', (req, res) => {
  res.sendFile(path.join(__dirname, 'public-vite', 'index.html'));
});

// ── Replayer short links (futurega.me/h/<id>) ───────────────────────────────
// A shared hand used to ride in the URL FRAGMENT (#h/<hand>), which the server
// never sees — so the link could not be short and its preview could not name the
// hand. These store the hand under a short content-hash id so the link is small
// AND /h/:id can emit a per-hand preview title. Old #h/ links still work (client
// keeps decoding them), so nothing already shared breaks.
function handLinkId(shorthand) {
  return crypto.createHash('sha256').update(shorthand).digest('base64url')
    .replace(/[^A-Za-z0-9]/g, '').slice(0, 8);
}

/* A guest's Copy link is short too (owner, 2026-11-28, choosing "Let guests get short links too" over a shorter long
   form: a guest's link carried the whole hand in the URL, a 470-character link for a nine-handed hand). So is a
   signed-out viewer's. Such a link has no sharer (uploaded_by NULL: every guest is id 0, so none may claim another's
   link, see its question uncovered or retitle it), and it holds only what a #h/ link could already carry: a hand in
   fragment-safe characters, at most 4000 of them, under a plain preview title (letters, figures, the stakes'
   punctuation; anything else previews as "Poker hand"). 30 an IP every 10 minutes; a registered account is not
   limited here. */
const handLinkGuestLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  skip: (req) => !!(req.user && !req.user.isGuest),
  message: { error: 'Too many links, please try again later.' },
});
const FRAGMENT_SAFE = /^[A-Za-z0-9\-._~!$&'()*+,;=:@/?%]+$/;
const PLAIN_TITLE = /^[\p{L}\p{N} .,/()+\-·:'#$€£%&]+$/u;

// Mint (or return the existing id for) a short link: an account's, a guest's, or a signed-out viewer's.
app.post('/api/hand-links', features.handSocial.optionalAuthWith(jwt, JWT_SECRET), handLinkGuestLimiter, async (req, res) => {
  const { shorthand, title } = req.body || {};
  if (!shorthand || typeof shorthand !== 'string' || shorthand.length > 4000) {
    return res.status(400).json({ error: 'shorthand required' });
  }
  // Only a registered account in good standing is a sharer; anyone else mints a link with no sharer.
  const sharer = req.user && !req.user.isGuest && !sessionRefusal(req.user) ? Number(req.user.id) : null;
  // A question (Features 27): the hand as far as the hero's decision, and where it stops. Its own link.
  const q = req.body && req.body.question;
  const isQ = q && typeof q.shorthand === 'string' && q.shorthand.length <= 4000 && Number.isInteger(q.street) && Number.isInteger(q.action);
  if (sharer == null && (!FRAGMENT_SAFE.test(shorthand) || (isQ && !FRAGMENT_SAFE.test(q.shorthand)))) {
    return res.status(400).json({ error: 'shorthand required' });
  }
  const id = isQ ? handLinkId(`${shorthand}:q:${q.street}:${q.action}`) : handLinkId(shorthand);
  let cleanTitle = (typeof title === 'string' && title.trim()) ? title.trim().slice(0, 80) : null;
  if (cleanTitle && sharer == null && !PLAIN_TITLE.test(cleanTitle)) cleanTitle = null;
  try {
    const existing = db.exec('SELECT id, title, uploaded_by FROM shared_hands WHERE id = ?', [id]);
    if (existing.length && existing[0].values.length) {
      /* The same hand shared again gets the same link (its id is the shorthand's hash), so a preview title the app
         now writes better (2026-11-22: "Stud 8 100/200000/50000" for a 200K/400K stud hand) reached old links only
         when their sharer shares again: theirs is replaced; anyone else's mint leaves it. */
      const [, oldTitle, by] = existing[0].values[0];
      if (sharer != null && cleanTitle && cleanTitle !== oldTitle && by === sharer) {
        db.run('UPDATE shared_hands SET title = ? WHERE id = ?', [cleanTitle, id]);
        await saveDatabase();
      }
    } else {
      if (isQ) {
        db.run('INSERT INTO shared_hands (id, shorthand, title, uploaded_by, question_shorthand, stop_street, stop_action) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [id, shorthand, cleanTitle, sharer, q.shorthand, q.street, q.action]);
      } else {
        db.run('INSERT INTO shared_hands (id, shorthand, title, uploaded_by) VALUES (?, ?, ?, ?)',
          [id, shorthand, cleanTitle, sharer]);
      }
      await saveDatabase();
    }
    res.json({ id });
  } catch (e) {
    console.error('hand-link mint error:', e.message);
    res.status(500).json({ error: 'could not create link' });
  }
});

// Resolve a short link back to the hand. Public: anyone with the link can view,
// exactly like the old #h/ links.
app.get('/api/hand-links/:id', features.handSocial.optionalAuthWith(jwt, JWT_SECRET), (req, res) => {
  try {
    // A question link (Features 27) gives the hand only to the stop until this viewer has answered.
    const out = features.handSocial.resolveLink(db, req.params.id, req);
    if (!out) return res.status(404).json({ error: 'not found' });
    res.set('Cache-Control', 'no-store');
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: 'lookup failed' });
  }
});

// A WSOP-run event's structure sheet from WSOP LIVE (lib/wsop-structure-page.js): the MTT watcher's WSOP+ rows link here.
require('./lib/wsop-structure-page').mount(app);

// Serve the SPA for a short link WITH a per-hand preview title, so a pasted link
// shows the hand ("NLH 300/500/500") instead of the site's generic season title.
app.get('/h/:id', (req, res) => {
  let html;
  try { html = fsSync.readFileSync(path.join(__dirname, 'public-vite', 'index.html'), 'utf8'); }
  catch (e) { return res.status(500).send('unavailable'); }
  let title = 'Poker hand';
  try {
    const rows = db.exec('SELECT title FROM shared_hands WHERE id = ?', [String(req.params.id)]);
    if (rows.length && rows[0].values.length && rows[0].values[0][0]) title = String(rows[0].values[0][0]);
  } catch (e) { /* fall back to the generic title */ }
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const t = esc(title);
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${t} · futurega.me</title>`);
  const og = `<meta property="og:title" content="${t}">\n`
    + `<meta property="og:description" content="Replay this poker hand on futurega.me">\n`
    + `<meta name="twitter:card" content="summary">\n`;
  html = html.replace('</head>', og + `<meta name="build-version" content="${BUILD_VERSION}">\n</head>`);
  res.set('Cache-Control', 'no-store');
  res.type('html').send(html);
});

// Replayer hands — reuse saved_hands table with replayer-specific endpoints
app.get('/api/replayer/hands', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare('SELECT id, hand_data, game_type, title, notes, created_at FROM saved_hands WHERE user_id = ? ORDER BY created_at DESC');
    stmt.bind([req.user.id]);
    const hands = [];
    while (stmt.step()) {
      const row = stmt.getAsObject();
      try { row.hand_data = JSON.parse(row.hand_data); } catch(e) {}
      hands.push(row);
    }
    stmt.free();
    // Re-map to replayer format
    res.json(hands.map(h => {
      const data = typeof h.hand_data === 'object' ? h.hand_data : {};
      return { id: h.id, title: h.title || data.title, notes: h.notes || data.notes, ...data, created_at: h.created_at };
    }));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load hands' });
  }
});

app.get('/api/replayer/hands/:id', authenticateToken, (req, res) => {
  try {
    const { id } = req.params;
    const stmt = db.prepare(`
      SELECT sh.*, u.username
      FROM saved_hands sh
      JOIN users u ON sh.user_id = u.id
      WHERE sh.id = ? AND (sh.user_id = ? OR sh.is_public = 1)
    `);
    stmt.bind([id, req.user.id]);
    if (!stmt.step()) {
      stmt.free();
      return res.status(404).json({ error: 'Hand not found' });
    }
    const hand = stmt.getAsObject();
    stmt.free();
    res.json(hand);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load hand' });
  }
});

app.post('/api/replayer/hands', authenticateToken, requireRegistered, async (req, res) => {
  try {
    // Body shape: { handData: <hand object>, gameType, title, notes, isPublic }
    const { handData: hand, gameType: bodyGameType, title, notes, isPublic } = req.body;
    if (!hand) return res.status(400).json({ error: 'handData is required' });
    const gameType = bodyGameType || hand.gameType || 'custom';
    // A save from the device's outbox (Features 46) carries a client id: a retry of one that landed is the same hand.
    const clientId = typeof hand.clientId === 'string' ? hand.clientId.replace(/[^A-Za-z0-9]/g, '').slice(0, 40) : '';
    if (clientId) {
      const dup = db.exec('SELECT id FROM saved_hands WHERE user_id = ? AND instr(hand_data, ?) > 0 LIMIT 1', [req.user.id, `"clientId":"${clientId}"`]);
      if (dup.length && dup[0].values.length) return res.status(200).json({ id: dup[0].values[0][0], duplicate: true });
    }
    db.run(
      'INSERT INTO saved_hands (user_id, hand_data, game_type, title, notes, is_public) VALUES (?, ?, ?, ?, ?, ?)',
      [req.user.id, JSON.stringify(hand), gameType, title || hand.title || null, notes || hand.notes || null, isPublic ? 1 : 0]
    );
    // Read the new id BEFORE saving: db.export() resets last_insert_rowid() to 0 (sql.js), and a hand saved with
    // id 0 looks unsaved to the app, so the next edit made a second copy of it.
    const idStmt = db.prepare('SELECT last_insert_rowid() as id');
    idStmt.step();
    const { id } = idStmt.getAsObject();
    idStmt.free();
    quickAddLearn.onHandSaved(db, req.user.id, hand, id); // a quick-add hand: kept beside its parse (lib/quick-add/learn.js)
    await saveDatabase();
    res.status(201).json({ id });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to save hand' });
  }
});

app.put('/api/replayer/hands/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;
    const checkStmt = db.prepare('SELECT id FROM saved_hands WHERE id = ? AND user_id = ?');
    checkStmt.bind([id, req.user.id]);
    if (!checkStmt.step()) { checkStmt.free(); return res.status(404).json({ error: 'Not found' }); }
    checkStmt.free();
    const { handData: hand, gameType: bodyGameType, title, notes, isPublic } = req.body;
    if (!hand) return res.status(400).json({ error: 'handData is required' });
    const gameType = bodyGameType || hand.gameType || 'custom';
    db.run('UPDATE saved_hands SET hand_data = ?, game_type = ?, title = ?, notes = ?, is_public = ? WHERE id = ? AND user_id = ?',
      [JSON.stringify(hand), gameType, title || hand.title || null, notes || hand.notes || null, isPublic ? 1 : 0, id, req.user.id]);
    quickAddLearn.onHandSaved(db, req.user.id, hand, id);
    await saveDatabase();
    res.json({ message: 'Updated' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to update hand' });
  }
});

app.delete('/api/replayer/hands/:id', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { id } = req.params;
    db.run('DELETE FROM saved_hands WHERE id = ? AND user_id = ?', [id, req.user.id]);
    await saveDatabase();
    res.json({ message: 'Deleted' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to delete hand' });
  }
});

// Custom game definitions
app.get('/api/replayer/games', authenticateToken, (req, res) => {
  try {
    const stmt = db.prepare('SELECT id, name, definition, created_at FROM replayer_games WHERE user_id = ? ORDER BY created_at DESC');
    stmt.bind([req.user.id]);
    const games = [];
    while (stmt.step()) {
      const row = stmt.getAsObject();
      try { row.definition = JSON.parse(row.definition); } catch(e) {}
      games.push({ id: row.id, name: row.name, ...row.definition, created_at: row.created_at });
    }
    stmt.free();
    res.json(games);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load games' });
  }
});

app.post('/api/replayer/games', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const game = req.body;
    db.run('INSERT INTO replayer_games (user_id, name, definition) VALUES (?, ?, ?)',
      [req.user.id, game.name || 'Custom Game', JSON.stringify(game)]);
    // Read the new id BEFORE saving: db.export() resets last_insert_rowid() to 0 (sql.js), and a hand saved with
    // id 0 looks unsaved to the app, so the next edit made a second copy of it.
    const idStmt = db.prepare('SELECT last_insert_rowid() as id');
    idStmt.step();
    const { id } = idStmt.getAsObject();
    idStmt.free();
    await saveDatabase();
    res.status(201).json({ id });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to save game' });
  }
});

// ── CFR Solver Trainer API ─────────────────────────────
// Games + strategies live in solver/. Strategies are trained offline
// with `node solver/train.js --game <id> --iters N` and saved to
// solver/strategies/<id>.json; they're lazily loaded and cached here.

const { GAMES: solverGames, GAME_META: solverGameMeta } = require('./solver/games');
const { generateSpot: generateSolverSpot } = require('./solver/spot');
const { playHand: playSolverHand } = require('./solver/playout');
const { makeRng: makeSolverRng } = require('./solver/engine/cards');
const solverRng = makeSolverRng(Date.now() & 0x7fffffff);
const solverStrategies = {}; // gameId -> { strategy, iterations, trainedAt } | null
const solverMeta = {};       // gameId -> { iterations, infosets } | null

// ── Stud trainer wiring (razz + stud8) ───────────────────────────────────
// Stateless, seeded-deterministic heads-up stud trainer, game-parameterized.
// The hand is REPLAYED from `seed` on every request: makeRng(seed) drives the
// deal + the opponent's blueprint σ-sampling + chance; the hero's actions are
// injected from the request body. Same seed + same heroActions ⇒ byte-identical
// replay. The grading engine (solver/razz-trainer/{play,grade}.js) is itself
// game-parameterized — pass it the right game module + blueprint.
const razzPlay = require('./solver/razz-trainer/play');
const razzGrade = require('./solver/razz-trainer/grade');
const { makeRng: makeRazzRng } = require('./solver/engine/cards');
const razzGame = solverGames['razz'];

// The DRAW games run on a SEPARATE trainer engine (solver/draw-trainer/{play,
// grade}.js) — the opponent draws fresh hidden cards three times, so its hidden
// hand is a belief reshaped by every draw, not a fixed combo. The stud trainer's
// fixed-hidden-card reach-weighting has no draw analogue.
const drawPlay = require('./solver/draw-trainer/play');
const drawGrade = require('./solver/draw-trainer/grade');

// The set of games the trainer serves. :game in the route must be one of these.
// Stud games (razz/stud8) replay via the razz-trainer; draw games (td27) replay
// via the draw-trainer. DRAW_TRAINER_GAMES is the category gate used to branch
// the shared :game route.
const TRAINER_GAMES = {
  razz: solverGames['razz'],
  stud8: solverGames['stud8'],
  td27: solverGames['td27'],
  badugi: solverGames['badugi'],
  a5td: solverGames['a5td'],
};
const DRAW_TRAINER_GAMES = { td27: true, badugi: true, a5td: true };
function isDrawTrainerGame(gameId) { return !!DRAW_TRAINER_GAMES[gameId]; }
// Draw games that have an EXACT post-last-draw grading oracle (M2 resolver —
// resolve_draw_final.DRAW_FINAL_GAMES). a5td is deliberately absent (no resolver),
// so Pro mode is never offered for it and body.oracle is ignored server-side.
const DRAW_ORACLE_GAMES = { td27: true, badugi: true };

// Per-game blueprint cache. Training may be actively rewriting the file, so we
// read a single consistent snapshot at first use rather than risk a half-written
// parse mid-session. `undefined` = not yet loaded; `null` = load failed.
const _trainerBp = {}; // gameId -> blueprint | null
function getTrainerBp(gameId) {
  if (!(gameId in _trainerBp)) {
    try { _trainerBp[gameId] = loadSolverStrategy(gameId) || null; }
    catch (e) { console.error(`${gameId} blueprint load failed:`, e.message); _trainerBp[gameId] = null; }
  }
  return _trainerBp[gameId] || {};
}
// heroSeat is a deterministic function of the seed so /step can recompute it
// from {seed} alone (the contract's /step body has no heroSeat). /deal returns
// it for the client to display.
function razzHeroSeat(seed) { return seed & 1; }

// Convert a live engine snapshot to the contract `state`. Cards are engine ints;
// the API speaks 2-char strings. The opponent's DOWN cards are never serialized
// here (hidden until showdown) — only oppUp. `decisionsSoFar` are the recorded
// decision nodes (both seats) used to build the contract log.
function razzToState(s, heroSeat, decisionsSoFar, game = razzGame, deadCards = []) {
  const opp = 1 - heroSeat;
  return {
    street: s.street,
    pot: s.contrib[0] + s.contrib[1],
    heroUp: s.up[heroSeat].map(razzPlay.cardStr),
    heroDown: s.down[heroSeat].map(razzPlay.cardStr),
    oppUp: s.up[opp].map(razzPlay.cardStr),
    // Folded opponents' exposed door cards (2-char strings). Shown to the hero,
    // excluded from the opponent range + future rollout deck by the grader. The
    // SAME list every street (fixed for the hand). [] when there are none.
    deadCards: (deadCards || []).map(razzPlay.cardStr),
    toAct: s.toAct,
    bringInSeat: s.bringIn,
    log: decisionsSoFar.map(d => ({
      seat: d.actor,
      street: d.street,
      actionId: d.chosen,
      label: game.actionLabel(d.chosen, d.state),
    })),
  };
}

// Replay a razz hand deterministically from `seed`, injecting `heroActions` at
// the hero's decision nodes and letting the opponent sample the blueprint σ. A
// thin reimplementation of play.runHand's loop (play.js:81-115) so we can stop
// at the FIRST un-supplied hero node and return the decisions recorded SO FAR
// (the opponent's actions before it) — runHand only returns decisions for a
// fully completed hand, which loses the pre-hero opponent line we need for the
// log/state. Returns either a pending hero node or a completed handRecord.
// DEAD CARDS for a stud trainer hand. Folded opponents' exposed door cards,
// modeled by play.makeDeadCards (drawn from the post-3rd-street deck tail,
// biased high for razz / mildly for stud8, never a hero/bot card). Two
// requirements drive how the rng is sourced:
//   - DETERMINISTIC from the seed (so /deal and every /step for the same seed
//     produce the SAME dead cards, fixed for the whole hand), and
//   - it must NOT consume from the hand's own rng, or it would shift every
//     subsequent opponent-σ sample / chance deal and change the heads-up line
//     (regression). So we pull a SEPARATE seed-derived stream.
// Draw games have no dead cards; this is only called on the stud path.
function razzDeadCards(seed, game, freshState) {
  const deadRng = makeRazzRng(((seed >>> 0) ^ 0x9e3779b9) >>> 0);
  // freshState is the post-3rd-street deal (deck still full); makeDeadCards
  // reserves the last 8 deck entries (future live cards) and draws from the
  // front. Returns card INTS; [] semantics preserved when dead:false.
  return razzPlay.makeDeadCards(game, freshState, deadRng, { dead: true });
}

function replayRazz(seed, heroActions, game = razzGame) {
  const strategyMap = razzPlay.strategyMapOf(getTrainerBp(game.id));
  const heroSeat = razzHeroSeat(seed);
  const rng = makeRazzRng(seed >>> 0);
  let state = game.newHand(rng);
  // Dead cards are computed ONCE from the fresh post-deal state, off a separate
  // seed-derived rng, so they are fixed for the hand and don't perturb the line.
  const deadCards = razzDeadCards(seed, game, state);
  const decisions = []; // every decision node (both seats), in order
  let idx = 0;          // index into heroActions
  let guard = 0;

  while (!game.isTerminal(state)) {
    if (++guard > 500) break;
    if (game.isChance(state)) { state = game.sampleChance(state, rng); continue; }
    const acts = game.legalActions(state);
    if (acts.length <= 1) { state = game.applyAction(state, acts[0]); continue; }

    const actor = game.currentPlayer(state);
    const key = game.infosetKey(state);
    const strat = razzPlay.strategyFor(strategyMap, key, acts);
    const snap = razzPlay.snapshotState(state);

    let chosen;
    if (actor === heroSeat) {
      if (idx >= heroActions.length) {
        // Hero's turn but no action supplied: stop here. This is a decision node.
        return {
          done: false, heroSeat, state: snap, acts: acts.slice(), decisions, deadCards,
        };
      }
      chosen = heroActions[idx++];
      if (acts.indexOf(chosen) < 0) {
        const err = new Error(`illegal hero action '${chosen}' (legal: ${acts.join(',')})`);
        err.illegal = true;
        throw err;
      }
    } else {
      chosen = acts[razzPlay.sampleIndex(strat.probs, rng)];
    }

    decisions.push({
      actor,
      isHero: actor === heroSeat,
      street: state.street,
      key,
      acts: acts.slice(),
      chosen,
      gtoProbs: strat.probs.slice(),
      gtoTrained: strat.trained,
      state: snap,
    });
    state = game.applyAction(state, chosen);
  }

  // Terminal: assemble a handRecord identical in shape to play.runHand's output.
  const handRecord = {
    game: game.id,
    heroSeat,
    decisions,
    deadCards, // folded opponents' exposed door cards (card ints); grade.js reads these
    terminal: razzPlay.snapshotState(state),
    utility: game.utility(state),
    result: game.result(state),
  };
  return { done: true, heroSeat, terminal: state, decisions, handRecord, deadCards };
}

// ── DRAW trainer (td27) ────────────────────────────────────────────────────
// The draw analogue of razzToState/replayRazz/trainerResultPayload, running on
// the SEPARATE draw engine (draw-game.js) via solver/draw-trainer/{play,grade}.
// The opponent's cards are ENTIRELY hidden until showdown (no upcards/bring-in
// in draw poker), so drawToState NEVER serializes them; the draw result reveals
// them only on an actual showdown, mirroring the stud fold-leak guard.

// For a DRAW node, the contract wants one entry per legal draw COUNT with the
// indices (into the player's CURRENT five cards) of the cards that would be
// THROWN for that count — the complement of cfg.chooseKeep's keep set — so the
// UI can highlight keep vs throw.
function drawDiscardIdx(game, hand, count) {
  if (count <= 0) return []; // stand pat: throw nothing
  const keep = game.cfg.chooseKeep(hand, count); // engine-int cards kept
  const idx = [];
  const used = []; // guard against duplicate-rank collisions in indexOf
  for (let i = 0; i < hand.length; i++) {
    // a card is thrown iff it is NOT in the keep set (match by identity, and
    // mark matched keep slots so two equal ints don't both "keep")
    let kept = false;
    for (let k = 0; k < keep.length; k++) {
      if (!used[k] && keep[k] === hand[i]) { used[k] = true; kept = true; break; }
    }
    if (!kept) idx.push(i);
  }
  return idx;
}

// Build the contract legalActions array for the live node `snap` (a draw-engine
// snapshot, toAct === hero). Betting node -> [{id,label}]; draw node -> one
// {id,label,discardIdx} per legal draw count.
//
// FULL DISCARD CONTROL: at a draw node these abstraction options are the
// RECOMMENDED hints (what the blueprint models — stand pat / draw-to-best). The
// hero is NOT limited to them: the GUI lets the hero CLICK any cards to throw and
// submits an explicit 'd:<thrown>' action (composed client-side from the hero's
// cards). See drawDecisionMeta for the draw marker + hero hand the GUI needs.
function drawLegalActions(game, snap, acts) {
  if (snap.phase === 'draw') {
    const hand = snap.hands[snap.toAct];
    return acts.map(id => {
      const count = parseInt(id.slice(1), 10);
      return {
        id,                                          // abstraction 'dK' (the recommended hint)
        label: game.actionLabel(id, snap),
        discardIdx: drawDiscardIdx(game, hand, count), // indices into heroCards thrown by this option
      };
    });
  }
  return acts.map(id => ({ id, label: game.actionLabel(id, snap) }));
}

// Draw-decision metadata for the GUI's card-click selector. At a DRAW node the
// hero composes an explicit 'd:<thrown>' action by clicking specific cards to
// throw — this returns the marker + the hero's CURRENT cards (2-char strings, in
// the same order as state.heroCards) so the client can build the encoded action.
// `discardEncoding` documents the round-trip: 'd:' + the thrown cards' 2-char
// strings concatenated in card-INTEGER-sorted order (matching play.encodeDiscard
// / grade.parseDiscard); 'd:' = stand pat. handSize bounds the draw count.
// Returns null at a betting node (no draw decision).
function drawDecisionMeta(game, snap) {
  if (snap.phase !== 'draw') return null;
  const hand = snap.hands[snap.toAct];
  return {
    isDraw: true,
    heroCards: hand.map(drawPlay.cardStr), // click any subset of these to throw
    handSize: game.cfg.handSize,
    // The client composes 'd:' + sorted(thrown).join('') and submits it as the
    // hero action; 'd:' (no cards) = stand pat. The server applies the explicit
    // keep (hand minus thrown) deterministically off the seeded deck.
    discardEncoding: "d:<thrown cards concatenated, sorted by card int> (e.g. 'd:9sKc'); 'd:' = stand pat",
  };
}

// Convert a live draw-engine snapshot to the contract DRAW `state`. Cards are
// engine ints; the API speaks 2-char strings. NO upcards/bring-in; the opponent
// is hidden. `decisionsSoFar` are the recorded decision nodes (both seats).
//   myLastDiscards = hero's discards from the MOST RECENT draw (or []).
//   oppDrawCounts  = how many the opponent drew on each COMPLETED draw round.
function drawToState(s, heroSeat, decisionsSoFar, game) {
  const opp = 1 - heroSeat;
  // hero's most-recent-draw discards: discards[] accumulates ALL dead cards, so
  // slice off the cards thrown on the latest draw = last drawCounts[hero] entry.
  const heroDraws = s.drawCounts[heroSeat];
  const lastCount = heroDraws.length ? heroDraws[heroDraws.length - 1] : 0;
  const heroDisc = s.discards[heroSeat];
  const myLastDiscards = lastCount > 0
    ? heroDisc.slice(heroDisc.length - lastCount).map(drawPlay.cardStr)
    : [];
  return {
    game: game.id,
    street: s.street,
    phase: s.phase,
    pot: s.contrib[0] + s.contrib[1],
    heroCards: s.hands[heroSeat].map(drawPlay.cardStr),
    myLastDiscards,
    oppDrawCounts: s.drawCounts[opp].slice(),
    toAct: s.toAct,
    log: decisionsSoFar.map(d => ({
      seat: d.actor,
      street: d.street,
      phase: d.phase,
      actionId: d.chosen,
      label: game.actionLabel(d.chosen, d.state),
    })),
  };
}

// Replay a draw hand deterministically from `seed`, injecting `heroActions` at
// the hero's decision nodes and letting the opponent sample the blueprint σ.
// Parallel to replayRazz, but driven through the draw engine and recording the
// `phase` field (so grade.js can tell a draw node from a bet node) plus the
// draw-grade-compatible decision shape. Stops at the FIRST un-supplied hero node.
function replayDraw(seed, heroActions, game) {
  const strategyMap = drawPlay.strategyMapOf(getTrainerBp(game.id));
  const heroSeat = razzHeroSeat(seed);
  const rng = makeRazzRng(seed >>> 0);
  let state = game.newHand(rng);
  const decisions = [];
  // What the table saw, in order: `decisions` plus the opponent's forced stand pats, which the
  // engine applies without recording (lib/drill-study.js says why the study needs them).
  const publicLine = [];
  let idx = 0;
  let guard = 0;

  while (!game.isTerminal(state)) {
    if (++guard > 500) break;
    if (game.isChance(state)) { state = game.sampleChance(state, rng); continue; }
    const acts = game.legalActions(state);
    if (acts.length <= 1) {
      if (state.phase === 'draw' && game.currentPlayer(state) !== heroSeat) {
        publicLine.push({ actor: game.currentPlayer(state), action: acts[0] });
      }
      state = game.applyAction(state, acts[0]);
      continue;
    }

    const actor = game.currentPlayer(state);
    const key = game.infosetKey(state);
    const strat = drawPlay.strategyFor(strategyMap, key, acts);
    const snap = drawPlay.snapshotState(state);
    const phase = state.phase; // 'bet' | 'draw'

    let chosen;
    if (actor === heroSeat) {
      if (idx >= heroActions.length) {
        return { done: false, heroSeat, state: snap, acts: acts.slice(), decisions, publicLine };
      }
      chosen = heroActions[idx++];
      // FULL DISCARD CONTROL: at a DRAW node the hero may submit an EXPLICIT
      // discard 'd:<thrown cards>' (any specific cards), which is NOT one of the
      // abstraction's 'dK' options. Validate it's a legal draw-node discard (the
      // thrown cards must be in-hand); the opponent's draws stay on 'dK'.
      if (drawPlay.isExplicitDiscard(chosen)) {
        if (phase !== 'draw') {
          const err = new Error(`explicit discard '${chosen}' at a non-draw node (legal: ${acts.join(',')})`);
          err.illegal = true;
          throw err;
        }
        try {
          drawPlay.keepForDiscard(state.hands[actor], chosen); // throws if a thrown card isn't in-hand
        } catch (e) {
          const err = new Error(e.message);
          err.illegal = true;
          throw err;
        }
      } else if (acts.indexOf(chosen) < 0) {
        const err = new Error(`illegal hero action '${chosen}' (legal: ${acts.join(',')})`);
        err.illegal = true;
        throw err;
      }
    } else {
      chosen = acts[drawPlay.sampleIndex(strat.probs, rng)];
    }

    publicLine.push({ actor, action: chosen });
    decisions.push({
      actor,
      isHero: actor === heroSeat,
      kind: phase === 'draw' ? 'draw' : 'bet',
      street: state.street,
      phase,
      key,
      acts: acts.slice(),
      chosen,               // may be an explicit-discard 'd:...' at a hero draw node
      gtoProbs: strat.probs.slice(),
      gtoTrained: strat.trained,
      state: snap,
    });
    // Apply: an explicit hero discard goes through game.applyDraw with the
    // explicit keep (same chance/deck mechanics as 'dK', explicit keep instead
    // of cfg.chooseKeep); everything else (abstraction 'dK' / betting) through
    // the normal applyAction. The opponent's 'dK' draws stay on applyAction.
    if (drawPlay.isExplicitDiscard(chosen)) {
      state = game.applyDraw(state, drawPlay.keepForDiscard(state.hands[actor], chosen));
    } else {
      state = game.applyAction(state, chosen);
    }
  }

  const handRecord = {
    game: game.id,
    heroSeat,
    decisions,
    terminal: drawPlay.snapshotState(state),
    utility: game.utility(state),
    result: game.result(state),
  };
  return { done: true, heroSeat, terminal: state, decisions, handRecord };
}

// Build the per-hand `result` payload for a DRAW terminal — single-low whole-pot
// (no hi/lo split), revealing the opponent's hand ONLY on showdown (mucked/null
// on a fold, mirroring the stud fold-leak guard).
function drawResultPayload(game, term, heroDelta, heroSeat) {
  const resu = game.result(term); // {type:'fold'|'showdown', winner:seat|-1, players:[{cards,label,...}]}
  const opp = 1 - heroSeat;
  let winner;
  if (heroDelta > 0) winner = 'hero';
  else if (heroDelta < 0) winner = 'opp';
  else winner = 'split';
  const showdown = resu.type === 'showdown'
    ? {
        heroHand: resu.players[heroSeat].label,
        oppHand: resu.players[opp].label,
        oppCards: resu.players[opp].cards, // already strings; revealed only here
      }
    : null;
  return { heroDelta, winner, endType: resu.type, showdown };
}

// Map a drawGrade.gradeHand grade to the contract grade shape.
//
// FULL DISCARD CONTROL fields (set when the hero used an explicit 'd:<thrown>'
// discard at a draw node): perActionEV carries the hero's actual-discard EV as an
// EXTRA key (the explicit 'd:...' id) alongside the abstraction options; the note
// + confidence + offBookCount surface whether the discard was the recommended
// natural draw or a non-standard / off-book keep (an estimate). The bet-grade and
// abstraction-draw path are unchanged (additive).
function drawGradeToContract(g) {
  return {
    street: g.street,
    phase: g.phase,
    kind: g.kind,                       // 'bet' | 'draw'
    heroActionId: g.heroActionId,       // may be an explicit 'd:...' discard
    heroActionLabel: g.heroActionLabel,
    explicitDiscard: g.explicitDiscard, // true → hero used FULL DISCARD CONTROL
    heroDrawCount: g.heroDrawCount,     // # cards the hero threw (explicit only)
    offBookCount: g.offBookCount,       // draw count not in cfg.drawOptions(hand)
    discardNote: g.discardNote,         // human note (explicit hero only)
    gtoMix: {
      actions: g.gtoMix.actions,        // abstraction options (the recommended hints)
      labels: g.gtoMix.labels,
      probs: g.gtoMix.probs,
    },
    perActionEV: g.perActionEV,         // {abstraction ids... + hero 'd:...'} → chips
    bestActionId: g.bestActionId,       // EV-best ABSTRACTION option (the benchmark)
    bestActionLabel: g.bestActionLabel,
    evLoss: g.evLoss,                   // bestEV − hero-discard EV, clamped >= 0
    evLossSE: g.evLossSE,
    rangeDegraded: g.rangeDegraded,     // posterior collapsed OR off-book count
    confidence: g.confidence,           // 'low' when rangeDegraded / ESS-degraded
    // ── Pro-mode oracle metadata (present only when oracle grading is on; the
    // default blueprint path leaves these undefined so the payload is byte-
    // identical to today). Mirrors the stud trainerStep mapping. ──
    gradeSource: g.gradeSource,                         // 'oracle' | 'certified-net' | 'blueprint' | undefined
    blueprintEvLoss: g.blueprintEvLoss,
    oracleGradeTrusted: g.oracleGradeTrusted,
    oracleGradeTrust: g.oracleGradeTrust,
    oracleResolveExploitability: g.oracleResolveExploitability,
    oracleIters: g.oracleIters,
    oracleExploitability: g.oracleExploitability,       // back-compat alias
    // ── CERTIFIED-NET metadata (first neural grade; pre-last-draw badugi). Present
    // only when gradeSource === 'certified-net'. HONEST: certificationSB is the
    // net's certified mean grade error (0.059 SB) — NOT an exact/GTO guarantee. ──
    certificationSB: g.certificationSB,                 // certified mean grade error (SB)
    netValueGauge: g.netValueGauge,                     // net zero-sum residual (~0 = in-distribution)
    forwardMode: g.forwardMode,                         // 'certified-net' | 'oracle-exact' | 'exact-forward' | 'mc-forward'
    // ── RANGE-SENSITIVE honesty flag (present only when oracle grading is on) ──
    // rangeSensitive → the oracle best action flipped or the evLoss spread > ~2
    // chips across a prior ensemble; the grade is SHOWN but chargedEvLoss is 0
    // ("shown, not charged"). The client scoreboard counts chargedEvLoss (falls
    // back to evLoss when the field is absent, i.e. the default blueprint path).
    rangeSensitive: g.rangeSensitive,
    rangeSensitiveSpread: g.rangeSensitiveSpread,
    rangeSensitiveFlip: g.rangeSensitiveFlip,
    chargedEvLoss: g.chargedEvLoss,
  };
}

// Lightweight metadata for the games list. Reads a tiny <id>.meta.json
// sidecar so we never parse the multi-MB strategy files just to show
// iteration/infoset counts (parsing all of them at once OOMs small
// instances). Falls back to the full file's header only if no sidecar.
function loadSolverMeta(gameId) {
  if (gameId in solverMeta) return solverMeta[gameId];
  let m = null;
  try {
    const metaFile = path.join(__dirname, 'solver', 'strategies', `${gameId}.meta.json`);
    const fullFile = path.join(__dirname, 'solver', 'strategies', `${gameId}.json`);
    if (fsSync.existsSync(metaFile)) {
      m = JSON.parse(fsSync.readFileSync(metaFile, 'utf8'));
    } else if (fsSync.existsSync(fullFile)) {
      const full = loadSolverStrategy(gameId);
      if (full) m = { iterations: full.iterations, infosets: full.infosets };
    }
  } catch (e) {
    console.error(`Failed to load solver meta for ${gameId}:`, e.message);
  }
  if (m) solverMeta[gameId] = m;
  return m;
}

// Full strategy map. Lazily loaded one game at a time and cached; only
// the spot/playout endpoints need it.
function loadSolverStrategy(gameId) {
  if (gameId in solverStrategies) return solverStrategies[gameId];
  let loaded = null;
  try {
    const file = path.join(__dirname, 'solver', 'strategies', `${gameId}.json`);
    if (fsSync.existsSync(file)) {
      // Memory guard: JSON.parse of a big blueprint inflates ~10x in V8 and
      // OOM-kills small instances (Render starter = 512MB; stud8.json alone
      // is 61MB on disk). BP_MAX_BYTES caps what this process will load;
      // unset = no cap (local dev).
      const cap = Number(process.env.BP_MAX_BYTES || 0);
      const sz = fsSync.statSync(file).size;
      if (cap > 0 && sz > cap) {
        console.error(`${gameId} blueprint is ${Math.round(sz / 1e6)}MB > BP_MAX_BYTES=${Math.round(cap / 1e6)}MB — refusing to load (memory guard)`);
        return null;
      }
      loaded = JSON.parse(fsSync.readFileSync(file, 'utf8'));
    }
  } catch (e) {
    console.error(`Failed to load solver strategy for ${gameId}:`, e.message);
  }
  // don't cache misses — a strategy trained later should be picked up live
  if (loaded) solverStrategies[gameId] = loaded;
  return loaded;
}

app.get('/api/solver/games', authenticateToken, (req, res) => {
  res.json(solverGameMeta.map(meta => {
    const m = loadSolverMeta(meta.id);
    return {
      ...meta,
      trained: !!m,
      iterations: m ? m.iterations : 0,
      infosets: m ? m.infosets : 0,
    };
  }));
});

app.get('/api/solver/spot/:gameId', authenticateToken, (req, res) => {
  try {
    const game = solverGames[req.params.gameId];
    if (!game) return res.status(404).json({ error: 'Unknown game' });
    const strat = loadSolverStrategy(req.params.gameId);
    const spot = generateSolverSpot(game, strat ? strat.strategy : {}, solverRng);
    if (!spot) return res.status(500).json({ error: 'Could not generate a spot' });
    res.json(spot);
  } catch (error) {
    console.error('Solver spot error:', error);
    res.status(500).json({ error: 'Failed to generate spot' });
  }
});

app.get('/api/solver/playout/:gameId', authenticateToken, (req, res) => {
  try {
    const game = solverGames[req.params.gameId];
    if (!game) return res.status(404).json({ error: 'Unknown game' });
    const strat = loadSolverStrategy(req.params.gameId);
    const playout = playSolverHand(game, strat ? strat.strategy : {}, solverRng);
    res.json({ ...playout, trained: !!strat });
  } catch (error) {
    console.error('Solver playout error:', error);
    res.status(500).json({ error: 'Failed to generate playout' });
  }
});

// ── Stud trainer (stateless, seeded deterministic replay; razz + stud8) ──
// Admin-authed exactly like the other /api/solver/* routes (plain
// authenticateToken — the Hands tab is admin-gated client-side). Cards in the
// API are 2-char strings; the engine's internal ints are converted via cardStr.

// Build the per-hand `result` payload from a terminal state. Game-aware:
//  - winner: a coarse hero/opp/split label. For stud8 (hi/lo split) it reflects
//    the actual chip outcome — scoop / quarter / split / lost — since a single
//    'winner' word can't carry the hi/lo breakdown.
//  - showdown: revealed ONLY on an actual showdown (mucked on fold, mirroring
//    the razz fold-leak fix — never leak the opponent's hole cards otherwise).
//    For stud8 it carries the hi winner+hand AND the lo winner+qualifying low
//    so the GUI can render the split; for razz it carries the single low.
function trainerResultPayload(game, term, heroDelta, heroSeat) {
  const resu = game.result(term);
  const opp = 1 - heroSeat;
  const isStud8 = game.id === 'stud8';

  // Coarse winner label.
  let winner;
  if (resu.type === 'fold') {
    winner = resu.hiWinner === heroSeat ? 'hero' : 'opp';
  } else if (isStud8) {
    // hi/lo split: derive the hero's share from the chip delta.
    if (heroDelta > 0) winner = resu.scoop && resu.hiWinner === heroSeat ? 'hero-scoop' : 'hero';
    else if (heroDelta < 0) winner = resu.scoop && resu.hiWinner === opp ? 'opp-scoop' : 'opp';
    else winner = 'split';
  } else {
    winner = resu.hiWinner === heroSeat ? 'hero'
      : (resu.hiWinner === -1 ? 'split' : 'opp');
  }

  let showdown = null;
  if (resu.type === 'showdown') {
    if (isStud8) {
      // hi/lo detail. hiWinner/loWinner are seats (or -1 split, or null no-low);
      // map to 'hero'/'opp'/'split'/null relative to the hero seat for the GUI.
      const seatLabel = w => (w == null ? null : w === -1 ? 'split' : (w === heroSeat ? 'hero' : 'opp'));
      showdown = {
        hi: {
          winner: seatLabel(resu.hiWinner),
          heroHand: resu.players[heroSeat].hi,
          oppHand: resu.players[opp].hi,
        },
        lo: {
          // loWinner === null => nobody qualified for low; the pot played as hi-only.
          winner: seatLabel(resu.loWinner),
          qualified: resu.loWinner !== null,
          heroLow: resu.players[heroSeat].lo, // 'no qualifying low' if none
          oppLow: resu.players[opp].lo,
        },
        scoop: resu.scoop,
        oppDown: resu.players[opp].down, // already strings
      };
    } else {
      showdown = {
        heroLow: resu.players[heroSeat].lo,
        oppLow: resu.players[opp].lo,
        oppDown: resu.players[opp].down, // already strings
      };
    }
  }

  return {
    heroDelta,
    winner,
    endType: resu.type, // 'fold' | 'showdown'
    showdown,
  };
}

// Shared deal handler for any trainer game. body: {} -> { seed, heroSeat, state }
//   (state stops at the hero's first decision, or terminal if the hero never
//   gets to act in this deal)
function trainerDeal(game, req, res) {
  if (isDrawTrainerGame(game.id)) return drawTrainerDeal(game, req, res);
  try {
    const seed = (Math.random() * 0x7fffffff) | 0;
    const heroSeat = razzHeroSeat(seed);
    const r = replayRazz(seed, [], game); // no hero actions -> stop at hero's first node
    const snap = r.done ? r.terminal : r.state;
    const state = razzToState(snap, heroSeat, r.decisions, game, r.deadCards);
    res.json({ seed, heroSeat, game: game.id, state });
  } catch (error) {
    console.error(`${game.id} trainer deal error:`, error);
    res.status(500).json({ error: `Failed to deal ${game.id} hand` });
  }
}

// DRAW-game deal: same contract ({ seed, heroSeat, state }) but the state is the
// DRAW shape (heroCards/phase/oppDrawCounts, opponent hidden).
function drawTrainerDeal(game, req, res) {
  try {
    const seed = (Math.random() * 0x7fffffff) | 0;
    const heroSeat = razzHeroSeat(seed);
    const r = replayDraw(seed, [], game);
    const snap = r.done ? r.terminal : r.state;
    const state = drawToState(snap, heroSeat, r.decisions, game);
    res.json({ seed, heroSeat, game: game.id, state });
  } catch (error) {
    console.error(`${game.id} draw trainer deal error:`, error);
    res.status(500).json({ error: `Failed to deal ${game.id} hand` });
  }
}

// Shared step handler. body: { seed, heroActions:[actionId,...] }
//   Replays the hand from `seed`, applies `heroActions` in order at the hero's
//   decision nodes, advances (opponent samples σ; chance deals) to the NEXT
//   hero decision OR terminal.
//   -> on hero turn:  { state, legalActions:[{id,label}], handOver:false }
//   -> on terminal:   { state, legalActions:null, handOver:true, result, grades }
async function trainerStep(game, req, res) {
  if (isDrawTrainerGame(game.id)) return drawTrainerStep(game, req, res);
  try {
    const body = req.body || {};
    const seed = body.seed | 0;
    const heroActions = Array.isArray(body.heroActions) ? body.heroActions : [];
    if (body.seed == null) return res.status(400).json({ error: 'seed is required' });

    let r;
    try {
      r = replayRazz(seed, heroActions, game);
    } catch (e) {
      if (e.illegal) return res.status(400).json({ error: e.message });
      throw e;
    }
    const heroSeat = r.heroSeat;

    if (!r.done) {
      // Hero's turn: return the legal actions, no grades yet.
      const legalActions = r.acts.map(id => ({ id, label: game.actionLabel(id, r.state) }));
      return res.json({
        state: razzToState(r.state, heroSeat, r.decisions, game, r.deadCards),
        legalActions,
        handOver: false,
      });
    }

    // Terminal: build result + grades.
    const hr = r.handRecord;
    const term = r.terminal;
    const result = trainerResultPayload(game, term, hr.utility[heroSeat], heroSeat);

    // Oracle grading is OPT-IN (body.oracle === true): for 7th-street hero
    // decisions the grade is sourced from the TRUE-GTO neural re-solver instead
    // of the bucketed blueprint. gradeHandWithOracle runs the blueprint grade
    // first and overlays the oracle per eligible decision, gracefully falling
    // back to the blueprint grade on any oracle failure/timeout. Default stays
    // the pure-JS blueprint grader.
    const useOracle = body.oracle === true;
    // entryPrior toggles the full-ring realistic 3rd-street entry prior on the
    // ORACLE opponent range (razz only; default ON). Pass body.entryPrior:false
    // to A/B the prior's grade impact (prior OFF = the wide HU-blueprint range).
    const oracleOpts = { seed, samples: 2000, game, entryPrior: body.entryPrior };
    const graded = useOracle
      ? await razzGrade.gradeHandWithOracle(hr, getTrainerBp(game.id), oracleOpts)
      : razzGrade.gradeHand(hr, getTrainerBp(game.id), { seed, samples: 2000, game });
    const grades = graded.grades.map(g => {
      const dec = hr.decisions[g.gradeIdx];
      return {
        street: g.street,
        heroActionId: g.chosen,
        heroActionLabel: game.actionLabel(g.chosen, dec.state),
        gtoMix: {
          actions: g.gtoMix.actions,
          labels: g.gtoMix.actions.map(id => game.actionLabel(id, dec.state)),
          probs: g.gtoMix.probs,
        },
        perActionEV: g.perActionEV,
        bestActionId: g.bestAction,
        evLoss: g.evLoss,
        evLossSE: g.evLossSE,
        // oracle metadata (present only when oracle grading is on)
        gradeSource: g.gradeSource,
        blueprintEvLoss: g.blueprintEvLoss,
        // HONEST self-consistency gauge (Fix 2): the grade is trusted on
        // EV-CONVERGENCE, not on the resolver's own <0.06 exploitability bar. At
        // the trainer default (300 iters) the resolver's self-play gap is ~0.33 —
        // that is NOT a "grade broken / not fully solved" signal, so we surface it
        // under an honest name and publish an EV-convergence trust flag instead.
        oracleGradeTrusted: g.oracleGradeTrusted,
        oracleGradeTrust: g.oracleGradeTrust,
        oracleResolveExploitability: g.oracleResolveExploitability,
        oracleFullySolved: g.oracleFullySolved,
        oracleIters: g.oracleIters,
        // BACK-COMPAT alias (unchanged key; no client thresholds on it).
        oracleExploitability: g.oracleExploitability,
        // ── RANGE-SENSITIVE honesty flag (present only when oracle grading is on) ──
        // rangeSensitive → best action flipped / evLoss spread > ~2 chips across a
        // prior ensemble; SHOWN but chargedEvLoss zeroed ("shown, not charged").
        // For STUD, whether chargedEvLoss is actually zeroed is gated in the grader
        // by STUD_RANGE_FLAG (parent's deploy decision); the flag is always shown.
        rangeSensitive: g.rangeSensitive,
        rangeSensitiveSpread: g.rangeSensitiveSpread,
        rangeSensitiveFlip: g.rangeSensitiveFlip,
        chargedEvLoss: g.chargedEvLoss,
        // ── 6th-STREET oracle metadata (present only for gradeSource==='oracle-6th') ──
        // Approximate bucketed 6th->7th grade: SHOWN, never charged; the abstraction-gap
        // badge is per-game (stud8 tight, razz coarse). forwardMode + oracle6th* let the
        // client render this distinct from the near-exact 7th 'oracle'.
        forwardMode: g.forwardMode,
        oracle6thApproximate: g.oracle6thApproximate,
        oracle6thAbstractionChips: g.oracle6thAbstractionChips,
        // 5th-street oracle (net-leaf, gradeSource==='oracle-5th'): approximate
        // laddered grade, SHOWN not charged. gradeSource/forwardMode/chargedEvLoss/
        // oracleGradeTrust already flow through above.
        oracle5thApproximate: g.oracle5thApproximate,
      };
    });

    res.json({
      state: razzToState(term, heroSeat, hr.decisions, game, hr.deadCards),
      legalActions: null,
      handOver: true,
      result,
      grades,
    });
  } catch (error) {
    console.error(`${game.id} trainer step error:`, error);
    res.status(500).json({ error: `Failed to step ${game.id} hand` });
  }
}

// DRAW-game step. Same contract as trainerStep but routed through the draw
// engine + draw-trainer grader. legalActions carry discardIdx at draw nodes; the
// terminal reveals the opponent only on showdown and emits both 'bet' and 'draw'
// kind grades.
async function drawTrainerStep(game, req, res) {
  try {
    const body = req.body || {};
    const seed = body.seed | 0;
    const heroActions = Array.isArray(body.heroActions) ? body.heroActions : [];
    if (body.seed == null) return res.status(400).json({ error: 'seed is required' });

    let r;
    try {
      r = replayDraw(seed, heroActions, game);
    } catch (e) {
      if (e.illegal) return res.status(400).json({ error: e.message });
      throw e;
    }
    const heroSeat = r.heroSeat;

    if (!r.done) {
      // Hero's turn: bet OR draw legalActions (draw entries carry discardIdx).
      // At a DRAW node, drawDecision signals a draw decision + carries the hero's
      // current cards so the GUI does card-click discard selection; the hero
      // submits an explicit 'd:<thrown>' action (the abstraction options in
      // legalActions are the RECOMMENDED hint). Null at a betting node.
      const legalActions = drawLegalActions(game, r.state, r.acts);
      const drawDecision = drawDecisionMeta(game, r.state);
      return res.json({
        state: drawToState(r.state, heroSeat, r.decisions, game),
        legalActions,
        drawDecision,
        handOver: false,
      });
    }

    // Terminal: build result + grades via the draw grader.
    const hr = r.handRecord;
    const term = r.terminal;
    const result = drawResultPayload(game, term, hr.utility[heroSeat], heroSeat);

    // ADAPTIVE post-hand grading — early-street draw/bet decisions roll out through
    // chance nodes, so a fixed small sample count leaves their paired evLoss SE at
    // ±1.5–2 chips (noisy/untrustworthy grades). targetSE drives each noisy
    // (mc-forward) node's SE down to ~0.3 chips by averaging more independent
    // rollouts per particle (gradeHand doubles evRepeats up to maxRepeats), while
    // leaving the trusted EXACT-FORWARD (post-last-draw) grades byte-identical.
    // Tuning: targetSE 0.3 + maxRepeats 16 → early-street SE p90 ~2.0 → ~0.8 chips,
    // per-hand wall-time ~0.15–0.2s (well under any interactive budget).
    //
    // Oracle grading is OPT-IN (body.oracle === true): for POST-LAST-DRAW (street 3)
    // hero BET decisions the grade is sourced from the TRUE-GTO exact draw
    // re-solver (gradeHandWithOracle) instead of the bucketed blueprint. It is
    // offered ONLY for the games with an M2 resolver (badugi/td27 — a5td has none);
    // gradeHandWithOracle overlays the oracle per eligible decision and gracefully
    // falls back to the blueprint grade on any oracle failure/timeout. Every other
    // decision (earlier streets, all draw decisions) stays blueprint. When oracle
    // is off the payload is byte-identical to the default draw path.
    const bpOpts = { seed, samples: 60, targetSE: 0.3, maxRepeats: 16, game };
    const useOracle = body.oracle === true && drawGrade.oracleEligible &&
      DRAW_ORACLE_GAMES[game.id] === true;
    const graded = useOracle
      ? await drawGrade.gradeHandWithOracle(hr, getTrainerBp(game.id), bpOpts)
      : drawGrade.gradeHand(hr, getTrainerBp(game.id), bpOpts);
    const grades = graded.grades.map(drawGradeToContract);

    res.json({
      state: drawToState(term, heroSeat, hr.decisions, game),
      legalActions: null,
      handOver: true,
      result,
      grades,
    });
  } catch (error) {
    console.error(`${game.id} draw trainer step error:`, error);
    res.status(500).json({ error: `Failed to step ${game.id} hand` });
  }
}

// Resolve :game to a registered trainer game module, or 404. The legacy
// /razz-trainer/* routes pin razz directly (no :game param).
function resolveTrainerGame(req, res) {
  const game = TRAINER_GAMES[req.params.game];
  if (!game) { res.status(404).json({ error: `Unknown trainer game '${req.params.game}'` }); return null; }
  return game;
}

// New game-parameterized routes: :game in {razz, stud8}. Each loads its own
// cached blueprint (solver/strategies/<game>.json) and threads the right game
// module + card<->string + actionLabel through the shared handlers.
//   POST /api/solver/trainer/:game/deal
//   POST /api/solver/trainer/:game/step
// A game whose blueprint the memory guard refused (BP_MAX_BYTES) must fail
// with an honest 503, not silently play a uniform-random bot.
function requireTrainerBp(game, res) {
  const bp = getTrainerBp(game.id);
  for (const k in bp) return true; // O(1) non-empty check (bp can be 788k keys)
  res.status(503).json({ error: `${game.id} trainer is temporarily unavailable on this server (blueprint too large for this instance)` });
  return false;
}
// Which games this server can deal, from the files alone: loading a blueprint to find out would cost the
// memory BP_MAX_BYTES is there to protect. Study hides the rest instead of answering 503 when one is tapped.
app.get('/api/solver/availability', (req, res) => {
  const cap = Number(process.env.BP_MAX_BYTES || 0);
  const onDisk = (file) => {
    try { const sz = fsSync.statSync(file).size; return !(cap > 0 && sz > cap); } catch { return false; }
  };
  const out = {};
  for (const id of new Set([...Object.keys(TRAINER_GAMES), ...Object.keys(solverGames)])) {
    out[id] = onDisk(path.join(__dirname, 'solver', 'strategies', `${id}.json`));
  }
  out.razz3 = onDisk(RAZZ3_BP_FILE);
  res.set('Cache-Control', 'no-store');
  res.json(out);
});
// --- PRE-DRAW RANGES ---------------------------------------------------------
// Served straight from two JSON files in the solver clone. Those files are not
// hand-written and they are not a transcription of the research document: each
// is written by the tool that OWNS its numbers, and the ladder file can only be
// produced by a PASSING run of `solver/multiway/range-doc-gate.js` -- the gate
// that holds `docs/LJ-OPENING-RANGE.md` to an independent re-derivation from the
// MCCFR snapshots. A drifted, unresolved or null-arm run writes nothing. So the
// numbers this route serves, the numbers in the document, and the numbers in the
// snapshots cannot silently disagree.
//   nodes: 36 gate-verified figures (the positional ladder, limped pots, 3-bet,
//          4-bet, and the 9 pooled hand groups at LJ and BTN)
//   hands: 250 rows -- the range as the concrete holdings the solve can tell
//          apart, at all four betting nodes
// WHY THE FILES AND NOT A SOLVE: this is a lookup, not a computation. Re-deriving
// it would mean a pass over 6 snapshots (a few minutes and hundreds of MB) to
// answer a question whose answer is fixed at the rung the document declares.
const RANGE_FILES = {
  td27: { nodes: 'td27-predraw-nodes.json', hands: 'td27-predraw-hands.json' },
};
const _rangeCache = {};
app.get('/api/solver/ranges/:gameId', authenticateToken, (req, res) => {
  const id = String(req.params.gameId || '');
  const files = RANGE_FILES[id];
  // A game with no range file is a 404, not an empty 200: an empty payload would
  // render as a page with no rows, which reads as "the solver plays nothing here".
  if (!files) {
    return res.status(404).json({ error: `no pre-draw ranges for '${id}' — td27 only` });
  }
  if (_rangeCache[id]) return res.json(_rangeCache[id]);
  const fsSync = require('fs'); // top-level fs is the promises API
  // RANGES_DIR overrides where the files are read from. It exists because this
  // project's solver is reached through a junction whose location is already
  // environment-dependent (the two-clone discipline), and because the refusal
  // branches below have to be DEMONSTRATED by a test -- and the only other way
  // to demonstrate them is to perturb the shipped data file, which a test killed
  // mid-run then leaves perturbed. That happened once, to this very file, from a
  // `| head` closing the pipe. It changes WHERE the data is read, never whether
  // the checks run, so a run under it is still a real exercise of this handler.
  const dir = process.env.RANGES_DIR || path.join(__dirname, 'solver', 'draw-trainer', 'ranges');
  try {
    const nodes = JSON.parse(fsSync.readFileSync(path.join(dir, files.nodes), 'utf8'));
    const hands = JSON.parse(fsSync.readFileSync(path.join(dir, files.hands), 'utf8'));
    // REFUSE A FILE THAT PARSED BUT CARRIES NOTHING. An empty rows array is valid
    // JSON and would serve a 200 with a blank table -- the shape this project
    // keeps paying for, where an absent answer is indistinguishable from a real
    // one. Say it is unavailable instead.
    if (!nodes.rows || !nodes.rows.length || !hands.lines || !hands.lines.length) {
      console.warn(`[ranges] ${id}: a range file parsed but is empty`);
      return res.status(503).json({ error: 'The pre-draw ranges are not available on this build.' });
    }
    // The gate writes `verified` and only writes at all on a pass; check it here
    // too, because this route is where a stale hand-edited file would surface.
    if (nodes.verified && (nodes.verified.drifted || nodes.verified.unresolved)) {
      console.warn(`[ranges] ${id}: nodes file reports drifted/unresolved figures`);
      return res.status(503).json({ error: 'The pre-draw ranges did not pass their gate.' });
    }
    const out = { game: id, nodes, hands };
    _rangeCache[id] = out;
    res.set('Cache-Control', 'public, max-age=3600');
    res.json(out);
  } catch (e) {
    // Same failure mode as requireSolverOptional above: the solver clone this
    // build fetched can be behind the repo that has these files. Log once, 503.
    console.warn(`[ranges] ${id} unavailable in this build's solver: ${e.message}`);
    res.status(503).json({ error: 'The pre-draw ranges are not available on this build.' });
  }
});
app.post('/api/solver/trainer/:game/deal', authenticateToken, (req, res) => {
  const game = resolveTrainerGame(req, res); if (!game) return;
  if (!requireTrainerBp(game, res)) return;
  trainerDeal(game, req, res);
});
app.post('/api/solver/trainer/:game/step', authenticateToken, (req, res) => {
  const game = resolveTrainerGame(req, res); if (!game) return;
  if (!requireTrainerBp(game, res)) return;
  Promise.resolve(trainerStep(game, req, res)).catch(err => {
    console.error(`${game.id} trainer step (async) error:`, err);
    if (!res.headersSent) res.status(500).json({ error: `Failed to step ${game.id} hand` });
  });
});

// ── MULTIWAY (3-player razz) TRAINER — trainer3 ───────────────────────────────
// The 3-seat analogue of the heads-up stud trainer above. Stateless + seeded-
// deterministic: a hand is REPLAYED from `seed` on every request — makeRng(seed)
// drives the deal + the TWO non-hero seats' blueprint σ-sampling + chance; the
// hero's actions are injected from the request body. Same seed + same heroActions
// ⇒ byte-identical replay. The engine (solver/multiway/razz3-game.js) and the
// grader (solver/multiway/grade3.js) are the FROZEN, gated foundation — this is
// pure wiring on top of them.
//
//   POST /api/solver/trainer3/razz3/deal  {}                     -> { seed, heroSeat, game, state }
//   POST /api/solver/trainer3/razz3/step  { seed, heroActions:[] } -> { state, legalActions|null, handOver, result?, grades?, profile? }
//
// HONESTY (product requirement, general-sum 3-player razz has NO equilibrium):
// grade3 already bans the GTO label (grade7.gradeLabel throws on "gto") and
// stamps `certified-EV-loss-vs-stated-profile`. Every field this endpoint emits
// is framed as EV-loss-vs-the-stated-profile; the exploitability number is
// carried as a per-seat LOWER bound (exploitLowerBound). No "GTO"/"equilibrium"/
// "optimal"/"solved" strings anywhere in this section or its payloads.
// ── DRAW STUDY: price EVERY betting and drawing option at one decision ──────
//
//   POST /api/solver/draw-study
//     { game, hero, opp?, hist?, seat?, mode: 'steps'|'now', shuffles?, particles?,
//       rangeSeeds?, seed? }
//
// The HTTP face of `solver/draw-trainer/study/` (whose CLI is study/cli.js). It
// answers the four things that tool exists for: play a hand from any street and
// either seat, offer EVERY betting and drawing option, give the EV of each
// against the others, and take a hand history up to the 3rd draw and price the
// decision you are FACING.
//
// WHY IT PRICES MORE THAN THE BLUEPRINT OFFERS. `cfg.drawOptions` offers at most
// 2 of 6 draw counts with ONE card-set each from `chooseKeep` — 2 of the 32 legal
// discard subsets in td27/a5td, 2 of 16 in badugi — and a made hand gets [0]
// only, a forced pat. The drill therefore grades a student against two options
// and clamps anything better away (`grade.js` does `Math.max(0, best - chosen)`).
// `study/ev.allActions` replaces that with every subset, so the table can show
// the best play was not on the menu. `offered` per row is what the drill could
// have named.
//
// TWO MODES, AND NO THIRD. `steps` runs `buildLine` only — no pricing, instant —
// and reports whose turn it is, what is legal, and which actions the BLUEPRINT
// guessed. `now` runs `walk({skipPast:true})`, pricing only the open decision.
// There is deliberately no server-side `auto`: the CLI's --auto is a loop with
// its own tied-band guard, and the UI gets play-to-showdown for free and better
// by appending the hero's CHOSEN action to `hist` and re-posting — the user
// picks, instead of the blueprint picking for them.
//
// 🛑 TWO HONESTY RULES THIS ENDPOINT MUST NOT BREAK:
//  1. Only street-3 BETTING is exact — the one deal-free betting round, so its
//     forward pass samples no chance nodes. `exactForward` comes from the
//     engine's own flag via evTable, NEVER from a table here: hardcoding a
//     per-street accuracy map is how `_NET_CERT_SB = 0.059` once shipped against
//     a measured 0.47-0.51 SB. Everything else is Monte-Carlo and UNCERTIFIED,
//     and `trust` says so in the payload rather than leaving it implied.
//  2. The tied band is not a ranking. Rows inside it are not separable at the
//     evidence bought, and row ORDER inside it is noise. `tied` and `bandWidth`
//     carry that so the client can render them as equals.
//
// ⚠ CONCURRENCY. This box also runs datagen, so shuffles/particles/rangeSeeds are
// CAPPED — a browser must not be able to start an unbounded solve. `budget` in
// the payload reports what was actually used, not what was asked for, because a
// silently downgraded request that still prints confident numbers is the failure
// mode this whole tool has been correcting.
// OPTIONAL on purpose (2026-11-01). Render clones the solver from GitHub at build time (build.js), and
// the draw study's modules can be ahead of that clone (they were: every deploy from 2026-10-26 to
// 2026-11-01 built, then exited 1 at this require, and production stayed on the 10-24 build without a
// word). A missing study module logs once and turns the two study routes into a 503; nothing else
// about the server depends on them. Any other failure in these modules still throws, as before.
function requireSolverOptional(p) {
  try { return require(p); } catch (e) {
    if (e && e.code === 'MODULE_NOT_FOUND' && String(e.message).includes(p.replace(/^\.\//, ''))) {
      console.warn(`[draw-study] ${p} is not in this build's solver: the draw study routes are off`);
      return null;
    }
    throw e;
  }
}
const { priceDrillDraw, replayRealHand, priceForcedDraw, parseSeatedHist } = require('./lib/drill-study');
const drawStudyLine = requireSolverOptional('./solver/draw-trainer/study/line');
const drawStudyEv = requireSolverOptional('./solver/draw-trainer/study/ev');
const drawStudyWalk = requireSolverOptional('./solver/draw-trainer/study/walk');
const drawLbr = requireSolverOptional('./solver/lbr-draw');
const { cardStr: drawCardStr } = require('./solver/engine/cards');
const drawStudyReady = !!(drawStudyLine && drawStudyEv && drawStudyWalk && drawLbr);
const drawStudyOff = (res) => res.status(503).json({ error: 'The draw study is not available on this build.' });

const DRAW_STUDY_GAMES = { td27: 1, a5td: 1, badugi: 1 };
const DRAW_STUDY_CAP = { shuffles: 16, particles: 400, rangeSeeds: 4, rows: 40 };
const _drawStudyMemo = {};

function drawStudyGame(gameId, res) {
  if (!DRAW_STUDY_GAMES[gameId]) {
    res.status(404).json({ error: `draw study supports td27, a5td and badugi — not '${gameId}'` });
    return null;
  }
  const game = solverGames[gameId];
  if (!game) { res.status(404).json({ error: `unknown game '${gameId}'` }); return null; }
  if (!_drawStudyMemo[gameId]) { drawLbr.memoizeCfg(game); _drawStudyMemo[gameId] = 1; }
  return game;
}

// `drawn` in a study request: the hero's real replacements, from the replayer's "Study this draw". Then
// the hand is the one that was played, not one dealt from an invented deck (lib/drill-study.js).
// -> the replay, or null with the refusal already sent.
function drawStudyRealHand(res, { game, smap, b, hero, opp, seat, seed }) {
  let drawn;
  try { drawn = drawStudyLine.parseCards(String(b.drawn || ''), 'drawn'); }
  catch (e) { res.status(400).json({ error: e.message, field: 'drawn' }); return null; }
  const tokens = parseSeatedHist(b.hist);
  if (!tokens) {
    res.status(400).json({ error: 'with real cards, every history token needs its seat, as in 1:k 0:b', field: 'hist' });
    return null;
  }
  const real = replayRealHand({
    game, smap, walk: drawStudyWalk, play: drawPlay, L: drawStudyLine, cardStr: drawCardStr,
    hero, opp, heroSeat: seat, tokens, drawn, seed, pickSeed: seed,
  });
  if (real.refused) {
    res.status(422).json({ error: 'This hand cannot be replayed in the solver', detail: real.refused });
    return null;
  }
  if (b.spotStreet !== undefined && b.spotStreet !== null) {
    const at = real.at;
    if (at.phase !== 'draw' || at.toAct !== seat || at.street !== Number(b.spotStreet)) {
      res.status(422).json({
        error: 'This history does not reach your draw',
        detail: `it stops at street ${at.street} ${at.phase}, seat ${at.toAct} to act. Check the betting recorded on this street.`,
      });
      return null;
    }
  }
  return real;
}

function drawStudyTableOut(t) {
  return {
    street: t.street, phase: t.phase,
    rows: t.rows.slice(0, DRAW_STUDY_CAP.rows).map((r) => ({
      action: r.action, ev: r.ev, evBB: r.ev / 4,
      sd: r.sd, se: r.se, seIsLowerBound: !!r.seIsLowerBound,
      diff: r.diff, tied: !!r.tied, offered: !!r.offered,
    })),
    nRows: t.rows.length, bandWidth: t.bandWidth,
    wide: !!t.wide, offeredActions: t.offered || [],
    bandRule: t.bandRule || null, seRule: t.seRule || null, gates: t.gates || null,
    exactForward: t.exactForward === true,
  };
}

function drawStudyTrust(table) {
  return {
    level: table && table.exactForward ? 'exact-forward' : 'monte-carlo-uncertified',
    note: table && table.exactForward
      ? 'Street-3 betting is the one deal-free betting round, so the forward pass samples no '
        + 'chance nodes. Certified against the exact post-last-draw oracle (worst |diff| '
        + '8.9e-15) and deterministic across repeat counts.'
      : 'MONTE-CARLO FORWARD: the continuation samples chance nodes. No draw phase has ever '
        + 'been scored against an exact solve, so treat the LEVEL as uncertified. The tied '
        + 'band remains a valid statement about SEPARATION.',
    bandIsNotARanking: true,
    seCoversRangeAxis: !!(table && table.seRule && table.seRule.lowerBound === false),
    villainContinuation: 'blueprint, not equilibrium — right for grading play against this '
      + 'bot, wrong to quote as GTO (measured gap up to 18.9 chips)',
    deadCards: 'excluded from the EV evaluation; the blueprint POLICY cannot see them '
      + '(bounded at ~0.46 chips and behaving like zero)',
  };
}

app.post('/api/solver/draw-study', authenticateToken, (req, res) => {
  if (!drawStudyReady) return drawStudyOff(res);
  const b = req.body || {};
  const gameId = String(b.game || 'td27');
  const game = drawStudyGame(gameId, res);
  if (!game) return;

  // the blueprint through the SAME lazy loader and memory guard the trainer
  // routes use — never a second copy of a 10-60 MB file in this process
  const bpRaw = getTrainerBp(gameId);
  let bpEmpty = true;
  for (const k in bpRaw) { bpEmpty = false; break; }
  if (bpEmpty) {
    // ⚠ HONEST IS NOT THE SAME AS ACTIONABLE. This refused correctly but said
    // nothing about WHY one game in the dropdown behaves differently from the
    // other two: a5td's blueprint is 44 MB, gitignored, and therefore absent
    // from solver/strategies, which is the only place `loadSolverStrategy`
    // looks. Measured: the exact grade WORKS for a5td when pointed at the
    // staged file, so the game is fine and only the deployment is not.
    // Per CLAUDE.md the staging is a per-deployment operator decision, so this
    // names it rather than wiring a 44 MB path on its own.
    return res.status(503).json({
      error: `${gameId} blueprint is not installed on this server`,
      detail: gameId === 'a5td'
        ? 'a5td\'s blueprint is 44 MB and gitignored, so it is not in solver/strategies. '
          + 'The solver itself handles a5td fine (verified against the staged copy); only '
          + 'this deployment lacks the file. Staging it is an operator decision.'
        : 'the villain continuation and the sigma fill both need it. Refusing rather than '
          + 'playing a uniform-random bot and calling the result an EV.',
      game: gameId,
      installed: false,
    });
  }
  const smap = drawPlay.strategyMapOf(bpRaw);

  let hero, opp = null;
  try { hero = drawStudyLine.parseCards(String(b.hero || ''), 'hero'); }
  catch (e) { return res.status(400).json({ error: e.message, field: 'hero' }); }
  if (b.opp) {
    try { opp = drawStudyLine.parseCards(String(b.opp), 'opp'); }
    catch (e) { return res.status(400).json({ error: e.message, field: 'opp' }); }
  }
  const seat = b.seat === undefined ? 0 : Number(b.seat);
  if (!(seat === 0 || seat === 1)) {
    return res.status(400).json({ error: '`seat` must be 0 or 1 (heads-up)', field: 'seat' });
  }

  // ⚠ The `*` in a history is a PROVENANCE MARKER, not noise: the tool prints it
  // on actions the BLUEPRINT guessed. `normalizeHist` strips it so the token is
  // legal AND reports how many carried it, so a round trip cannot silently
  // relabel the blueprint's guesses as things the user entered.
  const parsed = drawStudyLine.parseHist(b.hist === undefined ? '' : String(b.hist));

  const seed = Number.isFinite(Number(b.seed)) ? Number(b.seed) : 777;
  let real = null;
  if (b.drawn !== undefined) {
    real = drawStudyRealHand(res, { game, smap, b, hero, opp, seat, seed });
    if (!real) return;
    opp = real.hands[1 - seat];
  }
  const hist = real ? real.hist : parsed.hist;
  const cap = (v, d, m) => Math.max(1, Math.min(m, Number.isFinite(Number(v)) ? Number(v) : d));
  const shuffles = cap(b.shuffles, 8, DRAW_STUDY_CAP.shuffles);
  const particles = cap(b.particles, 200, DRAW_STUDY_CAP.particles);
  const rangeSeeds = cap(b.rangeSeeds, 1, DRAW_STUDY_CAP.rangeSeeds);
  const mode = b.mode === 'now' ? 'now' : 'steps';

  // ── a villain the entered history is actually POSSIBLE for ───────────────
  // The villain's own hand governs their draw legality (`legalActions` consults
  // only `cfg.drawOptions(hand)`), so an invented villain usually cannot take the
  // count a history records — measured at 136 of 200 sampled hands. Rejection-
  // sample rather than fail with a message that blames the wrong thing.
  let oppTries = 0;
  if (!opp) {
    const want = game.cfg.handSize || 5;
    for (let k = 0; k < 400; k++) {
      const used = new Set(hero);
      const cand = drawStudyLine.remainingDeck([hero, []], seed + k * 7919)
        .filter((c) => !used.has(c)).slice(0, want);
      const hs = seat === 0 ? [hero, cand] : [cand, hero];
      try {
        drawStudyLine.validateHands(game, hs);
        drawStudyWalk.buildLine(game, smap, hs, [], seat,
          { seed: seed, hist: hist, future: drawStudyLine.remainingDeck(hs, seed) });
        opp = cand; oppTries = k + 1; break;
      } catch (e) { /* this villain cannot take the entered line; draw another */ }
    }
    if (!opp) {
      return res.status(422).json({
        error: 'no villain hand is consistent with that history',
        detail: 'the villain\'s own cards govern their draw legality, so a history recording '
          + 'a count their hand cannot take is unreachable. Pass `opp` explicitly, or check '
          + 'the draw counts in the history.',
      });
    }
  }

  const hands = seat === 0 ? [hero, opp] : [opp, hero];
  try { drawStudyLine.validateHands(game, hands); }
  catch (e) { return res.status(400).json({ error: e.message }); }
  const future = real ? real.future : drawStudyLine.remainingDeck(hands, seed * 7 + 3);

  // ── run it ───────────────────────────────────────────────────────────────
  // `steps` uses buildLine ALONE. walk() has no "don't price" option -- checked
  // rather than assumed: its options are N/evParticles/future/game/hands/
  // heroActions/heroSeat/hist/onlyLast/rangeSeeds/repeats/seed/shuffles/
  // skipPast/strategyMap -- so routing `steps` through walk would pay for pricing
  // nobody asked for and make the instant mode seconds slow.
  const common = {
    game: game, strategyMap: smap, hands: hands, heroSeat: seat,
    hist: hist, seed: seed, N: particles, shuffles: shuffles,
    repeats: 8, evParticles: 60, rangeSeeds: rangeSeeds, future: future,
  };
  let built, openTable = null, openRefused = null;
  try {
    built = drawStudyWalk.buildLine(game, smap, hands, [], seat,
      { seed: seed, hist: hist, future: future });
  } catch (e) {
    return res.status(400).json({ error: e.message, where: 'buildLine' });
  }

  // A made hand's draw from the replayer: the walk has gone on past it, so the spot is that node.
  const forcedOpen = real && real.forcedOpen ? real.forcedOpen : null;
  if (mode === 'now' && forcedOpen) {
    try {
      const t = priceForcedDraw({
        game, smap, ev: drawStudyEv, play: drawPlay, real, heroSeat: seat,
        budget: { shuffles, particles, rangeSeeds, seed },
      });
      if (t && t.rows && !t.error) openTable = t;
      else openRefused = (t && t.error) || 'no table came back';
    } catch (e) { openRefused = e.message; }
  } else if (mode === 'now' && !built.terminal) {
    // 🛑 THE OPEN DECISION IS NOT IN THE RECORD, and `skipPast: true` alone
    // returns NO table at all -- I wrote that first and a standalone check said
    // "0 priced table(s)". `buildLine` breaks when the hero queue empties BEFORE
    // recording the node it stopped at, so there is nothing for walk() to price.
    // The CLI's fix is the one to mirror: OPEN that node with a placeholder legal
    // action so it lands in the record, then price only the last table.
    // `evTable` prices every action at a decision regardless of which was taken,
    // so the placeholder cannot bias the answer.
    let legal = [];
    try { legal = game.legalActions(built.endState); } catch (e) { legal = []; }
    // No non-hero branch: `buildLine` breaks only at `st.toAct === heroSeat` with
    // an empty hero queue -- a villain node is always filled from sigma and walked
    // past -- so a non-terminal endState is ALWAYS the hero's.
    if (legal.length >= 2) {
      let w2 = null;
      try {
        w2 = drawStudyWalk.walk(Object.assign({}, common,
          { heroActions: [legal[0]], onlyLast: true }));
      } catch (e) { openRefused = e.message; }
      const last = w2 && w2.tables && w2.tables.length
        ? w2.tables[w2.tables.length - 1] : null;
      if (!last || !last.table || last.table.error) {
        openRefused = openRefused
          || (last && last.table && last.table.error) || 'no table came back';
      } else if (last.table.street !== built.endState.street
                 || last.table.phase !== built.endState.phase) {
        // refuse rather than guess: a table from a different node would be a
        // confident answer to a question nobody asked
        openRefused = 'the table came back at street ' + last.table.street + ' '
          + last.table.phase + ' but the open decision is street '
          + built.endState.street + ' ' + built.endState.phase;
      } else {
        openTable = last.table;
      }
    } else {
      openRefused = legal.length === 1
        ? 'the open node has ONE legal action, so it is forced, not a decision'
        : 'the open node has no legal actions';
    }
  }

  const steps = (forcedOpen ? built.line.slice(0, forcedOpen.gradeIdx) : (built.line || [])).map((x, i) => ({
    i: i, actor: x.actor, action: x.action, src: x.src,
    guessed: x.src === 'sigma', you: x.actor === seat,
  }));

  let next = null;
  if (forcedOpen) {
    next = {
      seat: seat, you: true, street: forcedOpen.street, phase: 'draw', legal: [forcedOpen.only],
      acceptsExplicitDiscard: false, forced: true,
    };
  } else if (!built.terminal && built.endState) {
    let legal = [];
    try { legal = game.legalActions(built.endState); } catch (e) { legal = []; }
    next = {
      seat: built.endState.toAct, you: built.endState.toAct === seat,
      street: built.endState.street, phase: built.endState.phase, legal: legal,
      // at a draw node the UI may also send an explicit `d:<cards>` — that is the
      // whole point of the tool, and the engine applies it via keepForDiscard
      acceptsExplicitDiscard: built.endState.phase === 'draw',
      hand: (built.endState.hands || [])[built.endState.toAct] ? undefined : undefined,
    };
  }

  const table = openTable && openTable.rows ? drawStudyTableOut(openTable) : null;

  const ended = built.terminal && !forcedOpen;
  const utility = ended && built.endState ? game.utility(built.endState) : null;
  const folded = !forcedOpen && built.endState && built.endState.folded !== null
    && built.endState.folded !== undefined ? built.endState.folded : null;

  const trust = drawStudyTrust(table);

  const warnings = [];
  if (parsed.nGuessed) {
    warnings.push(parsed.nGuessed + ' entered token(s) carried a `*`, meaning the blueprint '
      + 'guessed them on an earlier run. They are being replayed as if you entered them.');
  }
  if (built.histLeft > 0) {
    warnings.push(built.histLeft + ' entered action(s) were NEVER USED — the hand ended first.');
  }
  if (forcedOpen) {
    warnings.push('This is a made hand, and the solver only ever stands a made hand pat. The table '
      + 'prices breaking it anyway; the hand cannot be played on from a break.');
  }
  // With real cards the line was already checked seat by seat, so a forced node shifted nothing.
  if (built.forcedDuringHist > 0 && !real) {
    warnings.push(built.forcedDuringHist + ' FORCED node(s) were auto-applied while your '
      + 'history was read, which shifts every later token onto the other seat.');
  }
  if (table && table.gates && table.gates.ok === false) {
    warnings.push('POSTERIOR GATE FAILED (ess ' + table.gates.essLast + ' vs floor '
      + table.gates.essFloor + '): the opponent range collapsed, so the table is effectively '
      + 'answering from a fresh random deal. Raise particles.');
  }
  if (oppTries > 1) {
    warnings.push('the villain hand was rejection-sampled (' + oppTries + ' draws) to make '
      + 'your history legal for them; pass `opp` to pin it.');
  }
  if (openRefused) {
    warnings.push('the open decision was NOT priced: ' + openRefused);
  }

  res.json({
    ok: true, game: gameId, seat: seat,
    hero: hero.map(drawCardStr), opp: opp.map(drawCardStr),
    heroNow: real && real.heroNow ? real.heroNow.map(drawCardStr) : null,
    histEntered: hist, nGuessedIn: parsed.nGuessed,
    steps: steps, next: next,
    terminal: !!ended, utility: utility,
    heroBB: Array.isArray(utility) ? utility[seat] / 4 : null,
    folded: folded,
    line: steps.map((s) => s.actor + ':' + s.action + (s.guessed ? '*' : '')).join(' '),
    table: table, trust: trust, warnings: warnings,
    budget: { mode: mode, shuffles: shuffles, particles: particles,
      rangeSeeds: rangeSeeds, seed: seed, caps: DRAW_STUDY_CAP },
  });
});

// ── THE REPLAYER DRILL: the study tool's price for a draw the hero really faced ──
// POST /api/solver/trainer/:game/study-draw { seed, heroActions, index }
// `index` is the hero's draw within `heroActions`; everything before it replays the hand. The same
// budget as the Draw Study page's defaults, so the two answers read alike. See lib/drill-study.js.
app.post('/api/solver/trainer/:game/study-draw', authenticateToken, (req, res) => {
  if (!drawStudyReady) return drawStudyOff(res);
  const gameId = String(req.params.game || '');
  const game = drawStudyGame(gameId, res);
  if (!game) return;
  const bpRaw = getTrainerBp(gameId);
  let bpEmpty = true;
  for (const k in bpRaw) { bpEmpty = false; break; }
  if (bpEmpty) return res.status(503).json({ error: `${gameId} blueprint is not installed on this server` });

  const body = req.body || {};
  if (body.seed == null) return res.status(400).json({ error: 'seed is required' });
  const seed = body.seed | 0;
  const heroActions = Array.isArray(body.heroActions) ? body.heroActions.map(String) : [];
  const index = Number(body.index);
  if (!Number.isInteger(index) || index < 0 || index >= heroActions.length) {
    return res.status(400).json({ error: '`index` must point at one of heroActions' });
  }

  try {
    let r;
    try {
      r = replayDraw(seed, heroActions.slice(0, index), game);
    } catch (e) {
      if (e.illegal) return res.status(400).json({ error: e.message });
      throw e;
    }
    if (r.done || r.state.phase !== 'draw') {
      return res.status(400).json({ error: 'that action is not one of your draws in this hand' });
    }
    const budget = { shuffles: 8, particles: 200, rangeSeeds: 1, seed: 777 };
    const start = game.newHand(makeRazzRng(seed >>> 0));
    const priced = priceDrillDraw({
      game, smap: drawPlay.strategyMapOf(bpRaw), walk: drawStudyWalk, makeRng: makeRazzRng,
      start: { hands: start.hands, deck: start.deck },
      heroSeat: r.heroSeat, publicLine: r.publicLine, heroHand: r.state.hands[r.heroSeat],
      legal: r.acts, budget,
    });
    if (priced.refused) return res.status(422).json({ error: 'not priced', detail: priced.refused });

    const table = drawStudyTableOut(priced.table);
    const warnings = [];
    if (table.gates && table.gates.ok === false) {
      warnings.push('The opponent range collapsed at this decision, so the table is effectively '
        + 'answering from a fresh random deal.');
    }
    res.json({
      ok: true, game: gameId, street: r.state.street, phase: r.state.phase,
      heroAction: heroActions[index], table, trust: drawStudyTrust(table), warnings, budget,
    });
  } catch (error) {
    console.error(`${gameId} drill study error:`, error);
    res.status(500).json({ error: 'Failed to price that draw' });
  }
});

// ── DRAW STUDY: the EXACT last-draw grade ───────────────────────────────────
//
//   POST /api/solver/draw-study/exact
//     { game, hero, opp?, hist, seat, options:[...], cap?, iters?, particles? }
//
// The Monte-Carlo table (/api/solver/draw-study) prices every option but cannot
// certify the LEVEL of any of them. This certifies a shortlist: for each option
// it builds that option's post-draw hero range and solves the final betting
// round EXACTLY. Division of labour, and it is the point of having both -- cheap
// MC for breadth across all 32 subsets, the exact grade for the handful the band
// cannot separate.
//
// 🛑 THREE REFUSALS, EVERY ONE STRUCTURAL. None is a budget choice, and each
// would otherwise produce a confident number for a different question:
//
//  1. LAST DRAW ONLY (street 2). After it comes the final betting round, which
//     is what `resolve_draw_final` solves. A street-0 or street-1 draw has
//     further draws ahead and needs the 2-round tree or a certified net leaf.
//
//  2. SEAT 0 ONLY, and this one is subtle enough to be worth the paragraph.
//     MEASURED on all three games: after `c k` the engine fills seat 1's draw
//     and then gives seat 0 the action -- seat 1 (the BB) draws FIRST. So with
//     the hero at seat 0 the villain has ALREADY drawn when the hero decides,
//     which makes the particle posterior a POST-draw range and exactly what the
//     exact grade needs. With the hero at seat 1 the villain draws AFTERWARDS,
//     the posterior is a PRE-draw range, and feeding it in would silently answer
//     a different question -- the villain's own draw would never be applied.
//     Projecting it is a real computation, not a flag, so this refuses.
//
//  3. EXPLICIT DISCARDS ONLY. A count (`d2`) does not say WHICH cards go, and
//     naming the cards is the entire distinction this tool adds over the drill.
//     `d:Kd` and `d0` are accepted; a bare count is refused with that reason.
//
// ⚠ Certified means: the final betting round, EXACT given both post-draw ranges.
// The opponent range comes from the particle filter, so it is a POSTERIOR, not
// an equilibrium range -- `provenance` carries that and the client must not
// relabel it.
app.post('/api/solver/draw-study/exact', authenticateToken, (req, res) => {
  if (!drawStudyReady) return drawStudyOff(res);
  const b = req.body || {};
  const gameId = String(b.game || 'td27');
  const game = drawStudyGame(gameId, res);
  if (!game) return;

  const bpRaw = getTrainerBp(gameId);
  let bpEmpty = true;
  for (const k in bpRaw) { bpEmpty = false; break; }
  if (bpEmpty) {
    // same refusal as the Monte-Carlo route, same reason -- see it for why this
    // names the staging rather than wiring a path.
    return res.status(503).json({
      error: `${gameId} blueprint is not installed on this server`,
      detail: gameId === 'a5td'
        ? 'a5td\'s blueprint is 44 MB and gitignored. The solver handles a5td fine; this '
          + 'deployment lacks the file, and staging it is an operator decision.'
        : 'the exact grade needs the blueprint for the opponent posterior.',
      game: gameId, installed: false,
    });
  }
  const smap = drawPlay.strategyMapOf(bpRaw);

  let hero;
  try { hero = drawStudyLine.parseCards(String(b.hero || ''), 'hero'); }
  catch (e) { return res.status(400).json({ error: e.message, field: 'hero' }); }

  const seat = b.seat === undefined ? 0 : Number(b.seat);
  if (seat !== 0) {
    return res.status(422).json({
      error: 'the exact last-draw grade is available for seat 0 only',
      detail: 'Measured on all three games: seat 1 (the BB) draws FIRST, so at seat 0 the '
        + 'villain has already drawn and the particle posterior is a POST-draw range -- which '
        + 'is what the exact solve needs. At seat 1 the villain draws afterwards, the '
        + 'posterior is PRE-draw, and using it would silently never apply the villain\'s own '
        + 'draw. Projecting it is a real computation rather than a flag.',
    });
  }

  const parsed = drawStudyLine.parseHist(b.hist === undefined ? '' : String(b.hist));
  const seed = Number.isFinite(Number(b.seed)) ? Number(b.seed) : 777;
  const particles = Math.max(30, Math.min(400, Number(b.particles) || 200));

  // the villain: explicit, or rejection-sampled so the entered history is legal
  let opp = null;
  if (b.opp) {
    try { opp = drawStudyLine.parseCards(String(b.opp), 'opp'); }
    catch (e) { return res.status(400).json({ error: e.message, field: 'opp' }); }
  }
  let real = null;
  if (b.drawn !== undefined) {
    real = drawStudyRealHand(res, { game, smap, b, hero, opp, seat, seed });
    if (!real) return;
    opp = real.hands[1 - seat];
  }
  const hist = real ? real.hist : parsed.hist;
  if (!opp) {
    const want = game.cfg.handSize || 5;
    for (let k = 0; k < 400; k++) {
      const used = new Set(hero);
      const cand = drawStudyLine.remainingDeck([hero, []], seed + k * 7919)
        .filter((c) => !used.has(c)).slice(0, want);
      const hs = [hero, cand];
      try {
        drawStudyLine.validateHands(game, hs);
        drawStudyWalk.buildLine(game, smap, hs, [], seat,
          { seed: seed, hist: hist, future: drawStudyLine.remainingDeck(hs, seed) });
        opp = cand; break;
      } catch (e) { /* this villain cannot take the entered line */ }
    }
    if (!opp) {
      return res.status(422).json({ error: 'no villain hand is consistent with that history' });
    }
  }

  const hands = [hero, opp];
  try { drawStudyLine.validateHands(game, hands); }
  catch (e) { return res.status(400).json({ error: e.message }); }
  const future = real ? real.future : drawStudyLine.remainingDeck(hands, seed * 7 + 3);

  // find the OPEN decision and insist it is a last-draw node
  let built;
  try {
    built = drawStudyWalk.buildLine(game, smap, hands, [], seat,
      { seed: seed, hist: hist, future: future });
  } catch (e) {
    return res.status(400).json({ error: e.message, where: 'buildLine' });
  }
  if (built.terminal) {
    return res.status(422).json({ error: 'the hand is already over at that history' });
  }
  // 🛑 A MADE HAND'S LAST DRAW IS NOT THE OPEN DECISION, AND IT IS THE SPOT THIS
  // TOOL EXISTS FOR. The solver's draw action IS the count, so a made hand gets
  // `drawOptions == [0]` -- stand pat and nothing else -- and `buildLine`
  // auto-applies that forced node, leaving `endState` at street 3. The refusal
  // below is then TRUE and useless: the open decision really is street 3 bet.
  // MEASURED share of street-2 hero draw nodes with exactly one legal action
  // (solver/draw-trainer/measure/pat-node-incidence.js, 3,000 deals/game):
  // td27 8.58%, a5td 19.85%, badugi 0.00%. So this reached ~9% and ~20% of the
  // decisions the exact path serves, and they are the ones where the abstraction
  // offers least and this tool has most to say.
  //
  // ✅ The capability was already there and unused: `walk.js:223-245` prices these
  // from `built.forcedHeroDraws`, which stores the FULL CLONED STATE. The CLI uses
  // it; this route never called `walk` at all.
  //
  // ⚠ USE `f.gradeIdx` UNCLAMPED. walk.js records the lesson in its own comment: a
  // `Math.min(f.gradeIdx, decs.length - 1)` clamp "looked safe and was a WRONG
  // POSTERIOR" -- when the forced node is the last reached, f.gradeIdx ===
  // decisions.length, and the clamp walked the belief one decision SHORT, dropping
  // the villain action that closed the previous betting round. It "mis-priced
  // exactly the 'should I break this made hand?' table (ess 313.7 printed vs 298.9
  // correct)", and was audited safe unclamped over 758 forced nodes.
  let st = built.endState;
  let forcedGi = null;
  let forcedOnly = null;
  if (st.street !== 2 || st.phase !== 'draw') {
    const f = (built.forcedHeroDraws || []).find(
      (x) => x && x.street === 2 && x.state && x.state.phase === 'draw'
             && Number(x.state.toAct) === seat);
    if (f) {
      st = f.state;
      forcedGi = f.gradeIdx;
      forcedOnly = f.only;
    }
  }
  if (st.street !== 2 || st.phase !== 'draw') {
    return res.status(422).json({
      error: 'the exact grade covers the LAST draw only',
      detail: `the open decision is street ${st.street} ${st.phase}. After the last draw `
        + '(street 2) comes the final betting round, which is what the exact resolver solves; '
        + 'an earlier draw has further draws ahead of it.',
      openStreet: st.street, openPhase: st.phase,
      // Say whether a forced last draw was looked for and not found, so a reader
      // can tell "wrong street" from "pat node the search missed".
      forcedLastDrawFound: false,
    });
  }
  // ⚠ THIS CHECK CANNOT CURRENTLY FIRE, AND IT IS KEPT ANYWAY — but do NOT count it
  // as defence in depth. A 2026-10-26 audit reported it as "a second, independent
  // backstop" that would catch a seat-0 claim over a seat-1 node. It would not:
  // `buildLine`'s only non-terminal exit is
  // `if (st.toAct === heroSeat) { if (!heroQueue.length) break; }` (walk.js:144-146),
  // and this route passes `heroActions = []`, so the queue is always empty and the
  // walk can only stop where the hero is already to act. MEASURED, not read:
  // 0 mismatches over 146 non-terminal exits across all three games and both seats
  // (scratch harness replicating this call shape).
  //
  // So the real seat protection is the 422 at the top of this route, and this is an
  // INVARIANT ASSERTION rather than a guard. It is worth keeping for one reason: the
  // forced-last-draw path above can now reassign `st` from `built.forcedHeroDraws`,
  // and it filters on `state.toAct === seat` itself. If that filter is ever dropped,
  // this line is what catches it. That is a narrow and real purpose, and it is not
  // the one the audit credited it with.
  if (st.toAct !== seat) {
    return res.status(422).json({
      error: 'the open decision is not the hero\'s',
      detail: 'invariant violated: the walk or the forced-last-draw lookup produced a'
        + ' node where the hero is not to act. This is not expected to be reachable.',
      toAct: st.toAct, seat: seat,
    });
  }

  // ── the options, as KEEP sets ────────────────────────────────────────────
  const cardStr = drawCardStrFn();
  const heroNow = (st.hands[seat] || []).slice();
  const heroStrs = heroNow.map(cardStr);
  const rawOpts = Array.isArray(b.options) ? b.options : [];
  if (!rawOpts.length) {
    return res.status(400).json({
      error: 'missing `options`',
      detail: 'send the actions to certify -- typically the band the Monte-Carlo table could '
        + 'not separate. Each is a full exact solve (~0.2-6 s), so the caller chooses which.',
      heroAtDecision: heroStrs,
    });
  }
  const keeps = [];
  const labels = [];
  for (const raw of rawOpts) {
    const tok = String(raw);
    if (tok === 'd0' || tok === 'd:') { keeps.push(heroStrs.slice()); labels.push(tok); continue; }
    if (tok.slice(0, 2) === 'd:') {
      let thrown;
      try { thrown = drawPlay.parseDiscard(tok).map(cardStr); }
      catch (e) { return res.status(400).json({ error: `cannot read discard ${tok}: ${e.message}` }); }
      const bad = thrown.filter((c) => heroStrs.indexOf(c) < 0);
      if (bad.length) {
        return res.status(400).json({
          error: `discard ${tok} names ${bad.join(',')}, which the hero does not hold`,
          heroAtDecision: heroStrs,
        });
      }
      const set = new Set(thrown);
      keeps.push(heroStrs.filter((c) => !set.has(c)));
      labels.push(tok);
      continue;
    }
    // 🛑 A BARE COUNT IS REFUSED, ON PURPOSE. `d2` does not say which two cards
    // go, and naming them is the whole distinction this tool adds over the drill
    // -- silently picking for the caller (as chooseKeep does) would answer a
    // question they did not ask and look like an exact grade while doing it.
    return res.status(400).json({
      error: `option ${tok} is a COUNT, not a discard`,
      detail: 'the exact grade needs to know WHICH cards go: pass d:<cards> (e.g. d:Kd) or d0. '
        + 'A count would make this pick the cards for you, which is exactly what the drill '
        + 'already does and what this tool exists to go beyond.',
    });
  }

  // ── the opponent's POST-draw range, from the particle posterior ──────────
  // `particlesToRange` is grade.js's own sampler and is used rather than a new
  // one: it takes a SYSTEMATIC (evenly-strided) sample across the reach-sorted
  // range, NOT a top-K-by-mass head, because top-K biases the solve on a flat
  // range -- the "flat-range top-K trap" the stud oracle already demonstrated.
  const instr = { fallbacks: 0, collapses: 0 };
  let post;
  try {
    const rec = drawPlay.buildHandRecord(
      { hands: hands.map((h) => h.slice()), future: future },
      built.line, { game: game, heroSeat: seat });
    // At a forced last-draw node the belief must be walked to THAT node, not to
    // the end of the record. Unclamped, per walk.js's audited note above.
    let gi = forcedGi === null ? rec.decisions.length : forcedGi;
    post = drawGrade.buildPosterior(game, smap, rec, gi, seat, particles,
      makeSolverRng(seed * 7919 + 11), instr);
  } catch (e) {
    return res.status(500).json({ error: 'could not build the opponent posterior: ' + e.message });
  }
  if (!post || !post.parts || !post.parts.length) {
    return res.status(422).json({ error: 'the opponent posterior is empty at that history' });
  }
  const oppCap = Math.max(8, Math.min(60, Number(b.oppCap) || 40));
  const { range, distinct } = drawGrade.particlesToRange(post.parts, oppCap);
  if (!range.length) {
    return res.status(422).json({ error: 'the opponent range came out empty' });
  }
  const oppRange = range.map((r) => [r.hand.map(cardStr), r.w]);

  // ── the exact solve, through the SAME bridge production uses ─────────────
  const bridge = require('./solver/razz-trainer/oracle-bridge');
  const cap = Math.max(90, Math.min(360, Number(b.cap) || 180));
  const iters = Math.max(50, Math.min(800, Number(b.iters) || 200));
  // a full CFR solve per option: ~0.2 s pat, ~1 s for a 1-card draw, ~5 s for a
  // 2-card draw at cap 180. The per-request override exists because the worker
  // default is 20 s and a timeout here falls back SILENTLY.
  const timeoutMs = Math.min(240000, 20000 + keeps.length * 25000);
  const contrib = st.contrib ? [st.contrib[0], st.contrib[1]] : [2, 2];

  // 🛑 SEND THE NODE'S POSITION. WITHOUT IT THE SOLVE ROOTS THE FINAL BETTING
  // ROUND WITH THE WRONG PLAYER, AND EVERY "CERTIFIED" NUMBER THIS ROUTE RETURNS
  // IS A LEVEL ERROR. Found by a 16-agent adversarial audit, 2026-10-26:
  //   this payload            no `to_act` -- it forwarded `contrib`, so POSITION
  //                           was the one piece of the node left behind
  //   oracle_worker.py:233    start["toAct"] = int(req.get("to_act", 0))  ->  0
  //   resolve_draw_final.py:94-99  final_round_start's docstring: "seat 0 to act
  //                           first (the oracle convention: seat 0 = hero)"
  //   draw-game.js:103-108,160-167  after seat 0 completes the street-2 draw:
  //                           n.street++; n.phase='bet'; n.toAct = 1  <- the VILLAIN
  // MEASURED by solver/draw-trainer/measure/exact-draw-toact-gate.js: 0.0666 chips
  // on one option, and over 6 nodes x every option, gap mean 0.0802 and max 0.2410
  // -- 32% and 96% of the 0.25 SB budget. The ARGMAX held 0 of 6, so this is a
  // LEVEL error rather than a recommendation error; but 0/6 bounds the flip rate at
  // only <= 39% (95%), so that is "none observed", not "none".
  //
  // ⚠ THE FIX BELONGS HERE, NOT IN THE PYTHON. `toAct = 0` is a module-wide
  // convention in resolve_draw_final.py (nine self-test starts, plus
  // draw_root_action_ev), and the street-3 production path inherits it CORRECTLY
  // because there the hero genuinely is to act. The convention is right where it
  // was written and wrong where it was reused -- so the caller supplies the node.
  //
  // ⚠ ASK THE ENGINE, DO NOT COMPUTE `1 - st.toAct`. That arithmetic happens to
  // agree at every node this route accepts (the seat guard forces st.toAct === 0,
  // and the engine always opens street 3 with seat 1), which is exactly what makes
  // it a guess that tests clean. Applying a legal draw and reading the result back
  // is the engine's own answer and survives a rules change. Verified on all three
  // games: the draw node has toAct 0, and after the draw the engine reports
  // street 3 / phase bet / toAct 1 / bets 0 / acted [false,false].
  // `bets` and `acted` travel with it because a betting round is not defined by
  // who acts first alone -- the street-2 draw has just closed, so street 3 opens
  // fresh.
  let toActNext = 1 - Number(st.toAct || 0);
  let betsNext = 0;
  let actedNext = [false, false];
  try {
    const probe = (game.legalActions(st) || [])[0];
    if (probe !== undefined) {
      const after = game.applyAction(st, probe);
      if (after && after.street === 3 && after.phase === 'bet') {
        toActNext = Number(after.toAct);
        betsNext = Number(after.bets || 0);
        actedNext = Array.isArray(after.acted) ? after.acted.map(Boolean) : [false, false];
      }
    }
  } catch (e) {
    // Fall through to the arithmetic. It is right for every node this route
    // accepts; the probe is the belt, not the only trousers.
  }

  // SEND THE HERO'S OWN DEAD CARDS. The worker already accepts them
  // (oracle_worker.py:255 -> exact_draw_grade(..., dead=...), which blocks
  // `set(hero) | set(dead)` when it deals the villain's replacements); this
  // route simply never filled the field, so the solve drew the villain's new
  // cards from a deck that still contained cards the hero had thrown away.
  //
  // ⚠ HERO'S ONLY -- the villain's discards are hidden information. Sending
  // both seats would make this grade better-informed than the player it grades
  // for, which is a worse bug than the one being fixed. `discards[p]` is named
  // "hero's own dead cards" at draw-game.js:282 and accumulates across every
  // draw this hand, all of which are genuinely known and genuinely gone.
  //
  // This is a CONSISTENCY fix: the opponent range is built from
  // `unseenUniverse(st, seat)`, which already excludes these cards, so the
  // range and the replacement deck disagreed with each other. Measured by
  // solver/draw-trainer/measure/dead-pool-gate.js: EV 1.5266 (sampled 47) with
  // the field empty vs 1.5347 (sampled 45) with it filled -- 0.0081 chips, i.e.
  // 3.2% of the 0.25 SB budget. Small, which is why it is landed as correctness
  // rather than sold as an improvement; the sampled count moving 47 -> 45 is the
  // mechanism showing itself, since two fewer cards are available to deal.
  const heroDead = (st.discards && st.discards[seat] ? st.discards[seat] : []).map(cardStr);

  bridge.oracleSend(null, {
    mode: 'drawoptions', game: gameId, street: 2, draws_remaining: 1,
    me: heroStrs, opp_range: oppRange, dead: heroDead,
    options: keeps, contrib: contrib, cap: cap, iters: iters,
    to_act: toActNext, bets: betsNext, acted: actedNext,
  }, { timeoutMs: timeoutMs }).then((out) => {
    if (!out.ok) {
      // 🛑 NEVER present a failure as a grade. A timeout or a dead worker is the
      // documented silent-fallback failure, so it is surfaced as an error with
      // its kind rather than as an empty table.
      return res.status(502).json({
        error: 'the exact grade did not complete',
        failure: out.failure || null,
        detail: out.failure && out.failure.kind === 'timeout'
          ? `no answer within ${timeoutMs} ms for ${keeps.length} option(s) — send fewer, or `
            + 'lower cap/iters'
          : 'the oracle worker is unavailable; the Monte-Carlo table is unaffected',
      });
    }
    const r = out.res || {};
    res.json({
      ok: true, game: gameId, seat: seat,
      heroAtDecision: heroStrs,
      // echoed because it CHANGES THE ANSWER: an input that moves the EV and
      // appears nowhere in the response is exactly how the missing `to_act`
      // went unnoticed through a certified-looking route.
      deadSent: heroDead,
      street: st.street, phase: st.phase,
      options: (r.per_option || []).map((o, i) => Object.assign({}, o, {
        label: labels[keeps.findIndex((k) => k.join(',') === (o.keep || []).join(','))] || null,
      })),
      best: r.best || null,
      oppRange: { kept: oppRange.length, distinct: distinct, cap: oppCap,
        sampler: 'systematic strided over the reach-sorted posterior (not top-K by mass)' },
      posterior: { particles: particles, collapses: instr.collapses,
        ess: (post.ess || []).slice(-1)[0] },
      provenance: Object.assign({}, r.provenance || {}, {
        opponent: 'a PARTICLE POSTERIOR from the entered history, not an equilibrium range',
        drawOrder: 'seat 1 draws first (measured), so at seat 0 the villain has already drawn '
          + 'and this posterior is POST-draw',
      }),
      budget: { cap: cap, iters: iters, timeoutMs: timeoutMs, options: keeps.length },
    });
  }).catch((e) => {
    res.status(500).json({ error: 'exact grade failed: ' + (e && e.message) });
  });
});

// cardStr is required lazily so this block stays independent of load order.
function drawCardStrFn() { return require('./solver/engine/cards').cardStr; }

const play3 = require('./solver/multiway/play3');
const grade3 = require('./solver/multiway/grade3');
// The multiway grade (grade3.gradeHand3) is ~5.8s median / ~13.5s worst — heavy
// pure JS whose exact 7th-street enumeration would BLOCK the event loop for every
// user if run inline. Offload it to a persistent worker thread (blueprint cached
// once IN the worker) so /step `await`s it without blocking. grade3 stays the
// direct synchronous API for the CLI/tests; the worker calls the very same fn.
const { getManager: getGrade3Manager } = require('./solver/multiway/grade3-manager');
const { makeGame: makeRazz3 } = require('./solver/multiway/razz3-game');
const { bestLowRazz: razz3BestLow } = require('./solver/eval/razz');
const razz3Game = makeRazz3({ cap: 2, antes: 8 }); // blueprint training params

// Human low-hand string for a seat's revealed 7 cards (ace-to-five, no straights/
// flushes). Picks the 5 distinct-rank cards forming the best low and renders them
// high→low, e.g. "8-6-4-3-A". Purely for showdown display; the pot is decided by
// razz3Game.utility (bestLowRazz), never by this string.
const RAZZ3_RANKCH = { 14: 'A', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: 'T', 11: 'J', 12: 'Q', 13: 'K' };
function razz3LowString(cardStrs) {
  // ace low; dedupe ranks; take the 5 lowest distinct ranks.
  const lowVal = r => (r === 14 ? 1 : r);
  const seen = new Set(); const ranks = [];
  for (const cs of cardStrs) {
    const r = RANK_VAL_R3(cs);
    if (r == null) continue;
    if (seen.has(r)) continue; seen.add(r); ranks.push(r);
  }
  ranks.sort((a, b) => lowVal(a) - lowVal(b));
  const five = ranks.slice(0, 5);
  if (five.length < 5) return null;
  // display high→low by low value
  return five.slice().sort((a, b) => lowVal(b) - lowVal(a)).map(r => RAZZ3_RANKCH[r]).join('-');
}
function RANK_VAL_R3(cs) {
  if (!cs || cs.length < 1) return null;
  const map = { A: 14, K: 13, Q: 12, J: 11, T: 10, '9': 9, '8': 8, '7': 7, '6': 6, '5': 5, '4': 4, '3': 3, '2': 2 };
  return map[cs[0].toUpperCase()] || null;
}

// The 3-player blueprint PROFILE the two non-hero seats sample and the grader
// certifies EV-loss against. It is the 70MB razz3.best-750k.json (NOT the live
// razz3.json the grind is actively rewriting). Loaded ONCE, lazily, and cached —
// a per-request 70MB JSON.parse would dominate latency. `undefined` = not loaded;
// `null` = load failed / refused by the memory guard.
// Absolute path to the blueprint file — shared by the in-process cache (below)
// and the grade WORKER (which parses its OWN copy once, off the event loop).
const RAZZ3_BP_FILE = path.join(__dirname, 'solver', 'strategies', 'razz3.best-750k.json');
let _razz3Bp; // razz3 blueprint (whole file {meta,strategy}) | null
function getRazz3Bp() {
  if (_razz3Bp === undefined) {
    try {
      const file = RAZZ3_BP_FILE;
      const cap = Number(process.env.BP_MAX_BYTES || 0);
      const sz = fsSync.existsSync(file) ? fsSync.statSync(file).size : 0;
      if (!sz) { console.error('razz3 blueprint missing:', file); _razz3Bp = null; }
      else if (cap > 0 && sz > cap) {
        console.error(`razz3 blueprint is ${Math.round(sz / 1e6)}MB > BP_MAX_BYTES=${Math.round(cap / 1e6)}MB — refusing to load (memory guard)`);
        _razz3Bp = null;
      } else {
        console.log(`Loading razz3 blueprint (${Math.round(sz / 1e6)}MB) — one-time...`);
        _razz3Bp = JSON.parse(fsSync.readFileSync(file, 'utf8'));
        console.log(`razz3 blueprint loaded: ${Object.keys(play3.strategyMapOf(_razz3Bp)).length} infosets`);
      }
    } catch (e) { console.error('razz3 blueprint load failed:', e.message); _razz3Bp = null; }
  }
  return _razz3Bp || null;
}
// Grading budget. The 7th-street grade is the EXACT multiway certificate; its
// opponent-range enumeration is the cost, so oppCap is bounded and the published
// error bar is the LOWER bound only (withTrueBR:false — the tighter true bound
// roughly doubles the 7th-street cost and the LLB is exactly the honest number we
// publish). Earlier streets are the blueprint MC estimate (samples/oppCapEarly
// tuned so a full hand grades in ~1.5s avg / <8s worst on this box).
const RAZZ3_GRADE_OPTS = { oppCap: 8, withTrueBR: false, oppCapEarly: 5, samples: 60, game: razz3Game };
// Plain-scalar view of the grade budget for the WORKER (the `game` object can't
// cross a thread boundary — the worker rebuilds its own identical razz3 game).
const { game: _razz3GradeGameUnused, ...RAZZ3_GRADE_OPTS_PLAIN } = RAZZ3_GRADE_OPTS;
// Lazy accessor for the persistent grade worker. First call fixes the blueprint
// path + game params (cap/antes) and warms the worker (parses the 70MB blueprint
// ONCE in the worker); later calls reuse it. Kept separate from getRazz3Bp: the
// in-process blueprint is still used for the fast deterministic REPLAY (~ms), the
// worker owns only the heavy GRADE.
function razz3GradeManager() {
  return getGrade3Manager({ bpFile: RAZZ3_BP_FILE, gameOpts: { cap: 2, antes: 8 } });
}
// heroSeat is a deterministic function of the seed so /step recomputes it from
// {seed} alone (3 seats → mod 3). /deal returns it for the client.
function razz3HeroSeat(seed) { return ((seed >>> 0) % 3); }

// Serialize a live razz3 snapshot to the contract `state`. All THREE seats'
// upcards are public; the hero's down cards are shown; the two opponents' down
// cards are hidden until showdown (never serialized here). `decisionsSoFar` are
// the recorded decision nodes (all seats) → the public action log.
function razz3ToState(s, heroSeat, decisionsSoFar) {
  const opps = [0, 1, 2].filter(p => p !== heroSeat);
  return {
    street: s.street,
    // total live pot including the owner-less dead-money overlay (deadPot).
    pot: s.deadPot + s.contrib.reduce((a, b) => a + b, 0),
    deadPot: s.deadPot,
    heroSeat,
    // per-seat public view (index-aligned to seats 0..2)
    seats: [0, 1, 2].map(p => ({
      seat: p,
      isHero: p === heroSeat,
      up: s.up[p].map(play3.cardStr),
      down: p === heroSeat ? s.down[p].map(play3.cardStr) : s.down[p].map(() => null), // opp downs hidden
      contrib: s.contrib[p],
      folded: !!s.folded[p],
    })),
    heroUp: s.up[heroSeat].map(play3.cardStr),
    heroDown: s.down[heroSeat].map(play3.cardStr),
    oppSeats: opps,
    toAct: s.toAct,
    bringInSeat: s.bringIn,
    log: decisionsSoFar.map(d => ({
      seat: d.actor,
      street: d.street,
      actionId: d.chosen,
      label: razz3Game.actionLabel(d.chosen, d.state),
    })),
  };
}

// Deterministic replay of a razz3 hand from `seed`, injecting `heroActions` at the
// hero's decision nodes; the two non-hero seats sample the blueprint σ. A thin
// reimplementation of play3.runHand3's loop that STOPS at the first un-supplied
// hero node (returning the decisions recorded so far — the opponents' pre-hero
// line we need for the state/log), or runs to terminal and returns a full
// handRecord for grade3.gradeHand3. Mirrors replayRazz (the HU path).
function replayRazz3(seed, heroActions) {
  const bp = getRazz3Bp();
  const strategyMap = play3.strategyMapOf(bp);
  const heroSeat = razz3HeroSeat(seed);
  const rng = makeRazzRng(seed >>> 0);
  let state = razz3Game.newHand(rng);
  const decisions = [];
  let idx = 0;   // index into heroActions
  let guard = 0;

  while (!razz3Game.isTerminal(state)) {
    if (++guard > 500) break;
    if (razz3Game.isChance(state)) { state = razz3Game.sampleChance(state, rng); continue; }
    const acts = razz3Game.legalActions(state);
    if (acts.length <= 1) { state = razz3Game.applyAction(state, acts[0]); continue; }

    const actor = razz3Game.currentPlayer(state);
    const key = razz3Game.infosetKey(state);
    const strat = play3.strategyFor(strategyMap, key, acts);
    const snap = play3.snapshotState(state);

    let chosen;
    if (actor === heroSeat) {
      if (idx >= heroActions.length) {
        return { done: false, heroSeat, state: snap, acts: acts.slice(), decisions };
      }
      chosen = heroActions[idx++];
      if (acts.indexOf(chosen) < 0) {
        const err = new Error(`illegal hero action '${chosen}' (legal: ${acts.join(',')})`);
        err.illegal = true;
        throw err;
      }
    } else {
      chosen = acts[play3.sampleIndex(strat.probs, rng)];
    }

    decisions.push({
      actor, isHero: actor === heroSeat, street: state.street, key,
      acts: acts.slice(), chosen, gtoProbs: strat.probs.slice(), gtoTrained: strat.trained,
      state: snap,
    });
    state = razz3Game.applyAction(state, chosen);
  }

  const handRecord = {
    game: razz3Game.id, heroSeat, nseat: 3, decisions,
    terminal: play3.snapshotState(state), utility: razz3Game.utility(state),
  };
  return { done: true, heroSeat, terminal: state, decisions, handRecord };
}

// Build the per-hand result payload from a 3-seat terminal state. `heroDelta` is
// the hero's chip utility. Coarse label + showdown reveal (only on a real
// showdown — never leak folded seats' hole cards). All three seats' rank strings
// are shown at showdown so the GUI can render the 3-way low.
function razz3ResultPayload(term, heroDelta, heroSeat) {
  const live = razz3Game.liveSeats(term);
  const isShowdown = live.length > 1; // >1 live seat reaching the end = showdown
  let winner;
  if (heroDelta > 0) winner = 'hero';
  else if (heroDelta < 0) winner = 'opp';
  else winner = 'split';
  const util = razz3Game.utility(term);
  const seats = [0, 1, 2].map(p => ({
    seat: p,
    folded: !!term.folded[p],
    delta: util[p],
    // reveal every live seat's hand at showdown; folded/mucked seats stay hidden.
    up: term.up[p].map(play3.cardStr),
    down: (isShowdown && !term.folded[p]) ? term.down[p].map(play3.cardStr) : term.down[p].map(() => null),
    lowRank: (isShowdown && !term.folded[p])
      ? razz3LowString(term.up[p].concat(term.down[p]).map(play3.cardStr))
      : null,
  }));
  return { heroDelta, winner, endType: isShowdown ? 'showdown' : 'fold', seats };
}

// Map a grade3 grade object to the API contract. Preserves the HONEST framing:
// gradeSource + forwardMode ('exact-multiway-oracle' for 7th, 'blueprint-graded'
// for earlier streets), certified string, and the per-seat exploitability LOWER
// bound bar. actionLabels are resolved through the engine so the UI can show
// human labels without re-deriving them.
function razz3GradeToContract(g, handRecord) {
  const dec = handRecord.decisions[g.gradeIdx];
  const st = dec.state;
  const actions = (g.actions || (g.gtoMix && g.gtoMix.actions) || []).slice();
  // per-seat exploitability LOWER bound (the published error bar on the profile).
  let exploitBar = null;
  const bar = g.exploitabilityBar;
  if (bar) {
    const src = bar.bounds || bar.lower; // withTrueBR:false → bar.lower is the array
    if (Array.isArray(src)) {
      exploitBar = src.map(b => ({
        seat: b.seat,
        // LOWER bound only (honest): what a strong opponent can provably win.
        exploitLowerBound: (b.exploitLowerBound != null ? b.exploitLowerBound : b.exploit),
      }));
    }
  }
  return {
    gradeIdx: g.gradeIdx,
    seat: g.seat,
    street: g.street,
    streetName: g.streetName,
    heroActionId: g.chosen,
    heroActionLabel: razz3Game.actionLabel(g.chosen, st),
    // The blueprint PROFILE's action mix at this node (frequencies the two
    // opponents play). Emitted under a neutral key — the payload makes no
    // perfect-play claim of any kind.
    profileMix: {
      actions: g.gtoMix.actions,
      labels: g.gtoMix.actions.map(id => razz3Game.actionLabel(id, st)),
      probs: g.gtoMix.probs,
      trained: g.gtoMix.trained,
    },
    actions,
    actionLabels: actions.map(id => razz3Game.actionLabel(id, st)),
    perActionEV: g.perActionEV,
    bestActionId: g.bestAction,
    evLoss: g.evLoss,
    evLossSE: g.evLossSE,           // present only on blueprint-graded (earlier) streets
    // HONEST provenance the UI badges from:
    //   'exact-multiway-oracle'  → 7th-street exact certificate
    //   'blueprint-graded'       → earlier-street MC estimate vs the profile
    forwardMode: g.forwardMode,
    gradeSource: g.gradeSource,
    certified: g.certified,         // 'certified-…' or 'estimated-EV-loss-vs-stated-profile'
    exactPath: g.exactPath,         // 'grade7th-first-actor' | 'snapshot-exact' (7th only)
    exploitBar,                     // per-seat LOWER-bound bar (7th only)
    oppRangeSizes: g.oppRangeSizes,
    oppCoverage: g.oppCoverage,
  };
}

// deal → { seed, heroSeat, game, state } (state stops at the hero's first node,
// or terminal if the hero never acts this deal).
function trainer3Deal(req, res) {
  if (!getRazz3Bp()) return res.status(503).json({ error: 'razz3 blueprint unavailable on this server' });
  try {
    const seed = (Math.random() * 0x7fffffff) | 0;
    const heroSeat = razz3HeroSeat(seed);
    const r = replayRazz3(seed, []);
    const snap = r.done ? r.terminal : r.state;
    res.json({ seed, heroSeat, game: 'razz3', state: razz3ToState(snap, heroSeat, r.decisions) });
  } catch (error) {
    console.error('razz3 trainer3 deal error:', error);
    res.status(500).json({ error: 'Failed to deal razz3 hand' });
  }
}

// step → replay from seed + heroActions, advance to the next hero node OR
// terminal. On terminal: grade every hero decision (7th exact, earlier MC) and
// return the honest per-decision report + the per-seat exploitability bar.
async function trainer3Step(req, res) {
  if (!getRazz3Bp()) return res.status(503).json({ error: 'razz3 blueprint unavailable on this server' });
  try {
    const body = req.body || {};
    if (body.seed == null) return res.status(400).json({ error: 'seed is required' });
    const seed = body.seed | 0;
    const heroActions = Array.isArray(body.heroActions) ? body.heroActions : [];

    let r;
    try { r = replayRazz3(seed, heroActions); }
    catch (e) { if (e.illegal) return res.status(400).json({ error: e.message }); throw e; }
    const heroSeat = r.heroSeat;

    if (!r.done) {
      const legalActions = r.acts.map(id => ({ id, label: razz3Game.actionLabel(id, r.state) }));
      return res.json({
        state: razz3ToState(r.state, heroSeat, r.decisions),
        legalActions, handOver: false,
      });
    }

    // Terminal: result + honest grades. The REPLAY above is cheap (~ms) and stays
    // on the event loop; the HEAVY grade (grade3.gradeHand3, ~5.8s median) is
    // offloaded to the persistent worker thread so the loop stays free for other
    // users while this hand grades. The worker calls the identical gradeHand3
    // against the same handRecord + blueprint → byte-identical to the direct call.
    const hr = r.handRecord;
    const term = r.terminal;
    const result = razz3ResultPayload(term, hr.utility[heroSeat], heroSeat);
    let graded;
    try {
      graded = await razz3GradeManager().grade(hr, RAZZ3_GRADE_OPTS_PLAIN);
    } catch (e) {
      // A worker crash/timeout must NOT wedge the server or lose the hand — the
      // hand already played out (result is valid), only the grade failed. Return
      // a clean 502 so the client can surface "grading unavailable, try again".
      console.error('razz3 trainer3 grade worker failed:', e.message);
      if (!res.headersSent) res.status(502).json({ error: 'grading temporarily unavailable', gradeFailed: true, result });
      return;
    }
    const grades = graded.grades.map(g => razz3GradeToContract(g, hr));

    res.json({
      state: razz3ToState(term, heroSeat, hr.decisions),
      legalActions: null,
      handOver: true,
      result,
      grades,
      // HONEST profile framing carried to the client verbatim. label is the
      // certified-EV-loss string; claimsPerfectPlay:false records that the grade
      // asserts no single-correct-strategy claim (general-sum). The UI must not
      // relabel these. (grade3.gtoBanned===true → we assert perfect-play false.)
      profile: { label: graded.label, claimsPerfectPlay: !graded.gtoBanned, oracleGraded: graded.oracleGraded },
    });
  } catch (error) {
    console.error('razz3 trainer3 step error:', error);
    res.status(500).json({ error: 'Failed to step razz3 hand' });
  }
}

app.post('/api/solver/trainer3/razz3/deal', authenticateToken, (req, res) => { trainer3Deal(req, res); });
app.post('/api/solver/trainer3/razz3/step', authenticateToken, (req, res) => {
  // trainer3Step is async: the cheap replay runs on the loop, the heavy grade is
  // AWAITED on a worker thread (event loop free meanwhile). The catch is a
  // last-resort net so any unexpected rejection is a clean 500, not an unhandled
  // rejection that could wedge the process.
  Promise.resolve(trainer3Step(req, res)).catch(err => {
    console.error('razz3 trainer3 step (async) error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to step razz3 hand' });
  });
});

// ── Trainer graded-hand persistence (durable per-hand history) ───────────────
// These mirror the auth + style of the /api/solver/trainer/:game/(deal|step)
// routes above. The frontend posts the graded-hand object it already gets back
// from /step; we derive ev_loss_total + a per-round EV-loss array (so history
// rows are self-describing) and store the full object for later re-display.
//   POST /api/solver/trainer/:game/save-hand   -> { ok, id }
//   GET  /api/solver/trainer/:game/history?limit=50 -> [{ id, played_at, ev_loss_total, per_round }]
//   GET  /api/solver/trainer/:game/hand/:id    -> the full stored hand_json

// Sum positive per-decision EV-loss, and bucket it by street index (0-based),
// matching the scoreboard's byStreet semantics. Returns { total, perRound }.
function summarizeTrainerGrades(grades) {
  const perRound = [];
  let total = 0;
  for (const g of (Array.isArray(grades) ? grades : [])) {
    const loss = Math.max(0, +(g && g.evLoss) || 0);
    total += loss;
    const st = Math.max(0, g && g.street | 0);
    perRound[st] = (perRound[st] || 0) + loss;
  }
  for (let i = 0; i < perRound.length; i++) if (perRound[i] == null) perRound[i] = 0;
  return { total, perRound };
}

app.post('/api/solver/trainer/:game/save-hand', authenticateToken, async (req, res) => {
  const game = resolveTrainerGame(req, res); if (!game) return;
  try {
    const hand = req.body || {};
    const grades = Array.isArray(hand.grades) ? hand.grades : [];
    const { total, perRound } = summarizeTrainerGrades(grades);
    const playedAt = Date.now();

    db.run(
      `INSERT INTO trainer_hands (user_id, game, played_at, ev_loss_total, per_round_json, hand_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [req.user.id, game.id, playedAt, total, JSON.stringify(perRound), JSON.stringify(hand)]
    );
    // Read the new rowid BEFORE saveDatabase() — persisting reloads the in-memory
    // db, after which last_insert_rowid() resets to 0 (sql.js quirk).
    const idStmt = db.prepare('SELECT last_insert_rowid() as id');
    idStmt.step();
    const { id } = idStmt.getAsObject();
    idStmt.free();
    await saveDatabase();
    res.json({ ok: true, id });
  } catch (error) {
    console.error(`${game.id} trainer save-hand error:`, error);
    res.status(500).json({ error: `Failed to save ${game.id} hand` });
  }
});

app.get('/api/solver/trainer/:game/history', authenticateToken, (req, res) => {
  const game = resolveTrainerGame(req, res); if (!game) return;
  try {
    let limit = parseInt(req.query.limit, 10);
    if (!Number.isFinite(limit) || limit <= 0) limit = 50;
    limit = Math.min(limit, 200);

    const stmt = db.prepare(`
      SELECT id, played_at, ev_loss_total, per_round_json
      FROM trainer_hands
      WHERE user_id = ? AND game = ?
      ORDER BY played_at DESC, id DESC
      LIMIT ?
    `);
    stmt.bind([req.user.id, game.id, limit]);
    const hands = [];
    while (stmt.step()) {
      const row = stmt.getAsObject();
      let perRound = [];
      try { perRound = JSON.parse(row.per_round_json || '[]'); } catch { perRound = []; }
      hands.push({
        id: row.id,
        played_at: row.played_at,
        ev_loss_total: row.ev_loss_total,
        per_round: perRound,
      });
    }
    stmt.free();
    res.json(hands);
  } catch (error) {
    console.error(`${game.id} trainer history error:`, error);
    res.status(500).json({ error: `Failed to load ${game.id} history` });
  }
});

app.get('/api/solver/trainer/:game/hand/:id', authenticateToken, (req, res) => {
  const game = resolveTrainerGame(req, res); if (!game) return;
  try {
    const stmt = db.prepare(`
      SELECT id, played_at, ev_loss_total, per_round_json, hand_json
      FROM trainer_hands
      WHERE id = ? AND user_id = ? AND game = ?
    `);
    stmt.bind([req.params.id, req.user.id, game.id]);
    if (!stmt.step()) {
      stmt.free();
      return res.status(404).json({ error: 'Hand not found' });
    }
    const row = stmt.getAsObject();
    stmt.free();
    let hand = null, perRound = [];
    try { hand = JSON.parse(row.hand_json || 'null'); } catch { hand = null; }
    try { perRound = JSON.parse(row.per_round_json || '[]'); } catch { perRound = []; }
    res.json({
      id: row.id,
      played_at: row.played_at,
      ev_loss_total: row.ev_loss_total,
      per_round: perRound,
      hand,
    });
  } catch (error) {
    console.error(`${game.id} trainer hand error:`, error);
    res.status(500).json({ error: `Failed to load ${game.id} hand` });
  }
});

// ── Neural solver bridge (proxy to the Python solve_server) ──────────────────
// The Stud8/razz neural solver runs as a separate local Python HTTP service
// (solver/neural/solve_server.py, default 127.0.0.1:8000). These proxies let the
// React app reach it WITH the app's own auth (authenticateToken) and WITHOUT
// CORS — the browser only ever talks to this Express origin. Set SOLVER_URL to
// point at a non-default host/port. Node 18+ provides a global fetch().
const SOLVER_URL = process.env.SOLVER_URL || 'http://localhost:8000';

async function proxyToSolver(solverPath, req, res) {
  let upstream;
  try {
    upstream = await fetch(`${SOLVER_URL}${solverPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body || {}),
    });
  } catch (err) {
    // Connection refused / DNS / network -> the Python service isn't running.
    console.error(`Solver proxy (${solverPath}) unreachable:`, err.message);
    return res.status(503).json({ error: 'solver offline — start solve_server.py' });
  }
  // Forward the solver's status + JSON verbatim (it already returns
  // {error} on 400/500 and the solve JSON on 200).
  const text = await upstream.text();
  res.status(upstream.status).type('application/json').send(text);
}

// EXACT node-locked spot -> solve_server /solve
app.post('/api/solver/exact', authenticateToken, (req, res) =>
  proxyToSolver('/solve', req, res));

// Range-vs-range equilibrium -> solve_server /solve/range
app.post('/api/solver/range', authenticateToken, (req, res) =>
  proxyToSolver('/solve/range', req, res));

// Admin: list users (secret key protected)
app.get('/api/admin/users', adminLimiter, (req, res) => {
  if (!process.env.ADMIN_KEY) {
    return res.status(503).json({ error: 'Admin endpoint not configured' });
  }
  const key = req.query.key;
  if (key !== process.env.ADMIN_KEY) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const stmt = db.prepare('SELECT id, username, email, created_at FROM users ORDER BY id');
    const users = [];
    while (stmt.step()) users.push(stmt.getAsObject());
    stmt.free();
    res.json(users);
  } catch (error) {
    console.error('Admin users error:', error);
    res.status(500).json({ error: 'Internal error' });
  }
});

// Admin: list users (JWT auth, hardcoded admin username)
app.get('/api/admin/users-list', authenticateToken, requireRegistered, requireEventEditor, (req, res) => {
  try {
    const stmt = db.prepare('SELECT id, username, email, real_name, avatar, created_at, hand_replayer_access FROM users ORDER BY created_at DESC');
    const users = [];
    while (stmt.step()) users.push(stmt.getAsObject());
    stmt.free();
    res.json(users);
  } catch (error) {
    console.error('Admin users-list error:', error);
    res.status(500).json({ error: 'Internal error' });
  }
});

// Admin: update tournament fields
// Field validators for the admin editor. Until these existed the route accepted anything the
// allow-list named: buyin -500, starting_chips "lots" and date "the 32nd of Smarch" all returned
// 200 and landed in the table. Everything here is checked on the value AFTER the ''→null step, so
// clearing a field stays legal; only a present, malformed value is rejected.
const ADMIN_EDIT_VALIDATORS = {
  // Whole non-negative dollars/chips. Accepts a numeric string, since the edit form posts strings.
  _count: (v, name) => {
    const n = typeof v === 'number' ? v : Number(String(v).trim());
    if (!Number.isFinite(n)) return `${name} must be a number`;
    if (n < 0) return `${name} cannot be negative`;
    if (!Number.isInteger(n)) return `${name} must be a whole number`;
    return null;
  },
  date: (v) => (Number.isNaN(Date.parse(v)) ? 'date is not a real date' : null),
  // '1:00 PM' / '13:00' — the two shapes already in the table.
  time: (v) =>
    /^\s*([01]?\d|2[0-3]):[0-5]\d(\s*[AaPp][Mm])?\s*$/.test(String(v)) ? null : 'time is not a valid clock time',
  rake_pct: (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 'rake_pct must be a number';
    return n >= 0 && n <= 100 ? null : 'rake_pct must be between 0 and 100';
  },
  category: (v) => (['primary', 'side'].includes(String(v)) ? null : "category must be 'primary' or 'side'"),
  is_satellite: (v) => ([0, 1, '0', '1', true, false].includes(v) ? null : 'is_satellite must be 0 or 1'),
  is_restart: (v) => ([0, 1, '0', '1', true, false].includes(v) ? null : 'is_restart must be 0 or 1'),
  // Free text, but not blank-with-spaces and not unbounded.
  _text: (v, name) => {
    const t = String(v);
    if (!t.trim()) return `${name} cannot be blank`;
    if (t.length > 300) return `${name} is too long (max 300)`;
    return null;
  },
};
const ADMIN_COUNT_FIELDS = ['buyin', 'starting_chips', 'prize_pool', 'house_fee', 'rake_dollars',
                            'total_entries', 'opt_add_on', 'late_reg_end'];
const ADMIN_TEXT_FIELDS = ['event_name', 'venue', 'game_variant'];

function validateAdminEdit(key, value) {
  if (value === null) return null;                       // clearing a field is always allowed
  if (ADMIN_COUNT_FIELDS.includes(key)) return ADMIN_EDIT_VALIDATORS._count(value, key);
  if (ADMIN_TEXT_FIELDS.includes(key)) return ADMIN_EDIT_VALIDATORS._text(value, key);
  const fn = ADMIN_EDIT_VALIDATORS[key];
  return fn ? fn(value, key) : null;
}

app.put('/api/tournaments/:id', authenticateToken, requireRegistered, requireEventEditor, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const allowedFields = [
      'event_name', 'event_number', 'date', 'time', 'buyin', 'game_variant',
      'starting_chips', 'level_duration', 'reentry', 'late_reg', 'late_reg_end',
      'venue', 'notes', 'category', 'is_satellite', 'is_restart', 'rake_pct',
      'rake_dollars', 'house_fee', 'opt_add_on', 'prize_pool', 'total_entries'
    ];
    const updates = [];
    const values = [];
    const changedFields = {};
    const problems = [];   // [{ field, message }] — keyed so the editor can mark the input
    for (const [key, val] of Object.entries(req.body)) {
      if (allowedFields.includes(key)) {
        const normalized = val === '' ? null : val;
        const problem = validateAdminEdit(key, normalized);
        if (problem) { problems.push({ field: key, message: problem }); continue; }
        updates.push(`${key} = ?`);
        values.push(normalized);
        changedFields[key] = normalized;
      }
    }
    // Is this row owned by the watcher? If so the edit needs recording as an override, or the
    // next ingest silently reverts it — which is exactly what made the editor look broken.
    const ownerStmt = db.prepare('SELECT id, stable_id, source_pdf, venue FROM tournaments WHERE id = ?');
    ownerStmt.bind([id]);
    const target = ownerStmt.step() ? ownerStmt.getAsObject() : null;
    ownerStmt.free();
    if (!target) return res.status(404).json({ error: 'Tournament not found' });
    const feedOwned = target.source_pdf === 'mtt-feed';

    // venue and event_number are the feed's match key and the inputs to stable_id. Changing either
    // does not revert — it makes the feed stop recognising the row entirely, so the next ingest
    // recreates the original and prunes the edited copy (or, on a row someone has scheduled,
    // leaves it behind as a duplicate). Refuse rather than let that happen quietly.
    if (feedOwned) {
      const keyEdits = ['venue', 'event_number'].filter((f) => f in changedFields);
      if (keyEdits.length) {
        return res.status(409).json({
          error: `${keyEdits.join(' and ')} cannot be changed on a feed-managed event — ` +
                 'it is how the watcher identifies this row. Correct it upstream in mtt-series-watcher.',
          fields: keyEdits,
          fieldErrors: Object.fromEntries(
            keyEdits.map((f) => [f, `${f} is set by the feed and cannot be changed here`])
          ),
        });
      }
    }

    // One shape for both failure modes — `error` is the sentence, `fields` the offending keys,
    // `fieldErrors` the key→message map. `fields` previously returned MESSAGES despite its name,
    // which made it useless for highlighting an input; nothing consumed it, so this is safe.
    if (problems.length) {
      return res.status(400).json({
        error: problems.map((p) => p.message).join('; '),
        fields: problems.map((p) => p.field),
        fieldErrors: Object.fromEntries(problems.map((p) => [p.field, p.message])),
      });
    }
    if (updates.length === 0) return res.status(400).json({ error: 'No valid fields to update' });
    values.push(id);
    db.run(`UPDATE tournaments SET ${updates.join(', ')} WHERE id = ?`, values);
    if (db.getRowsModified() === 0) return res.status(404).json({ error: 'Tournament not found' });

    // Record the correction so it survives the next upsert — but ONLY for feed-owned rows.
    //
    // Recording on a local row looked harmless and is not: applyAdminOverrides has no source_pdf
    // filter, so a pinned value is re-written on every ingest. Local rows are still touched by
    // upsertTournamentsByStableId (PDF re-upload, /api/tournaments/sync) — 428 of the 649 non-feed
    // rows carry a stable_id — so an override there would silently revert a LEGITIMATE later
    // correction, which is the exact bug this whole feature exists to fix, pointed the wrong way.
    const key = overrideKeyFor(target);
    let recorded = 0;
    for (const [field, val] of Object.entries(feedOwned ? changedFields : {})) {
      if (!OVERRIDABLE_FIELDS.includes(field)) continue;
      db.run(
        `INSERT INTO admin_overrides (target_key, field, value, updated_by, updated_at)
         VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(target_key, field)
         DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`,
        [key, field, val === null ? null : String(val), req.user.username || null]
      );
      recorded++;
    }
    if (recorded > 0) console.log(`[overrides] recorded ${recorded} field(s) for ${key}`);
    // A Personal event is the owner's own row: a buy-in, date, game or channel change moves its
    // results' nets, so any notified shares follow (silently; lib/staking/notify.js). A feed row's
    // edit is not an owner write (§6.5): the drift report lists it instead.
    if (target.venue === 'Personal' && ['buyin', 'date', 'game_variant', 'is_online'].some((f) => f in changedFields)) {
      const teStmt = db.prepare('SELECT id FROM tracking_entries WHERE tournament_id = ?');
      const entries = [];
      teStmt.bind([id]);
      while (teStmt.step()) entries.push(teStmt.getAsObject().id);
      teStmt.free();
      if (entries.length) followShares('tracking_entries', entries);
    }
    await saveDatabase();
    // Return updated tournament
    const stmt = db.prepare('SELECT * FROM tournaments WHERE id = ?');
    stmt.bind([id]);
    let updated = null;
    if (stmt.step()) updated = stmt.getAsObject();
    stmt.free();
    if (updated) attachOverrideFields([updated]);
    broadcastToAll('tournament-changed', { id, fields: changedFields });
    res.json(updated);
  } catch (error) {
    console.error('Admin update tournament error:', error);
    res.status(500).json({ error: 'Internal error' });
  }
});

// Drop every override on an event, letting the feed's own values take over again at the next
// ingest. Without this an admin correction is permanent and there is no way back to source.
app.delete('/api/tournaments/:id/overrides', authenticateToken, requireRegistered, requireEventEditor, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const stmt = db.prepare('SELECT id, stable_id FROM tournaments WHERE id = ?');
    stmt.bind([id]);
    const row = stmt.step() ? stmt.getAsObject() : null;
    stmt.free();
    if (!row) return res.status(404).json({ error: 'Tournament not found' });
    db.run('DELETE FROM admin_overrides WHERE target_key = ?', [overrideKeyFor(row)]);
    const cleared = db.getRowsModified();
    await saveDatabase();
    res.json({ ok: true, cleared });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Venue Colors ────────────────────────────────────────────
// Get all custom venue colors
app.get('/api/venue-colors', (req, res) => {
  try {
    const stmt = db.prepare('SELECT venue_abbr, color FROM venue_colors');
    const colors = {};
    while (stmt.step()) {
      const row = stmt.getAsObject();
      colors[row.venue_abbr] = row.color;
    }
    stmt.free();
    res.json(colors);
  } catch (err) {
    res.json({});
  }
});

// Set a venue color (admin only)
app.put('/api/venue-colors/:abbr', authenticateToken, requireRegistered, requireEventEditor, async (req, res) => {
  const { color } = req.body;
  const abbr = req.params.abbr;
  if (!color || !abbr) return res.status(400).json({ error: 'Missing color or abbr' });
  try {
    db.run('INSERT INTO venue_colors (venue_abbr, color) VALUES (?, ?) ON CONFLICT(venue_abbr) DO UPDATE SET color = ?', [abbr, color, color]);
    await saveDatabase();
    broadcastToAll('venue-colors-changed', { [abbr]: color });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Swap / Crossbook Suggestions ────────────────────────────

// Send a swap/crossbook suggestion
// A crossbook's cap is kept (App improvements 360): the column, added once if missing.
function ensureSwapCap() {
  try {
    const cols = db.exec("PRAGMA table_info(swap_suggestions)");
    const names = cols.length ? cols[0].values.map((r) => r[1]) : [];
    if (names.length && !names.includes('cap')) db.run('ALTER TABLE swap_suggestions ADD COLUMN cap REAL');
  } catch (_) { /* no table yet: its migration creates it */ }
}
app.post('/api/swap-suggest', authenticateToken, requireRegistered, async (req, res) => {
  try {
    ensureSwapCap();
    const { toUserId, tournamentId, type, myPct, theirPct } = req.body;
    const cap = type === 'crossbook' && Number(req.body.cap) > 0 ? Math.round(Number(req.body.cap) * 100) / 100 : null;
    if (!toUserId || !tournamentId) return res.status(400).json({ error: 'Missing required fields' });
    if (!['swap', 'crossbook'].includes(type)) return res.status(400).json({ error: 'Type must be swap or crossbook' });
    const my = parseFloat(myPct) || 0;
    const their = parseFloat(theirPct) || 0;
    if (my <= 0 || my > 100 || their <= 0 || their > 100) return res.status(400).json({ error: 'Percentages must be 1-100' });
    if (toUserId === req.user.id) return res.status(400).json({ error: "Can't swap with yourself" });
    if (features.safety.isBlocked(db, req.user.id, toUserId)) return res.json({ message: 'Suggestion sent' });   // Features 38

    // Check for existing pending suggestion for same pair + tournament
    const chk = db.prepare(
      `SELECT id FROM swap_suggestions WHERE from_user_id = ? AND to_user_id = ? AND tournament_id = ? AND status = 'pending'`
    );
    chk.bind([req.user.id, toUserId, tournamentId]);
    if (chk.step()) { chk.free(); return res.status(400).json({ error: 'You already have a pending suggestion for this event' }); }
    chk.free();

    db.run(
      `INSERT INTO swap_suggestions (from_user_id, to_user_id, tournament_id, type, my_pct, their_pct, cap) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [req.user.id, toUserId, tournamentId, type, my, their, cap]
    );
    // On disk at once (App improvements 362: it lived in memory until another write saved the database), and the
    // receiver hears of it (361: an offer raised no badge and sent no event).
    await saveDatabase();
    const clients = sseClients.get(Number(toUserId));
    if (clients) for (const c of clients) c.write(`event: swap-offer\ndata: ${JSON.stringify({ fromUserId: req.user.id, tournamentId })}\n\n`);
    try {
      const tr = db.exec('SELECT event_name FROM tournaments WHERE id = ?', [Number(tournamentId)]);
      const ev = tr.length && tr[0].values.length ? tr[0].values[0][0] : 'an event';
      features.push.send(Number(toUserId), 'swaps', { title: type === 'crossbook' ? 'Crossbook offer' : 'Swap offer', body: `${req.user.username}: ${my}% of ${ev}`, url: '/#/social', ref: `swap:${req.user.id}:${tournamentId}` }).catch(() => {});
    } catch (_) { /* the offer stands without its push */ }
    res.json({ message: 'Suggestion sent' });
  } catch (err) {
    console.error('Swap suggest error:', err);
    res.status(500).json({ error: 'Failed to send suggestion' });
  }
});

// Respond to a swap suggestion
app.put('/api/swap-suggest/:id/respond', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { response } = req.body;
    if (!['accepted', 'declined'].includes(response)) return res.status(400).json({ error: 'Response must be accepted or declined' });

    const stmt = db.prepare('SELECT * FROM swap_suggestions WHERE id = ? AND to_user_id = ? AND status = ?');
    stmt.bind([req.params.id, req.user.id, 'pending']);
    let suggestion = null;
    if (stmt.step()) suggestion = stmt.getAsObject();
    stmt.free();

    if (!suggestion) return res.status(404).json({ error: 'Suggestion not found' });

    db.run(
      `UPDATE swap_suggestions SET status = ?, responded_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [response, req.params.id]
    );
    await saveDatabase();
    res.json({ message: `Suggestion ${response}` });
  } catch (err) {
    console.error('Swap respond error:', err);
    res.status(500).json({ error: 'Failed to respond' });
  }
});

// ── Geocoding (city/postal code → lat/lng via Nominatim) ────
app.get('/api/geocode', authenticateToken, async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.status(400).json({ error: 'Missing query' });

  try {
    const url = `https://nominatim.openstreetmap.org/search?` +
      `q=${encodeURIComponent(q)}&format=json&limit=5&addressdetails=1`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'FutureGame-PokerScheduler/1.0' }
    });
    const data = await resp.json();
    const results = data.map(r => ({
      lat: parseFloat(r.lat),
      lng: parseFloat(r.lon),
      display: r.display_name,
      short: [r.address?.city || r.address?.town || r.address?.village || r.address?.county, r.address?.state, r.address?.country_code?.toUpperCase()].filter(Boolean).join(', '),
      /* The state, which addressdetails=1 has always returned and this route has
         always thrown away after building `short`. Online availability is decided
         state by state, so a location that knows its town but not its state
         cannot answer the only question the online filter asks. Full name as
         Nominatim gives it; the client maps it to a postal code, because that
         mapping is a list of 51 strings and belongs next to the lists that use
         it, not here. */
      region: r.address?.state || null,
      country: r.address?.country_code?.toUpperCase() || null,
    }));
    res.json({ results });
  } catch (err) {
    console.error('[Geocode] Error:', err.message);
    res.status(500).json({ error: 'Geocoding failed' });
  }
});

/* The same answer from the other direction: browser geolocation yields a lat/lng
   and nothing else, so "Current Location" knew where the user was standing but
   not which state it was in. Nominatim's /reverse closes that gap.
   zoom=8 asks for the administrative level that actually carries `state` —
   a finer zoom returns a building and a coarser one a country. */
app.get('/api/geocode/reverse', authenticateToken, async (req, res) => {
  const lat = parseFloat(req.query.lat);
  const lng = parseFloat(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return res.status(400).json({ error: 'Missing or invalid lat/lng' });
  }
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?` +
      `lat=${lat}&lon=${lng}&format=json&zoom=8&addressdetails=1`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'FutureGame-PokerScheduler/1.0' }
    });
    const r = await resp.json();
    const a = r && r.address ? r.address : {};
    res.json({
      region: a.state || null,
      country: a.country_code ? a.country_code.toUpperCase() : null,
      short: [a.city || a.town || a.village || a.county, a.state].filter(Boolean).join(', ') || null,
    });
  } catch (err) {
    /* Never fatal: the caller already has coordinates and a working radius
       filter. A failed reverse lookup costs the availability toggle, not the
       location. */
    console.error('[Geocode] Reverse error:', err.message);
    res.json({ region: null, country: null, short: null });
  }
});

// ── Push Notifications ──────────────────────────────────────

// VAPID public key (needed by frontend to subscribe)
app.get('/api/push/vapid-key', (req, res) => {
  res.json({ key: process.env.VAPID_PUBLIC_KEY || null });
});

// Save push subscription
app.post('/api/push-subscribe', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { subscription } = req.body;
    if (!subscription || !subscription.endpoint || !subscription.keys) {
      return res.status(400).json({ error: 'Invalid subscription' });
    }
    // Upsert: replace if endpoint already exists
    db.run('DELETE FROM push_subscriptions WHERE endpoint = ?', [subscription.endpoint]);
    db.run(
      'INSERT INTO push_subscriptions (user_id, endpoint, keys_p256dh, keys_auth) VALUES (?, ?, ?, ?)',
      [req.user.id, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth]
    );
    await saveDatabase();
    res.json({ message: 'Subscribed' });
  } catch (err) {
    console.error('Push subscribe error:', err);
    res.status(500).json({ error: 'Failed to subscribe' });
  }
});

// Native devices (Capacitor TestFlight build) register an APNs device token here instead of a
// web-push subscription — WKWebView has no PushManager. Upsert by token: re-registration after
// reinstall or token rotation must not duplicate.
app.post('/api/apns-subscribe', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const { token, env } = req.body || {};
    if (!token || typeof token !== 'string' || !/^[a-f0-9]{32,200}$/i.test(token)) {
      return res.status(400).json({ error: 'Invalid device token' });
    }
    const apnsEnv = env === 'sandbox' ? 'sandbox' : 'production';
    db.run('DELETE FROM apns_tokens WHERE token = ?', [token]);
    db.run('INSERT INTO apns_tokens (user_id, token, env) VALUES (?, ?, ?)', [req.user.id, token, apnsEnv]);
    await saveDatabase();
    res.json({ message: 'Subscribed', env: apnsEnv });
  } catch (err) {
    console.error('APNs subscribe error:', err);
    res.status(500).json({ error: 'Failed to subscribe' });
  }
});

// ── APNs (native TestFlight/App Store builds) ──
// Same JWT-over-HTTP/2 shape as the console's server/lib/push.js (which was itself ported from
// here, so this is the pattern coming home). The signing key is TEAM-scoped (all topics), so the
// one APNS_AUTH_KEY covers both apps; only the topic (bundle id) differs.
let _apnsJwt = null, _apnsJwtAt = 0;
function apnsAuthToken() {
  const keyId = process.env.APNS_KEY_ID;
  const teamId = process.env.APNS_TEAM_ID || '27TK6846H8';
  const key = process.env.APNS_AUTH_KEY_BASE64
    ? Buffer.from(process.env.APNS_AUTH_KEY_BASE64, 'base64').toString('utf8')
    : process.env.APNS_AUTH_KEY;
  if (!keyId || !key) return null; // not configured
  const now = Date.now();
  if (_apnsJwt && now - _apnsJwtAt < 40 * 60 * 1000) return _apnsJwt; // reuse (<60min APNs limit)
  try {
    _apnsJwt = jwt.sign({ iss: teamId, iat: Math.floor(now / 1000) }, key,
      { algorithm: 'ES256', header: { alg: 'ES256', kid: keyId } });
    _apnsJwtAt = now;
    return _apnsJwt;
  } catch (err) {
    console.error('APNs JWT error:', err.message);
    return null;
  }
}

function sendApnsOne(token, env, payloadObj) {
  return new Promise((resolve) => {
    const auth = apnsAuthToken();
    if (!auth) return resolve({ ok: false, reason: 'unconfigured' });
    const http2 = require('http2');
    const host = env === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com';
    const bundle = process.env.APNS_BUNDLE_ID || 'app.futurega.me.beta';
    let client;
    try { client = http2.connect(host); } catch (e) { return resolve({ ok: false, reason: e.message }); }
    let done = false;
    const finish = (r) => { if (done) return; done = true; try { client.close(); } catch (_) {} resolve(r); };
    client.on('error', (e) => finish({ ok: false, reason: e.message }));
    const bodyBuf = Buffer.from(JSON.stringify(payloadObj));
    const req = client.request({
      ':method': 'POST', ':path': `/3/device/${token}`,
      authorization: `bearer ${auth}`, 'apns-topic': bundle,
      'apns-push-type': 'alert', 'content-type': 'application/json',
    });
    let status = 0, data = '', apnsId = '';
    req.setEncoding('utf8');
    req.on('response', (h) => { status = h[':status']; apnsId = h['apns-id'] || ''; });
    req.on('data', (d) => { data += d; });
    req.on('end', () => finish({ ok: status === 200, status, data, apnsId }));
    req.on('error', (e) => finish({ ok: false, reason: e.message }));
    req.end(bodyBuf);
  });
}

// Fan an admin alert to ham's registered native devices. Prunes tokens Apple reports dead
// (410 Unregistered / 400 BadDeviceToken) the same way the web-push path prunes 410 endpoints.
async function sendApnsToAdmin(title, body, url) {
  if (!apnsAuthToken()) return { configured: false, results: [] };
  const stmt = db.prepare(`
    SELECT at.token, at.env FROM apns_tokens at
    JOIN users u ON at.user_id = u.id
    WHERE LOWER(u.username) IN (${ADMIN_USERNAMES_SQL})
  `);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  const payload = { aps: { alert: { title, body }, sound: 'default' }, url: url || '/', tag: 'admin' };
  const results = [];
  let pruned = 0;
  for (const r of rows) {
    const res = await sendApnsOne(r.token, r.env, payload);
    results.push({ host: 'api.push.apple.com', status: res.status || null, ok: !!res.ok });
    if (res.status === 410 || (res.status === 400 && /BadDeviceToken/i.test(res.data || ''))) {
      db.run('DELETE FROM apns_tokens WHERE token = ?', [r.token]);
      pruned++;
    } else if (!res.ok) {
      console.error('APNs send error:', res.status || res.reason, res.data || '');
    }
  }
  if (pruned) await saveDatabase();
  return { configured: true, results, pruned };
}

// Helper: send push notification to admin user(s)
async function sendPushToAdmin(title, body, url) {
  if (!process.env.VAPID_PUBLIC_KEY) return { configured: false, results: [], pruned: 0 };
  try {
    const stmt = db.prepare(`
      SELECT ps.endpoint, ps.keys_p256dh, ps.keys_auth, ps.user_id
      FROM push_subscriptions ps
      JOIN users u ON ps.user_id = u.id
      WHERE LOWER(u.username) IN (${ADMIN_USERNAMES_SQL})
    `);
    let subs = [];
    while (stmt.step()) subs.push(stmt.getAsObject());
    stmt.free();

    // A registered native device supersedes the same platform's web push: the installed PWA and
    // the TestFlight app otherwise BOTH deliver every alert to the phone. Skip Apple web-push
    // endpoints while ham has a live APNs token — not a stored preference, a live condition:
    // deleting the row wouldn't stick (the PWA re-subscribes itself on open with granted
    // permission), and if the native app is ever removed its token prunes on 410 and web push
    // resumes on its own. Desktop browsers (FCM/Mozilla) are unaffected.
    // Per admin account: each one's own native token supersedes only its own Apple web push.
    const apnsCheck = db.prepare(`
      SELECT DISTINCT at.user_id FROM apns_tokens at
      JOIN users u ON at.user_id = u.id WHERE LOWER(u.username) IN (${ADMIN_USERNAMES_SQL})
    `);
    const nativeUsers = new Set();
    while (apnsCheck.step()) nativeUsers.add(apnsCheck.getAsObject().user_id);
    apnsCheck.free();
    subs = subs.filter((s) => {
      if (!nativeUsers.has(s.user_id)) return true;
      try { return new URL(s.endpoint).host !== 'web.push.apple.com'; } catch (_) { return true; }
    });

    const payload = JSON.stringify({ title, body, url: url || '/', tag: 'admin' });
    const results = [];
    let pruned = 0;
    for (const sub of subs) {
      let host = 'unknown';
      try { host = new URL(sub.endpoint).host; } catch (_) {}
      try {
        const r = await webpush.sendNotification({
          endpoint: sub.endpoint,
          keys: { p256dh: sub.keys_p256dh, auth: sub.keys_auth }
        }, payload);
        results.push({ host, status: r && r.statusCode ? r.statusCode : 201, ok: true });
      } catch (err) {
        results.push({ host, status: err.statusCode || null, ok: false });
        if (err.statusCode === 410 || err.statusCode === 404) {
          // Subscription expired — remove it
          db.run('DELETE FROM push_subscriptions WHERE endpoint = ?', [sub.endpoint]);
          pruned++;
        } else {
          console.error('Push send error:', err.statusCode || err.message);
        }
      }
    }
    // sql.js holds the DB in memory: without this the prune above is discarded on the next
    // restart, so dead endpoints accumulate forever (13 stale Apple ones had piled up by
    // 2026-08-18). The console's copy of this function has always saved; this one never did.
    if (pruned) await saveDatabase();
    // Native devices ride along on every admin push: same alert, delivered via APNs. Merged into
    // the same results array so callers (and the response the MTT watcher logs) see both channels.
    try {
      const apns = await sendApnsToAdmin(title, body, url);
      results.push(...apns.results);
      pruned += apns.pruned || 0;
    } catch (err) {
      console.error('sendApnsToAdmin error:', err);
    }
    return { configured: true, results, pruned };
  } catch (err) {
    console.error('sendPushToAdmin error:', err);
    return { configured: true, results: [], pruned: 0, error: err.message };
  }
}

// The Features catalogue's modules get the push and mail plumbing above (lib/feature-mounts.js).
features.init({
  getDb: () => db, saveDatabase, authenticateToken, requireRegistered, bcrypt, signSession, sendMail,
  webpush, vapidConfigured: () => !!process.env.VAPID_PUBLIC_KEY, sendApnsOne, apnsConfigured: () => !!apnsAuthToken(),
  sendPushToAdmin, accountLimiter: accountLimit, appleLimiter: loginLimit,
  jwt, issueSession, deriveUsername, growth, setSessionCookie, parseOnboarding,
  requireAppAdmin, getOwnerId: () => HAM_OWNER_ID, tokenForViewId: (d, id) => backerSurface.tokenForViewId(d, id),
  jwtSecret: JWT_SECRET, broadcastToGroup: (gid, ev, payload) => broadcastToGroup(gid, ev, payload),
  taxEntriesFor: (uid) => taxEntriesFor(uid),
  followShares: (table, ids) => followShares(table, ids),
  fetchExchangeRates: () => fetchExchangeRates(),   // benchmarks (lib/benchmarks.js): every player's figure in dollars
  // The cash watcher's board as the owner reads it (Features 14: the alerts' snapshot), or, given a player's near=,
  // the rooms around that player (lib/cash-locations.js).
  fetchCashCurrent: async (near) => {
    if (HAM_OWNER_ID == null) return null;
    const qs = near ? `?near=${encodeURIComponent(near)}` : '';
    const r = await fetch(`${CASHWATCHER_URL}/api/current${qs}`, { headers: { cookie: mintCashOwnerCookie(), accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    return r.ok ? r.json() : null;
  },
  cashBoardFor: (d, userId) => cashBoardFor(d, userId),
  // An alert switched on or off can keep a player's rooms polled (lib/cash-locations.js activePoints).
  cashLocationsChanged: () => cashPlayerSync.schedule(),
  publicLimiter: rateLimit({ windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests' } }),
  appUrl: () => process.env.APP_URL || `http://localhost:${PORT}`,
  isAppAdmin: (req) => !!(req.user && !req.user.isGuest && APP_ADMIN_USERNAMES.has(String(req.user.username || '').toLowerCase())),
  onMessageRemoved: (groupId, id) => broadcastToGroup(groupId, 'group-message-removed', { groupId, id }),
});

// ── Cron plumbing (backer weekly digests) ──
// The console nudge/checklist/Oura crons moved to the standalone dashboard
// service (dashboard.futurega.me). What remains on this clock: the Sunday
// backer digest, fired on the user's Eastern clock regardless of server TZ.
const cron = require('node-cron');
const CONSOLE_TZ = 'America/New_York';

// ── Backer notification helpers ──
function backerCumulativeCents(token) {
  return backerSurface.backerCumulativeCents(db, token);
}
// Does backer_events have the delivery columns (source, notified_*) the money-merge migration adds?
// Cached once seen: they never go away. A database whose migration failed gets the old insert.
let backerEventsDeliveryColumns = false;
function backerEventsHaveDeliveryColumns() {
  if (!backerEventsDeliveryColumns) {
    backerEventsDeliveryColumns = moneyMerge.hasColumn(db, 'backer_events', 'notified_at')
      && moneyMerge.hasColumn(db, 'backer_events', 'notified_share_cents')
      && moneyMerge.hasColumn(db, 'backer_events', 'source');
  }
  return backerEventsDeliveryColumns;
}

// ── MTT feed ingest (mtt-series-watcher → scheduler) ──
// The MTT series watcher (sibling repo mtt-series-watcher) emits pre-normalized snake_case
// seed files + a manifest into ./mtt-feed/ hourly at :15. Unlike seedFiles (idempotent
// per-venue) this UPSERTS by (venue, event_number), so re-emitted schedules update existing
// rows and add new events. Rows are already normalized (event_name/reentry/game_variant),
// so the JSON-seed path's lack of normalizeEventName()/normalizeReentry() is fine.
// Runs at boot (from initDatabase, after dataMigrations) + hourly at :20. No-ops when
// ./mtt-feed is absent. After each ingest, pushMttFeedToProd() mirrors the feed rows to
// production (SYNC_TOKEN-gated; self-disables without the token, so the seam is opt-in).

// Deterministic id for feed rows so /api/tournaments/feed-sync can upsert by stable_id.
// event_number is unique within a venue (watcher-assigned, e.g. "PA-291042-20260811");
// the MTT- prefix keeps these ids disjoint from the migration-era legacy ids.
// `prefix` is per FEED, not decorative: two feeds can carry a series whose sanitised name and
// event_number coincide, and tournaments.stable_id is UNIQUE -- the collision would kill an
// ingest on the INSERT, which is exactly how the 12-char slice below failed in 2026-08.
// Defaulting to MTT keeps every existing id byte-identical.
function feedStableId(t, prefix = 'MTT') {
  if (!t.event_number) return null;
  // 48, not 12: every "2026-27 WSOPC <stop>-<season>" series shares its first 12 alphanumerics
  // (202627WSOPCT covers both Tulsa and Tunica), so the shorter slice made two series' rows
  // collide on stable_id and the ingest died on the INSERT. Existing rows keep their old-format
  // ids — the ingest only sets stable_id via COALESCE — so widening this only affects new rows.
  const v = String(t.venue || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 48).toUpperCase();
  return `${prefix}-${v}-${t.event_number}`;
}

// Fields an admin may override. Deliberately excludes venue and event_number: those two are the
// ingest's match key AND the inputs to feedStableId, so changing either makes the feed stop
// recognising the row. Observed directly — renaming a venue produced `1 inserted, 1 pruned`, i.e.
// the edit was deleted and the original recreated, and on a row referenced by a saved schedule
// (which prune refuses to touch) it would leave the orphan behind as a duplicate instead.
const OVERRIDABLE_FIELDS = [
  'event_name', 'date', 'time', 'buyin', 'game_variant', 'starting_chips', 'level_duration',
  'reentry', 'late_reg', 'late_reg_end', 'notes', 'category', 'is_satellite', 'is_restart',
  'rake_pct', 'rake_dollars', 'house_fee', 'opt_add_on', 'prize_pool', 'total_entries',
];

function overrideKeyFor(row) {
  return row && row.stable_id ? row.stable_id : `id:${row && row.id}`;
}

// Tag rows the admin has corrected, so the editor can say so. Without this the client has no way
// to know an override exists: admin_overrides is written by the PUT and read only by
// applyAdminOverrides, and no payload has ever carried a marker.
//
// Sparse on purpose — a row with no overrides gains no key at all, so this costs nothing on the
// 2,600-row list while the table is empty. Field NAMES only: no value, no updated_by, no
// updated_at. One scan of admin_overrides per request, not one per row.
//
// Wrapped in try/catch like applyAdminOverrides: this runs inside the app's hottest endpoint, and
// an unguarded throw here would 500 the schedule for every user, not just admins.
function attachOverrideFields(rows) {
  try {
    if (!Array.isArray(rows) || !rows.length) return rows;
    const stmt = db.prepare('SELECT target_key, field FROM admin_overrides');
    const byKey = new Map();
    while (stmt.step()) {
      const r = stmt.getAsObject();
      // Same guard as applyAdminOverrides — a field that is no longer overridable is not applied,
      // so it must not be advertised either.
      if (!OVERRIDABLE_FIELDS.includes(r.field)) continue;
      const list = byKey.get(r.target_key);
      if (list) list.push(r.field);
      else byKey.set(r.target_key, [r.field]);
    }
    stmt.free();
    if (!byKey.size) return rows;
    for (const row of rows) {
      const fields = byKey.get(overrideKeyFor(row));
      if (fields) row.overridden_fields = fields;
    }
    return rows;
  } catch (e) {
    console.log('[overrides] tagging skipped:', e.message);
    return rows;
  }
}

// Re-apply every recorded override. Called at the end of ingestMttFeed() rather than from its call
// sites so no future caller can forget it, and from the feed-sync receiver so production — which
// receives pushed rows rather than ingesting files — stays corrected too.
function applyAdminOverrides(label = 'overrides') {
  try {
    const stmt = db.prepare('SELECT target_key, field, value FROM admin_overrides');
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    if (!rows.length) return 0;
    let applied = 0;
    for (const r of rows) {
      // Never interpolate `field` without this check — it is the one part of the statement that
      // cannot be parameterised.
      if (!OVERRIDABLE_FIELDS.includes(r.field)) continue;
      const key = String(r.target_key);
      if (key.startsWith('id:')) {
        db.run(`UPDATE tournaments SET ${r.field} = ? WHERE id = ?`, [r.value, Number(key.slice(3))]);
      } else {
        db.run(`UPDATE tournaments SET ${r.field} = ? WHERE stable_id = ?`, [r.value, key]);
      }
      applied += db.getRowsModified();
    }
    if (applied > 0) console.log(`[${label}] re-applied ${applied} admin override(s)`);
    return applied;
  } catch (e) {
    // An override failure must never take down an ingest — the feed data is still correct without
    // it, just uncorrected.
    console.log('[overrides] apply skipped:', e.message);
    return 0;
  }
}

// Tables holding user work that references a tournament. A feed row touched by any of
// them is never pruned: a series dropping out of the watcher's window usually means it
// ENDED, and those are exactly the events someone has results or a saved entry for.
// Deleting them would destroy real history to tidy up a schedule.
const FEED_REF_TABLES = [
  'user_schedules', 'schedule_conditions', 'tracking_entries', 'live_updates',
  'backer_event_overrides', 'backer_event_status', 'swap_suggestions',
  'bankroll_transactions', // an expense or income tagged to the event (lib/bankroll-transactions.js)
];
// A query's rows as objects (db.exec gives columns + value arrays).
function rowsOf(sql, params = []) {
  const r = db.exec(sql, params);
  return r.length ? r[0].values.map(v => Object.fromEntries(r[0].columns.map((c, i) => [c, v[i]]))) : [];
}
// The FEED_REF_TABLES this database has (an older one may lack a newer table).
function presentRefTables() {
  return FEED_REF_TABLES.filter(name => db.exec(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [name]).length);
}
function feedRefGuardSql() {
  return presentRefTables()
    .map(t => ` AND NOT EXISTS (SELECT 1 FROM ${t} r WHERE r.tournament_id = tournaments.id)`)
    .join('');
}
// Move everything that references tournament `from` to tournament `to`. UPDATE OR IGNORE: where the
// person already has `to` (UNIQUE(user_id, tournament_id) and the like), their row for `from` stays
// behind. A saved-schedule row left behind is a duplicate save of an event already saved, so it is
// dropped; anything else left behind (a result, an override) stays, and the prune guard keeps `from`
// for it. Returns the number of references moved.
function repointRefs(from, to, present) {
  let moved = 0;
  for (const t of present) {
    db.run(`UPDATE OR IGNORE ${t} SET tournament_id = ? WHERE tournament_id = ?`, [to, from]);
    moved += db.getRowsModified();
  }
  if (present.includes('schedule_conditions')) {
    db.run('UPDATE schedule_conditions SET depends_on_tournament_id = ? WHERE depends_on_tournament_id = ?', [to, from]);
  }
  if (present.includes('user_schedules')) db.run('DELETE FROM user_schedules WHERE tournament_id = ?', [from]);
  return moved;
}

// A stale feed row someone saved used to be kept forever beside the event that replaced it — the
// same event listed twice, the saved copy under a title the feed no longer uses (seen 2026-09-30:
// WSOP.com's "PLO8 8 or Better" at Turning Stone, saved while that source was emitted as its own
// series, sitting beside the merged PokerAtlas "PLO 8 or Better"). Before a prune deletes stale
// rows, each one that is referenced gets its references moved to its ONE live twin, and is then
// free to go. A twin: another row of the same feed, same date, start time and buy-in, that
// `isLive` says the feed still carries, at the same room — the two rows' venue+property strings
// share a distinctive word ("turning", "gran"). No twin, or more than one, and nothing moves: the
// row stays exactly as before, which is the safe failure.
const ROOM_STOPWORDS = new Set(['wsop', 'wsopc', 'circuit', 'international', 'series', 'fall',
  'spring', 'summer', 'winter', 'casino', 'poker', 'room', 'club', 'resort', 'hotel', 'the',
  'and', 'online', 'event', 'events', 'championship', 'classic', 'open', 'tour', 'stop']);
function roomTokens(row) {
  return new Set(String(`${row.venue || ''} ${row.property || ''}`).toLowerCase()
    .split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !/^\d+$/.test(w) && !ROOM_STOPWORDS.has(w)));
}
function remapStaleReferences(staleWhereSql, staleParams, tag, isLive, label) {
  const present = presentRefTables();
  if (!present.length) return 0;
  const referenced = present.map(t => `EXISTS (SELECT 1 FROM ${t} r WHERE r.tournament_id = tournaments.id)`).join(' OR ');
  const staleRes = db.exec(
    `SELECT id, venue, property, date, time, buyin, event_name FROM tournaments
      WHERE source_pdf = ? AND ${staleWhereSql} AND (${referenced})`, [tag, ...staleParams]);
  if (!staleRes.length) return 0;
  let moved = 0;
  for (const [id, venue, property, date, time, buyin, eventName] of staleRes[0].values) {
    const cand = db.exec(
      `SELECT id, venue, property, event_number, event_name FROM tournaments
        WHERE source_pdf = ? AND date = ? AND time = ? AND buyin = ? AND id != ?`,
      [tag, date, time, buyin, id]);
    const mine = roomTokens({ venue, property });
    let twins = (cand.length ? cand[0].values : [])
      .map(([tid, tv, tp, te, tn]) => ({ id: tid, venue: tv, property: tp, event_number: te, event_name: tn }))
      .filter(t => isLive(t) && [...roomTokens(t)].some(w => mine.has(w)));
    // Two live events in the slot (TORSE and the Ladies Championship, both $1,100 at 11 AM): the
    // one named like the stale row is its twin; if the name cannot tell them apart, nothing moves.
    if (twins.length > 1) {
      const named = twins.filter(t => feedDedupe.namesAgree(eventName, t.event_name, { loose: true }));
      twins = named.length > 1 ? named.filter(t => feedDedupe.namesAgree(eventName, t.event_name)) : named;
    }
    if (twins.length !== 1) continue;
    const twin = twins[0].id;
    repointRefs(id, twin, present);
    moved++;
    console.log(`[${label}] moved saved references from stale #${id} (${venue}) to #${twin} (${twins[0].venue})`);
  }
  return moved;
}

// Delete feed-managed rows whose series is no longer in `keepVenues`. Shared by the local
// ingest and the production feed-sync endpoint so both databases prune by the same rule.
// Returns {pruned, skipped} — skipped counts rows kept only because of the guard above.
// `tag` scopes this to ONE feed. It hardcoded 'mtt-feed' in all three statements, which was
// survivable with one feed and a loaded gun with two: this deletes every feed row whose venue
// is absent from the list it is handed, so an online ingest -- passing only online venues --
// would have deleted every live MTT row, and the MTT ingest would have returned the favour.
// The default keeps existing callers unchanged.
function pruneFeedVenues(keepVenues, label, tag = 'mtt-feed') {
  const keep = new Set(keepVenues);
  const distinct = db.exec("SELECT DISTINCT venue FROM tournaments WHERE source_pdf = ?", [tag]);
  if (!distinct.length) return { pruned: 0, skipped: 0 };
  const guard = feedRefGuardSql();
  let pruned = 0, skipped = 0;
  const liveByVenue = t => keep.has(t.venue);
  let keptPast = 0;
  for (const [venue] of distinct[0].values) {
    if (keep.has(venue)) continue;
    remapStaleReferences('venue = ?', [venue], tag, liveByVenue, label);
    // A dropped series' rows go — except its events of the last 14 days, which stay in the
    // Schedule until they age out (lib/feed-prune.js, owner 2026-10-23). This runs every ingest, so
    // the retained rows fall out on their own.
    const res = db.exec('SELECT id, date, timezone FROM tournaments WHERE source_pdf = ? AND venue = ?', [tag, venue]);
    const rows = res.length ? res[0].values.map(([id, date, timezone]) => ({ id, date, timezone })) : [];
    const doomed = rows.filter(r => !retainsPastFeedRow(r));
    keptPast += rows.length - doomed.length;
    if (!doomed.length) continue;
    const idPh = doomed.map(() => '?').join(', ');
    db.run(`DELETE FROM tournaments WHERE id IN (${idPh})${guard}`, doomed.map(r => r.id));
    const gone = db.getRowsModified();
    pruned += gone;
    skipped += doomed.length - gone;
  }
  if (skipped > 0) {
    console.log(`[${label}] kept ${skipped} row(s) from dropped series — referenced by saved schedules or results`);
  }
  if (keptPast > 0) console.log(`[${label}] kept ${keptPast} recent past row(s) from dropped series (${RETAIN_DAYS}-day retention)`);
  return { pruned, skipped };
}

// Prune STALE rows WITHIN a series that is still in the feed. pruneFeedVenues only removes a whole
// venue once it leaves the manifest; but a source also renumbers an event, re-lists it under a new
// id, or drops one while the series lives on — and those old rows lingered forever (196 upcoming
// orphans measured 2026-09-30, incl. WSOPC stops double-listed under an old and a new series name,
// and the same event under two ids at Ft. Lauderdale/ACR).
//
// `seenByVenue` maps each venue the feed just carried to the set of event_numbers it carried for it
// — the feed's own upsert key (venue, event_number). Any feed row in that venue whose event_number
// is NOT in the set is stale and deleted, under the SAME reference guard as prune: a row a user
// saved or logged results against is kept. A venue is reconciled ONLY if the feed brought ≥1 row
// for it this run, so a missing or empty series file never empties a series (matching the
// empty-manifest guard). Returns rows deleted.
function reconcileFeedSeries(seenByVenue, label, tag) {
  const guard = feedRefGuardSql();
  let pruned = 0, skipped = 0, keptPast = 0;
  for (const [venue, seen] of seenByVenue) {
    if (!seen || seen.size === 0) continue; // no rows this run for this series — leave it untouched
    const nums = [...seen];
    const ph = nums.map(() => '?').join(', ');
    // Live twin: a row the feed carried this run (its venue reconciled with its number seen),
    // or a row of a series this run did not touch.
    const isLive = t => { const sv = seenByVenue.get(t.venue); return sv ? sv.has(t.event_number) : true; };
    remapStaleReferences(`venue = ? AND event_number NOT IN (${ph})`, [venue, ...nums], tag, isLive, label);
    // A stale row dated before today (its room's zone) is a past event that aged out of the source's
    // ~30 h window, not one the source dropped: it stays 14 days (lib/feed-prune.js; before
    // 2026-10-23 every event vanished the morning after it ran).
    const stale = db.exec(
      `SELECT id, date, timezone FROM tournaments WHERE source_pdf = ? AND venue = ? AND event_number NOT IN (${ph})`,
      [tag, venue, ...nums]
    );
    const staleRows = stale.length ? stale[0].values.map(([id, date, timezone]) => ({ id, date, timezone })) : [];
    if (!staleRows.length) continue;
    const current = staleRows.filter(r => !retainsPastFeedRow(r));
    keptPast += staleRows.length - current.length;
    if (!current.length) continue;
    const idPh = current.map(() => '?').join(', ');
    db.run(
      `DELETE FROM tournaments WHERE id IN (${idPh})${guard}`,
      current.map(r => r.id)
    );
    const gone = db.getRowsModified();
    pruned += gone;
    skipped += current.length - gone;
  }
  if (pruned > 0) console.log(`[${label}] pruned ${pruned} stale row(s) from series still in the feed`);
  if (skipped > 0) console.log(`[${label}] kept ${skipped} stale row(s) — referenced by saved schedules or results`);
  if (keptPast > 0) console.log(`[${label}] kept ${keptPast} past row(s) the feed no longer carries (${RETAIN_DAYS}-day retention)`);
  return pruned;
}

// Every feed the scheduler consumes. A feed owns its rows through `source_pdf`, and nothing
// crosses that line: ingest, prune and push are all scoped by it.
const FEED_TAGS = ['mtt-feed', 'online-feed'];

// A "bridge" series is one added by hand from a published schedule ahead of the watcher — imported
// via /api/import-parsed-schedule under its own source_pdf tag so no feed prune ever touches it
// (WPT World Championship was added this way on 2026-09-14, before PokerAtlas listed it). The bridge
// is retired the instant the real feed carries the same series: the feed is the authority, with
// correct per-event keys, structures and its own prune, and keeping both would double-list every
// event. The match is the venue string the feed files the series under — PokerAtlas names Wynn
// series "2026 <name>", which is exactly the bridge's venue, so no guessing. Rows a user has saved
// or logged results against are KEPT (feedRefGuardSql, same as prune): a rare, deliberate duplicate
// for one person beats orphaning the event they were tracking.
const BRIDGE_SUPERSEDE = [
  { bridgeTag: 'WPT World Championship 2026', feedVenue: '2026 WPT World Championship' },
];

// ── Hand imports vs the feed, event by event (lib/feed-dedupe.js) ──
// A feed row that duplicates a hand-imported event is hidden from the schedule list, and anything
// someone saved or logged against it moves to the hand-imported copy first (repointRefs, the same
// re-pointing remapStaleReferences uses), so hiding it loses nothing. Recomputed
// at boot and after every ingest, feed sync and import; the set lives in memory because the feed
// re-upserts its rows hourly and a stored flag would have to survive that.
const feedDedupe = require('./lib/feed-dedupe');
const { canonicalEventName } = require('./lib/game-names');
let hiddenFeedIds = new Set();
function refreshHandImportTwins(label = 'Dedupe') {
  try {
    // A bridge the feed has taken over is not a hand import any more: its leftover saved rows must
    // not hide the feed's copy (supersedeBridges moves them to it, or keeps them).
    const supersededTags = new Set(BRIDGE_SUPERSEDE.filter(({ feedVenue }) => {
      const r = db.exec(`SELECT 1 FROM tournaments WHERE venue = ? AND source_pdf IN (${FEED_TAGS.map(() => '?').join(', ')}) LIMIT 1`, [feedVenue, ...FEED_TAGS]);
      return r.length > 0;
    }).map(b => b.bridgeTag));
    const rows = rowsOf(`SELECT id, source_pdf, venue, property, date, time, buyin, event_name
      FROM tournaments WHERE property IS NOT NULL AND property != '' AND venue != 'Personal'`).filter(r => !supersededTags.has(r.source_pdf));
    const pairs = feedDedupe.findHandImportTwins(rows, { feedTags: FEED_TAGS });
    const present = presentRefTables();
    let moved = 0;
    for (const { hand, feed } of pairs) moved += repointRefs(feed, hand, present);
    const next = new Set(pairs.map(p => p.feed));
    const changed = next.size !== hiddenFeedIds.size || [...next].some(id => !hiddenFeedIds.has(id));
    hiddenFeedIds = next;
    if (moved) { console.log(`[${label}] moved ${moved} saved reference(s) from feed duplicates to their hand-imported copies`); saveDatabase().catch(() => {}); }
    if (changed) console.log(`[${label}] ${next.size} feed row(s) hidden as duplicates of hand-imported events`);
    return { hidden: next.size, moved, changed };
  } catch (err) {
    console.error(`[${label}] hand-import dedupe failed:`, err.message);
    return { hidden: hiddenFeedIds.size, moved: 0, changed: false };
  }
}

// Given the set of venue strings a feed currently carries, drop any bridge series the feed has now
// taken over. Returns the number of rows removed. Safe to call from either database's ingest path:
// where no bridge rows exist (the local box), it is a no-op.
function supersedeBridges(feedVenueSet, label) {
  const guard = feedRefGuardSql();
  let removed = 0;
  for (const { bridgeTag, feedVenue } of BRIDGE_SUPERSEDE) {
    if (!feedVenueSet.has(feedVenue)) continue;
    const cnt = db.exec("SELECT COUNT(*) FROM tournaments WHERE source_pdf = ?", [bridgeTag]);
    if (!cnt.length || !cnt[0].values[0][0]) continue;
    // A bridge row someone saved moves to the feed's copy of the same event first, then goes with
    // the rest. Keeping it instead left it beside that copy for good — the owner's saved
    // "TORSE (2 Day)" sat beside the feed's "TORSE" on Dec 13 from September on (2026-11-15). With
    // no single twin by slot and name it stays, as before.
    const present = presentRefTables();
    if (present.length) {
      const referenced = present.map(t => `EXISTS (SELECT 1 FROM ${t} r WHERE r.tournament_id = tournaments.id)`).join(' OR ');
      const saved = rowsOf(`SELECT id, venue, property, date, time, buyin, event_name FROM tournaments WHERE source_pdf = ? AND (${referenced})`, [bridgeTag]);
      const feedRows = saved.length
        ? rowsOf(`SELECT id, venue, property, date, time, buyin, event_name FROM tournaments WHERE source_pdf IN (${FEED_TAGS.map(() => '?').join(', ')}) AND venue = ?`, [...FEED_TAGS, feedVenue])
        : [];
      for (const b of saved) {
        const twin = feedDedupe.pickTwin(b, feedRows);
        if (!twin) { console.log(`[${label}] kept saved bridge row #${b.id} "${b.event_name}" ${b.date} — no single feed twin`); continue; }
        repointRefs(b.id, twin.id, present);
        console.log(`[${label}] moved saved bridge row #${b.id} "${b.event_name}" to feed #${twin.id} "${twin.event_name}"`);
      }
    }
    db.run(`DELETE FROM tournaments WHERE source_pdf = ?${guard}`, [bridgeTag]);
    const gone = db.getRowsModified();
    removed += gone;
    if (gone > 0) {
      console.log(`[${label}] superseded bridge "${bridgeTag}" (${gone} row(s)) — feed now carries "${feedVenue}"`);
    }
  }
  return removed;
}

// ── Venue coordinates (lib/venue-coords.js) ──
// The location filters hide any event whose venue has no coordinate, and the client's curated
// maps only know rooms someone typed in — 32 of 92 live venues (423 events) on 2026-10-08. This
// places every live venue from what its source publishes: the row's own venue_lat/venue_lng
// when the watcher sends them, else the room's PokerAtlas directory entry, else Nominatim for
// the room and town the source named. The client consults the result only AFTER its curated
// maps (GET /api/venue-coords → registerVenueCoords).
const venueCoordsLib = require('./lib/venue-coords');
let venueDirectory = null;
function getVenueDirectory() {
  if (venueDirectory) return venueDirectory;
  try {
    const json = JSON.parse(fsSync.readFileSync(path.join(__dirname, 'data', 'venue-directory.json'), 'utf8'));
    venueDirectory = venueCoordsLib.loadVenueDirectory(json);
  } catch (e) {
    console.error('[VenueCoords] venue directory unavailable:', e.message);
    venueDirectory = venueCoordsLib.loadVenueDirectory(null);
  }
  return venueDirectory;
}
const venueGeocoder = venueCoordsLib.makeNominatim({ userAgent: 'FutureGame-PokerScheduler/1.0' });

// Per-venue location hints carried by feed rows, refreshed by every ingest on BOTH write paths
// (ingestFeed and the feed-sync receiver). The watcher does not send these yet; when it does
// (docs/venue-coords.md) they outrank everything else.
const feedVenueHints = new Map();
function noteVenueHints(rows) {
  for (const t of rows || []) {
    if (!t || !t.venue || t.is_online) continue;
    const lat = t.venue_lat != null ? Number(t.venue_lat) : null;
    const lng = t.venue_lng != null ? Number(t.venue_lng) : null;
    const location = typeof t.venue_location === 'string' && t.venue_location.trim() ? t.venue_location.trim().slice(0, 200) : null;
    const country = typeof t.venue_country === 'string' && /^[A-Za-z]{2}$/.test(t.venue_country) ? t.venue_country.toUpperCase() : null;
    const region = typeof t.venue_region === 'string' && /^[A-Z][A-Z -]{1,19}$/.test(t.venue_region) ? t.venue_region : null;
    const hasCoords = venueCoordsLib.validLatLng(lat, lng);
    if (!hasCoords && !location && !country) continue;
    feedVenueHints.set(t.venue, { lat: hasCoords ? lat : null, lng: hasCoords ? lng : null, location, country, region });
  }
}

function readVenueCoordsRows(venues) {
  const out = new Map();
  const stmt = db.prepare('SELECT * FROM venue_coords');
  while (stmt.step()) {
    const r = stmt.getAsObject();
    if (!venues || venues.has(r.venue)) out.set(r.venue, r);
  }
  stmt.free();
  return out;
}

function writeVenueCoord(venue, r) {
  db.run(
    `INSERT INTO venue_coords (venue, lat, lng, region, source, detail, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(venue) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, region = excluded.region,
       source = excluded.source, detail = excluded.detail, updated_at = excluded.updated_at`,
    [venue, r.lat, r.lng, r.region || null, r.source, r.detail || null, new Date().toISOString()]
  );
}

// Upcoming live venues (with their most common property), the set the filters can show.
function liveVenuesForCoords() {
  const cutoff = Date.now() - 3 * 86400000; // same grace as GET /api/tournaments
  const stmt = db.prepare(
    `SELECT venue, property, date FROM tournaments
      WHERE venue != 'Personal' AND COALESCE(is_online, 0) = 0`
  );
  const byVenue = new Map();
  while (stmt.step()) {
    const r = stmt.getAsObject();
    const ms = Date.parse(r.date);
    if (!Number.isNaN(ms) && ms < cutoff) continue;
    const e = byVenue.get(r.venue) || byVenue.set(r.venue, { props: new Map() }).get(r.venue);
    if (r.property) e.props.set(r.property, (e.props.get(r.property) || 0) + 1);
  }
  stmt.free();
  const out = new Map();
  for (const [venue, e] of byVenue) {
    const property = [...e.props].sort((a, b) => b[1] - a[1])[0];
    out.set(venue, property ? property[0] : null);
  }
  return out;
}

// One pass at a time; a call during a pass schedules exactly one more after it.
let venueCoordsRunning = null, venueCoordsAgain = false;
async function resolveVenueCoords(label = 'VenueCoords', { geocode = true } = {}) {
  if (venueCoordsRunning) { venueCoordsAgain = true; return venueCoordsRunning; }
  venueCoordsRunning = (async () => {
    const venues = liveVenuesForCoords();
    const existing = readVenueCoordsRows(new Set(venues.keys()));
    const directory = getVenueDirectory();
    const tally = {};
    const misses = [];
    let changed = 0;
    for (const [venue, property] of venues) {
      const prev = existing.get(venue) || null;
      let r;
      try {
        r = await venueCoordsLib.resolveVenue(
          { venue, property, hint: feedVenueHints.get(venue) },
          { directory, geocoder: geocode ? venueGeocoder : null, existing: prev }
        );
      } catch (e) {
        console.error(`[${label}] ${venue}: ${e.message}`);
        continue;
      }
      // A pass that could not geocode must not overwrite a placed venue with a miss.
      if (r.lat == null && prev && prev.lat != null) { tally.kept = (tally.kept || 0) + 1; continue; }
      tally[r.source] = (tally[r.source] || 0) + 1;
      if (r.lat == null) misses.push(`${venue} (${r.detail})`);
      if (r.cached) continue;
      const same = prev && prev.lat === r.lat && prev.lng === r.lng && (prev.region || null) === (r.region || null) &&
        prev.source === r.source && (prev.detail || null) === (r.detail || null);
      if (same) continue;
      writeVenueCoord(venue, r);
      changed++;
    }
    if (changed) await saveDatabase();
    console.log(`[${label}] ${venues.size} live venue(s): ${Object.entries(tally).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}` +
      `${changed ? ` — ${changed} updated` : ''}`);
    if (misses.length) console.log(`[${label}] unplaced: ${misses.join('; ')}`);
    if (changed) broadcastToAll('schedule-refetch', { source: 'venue-coords', changed });
    return { venues: venues.size, changed, misses };
  })();
  try { return await venueCoordsRunning; } finally {
    venueCoordsRunning = null;
    if (venueCoordsAgain) { venueCoordsAgain = false; resolveVenueCoords(label, { geocode }).catch(() => {}); }
  }
}

// Coordinates production receives with the feed push — it runs the same resolver, but this way
// it does not repeat this box's geocoding, and a venue placed here is placed there.
function applyPushedVenueCoords(map) {
  if (!map || typeof map !== 'object') return 0;
  let n = 0;
  for (const [venue, c] of Object.entries(map)) {
    if (!venue || !c || typeof c !== 'object') continue;
    const lat = Number(c.lat), lng = Number(c.lng);
    if (!venueCoordsLib.validLatLng(lat, lng)) continue;
    const region = typeof c.region === 'string' && c.region.length <= 20 ? c.region : null;
    const source = typeof c.source === 'string' && c.source.length <= 32 ? c.source : 'push';
    const detail = typeof c.detail === 'string' ? c.detail.slice(0, 300) : null;
    writeVenueCoord(venue, { lat, lng, region, source, detail });
    n++;
  }
  return n;
}

// Public: venue → { lat, lng, region } for every placed venue. ~100 entries, a few KB; the client
// consults it only after its curated maps. Public like /api/venue-colors — these are casinos'
// published locations, and a shared-schedule page has no token.
app.get('/api/venue-coords', (req, res) => {
  try {
    const out = {};
    for (const [venue, r] of readVenueCoordsRows(null)) {
      if (r.lat == null) continue;
      const c = r.region ? { lat: r.lat, lng: r.lng, region: r.region } : { lat: r.lat, lng: r.lng };
      // A town-centre placement: the venue map says "Approximate location" for it.
      if (r.source === 'nominatim-city') c.approx = 1;
      out[venue] = c;
    }
    res.json(out);
  } catch (err) {
    console.error('[VenueCoords] read failed:', err.message);
    res.json({});
  }
});

// Public: the room's logo as the replayer felt's mark (lib/venue-logos.js), for a hand tagged with its event. A share
// link's viewer has no token, like the venue routes around it.
require('./lib/venue-logos').mountRoutes(app, {
  directory: getVenueDirectory,
  tournamentRoom: (tid) => {
    if (!db) return null;
    const st = db.prepare('SELECT venue, property FROM tournaments WHERE id = ?');
    try { st.bind([tid]); return st.step() ? st.getAsObject() : null; } finally { st.free(); }
  },
  // How many events each room has in the schedule (by its PokerAtlas name), so the Room or event search offers the
  // rooms people play first.
  roomCounts: () => {
    const out = new Map();
    if (!db) return out;
    const st = db.prepare("SELECT property, COUNT(*) AS n FROM tournaments WHERE property IS NOT NULL AND property <> '' GROUP BY property");
    try { while (st.step()) { const r = st.getAsObject(); out.set(String(r.property).toLowerCase(), Number(r.n) || 0); } } finally { st.free(); }
    return out;
  },
});

// Public: the venue map's place line ("Atlantic City, NJ") and the server's own placement, for the
// popup a venue strip opens (docs/venue-map.md). Called only when the popup opens. The town comes
// from the source that placed the room (lib/venue-coords.js describePlace); when none named one,
// the coordinates the popup shows are reverse-geocoded once (Nominatim, the same 1/s queue as
// resolveVenueCoords) and the answer is kept for the process's life.
// Keyed by VENUE, and only for a venue the schedule holds: the coordinate comes from the caller,
// and a key per coordinate would let anyone queue unbounded Nominatim lookups (and hold up the
// resolver behind them). At most one lookup per venue per 6 h on a miss, and a few in flight.
const venueTownByVenue = new Map(); // venue → { town, at }
let venueTownPending = 0;
async function townAt(venue, lat, lng) {
  const hit = venueTownByVenue.get(venue);
  if (hit && (hit.town || Date.now() - hit.at < 6 * 3600e3)) return hit.town;
  if (venueTownPending >= 4) return null;
  venueTownPending++;
  let town;
  try {
    town = await Promise.race([
      venueGeocoder.reverseTown(lat, lng).catch(() => null),
      new Promise((r) => setTimeout(() => r(undefined), 5000)),
    ]);
  } finally { venueTownPending--; }
  if (town !== undefined) venueTownByVenue.set(venue, { town: town || null, at: Date.now() });
  return town || null;
}
app.get('/api/venue-place', async (req, res) => {
  const venue = String(req.query.venue || '').trim().slice(0, 300);
  let property = String(req.query.property || '').trim().slice(0, 300) || null;
  if (!venue && !property) return res.status(400).json({ error: 'venue or property required' });
  try {
    let row = null, known = false;
    if (venue) {
      const k = db.prepare('SELECT 1 FROM tournaments WHERE venue = ? LIMIT 1');
      k.bind([venue]);
      known = k.step();
      k.free();
      const stmt = db.prepare('SELECT * FROM venue_coords WHERE venue = ?');
      stmt.bind([venue]);
      if (stmt.step()) row = stmt.getAsObject();
      stmt.free();
      if (!property) {
        const p = db.prepare(`SELECT property FROM tournaments WHERE venue = ? AND property IS NOT NULL AND property != ''
                               GROUP BY property ORDER BY COUNT(*) DESC LIMIT 1`);
        p.bind([venue]);
        if (p.step()) property = p.getAsObject().property || null;
        p.free();
      }
    }
    const place = venueCoordsLib.describePlace({ venue, property, row, hint: feedVenueHints.get(venue) || null, directory: getVenueDirectory() });
    if (!place.town && known) {
      const lat = Number(req.query.lat), lng = Number(req.query.lng);
      const at = place.lat != null ? [place.lat, place.lng] : (venueCoordsLib.validLatLng(lat, lng) ? [lat, lng] : null);
      if (at) place.town = await townAt(venue, at[0], at[1]);
    }
    res.set('Cache-Control', place.town ? 'public, max-age=3600' : 'no-store');
    res.json(place);
  } catch (err) {
    console.error('[VenueCoords] place lookup failed:', err.message);
    res.set('Cache-Control', 'no-store');
    res.json({ town: null, name: null, region: null, lat: null, lng: null, approx: false, source: null });
  }
});

// The venue map's providers (lib/map-providers.js): GET /api/mapkit-token (Apple Maps, signed
// here) and GET /api/google-maps-config (the Android app's Google Maps). Each answers 404
// { configured: false } until its env is set; the popup then falls back to OpenStreetMap.
{
  const maps = require('./lib/map-providers').mountMapRoutes(app, process.env);
  console.log(`[VenueMap] providers: MapKit JS ${maps.mapkit ? 'configured' : 'not configured'}, Google Maps ${maps.google ? 'configured' : 'not configured'}, OpenStreetMap always`);
}

async function ingestMttFeed() { return ingestFeed('mtt-feed', 'mtt-feed', 'MTT feed', 'MTT'); }
// Online tournaments arrive the same way the live ones do, from a sibling watcher, but under
// their own tag and directory so the two can never prune each other.
async function ingestOnlineFeed() { return ingestFeed('online-feed', 'online-feed', 'Online feed', 'ONL'); }

// A mixed event's games as the feed carries them (`mix_games`, an array) or as production receives them in a
// pushed row (the column's JSON text): stored as JSON text of two games or more, else null.
function mixGamesText(v) {
  let a = v;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return null; } }
  if (!Array.isArray(a)) return null;
  const games = a.map(g => String(g == null ? '' : g).trim()).filter(Boolean).slice(0, 30);
  return games.length >= 2 ? JSON.stringify(games) : null;
}

async function ingestFeed(feedDir, tag, label, idPrefix) {
  // Tests boot server.js from the repo, whose mtt-feed/ and online-feed/ hold real feed files on
  // the live box; DISABLE_FEED_INGEST=1 keeps a scratch DB free of them.
  if (process.env.DISABLE_FEED_INGEST === '1') return;
  try {
    const manifestPath = path.join(__dirname, feedDir, 'manifest.json');
    if (!fsSync.existsSync(manifestPath)) return;
    const manifest = JSON.parse(fsSync.readFileSync(manifestPath, 'utf8'));
    let upserts = 0, inserts = 0, pruned = 0, rowFailures = 0;
    // Prune feed-managed rows (source_pdf='mtt-feed') for series no longer in the manifest — i.e.
    // series that ended or dropped out of the watcher's forward window. Keeps the schedule in sync
    // with the feed (add/update/remove) without touching non-feed tournaments.
    const manifestVenues = manifest.map(e => e.venue);
    /* An EMPTY manifest means the watcher failed, not that every series ended.
       Prune deletes each feed row whose venue is absent from the list it is
       handed, so an empty list deletes the whole feed — 1,809 MTT rows or 1,199
       online ones — and the next good run would have to rebuild them, losing any
       id a user's saved schedule pointed at that the reference guard did not
       cover. The prod push path has always had this guard (it requires
       feedVenues.length and an actual upsert); this path, which runs at boot and
       hourly against whatever is on disk, never did. A watcher that dies
       mid-write, a disk that fills, or a fetch that 403s at 03:10 is enough. */
    if (!manifestVenues.length) {
      console.log(`[${label}] manifest lists no series — skipping ingest and prune (treating it as a failed emit, not an empty schedule)`);
      return;
    }
    // Saved events as they stand before this run (Features 4), to tell their players what changed.
    const savedSnap = features.beforeFeedRun(db);
    pruned = pruneFeedVenues(manifestVenues, label, tag).pruned;
    // Retire any hand-added bridge series this feed has now taken over (no-op when none match).
    supersedeBridges(new Set(manifestVenues), label);
    // event_numbers this run carried per venue, for the within-series stale prune below.
    const seenByVenue = new Map();
    for (const entry of manifest) {
      const filePath = path.join(__dirname, feedDir, entry.file);
      if (!fsSync.existsSync(filePath)) continue;
      const rows = JSON.parse(fsSync.readFileSync(filePath, 'utf8'));
      // One game, said once, as its short name (lib/game-names.js, 2026-11-29): "O8 Omaha 8 or Better Championship" is
      // "O8 Championship", whichever source the row came from. The rows pushed to production carry it.
      for (const t of rows) if (t && t.event_name) t.event_name = canonicalEventName(t.event_name, t.game_variant);
      // Location fields the row may carry (venue_lat/venue_lng/venue_location/venue_country) feed
      // the venue-coordinate resolver, not a tournaments column — the receiver does the same.
      noteVenueHints(rows);
      for (const t of rows) {
        try {
        const seen = seenByVenue.get(t.venue) || seenByVenue.set(t.venue, new Set()).get(t.venue);
        seen.add(t.event_number || '');
        // COALESCE: backfill stable_id on rows that predate feedStableId without ever
        // overwriting a legacy id production may already key on.
        db.run(
          `UPDATE tournaments SET
             event_name = ?, date = ?, time = ?, buyin = ?, starting_chips = ?,
             level_duration = ?, reentry = ?, late_reg = ?, late_reg_end = ?, game_variant = ?,
             notes = ?, category = ?, is_satellite = ?, is_restart = ?, prize_pool = ?,
             house_fee = ?, opt_add_on = ?, rake_pct = ?, rake_dollars = ?, is_deepstack = ?,
             property = ?, is_online = ?, site = ?,
             -- A clock id only ever arrives; a snapshot without one must not erase it.
             clock_ref = COALESCE(?, clock_ref),
             timezone = ?, currency = ?, mix_games = ?,
             source_pdf = ?, stable_id = COALESCE(stable_id, ?),
             -- Feed value wins when the feed has one. When it carries null, a locally
             -- attached sheet (a schedule-docs file name, from the structure upload)
             -- survives, but an http link is the feed's own and is cleared: every http
             -- value on a feed row came from the feed, and a plain COALESCE kept a link
             -- the watcher had since retracted as wrong (2026-09-30 audit: 10 rows, on
             -- prod too, which mirrors these rows).
             structure_sheet_path = CASE
               WHEN ? IS NOT NULL THEN ?
               WHEN structure_sheet_path LIKE 'http%' THEN NULL
               ELSE structure_sheet_path END
           WHERE venue = ? AND event_number = ?`,
          [t.event_name, t.date, t.time, t.buyin, t.starting_chips,
           t.level_duration, t.reentry, t.late_reg, t.late_reg_end, t.game_variant,
           t.notes, t.category, t.is_satellite || 0, t.is_restart || 0, t.prize_pool,
           t.house_fee, t.opt_add_on, t.rake_pct, t.rake_dollars, t.is_deepstack || 0,
           t.property || null, t.is_online || 0, t.site || null,
           t.clock_ref || null,
           t.timezone || null, t.currency || null, mixGamesText(t.mix_games),
           t.source_pdf || tag, feedStableId(t, idPrefix), t.structure_sheet_path || null, t.structure_sheet_path || null,
           t.venue, t.event_number]
        );
        if (db.getRowsModified() > 0) { upserts++; continue; }
        db.run(
          `INSERT INTO tournaments (event_number, event_name, date, time, buyin,
           starting_chips, level_duration, reentry, late_reg, late_reg_end,
           game_variant, venue, notes, category, is_satellite, target_event,
           is_restart, parent_event, prize_pool, house_fee, opt_add_on,
           rake_pct, rake_dollars, source_pdf, is_deepstack, stable_id, structure_sheet_path, property,
           is_online, site, clock_ref, timezone, currency, mix_games)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [t.event_number || '', t.event_name, t.date, t.time, t.buyin,
           t.starting_chips, t.level_duration, t.reentry, t.late_reg, t.late_reg_end,
           t.game_variant, t.venue, t.notes, t.category, t.is_satellite || 0, t.target_event,
           t.is_restart || 0, t.parent_event, t.prize_pool, t.house_fee, t.opt_add_on,
           t.rake_pct, t.rake_dollars, t.source_pdf, t.is_deepstack || 0, feedStableId(t, idPrefix),
           t.structure_sheet_path || null, t.property || null,
           t.is_online || 0, t.site || null, t.clock_ref || null, t.timezone || null, t.currency || null,
           mixGamesText(t.mix_games)]
        );
        inserts++;
        } catch (rowErr) {
          // One row must not cost the other five thousand: the 12-char stable_id collision
          // aborted every hourly ingest from the first bad row onward (2026-08-31).
          rowFailures++;
          if (rowFailures <= 3) console.error(`[${label}] row failed (${t.venue} #${t.event_number}): ${rowErr.message}`);
        }
      }
    }
    if (rowFailures > 3) console.error(`[${label}] ${rowFailures} row(s) failed total`);
    // Within-series stale prune, only once rows actually landed (a wholesale failure must not be
    // read as "every series emptied"), mirroring the empty-manifest guard above.
    if (upserts + inserts > 0) pruned += reconcileFeedSeries(seenByVenue, label, tag);
    if (upserts + inserts > 0) {
      await features.afterFeedRun(db, savedSnap, {
        carried: (r) => (seenByVenue.get(r.venue) || new Set()).has(r.event_number || ''),
        venues: new Set(manifestVenues),
      });
    }
    if (upserts + inserts + pruned > 0) {
      // Overrides go on AFTER the upsert, which is the whole point: the upsert has just
      // overwritten every field the feed owns, including any admin correction.
      applyAdminOverrides(label);
      await saveDatabase();
      console.log(`${label} sync: ${inserts} inserted, ${upserts} updated, ${pruned} pruned from ${manifest.length} file(s)`);
    }
    refreshHandImportTwins(`Dedupe:${label}`);
  } catch (e) {
    console.log(`${label} sync skipped:`, e.message);
  }
}

// Mirror feed-managed rows to production so futurega.me tracks the watcher without a
// deploy or manual import. Only rows with a stable_id are sent (the endpoint upserts by
// stable_id). Never runs ON production; requires SYNC_TOKEN to match Render's env.
const FEED_SYNC_BASE_URL = process.env.FEED_SYNC_BASE_URL || 'https://futurega.me';
async function pushMttFeedToProd() {
  const token = process.env.SYNC_TOKEN;
  if (!token) return;
  if (process.env.RENDER || process.env.IS_PRODUCTION) return;
  try {
    // Both feeds ride one push. Each row keeps its own source_pdf and the receiver prunes per
    // tag, so production ends up with the same ownership split as here.
    const tagList = FEED_TAGS.map(() => '?').join(', ');
    const stmt = db.prepare(`SELECT * FROM tournaments WHERE source_pdf IN (${tagList}) AND stable_id IS NOT NULL`);
    stmt.bind(FEED_TAGS);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    if (!rows.length) return;
    // feedVenues is the authoritative list of series we still carry. The receiver prunes
    // feed rows outside it, so a series ending here also ends there — without it, prod
    // accumulated series the watcher had long dropped.
    const feedVenues = [...new Set(rows.map(r => r.venue))];
    // Where each venue is, as resolved here (resolveVenueCoords). Coordinates are not a
    // tournaments column, so SELECT * above does not carry them.
    const venueCoords = {};
    for (const [venue, c] of readVenueCoordsRows(new Set(feedVenues))) {
      if (c.lat != null) venueCoords[venue] = { lat: c.lat, lng: c.lng, region: c.region, source: c.source, detail: c.detail };
    }
    const res = await fetch(`${FEED_SYNC_BASE_URL}/api/tournaments/feed-sync/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tournaments: rows, feedVenues, venueCoords })
    });
    if (!res.ok) { console.log('[MTT feed] prod push failed:', res.status); return; }
    const result = await res.json();
    const prunedNote = result.pruned ? `, ${result.pruned} pruned` : '';
    // Production's own count of events listed twice (lib/feed-duplicates.js), so this box's log shows it.
    const dupNote = result.duplicates != null ? `, ${result.duplicates} listed twice` : '';
    console.log(`[MTT feed] → prod: ${result.inserted} new, ${result.updated} updated, ${result.skipped} skipped${prunedNote}${dupNote}`);
  } catch (err) {
    console.error('[MTT feed] prod push error:', err.message);
  }
}

// ── Backer-roster seam (dashboard → scheduler) ──
// The backer roster (names/stakes) is authored in the standalone dashboard now;
// our console_records 'backers' store froze at the 2026-08-09 cutover. Pull the
// current roster over HTTP (sync-protocol shape) and LWW-merge it, so /b/:token
// pages + the weekly digest see new/renamed backers.
//
// The roster is every backer's /b/ token, phone and email, so it is gated by a
// SERVER-ONLY ROSTER_TOKEN sent as `Authorization: Bearer <token>` — never in the
// URL, and never DASHBOARD_TOKEN, which is compiled into the iOS builds. Set on
// exactly two Render services (this one and the dashboard's) and NOT in the local
// pm2 ecosystem, so the Windows box does not mirror backer credentials. Runs at
// boot + hourly (:35); without ROSTER_TOKEN it self-disables and says so once.
const DASHBOARD_BASE_URL = process.env.DASHBOARD_BASE_URL || 'https://dashboard.futurega.me';
// A dashboard that accepts the connection and then goes quiet must not leave a
// pull hanging: the fetch (headers AND body) is abandoned after this long, the
// failure is logged, and the next :35 tick tries again. Env override is for tests.
const ROSTER_FETCH_TIMEOUT_MS = Number(process.env.ROSTER_FETCH_TIMEOUT_MS) > 0
  ? Number(process.env.ROSTER_FETCH_TIMEOUT_MS) : 30000;
let rosterOffLogged = false; // the "ROSTER_TOKEN not set" line is said once per boot, not hourly
let rosterPullHealthy = false; // log a good pull on the transition to healthy, not every hour
/* Move a backer's page from one token to another: every table that carries the link moves or none
 * does. The function lives in lib/backer-surface.js (tested there against a real database); this is
 * the roster sync's call into it. A rotation done in the dashboard arrives here as "same backer id,
 * different token", and now moves backers.public_token and the share audit trail with the three
 * tables it always moved. */
function rotateBackerToken(oldToken, newToken) {
  return backerSurface.rotateBackerToken(db, oldToken, newToken);
}

let rosterStoodDownLogged = false;
async function syncBackerRoster() {
  // After the money cutover (§11.4, cutover 'live') this app owns the roster: the sync stands down
  // and says so once per boot.
  if (standingLive.cutoverLive(db)) {
    if (!rosterStoodDownLogged) { rosterStoodDownLogged = true; console.log('[roster] the money cutover is live: the roster sync has stood down (this app owns the backers now)'); }
    return;
  }
  // Always the CURRENT value: ROSTER_TOKEN_PREVIOUS exists only on the dashboard,
  // for inbound checks, so a rotation always moves forward (same rule as
  // lib/dashboard-token.js). Trimmed because a pasted env value often carries a
  // trailing newline, which fetch would reject as an invalid header.
  const token = String(process.env.ROSTER_TOKEN || '').trim();
  if (!token) {
    /* Absent is "off", but silently off is how this seam has gone dead before
       (backer pages kept rendering a frozen roster and looked healthy), so say
       it. Once per boot: this runs hourly. DASHBOARD_TOKEN deliberately does NOT
       enable it any more. */
    if (!rosterOffLogged) {
      rosterOffLogged = true;
      console.warn('[roster] ROSTER_TOKEN is not set — backer roster sync is OFF (backer pages keep the roster they last synced). Set it on the production Render service; it is deliberately absent from the local pm2 ecosystem.');
    }
    return;
  }
  try {
    const res = await fetch(`${DASHBOARD_BASE_URL.replace(/\/+$/, '')}/api/roster`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(ROSTER_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const records = Array.isArray(body && body.records) ? body.records : [];
    if (!rosterPullHealthy) {
      rosterPullHealthy = true;
      console.log(`[roster] pull from the dashboard ok — ${records.length} record(s) offered`);
    }
    let changed = 0;
    let rotated = 0;
    for (const r of records) {
      if (!r || r.store !== 'backers' || typeof r.id !== 'string' || typeof r.updatedAt !== 'number') continue;

      /* The token this backer had BEFORE this record lands. The roster carries
         both the backer's stable id and their token, so a rotation performed in
         the dashboard arrives here as "same id, different token" — which is the
         only signal there is, and it is enough. Read before the upsert
         overwrites it. */
      const prevToken = (() => {
        const q = db.exec("SELECT data FROM console_records WHERE store = 'backers' AND id = ?", [r.id]);
        if (!q.length || !q[0].values.length) return null;
        try { return (JSON.parse(q[0].values[0][0]) || {}).token || null; } catch (_) { return null; }
      })();

      db.run(
        `INSERT INTO console_records (store, id, data, updated_at, deleted)
         VALUES ('backers', ?, ?, ?, 0)
         ON CONFLICT(store, id) DO UPDATE SET
           data = excluded.data, updated_at = excluded.updated_at, deleted = excluded.deleted
         WHERE excluded.updated_at >= console_records.updated_at`,
        [r.id, typeof r.data === 'string' ? r.data : null, r.updatedAt]
      );
      const applied = db.getRowsModified();
      changed += applied;

      /* Only when the write actually landed: a record rejected by the
         updated_at guard is older than what we hold, and its token is the one
         that was rotated AWAY from. Acting on it would rotate backwards. */
      if (applied > 0 && prevToken) {
        let nextToken = null;
        try { nextToken = (JSON.parse(r.data) || {}).token || null; } catch (_) { /* malformed */ }
        if (nextToken && nextToken !== prevToken) {
          const res = rotateBackerToken(prevToken, nextToken);
          if (res.ok) {
            rotated++;
            console.log(`[roster] backer ${r.id} token rotated — moved ${JSON.stringify(res.counts)}`);
          } else {
            console.error(`[roster] backer ${r.id} token changed but the re-key FAILED (${res.error}) — their page will show no history until this is resolved`);
          }
        }
      }
    }
    if (rotated) console.log(`[roster] ${rotated} backer token rotation(s) applied`);
    if (changed) {
      await saveDatabase();
      console.log(`[roster] backer roster synced from dashboard: ${changed} row(s) updated`);
    }
  } catch (err) {
    rosterPullHealthy = false;
    const why = err && err.name === 'TimeoutError' ? `timed out after ${ROSTER_FETCH_TIMEOUT_MS} ms` : (err && err.message);
    console.error('[roster] backer roster sync failed:', why);
  }
}

// ── Dashboard seam-#2 helpers ────────────────────────────────────────────────
// The dashboard itself lives at dashboard.futurega.me; the only surface left
// here is the token-gated upcoming-schedule feed (seam #2).

// The DASHBOARD_TOKEN check (lib/dashboard-token.js: shape gate, constant-time compare, and
// DASHBOARD_TOKEN_PREVIOUS during a rotation). Returns false — the caller 404s — on any mismatch,
// matching the backer routes' unguessable posture.
function dashboardTokenOk(token) {
  const res = checkDashboardToken(token);
  // Still accepted, but say so: the rotation is not finished while this fires.
  if (res.ok && res.via === 'previous') warnPreviousDashboardToken('an inbound dashboard request');
  return res.ok;
}

// ── Dashboard events: the user's upcoming SCHEDULED tournaments (his MTT picks) ──
// Same sql.js db holds tournaments/user_schedules/users alongside console_records.
// Resolve the owner by DASHBOARD_USER_ID or DASHBOARD_USER_EMAIL (default Ethan),
// join his picks, parse the mixed date formats (ISO + 'Month D, YYYY'), return the
// next N upcoming. Empty (never throws) if no user / no picks / no tables.
function dashboardUserId() {
  const envId = Number(process.env.DASHBOARD_USER_ID);
  if (Number.isFinite(envId) && envId >= 0) return envId;
  const who = process.env.DASHBOARD_USER_EMAIL || 'ethanibennett@gmail.com';
  try {
    const s = db.prepare('SELECT id FROM users WHERE email = ? OR username = ? LIMIT 1');
    s.bind([who, who]);
    let id = null;
    if (s.step()) id = s.getAsObject().id;
    s.free();
    return id == null ? null : Number(id);
  } catch (_) { return null; }
}
// Local (not UTC) YYYY-MM-DD. computeDashboardEvents below has called this since
// it was written, but the definition left with the console extraction - so every
// request to /api/schedule/:token/upcoming threw ReferenceError and returned 500.
// The dashboard's refreshDepartures() swallows that and serves [] forever, which
// is why the departures board looked like an empty calendar rather than a fault.
// Must stay LOCAL-date: it is compared against tournament dates entered as local
// days, and a UTC version shifts every evening event a day early.
function dashLocalDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function computeDashboardEvents(now = new Date(), limit = 6) {
  const uid = dashboardUserId();
  if (uid == null) return [];
  const rows = [];
  try {
    const s = db.prepare(
      'SELECT t.date AS date, t.event_name AS event, t.buyin AS buyin, t.game_variant AS variant, us.is_anchor AS anchor ' +
      'FROM user_schedules us JOIN tournaments t ON t.id = us.tournament_id WHERE us.user_id = ?'
    );
    s.bind([uid]);
    while (s.step()) rows.push(s.getAsObject());
    s.free();
  } catch (_) { return []; }
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const today = new Date(dashLocalDate(now) + 'T00:00:00').getTime();
  const parse = (d) => {
    if (!d) return null;
    const str = String(d);
    const iso = /^\d{4}-\d{2}-\d{2}/.test(str);
    const dt = new Date(iso ? str.slice(0, 10) + 'T00:00:00' : str);
    return Number.isNaN(dt.getTime()) ? null : dt;
  };
  const out = [];
  for (const r of rows) {
    const dt = parse(r.date);
    if (!dt) continue;
    const daysAway = Math.round((new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime() - today) / 86400000);
    if (daysAway < 0) continue;
    out.push({
      dateISO: dashLocalDate(dt),
      dateLabel: MON[dt.getMonth()] + ' ' + dt.getDate(),
      weekday: WD[dt.getDay()],
      daysAway,
      event: String(r.event || ''),
      buyin: Number(r.buyin) || 0,
      variant: String(r.variant || ''),
      anchor: !!r.anchor,
    });
  }
  out.sort((a, b) => a.daysAway - b.daysAway || a.event.localeCompare(b.event));
  return out.slice(0, limit);
}


// A backer is messaged (web push, SMS, the weekly email) only where delivery is on: Render, or
// BACKER_DELIVERY=1. So the local pm2 box can never reach a backer, whatever it holds in its
// database. The gate sits IN the senders, not at their callers, so no path (the notify relay, the
// delivery sweep, the digest) can forget it. lib/backer-surface.js deliveryDecision.
async function sendBackerPush(token, title, body, url) {
  let sent = 0, subs = 0, changed = false;
  if (!backerSurface.deliveryOn()) return { sent, subs, changed, off: true };
  if (!process.env.VAPID_PUBLIC_KEY) return { sent, subs, changed };
  const list = [];
  const s = db.prepare('SELECT endpoint, keys_p256dh, keys_auth FROM backer_push_subs WHERE token = ?');
  s.bind([token]); while (s.step()) list.push(s.getAsObject()); s.free();
  subs = list.length;
  if (!subs) return { sent, subs, changed };
  const payload = JSON.stringify({ title, body, url, tag: 'action' });
  for (const sub of list) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.keys_p256dh, auth: sub.keys_auth } },
        payload
      );
      sent++;
    } catch (err) {
      if (err.statusCode === 410 || err.statusCode === 404) {
        db.run('DELETE FROM backer_push_subs WHERE endpoint = ?', [sub.endpoint]);
        changed = true;
      } else {
        console.error('Backer push send error:', err.statusCode || err.message);
      }
    }
  }
  return { sent, subs, changed };
}
// Generic console email via the existing SMTP transporter (password resets use
// the same one). Returns true on send, false if SMTP isn't configured.
async function sendConsoleEmail(to, subject, html) {
  if (!mailTransporter) {
    console.log('[console] email skipped (SMTP unconfigured):', to, '·', subject);
    return false;
  }
  try {
    await mailTransporter.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject, html });
    return true;
  } catch (err) {
    console.error('Console email error:', err.message);
    return false;
  }
}

// Per-session backer text via Twilio's REST API (no SDK dependency). Inert
// until TWILIO_* env vars are set — returns 'unconfigured' so the UI can say so.
async function sendBackerSms(phone, body) {
  if (!backerSurface.deliveryOn()) return 'off';
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM || process.env.TWILIO_FROM_NUMBER;
  if (!sid || !token || !from) return 'unconfigured';
  if (typeof fetch !== 'function') return 'error';
  try {
    const params = new URLSearchParams({ To: phone, From: from, Body: body });
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });
    if (!res.ok) {
      console.error('Twilio SMS failed:', res.status);
      return 'error';
    }
    return 'sent';
  } catch (err) {
    console.error('Twilio SMS error:', err.message);
    return 'error';
  }
}

// The delivery sweep (docs/bankroll-merge.md §6.7): tells a backer about a posted share a couple of
// minutes after the owner's Notify tap, once. Scheduled only where delivery is on, and idle until a
// later phase posts 'ledger' events with posting switched on; the dashboard-era relay above delivers
// its own shares inline and the sweep never takes them (lib/backer-surface.js sweep).
let backerSweepRunning = false;
async function runBackerSweep() {
  if (backerSweepRunning) return;
  backerSweepRunning = true;
  try {
    const r = await backerSurface.sweep(db, {
      saveDatabase,
      deliver: async ({ event, backer, messages }) => {
        await sendBackerPush(event.token, messages.title, messages.body, `/b/${event.token}`);
        if (backer && backer.notify_sms && backer.phone) await sendBackerSms(backer.phone, messages.sms);
      },
    });
    if (r.delivered || r.failed) console.log(`[backers] sweep: ${r.delivered} delivered, ${r.failed} failed`);
  } catch (err) {
    console.error('[backers] sweep error:', err && err.message);
  } finally { backerSweepRunning = false; }
}

// Weekly email digest for backers who take one: the past 7 days of their recorded sessions + their
// running total. Built by lib/backer-surface.js weeklyDigests, from the roster in console_records
// (the default) or, under BACKER_PAGE_SOURCE=sql, from the backers table with console_records as
// the fallback. Sent only where delivery is on (see sendBackerPush).
async function sendBackerWeeklyDigests() {
  try {
    await backerSurface.sendWeeklyDigests(db, { sendEmail: sendConsoleEmail });
  } catch (err) {
    console.error('Backer weekly digest error:', err);
  }
}

// ── Schedule Parser: extract tournament data from PDF/image via Claude Vision ──
const scheduleUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
// The models the schedule parser and the Table Scanner call (the quick add sets its own, lib/quick-add.js).
const VISION_MODEL_ACCURATE = 'claude-sonnet-4-20250514'; // a schedule's verbatim transcription (pass 1)
const VISION_MODEL_FAST = 'claude-haiku-4-5-20251001';    // structuring into JSON (pass 2, page text), the Table Scanner

// ── Shared schedule parsing helpers ──
function getSchedulePrompts() {
  // Pass 1: verbatim transcription
  const TRANSCRIBE_PROMPT = `Transcribe every tournament event row from this poker schedule into a plain text table. Read EXACTLY what is printed — do not interpret, rephrase, or add anything.

For each event row, output one line in this pipe-delimited format:
DATE | TIME | EVENT# | EVENT NAME (exactly as printed) | BUY-IN | STARTING CHIPS | LEVELS | GUARANTEE | RE-ENTRY | LATE REG | TABLE SIZE

Rules:
- Copy text EXACTLY as it appears. If it says "HOSE", write "HOSE" — not "HORSE". Count letters carefully.
- If a field is not shown, write "—" (em dash)
- Include EVERY event row — do not skip any, including satellites, Day 2s, and finals
- Preserve the exact event name as printed on the schedule
- For dates, use the format shown on the schedule
- For buy-ins, include the dollar amount as shown
- Also output the venue/series name from the document header on the FIRST line, prefixed with "VENUE:"
- IMPORTANT: The WSOP has many different venues. "WSOP" alone is NOT a venue name.
  Look for the specific location: e.g. "WSOP Circuit Harrah's Cherokee", "WSOP Circuit Choctaw",
  "WSOP Circuit Thunder Valley", "Horseshoe/Paris Las Vegas", "WSOP Europe", etc.
  Always include the specific casino/location name, not just "WSOP".

Example:
VENUE: Borgata Summer Poker Open
Jun 3 | 11:00 AM | 1 | No-Limit Hold'em Deepstack | $600 | 30,000 | 30 min | $200,000 GTD | Unlimited | Level 10 | —
Jun 3 | 7:00 PM | 2 | Pot-Limit Omaha | $1,100 | 50,000 | 40 min | — | Freezeout | — | 8-Max`;

  // Pass 2: structure into JSON
  const STRUCTURE_PROMPT = `Convert this raw transcription of a poker tournament schedule into a JSON array. The transcription was copied verbatim from a schedule document.

For each event line, output a JSON object with these fields:
- "date": normalize to "Month DD, YYYY" (assume 2026 if no year). e.g. "June 15, 2026"
- "time": normalize to "H:MM AM/PM". e.g. "11:00 AM"
- "buyin": integer dollars (just the number, no $). e.g. 600
- "venue": from the VENUE: line. Must be specific — include the casino/location name.
    WSOP Circuit stops should be the casino name (e.g. "Harrah's Cherokee", "Choctaw Casino", "Thunder Valley", "Horseshoe Tunica").
    The main WSOP summer series is at "Horseshoe / Paris Las Vegas".
- "game_variant": Map the event name to ONE of these codes:
    NLH, PLO, PLO8, O8, "Limit Hold'em", "Big O", "7-Card Stud", "Stud 8", Razz,
    HORSE, HOSE, TORSE, "2-7 Triple Draw", "NL 2-7 Single Draw", Badugi,
    "Dealer's Choice", Mixed, "9-Game Mix", "8-Game Mix", "Mixed Triple Draw",
    OE, TOE, "5-Card PLO", "Big Bet Dealer's Choice", "PLO/NLH Mix", "Mixed PLO", "10-Game Mix"
  RULES:
    • Default to NLH unless the name EXPLICITLY says otherwise
    • "No-Limit Hold'em" / "NLHE" / "Hold'em" → NLH
    • "Pot-Limit Omaha" → PLO
    • "Omaha Hi-Lo" / "Omaha H/L" / "Omaha 8" / "O/8" → PLO8 (this is NOT "O8" — O8 is limit)
    • "HOSE" → "HOSE" (4 games — NOT HORSE)
    • "HORSE" → "HORSE" (5 games)
    • Words like Championship, Classic, Open, Hybrid, Kickoff, Closer, Frenzy, Monster Stack, Survivor, Bounty, C-Note, Mystery describe FORMAT — they do NOT indicate a variant. Default to NLH.
    • "Hybrid" means online-to-live format — it is NLH, NOT Mixed
- "event_name": Build from ONLY what is printed on the schedule — NEVER invent words:
    • Prepend variant abbreviation (NLH, PLO, etc.) to ALL events including demographic events (Seniors, Ladies, Kings & Queens). ONLY exception: pure Satellites keep their original naming without variant prefix.
    • Strip: buy-in amounts, GTD amounts, re-entry policy, variant text (since it's in the prefix)
    • After stripping, use ONLY the remaining descriptive words from the original text
    • If no descriptive words remain after stripping, the name is JUST the variant prefix (e.g. "NLH")
    • NEVER add words like "Championship", "Classic", "Open", "Tournament" unless they appear in the original text
    • Multi-flight → append "Flight A", "Flight B" (parse "1A" as Flight A, "1B" as Flight B, etc.)
    • Continuation days → append "Day 2", "Day 3"
    • Final tables → append "Final"
    Examples:
      "$600 No Limit Hold'em 1A $150K GTD (2Day)" → "NLH Flight A" (event_number: "1")
      "$400 PLO 8-Max" → "PLO 8-Max"
      "$1,100 NLH Monster Stack" → "NLH Monster Stack"
      "$300 Seniors No Limit Hold'em" → "NLH Seniors"
      "$500 Ladies PLO" → "PLO Ladies"
      "$2,200 NLH Championship" → "NLH Championship" (Championship IS in the original text)
- "event_number": as shown, or null
- "starting_chips": integer, or null
- "level_duration": minutes as string (e.g. "30", "40", "20,30"), or null
- "guarantee": integer dollars, or null
- "reentry": policy text (e.g. "Unlimited", "1", "Freezeout"), or null
- "late_reg": as shown, or null
- "is_satellite": true if the event is a satellite/qualifier. Detection clues:
    • Name contains: Satellite, Qualifier, Mega, Super Satellite, Win Your Way, Big 4, Big 5, "Seat"
    • Very low buy-in relative to the series (e.g. $65-$200 when most events are $300+)
    • Guarantees a "seat" or "entry" to another event rather than a cash prize
    • Even if not explicitly labeled, a $65 "Win Your Way" or $100 event in a $400+ series is almost certainly a satellite
- "target_event": what the satellite feeds into (e.g. "Main Event", "Event 15"), or null
- "is_multi_flight": true if multi-flight (Day 1A, 1B, etc.)
- "flight_letter": "A", "B", "C", or null
- "is_restart": true if this is a continuation day (Day 2, Day 3, Final Table, Final Day). Detection clues:
    • Name contains: Day 2, Day 3, Final, Final Table, Final Day
    • No buy-in listed (or $0) — players already paid on Day 1
    • Set buyin to 0 for all restarts
- "parent_event": for restarts, the parent event number or name, or null
- "category": ALWAYS set to "side". The server determines this automatically.
- "table_size": "9-max", "8-max", "6-max", "heads-up", or null
- "bounty_amount": integer bounty if knockout/bounty event, or null

Return ONLY a JSON array. No markdown, no code fences, no explanation.`;

  return { TRANSCRIBE_PROMPT, STRUCTURE_PROMPT };
}

function repairTruncatedJsonArray(str) {
  try { return JSON.parse(str); } catch (_) {}
  let s = str.trim();
  if (!s.startsWith('[')) return null;
  const quickRepairs = [s + ']', s + '}]', s + '"}]', s + 'null}]', s + '"null"}]'];
  for (const attempt of quickRepairs) { try { return JSON.parse(attempt); } catch (_) {} }
  let lastSafeEnd = -1, depth = 0, inString = false, escape = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (escape) { escape = false; continue; }
    if (ch === '\\' && inString) { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 1 && ch === '}') {
        let j = i + 1;
        while (j < s.length && ' \n\r\t'.includes(s[j])) j++;
        if (j >= s.length || s[j] === ',' || s[j] === ']') lastSafeEnd = (s[j] === ',') ? j : i;
      }
    }
  }
  if (lastSafeEnd > 0) {
    const trimmed = s.slice(0, lastSafeEnd + 1).replace(/,\s*$/, '') + ']';
    try { const p = JSON.parse(trimmed); console.log(`[ParseSchedule] Repair: recovered ${p.length} events`); return p; } catch (_) {}
  }
  const lco = s.lastIndexOf('},');
  if (lco > 0) { try { return JSON.parse(s.slice(0, lco + 1) + ']'); } catch (_) {} }
  const lo = s.lastIndexOf('}');
  if (lo > 0) { try { return JSON.parse(s.slice(0, lo + 1) + ']'); } catch (_) {} }
  return null;
}

function extractJsonArray(text) {
  let json = text;
  if (json.includes('```')) json = json.replace(/```(?:json)?\s*/gi, '').replace(/```/g, '').trim();
  if (!json.startsWith('[')) { const idx = json.indexOf('['); if (idx >= 0) json = json.slice(idx); }
  try { return JSON.parse(json); } catch (e) {
    console.warn(`[ParseSchedule] Direct parse failed (${e.message}), repairing...`);
    const repaired = repairTruncatedJsonArray(json);
    if (repaired) return repaired;
    console.error(`[ParseSchedule] Unrepairable JSON, first 300: ${json.slice(0, 300).replace(/\n/g, '\\n')}`);
    return null;
  }
}

async function runTwoPassExtraction(client, visionContent, pageErrors) {
  const { TRANSCRIBE_PROMPT, STRUCTURE_PROMPT } = getSchedulePrompts();
  const allEvents = [];

  // Pass 1: Verbatim transcription (Sonnet for accuracy)
  // Use continuation loop to handle long schedules that exceed token limits
  console.log(`[ParseSchedule] Pass 1: Transcribing with Sonnet...`);
  visionContent.push({ type: 'text', text: TRANSCRIBE_PROMPT });

  let transcription = '';
  let pass1Messages = [{ role: 'user', content: visionContent }];
  let pass1Attempts = 0;
  const MAX_CONTINUATIONS = 3;

  while (pass1Attempts < MAX_CONTINUATIONS) {
    pass1Attempts++;
    const pass1 = await client.messages.create({
      model: VISION_MODEL_ACCURATE,
      max_tokens: 32768,
      messages: pass1Messages,
    });

    const chunk = pass1.content[0]?.text?.trim() || '';
    transcription += (transcription ? '\n' : '') + chunk;
    console.log(`[ParseSchedule] Pass 1 chunk ${pass1Attempts}: ${chunk.length} chars, stop: ${pass1.stop_reason}`);

    if (pass1.stop_reason !== 'max_tokens') break;

    // Continue from where it left off
    console.log(`[ParseSchedule] Pass 1 truncated, requesting continuation...`);
    pass1Messages = [
      ...pass1Messages,
      { role: 'assistant', content: chunk },
      { role: 'user', content: 'Continue transcribing from where you left off. Do not repeat any events already listed above.' },
    ];
  }

  console.log(`[ParseSchedule] Pass 1 done: ${transcription.length} chars, ${transcription.split('\n').length} lines (${pass1Attempts} chunk${pass1Attempts > 1 ? 's' : ''})`);
  console.log(`[ParseSchedule] Transcription preview: ${transcription.slice(0, 300).replace(/\n/g, '\\n')}`);
  console.log(`[ParseSchedule] Transcription tail: ${transcription.slice(-200).replace(/\n/g, '\\n')}`);

  if (!transcription || transcription.length < 20) {
    pageErrors.push({ page: 1, error: 'Could not read any text from the document' });
    return allEvents;
  }

  // Pass 2: Structure into JSON (Haiku for speed)
  // Also uses continuation loop for large event lists
  console.log(`[ParseSchedule] Pass 2: Structuring into JSON...`);
  let fullJsonText = '[';
  let pass2Messages = [
    { role: 'user', content: `Here is the raw transcription of a poker tournament schedule:\n\n${transcription}\n\n${STRUCTURE_PROMPT}` },
    { role: 'assistant', content: '[' },
  ];
  let pass2Attempts = 0;

  while (pass2Attempts < MAX_CONTINUATIONS) {
    pass2Attempts++;
    const pass2 = await client.messages.create({
      model: VISION_MODEL_FAST,
      max_tokens: 32768,
      messages: pass2Messages,
    });

    const chunk = pass2.content[0]?.text?.trim() || '';
    fullJsonText += chunk;
    console.log(`[ParseSchedule] Pass 2 chunk ${pass2Attempts}: ${chunk.length} chars, stop: ${pass2.stop_reason}`);

    if (pass2.stop_reason !== 'max_tokens') break;

    // Continue — feed back the accumulated JSON and ask for more
    console.log(`[ParseSchedule] Pass 2 truncated, requesting continuation...`);
    pass2Messages = [
      { role: 'user', content: `Here is the raw transcription of a poker tournament schedule:\n\n${transcription}\n\n${STRUCTURE_PROMPT}` },
      { role: 'assistant', content: fullJsonText },
      { role: 'user', content: 'The JSON array was cut off. Continue the JSON array from EXACTLY where it stopped. Do not repeat any events. Start your response with the next comma or closing bracket.' },
      { role: 'assistant', content: ',' },
    ];
    fullJsonText += ',';
  }

  console.log(`[ParseSchedule] Pass 2 done: ${fullJsonText.length} chars (${pass2Attempts} chunk${pass2Attempts > 1 ? 's' : ''})`);

  const events = extractJsonArray(fullJsonText);
  if (events && Array.isArray(events)) {
    for (const ev of events) allEvents.push(ev);
    console.log(`[ParseSchedule] Extracted ${events.length} events`);
    if (pass2Attempts >= MAX_CONTINUATIONS) pageErrors.push({ page: 1, error: 'Schedule was very long — some events at the end may be missing' });
  } else {
    pageErrors.push({ page: 1, error: 'Failed to parse structured response — try again' });
  }

  return allEvents;
}

function postProcessEvents(allEvents, userVenue) {
  const processed = [];
  const warnings = [];

  const KNOWN_VENUES_MAP = {
    'WYNN': 'Wynn Las Vegas', 'ENCORE': 'Wynn Las Vegas',
    'VENETIAN': 'Venetian', 'PALAZZO': 'Venetian',
    'ARIA': 'Aria', 'BELLAGIO': 'Bellagio',
    'RESORTS WORLD': 'Resorts World',
    'GOLDEN NUGGET': 'Golden Nugget',
    'SOUTH POINT': 'South Point',
    'ORLEANS': 'Orleans',
    'HORSESHOE': 'Horseshoe / Paris Las Vegas',
    'PARIS': 'Horseshoe / Paris Las Vegas',
    'MGM NATIONAL HARBOR': 'MGM National Harbor',
    'MGM GRAND': 'MGM Grand',
    'SEMINOLE': 'Seminole Hard Rock',
    'HARD ROCK': 'Seminole Hard Rock',
    'BORGATA': 'Borgata',
    'FOXWOODS': 'Foxwoods',
    'THUNDER VALLEY': 'Thunder Valley',
    'CAESARS': 'Caesars Palace',
    'TURNING STONE': 'Turning Stone Casino',
    'TEXAS CARD HOUSE': 'Texas Card House',
    'LODGE': 'Lodge Poker Club',
    'BESTBET': 'bestbet Jacksonville', "BALLY'S": "Bally's Lake Tahoe",
    'CHEROKEE': 'WSOPC Cherokee', "HARRAH'S CHEROKEE": 'WSOPC Cherokee',
    'WSOPC CHEROKEE': 'WSOPC Cherokee',
    'CHOCTAW': 'Choctaw Casino', 'WSOPC CHOCTAW': 'Choctaw Casino',
    'TUNICA': 'Horseshoe Tunica',
  };

  for (const ev of allEvents) {
    const w = [];
    if (!ev.date) w.push('Missing date');
    if (!ev.time) w.push('Missing time');
    if (ev.buyin == null && !ev.is_restart) w.push('Missing buyin');
    if (!ev.game_variant) { ev.game_variant = 'NLH'; w.push('Defaulted game variant to NLH'); }
    if (!ev.event_name) w.push('Missing event name');
    if (!ev.date && !ev.time && ev.buyin == null) continue;

    if (userVenue) {
      ev.venue = userVenue;
    } else if (ev.venue) {
      const upper = ev.venue.toUpperCase();
      let matched = false;
      for (const [key, val] of Object.entries(KNOWN_VENUES_MAP)) {
        if (upper.includes(key)) { ev.venue = val; matched = true; break; }
      }
      if (!matched) w.push(`Unknown venue: ${ev.venue}`);
    } else {
      w.push('No venue detected');
    }

    if (ev.game_variant === 'Mixed' && ev.event_name && /\bhybrid\b/i.test(ev.event_name)) {
      ev.game_variant = 'NLH';
    }

    if (ev.event_name) {
      ev.event_name = ev.event_name
        .replace(/\b(Omaha\s*(?:Hi[\s/-]*Lo|H[\s/-]*L|8(?:-or-better)?|High[\s/-]*Low))\b/gi, '')
        .replace(/\bPot[\s-]*Limit\s+Omaha\b/gi, '')
        .replace(/\bNo[\s-]*Limit\s+Hold'?e?m\b/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }

    if (ev.event_name) {
      const isSatellite = ev.is_satellite ||
        /\b(Satellite)\b/i.test(ev.event_name);
      ev.event_name = normalizeEventName(ev.event_name, isSatellite ? null : ev.game_variant);
    }

    if (ev.buyin != null) ev.buyin = parseInt(String(ev.buyin).replace(/[$,]/g, '')) || 0;
    if (ev.is_restart) ev.buyin = 0;
    if (ev.guarantee != null) ev.guarantee = parseInt(String(ev.guarantee).replace(/[$,]/g, '')) || null;
    if (ev.starting_chips != null) ev.starting_chips = parseInt(String(ev.starting_chips).replace(/[,]/g, '')) || null;
    if (ev.bounty_amount != null) ev.bounty_amount = parseInt(String(ev.bounty_amount).replace(/[$,]/g, '')) || null;
    if (ev.reentry) ev.reentry = normalizeReentry(ev.reentry);

    // Generate stable_id so it persists across re-imports
    if (!ev.stable_id && ev.venue && ev.date) {
      ev.stable_id = generateStableId(ev.venue, ev.event_number || '', ev.event_name || '', ev.date, ev.time, ev.buyin);
    }

    ev._warnings = w;
    if (w.length > 0) warnings.push({ event: ev.event_name || '(unnamed)', warnings: w });
    processed.push(ev);
  }

  // Deduplicate
  const seen = new Set();
  const deduplicated = [];
  for (const ev of processed) {
    const key = `${ev.date}|${ev.time}|${ev.buyin}|${ev.venue}|${(ev.event_name || '').slice(0, 30)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduplicated.push(ev);
  }

  // ── Category detection: "primary" vs "side" ──
  // primary = numbered events in the series schedule (the events you plan your trip around)
  // side = unnumbered dailies, turbos, extras
  // Satellites are already flagged with is_satellite — they get "side"
  for (const ev of deduplicated) {
    if (ev.is_satellite) {
      ev.category = 'side';
    } else if (ev.is_restart) {
      // Restarts inherit their parent's category — default to primary since
      // Day 2/3/Final are continuations of numbered events
      ev.category = 'primary';
    } else if (ev.event_number && ev.event_number.trim()) {
      // Has an event number → part of the primary series schedule
      ev.category = 'primary';
    } else {
      // No event number → side event (daily, turbo, etc.)
      ev.category = 'side';
    }
  }

  return { deduplicated, warnings };
}

// ── Quick-add hand histories (lib/quick-add.js) ── BEGIN ──────────────────────
// POST /api/quick-add/parse  { text, source, hints? } -> { hand, notes }
// POST /api/quick-add/answer { hand, gap, answer }    -> { hand, applied, notes }
// Admins only and rate-limited per user (every parse is a paid API call); 503 without
// ANTHROPIC_API_KEY. Models: QUICK_ADD_PARSE_MODEL / QUICK_ADD_ANSWER_MODEL override
// the defaults. Contract: docs/quick-add-contract.md.
{
  const { createQuickAddRouter, parseHand, validateParseBody } = require('./lib/quick-add');
  let quickAddClient = null, quickAddKey = null;
  const quickAddAdmin = (user) => APP_ADMIN_USERNAMES.has(String((user && user.username) || '').toLowerCase()) && !user.isGuest;
  const quickAddClientFor = () => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return null;
    if (apiKey !== quickAddKey) { quickAddClient = new Anthropic({ apiKey, timeout: 90000, maxRetries: 1 }); quickAddKey = apiKey; }
    return quickAddClient;
  };
  // getDb + saveDatabase: the parse log (lib/quick-add/learn.js), GET /api/quick-add/log for admins.
  app.use('/api/quick-add', createQuickAddRouter({ authenticateToken, isAdmin: quickAddAdmin, getClient: quickAddClientFor, getDb: () => db, saveDatabase }));
  // Hands said on the Apple Watch (lib/watch.js): pairing, the Watch's hands, and the phone's inbox.
  require('./lib/watch').mountRoutes(app, {
    getDb: () => db, saveDatabase, authenticateToken, requireRegistered,
    isAdmin: quickAddAdmin, getClient: quickAddClientFor, parseHand, validateParseBody,
    // The Watch at the table (bankroll catalogue 31): its cash routes go through the app's own, as their player.
    port: PORT,
    signToken: (payload, opts) => jwt.sign({ ...payload, tv: tokenVersionOf(payload.id) || 0 }, JWT_SECRET, opts),
  });
}
// ── Quick-add hand histories ── END ────────────────────────────────────────────

// ── Parse schedule from file upload ──
app.post('/api/parse-schedule', authenticateToken, requireRegistered, requireEventEditor, scheduleUpload.array('file', 20), async (req, res) => {
  const files = req.files || (req.file ? [req.file] : []);
  if (files.length === 0) return res.status(400).json({ error: 'No files provided' });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'ANTHROPIC_API_KEY not configured on server' });

  const userVenue = req.body?.venue || '';

  try {
    const client = new Anthropic({ apiKey, timeout: 180000 });

    const visionContent = [];
    const sourceNames = [];
    for (const file of files) {
      const mime = file.mimetype || '';
      const isImage = mime.startsWith('image/');
      const isPdf = mime === 'application/pdf' || file.originalname.toLowerCase().endsWith('.pdf');

      if (!isImage && !isPdf) {
        console.log(`[ParseSchedule] Skipping unsupported file: ${file.originalname} (${mime})`);
        continue;
      }

      console.log(`[ParseSchedule] Processing ${(file.size / 1024).toFixed(0)}KB ${isPdf ? 'PDF' : 'image'} (${mime}): ${file.originalname}`);
      sourceNames.push(file.originalname);

      const base64 = file.buffer.toString('base64');
      if (isPdf) {
        visionContent.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64 } });
      } else {
        visionContent.push({ type: 'image', source: { type: 'base64', media_type: mime, data: base64 } });
      }
    }

    if (visionContent.length === 0) {
      return res.status(400).json({ error: 'No valid PDF or image files found' });
    }

    const pageErrors = [];
    const allEvents = await runTwoPassExtraction(client, visionContent, pageErrors);
    const { deduplicated, warnings } = postProcessEvents(allEvents, userVenue);

    console.log(`[ParseSchedule] Total: ${allEvents.length} raw -> ${deduplicated.length} deduplicated events from ${visionContent.length} file(s)`);

    // Archive uploaded files
    const detectedVenue = deduplicated.length > 0 ? deduplicated[0].venue : (userVenue || 'unknown');
    for (const file of files) {
      archiveScheduleDoc(detectedVenue, file.originalname, file.buffer);
    }

    res.json({
      events: deduplicated,
      pageCount: visionContent.length,
      rawCount: allEvents.length,
      eventCount: deduplicated.length,
      warnings,
      pageErrors,
      sourceFile: sourceNames.join(', '),
      detectedVenue: deduplicated.length > 0 ? deduplicated[0].venue : null,
    });
  } catch (err) {
    console.error('[ParseSchedule] Error:', err.message);
    res.status(err.status || 500).json({ error: `Schedule parsing failed: ${err.message}` });
  }
});

// ── Parse schedule from URL ──
app.post('/api/parse-schedule-url', authenticateToken, requireRegistered, requireEventEditor, async (req, res) => {
  const { url, venue } = req.body || {};
  if (!url) return res.status(400).json({ error: 'No URL provided' });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'ANTHROPIC_API_KEY not configured on server' });

  // Try to detect venue from URL if user didn't specify one
  let userVenue = venue || '';
  if (!userVenue) {
    const urlLower = url.toLowerCase();

    // WSOP Circuit stops — check these BEFORE the generic 'wsop' match
    // wsop.com hosts schedules for many venues across the circuit
    const WSOPC_URL_STOPS = {
      'cherokee': 'WSOPC Cherokee',
      'harrahs-cherokee': 'WSOPC Cherokee',
      'choctaw': 'Choctaw Casino',
      'thunder-valley': 'Thunder Valley',
      'thundervalley': 'Thunder Valley',
      'turning-stone': 'Turning Stone Casino',
      'turningstone': 'Turning Stone Casino',
      'horseshoe-tunica': 'Horseshoe Tunica',
      'tunica': 'Horseshoe Tunica',
      'lake-tahoe': "Bally's Lake Tahoe",
      'ballys': "Bally's Lake Tahoe",
      'bestbet': 'bestbet Jacksonville',
      'lodge': 'Lodge Poker Club',
      'seminole': 'Seminole Hard Rock',
      'hard-rock': 'Seminole Hard Rock',
      'hardrock': 'Seminole Hard Rock',
      'foxwoods': 'Foxwoods',
      'borgata': 'Borgata',
      'mgm-national-harbor': 'MGM National Harbor',
      'mgmnationalharbor': 'MGM National Harbor',
      'horseshoe-las-vegas': 'Horseshoe / Paris Las Vegas',
      'paris-las-vegas': 'Horseshoe / Paris Las Vegas',
    };

    const URL_VENUE_MAP = {
      'venetian': 'Venetian', 'palazzo': 'Venetian',
      'borgata': 'Borgata',
      'wynn': 'Wynn Las Vegas', 'encore': 'Wynn Las Vegas',
      'aria': 'Aria', 'bellagio': 'Bellagio',
      'resortsworld': 'Resorts World', 'resorts-world': 'Resorts World', 'rwlasvegas': 'Resorts World',
      'goldennugget': 'Golden Nugget', 'golden-nugget': 'Golden Nugget',
      'southpoint': 'South Point', 'south-point': 'South Point',
      'orleans': 'Orleans',
      'horseshoe': 'Horseshoe / Paris Las Vegas',
      'mgmnationalharbor': 'MGM National Harbor', 'mgm-national-harbor': 'MGM National Harbor',
      'mgmgrand': 'MGM Grand',
      'seminole': 'Seminole Hard Rock', 'hardrock': 'Seminole Hard Rock',
      'foxwoods': 'Foxwoods',
      'thundervalley': 'Thunder Valley', 'thunder-valley': 'Thunder Valley',
      'caesars': 'Caesars Palace',
      'turningstone': 'Turning Stone Casino', 'turning-stone': 'Turning Stone Casino',
      'texascardhouse': 'Texas Card House',
      'lodgepoker': 'Lodge Poker Club', 'thelodge': 'Lodge Poker Club',
      'bestbet': 'bestbet Jacksonville', 'ballys': "Bally's Lake Tahoe",
      'harrahs': 'WSOPC Cherokee', 'cherokee': 'WSOPC Cherokee',
      'choctaw': 'Choctaw Casino', 'tunica': 'Horseshoe Tunica',
    };

    // For wsop.com URLs, check circuit stop names in the path first
    if (urlLower.includes('wsop.com') || urlLower.includes('wsop.')) {
      for (const [key, val] of Object.entries(WSOPC_URL_STOPS)) {
        if (urlLower.includes(key)) { userVenue = val; break; }
      }
      // If no specific circuit stop found, DON'T default to Horseshoe/Paris —
      // let the AI detect the venue from the document content instead.
      // Only default to Horseshoe/Paris if the URL explicitly says so.
      if (!userVenue && (urlLower.includes('horseshoe') || urlLower.includes('paris-las-vegas'))) {
        userVenue = 'Horseshoe / Paris Las Vegas';
      }
      if (userVenue) console.log(`[ParseURL] Detected WSOP Circuit venue from URL: ${userVenue}`);
      else console.log(`[ParseURL] wsop.com URL but no specific venue detected — will use AI detection from content`);
    } else {
      for (const [key, val] of Object.entries(URL_VENUE_MAP)) {
        if (urlLower.includes(key)) { userVenue = val; break; }
      }
      if (userVenue) console.log(`[ParseURL] Detected venue from URL: ${userVenue}`);
    }
  }

  try {
    const client = new Anthropic({ apiKey, timeout: 180000 });
    console.log(`[ParseURL] Fetching ${url}`);

    const resp = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FutureGame/1.0)' },
      redirect: 'follow',
      signal: AbortSignal.timeout(30000),
    });
    if (!resp.ok) throw new Error(`Failed to fetch URL: HTTP ${resp.status}`);

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    const pageErrors = [];
    let allEvents = [];

    // Track fetched content for archiving
    const _urlArchiveBuffers = [];

    if (contentType.includes('application/pdf') || url.toLowerCase().endsWith('.pdf')) {
      // PDF — download and run through vision pipeline
      console.log(`[ParseURL] Detected PDF`);
      const buffer = Buffer.from(await resp.arrayBuffer());
      console.log(`[ParseURL] Downloaded ${(buffer.length / 1024).toFixed(0)}KB PDF`);
      _urlArchiveBuffers.push({ name: url.split('/').pop() || 'schedule.pdf', buffer });
      const visionContent = [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') } },
      ];
      allEvents = await runTwoPassExtraction(client, visionContent, pageErrors);

    } else if (contentType.includes('image/')) {
      // Image — download and run through vision pipeline
      const imgType = contentType.includes('png') ? 'image/png' : contentType.includes('webp') ? 'image/webp' : 'image/jpeg';
      console.log(`[ParseURL] Detected image (${imgType})`);
      const buffer = Buffer.from(await resp.arrayBuffer());
      console.log(`[ParseURL] Downloaded ${(buffer.length / 1024).toFixed(0)}KB image`);
      const ext = imgType.includes('png') ? '.png' : imgType.includes('webp') ? '.webp' : '.jpg';
      _urlArchiveBuffers.push({ name: (url.split('/').pop() || 'schedule') + ext, buffer });
      const visionContent = [
        { type: 'image', source: { type: 'base64', media_type: imgType, data: buffer.toString('base64') } },
      ];
      allEvents = await runTwoPassExtraction(client, visionContent, pageErrors);

    } else {
      // HTML web page — extract images and/or text
      console.log(`[ParseURL] Detected HTML page`);
      const html = await resp.text();
      // Archive the HTML snapshot
      const hostname = new URL(url).hostname.replace(/^www\./, '');
      _urlArchiveBuffers.push({ name: `${hostname}.html`, buffer: Buffer.from(html) });

      // ── Extract embedded images (tweets, social media posts, etc.) ──
      const imgRegex = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
      const ogImageMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
      const twitterImageMatch = html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
      const candidateUrls = new Set();

      // Add og:image and twitter:image (high priority for tweets)
      if (ogImageMatch) candidateUrls.add(ogImageMatch[1]);
      if (twitterImageMatch) candidateUrls.add(twitterImageMatch[1]);

      // Add img src URLs that look like schedule images (large images, not icons/avatars)
      let imgMatch;
      while ((imgMatch = imgRegex.exec(html)) !== null) {
        const src = imgMatch[1];
        // Skip tiny icons, avatars, tracking pixels, emojis
        if (/avatar|icon|emoji|pixel|logo|badge|button|\.svg/i.test(src)) continue;
        if (/width=["']?\d{1,2}['"px]/i.test(imgMatch[0])) continue; // tiny images
        candidateUrls.add(src);
      }

      // Resolve relative URLs
      const baseUrl = new URL(url);
      const resolvedUrls = [...candidateUrls].map(u => {
        try { return new URL(u, baseUrl).href; } catch { return null; }
      }).filter(Boolean);

      console.log(`[ParseURL] Found ${resolvedUrls.length} candidate image URLs`);

      // Download images and check if they're large enough to be schedule images
      const scheduleImages = [];
      for (const imgUrl of resolvedUrls.slice(0, 10)) { // cap at 10 to avoid abuse
        try {
          const imgResp = await fetch(imgUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FutureGame/1.0)' },
            redirect: 'follow',
            signal: AbortSignal.timeout(15000),
          });
          if (!imgResp.ok) continue;
          const imgCt = (imgResp.headers.get('content-type') || '').toLowerCase();
          if (!imgCt.includes('image/')) continue;
          const imgBuf = Buffer.from(await imgResp.arrayBuffer());
          // Skip small images (< 20KB — probably not a schedule)
          if (imgBuf.length < 20000) {
            console.log(`[ParseURL] Skipping small image (${(imgBuf.length / 1024).toFixed(0)}KB): ${imgUrl.slice(0, 80)}`);
            continue;
          }
          const imgType = imgCt.includes('png') ? 'image/png' : imgCt.includes('webp') ? 'image/webp' : 'image/jpeg';
          console.log(`[ParseURL] Downloaded schedule image (${(imgBuf.length / 1024).toFixed(0)}KB): ${imgUrl.slice(0, 80)}`);
          scheduleImages.push({ type: 'image', source: { type: 'base64', media_type: imgType, data: imgBuf.toString('base64') } });
        } catch (e) {
          console.log(`[ParseURL] Failed to download image: ${imgUrl.slice(0, 80)} — ${e.message}`);
        }
      }

      // If we found schedule images, run them through vision pipeline
      if (scheduleImages.length > 0) {
        console.log(`[ParseURL] Running ${scheduleImages.length} image(s) through vision pipeline`);
        allEvents = await runTwoPassExtraction(client, scheduleImages, pageErrors);
        if (allEvents.length > 0) {
          console.log(`[ParseURL] Vision extracted ${allEvents.length} events from images`);
        }
      }

      // If vision didn't find events (or no images), fall back to text extraction
      if (allEvents.length === 0) {
      // Try to extract just the schedule table(s) first — much cleaner than full page text
      const tables = html.match(/<table[^>]*>[\s\S]*?<\/table>/gi) || [];
      let relevantHtml = '';
      for (const table of tables) {
        const rows = (table.match(/<tr/gi) || []).length;
        // A schedule table typically has many rows with dollar amounts
        const hasDollarAmounts = (table.match(/\$\d/g) || []).length;
        if (rows > 10 && hasDollarAmounts > 5) {
          relevantHtml += table + '\n';
          console.log(`[ParseURL] Found schedule table: ${rows} rows, ${hasDollarAmounts} dollar amounts, ${table.length} chars`);
        }
      }

      // Fall back to full page text if no schedule tables found
      const sourceHtml = relevantHtml || html;
      const textContent = sourceHtml
        .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#?\w+;/g, '')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n/g, '\n')
        .trim();

      if (relevantHtml) {
        console.log(`[ParseURL] Extracted ${textContent.length} chars from schedule table(s) (full page was ${html.length} chars)`);
      }

      console.log(`[ParseURL] Extracted ${textContent.length} chars of text from HTML (raw HTML was ${html.length} chars)`);

      if (textContent.length < 50) {
        pageErrors.push({ page: 1, error: 'Could not extract meaningful text from the web page' });
      } else {
        const { STRUCTURE_PROMPT } = getSchedulePrompts();
        const venueHint = userVenue ? `\nIMPORTANT: The venue for ALL events is "${userVenue}". Set venue to "${userVenue}" for every event.\n` : '';

        // Estimate expected event count from text
        const estimatedEvents = (textContent.match(/\$\d[\d,]*\s+(?:No Limit|Pot.Limit|Limit|NL|PL|Hold|Omaha|PLO|Stud|Mixed|HORSE|HOSE|Bounty|Satellite|Mystery|Monster|Mega|Big|Seniors|Ladies)/gi) || []).length;
        console.log(`[ParseURL] Estimated ~${estimatedEvents} events in text`);

        // Split text into chunks of ~100 events worth for parallel processing
        // Each chunk fits in a single Haiku call (no slow continuation needed)
        const MAX_EVENTS_PER_CHUNK = 100;
        const textLines = textContent.split('\n');
        const textChunks = [];

        if (estimatedEvents > MAX_EVENTS_PER_CHUNK) {
          // Find date-line boundaries to split at
          const dateLineIndices = [];
          for (let i = 0; i < textLines.length; i++) {
            if (/(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),/.test(textLines[i])) {
              dateLineIndices.push(i);
            }
          }
          // Split roughly in half by date lines
          const numChunks = Math.ceil(estimatedEvents / MAX_EVENTS_PER_CHUNK);
          const datesPerChunk = Math.ceil(dateLineIndices.length / numChunks);
          for (let c = 0; c < numChunks; c++) {
            const startDateIdx = c * datesPerChunk;
            const endDateIdx = Math.min((c + 1) * datesPerChunk, dateLineIndices.length);
            if (startDateIdx >= dateLineIndices.length) break;
            const startLine = dateLineIndices[startDateIdx];
            const endLine = endDateIdx < dateLineIndices.length ? dateLineIndices[endDateIdx] : textLines.length;
            textChunks.push(textLines.slice(startLine, endLine).join('\n'));
          }
          console.log(`[ParseURL] Split into ${textChunks.length} chunks: ${textChunks.map(c => c.length + ' chars').join(', ')}`);
        } else {
          textChunks.push(textContent);
        }

        // Process all chunks in parallel
        const chunkPromises = textChunks.map((chunkText, ci) => {
          const chunkLabel = textChunks.length > 1 ? ` (part ${ci + 1} of ${textChunks.length})` : '';
          const chunkEventEst = Math.round(estimatedEvents / textChunks.length);
          console.log(`[ParseURL] Starting chunk ${ci + 1}/${textChunks.length} (~${chunkEventEst} events)...`);

          return (async () => {
            const prompt = `Here is a section of a poker tournament schedule from a web page${chunkLabel} (${url}):\n${venueHint}\nThis section contains approximately ${chunkEventEst} events. Extract ALL of them.\n\n${chunkText}\n\n${STRUCTURE_PROMPT}`;
            const pass = await client.messages.create({
              model: VISION_MODEL_FAST,
              max_tokens: 32768,
              messages: [
                { role: 'user', content: prompt },
                { role: 'assistant', content: '[' },
              ],
            });
            const raw = '[' + (pass.content[0]?.text?.trim() || '');
            console.log(`[ParseURL] Chunk ${ci + 1}: ${raw.length} chars, stop: ${pass.stop_reason}`);
            return { ci, raw, truncated: pass.stop_reason === 'max_tokens' };
          })();
        });

        const chunkResults = await Promise.all(chunkPromises);

        for (const { ci, raw, truncated } of chunkResults) {
          const events = extractJsonArray(raw);
          if (events && Array.isArray(events)) {
            for (const ev of events) allEvents.push(ev);
            console.log(`[ParseURL] Chunk ${ci + 1}: extracted ${events.length} events`);
            if (truncated) pageErrors.push({ page: ci + 1, error: `Chunk ${ci + 1} was truncated — some events may be missing` });
          } else {
            pageErrors.push({ page: ci + 1, error: `Failed to parse events from chunk ${ci + 1}` });
          }
        }

        console.log(`[ParseURL] Total extracted: ${allEvents.length} events (expected ~${estimatedEvents})`);
        if (allEvents.length < estimatedEvents * 0.8) {
          pageErrors.push({ page: 0, error: `Found ${allEvents.length} events but expected ~${estimatedEvents} — some may be missing` });
        }
      }
      } // end if (allEvents.length === 0) text fallback
    }

    const { deduplicated, warnings } = postProcessEvents(allEvents, userVenue);
    console.log(`[ParseURL] Total: ${allEvents.length} raw -> ${deduplicated.length} deduplicated events`);

    // Archive the fetched content + a URL reference
    const detectedVenue = deduplicated.length > 0 ? deduplicated[0].venue : (userVenue || 'unknown');
    for (const arch of _urlArchiveBuffers) {
      archiveScheduleDoc(detectedVenue, arch.name, arch.buffer);
    }
    // Also save a small reference file linking the URL to what was extracted
    try {
      const refName = url.replace(/[^a-zA-Z0-9._\-]/g, '_').slice(-80) + '.ref.txt';
      await archiveScheduleDoc(detectedVenue, refName, Buffer.from(
        `Source URL: ${url}\nFetched: ${new Date().toISOString()}\nContent-Type: ${contentType}\nEvents extracted: ${deduplicated.length}\nVenue: ${detectedVenue}\n`
      ));
    } catch (_) {}

    res.json({
      events: deduplicated,
      pageCount: 1,
      rawCount: allEvents.length,
      eventCount: deduplicated.length,
      warnings,
      pageErrors,
      sourceFile: url,
      detectedVenue: deduplicated.length > 0 ? deduplicated[0].venue : null,
    });
  } catch (err) {
    console.error('[ParseURL] Error:', err.message);
    res.status(err.status || 500).json({ error: `URL parsing failed: ${err.message}` });
  }
});

// Public — structure sheets and event-listing PDFs are non-sensitive
// reference docs that need to be reachable from a plain <a target="_blank">
// (no auth header), so we don't require a JWT here. Path traversal is still
// blocked by the regex + dot-dot strip below.
app.get('/api/schedule-docs/:venue/:type/:filename', async (req, res) => {
  const safeVenue = req.params.venue.replace(/[^a-zA-Z0-9 _\-]/g, '');
  const safeType = req.params.type === 'structures' ? 'structures' : 'schedules';
  const safeFile = req.params.filename.replace(/\.\./g, '');
  const filePath = path.join(SCHEDULE_DOCS_DIR, safeVenue, safeType, safeFile);
  try {
    await fs.access(filePath);
    res.sendFile(filePath);
  } catch {
    res.status(404).json({ error: 'File not found' });
  }
});

// ── Check for duplicate events before import ──
app.post('/api/check-schedule-duplicates', authenticateToken, requireEventEditor, async (req, res) => {
  const { events } = req.body;
  if (!events || !Array.isArray(events)) return res.json({ existing: 0, new: 0 });

  try {
    let existing = 0;
    let newEvents = 0;
    const existingVenues = new Set();

    for (const ev of events) {
      if (!ev.date || !ev.game_variant) continue;
      if (!ev.venue) ev.venue = 'Unknown Venue';

      let date = ev.date;
      if (!/^\d{4}-\d{2}-\d{2}/.test(date)) {
        const dt = new Date(date + ' 12:00:00');
        if (!isNaN(dt.getTime())) date = dt.toISOString().slice(0, 10);
      } else {
        date = date.slice(0, 10);
      }

      const sid = generateStableId(ev.venue, ev.event_number || '', ev.event_name || '', date, ev.time, ev.buyin);
      // Not Statement.get(sid): sql.js binds nothing from a bare string and returns a truthy empty
      // array, which counted every event as existing (and never freed the statement).
      const sel = db.prepare('SELECT 1 FROM tournaments WHERE stable_id = ?');
      sel.bind([sid]);
      const exists = sel.step();
      sel.free();
      if (exists) {
        existing++;
        existingVenues.add(ev.venue);
      } else {
        newEvents++;
      }
    }

    res.json({ existing, new: newEvents, total: events.length, existingVenues: [...existingVenues] });
  } catch (err) {
    console.error('[CheckDuplicates] Error:', err.message);
    res.json({ existing: 0, new: events.length, total: events.length, existingVenues: [] });
  }
});

// ── Import parsed schedule events into database ──
app.post('/api/import-parsed-schedule', authenticateToken, requireRegistered, requireEventEditor, async (req, res) => {
  const { events, sourceFile } = req.body;
  if (!events || !Array.isArray(events) || events.length === 0) {
    return res.status(400).json({ error: 'No events provided' });
  }

  try {
    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    const newIds = [];

    for (const ev of events) {
      if (!ev.date || !ev.game_variant) {
        skipped++;
        continue;
      }
      // Use event venue, or fall back
      if (!ev.venue) {
        ev.venue = 'Unknown Venue';
      }

      // Normalize date to YYYY-MM-DD for consistency with seed data
      let date = ev.date;
      if (!/^\d{4}-\d{2}-\d{2}/.test(date)) {
        const dt = new Date(date + ' 12:00:00');
        if (!isNaN(dt.getTime())) {
          date = dt.toISOString().slice(0, 10);
        }
      } else {
        date = date.slice(0, 10);
      }
      // Fix wrong years — AI sometimes hallucinates past years from document headers
      // All tournament schedules on this platform are for 2025-2027
      if (date && /^\d{4}/.test(date)) {
        const year = parseInt(date.slice(0, 4));
        if (year < 2025) {
          date = '2026' + date.slice(4);
          console.log(`[ImportSchedule] Fixed past year ${year} -> 2026 for ${ev.event_name}`);
        }
      }

      let evName = ev.event_name || 'Unknown Event';
      // Normalize brand casing
      evName = evName.replace(/\bbetmgm\b/gi, 'BetMGM');
      // Auto-prepend variant prefix for Seniors/Ladies events that lack it
      if (/\b(Seniors|Ladies)\b/i.test(evName) && ev.game_variant && !new RegExp(`\\b${ev.game_variant}\\b`, 'i').test(evName)) {
        evName = `${ev.game_variant} ${evName}`;
      }
      const evVenue = ev.venue ? ev.venue.replace(/\bbetmgm\b/gi, 'BetMGM') : ev.venue;
      const evNumber = ev.event_number || '';
      const sid = ev.stable_id || generateStableId(evVenue, evNumber, evName, date, ev.time, ev.buyin);

      // Check if this event already exists. Not Statement.get(): sql.js returns a truthy empty
      // array on no match, which counted every insert as an update.
      const sel = db.prepare('SELECT id FROM tournaments WHERE stable_id = ?');
      sel.bind([sid]);
      const existingRow = sel.step();
      sel.free();

      // Build notes from optional fields
      const notes = [];
      if (ev.guarantee) notes.push(`$${ev.guarantee.toLocaleString()} Guaranteed`);
      if (ev.bounty_amount) notes.push(`$${ev.bounty_amount} Bounty`);
      if (ev.table_size) notes.push(ev.table_size);

      db.run(
        `INSERT INTO tournaments (stable_id, event_number, event_name, date, time, buyin, starting_chips, level_duration, reentry, late_reg, game_variant, venue, notes, is_satellite, target_event, is_restart, parent_event, prize_pool, day_length, uploaded_by, source_pdf, is_deepstack, category, is_online, site, property)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(stable_id) DO UPDATE SET
           event_name=excluded.event_name, date=excluded.date, time=excluded.time,
           buyin=excluded.buyin, starting_chips=excluded.starting_chips, level_duration=excluded.level_duration,
           reentry=excluded.reentry, late_reg=excluded.late_reg, game_variant=excluded.game_variant,
           venue=excluded.venue, notes=excluded.notes, is_satellite=excluded.is_satellite,
           target_event=excluded.target_event, is_restart=excluded.is_restart, parent_event=excluded.parent_event,
           prize_pool=excluded.prize_pool, day_length=excluded.day_length, category=excluded.category,
           is_online=excluded.is_online, site=excluded.site, property=excluded.property`,
        [
          sid,
          evNumber,
          evName,
          date,
          ev.time || '12:00 PM',
          ev.buyin || 0,
          ev.starting_chips || null,
          ev.level_duration || null,
          ev.reentry || null,
          ev.late_reg || null,
          ev.game_variant,
          evVenue,
          notes.length > 0 ? notes.join(', ') : null,
          ev.is_satellite ? 1 : 0,
          ev.target_event || null,
          ev.is_restart ? 1 : 0,
          ev.parent_event || null,
          ev.guarantee || null,
          ev.day_length || null,
          req.user.id,
          sourceFile || 'Vision Upload',
          0,
          (ev.category === 'deepstack' ? 'side' : ev.category) || null,
          // A hand-imported series can carry online events (a live festival's companion online
          // schedule). Same two columns the online feed sets: is_online drives the Online toggle
          // and the location filters, site keys the availability table (online-sites.js).
          ev.is_online ? 1 : 0,
          ev.is_online && ev.site ? String(ev.site) : null,
          // The hosting room, exactly as the feed would name it. A series title the client has no
          // VENUE_MAP row for (an app build older than the import) still gets its room's strip and
          // coordinate from this, the same way an uncurated feed series does.
          ev.property ? String(ev.property) : null
        ]
      );
      if (existingRow) updated++;
      else { inserted++; newIds.push(sid); }
    }

    await saveDatabase();

    console.log(`[ImportSchedule] ${inserted} new, ${updated} updated, ${skipped} skipped from "${sourceFile}"`);

    if (inserted > 0 || updated > 0) {
      refreshHandImportTwins('Dedupe:import');
      broadcastToAll('schedule-refetch', { source: 'import-parsed-schedule', inserted, updated });
      // Place any new venue now rather than at the next hourly pass: until then the location
      // filters hide every row of a series nobody has a coordinate for.
      resolveVenueCoords('VenueCoords:import').catch((e) => console.error('[VenueCoords] import pass failed:', e.message));
    }

    // Notify admin of new schedule upload
    const uploaderName = req.user.username || 'Unknown';
    const venue = events[0]?.venue || 'Unknown venue';
    const uploadBody = `${uploaderName} imported ${inserted} new + ${updated} updated events for ${venue}`;
    if (newIds.length) pushNewEventsBatch('Schedule Uploaded', uploadBody, newIds, `/?find=${encodeURIComponent(venue)}`);
    else sendPushToAdmin('Schedule Uploaded', uploadBody, `/?find=${encodeURIComponent(venue)}`).catch(() => {});

    // Auto-sync to production in background
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (token) syncToRemote(token).catch(err => console.error('[AutoSync] Background error:', err.message));

    res.json({ inserted, updated, skipped, total: events.length });
  } catch (err) {
    console.error('[ImportSchedule] Error:', err.message);
    res.status(500).json({ error: 'Failed to import events: ' + err.message });
  }
});

// ── Cross-environment sync helper ──
// After local imports, push changed events to production (and vice versa)
async function syncToRemote(localToken) {
  const PROD_URL = 'https://futurega.me';
  const LOCAL_URL = `http://localhost:${PORT}`;
  const isProduction = process.env.RENDER || process.env.IS_PRODUCTION;
  if (isProduction) return; // Production doesn't need to sync to itself
  // Checked before the export: without production credentials the whole-table export is wasted.
  const adminUser = process.env.ADMIN_USER || 'ham';
  const adminPass = process.env.ADMIN_PASS || '';
  if (!adminPass) { console.log('[AutoSync] No ADMIN_PASS set, skipping remote sync'); return; }

  try {
    // Export from local
    const exportRes = await fetch(`${LOCAL_URL}/api/tournaments/export`, {
      headers: { Authorization: `Bearer ${localToken}` }
    });
    if (!exportRes.ok) { console.log('[AutoSync] Local export failed:', exportRes.status); return; }
    const exportData = await exportRes.json();

    // Log in to production
    const loginRes = await fetch(`${PROD_URL}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: adminUser, password: adminPass })
    });
    if (!loginRes.ok) { console.log('[AutoSync] Production login failed'); return; }
    const { token: prodToken } = await loginRes.json();

    // Sync to production
    const syncRes = await fetch(`${PROD_URL}/api/tournaments/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${prodToken}` },
      body: JSON.stringify({ tournaments: exportData.tournaments })
    });
    if (!syncRes.ok) { console.log('[AutoSync] Production sync failed:', syncRes.status); return; }
    const result = await syncRes.json();
    console.log(`[AutoSync] → Production: ${result.inserted} new, ${result.updated} updated, ${result.skipped} skipped`);
  } catch (err) {
    console.error('[AutoSync] Error:', err.message);
  }
}

// ── Tournament Data Sync ──
// Export all tournaments as JSON (for syncing between environments)
app.get('/api/tournaments/export', authenticateToken, requireEventEditor, (req, res) => {
  try {
    const stmt = db.prepare("SELECT * FROM tournaments WHERE venue != 'Personal' ORDER BY date, time");
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    res.json({ tournaments: rows, exportedAt: new Date().toISOString(), count: rows.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Shared upsert-by-stable_id used by both sync endpoints. Rows without a stable_id are
// skipped (there is nothing stable to key the upsert on).
async function upsertTournamentsByStableId(tournaments, source) {
  let inserted = 0, updated = 0, skipped = 0;
  const newIds = [];
  for (const t of tournaments) {
    if (!t.stable_id || !t.date || !t.event_name) { skipped++; continue; }

    // Genuine existence check — sql.js Statement.get() returns a truthy empty array on
    // no-match, which made every insert count as an update (and muted the admin push).
    const sel = db.prepare('SELECT id FROM tournaments WHERE stable_id = ?');
    sel.bind([t.stable_id]);
    const existing = sel.step();
    sel.free();

    db.run(
      `INSERT INTO tournaments (stable_id, event_number, event_name, date, time, buyin, starting_chips, level_duration, reentry, late_reg, late_reg_end, game_variant, venue, notes, category, is_satellite, target_event, is_restart, parent_event, day_length, prize_pool, house_fee, opt_add_on, rake_pct, rake_dollars, is_deepstack, source_pdf, structure_sheet_path, property, is_online, site, clock_ref, timezone, currency, mix_games)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(stable_id) DO UPDATE SET
         event_number=excluded.event_number, event_name=excluded.event_name, date=excluded.date,
         time=excluded.time, buyin=excluded.buyin, starting_chips=excluded.starting_chips,
         level_duration=excluded.level_duration, reentry=excluded.reentry, late_reg=excluded.late_reg,
         late_reg_end=excluded.late_reg_end, game_variant=excluded.game_variant, venue=excluded.venue,
         notes=excluded.notes, category=excluded.category, is_satellite=excluded.is_satellite,
         target_event=excluded.target_event, is_restart=excluded.is_restart, parent_event=excluded.parent_event,
         day_length=excluded.day_length, prize_pool=excluded.prize_pool, house_fee=excluded.house_fee,
         opt_add_on=excluded.opt_add_on, rake_pct=excluded.rake_pct, rake_dollars=excluded.rake_dollars,
         is_deepstack=excluded.is_deepstack, structure_sheet_path=excluded.structure_sheet_path,
         property=excluded.property, is_online=excluded.is_online, site=excluded.site,
         clock_ref=COALESCE(excluded.clock_ref, tournaments.clock_ref), timezone=excluded.timezone,
         currency=excluded.currency, mix_games=excluded.mix_games`,
      [
        t.stable_id, t.event_number || '', t.event_name, t.date, t.time || '12:00 PM',
        t.buyin || 0, t.starting_chips || null, t.level_duration || null,
        t.reentry || null, t.late_reg || null, t.late_reg_end || null,
        t.game_variant || 'NLH', t.venue || 'Unknown', t.notes || null,
        t.category || null, t.is_satellite ? 1 : 0, t.target_event || null,
        t.is_restart ? 1 : 0, t.parent_event || null, t.day_length || null,
        t.prize_pool || null, t.house_fee || null, t.opt_add_on || null,
        t.rake_pct || null, t.rake_dollars || null, t.is_deepstack ? 1 : 0,
        t.source_pdf || null, t.structure_sheet_path || null, t.property || null,
        t.is_online ? 1 : 0, t.site || null, t.clock_ref || null, t.timezone || null,
        t.currency || null, mixGamesText(t.mix_games)
      ]
    );
    if (existing) updated++; else { inserted++; newIds.push(t.stable_id); }
  }

  // Same reason as in ingestMttFeed: the upsert above has just overwritten every feed-owned field,
  // so any admin correction has to be laid back on top. This is the production path — prod never
  // reads ./mtt-feed, it only receives pushes — so without this, corrections stick locally and
  // silently vanish on futurega.me.
  if (inserted > 0 || updated > 0) applyAdminOverrides(`Sync:${source}`);

  await saveDatabase();
  console.log(`[Sync:${source}] ${inserted} new, ${updated} updated, ${skipped} skipped`);
  if (inserted > 0 || updated > 0) {
    broadcastToAll('schedule-refetch', { source: 'tournaments-sync', inserted, updated });
  }
  if (inserted > 0) {
    const body = `${inserted} new events added via sync`;
    pushNewEventsBatch('Events Synced', body, newIds, '/?view=calendar');
  }
  return { inserted, updated, skipped };
}

// Import/sync tournaments from another environment (upserts by stable_id)
app.post('/api/tournaments/sync', authenticateToken, requireEventEditor, async (req, res) => {
  const { tournaments } = req.body;
  if (!tournaments || !Array.isArray(tournaments)) {
    return res.status(400).json({ error: 'Expected { tournaments: [...] }' });
  }

  try {
    const result = await upsertTournamentsByStableId(tournaments, 'admin');
    res.json({ ...result, total: tournaments.length });
  } catch (err) {
    console.error('[Sync] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// MTT-feed seam: the Windows box's pm2 instance ingests ./mtt-feed/ hourly and mirrors the
// rows here (see pushMttFeedToProd). Token-gated like the dashboard seams — no JWT login,
// just a shared SYNC_TOKEN in both environments. 403s when SYNC_TOKEN is unset (opt-in).
app.post('/api/tournaments/feed-sync/:token', async (req, res) => {
  const expected = process.env.SYNC_TOKEN;
  if (!expected || req.params.token !== expected) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const { tournaments, feedVenues, venueCoords } = req.body;
  if (!tournaments || !Array.isArray(tournaments)) {
    return res.status(400).json({ error: 'Expected { tournaments: [...] }' });
  }

  try {
    // The pusher cleans names on its way in; so does this side, for a pusher still on older code (lib/game-names.js).
    for (const t of tournaments) if (t && t.event_name) t.event_name = canonicalEventName(t.event_name, t.game_variant);
    const savedSnap = features.beforeFeedRun(db);   // Features 4: saved events before this push
    const result = await upsertTournamentsByStableId(tournaments, 'mtt-feed');
    if ((result.inserted + result.updated) > 0) {
      const pushedKeys = new Set(tournaments.map((t) => `${t.venue}|${t.event_number || ''}`));
      const pushedIds = new Set(tournaments.map((t) => t.stable_id).filter(Boolean));
      await features.afterFeedRun(db, savedSnap, {
        carried: (r) => pushedKeys.has(`${r.venue}|${r.event_number || ''}`) || (r.stable_id && pushedIds.has(r.stable_id)),
        venues: Array.isArray(feedVenues) && feedVenues.length ? new Set(feedVenues) : new Set(tournaments.map((t) => t.venue)),
      });
    }
    // Venue coordinates: the pusher's resolved map first, then any per-row location fields, then
    // this side's own resolver for whatever is still unplaced (in the background — Nominatim is
    // rate-limited and the push must not wait on it).
    noteVenueHints(tournaments);
    const pushedCoords = applyPushedVenueCoords(venueCoords);
    if (pushedCoords) await saveDatabase();
    resolveVenueCoords('VenueCoords:feed-sync').catch((e) => console.error('[VenueCoords] feed-sync pass failed:', e.message));
    // Retire any hand-added bridge series the feed now carries (keyed on the pushed rows' venues),
    // so a manually-imported series stops double-listing once the watcher owns it.
    const supersededBridge = supersedeBridges(new Set(tournaments.map(t => t.venue)), 'FeedSync');
    // Reconcile deletions. Guarded three ways so a truncated or malformed push can't
    // empty the production schedule: the venue list must be present and non-empty, the
    // upsert must have actually landed rows, and pruneFeedVenues() skips anything a user
    // has saved or logged results against. The second guard counts upserted rows rather
    // than payload length — a payload of malformed rows is all skipped, and that must not
    // be read as "the feed is now empty, delete everything else".
    let pruned = 0;
    if (Array.isArray(feedVenues) && feedVenues.length && (result.inserted + result.updated) > 0) {
      // Per tag: a venue missing from the push is gone from whichever feed owned it, and
      // pruning one tag can never reach the other's rows.
      for (const tag of FEED_TAGS) pruned += pruneFeedVenues(feedVenues, `FeedSync:${tag}`, tag).pruned;
      // Within-series stale prune: the push carries every current row, so its (venue, event_number)
      // set is authoritative per series. Build it per tag from the pushed rows and drop feed rows
      // whose event_number the push no longer carries (same reference guard). This is what clears an
      // event renumbered or re-listed under a new id while its series lives on.
      const seenByTag = new Map(FEED_TAGS.map(t => [t, new Map()]));
      for (const t of tournaments) {
        const bucket = seenByTag.get(t.source_pdf);
        if (!bucket) continue;
        const seen = bucket.get(t.venue) || bucket.set(t.venue, new Set()).get(t.venue);
        seen.add(t.event_number || '');
      }
      for (const tag of FEED_TAGS) pruned += reconcileFeedSeries(seenByTag.get(tag), `FeedSync:${tag}`, tag);
      if (pruned > 0) {
        await saveDatabase();
        console.log(`[FeedSync] pruned ${pruned} row(s) from series no longer in the feed`);
        broadcastToAll('schedule-refetch', { source: 'mtt-feed-prune', pruned });
      }
    }
    if (refreshHandImportTwins('Dedupe:FeedSync').changed) {
      broadcastToAll('schedule-refetch', { source: 'feed-dedupe' });
    }
    // A supersede can land rows to delete even when prune was skipped (empty feedVenues, or an
    // update-only push): persist and refresh in that case too.
    if (supersededBridge > 0 && pruned === 0) {
      await saveDatabase();
      broadcastToAll('schedule-refetch', { source: 'bridge-supersede', removed: supersededBridge });
    }
    // An event the Schedule now lists twice (lib/feed-duplicates.js): every group is counted in the
    // reply, and a group not seen before pages the admin once.
    let duplicates = 0;
    try {
      const groups = feedDuplicates.find(db, Date.now(), hiddenFeedIds);
      duplicates = groups.length;
      const fresh = feedDuplicates.fresh(db, groups);
      if (fresh.length) {
        await saveDatabase();
        console.log(`[FeedSync] ${fresh.length} new duplicate group(s): ${fresh.slice(0, 5).map(feedDuplicates.describe).join(' · ')}`);
        await sendPushToAdmin(
          `Schedule duplicate${fresh.length === 1 ? '' : 's'}: ${fresh.length} event${fresh.length === 1 ? '' : 's'} listed twice`,
          fresh.slice(0, 3).map(feedDuplicates.describe).join(' · ').slice(0, 220),
          `/?find=${encodeURIComponent(fresh[0].rows[0].venue)}`,
        );
      }
    } catch (err) {
      console.error('[FeedSync] duplicate check failed:', err.message);
    }
    res.json({ ...result, pruned, supersededBridge, duplicates, total: tournaments.length });
  } catch (err) {
    console.error('[FeedSync] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// New-series alert from the MTT watcher (mtt-series-watcher/src/notify/new-series.ts). Token-gated
// like the feed seam above, but the token rides in a header instead of the path — URLs land in proxy
// and access logs, headers don't. This only does anything in PRODUCTION: sendPushToAdmin needs VAPID
// keys and a 'ham' push subscription, and the local box has neither.
app.post('/api/admin/notify/new-series', async (req, res) => {
  const expected = process.env.SYNC_TOKEN;
  if (!expected || req.get('x-sync-token') !== expected) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const { title, body, series, dryRun, url } = req.body || {};
  if (!dryRun && (!title || !body)) {
    return res.status(400).json({ error: 'Expected { title, body }' });
  }
  // Report how many subscriptions the push can actually reach, selected exactly as
  // sendPushToAdmin selects them. Without this a 200 is unfalsifiable: sendPushToAdmin catches its
  // own errors and returns nothing, so "sent to nobody" and "delivered" look identical to a caller.
  // dryRun answers that question without putting a test notification on the admin's phone.
  let subscribers = 0;
  try {
    const sub = db.prepare(
      `SELECT COUNT(*) AS n FROM push_subscriptions ps
       JOIN users u ON ps.user_id = u.id
       WHERE LOWER(u.username) IN (${ADMIN_USERNAMES_SQL})`
    );
    if (sub.step()) subscribers = sub.getAsObject().n;
    sub.free();
  } catch (err) {
    console.error('[NewSeries] subscriber count failed:', err.message);
  }
  const vapidConfigured = !!process.env.VAPID_PUBLIC_KEY;
  if (dryRun) {
    // Aggregate by push-service host + age so "N subscribers" is interpretable. Endpoint URLs are
    // deliberately NOT returned: they are capability URLs — anyone holding one can push to that
    // device — so only the host and the created_at dates leave this endpoint.
    const byHost = {};
    try {
      const rows = db.prepare(
        `SELECT ps.endpoint, ps.created_at FROM push_subscriptions ps
         JOIN users u ON ps.user_id = u.id
         WHERE LOWER(u.username) IN (${ADMIN_USERNAMES_SQL})`
      );
      while (rows.step()) {
        const r = rows.getAsObject();
        let host = 'unknown';
        try { host = new URL(r.endpoint).host; } catch (_) {}
        const day = String(r.created_at || '').slice(0, 10);
        if (!byHost[host]) byHost[host] = { count: 0, oldest: day, newest: day };
        byHost[host].count++;
        if (day && day < byHost[host].oldest) byHost[host].oldest = day;
        if (day && day > byHost[host].newest) byHost[host].newest = day;
      }
      rows.free();
    } catch (err) {
      console.error('[NewSeries] breakdown failed:', err.message);
    }
    return res.json({ ok: true, dryRun: true, subscribers, vapidConfigured, byHost });
  }
  try {
    const entries = sanitizeSeriesEntries(series);
    const count = entries.length;
    // The push opens the batch: /?batch=<id>, the admin-only list of what this alert added. The
    // caller's own url (/?find=<series> for one, '/' for several) is only the fallback for a batch
    // that could not be stored. Relative paths only either way: this token-gated route must not
    // become an open redirect to an arbitrary origin.
    let batchId = null;
    try {
      batchId = recordAdminBatch('new-series', String(title), String(body), entries);
      await saveDatabase();
    } catch (err) {
      console.error('[NewSeries] batch not stored:', err.message);
      batchId = null;
    }
    const wanted = batchId != null ? `/?batch=${batchId}` : url;
    const link = typeof wanted === 'string' && /^\/[A-Za-z0-9_\-.~/?=&%+ ]*$/.test(wanted) ? wanted : '/';
    const send = await sendPushToAdmin(String(title), String(body), link);
    const delivered = (send.results || []).filter((r) => r.ok).length;
    console.log(`[NewSeries] pushed "${title}" (${count} series, batch ${batchId} → ${delivered}/${subscribers} accepted)`);
    res.json({ ok: true, seriesCount: count, batchId, link, subscribers, vapidConfigured, delivered, pruned: send.pruned, results: send.results });
  } catch (err) {
    console.error('[NewSeries] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Admin batches (what one admin alert added) ──
// The watcher's SeriesDirEntry, field for field (mtt-series-watcher src/discovery.ts). Anything
// else in a posted entry is dropped, and every value is a bounded string or null.
const SERIES_ENTRY_FIELDS = ['seriesId', 'name', 'shortName', 'slug', 'startDate', 'endDate', 'venueId', 'venueName', 'cityState'];
function sanitizeSeriesEntries(series) {
  if (!Array.isArray(series)) return [];
  const out = [];
  for (const e of series.slice(0, 500)) {
    if (!e || typeof e !== 'object') continue;
    const clean = {};
    for (const k of SERIES_ENTRY_FIELDS) {
      const v = e[k];
      clean[k] = v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, 300);
    }
    out.push(clean);
  }
  return out;
}

// An admin alert about events that just landed (a feed sync, a hand import) opens the list of
// exactly those events: the batch stores their stable_ids, which survive the re-keying an upsert
// can do to ids, and is resolved to rows when read. `fallback` is the old link, used only when the
// batch could not be stored.
function pushNewEventsBatch(title, body, stableIds, fallback) {
  let link = fallback;
  try {
    const id = recordAdminBatch('new-events', title, body, stableIds.slice(0, 5000).map((stableId) => ({ stableId: String(stableId) })));
    link = `/?batch=${id}`;
    saveDatabase().catch(() => {});
  } catch (err) {
    console.error('[AdminBatches] new-events batch not stored:', err.message);
  }
  sendPushToAdmin(title, body, link).catch(() => {});
}

// A 'new-events' batch, grouped by series into the same shape a 'new-series' batch resolves to,
// so the client renders both alike. A row pruned since the alert simply drops out.
function resolveNewEventsBatch(entries) {
  const ids = entries.map((e) => e && e.stableId).filter(Boolean);
  const rows = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const stmt = db.prepare(`SELECT * FROM tournaments WHERE stable_id IN (${chunk.map(() => '?').join(',')})`);
    stmt.bind(chunk);
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
  }
  attachOverrideFields(rows);
  const byVenue = new Map();
  for (const r of rows) {
    if (!byVenue.has(r.venue)) byVenue.set(r.venue, []);
    byVenue.get(r.venue).push(r);
  }
  const series = [...byVenue].map(([venue, events]) => {
    events.sort((a, b) => String(isoDay(a.date) || a.date).localeCompare(String(isoDay(b.date) || b.date)) ||
      clockMinutes(a.time) - clockMinutes(b.time));
    const days = events.map((e) => isoDay(e.date)).filter(Boolean);
    return {
      seriesId: null, name: venue, shortName: null,
      venueName: (events.find((e) => e.property) || {}).property || null, cityState: null,
      startDate: days[0] || null, endDate: days[days.length - 1] || null,
      match: 'exact', venues: [venue], status: 'scheduled', eventCount: events.length, events,
    };
  });
  return series.sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)) || a.name.localeCompare(b.name));
}

// The same batch as the list shows it: how many series and events it resolves to, counted in SQL rather
// than loading every row (a feed sync's batch can name thousands).
function countNewEventsBatch(entries) {
  const ids = entries.map((e) => e && e.stableId).filter(Boolean);
  const byVenue = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const r = db.exec(`SELECT venue, COUNT(*) FROM tournaments WHERE stable_id IN (${chunk.map(() => '?').join(',')}) GROUP BY venue`, chunk);
    for (const [venue, n] of (r[0] ? r[0].values : [])) byVenue.set(venue, (byVenue.get(venue) || 0) + n);
  }
  let events = 0;
  for (const n of byVenue.values()) events += n;
  return { series: byVenue.size, events };
}

function recordAdminBatch(kind, title, body, entries) {
  db.run('INSERT INTO admin_batches (created_at, kind, title, body, payload) VALUES (?, ?, ?, ?, ?)',
    [new Date().toISOString(), kind, title, body, JSON.stringify(entries)]);
  const r = db.exec('SELECT last_insert_rowid() AS id');
  return r[0].values[0][0];
}

// Series-name normaliser for matching a directory entry to the feed's `venue`. Case, accents,
// apostrophes (PokerAtlas writes both "Bally's" and "Bally’s"), '&' vs 'and', and every other run of
// punctuation/whitespace are not differences between two spellings of one series.
function normSeriesName(s) {
  return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['`‘’ʼ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// tournaments.date is ISO for imports but 'October 11, 2026' from the feed. Date.parse reads the
// latter as LOCAL midnight, so the day comes from local components — toISOString would move it a
// day back anywhere east of UTC. Both helpers are lib/feed-dedupe.js's; an unreadable time sorts last.
const isoDay = feedDedupe.isoDay;
const clockMinutes = (t) => feedDedupe.clockMinutes(t) ?? 24 * 60;
function shiftDay(day, n) {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// One pass over the schedule: rows grouped by venue, with each venue's exact and normalised name.
function scheduleVenueIndex() {
  const byVenue = new Map();
  const stmt = db.prepare("SELECT id, venue, property, date FROM tournaments WHERE venue != 'Personal'");
  while (stmt.step()) {
    const r = stmt.getAsObject();
    let v = byVenue.get(r.venue);
    if (!v) { v = { venue: r.venue, norm: normSeriesName(r.venue), rows: [] }; byVenue.set(r.venue, v); }
    v.rows.push({ id: r.id, property: r.property, day: isoDay(r.date) });
  }
  stmt.free();
  return [...byVenue.values()];
}

// Which schedule rows belong to one directory entry. The feed's `venue` IS the series name
// (mtt-series-watcher emit/snbwsop.ts: venue = seriesName.trim(), PokerAtlas's series.name — the
// same string the directory lists as `name`), so the tiers, best first:
//   exact       venue === name (or shortName)
//   normalized  equal after normSeriesName — case, quotes, punctuation
//   loose       one normalised name contains the other as whole words (≥ 2 words), e.g. directory
//               "WPT Prime Lodge Championship" vs feed "2026 WPT PRIME LODGE CHAMPIONSHIP" (the
//               event row came from another source that names it differently). Containment alone
//               is too weak, so each ROW must also be corroborated against the entry: its property
//               (vs venueName) and its date (vs the series' dates ± 1 day) — neither may contradict,
//               and at least one must confirm. Two series of one name at two rooms (Trailblazer
//               Tour at Dallas and at Las Colinas) split on property.
// The first tier that finds anything wins. shortName is skipped when PokerAtlas truncated it
// ("WPT Prime Lodge C..."), and is never used for the loose tier: short names are generic
// ("Deep Stack Series", "Poker Palooza").
function matchSeriesEntry(entry, index) {
  const names = [entry.name, entry.shortName && !/(\.\.\.|…)$/.test(entry.shortName) ? entry.shortName : null]
    .filter(Boolean);
  const pick = (pred) => index.filter(pred);
  let tier = null;
  let venues = pick((v) => names.some((n) => v.venue.trim() === n));
  if (venues.length) tier = 'exact';
  if (!tier) {
    const norms = names.map(normSeriesName).filter(Boolean);
    venues = pick((v) => norms.includes(v.norm));
    if (venues.length) tier = 'normalized';
  }
  let rows = [];
  if (tier) {
    rows = venues.flatMap((v) => v.rows);
  } else {
    const n = normSeriesName(entry.name);
    const words = (s) => s.split(' ').length;
    const contains = (a, b) => (' ' + a + ' ').includes(' ' + b + ' ');
    const room = entry.venueName ? normSeriesName(entry.venueName) : null;
    const start = isoDay(entry.startDate), end = isoDay(entry.endDate);
    const lo = start ? shiftDay(start, -1) : null, hi = end ? shiftDay(end, 1) : null;
    const rowOk = (r) => {
      const propOk = room && r.property ? normSeriesName(r.property) === room : null;
      const dateOk = (lo || hi) && r.day ? (!lo || r.day >= lo) && (!hi || r.day <= hi) : null;
      if (propOk === false || dateOk === false) return false;
      return propOk === true || dateOk === true;
    };
    if (n && words(n) >= 2) {
      venues = pick((v) => v.norm && v.norm !== n && words(v.norm) >= 2 &&
        (contains(v.norm, n) || contains(n, v.norm)));
      rows = venues.flatMap((v) => v.rows.filter(rowOk));
      venues = venues.filter((v) => v.rows.some(rowOk));
      if (rows.length) tier = 'loose';
    }
  }
  return { match: tier || 'none', venues: venues.map((v) => v.venue), ids: rows.map((r) => r.id) };
}

function readAdminBatch(id) {
  const stmt = db.prepare('SELECT id, created_at, kind, title, body, payload FROM admin_batches WHERE id = ?');
  stmt.bind([id]);
  const row = stmt.step() ? stmt.getAsObject() : null;
  stmt.free();
  if (!row) return null;
  let entries = [];
  try { entries = JSON.parse(row.payload) || []; } catch (_) { entries = []; }
  delete row.payload;
  return { ...row, entries: Array.isArray(entries) ? entries : [] };
}

// A test alert, on demand: batches the most recently added events (the last day's worth before the
// newest insert, at most 200) and pushes it to the admin devices exactly as a feed sync would, so
// the tap-through can be checked without waiting for the feed to add something.
app.post('/api/admin/batches/test-push', authenticateToken, requireAppAdmin, (req, res) => {
  try {
    const stmt = db.prepare(`SELECT stable_id FROM tournaments
      WHERE stable_id IS NOT NULL AND venue != 'Personal'
        AND created_at >= (SELECT datetime(MAX(created_at), '-1 day') FROM tournaments WHERE venue != 'Personal')
      ORDER BY created_at DESC, id DESC LIMIT 200`);
    const ids = [];
    while (stmt.step()) ids.push(stmt.getAsObject().stable_id);
    stmt.free();
    if (!ids.length) return res.status(404).json({ error: 'No recently added events to show.' });
    pushNewEventsBatch('Test: New Events', `${ids.length} recently added events (test alert)`, ids, '/?view=calendar');
    res.json({ ok: true, events: ids.length });
  } catch (err) {
    console.error('[AdminBatches] test push failed:', err.message);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.get('/api/admin/batches', authenticateToken, requireAppAdmin, (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 30));
    const stmt = db.prepare('SELECT id FROM admin_batches ORDER BY id DESC LIMIT ?');
    stmt.bind([limit]);
    const ids = [];
    while (stmt.step()) ids.push(stmt.getAsObject().id);
    stmt.free();
    const index = scheduleVenueIndex();
    const batches = ids.map((id) => {
      const b = readAdminBatch(id);
      if (b.kind === 'new-events') {
        const counts = countNewEventsBatch(b.entries);
        return {
          id: b.id, created_at: b.created_at, kind: b.kind, title: b.title, body: b.body,
          seriesCount: counts.series, scheduledSeries: counts.series, eventCount: counts.events,
        };
      }
      const matches = b.entries.map((e) => matchSeriesEntry(e, index));
      return {
        id: b.id, created_at: b.created_at, kind: b.kind, title: b.title, body: b.body,
        seriesCount: b.entries.length,
        scheduledSeries: matches.filter((m) => m.ids.length).length,
        eventCount: matches.reduce((n, m) => n + m.ids.length, 0),
      };
    });
    res.json({ batches });
  } catch (err) {
    console.error('[AdminBatches] list failed:', err.message);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.get('/api/admin/batches/:id', authenticateToken, requireAppAdmin, (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) return res.status(404).json({ error: 'Not found' });
    const b = readAdminBatch(id);
    if (!b) return res.status(404).json({ error: 'Not found' });
    const index = b.kind === 'new-events' ? null : scheduleVenueIndex();
    const series = b.kind === 'new-events' ? resolveNewEventsBatch(b.entries) : b.entries.map((e) => {
      const m = matchSeriesEntry(e, index);
      let events = [];
      for (let i = 0; i < m.ids.length; i += 500) { // under SQLite's bound-variable cap
        const chunk = m.ids.slice(i, i + 500);
        const stmt = db.prepare(`SELECT * FROM tournaments WHERE id IN (${chunk.map(() => '?').join(',')})`);
        stmt.bind(chunk);
        while (stmt.step()) events.push(stmt.getAsObject());
        stmt.free();
      }
      events.sort((a, b) => String(isoDay(a.date) || a.date).localeCompare(String(isoDay(b.date) || b.date)) ||
        clockMinutes(a.time) - clockMinutes(b.time));
      attachOverrideFields(events);
      // 'pending' = the directory listed the series but no row of it is in the schedule yet: the
      // watcher has not collected its events, or this side has not ingested them (local :20; prod
      // after the push that follows). Distinct from an empty match so the UI can say so.
      return { ...e, match: m.match, venues: m.venues, status: events.length ? 'scheduled' : 'pending', eventCount: events.length, events };
    });
    res.json({
      batch: {
        id: b.id, created_at: b.created_at, kind: b.kind, title: b.title, body: b.body,
        seriesCount: series.length, eventCount: series.reduce((n, s) => n + s.eventCount, 0),
      },
      series,
    });
  } catch (err) {
    console.error('[AdminBatches] read failed:', err.message);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Table Scanner: parse seating list image via Claude Vision ──
const scanUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const scanTable = require('./lib/scan-table');

// The table scanner is a paid model call per image. It was open to guests with no limit; now it
// needs an account, and each account gets 20 scans an hour (owner decision 2026-10-08).
const scanLimiter = require('./lib/quick-add').createRateLimiter({ limit: 20, windowMs: 60 * 60 * 1000 });
function limitScans(req, res, next) {
  const r = scanLimiter.take(String(req.user.id));
  if (!r.ok) { res.set('Retry-After', String(r.retryAfterSec)); return res.status(429).json({ error: `Scan limit reached; try again in ${Math.ceil(r.retryAfterSec / 60)} min.` }); }
  next();
}
app.post('/api/scan-table', authenticateToken, requireRegistered, limitScans, scanUpload.single('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image provided' });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'ANTHROPIC_API_KEY not configured on server' });

  try {
    const client = new Anthropic({ apiKey, timeout: 30000 });
    const base64 = req.file.buffer.toString('base64');
    const mediaType = req.file.mimetype || 'image/jpeg';
    console.log(`[ScanTable] Processing ${(req.file.size / 1024).toFixed(0)}KB image (${mediaType})`);

    // The list (a PokerStars Live seating list, or plain "354-1  Name  -  88,000" lines) or WSOP Live's felt:
    // lib/scan-table.js.
    const format = req.body?.format || 'list';

    const promptByFormat = {
      wsop: scanTable.NOT_TABLE + `This is a WSOP Live poker tournament table screenshot. Players are seated around a green felt oval table. Above the table there is a row showing the table info (e.g. "Day 2 010" means Table 10).

STEP 1 — Determine table_size from the LAYOUT, not the player count:
CRITICAL: When players bust, the WSOP Live app does NOT reflow the table. A 7-max table stays a 7-max table even if only 4 players are left — the busted seats are simply BLANK at their original positions. Counting visible names will give you the wrong size. Instead, judge by the geometry of where seats are drawn:

- 6-max layout: 3 rows down each side, NO bottom-center slot. Vertical row spacing is the WIDEST.
- 7-max layout: 3 rows down each side + a lone slot at bottom-center. Same row spacing as 6-max, just with the extra bottom-center.
- 8-max layout: 4 rows down each side, NO bottom-center slot. Vertical row spacing is TIGHTER than 6/7-max.
- 9-max layout: 4 rows down each side + a lone slot at bottom-center. Same row spacing as 8-max, plus bottom-center.

How to tell:
1. Look at how many ROW POSITIONS are drawn down each side (count the vertical positions occupied by either a name OR a noticeable empty slot). 3 rows per side → 6 or 7 max. 4 rows per side → 8 or 9 max.
2. Then check if there is a lone slot at bottom-center (player or empty space between bottom-left and bottom-right). If yes → odd (7 or 9). If no → even (6 or 8).
3. The vertical distance between adjacent row positions is wider on 6/7-max than on 8/9-max because there are fewer rows packed into the same felt height.

Empty seats: do NOT include them in the players array, but DO use them as evidence of the layout, and DO leave their seat numbers unused (the remaining players keep their original seats).

STEP 2 — Use the seat map for that size:
The WSOP Live app draws players at FIXED relative positions for each table size. Match each player to a seat by their visual position on the felt.

9-max layout (4 down each side + 1 bottom-center):
  Seat 1: top-right corner
  Seat 2: right side, upper
  Seat 3: right side, lower
  Seat 4: bottom-right corner
  Seat 5: bottom-center
  Seat 6: bottom-left corner
  Seat 7: left side, lower
  Seat 8: left side, upper
  Seat 9: top-left corner

8-max layout (4 down each side, no bottom-center seat — common for PLO/short events):
  Seat 1: top-right corner
  Seat 2: right side, upper
  Seat 3: right side, lower
  Seat 4: bottom-right corner
  Seat 5: bottom-left corner
  Seat 6: left side, lower
  Seat 7: left side, upper
  Seat 8: top-left corner

7-max layout (3 rows down each side + 1 lone seat at bottom-center):
  Seat 1: top-right
  Seat 2: right side, upper-middle
  Seat 3: right side, lower-middle (NOT a corner — there's no bottom-corner seat in 7-max)
  Seat 4: bottom-center
  Seat 5: left side, lower-middle
  Seat 6: left side, upper-middle
  Seat 7: top-left

6-max layout (3 rows down each side, NO bottom-center):
  Seat 1: top-right
  Seat 2: right side, middle
  Seat 3: bottom-right
  Seat 4: bottom-left
  Seat 5: left side, middle
  Seat 6: top-left

KEY DISAMBIGUATION:
- 6-max vs 7-max: both have 3 rows down each side. The difference is whether there's a 7th player alone at bottom-center. If yes → 7-max. If no → 6-max.
- 8-max vs 9-max: both have 4 rows down each side. The difference is whether there's a 9th player alone at bottom-center.
- 6-max and 7-max have noticeably WIDER vertical row spacing than 8-max and 9-max because they have fewer rows to fit in the same vertical space.

Numbering ALWAYS starts at top-right and goes CLOCKWISE around the oval.

STEP 3 — Extract the table number from the header above the table. Format is like "Day 2 010" → table 10 (strip leading zeros).

Return ONLY valid JSON. Schema:
{"table": <int|null>, "table_size": <6|7|8|9>, "players": [{"name": "...", "chips": "405.0K"|"1.1M"|null, "seat": <int>}]}

No markdown, no explanation. Example for an 8-max PLO table:
{"table":57,"table_size":8,"players":[{"name":"Christopher Power","chips":"215.5K","seat":8},{"name":"Jiayi Yao","chips":"236.5K","seat":1},{"name":"Nitin Gupta","chips":"200.0K","seat":2},{"name":"Shanna Gathright","chips":"401.0K","seat":3},{"name":"David Valden","chips":"532.0K","seat":4},{"name":"Lawrence Wayne","chips":"184.0K","seat":5},{"name":"Ryan Haas","chips":"161.0K","seat":6},{"name":"Thomas Gawlik","chips":"701.0K","seat":7}]}`,
    };

    // A list can run to a whole redraw (a few dozen rows); the felt is ten seats at most.
    const ask = async (prompt, maxTokens) => {
      const message = await client.messages.create({
        model: VISION_MODEL_FAST,
        max_tokens: maxTokens,
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
            { type: 'text', text: prompt },
          ],
        }],
      });
      const text = message.content[0]?.text?.trim() || '';
      return { text, parsed: scanTable.jsonOf(text) };
    };
    const asList = () => ask(scanTable.LIST_PROMPT, 4096);

    let answer = scanTable.isTableFormat(format) ? await ask(promptByFormat.wsop, 1024) : await asList();
    let result = answer.parsed == null ? null
      : scanTable.isTableFormat(format) ? scanTable.readTable(answer.parsed) : scanTable.readList(answer.parsed);
    if (result && result.notTable) {             // a list on a green ground: read it as a list
      answer = await asList();
      result = answer.parsed == null ? null : scanTable.readList(answer.parsed);
    }
    if (!result) {
      console.error('[ScanTable] Failed to parse Claude response:', answer.text.slice(0, 500));
      return res.status(422).json({ error: 'Could not parse player data from image' });
    }

    // { kind: 'list', source, players: [{ name, chips, seat: "354-1", isHero }] }
    // { kind: 'table', tableNumber, players: [{ name, chips, seat: 4 }] }
    console.log(`[ScanTable] ${result.kind}: ${result.players.length} players` +
      (result.tableNumber ? ` at table ${result.tableNumber}` : '') + (result.source ? ` (${result.source})` : ''));
    res.json({ tableNumber: null, ...result });
  } catch (err) {
    console.error('[ScanTable] Error:', err.status || '', err.message, err.error?.message || '');
    const msg = err.status === 401 ? 'API key invalid or expired'
      : err.status === 429 ? 'Rate limit exceeded, try again shortly'
      : err.status === 400 ? 'Image could not be processed'
      : `Scan failed (${err.status || 500})`;
    res.status(err.status || 500).json({ error: msg });
  }
});

// ── Subscriptions ─────────────────────────────────────────────
// Monetization foundation. See MONETIZATION-PLAN.md §11 for the full design.

const TIER_RANK = {
  suite_pro_plus: 1,
  suite_pro: 2,
  planner_pro: 3,
  replayer_pro: 3,
  manager_pro: 3,
  free: 99,
};
const TRIAL_DAYS = 14;

function getActiveSubscriptionRow(userId) {
  const now = Date.now();
  const stmt = db.prepare(`
    SELECT id, tier, status, source, source_id, starts_at, ends_at, trial_ends_at, created_at, updated_at
    FROM subscriptions
    WHERE user_id = ?
      AND status IN ('trial', 'active', 'grace')
      AND (ends_at IS NULL OR ends_at > ?)
  `);
  stmt.bind([userId, now]);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  if (rows.length === 0) return null;
  rows.sort((a, b) => {
    const ra = TIER_RANK[a.tier] ?? 99;
    const rb = TIER_RANK[b.tier] ?? 99;
    if (ra !== rb) return ra - rb;
    return (b.ends_at || Infinity) - (a.ends_at || Infinity);
  });
  return rows[0];
}

// paywallLive and features (lib/billing/features.js): the server says what the plan unlocks, so every
// client agrees; with PAYWALL_LIVE off (until 1 March) every feature is open whatever the plan.
function subscriptionToClient(row) {
  const extra = (tier) => ({ paywallLive: billingFeatures.paywallLive(), features: billingFeatures.featuresFor(tier) });
  if (!row) return { tier: 'free', status: 'free', renewsAt: null, trial: null, ...extra('free') };
  const trialDaysLeft = row.trial_ends_at ? Math.max(0, Math.ceil((row.trial_ends_at - Date.now()) / 86400000)) : null;
  return {
    tier: row.tier,
    status: row.status,
    source: row.source,
    renewsAt: row.ends_at ? new Date(row.ends_at).toISOString() : null,
    startedAt: new Date(row.starts_at).toISOString(),
    trial: row.status === 'trial' && row.trial_ends_at
      ? { endsAt: new Date(row.trial_ends_at).toISOString(), remainingDays: trialDaysLeft }
      : null,
    ...extra(row.tier),
  };
}

app.get('/api/subscription', authenticateToken, (req, res) => {
  try {
    const row = getActiveSubscriptionRow(req.user.id);
    res.json(subscriptionToClient(row));
  } catch (e) {
    console.error('GET /api/subscription error:', e);
    res.status(500).json({ error: 'Failed to load subscription' });
  }
});

app.post('/api/subscription/trial/start', authenticateToken, requireRegistered, async (req, res) => {
  try {
    // One trial per user, ever.
    const u = db.prepare('SELECT trial_used_at FROM users WHERE id = ?');
    u.bind([req.user.id]);
    if (!u.step()) { u.free(); return res.status(404).json({ error: 'User not found' }); }
    const { trial_used_at } = u.getAsObject();
    u.free();
    if (trial_used_at) return res.status(409).json({ error: 'Trial already used' });

    const now = Date.now();
    const trialEnd = now + TRIAL_DAYS * 86400000;
    db.run(
      `INSERT INTO subscriptions (user_id, tier, status, source, starts_at, ends_at, trial_ends_at, created_at, updated_at)
       VALUES (?, 'suite_pro', 'trial', 'system', ?, ?, ?, ?, ?)`,
      [req.user.id, now, trialEnd, trialEnd, now, now]
    );
    db.run('UPDATE users SET trial_used_at = ? WHERE id = ?', [now, req.user.id]);
    await saveDatabase();
    res.json(subscriptionToClient(getActiveSubscriptionRow(req.user.id)));
  } catch (e) {
    console.error('POST /api/subscription/trial/start error:', e);
    res.status(500).json({ error: 'Failed to start trial' });
  }
});

// Admin-only: grant a subscription manually. Used for promo codes, support,
// and giving comp accounts. Same shape as the payment-provider webhook will
// eventually populate.
app.post('/api/subscription/grant', authenticateToken, requireRegistered, requireEventEditor, async (req, res) => {
  try {
    const { userId, tier, days, source = 'manual', sourceId = null } = req.body || {};
    if (!userId || !tier || !Number.isFinite(days)) return res.status(400).json({ error: 'userId, tier, days required' });
    if (!(tier in TIER_RANK)) return res.status(400).json({ error: 'Unknown tier' });
    const now = Date.now();
    const ends = now + days * 86400000;
    db.run(
      `INSERT INTO subscriptions (user_id, tier, status, source, source_id, starts_at, ends_at, created_at, updated_at)
       VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
      [userId, tier, source, sourceId, now, ends, now, now]
    );
    await saveDatabase();
    res.json(subscriptionToClient(getActiveSubscriptionRow(userId)));
  } catch (e) {
    console.error('POST /api/subscription/grant error:', e);
    res.status(500).json({ error: 'Failed to grant subscription' });
  }
});

// App Store purchases (lib/billing/apple.js; 2026-10-15). The app asks for the account's token before a
// purchase and passes it to StoreKit (Product.purchase(options: [.appAccountToken(uuid)])), then reports
// the signed transaction; Apple's own notifications keep the row current after that. Every payload is
// verified against Apple Root CA - G3 before anything is written.
app.get('/api/subscription/apple/account-token', authenticateToken, requireRegistered, async (req, res) => {
  try {
    const token = appleBilling.accountToken(db, req.user.id);
    await saveDatabase();
    res.json({ appAccountToken: token });
  } catch (e) {
    console.error('[apple] account-token:', e.message);
    res.status(500).json({ error: 'Something went wrong' });
  }
});
app.post('/api/subscription/apple/verify', authenticateToken, requireRegistered, async (req, res) => {
  const signed = req.body && req.body.signedTransaction;
  if (typeof signed !== 'string' || signed.length > 16384) return res.status(400).json({ error: 'signedTransaction required' });
  try {
    appleBilling.verifyPurchase(db, req.user.id, signed);
    await saveDatabase();
    res.json(subscriptionToClient(getActiveSubscriptionRow(req.user.id)));
  } catch (e) {
    if (e instanceof appleBilling.AppleVerifyError) return res.status(400).json({ error: `Purchase not accepted: ${e.message}` });
    console.error('[apple] verify:', e.message);
    res.status(500).json({ error: 'Something went wrong' });
  }
});
// App Store Server Notifications v2: a bad signature gets 400 (Apple retries); anything verified gets
// 200, a repeat included, so Apple stops sending it.
app.post('/api/subscription/apple/webhook', async (req, res) => {
  const signed = req.body && req.body.signedPayload;
  if (typeof signed !== 'string') return res.status(400).json({ error: 'signedPayload required' });
  try {
    const r = appleBilling.handleNotification(db, signed);
    if (!r.duplicate) await saveDatabase();
    console.log(`[apple] notification ${r.type}${r.subtype ? '/' + r.subtype : ''}${r.duplicate ? ' (repeat)' : ''}${r.userId ? '' : ' (no account matched)'}`);
    res.json({ ok: true });
  } catch (e) {
    if (e instanceof appleBilling.AppleVerifyError) { console.error('[apple] notification refused:', e.message); return res.status(400).json({ error: 'not verified' }); }
    console.error('[apple] notification:', e.message);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// The settling-day Discord DM (lib/discord-settle.js). Its backers are the owner's Backers view, the
// figures each backer's page shows.
const discordSettle = require('./lib/discord-settle');
function settleReminderBackers() { return backerSurface.backersView(db, { source: backerSurface.pageSource() }); }
// The noon run finds each backer's Discord id by their link's token, which the view carries only
// inside the link.
function settleNoonBackers() {
  const base = backerSurface.PAGE_LINK_BASE;
  return settleReminderBackers().map((b) => ({
    ...b, token: typeof b.link === 'string' && b.link.startsWith(base) ? b.link.slice(base.length) : null,
  }));
}
// The owner's test: sends the reminder as it would read now, marked as a test, without marking the day.
// ?noon=1 sends the Sunday-noon round instead: what the player and each backer would get, to the
// player only.
app.post('/api/admin/discord-settle/test', authenticateToken, async (req, res) => {
  if (HAM_OWNER_ID == null || Number(req.user.id) !== Number(HAM_OWNER_ID)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const r = req.query.noon
      ? await discordSettle.runNoonReminder(db, { backers: settleNoonBackers, force: true })
      : await discordSettle.runReminder(db, { backers: settleReminderBackers, force: true });
    res.status(r.sent ? 200 : 503).json(r);
  } catch (err) {
    console.error('[discord] test failed:', err && err.message);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// SPA catch-all for /shared/* routes
app.get('/shared/:token', serveIndex);
// An invite link (Features 37): the app reads the token from the path.
app.get('/i/:token', serveIndex);
// A package's page (Features 20): the app shell; the link is the whole of the access.
app.get('/p/:token', (req, res, next) => { res.set({ 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }); next(); }, serveIndex);
// A preparer's read-only tax report (Features 19): the app shell, the link the whole of the access.
app.get('/t/:token', (req, res, next) => { res.set({ 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }); next(); }, serveIndex);

// Start server
initDatabase().then(() => {
  resolveHamOwnerId(); // console owner id, for cookie-SSO + Basic-Auth id-pinning
  // The MCP endpoint for claude.ai's custom connector (lib/mcp, docs/mcp.md): /mcp/<MCP_TOKEN>, acting
  // as the owner through the app's own API. OFF without the token.
  require('./lib/mcp').mountMcp(app, {
    getDb: () => db, getOwnerId: () => HAM_OWNER_ID, port: PORT, saveDatabase,
    signToken: (payload, opts) => jwt.sign({ ...payload, tv: tokenVersionOf(payload.id) || 0 }, JWT_SECRET, opts),
  });
  // The Features catalogue's routes (lib/feature-mounts.js): push switches, the bell's notices, blocks and
  // reports, account security, and the rest as they land. Its tables are checked once more here, after every
  // migration of initDatabase, for the columns it adds to tables those create late (group_messages,
  // shared_hands) on a fresh database.
  try { features.migrateAll(db); } catch (e) { console.error('[features] late migration:', e.message); }
  features.mountAll(app);
  // The session bridge's PC side (lib/session-bridge.js; docs/session-bridge.md): OFF without BRIDGE_TOKEN.
  try { require('./lib/session-bridge').migrate(db); } catch (e) { console.error('[session-bridge] table:', e.message); }
  require('./lib/session-bridge').mountRoutes(app, { getDb: () => db, saveDatabase });
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
    // Players' cash locations to the watcher: once a few seconds after boot, then hourly (lib/cash-locations.js).
    cashPlayerSync.start();
    // The ECB's daily rates, for counting a dated amount at its own day's rate (lib/fx-history.js): fetched in full
    // once, then topped up every 12 hours. On where RENDER is set (FX_HISTORY=1|0 overrides), so a scratch server
    // never calls out (FX_HISTORY=1 keeps a copy anywhere else). Without it, every conversion is at today's rate.
    {
      const fxOn = process.env.FX_HISTORY ? process.env.FX_HISTORY === '1' : !!process.env.RENDER;
      console.log(`[fx] rate history is ${fxOn ? 'ON' : 'OFF'} (${process.env.FX_HISTORY ? 'FX_HISTORY' : process.env.RENDER ? 'RENDER is set' : 'not production'}); ${fxHistory.daysHeld()} days held`);
      if (fxOn) fxHistory.schedule(() => db, { currencies: SUPPORTED_CURRENCIES, saveDatabase });
    }
    // Results that log themselves (lib/result-prompts.js; bankroll catalogue 10): 09:00 ET every morning, a push for
    // each of yesterday's saved events with nothing logged. The player push's own gate decides whether anything goes.
    try {
      cron.schedule('0 9 * * *', () => {
        require('./lib/result-prompts').run(db, features.push)
          .then((n) => { if (n) console.log(`[results] asked about ${n} event${n === 1 ? '' : 's'} from yesterday`); })
          .catch((e) => console.error('[results] morning asks:', e.message));
      }, { timezone: CONSOLE_TZ });
    } catch (err) { console.error('[results] cron:', err.message); }
    // The weekly review (lib/weekly-review.js; bankroll catalogue 34): Monday 09:00 ET, last week's result, its best
    // and worst and the player's goals, to every player who played last week. Gated as every player push is.
    try {
      cron.schedule('0 9 * * 1', async () => {
        try {
          const { rates } = await fetchExchangeRates();
          const n = await require('./lib/weekly-review').run(db, features.push, { rates });
          if (n) console.log(`[weekly] sent ${n} review${n === 1 ? '' : 's'}`);
        } catch (e) { console.error('[weekly] reviews:', e.message); }
      }, { timezone: CONSOLE_TZ });
    } catch (err) { console.error('[weekly] cron:', err.message); }
    // The monthly bankroll copy (lib/monthly-export.js): the 1st of each month, 10:00 ET, to players who turned it on.
    {
      const gate = monthlyExport.decision();
      console.log(`[export] monthly copy is ${gate.on ? 'ON' : 'OFF'} (${gate.why})`);
      if (gate.on) {
        try {
          cron.schedule('0 10 1 * *', () => {
            monthlyExport.sendDue({ getDb: () => db, saveDatabase, sendMail, zip: require('./lib/zip').zip })
              .then((n) => { if (n) console.log(`[export] monthly copy sent to ${n} player${n === 1 ? '' : 's'}`); })
              .catch((e) => console.error('[export] monthly copy:', e.message));
          }, { timezone: CONSOLE_TZ });
        } catch (err) { console.error('[export] monthly copy cron:', err.message); }
      }
    }
    // Weekly backer email digest — Sunday 18:00 ET.
    try {
      cron.schedule('0 18 * * 0', () => { sendBackerWeeklyDigests(); }, { timezone: CONSOLE_TZ });
    } catch (err) {
      console.error('Backer digest cron setup error:', err.message);
    }
    // The settling-day reminder, a Discord DM to the player (lib/discord-settle.js): Sunday 09:00 ET,
    // three hours before settlement. Off unless DISCORD_BOT_TOKEN and DISCORD_USER_ID are set (and
    // this is production, or DISCORD_DM=1); the decision is logged on every boot.
    try {
      const gate = discordSettle.decision();
      console.log(`[discord] settling-day DM is ${gate.on ? 'ON' : 'OFF'} (${gate.why})`);
      if (gate.on) {
        cron.schedule('0 9 * * 0', () => {
          discordSettle.runReminder(db, { backers: settleReminderBackers, save: saveDatabase })
            .then((r) => console.log(`[discord] settling-day DM: ${r.sent ? 'sent' : 'not sent'} (${r.why})`))
            .catch((err) => console.error('[discord] settling-day DM failed:', err && err.message));
        }, { timezone: CONSOLE_TZ });
        // Sunday noon, settlement time (owner, 2026-10-25): a gentle DM to each backer not at $0 whose
        // Discord id is on file, then the player's list of who pays whom and who was reached. Once per
        // recipient per Sunday.
        cron.schedule('0 12 * * 0', () => {
          discordSettle.runNoonReminder(db, { backers: settleNoonBackers, save: saveDatabase })
            .then((r) => console.log(`[discord] Sunday noon: ${r.sent ? 'sent' : 'not sent'} (${r.why}); ` +
              `reached ${r.reached.length}, no Discord id ${r.missing.length}, failed ${r.failed.length}`))
            .catch((err) => console.error('[discord] Sunday noon failed:', err && err.message));
        }, { timezone: CONSOLE_TZ });
      }
    } catch (err) {
      console.error('[discord] reminder setup error:', err.message);
    }
    // Backer delivery (docs/bankroll-merge.md §6.7): say whether this instance may message a backer,
    // and where the page reads its roster from, in the log of every boot. The sweep that delivers
    // posted shares is scheduled only where delivery is on.
    try {
      const gate = backerSurface.deliveryDecision();
      console.log(`[backers] delivery is ${gate.on ? 'ON' : 'OFF'} on this instance (${gate.why})` +
        (gate.on ? '' : ': no push, text or digest email will be sent'));
      console.log(`[backers] page source: ${backerSurface.pageSource()}` +
        (backerSurface.pageSource() === 'sql' ? ' (backers table, console_records as the fallback)' : ' (console_records; BACKER_PAGE_SOURCE=sql switches it)'));
      if (gate.on) cron.schedule('* * * * *', () => { runBackerSweep(); }, { timezone: CONSOLE_TZ });
    } catch (err) {
      console.error('[backers] delivery setup error:', err.message);
    }
    // The dashboard import (Phase 5): is the pull on here (LEDGER_TOKEN), and clear staged payloads
    // (backer tokens, phones, emails) 7 days after their commit, at boot and nightly.
    try {
      console.log(moneyImport.pull.bootLine());
      const purge = async () => {
        const n = moneyImport.purgePayloads(db);
        if (n) { await saveDatabase(); console.log(`[money-import] cleared the payload of ${n} import run(s)`); }
      };
      purge().catch((e) => console.error('[money-import] payload purge failed:', e.message));
      cron.schedule('40 4 * * *', () => { purge().catch((e) => console.error('[money-import] payload purge failed:', e.message)); }, { timezone: CONSOLE_TZ });
    } catch (err) {
      console.error('[money-import] setup error:', err.message);
    }
    // Staking settlement rules (lib/staking/settlement.js DEFAULT_RULES, docs/bankroll-merge.md §10).
    console.log(`[staking] settlement rules: ${STAKING_RULES.custom ? 'custom ' + JSON.stringify(STAKING_RULES.rules) : 'the defaults'}` +
      (STAKING_RULES.errors.length ? ` (STAKING_SETTLEMENT_RULES ignored in part: ${STAKING_RULES.errors.join('; ')})` : ''));
    // Backer-roster seam: pull the current roster from the dashboard at boot +
    // hourly (:35, offset from the mtt-emit :15), self-disables w/o token.
    try {
      syncBackerRoster();
      cron.schedule('35 * * * *', () => { syncBackerRoster(); }, { timezone: CONSOLE_TZ });
    } catch (err) {
      console.error('[roster] cron setup error:', err.message);
    }
    // MTT-feed seam: re-ingest hourly at :20 (the watcher emits at :15) and mirror the
    // feed rows to production. Boot ingest already ran in initDatabase; the boot push
    // here catches anything ingested while the server was down. Both self-disable
    // appropriately (no ./mtt-feed → ingest no-ops; no SYNC_TOKEN → push no-ops).
    try {
      pushMttFeedToProd();
      cron.schedule('20 * * * *', async () => {
        await ingestMttFeed();
        await ingestOnlineFeed();
        // Before the push, so the push carries this hour's coordinates.
        await resolveVenueCoords('VenueCoords').catch((e) => console.error('[VenueCoords] pass failed:', e.message));
        await pushMttFeedToProd();
      }, { timezone: CONSOLE_TZ });
    } catch (err) {
      console.error('[MTT feed] cron setup error:', err.message);
    }
    // TestFlight watchdog: GitHub force-fails a build at 600s when the Mac takes
    // the job during a brief "dark wake" and then sleeps again, and nothing
    // retries it — #91 sat unshipped for three days that way. Re-dispatches
    // master HEAD when the newest run carries that signature, capped per SHA.
    // Ticks at :05/:25/:45, clear of the mtt-emit :15, feed ingest :20 and
    // roster :35. Opt-in via TESTFLIGHT_WATCHDOG so only this box runs it:
    // Render has no gh, no runner, and no business dispatching builds.
    try {
      if (process.env.TESTFLIGHT_WATCHDOG === '1') {
        const { runWatchdog } = require('./scripts/testflight-watchdog');
        cron.schedule('5,25,45 * * * *', () => {
          runWatchdog().catch((err) => console.error('[testflight] watchdog error:', err.message));
        }, { timezone: CONSOLE_TZ });
        console.log('[testflight] sleep-kill watchdog armed (:05, :25, :45)');
        // Nightly build (owner, 2026-10-13): commits carry [skip ci], so master ships once a night,
        // from 04:00 Eastern on the first half-hour tick where nothing is in the way (a live run,
        // a session's .testflight-hold, a deploy not yet serving HEAD). Ticks to 09:30; the 05:00
        // tick can fall in the nightly pm2 restart, which 05:30 covers. TESTFLIGHT_NIGHTLY=0 turns it off.
        if (process.env.TESTFLIGHT_NIGHTLY !== '0') {
          const { runNightly } = require('./scripts/testflight-nightly');
          cron.schedule('0,30 4-9 * * *', () => {
            runNightly().catch((err) => console.error('[testflight-nightly] error:', err.message));
          }, { timezone: CONSOLE_TZ });
          console.log('[testflight-nightly] nightly build armed (04:00–09:30 Eastern)');
        }
      }
    } catch (err) {
      console.error('[testflight] watchdog setup error:', err.message);
    }
    // Render deploy-failure watchdog: a failed build leaves the PREVIOUS deploy
    // serving, so the site stays up and nothing shipped — on 2026-09-14 that ran
    // for sixteen hours and twelve builds before anyone noticed. Ticks at :10/:40,
    // clear of mtt-emit :15, feed ingest :20, roster :35 and testflight :05/:25/:45.
    // Opt-in, and box-only on purpose: a watchdog inside the deploy cannot report
    // its own failure to deploy.
    try {
      if (process.env.RENDER_DEPLOY_WATCHDOG === '1') {
        const { runWatchdog: runRenderWatchdog } = require('./scripts/render-deploy-watchdog');
        cron.schedule('10,40 * * * *', () => {
          runRenderWatchdog().catch((err) => console.error('[render] watchdog error:', err.message));
        }, { timezone: CONSOLE_TZ });
        console.log('[render] deploy-failure watchdog armed (:10, :40)');
      }
    } catch (err) {
      console.error('[render] watchdog setup error:', err.message);
    }
  });

  const shutdown = () => {
    console.log('Shutting down...');
    for (const [, clients] of sseClients) {
      for (const res of clients) res.end();
    }
    sseClients.clear();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
});
