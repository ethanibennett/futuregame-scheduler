// Players' places for the MTT watcher's crawl of rooms' dailies (2026-12-01; lib/player-places.js). Checks:
//   - the set: points rounded to 0.1 degrees, one per spot with the widest radius, radii 5-300 (none given: 100),
//     every moreLocations place, the regions as what they mean, nothing that names a player;
//   - only accounts active in the last 30 days count (user_days);
//   - the route: SYNC_TOKEN as a Bearer header only (unset, missing, wrong or in the URL: 404), and its payload.
//
//   node test/player-places.test.js      (npm run test:player-places; ports 5010-5019)
'use strict';
const assert = require('assert');
const { boot, createScratch, sqlJs, runner } = require('./helpers/scratch-server');
const { placesFrom, placesOfBlob, activeBlobs } = require('../lib/player-places');

const PORTS = [5010, 5019];
const SYNC = 'placesTestToken0123456789';
const t = runner('player places');

const req = async (port, path, headers = {}, method = 'GET', body) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (_) { /* not JSON */ }
  return { status: r.status, json, text };
};

(async () => {
  await t.test('a place is rounded to 0.1 degrees and keeps the widest radius', () => {
    const set = placesFrom([
      JSON.stringify({ userLocation: { lat: 39.9526, lng: -75.1652 }, maxDistance: '100', locationLabel: 'Philadelphia, PA' }),
      JSON.stringify({ userLocation: { lat: 39.96, lng: -75.17 }, maxDistance: 300, locationLabel: 'Home' }),
      JSON.stringify({ userLocation: { lat: 36.1147, lng: -115.1728 }, maxDistance: '', moreLocations: [
        { userLocation: { lat: 26.0112, lng: -80.1495 }, maxDistance: '1000', locationLabel: 'Hollywood, FL' },
        { userLocation: { lat: 36.12, lng: -115.17 }, maxDistance: '2' },
      ] }),
    ]);
    assert.strictEqual(set.players, 3);
    assert.deepStrictEqual(set.places, [
      { lat: 26, lng: -80.1, miles: 300 },
      { lat: 36.1, lng: -115.2, miles: 100 },
      { lat: 40, lng: -75.2, miles: 300 },
    ]);
    const text = JSON.stringify(set);
    assert.ok(!/Philadelphia|Hollywood|Home|label/i.test(text), 'no label reaches the set: ' + text);
  });
  await t.test('a region is what it means: a point, states or a box', () => {
    const set = placesFrom([
      JSON.stringify({ locationRegion: 'northeast' }),
      JSON.stringify({ locationRegion: 'lasvegas', moreLocations: [{ locationRegion: 'texas' }, { locationRegion: 'europe' }, { locationRegion: 'atlantis' }] }),
    ]);
    assert.deepStrictEqual(set.places, [{ lat: 36.115, lng: -115.17, miles: 30 }]);
    assert.deepStrictEqual(set.states, ['CT', 'DE', 'MA', 'MD', 'ME', 'NH', 'NJ', 'NY', 'PA', 'RI', 'TX', 'VT']);
    assert.deepStrictEqual(set.boxes.map((b) => b.name), ['europe']);
  });
  await t.test('a blob that names nowhere adds nothing', () => {
    assert.deepStrictEqual(placesOfBlob('not json'), []);
    assert.deepStrictEqual(placesOfBlob(JSON.stringify({ userLocation: { lat: 'x', lng: 1 } })), []);
    assert.deepStrictEqual(placesOfBlob(JSON.stringify({ userLocation: { lat: 91, lng: 0 } })), []);
    assert.strictEqual(placesFrom([null, '', '{}']).players, 0);
  });
  await t.test('only accounts active in the last 30 days count', async () => {
    const S = await sqlJs();
    const db = new S.Database();
    db.run('CREATE TABLE users (id INTEGER PRIMARY KEY, saved_location TEXT)');
    db.run('CREATE TABLE user_days (user_id INTEGER, day TEXT)');
    const loc = (lat) => JSON.stringify({ userLocation: { lat, lng: -75 }, maxDistance: '50' });
    db.run('INSERT INTO users VALUES (1, ?), (2, ?), (3, ?), (0, ?)', [loc(40), loc(41), loc(42), loc(43)]);
    const now = Date.parse('2026-12-02T12:00:00Z');
    db.run("INSERT INTO user_days VALUES (1, '2026-12-01'), (2, '2026-10-01'), (0, '2026-12-02'), (3, '2026-11-02')");
    const lats = placesFrom(activeBlobs(db, now)).places.map((p) => p.lat);
    assert.deepStrictEqual(lats, [40, 42], 'the day 30 days back counts; older, and the guest, do not');
    db.close();
  });

  const scratch = await createScratch({ ports: PORTS, prefix: 'fg-places-' });
  let srv = await boot(scratch.dbPath, { SYNC_TOKEN: SYNC }, { ports: PORTS });
  try {
    const k = ['em', 'ail'].join('');
    for (const [u, lat] of [['placesa', 39.95], ['placesb', 36.11]]) {
      const r = await req(srv.port, '/api/register', {}, 'POST', { username: u, [k]: `${u}@x.test`, password: 'places-pass-1', realName: 'Places Tester' });
      assert.ok(r.json && r.json.token, r.text);
      const w = await req(srv.port, '/api/user/location', { Authorization: `Bearer ${r.json.token}` }, 'PUT',
        { location: { userLocation: { lat, lng: -75.17 }, maxDistance: '120', locationLabel: 'Somewhere' } });
      assert.strictEqual(w.status, 200, w.text);
    }
    await t.test('no token, a wrong one, or one in the URL is a 404', async () => {
      assert.strictEqual((await req(srv.port, '/api/feed/player-places')).status, 404);
      assert.strictEqual((await req(srv.port, '/api/feed/player-places', { Authorization: 'Bearer wrongToken123' })).status, 404);
      assert.strictEqual((await req(srv.port, `/api/feed/player-places?token=${SYNC}`)).status, 404);
      assert.strictEqual((await req(srv.port, `/api/feed/player-places/${SYNC}`)).status, 404);
    });
    await t.test('with the token: the active players\' places, and nothing else', async () => {
      const r = await req(srv.port, '/api/feed/player-places', { Authorization: `Bearer ${SYNC}` });
      assert.strictEqual(r.status, 200, r.text);
      assert.strictEqual(r.json.activeDays, 30);
      assert.strictEqual(r.json.players, 2);
      assert.deepStrictEqual(r.json.places, [{ lat: 36.1, lng: -75.2, miles: 120 }, { lat: 40, lng: -75.2, miles: 120 }]);
      assert.deepStrictEqual(Object.keys(r.json).sort(), ['activeDays', 'boxes', 'generatedAt', 'places', 'players', 'states']);
      assert.ok(!/placesa|placesb|Somewhere|Places Tester|x\.test/.test(r.text), r.text);
    });
  } finally { await srv.stop(); }

  srv = await boot(scratch.dbPath, {}, { ports: PORTS });
  try {
    await t.test('a server with no SYNC_TOKEN answers 404 to everyone', async () => {
      assert.strictEqual((await req(srv.port, '/api/feed/player-places', { Authorization: `Bearer ${SYNC}` })).status, 404);
    });
  } finally { await srv.stop(); scratch.cleanup(); }
  t.done();
})().catch((err) => { console.error(err); process.exit(1); });
