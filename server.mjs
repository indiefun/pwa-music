import { createHash, randomBytes, scrypt, timingSafeEqual, createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { getRawAsset, isSea } from 'node:sea';

const standalone = isSea();
const appDirectory = dirname(fileURLToPath(import.meta.url));
if (standalone) {
  try {
    process.loadEnvFile(join(appDirectory, '.env'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const passwordFromLegacyConfig = process.env.HOME_MUSIC_PASSWORD;
const bootstrapUsername = process.env.HOME_MUSIC_ADMIN_USERNAME || 'admin';
const bootstrapPassword = process.env.HOME_MUSIC_ADMIN_PASSWORD || passwordFromLegacyConfig;
const databasePath = process.env.MUSIC_DB_PATH || join(appDirectory, 'data', 'music.sqlite');
mkdirSync(dirname(databasePath), { recursive: true });
const db = new DatabaseSync(databasePath);
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS integration_tokens (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    hint TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE TRIGGER IF NOT EXISTS revoke_integration_on_disable
    AFTER UPDATE OF active ON users WHEN NEW.active = 0
    BEGIN DELETE FROM integration_tokens WHERE user_id = NEW.id; END;
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS registration_invites (
    id INTEGER PRIMARY KEY,
    code_hash TEXT NOT NULL UNIQUE,
    code_hint TEXT NOT NULL,
    note TEXT NOT NULL,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_by INTEGER REFERENCES users(id),
    used_at INTEGER,
    revoked_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS registration_limits (
    client_key TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS registration_limits_expiry ON registration_limits(expires_at);
  CREATE TABLE IF NOT EXISTS favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    track_key TEXT NOT NULL,
    song_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, track_key)
  );
  CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (user_id, name)
  );
  CREATE TABLE IF NOT EXISTS playlist_tracks (
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    track_key TEXT NOT NULL,
    song_json TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, track_key)
  );
  CREATE TABLE IF NOT EXISTS listening_history (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    track_key TEXT NOT NULL,
    song_json TEXT NOT NULL,
    last_played_at INTEGER NOT NULL,
    play_count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, track_key)
  );
  CREATE INDEX IF NOT EXISTS history_recent ON listening_history(user_id, last_played_at DESC);
  CREATE TABLE IF NOT EXISTS search_history (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    query TEXT NOT NULL COLLATE NOCASE,
    last_searched_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, query)
  );
  INSERT OR IGNORE INTO settings (key, value) VALUES ('registration_enabled', 'false');
`);

let secret = db.prepare("SELECT value FROM app_meta WHERE key = 'token_secret'").get()?.value;
if (!secret) {
  secret = randomBytes(32).toString('hex');
  db.prepare("INSERT INTO app_meta (key, value) VALUES ('token_secret', ?)").run(secret);
}
const signingSecret = Buffer.from(secret, 'hex');

function scryptHash(password, salt = randomBytes(16)) {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, derived) => {
      if (error) reject(error);
      else resolve({ salt: salt.toString('hex'), hash: derived.toString('hex') });
    });
  });
}

async function createUser(username, password, role = 'user') {
  const credentials = await scryptHash(password);
  return insertUser(username, credentials, role);
}

function insertUser(username, credentials, role = 'user') {
  const result = db.prepare(`
    INSERT INTO users (username, salt, password_hash, role, active, created_at)
    VALUES (?, ?, ?, ?, 1, ?)
  `).run(username, credentials.salt, credentials.hash, role, Date.now());
  return Number(result.lastInsertRowid);
}

const usersExist = db.prepare('SELECT 1 AS found FROM users LIMIT 1').get();
if (!usersExist) {
  if (!bootstrapPassword || bootstrapPassword.length < 8) {
    throw new Error('Create the initial administrator with HOME_MUSIC_ADMIN_USERNAME and HOME_MUSIC_ADMIN_PASSWORD (at least 8 characters).');
  }
  try {
    await createUser(bootstrapUsername.trim(), bootstrapPassword, 'admin');
    console.log(`Created initial administrator account: ${bootstrapUsername.trim()}`);
  } catch (error) {
    if (!String(error.message).includes('UNIQUE constraint failed')) throw error;
  }
}

const upstream = new URL(process.env.MUSIC_API_URL || 'http://127.0.0.1:8080');
if (!['http:', 'https:'].includes(upstream.protocol)) throw new Error('MUSIC_API_URL must use HTTP or HTTPS.');
const defaultSources = 'netease,qq,kuwo,kugou,migu,qianqian,joox,bilibili,fivesing,jamendo';
const sources = [...new Set((process.env.MUSIC_SOURCES?.trim() || defaultSources).split(',').map(s => s.trim()).filter(s => /^[a-z0-9_]+$/.test(s)))];
if (!sources.length) throw new Error('Set MUSIC_SOURCES to one or more source names.');
const directAudioOrigins = new Set((process.env.MUSIC_DIRECT_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean));
const directAudioSuffixes = [];
for (const origin of directAudioOrigins) {
  if (/^https:\/\/\*\.(?:[a-z0-9-]+\.)+[a-z0-9-]+$/.test(origin)) {
    directAudioSuffixes.push(origin.slice('https://*'.length));
    continue;
  }
  if (URL.parse(origin)?.protocol !== 'https:' || new URL(origin).origin !== origin) {
    throw new Error('MUSIC_DIRECT_ORIGINS must contain HTTPS origins without paths or trailing slashes.');
  }
}
const directAudio = directAudioOrigins.size > 0;
const mediaPolicy = directAudio ? "media-src 'self' " + [...directAudioOrigins].join(' ') + '; ' : '';
const secureCookie = process.env.COOKIE_SECURE === '1';
const trustCloudflare = process.env.TRUST_CLOUDFLARE === '1';
const configuredPublicUrl = URL.parse(process.env.PUBLIC_APP_URL || '');
const publicAppOrigin = ['http:', 'https:'].includes(configuredPublicUrl?.protocol) ? configuredPublicUrl.origin : '';
const cookieName = secureCookie ? '__Host-home_music' : 'home_music';
const sessionAge = 30 * 24 * 60 * 60;
const inviteLifetime = 7 * 24 * 60 * 60 * 1000;
const registrationWindow = 10 * 60 * 1000;
const registrationAttemptLimit = 8;
const recommendationBatchSize = 6;
const recommendationLifetime = 10 * 60 * 1000;
const recommendedTrackLimit = 100;
let recommendationCache;
let recommendationRequest;
const failures = [];
const publicAssets = new Map(await Promise.all(Object.entries({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/qrcode.mjs': ['vendor/qrcode.mjs', 'text/javascript; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon-180.png': ['icon-180.png', 'image/png'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
}).map(async ([route, [file, type]]) => {
  const path = `public/${file}`;
  const body = standalone ? Buffer.from(getRawAsset(path)) : await readFile(join(appDirectory, path));
  return [route, { type, body }];
})));
const shellHash = createHash('sha256');
for (const { body } of publicAssets.values()) shellHash.update(body);
shellHash.update(publicAppOrigin);
const shellVersion = shellHash.digest('hex').slice(0, 16);
for (const route of ['/', '/sw.js']) {
  const asset = publicAssets.get(route);
  asset.body = Buffer.from(asset.body.toString('utf8').replaceAll('__SHELL_VERSION__', shellVersion)
    .replaceAll('__PUBLIC_APP_ORIGIN__', encodeURIComponent(publicAppOrigin)));
}
for (const route of ['/style.css', '/app.js', '/qrcode.mjs']) {
  publicAssets.set(`/assets/${shellVersion}${route}`, {
    ...publicAssets.get(route), cacheControl: 'public, max-age=31536000, immutable',
  });
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function sign(kind, value) {
  return createHmac('sha256', signingSecret).update(`${kind}:${value}`).digest('base64url');
}

const hashToken = token => createHash('sha256').update(token).digest('hex');
const text = (value, length = 240) => typeof value === 'string' ? value.trim().slice(0, length) : '';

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

function readCookie(req) {
  const value = (req.headers.cookie || '').split(/;\s*/).find(part => part.startsWith(`${cookieName}=`));
  return value?.slice(cookieName.length + 1) || '';
}

function setSessionCookie(res, token, age) {
  res.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${secureCookie ? '; Secure' : ''}`);
}

