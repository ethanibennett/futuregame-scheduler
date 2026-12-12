// ── Shared setup for the replay exporters ──
//
// The GIF path and the video path each solved some of the same problems and
// each missed the ones the other had solved: the GIF added top padding so the
// top seat's cards were not sheared off and the video did not; neither froze
// animations, so both sampled the neon theme's infinite pulse at a random
// phase and caught chips mid-arc; both inherited whatever app theme the
// viewer happened to be on, so the same hand exported four different ways;
// and both captured a 10%-opacity watermark that dithering largely dissolves.
//
// One preparation, used by both, so a fix lands in one place.

import { motionFor } from './replayer-motion.js';
import { rateFor } from './spring.js';

/**
 * Put the table into capture condition and return a function that undoes it.
 *
 * The spring moments (utils/replayer-motion.js) are Web Animations, which the [data-capturing]
 * freeze does not touch: under capture they are created paused at their start, their arrivals
 * (the pot and stack ticks) wait for a seek, and captureStepFrames() below either seeks them frame
 * by frame or finishes them before the still — never a frame frozen at a 0% keyframe.
 *
 * @param {HTMLElement} tableEl - the .replayer-table element
 * @param {object} [opts]
 * @param {number} [opts.speed] - the export's ms per step: the springs run at the autoplay rate for it
 * @param {number} [opts.fps] - the frame rate its moments are seeked at (a fast flight's stretch is
 *                              sized to the distance between two of its frames)
 * @returns {() => void} restore
 */
export function beginCapture(tableEl, { speed, fps = 0 } = {}) {
  const motion = motionFor(tableEl);
  if (motion) motion.setCapture(true, { rate: rateFor(speed), fps });
  const prev = {
    padTop: tableEl.style.paddingTop,
    marginTop: tableEl.style.marginTop,
  };
  // 83: the top seat's cards overflow the table box. The GIF path knew this
  // and padded for it; the video path captured the same element unpadded and
  // sheared the opponent's hole cards off the top of every clip.
  tableEl.style.paddingTop = '50px'; /* px: capture-only overflow compensation, sized to the rendered table's device px (fed to domToCanvas) — not page layout */
  tableEl.style.marginTop = '0px';
  // 88 / 90 / 91 — see the [data-capturing] rules in styles.css.
  tableEl.setAttribute('data-capturing', '1');

  return () => {
    tableEl.style.paddingTop = prev.padTop;
    tableEl.style.marginTop = prev.marginTop;
    tableEl.removeAttribute('data-capturing');
    if (motion) motion.setCapture(false);
  };
}

/**
 * Capture one step: the spring moment it starts, seeked frame by frame at `fps`, then the settled
 * state held for the rest of the step. When the moment does not fit the step's frames (a fast
 * export speed, or a GIF whose budget is spent) the springs are finished instead and the step is
 * one settled still, as before. Without springs (flag '0') it is exactly one still.
 *
 * While it seeks, the table carries [data-capture-motion]: the closing bookend, which covers the
 * whole table at the result, waits for the settled still, so the pot is seen going to the winner.
 * The result's last seeked frame (the pot landed, the stack counted up) is held a little before
 * the bookend takes over.
 *
 * @param {HTMLElement} tableEl
 * @param {object} opts
 * @param {number} opts.fps
 * @param {number} opts.maxFrames         the step's length in output frames
 * @param {number} [opts.minMotionFrames] below this a moment is not worth its frames (a GIF)
 * @param {string[]} [opts.skipKinds]      moments finished rather than seeked: both exporters skip
 *                                         the push-outs ('action'; owner, 2026-10-12), four frames on
 *                                         every bet and call of a hand for 150ms of motion
 * @param {(hold:number, settled:boolean) => Promise<void>} opts.grab  capture one frame, held `hold` frames
 * @returns {Promise<number>} how many motion frames were captured (a GIF's or a video's budget)
 */
export async function captureStepFrames(tableEl, { fps, maxFrames, minMotionFrames = 2, skipKinds = [], grab }) {
  const motion = motionFor(tableEl);
  let used = 0, captures = 0;
  if (motion && fps > 0 && maxFrames > 1 && motion.momentKind && !skipKinds.includes(motion.momentKind)) {
    const ext = motion.extentMs();
    const need = Math.ceil((ext * fps) / 1000);
    // The result's landed pot, held for a beat (0.4s) before the bookend, when the step has room.
    const tail = motion.momentKind === 'result' ? Math.max(1, Math.min(Math.round(fps * 0.4), maxFrames - need - 1)) : 1;
    if (ext > 0 && need >= minMotionFrames && need < maxFrames) {
      tableEl.setAttribute('data-capture-motion', '1');
      try {
        for (let f = 0; f < need; f++) {
          motion.seek((f * 1000) / fps);
          const hold = f === need - 1 ? tail : 1;
          await grab(hold, false);
          used += hold;
          captures++;
        }
      } finally {
        tableEl.removeAttribute('data-capture-motion');
      }
    }
  }
  if (motion) motion.finishAll();
  await grab(Math.max(1, maxFrames - used), true);
  return captures;
}

