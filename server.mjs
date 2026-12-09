import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline } from 'node:stream/promises';

const password = process.env.HOME_MUSIC_PASSWORD;
if (!password || password.length < 12) throw new Error('Set HOME_MUSIC_PASSWORD to at least 12 characters.');
const secret = createHash('sha256').update(password).digest();
const upstream = new URL(process.env.MUSIC_API_URL || 'http://127.0.0.1:8080');
if (!['http:', 'https:'].includes(upstream.protocol)) throw new Error('MUSIC_API_URL must use HTTP or HTTPS.');
const sources = [...new Set((process.env.MUSIC_SOURCES || 'netease,qq,kuwo,kugou').split(',').map(s => s.trim()).filter(s => /^[a-z0-9_]+$/.test(s)))];
if (!sources.length) throw new Error('Set MUSIC_SOURCES to one or more source names.');
const secureCookie = process.env.COOKIE_SECURE === '1';
const cookieName = secureCookie ? '__Host-home_music' : 'home_music';
const sessionAge = 30 * 24 * 60 * 60;
const failures = [];
const publicAssets = new Map(await Promise.all(Object.entries({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon-180.png': ['icon-180.png', 'image/png'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
}).map(async ([route, [file, type]]) => [route, { type, body: await readFile(new URL(`./public/${file}`, import.meta.url)) }])));

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function sign(kind, value) {
  return createHmac('sha256', secret).update(`${kind}:${value}`).digest('base64url');
}

function equalText(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function unseal(kind, token = '') {
  if (token.length > 8500) return null;
  const [data, signature, rest] = token.split('.');
  if (!data || !signature || rest !== undefined || !equalText(signature, sign(kind, data))) return null;
  return data;
}

function authorized(req) {
  const cookie = (req.headers.cookie || '').split(/;\s*/).find(part => part.startsWith(`${cookieName}=`));
  const session = unseal('session', cookie?.slice(cookieName.length + 1));
  return session !== null && Number(session.split('_', 1)[0]) > Date.now();
}

function setSession(res, token, age) {
  res.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${secureCookie ? '; Secure' : ''}`);
}

async function readLogin(req) {
  let body = '';
  for await (const chunk of req.setEncoding('utf8')) {
    body += chunk;
    if (body.length > 2048) return null;
  }
  try { return JSON.parse(body)?.password; } catch { return null; }
}

async function login(req, res) {
  const now = Date.now();
  while (failures.length && failures[0] <= now - 60_000) failures.shift();
  if (failures.length >= 8) return json(res, 429, { error: '尝试次数过多，请一分钟后再试。' });
  const supplied = await readLogin(req);
  if (typeof supplied !== 'string' || !timingSafeEqual(createHash('sha256').update(supplied).digest(), secret)) {
    if (failures.length < 8) failures.push(Date.now());
    return json(res, 401, { error: '家庭口令不正确。' });
  }
  failures.length = 0;
  const value = `${now + sessionAge * 1000}_${randomBytes(16).toString('hex')}`;
  setSession(res, `${value}.${sign('session', value)}`, sessionAge);
  return json(res, 200, { ok: true });
}

async function upstreamJSON(url, signal) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Music API HTTP ${response.status}`);
  }
  const envelope = await response.json();
  if (envelope.code !== 200 || !envelope.data || typeof envelope.data !== 'object') throw new Error('Invalid music API response');
  return envelope.data;
}

const text = (value, length = 240) => typeof value === 'string' ? value.trim().slice(0, length) : '';

function displayCover(value) {
  try {
    const cover = new URL(value);
    if (cover.protocol === 'http:') cover.protocol = 'https:';
    return cover.protocol === 'https:' && !cover.username && !cover.password ? cover.href : '';
  } catch { return ''; }
}

function mapSong(song, allowedSources) {
  if (!song || typeof song !== 'object' || song.is_invalid) return null;
  const track = {
    id: text(song.id, 600), source: text(song.source, 30), album_id: text(song.album_id),
    ext: text(song.ext, 12), duration: Math.max(0, Number(song.duration) || 0),
    extra: song.extra && typeof song.extra === 'object' ? song.extra : undefined,
  };
  if (!track.id || !allowedSources.includes(track.source)) return null;
  const data = Buffer.from(JSON.stringify(track)).toString('base64url');
  if (data.length > 8400) return null;
  return {
    key: `${track.source}:${track.id}`, token: `${data}.${sign('track', data)}`,
    source: track.source, name: text(song.name) || '未知歌曲', artist: text(song.artist) || '未知歌手',
    album: text(song.album), duration: track.duration, cover: displayCover(text(song.cover, 1500)),
    preview: song.source === 'spotify' || song.extra?.preview_only === 'true' || song.extra?.preview_only === '1',
  };
}

