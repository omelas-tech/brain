/**
 * Brain Memory — Cloud Sync Engine
 *
 * Push/pull ~/.brain/ memories to a store that implements the Brain store
 * contract (store/CONTRACT.md): Brain Cloud at api.brainmemory.ai by default, or
 * a self-hosted brain-store.
 *
 * Two ways to authenticate: the device-code flow (Brain Cloud), or a static
 * bearer token issued by the store's operator (brain-store).
 *
 * Zero external dependencies — uses Node.js built-in https, fs, child_process.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const http = require('http');
const merge = require('./cloud-merge');
const { waitLock } = require('./process-lock');
const { retryBusy, readReplaced } = require('./fs-retry');
const { planRetention } = require('../store/lib/retention');
const { lockBrain, withBrainLock } = require('./brain-lock');
const { holdReminders, keepReminders } = require('./reminders');
const { validateBrainPath } = require('./index-manager');

const CLOUD_DIR = '.cloud';
const CONFIG_FILE = 'config.json';
const DEFAULT_API_URL = 'https://api.brainmemory.ai';

// Files/dirs inside ~/.brain/ that should NOT be synced
const TAR_EXCLUDES = ['.sync', '.cloud', '.local', '.DS_Store'];

// ---------------------------------------------------------------------------
// HTTP helpers (zero-dependency, works on Node >= 18)
// ---------------------------------------------------------------------------

// A store redirect inherits authentication and can also inherit an upload body.
function storeRedirect(from, location) {
  const target = new URL(location, from);
  if (target.origin !== new URL(from).origin || target.username || target.password) {
    throw new Error('Store redirect changes the authorized origin');
  }
  return target.href;
}

/** An error that says which HTTP status caused it, so a caller can tell "try later" from "needs you". */
function httpError(message, status, headers) {
  const err = new Error(message);
  err.status = status;
  const wait = headers && parseInt(headers['retry-after'], 10);
  if (wait > 0) err.retry_after = wait;
  return err;
}

/** The store's own words for a refusal: the `error` of a JSON body, or the body. */
function storeText(body) {
  const text = String(body || '').trim();
  try {
    const { error } = JSON.parse(text);
    if (typeof error === 'string' && error) return error;
  } catch { /* not JSON */ }
  return text;
}

/**
 * What the user can do about a refusal from the store, to follow its message.
 * Empty when there is nothing better to say than the store said.
 *
 * @param {number} status
 * @param {string} text the store's words
 * @param {number} [uploadBytes] size of the upload that was refused
 */
function nextStep(status, text, uploadBytes) {
  if (status === 404 && /version not found/i.test(text)) return ' Run `brain restore --list --from cloud` to see the versions there are.';
  if (status === 404 && /archive not found/i.test(text)) return ' Nothing has been uploaded to this brain yet, so there is nothing to download. `brain cloud push` uploads the memories of this device.';
  if (status === 404 && /brain not found/i.test(text)) return ' This brain no longer exists in the cloud. Run `brain cloud brains` to choose one.';
  if (status === 413 && uploadBytes > 0) return ` The upload is ${sizeText(uploadBytes)}, more than the store accepts. Free up space there or raise its limit, then sync again.`;
  return '';
}

function sizeText(bytes) {
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** `Push failed (413): too big` and, where there is one, the next step. */
function refusal(what, status, body, uploadBytes) {
  const text = storeText(body);
  const step = nextStep(status, text, uploadBytes);
  return `${what} (${status}): ${text}${step && !/[.!?]$/.test(text) ? '.' : ''}${step}`;
}

/**
 * Make an HTTP(S) request. Returns { status, headers, body }.
 *
 * @param {string} url
 * @param {Object} [opts]
 * @param {string} [opts.method='GET']
 * @param {Object} [opts.headers]
 * @param {Buffer|string} [opts.body]
 * @returns {Promise<{status: number, headers: Object, body: string}>}
 */
function request(url, opts = {}, _redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (_redirectCount > 5) return reject(new Error('Too many redirects'));

    const parsed = new URL(url);
    const mod = parsed.protocol === 'https:' ? https : http;
    const reqOpts = {
      method: opts.method || 'GET',
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      headers: opts.headers || {},
    };
    // A connection of its own, not one kept open from an earlier request.
    if (opts.fresh) reqOpts.agent = false;

    const req = mod.request(reqOpts, (res) => {
      // Follow redirects
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        let redirectUrl;
        try {
          redirectUrl = storeRedirect(url, res.headers.location);
        } catch (error) {
          return reject(error);
        }
        // For 307/308, preserve method and body; for 301/302, switch to GET.
        // When dropping the body we must also drop the body-describing headers,
        // or the redirected GET advertises a Content-Length it never sends and
        // the socket hangs waiting to flush a body that isn't coming.
        let newOpts;
        if ([307, 308].includes(res.statusCode)) {
          newOpts = opts;
        } else {
          const headers = { ...(opts.headers || {}) };
          for (const h of Object.keys(headers)) {
            if (/^content-(length|type)$/i.test(h)) delete headers[h];
          }
          newOpts = { ...opts, method: 'GET', body: undefined, headers };
        }
        return resolve(request(redirectUrl, newOpts, _redirectCount + 1));
      }

      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });

    req.on('error', reject);
    req.setTimeout(opts.timeoutMs || 60000, () => { req.destroy(new Error('Request timed out')); });

    if (opts.body) req.write(opts.body);
    req.end();
  });
}

/**
 * JSON POST/PUT helper.
 */
async function jsonRequest(url, method, data, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const body = data != null ? JSON.stringify(data) : undefined;
  if (body) headers['Content-Length'] = Buffer.byteLength(body).toString();
  const res = await request(url, { method, headers, body });
  try {
    return { status: res.status, data: JSON.parse(res.body) };
  } catch {
    throw new Error(`Non-JSON response (${res.status}) from ${method} ${url}: ${res.body.slice(0, 200)}`);
  }
}

/**
 * Upload a file as multipart/form-data.
 */
async function uploadFile(url, filePath, token, extraHeaders) {
  const boundary = '----BrainCloudUpload' + Date.now();
  const fileContent = fs.readFileSync(filePath);
  const header = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="brain"; filename="brain.tar.gz"\r\n` +
    `Content-Type: application/gzip\r\n\r\n`
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([header, fileContent, footer]);

  // An upload follows a merge that can take longer than the server keeps an
  // idle connection open, and a request written to a connection the server has
  // already closed fails with ECONNRESET or EPIPE.
  return request(url, {
    method: 'PUT',
    fresh: true,
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': body.length.toString(),
      'Authorization': `Bearer ${token}`,
      ...(extraHeaders || {}),
    },
    body,
  });
}

/**
 * Download a file from URL, save to disk.
 */
function downloadFile(url, destPath, token, _redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (_redirectCount > 5) return reject(new Error('Too many redirects'));

    const parsed = new URL(url);
    const mod = parsed.protocol === 'https:' ? https : http;
    const reqOpts = {
      method: 'GET',
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      headers: { 'Authorization': `Bearer ${token}` },
    };

    const req = mod.request(reqOpts, (res) => {
      // Follow redirects
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        let redirectUrl;
        try {
          redirectUrl = storeRedirect(url, res.headers.location);
        } catch (error) {
          return reject(error);
        }
        return resolve(downloadFile(redirectUrl, destPath, token, _redirectCount + 1));
      }

      if (res.statusCode !== 200) {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          reject(httpError(refusal('Download failed', res.statusCode, Buffer.concat(chunks).toString()), res.statusCode, res.headers));
        });
        return;
      }

      const ws = fs.createWriteStream(destPath);
      // A connection that breaks in the middle of the body ends the response
      // without 'end'. Nothing else would settle this promise, and the command
      // would stop with no message and exit code 0.
      const cut = (error) => {
        ws.destroy();
        reject(error || new Error('Download failed: the connection was closed before the whole file arrived. Nothing was changed; try again.'));
      };
      res.on('error', cut);
      res.on('aborted', () => cut());
      res.on('close', () => { if (!res.complete) cut(); });
      res.pipe(ws);
      ws.on('finish', () => {
        ws.close();
        if (!res.complete) return cut();
        resolve({ checksum: res.headers['x-checksum'] || null });
      });
      ws.on('error', reject);
    });

    req.on('error', reject);
    req.setTimeout(300000, () => { req.destroy(new Error('Download timed out')); });
    req.end();
  });
}

// ---------------------------------------------------------------------------
// Config management — stored at ~/.brain/.cloud/config.json
// ---------------------------------------------------------------------------

function resolvePaths(brainDir) {
  const cloudDir = path.join(brainDir, CLOUD_DIR);
  const configPath = path.join(cloudDir, CONFIG_FILE);
  return { cloudDir, configPath };
}

function readConfig(brainDir) {
  const { configPath } = resolvePaths(brainDir);
  try {
    return JSON.parse(readReplaced(configPath));
  } catch {
    return null;
  }
}

function writeConfig(brainDir, config) {
  const { cloudDir, configPath } = resolvePaths(brainDir);
  fs.mkdirSync(cloudDir, { recursive: true, mode: 0o700 });
  // The file holds the session tokens: readable by the owner only. `mode` on a
  // write applies to a new file, so one written by an earlier version is
  // tightened here too. Windows has no such mode and ignores both.
  // Written beside it and moved into place: another process reading at the same
  // moment must never see half a file and take it for a logout.
  const tmp = `${configPath}.tmp.${require('crypto').randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
    retryBusy(() => fs.renameSync(tmp, configPath));
  } finally { fs.rmSync(tmp, { force: true }); }
  try { fs.chmodSync(configPath, 0o600); fs.chmodSync(cloudDir, 0o700); } catch (_) { /* not supported here */ }
}

// ---------------------------------------------------------------------------
// Token management
// ---------------------------------------------------------------------------

/**
 * Change the saved config, starting from what is on disk NOW. A command reads
 * the config, then asks for a token; if that refreshed the session, the copy the
 * command still holds carries the old, already-used refresh token. Writing that
 * copy back would throw the new one away, and the next refresh would be refused
 * as a reuse (which also ends the whole session).
 */
