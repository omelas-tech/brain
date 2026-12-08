/**
 * Minimal Messages API client for the end-to-end benchmark harnesses.
 *
 * Sonnet 5.5 only (the run's preregistered constraint: one vendor, one model,
 * for both the reader and the judge). No SDK — the benchmark package has no
 * runtime dependencies, and claude-direct.js already speaks raw HTTPS.
 *
 * Determinism notes, disclosed in every results file:
 *  - Sonnet 5.5 rejects `temperature`, so the official T=0 cannot be set.
 *  - Thinking cannot be disabled; `between_tools` is the lightest mode, and with
 *    no tools in the request the model answers directly, like the no-thinking
 *    readers the official setups used.
 */
const https = require('https');

const MODEL = process.env.E2E_MODEL || 'claude-sonnet-5-5';
const PRICE = { input: 2 / 1e6, output: 10 / 1e6, cacheRead: 0.1 / 1e6 }; // USD per token

function post(path, body, { timeout = 300000 } = {}) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return Promise.reject(new Error('ANTHROPIC_API_KEY not set (benchmark/.env)'));
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.anthropic.com', path, method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(data),
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      timeout,
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let json; try { json = JSON.parse(buf); } catch { json = { raw: buf }; }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(json);
        const err = new Error(`HTTP ${res.statusCode}: ${(json.error && json.error.message) || buf.slice(0, 300)}`);
        err.status = res.statusCode;
        err.retryAfter = Number(res.headers['retry-after']) || 0;
        reject(err);
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One user-turn completion, retried on 429/5xx/overload with backoff. */
async function complete(prompt, { maxTokens, retries = 6 } = {}) {
  const body = {
    model: MODEL,
    max_tokens: maxTokens,
    thinking: { type: 'between_tools' },
    messages: [{ role: 'user', content: prompt }],
  };
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await post('/v1/messages', body);
      const text = (r.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
      const u = r.usage || {};
      return {
        text,
        stop_reason: r.stop_reason,
        usage: { input: u.input_tokens || 0, output: u.output_tokens || 0, cache_read: u.cache_read_input_tokens || 0 },
      };
    } catch (e) {
      const retryable = !e.status || e.status === 429 || e.status === 529 || e.status >= 500;
      if (!retryable || attempt >= retries) throw e;
      await sleep(Math.max(e.retryAfter * 1000, 2000 * 2 ** attempt));
    }
  }
}

/** Free token count for a prompt (count_tokens endpoint is not billed). */
async function countTokens(prompt) {
  const r = await post('/v1/messages/count_tokens', { model: MODEL, messages: [{ role: 'user', content: prompt }] });
  return r.input_tokens;
}

function cost(usage) {
  return usage.input * PRICE.input + usage.output * PRICE.output + (usage.cache_read || 0) * PRICE.cacheRead;
}

/** Run `fn` over `items` with at most `n` in flight; preserves nothing but completion. */
async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  });
  await Promise.all(workers);
}

/* ── Message Batches API (50% price, async, up to 24h) ── */

function get(urlOrPath) {
  const u = new URL(urlOrPath, 'https://api.anthropic.com');
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: 'GET',
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      timeout: 300000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks).toString('utf-8');
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(buf);
        const err = new Error(`HTTP ${res.statusCode} GET ${u.pathname}: ${buf.slice(0, 300)}`);
        err.status = res.statusCode; reject(err);
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function withRetry(fn, retries = 6) {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); } catch (e) {
      const retryable = !e.status || e.status === 429 || e.status === 529 || e.status >= 500;
      if (!retryable || attempt >= retries) throw e;
      await sleep(2000 * 2 ** attempt);
    }
  }
}

/** Same request shape as complete(), for one batch entry. */
function batchParams(prompt, maxTokens) {
  return { model: MODEL, max_tokens: maxTokens, thinking: { type: 'between_tools' }, messages: [{ role: 'user', content: prompt }] };
}

/** requests: [{ custom_id, params }] → batch object ({ id, processing_status, ... }). */
function createBatch(requests) {
  return withRetry(() => post('/v1/messages/batches', { requests }, { timeout: 600000 }));
}

async function getBatch(id) {
  return JSON.parse(await withRetry(() => get(`/v1/messages/batches/${id}`)));
}

/** Results of an ended batch → [{ custom_id, ok, text, stop_reason, usage, error }]. */
async function batchResults(batch) {
  const body = await withRetry(() => get(batch.results_url));
  return body.split('\n').filter(Boolean).map((l) => {
    const r = JSON.parse(l);
    if (r.result && r.result.type === 'succeeded') {
      const m = r.result.message; const u = m.usage || {};
      return {
        custom_id: r.custom_id, ok: true, stop_reason: m.stop_reason,
        text: (m.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''),
        usage: { input: u.input_tokens || 0, output: u.output_tokens || 0, cache_read: u.cache_read_input_tokens || 0 },
      };
    }
    return { custom_id: r.custom_id, ok: false, error: r.result ? `${r.result.type}: ${JSON.stringify(r.result.error || {}).slice(0, 200)}` : 'no result' };
  });
}

module.exports = { MODEL, PRICE, complete, countTokens, cost, pool, sleep, batchParams, createBatch, getBatch, batchResults };
