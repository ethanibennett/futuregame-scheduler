// Ask your bankroll (lib/bankroll-ask.js; docs/catalogues/bankroll-standard 33): the model only picks filters from the
// player's own lists; anything else it says is dropped, and no amount ever goes to it. The route runs here on an Express
// app with a stand-in model (no key, no network), and once on a scratch server, where with no key it is a 503.
//
//   npm run test:bankroll-ask        (ports 5170-5179; a scratch server)
'use strict';
const assert = require('assert');
const express = require('express');
const ask = require('../lib/bankroll-ask');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

const OPTIONS = {
  types: [{ key: 'tournament', label: 'Tournaments' }, { key: 'cash', label: 'Cash' }, { key: 'expenses', label: 'Expenses' }],
  rooms: [{ key: 'parx casino', label: 'Parx Casino' }, { key: 'borgata', label: 'Borgata' }],
  games: [{ key: 'nlh', label: 'NLH' }],
  stakes: [{ key: 'cs:5/10', label: '5/10' }, { key: 'cs:2/5', label: '2/5' }],
  weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((label, i) => ({ key: String(i), label })),
  dayparts: [{ key: 'evening', label: 'Evening' }],
  formats: [{ key: 'live', label: 'Live' }, { key: 'online', label: 'Online' }],
  reports: [{ key: 'room', label: 'Room' }, { key: 'weekday', label: 'Day of week' }],
  years: ['2026', '2025'],
};

(async () => {
  const { test, done } = runner('bankroll-ask');
  const q = ask.cleanBody({ question: 'hourly at Parx 5/10 on weekends this year', today: '2026-12-04', options: OPTIONS });

  await test('the prompt carries the question and the lists, never an amount', () => {
    const text = ask.promptText(q);
    assert.ok(text.includes('<question>hourly at Parx 5/10 on weekends this year</question>'));
    assert.ok(text.includes('parx casino: Parx Casino') && text.includes('cs:5/10: 5/10') && text.includes('This year" is y2026'));
    assert.ok(!/\$\d/.test(text));
  });
  await test('an answer is held to the lists: an invented room, a year not played, an unknown report are dropped', () => {
    const a = ask.cleanAnswer({ range: 'y2019', types: ['cash', 'poker'], rooms: ['parx casino', 'wynn'], games: [], stakes: ['cs:5/10'],
      weekdays: ['5', '6', '9'], dayparts: [], formats: [], report: 'nope', metric: 'hourly', note: 'No room called Wynn.' }, q);
    assert.deepStrictEqual(a.filters, { range: 'all', types: ['cash'], rooms: ['parx casino'], games: [], stakes: ['cs:5/10'], weekdays: ['5', '6'], dayparts: [], formats: [] });
    assert.deepStrictEqual([a.report, a.metric, a.note], [null, 'hourly', 'No room called Wynn.']);
    assert.strictEqual(ask.cleanAnswer({ range: 'y2026', metric: 'jackpot' }, q).filters.range, 'y2026');
    assert.strictEqual(ask.cleanAnswer({ range: 'y2026', metric: 'jackpot' }, q).metric, 'net');
  });
  await test('an empty question is refused; the tool is strict-shaped (every field required)', () => {
    assert.ok(ask.cleanBody({ question: '  ' }).error);
    const t = ask.toolFor();
    assert.deepStrictEqual(t.input_schema.required.sort(), Object.keys(t.input_schema.properties).sort());
  });
  await test('the route: the model is asked once with the tool, and its answer comes back cleaned', async () => {
    const app = express();
    app.use(express.json());
    const auth = (req, res, next) => { req.user = { id: 7 }; next(); };
    let seen = null;
    ask.mountRoutes(app, {
      authenticateToken: auth, requireRegistered: (req, res, next) => next(), env: { ANTHROPIC_API_KEY: 'test-key-not-real' },
      makeClient: () => ({}),
      callTool: async (client, request, name) => { seen = { request, name }; return { input: { range: 'y2026', types: ['cash'], rooms: ['parx casino'], games: [], stakes: ['cs:5/10'], weekdays: ['5', '6'], dayparts: [], formats: [], report: 'weekday', metric: 'hourly', note: '' } }; },
    });
    const server = app.listen(0);
    try {
      const port = server.address().port;
      const r = await fetch(`http://127.0.0.1:${port}/api/bankrolls/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'hourly at Parx 5/10 on weekends this year', today: '2026-12-04', options: OPTIONS }) });
      const j = await r.json();
      assert.strictEqual(r.status, 200, JSON.stringify(j));
      assert.strictEqual(seen.name, 'set_filters');
      assert.strictEqual(seen.request.tools[0].strict, true);
      assert.deepStrictEqual([j.filters.range, j.filters.rooms, j.filters.stakes, j.filters.weekdays, j.report, j.metric], ['y2026', ['parx casino'], ['cs:5/10'], ['5', '6'], 'weekday', 'hourly']);
    } finally { server.close(); }
  });

  // A real server with no key: the screen keeps its filters.
  const sc = await createScratch({ prefix: 'fg-ask-', ports: [5170, 5179] });
  const srv = await boot(sc.dbPath, { ANTHROPIC_API_KEY: '' }, { ports: [5170, 5179] });
  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const tok = (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'askera', email: 'askera@x.test', password: 'asker-pass-1234', realName: 'A' }) })).json()).token;
    await test('no key: 503, and an empty question 400', async () => {
      const post = (body) => fetch(base + '/api/bankrolls/ask', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      assert.strictEqual((await post({ question: 'net this year', options: OPTIONS })).status, 503);
      assert.strictEqual((await post({ question: '' })).status, 400);
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