function patchConfig(brainDir, change) {
  const fresh = readConfig(brainDir) || {};
  change(fresh);
  writeConfig(brainDir, fresh);
  return fresh;
}

/**
 * Save the outcome of a sync. The login can be gone or changed by the time a
 * background sync finishes (a logout, `brain cloud use`, another account). Then
 * nothing may be written: it would put deleted credentials back, or record one
 * brain's state as another's.
 */
function saveLinked(brainDir, linked, change) {
  const fresh = readConfig(brainDir);
  if (!fresh || fresh.brain_id !== linked.brain_id || fresh.api_url !== linked.api_url) {
    const err = new Error('The Brain Cloud login changed while syncing, so the result was not recorded. Run `brain cloud sync` again.');
    err.code = 'LINK_CHANGED';
    throw err;
  }
  change(fresh);
  writeConfig(brainDir, fresh);
  return fresh;
}

const SYNC_LOCK = 'sync.lock';
const TOKEN_LOCK = 'token.lock';

/** Run one sync at a time per brain, whichever process asks for it. */
async function withSyncLock(brainDir, opts, fn) {
  if (!readConfig(brainDir)) return fn(); // not logged in: fn says so
  const lock = await waitLock(path.join(resolvePaths(brainDir).cloudDir, SYNC_LOCK), {
    waitMs: opts.lockWaitMs == null ? 120000 : opts.lockWaitMs,
  });
  if (!lock) {
    const err = new Error('Another sync of this brain is still running. Try again in a moment.');
    err.code = 'SYNC_BUSY';
    throw err;
  }
  try {
    if (opts.before) opts.before();
    return await fn();
  } finally {
    lock.release();
  }
}

/**
 * Get a valid access token, refreshing if needed.
 *
 * A refresh token works once, and using it twice ends the whole session. So
 * only one process refreshes at a time, and the others use what it got.
 *
 * @param {string} brainDir
 * @returns {Promise<string>} access token
 */
async function getValidToken(brainDir) {
  const current = usableToken(readConfig(brainDir));
  if (current) return current;
  const lock = await waitLock(path.join(resolvePaths(brainDir).cloudDir, TOKEN_LOCK), { waitMs: 90000, staleMs: 5 * 60 * 1000 });
  if (!lock) {
    const err = new Error('Another process is renewing the session. Try again in a moment.');
    err.code = 'SYNC_BUSY';
    throw err;
  }
  try {
    return usableToken(readConfig(brainDir)) || await refreshToken(brainDir);
  } finally {
    lock.release();
  }
}

/** The stored access token while it is good, null when it needs a refresh. Throws when nothing can help. */
function usableToken(config) {
  if (!config) throw needsLogin('Not logged in. Run cloud login first.');

  // A static token never expires and has nothing to refresh; the store's
  // operator revokes it by rotating it.
  if (config.token_type === 'static') return config.access_token;

  const now = Math.floor(Date.now() / 1000);

  // Token still valid (with 30s buffer)
  if (config.expires_at && now < config.expires_at - 30) {
    return config.access_token;
  }

  // Try refresh
  if (!config.refresh_token) {
    throw needsLogin('Session expired and no refresh token. Run cloud login again.');
  }
  return null;
}

function needsLogin(message) {
  const err = new Error(message);
  err.code = 'NEEDS_LOGIN';
  return err;
}

async function refreshToken(brainDir) {
  const config = readConfig(brainDir);
  const res = await jsonRequest(
    `${config.api_url}/auth/refresh`,
    'POST',
    { refresh_token: config.refresh_token }
  );

  if (res.status === 429 || res.status >= 500) {
    // The server is having trouble. The session may be perfectly good.
    throw httpError(`Could not renew the session (${res.status}). Try again in a moment.`, res.status);
  }
  if (res.status !== 200) {
    throw needsLogin('Token refresh failed. Run cloud login again.');
  }

  const fresh = readConfig(brainDir);
  if (!fresh) throw needsLogin('Not logged in. Run cloud login first.'); // logged out meanwhile
  if (fresh.refresh_token !== config.refresh_token) return fresh.access_token; // logged in again meanwhile
  fresh.access_token = res.data.access_token;
  fresh.refresh_token = res.data.refresh_token;
  fresh.expires_at = res.data.expires_at;
  writeConfig(brainDir, fresh);

  return fresh.access_token;
}

// ---------------------------------------------------------------------------
// Device code auth flow
// ---------------------------------------------------------------------------

/**
 * Start the device code login flow.
 * Returns the device code info so the caller can display it to the user.
 *
 * @param {string} apiUrl
 * @returns {Promise<{device_code: string, user_code: string, verify_url: string, expires_in: number}>}
 */
async function requestDeviceCode(apiUrl) {
  const res = await jsonRequest(`${apiUrl}/auth/device/request`, 'POST', {});
  if (res.status !== 200) {
    throw new Error(`Failed to request device code: ${JSON.stringify(res.data)}`);
  }
  return res.data;
}

/**
 * Poll for device code approval.
 *
 * @param {string} apiUrl
 * @param {string} deviceCode
 * The server allows 10 auth requests per minute per IP address, and the page
 * where the user approves the code counts against the same allowance when it
 * is opened on the same machine. Polling every 5 seconds used all of it and
 * the approval itself was refused with "too many requests". Poll every 15
 * seconds, and wait a full minute after a 429.
 *
 * @param {number} interval - Poll interval in ms (default 15000)
 * @param {number} timeout - Max wait in ms (default 600000 = 10 min)
 * @returns {Promise<{access_token: string, refresh_token: string, expires_at: number}>}
 */
async function pollDeviceCode(apiUrl, deviceCode, interval = 15000, timeout = 600000) {
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    const res = await jsonRequest(`${apiUrl}/auth/device/poll`, 'POST', { device_code: deviceCode });

    if (res.status === 200 && res.data.status === 'approved' && res.data.tokens) {
      return res.data.tokens;
    }

    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, Math.max(interval, 60000)));
      continue;
    }

    if (res.status === 404 || (res.data && res.data.error && res.data.error.includes('expired'))) {
      throw new Error('Device code expired. Try again.');
    }

    // Still pending — wait and retry
    await new Promise((r) => setTimeout(r, interval));
  }

  throw new Error('Login timed out. Try again.');
}

/**
 * Full login flow: request code, poll, save config.
 *
 * @param {string} brainDir
 * @param {string} [apiUrl]
 * @param {Object} [opts]
 * @param {string} [opts.brain] brain ID or name to link (created when no brain has that name)
 * @param {boolean} [opts.allowHttp] permit plain HTTP to a non-local host
 * @returns {Promise<{user_code: string, verify_url: string, waitForApproval: () => Promise<{brain: Object, brains: Object[], created: boolean}>}>}
 */
async function login(brainDir, apiUrl, opts = {}) {
  const url = apiUrl || DEFAULT_API_URL;
  // The session tokens come back from this address and are sent to it from then on.
  if (!opts.allowHttp && !isSecureUrl(url)) {
    throw new Error(
      `Refusing to log in over plain HTTP to ${new URL(url).host}. ` +
      'Use an https:// address, or pass --allow-http if the network is trusted.'
    );
  }
  const codeInfo = await requestDeviceCode(url);

  return {
    user_code: codeInfo.user_code,
    verify_url: codeInfo.verify_url,
    expires_in: codeInfo.expires_in,
    waitForApproval: async () => {
      const tokens = await pollDeviceCode(url, codeInfo.device_code);

      // Fetch user info + default brain
      const meRes = await jsonRequest(`${url}/auth/me`, 'GET', null, tokens.access_token);
      let userEmail = '';
      if (meRes.status === 200 && meRes.data.user) {
        userEmail = meRes.data.user.email;
      }

      const choice = await chooseBrain(url, tokens.access_token, opts.brain);

      writeConfig(brainDir, {
        api_url: url,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: tokens.expires_at,
        brain_id: choice.brain.id,
        brain_name: choice.brain.name || null,
        user_email: userEmail,
        connected_at: new Date().toISOString(),
      });
      return choice;
    },
  };
}

/**
 * True when `url` is safe to send a bearer token to: HTTPS, or plain HTTP to
 * this machine only.
 */
function isSecureUrl(url) {
  const parsed = new URL(url);
  if (parsed.protocol === 'https:') return true;
  return ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
}

/**
 * Log in to a store with a static bearer token (self-hosted brain-store).
 *
 * Verifies the token, links a brain (`opts.brain`, else the account's first,
 * creating one when the account has none), and saves the config. There is no
 * refresh token.
 *
 * @param {string} brainDir
 * @param {string} apiUrl
 * @param {string} token
 * @param {Object} [opts]
 * @param {boolean} [opts.allowHttp] permit plain HTTP to a non-local host
 * @param {string} [opts.brain] brain ID or name to link (created when no brain has that name)
 * @returns {Promise<{user_email: string, brain_id: string, brain_name: string|null, api_url: string, brains: Object[], created: boolean}>}
 */
async function loginWithToken(brainDir, apiUrl, token, opts = {}) {
  if (!apiUrl) throw new Error('A token login needs the store address: --api-url URL');
  if (!token) throw new Error('No token given.');
  const url = apiUrl.replace(/\/+$/, '');
  if (!opts.allowHttp && !isSecureUrl(url)) {
    throw new Error(
      `Refusing to send a token over plain HTTP to ${new URL(url).host}. ` +
      'Use an https:// address, or pass --allow-http if the network is trusted.'
    );
  }

  const meRes = await jsonRequest(`${url}/auth/me`, 'GET', null, token);
  if (meRes.status === 401) throw new Error('The store rejected this token.');
  if (meRes.status !== 200) throw new Error(`Login failed (${meRes.status}): ${meRes.data.error || ''}`);
  const user = meRes.data.user || {};

  const choice = await chooseBrain(url, token, opts.brain);

  const config = {
    api_url: url,
    token_type: 'static',
    access_token: token,
    brain_id: choice.brain.id,
    brain_name: choice.brain.name || null,
    user_email: user.email || user.name || '',
    connected_at: new Date().toISOString(),
  };
  writeConfig(brainDir, config);
  return {
    user_email: config.user_email,
    brain_id: choice.brain.id,
    brain_name: config.brain_name,
    api_url: url,
    brains: choice.brains,
    created: choice.created,
  };
}

