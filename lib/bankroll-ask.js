'use strict';
/*
 * Ask your bankroll (docs/catalogues/bankroll-standard 33, 2026-12-04): a question in the player's words ("hourly at
 * Parx 5/10 on weekends this year") becomes Reports' filters and report. The model only PICKS: it answers by calling
 * set_filters with keys from the lists the client sent (the player's own rooms, games, stakes and years, as Reports'
 * filter chips name them), every value held here to those lists, and the client works out the figure itself from its
 * own facts. So no figure can be invented, and the player sees the filter it used, which they can change.
 *
 *   POST /api/bankrolls/ask { question, today, options: { <dimension>: [{ key, label }], reports: [{ key, label }],
 *                            years: ['2026', ...] } }
 *     -> { filters: { range, types, rooms, games, stakes, weekdays, dayparts, formats }, report, metric, note }
 *
 * What goes to the model: the question (200 characters at most) and those lists (labels cut to 60 characters, 80 a
 * list): nothing else of the account, never a result, a balance or a figure of theirs (a buy-in band's name,
 * "$300–799", is a range every player's list has). 30 questions an hour a player. Without ANTHROPIC_API_KEY it is
 * a 503. Model: BANKROLL_ASK_MODEL, else quick add's parse model, else claude-opus-5-5, thinking at low effort, through
 * quick add's callTool, as the CSV column reader (lib/csv-columns.js).
 */

const DIMS = ['types', 'rooms', 'games', 'stakes', 'weekdays', 'dayparts', 'formats'];
const METRICS = ['net', 'hourly', 'roi', 'bbhr', 'played', 'itm'];
const MAX_Q = 200, MAX_OPTS = 80, LABEL = 60;

const clip = (v, n = LABEL) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);

/** The body, cleaned: { question, today, options } or { error }. */
function cleanBody(body) {
  const b = body || {};
  const question = clip(b.question, MAX_Q);
  if (!question) return { error: 'Ask a question' };
  const today = /^\d{4}-\d{2}-\d{2}$/.test(String(b.today || '')) ? String(b.today) : new Date().toISOString().slice(0, 10);
  const o = b.options || {};
  const list = (xs) => (Array.isArray(xs) ? xs : []).slice(0, MAX_OPTS)
    .filter((x) => x && typeof x.key === 'string' && x.key.length <= LABEL)
    .map((x) => ({ key: x.key, label: clip(x.label || x.key) }));
  const options = {};
  for (const d of DIMS) options[d] = list(o[d]);
  options.reports = list(o.reports);
  options.years = (Array.isArray(o.years) ? o.years : []).map(String).filter((y) => /^\d{4}$/.test(y)).slice(0, 30);
  return { question, today, options };
}

/** The tool: every field required and nothing nullable (strict), empty lists for "any". */
function toolFor() {
  const arr = (d) => ({ type: 'array', items: { type: 'string' }, description: `Keys from the ${d} list; empty for any.` });
  return {
    name: 'set_filters',
    description: "Set the bankroll report's filters and pick the report and the figure that answer the player's question. Use only keys from the lists given.",
    input_schema: {
      type: 'object',
      properties: {
        range: { type: 'string', description: "'all', '30d', '90d', '12m', or 'y' and a year from the years list (y2026)." },
        types: arr('types'), rooms: arr('rooms'), games: arr('games'), stakes: arr('stakes'),
        weekdays: arr('weekdays'), dayparts: arr('dayparts'), formats: arr('formats'),
        report: { type: 'string', description: 'A key from the reports list: the breakdown to show under the answer.' },
        metric: { type: 'string', enum: METRICS, description: 'The figure that answers it: net (profit), hourly (cash per hour), roi (tournament ROI), bbhr (big blinds an hour), played (how many), itm (cashes).' },
        note: { type: 'string', description: 'One short sentence for anything in the question you could not match to a list (a room they have not played), or empty.' },
      },
      required: ['range', ...DIMS, 'report', 'metric', 'note'],
    },
  };
}

function promptText(q) {
  const lines = [`Today is ${q.today}. The player asks about their own poker results. Turn the question into the report's filters, using only the keys below. "This year" is y${q.today.slice(0, 4)}, "last year" y${Number(q.today.slice(0, 4)) - 1}; weekends are Saturday and Sunday; cash means type cash, tournaments or MTTs type tournament.`];
  for (const d of [...DIMS, 'reports']) {
    if (!q.options[d].length) continue;
    lines.push(`<${d}>\n${q.options[d].map((x) => `${x.key}: ${x.label}`).join('\n')}\n</${d}>`);
  }
  lines.push(`<years>${q.options.years.join(', ')}</years>`);
  lines.push(`<question>${q.question}</question>`);
  return lines.join('\n');
}

/** The model's answer, held to the lists it was given. */
function cleanAnswer(input, q) {
  const i = input || {};
  const keys = (d) => new Set(q.options[d].map((x) => x.key));
  const filters = { range: 'all' };
  const r = String(i.range || 'all');
  if (['all', '30d', '90d', '12m'].includes(r) || (/^y\d{4}$/.test(r) && q.options.years.includes(r.slice(1)))) filters.range = r;
  for (const d of DIMS) {
    const ok = keys(d);
    filters[d] = [...new Set((Array.isArray(i[d]) ? i[d] : []).map(String).filter((k) => ok.has(k)))];
  }
  const reports = keys('reports');
  const report = reports.has(String(i.report)) ? String(i.report) : null;
  const metric = METRICS.includes(i.metric) ? i.metric : 'net';
  const note = typeof i.note === 'string' ? i.note.trim().slice(0, 240) : '';
  return { filters, report, metric, note };
}

function mountRoutes(app, { authenticateToken, requireRegistered, env = process.env, makeClient = null, callTool = null } = {}) {
  const quickAdd = require('./quick-add');
  const { toStrictSchema } = require('./quick-add/prompt');
  const limiter = quickAdd.createRateLimiter({ limit: 30 });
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

  app.post('/api/bankrolls/ask', authenticateToken, requireRegistered, async (req, res) => {
    const q = cleanBody(req.body);
    if (q.error) return res.status(400).json({ error: q.error });
    const c = getClient();
    if (!c) return res.status(503).json({ error: 'Asking is not set up here. Use the filters.' });
    const slot = limiter.take(String(req.user.id));
    if (!slot.ok) return res.status(429).json({ error: 'Too many questions this hour. Use the filters.' });
    try {
      const tool = toolFor();
      const request = {
        model: env.BANKROLL_ASK_MODEL || env.QUICK_ADD_PARSE_MODEL || 'claude-opus-5-5',
        max_tokens: 3000,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'low' },
        system: [{ type: 'text', text: 'You set the filters of a poker player\'s results report so that it answers their question. You never state a figure: the report computes it.'
          + '\n\n# How to answer\nAnswer only by calling the set_filters tool, exactly once. Do not reply in text.' }],
        tools: [{ ...tool, strict: true, input_schema: toStrictSchema(tool.input_schema) }],
        tool_choice: { type: 'auto', disable_parallel_tool_use: true },
        messages: [{ role: 'user', content: promptText(q) }],
      };
      const out = await run(c, request, tool.name);
      res.json(cleanAnswer(out && out.input, q));
    } catch (err) {
      console.error('[bankroll-ask]', err && (err.status || ''), err && err.message);
      res.status(502).json({ error: 'That question could not be read. Use the filters.' });
    }
  });
}

module.exports = { mountRoutes, cleanBody, cleanAnswer, toolFor, promptText, DIMS, METRICS };
