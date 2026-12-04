import { PackagesPanel } from './Packages.jsx';
import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icon.jsx';
import { FirstRun } from './EmptyState.jsx';
import StandingView from './StandingView.jsx';
import { API_URL } from '../utils/api.js';
import { useToast } from '../contexts/ToastContext.jsx';
import { formatBuyin, parseTournamentTime, getVenueInfo, getVenueBrandColor, getStripAbbr } from '../utils/utils.js';
import { BACKER_TYPE_LABELS, fmtSettle, canMarkPaid, showFinalize, typeLine, owedLine, settlementLines, inputsBody, missingPartner, paidLine, totalsLine, isMutual } from '../utils/staking-settlement.js';
import MoneyField from './MoneyField.jsx';
import { parseMoney } from '../utils/money.js';

// ── Staking Platform ────────────────────────────────────────

// The type labels live with the settlement's view logic (utils/staking-settlement.js); re-exported here.
export { BACKER_TYPE_LABELS };

// ── Staking Settings (Sell Params + Markup) ──────────────

function StakingSettings({ token, tournaments, onBack }) {
  const [sellParams, setSellParams] = useState([]);
  const [markupSettings, setMarkupSettings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState('sell'); // sell | markup

  const BUYIN_TIERS = [
    { key: '0-500', label: '\u2264 $500' },
    { key: '500-1000', label: '$500\u2013$1K' },
    { key: '1000-3000', label: '$1K\u2013$3K' },
    { key: '3000-10000', label: '$3K\u2013$10K' },
    { key: '10000+', label: '$10K+' },
  ];

  const GAME_PRESETS = useMemo(() => {
    if (!tournaments) return [];
    const vars = new Set();
    tournaments.forEach(t => { if (t.game_variant) vars.add(t.game_variant); });
    return [...vars].sort().slice(0, 12);
  }, [tournaments]);

  useEffect(() => {
    (async () => {
      try {
        const [sp, ms] = await Promise.all([
          fetch(`${API_URL}/staking/sell-params`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()),
          fetch(`${API_URL}/staking/markup-settings`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()),
        ]);
        if (Array.isArray(sp)) setSellParams(sp);
        if (Array.isArray(ms)) setMarkupSettings(ms);
      } catch {}
      setLoading(false);
    })();
  }, []);

  const getSellPct = (type, key) => {
    const p = sellParams.find(s => s.param_type === type && s.param_key === key);
    return p ? p.sell_pct : '';
  };

  const setSellPct = (type, key, val) => {
    setSellParams(prev => {
      const idx = prev.findIndex(s => s.param_type === type && s.param_key === key);
      const entry = { param_type: type, param_key: key, sell_pct: parseFloat(val) || 0 };
      if (idx >= 0) { const copy = [...prev]; copy[idx] = { ...copy[idx], ...entry }; return copy; }
      return [...prev, entry];
    });
  };

  const getMarkup = (type, key) => {
    const m = markupSettings.find(s => s.setting_type === type && s.setting_key === key);
    return m ? m.markup : '';
  };

  const setMarkupVal = (type, key, val) => {
    setMarkupSettings(prev => {
      const idx = prev.findIndex(s => s.setting_type === type && s.setting_key === key);
      const entry = { setting_type: type, setting_key: key, markup: parseFloat(val) || 1.0 };
      if (idx >= 0) { const copy = [...prev]; copy[idx] = { ...copy[idx], ...entry }; return copy; }
      return [...prev, entry];
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const validSell = sellParams.filter(s => s.sell_pct > 0);
      const validMarkup = markupSettings.filter(m => m.markup > 0);
      await Promise.all([
        fetch(`${API_URL}/staking/sell-params`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(validSell)
        }),
        fetch(`${API_URL}/staking/markup-settings`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(validMarkup)
        }),
      ]);
    } catch {}
    setSaving(false);
  };

  if (loading) return <div style={{textAlign:'center',padding:'calc(var(--subrow) * 5)',color:'var(--text-muted)'}}>Loading&hellip;</div>;

  return (
    <div style={{padding:'0 0 var(--space-2xl)'}}>
      <div className="section-header" style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'var(--space-xl) 0 var(--space-md)',marginBottom:0}}>
        <div style={{display:'flex',alignItems:'center',gap:'var(--gu)'}}>
          <button className="btn btn-ghost btn-sm" onClick={onBack} aria-label="Back" style={{width:'calc(var(--gu) * 3)',height:'calc(var(--subrow) * 4)',lineHeight:1,padding:0}}><Icon.arrowLeft /></button>
          <h2 style={{fontFamily:'Univers Condensed, Univers, sans-serif',textTransform:'uppercase',letterSpacing:'calc(var(--subrow) * 0.125)',fontSize:'calc(var(--subrow) * 1.75)',lineHeight:'calc(var(--subrow) * 4)',whiteSpace:'nowrap',margin:0,color:'var(--text-muted)'}}>Sell & Markup Settings</h2>
        </div>
        <button className="create-group-submit snap-g" style={{fontSize:'calc(var(--subrow) * 1.5)',height:'calc(var(--subrow) * 4)',lineHeight:1,padding:'0 var(--gu)',margin:0,flexShrink:0,textIndent:'var(--track-caps)'}} onClick={handleSave} disabled={saving}>
          {saving ? 'Saving\u2026' : 'Save'}
        </button>
      </div>

      {/* Two whole-g tabs, 4r, from the content's edge (each half rounded down to a whole g, the
          gap the remainder: 17 | 1 | 17 on a phone), each label centred in its box. The active
          underline and the strip's hairline are inset shadows, so neither takes room from the
          label nor pushes what follows off its r line. */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(2, round(down, 50%, var(--gu)))',justifyContent:'space-between',boxShadow:'inset 0 calc(var(--bw-hair) * -1) 0 var(--border)',margin:'0 0 var(--space-lg)'}}>
        {[{k:'sell',l:'Default Sell %'},{k:'markup',l:'Default Markup'}].map(t => (
          <button key={t.k}
            style={{display:'flex',alignItems:'center',justifyContent:'center',height:'calc(var(--subrow) * 4)',boxSizing:'border-box',minWidth:0,padding:0,lineHeight:1,fontSize:'calc(var(--subrow) * 1.5)',fontWeight:tab === t.k ? 600 : 400,
              color: tab === t.k ? 'var(--accent)' : 'var(--text-muted)',
              boxShadow: tab === t.k ? 'inset 0 calc(var(--subrow) * -0.25) 0 var(--accent)' : 'none',
              background:'none',border:'none',cursor:'pointer'}}
            onClick={() => setTab(t.k)}>{t.l}</button>
        ))}
      </div>

      <div style={{padding:'0'}}>
        {tab === 'sell' && (
          <div>
            <p style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)',margin:'0 0 var(--space-lg)'}}>
              Set default sell percentages by buyin tier or game type. These are used when creating new agreements.
            </p>
            <div style={{marginBottom:'var(--space-xl)'}}>
              <div style={{fontSize:'calc(var(--subrow) * 1.5)',fontWeight: 'var(--fw-bold)',marginBottom:'var(--space-md)',color:'var(--text-muted)'}}>By Buyin Tier</div>
              {BUYIN_TIERS.map(tier => (
                <div key={tier.key} style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'var(--space-md) 0',boxShadow:'inset 0 calc(var(--subrow) * -0.125) 0 0 var(--border)'}}>
                  <span style={{fontSize:'calc(var(--subrow) * 1.5)'}}>{tier.label}</span>
                  <div style={{display:'flex',alignItems:'center',gap:'var(--space-xs)'}}>
                    <input type="number" value={getSellPct('buyin_tier', tier.key)} onChange={e => setSellPct('buyin_tier', tier.key, e.target.value)}
                      placeholder="\u2014" min="0" max="100" step="5"
                      style={{width:'calc(var(--subrow) * 8)',height:'calc(var(--subrow) * 4)',textAlign:'right',fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',padding:'0 var(--space-sm)',borderRadius:'calc(var(--subrow) * 0.75)',border:'var(--bw-hair) solid var(--border)',background:'var(--surface)',color:'var(--text)'}} />
                    <span style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>%</span>
                  </div>
                </div>
              ))}
            </div>
            {GAME_PRESETS.length > 0 && (
              <div>
                <div style={{fontSize:'calc(var(--subrow) * 1.5)',fontWeight: 'var(--fw-bold)',marginBottom:'var(--space-md)',color:'var(--text-muted)'}}>By Game Type</div>
                {GAME_PRESETS.map(game => (
                  <div key={game} style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'var(--space-md) 0',boxShadow:'inset 0 calc(var(--subrow) * -0.125) 0 0 var(--border)'}}>
                    <span style={{fontSize:'calc(var(--subrow) * 1.5)'}}>{game}</span>
                    <div style={{display:'flex',alignItems:'center',gap:'var(--space-xs)'}}>
                      <input type="number" value={getSellPct('game_type', game)} onChange={e => setSellPct('game_type', game, e.target.value)}
                        placeholder="\u2014" min="0" max="100" step="5"
                        style={{width:'calc(var(--subrow) * 8)',height:'calc(var(--subrow) * 4)',textAlign:'right',fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',padding:'0 var(--space-sm)',borderRadius:'calc(var(--subrow) * 0.75)',border:'var(--bw-hair) solid var(--border)',background:'var(--surface)',color:'var(--text)'}} />
                      <span style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>%</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'markup' && (
          <div>
            <p style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)',margin:'0 0 var(--space-lg)'}}>
              Set default markup multipliers by buyin tier or game type. 1.0 = no markup, 1.1 = 10% markup.
            </p>
            <div style={{marginBottom:'var(--space-xl)'}}>
              <div style={{fontSize:'calc(var(--subrow) * 1.5)',fontWeight: 'var(--fw-bold)',marginBottom:'var(--space-md)',color:'var(--text-muted)'}}>By Buyin Tier</div>
              {BUYIN_TIERS.map(tier => (
                <div key={tier.key} style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'var(--space-md) 0',boxShadow:'inset 0 calc(var(--subrow) * -0.125) 0 0 var(--border)'}}>
                  <span style={{fontSize:'calc(var(--subrow) * 1.5)'}}>{tier.label}</span>
                  <div style={{display:'flex',alignItems:'center',gap:'var(--space-xs)'}}>
                    <input type="number" value={getMarkup('buyin_tier', tier.key)} onChange={e => setMarkupVal('buyin_tier', tier.key, e.target.value)}
                      placeholder="\u2014" min="1" max="3" step="0.05"
                      style={{width:'calc(var(--subrow) * 8)',height:'calc(var(--subrow) * 4)',textAlign:'right',fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',padding:'0 var(--space-sm)',borderRadius:'calc(var(--subrow) * 0.75)',border:'var(--bw-hair) solid var(--border)',background:'var(--surface)',color:'var(--text)'}} />
                    <span style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>&times;</span>
                  </div>
                </div>
              ))}
            </div>
            {GAME_PRESETS.length > 0 && (
              <div>
                <div style={{fontSize:'calc(var(--subrow) * 1.5)',fontWeight: 'var(--fw-bold)',marginBottom:'var(--space-md)',color:'var(--text-muted)'}}>By Game Type</div>
                {GAME_PRESETS.map(game => (
                  <div key={game} style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'var(--space-md) 0',boxShadow:'inset 0 calc(var(--subrow) * -0.125) 0 0 var(--border)'}}>
                    <span style={{fontSize:'calc(var(--subrow) * 1.5)'}}>{game}</span>
                    <div style={{display:'flex',alignItems:'center',gap:'var(--space-xs)'}}>
                      <input type="number" value={getMarkup('game_type', game)} onChange={e => setMarkupVal('game_type', game, e.target.value)}
                        placeholder="\u2014" min="1" max="3" step="0.05"
                        style={{width:'calc(var(--subrow) * 8)',height:'calc(var(--subrow) * 4)',textAlign:'right',fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',padding:'0 var(--space-sm)',borderRadius:'calc(var(--subrow) * 0.75)',border:'var(--bw-hair) solid var(--border)',background:'var(--surface)',color:'var(--text)'}} />
                      <span style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>&times;</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Main Staking View ──────────────────────────────────────

// standing: the console owner's standing roster (Standing), the admins' alone; every other registered player has
// Series, Backers and Summary, their own (bankroll catalogue 8, 2026-12-04).
export default function StakingView({ token, tournaments, mySchedule, deepLink = null, standing = true }) {
  const [subView, setSubView] = useState(deepLink && deepLink.standing ? 'standing' : 'list'); // list | detail | backers | backerSummary | settings | standing
  // A deep link to #staking/standing (§11.5) opens the Standing section; a later one does too.
  useEffect(() => { if (deepLink && deepLink.standing) setSubView('standing'); }, [deepLink]);
  const [series, setSeries] = useState([]);
  const [backers, setBackers] = useState([]);
  const [activeSeriesId, setActiveSeriesId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showSeriesForm, setShowSeriesForm] = useState(false);
  const [editSeries, setEditSeries] = useState(null);

  const fetchSeries = async () => {
    try {
      const res = await fetch(`${API_URL}/staking/series`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setSeries(await res.json());
    } catch {} finally { setLoading(false); }
  };

  const fetchBackers = async () => {
    try {
      const res = await fetch(`${API_URL}/staking/backers`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setBackers(await res.json());
    } catch {}
  };

  useEffect(() => { fetchSeries(); fetchBackers(); }, []);

  const activeSeries = series.find(s => s.id === activeSeriesId);

  if (subView === 'settings') {
    return <StakingSettings token={token} tournaments={tournaments} onBack={() => setSubView('list')} />;
  }

  const strip = <StakingStrip standing={standing} value={subView} onChange={(k) => { if (subView === 'standing') fetchBackers(); setSubView(k); }} />;

  if (subView === 'standing' && standing) {
    return <>{strip}<StandingView token={token} backers={backers} /></>;
  }

  if (subView === 'backers') {
    return <>{strip}<BackerManager token={token} backers={backers} fetchBackers={fetchBackers} /></>;
  }

  if (subView === 'backerSummary') {
    return <>{strip}<BackerSummaryView token={token} onManage={() => setSubView('backers')} /></>;
  }

  if (subView === 'detail' && activeSeries) {
    return (
      <StakingSeriesDetail
        series={activeSeries}
        token={token}
        backers={backers}
        tournaments={tournaments}
        mySchedule={mySchedule}
        fetchSeries={fetchSeries}
        onBack={() => { setSubView('list'); setActiveSeriesId(null); }}
        onEdit={() => { setEditSeries(activeSeries); setShowSeriesForm(true); }}
      />
    );
  }

  return (
    <div>
      {strip}
      <StakingSeriesList
        packagesSlot={<PackagesPanel token={token} series={series} mySchedule={mySchedule} />}
        series={series}
        loading={loading}
        token={token}
        onSelect={s => { setActiveSeriesId(s.id); setSubView('detail'); }}
        onCreate={() => { setEditSeries(null); setShowSeriesForm(true); }}
        onSettings={() => setSubView('settings')}
      />
      {showSeriesForm && (
        <StakingSeriesForm
          token={token}
          series={editSeries}
          tournaments={tournaments}
          onClose={() => { setShowSeriesForm(false); setEditSeries(null); }}
          onSaved={() => { setShowSeriesForm(false); setEditSeries(null); fetchSeries(); }}
        />
      )}
    </div>
  );
}

// ── Series List ────────────────────────────────────────────

/* The page's places as Bankroll's section strip (owner, 2026-11-30: "We need to work on this page"): four 8g chips,
   5r tall, the one in view tinted, over every staking page but a series' own detail and the settings. They were four
   outlined buttons beside the title, which read as actions, with nothing marking where you were. */
const STAKING_PLACES = [['list', 'Series'], ['standing', 'Standing'], ['backers', 'Backers'], ['backerSummary', 'Summary']];
function StakingStrip({ value, onChange, standing = true }) {
  return (
    <div className="kind-toggles results-kind-tabs stk-strip" role="tablist" aria-label="Staking">
      {STAKING_PLACES.filter(([k]) => standing || k !== 'standing').map(([k, label]) => (
        <button key={k} type="button" role="tab" aria-selected={value === k} className={'kind-toggle' + (value === k ? ' active' : '')}
          onClick={() => onChange(k)}><span className="kind-toggle-label">{label}</span></button>
      ))}
    </div>
  );
}

const dayOf = (iso) => new Date(String(iso).slice(0, 10) + 'T12:00:00');
const shortDay = (iso) => dayOf(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
/* Where a series stands, in words: "Starts in 11 days", "Day 3 of 8", "Ended, to settle", "Settled"; "No dates yet"
   with neither date. "PRE" said only that it had not started. */
export function seriesState(s, today = new Date()) {
  if (s.status === 'settled') return 'Settled';
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12);
  const days = (a, b) => Math.round((b - a) / 864e5);
  if (!s.start_date) return s.end_date ? `Ends ${shortDay(s.end_date)}` : 'No dates yet';
  const start = dayOf(s.start_date);
  const toStart = days(t, start);
  if (toStart > 1) return `Starts in ${toStart} days`;
  if (toStart === 1) return 'Starts tomorrow';
  if (toStart === 0) return 'Starts today';
  if (s.end_date) {
    const end = dayOf(s.end_date);
    if (days(end, t) > 0) return 'Ended, to settle';
    return `Day ${days(start, t) + 1} of ${days(start, end) + 1}`;
  }
  return `Day ${days(start, t) + 1}`;
}

/* The deal on a card (lib/staking/overview.js, the settlement sheet's own figures): "3 backers · 27% sold · 1.15
   markup", and once results are in what is owed either way. */
function dealLine(o) {
  if (!o || !o.backers) return 'No backers yet';
  const mk = o.markupLo == null ? null : o.markupLo === o.markupHi ? `${o.markupLo} markup` : `${o.markupLo}–${o.markupHi} markup`;
  return [`${o.backers} backer${o.backers === 1 ? '' : 's'}`, o.sold ? `${o.sold}% sold` : null, mk].filter(Boolean).join(' · ');
}
function owedLineOf(o) {
  if (!o || o.owed == null) return null;
  const v = Math.round(Math.abs(o.owed));
  if (!v) return { text: 'Even so far', tone: '' };
  return o.owed > 0 ? { text: `You owe ${formatBuyin(v)}`, tone: ' is-neg' } : { text: `Owed to you ${formatBuyin(v)}`, tone: ' is-pos' };
}

/* One series as a Schedule card: the room's strip down the left, where it stands where an event's time goes, its
   dates where the buy-in goes, the name in the display face with the room as its stage line (never the name again:
   a series added from the feed carries its own title as its venue), then the deal at the card's foot. */
function SeriesCard({ s, o, onSelect }) {
  const vi = getVenueInfo(s.venue || s.name);
  const abbr = vi && vi.abbr;
  const room = s.venue && s.venue.trim() !== String(s.name || '').trim() ? s.venue : null;
  // "Dec 11 – 18" within a month, "Nov 26 – Dec 7" across two; none when the series has no dates yet.
  const sameMonth = s.start_date && s.end_date && s.start_date.slice(0, 7) === s.end_date.slice(0, 7);
  const dates = s.start_date || s.end_date
    ? [s.start_date && shortDay(s.start_date), s.end_date && (sameMonth ? String(Number(s.end_date.slice(8, 10))) : shortDay(s.end_date))].filter(Boolean).join(' – ')
    : null;
  const owed = owedLineOf(o);
  return (
    <div role="button" tabIndex={0} className="cal-event-row stk-card" onClick={() => onSelect(s)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(s); } }}
      aria-label={`${s.name}: ${seriesState(s)}`}>
      <div className={'cal-venue-strip' + (abbr ? '' : ' is-neutral')} aria-hidden="true"
        style={{ background: abbr ? getVenueBrandColor(abbr) : 'var(--border-strong)', color: '#ffffff' }}>
        <span className="venue-strip-abbr">{abbr ? getStripAbbr(abbr) : ''}</span>
      </div>
      <div className="cal-event-row-content">
        <div className="cal-event-bar">
          {/* Where it stands and its dates on the time's line: one line, never the buy-in's large slot. */}
          <div className="cal-bar-row1">
            <span className={'cal-event-time stk-state' + (s.status === 'settled' ? ' is-settled' : '')}>
              {seriesState(s)}{dates && <span className="stk-dates">{` · ${dates}`}</span>}
            </span>
          </div>
          <div className="cal-bar-row2">
            <span className="cal-event-name" title={s.name}>
              {room ? (<><span className="cal-event-base">{s.name}</span><span className="cal-event-stage">{room}</span></>) : s.name}
            </span>
          </div>
          <div className="stk-deal">
            <span className="stk-deal-line">{dealLine(o)}</span>
            {owed && <span className={'stk-owed' + owed.tone}>{owed.text}</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

function StakingSeriesList({ series, loading, token, onSelect, onCreate, onSettings, packagesSlot = null }) {
  const [overview, setOverview] = useState({});
  useEffect(() => {
    if (!token || !series.length) return;
    fetch(`${API_URL}/staking/overview`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (d && d.series) setOverview(d.series); }).catch(() => {});
  }, [token, series]);
  if (loading) return <div style={{textAlign:'center',padding:'calc(var(--subrow) * 5)',color:'var(--text-muted)'}}>Loading&hellip;</div>;

  return (
    <div style={{padding:'0 0 var(--space-2xl)'}}>
      {/* The list's own heading, as Packages': its name, then the settings and + Series on the right. */}
      <div className="pk-head stk-head">
        <span className="pk-title">Series</span>
        <span className="stk-head-actions">
          <button type="button" className="btn btn-ghost ctl stk-gear" onClick={onSettings} title="Selling and markup settings" aria-label="Selling and markup settings"><span>{'⚙'}</span></button>
          <button type="button" className="btn btn-primary ctl pk-btn snap-g" onClick={onCreate}><span>+ Series</span></button>
        </span>
      </div>

      {series.length === 0 ? (
        <FirstRun
          icon="handshake"
          title="Create your first series"
          body="A series groups the events a backing deal covers, so makeup and settlements calculate across the whole run."
          actionLabel="+ Series"
          onAction={onCreate}
        />
      ) : series.map(s => <SeriesCard key={s.id} s={s} o={overview[s.id]} onSelect={onSelect} />)}
      {/* Sell a package (Features 20). */}
      {packagesSlot}
    </div>
  );
}

// ── Series Form (Create/Edit) ──────────────────────────────

function StakingSeriesForm({ token, series, tournaments, onClose, onSaved }) {
  const [name, setName] = useState(series?.name || '');
  const [venue, setVenue] = useState(series?.venue || '');
  const [startDate, setStartDate] = useState(series?.start_date || '');
  const [endDate, setEndDate] = useState(series?.end_date || '');
  const [currency, setCurrency] = useState(series?.currency || 'USD');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Build venue options from tournaments in DB
  const venueOptions = useMemo(() => {
    if (!tournaments) return [];
    return [...new Set(tournaments.map(t => t.venue))].sort();
  }, [tournaments]);

  const handleSave = async () => {
    if (!name.trim()) { setError('Name is required'); return; }
    setSaving(true);
    setError('');
    try {
      const body = { name: name.trim(), venue: venue || undefined, startDate: startDate || undefined, endDate: endDate || undefined, currency };
      const url = series ? `${API_URL}/staking/series/${series.id}` : `${API_URL}/staking/series`;
      const res = await fetch(url, {
        method: series ? 'PUT' : 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (res.ok) { onSaved(); } else {
        const d = await res.json(); setError(d.error || 'Failed to save');
      }
    } catch { setError('Network error'); }
    setSaving(false);
  };

  const handleDelete = async () => {
    if (!series || !confirm('Delete this series and all its agreements? This cannot be undone.')) return;
    try {
      await fetch(`${API_URL}/staking/series/${series.id}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` }
      });
      onSaved();
    } catch {}
  };

  return createPortal(
    <div className="notif-backdrop" onClick={onClose}>
      <div className="staking-modal snap-place" onClick={e => e.stopPropagation()}>
        <div className="staking-modal-header">
          <h3 style={{margin:0,fontSize:'calc(var(--subrow) * 2)',fontWeight: 'var(--fw-bold)'}}>{series ? 'Edit Series' : 'New Series'}</h3>
          <button className="btn btn-ghost btn-sm staking-modal-close" onClick={onClose} aria-label="Close"><Icon.x /></button>
        </div>
        <div className="staking-modal-body">
          {error && <div style={{color:'#ef4444',fontSize:'calc(var(--subrow) * 1.5)',marginBottom:'var(--space-md)'}}>{error}</div>}
          <label className="staking-field"><span>Series *</span>
            <select value={name} onChange={e => {
              const v = e.target.value;
              setName(v);
              if (v) setVenue(v);
            }}>
              <option value="">Select a series&hellip;</option>
              {venueOptions.map(v => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label className="staking-field"><span>Venue</span>
            <input type="text" value={venue} onChange={e => setVenue(e.target.value)} placeholder="Auto-filled from series" />
          </label>
          <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'var(--space-md)'}}>
            <label className="staking-field"><span>Start Date</span>
              <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
            </label>
            <label className="staking-field"><span>End Date</span>
              <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} />
            </label>
          </div>
          <label className="staking-field"><span>Currency</span>
            <select value={currency} onChange={e => setCurrency(e.target.value)}>
              {['USD','EUR','GBP','CAD','AUD','CNY','JPY','CHF','SEK','NOK','DKK','MXN','BRL'].map(c => <option key={c}>{c}</option>)}
            </select>
          </label>
        </div>
        <div className="staking-modal-footer">
          {series && <button className="btn btn-ghost btn-sm" style={{color:'#ef4444'}} onClick={handleDelete}>Delete</button>}
          <div style={{flex:1}} />
          <button className="btn btn-ghost btn-sm snap-g" onClick={onClose}>Cancel</button>
          <button className="create-group-submit" style={{fontSize:'calc(var(--subrow) * 1.625)',padding:'var(--space-md) var(--space-2xl)'}} onClick={handleSave} disabled={saving}>
            {saving ? 'Saving\u2026' : 'Save'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// ── Backer Manager ──────────────────────────────────────────

function BackerManager({ token, backers, fetchBackers, onBack }) {
  const [showForm, setShowForm] = useState(false);
  const [editBacker, setEditBacker] = useState(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const resetForm = () => { setName(''); setEmail(''); setPhone(''); setNotes(''); setEditBacker(null); setShowForm(false); setError(''); };

  const openEdit = (b) => {
    setEditBacker(b); setName(b.name); setEmail(b.email || ''); setPhone(b.phone || ''); setNotes(b.notes || ''); setShowForm(true);
  };

  const handleSave = async () => {
    if (!name.trim()) { setError('Name is required'); return; }
    setSaving(true); setError('');
    try {
      const body = { name: name.trim(), email: email || undefined, phone: phone || undefined, notes: notes || undefined };
      const url = editBacker ? `${API_URL}/staking/backers/${editBacker.id}` : `${API_URL}/staking/backers`;
      const res = await fetch(url, {
        method: editBacker ? 'PUT' : 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (res.ok) { resetForm(); fetchBackers(); } else {
        const d = await res.json(); setError(d.error || 'Failed');
      }
    } catch { setError('Network error'); }
    setSaving(false);
  };

  const handleDelete = async (id) => {
    if (!confirm('Delete this backer?')) return;
    try {
      const res = await fetch(`${API_URL}/staking/backers/${id}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) { const d = await res.json(); alert(d.error || 'Failed'); }
      else fetchBackers();
    } catch {}
  };

  return (
    <div>
      <div className="group-detail-header">
        {onBack && <button className="group-back-btn" onClick={onBack} aria-label="Back"><Icon.arrowLeft /></button>}
        <div style={{flex:1}}><div className="social-buddy-name" style={{fontSize:'calc(var(--subrow) * 2)',lineHeight:'calc(var(--subrow) * 5)'}}>Backers</div></div>
        {/* 6g, its tracked caps centred (an indent the size of the trailing letter-space). */}
        <button className="create-group-submit" style={{width:'calc(var(--gu) * 6)',fontSize:'calc(var(--subrow) * 1.5)',height:'calc(var(--subrow) * 4)',lineHeight:'calc(var(--subrow) * 2)',padding:0,textIndent:'var(--track-caps)'}} onClick={() => { resetForm(); setShowForm(!showForm); }}>
          {showForm ? 'Cancel' : '+ Add'}
        </button>
      </div>

      {showForm && (
        <div style={{padding:'var(--space-md) 0',boxShadow:'inset 0 calc(var(--subrow) * -0.125) 0 0 var(--border)'}}>
          {error && <div style={{color:'#ef4444',fontSize:'calc(var(--subrow) * 1.5)',marginBottom:'var(--space-md)'}}>{error}</div>}
          <label className="staking-field"><span>Name *</span>
            <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder="Backer name" />
          </label>
          <label className="staking-field"><span>Email</span>
            <input type="text" value={email} onChange={e => setEmail(e.target.value)} placeholder="email@example.com" />
          </label>
          <label className="staking-field"><span>Phone</span>
            <input type="text" value={phone} onChange={e => setPhone(e.target.value)} placeholder="Phone number" />
          </label>
          <label className="staking-field"><span>Notes</span>
            <input type="text" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Notes" />
          </label>
          <button className="create-group-submit" style={{fontSize:'calc(var(--subrow) * 1.625)',padding:'var(--space-md) var(--space-2xl)',width:'100%'}} onClick={handleSave} disabled={saving}>
            {saving ? 'Saving\u2026' : editBacker ? 'Update Backer' : 'Add Backer'}
          </button>
        </div>
      )}

      <div style={{padding:'var(--space-md) 0'}}>
        {backers.length === 0 ? (
          <FirstRun
            icon="people"
            title="Add your first backer"
            body="A backer needs to exist before you can write an agreement against them."
          />
        ) : backers.map(b => (
          <div key={b.id} className="staking-backer-card">
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontWeight: 'var(--fw-bold)',fontSize:'calc(var(--subrow) * 1.75)',lineHeight:'calc(var(--subrow) * 2)'}}>{b.name}</div>
              {b.email && <div style={{fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>{b.email}</div>}
              {b.phone && <div style={{fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>{b.phone}</div>}
              {b.notes && <div style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)',fontStyle:'italic'}}>{b.notes}</div>}
            </div>
            {/* Whole-g buttons 1g apart, their labels centred (owner rule, 2026-10-10). */}
            <div style={{display:'flex',gap:'var(--gu)'}}>
              <button className="btn btn-ghost btn-sm ctl" onClick={() => openEdit(b)} style={{fontSize:'calc(var(--subrow) * 1.375)',width:'calc(var(--gu) * 5)',padding:0}}>Edit</button>
              <button className="btn btn-ghost btn-sm ctl" onClick={() => handleDelete(b.id)} aria-label={'Delete ' + b.name} style={{fontSize:'calc(var(--subrow) * 1.375)',color:'var(--neg)',width:'calc(var(--gu) * 3)',padding:0}}>{'\u2715'}</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Backer Summary View ─────────────────────────────────────

function BackerSummaryView({ token, onBack, onManage }) {
  const [summaries, setSummaries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_URL}/staking/backers/summary`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) setSummaries(await res.json());
      } catch {}
      setLoading(false);
    })();
  }, []);

  const get1099Status = (ytd) => {
    if (ytd >= 600) return { label: '1099 Required', color: '#ef4444', level: 2 };
    if (ytd >= 400) return { label: 'Near Threshold', color: '#f59e0b', level: 1 };
    return null;
  };

  if (loading) return <div style={{textAlign:'center',padding:'calc(var(--subrow) * 5)',color:'var(--text-muted)'}}>Loading&hellip;</div>;

  return (
    <div style={{padding:'0 0 var(--space-2xl)'}}>
      <div className="section-header" style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'var(--space-xl) 0 var(--space-md)',marginBottom:0}}>
        <div style={{display:'flex',alignItems:'center',gap:'var(--space-ml)'}}>
          {onBack && <button className="btn btn-ghost btn-sm" onClick={onBack} aria-label="Back" style={{width:'calc(var(--gu) * 3)',lineHeight:1,padding:0}}><Icon.arrowLeft /></button>}
          <h2 style={{fontFamily:'Univers Condensed, Univers, sans-serif',textTransform:'uppercase',letterSpacing:'calc(var(--subrow) * 0.125)',fontSize:'calc(var(--subrow) * 1.75)',margin:0,color:'var(--text-muted)'}}>Backer Summary</h2>
        </div>
        <button className="btn btn-ghost btn-sm snap-g" style={{fontSize:'calc(var(--subrow) * 1.5)'}} onClick={onManage}>Manage</button>
      </div>

      {summaries.length === 0 ? (
        <FirstRun
          icon="people"
          title="No summaries yet"
          body="P&amp;L appears here once you have backers and logged events to calculate against."
        />
      ) : summaries.map(b => {
        const badge = get1099Status(b.ytd_winnings);
        const isExpanded = expandedId === b.id;
        return (
          // A column: the card class's 1g gap would fall between its rows as 1.41r (gap 0, so whole r).
          <div key={b.id} className="staking-backer-card" style={{flexDirection:'column',alignItems:'stretch',gap:0,cursor:'pointer'}}
            onClick={() => setExpandedId(isExpanded ? null : b.id)}>
            {/* Header row */}
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start'}}>
              <div style={{minWidth:0,flex:1}}>
                {/* Every piece of this line 2r tall, the wrapped ones too, so the card is whole r. */}
                <div style={{display:'flex',alignItems:'center',columnGap:'var(--space-md)',rowGap:0,flexWrap:'wrap'}}>
                  <span style={{fontWeight: 'var(--fw-bold)',fontSize:'calc(var(--subrow) * 1.75)',lineHeight:'calc(var(--subrow) * 2)'}}>{b.name}</span>
                  {badge && (
                    <span style={{
                      fontSize:'calc(var(--subrow) * 1.25)',fontWeight: 'var(--fw-bold)',color:'#fff',padding:'0 var(--space-md)',borderRadius:'var(--radius-pill)',
                      height:'calc(var(--subrow) * 2)',display:'inline-flex',alignItems:'center',lineHeight:1,boxSizing:'border-box',
                      background: badge.color, letterSpacing:'calc(var(--subrow) * 0.0625)'
                    }}>{badge.label}</span>
                  )}
                  {b.active_count > 0 && (
                    <span style={{fontSize:'calc(var(--subrow) * 1.25)',color:'var(--text-muted)',background:'var(--hover-overlay)',padding:'0 var(--space-sm)',borderRadius:'var(--radius-xs)',
                      height:'calc(var(--subrow) * 2)',display:'inline-flex',alignItems:'center',lineHeight:1,boxSizing:'border-box'}}>
                      {b.active_count} active
                    </span>
                  )}
                </div>
                {b.email && <div style={{fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>{b.email}</div>}
                {b.phone && <div style={{fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>{b.phone}</div>}
              </div>
              <div style={{textAlign:'right',flexShrink:0,marginLeft:'var(--space-lg)'}}>
                {/* $0 is not a gain (UX pick 88): no sign and muted at zero; the tokens, not literals. */}
                <div style={{fontSize:'calc(var(--subrow) * 1.625)',lineHeight:'calc(var(--subrow) * 2)',fontWeight:700,color: !Number(b.net_pl) ? 'var(--text-muted)' : b.net_pl > 0 ? 'var(--pos)' : 'var(--neg)'}}>
                  {Number(b.net_pl) > 0 ? '+' : ''}{formatBuyin(b.net_pl)}
                </div>
                <div style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>net P&amp;L</div>
              </div>
            </div>

            {/* Stats row; a backer with nothing staked takes one line instead (UX pick 88). */}
            {!Number(b.total_invested) && !Number(b.total_returned) && !Number(b.ytd_winnings) ? (
              <div style={{marginTop:'var(--space-md)',fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>Nothing staked yet</div>
            ) : (
            <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:'var(--gu)',marginTop:'var(--space-md)',paddingTop:'var(--space-md)',boxShadow:'inset 0 calc(var(--subrow) * 0.125) 0 0 var(--border)'}}>
              <div style={{textAlign:'center'}}>
                <div style={{fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',fontWeight: 'var(--fw-bold)'}}>{formatBuyin(b.total_invested)}</div>
                <div style={{fontSize:'calc(var(--subrow) * 1.25)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>Invested</div>
              </div>
              <div style={{textAlign:'center'}}>
                <div style={{fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',fontWeight: 'var(--fw-bold)'}}>{formatBuyin(b.total_returned)}</div>
                <div style={{fontSize:'calc(var(--subrow) * 1.25)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>Returned</div>
              </div>
              <div style={{textAlign:'center'}}>
                <div style={{fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',fontWeight: 'var(--fw-bold)',color: b.ytd_winnings > 0 ? '#f59e0b' : 'var(--text-muted)'}}>
                  {formatBuyin(b.ytd_winnings)}
                </div>
                <div style={{fontSize:'calc(var(--subrow) * 1.25)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>YTD</div>
              </div>
            </div>
            )}

            {/* Expanded: active agreements */}
            {isExpanded && b.agreements && b.agreements.length > 0 && (
              /* Whole r throughout: 1r, the rule (a shadow, out of the box), 1r, a 2r caption, 1r, then
                 4r rows. */
              <div style={{marginTop:'var(--space-md)',paddingTop:'var(--space-md)',boxShadow:'inset 0 var(--bw-hair) 0 0 var(--border)'}}>
                <div style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',fontWeight: 'var(--fw-bold)',color:'var(--text-muted)',textTransform:'uppercase',letterSpacing:'calc(var(--subrow) * 0.125)',marginBottom:'var(--space-md)',
                  fontFamily:'Univers Condensed, Univers, sans-serif'}}>Active Agreements</div>
                {b.agreements.map((ag, i) => (
                  <div key={i} style={{display:'flex',justifyContent:'space-between',alignItems:'center',
                    height:'calc(var(--subrow) * 4)',boxSizing:'border-box',boxShadow:'inset 0 calc(var(--bw-hair) * -1) 0 0 var(--border)',fontSize:'calc(var(--subrow) * 1.5)'}}>
                    <div style={{minWidth:0,flex:1}}>
                      <span style={{fontWeight: 'var(--fw-regular)'}}>{ag.series_name}</span>
                      <span style={{marginLeft:'var(--space-sm)',fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>{BACKER_TYPE_LABELS[ag.backer_type] || ag.backer_type}</span>
                    </div>
                    <span style={{color:'var(--accent)',fontWeight: 'var(--fw-bold)',flexShrink:0,marginLeft:'var(--space-md)'}}>{ag.pct}%</span>
                  </div>
                ))}
              </div>
            )}
            {isExpanded && b.agreements && b.agreements.length === 0 && (
              <div style={{marginTop:'var(--space-md)',paddingTop:'var(--space-md)',boxShadow:'inset 0 var(--bw-hair) 0 0 var(--border)',fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>
                No active agreements
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Series Detail View ──────────────────────────────────────

function StakingSeriesDetail({ series, token, backers, tournaments, mySchedule, fetchSeries, onBack, onEdit }) {
  const [segment, setSegment] = useState('agreements');
  const [agreements, setAgreements] = useState([]);
  const [showAgreementForm, setShowAgreementForm] = useState(false);
  const [eventStatuses, setEventStatuses] = useState([]);
  const [settlementData, setSettlementData] = useState(null);

  const fetchAgreements = async () => {
    try {
      const res = await fetch(`${API_URL}/staking/series/${series.id}/agreements`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setAgreements(await res.json());
    } catch {}
  };

  const fetchEvents = async () => {
    try {
      const res = await fetch(`${API_URL}/staking/series/${series.id}/events`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setEventStatuses(await res.json());
    } catch {}
  };

  const fetchSettlement = async () => {
    try {
      const res = await fetch(`${API_URL}/staking/series/${series.id}/settlement`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setSettlementData(await res.json());
    } catch {}
  };

  useEffect(() => { fetchAgreements(); }, [series.id]);
  useEffect(() => {
    if (segment === 'events') fetchEvents();
    if (segment === 'settlement') fetchSettlement();
  }, [segment, series.id]);

  const totalPct = useMemo(() => agreements.filter(a => a.is_active && a.backer_type !== 'profit_share_only').reduce((s, a) => s + (a.percentage || 0), 0), [agreements]);

  return (
    <div className="group-detail-view">
      <div className="group-detail-header">
        <button className="group-back-btn" onClick={onBack} aria-label="Back"><Icon.arrowLeft /></button>
        <div style={{flex:1}}>
          <div className="social-buddy-name" style={{fontSize:'calc(var(--subrow) * 2)'}}>{series.name}</div>
          <div style={{fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>
            {agreements.length} agreement{agreements.length !== 1 ? 's' : ''} &middot; {totalPct}% sold
          </div>
        </div>
        <span className={`staking-badge staking-badge-${series.status} snap-g`}>
          {series.status === 'pre' ? 'Pre' : series.status === 'active' ? 'Active' : 'Settled'}
        </span>
        <button className="btn btn-ghost btn-sm ctl" onClick={onEdit} aria-label="Edit the series" style={{flex:'0 0 auto',width:'calc(var(--gu) * 3)',padding:0}}><Icon.pencil /></button>
      </div>

      <div className="group-segments">
        {['agreements', 'events', 'settlement'].map(s => (
          <button key={s} className={`group-segment-btn${segment === s ? ' active' : ''}`} onClick={() => setSegment(s)}>
            {s === 'agreements' ? 'Agreements' : s === 'events' ? 'Events' : 'Settlement'}
          </button>
        ))}
      </div>

      {segment === 'agreements' && (
        <AgreementsList
          agreements={agreements}
          token={token}
          fetchAgreements={fetchAgreements}
          onAdd={() => setShowAgreementForm(true)}
        />
      )}

      {segment === 'events' && (
        <StakingEventTracking
          agreements={agreements}
          eventStatuses={eventStatuses}
          tournaments={tournaments}
          mySchedule={mySchedule}
          series={series}
          token={token}
          fetchEvents={fetchEvents}
        />
      )}

      {segment === 'settlement' && (
        <StakingSettlementView
          seriesId={series.id}
          settlementData={settlementData}
          setSettlementData={setSettlementData}
          token={token}
          fetchSettlement={fetchSettlement}
          fetchSeries={fetchSeries}
        />
      )}

      {showAgreementForm && (
        <AgreementForm
          token={token}
          seriesId={series.id}
          backers={backers}
          tournaments={tournaments}
          onClose={() => setShowAgreementForm(false)}
          onSaved={() => { setShowAgreementForm(false); fetchAgreements(); }}
        />
      )}
    </div>
  );
}

// ── Agreements List ─────────────────────────────────────────

function AgreementsList({ agreements, token, fetchAgreements, onAdd }) {
  const toast = useToast();
  /* The backer's page link, to send them (owner, 2026-11-29: "a mechanism to create an MTT package with a link to the
     backer's action"): their /b/ page shows this series (lib/backer-series.js), made the first time it is asked for. */
  const copyLink = async (ag) => {
    try {
      const r = await fetch(`${API_URL}/staking/backers/${ag.backer_id}/page-link`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.link) { if (toast) toast.error(d.error || 'The link could not be made'); return; }
      try { await navigator.clipboard.writeText(d.link); if (toast) toast.success(`${ag.backer_name}'s page link copied`); }
      catch { if (toast) toast.info(d.link); }
    } catch { if (toast) toast.error('No connection'); }
  };
  const handleDelete = async (id) => {
    if (!confirm('Delete this agreement?')) return;
    try {
      await fetch(`${API_URL}/staking/agreements/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      fetchAgreements();
    } catch {}
  };

  const toggleActive = async (ag) => {
    try {
      await fetch(`${API_URL}/staking/agreements/${ag.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: ag.is_active ? false : true })
      });
      fetchAgreements();
    } catch {}
  };

  return (
    <div style={{padding:'var(--space-md) 0'}}>
      <button className="create-group-submit" style={{fontSize:'calc(var(--subrow) * 1.625)',padding:'var(--space-md) var(--space-xl)',marginBottom:'var(--space-lg)',width:'100%'}} onClick={onAdd}>
        + Add Agreement
      </button>

      {agreements.length === 0 ? (
        <div style={{textAlign:'center',color:'var(--text-muted)',padding:'calc(var(--subrow) * 3.75) var(--space-2xl)',fontSize:'calc(var(--subrow) * 1.625)'}}>
          No agreements yet. Add a backer agreement to get started.
        </div>
      ) : agreements.map(ag => (
        <div key={ag.id} className={`staking-agreement-card${ag.is_active ? '' : ' inactive'}`}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start'}}>
            <div style={{minWidth:0,flex:1}}>
              <div style={{fontWeight: 'var(--fw-bold)',fontSize:'calc(var(--subrow) * 1.75)',lineHeight:'calc(var(--subrow) * 2)'}}>{ag.backer_name}</div>
              <div style={{display:'flex',gap:'var(--space-sm)',alignItems:'center',marginTop:'var(--space-xs)',flexWrap:'wrap'}}>
                <span className="staking-type-badge">{BACKER_TYPE_LABELS[ag.backer_type] || ag.backer_type}</span>
                {ag.backer_type !== 'profit_share_only' && ag.percentage > 0 && (
                  <span style={{fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>{ag.percentage}%</span>
                )}
                {ag.markup > 1 && <span style={{fontSize:'calc(var(--subrow) * 1.5)',color:'var(--accent)'}}>{ag.markup}x markup</span>}
                {ag.backer_type === 'profit_share_only' && <span style={{fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)'}}>{ag.percentage}% of profit</span>}
                <button type="button" className="kind-toggle sched-hdr-toggle" style={{width:'calc(var(--gu) * 9)'}} onClick={() => copyLink(ag)}>
                  <span className="kind-toggle-label">Copy page link</span>
                </button>
              </div>
              {(ag.buyin_range_min || ag.buyin_range_max) && (
                <div style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)',marginTop:'var(--space-2xs)'}}>
                  Buyin range: {ag.buyin_range_min ? formatBuyin(ag.buyin_range_min) : '$0'} &ndash; {ag.buyin_range_max ? formatBuyin(ag.buyin_range_max) : '\u221E'}
                </div>
              )}
              {(ag.scope === 'custom_dates' || ag.variant_filter || ag.start_date) && (
                <div style={{display:'flex',gap:'var(--space-xs)',flexWrap:'wrap',marginTop:'var(--space-xs)'}}>
                  {ag.scope === 'custom_dates' && ag.start_date && (
                    <span style={{fontSize:'calc(var(--subrow) * 1.25)',background:'var(--hover-overlay)',padding:'calc(var(--subrow) * 0.125) var(--space-sm)',borderRadius:'var(--radius-xs)',color:'var(--text-muted)'}}>
                      {ag.start_date}{ag.end_date ? ` \u2192 ${ag.end_date}` : '+'}
                    </span>
                  )}
                  {ag.variant_filter && (() => {
                    try { const vf = JSON.parse(ag.variant_filter); return vf.map(v => (
                      <span key={v} style={{fontSize:'calc(var(--subrow) * 1.25)',background:'var(--hover-overlay)',padding:'calc(var(--subrow) * 0.125) var(--space-sm)',borderRadius:'var(--radius-xs)',color:'var(--text-muted)'}}>{v}</span>
                    )); } catch { return null; }
                  })()}
                </div>
              )}
            </div>
            <div style={{display:'flex',gap:'var(--space-xs)',alignItems:'center'}}>
              <span className={'staking-switch-label' + (ag.is_active ? ' is-on' : '')}>{ag.is_active ? 'Active' : 'Inactive'}</span>
              <label className="toggle-switch" title={ag.is_active ? 'Active' : 'Inactive'}>
                <input type="checkbox" checked={!!ag.is_active} onChange={() => toggleActive(ag)} />
                <span className="toggle-slider" />
              </label>
              <button className="btn btn-ghost btn-sm ctl" onClick={() => handleDelete(ag.id)} aria-label="Delete the agreement" style={{fontSize:'calc(var(--subrow) * 1.375)',color:'var(--neg)',width:'calc(var(--gu) * 3)',flex:'0 0 auto',padding:0}}>{'\u2715'}</button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Agreement Form ──────────────────────────────────────────

function AgreementForm({ token, seriesId, backers, onClose, onSaved, tournaments }) {
  const [backerId, setBackerId] = useState('');
  const [backerType, setBackerType] = useState('pay_per_play');
  const [percentage, setPercentage] = useState('');
  const [markup, setMarkup] = useState('1.0');
  const [buyinMin, setBuyinMin] = useState('');
  const [buyinMax, setBuyinMax] = useState('');
  const [scope, setScope] = useState('series');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [variantFilter, setVariantFilter] = useState([]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const availableVariants = useMemo(() => {
    if (!tournaments || tournaments.length === 0) return [];
    const variants = new Set();
    tournaments.forEach(t => { if (t.game_variant) variants.add(t.game_variant); });
    return [...variants].sort();
  }, [tournaments]);

  const mvpTypes = ['pay_per_play', 'flat_package', 'profit_share_only'];

  const handleSave = async () => {
    if (!backerId) { setError('Select a backer'); return; }
    const pct = parseFloat(percentage);
    if (isNaN(pct) || pct <= 0 || pct > 100) { setError('Percentage must be 1\u2013100'); return; }
    const mkp = parseFloat(markup);
    if (backerType !== 'profit_share_only' && (isNaN(mkp) || mkp < 1)) { setError('Markup must be \u2265 1.0'); return; }
    setSaving(true); setError('');
    try {
      const body = {
        backerId: Number(backerId),
        backerType,
        percentage: pct,
        markup: backerType === 'profit_share_only' ? 1.0 : mkp,
        buyinRangeMin: buyinMin ? Number(buyinMin) : undefined,
        buyinRangeMax: buyinMax ? Number(buyinMax) : undefined,
        scope,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        variantFilter: variantFilter.length > 0 ? variantFilter : undefined,
        buyinMin: buyinMin ? Number(buyinMin) : undefined,
        buyinMax: buyinMax ? Number(buyinMax) : undefined,
      };
      const res = await fetch(`${API_URL}/staking/series/${seriesId}/agreements`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (res.ok) onSaved();
      else { const d = await res.json(); setError(d.error || 'Failed'); }
    } catch { setError('Network error'); }
    setSaving(false);
  };

  return createPortal(
    <div className="notif-backdrop" onClick={onClose}>
      <div className="staking-modal snap-place" onClick={e => e.stopPropagation()}>
        <div className="staking-modal-header">
          <h3 style={{margin:0,fontSize:'calc(var(--subrow) * 2)',fontWeight: 'var(--fw-bold)'}}>Add Agreement</h3>
          <button className="btn btn-ghost btn-sm staking-modal-close" onClick={onClose} aria-label="Close"><Icon.x /></button>
        </div>
        <div className="staking-modal-body">
          {error && <div style={{color:'#ef4444',fontSize:'calc(var(--subrow) * 1.5)',marginBottom:'var(--space-md)'}}>{error}</div>}

          <label className="staking-field"><span>Backer *</span>
            <select value={backerId} onChange={e => setBackerId(e.target.value)}>
              <option value="">Select a backer&hellip;</option>
              {backers.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>

          <div className="staking-field"><span>Type</span>
            <div style={{display:'flex',gap:'var(--space-sm)',flexWrap:'wrap'}}>
              {mvpTypes.map(t => (
                <button key={t} className={`filter-chip${backerType === t ? ' active' : ''}`} onClick={() => setBackerType(t)}>
                  {BACKER_TYPE_LABELS[t]}
                </button>
              ))}
            </div>
          </div>

          <label className="staking-field"><span>Percentage *</span>
            <input type="number" value={percentage} onChange={e => setPercentage(e.target.value)} placeholder="e.g. 50" min="1" max="100" step="1" />
          </label>

          {backerType !== 'profit_share_only' && (
            <label className="staking-field"><span>Markup</span>
              <input type="number" value={markup} onChange={e => setMarkup(e.target.value)} placeholder="1.0 = no markup" min="1" step="0.1" />
            </label>
          )}

          <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'var(--space-md)'}}>
            <label className="staking-field"><span>Min Buyin</span>
              <MoneyField value={buyinMin} onChange={e => setBuyinMin(e.target.value)} placeholder="Optional" />
            </label>
            <label className="staking-field"><span>Max Buyin</span>
              <MoneyField value={buyinMax} onChange={e => setBuyinMax(e.target.value)} placeholder="Optional" />
            </label>
          </div>

          <button className="btn btn-ghost btn-sm" style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)',marginTop:'var(--space-xs)',padding:'var(--space-xs) 0'}} onClick={() => setShowAdvanced(!showAdvanced)}>
            {showAdvanced ? '\u25BE Hide Advanced' : '\u25B8 Advanced Options'}
          </button>

          {showAdvanced && (
            <div style={{borderTop:'var(--bw-hair) solid var(--border)',paddingTop:'var(--space-ml)',marginTop:'var(--space-xs)'}}>
              <div className="staking-field"><span>Scope</span>
                <div style={{display:'flex',gap:'var(--space-sm)'}}>
                  {['series','custom_dates'].map(s => (
                    <button key={s} className={`filter-chip${scope === s ? ' active' : ''}`}
                      onClick={() => setScope(s)}>{s === 'series' ? 'Full Series' : 'Custom Dates'}</button>
                  ))}
                </div>
              </div>

              {scope === 'custom_dates' && (
                <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'var(--space-md)'}}>
                  <label className="staking-field"><span>Start Date</span>
                    <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
                  </label>
                  <label className="staking-field"><span>End Date</span>
                    <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} />
                  </label>
                </div>
              )}

              {availableVariants.length > 0 && (
                <div className="staking-field"><span>Game Filter</span>
                  <div style={{display:'flex',gap:'var(--space-xs)',flexWrap:'wrap',maxHeight:'calc(var(--subrow) * 10)',overflowY:'auto'}}>
                    {availableVariants.map(v => (
                      <button key={v} className={`filter-chip${variantFilter.includes(v) ? ' active' : ''}`}
                        style={{fontSize:'calc(var(--subrow) * 1.25)',padding:'var(--space-2xs) var(--space-md)'}}
                        onClick={() => setVariantFilter(f => f.includes(v) ? f.filter(x => x !== v) : [...f, v])}
                      >{v}</button>
                    ))}
                  </div>
                  {variantFilter.length > 0 && (
                    <div style={{fontSize:'calc(var(--subrow) * 1.25)',color:'var(--text-muted)',marginTop:'var(--space-2xs)'}}>
                      {variantFilter.length} game{variantFilter.length !== 1 ? 's' : ''} selected
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="staking-modal-footer">
          <div style={{flex:1}} />
          <button className="btn btn-ghost btn-sm snap-g" onClick={onClose}>Cancel</button>
          <button className="create-group-submit" style={{fontSize:'calc(var(--subrow) * 1.625)',padding:'var(--space-md) var(--space-2xl)'}} onClick={handleSave} disabled={saving}>
            {saving ? 'Saving\u2026' : 'Add'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// ── Staking Event Tracking ──────────────────────────────────

function StakingEventTracking({ agreements, eventStatuses, tournaments, mySchedule, series, token, fetchEvents }) {
  const [logFor, setLogFor] = useState(null); // { agreementId, tournamentId }
  const [bullets, setBullets] = useState('1');
  const [buyinAmt, setBuyinAmt] = useState('');
  const [cashAmt, setCashAmt] = useState('');
  const [tipAmt, setTipAmt] = useState('');
  const [saving, setSaving] = useState(false);

  // Get tournaments from user's schedule that fall within series date range
  const seriesEvents = useMemo(() => {
    if (!mySchedule || !tournaments) return [];
    const schedIds = new Set(mySchedule.map(s => s.tournament_id || s.id));
    return tournaments.filter(t => {
      if (!schedIds.has(t.id)) return false;
      if (series.start_date && t.date < series.start_date) return false;
      if (series.end_date && t.date > series.end_date) return false;
      return true;
    // By absolute start (each event in its own room's zone), not by the time as text.
    }).map(t => ({ t, ts: parseTournamentTime(t) }))
      .sort((a, b) => (Number.isFinite(a.ts) ? a.ts : Infinity) - (Number.isFinite(b.ts) ? b.ts : Infinity))
      .map(x => x.t);
  }, [mySchedule, tournaments, series]);

  // Events logged for this series' agreements that are not on My Schedule (taken off it, or pruned from the
  // feed after they ran): listed too, under their own caption, so the Settlement's figures can be checked
  // and corrected here (App improvements 269). One card per tournament, from the statuses' own fields.
  const loggedOnly = useMemo(() => {
    const shown = new Set(seriesEvents.map(t => t.id));
    const m = new Map();
    for (const es of eventStatuses || []) {
      if (shown.has(es.tournament_id) || m.has(es.tournament_id)) continue;
      m.set(es.tournament_id, { id: es.tournament_id, event_name: es.event_name, buyin: es.buyin, date: es.date, venue: es.venue, time: '', _logged: true });
    }
    return [...m.values()].sort((a, b) => (parseTournamentTime(a) || 0) - (parseTournamentTime(b) || 0));
  }, [seriesEvents, eventStatuses]);

  // Build lookup: { tournamentId_agreementId -> status }
  const statusMap = useMemo(() => {
    const m = {};
    for (const es of eventStatuses) {
      m[`${es.tournament_id}_${es.agreement_id}`] = es;
    }
    return m;
  }, [eventStatuses]);

  const handleLog = async () => {
    if (!logFor) return;
    setSaving(true);
    try {
      await fetch(`${API_URL}/staking/events/${logFor.agreementId}/${logFor.tournamentId}/status`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bulletsUsed: Number(bullets) || 1,
          buyinAmount: Number(buyinAmt) || 0,
          cashAmount: Number(cashAmt) || 0,
          tipAmount: Number(tipAmt) || 0,
        })
      });
      setLogFor(null); setBullets('1'); setBuyinAmt(''); setCashAmt(''); setTipAmt('');
      fetchEvents();
    } catch {}
    setSaving(false);
  };

  const activeAgreements = agreements.filter(a => a.is_active);

  if (activeAgreements.length === 0) {
    return <div style={{textAlign:'center',color:'var(--text-muted)',padding:'calc(var(--subrow) * 3.75) var(--space-2xl)',fontSize:'calc(var(--subrow) * 1.625)'}}>Add active agreements first to track events.</div>;
  }

  if (seriesEvents.length === 0 && loggedOnly.length === 0) {
    return <div style={{textAlign:'center',color:'var(--text-muted)',padding:'calc(var(--subrow) * 3.75) var(--space-2xl)',fontSize:'calc(var(--subrow) * 1.625)'}}>No scheduled tournaments in this series date range.</div>;
  }

  return (
    <div style={{padding:'var(--space-md) 0'}}>
      {[...seriesEvents, ...(loggedOnly.length ? [{ __caption: true }] : []), ...loggedOnly].map(t => t.__caption ? (
        <div key="__logged-cap" className="staking-logged-cap">Logged · not on My Schedule ({loggedOnly.length})</div>
      ) : (
        <div key={t.id} className="staking-event-card">
          <div style={{fontWeight: 'var(--fw-bold)',fontSize:'calc(var(--subrow) * 1.625)'}}>{t.event_name}</div>
          <div style={{fontSize:'calc(var(--subrow) * 1.375)',lineHeight:'calc(var(--subrow) * 2)',color:'var(--text-muted)',marginBottom:'var(--space-sm)'}}>{[t.date, t.time, formatBuyin(t.buyin)].filter(Boolean).join(' · ')}</div>
          {activeAgreements.map(ag => {
            const key = `${t.id}_${ag.id}`;
            const status = statusMap[key];
            const isLogging = logFor && logFor.agreementId === ag.id && logFor.tournamentId === t.id;
            return (
              <div key={ag.id} style={{borderTop:'var(--bw-hair) solid var(--border)',padding:'var(--space-sm) 0'}}>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
                  <div style={{fontSize:'calc(var(--subrow) * 1.5)'}}>
                    <span style={{fontWeight: 'var(--fw-regular)'}}>{ag.backer_name}</span>
                    <span style={{color:'var(--text-muted)',marginLeft:'var(--space-xs)'}}>{ag.percentage}%</span>
                  </div>
                  {status ? (
                    <div style={{fontSize:'calc(var(--subrow) * 1.375)'}}>
                      <span style={{color:'var(--text-muted)'}}>B:{status.bullets_used || 1}</span>
                      <span style={{marginLeft:'var(--space-sm)',color:'var(--text-muted)'}}>In:{formatBuyin(status.buyin_amount || 0)}</span>
                      <span style={{marginLeft:'var(--space-sm)',color: (status.cash_amount || 0) > 0 ? '#22c55e' : 'var(--text-muted)'}}>
                        Out:{formatBuyin(status.cash_amount || 0)}
                      </span>
                    </div>
                  ) : (
                    <button className="btn btn-ghost btn-sm" style={{fontSize:'calc(var(--subrow) * 1.375)',color:'var(--accent)'}} onClick={() => {
                      setLogFor({ agreementId: ag.id, tournamentId: t.id });
                      setBuyinAmt(String(t.buyin || ''));
                    }}>Log</button>
                  )}
                </div>
                {isLogging && (
                  <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr 1fr',gap:'var(--space-sm)',marginTop:'var(--space-sm)'}}>
                    <label className="staking-field" style={{marginBottom:0}}><span style={{fontSize:'calc(var(--subrow) * 1.25)'}}>Bullets</span>
                      <input type="number" value={bullets} onChange={e => setBullets(e.target.value)} min="1" />
                    </label>
                    <label className="staking-field" style={{marginBottom:0}}><span style={{fontSize:'calc(var(--subrow) * 1.25)'}}>Buyin</span>
                      <MoneyField value={buyinAmt} onChange={e => setBuyinAmt(e.target.value)} />
                    </label>
                    <label className="staking-field" style={{marginBottom:0}}><span style={{fontSize:'calc(var(--subrow) * 1.25)'}}>Cash</span>
                      <MoneyField value={cashAmt} onChange={e => setCashAmt(e.target.value)} />
                    </label>
                    <label className="staking-field" style={{marginBottom:0}}><span style={{fontSize:'calc(var(--subrow) * 1.25)'}}>Tip</span>
                      <MoneyField value={tipAmt} onChange={e => setTipAmt(e.target.value)} />
                    </label>
                    <div style={{gridColumn:'span 4',display:'flex',gap:'var(--space-sm)'}}>
                      <button className="create-group-submit" style={{fontSize:'calc(var(--subrow) * 1.375)',padding:'var(--space-sm) var(--space-lg)',flex:1}} onClick={handleLog} disabled={saving}>
                        {saving ? '\u2026' : 'Save'}
                      </button>
                      <button className="btn btn-ghost btn-sm" style={{fontSize:'calc(var(--subrow) * 1.375)'}} onClick={() => setLogFor(null)}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// ── Staking Settlement ──────────────────────────────────────
// The sheet is the server's (lib/staking/settlement.js, docs/bankroll-merge.md §10): every figure
// is computed there, and a settled series is read back from its stored rows. This panel shows the
// sheet, collects the three inputs a person supplies while the series is open (what each backer
// prepaid, an adjustment with its note, the other player's result on a swap or crossbook), asks
// the server for a preview as they change, and sends them with Finalize. View logic:
// utils/staking-settlement.js.

function StakingSettlementView({ seriesId, settlementData, token, fetchSettlement, fetchSeries, setSettlementData }) {
  const [settling, setSettling] = useState(false);
  const [backerYtd, setBackerYtd] = useState({}); // backerId -> ytd_winnings
  const [drafts, setDrafts] = useState({});       // agreementId -> { prepaid, adjustment, note, partner } as typed
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [amountFor, setAmountFor] = useState(null); // { id, currency } when a payment needs the amount that moved
  const [amountDraft, setAmountDraft] = useState('');

  // Load backer YTD data for 1099 section
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_URL}/staking/backers/summary`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          const data = await res.json();
          const map = {};
          data.forEach(b => { map[b.id] = b.ytd_winnings; });
          setBackerYtd(map);
        }
      } catch {}
    })();
  }, []);

  useEffect(() => { setDrafts({}); setPreview(null); setError(''); }, [seriesId]);

  // Preview: the server recomputes with the drafts (writes nothing).
  const draftKey = JSON.stringify(drafts);
  useEffect(() => {
    if (!settlementData || settlementData.isSettled) { setPreview(null); return; }
    const { body, errors } = inputsBody(drafts);
    if (errors.length) { setError('Amounts must be numbers'); return; }
    if (!Object.keys(body).length) { setPreview(null); setError(''); return; }
    let live = true;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`${API_URL}/staking/series/${seriesId}/settlement/preview`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        const d = await res.json().catch(() => null);
        if (!live) return;
        if (res.ok) { setPreview(d); setError(''); } else setError((d && d.error) || 'Could not preview');
      } catch { if (live) setError('Network error'); }
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [draftKey, settlementData, seriesId]);

  const setDraft = (agreementId, field, value) => setDrafts(d => ({ ...d, [agreementId]: { ...(d[agreementId] || {}), [field]: value } }));

  const handleFinalize = async () => {
    const { body, errors } = inputsBody(drafts);
    if (errors.length) { setError('Amounts must be numbers'); return; }
    if (!confirm('Finalize settlement? The figures are stored as they are now; later edits to events will not change them.')) return;
    setSettling(true);
    try {
      const res = await fetch(`${API_URL}/staking/series/${seriesId}/settle`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const d = await res.json().catch(() => null);
      if (res.ok) {
        setDrafts({}); setPreview(null); setError('');
        if (setSettlementData && d) setSettlementData(d); else fetchSettlement();
        fetchSeries();
      } else setError((d && d.error) || 'Could not finalize');
    } catch { setError('Network error'); }
    setSettling(false);
  };

  const handleMarkPaid = async (entry, amount) => {
    try {
      const res = await fetch(`${API_URL}/staking/settlements/${entry.id}/paid`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(amount != null ? { isPaid: !entry.isPaid, amount } : { isPaid: !entry.isPaid })
      });
      const d = await res.json().catch(() => null);
      if (res.status === 409 && d && d.needsAmount) { setAmountFor({ id: entry.id, currency: d.currency }); setAmountDraft(''); setError(d.error); return; }
      if (!res.ok) { setError((d && d.error) || 'Could not update'); return; }
      setAmountFor(null); setError('');
      fetchSettlement();
    } catch { setError('Network error'); }
  };

  if (!settlementData) {
    return <div style={{textAlign:'center',color:'var(--text-muted)',padding:'calc(var(--subrow) * 3.75) var(--space-2xl)',fontSize:'calc(var(--subrow) * 1.625)'}}>Loading settlement data&hellip;</div>;
  }

  const data = (!settlementData.isSettled && preview) || settlementData;
  const settlements = data.settlements || [];
  const currency = data.currency || 'USD';
  const open = !data.isSettled;
  const waiting = missingPartner(data, drafts);

  if (settlements.length === 0) {
    return <div style={{textAlign:'center',color:'var(--text-muted)',padding:'calc(var(--subrow) * 3.75) var(--space-2xl)',fontSize:'calc(var(--subrow) * 1.625)'}}>No agreements to settle. Add agreements and log events first.</div>;
  }

  // Build 1099 rows: backers with positive returns in this settlement
  const positiveSettlements = settlements.filter(s => (s.grossReturn || 0) > 0);
  // De-dup by backerId, summing returns if multiple agreements
  const backerReturnMap = {};
  for (const s of positiveSettlements) {
    const bid = s.backerId;
    if (!backerReturnMap[bid]) backerReturnMap[bid] = { id: bid, name: s.backerName || 'Backer', thisSettlement: 0 };
    backerReturnMap[bid].thisSettlement += s.grossReturn || 0;
  }
  const backerReturnRows = Object.values(backerReturnMap);
  const small = {fontSize:'calc(var(--subrow) * 1.5)',lineHeight:'calc(var(--subrow) * 2)'};

  return (
    <div style={{padding:'var(--space-md) 0'}}>
      {settlements.map((s, i) => {
        const owed = owedLine(s, currency);
        // While open, the input stands in for its own figure (its placeholder is the default).
        const lines = settlementLines(s, currency).filter(l => !open || (isMutual(s) ? l.key !== 'theirs' : l.key !== 'prepaid'));
        const d = drafts[s.agreementId] || {};
        const paid = paidLine(s, data.bankroll, currency);
        return (
          <div key={s.id || s.agreementId || i} className="staking-settlement-card">
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start'}}>
              <div style={{minWidth:0,flex:1}}>
                <div style={{fontWeight: 'var(--fw-bold)',fontSize:'calc(var(--subrow) * 1.75)',lineHeight:'calc(var(--subrow) * 2)'}}>{s.backerName || 'Backer'}</div>
                <div style={{...small,color:'var(--text-muted)'}}>{typeLine(s)}</div>
              </div>
              {canMarkPaid(s) && (
                /* The switch says what it is (UX pick 84): a bare toggle had to be guessed on touch. */
                <span className={'staking-switch-label' + (s.isPaid ? ' is-on' : '')}>{s.isPaid ? 'Paid' : 'Not paid'}</span>
              )}
              {canMarkPaid(s) && (
                <label className="toggle-switch" title={s.isPaid ? 'Paid' : 'Unpaid'}>
                  <input type="checkbox" checked={!!s.isPaid} onChange={() => handleMarkPaid(s)} aria-label={s.isPaid ? 'Mark unpaid' : 'Mark paid'} />
                  <span className="toggle-slider" />
                </label>
              )}
            </div>
            {/* 2r lines and no row gap, so the card stays whole r (and the controls under it on the grid). */}
            <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',columnGap:'var(--space-xs)',marginTop:'var(--space-md)',...small}}>
              {lines.map(l => <div key={l.key}>{l.label}: <strong>{l.value}</strong></div>)}
            </div>
            {open && (
              <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'var(--space-md)',marginTop:'var(--space-md)'}}>
                {isMutual(s) ? (
                  <label className="staking-field" style={{gridColumn:'span 2'}}><span>{s.resultBasis === 'net' ? 'Their net result' : 'Their cashes'} *</span>
                    <input type="text" inputMode="decimal" value={d.partner ?? ''} onChange={e => setDraft(s.agreementId, 'partner', e.target.value)} placeholder={s.resultBasis === 'net' ? 'e.g. -500' : 'e.g. 0'} />
                  </label>
                ) : (
                  <label className="staking-field" style={{gridColumn:'span 2'}}><span>Prepaid</span>
                    <input type="text" inputMode="decimal" value={d.prepaid ?? ''} onChange={e => setDraft(s.agreementId, 'prepaid', e.target.value)} placeholder={fmtSettle(s.prepaidDefault, currency)} />
                  </label>
                )}
                <label className="staking-field"><span>Adjustment</span>
                  <input type="text" inputMode="decimal" value={d.adjustment ?? ''} onChange={e => setDraft(s.agreementId, 'adjustment', e.target.value)} placeholder="+ you pay more" />
                </label>
                <label className="staking-field"><span>Why</span>
                  <input type="text" value={d.note ?? ''} onChange={e => setDraft(s.agreementId, 'note', e.target.value)} placeholder="Optional" maxLength={200} />
                </label>
              </div>
            )}
            <div style={{marginTop:'var(--space-md)',fontSize:'calc(var(--subrow) * 1.75)',lineHeight:'calc(var(--subrow) * 2)',fontWeight:700}} className={owed.tone === 'in' ? 'staking-pnl-pos' : undefined}>
              {owed.text}
            </div>
            {s.unfinishedEvents > 0 && open && (
              <div style={{...small,color:'var(--text-muted)'}}>{s.unfinishedEvents} event{s.unfinishedEvents !== 1 ? 's' : ''} still marked in progress, counted as played</div>
            )}
            {paid && <div style={{...small,color:'#22c55e'}}>{'✓'} {paid.text}</div>}
            {amountFor && amountFor.id === s.id && (
              <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'var(--space-md)',marginTop:'var(--space-md)',alignItems:'end'}}>
                <label className="staking-field"><span>Paid, in {amountFor.currency}</span>
                  <input type="text" inputMode="decimal" value={amountDraft} onChange={e => setAmountDraft(e.target.value)} />
                </label>
                <button className="create-group-submit" style={{fontSize:'calc(var(--subrow) * 1.5)',height:'calc(var(--subrow) * 5)',marginBottom:'var(--space-md)'}}
                  onClick={() => { const r = parseMoney(amountDraft); if (!r.error && r.value >= 0) handleMarkPaid(s, r.value); else setError(r.error || 'Amounts must be numbers'); }}>
                  Mark paid
                </button>
              </div>
            )}
          </div>
        );
      })}

      {/* The series ends on one figure (UX pick 84, Peak-End): what changes hands, net, over the two halves. */}
      {(() => {
        const t = (data && data.totals) || {};
        const net = Math.round(((Number(t.toBackers) || 0) - (Number(t.toPlayer) || 0)) * 100) / 100;
        const cur = data.currency || 'USD';
        return (
          <div className="staking-series-net">
            <div className="ssn-lbl">Series net</div>
            <div className={'ssn-fig' + (net > 0 ? ' is-out' : net < 0 ? ' is-in' : '')}>
              {net > 0 ? 'You pay ' + fmtSettle(net, cur) : net < 0 ? 'Backers pay you ' + fmtSettle(-net, cur) : 'Nothing changes hands'}
            </div>
            <div className="ssn-note">{totalsLine(data)}</div>
          </div>
        );
      })()}
      {error && <div style={{...small,color:'#ef4444'}}>{error}</div>}
      {showFinalize(data) && (
        <button
          className="create-group-submit"
          style={{fontSize:'calc(var(--subrow) * 1.625)',padding:'var(--space-ml) var(--space-2xl)',width:'100%',marginTop:'var(--space-md)'}}
          onClick={handleFinalize}
          disabled={settling || waiting.length > 0}
          title={waiting.length ? 'Enter the other player’s result on each swap and crossbook' : undefined}
        >
          {settling ? 'Finalizing…' : 'Finalize Settlement'}
        </button>
      )}

      {/* 1099 Summary Section */}
      {backerReturnRows.length > 0 && (
        <div style={{marginTop:'var(--space-2xl)',paddingTop:'var(--space-xl)',borderTop:'calc(var(--subrow) * 0.25) solid var(--border)'}}>
          <div style={{fontFamily:'Univers Condensed, Univers, sans-serif',textTransform:'uppercase',letterSpacing:'calc(var(--subrow) * 0.125)',
            fontSize:'calc(var(--subrow) * 1.5)',fontWeight:700,color:'var(--text-muted)',marginBottom:'var(--space-ml)'}}>1099 Summary</div>
          {backerReturnRows.map(row => {
            const ytd = backerYtd[row.id] || 0;
            // An open series counts this settlement too (App improvements 268): ytd holds settled series only,
            // so it said "Under threshold" of backers who cross $600 the moment this one is finalized. A settled
            // series is already in ytd.
            const total = open ? ytd + (row.thisSettlement || 0) : ytd;
            let indicator;
            if (total >= 600) {
              indicator = { label: open ? 'Required once settled' : 'Required ($600+)', color: 'var(--neg)' };
            } else if (total >= 400) {
              indicator = { label: 'Near ($400+)', color: 'var(--text)' };
            } else {
              indicator = { label: 'Under threshold', color: 'var(--pos)' };
            }
            return (
              <div key={row.id} style={{
                display:'flex',justifyContent:'space-between',alignItems:'center',
                padding:'var(--space-md) var(--space-ml)',marginBottom:'var(--space-sm)',borderRadius:'var(--radius-sm)',
                background:'var(--surface)',border:'var(--bw-hair) solid var(--border)',fontSize:'calc(var(--subrow) * 1.5)'
              }}>
                <div style={{minWidth:0,flex:1}}>
                  <div style={{fontWeight: 'var(--fw-bold)'}}>{row.name}</div>
                  <div style={{color:'var(--text-muted)',marginTop:'var(--space-2xs)'}}>
                    This settlement: <strong>{fmtSettle(row.thisSettlement, currency)}</strong>
                    {' · '}YTD <strong>{fmtSettle(ytd, currency)}</strong>
                    {open && <>{' → '}<strong style={{color: total >= 600 ? 'var(--neg)' : 'inherit'}}>{fmtSettle(total, currency)}</strong> once settled</>}
                  </div>
                </div>
                <div style={{flexShrink:0,marginLeft:'var(--space-ml)',textAlign:'right',fontSize:'calc(var(--subrow) * 1.375)',color:indicator.color,fontWeight: 'var(--fw-bold)'}}>
                  {indicator.label}
                </div>
              </div>
            );
          })}
        </div>
      )}

    </div>
  );
}

// Named exports for all sub-components
export {
  StakingSettings,
  StakingSeriesList,
  StakingSeriesForm,
  BackerManager,
  BackerSummaryView,
  StakingSeriesDetail,
  AgreementsList,
  AgreementForm,
  StakingEventTracking,
  StakingSettlementView
};