async function search(req, res, url) {
  const q = (url.searchParams.get('q') || '').trim();
  const selected = url.searchParams.get('source');
  if (!q || q.length > 100 || /^https?:\/\//i.test(q)) return json(res, 400, { error: '请输入 1–100 字的歌名或歌手。' });
  if (selected && !sources.includes(selected)) return json(res, 400, { error: '不支持这个音源。' });
  const allowedSources = selected ? [selected] : sources;
  const target = new URL('/api/v1/music/search', upstream);
  target.searchParams.set('q', q);
  target.searchParams.set('type', 'song');
  for (const source of allowedSources) target.searchParams.append('sources', source);
  const data = await upstreamJSON(target, req.musicSignal);
  if (data.songs != null && !Array.isArray(data.songs)) throw new Error('Invalid song list');
  const unique = new Map();
  for (const raw of data.songs || []) {
    const song = mapSong(raw, allowedSources);
    if (song && !unique.has(song.key)) unique.set(song.key, song);
  }
  const grouped = allowedSources.map(source => [...unique.values()].filter(song => song.source === source));
  const songs = [];
  for (let i = 0; songs.length < 60 && grouped.some(group => i < group.length); i++) {
    for (const group of grouped) if (group[i] && songs.length < 60) songs.push(group[i]);
  }
  return json(res, 200, { songs });
}

function trackURL(path, token) {
  const data = unseal('track', token);
  if (data === null) return null;
  const track = JSON.parse(Buffer.from(data, 'base64url').toString());
  if (!sources.includes(track.source)) return null;
  const target = new URL(path, upstream);
  for (const key of ['id', 'source', 'album_id', 'ext', 'duration']) {
    if (track[key]) target.searchParams.set(key, track[key]);
  }
  if (track.extra) target.searchParams.set('extra', JSON.stringify(track.extra));
  if (path.endsWith('/stream')) target.searchParams.set('quality', 'standard');
  return target;
}

function streamAudio(req, res, target) {
  const headers = { 'Accept-Encoding': 'identity' };
  if (req.headers.range) headers.Range = req.headers.range;
  const request = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const stream = request(target, { headers }, async response => {
    stream.setTimeout(30_000, () => stream.destroy());
    if (![200, 206, 416].includes(response.statusCode)) {
      response.destroy();
      return json(res, response.statusCode === 404 ? 404 : 502, { error: '这个音源暂时无法播放该歌曲。' });
    }
    const outgoing = { 'Cache-Control': 'private, no-store' };
    for (const key of ['content-type', 'content-length', 'content-range', 'content-encoding', 'accept-ranges']) {
      if (response.headers[key] !== undefined) outgoing[key] = response.headers[key];
    }
    const contentType = String(outgoing['content-type'] || '');
    if (response.statusCode !== 416 && !/^(audio\/|video\/mp4\b|application\/(octet-stream|ogg)\b)/i.test(contentType) && contentType) {
      response.destroy();
      return json(res, 502, { error: '音源没有返回可播放的音频。' });
    }
    if (!contentType) outgoing['content-type'] = 'application/octet-stream';
    res.writeHead(response.statusCode, outgoing);
    try { await pipeline(response, res); } catch { /* The peer closed the audio request. */ }
  });
  const connectTimer = setTimeout(() => stream.destroy(new Error('Music API stream timed out')), 22_000);
  stream.once('response', () => clearTimeout(connectTimer));
  stream.once('error', () => {
    clearTimeout(connectTimer);
    if (!res.destroyed && !res.headersSent) json(res, 502, { error: '音源暂时不可用。' });
  });
  res.once('close', () => { clearTimeout(connectTimer); stream.destroy(); });
  stream.end();
}

const server = createServer(async (req, res) => {
  const controller = new AbortController();
  req.musicSignal = controller.signal;
  res.once('close', () => controller.abort());
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  try {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname;
    const isGet = req.method === 'GET';
    const asset = publicAssets.get(route);
    if (asset && (isGet || req.method === 'HEAD')) {
      res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': asset.body.length, 'Cache-Control': 'no-cache' });
      return res.end(isGet ? asset.body : undefined);
    }
    if (isGet && route === '/healthz') return json(res, 200, { ok: true });
    if (req.method === 'POST' && ['/api/login', '/api/logout'].includes(route)) {
      if ((req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
          req.headers['content-type']?.split(';')[0] !== 'application/json') {
        return json(res, 403, { error: '请求来源无效。' });
      }
      if (route === '/api/login') return await login(req, res);
      setSession(res, '', 0);
      return json(res, 200, { ok: true });
    }
    if (!isGet || !['/api/session', '/api/search', '/api/stream', '/api/lyrics'].includes(route)) {
      return json(res, 404, { error: '页面不存在。' });
    }
    if (!authorized(req)) return json(res, 401, { error: '请先输入家庭口令。' });
    if (route === '/api/session') return json(res, 200, { sources });
    if (route === '/api/search') return await search(req, res, url);
    const target = trackURL(route === '/api/stream' ? '/api/v1/music/stream' : '/api/v1/music/lyric', url.searchParams.get('track') ?? '');
    if (!target) return json(res, 400, { error: '曲目已失效，请重新搜索。' });
    if (route === '/api/stream') return streamAudio(req, res, target);
    const lyrics = await upstreamJSON(target, req.musicSignal);
    return json(res, 200, { lyric: text(lyrics.lyric, 65_000) });
  } catch (error) {
    if (!res.destroyed && !res.headersSent) json(res, 502, { error: '音源暂时不可用，请稍后重试。' });
    if (error.name !== 'AbortError') console.error('Music request failed:', error.message);
  }
});

server.listen(Number(process.env.PORT || 3000), process.env.HOST || '0.0.0.0', () => {
  console.log(`Home Music is listening on port ${server.address().port}`);
});