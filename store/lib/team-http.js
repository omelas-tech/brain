'use strict';

/**
 * brain-store — shared brains over HTTP
 *
 * The routes of SHARED-BRAINS.md (`/api/team`), the sign-in that turns a person
 * into a page session, and the Team page itself (`/team`). Everything here is
 * reached only when the operator switched shared brains on.
 *
 * Four bearer tokens arrive here (SHARED-BRAINS-DESIGN.md §2):
 *   bst_…        a static token: refused everywhere, `person_only`
 *   an ID token  what a connector forwards: the agent routes only
 *   bsp_…        a page session from the sign-in below: everything, for 12 hours
 *   bss_…        the key of a trusted source: its own three routes, nothing else
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { UUID_RE } = require('./storage');
const { TeamError } = require('./team');

const SIGN_IN_MAX_AGE_S = 12 * 60 * 60;
const CLOCK_TOLERANCE_S = 60;
const SESSION_KEPT_S = 7 * 24 * 60 * 60; // long enough to say "sign in again"
const FLOW_TTL_MS = 10 * 60 * 1000;
const HANDOFF_TTL_MS = 60 * 1000;
const BODY_LIMIT = 64 * 1024;
const SESSION_PREFIX = 'bsp_';
const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const PAGE_DIR = path.join(__dirname, '..', 'team-page');
const PAGE_FILES = {
  '/team': ['index.html', 'text/html; charset=utf-8'],
  '/team/': ['index.html', 'text/html; charset=utf-8'],
  '/team/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/team/style.css': ['style.css', 'text/css; charset=utf-8'],
  // The page's two typefaces, served from here so that it asks no other host for anything.
  ...Object.fromEntries(['space-grotesk-latin', 'space-grotesk-latin-ext', 'jetbrains-mono-latin', 'jetbrains-mono-latin-ext']
    .map((name) => [`/team/fonts/${name}.woff2`, [`fonts/${name}.woff2`, 'font/woff2']])),
};
const PAGE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; font-src 'self'; img-src 'self' data:; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const random = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const refuse = (status, code, message) => new TeamError(status, code, message);

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return out;
}

/** Page sessions: a hash of the token, the user, and when that person signed in. */
class Sessions {
  constructor(file, storage, now) {
    this.file = file;
    this.storage = storage;
    this.now = now;
    try {
      this.all = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      this.all = {};
    }
  }

  save() {
    const oldest = Math.floor(this.now() / 1000) - SESSION_KEPT_S;
    for (const [hash, s] of Object.entries(this.all)) if (s.auth_time < oldest) delete this.all[hash];
    this.storage.writeAtomic(this.file, JSON.stringify(this.all) + '\n');
  }

  create(userId, authTime) {
    const token = SESSION_PREFIX + random();
    this.all[sha256(token)] = { user_id: userId, auth_time: authTime };
    this.save();
    return token;
  }

  find(token) {
    if (typeof token !== 'string' || token.length > 200) return null;
    const hit = Object.prototype.hasOwnProperty.call(this.all, sha256(token)) ? this.all[sha256(token)] : null;
    if (!hit || hit.auth_time < Math.floor(this.now() / 1000) - SESSION_KEPT_S) return null;
    return hit;
  }

  remove(token) {
    delete this.all[sha256(token)];
    this.save();
  }
}

/**
 * @param {Object} ctx
 * @param {import('./team').Team} ctx.team
 * @param {import('./auth').UserStore} ctx.users
 * @param {import('./storage').Storage} ctx.storage
 * @param {{verify: Function, discovery: Function}} ctx.verifier
 * @param {Object} ctx.oidc            { issuer, audience, clientSecret?, scopes?, authParams?, fetch? }
 * @param {string} ctx.publicUrl       where people open the store in a browser
 * @param {(claims: Object) => Object|null} ctx.provision   the user behind verified claims, or null
 * @param {(req) => Promise<{user: Object, kind: string}>} ctx.identify  static and ID tokens
 * @param {(req) => never} ctx.unauthorized   counts the failure, then throws 401 or 429
 * @param {(userId: string) => void} ctx.countRequest  the per-user rate limit
 * @param {Function} ctx.send  ctx.readBody  ctx.bearer
 * @param {() => number} ctx.now
 */
