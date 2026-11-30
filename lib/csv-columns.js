'use strict';
/*
 * A results file's columns read by Claude (owner, 2026-11-29: "adding everything in the worth taking pile", after the
 * Left Pocket comparison: "AI detects any tracker's CSV export"). Bankroll > Import already recognises Poker Bankroll
 * Tracker and Pokerbase's Custom Sheet on sight (vite-app/src/utils/bankroll-csv.js PRESETS) and, for any other file,
 * guessed each field's column from its header's name and asked for the rest. This reads the header and the first rows
 * and answers what the rows are and which column holds each field, in the import screen's own terms (FIELDS,
 * FIELDS_FOR, loaded from that file so the two never disagree). The screen fills its column pickers with the answer,
 * says so, and the player can change any of them before Preview, which still checks every row on the server.
 *
 *   POST /api/bankrolls/import/columns { headers: [..], rows: [[..], ..] } (app admins, as all of Bankroll)
 *     -> { rowsAre, mapping: { field: columnIndex | -1 }, dayFirst: true | false | null, note }
 *
 * What goes to the model: the header row and at most SAMPLE_ROWS rows, each cell cut to CELL_CHARS; nothing else of
 * the account. 20 reads an hour a player (a file is read once). Without ANTHROPIC_API_KEY it is a 503 and the screen
 * keeps the header-name guess. Model: CSV_COLUMNS_MODEL, else quick add's parse model, else claude-opus-5-5, thinking
 * at low effort (the request shape quick add sends those models; lib/quick-add.js callTool runs it).
 */
const path = require('path');
const { pathToFileURL } = require('url');

const SAMPLE_ROWS = 8;
const CELL_CHARS = 60;
const MAX_COLS = 60;
const ROWS_ARE = ['tournament', 'cash', 'mixed', 'adjustment'];

let fieldsP = null;
/** The import screen's fields (vite-app/src/utils/bankroll-csv.js: an ES module with no imports of its own). */
function loadFields() {
  if (!fieldsP) {
    const url = pathToFileURL(path.join(__dirname, '..', 'vite-app', 'src', 'utils', 'bankroll-csv.js')).href;
    fieldsP = import(url).then((m) => ({ FIELDS: m.FIELDS, FIELDS_FOR: m.FIELDS_FOR, FIELD_LABELS: m.FIELD_LABELS }));
  }
  return fieldsP;
}

const clip = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, CELL_CHARS);

/** The request body, cleaned: { headers, rows } or { error }. */
function cleanBody(body) {
  const b = body || {};
  if (!Array.isArray(b.headers) || !b.headers.length) return { error: 'headers must be the file\'s header row' };
  const headers = b.headers.slice(0, MAX_COLS).map(clip);
  const rows = (Array.isArray(b.rows) ? b.rows : []).filter(Array.isArray).slice(0, SAMPLE_ROWS)
    .map((r) => headers.map((_, i) => clip(r[i])));
  if (!rows.length) return { error: 'rows must hold the first rows of the file' };
  return { headers, rows };
}

/** The tool the model answers with: what the rows are, a column for every field (-1 where the file has none). Nothing in
    it is nullable, so it goes strict: the grammar takes at most 16 nullable fields, and there are 18 fields. */
function toolFor(FIELDS) {
  const columns = {};
  for (const f of FIELDS) columns[f.key] = { type: 'integer', description: f.label + ' (-1: not in this file)' };
  return {
    name: 'map_columns',
    description: 'Say what the rows of the results file are, and which column (by its 0-based index in the header list) holds each field; -1 where the file has no such column.',
    input_schema: {
      type: 'object',
      properties: {
        rowsAre: { type: 'string', enum: ROWS_ARE, description: 'tournament: one tournament result a row. cash: one cash game session a row. mixed: both, a column says which. adjustment: deposits and withdrawals.' },
        columns: { type: 'object', properties: columns },
        dateOrder: { type: 'string', enum: ['day', 'month', 'unknown'], description: 'Whether dates like 03/04/2025 are day first, month first, or the sample cannot tell.' },
        note: { type: 'string', description: 'One short sentence for the player on anything they should check (a column you were unsure of), or empty.' },
      },
      required: ['rowsAre', 'columns', 'dateOrder', 'note'],
    },
  };
}