/**
 * Logout — clear stored tokens.
 *
 * @param {string} brainDir
 */
// ---------------------------------------------------------------------------
// Choosing a brain
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Find a brain by its ID, or by name ignoring case. Returns null when nothing
 * matches, and throws when a name matches more than one brain.
 *
 * @param {Array<{id: string, name?: string}>} brains
 * @param {string} selector
 */
function matchBrain(brains, selector) {
  const sel = String(selector || '').trim();
  if (!sel) return null;
  const byId = brains.find((b) => b.id === sel);
  if (byId) return byId;
  const key = sel.toLocaleLowerCase();
  const named = brains.filter((b) => String(b.name || '').trim().toLocaleLowerCase() === key);
  if (named.length > 1) {
    throw new Error(`${named.length} brains are named "${sel}". Choose one by ID: ${named.map((b) => b.id).join(', ')}`);
  }
  return named[0] || null;
}

/** The account's first brain, the one every client links when told nothing else. */
function oldestBrain(brains) {
  return [...brains].sort((a, b) =>
    String(a.created_at || '').localeCompare(String(b.created_at || '')) || a.id.localeCompare(b.id))[0] || null;
}

async function fetchBrains(url, token) {
  const res = await jsonRequest(`${url}/api/brains`, 'GET', null, token);
  if (res.status !== 200) throw new Error(`Could not list brains (${res.status}).`);
  return Array.isArray(res.data) ? res.data : [];
}

async function createBrain(url, token, name) {
  const res = await jsonRequest(`${url}/api/brains`, 'POST', { name }, token);
  if (res.status !== 201) throw new Error(`Could not create a brain (${res.status}): ${(res.data && res.data.error) || ''}`);
  return res.data;
}

/**
 * The brain a login links. With a selector: the brain it names, or a new brain
 * of that name when none exists (an unknown ID is an error, never a new brain).
 * Without one: the oldest brain, or a new "default" brain for an empty account.
 *
 * @returns {Promise<{brain: Object, brains: Object[], created: boolean}>}
 */
async function chooseBrain(url, token, selector) {
  const brains = await fetchBrains(url, token);
  if (selector) {
    const found = matchBrain(brains, selector);
    if (found) return { brain: found, brains, created: false };
    const name = String(selector).trim();
    if (UUID_RE.test(name)) throw new Error(`No brain with ID ${name} in this account.`);
    const brain = await createBrain(url, token, name);
    return { brain, brains: [...brains, brain], created: true };
  }
  if (brains.length > 0) return { brain: oldestBrain(brains), brains, created: false };
  const brain = await createBrain(url, token, 'default');
  return { brain, brains: [brain], created: true };
}

/**
 * The account's brains, each marked `linked` when it is the one this device
 * syncs with.
 *
 * @param {string} brainDir
 * @returns {Promise<Object[]>}
 */
async function listBrains(brainDir) {
  const config = readConfig(brainDir);
  if (!config) throw new Error('Not logged in. Run cloud login first.');
  const token = await getValidToken(brainDir);
  const brains = await fetchBrains(config.api_url, token);
  return brains.map((b) => ({ ...b, linked: b.id === config.brain_id }));
}

/**
 * Link this device to another of the account's brains.
 *
 * Only the link changes; the local ~/.brain/ is left as it is. The sync base is
 * cleared, so the next push succeeds only into a brain that has no archive yet:
 * pushing one brain's memories over another's needs a pull first, or --force.
 *
 * @param {string} brainDir
 * @param {string} selector brain ID or name
 * @param {Object} [opts]
 * @param {boolean} [opts.create] create the brain when no brain has that name
 * @returns {Promise<{brain: Object, previous: string|null, changed: boolean, created: boolean}>}
 */
async function useBrain(brainDir, selector, opts = {}) {
  const config = readConfig(brainDir);
  if (!config) throw new Error('Not logged in. Run cloud login first.');
  const token = await getValidToken(brainDir);
  const brains = await fetchBrains(config.api_url, token);

  let brain = matchBrain(brains, selector);
  let created = false;
  if (!brain) {
    if (!opts.create) {
      const names = brains.map((b) => `"${b.name}"`).join(', ') || 'none';
      throw new Error(`No brain named "${selector}". This account has: ${names}. Add --create to make it.`);
    }
    brain = await createBrain(config.api_url, token, String(selector).trim());
    created = true;
  }

  const previous = config.brain_id || null;
  if (brain.id === previous) return { brain, previous, changed: false, created };

  patchConfig(brainDir, (c) => {
    c.brain_id = brain.id;
    c.brain_name = brain.name || null;
    delete c.base_checksum;
    delete c.last_push;
    delete c.last_pull;
  });
  return { brain, previous, changed: true, created };
}

/**
 * Tell the store that this device's session is over, so its refresh token
 * stops working there too. Deletes nothing on this device: `logout` does that,
 * whatever the outcome here. Never throws.
 *
 * A static store token is not a session and has nothing to end.
 *
 * @param {string} brainDir
 * @param {Object} [opts]
 * @param {number} [opts.timeoutMs=10000] how long to wait for the store
 * @returns {Promise<'ended'|'not_ended'|'none'>} 'not_ended' when the store could
 *   not be reached, refused, or has no such route; 'none' when there was no session
 */
async function endSession(brainDir, opts = {}) {
  const config = readConfig(brainDir);
  if (!config || config.token_type === 'static' || !config.refresh_token || !config.api_url) return 'none';
  try {
    const body = JSON.stringify({ refresh_token: config.refresh_token });
    const res = await request(`${config.api_url}/auth/logout`, {
      method: 'POST', body, fresh: true, timeoutMs: opts.timeoutMs || 10000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body).toString() },
    });
    JSON.parse(res.body); // a page that is not the store's answer is not a yes
    return res.status === 200 ? 'ended' : 'not_ended';
  } catch {
    return 'not_ended';
  }
}

/** What a logout leaves in .cloud/: copies of the user's own memories, which name no account. */
const keptAtLogout = (name) => name === BACKUP_DIR || name === CONFLICT_DIR || /^pre-restore-.*\.tar\.gz$/.test(name);

/** Remove a folder that holds no file, with its empty subfolders. */
function dropIfEmpty(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) if (e.isDirectory()) dropIfEmpty(path.join(dir, e.name));
  try { fs.rmdirSync(dir); } catch { /* something is in it */ }
}

/** The sync backups and set-aside versions in .cloud/ now. */
function countCopies(brainDir) {
  const { cloudDir } = resolvePaths(brainDir);
  const names = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
  const filesIn = (dir) => {
    let n = 0;
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? filesIn(path.join(dir, e.name)) : 1;
    } catch { /* none */ }
    return n;
  };
  return {
    backups: names(path.join(cloudDir, BACKUP_DIR)).length + names(cloudDir).filter((n) => n.startsWith('pre-restore-')).length,
    conflicts: filesIn(path.join(cloudDir, CONFLICT_DIR)),
  };
}

/**
 * Clear the stored credentials, and with them everything in .cloud/ that names
 * the account, the store or the brain. The sync backups and the versions set
 * aside from both-sides edits stay: they are copies of the user's own memories,
 * and nothing reads them back into a brain or uploads them. Erasing a memory
 * for good still removes them (dropKeptCopies). With none of them the folder
 * goes, as it always did.
 *
 * @returns {{backups: number, conflicts: number}} how many of each were kept
 */
function logout(brainDir) {
  const { cloudDir, configPath } = resolvePaths(brainDir);
  // The credentials first: without them a background process stops, and writes
  // nothing more here. Until it has noticed it can still add a file while the
  // folder is being emptied, so that is tried again.
  retryBusy(() => fs.rmSync(configPath, { force: true }));
  for (let attempt = 0; ; attempt++) {
    try {
      let names = [];
      try { names = fs.readdirSync(cloudDir); } catch { /* no folder */ }
      for (const name of names) {
        if (!keptAtLogout(name)) fs.rmSync(path.join(cloudDir, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
      }
      dropIfEmpty(cloudDir);
      let left = [];
      try { left = fs.readdirSync(cloudDir); } catch { /* gone */ }
      if (left.every(keptAtLogout)) break;
      if (attempt >= 20) break;
    } catch (err) {
      if (attempt >= 20 || !['ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
  return countCopies(brainDir);
}

/**
 * The Brain Cloud part of erasing memories on this computer: remove the copies
 * the syncs kept here. Every backup goes, since each holds the whole brain, and
 * the erased memories' files among the set-aside versions. Logged in or not;
 * the store's own restore points are dealt with by the next upload.
 *
 * @param {string} brainDir
 * @param {string[]} ids
 */
function dropKeptCopies(brainDir, ids) {
  const { cloudDir } = resolvePaths(brainDir);
  if (!fs.existsSync(cloudDir)) return;
  const erased = new Set(ids);
  fs.rmSync(path.join(cloudDir, BACKUP_DIR), { recursive: true, force: true });
  for (const name of fs.readdirSync(cloudDir)) if (name.startsWith('pre-restore-')) fs.rmSync(path.join(cloudDir, name), { force: true });
  const visit = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { visit(file); continue; }
      if (erased.has(merge.memoryIdOf(fs.readFileSync(file, 'utf8')))) fs.rmSync(file, { force: true });
    }
  };
  visit(path.join(cloudDir, CONFLICT_DIR));
  dropIfEmpty(path.join(cloudDir, CONFLICT_DIR));
  dropIfEmpty(cloudDir); // a folder left by a logout, now with nothing in it
}

// ---------------------------------------------------------------------------
// Tar helpers
// ---------------------------------------------------------------------------

/**
 * Fresh unpredictable temp path. A per-call mkdtemp directory (mode 0700)
 * avoids the classic predictable-/tmp-name pre-creation/symlink race that
 * `${Date.now()}` names invite. Clean up with rmTmp().
 */
function mkTmp(name) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'brain-cloud-')), name);
}

function rmTmp(file) {
  try { fs.rmSync(path.dirname(file), { recursive: true, force: true }); } catch { /* ignore */ }
}

