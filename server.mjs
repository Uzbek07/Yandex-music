import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(__dirname, 'dist');
const DATA_DIR = path.join(__dirname, 'data');
const SESSION_FILE = path.join(DATA_DIR, 'session.json'); // legacy (unused for per-user auth)
const PORT = Number(process.env.PORT || 8787);

const YM_API = 'https://api.music.yandex.net';
const OAUTH = 'https://oauth.yandex.ru';
// Official public client_id/secret used by Yandex Music (device flow) - same as MarshalX/yandex-music-api
// Keep these dedicated to device flow so a custom OAuth app's env vars never break it.
const DEVICE_CLIENT_ID = '23cabbbdc6cd418abb4b39c32c41195d';
const DEVICE_CLIENT_SECRET = '53bc75238f0c4d08a118e51fe9203300';
const CLIENT_ID = process.env.YM_CLIENT_ID || DEVICE_CLIENT_ID;
const CLIENT_SECRET = process.env.YM_CLIENT_SECRET || DEVICE_CLIENT_SECRET;
const DEVICE_NAME = 'MusicDesktop';
// Optional. Leave empty to use scopes configured in Yandex OAuth app (avoids invalid_scope).
// Example: YM_OAUTH_SCOPES="login:info login:email"
const OAUTH_SCOPES = (process.env.YM_OAUTH_SCOPES || '').trim();
// Default to device flow: works with the built-in Yandex Music client (no custom OAuth app / redirect URI needed)
// and grants full Music API access. Redirect OAuth is opt-in only (YM_FORCE_OAUTH=1) because custom OAuth apps
// usually cannot access the Yandex Music API even when Yandex login succeeds.
const AUTH_MODE = (process.env.YM_FORCE_OAUTH === '1' || process.env.YM_FORCE_OAUTH === 'true') ? 'oauth' : 'device';

// Per-user sessions. Each browser gets its own Yandex account session.
// In-memory cache for speed + signed auth cookie for persistence across Render restarts/sleep.
const sessions = new Map(); // sid -> { access_token, refresh_token?, token_type?, saved_at?, account?, pending? }
const SID_COOKIE = 'ym_sid';
const AUTH_COOKIE = 'ym_auth';
const SID_MAX_AGE = 60 * 60 * 24 * 365 * 5; // 5 years
const SESSION_SECRET = process.env.SESSION_SECRET || process.env.YM_SESSION_SECRET || CLIENT_SECRET || 'ym-local-session-secret';

// Simple in-memory usage stats (resets on restart/redeploy).
const stats = {
  startedAt: Date.now(),
  totalRequests: 0,
  apiRequests: 0,
  audioRequests: 0,
  authLogins: 0,
  uniqueSidsTotal: new Set(),
  uniqueSidsToday: new Set(),
  uniqueSidsTodayDate: '',
  lastSeenBySid: new Map(), // sid -> ts
  ipHitsToday: new Map(), // ip -> count
  ipHitsTodayDate: '',
};

function getClientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (typeof xf === 'string' && xf.trim()) return xf.split(',')[0].trim();
  const xr = req.headers['x-real-ip'];
  if (typeof xr === 'string' && xr.trim()) return xr.trim();
  return req.socket?.remoteAddress || 'unknown';
}

function rollStatsDay() {
  const day = new Date().toISOString().slice(0, 10);
  if (stats.uniqueSidsTodayDate !== day) {
    stats.uniqueSidsTodayDate = day;
    stats.uniqueSidsToday = new Set();
  }
  if (stats.ipHitsTodayDate !== day) {
    stats.ipHitsTodayDate = day;
    stats.ipHitsToday = new Map();
  }
}

function trackStats(req, url) {
  rollStatsDay();
  stats.totalRequests += 1;
  if (url.pathname.startsWith('/api/')) stats.apiRequests += 1;
  if (url.pathname.startsWith('/api/audio/')) stats.audioRequests += 1;

  const ip = getClientIp(req);
  if (stats.ipHitsToday.has(ip) || stats.ipHitsToday.size < MAX_STATS_ENTRIES) stats.ipHitsToday.set(ip, (stats.ipHitsToday.get(ip) || 0) + 1);

  const sid = getSid(req);
  if (sid && (stats.uniqueSidsTotal.has(sid) || stats.uniqueSidsTotal.size < MAX_STATS_ENTRIES)) {
    stats.uniqueSidsTotal.add(sid);
    stats.uniqueSidsToday.add(sid);
    stats.lastSeenBySid.set(sid, Date.now());
  }
}

function getStatsSnapshot() {
  rollStatsDay();
  const now = Date.now();
  const activeWindowMs = 5 * 60 * 1000;
  let activeSids5m = 0;
  for (const ts of stats.lastSeenBySid.values()) {
    if (now - ts <= activeWindowMs) activeSids5m += 1;
  }
  let authorizedSessions = 0;
  for (const s of sessions.values()) {
    if (s?.access_token) authorizedSessions += 1;
  }
  return {
    ok: true,
    startedAt: new Date(stats.startedAt).toISOString(),
    uptimeSec: Math.floor((now - stats.startedAt) / 1000),
    requests: {
      total: stats.totalRequests,
      api: stats.apiRequests,
      audio: stats.audioRequests,
    },
    users: {
      activeSidsLast5m: activeSids5m,
      uniqueSidsToday: stats.uniqueSidsToday.size,
      uniqueSidsTotalSinceStart: stats.uniqueSidsTotal.size,
      authorizedSessionsCurrent: authorizedSessions,
      sessionsCurrent: sessions.size,
      uniqueIpsToday: stats.ipHitsToday.size,
    },
    note: 'In-memory stats. They reset on Render restart/redeploy. "Users" are browser sessions (sid), not exact unique humans.',
  };
}