function systemText(FIELDS, FIELDS_FOR, FIELD_LABELS) {
  const lines = [
    'You read the header and first rows of a poker results file a player exported from a tracking app (Poker Bankroll Tracker, Poker Income, Poker Analytics, Left Pocket, Pokerbase, a spreadsheet of their own) and say how to import it.',
    'Answer what the rows are, then for each field the 0-based index of the column that holds it, or -1. Use a column for at most one field. Never guess a column for a field the file does not have.',
    '',
    'The fields each kind of row reads (a field outside its kind is -1):',
  ];
  for (const k of ROWS_ARE) {
    const labels = FIELD_LABELS[k] || {};
    lines.push(`- ${k}: ` + FIELDS_FOR[k].map((key) => {
      const f = FIELDS.find((x) => x.key === key);
      return `${key} (${labels[key] || (f && f.label) || key})`;
    }).join(', '));
  }
  lines.push('', 'How to read them:',
    '- A tournament row: buyin is the buy-in for one entry, entries how many bullets (re-entries count), cash what was won (0 or empty for a bust).',
    '- A cash row: date is when the session started (with the time where the file has it), end when it ended, or hours how long it ran; buyin is the total bought in, cash the cash out.',
    '- mixed: a file of both kinds, where kind is the column that says which (cash, tournament, MTT, SNG...).',
    '- A file with only a profit or result column and no buy-in or cash out: map it to amount and choose adjustment only if the rows are deposits and withdrawals; otherwise map what the file has and say in note that the buy-in and cash out are missing.',
    '- dateOrder: look at every date in the sample; a day above 12 settles it.');
  return lines.join('\n');
}

/** The model's answer, held to the screen's terms: a known kind, each field a column that exists or -1, no column twice. */
function cleanAnswer(input, { headers, FIELDS, FIELDS_FOR }) {
  const rowsAre = ROWS_ARE.includes(input && input.rowsAre) ? input.rowsAre : 'tournament';
  const allowed = new Set(FIELDS_FOR[rowsAre]);
  const used = new Set();
  const mapping = {};
  for (const f of FIELDS) {
    const v = input && input.columns ? input.columns[f.key] : null;
    const ok = allowed.has(f.key) && Number.isInteger(v) && v >= 0 && v < headers.length && !used.has(v);
    mapping[f.key] = ok ? v : -1;
    if (ok) used.add(v);
  }
  const order = input && (input.dateOrder || (typeof input.dayFirst === 'boolean' ? (input.dayFirst ? 'day' : 'month') : null));
  const dayFirst = order === 'day' ? true : order === 'month' ? false : null;
  const note = typeof (input && input.note) === 'string' ? input.note.trim().slice(0, 240) : '';
  return { rowsAre, mapping, dayFirst, note };
}

function mountRoutes(app, { authenticateToken, requireAppAdmin, env = process.env, makeClient = null, callTool = null } = {}) {
  const quickAdd = require('./quick-add');
  const { toStrictSchema } = require('./quick-add/prompt');
  const limiter = quickAdd.createRateLimiter({ limit: 20 });
  let client = null, clientKey = null;
  const getClient = () => {
    const key = env.ANTHROPIC_API_KEY;
    if (!key) return null;
    if (makeClient) return makeClient(key);
    if (!client || clientKey !== key) {
      const Anthropic = require('@anthropic-ai/sdk');
      client = new Anthropic({ apiKey: key, timeout: 60000, maxRetries: 1 });
      clientKey = key;
    }
    return client;
  };
  const run = callTool || quickAdd.callTool;

  app.post('/api/bankrolls/import/columns', authenticateToken, requireAppAdmin, async (req, res) => {
    const body = cleanBody(req.body);
    if (body.error) return res.status(400).json({ error: body.error });
    const c = getClient();
    if (!c) return res.status(503).json({ error: 'Reading columns is not set up here' });
    const slot = limiter.take(String(req.user.id));
    if (!slot.ok) return res.status(429).json({ error: 'Too many files read this hour. Pick the columns by hand.' });
    try {
      const { FIELDS, FIELDS_FOR, FIELD_LABELS } = await loadFields();
      const tool = toolFor(FIELDS);
      const model = env.CSV_COLUMNS_MODEL || env.QUICK_ADD_PARSE_MODEL || 'claude-opus-5-5';
      const table = [body.headers, ...body.rows].map((r, i) => (i === 0 ? 'header' : `row ${i}`) + ': ' + JSON.stringify(r)).join('\n');
      const columnsList = body.headers.map((h, i) => `${i}: ${h || '(no name)'}`).join('\n');
      const request = {
        model,
        max_tokens: 4000,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'low' },
        system: [{ type: 'text', text: systemText(FIELDS, FIELDS_FOR, FIELD_LABELS)
          + '\n\n# How to answer\nAnswer only by calling the map_columns tool, exactly once. Do not reply in text.' }],
        tools: [{ ...tool, strict: true, input_schema: toStrictSchema(tool.input_schema) }],
        tool_choice: { type: 'auto', disable_parallel_tool_use: true },
        messages: [{ role: 'user', content: `<columns>\n${columnsList}\n</columns>\n<sample>\n${table}\n</sample>` }],
      };
      const out = await run(c, request, tool.name);
      res.json(cleanAnswer(out && out.input, { headers: body.headers, FIELDS, FIELDS_FOR }));
    } catch (err) {
      console.error('[csv-columns]', err && (err.status || ''), err && err.message);
      res.status(502).json({ error: 'The columns could not be read. Pick them by hand.' });
    }
  });
}

module.exports = { mountRoutes, cleanBody, cleanAnswer, toolFor, systemText, loadFields, SAMPLE_ROWS, CELL_CHARS };