function packBrain(brainDir) {
  const tmpFile = mkTmp('upload.tar.gz');
  const excludeArgs = TAR_EXCLUDES.flatMap((e) => ['--exclude', e]);

  execFileSync('tar', ['czf', tmpFile, ...excludeArgs, '-C', brainDir, '.'], {
    stdio: 'pipe',
    timeout: 120000,
    // macOS tar otherwise adds an AppleDouble "._name" entry beside every file
    // that has extended attributes, which bloats the archive and its file count.
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });

  return tmpFile;
}

/**
 * Extract a downloaded snapshot into ~/.brain — hardened against hostile
 * archives. The tarball is extracted into a throwaway staging directory
 * first, then only REGULAR FILES and DIRECTORIES are copied across: symlink
 * (and any other special) members are dropped, `..`-shaped names never leave
 * staging, and a pre-existing symlink at a destination is removed rather than
 * written through. A tampered server-side snapshot therefore cannot plant a
 * link that later writes land through, and cannot escape the brain dir.
 */
function unpackBrain(tarPath, brainDir, opts = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-extract-'));
  try {
    try {
      execFileSync('tar', ['xzf', tarPath, '-C', staging], {
        stdio: 'pipe',
        timeout: 120000,
      });
    } catch (err) {
      if (err.killed || err.code === 'ETIMEDOUT' || err.code === 'ENOENT') throw err; // not about the archive
      // Unpacked beside the brain first: nothing of it has reached the brain yet.
      throw new Error('The downloaded copy cannot be read as an archive: it may have arrived incomplete. Nothing of it was written to this brain; try again.');
    }
    copyExtracted(staging, brainDir, true, opts.skipTop ? new Set(opts.skipTop) : null);
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// Credentials, sync state and device-local data never come out of an archive: a
// tampered snapshot must not be able to repoint this brain at another server.
const NEVER_EXTRACTED = new Set(['.cloud', '.sync', '.local']);

function copyExtracted(srcDir, destDir, top = true, skipTop = null) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (top && NEVER_EXTRACTED.has(merge.fold(entry.name))) continue;
    if (top && skipTop && skipTop.has(merge.fold(entry.name))) continue;
    const srcPath = path.join(srcDir, entry.name);
    // tar on macOS extracts an accented name in its decomposed form ("e" plus
    // an accent), while index.json spells the path composed. Written as it
    // came out, the file and its index entry would not match, and the memory
    // would be dropped as an entry without a file.
    const destPath = path.join(destDir, entry.name.normalize('NFC'));
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      copyExtracted(srcPath, destPath, false);
    } else if (entry.isFile()) {
      try {
        if (fs.lstatSync(destPath).isSymbolicLink()) fs.rmSync(destPath, { force: true });
      } catch (_) { /* destination doesn't exist */ }
      fs.writeFileSync(destPath, fs.readFileSync(srcPath));
    }
  }
}

// ---------------------------------------------------------------------------
// Push / Pull
// ---------------------------------------------------------------------------

/**
 * Thrown when the store holds changes this brain has not pulled. Nothing was
 * uploaded.
 */
class PushConflictError extends Error {
  constructor(remoteChecksum, baseChecksum) {
    super(
      'The store has changes you have not pulled, so nothing was uploaded. ' +
      'Run `brain cloud sync` to merge both sides, or `brain cloud push --force` to overwrite the store.'
    );
    this.name = 'PushConflictError';
    this.code = 'PUSH_CONFLICT';
    this.remote_checksum = remoteChecksum || null;
    this.base_checksum = baseChecksum || null;
  }
}

/**
 * Push ~/.brain/ to the cloud.
 *
 * When this brain knows the checksum of the archive it last pulled or pushed,
 * the upload is conditional (`If-Match`): a store that has moved on answers 412
 * and nothing is overwritten. Stores that predate contract 1.1 ignore the header
 * and behave as before.
 *
 * @param {string} brainDir
 * @param {Object} [opts]
 * @param {boolean} [opts.force] upload unconditionally, replacing whatever the store holds
 * @param {boolean} [opts.confirmedDeletions] the user typed --allow-deletions for this push
 * @returns {Promise<{size_bytes: number, file_count: number, checksum: string}>}
 * @throws {PushConflictError}
 */
/**
 * `?force=true` for an upload the user said is meant to replace what the store
 * holds: `push --force`, or a push or sync they ran with `--allow-deletions`.
 * A store refuses an upload that would empty a brain without it. Nothing else
 * sends it: not an ordinary push or sync, and never automatic sync.
 */
function meant(opts) {
  return opts && (opts.force || (opts.allowDeletions && opts.confirmedDeletions)) ? '?force=true' : '';
}

async function push(brainDir, opts = {}) {
  return withSyncLock(brainDir, opts, () => pushLocked(brainDir, opts));
}

async function pushLocked(brainDir, opts) {
  const config = readConfig(brainDir);
  if (!config) throw new Error('Not logged in. Run cloud login first.');
  if (!config.brain_id) throw new Error('No brain linked. Run cloud login again.');

  const token = await getValidToken(brainDir);

  // What this upload will leave in the store, recorded so the next sync can
  // tell what changed on each side. Taken before packing: anything written in
  // between is then seen as equal on both sides, never as a deletion.
  const release = lockBrain(brainDir); // the record and the archive must describe the same brain
  let manifest;
  let tarPath;
  let unnote = null;
  try {
    noteEdits(brainDir, readBase(brainDir));
    manifest = localManifest(brainDir);
    // An ordinary push that would empty most of the store is more likely a
    // damaged local index than an intention. --force says it is intended.
    const shared = readBase(brainDir);
    if (!opts.force) merge.checkLocalRemovals(manifest, shared, opts.allowDeletions);
    unnote = planPurge(brainDir, config, manifest, shared, !opts.force && config.base_checksum ? config.base_checksum : null);

    // Pack ~/.brain/ into tar.gz
    tarPath = packBrain(brainDir);
  } finally { release(); }

  try {
    const tarSize = fs.statSync(tarPath).size;
    const url = `${config.api_url}/api/brains/${config.brain_id}/sync`;

    // A brain that has never synced with this link (a fresh login, or
    // `brain cloud use`) may only fill a store brain that is still empty. A
    // config with sync history but no checksum predates conditional sync and
    // pushes unconditionally, as it always did.
    let conditional = null;
    if (!opts.force) {
      if (config.base_checksum) conditional = { 'If-Match': `"${config.base_checksum}"` };
      else if (!config.last_push && !config.last_pull) conditional = { 'If-None-Match': '*' };
    }
    const res = await uploadFile(url + meant(opts), tarPath, token, conditional);

    if (res.status === 412) {
      let remote = null;
      try { remote = JSON.parse(res.body).current_checksum; } catch { /* body is advisory */ }
      // Nothing was uploaded, so this push took nothing out of the store. The
      // sync that follows sees what the store holds and notes what it removes.
      if (unnote) unnote();
      throw new PushConflictError(remote, config.base_checksum);
    }

    if (res.status !== 200) {
      throw httpError(refusal('Push failed', res.status, res.body, tarSize), res.status, res.headers);
    }

    const result = JSON.parse(res.body);

    // Update config with last push time, and remember what the store now holds.
    saveLinked(brainDir, config, (c) => {
      c.last_push = new Date().toISOString();
      if (result.checksum) c.base_checksum = result.checksum;
    });
    writeBase(brainDir, manifest, result.checksum, { uploaded: true });
    keepPurged(brainDir, config, result.checksum || null);

    return { ...result, local_size: tarSize, ...(await purgeRestorePoints(brainDir, config, token, result.checksum)) };
  } finally {
    // Clean up temp file
    rmTmp(tarPath);
  }
}

// ---------------------------------------------------------------------------
// Merge: the record of the last shared state, backups, and the merge itself
// ---------------------------------------------------------------------------

const BASE_FILE = 'base.json';
const TOMBS_FILE = 'removed.json';
const MAX_TOMBS = 20000;
const BACKUP_DIR = 'backups';
const CONFLICT_DIR = 'conflicts';
const MAX_BACKUPS = 5;
const BACKUP_DAYS = 7; // and the first of each of these days
const MAX_DAILY_BACKUP_BYTES = 200 * 1024 * 1024;
const PURGE_FILE = 'purge.json';
const MAX_SYNC_ATTEMPTS = 4;

function localManifest(brainDir) {
  try { return merge.manifestOf(merge.loadSide(brainDir)); } catch { return null; }
}

/**
 * The manifest of the state this brain last shared with the store, or null. It
 * is only trusted when it was recorded for the archive the config names: a base
 * that describes some other archive would turn additions into deletions.
 */
function readBase(brainDir) {
  const config = readConfig(brainDir);
  if (!config || !config.base_checksum) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(resolvePaths(brainDir).cloudDir, BASE_FILE), 'utf-8'));
    if (raw && raw.checksum === config.base_checksum && raw.brain_id === config.brain_id && merge.validBase(raw.manifest)) return raw.manifest;
  } catch { /* none recorded */ }
  return null;
}

/**
 * Ids this device removed for good: they were part of the shared state and are
 * now neither in the index nor in the archive here (a deep erasure, or a
 * removal accepted from elsewhere). Another device may still hold an archived
 * copy and upload it; these ids are how this device knows not to take it back.
 */
function readTombs(brainDir) {
  const config = readConfig(brainDir) || {};
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(resolvePaths(brainDir).cloudDir, TOMBS_FILE), 'utf-8'));
    if (raw && raw.brain_id === (config.brain_id || null) && Array.isArray(raw.ids)) return new Set(raw.ids.filter((x) => typeof x === 'string'));
  } catch { /* none recorded */ }
  return new Set();
}

function recordTombs(brainDir, uploaded) {
  const { cloudDir } = resolvePaths(brainDir);
  const config = readConfig(brainDir) || {};
  let prev = null;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(cloudDir, BASE_FILE), 'utf-8'));
    if (raw && raw.brain_id === (config.brain_id || null) && merge.validBase(raw.manifest)) prev = raw.manifest;
  } catch { /* no earlier shared state */ }
  if (!prev) return;
  const tombs = readTombs(brainDir);
  const before = tombs.size;
  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  for (const id of Object.keys(prev.memories).concat(Object.keys(prev.archive || {}))) {
    if (has(uploaded.memories, id) || has(uploaded.archive, id)) tombs.delete(id);
    else tombs.add(id);
  }
  if (tombs.size === before && before === 0) return;
  const ids = [...tombs].slice(-MAX_TOMBS);
  const file = path.join(cloudDir, TOMBS_FILE);
  fs.mkdirSync(cloudDir, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ brain_id: config.brain_id || null, ids }), { mode: 0o600 });
  retryBusy(() => fs.renameSync(tmp, file));
}

