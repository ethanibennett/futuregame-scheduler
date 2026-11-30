// A results file's columns read by Claude (lib/csv-columns.js; 2026-11-29): the request and the answer held to the
// import screen's own terms, through the real route on an in-process Express app with the model call stubbed (the
// live read needs ANTHROPIC_API_KEY, which runs on futurega.me).
//
//   node test/csv-columns.test.js        (npm run test:csv-columns)
'use strict';
const assert = require('assert');
const http = require('http');
const express = require('express');
const csv = require('../lib/csv-columns');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e && e.message}`); }
}

// A Poker Income style export: no published column list, so it comes through the mapping.
const HEADERS = ['Session Type', 'Start', 'End', 'Location', 'Game', 'Limit', 'Buy In', 'Cash Out', 'Tips', 'Comment'];
const ROWS = [
  ['Cash', '13/11/2026 19:05', '13/11/2026 23:40', 'Parx', 'NLH', '2/5', '500', '1240', '20', 'good table'],
  ['Tournament', '14/11/2026 12:00', '14/11/2026 18:00', 'Borgata', 'NLH', '', '600', '0', '', 'Event 3'],
];

(async () => {
  const { FIELDS, FIELDS_FOR, FIELD_LABELS } = await csv.loadFields();

  await test('the fields are the import screen\'s own (vite-app/src/utils/bankroll-csv.js)', async () => {
    assert.ok(FIELDS.some((f) => f.key === 'date') && FIELDS_FOR.cash.includes('end'));
    const tool = csv.toolFor(FIELDS);
    assert.deepStrictEqual(Object.keys(tool.input_schema.properties.columns.properties), FIELDS.map((f) => f.key));
    const sys = csv.systemText(FIELDS, FIELDS_FOR, FIELD_LABELS);
    assert.ok(/cash: date \(Start \(date and time\)\)/.test(sys), 'a cash row\'s fields with their cash labels');
  });

  await test('the body: the header and at most 8 rows, each cell cut to 60 characters', async () => {
    assert.ok(csv.cleanBody({}).error);
    assert.ok(csv.cleanBody({ headers: ['a'] }).error, 'rows needed');
    const long = 'x'.repeat(200);
    const b = csv.cleanBody({ headers: ['a', 'b'], rows: Array.from({ length: 20 }, () => [long, 'y', 'extra']) });
    assert.strictEqual(b.rows.length, csv.SAMPLE_ROWS);
    assert.strictEqual(b.rows[0][0].length, csv.CELL_CHARS);
    assert.strictEqual(b.rows[0].length, 2, 'cut to the header\'s columns');
  });

  await test('the answer: a known kind, columns that exist, none twice, none outside the kind', async () => {
    const a = csv.cleanAnswer({
      rowsAre: 'mixed', dateOrder: 'day', note: 'Check the tips column.',
      columns: { kind: 0, date: 1, end: 2, room: 3, game: 4, stakes: 5, buyin: 6, cash: 7, tips: 8, note: 9, amount: 6, place: 99 },
    }, { headers: HEADERS, FIELDS, FIELDS_FOR });
    assert.strictEqual(a.rowsAre, 'mixed');
    assert.strictEqual(a.mapping.kind, 0);
    assert.strictEqual(a.mapping.buyin, 6);
    assert.strictEqual(a.mapping.amount, -1, 'not a mixed field, and column 6 is taken');
    assert.strictEqual(a.mapping.place, -1, 'no column 99');
    assert.strictEqual(a.dayFirst, true);
    assert.strictEqual(csv.cleanAnswer({ rowsAre: 'nonsense', columns: {} }, { headers: HEADERS, FIELDS, FIELDS_FOR }).rowsAre, 'tournament');
  });

  // The route, in process: an app admin's request, the model stubbed with what a good read answers.
  let sent = null;
  const app = express();
  app.use(express.json());
  const auth = (req, res, next) => { if (!req.headers.authorization) return res.status(401).json({ error: 'no' }); req.user = { id: 7 }; next(); };
  const admin = (req, res, next) => (req.headers.authorization === 'Bearer admin' ? next() : res.status(403).json({ error: 'admins' }));
  const env = { ANTHROPIC_API_KEY: 'test-key' };
  csv.mountRoutes(app, {
    authenticateToken: auth, requireAppAdmin: admin, env, makeClient: () => ({}),
    callTool: async (client, request, name) => {
      sent = { request, name };
      return { input: { rowsAre: 'mixed', dateOrder: 'day', note: '', columns: { kind: 0, date: 1, end: 2, room: 3, game: 4, stakes: 5, buyin: 6, cash: 7, tips: 8, note: 9, place: -1 } } };
    },
  });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const at = (p) => `http://127.0.0.1:${server.address().port}${p}`;
  const post = (body, who = 'admin') => fetch(at('/api/bankrolls/import/columns'), {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: 'Bearer ' + who } : {}) }, body: JSON.stringify(body),
  });
  try {
    await test('route: signed out 401, not an admin 403, a bad body 400', async () => {
      assert.strictEqual((await post({ headers: HEADERS, rows: ROWS }, null)).status, 401);
      assert.strictEqual((await post({ headers: HEADERS, rows: ROWS }, 'someone')).status, 403);
      assert.strictEqual((await post({ headers: [] })).status, 400);
    });
    await test('route: the read, in the screen\'s terms; the model is sent the columns and the sample, thinking at low effort', async () => {
      const r = await post({ headers: HEADERS, rows: ROWS });
      assert.strictEqual(r.status, 200);
      const d = await r.json();
      assert.strictEqual(d.rowsAre, 'mixed');
      assert.deepStrictEqual([d.mapping.kind, d.mapping.date, d.mapping.buyin, d.mapping.cash, d.mapping.place], [0, 1, 6, 7, -1]);
      assert.strictEqual(sent.name, 'map_columns');
      assert.strictEqual(sent.request.model, 'claude-opus-5-5');
      assert.deepStrictEqual(sent.request.thinking, { type: 'adaptive' });
      assert.deepStrictEqual(sent.request.output_config, { effort: 'low' });
      assert.strictEqual(sent.request.tools[0].strict, true);
      const props = sent.request.tools[0].input_schema.properties;
      const nullable = JSON.stringify(props).match(/"null"/g) || [];
      assert.strictEqual(nullable.length, 0, 'nothing nullable: the strict grammar takes 16 at most');
      assert.strictEqual(d.dayFirst, true);
      const msg = sent.request.messages[0].content;
      assert.ok(msg.includes('6: Buy In') && msg.includes('"Parx"'), 'the column list and the sample rows');
    });
    await test('route: without ANTHROPIC_API_KEY a 503 (the screen keeps its header-name guess)', async () => {
      delete env.ANTHROPIC_API_KEY;
      assert.strictEqual((await post({ headers: HEADERS, rows: ROWS })).status, 503);
    });
  } finally { server.close(); }
  console.log(`\ncsv-columns.test.js - ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