function sessionUser(req) {
  const token = readCookie(req);
  if (!token || token.length > 200) return null;
  const session = db.prepare(`
    SELECT users.id, users.username, users.role, users.active, sessions.expires_at
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ?
  `).get(hashToken(token));
  if (!session || !session.active || session.expires_at <= Date.now()) return null;
  return { id: session.id, username: session.username, role: session.role };
}

function createSession(userId) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, now + sessionAge * 1000, now);
  return token;
}

function issueSession(userId, res) {
  setSessionCookie(res, createSession(userId), sessionAge);
}

function manageIntegrationToken(req, res, userId) {
  if (req.method === 'GET') {
    const token = db.prepare(`SELECT hint, created_at AS createdAt, last_used_at AS lastUsedAt
      FROM integration_tokens WHERE user_id = ?`).get(userId);
    return json(res, 200, { token: token ?? null });
  }
  if (req.method === 'DELETE') {
    db.prepare('DELETE FROM integration_tokens WHERE user_id = ?').run(userId);
    return json(res, 200, { token: null });
  }
  if (!['POST', 'PUT'].includes(req.method)) return json(res, 405, { error: '不支持此操作。' });

  const creating = req.method === 'POST';
  const value = 'jt_' + randomBytes(32).toString('base64url');
  const hint = value.slice(-6);
  const createdAt = Date.now();
  const statement = creating
    ? `INSERT INTO integration_tokens (token_hash, hint, created_at, user_id) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO NOTHING`
    : `UPDATE integration_tokens SET token_hash = ?, hint = ?, created_at = ?, last_used_at = NULL WHERE user_id = ?`;
  const { changes } = db.prepare(statement).run(hashToken(value), hint, createdAt, userId);
  if (!changes) return json(res, 409, { error: '授权状态已变化，请重新打开外部设备授权。' });
  return json(res, creating ? 201 : 200, { token: { hint, createdAt, lastUsedAt: null }, value });
}