function writeBase(brainDir, manifest, checksum, opts = {}) {
  const { cloudDir } = resolvePaths(brainDir);
  const file = path.join(cloudDir, BASE_FILE);
  // After an upload the manifest is this device's own state: note what it removed.
  if (manifest && checksum && opts.uploaded) { try { recordTombs(brainDir, manifest); } catch { /* bookkeeping only */ } }
  if (!manifest || !checksum) {
    try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
    return;
  }
  const config = readConfig(brainDir) || {};
  fs.mkdirSync(cloudDir, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ checksum, brain_id: config.brain_id || null, manifest }), { mode: 0o600 });
  retryBusy(() => fs.renameSync(tmp, file));
}

/** A full local copy of the brain as it is now, kept beside the state of the sync that made it. */
function backupBrain(brainDir, prefix, stateDir = CLOUD_DIR) {
  if (stateDir === CLOUD_DIR) keepPurged(brainDir, readConfig(brainDir)); // this copy holds whatever the brain holds now
  const dir = path.join(brainDir, stateDir, BACKUP_DIR);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${prefix}-${new Date().toISOString().replace(/[:.]/g, '')}.tar.gz`);
  const packed = packBrain(brainDir);
  try { fs.copyFileSync(packed, file); fs.chmodSync(file, 0o600); } finally { rmTmp(packed); }
  const copies = fs.readdirSync(dir).filter((n) => n.startsWith(`${prefix}-`)).map((name) => {
    let size = 0;
    try { size = fs.statSync(path.join(dir, name)).size; } catch { /* gone */ }
    return { name, time: backupTime(name), size };
  });
  const { drop } = planRetention(copies, { recent: MAX_BACKUPS, days: BACKUP_DAYS, maxDailyBytes: MAX_DAILY_BACKUP_BYTES });
  for (const name of drop) fs.rmSync(path.join(dir, name), { force: true });
  return file;
}

/** When a backup was taken, from its name (…-2026-12-15T101500123Z.tar.gz). */
function backupTime(name) {
  const m = /-(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z\.tar\.gz$/.exec(name);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : null;
}

// ---------------------------------------------------------------------------
// Erased memories and restore points
// ---------------------------------------------------------------------------

/**
 * Note, before an upload, that it takes an erased memory out of the store. The
 * store keeps earlier copies of the brain, and those still hold the memory; once
 * the upload is through they are deleted too (purgeRestorePoints). The note is
 * on disk so that a crash or a lost connection in between does not lose it.
 *
 * Only `/brain:forget --deep` counts. An ordinary forget is meant to be undoable.
 *
 * When what the store holds is not known, every erasure counts as still in it,
 * with one exception: the upload replaces exactly the archive that this
 * device's record names as holding none of them (see readPurged).
 *
 * @param {Object|null} shared manifest of what the store holds now, null when unknown
 * @param {string|null} [replaces] checksum of the archive this upload replaces
 *   and no other (`If-Match`); null when it replaces whatever is there
 * @returns {(() => void)|null} takes the note back when this call wrote it; null when it wrote none
 */
function planPurge(brainDir, config, manifest, shared, replaces = null) {
  const erased = merge.erasedIds(brainDir);
  if (erased.size === 0) return null;
  const has = (o, id) => !!o && Object.prototype.hasOwnProperty.call(o, id);
  // Erased, and not in what is about to be uploaded.
  const out = [...erased].filter((id) => !(manifest && (has(manifest.memories, id) || has(manifest.archive, id))));
  let gone;
  if (shared) gone = out.some((id) => has(shared.memories, id) || has(shared.archive, id));
  else {
    const seen = replaces ? readPurged(brainDir, config) : null;
    gone = out.length > 0 && !(seen && seen.checksum === replaces && out.every((id) => seen.erasures.includes(id)));
  }
  if (!gone) return null;
  // A note that is already waiting for this brain stays as it is.
  const file = path.join(resolvePaths(brainDir).cloudDir, PURGE_FILE);
  let earlier = null;
  try { earlier = fs.readFileSync(file, 'utf8'); } catch { /* none */ }
  try { if (earlier !== null && JSON.parse(earlier).brain_id === config.brain_id) return null; } catch { /* not a note */ }
  notePurge(brainDir, config, out);
  return () => {
    try {
      if (earlier === null) fs.rmSync(file, { force: true });
      else fs.writeFileSync(file, earlier, { mode: 0o600 });
    } catch { /* the note stays: the next sync deletes what it names */ }
  };
}

/** @param {string[]} [ids] the erasures the coming upload leaves out, for the record made when the deletion is through */
function notePurge(brainDir, config, ids) {
  const { cloudDir } = resolvePaths(brainDir);
  fs.writeFileSync(path.join(cloudDir, PURGE_FILE), JSON.stringify({ brain_id: config.brain_id, at: new Date().toISOString(), ...(ids ? { ids } : {}) }), { mode: 0o600 });
}

// ---------------------------------------------------------------------------
// The record of erasures already seen through
// ---------------------------------------------------------------------------
//
// `purged` in .cloud/config.json, one entry per brain: the erasures for which
// the store confirmed that its restore points are gone and this device's
// backups were deleted, and the checksum of an archive known to hold none of
// them (the upload that deletion followed, then each later upload of this
// device). It is only ever used to decide that an upload which replaces exactly
// that archive has nothing to delete. It is part of the login: it never leaves
// this device, and a logout or a new login drops it.

function allPurged(config) {
  const all = config && config.purged;
  return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
}

/**
 * The record for the linked brain, or null. Null also when anything about it
 * does not match: another store, another account, another brain, no list.
 *
 * @returns {{api_url: string, user_email: string, brain_id: string, erasures: string[], checksum: string}|null}
 */
function readPurged(brainDir, config) {
  if (!config || !config.brain_id || !config.api_url || typeof config.user_email !== 'string' || !config.user_email) return null;
  const all = allPurged(readConfig(brainDir));
  const r = Object.prototype.hasOwnProperty.call(all, config.brain_id) ? all[config.brain_id] : null;
  if (!r || typeof r !== 'object' || r.brain_id !== config.brain_id || r.api_url !== config.api_url || r.user_email !== config.user_email) return null;
  if (typeof r.checksum !== 'string' || !r.checksum) return null;
  if (!Array.isArray(r.erasures) || r.erasures.length === 0 || !r.erasures.every((id) => typeof id === 'string')) return null;
  return r;
}

/**
 * Write, or with `erasures` empty remove, the record for the linked brain.
 * Nothing is written when the login is gone or is another one by now.
 */
function writePurged(brainDir, config, erasures, checksum) {
  const fresh = readConfig(brainDir);
  if (!fresh || fresh.brain_id !== config.brain_id || fresh.api_url !== config.api_url || fresh.user_email !== config.user_email) return;
  const all = { ...allPurged(fresh) };
  const had = Object.prototype.hasOwnProperty.call(all, config.brain_id);
  if (erasures.length > 0 && checksum) {
    all[config.brain_id] = { api_url: config.api_url, user_email: config.user_email, brain_id: config.brain_id, erasures, checksum };
  } else if (had) delete all[config.brain_id];
  else if (fresh.purged === undefined) return;
  if (Object.keys(all).length === 0) delete fresh.purged; else fresh.purged = all;
  writeConfig(brainDir, fresh);
}

/** The ids this device holds now, in use or forgotten. */
function heldIds(brainDir) {
  const ids = new Set();
  for (const rel of ['index.json', path.join('_archived', 'index.json')]) {
    try {
      const { memories } = JSON.parse(fs.readFileSync(path.join(brainDir, rel), 'utf8'));
      if (memories && typeof memories === 'object') for (const id of Object.keys(memories)) ids.add(id);
    } catch { /* none */ }
  }
  return ids;
}

/**
 * Keep the record true. An erasure whose memory is on this device again is
 * taken off it: copies made from now on can hold it. With `checksum`, the
 * archive of that checksum is the one this device just uploaded, without any
 * of them. When in doubt the record goes: deleting again is the safe side.
 *
 * @param {string|null} [checksum] of the upload that just succeeded; undefined when nothing was uploaded
 */
function keepPurged(brainDir, config, checksum) {
  try {
    if (!config || !Object.prototype.hasOwnProperty.call(allPurged(readConfig(brainDir)), config.brain_id)) return;
    const seen = readPurged(brainDir, config);
    if (!seen) { writePurged(brainDir, config, [], null); return; }
    const held = heldIds(brainDir);
    const erasures = seen.erasures.filter((id) => !held.has(id));
    const sum = checksum === undefined ? seen.checksum : checksum;
    if (erasures.length !== seen.erasures.length || sum !== seen.checksum) writePurged(brainDir, config, erasures, sum);
  } catch {
    try { patchConfig(brainDir, (c) => { delete c.purged; }); } catch { /* nothing more to do */ }
  }
}

/**
 * Put on the record that the deletion a note asked for is through.
 *
 * @param {Object} note the purge note: `ids` are the erasures it was written for
 * @param {string|null} checksum of the archive the store holds now, which holds none of them
 */
function recordPurged(brainDir, config, note, checksum) {
  try {
    if (!checksum || !Array.isArray(note.ids) || typeof config.user_email !== 'string' || !config.user_email) return;
    const { cloudDir } = resolvePaths(brainDir);
    // Only with this device's own copies gone as well.
    if (fs.existsSync(path.join(cloudDir, BACKUP_DIR)) || fs.readdirSync(cloudDir).some((n) => n.startsWith('pre-restore-'))) return;
    const held = heldIds(brainDir);
    const erased = merge.erasedIds(brainDir);
    const seen = readPurged(brainDir, config);
    const ids = new Set(seen ? seen.erasures : []);
    for (const id of note.ids) if (typeof id === 'string') ids.add(id);
    writePurged(brainDir, config, [...ids].filter((id) => erased.has(id) && !held.has(id)), checksum);
  } catch { /* no record: the next such upload deletes again */ }
}

/**
 * Delete the copies that still hold an erased memory: the store's restore points
 * and this device's own sync backups. Never fails a sync that already succeeded;
 * what could not be done is retried by the next one.
 *
 * @param {string|null} [checksum] of the archive the store holds now, as this device left or found it
 * @returns {Promise<{restore_points?: 'purged'|'unsupported'|'pending'}>}
 */
async function purgeRestorePoints(brainDir, config, token, checksum) {
  const file = path.join(resolvePaths(brainDir).cloudDir, PURGE_FILE);
  let note;
  try { note = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
  if (!note || note.brain_id !== config.brain_id) return {};
  const { cloudDir } = resolvePaths(brainDir);
  fs.rmSync(path.join(cloudDir, BACKUP_DIR), { recursive: true, force: true });
  for (const name of fs.readdirSync(cloudDir)) if (name.startsWith('pre-restore-')) fs.rmSync(path.join(cloudDir, name), { force: true });
  const done = (restore_points) => ({ restore_points, backup: null }); // the backup this sync took is gone too
  try {
    const headers = { Authorization: `Bearer ${token}` };
    const res = await request(`${config.api_url}/api/brains/${config.brain_id}/versions`, { method: 'DELETE', headers });
    if (res.status === 200 || res.status === 204) {
      fs.rmSync(file, { force: true });
      recordPurged(brainDir, config, note, checksum);
      return done('purged');
    }
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      fs.rmSync(file, { force: true }); // a store from before this existed
      return done('unsupported');
    }
  } catch { /* offline: the note stays */ }
  return done('pending');
}

/**
 * Before the two sides are compared: date the text edits made outside brain
 * since it last saw each memory (see noteTextEdits in integrity.js). Only the
 * index is written, and only when an entry changed. Never fails a sync.
 *
 * @param {Object|null} base manifest of the last shared state, or null
 * @param {Object} [opts] passed on (`adopt`)
 */
function noteEdits(brainDir, base, opts = {}) {
  try {
    withBrainLock(brainDir, () => {
      const file = path.join(brainDir, 'index.json');
      const index = JSON.parse(fs.readFileSync(file, 'utf-8'));
      if (!index || typeof index.memories !== 'object' || index.memories === null || Array.isArray(index.memories)) return;
      let sharedText = null;
      if (merge.validBase(base)) {
        sharedText = {};
        for (const id of Object.keys(base.memories)) {
          const m = base.memories[id];
          if (m && typeof m.b === 'string') sharedText[id] = m.b;
        }
      }
      const { noteTextEdits } = require('./integrity');
      if (noteTextEdits(brainDir, index, { ...opts, sharedText }) > 0) {
        require('./index-manager').atomicWriteSync(file, JSON.stringify(index, null, 2) + '\n');
      }
    });
  } catch { /* the stamp is advisory: without it the merge decides as before */ }
}

/**
 * After an archive was unpacked over the brain: the search index that came with
 * it describes the memories as its device last indexed them, which is not
 * always what their files say. Every memory was written, so every entry is
 * refreshed. Never fails the pull or the restore.
 */
function refreshSearchEntries(brainDir) {
  try {
    const index = JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8'));
    return require('./tfidf').refreshDocuments(brainDir, index, null);
  } catch {
    return false; // left for the rebuild at the next recall
  }
}

function rebuildSearchIndex(brainDir) {
  try {
    const index = require('./index-manager').setAsideDamaged(JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8')));
    const tfidf = require('./tfidf');
    const file = path.join(brainDir, tfidf.SEARCH_INDEX_FILE);
    const tmp = `${file}.tmp.${require('crypto').randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, JSON.stringify(tfidf.rebuildIndex(brainDir, index), null, 2) + '\n');
    retryBusy(() => fs.renameSync(tmp, file));
    return true;
  } catch {
    return false;
  }
}