function ensureData() { fs.mkdirSync(DATA_DIR, { recursive: true }); }

// Returns null instead of throwing on malformed %-encoding.
function safeDecode(v) {
  try { return decodeURIComponent(v); } catch { return null; }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers?.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = safeDecode(v) ?? v;
  }
  return out;
}

function getSid(req) {
  if (req.ymSid) return req.ymSid; // created earlier while handling this same request
  const cookies = parseCookies(req);
  const sid = cookies[SID_COOKIE];
  if (sid && sessions.has(sid)) return sid;
  // allow unknown-but-valid sid (will be created on write) so cookie can be reused
  if (sid && /^[a-zA-Z0-9_-]{16,128}$/.test(sid)) return sid;
  return null;
}

function appendSetCookie(res, value) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) { res.setHeader('Set-Cookie', value); return; }
  if (Array.isArray(prev)) { res.setHeader('Set-Cookie', [...prev, value]); return; }
  res.setHeader('Set-Cookie', [prev, value]);
}

function cookieSecure() {
  return process.env.NODE_ENV === 'production' ? '; Secure' : '';
}

function setSidCookie(res, sid) {
  appendSetCookie(res, `${SID_COOKIE}=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SID_MAX_AGE}${cookieSecure()}`);
}

function clearSidCookie(res) {
  appendSetCookie(res, `${SID_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cookieSecure()}`);
}

function b64urlEncode(buf) { return Buffer.from(buf).toString('base64url'); }
function b64urlDecode(str) { return Buffer.from(str, 'base64url'); }

function signSessionPayload(payloadB64) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
}

function encodeAuthCookie(session) {
  const payload = {
    access_token: session?.access_token || '',
    refresh_token: session?.refresh_token || null,
    token_type: session?.token_type || 'bearer',
    saved_at: session?.saved_at || Date.now(),
  };
  if (!payload.access_token) return '';
  const payloadB64 = b64urlEncode(JSON.stringify(payload));
  const sig = signSessionPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

function decodeAuthCookie(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  let expected;
  try { expected = signSessionPayload(payloadB64); } catch { return null; }
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  } catch { return null; }
  try {
    const data = JSON.parse(b64urlDecode(payloadB64).toString('utf-8'));
    if (!data?.access_token || typeof data.access_token !== 'string') return null;
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token || null,
      token_type: data.token_type || 'bearer',
      saved_at: data.saved_at || Date.now(),
    };
  } catch { return null; }
}

function setAuthCookie(res, session) {
  const value = encodeAuthCookie(session);
  if (!value) { clearAuthCookie(res); return; }
  appendSetCookie(res, `${AUTH_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SID_MAX_AGE}${cookieSecure()}`);
}

function clearAuthCookie(res) {
  appendSetCookie(res, `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cookieSecure()}`);
}

