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

const CLOUD_DIR = '.cloud';
const CONFIG_FILE = 'config.json';
const DEFAULT_API_URL = 'https://api.brainmemory.ai';

// Files/dirs inside ~/.brain/ that should NOT be synced
const TAR_EXCLUDES = ['.sync', '.cloud', '.local', '.DS_Store', '_archived'];

// ---------------------------------------------------------------------------
// HTTP helpers (zero-dependency, works on Node >= 18)
// ---------------------------------------------------------------------------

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

    const req = mod.request(reqOpts, (res) => {
      // Follow redirects
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        const redirectUrl = new URL(res.headers.location, url).href;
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
        res.resume(); // drain the response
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
    req.setTimeout(60000, () => { req.destroy(new Error('Request timed out')); });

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

  return request(url, {
    method: 'PUT',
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
        const redirectUrl = new URL(res.headers.location, url).href;
        res.resume();
        return resolve(downloadFile(redirectUrl, destPath, token, _redirectCount + 1));
      }

      if (res.statusCode !== 200) {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          reject(new Error(`Download failed (${res.statusCode}): ${Buffer.concat(chunks).toString()}`));
        });
        return;
      }

      const ws = fs.createWriteStream(destPath);
      res.pipe(ws);
      ws.on('finish', () => {
        ws.close();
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
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    return null;
  }
}

function writeConfig(brainDir, config) {
  const { cloudDir, configPath } = resolvePaths(brainDir);
  fs.mkdirSync(cloudDir, { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
}

function deleteConfig(brainDir) {
  const { cloudDir } = resolvePaths(brainDir);
  fs.rmSync(cloudDir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Token management
// ---------------------------------------------------------------------------

/**
 * Get a valid access token, refreshing if needed.
 *
 * @param {string} brainDir
 * @returns {Promise<string>} access token
 */
async function getValidToken(brainDir) {
  const config = readConfig(brainDir);
  if (!config) throw new Error('Not logged in. Run cloud login first.');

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
    throw new Error('Session expired and no refresh token. Run cloud login again.');
  }

  const res = await jsonRequest(
    `${config.api_url}/auth/refresh`,
    'POST',
    { refresh_token: config.refresh_token }
  );

  if (res.status !== 200) {
    throw new Error('Token refresh failed. Run cloud login again.');
  }

  config.access_token = res.data.access_token;
  config.refresh_token = res.data.refresh_token;
  config.expires_at = res.data.expires_at;
  writeConfig(brainDir, config);

  return config.access_token;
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
 * @returns {Promise<{user_code: string, verify_url: string, waitForApproval: () => Promise<{brain: Object, brains: Object[], created: boolean}>}>}
 */
async function login(brainDir, apiUrl, opts = {}) {
  const url = apiUrl || DEFAULT_API_URL;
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

  config.brain_id = brain.id;
  config.brain_name = brain.name || null;
  delete config.base_checksum;
  delete config.last_push;
  delete config.last_pull;
  writeConfig(brainDir, config);
  return { brain, previous, changed: true, created };
}

function logout(brainDir) {
  deleteConfig(brainDir);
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
function unpackBrain(tarPath, brainDir) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-extract-'));
  try {
    execFileSync('tar', ['xzf', tarPath, '-C', staging], {
      stdio: 'pipe',
      timeout: 120000,
    });
    copyExtracted(staging, brainDir);
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function copyExtracted(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      copyExtracted(srcPath, destPath);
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
      'Run `brain cloud pull` and push again, or `brain cloud push --force` to overwrite the store.'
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
 * @returns {Promise<{size_bytes: number, file_count: number, checksum: string}>}
 * @throws {PushConflictError}
 */
async function push(brainDir, opts = {}) {
  const config = readConfig(brainDir);
  if (!config) throw new Error('Not logged in. Run cloud login first.');
  if (!config.brain_id) throw new Error('No brain linked. Run cloud login again.');

  const token = await getValidToken(brainDir);

  // Pack ~/.brain/ into tar.gz
  const tarPath = packBrain(brainDir);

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
    const res = await uploadFile(url, tarPath, token, conditional);

    if (res.status === 412) {
      let remote = null;
      try { remote = JSON.parse(res.body).current_checksum; } catch { /* body is advisory */ }
      throw new PushConflictError(remote, config.base_checksum);
    }

    if (res.status !== 200) {
      let message = res.body;
      try { message = JSON.parse(res.body).error || res.body; } catch { /* not JSON */ }
      throw new Error(`Push failed (${res.status}): ${message}`);
    }

    const result = JSON.parse(res.body);

    // Update config with last push time, and remember what the store now holds.
    config.last_push = new Date().toISOString();
    if (result.checksum) config.base_checksum = result.checksum;
    writeConfig(brainDir, config);

    return { ...result, local_size: tarSize };
  } finally {
    // Clean up temp file
    rmTmp(tarPath);
  }
}

/**
 * Pull from the cloud into ~/.brain/.
 *
 * @param {string} brainDir
 * @returns {Promise<{size_bytes: number, checksum: string|null}>}
 */
async function pull(brainDir) {
  const config = readConfig(brainDir);
  if (!config) throw new Error('Not logged in. Run cloud login first.');
  if (!config.brain_id) throw new Error('No brain linked. Run cloud login again.');

  const token = await getValidToken(brainDir);
  const url = `${config.api_url}/api/brains/${config.brain_id}/sync`;
  const tmpFile = mkTmp('download.tar.gz');

  try {
    const { checksum } = await downloadFile(url, tmpFile, token);
    const size = fs.statSync(tmpFile).size;

    // Extract into ~/.brain/
    unpackBrain(tmpFile, brainDir);

    // Update config, and remember which archive this brain is now based on.
    config.last_pull = new Date().toISOString();
    if (checksum) config.base_checksum = checksum;
    writeConfig(brainDir, config);

    return { size_bytes: size, checksum };
  } finally {
    rmTmp(tmpFile);
  }
}

// ---------------------------------------------------------------------------
// Versions / Restore
// ---------------------------------------------------------------------------

// Local entries a cloud restore must never touch: sync/auth infrastructure and
// _archived/, which is deliberately excluded from cloud pushes (see
// TAR_EXCLUDES) and so does not exist in the snapshot being restored.
const RESTORE_PRESERVE = new Set(['.sync', '.cloud', '.local', '.DS_Store', '_archived']);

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

    // Local safety backup of the CURRENT state (the download above already
    // succeeded, so a failure past this point can always be rolled forward).
    const { cloudDir } = resolvePaths(brainDir);
    fs.mkdirSync(cloudDir, { recursive: true });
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

    for (const entry of fs.readdirSync(brainDir)) {
      if (RESTORE_PRESERVE.has(entry)) continue;
      fs.rmSync(path.join(brainDir, entry), { recursive: true, force: true });
    }
    unpackBrain(tmpFile, brainDir);
    if (auditTrail !== null) fs.writeFileSync(auditPath, auditTrail, { mode: 0o600 });

    config.last_pull = new Date().toISOString();
    writeConfig(brainDir, config);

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
  PushConflictError,
  push,
  pull,
  listVersions,
  restoreVersion,
  status,
  readConfig,
  writeConfig,
  listBrains,
  useBrain,
  matchBrain,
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