function createTeamHttp(ctx) {
  const { team, users, verifier, oidc, send, now } = ctx;
  const publicUrl = String(ctx.publicUrl).replace(/\/+$/, '');
  const secure = publicUrl.startsWith('https:');
  const doFetch = oidc.fetch || globalThis.fetch;
  const sessions = new Sessions(path.join(team.root, 'sessions.json'), ctx.storage, now);
  const flows = new Map(); // state -> { nonce, verifier, until }
  const handoffs = new Map(); // one-time value -> { token, until }
  const page = {};
  for (const [route, [file, type]] of Object.entries(PAGE_FILES)) {
    page[route] = { body: fs.readFileSync(path.join(PAGE_DIR, file)), type };
  }

  const cookie = (name, value, maxAge, sameSite) =>
    `${name}=${value}; Path=/team; Max-Age=${maxAge}; HttpOnly; SameSite=${sameSite}${secure ? '; Secure' : ''}`;

  function html(res, status, title, message, headers) {
    const body = Buffer.from(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      `<title>${title}</title><link rel="stylesheet" href="/team/style.css">` +
      '<main class="auth-main"><div class="auth-center"><div class="auth-form">' +
      `<h1>${title}</h1><p class="intro">${message}</p>` +
      '<div class="btn-row"><a class="btn btn-primary" href="/team">Back to the Team page</a></div></div></div></main>'
    );
    res.writeHead(status, { ...PAGE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': body.length, ...(headers || {}) });
    res.end(body);
  }

  function prune(map) {
    const at = now();
    for (const [key, value] of map) if (value.until <= at) map.delete(key);
  }

  // -- sign-in -----------------------------------------------------------------

  async function startSignIn(res) {
    let doc;
    try {
      doc = await verifier.discovery();
      new URL(doc.authorization_endpoint);
    } catch {
      return html(res, 502, 'Sign-in is not available', 'This store could not reach its identity provider. Try again shortly.');
    }
    prune(flows);
    if (flows.size > 5000) return html(res, 503, 'Busy', 'Too many sign-ins are in progress. Try again in a few minutes.');
    const state = random();
    const flow = { nonce: random(), verifier: random(), until: now() + FLOW_TTL_MS };
    flows.set(state, flow);
    const target = new URL(doc.authorization_endpoint);
    const params = {
      response_type: 'code',
      client_id: oidc.audience,
      redirect_uri: publicUrl + '/team/callback',
      scope: oidc.scopes || 'openid email profile',
      state,
      nonce: flow.nonce,
      code_challenge: crypto.createHash('sha256').update(flow.verifier).digest('base64url'),
      code_challenge_method: 'S256',
      // Both ask the issuer to say when the person last signed in themselves.
      max_age: String(SIGN_IN_MAX_AGE_S),
      claims: JSON.stringify({ id_token: { auth_time: { essential: true } } }),
    };
    for (const [k, v] of Object.entries(params)) target.searchParams.set(k, v);
    for (const [k, v] of new URLSearchParams(oidc.authParams || '')) target.searchParams.set(k, v);
    res.writeHead(302, {
      ...PAGE_HEADERS,
      Location: target.toString(),
      'Set-Cookie': cookie('bs_team_flow', state, FLOW_TTL_MS / 1000, 'Lax'),
    });
    res.end();
  }

  async function finishSignIn(req, res, url) {
    const failed = (message) => html(res, 400, 'Sign-in did not work', message, { 'Set-Cookie': cookie('bs_team_flow', '', 0, 'Lax') });
    const state = url.searchParams.get('state') || '';
    const flow = flows.get(state);
    flows.delete(state);
    // The cookie ties the answer to the browser that asked.
    if (!flow || flow.until <= now() || cookies(req).bs_team_flow !== state) {
      return failed('This sign-in was not started here, or it took too long. Start again from the Team page.');
    }
    const code = url.searchParams.get('code');
    if (!code) return failed('Your identity provider did not complete the sign-in.');

    let claims;
    try {
      const doc = await verifier.discovery();
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: publicUrl + '/team/callback',
        client_id: oidc.audience,
        code_verifier: flow.verifier,
        ...(oidc.clientSecret ? { client_secret: oidc.clientSecret } : {}),
      });
      const answer = await doFetch(doc.token_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: form.toString(),
      });
      if (!answer.ok) return failed('Your identity provider refused the sign-in.');
      const tokens = await answer.json();
      claims = await verifier.verify(tokens.id_token, { nonce: flow.nonce });
    } catch {
      return failed('The sign-in could not be checked with your identity provider.');
    }

    // Fail closed: without a time the store can trust, there is no session.
    const at = Math.floor(now() / 1000);
    if (typeof claims.auth_time !== 'number' || !Number.isFinite(claims.auth_time)) {
      return failed('Your identity provider did not say when you signed in, so this store cannot let you share. ' +
        'Its administrator needs to have the provider send the auth_time claim.');
    }
    if (claims.auth_time > at + CLOCK_TOLERANCE_S || claims.auth_time < at - SIGN_IN_MAX_AGE_S) {
      return failed('Your last sign-in with your identity provider is too long ago. Sign out there, then sign in again.');
    }
    const user = ctx.provision(claims);
    if (!user) return failed('This account may not use this store.');

    prune(handoffs);
    const handoff = random();
    handoffs.set(handoff, { token: sessions.create(user.id, claims.auth_time), until: now() + HANDOFF_TTL_MS });
    res.writeHead(302, {
      ...PAGE_HEADERS,
      Location: '/team',
      'Set-Cookie': [
        cookie('bs_team_flow', '', 0, 'Lax'),
        cookie('bs_team_handoff', handoff, HANDOFF_TTL_MS / 1000, 'Strict'),
      ],
    });
    res.end();
  }

  /** The page collects its session once, from its own origin. The token is never in a URL. */
  function collectSession(req, res) {
    const site = req.headers['sec-fetch-site'];
    if (req.headers['x-brain-team'] !== '1' || (site && site !== 'same-origin')) {
      throw refuse(403, 'invalid_request', 'this request must come from the Team page');
    }
    const value = cookies(req).bs_team_handoff || '';
    const handoff = handoffs.get(value);
    handoffs.delete(value);
    const clear = { 'Set-Cookie': cookie('bs_team_handoff', '', 0, 'Strict') };
    if (!handoff || handoff.until <= now()) return send(res, 401, { error: 'no sign-in is waiting', code: 'sign_in_again' }, clear);
    const session = sessions.find(handoff.token);
    const person = users.profile(session.user_id);
    return send(res, 200, {
      token: handoff.token,
      // For the page to say who is signed in. The API decides by the token alone.
      user: { id: session.user_id, name: person ? person.name : '', email: person ? person.email : '' },
      expires_at: new Date((session.auth_time + SIGN_IN_MAX_AGE_S) * 1000).toISOString(),
    }, clear);
  }

  // -- who is calling ------------------------------------------------------------

  async function caller(req) {
    const token = ctx.bearer(req);
    if (token && token.startsWith(SESSION_PREFIX)) {
      const session = sessions.find(token);
      if (!session || !users.profile(session.user_id)) return ctx.unauthorized(req);
      req.storeUserId = session.user_id;
      ctx.countRequest(session.user_id);
      return { userId: session.user_id, kind: 'person', authTime: session.auth_time };
    }
    const { user, kind } = await ctx.identify(req);
    // A static token lies in a file where a program can read it. It belongs to
    // the command line, which has no part in shared brains.
    if (kind !== 'oidc') throw refuse(403, 'person_only', 'shared brains need a sign-in through your identity provider');
    return { userId: user.id, kind: 'agent' };
  }

  function requirePerson(who, { recent }) {
    if (who.kind !== 'person') throw refuse(403, 'person_only', 'this needs a sign-in on the Team page');
    if (!recent) return;
    const age = Math.floor(now() / 1000) - who.authTime;
    if (age > SIGN_IN_MAX_AGE_S || age < -CLOCK_TOLERANCE_S) {
      throw refuse(401, 'sign_in_again', 'please sign in again to continue');
    }
  }

  // -- /api/team -----------------------------------------------------------------

  async function body(req) {
    let parsed;
    try {
      const raw = await ctx.readBody(req, BODY_LIMIT);
      if (!raw.length) return {};
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch (err) {
      if (err && err.status === 413) throw err;
      throw refuse(400, 'invalid_request', 'invalid request');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw refuse(400, 'invalid_request', 'invalid request');
    return parsed;
  }

  const text = (value) => {
    if (value != null && typeof value !== 'string') throw refuse(400, 'invalid_request', 'invalid request');
    return value == null ? '' : value;
  };
  const uuid = (value) => {
    if (typeof value !== 'string' || !UUID_RE.test(value)) throw refuse(400, 'invalid_request', 'invalid id');
    return value.toLowerCase();
  };
  const ok = { ok: true };

  // [method, path, who, handler]. `who`: agent = any accepted token; person = a
  // page session with a recent sign-in; page = a page session of any age.
  const U = '([0-9a-fA-F-]{36})';
  const M = '([A-Za-z0-9_-]{1,64})';
  const routes = [
    ['GET', '', 'page', (c) => team.overview(c.userId)],
    ['GET', '/agent/status', 'agent', (c) => team.overview(c.userId, { agent: true })],
    ['GET', `/agent/brains/${U}/entries`, 'agent', (c, [id], b, url) =>
      team.entries(c.userId, id, { agent: true, have: url.searchParams.get('have') || '' })],
    ['POST', '/agent/suggestions', 'agent', (c, p, b) => {
      const similar = b.similar_to == null ? [] : b.similar_to;
      if (!Array.isArray(similar)) throw refuse(400, 'invalid_request', 'invalid request');
      const result = team.suggest(c.userId, {
        brain_id: uuid(b.brain_id), title: text(b.title), text: text(b.text),
        warnings: b.warnings, similar_to: b.similar_to == null ? null : similar.map(uuid), auto_share: b.auto_share,
        advice: b.advice, advice_reason: b.advice_reason,
      });
      return { status: ['pending', 'shared'].includes(result.status) ? 201 : 200, data: result };
    }],

    ['PUT', '/settings', 'person', (c, p, b) => (team.setSettings(c.userId, { enabled: b.enabled, suggest_mode: text(b.suggest_mode) }), ok)],
    ['GET', '/inbox', 'person', (c) => ({ suggestions: team.inbox(c.userId) })],
    ['PUT', `/suggestions/${U}`, 'person', (c, [id], b) => (team.editSuggestion(c.userId, id, { title: text(b.title), text: text(b.text) }), ok)],
    ['DELETE', `/suggestions/${U}`, 'person', (c, [id]) => (team.dismiss(c.userId, id), ok)],
    ['POST', `/suggestions/${U}/share`, 'person', (c, [id], b) => ({
      entry_id: team.share(c.userId, id, {
        review: text(b.review), kind: text(b.kind), entry_id: b.entry_id ? uuid(b.entry_id) : '',
      }),
    })],

    ['POST', '/invites/preview', 'person', (c, p, b) => team.previewInvite(c.userId, text(b.token))],
    ['POST', '/invites/accept', 'person', (c, p, b) => ({ brain_id: team.acceptInvite(c.userId, text(b.token)) })],

    ['POST', '/brains', 'person', (c, p, b) => ({ status: 201, data: { id: team.createBrain(c.userId, text(b.name)) } })],
    ['GET', `/brains/${U}`, 'person', (c, [id]) => team.brain(c.userId, id)],
    ['DELETE', `/brains/${U}`, 'person', (c, [id]) => (team.closeBrain(c.userId, id), ok)],
    ['GET', `/brains/${U}/entries`, 'person', (c, [id]) => team.entries(c.userId, id)],
    ['POST', `/brains/${U}/entries/${U}/retire`, 'person', (c, [id, entry]) => (team.retire(c.userId, id, entry.toLowerCase()), ok)],
    ['DELETE', `/brains/${U}/entries/${U}`, 'person', (c, [id, entry]) => (team.erase(c.userId, id, entry.toLowerCase()), ok)],
    ['DELETE', `/brains/${U}/entries/${U}/conflicts/${U}`, 'person', (c, [id, entry, other]) => (team.clearMark(c.userId, id, entry.toLowerCase(), other.toLowerCase()), ok)],
    ['PUT', `/brains/${U}/auto-share`, 'person', (c, [id], b) => (team.allowAutoShare(c.userId, id, b.allowed), ok)],
    ['PUT', `/brains/${U}/auto-share/mine`, 'person', (c, [id], b) => (team.setAutoShare(c.userId, id, b.on), ok)],
    ['PUT', `/brains/${U}/customer-details`, 'person', (c, [id], b) => (team.allowCustomerDetails(c.userId, id, b.allowed), ok)],
    ['POST', `/brains/${U}/auto-shared/erase`, 'person', (c, [id], b) => ({ erased: team.eraseAutoShared(c.userId, id, b.since) })],
    ['GET', `/brains/${U}/sources`, 'person', (c, [id]) => team.sources.list(c.userId, id)],
    ['POST', `/brains/${U}/sources`, 'person', (c, [id], b) => ({ status: 201, data: team.sources.create(c.userId, id, text(b.name)) })],
    ['DELETE', `/brains/${U}/sources/${U}`, 'person', (c, [id, src]) => ({ erased: team.sources.remove(c.userId, id, src.toLowerCase()) })],
    ['POST', `/brains/${U}/sources/${U}/key`, 'person', (c, [id, src]) => ({ key: team.sources.newKey(c.userId, id, src.toLowerCase()) })],
    ['DELETE', `/brains/${U}/sources/${U}/key`, 'person', (c, [id, src]) => (team.sources.stop(c.userId, id, src.toLowerCase()), ok)],
    ['POST', `/brains/${U}/sources/waiting/${U}/share`, 'person', (c, [id, item]) => ({ entry_id: team.sources.approve(c.userId, id, item.toLowerCase()) })],
    ['DELETE', `/brains/${U}/sources/waiting/${U}`, 'person', (c, [id, item]) => (team.sources.discard(c.userId, id, item.toLowerCase()), ok)],
    ['POST', `/brains/${U}/invites`, 'person', (c, [id], b) => ({
      status: 201, data: { token: team.invite(c.userId, id, { email: text(b.email), role: text(b.role) }) },
    })],
    ['DELETE', `/brains/${U}/invites/${U}`, 'person', (c, [id, invite]) => (team.revokeInvite(c.userId, id, invite.toLowerCase()), ok)],
    ['POST', `/brains/${U}/leave`, 'person', (c, [id]) => (team.leave(c.userId, id), ok)],
    ['PUT', `/brains/${U}/members/${M}`, 'person', (c, [id, member], b) => (team.setRole(c.userId, id, member, text(b.role)), ok)],
    ['DELETE', `/brains/${U}/members/${M}`, 'person', (c, [id, member]) => (team.removeMember(c.userId, id, member), ok)],
    ['PUT', `/brains/${U}/transfer`, 'person', (c, [id], b) => {
      const to = text(b.user_id);
      if (to && !USER_ID_RE.test(to)) throw refuse(400, 'invalid_request', 'invalid id');
      team.offerOwnership(c.userId, id, to);
      return ok;
    }],
    ['POST', `/brains/${U}/transfer/accept`, 'person', (c, [id]) => (team.takeOwnership(c.userId, id), ok)],
  ].map(([method, pattern, who, run]) => ({ method, re: new RegExp(`^${pattern}$`), who, run }));

  // §5.6: what a trusted source may do. Only its key opens these, and they are the
  // only ones it opens: elsewhere it is a token this store never issued.
  const ADDED = { added: 201, waiting: 202 };
  const sourceRoutes = {
    '/source': ['GET', (from) => team.sources.status(from)],
    '/source/entries': ['POST', (from, b) => {
      const data = team.sources.put(from, { ref: b.ref, title: text(b.title), text: text(b.text) });
      return { status: ADDED[data.status] || 200, data };
    }],
    '/source/entries/remove': ['POST', (from, b) => ({ removed: team.sources.take(from, { ref: b.ref }) })],
  };

  async function sourceApi(req, res, [method, run]) {
    const key = ctx.bearer(req);
    if (!team.sources.find(key)) {
      try {
        ctx.unauthorized(req); // counts the attempt
      } catch (err) {
        if (err.status !== 401) throw err;
        throw refuse(401, 'source_key', 'this needs the key of a source that is running');
      }
    }
    if (req.method !== method) throw refuse(405, 'invalid_request', 'method not allowed');
    const input = method === 'POST' ? await body(req) : {};
    team.sweep();
    // Looked up again: the owner may have stopped it while the body arrived.
    const from = team.sources.find(key);
    if (!from) throw refuse(401, 'source_key', 'this needs the key of a source that is running');
    req.storeUserId = 'source:' + from.source.id; // for the request log only
    ctx.countRequest(req.storeUserId);
    const result = run(from, input);
    return result.data ? send(res, result.status, result.data) : send(res, 200, result);
  }

  async function api(req, res, url) {
    const rest = url.pathname.slice('/api/team'.length).replace(/\/$/, '');
    if (Object.prototype.hasOwnProperty.call(sourceRoutes, rest)) return sourceApi(req, res, sourceRoutes[rest]);
    const who = await caller(req);
    const matching = routes.filter((r) => r.re.test(rest));
    const route = matching.find((r) => r.method === req.method);
    // A malformed identifier cannot exist, so it is simply not found.
    if (!route) throw matching.length ? refuse(405, 'invalid_request', 'method not allowed') : refuse(404, 'not_found', 'not found');
    // A page session is held to its 12 hours on the agent routes too: it lies in a
    // browser, and after that it may read the overview and nothing else.
    if (route.who !== 'agent' || who.kind === 'person') requirePerson(who, { recent: route.who !== 'page' });
    const input = ['POST', 'PUT'].includes(req.method) ? await body(req) : {};
    team.sweep();
    const result = route.run(who, route.re.exec(rest).slice(1), input, url);
    if (result && result.status && result.data) return send(res, result.status, result.data);
    return send(res, 200, result);
  }

  /** @returns {Promise<boolean>} false when the path is not one of ours */
  async function handle(req, res, url) {
    const { pathname } = url;
    const isApi = pathname === '/api/team' || pathname.startsWith('/api/team/');
    if (!isApi && pathname !== '/team' && !pathname.startsWith('/team/')) return false;
    try {
      if (isApi) {
        await api(req, res, url);
      } else if (pathname === '/team/sign-in' && req.method === 'GET') {
        await startSignIn(res);
      } else if (pathname === '/team/callback' && req.method === 'GET') {
        await finishSignIn(req, res, url);
      } else if (pathname === '/team/session' && req.method === 'POST') {
        collectSession(req, res);
      } else if (pathname === '/team/session' && req.method === 'DELETE') {
        const token = ctx.bearer(req);
        if (!token || !sessions.find(token)) return ctx.unauthorized(req);
        sessions.remove(token);
        send(res, 200, { ok: true });
      } else if (page[pathname] && req.method === 'GET') {
        const file = page[pathname];
        res.writeHead(200, { ...PAGE_HEADERS, 'Content-Type': file.type, 'Content-Length': file.body.length });
        res.end(file.body);
      } else {
        throw refuse(404, 'not_found', 'not found');
      }
    } catch (err) {
      if (!(err instanceof TeamError) || res.headersSent) throw err;
      send(res, err.status, { error: err.message, code: err.code }, err.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {});
    }
    return true;
  }

  return { handle, sessions };
}

module.exports = { createTeamHttp, SESSION_PREFIX };