/* At least this many redraws for a motion frame (the first at 100ms, the fourth at 403ms). */
const MOTION_MIN_REDRAWS = 4;

/* What in the table can need decoding in the captured SVG: images and CSS url() images. Gradients
   cannot; they paint with the SVG. */
function decodableImages(el) {
  let n = el.querySelectorAll('img, image').length;
  const props = ['background-image', 'border-image-source', '-webkit-mask-image', 'mask-image', 'list-style-image'];
  for (const e of el.querySelectorAll('*')) {
    const cs = getComputedStyle(e);
    for (const p of props) { const v = cs.getPropertyValue(p); if (v && v.indexOf('url(') >= 0) n++; }
  }
  return n;
}

/**
 * Capture one MOTION frame of a spring moment (a seeked frame, never a settled still).
 *
 * modern-screenshot works around a Safari/Firefox decoding bug by redrawing the captured SVG once
 * per embedded image, 100ms + i apart, so the nested svg+xml images (the card faces) have decoded
 * by the last draw. It counts every non-'none' CSS background as an image, gradients included, and
 * the table has 19-23 of them: a capture scheduled 27-30 redraws and slept about 3s for 4-11 images
 * (Playwright WebKit, the 8-max hand: 4.1-4.7s a capture, 0.6-0.9s with no redraws at all, the same
 * pixels). A motion frame keeps one redraw per image that can need decoding, at the library's own
 * interval, and never fewer than four; it drops the redraws counted for gradients. The settled
 * stills, which every step is held on, keep the library's behaviour untouched. Elsewhere (Chromium)
 * the library schedules no redraws and this changes nothing.
 *
 * @param {object} ms       the modern-screenshot module
 * @param {HTMLElement} el
 * @param {object} options  domToCanvas options
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function captureMotionCanvas(ms, el, options) {
  if (!ms.createContext || !ms.destroyContext) return ms.domToCanvas(el, options);
  const keep = Math.max(MOTION_MIN_REDRAWS, decodableImages(el));
  let context = null;
  context = await ms.createContext(el, {
    ...options,
    // After every image has been embedded (and counted), before the SVG is drawn.
    onCreateForeignObjectSvg: () => { if (context) context.drawImageCount = Math.min(context.drawImageCount, keep); },
  });
  try {
    return await ms.domToCanvas(context);
  } finally {
    try { ms.destroyContext(context); } catch { /* already gone */ }
  }
}

/**
 * One capture context for a whole export (owner, 2026-12-11: the story export was "slow to the point of being
 * almost unusable").
 *
 * domToCanvas(el) builds a context per call: it fetches and base64-encodes every font and image on the table again,
 * and in WebKit it then redraws the captured SVG once per image it counted (gradients included), 100ms + i apart, so
 * the card faces nested in it have decoded: 27-30 redraws, about 3s, on every settled still. Here the context is made
 * once (its fetched fonts and images are cached in it, the library's own reuse), each frame is drawn by us, and the
 * redraws stop as soon as the frame stops changing: a frame whose images have decoded draws the same pixels twice.
 * The library's full count is kept for the first frame, while nothing on the table has been decoded yet, and as the
 * ceiling on every other.
 *
 * @param {object} ms       the modern-screenshot module
 * @param {HTMLElement} el
 * @param {object} options  domToCanvas options (width, height, scale, backgroundColor)
 * @returns {Promise<{ capture: ({ settled: boolean }) => Promise<HTMLCanvasElement>, destroy: () => void }>}
 */
