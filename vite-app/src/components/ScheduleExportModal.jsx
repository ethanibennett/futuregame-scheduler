import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import CalendarFeedCard from './CalendarFeedCard.jsx';
import Icon from './Icon.jsx';
import { getVenueInfo, normaliseDate, getToday, parseTournamentTime, VENUE_COORDS, LOCATION_REGIONS, nativeCurrency, formatCurrencyAmount } from '../utils/utils.js';
import { generateSchedulePDF, generateScheduleImages, shareOrDownloadCanvas, downloadMode, exportFileName } from '../utils/export.js';

// Contiguous, so grouping by buy-in never leaves an event out (UX pick 15: $3,001-4,999 and
// $10,001-24,999 used to fall between the ranges and vanish from the export).
const DEFAULT_BUYIN_RANGES = [
  { label: 'Up to $1,500', min: 0, max: 1500 },
  { label: '$1,501 \u2013 $5,000', min: 1501, max: 5000 },
  { label: '$5,001 \u2013 $25,000', min: 5001, max: 25000 },
  { label: '$25,001+', min: 25001, max: Infinity },
];
const inRange = (b, r) => b >= r.min && b <= (r.max === Infinity ? 1e12 : r.max);

export default function ScheduleExportModal({ events, onClose, token = null }) {
  const [mode, setMode] = useState('menu'); // menu | preview
  const [canvases, setCanvases] = useState([]);
  const [currentSlide, setCurrentSlide] = useState(0);
  const [generating, setGenerating] = useState(false);
  const previewRef = useRef(null);

  const [docTitle, setDocTitle] = useState('MY SCHEDULE');

  // The export functions themselves drop past dates and non-restart
  // restarts, then sort chronologically. We mirror that filter here so
  // the venue picker, totals, and previews never reference series that
  // already finished.
  const upcomingEvents = useMemo(() => {
    const todayISO = getToday();
    // Decorate-sort-undecorate — parseTournamentTime is now memoized but
    // calling it O(n) instead of O(n log n) is still a meaningful win and
    // keeps the call shape consistent with TournamentsView / ScheduleView.
    // No Personal days (a Travel Day was printed as an event, "Personal" offered as a series: App improvements 365).
    const passed = events.filter(e => !e.is_restart && e.venue !== 'Personal' && normaliseDate(e.date) >= todayISO);
    const decorated = passed.map(t => ({ t, ts: parseTournamentTime(t) }));
    decorated.sort((a, b) => a.ts - b.ts);
    return decorated.map(x => x.t);
  }, [events]);

  // Las Vegas rooms first (computed from each upcoming event's raw venue name + VENUE_COORDS, tested
  // against the shared LOCATION_REGIONS.lasvegas predicate, ~30mi from the strip), then the rest.
  const vegasVenueAbbrs = useMemo(() => {
    const isVegas = LOCATION_REGIONS.lasvegas?.test;
    const out = new Set();
    if (!isVegas) return out;
    upcomingEvents.forEach(e => {
      const c = VENUE_COORDS[e.venue];
      if (c && isVegas(c)) out.add(getVenueInfo(e.venue, e.property).abbr);
    });
    return out;
  }, [upcomingEvents]);
  const venueList = useMemo(() => {
    const seen = new Map();
    upcomingEvents.forEach(e => {
      const v = getVenueInfo(e.venue, e.property);
      if (!seen.has(v.abbr)) seen.set(v.abbr, { longName: v.longName || v.abbr, color: v.color || '#808080' });
    });
    const list = [...seen.entries()];
    return [...list.filter(([a]) => vegasVenueAbbrs.has(a)), ...list.filter(([a]) => !vegasVenueAbbrs.has(a))];
  }, [upcomingEvents, vegasVenueAbbrs]);

  // Every series is in until the player takes one out (UX pick 15: an Atlantic City schedule opened
  // with every series unticked, 0 events and both downloads disabled).
  const [selectedVenues, setSelectedVenues] = useState(() => new Set(venueList.map(([a]) => a)));
  // If the venue list re-computes (e.g., events fetched after mount) and the user hasn't touched the
  // selection yet, every series stays in.
  const userTouchedSelectionRef = useRef(false);
  useEffect(() => {
    if (userTouchedSelectionRef.current) return;
    setSelectedVenues(new Set(venueList.map(([a]) => a)));
  }, [venueList]);
  const [excludeSatellites, setExcludeSatellites] = useState(false);
  const [lightMode, setLightMode] = useState(true);
  const [groupByBuyin, setGroupByBuyin] = useState(true);
  const [buyinRanges, setBuyinRanges] = useState(DEFAULT_BUYIN_RANGES);

  const allSelected = selectedVenues.size === venueList.length;
  const toggleAll = () => {
    userTouchedSelectionRef.current = true;
    if (allSelected) setSelectedVenues(new Set());
    else setSelectedVenues(new Set(venueList.map(([a]) => a)));
  };
  const toggleVenue = (abbr) => {
    userTouchedSelectionRef.current = true;
    setSelectedVenues(prev => {
      const next = new Set(prev);
      if (next.has(abbr)) next.delete(abbr); else next.add(abbr);
      return next;
    });
  };

  const chosenEvents = useMemo(() =>
    upcomingEvents.filter(e => {
      if (!selectedVenues.has(getVenueInfo(e.venue, e.property).abbr)) return false;
      if (excludeSatellites && e.is_satellite) return false;
      return true;
    }),
    [upcomingEvents, selectedVenues, excludeSatellites]
  );
  // The chosen events no buy-in range holds: said out loud, never dropped quietly.
  const outsideRanges = useMemo(() => (groupByBuyin && buyinRanges.length > 0)
    ? chosenEvents.filter(e => !buyinRanges.some(r => inRange(Number(e.buyin) || 0, r)))
    : [], [chosenEvents, groupByBuyin, buyinRanges]);
  const filteredEvents = useMemo(() => {
    if (!outsideRanges.length) return chosenEvents;
    const out = new Set(outsideRanges);
    return chosenEvents.filter(e => !out.has(e));
  }, [chosenEvents, outsideRanges]);
  const nEvents = (n) => `${n.toLocaleString()} event${n === 1 ? '' : 's'}`;
  // One range around the events the ranges miss.
  const addRangeForOutside = () => {
    const bs = outsideRanges.map(e => Number(e.buyin) || 0);
    const lo = Math.min(...bs), hi = Math.max(...bs);
    setBuyinRanges(prev => [...prev, { label: lo === hi ? `$${lo.toLocaleString()}` : `$${lo.toLocaleString()} \u2013 $${hi.toLocaleString()}`, min: lo, max: hi }]);
  };

  const handlePDF = async () => {
    if (!filteredEvents.length) return;
    try {
      // Download PDF downloads, named for the title (downloadMode, exportFileName).
      await generateSchedulePDF(filteredEvents, docTitle, { light: lightMode, groupByBuyin, buyinRanges: groupByBuyin ? buyinRanges : undefined, mode: downloadMode() });
      onClose();
    } catch (err) {
      console.error('PDF generation failed:', err);
      alert('PDF generation failed: ' + (err.message || 'Unknown error'));
    }
  };

  const handleImages = () => {
    if (!filteredEvents.length) return;
    setGenerating(true);
    setTimeout(() => {
      const imgs = generateScheduleImages(filteredEvents, docTitle, { light: lightMode, groupByBuyin, buyinRanges: groupByBuyin ? buyinRanges : undefined });
      setCanvases(imgs);
      setMode('preview');
      setGenerating(false);
    }, 50);
  };

  useEffect(() => {
    if (mode !== 'preview' || !previewRef.current || canvases.length === 0) return;
    const cvs = previewRef.current;
    cvs.width = 1080; cvs.height = 1920;
    const ctx = cvs.getContext('2d');
    ctx.drawImage(canvases[currentSlide], 0, 0);
  }, [mode, currentSlide, canvases]);

  const handleShareSlide = async () => {
    if (canvases[currentSlide]) {
      await shareOrDownloadCanvas(canvases[currentSlide], exportFileName(docTitle, 'png', canvases.length > 1 ? currentSlide + 1 : null));
    }
  };

  const handleDownloadAll = async () => {
    for (let i = 0; i < canvases.length; i++) {
      await shareOrDownloadCanvas(canvases[i], exportFileName(docTitle, 'png', canvases.length > 1 ? i + 1 : null), { mode: downloadMode() });
      if (i < canvases.length - 1) await new Promise(r => setTimeout(r, 400));
    }
  };

  // One total per currency (App improvements 367): a euro buy-in was added to the dollars under one "$".
  const totalsByCurrency = useMemo(() => {
    const m = new Map();
    for (const e of filteredEvents) {
      if (e.is_restart) continue;
      const cur = nativeCurrency(e.venue, e.currency);
      m.set(cur, (m.get(cur) || 0) + (Number(e.buyin) || 0) * (e.planned_entries || 1));
    }
    return [...m.entries()].filter(([, v]) => v > 0).sort((a, b) => (a[0] === 'USD' ? -1 : b[0] === 'USD' ? 1 : a[0].localeCompare(b[0])));
  }, [filteredEvents]);
  const totalMax = totalsByCurrency.reduce((a, [, v]) => a + v, 0);

  return createPortal(
    <>
      <div className="share-menu-backdrop" onClick={onClose} />
      <div className="share-menu-panel grid-sheet">
        {mode === 'menu' ? (
          <>
            <h3>Export Schedule</h3>

            {/* Subscribe in a calendar app (Features 1), above the PDF and images. */}
            <CalendarFeedCard token={token} />

            {/* On the grid (owner rule, 2026-10-10): every row of the menu a whole number of r
                (2r labels and checkbox rows, a 5r field, 3r text buttons, 2r between groups), so
                each button, toggle and tile below starts on an r line; the text buttons are boxes
                of whole g with their labels centred. */}
            {/* Document title input */}
            <div className="filter-group" style={{ marginBottom: 'calc(var(--subrow) * 2)', gap: 0 }}>
              <label style={{ lineHeight: 'calc(var(--subrow) * 2)' }}>Document Title</label>
              <input
                type="text"
                value={docTitle}
                onChange={e => setDocTitle(e.target.value)}
                placeholder="MY SCHEDULE"
                style={{ padding: '0 calc(var(--subrow) * 1.5)', height: 'calc(var(--subrow) * 5)', margin: 0, border: 'var(--bw-1) solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg)', color: 'var(--text)', fontFamily: "'Univers Condensed', 'Univers', sans-serif", fontSize: 'calc(var(--gu) * 1.325)', width: '100%', boxSizing: 'border-box' }}
              />
            </div>

            {/* Series filter checkboxes */}
            <div style={{ marginBottom: 'calc(var(--subrow) * 2)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', height: 'calc(var(--subrow) * 3)', marginBottom: 'calc(var(--subrow) * 1)' }}>
                <label style={{ fontSize: 'calc(var(--gu) * 1.149)', fontWeight: 'var(--fw-bold)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Include Series</label>
                <button
                  onClick={toggleAll}
                  style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 'calc(var(--gu) * 4)', height: 'calc(var(--subrow) * 3)', lineHeight: 1, flex: 'none', background: 'none', border: 'none', color: 'var(--accent)', fontSize: 'calc(var(--gu) * 1.104)', cursor: 'pointer', fontFamily: "'Univers Condensed', 'Univers', sans-serif", padding: 0 }}
                >{allSelected ? 'None' : 'All'}</button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--subrow)', maxHeight: 'calc(var(--subrow) * 17)', overflowY: 'auto' }}>
                {venueList.map(([abbr, info]) => (
                  <label
                    key={abbr}
                    style={{ fontSize: 'var(--fs-sm)', fontFamily: 'var(--font-condensed)', fontWeight: 'var(--fw-regular)', color: 'var(--text)', cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'center', gap: 'calc(var(--subrow) * 1)' }}
                  >
                    <input
                      type="checkbox"
                      checked={selectedVenues.has(abbr)}
                      onChange={() => toggleVenue(abbr)}
                      style={{ width: 'calc(var(--subrow) * 2)', height: 'calc(var(--subrow) * 2)', accentColor: 'var(--brand)', cursor: 'pointer' }}
                    />
                    {/* Venue colour as a bar, never as type. These hexes were
                        chosen to sit BEHIND white strip text, so used as a text
                        colour on --surface five of them measured under 1.5:1. */}
                    <span aria-hidden="true" style={{ width: 'calc(var(--subrow) * 0.375)', alignSelf: 'stretch', minHeight: 'calc(var(--subrow) * 1.75)', borderRadius: 'var(--radius-pill)', background: info.color, flex: 'none' }} />
                    {info.longName}
                  </label>
                ))}
              </div>
              <div className="export-count" role="status">
                <span>{nEvents(filteredEvents.length)} selected{outsideRanges.length ? '' : ' \u00b7 none outside your ranges'}</span>
                {outsideRanges.length > 0 && (
                  <button type="button" className="export-count-fix" onClick={addRangeForOutside}>
                    {nEvents(outsideRanges.length)} outside your ranges: add a range
                  </button>
                )}
              </div>
            </div>

            {/* Exclude satellites */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 'calc(var(--subrow) * 2)', marginBottom: 'calc(var(--subrow) * 2)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 'calc(var(--subrow) * 1)', fontSize: 'calc(var(--gu) * 1.208)', fontFamily: "'Univers Condensed', 'Univers', sans-serif", fontWeight: 'var(--fw-regular)', color: 'var(--text)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={excludeSatellites}
                  onChange={e => setExcludeSatellites(e.target.checked)}
                  style={{ width: 'calc(var(--subrow) * 2)', height: 'calc(var(--subrow) * 2)', accentColor: 'var(--accent)', cursor: 'pointer' }}
                />
                Exclude Satellites
              </label>
            </div>

            {/* Light mode toggle */}
            <label style={{ display: 'flex', alignItems: 'center', gap: 'calc(var(--subrow) * 1)', fontSize: 'calc(var(--gu) * 1.208)', fontFamily: "'Univers Condensed', 'Univers', sans-serif", fontWeight: 'var(--fw-regular)', color: 'var(--text)', cursor: 'pointer', marginBottom: 'calc(var(--subrow) * 2)' }}>
              <input
                type="checkbox"
                checked={lightMode}
                onChange={e => setLightMode(e.target.checked)}
                style={{ width: 'calc(var(--subrow) * 2)', height: 'calc(var(--subrow) * 2)', accentColor: 'var(--accent)', cursor: 'pointer' }}
              />
              Export in Light Mode
            </label>

            {/* Group by buy-in range toggle */}
            <label style={{ display: 'flex', alignItems: 'center', gap: 'calc(var(--subrow) * 1)', fontSize: 'calc(var(--gu) * 1.208)', fontFamily: "'Univers Condensed', 'Univers', sans-serif", fontWeight: 'var(--fw-regular)', color: 'var(--text)', cursor: 'pointer', marginBottom: groupByBuyin ? 'calc(var(--subrow) * 1)' : 'calc(var(--subrow) * 2)' }}>
              <input
                type="checkbox"
                checked={groupByBuyin}
                onChange={e => setGroupByBuyin(e.target.checked)}
                style={{ width: 'calc(var(--subrow) * 2)', height: 'calc(var(--subrow) * 2)', accentColor: 'var(--accent)', cursor: 'pointer' }}
              />
              Group by Buy-in Range
            </label>

            {/* Buy-in range editor */}
            {groupByBuyin && (
              <div className="export-ranges" style={{ marginBottom: 'calc(var(--subrow) * 2)', padding: 'var(--subrow) var(--gu)', background: 'var(--surface)', borderRadius: 'var(--radius-sm)', border: 0, boxShadow: 'inset 0 0 0 var(--bw-hair) var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', height: 'calc(var(--subrow) * 3)', marginBottom: 'calc(var(--subrow) * 1)' }}>
                  <span style={{ fontSize: 'calc(var(--gu) * 1.060)', fontWeight: 'var(--fw-bold)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', fontFamily: "'Univers Condensed', 'Univers', sans-serif" }}>Ranges</span>
                  <button
                    onClick={() => setBuyinRanges(prev => [...prev, { min: 0, max: 0, label: '' }])}
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 'calc(var(--gu) * 7)', height: 'calc(var(--subrow) * 3)', lineHeight: 1, flex: 'none', background: 'none', border: 'none', color: 'var(--accent)', fontSize: 'calc(var(--gu) * 1.104)', cursor: 'pointer', fontFamily: "'Univers Condensed', 'Univers', sans-serif", padding: 0 }}
                  >+ Add Range</button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--subrow)' }}>
                  {buyinRanges.map((range, idx) => (
                    <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 'calc(var(--subrow) * 0.75)' }}>
                      <input
                        type="text"
                        value={range.label}
                        onChange={e => {
                          const next = [...buyinRanges];
                          next[idx] = { ...next[idx], label: e.target.value };
                          setBuyinRanges(next);
                        }}
                        placeholder="Label"
                        style={{ flex: 1, padding: 'calc(var(--subrow) * 0.5) calc(var(--subrow) * 1)', border: 'var(--bw-hair) solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg)', color: 'var(--text)', fontFamily: "'Univers Condensed', 'Univers', sans-serif", fontSize: 'calc(var(--gu) * 1.149)' }}
                      />
                      <input
                        type="number"
                        value={range.min === 0 ? '0' : range.min}
                        onChange={e => {
                          const next = [...buyinRanges];
                          next[idx] = { ...next[idx], min: Number(e.target.value) || 0 };
                          setBuyinRanges(next);
                        }}
                        placeholder="Min"
                        className="export-range-amount" style={{ width: 'calc(var(--gu) * 5)', padding: 'calc(var(--subrow) * 0.5) calc(var(--subrow) * 0.75)', border: 'var(--bw-hair) solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg)', color: 'var(--text)', fontFamily: "'Univers Condensed', 'Univers', sans-serif", fontSize: 'calc(var(--gu) * 1.149)', textAlign: 'right' }}
                      />
                      <span style={{ fontSize: 'calc(var(--gu) * 1.060)', color: 'var(--text-muted)' }}>{'\u2013'}</span>
                      <input
                        type="text"
                        value={range.max === Infinity ? '' : range.max}
                        onChange={e => {
                          const next = [...buyinRanges];
                          const val = e.target.value.trim();
                          next[idx] = { ...next[idx], max: val === '' ? Infinity : (Number(val) || 0) };
                          setBuyinRanges(next);
                        }}
                        placeholder={'\u221E'}
                        className="export-range-amount" style={{ width: 'calc(var(--gu) * 5)', padding: 'calc(var(--subrow) * 0.5) calc(var(--subrow) * 0.75)', border: 'var(--bw-hair) solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg)', color: 'var(--text)', fontFamily: "'Univers Condensed', 'Univers', sans-serif", fontSize: 'calc(var(--gu) * 1.149)', textAlign: 'right' }}
                      />
                      {buyinRanges.length > 1 && (
                        <button
                          onClick={() => setBuyinRanges(prev => prev.filter((_, i) => i !== idx))}
                          aria-label="Remove range"
                          // A 2g x 3r box with the X drawn as the icon: the "\u00D7" character's ink sits
                          // on the math axis, below the middle of the box.
                          style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 'calc(var(--gu) * 2)', height: 'calc(var(--subrow) * 3)', flex: 'none', background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0, '--icon-size': 'calc(var(--subrow) * 2)' }}
                        ><Icon.x /></button>
                      )}
                    </div>
                  ))}
                </div>
                <button
                  onClick={() => setBuyinRanges(DEFAULT_BUYIN_RANGES)}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 'calc(var(--gu) * 8)', height: 'calc(var(--subrow) * 3)', lineHeight: 1, marginTop: 'var(--subrow)', background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: 'calc(var(--gu) * 1.001)', cursor: 'pointer', fontFamily: "'Univers Condensed', 'Univers', sans-serif", padding: 0 }}
                >Reset to Defaults</button>
              </div>
            )}

            {/* Total max buyins */}
            {totalMax > 0 && (
              <div style={{ marginBottom: 'calc(var(--subrow) * 2)', padding: 'var(--subrow) var(--gu)', background: 'var(--surface)', borderRadius: 'var(--radius-sm)', border: 0, boxShadow: 'inset 0 0 0 var(--bw-hair) var(--border)' }}>
                <div style={{ fontSize: 'calc(var(--gu) * 1.060)', fontWeight: 'var(--fw-bold)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', lineHeight: 'calc(var(--subrow) * 2)', fontFamily: "'Univers Condensed', 'Univers', sans-serif" }}>Total Maximum Buy-ins</div>
                <div style={{ fontSize: 'calc(var(--gu) * 1.620)', fontWeight: 700, color: 'var(--text)', lineHeight: 'calc(var(--subrow) * 3)', fontFamily: "'Univers Condensed', 'Univers', sans-serif" }}>{totalsByCurrency.map(([cur, v]) => formatCurrencyAmount(v, cur)).join(' + ')}</div>
              </div>
            )}

            {/* Export buttons */}
            <div className="export-options">
              <button className="export-option-btn" onClick={handlePDF} disabled={!filteredEvents.length}>
                <span className="export-option-icon">{'\uD83D\uDCC4'}</span>
                <div>
                  <div className="export-option-label">Download PDF{filteredEvents.length ? ` \u00b7 ${nEvents(filteredEvents.length)}` : ''}</div>
                  <div className="export-option-desc">Table layout, great for printing</div>
                </div>
              </button>
              <button className="export-option-btn" onClick={handleImages} disabled={generating || !filteredEvents.length}>
                <span className="export-option-icon">{generating ? '\u23F3' : '\uD83D\uDDBC\uFE0F'}</span>
                <div>
                  <div className="export-option-label">{generating ? 'Generating...' : `Download Images${filteredEvents.length ? ` \u00b7 ${nEvents(filteredEvents.length)}` : ''}`}</div>
                  <div className="export-option-desc">Story-sized, perfect for sharing</div>
                </div>
              </button>
            </div>
            {/* Centred, so snap-place sets it on the grid; the button whole g wide. */}
            {/* 2r over it, not 1.5: the sheet is anchored to the window's foot, so a half-r gap set its top
                and every control in it half an r off the grid (2026-10-15). */}
            <div className="snap-place" style={{ display: 'flex', width: 'max-content', margin: 'calc(var(--subrow) * 2) auto 0' }}>
              <button className="btn btn-ghost btn-sm snap-g" onClick={onClose}>Cancel</button>
            </div>
          </>
        ) : (
          <>
            <h3>Schedule Images</h3>
            {canvases.length > 1 && (
              <div className="wrapup-slide-picker">
                {canvases.map((_, i) => (
                  <button
                    key={i}
                    className={currentSlide === i ? 'active' : ''}
                    onClick={() => setCurrentSlide(i)}
                  >Page {i + 1}</button>
                ))}
              </div>
            )}
            <div style={{ textAlign: 'center', margin: 'calc(var(--subrow) * 1.5) 0' }}>
              <canvas
                ref={previewRef}
                style={{ width: 'calc(var(--subrow) * 25)', height: 'calc(var(--subrow) * 44.5)', borderRadius: 'calc(var(--subrow) * 1)', border: 'var(--bw-hair) solid var(--border)' }}
              />
            </div>
            <div style={{ display: 'flex', gap: 'calc(var(--subrow) * 1)', justifyContent: 'center' }}>
              <button className="btn btn-primary btn-sm" onClick={handleShareSlide}>
                {canvases.length > 1 ? 'Share This Page' : 'Share Image'}
              </button>
              {canvases.length > 1 && (
                <button className="btn btn-ghost btn-sm" onClick={handleDownloadAll}>Download All</button>
              )}
              <button className="btn btn-ghost btn-sm" onClick={() => { setMode('menu'); setCanvases([]); setCurrentSlide(0); }}>Back</button>
            </div>
          </>
        )}
      </div>
    </>,
    document.body
  );
}