function authorizeMusicRequest(req, res, route) {
  const match = /^Bearer (jt_[A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization);
  const digest = match && hashToken(match[1]);
  const token = digest && db.prepare(`SELECT t.user_id, t.last_used_at FROM integration_tokens t
    JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND u.active = 1`).get(digest);
  if (!token) return json(res, 401, { error: '设备令牌无效或已撤销。' });
  const allowed = (req.method === 'GET' && route === '/api/search') ||
    (req.method === 'POST' && route === '/api/playback/alternatives') ||
    (['GET', 'HEAD'].includes(req.method) && route === '/api/stream');
  if (!allowed) return json(res, 403, { error: '设备令牌仅可用于搜索和播放。' });
  const now = Date.now();
  // Range requests for one track can arrive in bursts.
  if (!token.last_used_at || now - token.last_used_at >= 60_000) {
    db.prepare('UPDATE integration_tokens SET last_used_at = ? WHERE token_hash = ?').run(now, digest);
  }
  return { id: token.user_id };
}

async function readJSON(req, limit = 65_536) {
  let body = '';
  for await (const chunk of req.setEncoding('utf8')) {
    body += chunk;
    if (body.length > limit) throw new Error('Request body is too large.');
  }
  try { return JSON.parse(body); } catch { return null; }
}

function validUsername(value) {
  const username = text(value, 48).normalize('NFC');
  return username.length >= 1 && !/[\u0000-\u001f\u007f]/.test(username) ? username : '';
}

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

function normalizeSavedSong(song) {
  if (!song || typeof song !== 'object' || typeof song.token !== 'string') return null;
  const data = unseal('track', song.token);
  if (data === null) return null;
  let track;
  try { track = JSON.parse(Buffer.from(data, 'base64url').toString()); } catch { return null; }
  if (!track?.id || !sources.includes(track.source) || `${track.source}:${track.id}` !== song.key) return null;
  return {
    key: song.key, token: song.token, source: track.source,
    name: text(song.name) || '未知歌曲', artist: text(song.artist) || '未知歌手', album: text(song.album),
    duration: Math.max(0, Number(song.duration) || 0), cover: displayCover(text(song.cover, 1500)),
    preview: Boolean(song.preview),
  };
}

async function login(req, res) {
  const now = Date.now();
  while (failures.length && failures[0] <= now - 60_000) failures.shift();
  if (failures.length >= 8) return json(res, 429, { error: '尝试次数过多，请一分钟后再试。' });
  const body = await readJSON(req, 2048);
  const username = validUsername(body?.username);
  const supplied = typeof body?.password === 'string' ? body.password : '';
  const user = username ? db.prepare('SELECT * FROM users WHERE username = ?').get(username) : null;
  let valid = false;
  if (user) {
    const result = await scryptHash(supplied, Buffer.from(user.salt, 'hex'));
    valid = user.active === 1 && equalText(result.hash, user.password_hash);
  }
  if (!valid) {
    if (failures.length < 8) failures.push(Date.now());
    return json(res, 401, { error: '账户名或密码不正确。' });
  }
  failures.length = 0;
  issueSession(user.id, res);
  return json(res, 200, { user: { id: user.id, username: user.username, role: user.role } });
}

function registrationEnabled() {
  return db.prepare("SELECT value FROM settings WHERE key = 'registration_enabled'").get()?.value === 'true';
}

function registrationClientKey(req) {
  const forwarded = req.headers['cf-connecting-ip'];
  const address = trustCloudflare && typeof forwarded === 'string' && isIP(forwarded)
    ? forwarded : req.socket.remoteAddress;
  if (isIP(address) !== 6) return sign('registration-ip', address || 'unknown');

  const ipv6 = new URL('http://[' + address.split('%')[0] + ']/').hostname.slice(1, -1);
  const mapped = ipv6.match(/^::ffff:([\da-f]+):([\da-f]+)$/);
  if (mapped) {
    const [high, low] = mapped.slice(1).map(part => parseInt(part, 16));
    return sign('registration-ip', [high >> 8, high & 255, low >> 8, low & 255].join('.'));
  }

  // Group IPv6 privacy addresses from the same /64.
  const [start, end] = ipv6.split('::');
  const prefix = start ? start.split(':') : [];
  if (end !== undefined) {
    const suffix = end ? end.split(':') : [];
    prefix.push(...Array(8 - prefix.length - suffix.length).fill('0'), ...suffix);
  }
  return sign('registration-ip', prefix.slice(0, 4).join(':'));
}

function registrationRetryAfter(req) {
  const key = registrationClientKey(req);
  const now = Date.now();
  const accepted = db.prepare(`
    INSERT INTO registration_limits (client_key, attempts, expires_at) VALUES (?, 1, ?)
    ON CONFLICT(client_key) DO UPDATE SET
      attempts = CASE WHEN expires_at <= ? THEN 1 ELSE attempts + 1 END,
      expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
    WHERE expires_at <= ? OR attempts < ?
  `).run(key, now + registrationWindow, now, now, now, registrationAttemptLimit);
  if (accepted.changes) return 0;
  const limit = db.prepare('SELECT expires_at FROM registration_limits WHERE client_key = ?').get(key);
  return Math.max(1, Math.ceil(((limit?.expires_at ?? now) - now) / 1000));
}

const availableInvite = db.prepare(`
  SELECT id FROM registration_invites
  WHERE code_hash = ? AND expires_at > ? AND used_at IS NULL AND revoked_at IS NULL
`);
const invalidInvite = { error: '邀请码无效、已使用或已过期，请向管理员获取新码。' };
const registrationClosed = { error: '当前未开放注册。' };

async function register(req, res) {
  if (!registrationEnabled()) return json(res, 403, registrationClosed);
  const retryAfter = registrationRetryAfter(req);
  if (retryAfter) {
    res.setHeader('Retry-After', retryAfter);
    return json(res, 429, { error: `注册尝试过多，请在约 ${Math.ceil(retryAfter / 60)} 分钟后重试。` });
  }
  const body = await readJSON(req, 4096);
  const username = validUsername(body?.username);
  const supplied = typeof body?.password === 'string' ? body.password : '';
  const code = typeof body?.inviteCode === 'string' ? body.inviteCode.trim().replaceAll('-', '').toLowerCase() : '';
  if (!username || supplied.length < 8 || supplied.length > 256) {
    return json(res, 400, { error: '请填写账户名和 8 至 256 个字符的密码。' });
  }
  if (!/^[a-f0-9]{24}$/.test(code)) return json(res, 400, invalidInvite);
  const codeHash = hashToken(code);
  if (!availableInvite.get(codeHash, Date.now())) return json(res, 400, invalidInvite);

  const credentials = await scryptHash(supplied);
  if (req.musicSignal.aborted) return;
  let id, session;
  db.exec('BEGIN IMMEDIATE');
  try {
    const enabled = registrationEnabled();
    const now = Date.now();
    const invite = enabled && availableInvite.get(codeHash, now);
    if (!invite) {
      db.exec('ROLLBACK');
      return enabled ? json(res, 400, invalidInvite) : json(res, 403, registrationClosed);
    }
    id = insertUser(username, credentials);
    db.prepare('UPDATE registration_invites SET used_by = ?, used_at = ? WHERE id = ?').run(id, now, invite.id);
    session = createSession(id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    if (String(error.message).includes('UNIQUE constraint failed: users.username')) {
      return json(res, 409, { error: '这个账户名已被使用。' });
    }
    throw error;
  }
  setSessionCookie(res, session, sessionAge);
  return json(res, 201, { user: { id, username, role: 'user' } });
}

async function upstreamJSON(url, signal) {
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(url, { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Music API HTTP ${response.status}`);
  }
  const envelope = await response.json();
  if (envelope.code !== 200 || !envelope.data || typeof envelope.data !== 'object') throw new Error('Invalid music API response');
  return envelope.data;
}

async function fetchRecommendations() {
  const target = new URL('/api/v1/playlist/recommend', upstream);
  for (const source of sources) target.searchParams.append('sources', source);
  const data = await upstreamJSON(target);
  if (!Array.isArray(data)) throw new Error('Invalid recommended playlist list');
  const playlists = new Map();
  for (const item of data) {
    const id = text(item?.id, 200);
    const source = item?.source;
    const name = text(item?.name);
    if (!id || !name || !sources.includes(source)) continue;
    const key = Buffer.from(JSON.stringify({ id, source })).toString('base64url');
    playlists.set(key, { name, source, cover: displayCover(text(item.cover, 1500)), token: `${key}.${sign('playlist', key)}` });
  }
  const shuffled = [...playlists.values()];
  for (let index = shuffled.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
  }
  recommendationCache = { playlists: shuffled, expiresAt: Date.now() + recommendationLifetime };
  return shuffled;
}

async function recommendations(res, url) {
  const batch = Number(url.searchParams.get('batch') ?? 0);
  if (!Number.isSafeInteger(batch) || batch < 0) return json(res, 400, { error: '推荐批次无效。' });
  let playlists = recommendationCache?.playlists;
  if (!recommendationCache || recommendationCache.expiresAt <= Date.now()) {
    recommendationRequest ??= fetchRecommendations().finally(() => { recommendationRequest = undefined; });
    playlists = await recommendationRequest;
  }
  const batchCount = Math.ceil(playlists.length / recommendationBatchSize);
  const current = batchCount ? batch % batchCount : 0;
  const start = current * recommendationBatchSize;
  return json(res, 200, {
    playlists: playlists.slice(start, start + recommendationBatchSize),
    nextBatch: batchCount > 1 ? (current + 1) % batchCount : null,
  });
}

async function fetchPlaylistTracks(id, source, signal) {
  const target = new URL('/api/v1/playlist/detail', upstream);
  target.search = new URLSearchParams({ id, source });
  const data = await upstreamJSON(target, signal);
  if (!Array.isArray(data)) throw new Error('Invalid playlist tracks');
  return data;
}

function mapPlaylistTracks(tracks, limit = Infinity) {
  const songs = new Map();
  for (const item of tracks) {
    const song = mapSong(item, sources);
    if (song && !songs.has(song.key)) songs.set(song.key, song);
    if (songs.size >= limit) break;
  }
  return [...songs.values()];
}

async function recommendedTracks(req, res, url) {
  const token = unseal('playlist', url.searchParams.get('playlist') ?? '');
  if (token === null) return json(res, 400, { error: '歌单已失效，请重新打开推荐列表。' });
  const { id, source } = JSON.parse(Buffer.from(token, 'base64url').toString());
  if (!sources.includes(source)) return json(res, 400, { error: '这个歌单的音源未启用。' });
  const tracks = await fetchPlaylistTracks(id, source, req.musicSignal);
  const songs = mapPlaylistTracks(tracks, recommendedTrackLimit + 1);
  return json(res, 200, {
    songs: songs.slice(0, recommendedTrackLimit),
    truncated: songs.length > recommendedTrackLimit,
  });
}

function publicPlaylistLink(url) {
  const page = url.hash.startsWith('#/') ? new URL(url.hash.slice(1), url.origin) : url;
  const { hostname } = url;
  let id, source, canonical;
  if (['music.163.com', 'y.music.163.com'].includes(hostname) && /^\/(?:m\/)?playlist\/?$/.test(page.pathname)) {
    id = page.searchParams.get('id') || url.searchParams.get('id');
    source = 'netease';
    canonical = `https://music.163.com/playlist?id=${id}`;
  } else if (['y.qq.com', 'i.y.qq.com', 'i2.y.qq.com'].includes(hostname)) {
    id = /^\/n\/ryqq\/playlist\/(\d+)\/?$/.exec(page.pathname)?.[1]
      || /^\/n\/yqq\/playsquare\/(\d+)\.html$/.exec(page.pathname)?.[1];
    if (/^\/n(?:2\/m\/share\/details\/taoge|3\/other\/pages\/details\/playlist)\.html$/.test(page.pathname)) {
      id = page.searchParams.get('id') || page.searchParams.get('disstid');
    }
    source = 'qq';
    canonical = `https://y.qq.com/n/ryqq/playlist/${id}`;
  } else if (hostname === 'music.migu.cn' && /^\/(?:v5\/)?playlist\/?$/.test(page.pathname)) {
    id = page.searchParams.get('playlistId') || url.searchParams.get('playlistId');
    source = 'migu';
    canonical = `https://music.migu.cn/v5/#/playlist?playlistId=${id}&playlistType=ordinary`;
  }
  return /^\d{1,24}$/.test(id ?? '') ? { id, source, canonical } : null;
}

async function resolvePlaylistLink(value, signal) {
  const address = text(value, 2000).match(/https?:\/\/[^\s<>"'，。！？；、）】]+/i)?.[0];
  let url = URL.parse(address ?? '');
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  for (let redirects = 0; url && redirects <= 4; redirects++) {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return null;
    const playlist = publicPlaylistLink(url);
    if (playlist) return playlist;
    const neteaseShort = url.hostname === '163cn.tv' && /^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname);
    const qqShort = (url.hostname === 'y.qq.com' || /^c[1-9]?\.y\.qq\.com$/.test(url.hostname))
      && url.pathname === '/base/fcgi-bin/u';
    if (!neteaseShort && !qqShort) return null;
    url.protocol = 'https:';
    const response = await fetch(url, { redirect: 'manual', signal: timeout });
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location || response.status < 300 || response.status >= 400) return null;
    url = URL.parse(location, url);
  }
  return null;
}

function insertPlaylist(userId, name, songs = []) {
  const now = Date.now();
  db.exec('BEGIN');
  try {
    const playlist = db.prepare('INSERT INTO playlists (user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(userId, name, now, now);
    const id = Number(playlist.lastInsertRowid);
    if (songs.length) {
      const insert = db.prepare('INSERT INTO playlist_tracks (playlist_id, position, track_key, song_json, added_at) VALUES (?, ?, ?, ?, ?)');
      songs.forEach((song, position) => insert.run(id, position, song.key, JSON.stringify(song), now));
    }
    db.exec('COMMIT');
    return { id, name };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function importPlaylist(req, res, user) {
  const body = await readJSON(req, 8192);
  let playlist;
  try {
    playlist = await resolvePlaylistLink(body?.link, req.musicSignal);
  } catch {
    return json(res, 502, { error: '暂时无法打开分享链接，请重试或粘贴浏览器中的歌单地址。' });
  }
  if (!playlist) return json(res, 400, { error: '请输入网易云、QQ 音乐或咪咕的公开歌单链接。' });
  const { id, source, canonical } = playlist;
  if (!sources.includes(source)) return json(res, 400, { error: '这个歌单的音源未启用。' });
  const target = new URL('/api/v1/music/search', upstream);
  target.search = new URLSearchParams({ q: canonical, type: 'playlist', sources: source });
  let metadata, tracks;
  try {
    const data = await upstreamJSON(target, req.musicSignal);
    metadata = data.playlists?.find(item => item.id === id && item.source === source);
    if (!metadata) return json(res, 422, { error: '读不到这个歌单，请确认链接有效且歌单可以公开访问。' });
    tracks = await fetchPlaylistTracks(id, source, req.musicSignal);
  } catch {
    return json(res, 502, { error: '暂时无法读取歌单，请确认歌单可以公开访问后重试。' });
  }
  if (req.musicSignal.aborted) return;
  const name = text(body?.name, 80) || text(metadata.name, 80) || '导入的歌单';
  const songs = mapPlaylistTracks(tracks);
  if (!songs.length) return json(res, 422, { error: '这个歌单没有可导入的歌曲。' });
  const reported = Number(metadata.track_count);
  const skipped = Math.max(tracks.length, Number.isSafeInteger(reported) ? reported : 0) - songs.length;
  try {
    return json(res, 201, { ...insertPlaylist(user.id, name, songs), count: songs.length, skipped });
  } catch (error) {
    if (String(error.message).includes('UNIQUE constraint failed: playlists.')) {
      return json(res, 409, { error: '你已有同名歌单，请填写一个新名称后导入。' });
    }
    throw error;
  }
}

async function fetchSongs(q, allowedSources, signal) {
  const target = new URL('/api/v1/music/search', upstream);
  target.searchParams.set('q', q);
  target.searchParams.set('type', 'song');
  for (const source of allowedSources) target.searchParams.append('sources', source);
  const data = await upstreamJSON(target, signal);
  if (data.songs != null && !Array.isArray(data.songs)) throw new Error('Invalid song list');
  const unique = new Map();
  for (const raw of data.songs || []) {
    const song = mapSong(raw, allowedSources);
    if (song && !unique.has(song.key)) unique.set(song.key, song);
  }
  return [...unique.values()];
}

function normalizeTrackLabel(value) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizeTrackArtists(value) {
  return normalizeTrackLabel(value).split(/\s*(?:\/|、|;|&|\bfeat\.?\s+)\s*/).map(artist => artist
    .replace(/^八三夭\s*[乐樂][团團]$/, '八三夭')).sort().join('/');
}

const shortEdition = /(?:[（(][^）)]*(?:片段|试听|試聽|铃声|鈴聲|\bpreview\b)[^）)]*[）)])$/i;

async function playbackAlternatives(req, res) {
  const { song: submitted } = await readJSON(req, 16_384) ?? {};
  const song = normalizeSavedSong(submitted);
  if (!song) return json(res, 400, { error: '歌曲信息无效。' });
  const { duration } = JSON.parse(Buffer.from(unseal('track', song.token), 'base64url').toString());
  const title = normalizeTrackLabel(song.name);
  const artists = normalizeTrackArtists(song.artist);
  const allowedSources = sources.filter(source => source !== song.source && !['bilibili', 'spotify'].includes(source));
  if (!allowedSources.length || title === '未知歌曲' || !artists || artists === '未知歌手' || /https?:\/\//i.test(`${song.name} ${song.artist}`)) {
    return json(res, 200, { songs: [] });
  }
  const knownDuration = duration > 60 || shortEdition.test(song.name);
  const tolerance = Math.max(6, Math.min(12, duration * 0.045));
  const queries = [...new Set([text(`${song.name} ${song.artist}`, 100), text(song.name, 100)])];
  const candidates = new Map();
  const timeout = AbortSignal.any([req.musicSignal, AbortSignal.timeout(8500)]);
  for (const query of queries) {
    if (timeout.aborted) break;
    try {
      const results = (await searchAllSources(query, allowedSources, timeout)).flat();
      for (const match of results) {
        if (normalizeTrackLabel(match.name) !== title || normalizeTrackArtists(match.artist) !== artists || match.preview || !match.duration) continue;
        if (knownDuration ? Math.abs(duration - match.duration) > tolerance : match.duration <= 60) continue;
        candidates.set(match.key, match);
      }
      if (candidates.size) break;
    } catch { /* Try the next search term while the request is still active. */ }
  }
  const sorted = [...candidates.values()].sort((a, b) =>
    Number(b.source === 'migu') - Number(a.source === 'migu') ||
    (knownDuration ? Math.abs(a.duration - duration) - Math.abs(b.duration - duration) : 0));
  const usedSources = new Set();
  const first = [], remaining = [];
  for (const match of sorted) {
    (usedSources.has(match.source) ? remaining : first).push(match);
    usedSources.add(match.source);
  }
  return json(res, 200, { songs: [...first, ...remaining].slice(0, 5) });
}

async function search(req, res, url, userId) {
  const q = (url.searchParams.get('q') || '').trim();
  const selected = url.searchParams.get('source');
  if (!q || q.length > 100 || /^https?:\/\//i.test(q)) return json(res, 400, { error: '请输入 1–100 字的歌名或歌手。' });
  if (selected && !sources.includes(selected)) return json(res, 400, { error: '不支持这个音源。' });
  const allowedSources = selected ? [selected] : sources;
  const grouped = selected
    ? [await fetchSongs(q, allowedSources, req.musicSignal)]
    : await searchAllSources(q, allowedSources, req.musicSignal);
  const songs = [];
  for (let i = 0; songs.length < 60 && grouped.some(group => i < group.length); i++) {
    for (const group of grouped) if (group[i] && songs.length < 60) songs.push(group[i]);
  }
  db.prepare(`INSERT INTO search_history (user_id, query, last_searched_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id, query) DO UPDATE SET query = excluded.query, last_searched_at = excluded.last_searched_at`)
    .run(userId, q, Date.now());
  db.prepare(`DELETE FROM search_history WHERE user_id = ? AND rowid NOT IN
    (SELECT rowid FROM search_history WHERE user_id = ? ORDER BY last_searched_at DESC, rowid DESC LIMIT 20)`)
    .run(userId, userId);
  return json(res, 200, { songs });
}

async function searchAllSources(q, allowedSources, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  const results = await Promise.allSettled(allowedSources.map(source => fetchSongs(q, [source], deadline)));
  signal.throwIfAborted();
  if (results.every(result => result.status === 'rejected')) throw results[0].reason;
  return results.map(result => result.status === 'fulfilled' ? result.value : []);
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

async function redirectDirectAudio(req, res, target) {
  target.pathname = '/api/v1/music/url';
  try {
    const signal = AbortSignal.any([req.musicSignal, AbortSignal.timeout(3000)]);
    const data = await upstreamJSON(target, signal);
    const audioUrl = typeof data.url === 'string' ? URL.parse(data.url) : null;
    if (audioUrl?.protocol === 'http:') audioUrl.protocol = 'https:';
    if (audioUrl?.protocol === 'https:' && !audioUrl.username && !audioUrl.password &&
        (directAudioOrigins.has(audioUrl.origin) ||
          (!audioUrl.port && directAudioSuffixes.some(suffix => audioUrl.hostname.endsWith(suffix))))) {
      res.writeHead(307, { Location: audioUrl.href, 'Cache-Control': 'private, no-store' });
      return res.end();
    }
  } catch { /* The player can continue to the next source. */ }
  if (!req.musicSignal.aborted) return json(res, 404, { error: '当前音源无法直连。' });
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
    if (req.method === 'HEAD') {
      response.destroy();
      return res.end();
    }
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

function songFromRow(row) {
  try { return JSON.parse(row.song_json); } catch { return null; }
}

function getLibrary(userId) {
  const favorites = db.prepare('SELECT song_json FROM favorites WHERE user_id = ? ORDER BY created_at DESC').all(userId)
    .map(songFromRow).filter(Boolean);
  const playlists = db.prepare(`SELECT id, name, created_at, updated_at FROM playlists WHERE user_id = ? ORDER BY updated_at DESC`).all(userId)
    .map(playlist => ({
      ...playlist,
      tracks: db.prepare('SELECT song_json FROM playlist_tracks WHERE playlist_id = ? ORDER BY position, added_at').all(playlist.id)
        .map(songFromRow).filter(Boolean),
    }));
  const history = db.prepare(`SELECT song_json, last_played_at, play_count FROM listening_history
    WHERE user_id = ? ORDER BY last_played_at DESC LIMIT 100`).all(userId)
    .map(row => ({ song: songFromRow(row), lastPlayedAt: row.last_played_at, playCount: row.play_count }))
    .filter(row => row.song);
  return { favorites, playlists, history };
}

function requireUser(req, res, admin = false) {
  const user = sessionUser(req);
  if (!user) {
    json(res, 401, { error: '请先登录。' });
    return null;
  }
  if (admin && user.role !== 'admin') {
    json(res, 403, { error: '没有管理权限。' });
    return null;
  }
  return user;
}

async function handleApi(req, res, url) {
  const route = url.pathname;
  const isGet = req.method === 'GET';
  if (!isGet && req.method !== 'HEAD') {
    if ((req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
        req.headers['content-type']?.split(';')[0] !== 'application/json') {
      return json(res, 403, { error: '请求来源无效。' });
    }
  }
  if (isGet && route === '/api/public-config') {
    return json(res, 200, { registrationEnabled: registrationEnabled() });
  }
  if (req.method === 'POST' && ['/api/login', '/api/register', '/api/logout'].includes(route)) {
    if (route === '/api/login') return await login(req, res);
    if (route === '/api/register') return await register(req, res);
    const token = readCookie(req);
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    setSessionCookie(res, '', 0);
    return json(res, 200, { ok: true });
  }
  const user = /^Bearer\b/i.test(req.headers.authorization || '')
    ? authorizeMusicRequest(req, res, route)
    : requireUser(req, res, route.startsWith('/api/admin/'));
  if (!user) return;
  if (route === '/api/account/integration-token') return manageIntegrationToken(req, res, user.id);
  if (isGet && route === '/api/session') return json(res, 200, { user, sources, directAudio });
  if (isGet && route === '/api/library') return json(res, 200, getLibrary(user.id));
  if (isGet && route === '/api/search') return await search(req, res, url, user.id);
  if (route === '/api/playback/alternatives' && req.method === 'POST') return await playbackAlternatives(req, res);
  if (isGet && route === '/api/search-history') {
    const searches = db.prepare(`SELECT query FROM search_history WHERE user_id = ?
      ORDER BY last_searched_at DESC, rowid DESC LIMIT 20`).all(user.id);
    return json(res, 200, { searches: searches.map(item => item.query) });
  }
  if (req.method === 'DELETE' && route === '/api/search-history') {
    db.prepare('DELETE FROM search_history WHERE user_id = ?').run(user.id);
    return json(res, 200, { ok: true });
  }
  if (isGet && route === '/api/recommendations') return await recommendations(res, url);
  if (isGet && route === '/api/recommendations/tracks') return await recommendedTracks(req, res, url);

  if (route === '/api/favorites' && req.method === 'POST') {
    const body = await readJSON(req);
    const song = normalizeSavedSong(body?.song);
    if (!song) return json(res, 400, { error: '歌曲信息无效，请重新搜索。' });
    db.prepare('INSERT OR REPLACE INTO favorites (user_id, track_key, song_json, created_at) VALUES (?, ?, ?, ?)')
      .run(user.id, song.key, JSON.stringify(song), Date.now());
    return json(res, 200, { ok: true });
  }
  if (route === '/api/favorites' && req.method === 'DELETE') {
    const body = await readJSON(req);
    db.prepare('DELETE FROM favorites WHERE user_id = ? AND track_key = ?').run(user.id, text(body?.key, 700));
    return json(res, 200, { ok: true });
  }
  if (route === '/api/playlists/import' && req.method === 'POST') return await importPlaylist(req, res, user);
  if (route === '/api/playlists' && req.method === 'POST') {
    const body = await readJSON(req);
    const name = text(body?.name, 80);
    if (!name) return json(res, 400, { error: '歌单名称不能为空。' });
    try {
      return json(res, 201, insertPlaylist(user.id, name));
    } catch (error) {
      if (String(error.message).includes('UNIQUE constraint failed')) return json(res, 409, { error: '你已经创建了同名歌单。' });
      throw error;
    }
  }
  const playlistMatch = route.match(/^\/api\/playlists\/(\d+)(?:\/(tracks))?$/);
  if (playlistMatch) {
    const playlistId = Number(playlistMatch[1]);
    const ownsPlaylist = db.prepare('SELECT id FROM playlists WHERE id = ? AND user_id = ?').get(playlistId, user.id);
    if (!ownsPlaylist) return json(res, 404, { error: '歌单不存在。' });
    if (!playlistMatch[2] && req.method === 'PATCH') {
      const body = await readJSON(req, 1_048_576);
      const name = body?.name === undefined ? null : text(body.name, 80);
      const removed = body?.removeTracks ?? [];
      if (name === '') return json(res, 400, { error: '歌单名称不能为空。' });
      if (!Array.isArray(removed) || removed.some(key => typeof key !== 'string' || !key || key.length > 700)) {
        return json(res, 400, { error: '要移除的歌曲信息无效。' });
      }
      if (name === null && !removed.length) return json(res, 400, { error: '没有可保存的更改。' });
      db.exec('BEGIN');
      try {
        const update = db.prepare('UPDATE playlists SET name = COALESCE(?, name), updated_at = ? WHERE id = ? AND user_id = ?')
          .run(name, Date.now(), playlistId, user.id);
        if (update.changes && removed.length) {
          const remove = db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_key = ?');
          for (const key of new Set(removed)) remove.run(playlistId, key);
        }
        db.exec('COMMIT');
        return update.changes ? json(res, 200, { ok: true }) : json(res, 404, { error: '歌单不存在。' });
      } catch (error) {
        db.exec('ROLLBACK');
        if (String(error.message).includes('UNIQUE constraint failed')) return json(res, 409, { error: '你已经创建了同名歌单。' });
        throw error;
      }
    }
    if (!playlistMatch[2] && req.method === 'DELETE') {
      db.prepare('DELETE FROM playlists WHERE id = ? AND user_id = ?').run(playlistId, user.id);
      return json(res, 200, { ok: true });
    }
    if (playlistMatch[2] && req.method === 'POST') {
      const body = await readJSON(req);
      const song = normalizeSavedSong(body?.song);
      if (!song) return json(res, 400, { error: '歌曲信息无效，请重新搜索。' });
      const nextPosition = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS position FROM playlist_tracks WHERE playlist_id = ?').get(playlistId).position;
      db.prepare(`INSERT OR IGNORE INTO playlist_tracks (playlist_id, position, track_key, song_json, added_at)
        VALUES (?, ?, ?, ?, ?)`)
        .run(playlistId, nextPosition, song.key, JSON.stringify(song), Date.now());
      db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(Date.now(), playlistId);
      return json(res, 200, { ok: true });
    }
    if (playlistMatch[2] && req.method === 'DELETE') {
      const body = await readJSON(req);
      db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_key = ?').run(playlistId, text(body?.key, 700));
      db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(Date.now(), playlistId);
      return json(res, 200, { ok: true });
    }
  }
  if (route === '/api/history' && req.method === 'POST') {
    const body = await readJSON(req);
    const song = normalizeSavedSong(body?.song);
    if (!song) return json(res, 400, { error: '歌曲信息无效，请重新搜索。' });
    db.prepare(`INSERT INTO listening_history (user_id, track_key, song_json, last_played_at, play_count)
      VALUES (?, ?, ?, ?, 1)
      ON CONFLICT(user_id, track_key) DO UPDATE SET song_json = excluded.song_json,
        last_played_at = excluded.last_played_at, play_count = listening_history.play_count + 1`)
      .run(user.id, song.key, JSON.stringify(song), Date.now());
    db.prepare(`DELETE FROM listening_history WHERE user_id = ? AND track_key NOT IN
      (SELECT track_key FROM listening_history WHERE user_id = ? ORDER BY last_played_at DESC LIMIT 100)`)
      .run(user.id, user.id);
    return json(res, 200, { ok: true });
  }
  if (route === '/api/history' && req.method === 'DELETE') {
    db.prepare('DELETE FROM listening_history WHERE user_id = ?').run(user.id);
    return json(res, 200, { ok: true });
  }
  if (route === '/api/account/password' && req.method === 'POST') {
    const body = await readJSON(req, 4096);
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
    const row = db.prepare('SELECT salt, password_hash FROM users WHERE id = ?').get(user.id);
    const current = await scryptHash(currentPassword, Buffer.from(row.salt, 'hex'));
    if (!equalText(current.hash, row.password_hash)) return json(res, 400, { error: '当前密码不正确。' });
    if (newPassword.length < 8 || newPassword.length > 256) return json(res, 400, { error: '新密码至少需要 8 个字符。' });
    const credentials = await scryptHash(newPassword);
    db.prepare('UPDATE users SET salt = ?, password_hash = ? WHERE id = ?').run(credentials.salt, credentials.hash, user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    issueSession(user.id, res);
    return json(res, 200, { ok: true });
  }

  if (route === '/api/admin/settings' && req.method === 'GET') {
    return json(res, 200, { registrationEnabled: registrationEnabled() });
  }
  if (route === '/api/admin/settings' && req.method === 'PUT') {
    const body = await readJSON(req, 4096);
    const value = body?.registrationEnabled ? 'true' : 'false';
    db.prepare("UPDATE settings SET value = ? WHERE key = 'registration_enabled'").run(value);
    return json(res, 200, { registrationEnabled: value === 'true' });
  }
  if (route === '/api/admin/invites' && isGet) {
    const invites = db.prepare(`
      SELECT i.id, i.code_hint AS hint, i.note, i.expires_at AS expiresAt, u.username AS usedBy,
        CASE WHEN i.used_at IS NOT NULL THEN 'used'
             WHEN i.revoked_at IS NOT NULL THEN 'revoked'
             WHEN i.expires_at <= ? THEN 'expired'
             ELSE 'active' END AS status
      FROM registration_invites i LEFT JOIN users u ON u.id = i.used_by
      ORDER BY (status = 'active') DESC, i.id DESC
    `).all(Date.now());
    return json(res, 200, { invites });
  }
  if (route === '/api/admin/invites' && req.method === 'POST') {
    const body = await readJSON(req, 1024);
    const code = randomBytes(12).toString('hex');
    const now = Date.now();
    const expiresAt = now + inviteLifetime;
    const invite = db.prepare(`
      INSERT INTO registration_invites (code_hash, code_hint, note, created_by, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(hashToken(code), code.slice(-6).toUpperCase(), text(body?.note, 60), user.id, now, expiresAt);
    return json(res, 201, { id: Number(invite.lastInsertRowid), code: code.toUpperCase().match(/.{6}/g).join('-'), expiresAt });
  }
  const inviteMatch = route.match(/^\/api\/admin\/invites\/(\d+)$/);
  if (inviteMatch && req.method === 'DELETE') {
    const now = Date.now();
    const result = db.prepare(`
      UPDATE registration_invites SET revoked_at = ?
      WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
    `).run(now, Number(inviteMatch[1]), now);
    return result.changes ? json(res, 200, { ok: true }) : json(res, 404, { error: '该邀请码已不可用。' });
  }
  if (route === '/api/admin/users' && isGet) {
    const users = db.prepare('SELECT id, username, role, active, created_at FROM users ORDER BY id').all();
    return json(res, 200, { users });
  }
  if (route === '/api/admin/users' && req.method === 'POST') {
    const body = await readJSON(req, 4096);
    const username = validUsername(body?.username);
    const newPassword = typeof body?.password === 'string' ? body.password : '';
    const role = body?.role === 'admin' ? 'admin' : 'user';
    if (!username || newPassword.length < 8 || newPassword.length > 256) return json(res, 400, { error: '请填写账户名和至少 8 个字符的密码。' });
    try {
      const id = await createUser(username, newPassword, role);
      return json(res, 201, { id, username, role, active: 1, created_at: Date.now() });
    } catch (error) {
      if (String(error.message).includes('UNIQUE constraint failed')) return json(res, 409, { error: '这个账户名已被使用。' });
      throw error;
    }
  }
  const userMatch = route.match(/^\/api\/admin\/users\/(\d+)$/);
  if (userMatch && req.method === 'PATCH') {
    const targetId = Number(userMatch[1]);
    const target = db.prepare('SELECT id, role, active FROM users WHERE id = ?').get(targetId);
    if (!target) return json(res, 404, { error: '账户不存在。' });
    const body = await readJSON(req, 4096);
    const nextRole = body?.role === 'admin' || body?.role === 'user' ? body.role : target.role;
    const nextActive = typeof body?.active === 'boolean' ? Number(body.active) : target.active;
    if (targetId === user.id && (nextActive === 0 || nextRole !== 'admin')) return json(res, 400, { error: '不能停用或降级当前管理员账户。' });
    if (target.role === 'admin' && target.active && (nextActive === 0 || nextRole !== 'admin')) {
      const activeAdmins = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND active = 1").get().count;
      if (activeAdmins <= 1) return json(res, 400, { error: '系统至少需要一名启用的管理员。' });
    }
    const newPassword = typeof body?.password === 'string' ? body.password : '';
    let credentials = null;
    if (newPassword) {
      if (newPassword.length < 8 || newPassword.length > 256) return json(res, 400, { error: '新密码至少需要 8 个字符。' });
      credentials = await scryptHash(newPassword);
    }
    if (credentials) {
      db.prepare('UPDATE users SET role = ?, active = ?, salt = ?, password_hash = ? WHERE id = ?')
        .run(nextRole, nextActive, credentials.salt, credentials.hash, targetId);
    } else {
      db.prepare('UPDATE users SET role = ?, active = ? WHERE id = ?').run(nextRole, nextActive, targetId);
    }
    if (credentials || !nextActive) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
    return json(res, 200, { ok: true });
  }

  if (route === '/api/stream' || route === '/api/lyrics') {
    const target = trackURL(route === '/api/stream' ? '/api/v1/music/stream' : '/api/v1/music/lyric', url.searchParams.get('track') ?? '');
    if (!target) return json(res, 400, { error: '曲目已失效，请重新搜索。' });
    if (route === '/api/stream') {
      if (isGet && url.searchParams.get('direct') === '1') {
        if (directAudio) return await redirectDirectAudio(req, res, target);
        return json(res, 404, { error: '当前未启用音源直连。' });
      }
      return streamAudio(req, res, target);
    }
    const lyrics = await upstreamJSON(target, req.musicSignal);
    return json(res, 200, { lyric: text(lyrics.lyric, 65_000) });
  }
  return json(res, 404, { error: '页面不存在。' });
}

const server = createServer(async (req, res) => {
  const controller = new AbortController();
  req.musicSignal = controller.signal;
  res.once('close', () => controller.abort());
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https:; " + mediaPolicy +
    "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  try {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname;
    const isGet = req.method === 'GET';
    if (isGet || req.method === 'HEAD') {
      const isPage = route === '/' || route === '/player';
      if (isPage) {
        const destination = sessionUser(req) ? '/player' : '/';
        if (route !== destination) {
          res.writeHead(302, { Location: destination, 'Cache-Control': 'no-store' });
          return res.end();
        }
      }
      const asset = publicAssets.get(isPage ? '/' : route);
      if (asset) {
        const cacheControl = isPage || route === '/sw.js' ? 'no-store' : (asset.cacheControl || 'no-cache');
        res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': asset.body.length, 'Cache-Control': cacheControl });
        return res.end(isGet ? asset.body : undefined);
      }
    }
    if (isGet && route === '/healthz') return json(res, 200, { ok: true });
    if (route.startsWith('/api/')) return await handleApi(req, res, url);
    return json(res, 404, { error: '页面不存在。' });
  } catch (error) {
    if (!res.destroyed && !res.headersSent) json(res, error.message === 'Request body is too large.' ? 413 : 502,
      { error: error.message === 'Request body is too large.' ? '请求内容过大。' : '服务暂时不可用，请稍后重试。' });
    if (error.name !== 'AbortError') console.error('Music request failed:', error.message);
  }
});

setInterval(() => db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now()), 60 * 60 * 1000).unref();
setInterval(() => db.prepare('DELETE FROM registration_limits WHERE expires_at <= ?').run(Date.now()), 60_000).unref();
server.listen(Number(process.env.PORT || 3000), process.env.HOST || (standalone ? '127.0.0.1' : '0.0.0.0'), () => {
  console.log(`Home Music is listening on port ${server.address().port}`);
});
