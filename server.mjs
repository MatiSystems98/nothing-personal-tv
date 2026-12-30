import http from 'node:http';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import QRCode from 'qrcode';

// Internet only pairs a TV with a public LAN URL. Never fetch or proxy that URL.
const origin = new URL(process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL || 'https://tv.example.invalid');
if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)
  throw new Error('PUBLIC_ORIGIN must be an HTTPS origin, e.g. https://tv.example.com');
if (origin.hostname.endsWith('.invalid')) throw new Error('Set PUBLIC_ORIGIN to your real HTTPS address.');
const ttl = 5 * 60 * 1000;
const sessions = new Map(), limits = new Map();
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const files = new Map(await Promise.all(['index.html', 'tv.js', 'tv.css'].map(async name =>
  [name, await readFile(new URL(`public/${name}`, import.meta.url))])));
function prune() {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.expiresAt <= now) sessions.delete(id);
  for (const [key, s] of limits) if (s.until <= now) limits.delete(key);
}
setInterval(prune, 30000).unref();
function allow(key, maximum) {
  const now = Date.now();
  let slot = limits.get(key);
  if (!slot || slot.until <= now) {
    if (limits.size >= 10000) { prune(); if (limits.size >= 10000) return false; }
    limits.set(key, slot = { count: 0, until: now + 60000 });
  }
  return ++slot.count <= maximum;
}
function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
function targetUrl(value) {
  if (typeof value !== 'string' || value.length > 200) return null;
  try {
    const u = new URL(value), parts = u.hostname.split('.');
    if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p) || +p > 255)) return null;
    const [a, b] = parts.map(Number);
    const lan = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    if (!lan || u.protocol !== 'http:' || u.username || u.password || u.search ||
        u.pathname !== '/web/' || u.hash !== '#mode=publicDisplay') return null;
    return u.href;
  } catch { return null; }
}
async function body(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw new Error('json');
  let data = '';
  for await (const chunk of req) {
    data += chunk.toString('utf8');
    if (Buffer.byteLength(data) > 1024) throw new Error('size');
  }
  const parsed = JSON.parse(data);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('json');
  return parsed;
}
const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  // Enable only behind a trusted proxy which REPLACES X-Forwarded-For.
  const ip = process.env.TRUST_PROXY === '1'
    ? String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim()
    : req.socket.remoteAddress;
  if (!allow('global', 20000) || !allow(`all:${ip}`, 600)) return send(res, 429, { error: 'Poczekaj chwilę i spróbuj ponownie.' });
  let path;
  try { path = new URL(req.url, origin).pathname; } catch { return send(res, 400, { error: 'Nieprawidłowy adres.' }); }
  if (req.method === 'GET') {
    const name = ['/', '/tv', '/pair'].includes(path) ? 'index.html' : path.slice(1);
    if (!files.has(name)) return send(res, 404, { error: 'Nie znaleziono.' });
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript; charset=utf-8' : name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8' });
    return res.end(files.get(name));
  }
  if (req.method !== 'POST' || !['/api/create', '/api/status', '/api/claim'].includes(path))
    return send(res, 404, { error: 'Nie znaleziono.' });
  // Native Unity requests have no Origin. Browser callers must be this site.
  if (req.headers.origin && req.headers.origin !== origin.origin) return send(res, 403, { error: 'Niedozwolone źródło.' });
  if (path !== '/api/status' && !allow(`${path}:${ip}`, 10)) return send(res, 429, { error: 'Poczekaj minutę przed kolejną próbą.' });
  try {
    const input = await body(req);
    prune();
    if (path === '/api/create') {
      if (sessions.size >= 1000) return send(res, 503, { error: 'Usługa jest zajęta. Spróbuj za chwilę.' });
      let code;
      do { code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join(''); }
      while ([...sessions.values()].some(s => s.code === code));
      const session = { code, viewerToken: randomBytes(24).toString('hex'), claimToken: randomBytes(24).toString('hex'), expiresAt: Date.now() + ttl, target: null };
      const id = randomUUID();
      // Reserve before async QR generation to keep the size bound and codes unique.
      sessions.set(id, session);
      try {
        const qr = await QRCode.toDataURL(`${origin.origin}/pair#token=${session.claimToken}`, { width: 512, margin: 4, errorCorrectionLevel: 'M' });
        return send(res, 201, { id, viewerToken: session.viewerToken, code: code.slice(0, 3) + '-' + code.slice(3), expiresAt: session.expiresAt, qr });
      } catch (error) { sessions.delete(id); throw error; }
    }
    if (path === '/api/status') {
      const s = sessions.get(input.id);
      if (!s || typeof input.viewerToken !== 'string' || input.viewerToken !== s.viewerToken)
        return send(res, 410, { error: 'Kod wygasł. Utwórz nowy.' });
      return send(res, 200, { state: s.target ? 'paired' : 'waiting', target: s.target });
    }
    const token = typeof input.token === 'string' && /^[a-f0-9]{48}$/.test(input.token) ? input.token : null;
    const code = typeof input.code === 'string' ? input.code.toUpperCase().replace(/[-\s]/g, '') : '';
    if (!token && !/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/.test(code))
      return send(res, 400, { error: 'Wpisz sześć znaków z ekranu TV.' });
    const s = [...sessions.values()].find(s => token ? s.claimToken === token : s.code === code);
    if (!s) return send(res, 404, { error: 'Nie znaleziono kodu. Sprawdź TV albo utwórz nowy kod.' });
    const target = targetUrl(input.target);
    if (!target) return send(res, 400, { error: 'Nieprawidłowy adres publicznego ekranu LAN.' });
    if (s.target && s.target !== target) return send(res, 409, { error: 'Ten TV został już sparowany. Utwórz nowy kod na TV.' });
    s.target = target;
    return send(res, 200, { success: true });
  } catch {
    return send(res, 400, { error: 'Nie udało się obsłużyć żądania. Spróbuj ponownie.' });
  }
});
server.requestTimeout = 10000;
server.headersTimeout = 10000;
const bindAddress = process.env.BIND_ADDRESS || (process.env.RENDER === 'true' ? '0.0.0.0' : '127.0.0.1');
server.listen(Number(process.env.PORT || 3080), bindAddress, () => console.log(`TV pairing ready for ${origin.origin}`));
