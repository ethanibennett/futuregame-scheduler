import React, { useState, useEffect, useRef, useMemo } from 'react';
import { parseServerStamp } from '../utils/utils.js';
import { noteInstallMoment } from '../utils/attribution.js';
import { createPortal } from 'react-dom';
import Avatar from './Avatar.jsx';
import Icon from './Icon.jsx';
import { API_URL } from '../utils/api.js';
import { tokenClaims } from '../utils/session-claims.js';
import { withoutDnpMarkers } from '../utils/didnt-play.js';
import { getVenueInfo, getVenueBrandColor, normaliseDate, getToday, formatBuyin, formatLiveUpdate, parseTournamentTime, formatCurrencyAmount, MINUS } from '../utils/utils.js';
import MessageSheet from './MessageSheet.jsx';
import { plansInCommon } from '../utils/plans-in-common.js';
import { useFriendsBreaks, BreaksTimeline } from './FriendsBreaks.jsx';
import ScheduleLine from './ScheduleLines.jsx';
import './social.css';
import './features.css';

// A package offered to the group (bankroll catalogue 18): a message carrying a package's link (/p/<token>, as Staking's
// Share to a group writes it) reads as its words with a button to the package's page, where a member asks for a piece.
const PACKAGE_LINK = /(https?:\/\/[^\s]+)?\/p\/([A-Za-z0-9_-]{8,64})(?![A-Za-z0-9_-])/;
function PackageAwareText({ text }) {
  const m = PACKAGE_LINK.exec(String(text || ''));
  if (!m) return <div className="group-feed-item-text">{text}</div>;
  const words = String(text).replace(m[0], '').replace(/\s*:\s*$/, '').trim();
  return (
    <div className="group-feed-item-text">
      {words}
      <a className="btn btn-ghost ctl pk-open snap-g" href={'/p/' + m[2]} target="_blank" rel="noopener noreferrer"><span>See the package</span></a>
    </div>
  );
}

// Avatars on the r grid (a px size floored each card to 7.18r): 5r, centred in
// a 4g cell (a circle can't be whole g and whole r), the initial a trimmed
// block with its baseline on the avatar's +3r — the dashboard's recipe.
const AVATAR_5R = 'calc(var(--subrow) * 5)';
const AVATAR_3R = 'calc(var(--subrow) * 3)';
const seatedInitial = (baselineR) => ({
  display: 'block', textAlign: 'center', boxSizing: 'border-box',
  paddingTop: `calc(var(--subrow) * ${baselineR} - 1cap)`,
  textBoxTrim: 'trim-both', textBoxEdge: 'cap alphabetic',
});
// Initial baselines: 5r avatar +3r, 3r avatar +2r (cap 0.94r, centred).
const SEATED_INITIAL_5R = seatedInitial(3);
const SEATED_INITIAL_3R = seatedInitial(2);

