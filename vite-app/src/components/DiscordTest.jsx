import React, { useState } from 'react';
import { API_URL } from '../utils/api.js';

/* The settling-day Discord DMs (lib/discord-settle.js), tested from Admin (owner, 2026-11-29: "let's do discord"; the
   test route had no button). Each button sends what Sunday would, marked as a test, to the player's own Discord only,
   never to a backer: the 9 AM list of who pays whom, or the noon run with each backer's message under it. The answer
   says why when nothing went (no bot token, no user id, Discord refusing the DM). The route is the owner's only. */
export default function DiscordTest({ token }) {
  const [busy, setBusy] = useState(null);
  const [out, setOut] = useState(null);
  const send = async (noon) => {
    setBusy(noon ? 'noon' : 'morning');
    setOut(null);
    try {
      const r = await fetch(`${API_URL}/admin/discord-settle/test${noon ? '?noon=1' : ''}`, { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
      const d = await r.json().catch(() => ({}));
      if (r.status === 403) setOut({ ok: false, text: 'Only the owner’s account can send a test.' });
      else if (d.sent) setOut({ ok: true, text: 'Sent. Check your Discord direct messages.' });
      else setOut({ ok: false, text: `Not sent: ${d.why || d.error || `the server answered ${r.status}`}.` });
    } catch (e) {
      setOut({ ok: false, text: 'Not sent: no connection.' });
    }
    setBusy(null);
  };
  return (
    <section className="parser-eval" aria-label="Discord reminders">
      <h3 className="an-cell an-sec">Discord reminders</h3>
      <p className="an-p">Sundays at 9 AM and noon ET: a DM to you listing who pays whom, and at noon one to each backer with a Discord id on their card. A test sends Sunday's message to your Discord only.</p>
      <div className="parser-eval-actions">
        <button type="button" className="parser-eval-btn ctl" disabled={!!busy} onClick={() => send(false)}>{busy === 'morning' ? 'Sending…' : 'Test the 9 AM DM'}</button>
        <button type="button" className="parser-eval-btn ctl" disabled={!!busy} onClick={() => send(true)}>{busy === 'noon' ? 'Sending…' : 'Test the noon DMs'}</button>
      </div>
      {out && <p className={'an-p' + (out.ok ? '' : ' parser-eval-err')} role="status">{out.text}</p>}
    </section>
  );
}
