// Test kit of this release: isolated Chrome + published server + fixture site. See README.md next to this file.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export const KIT = '/tmp/bea-v';
export const EVIDENCE = path.resolve(import.meta.dirname, '../evidence');
const CHROME = `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
export const SERVER = process.env.BEA_SERVER ?? `${KIT}/pkg060/package/packages/server/bin/mcp.js`;
export const SERVER_051 = `${KIT}/pkg051/package/packages/server/bin/mcp.js`;
export const EXT = process.env.BEA_EXT ?? `${KIT}/ext050`;
export const EXT_042 = `${KIT}/src-042/packages/extension/release`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const children = new Set();
process.on('exit', () => children.forEach((c) => c.kill('SIGKILL')));
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(1));

function port(n) {
  if (!Number.isInteger(n) || n < 18700 || n > 18999) throw new Error(`port ${n} is outside 18700-18999`);
  return n;
}

/** Write one evidence file: evidence/<check>/r1/<name>. Objects become JSON. */
export function save(check, name, data, round = Number(process.env.BEA_ROUND ?? 1)) {
  const dir = path.join(EVIDENCE, check, `r${round}`);
  fs.mkdirSync(dir, { recursive: true });
  const body = Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  fs.writeFileSync(path.join(dir, name), body);
  return path.join(dir, name);
}

/** A group's own HOME / TMPDIR / npm cache. fresh:true deletes it first. */
export function home(group, { fresh = false } = {}) {
  const dir = `${KIT}/groups/${group}`;
  if (fresh) fs.rmSync(dir, { recursive: true, force: true });
  for (const d of ['home', 'tmp', 'npm', 'work']) fs.mkdirSync(`${dir}/${d}`, { recursive: true });
  return dir;
}

function cleanEnv(dir, extra = {}) {
  const env = {
    PATH: process.env.PATH,
    LANG: 'en_US.UTF-8',
    HOME: `${dir}/home`,
    TMPDIR: `${dir}/tmp`,
    npm_config_cache: `${dir}/npm`,
  };
  return { ...env, ...extra };
}

/** Start a server process. http:true serves /mcp; otherwise use the returned stdio client. */
export async function startServer(group, p, { http: useHttp = true, args = [], env = {}, bin = SERVER, command } = {}) {
  port(p);
  if (args.includes('--port')) throw new Error('pass the port as the second argument');
  const dir = home(group);
  const argv = [...(useHttp ? ['--http'] : []), '--port', String(p), ...args];
  const [cmd, pre] = command ? [command[0], command.slice(1)] : [process.execPath, [bin]];
  const child = spawn(cmd, [...pre, ...argv], {
    env: cleanEnv(dir, env),
    cwd: `${dir}/work`,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.add(child);
  if (useHttp) child.stdin.end();
  const s = { child, port: p, log: '', exited: new Promise((r) => child.on('exit', (code, sig) => r({ code, sig }))) };
  child.stderr.on('data', (d) => (s.log += d));
  if (!useHttp) s.mcp = lineClient(child);
  s.stop = (sig = 'SIGTERM') => (child.kill(sig), s.exited);
  for (let i = 0; i < 600 && !/MCP ready/.test(s.log); i++) {
    if (child.exitCode !== null) break;
    await sleep(100);
  }
  return s;
}

function lineClient(child) {
  let buf = '';
  let n = 0;
  const wait = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      const m = JSON.parse(buf.slice(0, i));
      wait.get(m.id)?.(m);
    }
  });
  const send = (o) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
  const request = (method, params) => new Promise((r) => (wait.set(++n, r), send({ id: n, method, params })));
  return clientOf(request, (method, params) => send({ method, params }));
}

function clientOf(request, notify) {
  return {
    request,
    notify,
    async init() {
      const r = await request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'verify', version: '1' },
      });
      await notify('notifications/initialized');
      return r;
    },
    /** Call a tool. Returns {isError, text, content, raw}; raw is the full JSON-RPC answer (use it as evidence). */
    async call(name, args = {}) {
      const raw = await request('tools/call', { name, arguments: args });
      const content = raw.result?.content ?? [];
      return {
        isError: !!raw.error || !!raw.result?.isError,
        text:
          content
            .filter((c) => c.type === 'text')
            .map((c) => c.text)
            .join('\n') ||
          raw.error?.message ||
          '',
        content,
        raw,
      };
    },
  };
}

/** One MCP session over HTTP. Each call to mcpHttp() + init() is a separate agent session. */
export function mcpHttp(p, { token, headers = {} } = {}) {
  port(p);
  let n = 0;
  const c = { sessionId: undefined, last: undefined };
  const post = async (body, signal) => {
    const res = await fetch(`http://localhost:${p}/mcp`, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(c.sessionId ? { 'mcp-session-id': c.sessionId } : {}),
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...body }),
    });
    const text = await res.text();
    c.last = { status: res.status, headers: Object.fromEntries(res.headers), text };
    c.sessionId ??= res.headers.get('mcp-session-id') ?? undefined;
    if (body.id === undefined) return undefined;
    const msgs = text.startsWith('{')
      ? [JSON.parse(text)]
      : [...text.matchAll(/^data: (.+)$/gm)].map((m) => JSON.parse(m[1]));
    return msgs.find((m) => m.id === body.id) ?? { error: { message: `HTTP ${res.status}: ${text}` } };
  };
  Object.assign(
    c,
    clientOf(
      (method, params, signal) => post({ id: ++n, method, params }, signal),
      (method, params) => post({ method, params }),
    ),
  );
  c.end = () =>
    fetch(`http://localhost:${p}/mcp`, {
      method: 'DELETE',
      headers: { 'mcp-session-id': c.sessionId, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  return c;
}

/** Raw CDP connection to one target. */
async function cdp(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let n = 0;
  const wait = new Map();
  const events = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) wait.get(m.id)?.(m);
    else events.push(m);
  };
  ws.onclose = () => wait.forEach((r) => r({ error: { message: 'target closed' } }));
  const send = (method, params = {}) =>
    new Promise((r, j) => {
      wait.set(++n, (m) => (m.error ? j(new Error(`${method}: ${m.error.message}`)) : r(m.result)));
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  return { send, events, close: () => ws.close() };
}

/**
 * Launch an empty Chrome with the extension. serverPort is where the default address
 * (localhost:8765) is redirected, so Enable can never reach the owner's real server.
 */
export async function startChrome(
  group,
  { cdpPort, serverPort, ext = EXT, headed = false, args = [], url = 'about:blank' },
) {
  port(cdpPort);
  port(serverPort);
  const dir = home(group);
  const map = ['localhost', '127.0.0.1', '[::1]'].map((h) => `MAP ${h}:8765 127.0.0.1:${serverPort}`).join(',');
  // The server binds "localhost" (::1 on this Mac), so the redirect must land there.
  const rules = map.replaceAll(`127.0.0.1:${serverPort}`, `localhost:${serverPort}`);
  const child = spawn(
    CHROME,
    [
      ...(headed ? [] : ['--headless=new']),
      `--user-data-dir=${dir}/profile`,
      `--remote-debugging-port=${cdpPort}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--use-mock-keychain',
      '--password-store=basic',
      '--disable-sync',
      '--window-size=1280,900',
      `--load-extension=${ext}`,
      `--disable-extensions-except=${ext}`,
      `--host-resolver-rules=${rules}`,
      ...args,
      url,
    ],
    { env: { ...process.env, TMPDIR: `${dir}/tmp` }, stdio: 'ignore' },
  );
  children.add(child);
  const base = `http://127.0.0.1:${cdpPort}`;
  const targets = async () => (await fetch(`${base}/json`)).json();
  let sw;
  for (let i = 0; i < 100 && !sw; i++) {
    await sleep(200);
    sw = await targets().then(
      (t) => t.find((x) => x.url.endsWith('/service-worker.js')),
      () => undefined,
    );
  }
  if (!sw) throw new Error('the extension did not start');
  const extId = sw.url.split('/')[2];
  const page = async (target) => {
    const c = await cdp(target.webSocketDebuggerUrl);
    const p = {
      id: target.id,
      ...c,
      /** Evaluate in the page as the user's eyes; awaits promises. */
      async eval(expression) {
        const r = await c.send('Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      },
      /** Real mouse click at the middle of a CSS selector. */
      async click(selector) {
        const [x, y] = await p.eval(
          `(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`,
        );
        for (const type of ['mousePressed', 'mouseReleased'])
          await c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      },
      /** Click a field, select all, type over it, leave the field. */
      async fill(selector, text) {
        await p.click(selector);
        await p.eval(`document.querySelector(${JSON.stringify(selector)}).select()`);
        if (text) await c.send('Input.insertText', { text });
        else await p.key('Backspace');
        await p.key('Tab');
      },
      async key(key, modifiers = 0) {
        const code = { Tab: 9, Enter: 13, Escape: 27, Backspace: 8, ' ': 32, ArrowDown: 40, ArrowUp: 38 }[key];
        const text = key === 'Enter' ? '\r' : key === ' ' ? ' ' : undefined;
        const k = { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: code, modifiers };
        await c.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...k });
        await c.send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
      },
      async shot() {
        return Buffer.from((await c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
      },
      goto: async (u) => (await c.send('Page.navigate', { url: u }), sleep(700)),
      activate: () => fetch(`${base}/json/activate/${target.id}`),
      closeTab: () => fetch(`${base}/json/close/${target.id}`),
    };
    return p;
  };
  const b = {
    child,
    extId,
    targets,
    /** Attach to an open target by URL part (pages, iframes, service_worker). */
    attach: async (part) => {
      for (let i = 0; i < 50; i++) {
        const t = (await targets()).find((x) => x.url.includes(part) && x.webSocketDebuggerUrl);
        const p = t && (await page(t));
        // a service worker is listed before its global scope is ready
        if (p && (!part.includes('service-worker') || (await p.eval(`typeof chrome`)) === 'object')) return p;
        p?.close();
        await sleep(100);
      }
      throw new Error(`no target ${part}`);
    },
    /** Open a tab the way the user would (it becomes the active tab). */
    open: async (u) => {
      const p = await page(await (await fetch(`${base}/json/new?${encodeURI(u)}`, { method: 'PUT' })).json());
      await sleep(700);
      return p;
    },
    /** The popup page in a tab. Close it afterwards: while open it is the active tab. */
    popup: async () => {
      const p = await b.open(`chrome-extension://${extId}/popup.html`);
      for (let i = 0; i < 50 && !(await p.eval(`!!document.querySelector('#status')?.innerText`)); i++)
        await sleep(100);
      return p;
    },
    sidepanel: () => b.open(`chrome-extension://${extId}/sidepanel.html`),
    /** Fill the popup and switch the extension on; returns the status text. */
    async enable({ url = `ws://localhost:${serverPort}`, token = '', background } = {}) {
      const p = await b.popup();
      await p.fill('#server-url', url);
      await p.fill('#ext-token', token);
      if (!(await p.eval(`document.querySelector('#enabled').checked`))) await p.click('label[for=enabled]');
      // after the switch: the toggle is greyed out while the agent is off (D115)
      for (let i = 0; i < 20 && (await p.eval(`document.querySelector('#background-tabs').disabled`)); i++)
        await sleep(100);
      if (
        background !== undefined &&
        (await p.eval(`document.querySelector('#background-tabs').checked`)) !== background
      )
        await p.click('label[for=background-tabs]');
      await sleep(1500);
      const status = await p.eval(`document.querySelector('#status').innerText`);
      await p.closeTab();
      await sleep(300);
      return status;
    },
    async disable() {
      const p = await b.popup();
      if (await p.eval(`document.querySelector('#enabled').checked`)) await p.click('label[for=enabled]');
      await sleep(300);
      await p.closeTab();
    },
    /** Everything the extension stored, for reading only. Never seed data this way. */
    async storage() {
      const sw = await b.attach('/service-worker.js');
      return sw.eval(
        `Promise.all([chrome.storage.local.get(),chrome.storage.session.get()]).then(([local,session])=>({local,session}))`,
      );
    },
    async stop() {
      const gone = new Promise((r) => child.on('exit', r));
      const v = await (await fetch(`${base}/json/version`)).json();
      (await cdp(v.webSocketDebuggerUrl)).send('Browser.close').catch(() => {});
      await Promise.race([gone, sleep(5000)]);
      child.kill('SIGKILL');
    },
  };
  return b;
}

/**
 * Fixture site: serves files of `dir` (extra routes in `routes`: {'/x': (req,res,body)=>...}) and records
 * every request in .requests. Built in: /submit (any method, records body, ?ms= delay, ?to= redirect),
 * /upload (raw or multipart; records sha256 per file), /slow?ms=, /status/<code>, /redirect?to=, /hang.
 */
export async function startSite(p, dir, routes = {}) {
  port(p);
  const site = {
    requests: [],
    url: `http://localhost:${p}`,
    count: (part) => site.requests.filter((r) => r.url.includes(part)).length,
  };
  const html = (res, body, code = 200) => (
    res.writeHead(code, { 'content-type': 'text/html; charset=utf-8' }),
    res.end(body)
  );
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const u = new URL(req.url, site.url);
    const rec = {
      at: new Date().toISOString(),
      method: req.method,
      url: req.url,
      host: req.headers.host,
      origin: req.headers.origin,
      bytes: body.length,
      body: body.length < 20000 ? body.toString() : undefined,
    };
    site.requests.push(rec);
    const wait = Number(u.searchParams.get('ms') ?? 0);
    if (wait) await sleep(wait);
    if (routes[u.pathname]) return routes[u.pathname](req, res, body);
    if (u.pathname === '/hang') return;
    if (u.pathname === '/upload') {
      const form = await new Response(body, { headers: { 'content-type': req.headers['content-type'] ?? '' } })
        .formData()
        .catch(() => null);
      rec.body = undefined;
      rec.files = form
        ? await Promise.all(
            [...form.entries()]
              .filter(([, v]) => typeof v !== 'string')
              .map(async ([field, f]) => ({
                field,
                name: f.name,
                size: f.size,
                sha256: createHash('sha256')
                  .update(Buffer.from(await f.arrayBuffer()))
                  .digest('hex'),
              })),
          )
        : [{ size: body.length, sha256: createHash('sha256').update(body).digest('hex') }];
      return html(res, '<title>VT uploaded</title><h1>Đã nhận tệp</h1>');
    }
    if (u.pathname === '/redirect') return (res.writeHead(302, { location: u.searchParams.get('to') }), res.end());
    if (u.pathname.startsWith('/status/'))
      return html(
        res,
        `<title>VT ${u.pathname}</title><h1>Lỗi ${u.pathname.slice(8)}</h1>`,
        Number(u.pathname.slice(8)),
      );
    if (u.pathname === '/slow') return html(res, '<title>VT slow</title><h1>Trang chậm</h1>');
    if (u.pathname === '/submit') {
      const to = u.searchParams.get('to');
      return to
        ? (res.writeHead(303, { location: to }), res.end())
        : html(res, '<title>VT saved</title><h1>Đã lưu đơn hàng</h1>');
    }
    const file = path.join(dir, path.normalize(decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname)));
    if (!file.startsWith(path.resolve(dir)) || !fs.existsSync(file) || !fs.statSync(file).isFile())
      return html(res, '<title>VT 404</title><h1>Không tìm thấy</h1>', 404);
    const type =
      {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css',
        '.png': 'image/png',
        '.json': 'application/json',
      }[path.extname(file)] ?? 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    res.end(fs.readFileSync(file));
  });
  await new Promise((r, j) => server.once('error', j).listen(p, r));
  site.stop = () => (server.closeAllConnections(), new Promise((r) => server.close(r)));
  return site;
}

/** Connections to the owner's port 8765. Must never include one of our processes. */
export function realPort() {
  try {
    return execFileSync('/usr/sbin/lsof', ['-nP', '-iTCP:8765', '-Fpc'], { encoding: 'utf8' });
  } catch {
    return '';
  }
}