function getPublicBaseUrl(req) {
  const envBase = (process.env.PUBLIC_BASE_URL || process.env.YM_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (envBase) return envBase;
  const proto = (req.headers['x-forwarded-proto'] || 'http').toString().split(',')[0].trim() || 'http';
  const host = (req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).toString().split(',')[0].trim();
  return `${proto}://${host}`;
}

function getRedirectUri(req) {
  const explicit = (process.env.YM_REDIRECT_URI || '').trim();
  if (explicit) return explicit;
  return `${getPublicBaseUrl(req)}/api/auth/yandex/callback`;
}

function setOauthStateCookie(res, state) {
  appendSetCookie(res, `ym_oauth_state=${encodeURIComponent(state)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${cookieSecure()}`);
}
function clearOauthStateCookie(res) {
  appendSetCookie(res, `ym_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cookieSecure()}`);
}
function readOauthStateCookie(req) {
  const cookies = parseCookies(req);
  return cookies['ym_oauth_state'] || '';
}

function setDeviceFallbackCookie(res) {
  appendSetCookie(res, `ym_auth_fallback=device; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${cookieSecure()}`);
}
function hasDeviceFallback(req) {
  return parseCookies(req)['ym_auth_fallback'] === 'device';
}

function readAuthCookie(req) {
  const cookies = parseCookies(req);
  return decodeAuthCookie(cookies[AUTH_COOKIE] || '');
}

function ensureSid(req, res) {
  let sid = getSid(req);
  // No empty record here: memory is only used once there is something to store (writeSession).
  if (sid) {
    setSidCookie(res, sid);
    return sid;
  }
  sid = crypto.randomBytes(24).toString('base64url');
  req.ymSid = sid;
  setSidCookie(res, sid);
  return sid;
}

function readSession(req) {
  const sid = getSid(req);
  if (sid) {
    const s = sessions.get(sid);
    if (s?.access_token) return s;
    // Restore from signed cookie after server restart (Render free sleep/redeploy).
    const restored = readAuthCookie(req);
    if (restored?.access_token) {
      const merged = { ...(s || {}), ...restored };
      sessions.set(sid, merged);
      return merged;
    }
    // Env token fallback (single-user/local override) only when no personal session
    if (process.env.YM_ACCESS_TOKEN) return { access_token: process.env.YM_ACCESS_TOKEN, token_type: 'env' };
    return s || null;
  }
  // No known sid yet (fresh process) but browser may still have auth cookie.
  const restored = readAuthCookie(req);
  if (restored?.access_token) return restored;
  if (process.env.YM_ACCESS_TOKEN) return { access_token: process.env.YM_ACCESS_TOKEN, token_type: 'env' };
  return null;
}

function writeSession(req, res, patch) {
  const sid = ensureSid(req, res);
  const prev = sessions.get(sid) || readAuthCookie(req) || {};
  const next = { ...prev, ...patch };
  sessions.set(sid, next);
  if (next.access_token) setAuthCookie(res, next);
  else clearAuthCookie(res);
  return next;
}

// Free memory of idle visitors. A signed-in user is restored from the auth cookie on the next request.
const IDLE_ANON_MS = 30 * 60 * 1000;
const IDLE_AUTHED_MS = 24 * 60 * 60 * 1000;
const MAX_STATS_ENTRIES = 50000;
function pruneMemory(now = Date.now()) {
  for (const [sid, s] of sessions) {
    const idle = now - (stats.lastSeenBySid.get(sid) || s?.saved_at || s?.pending?.started_at || 0);
    if (idle > (s?.access_token ? IDLE_AUTHED_MS : IDLE_ANON_MS)) sessions.delete(sid);
  }
  for (const [sid, ts] of stats.lastSeenBySid) if (now - ts > IDLE_AUTHED_MS) stats.lastSeenBySid.delete(sid);
  for (const [key, v] of directLinkCache) if (v.expiresAt <= now) directLinkCache.delete(key);
}
setInterval(pruneMemory, 10 * 60 * 1000).unref();

function clearSession(req, res) {
  const sid = getSid(req);
  if (sid) sessions.delete(sid);
  clearAuthCookie(res);
  clearSidCookie(res);
}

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

function requestUrl(urlStr, { method='GET', headers={}, body=null, redirect=true, timeoutMs=15000 } = {}) {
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
        requestUrl(next, { method: method === '303' ? 'GET' : method, headers, body: method === '303' ? null : body, redirect: true, timeoutMs }).then(resolve, reject);
        return;
      }
      const chunks = [];
      resp.on('data', c => chunks.push(c));
      resp.on('end', () => resolve({ status: resp.statusCode, headers: resp.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    r.setTimeout(timeoutMs, () => r.destroy(new Error(`Request timeout after ${timeoutMs}ms`)));
    if (body) r.write(body);
    r.end();
  });
}

async function refreshYandexToken(session) {
  const rt = session?.refresh_token;
  if (!rt) return null;
  const pairs = [
    [DEVICE_CLIENT_ID, DEVICE_CLIENT_SECRET],
    [CLIENT_ID, CLIENT_SECRET],
  ];
  const seen = new Set();
  for (const [cid, csec] of pairs) {
    if (seen.has(cid)) continue;
    seen.add(cid);
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: rt,
      client_id: cid,
      client_secret: csec,
    }).toString();
    const r = await requestUrl(`${OAUTH}/token`, { method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body: Buffer.from(body) });
    let data = {};
    try { data = JSON.parse(r.body.toString('utf-8')); } catch { data = {}; }
    if (r.status === 200 && data.access_token) {
      return {
        access_token: data.access_token,
        refresh_token: data.refresh_token || rt,
        expires_in: data.expires_in || null,
        token_type: data.token_type || session.token_type || 'bearer',
        saved_at: Date.now(),
      };
    }
  }
  return null;
}

