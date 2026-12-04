// Every screen agrees to the cent (docs/catalogues/bankroll-standard 23): over one made-up history in three currencies
// (tournament results in USD and EUR, cash sessions in USD and GBP, expenses and income in USD and EUR, deposits), with
// the ECB rates of each day seeded, the Overview's ledger, Reports, Analytics and the cash stats give every result the
// same figure to the cent, and the same totals (within the half-cent each screen may round an item by). The way
// PokerKit holds the replayer: one history, every reader, one answer.
//
//   npm run test:money-agree        (ports 5080-5089; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

const round2 = (v) => Math.round(v * 100) / 100;

(async () => {
  const { test, done } = runner('money-agree');
  const sc = await createScratch({ prefix: 'fg-agree-', ports: [5080, 5089] });
  // The history's days and their rates: EUR and GBP move every day, so a conversion at the wrong day is caught.
  const days = [];
  for (let i = 0; i < 40; i++) { const d = new Date(Date.UTC(2026, 0, 5 + i * 7)); days.push(d.toISOString().slice(0, 10)); }
  const d0 = sc.open();
  d0.run('CREATE TABLE IF NOT EXISTS fx_daily (day TEXT PRIMARY KEY, rates TEXT NOT NULL)');
  days.forEach((day, i) => d0.run('INSERT OR REPLACE INTO fx_daily (day, rates) VALUES (?, ?)', [day, JSON.stringify({ EUR: 0.8 + i * 0.005, GBP: 0.7 + i * 0.004 })]));
  const T = [];
  days.forEach((day, i) => {
    const eur = i % 3 === 0;
    d0.run(`INSERT INTO tournaments (event_number, event_name, date, time, buyin, game_variant, venue, notes, currency)
            VALUES (?, ?, ?, '12:00 PM', ?, 'NLH', ?, '', ?)`, [String(i + 1), `Event ${i + 1}`, day, 100 + (i % 5) * 75, eur ? 'Personal' : 'Agree Test Series', eur ? 'EUR' : null]);
    T.push(d0.exec('SELECT last_insert_rowid()')[0].values[0][0]);
  });
  sc.save(d0); d0.close();

  const srv = await boot(sc.dbPath, {}, { ports: [5080, 5089] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const tok = (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'agreer', email: 'agreer@x.test', password: 'agree-pass-1234', realName: 'A' }) })).json()).token;
    const must = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
    // 40 results: every third in EUR; a cash in about one in four, re-entries now and then.
    for (let i = 0; i < T.length; i++) {
      const cashed = i % 4 === 1;
      must(await call('POST', '/tracking', { tournamentId: T[i], numEntries: 1 + (i % 3 === 2 ? 1 : 0), cashed, cashAmount: cashed ? 250 + i * 37 : 0, finishPlace: cashed ? 9 : null }, tok), 'result ' + i);
    }
    // 20 cash sessions: every other in GBP, with tips and expenses.
    for (let i = 0; i < 20; i++) {
      const day = days[i * 2];
      must(await call('POST', '/cash-sessions', { game: 'NLH', stakes: '2/5', buyIn: 500 + i * 13, cashOut: 300 + i * 61, tips: i % 2 ? 7 : 0, expenses: i % 5 ? 0 : 12,
        currency: i % 2 ? 'GBP' : 'USD', room: 'Room ' + (i % 3), startedAt: `${day}T19:00:00.000Z`, endedAt: `${day}T23:30:00.000Z`, date: day }, tok), 'session ' + i);
    }
    // 10 expenses and income, every third in EUR.
    for (let i = 0; i < 10; i++) {
      must(await call('POST', '/bankrolls/transactions', { kind: i % 4 === 3 ? 'income' : 'expense', category: i % 4 === 3 ? 'rakeback' : 'food',
        amount: 12.5 + i * 3.25, currency: i % 3 ? 'USD' : 'EUR', date: days[i * 3 + 1] }, tok), 'transaction ' + i);
    }
    must(await call('POST', '/bankrolls/adjustments', { bankroll: 'main', kind: 'deposit', amount: 10000, date: '2026-01-01' }, tok), 'deposit');

    const ledger = must(await call('GET', '/bankrolls/ledger?currency=USD', undefined, tok), 'ledger');
    const summary = must(await call('GET', '/bankrolls/summary?currency=USD', undefined, tok), 'summary');
    const facts = must(await call('GET', '/bankrolls/reports?currency=USD', undefined, tok), 'reports').facts;
    const analytics = must(await call('GET', '/analytics?currency=USD', undefined, tok), 'analytics');
    const stats = must(await call('GET', '/cash-sessions/stats?currency=USD', undefined, tok), 'cash stats');
    const bySource = (s) => ledger.entries.filter((e) => e.source === s);
    const near = (a, b, n, what) => assert.ok(Math.abs(a - b) <= 0.005 * n + 1e-9, `${what}: ${a} against ${b} (allowed ${0.005 * n})`);

    await test('the history is all there: 40 results, 20 sessions, 10 expenses and income, 1 deposit', async () => {
      assert.deepStrictEqual([bySource('tournaments').length, bySource('cash-sessions').length, bySource('transactions').length, bySource('adjustments').length], [40, 20, 10, 1]);
    });
    await test('every tournament result: the ledger and Reports give the same figure, to the cent', async () => {
      const rep = new Map(facts.filter((f) => f.type === 'tournament').map((f) => [Number(String(f.id).replace(/\D/g, '')), f.profit]));
      for (const e of bySource('tournaments')) {
        const r = rep.get(Number(e.ref.id));
        assert.ok(r !== undefined, 'a result Reports does not have: ' + e.ref.id);
        assert.strictEqual(round2(e.amount_display), round2(r), `result ${e.ref.id} (${e.currency}) on ${e.date}`);
      }
    });
    await test('every cash session: the ledger and Reports agree to the cent', async () => {
      const rep = new Map(facts.filter((f) => f.type === 'cash').map((f) => [Number(String(f.id).replace(/\D/g, '')), f.profit]));
      for (const e of bySource('cash-sessions')) assert.strictEqual(round2(e.amount_display), round2(rep.get(Number(e.ref.id))), `session ${e.ref.id} (${e.currency})`);
    });
    await test('every expense and income: the ledger and Reports agree to the cent', async () => {
      const rep = new Map(facts.filter((f) => f.type === 'expense' || f.type === 'income').map((f) => [Number(String(f.id).replace(/\D/g, '')), f.profit]));
      for (const e of bySource('transactions')) assert.strictEqual(round2(e.amount_display), round2(rep.get(Number(e.ref.id))), `transaction ${e.ref.id} (${e.currency})`);
    });
    await test('tournaments in total: the Overview, Reports and Analytics', async () => {
      const ov = summary.all.by_source.tournaments;
      const rp = facts.filter((f) => f.type === 'tournament').reduce((a, f) => a + f.profit, 0);
      near(ov, rp, 40, 'Overview against Reports');
      near(ov, analytics.totals.profit, 40, 'Overview against Analytics');
    });
    await test('cash in total: the Overview, Reports and the cash stats', async () => {
      const ov = summary.all.by_source['cash-sessions'];
      const rp = facts.filter((f) => f.type === 'cash').reduce((a, f) => a + f.profit, 0);
      near(ov, rp, 20, 'Overview against Reports');
      near(ov, stats.overall.net, 20, 'Overview against the cash stats');
    });
    await test('the balance is the deposits plus every result, and the running total ends there', async () => {
      const results = summary.all.by_source.tournaments + summary.all.by_source['cash-sessions'] + summary.all.by_source.transactions;
      near(summary.all.results, results, 3, 'results by source');
      near(summary.all.balance, 10000 + summary.all.results, 1, 'the balance');
      near(ledger.entries[ledger.entries.length - 1].total_display, summary.all.balance, 71, 'the running total\'s last figure');
    });
    await test('a EUR result counts at its own day\'s rate, not today\'s', async () => {
      const e = bySource('tournaments').find((x) => x.currency === 'EUR' && x.date === days[3]);
      const i = 3, rate = 0.8 + i * 0.005;
      assert.ok(e, 'the EUR result of ' + days[3]);
      assert.strictEqual(round2(e.amount_display), round2(e.amount / rate));
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