/**
 * Merge a copy of the other side, already unpacked in `remoteDir`, into the
 * local brain. Cloud sync and Git sync both end here.
 *
 * @param {string} brainDir
 * @param {Object} args
 * @param {string} args.remoteDir
 * @param {Object|null} args.base manifest of the last shared state
 * @param {Set} args.tombs ids that must not come back from the other side's archive
 * @param {string} args.backupPrefix
 * @param {boolean} [args.allowDeletions]
 * @param {Set} [args.erased] see planMerge
 * @param {string} [args.stateDir] where backups/ and conflicts/ go
 * @param {Object} [args.wording] see CLOUD_WORDING in cloud-merge.js
 * @param {(plan: Object) => void} [args.extend] may add to a plan before it is carried out
 * @returns {{report: Object, backup: string|null, conflicts_dir: string|null, changed: boolean, reindexed: boolean}}
 */
function mergeCopy(brainDir, { remoteDir, base, tombs, backupPrefix, allowDeletions, erased, stateDir, wording, extend }) {
  let plan;
  let applied = null;
  let backup = null;
  const release = lockBrain(brainDir);
  try {
    noteEdits(brainDir, base);
    for (let attempt = 0; ; attempt++) {
      plan = merge.planMerge({ localDir: brainDir, remoteDir, base, opts: { allowDeletions: !!allowDeletions, tombs, erased, wording } });
      if (extend) extend(plan);
      if (!plan.changesLocal && plan.conflicts.length === 0) break;
      // A safety net only: a failed merge undoes its own steps (below), because
      // putting a whole backup back would also undo what another session wrote.
      if (!backup) backup = backupBrain(brainDir, backupPrefix, stateDir);
      const dangling = new Set(merge.verifyBrain(brainDir).missing);
      try {
        applied = merge.applyPlan(plan, { stateDir, wording });
      } catch (err) {
        if (err.code === 'LOCAL_MOVED' && attempt < 3) continue; // another session wrote: plan again
        throw new Error(`${err.message} Nothing was synced and the brain was left as it was. A backup from before is at ${backup}.`);
      }
      const check = merge.verifyBrain(brainDir, dangling);
      if (!check.ok) {
        applied.undo();
        applied = null;
        throw new Error(`The merged brain failed its check (${check.reason}). Nothing was synced and the brain was left as it was. A backup from before is at ${backup}.`);
      }
      break;
    }
    const changed = !!applied;
    return {
      report: plan.report, backup, conflicts_dir: applied ? applied.conflicts_dir : null,
      changed, reindexed: changed ? rebuildSearchIndex(brainDir) : true,
      // Files of erased memories that were found on either side (see planMerge).
      leftovers: plan.leftovers + plan.leftovers_here,
    };
  } finally { release(); }
}

const ARCHIVE_INDEX_FILE = '_archived/index.json';

function indexEntries(dir, rel) {
  try {
    const { memories } = JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
    return memories && typeof memories === 'object' ? memories : {};
  } catch { return {}; }
}

/** Remove erased memories from the archive of forgotten ones: the entry and the file. */
function eraseArchived(brainDir, ids) {
  withBrainLock(brainDir, () => {
    const file = path.join(brainDir, ARCHIVE_INDEX_FILE);
    const held = ids.filter((id) => Object.hasOwn(indexEntries(brainDir, ARCHIVE_INDEX_FILE), id));
    if (held.length === 0) return;
    const index = JSON.parse(fs.readFileSync(file, 'utf8'));
    const files = held.map((id) => index.memories[id] && index.memories[id].archived_path);
    for (const id of held) delete index.memories[id];
    index.archived_count = Object.keys(index.memories).length;
    require('./index-manager').atomicWriteSync(file, JSON.stringify(index, null, 2) + '\n');
    for (const rel of files) {
      if (typeof rel !== 'string') continue;
      const clean = rel.split(path.sep).join('/');
      if (clean.startsWith('_archived/') && merge.safeRelPath(clean)) fs.rmSync(path.join(brainDir, clean), { force: true });
    }
  });
}

/** This device's sync backups, and the set-aside versions of erased memories. */
function dropLocalCopies(brainDir, ids) {
  const { cloudDir } = resolvePaths(brainDir);
  const erased = new Set(ids);
  fs.rmSync(path.join(cloudDir, BACKUP_DIR), { recursive: true, force: true });
  try {
    for (const name of fs.readdirSync(cloudDir)) if (name.startsWith('pre-restore-')) fs.rmSync(path.join(cloudDir, name), { force: true });
  } catch { /* no state folder */ }
  const visit = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { visit(file); continue; }
      if (erased.has(merge.memoryIdOf(fs.readFileSync(file, 'utf8')))) fs.rmSync(file, { force: true });
    }
  };
  visit(path.join(cloudDir, 'conflicts'));
}

/**
 * Download what the store holds and merge it into the local brain.
 *
 * Nothing local is lost: a backup is taken before the first change, the result
 * is checked, and a failure puts the backup back.
 *
 * @returns {Promise<{report, remote_checksum, remote_manifest, backup, conflicts_dir, changed, empty_remote}>}
 */