async function ymFetch(apiPath, { method='GET', query=null, body=null, contentType=null, token=null, session=null, client='YandexMusicDesktop/1.0.0' } = {}) {
  const url = new URL(YM_API + apiPath);
  if (query) for (const [k,v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  const headers = {
    'Authorization': `OAuth ${token || session?.access_token}`,
    'Accept': 'application/json',
    'X-Yandex-Music-Client': client,
  };
  let payload = null;
  if (body && typeof body === 'object' && !(body instanceof Buffer)) { headers['content-type'] = 'application/x-www-form-urlencoded'; payload = Buffer.from(new URLSearchParams(Object.entries(body).map(([k,v])=>[k, String(v)])).toString()); }
  else if (typeof body === 'string') { headers['content-type'] = contentType || 'application/json'; payload = Buffer.from(body); }
  else if (body instanceof Buffer) payload = body;
  const resp = await requestUrl(url.toString(), { method, headers, body: payload });
  const ct = (resp.headers['content-type'] || '').toLowerCase();
  let data = null;
  if (ct.includes('application/json')) { try { data = JSON.parse(resp.body.toString('utf-8')); } catch { data = resp.body.toString('utf-8'); } }
  else { try { data = JSON.parse(resp.body.toString('utf-8')); } catch { data = resp.body.toString('utf-8'); } }
  return { status: resp.status, data, headers: resp.headers };
}

function parseXmlTag(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}>([^<]+)</${tag}>`));
  return m ? m[1] : null;
}

// Links depend on the account (subscription, region), so they are never shared between users.
const directLinkCache = new Map(); // account + trackId -> { url, codec, bitrate, expiresAt }
const directLinkInflight = new Map(); // account + trackId -> Promise
const DIRECT_LINK_TTL_MS = 20 * 60 * 1000;

function directLinkKey(trackId, session) {
  const owner = crypto.createHash('sha256').update(String(session?.access_token || '')).digest('base64url').slice(0, 22);
  return `${owner}:${trackId}`;
}

function getCachedDirectLink(key) {
  const hit = directLinkCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit;
  if (hit) directLinkCache.delete(key);
  return null;
}

function setCachedDirectLink(key, value) {
  directLinkCache.set(key, { ...value, expiresAt: Date.now() + DIRECT_LINK_TTL_MS });
}

async function resolveDirectLink(trackId, session = null) {
  const info = await ymFetch(`/tracks/${encodeURIComponent(trackId)}/download-info`, { session });
  if (info.status !== 200) return { error: info.data, status: info.status };
  const list = Array.isArray(info.data?.result) ? info.data.result : (Array.isArray(info.data) ? info.data : []);
  // Prefer mp3 high bitrate, but keep fallbacks (some tracks/codecs fail intermittently).
  const sorted = [...list].sort((a, b) => {
    const am = a?.codec === 'mp3' ? 1 : 0;
    const bm = b?.codec === 'mp3' ? 1 : 0;
    if (bm !== am) return bm - am;
    return (b?.bitrateInKbps || 0) - (a?.bitrateInKbps || 0);
  });
  if (!sorted.length) return { error: 'No downloadInfoUrl', status: 404 };

  let lastErr = { error: 'Bad download info', status: 502 };
  for (const candidate of sorted.slice(0, 4)) {
    const baseUrl = candidate?.downloadInfoUrl;
    if (!baseUrl) continue;
    try {
      const jsonUrl = baseUrl + (baseUrl.includes('?') ? '&' : '?') + 'format=json';
      let xmlResp = await requestUrl(jsonUrl, { timeoutMs: 10000, headers: { 'Accept': 'application/json,*/*' } });
      if (xmlResp.status >= 400) {
        // Fallback: try without format=json (some responses are XML/plain)
        xmlResp = await requestUrl(baseUrl, { timeoutMs: 10000, headers: { 'Accept': '*/*' } });
      }
      const xml = xmlResp.body.toString('utf-8');
      let host, pathp, ts, s;
      try {
        const j = JSON.parse(xml);
        host = j.host; pathp = j.path; ts = j.ts; s = j.s;
      } catch {
        host = parseXmlTag(xml, 'host'); pathp = parseXmlTag(xml, 'path'); ts = parseXmlTag(xml, 'ts'); s = parseXmlTag(xml, 's');
      }
      if (!host || !pathp || !ts || !s) {
        lastErr = { error: 'Bad download info', status: 502, raw: String(xml || '').slice(0, 200) };
        continue;
      }

      const sign = crypto.createHash('md5').update('XGRlBW9FXlekgbPrRHuSiA' + pathp.slice(1) + s).digest('hex');
      const direct = `https://${host}/get-mp3/${sign}/${ts}${pathp}`;
      const result = { url: direct, codec: candidate.codec, bitrate: candidate.bitrateInKbps };
      setCachedDirectLink(directLinkKey(trackId, session), result);
      return result;
    } catch (e) {
      lastErr = { error: e?.message || 'Download info fetch failed', status: 502 };
    }
  }
  return lastErr;
}

async function getDirectLink(trackId, { force = false, session = null } = {}) {
  const key = directLinkKey(trackId, session);
  if (force) {
    directLinkCache.delete(key);
  } else {
    const cached = getCachedDirectLink(key);
    if (cached) return { url: cached.url, codec: cached.codec, bitrate: cached.bitrate, cached: true };
  }

  if (!force && directLinkInflight.has(key)) return directLinkInflight.get(key);
  const p = (async () => {
    try {
      return await resolveDirectLink(String(trackId), session);
    } finally {
      directLinkInflight.delete(key);
    }
  })();
  directLinkInflight.set(key, p);
  return p;
}

function parseLrc(lrc) {
  const lines = [];
  for (const raw of String(lrc).split(/\r?\n/)) {
    const tags = [...raw.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!tags.length) continue;
    const text = raw.replace(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g, '').trim();
    for (const m of tags) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      const frac = m[3] ? Number(String(m[3]).padEnd(3, '0').slice(0, 3)) : 0;
      const time = min * 60 + sec + frac / 1000;
      if (Number.isFinite(time)) lines.push({ time, text });
    }
  }
  lines.sort((a, b) => a.time - b.time);
  return lines;
}

async function downloadLyricsText(downloadUrl) {
  if (!downloadUrl) return '';
  const dl = await requestUrl(downloadUrl, { timeoutMs: 10000, redirect: true });
  if (dl.status !== 200) return '';
  return dl.body.toString('utf-8').replace(/^\uFEFF/, '').trim();
}

// Yandex returns lyrics (and their timing) only for signed requests: without timeStamp and sign it answers 400.
function signLyricsRequest(trackId) {
  const timeStamp = Math.floor(Date.now() / 1000);
  const sign = crypto.createHmac('sha256', 'p93jhgh689SBReK6ghtw62').update(`${trackId}${timeStamp}`).digest('base64');
  return { timeStamp, sign };
}

