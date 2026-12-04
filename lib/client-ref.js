'use strict';
/*
 * A write sent again is answered, never run twice (docs/catalogues/bankroll-standard 19, 2026-12-04: logging with no
 * signal). The app's queue (vite-app/src/utils/write-queue.js) gives every write it may have to resend an
 * X-Client-Ref; the first time a ref arrives the route runs as usual and its answer is kept against (user, ref); any
 * later request with that ref gets that answer back with X-Client-Ref-Replay: 1, and the route never sees it. A request
 * the server never answered (the phone lost signal on the way back) is safe to send again for the same reason.
 *
 * Kept: answers below 300, and the refusals that are final (400-499 but 408 and 429), so a queued write the server
 * refused is refused again rather than retried. Not kept: 5xx, 408, 429 (worth another try). Refs are kept 30 days.
 * A request without the header, or a GET, is untouched.
 */

const REF = /^[A-Za-z0-9_-]{8,64}$/;
const KEEP_DAYS = 30;

function migrate(db) {
  db.run(`CREATE TABLE IF NOT EXISTS client_refs (
    user_id INTEGER NOT NULL,
    ref TEXT NOT NULL,
    status INTEGER NOT NULL,
    body TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, ref)
  )`);
  db.run(`DELETE FROM client_refs WHERE created_at < datetime('now', '-${KEEP_DAYS} days')`);
}

const final = (s) => s < 300 || (s >= 400 && s < 500 && s !== 408 && s !== 429);

/**
 * Express middleware for the paths whose writes the queue sends. deps: { getDb, saveDatabase, authenticateToken }.
 * Mount it with app.use(paths, ...) BEFORE those routes: it authenticates only a request that carries a ref.
 */
function middleware({ getDb, saveDatabase, authenticateToken }) {
  const remember = (req, res, next) => {
    const ref = req.get('X-Client-Ref');
    if (!REF.test(ref)) return res.status(400).json({ error: 'X-Client-Ref must be 8 to 64 letters, digits, - or _' });
    const uid = Number(req.user && req.user.id);
    if (!uid) return next();   // a guest (id 0) keeps nothing on the server to resend
    const db = getDb();
    const st = db.prepare('SELECT status, body FROM client_refs WHERE user_id = ? AND ref = ?');
    st.bind([uid, ref]);
    const seen = st.step() ? st.getAsObject() : null;
    st.free();
    if (seen) {
      res.set('X-Client-Ref-Replay', '1');
      return res.status(seen.status).type('application/json').send(seen.body == null ? '{}' : seen.body);
    }
    const json = res.json.bind(res);
    res.json = (body) => {
      const status = res.statusCode;
      if (final(status)) {
        try {
          db.run('INSERT OR IGNORE INTO client_refs (user_id, ref, status, body, created_at) VALUES (?, ?, ?, ?, datetime(\'now\'))',
            [uid, ref, status, JSON.stringify(body === undefined ? {} : body)]);
          Promise.resolve(saveDatabase()).catch(() => {});
        } catch (e) { console.error('[client-ref]', e.message); }
      }
      return json(body);
    };
    return next();
  };
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || !req.get('X-Client-Ref')) return next();
    return authenticateToken(req, res, () => remember(req, res, next));
  };
}

module.exports = { migrate, middleware, REF };
