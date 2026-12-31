import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* Drives a headless Chrome or Edge through the DevTools protocol, without extra packages */
const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
];
export const sleep = ms => new Promise(r => setTimeout(r, ms));

/* Helpers that run inside the page */
function pageHelpers() {
  const text = el => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  const top = () => [...document.querySelectorAll('#popmenu')].pop() || [...document.querySelectorAll('.modal')].pop() || document.querySelector('#drawer') || document;
  const scope = s => (s === 'all' ? document : s ? document.querySelector(s) : top());
  const all = (sel, s) => [...(scope(s)?.querySelectorAll(sel) || [])];
  const CLICKABLE = 'button, a, .mi, .it, .who, .me, tr, .card, [role=button], summary';
  window.T = {
    downloads: [],
    find(label, s, sel = CLICKABLE) {
      const list = all(sel, s);
      return list.find(e => text(e) === label || e.getAttribute('aria-label') === label)
        || list.find(e => text(e).startsWith(label))
        || list.find(e => text(e).includes(label) || (e.getAttribute('aria-label') || '').includes(label));
    },
    click(label, s, sel) {
      const el = T.find(label, s, sel);
      if (!el) return false;
      if (el.disabled) return false;
      el.click();
      return true;
    },
    css(sel, s) {
      const el = all(sel, s)[0];
      if (!el) return false;
      el.click();
      return true;
    },
    field(label, s) {
      const byAria = all('input, select, textarea', s).find(e => e.getAttribute('aria-label') === label || e.placeholder === label);
      if (byAria) return byAria;
      const f = all('label.fld', s).find(l => text(l.querySelector('.lab') || l).startsWith(label));
      return f && f.querySelector('input, select, textarea');
    },
    fill(label, value, s) {
      const el = label.startsWith('#') ? document.querySelector(label) : T.field(label, s);
      if (!el) return false;
      if (el.tagName === 'SELECT') {
        const o = [...el.options].find(o => o.value === value) || [...el.options].find(o => o.text.startsWith(value));
        if (!o) return false;
        value = o.value;
      }
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    },
    has(t, s) { const el = s ? scope(s) : document.body; return Boolean(el && text(el).includes(t)); },
    dump() { return text(scope() === document ? document.body : scope()).slice(0, 700) + ' || ' + text(document.querySelector('#toasts') || document.createElement('i')); },
  };
  const blobs = new Map();
  const make = URL.createObjectURL;
  URL.createObjectURL = b => { const u = make(b); blobs.set(u, b); return u; };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download) return click.call(this);
    const blob = blobs.get(this.href);
    const d = { name: this.download, size: blob.size, blob };
    blob.slice(0, 8).text().then(h => { d.head = h; T.downloads.push(d); });
  };
  window.T.upload = async (name, content) => {
    const file = new File([content], name);
    const dt = new DataTransfer();
    dt.items.add(file);
    const input = document.querySelector('#fileIn');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
}