// ── Create Group Modal ──────────────────────────────────────
function CreateGroupModal({ shareBuddies, displayName, token, onClose, onCreated }) {
  const [name, setName] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleCreate = async () => {
    if (!name.trim()) { setError('Group name is required'); return; }
    setLoading(true);
    setError('');
    try {
      const createRes = await fetch(`${API_URL}/groups`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() })
      });
      if (!createRes.ok) {
        const d = await createRes.json();
        setError(d.error || 'Failed to create group');
        setLoading(false);
        return;
      }
      const { id: groupId } = await createRes.json();

      // Send invites to selected buddies
      let inviteCount = 0;
      for (const buddy of shareBuddies) {
        if (selected.has(buddy.id)) {
          const invRes = await fetch(`${API_URL}/groups/${groupId}/members`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: buddy.username })
          });
          if (invRes.ok) inviteCount++;
        }
      }

      onCreated(inviteCount);
    } catch {
      setError('Something went wrong');
    }
    setLoading(false);
  };

  const toggleBuddy = (id) => {
    setSelected(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  return (
    <div className="create-group-modal" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="create-group-panel">
        <div className="create-group-header">
          <h3 className="create-group-title">Create Group</h3>
          <button className="create-group-close" onClick={onClose} aria-label="Close"><span>&#x2715;</span></button>
        </div>

        <label className="create-group-label">Group Name</label>
        <input
          className="create-group-input"
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder="e.g. Vegas Crew"
          maxLength={40}
          autoFocus
        />

        {shareBuddies.length > 0 && (
          <React.Fragment>
            <label className="create-group-label create-group-label--gap">Add Members</label>
            <div className="create-group-buddies">
              {shareBuddies.map(b => (
                <button
                  key={b.id}
                  className={`create-group-buddy-btn${selected.has(b.id) ? ' selected' : ''}`}
                  onClick={() => toggleBuddy(b.id)}
                >
                  <span className="create-group-buddy-avatar">
                    <Avatar src={b.avatar} username={b.username} size={AVATAR_3R} style={b.avatar ? undefined : SEATED_INITIAL_3R} />
                  </span>
                  <span className="create-group-buddy-name">{displayName(b)}</span>
                  {selected.has(b.id) && <span className="create-group-buddy-mark">&#x2713;</span>}
                </button>
              ))}
            </div>
          </React.Fragment>
        )}

        {error && <div className="create-group-error">{error}</div>}

        <button
          className="create-group-submit"
          onClick={handleCreate}
          disabled={loading || !name.trim()}
        >
          <span>{loading ? 'Creating…' : 'Create Group'}</span>
        </button>
      </div>
    </div>
  );
}

// ── Group Detail View ───────────────────────────────────────
function GroupDetailView({
  group, groupFeed, groupSchedule, fetchGroupFeed, fetchGroupSchedule,
  fetchMyGroups, shareBuddies, buddyLiveUpdates, displayName, token, onBack,
  hiddenIds = null, onBlocked = null,
}) {
  const [segment, setSegment] = useState('feed');
  // Press and hold (or right-click) a message for Report, Block and Mute (Features 38).
  const [heldMsg, setHeldMsg] = useState(null);
  const holdRef = React.useRef(null);
  const myId = tokenClaims(token)?.id;
  const holdProps = (item) => (item.type !== 'message' ? {} : {
    onPointerDown: () => { clearTimeout(holdRef.current); holdRef.current = setTimeout(() => setHeldMsg(item), 500); },
    onPointerUp: () => clearTimeout(holdRef.current),
    onPointerLeave: () => clearTimeout(holdRef.current),
    onPointerCancel: () => clearTimeout(holdRef.current),
    onContextMenu: (e) => { e.preventDefault(); setHeldMsg(item); },
  });
  const [members, setMembers] = useState([]);
  const [msgText, setMsgText] = useState('');
  const [sending, setSending] = useState(false);
  const [showAddMember, setShowAddMember] = useState(false);
  const [pendingInvites, setPendingInvites] = useState([]);
  const [leaderboardData, setLeaderboardData] = useState([]);
  const feedEndRef = React.useRef(null);

  const groupId = group?.id;

  // Fetch members + pending invites when component mounts or group changes
  useEffect(() => {
    if (!groupId) return;
    fetchGroupFeed(groupId);
    fetchMembers();
    fetchPendingInvites();
  }, [groupId]);

  // Scroll feed to bottom when new messages arrive
  useEffect(() => {
    /* Only the messages' own scroller moves (UX pick 35): scrollIntoView also scrolled .app-shell, which
       took the top bar, the group's name and its tabs off the screen. */
    const end = feedEndRef.current;
    if (segment !== 'feed' || !end) return;
    let el = end.parentElement;
    while (el && !el.classList.contains('app-shell')) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        return;
      }
      el = el.parentElement;
    }
  }, [groupFeed, segment]);

  // Fetch schedule when switching to schedule tab
  useEffect(() => {
    if (segment === 'schedule' && groupId) {
      fetchGroupSchedule(groupId);
    }
  }, [segment, groupId]);

  // Fetch leaderboard when switching to leaderboard tab
  useEffect(() => {
    if (segment === 'leaderboard' && groupId && group.leaderboard_enabled) {
      fetchLeaderboard();
    }
  }, [segment, groupId]);

  const fetchMembers = async () => {
    try {
      const res = await fetch(`${API_URL}/groups/${groupId}/members`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) setMembers(await res.json());
    } catch {}
  };

  const fetchPendingInvites = async () => {
    try {
      const res = await fetch(`${API_URL}/groups/${groupId}/invites`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setPendingInvites(Array.isArray(data) ? data : []);
      }
    } catch {}
  };

  const fetchLeaderboard = async () => {
    try {
      const res = await fetch(`${API_URL}/groups/${groupId}/leaderboard`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) setLeaderboardData(await res.json());
    } catch {}
  };

  const toggleLeaderboard = async (enabled) => {
    try {
      const res = await fetch(`${API_URL}/groups/${groupId}/leaderboard`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled })
      });
      if (res.ok) fetchMyGroups();
    } catch {}
  };

  const [sendFail, setSendFail] = useState(null);
  const handleSend = async () => {
    if (!msgText.trim() || sending) return;
    setSending(true);
    // The box clears only once the server has the message (App improvements 366): a refused one was wiped and lost.
    setSendFail(null);
    try {
      const res = await fetch(`${API_URL}/groups/${groupId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msgText.trim() })
      });
      if (res.ok) { setMsgText(''); fetchGroupFeed(groupId); }
      else {
        const d = await res.json().catch(() => ({}));
        setSendFail(d.error ? `Not sent: ${d.error}` : `Not sent (the server answered ${res.status}).`);
      }
    } catch { setSendFail('Not sent: no connection. Your message is still here.'); }
    setSending(false);
  };

  const handleDeleteGroup = async () => {
    if (!confirm('Delete this group? This cannot be undone.')) return;
    try {
      await fetch(`${API_URL}/groups/${groupId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      fetchMyGroups();
      onBack();
    } catch {}
  };

  const handleLeaveGroup = async () => {
    if (!confirm('Leave this group?')) return;
    try {
      const payload = tokenClaims(token);
      await fetch(`${API_URL}/groups/${groupId}/members/${payload.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      fetchMyGroups();
      onBack();
    } catch {}
  };

  const handleAddMember = async (buddy) => {
    try {
      const res = await fetch(`${API_URL}/groups/${groupId}/members`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: buddy.username })
      });
      if (res.ok) {
        setShowAddMember(false);
        fetchMyGroups();
        fetchPendingInvites();
      }
    } catch {}
  };

  const handleRemoveMember = async (userId) => {
    if (!confirm('Remove this member from the group?')) return;
    try {
      await fetch(`${API_URL}/groups/${groupId}/members/${userId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      fetchMyGroups();
      fetchMembers();
    } catch {}
  };

  if (!group) return <div className="placeholder-view"><p>Group not found</p><button onClick={onBack}>Back</button></div>;

  const isOwner = group.my_role === 'owner';

  const timeAgo = (ts) => {
    if (!ts) return '';
    const diff = (Date.now() - parseServerStamp(ts)) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h';
    return Math.floor(diff / 86400) + 'd';
  };

  return (
    <div className="group-detail-view">
      {/* Header */}
      <div className="group-detail-header">
        {/* The arrow is the icon, not "←": that glyph's ink sits on the math axis, below the
            middle of the box the button centres; an icon's box is its ink. */}
        <button className="group-back-btn" onClick={onBack} aria-label="Back"><Icon.arrowLeft /></button>
        <div className="group-detail-title">
          <div className="social-buddy-name">{group.name}</div>
          <div className="social-buddy-status">{group.member_count} member{group.member_count !== 1 ? 's' : ''}{group.owner_name ? ` · Owner: ${group.owner_name}` : ''}</div>
        </div>
        {/* Delete lives at the foot of the Members tab, owner only (UX pick 47). */}
        {!isOwner && (
          <button className="group-header-btn" onClick={handleLeaveGroup}><span>Leave</span></button>
        )}
      </div>

      {/* Segment tabs */}
      {(() => {
        const segs = ['feed', 'schedule'];
        if (group.leaderboard_enabled) segs.push('leaderboard');
        segs.push('members');
        return (
          <div className={`group-segments segs-${segs.length}`}>
            {segs.map(s => (
              <button
                key={s}
                className={`group-segment-btn${segment === s ? ' active' : ''}`}
                onClick={() => setSegment(s)}
              >
                <span>{s === 'feed' ? 'Live Feed' : s === 'schedule' ? 'Schedule' : s === 'leaderboard' ? 'Leaderboard' : 'Members'}</span>
              </button>
            ))}
          </div>
        );
      })()}

      {/* Feed tab */}
      {segment === 'feed' && (
        <div className="group-feed-container">
          <div className="group-feed">
            {groupFeed.length === 0 ? (
              <div className="group-empty">
                No messages yet. Say something!
              </div>
            ) : groupFeed.filter((item) => !(hiddenIds && hiddenIds.has(Number(item.user_id)))).map((item, i) => (
              <div key={item.id || i} className={`group-feed-item ${item.type}${heldMsg && heldMsg.id === item.id ? ' is-held' : ''}`} {...holdProps(item)}>
                <div className="group-feed-avatar">
                  <Avatar src={item.avatar} username={item.username || '?'} size={AVATAR_5R} style={item.avatar ? undefined : SEATED_INITIAL_5R} />
                </div>
                <div className="group-feed-item-body">
                  <div className="group-feed-item-header">
                    <span className="group-feed-item-name">{displayName(item)}</span>
                    <span className="group-feed-item-time">{timeAgo(item.created_at)}</span>
                  </div>
                  {item.type === 'message' ? (
                    <PackageAwareText text={item.content} />
                  ) : item.type === 'live-update' && item.liveData ? (
                    <div className="group-feed-item-text">
                      &#x2660; {item.liveData.eventName || 'Tournament'} &mdash; {formatLiveUpdate(item.liveData)}
                    </div>
                  ) : (
                    <PackageAwareText text={item.content} />
                  )}
                </div>
              </div>
            ))}
            <div ref={feedEndRef} />
          </div>
          <div className="group-feed-input">
            <input
              value={msgText}
              onChange={e => setMsgText(e.target.value)}
              placeholder="Type a message…"
              maxLength={500}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
            />
            <button onClick={handleSend} disabled={sending || !msgText.trim()}><span>{sendFail ? 'Retry' : 'Send'}</span></button>
          </div>
          {sendFail && <p className="group-send-fail" role="alert">{sendFail}</p>}
          {heldMsg && (
            <MessageSheet token={token} item={heldMsg} group={group} isOwn={Number(heldMsg.user_id) === Number(myId)}
              onClose={() => setHeldMsg(null)}
              onBlocked={(uid) => { if (onBlocked) onBlocked(uid); fetchGroupFeed(groupId); }} />
          )}
        </div>
      )}

      {/* Schedule tab */}
      {segment === 'schedule' && (
        <div className="group-schedule">
          {groupSchedule.length === 0 ? (
            <div className="group-empty">
              No members have scheduled any tournaments yet.
            </div>
          ) : groupSchedule.map(t => (
            <div key={t.id} className="group-schedule-card">
              <div className="group-schedule-card-top">
                <div className="group-schedule-name">{t.event_name}</div>
                <div className="group-schedule-venue">{getVenueInfo(t.venue, t.property).abbr}</div>
              </div>
              {/* The buy-in in the event's currency (App improvements 367). */}
              <div className="group-schedule-meta">{`${t.date} · ${t.time} · ${formatBuyin(t.buyin, t.venue)}`}</div>
              <div className="group-schedule-members">
                {t.members.map(m => (
                  <div key={m.id} className="group-schedule-member" title={displayName(m)}>
                    <Avatar src={m.avatar} username={m.username} size={AVATAR_3R} style={m.avatar ? undefined : SEATED_INITIAL_3R} />
                  </div>
                ))}
                <span className="group-schedule-names">
                  {t.members.map(m => m.username).join(', ')}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Leaderboard tab */}
      {segment === 'leaderboard' && (
        <div className="group-leaderboard">
          {leaderboardData.length === 0 ? (
            <div className="group-empty">
              No results tracked yet. Members' tournament results will appear here.
            </div>
          ) : (() => {
            // Scale the diverging bar by the largest ABSOLUTE net in the
            // group, so the axis means the same thing for every member.
            const maxAbsNet = Math.max(...leaderboardData.map(m => Math.abs(m.net_pl || 0)), 1);
            return leaderboardData.map((m, i) => (
              <div key={m.id} className="leaderboard-card">
                <div className="leaderboard-rank">
                  {i === 0 ? '🏆' : `#${i + 1}`}
                </div>
                <div className="social-avatar-cell">
                  <Avatar src={m.avatar} username={m.username} size={AVATAR_5R} style={m.avatar ? undefined : SEATED_INITIAL_5R} />
                </div>
                <div className="leaderboard-body">
                  <div className="social-buddy-name">{displayName(m)}</div>
                  <div className="leaderboard-stats">
                    <span className={m.net_pl >= 0 ? 'leaderboard-net-pos' : 'leaderboard-net-neg'}>
                      {m.net_pl >= 0 ? '+' : ''}{formatBuyin(m.net_pl)} net
                    </span>
                    {' · '}{m.cashes} cash{m.cashes !== 1 ? 'es' : ''}
                    {' · '}{m.final_tables} FT{m.final_tables !== 1 ? 's' : ''}
                    {' · '}{m.wins}W
                  </div>
                  {/* Diverging on NET, the figure directly above it. Scaled
                      by gross winnings, this bar said the opposite: buy in
                      for 60k, win 50k, and you got the longest bar on the
                      board under a headline reading minus 10,000. */}
                  <div className="leaderboard-bar-cell">
                    <div className="leaderboard-bar-track">
                      <div
                        className={'leaderboard-bar-fill ' + (m.net_pl >= 0 ? 'pos' : 'neg')}
                        style={{width: `${Math.min(50, Math.max(Math.abs(m.net_pl) / (maxAbsNet || 1) * 50, 1))}%`}}
                      />
                    </div>
                  </div>
                  <div className="leaderboard-won">
                    {`${formatBuyin(m.total_won)} won · ${m.events_played} event${m.events_played !== 1 ? 's' : ''}`}
                  </div>
                </div>
              </div>
            ));
          })()}
        </div>
      )}

      {/* Members tab */}
      {segment === 'members' && (
        <div className="group-members-list">
          <button
            className="create-group-submit group-invite-btn"
            onClick={() => setShowAddMember(!showAddMember)}
          >
            <span>{showAddMember ? 'Cancel' : '+ Invite Buddy'}</span>
          </button>

          {showAddMember && (
            <div className="create-group-buddies group-invite-list">
              {shareBuddies
                .filter(b => !members.some(m => m.id === b.id) && !pendingInvites.some(p => p.invited_user_id === b.id))
                .map(b => (
                <button
                  key={b.id}
                  className="create-group-buddy-btn"
                  onClick={() => handleAddMember(b)}
                >
                  <span className="create-group-buddy-avatar">
                    <Avatar src={b.avatar} username={b.username} size={AVATAR_3R} style={b.avatar ? undefined : SEATED_INITIAL_3R} />
                  </span>
                  <span className="create-group-buddy-name">{displayName(b)}</span>
                  <span className="create-group-buddy-mark">Invite</span>
                </button>
              ))}
            </div>
          )}

          <div className="group-list-hd">
            Members ({members.length || group.member_count})
          </div>
          {members.map(m => (
            <div key={m.id} className="group-member-card">
              <div className="social-avatar-cell">
                <Avatar src={m.avatar} username={m.username} size={AVATAR_5R} style={m.avatar ? undefined : SEATED_INITIAL_5R} />
              </div>
              <div className="social-buddy-info">
                <div className="group-member-name">{displayName(m)}</div>
                {m.role === 'owner' && <div className="group-member-sub is-owner">Owner</div>}
              </div>
              {isOwner && m.role !== 'owner' && (
                <button className="group-member-btn" onClick={() => handleRemoveMember(m.id)}><span>Remove</span></button>
              )}
            </div>
          ))}

          {/* Pending invites */}
          {pendingInvites.length > 0 && (
            <div className="group-pending">
              <div className="group-list-hd">
                Pending Invites
              </div>
              {pendingInvites.map(inv => (
                <div key={inv.id} className="group-member-card" style={{opacity:0.6}}>
                  <div className="social-avatar-cell">
                    <Avatar src={inv.avatar} username={inv.username} size={AVATAR_5R} style={inv.avatar ? undefined : SEATED_INITIAL_5R} />
                  </div>
                  <div className="social-buddy-info">
                    <div className="group-member-name">{displayName(inv)}</div>
                    <div className="group-member-sub">Invited by {inv.invited_by_real_name || inv.invited_by_username}</div>
                  </div>
                  <span className="group-member-tag">Pending</span>
                </div>
              ))}
            </div>
          )}

          {/* Owner settings */}
          {isOwner && (
            <div className="leaderboard-toggle-section">
              <div className="group-list-hd">
                Owner Settings
              </div>
              <div className="leaderboard-toggle-row">
                <span className="leaderboard-toggle-label">Enable Leaderboard</span>
                <label className="toggle-switch">
                  <input
                    type="checkbox"
                    checked={!!group.leaderboard_enabled}
                    onChange={e => toggleLeaderboard(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </div>
            </div>
          )}

          {!isOwner && (
            <button className="group-exit-btn" onClick={handleLeaveGroup}><span>Leave Group</span></button>
          )}
          {isOwner && (
            <button className="group-exit-btn is-delete" onClick={handleDeleteGroup}><span>Delete Group</span></button>
          )}
        </div>
      )}
    </div>
  );
}


// ── Friends at the cash tables (docs/catalogues/bankroll-standard 17, 2026-12-04) ──
// The connections who share their running cash session (CashSessions' "Friends can follow" switch): where, what, since
// when, and the last stack they posted against what they have in. Nothing when nobody shares one.
function FriendsCash({ buddies, cash, displayName, section, count }) {
  const rows = (buddies || []).filter((b) => cash && cash[b.id]).map((b) => ({ b, c: cash[b.id] }));
  if (!rows.length) return null;
  const since = (c) => { const d = new Date(c.startedAt); return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...(c.tz ? { timeZone: c.tz } : {}) }); };
  return (
    <>
      {section('At the cash tables', count(rows.length), 'social-section-gap')}
      {rows.map(({ b, c }) => {
        const swing = c.stack != null ? c.stack - c.buyIn : null;
        return (
          <div key={b.id} className="social-cash-row">
            <span className="social-cash-name">{displayName(b)}</span>
            <span className="social-cash-what">{[c.room, [c.game, c.stakes].filter(Boolean).join(' '), since(c) ? `since ${since(c)}` : '', c.paused ? 'on a break' : '', c.rebuys ? `${c.rebuys} rebuy${c.rebuys === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}</span>
            {c.stack != null && (
              <span className={'social-cash-stack' + (swing > 0 ? ' is-pos' : swing < 0 ? ' is-neg' : '')}>
                {formatCurrencyAmount(c.stack, c.currency)}{swing ? ` (${swing > 0 ? '+' : MINUS}${formatCurrencyAmount(Math.abs(swing), c.currency)})` : ''}
              </span>
            )}
          </div>
        );
      })}
    </>
  );
}

// ── Social View (main export) ───────────────────────────────
export default function SocialView({
  shareBuddies, buddyLiveUpdates, buddyCash = {}, displayName, myGroups, activeGroupId, setActiveGroupId,
  groupFeed, groupSchedule, fetchGroupFeed, fetchGroupSchedule, fetchMyGroups,
  token, onRemoveBuddy, fetchShareBuddies,
  // Requests waiting for an answer, and the answers (UX pick 42).
  pendingIncoming = [], onAcceptRequest, onRejectRequest,
  // Features 36, 38, 40 (2026-11-11): the at-the-table code, blocks, and the player's own plan.
  onShowCode = null, hiddenIds = null, onBlocked = null, mySchedule = null, focusBuddyId = null, onFocusUsed = null,
  // Friends' breaks against yours (owner, 2026-11-19: "Add the breaks timeline to Social too"; FriendsBreaks.jsx).
  tournaments = null, myActiveUpdates = null,
  // The desktop's second pane (App's .dk-pane-side host) and its width in 9g columns; an event's saved friends.
  sidePane = null, sideCols = 0, buddyEvents = null,
}) {
  const [expandedId, setExpandedId] = useState(null);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [buddySchedules, setBuddySchedules] = useState({});
  const [loadingSchedule, setLoadingSchedule] = useState(null);
  const [addToGroupBuddyId, setAddToGroupBuddyId] = useState(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState(null);
  const [inviteStatus, setInviteStatus] = useState({}); // { buddyId: { groupId: 'sent' | 'error' | 'member' } }
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchMsg, setSearchMsg] = useState('');
  const [searchSlow, setSearchSlow] = useState(false);
  const searchTimerRef = useRef(null);
  const slowTimerRef = useRef(null);
  const [confirmBlockId, setConfirmBlockId] = useState(null);
  const [onlyMineFor, setOnlyMineFor] = useState(null);
  const blockBuddy = async (buddy) => {
    try {
      const r = await fetch(`${API_URL}/blocks`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: buddy.id }) });
      if (r.ok) { setConfirmBlockId(null); setExpandedId(null); if (onBlocked) onBlocked(buddy.id); if (fetchShareBuddies) fetchShareBuddies(); }
    } catch { /* stays as it was */ }
  };

  const handleSearchChange = (val) => {
    setSearchQuery(val);
    setSearchMsg('');
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
    setSearchSlow(false);
    if (val.trim().length < 2) { setSearchResults([]); setSearchLoading(false); return; }
    setSearchLoading(true);
    slowTimerRef.current = setTimeout(() => setSearchSlow(true), 100);
    searchTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`${API_URL}/users/search?q=${encodeURIComponent(val.trim())}`, {
          headers: { Authorization: 'Bearer ' + token }
        });
        if (res.ok) setSearchResults(await res.json());
        else setSearchResults([]);
      } catch { setSearchResults([]); }
      setSearchLoading(false);
      if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
      setSearchSlow(false);
    }, 150);
  };

  const handleSendRequest = async (username) => {
    try {
      const res = await fetch(`${API_URL}/share-request`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username })
      });
      const data = await res.json();
      if (!res.ok) { setSearchMsg(data.error || 'Failed'); return; }
      setSearchMsg('Request sent to ' + username);
      noteInstallMoment('social');
      setSearchResults(prev => prev.filter(u => u.username !== username));
      if (fetchShareBuddies) fetchShareBuddies();
    } catch { setSearchMsg('Failed to send request'); }
  };

  const handleInviteToGroup = async (buddyId, groupId, username) => {
    try {
      const res = await fetch(`${API_URL}/groups/${groupId}/members`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username })
      });
      if (res.ok) {
        setInviteStatus(prev => ({ ...prev, [buddyId]: { ...prev[buddyId], [groupId]: 'sent' } }));
      } else {
        const data = await res.json();
        if (data.error && /already/i.test(data.error)) {
          setInviteStatus(prev => ({ ...prev, [buddyId]: { ...prev[buddyId], [groupId]: 'member' } }));
        } else {
          setInviteStatus(prev => ({ ...prev, [buddyId]: { ...prev[buddyId], [groupId]: 'error' } }));
        }
      }
    } catch {
      setInviteStatus(prev => ({ ...prev, [buddyId]: { ...prev[buddyId], [groupId]: 'error' } }));
    }
  };

  const toggleBuddy = (buddyId) => {
    if (expandedId === buddyId) { setExpandedId(null); return; }
    setExpandedId(buddyId);
    if (!buddySchedules[buddyId]) {
      setLoadingSchedule(buddyId);
      fetch(`${API_URL}/schedule/${buddyId}`, {
        headers: { Authorization: `Bearer ${token}` }
      })
        .then(r => r.json())
        .then(data => {
          setBuddySchedules(prev => ({ ...prev, [buddyId]: Array.isArray(data) ? withoutDnpMarkers(data) : [] }));
          setLoadingSchedule(null);
        })
        .catch(() => {
          setBuddySchedules(prev => ({ ...prev, [buddyId]: [] }));
          setLoadingSchedule(null);
        });
    }
  };

  useEffect(() => {
    if (!focusBuddyId || !(shareBuddies || []).some((b) => b.id === focusBuddyId)) return;
    if (expandedId !== focusBuddyId) toggleBuddy(focusBuddyId);
    if (onFocusUsed) onFocusUsed();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusBuddyId, shareBuddies]);

  /* Friends' breaks against yours (FriendsBreaks.jsx): the friends playing now (a live update today, not busted)
     and the event you are playing (your latest live update, neither busted nor bagged). Above the early return,
     as every hook. */
  const breakFriends = useMemo(() => (shareBuddies || [])
    .map((b) => ({ buddy: b, live: buddyLiveUpdates && buddyLiveUpdates[b.id] }))
    .filter((f) => f.live && !f.live.isBusted && f.live.tournamentId), [shareBuddies, buddyLiveUpdates]);
  const myBreakEvent = useMemo(() => {
    const u = (myActiveUpdates || []).find((x) => x && !x.is_busted && !x.is_bagged && x.tournament_id != null);
    if (!u) return null;
    const id = Number(u.tournament_id);
    return (tournaments || []).find((t) => Number(t.id) === id) || (mySchedule || []).find((t) => Number(t.id) === id) || { id };
  }, [myActiveUpdates, tournaments, mySchedule]);
  const breaks = useFriendsBreaks({
    friends: breakFriends, tournaments, myEvent: myBreakEvent,
    nameOf: (b) => (typeof displayName === 'function' ? displayName(b) : (b.real_name || b.username)) || b.username,
  });

  /* The tab as two panes on the desktop (owner, 2026-12-01: "this page looks pretty subpar"): the list of people and
     groups in the main pane, the one selected in App's second pane (.dk-pane-side, as Hands and Cash have it). There a
     friend is always selected while there is one (the first playing, else the first), and a group's chat takes the
     pane until it is closed. On the phone a friend opens inside their card and a group takes the tab, as before. */
  const onDesk = !!sidePane;
  const twoCol = onDesk && sideCols >= 7;
  const todayISO = getToday();
  const liveOf = (b) => { const lu = buddyLiveUpdates && buddyLiveUpdates[b.id]; return lu && !lu.isBusted ? lu : null; };

  // Each friend's next saved event, from what share-buddies already sends (an event and the friends in it).
  const nextOf = useMemo(() => {
    const out = new Map();
    if (!buddyEvents || !Array.isArray(tournaments)) return out;
    const tById = new Map(tournaments.map((t) => [Number(t.id), t]));
    const now = Date.now();
    for (const [tid, who] of Object.entries(buddyEvents)) {
      const t = tById.get(Number(tid));
      if (!t || normaliseDate(t.date) < todayISO) continue;
      const ts = parseTournamentTime(t);
      // An event that started hours ago is not what they play next.
      if (Number.isFinite(ts) && ts < now - 3 * 3600 * 1000) continue;
      for (const b of who || []) {
        const cur = out.get(b.id);
        if (!cur || ts < cur.ts) out.set(b.id, { t, ts });
      }
    }
    return out;
  }, [buddyEvents, tournaments, todayISO]);

  useEffect(() => {
    if (!onDesk || activeGroupId || expandedId) return;
    const list = shareBuddies || [];
    if (!list.length) return;
    toggleBuddy((list.find(liveOf) || list[0]).id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onDesk, activeGroupId, expandedId, shareBuddies, buddyLiveUpdates]);

  const openFriend = (id) => {
    if (onDesk) {
      if (activeGroupId) setActiveGroupId(null);
      if (expandedId !== id) toggleBuddy(id);
      return;
    }
    toggleBuddy(id);
  };
  const openGroup = (id) => {
    if (onDesk) setExpandedId(null);
    setActiveGroupId(id);
    fetchGroupFeed(id);
  };

  const groupView = activeGroupId ? (
    <GroupDetailView
      group={myGroups.find(g => g.id === activeGroupId)}
      groupFeed={groupFeed}
      groupSchedule={groupSchedule}
      fetchGroupFeed={fetchGroupFeed}
      fetchGroupSchedule={fetchGroupSchedule}
      fetchMyGroups={fetchMyGroups}
      shareBuddies={shareBuddies}
      buddyLiveUpdates={buddyLiveUpdates}
      displayName={displayName}
      token={token}
      onBack={() => { setActiveGroupId(null); setExpandedId(null); }}
      hiddenIds={hiddenIds}
      onBlocked={onBlocked}
    />
  ) : null;
  // On the phone a group takes the tab.
  if (activeGroupId && !onDesk) return groupView;

  const hasBuddies = shareBuddies && shareBuddies.length > 0;
  const hasGroups = myGroups && myGroups.length > 0;

  /* The search always answers (UX pick 43): your own connections are filtered as you type, everyone
     else comes back under its own label, an empty list says so, one letter asks for a second, and a
     person with a request waiting is named, not dropped. */
  const q = searchQuery.trim();
  const qLow = q.toLowerCase();
  const nameOf = (b) => (typeof displayName === 'function' ? displayName(b) : (b.real_name || b.username)) || '';
  const visibleBuddies = qLow
    ? (shareBuddies || []).filter(b => nameOf(b).toLowerCase().includes(qLow) || String(b.username || '').toLowerCase().includes(qLow))
    : (shareBuddies || []);
  // Who is playing first (their own section), then the rest by their next event, then by name.
  const playing = visibleBuddies.filter(liveOf);
  const others = visibleBuddies.filter((b) => !liveOf(b)).sort((a, b) => {
    const na = nextOf.get(a.id), nb = nextOf.get(b.id);
    if (na && nb) return na.ts - nb.ts;
    if (na || nb) return na ? -1 : 1;
    return nameOf(a).localeCompare(nameOf(b));
  });

  // The search, with the at-the-table code beside it: the way in to every new connection.
  const searchBar = (
    <div className="social-search">
      <div className="soc-find">
        <input
          type="text"
          className="social-search-input"
          placeholder="Find a player by name or username"
          aria-label="Find a player by name or username"
          value={searchQuery}
          onChange={e => handleSearchChange(e.target.value)}
        />
        {onShowCode && (
          <button type="button" className="soc-code-btn" onClick={onShowCode}><span>At the table</span></button>
        )}
      </div>
      {searchMsg && (
        <div className="social-search-msg">{searchMsg}</div>
      )}
      {q.length === 1 && <div className="social-search-note">Type 2 letters to search everyone</div>}
      {q && (shareBuddies || []).length > 0 && visibleBuddies.length === 0 && (
        <div className="social-search-note">None of your connections match “{q}”</div>
      )}
      {q.length >= 2 && (
        <div className="social-search-results">
          <div className="social-search-label">Everyone else</div>
          {searchLoading && searchSlow && !searchResults.length && (
            <div className="social-search-note">Searching…</div>
          )}
          {searchResults.map(u => (
            <div key={u.id} className="social-search-row">
              <div className="social-avatar-cell">
                <Avatar src={u.avatar} username={u.username} size={AVATAR_5R} style={u.avatar ? undefined : SEATED_INITIAL_5R} />
              </div>
              <div className="social-buddy-info">
                <div className="social-buddy-name">{u.real_name || u.username}</div>
                {u.real_name && (
                  <div className="social-buddy-status">@{u.username}</div>
                )}
              </div>
              {u.pending === 'incoming' ? (
                <span className="social-search-pending">Wants to connect · in Requests</span>
              ) : u.pending === 'outgoing' ? (
                <span className="social-search-pending">Request sent</span>
              ) : (
                <button className="social-connect-btn" onClick={() => handleSendRequest(u.username)}>
                  <span>Connect</span>
                </button>
              )}
            </div>
          ))}
          {!searchLoading && searchResults.length === 0 && (
            <div className="social-search-note">None match “{q}”</div>
          )}
        </div>
      )}
    </div>
  );

  const timeAgo = (ts) => {
    if (!ts) return '';
    const diff = (Date.now() - parseServerStamp(ts)) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    return Math.floor(diff / 86400) + 'd ago';
  };
  const section = (title, aside = null, extra = '') => (
    <div className={'dashboard-section-header soc-sec-head' + (extra ? ' ' + extra : '')}>
      <div className="dashboard-section-title">{title}</div>
      {aside}
    </div>
  );
  const count = (n) => <span className="dashboard-section-badge">{n}</span>;
  const requests = (pendingIncoming || []).length > 0 && (
    <>
      {section('Requests', count(pendingIncoming.length), 'social-section-gap')}
      {pendingIncoming.map(req => {
        const who = nameOf(req) || 'Someone';
        return (
          <div key={req.id} className="social-buddy-card social-request-card">
            <div className="social-buddy-row">
              <div className="social-avatar-cell">
                <Avatar src={req.from_avatar || req.avatar} username={req.from_username || req.username || who} size={AVATAR_5R} style={(req.from_avatar || req.avatar) ? undefined : SEATED_INITIAL_5R} />
              </div>
              <div className="social-buddy-info">
                <div className="social-buddy-name">{who}</div>
                <div className="social-buddy-status">wants to connect{req.created_at ? ` · ${timeAgo(req.created_at)}` : ''}</div>
              </div>
            </div>
            <div className="social-request-actions">
              <button type="button" className="social-request-btn is-accept" onClick={() => onAcceptRequest && onAcceptRequest(req.id)}><span>Accept</span></button>
              <button type="button" className="social-request-btn" onClick={() => onRejectRequest && onRejectRequest(req.id)}><span>Decline</span></button>
            </div>
          </div>
        );
      })}
    </>
  );

  const num = (v) => (v == null || v === '' ? null : Number(v).toLocaleString('en-US'));
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dayName = (iso) => {
    if (iso === todayISO) return 'Today';
    const d = new Date(iso + 'T12:00:00');
    const t = new Date(todayISO + 'T12:00:00');
    const days = Math.round((d - t) / 86400000);
    if (days === 1) return 'Tomorrow';
    if (days > 1 && days < 7) return DOW[d.getDay()];
    return `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`;
  };

  // The line under a friend's name: what they are playing, else the next event they saved, else nothing.
  const statusOf = (buddy) => {
    const lu = buddyLiveUpdates && buddyLiveUpdates[buddy.id];
    if (lu && !lu.isBusted) {
      const bb = lu.bb && lu.stack ? (Number(lu.stack) / Number(lu.bb)).toFixed(0) : null;
      return (
        <div className="social-buddy-status live">
          <span className="social-live-dot" />
          <span className="soc-status-t">{[getVenueInfo(lu.venue).abbr, lu.eventName, bb ? `${bb} bb` : null].filter(Boolean).join(' · ')}</span>
        </div>
      );
    }
    if (lu && lu.isBusted) {
      return <div className="social-buddy-status busted">{['Busted', lu.eventName].filter(Boolean).join(' · ')}</div>;
    }
    const nx = nextOf.get(buddy.id);
    if (nx) {
      const t = nx.t;
      const room = getVenueInfo(t.venue, t.property).abbr;
      return (
        <div className="social-buddy-status idle">
          {[`${dayName(normaliseDate(t.date))}${t.time ? ' ' + t.time : ''}`, t.event_name, room].filter(Boolean).join(' · ')}
        </div>
      );
    }
    return <div className="social-buddy-status idle">Nothing coming up</div>;
  };

  // A friend's card in the list: on the phone it opens in place; on the desktop it selects into the second pane.
  const friendCard = (buddy) => {
    const isLive = !!liveOf(buddy);
    const open = expandedId === buddy.id;
    return (
      <div key={buddy.id} className={'social-buddy-card' + (isLive ? ' live' : '') + (open ? (onDesk ? ' is-selected' : ' is-open') : '')}>
        <div className="social-buddy-row" role="button" tabIndex={0} aria-expanded={onDesk ? undefined : open}
          aria-current={onDesk && open ? 'true' : undefined}
          onClick={() => openFriend(buddy.id)}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFriend(buddy.id); } }}>
          <div className="social-avatar-cell">
            <Avatar src={buddy.avatar} username={buddy.username} size={AVATAR_5R} style={buddy.avatar ? undefined : SEATED_INITIAL_5R} />
          </div>
          <div className="social-buddy-info">
            <div className="social-buddy-name">{displayName(buddy)}</div>
            {statusOf(buddy)}
          </div>
          <span className="soc-chev" aria-hidden="true">
            {onDesk ? <Icon.chevRight /> : open ? <Icon.chevronUp /> : <Icon.chevronDown />}
          </span>
        </div>
        {!onDesk && open && friendDetail(buddy)}
      </div>
    );
  };

  // A friend, opened: what they are playing, what you play together, their upcoming events, and the actions.
  function friendDetail(buddy) {
    const lu = buddyLiveUpdates && buddyLiveUpdates[buddy.id];
    const isLive = lu && !lu.isBusted;
    const name = displayName(buddy);
    const first = name.split(' ')[0] || 'them';
    const sched = buddySchedules[buddy.id];
    const upcoming = (sched || [])
      .filter(t => normaliseDate(t.date) >= todayISO)
      .map(t => ({ t, ts: parseTournamentTime(t) }))
      .sort((a, b) => a.ts - b.ts)
      .map(x => x.t);
    const pic = upcoming.length > 0 && mySchedule ? plansInCommon(upcoming, mySchedule, todayISO) : null;
    const days = [];
    for (const t of upcoming) {
      const d = normaliseDate(t.date);
      if (!days.length || days[days.length - 1].date !== d) days.push({ date: d, events: [] });
      days[days.length - 1].events.push(t);
    }
    const blinds = lu && lu.bb ? [num(lu.sb) || '?', num(lu.bb), num(lu.bbAnte || lu.bb_ante)].filter(Boolean).join('/') : null;
    const bbs = lu && lu.bb && lu.stack ? (Number(lu.stack) / Number(lu.bb)).toFixed(1).replace(/\.0$/, '') : null;
    const placesLeft = lu && (lu.placesLeft || lu.places_left);
    // The break's note leads with "break" ("break 8:40 PM, with yours"), which the box's label already says.
    const brk = isLive ? String(breaks.notes.get(buddy.id) || '').replace(/^break\s+/i, '') || null : null;
    const strip = isLive ? getVenueBrandColor(getVenueInfo(lu.venue).abbr) : null;

    const live = isLive && (
      <section className="soc-live" aria-label={`${first} is playing`}>
        <div className="soc-live-band" style={strip ? { background: strip } : undefined}>
          <span className="soc-live-room">{lu.venue || 'Playing'}</span>
          {(lu.isFinalTable || lu.is_final_table)
            ? <span className="soc-live-flag">{placesLeft ? `Final table · ${placesLeft} left` : 'Final table'}</span>
            : (lu.isItm || lu.is_itm) ? <span className="soc-live-flag">In the money</span> : null}
        </div>
        <div className="soc-live-event">{lu.eventName || 'Tournament'}</div>
        <div className="soc-stats">
          <div className="soc-stat"><span className="soc-stat-k">Stack</span><b className="soc-stat-v">{num(lu.stack) || '—'}</b></div>
          <div className="soc-stat"><span className="soc-stat-k">Big blinds</span><b className="soc-stat-v">{bbs || '—'}</b></div>
          <div className="soc-stat"><span className="soc-stat-k">Blinds</span><b className="soc-stat-v">{blinds || '—'}</b></div>
          <div className="soc-stat"><span className="soc-stat-k">Next break</span><b className="soc-stat-v">{brk || '—'}</b></div>
        </div>
      </section>
    );

    const common = pic && (
      <section className="soc-sec">
        {section('In common')}
        <div className="pic-counts">
          <div className="pic-box"><b>{pic.together}</b><span>together</span></div>
          <div className="pic-box"><b>{pic.onlyThem}</b><span>{`only ${first}`}</span></div>
          <button type="button" className={'pic-box pic-box--btn' + (onlyMineFor === buddy.id ? ' is-on' : '')}
            aria-pressed={onlyMineFor === buddy.id}
            onClick={(e) => { e.stopPropagation(); setOnlyMineFor(onlyMineFor === buddy.id ? null : buddy.id); }}>
            <b>{pic.onlyMine.length}</b><span>only you</span>
          </button>
        </div>
        {onlyMineFor === buddy.id && (
          <div className="soc-lines">
            {pic.onlyMine.length === 0
              ? <div className="social-sched-msg">{`${first} is in every event you are`}</div>
              : pic.onlyMine.map((t) => <ScheduleLine key={t.id} t={t} />)}
          </div>
        )}
      </section>
    );

    const ahead = (
      <section className="soc-sec">
        {section('Upcoming', upcoming.length ? <span className="dashboard-section-badge dashboard-section-badge--wide">{upcoming.length} event{upcoming.length !== 1 ? 's' : ''}</span> : null)}
        {loadingSchedule === buddy.id && !sched ? <div className="social-sched-msg">Loading the schedule…</div>
          : !upcoming.length ? <div className="social-sched-msg">{`Nothing on ${first}'s schedule`}</div>
          : days.map((d) => (
            <div key={d.date} className="soc-day">
              <div className="soc-day-label">{dayName(d.date)}</div>
              {d.events.map((t) => {
                const mark = pic ? pic.mark.get(t.id) : null;
                return <ScheduleLine key={t.id} t={t}
                  tag={mark === 'both' ? 'You too' : mark === 'flight' ? (pic.note.get(t.id) || 'you play another flight') : null}
                  tagKind={mark === 'both' ? 'both' : mark === 'flight' ? 'flight' : ''} />;
              })}
            </div>
          ))}
      </section>
    );

    const actions = (
      <div className="social-actions">
        {myGroups && myGroups.length > 0 && (
          addToGroupBuddyId === buddy.id ? (
            <div className="social-actions-list">
              <div className="social-sched-hd">Add to a group</div>
              {myGroups.map(g => {
                const status = inviteStatus[buddy.id]?.[g.id];
                return (
                  <button
                    key={g.id}
                    className="social-action-btn is-split"
                    disabled={!!status}
                    onClick={(e) => { e.stopPropagation(); handleInviteToGroup(buddy.id, g.id, buddy.username); }}
                    style={{cursor: status ? 'default' : 'pointer', opacity: status ? 0.6 : 1}}
                  >
                    <span>{g.name}</span>
                    <span className="social-action-status" style={{color: status === 'sent' ? 'var(--pos)' : status === 'member' ? 'var(--text-muted)' : status === 'error' ? 'var(--neg)' : 'var(--accent)'}}>
                      {status === 'sent' ? 'Invited' : status === 'member' ? 'Already in group' : status === 'error' ? 'Failed' : 'Invite'}
                    </span>
                  </button>
                );
              })}
              <button
                className="social-text-btn"
                onClick={(e) => { e.stopPropagation(); setAddToGroupBuddyId(null); }}
              ><span>Cancel</span></button>
            </div>
          ) : (
            <button
              className="social-action-btn"
              onClick={(e) => { e.stopPropagation(); setAddToGroupBuddyId(buddy.id); }}
            ><span>+ Add to a group</span></button>
          )
        )}
        {confirmRemoveId === buddy.id ? (
          <div className="social-confirm">
            <span className="social-confirm-text">Remove {name}?</span>
            <button
              className="social-confirm-btn"
              onClick={(e) => { e.stopPropagation(); setConfirmRemoveId(null); }}
            ><span>Cancel</span></button>
            <button
              className="social-confirm-btn is-danger"
              onClick={(e) => { e.stopPropagation(); onRemoveBuddy(buddy.id); setConfirmRemoveId(null); setExpandedId(null); }}
            ><span>Remove</span></button>
          </div>
        ) : confirmBlockId === buddy.id ? (
          <div className="social-confirm">
            <span className="social-confirm-text">{`Block ${name}? They are not told.`}</span>
            <button className="social-confirm-btn" onClick={(e) => { e.stopPropagation(); setConfirmBlockId(null); }}><span>Cancel</span></button>
            <button className="social-confirm-btn is-danger" onClick={(e) => { e.stopPropagation(); blockBuddy(buddy); }}><span>Block</span></button>
          </div>
        ) : (
          <div className="social-quiet-row">
            <button
              className="social-remove-quiet snap-g"
              onClick={(e) => { e.stopPropagation(); setConfirmRemoveId(buddy.id); }}
            ><span>Remove connection…</span></button>
            <button className="social-remove-quiet snap-g" onClick={(e) => { e.stopPropagation(); setConfirmBlockId(buddy.id); }}><span>Block…</span></button>
          </div>
        )}
      </div>
    );

    if (!onDesk) {
      return (
        <div className="soc-detail is-inline">
          {live}
          {!!(lu && lu.isBusted) && <div className="social-sched-msg">{`Busted${lu.eventName ? ' from ' + lu.eventName : ''}`}</div>}
          {common}
          {ahead}
          {actions}
        </div>
      );
    }
    const playingWhere = isLive ? [getVenueInfo(lu.venue).abbr, 'playing now'].filter(Boolean).join(' · ')
      : lu && lu.isBusted ? 'Busted today' : `@${buddy.username}`;
    return (
      <div className={'soc-detail is-pane' + (twoCol ? ' is-two' : '')}>
        <div className="soc-head">
          <div className="soc-head-avatar">
            <Avatar src={buddy.avatar} username={buddy.username} size={AVATAR_5R} style={buddy.avatar ? undefined : SEATED_INITIAL_5R} />
          </div>
          <div className="soc-head-text">
            <h2 className="dk-pane-title soc-head-name">{name}</h2>
            <div className={'soc-head-sub' + (isLive ? ' is-live' : '')}>{playingWhere}</div>
          </div>
        </div>
        <div className="soc-col soc-col-a">
          {live}
          {common}
          {actions}
        </div>
        <div className="soc-col soc-col-b">
          {ahead}
        </div>
      </div>
    );
  }

  const groupCard = (g) => {
    const on = onDesk && activeGroupId === g.id;
    return (
      <button
        key={g.id}
        type="button"
        className={'social-group-card' + (on ? ' is-selected' : '')}
        aria-current={on ? 'true' : undefined}
        onClick={() => openGroup(g.id)}
      >
        <div className="social-buddy-row">
          <div className="social-avatar-cell">
            <div className="social-group-avatar">{g.name.charAt(0).toUpperCase()}</div>
          </div>
          <div className="social-buddy-info">
            <div className="social-buddy-name">{g.name}</div>
            <div className="social-group-meta">
              {g.last_message
                ? `${g.last_message_by}: ${g.last_message.length > 40 ? g.last_message.slice(0, 40) + '…' : g.last_message} · ${timeAgo(g.last_message_at)}`
                : `${g.member_count} member${g.member_count !== 1 ? 's' : ''}${g.owner_name ? ` · Owner: ${g.owner_name}` : ''}`}
            </div>
          </div>
          <span className="soc-chev" aria-hidden="true"><Icon.chevRight /></span>
        </div>
      </button>
    );
  };

  // The second pane: the friend or group selected, else a word on what goes there.
  const selectedBuddy = onDesk && expandedId != null ? (shareBuddies || []).find((b) => b.id === expandedId) : null;
  const side = onDesk && sidePane ? createPortal(
    groupView ? <div className="soc-pane-group">{groupView}</div>
      : selectedBuddy ? <div className="social-view soc-pane">{friendDetail(selectedBuddy)}</div>
      : (
        <div className="social-view soc-pane soc-pane-empty">
          <h2 className="dk-pane-title">{hasBuddies ? 'Pick a friend' : 'No friends yet'}</h2>
          <p className="soc-pane-note">{hasBuddies
            ? 'Their schedule, what they are playing and what you play together show here.'
            : 'Find players by name, or add them at the table with your code. Their schedules and live updates show here.'}</p>
        </div>
      ),
    sidePane,
  ) : null;

  return (
    <div className={'social-view' + (onDesk ? ' is-split' : '')}>
      {searchBar}
      {requests}

      {playing.length > 0 && (
        <>
          {section('Playing now', count(playing.length), 'social-section-gap')}
          {breaks.timeline && <BreaksTimeline data={breaks} className="social-breaks" />}
          {playing.map(friendCard)}
        </>
      )}
      {/* Friends at the cash tables who share their sessions (bankroll catalogue 17). */}
      <FriendsCash buddies={shareBuddies} cash={buddyCash} displayName={displayName} section={section} count={count} />

      {section(playing.length ? 'Friends' : 'Connections',
        hasBuddies && others.length ? count(others.length) : null, 'social-section-gap')}
      {!hasBuddies ? (
        <div className="social-empty">
          No connections yet. Find friends above, or add them at the table with your code.
        </div>
      ) : others.length ? others.map(friendCard) : !q ? (
        <div className="social-empty">Everyone you know is playing.</div>
      ) : null}

      {section('Groups', hasBuddies ? (
        <button type="button" className="dashboard-section-badge social-new-btn" onClick={() => setShowCreateGroup(true)}><span>+ New</span></button>
      ) : null, 'social-section-gap')}
      {hasGroups ? myGroups.map(groupCard) : (
        <div className="social-empty">
          {hasBuddies ? 'No groups yet. A group shares its schedule, a live feed and a chat.' : 'Add connections first to make a group.'}
        </div>
      )}

      {side}

      {/* Create Group Modal */}
      {showCreateGroup && createPortal(
        <CreateGroupModal
          shareBuddies={shareBuddies}
          displayName={displayName}
          token={token}
          onClose={() => setShowCreateGroup(false)}
          onCreated={() => { setShowCreateGroup(false); fetchMyGroups(); }}
        />,
        document.body
      )}
    </div>
  );
}
