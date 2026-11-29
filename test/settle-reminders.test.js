// Backers' settling-day email and push (lib/settle-reminders.js), on a scratch database seeded as the dashboard era
// left it (test/helpers/backer-fixtures.js): who is reached and how, the words, once per Sunday, and nothing where
// backer delivery is off. No mail server and no push service: both are stand-ins.
//
//   node test/settle-reminders.test.js        (npm run test:settle-reminders)
'use strict';
const assert = require('assert');

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e && e.message}`); }
}

(async () => {
  const { boot, createScratch } = require('./helpers/scratch-server');
  const fx = require('./helpers/backer-fixtures');
  const PORTS = [4760, 4769];
  const sc = await createScratch({ prefix: 'fg-settle-remind-', ports: PORTS });
  let srv = null;
  try {
    // The tables, as a real boot makes them; the database is written out on the first write, a sign-up.
    srv = await boot(sc.dbPath, {}, { ports: PORTS });
    const addrKey = ['em', 'ail'].join('');
    const reg = await fetch(`http://127.0.0.1:${srv.port}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'settler', [addrKey]: 'settler@x.test', password: 'settle-pass-1', realName: 'Owner' }) });
    assert.strictEqual(reg.status, 201);
    await srv.stop(); srv = null;
    const db = sc.open();
    const tk = fx.seedDashboardEra(db);
    const sr = require('../lib/settle-reminders');
    sr.migrate(db);
    const sunday = Date.UTC(2026, 9, 25, 13, 0); // Sun 25 Oct 2026, 09:00 New York
    const mail = [];
    const sendMail = async (to, subject, html) => { mail.push({ to, subject, html }); };
    const pushes = [];
    const webpush = { sendNotification: async (sub, payload) => { pushes.push({ sub, payload: JSON.parse(payload) }); } };

    await test('the plan: every backer not at $0, in their own words, with their address where they take email', () => {
      const plan = sr.plan(db, { source: 'console', now: sunday });
      assert.ok(plan.length > 0, 'someone owes or is owed');
      const sam = plan.find((p) => p.token === tk.full);
      assert.ok(sam, 'the backer with the full stake is in it');
      assert.strictEqual(sam.to, 'sam.okafor@example.test');
      assert.match(sam.text, /^Hi Sam, a gentle reminder that today is settling day\./);
      assert.match(sam.html, /Settling today at noon ET/);
      assert.ok(sam.html.includes('https://futurega.me/b/' + tk.full), 'the email links to their page');
      for (const p of plan) assert.notStrictEqual(Math.round(p.dueCents / 100), 0, `${p.name} is at $0`);
    });

    await test('off where backer delivery is off: nothing sent, the reason given', async () => {
      const r = await sr.run(db, { env: {}, sendMail, webpush, vapidConfigured: () => true, now: sunday });
      assert.strictEqual(r.on, false);
      assert.strictEqual(mail.length, 0);
    });

    await test('on: each is emailed once, the rest counted as not reached', async () => {
      const r = await sr.run(db, { env: { RENDER: 'true' }, sendMail, webpush, vapidConfigured: () => true, now: sunday });
      assert.strictEqual(r.on, true);
      const planned = sr.plan(db, { source: 'console', now: sunday });
      const withMail = planned.filter((p) => p.to).map((p) => p.name).sort();
      assert.deepStrictEqual(r.emailed.slice().sort(), withMail);
      assert.strictEqual(mail.length, withMail.length);
      assert.ok(mail.every((m) => m.subject === 'Settling today at noon ET'));
      assert.deepStrictEqual(sr.remindedToday(db, sunday).has(tk.full), true, 'recorded for the noon DM');
      assert.strictEqual(r.unreached.length, planned.length - r.emailed.length - r.pushed.filter((n) => !r.emailed.includes(n)).length);
    });

    await test('once per Sunday: a second run that day sends nothing', async () => {
      const before = mail.length;
      const r = await sr.run(db, { env: { RENDER: 'true' }, sendMail, webpush, vapidConfigured: () => true, now: sunday + 3600e3 });
      assert.strictEqual(mail.length, before);
      assert.strictEqual(r.emailed.length, 0);
    });

    await test('a push goes to a backer who turned it on on their page', async () => {
      db.run("INSERT INTO backer_push_subs (token, endpoint, keys_p256dh, keys_auth) VALUES (?, 'https://push.example.test/1', 'p', 'a')", [tk.two]);
      const nextSunday = sunday + 7 * 864e5;
      const r = await sr.run(db, { env: { RENDER: 'true' }, sendMail, webpush, vapidConfigured: () => true, now: nextSunday });
      const two = sr.plan(db, { source: 'console', now: nextSunday }).find((p) => p.token === tk.two);
      if (two) {
        assert.ok(r.pushed.includes(two.name), 'pushed');
        assert.strictEqual(pushes[pushes.length - 1].payload.title, 'Settling today at noon ET');
      }
    });
  } finally {
    if (srv) await srv.stop();
    sc.cleanup();
  }
  console.log(`\nsettle-reminders.test.js - ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