async function mergeFromStore(brainDir, config, token, opts = {}) {
  const url = `${config.api_url}/api/brains/${config.brain_id}/sync`;
  const tmpFile = mkTmp('download.tar.gz');
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-merge-'));
  try {
    let checksum;
    try {
      ({ checksum } = await downloadFile(url, tmpFile, token));
    } catch (err) {
      if (/\(404\)/.test(err.message) && opts.emptyIsFine) return { empty_remote: true };
      throw err;
    }
    const size = fs.statSync(tmpFile).size;
    if (!checksum) checksum = require('crypto').createHash('sha256').update(fs.readFileSync(tmpFile)).digest('hex');
    unpackBrain(tmpFile, staging);
    const remoteManifest = merge.manifestOf(merge.loadSide(staging, { untrusted: true }));

    // Erased for good on another device, and not known here yet: this device
    // lets go of the memory too, with its archived copy and its backups.
    const tombs = readTombs(brainDir);
    const known = merge.erasedIds(brainDir);
    const theirIds = indexEntries(staging, 'index.json');
    const erased = [...merge.erasedIds(staging)].filter((id) => merge.safeId(id) && !known.has(id) && !tombs.has(id) && !Object.hasOwn(theirIds, id));
    const active = indexEntries(brainDir, 'index.json');
    const archived = indexEntries(brainDir, ARCHIVE_INDEX_FILE);
    const held = erased.filter((id) => Object.hasOwn(active, id) || Object.hasOwn(archived, id));
    const total = Object.keys(active).length + Object.keys(archived).length;
    // Unlike the rest of a merge this can not be taken back, so a large share needs a yes.
    if (!opts.allowDeletions && held.length > 5 && held.length > Math.ceil(total * 0.2)) {
      throw new merge.MergeError(`This sync would erase ${held.length} of ${total} memories from this device for good, so nothing was changed. If that is intended, run \`brain cloud sync --allow-deletions\`.`, 'MASS_DELETION');
    }

    const merged = mergeCopy(brainDir, {
      remoteDir: staging, base: readBase(brainDir), tombs, erased: new Set(erased),
      backupPrefix: 'pre-sync', allowDeletions: opts.allowDeletions,
    });
    if (held.length) {
      eraseArchived(brainDir, held);
      dropLocalCopies(brainDir, held);
      merged.backup = null; // it held the erased text, and is gone
    }
    // The store's earlier copies can hold them too; so can the backup just taken.
    if (merged.leftovers) notePurge(brainDir, config);
    return { ...merged, remote_checksum: checksum, remote_manifest: remoteManifest, empty_remote: false, size_bytes: size };
  } finally {
    rmTmp(tmpFile);
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/**
 * Pull from the cloud into ~/.brain/.
 *
 * By default this merges: memories that exist only here stay, memories that
 * exist only in the store arrive, and where both changed the newer one wins.
 * `overwrite: true` is the old behaviour — the store's files are written over
 * the local ones.
 *
 * @param {string} brainDir
 * @param {Object} [opts]
 * @param {boolean} [opts.overwrite]
 * @param {boolean} [opts.allowDeletions]
 * @returns {Promise<{size_bytes: number, checksum: string|null, report?: Object}>}
 */
async function pull(brainDir, opts = {}) {
  return withSyncLock(brainDir, opts, () => pullLocked(brainDir, opts));
}

async function pullLocked(brainDir, opts) {
  const config = readConfig(brainDir);
  if (!config) throw new Error('Not logged in. Run cloud login first.');
  if (!config.brain_id) throw new Error('No brain linked. Run cloud login again.');

  const token = await getValidToken(brainDir);

  if (!opts.overwrite) {
    const merged = await mergeFromStore(brainDir, config, token, { allowDeletions: opts.allowDeletions });
    saveLinked(brainDir, config, (c) => {
      c.last_pull = new Date().toISOString();
      c.base_checksum = merged.remote_checksum;
    });
    // The shared state is what the store holds; what is only here shows up as
    // a local change on the next sync.
    writeBase(brainDir, merged.remote_manifest, merged.remote_checksum);
    return {
      size_bytes: merged.size_bytes, checksum: merged.remote_checksum, report: merged.report,
      backup: merged.backup, conflicts_dir: merged.conflicts_dir, changed: merged.changed, reindexed: merged.reindexed,
    };
  }

  const url = `${config.api_url}/api/brains/${config.brain_id}/sync`;
  const tmpFile = mkTmp('download.tar.gz');

  try {
    const { checksum } = await downloadFile(url, tmpFile, token);
    const size = fs.statSync(tmpFile).size;
    const goneThere = forgottenIn(tmpFile); // also refuses a damaged download before anything changes
    const backup = fs.existsSync(path.join(brainDir, 'index.json')) ? backupBrain(brainDir, 'pre-pull') : null;
    let removedLocal = 0;

    // Extract into ~/.brain/. The local archive of forgotten memories is left
    // as it is: overwriting its index would drop what was only archived here.
    // The next sync merges the two archives.
    // Device settings (config.json: quarantine and consent choices) are this
    // device's own and never come from the store, as in a merge.
    withBrainLock(brainDir, () => {
      // Only with the backup above: it holds every file this removes.
      const before = backup ? memoryFiles(brainDir) : [];
      const reminders = holdReminders(brainDir);
      // A reminder made here since is kept across the overwrite; one that was
      // forgotten or erased elsewhere is not put back, as in a merge.
      for (const id of goneThere) reminders.active.delete(id);
      unpackBrain(tmpFile, brainDir, { skipTop: ['_archived', 'config.json'] });
      removedLocal = dropLeftBehind(brainDir, before, reminders.active);
      keepReminders(reminders, brainDir);
      noteEdits(brainDir, null, { adopt: true }); // written just now: not an edit made here
      refreshSearchEntries(brainDir);

    });

    // Update config, and remember which archive this brain is now based on.
    saveLinked(brainDir, config, (c) => {
      c.last_pull = new Date().toISOString();
      if (checksum) c.base_checksum = checksum;
    });
    writeBase(brainDir, null, null); // files left over from before are not part of that archive

    return { size_bytes: size, checksum, backup, removed_local: removedLocal };
  } finally {
    rmTmp(tmpFile);
  }
}

/** Ids the downloaded copy holds as forgotten (its archive) or as erased for good. */
function forgottenIn(tarPath) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-pull-'));
  try {
    unpackBrain(tarPath, staging);
    const ids = new Set(Object.keys(merge.archiveOf(staging, null, true) || {}));
    try { for (const id of merge.erasedIds(staging)) ids.add(id); } catch { /* no record of any */ }
    return ids;
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/** The memory files the local index names, as [id, path]. Empty when it cannot be read. */
function memoryFiles(brainDir) {
  try {
    const { memories } = JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8'));
    return Object.entries(memories).filter(([, e]) => e && merge.safeMemoryPath(e.path)).map(([id, e]) => [id, e.path]);
  } catch { return []; }
}

/**
 * After the store's copy was written over the brain: remove the files of the
 * memories that were only here. Their entries left with the index that was
 * replaced; the files would otherwise stay, in no index, and go to the store
 * and to every other device with the next upload.
 *
 * Only a file the index named as a memory before, that the index now in place
 * does not name, is removed. Anything else is left as it is.
 *
 * @param {Array<[string, string]>} before see memoryFiles
 * @param {Map} held reminders that are put back afterwards
 * @returns {number} how many files were removed
 */
function dropLeftBehind(brainDir, before, held) {
  let now;
  try { now = JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8')).memories; } catch { return 0; }
  if (!now || typeof now !== 'object' || Array.isArray(now)) return 0;
  const named = new Set(Object.values(now).map((e) => (e && typeof e.path === 'string' ? merge.fold(e.path) : null)));
  let removed = 0;
  for (const [id, rel] of before) {
    if (Object.hasOwn(now, id) || named.has(merge.fold(rel)) || held.has(id)) continue;
    const file = path.join(brainDir, rel);
    try {
      validateBrainPath(file, brainDir); // not through a link that leads out of the brain
      if (!fs.lstatSync(file).isFile()) continue;
      retryBusy(() => fs.rmSync(file));
      removed++;
    } catch { /* not there, or not ours to remove */ }
  }
  return removed;
}

/**
 * Bring this brain and the store to the same state, losing nothing on either
 * side: download what changed there, merge, upload the result. If the store
 * moves again while this runs, the upload is refused and the round repeats.
 *
 * @param {string} brainDir
 * @param {Object} [opts]
 * @param {boolean} [opts.allowDeletions] let a sync remove a large share of the brain
 * @param {boolean} [opts.confirmedDeletions] the user typed --allow-deletions for this sync
 * @param {boolean} [opts.onlyIfRemoteChanged] stop after one small request when the store has nothing new ('unchanged')
 * @param {boolean} [opts.strictLocal] refuse to sync a brain whose index cannot be read
 * @param {Function} [opts.before] runs once the sync has its turn; throw to call it off
 * @returns {Promise<{status: string, report: Object|null, checksum: string|null, backup: string|null, conflicts_dir: string|null}>}
 */
async function sync(brainDir, opts = {}) {
  return withSyncLock(brainDir, opts, () => syncLocked(brainDir, opts));
}

async function syncLocked(brainDir, opts) {
  let config = readConfig(brainDir);
  if (!config) throw new Error('Not logged in. Run cloud login first.');
  if (!config.brain_id) throw new Error('No brain linked. Run cloud login again.');
  const url = `${config.api_url}/api/brains/${config.brain_id}/sync`;

  if (opts.strictLocal && merge.verifyBrain(brainDir).reason === 'index.json is not readable') {
    const err = new Error('index.json cannot be read, so nothing was synced.');
    err.code = 'LOCAL_UNREADABLE';
    throw err;
  }

  let report = null;
  let backup = null;
  let conflictsDir = null;
  let downloaded = false;
  let reindexed = true;

  for (let attempt = 0; attempt < MAX_SYNC_ATTEMPTS; attempt++) {
    const token = await getValidToken(brainDir);
    const now = readConfig(brainDir);
    if (!now || now.brain_id !== config.brain_id) saveLinked(brainDir, config, () => {}); // throws LINK_CHANGED
    config = now;

    // Has the store moved since this brain last shared a state with it?
    let remoteChecksum;
    try {
      const info = await jsonRequest(`${config.api_url}/api/brains/${config.brain_id}`, 'GET', null, token);
      // null means "no archive yet"; a store that does not report a checksum
      // at all leaves this undefined, and the round downloads to find out.
      if (info.status === 200 && info.data && 'checksum' in info.data) remoteChecksum = info.data.checksum || null;
    } catch { /* fall through to a download */ }

    const base = readBase(brainDir);
    if (opts.onlyIfRemoteChanged && attempt === 0 && remoteChecksum && base && remoteChecksum === config.base_checksum) {
      return { status: 'unchanged', report, checksum: remoteChecksum, backup, conflicts_dir: conflictsDir, reindexed };
    }
    let shared = base; // what the store holds at the moment it is replaced
    let expect; // the checksum the upload must replace, or null for "must be empty"
    if (remoteChecksum === null) {
      expect = null;
    } else if (remoteChecksum && base && remoteChecksum === config.base_checksum) {
      const mine = localManifest(brainDir);
      if (mine && merge.sameContent(mine, base)) {
        return {
          status: downloaded ? 'downloaded' : 'in_sync', report, checksum: remoteChecksum, backup, conflicts_dir: conflictsDir, reindexed,
          ...(await purgeRestorePoints(brainDir, config, token, remoteChecksum)),
        };
      }
      expect = remoteChecksum;
    } else {
      const merged = await mergeFromStore(brainDir, config, token, { allowDeletions: opts.allowDeletions, emptyIsFine: true });
      if (merged.empty_remote) {
        expect = null;
      } else {
        shared = merged.remote_manifest;
        report = merged.report;
        backup = backup || merged.backup;
        conflictsDir = conflictsDir || merged.conflicts_dir;
        downloaded = downloaded || merged.changed;
        reindexed = reindexed && merged.reindexed;
        const mine = localManifest(brainDir);
        if (mine && merge.sameContent(mine, merged.remote_manifest)) {
          saveLinked(brainDir, config, (c) => {
            c.last_pull = new Date().toISOString();
            c.base_checksum = merged.remote_checksum;
          });
          writeBase(brainDir, merged.remote_manifest, merged.remote_checksum);
          return { status: merged.changed ? 'downloaded' : 'in_sync', report, checksum: merged.remote_checksum, backup, conflicts_dir: conflictsDir, reindexed };
        }
        expect = merged.remote_checksum;
      }
    }

    const { manifest, tarPath } = withBrainLock(brainDir, () => {
      noteEdits(brainDir, readBase(brainDir));
      const mine = localManifest(brainDir);
      // Every upload passes this, including the one that skips the merge because
      // the store has not moved.
      merge.checkLocalRemovals(mine, readBase(brainDir), opts.allowDeletions);
      planPurge(brainDir, config, mine, shared);
      return { manifest: mine, tarPath: packBrain(brainDir) };
    });
    try {
      const res = await uploadFile(url + meant(opts), tarPath, token, expect ? { 'If-Match': `"${expect}"` } : { 'If-None-Match': '*' });
      if (res.status === 412) continue; // the store moved while we merged: go round again
      if (res.status !== 200) {
        throw httpError(refusal('Sync upload failed', res.status, res.body, fs.statSync(tarPath).size), res.status, res.headers);
      }
      const result = JSON.parse(res.body);
      saveLinked(brainDir, config, (c) => {
        c.last_push = new Date().toISOString();
        if (downloaded) c.last_pull = c.last_push;
        if (result.checksum) c.base_checksum = result.checksum;
      });
      writeBase(brainDir, manifest, result.checksum, { uploaded: true });
      keepPurged(brainDir, config, result.checksum || null);
      return {
        status: downloaded ? 'merged' : 'uploaded', report, checksum: result.checksum || null,
        size_bytes: result.size_bytes, file_count: result.file_count, backup, conflicts_dir: conflictsDir, reindexed,
        ...(await purgeRestorePoints(brainDir, config, token, result.checksum)),
      };
    } finally {
      rmTmp(tarPath);
    }
  }
  throw new Error('The cloud copy kept changing while syncing. Nothing was lost; run `brain cloud sync` again.');
}

// ---------------------------------------------------------------------------
// Versions / Restore
// ---------------------------------------------------------------------------

// Local entries a cloud restore must never touch: sync/auth infrastructure and
// _archived/. Rolling back to a snapshot must not lose memories archived since;
// the snapshot's own archive is merged in by the next sync.
// config.json holds this device's quarantine and consent settings: a snapshot
// from the store must not be able to switch them.
const RESTORE_PRESERVE = new Set(['.sync', '.cloud', '.local', '.DS_Store', '_archived', 'config.json']);

/**
 * List cloud restore points — pre-overwrite snapshots Brain Cloud takes
 * automatically before every push commit. Newest first.
 *
 * @param {string} brainDir
 * @returns {Promise<Array<{version: string, date: string}>>}
 */
async function listVersions(brainDir) {
  const config = readConfig(brainDir);
  if (!config) throw new Error('Not logged in. Run cloud login first.');
  if (!config.brain_id) throw new Error('No brain linked. Run cloud login again.');

  const token = await getValidToken(brainDir);
  const res = await jsonRequest(
    `${config.api_url}/api/brains/${config.brain_id}/versions`,
    'GET', null, token
  );
  if (res.status !== 200) {
    throw new Error(`Failed to list versions (${res.status}): ${res.data.error || ''}`);
  }
  return res.data.versions || [];
}

/**
 * Restore ~/.brain/ from a cloud version snapshot.
 *
 * Before touching anything, the current brain is packed into a local backup
 * under .cloud/ (kept for the last 5 restores) so the restore is undoable even
 * without the git sync path. audit.log is carried forward across the swap —
 * the append-only trail records history through a restore, never rolls back.
 * The cloud's live brain is NOT modified; push when satisfied with the result.
 *
 * @param {string} brainDir
 * @param {string} version - Snapshot name from listVersions()
 * @returns {Promise<{restored_version: string, size_bytes: number, backup: string}>}
 */
async function restoreVersion(brainDir, version) {
  return withSyncLock(brainDir, {}, () => restoreVersionLocked(brainDir, version));
}

async function restoreVersionLocked(brainDir, version) {
  const config = readConfig(brainDir);
  if (!config) throw new Error('Not logged in. Run cloud login first.');
  if (!config.brain_id) throw new Error('No brain linked. Run cloud login again.');
  if (!version) throw new Error('No version given. List them with versions first.');

  const token = await getValidToken(brainDir);
  const url = `${config.api_url}/api/brains/${config.brain_id}/sync?version=${encodeURIComponent(version)}`;
  const tmpFile = mkTmp('restore.tar.gz');

  try {
    await downloadFile(url, tmpFile, token);
    const size = fs.statSync(tmpFile).size;

    // The brain is emptied before the version is unpacked into it, so a
    // version that cannot be read must be refused while the brain is whole.
    try {
      execFileSync('tar', ['tzf', tmpFile], { stdio: 'pipe', timeout: 120000, maxBuffer: 1024 * 1024 * 1024 });
    } catch (_) {
      throw new Error(`The version ${version} cannot be read as an archive, so nothing was changed. Choose another one from the list of versions.`);
    }

    // Local safety backup of the CURRENT state (the download above already
    // succeeded, so a failure past this point can always be rolled forward).
    const { cloudDir } = resolvePaths(brainDir);
    fs.mkdirSync(cloudDir, { recursive: true });
    keepPurged(brainDir, config); // the copy made here holds whatever the brain holds now
    const backupName = `pre-restore-${new Date().toISOString().replace(/[:.]/g, '')}.tar.gz`;
    const backupPath = path.join(cloudDir, backupName);
    const packed = packBrain(brainDir);
    fs.copyFileSync(packed, backupPath);
    rmTmp(packed);
    const backups = fs.readdirSync(cloudDir).filter((n) => n.startsWith('pre-restore-')).sort();
    while (backups.length > 5) fs.rmSync(path.join(cloudDir, backups.shift()), { force: true });

    // Carry the append-only audit trail across the swap.
    const auditPath = path.join(brainDir, 'audit.log');
    let auditTrail = null;
    try { auditTrail = fs.readFileSync(auditPath); } catch { auditTrail = null; }

    try {
      withBrainLock(brainDir, () => {
        const reminders = holdReminders(brainDir);
        for (const entry of fs.readdirSync(brainDir)) {
          if (RESTORE_PRESERVE.has(entry)) continue;
          fs.rmSync(path.join(brainDir, entry), { recursive: true, force: true });
        }
        unpackBrain(tmpFile, brainDir, { skipTop: ['_archived', 'config.json'] });
        if (auditTrail !== null) fs.writeFileSync(auditPath, auditTrail, { mode: 0o600 });
        keepReminders(reminders, brainDir);
        refreshSearchEntries(brainDir);
      });
    } catch (error) {
      // The brain may be half replaced by now: say where the copy made a
      // moment ago is, instead of leaving only a tar error.
      error.message = `The restore stopped part way: ${error.message}\n` +
        `Your brain as it was before the restore is saved in ${backupPath}. ` +
        `To put it back: tar xzf "${backupPath}" -C "${brainDir}"`;
      throw error;
    }

    saveLinked(brainDir, config, (c) => { c.last_pull = new Date().toISOString(); });

    return { restored_version: version, size_bytes: size, backup: backupPath };
  } finally {
    rmTmp(tmpFile);
  }
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

/**
 * Get cloud sync status.
 *
 * @param {string} brainDir
 * @returns {Promise<Object>}
 */
async function status(brainDir) {
  const config = readConfig(brainDir);
  if (!config) {
    return { connected: false };
  }

  let brain = null;
  let user = null;

  try {
    const token = await getValidToken(brainDir);

    const meRes = await jsonRequest(`${config.api_url}/auth/me`, 'GET', null, token);
    if (meRes.status === 200) {
      user = meRes.data.user;
    }

    if (config.brain_id) {
      const brainRes = await jsonRequest(
        `${config.api_url}/api/brains/${config.brain_id}`,
        'GET', null, token
      );
      if (brainRes.status === 200) {
        brain = brainRes.data;
      }
    }
  } catch {
    // Token may be expired — still report config
  }

  return {
    connected: true,
    api_url: config.api_url,
    user_email: config.user_email || (user && user.email) || null,
    brain_id: config.brain_id,
    brain_name: brain ? brain.name : config.brain_name || null,
    brain_size: brain ? brain.size_bytes : null,
    brain_files: brain ? brain.file_count : null,
    last_synced: brain && brain.last_synced_at ? brain.last_synced_at : null,
    last_push: config.last_push || null,
    last_pull: config.last_pull || null,
    connected_at: config.connected_at || null,
  };
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  login,
  loginWithToken,
  logout,
  endSession,
  dropKeptCopies,
  PushConflictError,
  push,
  pull,
  sync,
  withSyncLock,
  readBase,
  backupBrain,
  listVersions,
  restoreVersion,
  status,
  readConfig,
  writeConfig,
  listBrains,
  useBrain,
  matchBrain,
  mergeCopy,
  noteEdits,
  // Internal — exported for testing
  requestDeviceCode,
  pollDeviceCode,
  getValidToken,
  packBrain,
  unpackBrain,
  resolvePaths,
  isSecureUrl,
  DEFAULT_API_URL,
};