export async function createCapturer(ms, el, options) {
  const plain = {
    capture: ({ settled }) => (settled ? ms.domToCanvas(el, options) : captureMotionCanvas(ms, el, options)),
    destroy() {},
  };
  if (!ms.createContext || !ms.destroyContext || !ms.domToForeignObjectSvg || !ms.loadMedia) return plain;
  /* Only the standard properties, never the custom ones (--*): the clone carries every property's computed value,
     var() already resolved, so the app's tokens copied onto each element (about 22 KB an element, 2.4 MB of a 3.5 MB
     frame on an 8-max table) only made the SVG slower to build and to load. */
  const standard = [...getComputedStyle(el)].filter(n => !n.startsWith('--'));
  let context;
  try { context = await ms.createContext(el, { ...options, includeStyleProperties: standard }); } catch { return plain; }
  const doc = el.ownerDocument;
  const resetStyles = () => {
    // What domToCanvas does after each render of a kept context, so the next clone starts clean.
    const style = doc.createElement('style');
    style.appendChild(doc.createTextNode('\n.______background-clip--text {\n  background-clip: text;\n  -webkit-background-clip: text;\n}\n'));
    context.svgStyleElement = style;
    context.svgDefsElement = doc.createElementNS('http://www.w3.org/2000/svg', 'defs');
    context.svgStyles.clear();
  };
  let first = true;
  return {
    async capture() {
      const svg = await ms.domToForeignObjectSvg(context);
      let xml = new XMLSerializer().serializeToString(svg);
      xml = xml.replace(/[\u0000-\u0008\v\f\u000E-\u001F\uD800-\uDFFF￾￿]/gu, '');
      resetStyles();
      const count = context.drawImageCount;
      context.drawImageCount = 0;
      const img = await ms.loadMedia('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml), { timeout: context.timeout, ownerDocument: doc });
      const canvas = doc.createElement('canvas');
      canvas.width = Math.floor(context.width * context.scale);
      canvas.height = Math.floor(context.height * context.scale);
      const c2d = canvas.getContext('2d', { willReadFrequently: count > 0 });
      const draw = () => {
        c2d.clearRect(0, 0, canvas.width, canvas.height);
        if (context.backgroundColor) { c2d.fillStyle = context.backgroundColor; c2d.fillRect(0, 0, canvas.width, canvas.height); }
        try { c2d.drawImage(img, 0, 0, canvas.width, canvas.height); } catch { /* not decodable yet */ }
      };
      draw();
      if (count > 0) {
        if (first) {
          for (let i = 0; i < count; i++) { await sleep(i + 100); draw(); }
        } else {
          let prev = frameSig(c2d, canvas), same = 0;
          for (let i = 0; i < count && same < STABLE_DRAWS; i++) {
            await sleep(REDRAW_MS);
            draw();
            const sig = frameSig(c2d, canvas);
            same = sig === prev ? same + 1 : 0;
            prev = sig;
          }
        }
      }
      first = false;
      return canvas;
    },
    destroy() { try { ms.destroyContext(context); } catch { /* already gone */ } },
  };
}

/* A frame has settled when this many redraws in a row, REDRAW_MS apart, drew the same pixels. */
const STABLE_DRAWS = 2;
const REDRAW_MS = 40;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
/* A cheap fingerprint of a canvas: every 3rd pixel's channels folded into a 32-bit hash. A card face that has not
   decoded is a block of thousands of pixels, so a stride of 3 cannot miss it. */
function frameSig(c2d, canvas) {
  const d = c2d.getImageData(0, 0, canvas.width, canvas.height).data;
  let h = 2166136261;
  for (let i = 0; i < d.length; i += 12) {
    h = Math.imul(h ^ d[i], 16777619);
    h = Math.imul(h ^ d[i + 1], 16777619);
    h = Math.imul(h ^ d[i + 2], 16777619);
    h = Math.imul(h ^ d[i + 3], 16777619);
  }
  return h;
}

/**
 * 82: the GIF scaled by devicePixelRatio, so the same ~380px table captured at
 * about 380px from a desktop monitor and about 1100px from an iPhone, while
 * the video was a flat 540 regardless. One hand had three export resolutions
 * depending on which screen happened to trigger it. Both target this now.
 */
export const EXPORT_WIDTH = 720;

/** The scale factor that renders `el` at EXPORT_WIDTH. */
export function exportScale(el) {
  return EXPORT_WIDTH / (el.offsetWidth || EXPORT_WIDTH);
}

/**
 * 95: the sticker was composed onto a slate gradient (#0f172a → #1e293b) that
 * appears nowhere in this app, behind a table that is purple. The felt already
 * derives its own light and dark stops inline from the chosen colour; the
 * background derives from the same place, so the frame is one palette.
 */
export function feltBackdrop(feltColor) {
  const m = String(feltColor || '').match(/#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i);
  if (!m) return { top: '#1b1526', bottom: '#0c0912' };
  const [r, g, b] = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
  const dark = (f) => '#' + [r, g, b].map(v => Math.round(v * f).toString(16).padStart(2, '0')).join('');
  return { top: dark(0.52), bottom: dark(0.22) };
}

/**
 * 96: the chroma fill was pure #00ff00 — and the table renders green raise
 * text, green winner names and a four-colour deck whose clubs are green, so a
 * normal key tolerance punches holes in exactly the things you want kept.
 * Broadcast green sits far enough from every green the UI uses.
 */
export const CHROMA_GREEN = '#00b140';

/**
 * 89: both exporters were hardcoded at 900ms per step while the replayer's own
 * speed control offers 0.5x through 4x and affected neither, so a thirty-step
 * hand always came out as a 27-second clip. `speed` is the replayer's own ms
 * per step; the export uses it directly.
 */
export function stepDelay(speed) {
  const ms = Number(speed);
  // Floor at 60ms (~16 steps/s). The story flow offers up to 8x (125ms); the
  // old 150ms floor quietly capped anything faster than ~6.7x, so the fastest
  // options did nothing. 60ms leaves headroom without dropping below a couple
  // of 24fps frames per step.
  return Number.isFinite(ms) && ms > 0 ? Math.min(2000, Math.max(60, ms)) : 900;
}
