import React, { useState } from 'react';
import { API_URL } from '../utils/api.js';

/* Settling-day reminders, tested from Admin (owner, 2026-11-29: "let's do discord"; the test route had no button).
   The Discord buttons send what Sunday would, marked as a test, to the player's own Discord only, never to a backer:
   the 9 AM list of who pays whom, or the noon run with each backer's message under it; the answer says why when
   nothing went (no bot token, no user id, Discord refusing the DM). The backers hear by email and push at 9 AM
   (lib/settle-reminders.js: Discord reaches only people who share a server with the bot); the preview lists who
   would get what, and how, without sending. The routes are the owner's only. */
export default function DiscordTest({ token }) {
  const [busy, setBusy] = useState(null);
  const [out, setOut] = useState(null);
  const [preview, setPreview] = useState(null);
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
  const look = async () => {
    setBusy('preview');
    setOut(null);
    try {
      const r = await fetch(`${API_URL}/admin/settle-reminders/preview`, { headers: { Authorization: 'Bearer ' + token } });
      const d = await r.json().catch(() => ({}));
      if (r.status === 403) setOut({ ok: false, text: 'Only the owner’s account can see this.' });
      else if (!r.ok) setOut({ ok: false, text: d.error || `The server answered ${r.status}.` });
      else setPreview(d);
    } catch (e) {
      setOut({ ok: false, text: 'No connection.' });
    }
    setBusy(null);
  };
  const how = (b) => [b.email ? `email to ${b.email}` : null, b.push ? 'push' : null].filter(Boolean).join(' and ') || 'not reached: no email on file and no push';
  return (
    <section className="parser-eval" aria-label="Discord reminders">
      <h3 className="an-cell an-sec">Settling-day reminders</h3>
      <p className="an-p">Sundays at 9 AM ET: each backer who owes or is owed gets an email (and a push, if they turned it on on their page). You get a Discord DM at 9 AM and noon listing who pays whom; each name opens your chat with them.</p>
      <div className="parser-eval-actions">
        <button type="button" className="parser-eval-btn ctl" disabled={!!busy} onClick={() => send(false)}>{busy === 'morning' ? 'Sending…' : 'Test the 9 AM DM'}</button>
        <button type="button" className="parser-eval-btn ctl" disabled={!!busy} onClick={() => send(true)}>{busy === 'noon' ? 'Sending…' : 'Test the noon DMs'}</button>
        <button type="button" className="parser-eval-btn ctl" disabled={!!busy} onClick={look}>{busy === 'preview' ? 'Loading…' : 'Preview the backers’ reminders'}</button>
      </div>
      {out && <p className={'an-p' + (out.ok ? '' : ' parser-eval-err')} role="status">{out.text}</p>}
      {preview && (
        <div role="status">
          {!preview.on && <p className="an-p">Emails and pushes go out from futurega.me only; this copy sends none.</p>}
          {!preview.backers.length
            ? <p className="an-p">Every backer is at $0 right now: Sunday would send nothing.</p>
            : preview.backers.map((b) => (
              <p className="an-p" key={b.name + b.text}><b>{b.name}</b> ({how(b)}): {b.text}</p>
            ))}
        </div>
      )}
    </section>
  );
}