async function getTrackLyrics(trackId, session = null) {
  const id = encodeURIComponent(String(trackId));

  const fetchLyrics = async (format) => {
    const r = await ymFetch(`/tracks/${id}/lyrics`, {
      query: { format, ...signLyricsRequest(trackId) }, session, client: 'YandexMusicAndroid/24023621',
    });
    if (r.status !== 200 && r.status !== 404) console.warn(`Lyrics ${format}: Yandex answered ${r.status}`);
    if (r.status !== 200) return { r, data: null, text: '' };
    const data = r.data?.result || r.data || {};
    let text = '';
    if (data.downloadUrl) text = await downloadLyricsText(data.downloadUrl);
    if (!text) {
      const direct = data.fullLyrics || data.lyrics || data.text;
      if (typeof direct === 'string') text = direct.trim();
    }
    return { r, data, text };
  };

  // Prefer LRC (synced), then TEXT.
  let lrcRes = null;
  try { lrcRes = await fetchLyrics('LRC'); } catch {}

  const lrcText = (lrcRes?.text || '').trim();

  // Some tracks return timestamps even in TEXT, or only in LRC.
  const lrcSynced = lrcText ? parseLrc(lrcText) : [];
  if (lrcSynced.length) {
    return {
      text: lrcSynced.map(x => x.text).join('\n').trim() || lrcText,
      synced: lrcSynced,
      hasSync: true,
      source: 'lyrics-lrc',
    };
  }

  let textRes = null;
  try { textRes = await fetchLyrics('TEXT'); } catch {}
  const plainText = (textRes?.text || '').trim();

  const textSynced = plainText ? parseLrc(plainText) : [];
  if (textSynced.length) {
    return {
      text: textSynced.map(x => x.text).join('\n').trim() || plainText,
      synced: textSynced,
      hasSync: true,
      source: 'lyrics-text-lrc',
    };
  }

  const finalText = plainText || lrcText;
  if (finalText) {
    return { text: finalText, synced: [], hasSync: false, source: 'lyrics-text' };
  }

  // Fallback: supplement
  try {
    const sup = await ymFetch(`/tracks/${id}/supplement`, { session });
    if (sup.status === 200) {
      const s = sup.data?.result || sup.data || {};
      const l = s.lyrics || {};
      let text = (typeof l === 'string' ? l : (l.fullLyrics || l.text || l.lyrics || '')).trim();
      if (!text && l.downloadUrl) text = await downloadLyricsText(l.downloadUrl);
      if (text) {
        const synced = parseLrc(text);
        if (synced.length) return { text: synced.map(x => x.text).join('\n').trim() || text, synced, hasSync: true, source: 'supplement-lrc' };
        return { text, synced: [], hasSync: false, source: 'supplement' };
      }
    }
  } catch {}

  return { error: 'Lyrics not available', status: 404 };
}

function audioContentType(ct) {
  const v = String(ct || '').toLowerCase();
  return v.startsWith('audio/') ? String(ct).trim() : 'audio/mpeg';
}

function parseByteRange(rangeHeader, total) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader || '').trim());
  if (!m) return null;
  const [, a, b] = m;
  let start, end;
  if (a === '' && b !== '') {
    const suffix = Number(b);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else if (a !== '') {
    start = Number(a);
    end = b === '' ? total - 1 : Math.min(Number(b), total - 1);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) return null;
  } else return null;
  return { start, end };
}

async function proxyAudio(req, res, targetUrl, depth = 0, opts2 = {}) {
  const { onBadStatus } = opts2;
  if (depth > 6) {
    if (!res.headersSent) return sendJson(res, 502, { error: 'Too many redirects' });
    try { res.destroy(); } catch {}
    return;
  }
  const u = new URL(targetUrl);
  const lib = u.protocol === 'https:' ? https : http;
  const headers = {};
  if (req.headers.range) headers['Range'] = req.headers.range;
  if (req.headers['if-range']) headers['If-Range'] = req.headers['if-range'];
  headers['User-Agent'] = 'Mozilla/5.0';
  headers['Accept'] = '*/*';
  const opts = { method: req.method === 'HEAD' ? 'HEAD' : 'GET', hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, headers };

  return await new Promise((resolve) => {
    let upstream = null;
    let settled = false;
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    const cleanup = () => {
      try { upstream?.destroy(); } catch {}
      try { r.destroy(); } catch {}
    };

    const r = lib.request(opts, (up) => {
      upstream = up;
      // Stop connect/header timeout; audio streaming can be long-lived.
      r.setTimeout(0);

      if ([301, 302, 303, 307, 308].includes(up.statusCode) && up.headers.location) {
        const next = new URL(up.headers.location, targetUrl).toString();
        up.resume();
        proxyAudio(req, res, next, depth + 1, opts2).then(finish).catch(() => {
          if (!res.headersSent) sendJson(res, 502, { error: 'Redirect failed' });
          else try { res.destroy(); } catch {}
          finish();
        });
        return;
      }

      const status = up.statusCode || 200;
      const bad = status >= 400;
      if (bad && onBadStatus && !res.headersSent) {
        // Drain and retry with a fresh URL (stale/expired Yandex CDN link is common).
        up.resume();
        Promise.resolve()
          .then(() => onBadStatus(status))
          .then((nextUrl) => {
            if (nextUrl && !res.headersSent) return proxyAudio(req, res, nextUrl, depth + 1, { ...opts2, onBadStatus: null });
            if (!res.headersSent) {
              // Could not refresh; forward the upstream error status.
              res.writeHead(status, { 'content-type': up.headers['content-type'] || 'application/json; charset=utf-8', 'cache-control': 'no-store' });
              res.end();
            }
          })
          .catch((e) => {
            if (!res.headersSent) sendJson(res, 502, { error: e?.message || 'Audio upstream error' });
            else try { res.destroy(); } catch {}
          })
          .finally(finish);
        return;
      }

      if (req.method === 'HEAD') {
        up.resume();
        res.writeHead(status, {
          'content-type': audioContentType(up.headers['content-type']),
          'accept-ranges': 'bytes',
          'cache-control': 'no-store',
        });
        res.end(); finish(); return;
      }

      // If client disconnects, stop upstream.
      req.on('close', cleanup);
      res.on('close', () => { if (!res.writableEnded) cleanup(); });

      up.on('error', (e) => {
        if (!settled && !res.headersSent) sendJson(res, 502, { error: e.message || 'Upstream error' });
        else { try { res.destroy(); } catch {} }
        finish();
      });

      // Some CDN nodes ignore Range and reply 200 to a mobile browser's
      // "Range: bytes=0-1" probe. Synthesize 206 so iOS/Safari accepts the stream.
      const total = Number(up.headers['content-length']) || 0;
      const range = status === 200 && req.headers.range && total > 0
        ? parseByteRange(req.headers.range, total) : null;
      if (range) {
        const wanted = range.end - range.start + 1;
        res.writeHead(206, {
          'content-type': audioContentType(up.headers['content-type']),
          'accept-ranges': 'bytes',
          'cache-control': 'no-store',
          'content-range': `bytes ${range.start}-${range.end}/${total}`,
          'content-length': String(wanted),
        });
        let skipped = 0, written = 0;
        up.on('data', (chunk) => {
          if (written >= wanted || res.writableEnded) return;
          let buf = chunk;
          if (skipped < range.start) {
            const skip = Math.min(chunk.length, range.start - skipped);
            skipped += skip;
            buf = chunk.subarray(skip);
          }
          if (!buf.length) return;
          if (written + buf.length > wanted) buf = buf.subarray(0, wanted - written);
          written += buf.length;
          if (!res.write(buf)) { up.pause(); res.once('drain', () => up.resume()); }
          if (written >= wanted) { settled = true; try { up.destroy(); } catch {} res.end(); finish(); }
        });
        up.on('end', () => { settled = true; if (!res.writableEnded) res.end(); finish(); });
        return;
      }

      const outHeaders = {
        'content-type': audioContentType(up.headers['content-type']),
        'accept-ranges': up.headers['accept-ranges'] || 'bytes',
        'cache-control': 'no-store',
      };
      if (up.headers['content-length']) outHeaders['content-length'] = up.headers['content-length'];
      if (up.headers['content-range']) outHeaders['content-range'] = up.headers['content-range'];
      res.writeHead(status, outHeaders);

      up.on('end', () => { settled = true; finish(); });
      up.pipe(res);
    });

    // Timeout only for connection/headers, not for streaming body.
    r.setTimeout(30000, () => {
      try { r.destroy(new Error('Upstream audio timeout')); } catch {}
    });
    r.on('error', (e) => {
      if (!res.headersSent) sendJson(res, 502, { error: e.message || 'Upstream request error' });
      else { try { res.destroy(); } catch {} }
      finish();
    });
    r.end();
  });
}