export async function launch() {
  const exe = CANDIDATES.find(c => c && fs.existsSync(c));
  if (!exe) throw new Error('Chrome or Edge was not found. Set CHROME_PATH.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ileads-chrome-'));
  const proc = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--disable-gpu',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: 'ignore' });
  const portFile = path.join(dir, 'DevToolsActivePort');
  let info = '';
  for (let i = 0; i < 100 && !info.includes('\n'); i++) {
    await sleep(100);
    try { info = fs.readFileSync(portFile, 'utf8'); } catch { /* not yet */ }
  }
  const [port, wsPath] = info.trim().split('\n');
  const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const waiting = new Map();
  const listeners = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w.rej(new Error(m.error.message)); else w.res(m.result);
    } else listeners.forEach(l => l(m));
  };
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    waiting.set(++seq, { res, rej });
    ws.send(JSON.stringify({ id: seq, method, params, sessionId }));
  });

  const errors = [];
  const expected = [];

  async function page(name, base, width = 1360) {
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cmd = (m, p) => send(m, p, sessionId);
    const note = msg => { if (!expected.some(x => x.test(msg))) errors.push(`[${name}] ${msg}`); };
    let intercept = null;
    listeners.push(m => {
      if (m.sessionId !== sessionId) return;
      const p = m.params;
      if (m.method === 'Runtime.exceptionThrown') note('exception: ' + (p.exceptionDetails.exception?.description || p.exceptionDetails.text));
      if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(p.type)) note('console: ' + p.args.map(a => a.value ?? a.description).join(' '));
      if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(p.entry.level)) note(`log: ${p.entry.text} ${p.entry.url || ''}`);
      if (m.method === 'Fetch.requestPaused') {
        const r = intercept(p.request.url);
        cmd('Fetch.fulfillRequest', {
          requestId: p.requestId, responseCode: r.status || 200,
          responseHeaders: [{ name: 'Content-Type', value: r.type || 'text/csv' }, { name: 'Access-Control-Allow-Origin', value: '*' }, ...(r.headers || [])],
          body: Buffer.from(r.body || '').toString('base64'),
        });
      }
    });
    await cmd('Runtime.enable');
    await cmd('Log.enable');
    await cmd('Page.enable');
    await cmd('Network.enable');
    await cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(${pageHelpers})()` });
    const size = w => cmd('Emulation.setDeviceMetricsOverride', { width: w, height: w < 600 ? 844 : 860, deviceScaleFactor: 1, mobile: w < 600 });
    await size(width);

    const js = async (fn, ...args) => {
      const r = await cmd('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const until = async (what, fn, args = [], ms = 6000) => {
      const end = Date.now() + ms;
      let last;
      while (Date.now() < end) {
        try { const v = await js(fn, ...args); if (v) return v; } catch (e) { last = e; }
        await sleep(60);
      }
      throw new Error(`[${name}] timed out: ${what}${last ? ' (' + last.message + ')' : ''}\n   page: ${await js(() => T.dump()).catch(() => '?')}`);
    };
    const P = {
      cmd, js, until, size,
      open: async hash => { await cmd('Page.navigate', { url: base + '/' + (hash || '') }); await sleep(300); },
      go: async hash => { await js(h => { location.hash = '#' + h; }, hash); await sleep(150); },
      click: async (label, s = '', sel) => { await until(`click "${label}"`, (l, s, sel) => T.click(l, s, sel || undefined), [label, s, sel || '']); await sleep(80); },
      css: async (sel, s = '') => { await until(`click ${sel}`, (sel, s) => T.css(sel, s), [sel, s]); await sleep(80); },
      fill: async (label, value, s = '') => { await until(`fill "${label}"`, (l, v, s) => T.fill(l, v, s), [label, String(value), s]); await sleep(40); },
      see: (t, s = '', ms) => until(`see "${t}"`, (t, s) => T.has(t, s), [t, s], ms),
      gone: (sel, ms) => until(`${sel} gone`, sel => !document.querySelector(sel), [sel], ms),
      toast: t => until(`toast "${t}"`, t => T.has(t, '#toasts'), [t]),
      esc: async () => { await js(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))); await sleep(60); },
      data: () => js(() => fetch('/api/bootstrap').then(r => r.json())),
      api: (method, url, body = {}) => js((method, url, body) => fetch('/api' + url, {
        method, headers: { 'content-type': 'application/json', 'x-request-id': crypto.randomUUID(), 'x-rev': '1' }, body: JSON.stringify(body),
      }).then(r => r.json()), method, url, body),
      sync: async () => { await js(() => document.dispatchEvent(new Event('visibilitychange'))); await sleep(300); },
      login: async (email, pass) => {
        await P.fill('Email', email, '#loginbox');
        await P.fill('Password', pass, '#loginbox');
        await P.click('Sign in', '#loginbox');
      },
      logout: async () => { await P.css('.me', '#top'); await P.click('Sign out'); await P.see('Enter your email and password'); },
      intercept: async (patterns, fn) => { intercept = fn; await cmd('Fetch.enable', { patterns: patterns.map(urlPattern => ({ urlPattern })) }); },
      offline: off => cmd('Network.emulateNetworkConditions', { offline: off, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }),
      shot: async file => fs.writeFileSync(file, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).data, 'base64')),
      close: () => send('Target.disposeBrowserContext', { browserContextId }),
    };
    return P;
  }

  return {
    page, errors, expected,
    async close() {
      await send('Browser.close').catch(() => {});
      await sleep(500);
      proc.kill();
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left for the system */ }
    },
  };
}
