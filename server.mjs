import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(__dirname, 'dist');
const DATA_DIR = path.join(__dirname, 'data');
const SESSION_FILE = path.join(DATA_DIR, 'session.json');
const PORT = Number(process.env.PORT || 8787);

const YM_API = 'https://api.music.yandex.net';
const OAUTH = 'https://oauth.yandex.ru';
// Official public client_id/secret used by Yandex Music (device flow) - same as MarshalX/yandex-music-api
const CLIENT_ID = process.env.YM_CLIENT_ID || '23cabbbdc6cd418abb4b39c32c41195d';
const CLIENT_SECRET = process.env.YM_CLIENT_SECRET || '53bc75238f0c4d08a118e51fe9203300';
const DEVICE_NAME = 'MusicDesktop';

function ensureData() { fs.mkdirSync(DATA_DIR, { recursive: true }); }
function readSession() {
  try { return JSON.parse(fs.readFileSync(SESSION_FILE, 'utf-8')); } catch { return null; }
}
function writeSession(s) { ensureData(); fs.writeFileSync(SESSION_FILE, JSON.stringify(s, null, 2), 'utf-8'); }
function clearSession() { try { fs.unlinkSync(SESSION_FILE); } catch {} }

function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : (typeof body === 'string' ? Buffer.from(body) : Buffer.from(JSON.stringify(body)));
  res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : (Buffer.isBuffer(body) ? (headers['content-type'] || 'application/octet-stream') : 'application/json; charset=utf-8'), ...headers });
  res.end(buf);
}
function sendJson(res, status, obj) { send(res, status, obj, { 'content-type': 'application/json; charset=utf-8' }); }

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''; req.on('data', c => { data += c; if (data.length > 2e6) { req.destroy(); reject(new Error('too large')); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function requestUrl(urlStr, { method='GET', headers={}, body=null, redirect=true } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const opts = {
      method,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      headers,
    };
    const r = lib.request(opts, (resp) => {
      if (redirect && [301,302,303,307,308].includes(resp.statusCode) && resp.headers.location) {
        const next = new URL(resp.headers.location, urlStr).toString();
        resp.resume();
        requestUrl(next, { method: method === '303' ? 'GET' : method, headers, body: method === '303' ? null : body, redirect: true }).then(resolve, reject);
        return;
      }
      const chunks = [];
      resp.on('data', c => chunks.push(c));
      resp.on('end', () => resolve({ status: resp.statusCode, headers: resp.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

async function ymFetch(apiPath, { method='GET', query=null, body=null, token=null } = {}) {
  const s = readSession();
  const tok = token || s?.access_token;
  const url = new URL(apiPath, YM_API);
  if (query) for (const [k,v] of Object.entries(query)) { if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v)); }
  const headers = { 'Accept': 'application/json' };
  if (tok) headers['Authorization'] = `OAuth ${tok}`;
  let payload = null;
  if (body != null) {
    if (typeof body === 'string') { payload = Buffer.from(body); headers['content-type'] = headers['content-type'] || 'application/x-www-form-urlencoded'; }
    else { payload = Buffer.from(JSON.stringify(body)); headers['content-type'] = 'application/json'; }
  }
  const resp = await requestUrl(url.toString(), { method, headers, body: payload });
  const text = resp.body.toString('utf-8');
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: resp.status, data, headers: resp.headers };
}

function parseXmlTag(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}>([^<]+)</${tag}>`));
  return m ? m[1] : null;
}

async function getDirectLink(trackId) {
  const info = await ymFetch(`/tracks/${encodeURIComponent(trackId)}/download-info`);
  if (info.status !== 200) return { error: info.data, status: info.status };
  const list = info.data?.result || [];
  // prefer mp3 high bitrate
  const sorted = [...list].sort((a,b) => (b.bitrateInKbps||0) - (a.bitrateInKbps||0));
  const chosen = sorted.find(x => x.codec === 'mp3') || sorted[0];
  if (!chosen?.downloadInfoUrl) return { error: 'No downloadInfoUrl', status: 404 };
  // downloadInfoUrl may require auth header sometimes; try both
  let xmlResp = await requestUrl(chosen.downloadInfoUrl + (chosen.downloadInfoUrl.includes('?') ? '&' : '?') + 'format=json');
  let xml = xmlResp.body.toString('utf-8');
  let host, pathp, ts, s;
  try {
    const j = JSON.parse(xml);
    host = j.host; pathp = j.path; ts = j.ts; s = j.s;
  } catch {
    host = parseXmlTag(xml,'host'); pathp = parseXmlTag(xml,'path'); ts = parseXmlTag(xml,'ts'); s = parseXmlTag(xml,'s');
  }
  if (!host || !pathp || !ts || !s) return { error: 'Bad download info', status: 502, raw: xml.slice(0,300) };
  const sign = crypto.createHash('md5').update('XGRlBW9FXlekgbPrRHuSiA' + pathp.slice(1) + s).digest('hex');
  const direct = `https://${host}/get-mp3/${sign}/${ts}${pathp}`;
  return { url: direct, codec: chosen.codec, bitrate: chosen.bitrateInKbps };
}

async function proxyAudio(req, res, targetUrl, depth = 0) {
  if (depth > 6) return sendJson(res, 502, { error: 'Too many redirects' });
  const u = new URL(targetUrl);
  const lib = u.protocol === 'https:' ? https : http;
  const headers = {};
  if (req.headers.range) headers['Range'] = req.headers.range;
  headers['User-Agent'] = 'Mozilla/5.0';
  const opts = { method: 'GET', hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, headers };
  const r = lib.request(opts, (up) => {
    if ([301, 302, 303, 307, 308].includes(up.statusCode) && up.headers.location) {
      const next = new URL(up.headers.location, targetUrl).toString();
      up.resume();
      proxyAudio(req, res, next, depth + 1).catch(() => {
        if (!res.headersSent) sendJson(res, 502, { error: 'Redirect failed' });
        else res.destroy();
      });
      return;
    }
    const outHeaders = {
      'content-type': up.headers['content-type'] || 'audio/mpeg',
      'accept-ranges': up.headers['accept-ranges'] || 'bytes',
      'cache-control': 'private, max-age=300',
    };
    if (up.headers['content-length']) outHeaders['content-length'] = up.headers['content-length'];
    if (up.headers['content-range']) outHeaders['content-range'] = up.headers['content-range'];
    res.writeHead(up.statusCode || 200, outHeaders);
    up.pipe(res);
  });
  r.on('error', (e) => { if (!res.headersSent) sendJson(res, 502, { error: e.message }); else res.destroy(); });
  r.end();
}

function serveStatic(req, res, urlPath) {
  let p = urlPath === '/' ? '/index.html' : urlPath;
  p = decodeURIComponent(p.split('?')[0]);
  let file = path.join(DIST, p);
  if (!file.startsWith(DIST)) { send(res, 403, 'Forbidden'); return true; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(DIST, 'index.html');
  }
  if (!fs.existsSync(file)) { send(res, 404, 'Not built. Run: npm run build'); return true; }
  const ext = path.extname(file).toLowerCase();
  const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg', '.svg':'image/svg+xml', '.webp':'image/webp', '.json':'application/json', '.ico':'image/x-icon' };
  res.writeHead(200, { 'content-type': types[ext] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
  return true;
}

async function handleApi(req, res, url) {
  // AUTH
  if (req.method === 'POST' && url.pathname === '/api/auth/start') {
    const deviceId = 'desktop-' + crypto.randomBytes(5).toString('hex');
    const body = new URLSearchParams({ client_id: CLIENT_ID, device_id: deviceId, device_name: DEVICE_NAME }).toString();
    const r = await requestUrl(`${OAUTH}/device/code`, { method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body: Buffer.from(body) });
    const data = JSON.parse(r.body.toString('utf-8'));
    if (r.status !== 200) return sendJson(res, r.status, data);
    const pending = { device_code: data.device_code, user_code: data.user_code, verification_url: data.verification_url || 'https://ya.ru/device', interval: data.interval || 5, expires_in: data.expires_in || 300, started_at: Date.now() };
    writeSession({ ...(readSession()||{}), pending });
    return sendJson(res, 200, { user_code: pending.user_code, verification_url: pending.verification_url, interval: pending.interval, expires_in: pending.expires_in });
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/poll') {
    const s = readSession();
    const p = s?.pending;
    if (!p) return sendJson(res, 400, { error: 'No pending auth' });
    const body = new URLSearchParams({ grant_type:'device_code', code: p.device_code, client_id: CLIENT_ID, client_secret: CLIENT_SECRET }).toString();
    const r = await requestUrl(`${OAUTH}/token`, { method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body: Buffer.from(body) });
    const data = JSON.parse(r.body.toString('utf-8'));
    if (data.access_token) {
      writeSession({ access_token: data.access_token, refresh_token: data.refresh_token || null, expires_in: data.expires_in || null, token_type: data.token_type || 'bearer', saved_at: Date.now() });
      return sendJson(res, 200, { ok: true });
    }
    if (data.error === 'authorization_pending') return sendJson(res, 202, { status: 'pending' });
    // expired or denied
    clearSession();
    return sendJson(res, 400, { error: data.error || 'auth_failed', data });
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/token') {
    const raw = await readBody(req);
    let body; try { body = JSON.parse(raw); } catch { body = {}; }
    const token = (body.token || '').trim();
    if (!token) return sendJson(res, 400, { error: 'Token required' });
    // verify
    const me = await ymFetch('/account/status', { token });
    if (me.status !== 200) return sendJson(res, 401, { error: 'Invalid token', detail: me.data });
    writeSession({ access_token: token, token_type: 'manual', saved_at: Date.now() });
    return sendJson(res, 200, { ok: true, account: me.data?.result?.account || null });
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
    clearSession(); return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/auth/status') {
    const s = readSession();
    if (!s?.access_token) return sendJson(res, 200, { authorized: false });
    const me = await ymFetch('/account/status');
    if (me.status === 200) return sendJson(res, 200, { authorized: true, account: me.data?.result?.account || null, plus: me.data?.result?.plus || null });
    if (me.status === 401) { clearSession(); return sendJson(res, 200, { authorized: false, expired: true }); }
    return sendJson(res, 200, { authorized: true, account: null, warn: me.status });
  }

  // PROXY to Yandex Music API (GET/POST)
  if (url.pathname.startsWith('/api/ym/')) {
    const s = readSession();
    if (!s?.access_token) return sendJson(res, 401, { error: 'Not authorized' });
    const ymPath = url.pathname.replace('/api/ym', '');
    const method = req.method.toUpperCase();
    let body = null;
    if (method !== 'GET' && method !== 'HEAD') {
      const raw = await readBody(req);
      const ct = (req.headers['content-type'] || '');
      if (ct.includes('application/json')) { try { body = JSON.parse(raw || '{}'); } catch { body = raw; } }
      else body = raw;
    }
    const q = {};
    for (const [k,v] of url.searchParams.entries()) q[k]=v;
    const r = await ymFetch(ymPath, { method, query: q, body });
    return sendJson(res, r.status, r.data);
  }

  // DIRECT LINK for a track
  if (req.method === 'GET' && url.pathname.startsWith('/api/track/')) {
    const m = url.pathname.match(/^\/api\/track\/(\d+)\/direct$/);
    if (!m) return sendJson(res, 404, { error: 'Not found' });
    const s = readSession();
    if (!s?.access_token) return sendJson(res, 401, { error: 'Not authorized' });
    try {
      const r = await getDirectLink(m[1]);
      if (r.error) return sendJson(res, r.status || 502, r);
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 502, { error: e.message });
    }
  }

  // AUDIO PROXY (redirects to resolved direct url, streams bytes)
  if (req.method === 'GET' && url.pathname.startsWith('/api/audio/')) {
    const m = url.pathname.match(/^\/api\/audio\/(\d+)$/);
    if (!m) return sendJson(res, 404, { error: 'Not found' });
    const s = readSession();
    if (!s?.access_token) return sendJson(res, 401, { error: 'Not authorized' });
    try {
      const r = await getDirectLink(m[1]);
      if (r.error || !r.url) return sendJson(res, r.status || 502, r || { error: 'No url' });
      return await proxyAudio(req, res, r.url);
    } catch (e) {
      if (!res.headersSent) return sendJson(res, 502, { error: e.message });
      res.destroy(); return;
    }
  }

  return sendJson(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, 500, { error: e.message });
    else try { res.destroy(); } catch {}
  }
});

import { exec } from 'node:child_process';
function openBrowser(url) {
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : (process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`);
  exec(cmd, () => {});
}

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.log(`Port ${PORT} already in use. Opening existing app...`);
    openBrowser(`http://localhost:${PORT}`);
    process.exit(0);
  }
  console.error(e);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  const url = `http://localhost:${PORT}`;
  console.log(`Yandex Music Desktop running at ${url}`);
  if (process.env.NODE_ENV !== 'production') {
    openBrowser(url);
  }
});
  openBrowser(url);
});