function serveStatic(req, res, urlPath) {
  let p = urlPath === '/' ? '/index.html' : urlPath;
  p = safeDecode(p.split('?')[0]);
  if (p === null) { send(res, 400, 'Bad request'); return true; }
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
  // STATS (simple, for owner)
  if (req.method === 'GET' && url.pathname === '/api/stats') {
    const key = process.env.STATS_KEY;
    const qKey = url.searchParams.get('key');
    if (key && qKey !== key) return sendJson(res, 401, { error: 'Unauthorized' });
    return sendJson(res, 200, getStatsSnapshot());
  }

  // Live stats page (auto-refresh)
  if (req.method === 'GET' && url.pathname === '/api/stats/view') {
    const key = process.env.STATS_KEY;
    const qKey = url.searchParams.get('key');
    if (key && qKey !== key) return send(res, 401, 'Unauthorized. Add ?key=YOUR_STATS_KEY', { 'content-type': 'text/plain; charset=utf-8' });
    const safeKey = encodeURIComponent(qKey || '');
    const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Статистика сервера</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#0b1220;color:#f1f5f9;margin:0;padding:24px}
.card{max-width:760px;margin:0 auto;background:#141d31;border:1px solid #22314f;border-radius:16px;padding:20px}
h1{margin:0 0 6px;font-size:24px}.muted{color:#94a3b8;font-size:14px;margin-bottom:18px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}
.box{background:#19243b;border:1px solid #22314f;border-radius:12px;padding:14px}
.num{font-size:28px;font-weight:800;color:#ffcc00}.label{font-size:13px;color:#cbd5e1;margin-top:4px}
pre{margin-top:16px;background:#0f172a;border:1px solid #22314f;border-radius:12px;padding:12px;overflow:auto;font-size:12px;color:#cbd5e1}
.row{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.ok{color:#86efac}.err{color:#fca5a5}
</style></head><body><div class="card">
<div class="row"><div><h1>Статистика сервера</h1><div class="muted">Обновляется автоматически каждые 5 секунд. Счётчик сбрасывается при рестарте Render.</div></div>
<div id="status" class="muted">Загрузка...</div></div>
<div class="grid">
  <div class="box"><div class="num" id="active">-</div><div class="label">Активны сейчас (5 мин)</div></div>
  <div class="box"><div class="num" id="today">-</div><div class="label">Уникальные сессии сегодня</div></div>
  <div class="box"><div class="num" id="total">-</div><div class="label">Уникальные сессии с запуска</div></div>
  <div class="box"><div class="num" id="auth">-</div><div class="label">Авторизовано сейчас</div></div>
  <div class="box"><div class="num" id="ips">-</div><div class="label">Уникальные IP сегодня</div></div>
  <div class="box"><div class="num" id="audio">-</div><div class="label">Запросов аудио</div></div>
</div>
<pre id="raw">...</pre>
</div>
<script>
const key=${JSON.stringify(qKey || '')};
const url='/api/stats' + (key ? ('?key=' + encodeURIComponent(key)) : '');
async function load(){
  try{
    const r = await fetch(url, {cache:'no-store'});
    const d = await r.json();
    if(!r.ok){ document.getElementById('status').innerHTML='<span class="err">Ошибка: '+(d.error||r.status)+'</span>'; return; }
    document.getElementById('active').textContent=d.users?.activeSidsLast5m ?? '-';
    document.getElementById('today').textContent=d.users?.uniqueSidsToday ?? '-';
    document.getElementById('total').textContent=d.users?.uniqueSidsTotalSinceStart ?? '-';
    document.getElementById('auth').textContent=d.users?.authorizedSessionsCurrent ?? '-';
    document.getElementById('ips').textContent=d.users?.uniqueIpsToday ?? '-';
    document.getElementById('audio').textContent=d.requests?.audio ?? '-';
    document.getElementById('raw').textContent=JSON.stringify(d,null,2);
    document.getElementById('status').innerHTML='<span class="ok">Онлайн</span> • '+new Date().toLocaleTimeString();
  }catch(e){
    document.getElementById('status').innerHTML='<span class="err">Нет связи</span>';
  }
}
load(); setInterval(load, 5000);
</script></body></html>`;
    return send(res, 200, html, { 'content-type': 'text/html; charset=utf-8' });
  }

  // AUTH
  if (req.method === 'GET' && url.pathname === '/api/auth/options') {
    const effective = AUTH_MODE === 'oauth' && !hasDeviceFallback(req) ? 'oauth' : 'device';
    return sendJson(res, 200, {
      mode: effective,
      hasCustomClient: Boolean(process.env.YM_CLIENT_ID),
      redirectUri: getRedirectUri(req),
    });
  }

  // Simple browser login: redirect to Yandex OAuth and return back with token saved in server session/cookie.
  if (req.method === 'GET' && url.pathname === '/api/auth/yandex/start') {
    if (AUTH_MODE !== 'oauth') {
      res.writeHead(302, { Location: '/login?auth_error=oauth_not_configured' });
      res.end();
      return true;
    }
    ensureSid(req, res);
    const state = crypto.randomBytes(18).toString('hex');
    setOauthStateCookie(res, state);
    const redirectUri = getRedirectUri(req);
    const authUrl = new URL(`${OAUTH}/authorize`);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', CLIENT_ID);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('force_confirm', 'yes');
    authUrl.searchParams.set('state', state);
    // Scope is optional; only send when explicitly configured to avoid invalid_scope.
    if (OAUTH_SCOPES) authUrl.searchParams.set('scope', OAUTH_SCOPES);
    res.writeHead(302, { Location: authUrl.toString() });
    res.end();
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/auth/yandex/callback') {
    const err = url.searchParams.get('error');
    const state = url.searchParams.get('state') || '';
    const code = url.searchParams.get('code') || '';
    const expectedState = readOauthStateCookie(req);
    clearOauthStateCookie(res);
    if (err) {
      const msg = encodeURIComponent(err);
      if (err !== 'access_denied') setDeviceFallbackCookie(res);
      res.writeHead(302, { Location: `/login?auth_error=${msg}` });
      res.end();
      return true;
    }
    if (!code || !state || !expectedState || state !== expectedState) {
      setDeviceFallbackCookie(res);
      res.writeHead(302, { Location: '/login?auth_error=state_mismatch' });
      res.end();
      return true;
    }
    const redirectUri = getRedirectUri(req);
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uri: redirectUri,
    }).toString();
    const r = await requestUrl(`${OAUTH}/token`, { method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body: Buffer.from(body) });
    let data = {};
    try { data = JSON.parse(r.body.toString('utf-8')); } catch { data = { error: 'bad_token_response' }; }
    if (r.status === 200 && data.access_token) {
      const me = await ymFetch('/account/status', { token: data.access_token });
      if (me.status !== 200) {
        // Custom OAuth app can login to Yandex passport but may not be allowed to access Yandex Music API.
        // Fall back to device flow for full Music API access (no manual token/code entry in the UI).
        clearSession(req, res);
        setDeviceFallbackCookie(res);
        res.writeHead(302, { Location: '/login?auth_error=music_api_denied&fallback=device' });
        res.end();
        return true;
      }
      stats.authLogins += 1;
      writeSession(req, res, { access_token: data.access_token, refresh_token: data.refresh_token || null, expires_in: data.expires_in || null, token_type: data.token_type || 'bearer', saved_at: Date.now(), pending: null });
      res.writeHead(302, { Location: '/' });
      res.end();
      return true;
    }
    const msg = encodeURIComponent(data.error_description || data.error || 'oauth_failed');
    setDeviceFallbackCookie(res);
    res.writeHead(302, { Location: `/login?auth_error=${msg}` });
    res.end();
    return true;
  }

  // Legacy device-code endpoints kept for compatibility (not used by default UI)
  if (req.method === 'POST' && url.pathname === '/api/auth/start') {
    ensureSid(req, res);
    const deviceId = 'desktop-' + crypto.randomBytes(5).toString('hex');
    const body = new URLSearchParams({ client_id: DEVICE_CLIENT_ID, device_id: deviceId, device_name: DEVICE_NAME }).toString();
    const r = await requestUrl(`${OAUTH}/device/code`, { method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body: Buffer.from(body) });
    const data = JSON.parse(r.body.toString('utf-8'));
    if (r.status !== 200) return sendJson(res, r.status, data);
    const pending = { device_code: data.device_code, user_code: data.user_code, verification_url: data.verification_url || 'https://ya.ru/device', interval: data.interval || 5, expires_in: data.expires_in || 300, started_at: Date.now() };
    writeSession(req, res, { pending });
    return sendJson(res, 200, { user_code: pending.user_code, verification_url: pending.verification_url, interval: pending.interval, expires_in: pending.expires_in });
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/poll') {
    const s = readSession(req);
    const p = s?.pending;
    if (!p) return sendJson(res, 400, { error: 'No pending auth' });
    const body = new URLSearchParams({ grant_type:'device_code', code: p.device_code, client_id: DEVICE_CLIENT_ID, client_secret: DEVICE_CLIENT_SECRET }).toString();
    const r = await requestUrl(`${OAUTH}/token`, { method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body: Buffer.from(body) });
    const data = JSON.parse(r.body.toString('utf-8'));
    if (data.access_token) {
      stats.authLogins += 1;
      writeSession(req, res, { access_token: data.access_token, refresh_token: data.refresh_token || null, expires_in: data.expires_in || null, token_type: data.token_type || 'bearer', saved_at: Date.now(), pending: null });
      return sendJson(res, 200, { ok: true });
    }
    if (data.error === 'authorization_pending') return sendJson(res, 202, { status: 'pending' });
    // expired or denied
    clearSession(req, res);
    return sendJson(res, 400, { error: data.error || 'auth_failed', data });
  }


  if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
    clearSession(req, res); return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/auth/status') {
    ensureSid(req, res);
    let s = readSession(req);
    // Bind restored cookie-only session to current sid so it survives future requests.
    if (s?.access_token) {
      const sid = getSid(req);
      if (sid && !sessions.get(sid)?.access_token) writeSession(req, res, s);
    }
    if (!s?.access_token) {
      const p = s?.pending;
      const pendingInfo = (p && p.started_at && (Date.now() - p.started_at) < (p.expires_in || 300) * 1000)
        ? { user_code: p.user_code, verification_url: p.verification_url }
        : null;
      return sendJson(res, 200, { authorized: false, pendingInfo });
    }
    let me = await ymFetch('/account/status', { session: s });
    if (me.status === 401 && s?.refresh_token) {
      const refreshed = await refreshYandexToken(s);
      if (refreshed?.access_token) {
        s = writeSession(req, res, { ...s, ...refreshed, pending: null });
        me = await ymFetch('/account/status', { session: s });
      }
    }
    if (me.status === 200) return sendJson(res, 200, { authorized: true, account: me.data?.result?.account || null, plus: me.data?.result?.plus || null });
    if (me.status === 401) { clearSession(req, res); return sendJson(res, 200, { authorized: false, expired: true }); }
    return sendJson(res, 200, { authorized: true, account: null, warn: me.status });
  }

  // PROXY to Yandex Music API (GET/POST)
  if (url.pathname.startsWith('/api/ym/')) {
    const s = readSession(req);
    if (!s?.access_token) return sendJson(res, 401, { error: 'Not authorized' });
    const ymPath = url.pathname.replace('/api/ym', '');
    const method = req.method.toUpperCase();
    let body = null;
    let ct = '';
    if (method !== 'GET' && method !== 'HEAD') {
      const raw = await readBody(req);
      ct = (req.headers['content-type'] || '');
      if (ct.includes('application/json')) { try { body = JSON.parse(raw || '{}'); } catch { body = raw; } }
      else body = raw;
    }
    const q = {};
    for (const [k,v] of url.searchParams.entries()) q[k]=v;
    const r = await ymFetch(ymPath, { method, query: q, body, contentType: ct, session: s });
    return sendJson(res, r.status, r.data);
  }

  // DIRECT LINK for a track
  if (req.method === 'GET' && url.pathname.startsWith('/api/track/')) {
    const direct = url.pathname.match(/^\/api\/track\/(\d+)\/direct$/);
    if (direct) {
      const s = readSession(req);
      if (!s?.access_token) return sendJson(res, 401, { error: 'Not authorized' });
      try {
        const r = await getDirectLink(direct[1], { session: s });
        if (r.error) return sendJson(res, r.status || 502, r);
        return sendJson(res, 200, r);
      } catch (e) {
        return sendJson(res, 502, { error: e.message });
      }
    }

    const lyrics = url.pathname.match(/^\/api\/track\/(\d+)\/lyrics$/);
    if (lyrics) {
      const s = readSession(req);
      if (!s?.access_token) return sendJson(res, 401, { error: 'Not authorized' });
      try {
        const r = await getTrackLyrics(lyrics[1], s);
        if (r.error) return sendJson(res, r.status || 404, r);
        return sendJson(res, 200, r);
      } catch (e) {
        return sendJson(res, 502, { error: e.message });
      }
    }

    return sendJson(res, 404, { error: 'Not found' });
  }

  // AUDIO PROXY (redirects to resolved direct url, streams bytes)
  if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/api/audio/')) {
    const m = url.pathname.match(/^\/api\/audio\/([^/]+)$/);
    if (!m) return sendJson(res, 404, { error: 'Not found' });
    const s = readSession(req);
    if (!s?.access_token) {
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, 401, { error: 'Not authorized' });
    }
    const trackId = safeDecode(m[1]);
    if (trackId === null) return sendJson(res, 400, { error: 'Bad track id' });

    let r = await getDirectLink(trackId, { session: s });
    if (r.error || !r.url) r = await getDirectLink(trackId, { force: true, session: s });
    if (r.error || !r.url) {
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, r.status || 502, r.error || { error: 'No url' });
    }

    return await proxyAudio(req, res, r.url, 0, {
      onBadStatus: async (status) => {
        // Direct mp3 URL can expire; clear cache and resolve a fresh one once.
        if (![401, 403, 404, 410, 500, 502, 503, 504].includes(status)) return null;
        const fresh = await getDirectLink(trackId, { force: true, session: s });
        if (fresh?.url && !fresh.error) return fresh.url;
        return null;
      },
    });
  }

  return sendJson(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    let url;
    try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); } catch { return sendJson(res, 400, { error: 'Bad request' }); }
    trackStats(req, url);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, 500, { error: e.message });
    else try { res.destroy(); } catch {}
  }
});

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
