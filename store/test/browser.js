'use strict';

/**
 * A real browser for the Team page's tests, driven over the DevTools protocol.
 * No dependency: Chrome (or Chromium) is found on the machine, and the socket is
 * Node's own, which exists from Node 22 on. `findBrowser()` says why not when
 * either is missing, so that the tests skip instead of failing.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);

function findBrowser() {
  if (typeof WebSocket !== 'function') return { skip: 'needs Node 22 or newer' };
  const file = CANDIDATES.find((f) => fs.existsSync(f));
  return file ? { file } : { skip: 'no Chrome found (set CHROME_PATH)' };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function openBrowser(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-store-page-'));
  const chrome = spawn(file, [
    '--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--window-size=1200,1500',
    ...(process.env.CI ? ['--no-sandbox'] : []), '--user-data-dir=' + dir, 'about:blank',
  ], { stdio: 'ignore' });
  chrome.on('error', () => {}); // it shows as a browser that never opened its port
  const errors = []; // what the page threw; every test expects none
  const open = new Map();
  let socket = null;
  let n = 0;

  // A browser that dies or stops answering fails the test that asked; it never hangs it.
  const cmd = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++n;
    const slow = setTimeout(() => answer({ error: { message: 'the browser did not answer' } }), 15000);
    const answer = (d) => {
      clearTimeout(slow);
      open.delete(id);
      if (d.error) reject(new Error(`${method}: ${d.error.message}`));
      else resolve(d.result);
    };
    open.set(id, answer);
    if (socket.readyState !== WebSocket.OPEN) return answer({ error: { message: 'the browser is gone' } });
    socket.send(JSON.stringify({ id, method, params }));
  });

  async function close() {
    if (socket) socket.close();
    const running = () => chrome.pid && chrome.exitCode === null && chrome.signalCode === null;
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      if (running()) chrome.kill(signal);
      for (let i = 0; i < 50 && running(); i++) await wait(100);
    }
    // Its helper processes may still write for a moment; a left folder is no reason to fail.
    for (let i = 0; i < 30; i++) {
      try { return fs.rmSync(dir, { recursive: true, force: true }); } catch { await wait(100); }
    }
  }

  try {
    const at = path.join(dir, 'DevToolsActivePort');
    for (let i = 0; i < 200 && !(fs.existsSync(at) && fs.readFileSync(at, 'utf8').includes('\n')); i++) await wait(100);
    const port = fs.readFileSync(at, 'utf8').split('\n')[0];
    const tab = (await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(15000) })).json()).find((t) => t.type === 'page');
    socket = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error('no connection to the browser'));
      setTimeout(reject, 15000, new Error('no connection to the browser')).unref();
    });
    socket.onclose = () => { for (const answer of [...open.values()]) answer({ error: { message: 'the browser is gone' } }); };
    socket.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id) { if (open.has(d.id)) open.get(d.id)(d); } else if (d.method === 'Runtime.exceptionThrown') {
        const thrown = d.params.exceptionDetails;
        errors.push((thrown.exception && thrown.exception.description) || thrown.text);
      }
    };
    await cmd('Runtime.enable');
    await cmd('Page.enable');
  } catch (err) {
    await close();
    throw err;
  }

  /** The value of an expression in the page. */
  async function js(expression) {
    const r = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
    return r.result.value;
  }
  /** Wait until an expression holds. The page renders after its requests, so nothing here is timed. */
  async function until(expression, why) {
    for (let i = 0; i < 100; i++) {
      if (await js(expression).catch(() => false)) return;
      await wait(50);
    }
    throw new Error(`the page never came to: ${why || expression}\n---\n${await js('document.body.innerText')}`);
  }

  const seen = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
  const button = (label, within) => `[...document.querySelectorAll(${JSON.stringify((within ? within + ' ' : '') + 'button')})]` +
    `.find((b) => !b.disabled && b.offsetParent !== null && (b.getAttribute('aria-label') || b.textContent) === ${JSON.stringify(label)})`;

  return {
    errors, cmd, js, until, close,
    sees: (text) => until(seen(text), `text “${text}”`),
    shows: (text) => js(seen(text)),
    hasButton: (label, within) => js(`!!${button(label, within)}`),
    async click(label, within) {
      await until(`!!${button(label, within)}`, `button “${label}”`);
      await js(`${button(label, within)}.click()`);
    },
    /** Tick a box, choose a radio, or press anything with a label that starts with `text`. */
    async choose(text, within) {
      const label = `[...document.querySelectorAll(${JSON.stringify((within ? within + ' ' : '') + 'label')})].find((l) => l.offsetParent !== null && l.textContent.trim().startsWith(${JSON.stringify(text)}))`;
      await until(`!!${label}`, `choice “${text}”`);
      await js(`${label}.click()`);
    },
    /** Type into a field, or pick a value in a list, the way the page notices. */
    async fill(selector, value) {
      const el = `document.querySelector(${JSON.stringify(selector)})`;
      await until(`!!${el}`, selector);
      await js(`(() => { const el = ${el}; el.value = ${JSON.stringify(value)}; for (const t of ['input', 'change']) el.dispatchEvent(new Event(t, { bubbles: true })); })()`);
    },
    go: (url) => cmd('Page.navigate', { url }),
    async shot(file) {
      const r = await cmd('Page.captureScreenshot', { captureBeyondViewport: true });
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    },
  };
}

module.exports = { findBrowser, openBrowser };
