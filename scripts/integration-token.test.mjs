import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('device tokens are per account and limited to the existing music APIs', { timeout: 20_000 }, async t => {
  const direct = 'https://media.example.org/test.mp3';
  const upstream = createServer((req, res) => {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/v1/music/stream') {
      if (req.headers.range === 'bytes=0-0') {
        res.writeHead(206, { 'Content-Type': 'audio/mpeg', 'Content-Range': 'bytes 0-0/3' });
        return res.end('a');
      }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': '3' });
      return res.end('abc');
    }
    const source = url.searchParams.get('sources');
    const song = { id: '1', name: 'Sample', artist: 'Example', duration: 120, source };
    const data = url.pathname === '/api/v1/music/url' ? { url: direct } : { songs: [song] };
    res.end(JSON.stringify({ code: 200, data }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  const password = randomBytes(16).toString('hex');
  const app = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: '0', MUSIC_DB_PATH: ':memory:', MUSIC_SOURCES: 'first,second',
      HOME_MUSIC_ADMIN_USERNAME: 'admin', HOME_MUSIC_ADMIN_PASSWORD: password,
      MUSIC_API_URL: `http://127.0.0.1:${upstream.address().port}`, MUSIC_DIRECT_ORIGINS: new URL(direct).origin,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => { app.kill(); });
  let base;
  for await (const line of createInterface({ input: app.stdout })) {
    const port = line.match(/listening on port (\d+)/)?.[1];
    if (port) {
      base = `http://127.0.0.1:${port}`;
      break;
    }
  }
  assert.ok(base, 'Home Music started');
  const request = (path, headers = {}, method = 'GET', body = {}) => fetch(base + '/api/' + path, {
    method, redirect: 'manual', headers: { 'Content-Type': 'application/json', ...headers },
    body: ['GET', 'HEAD'].includes(method) ? undefined : JSON.stringify(body),
  });
  async function login(username) {
    const response = await request('login', {}, 'POST', { username, password });
    assert.equal(response.status, 200);
    return { Cookie: response.headers.get('set-cookie').split(';')[0] };
  }
  const account = 'account/integration-token';
  const search = 'search?q=Sample&source=first';
  const admin = await login('admin');
  const { id } = await (await request('admin/users', admin, 'POST', { username: 'listener', password })).json();
  const listener = await login('listener');
  assert.equal((await request(account, {}, 'POST')).status, 401);
  const created = await request(account, listener, 'POST');
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  const { value } = await created.json();
  assert.match(value, /^jt_[\w-]{43}$/);
  const auth = { Authorization: `Bearer ${value}` };
  assert.equal((await request(account, listener, 'POST')).status, 409);
  assert.deepEqual(await (await request(account, admin)).json(), { token: null });
  assert.equal((await request('admin/users', { ...admin, ...auth })).status, 403);
  assert.equal((await request('library', auth)).status, 403);
  assert.equal((await request(account, auth, 'PUT')).status, 403);
  assert.equal((await request(search, { ...admin, Authorization: 'Bearer invalid' })).status, 401);
  const { songs: [song] } = await (await request(search, auth)).json();
  const alternatives = await request('playback/alternatives', auth, 'POST', { song });
  assert.equal((await alternatives.json()).songs[0].source, 'second');
  const stream = `stream?track=${encodeURIComponent(song.token)}`;
  const redirect = await request(stream + '&direct=1', auth);
  assert.equal(redirect.status, 307);
  assert.equal(redirect.headers.get('location'), direct);
  const partial = await request(stream, { ...auth, Range: 'bytes=0-0' });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 0-0/3');
  assert.equal(await partial.text(), 'a');
  const head = await request(stream, auth, 'HEAD');
  assert.equal(head.headers.get('content-length'), '3');
  assert.equal(await head.text(), '');
  const status = await (await request(account, listener)).json();
  assert.deepEqual(Object.keys(status.token).sort(), ['createdAt', 'hint', 'lastUsedAt']);
  assert.equal(status.token.hint, value.slice(-6));
  assert.ok(status.token.lastUsedAt);
  const rotated = await (await request(account, listener, 'PUT')).json();
  const replacement = { Authorization: `Bearer ${rotated.value}` };
  assert.equal((await request(search, auth)).status, 401);
  assert.equal((await request(stream, replacement)).status, 200);
  assert.equal((await request(account, listener, 'DELETE')).status, 200);
  assert.equal((await request(stream, replacement)).status, 401);
  const renewed = await (await request(account, listener, 'POST')).json();
  const device = { Authorization: `Bearer ${renewed.value}` };
  await request('logout', listener, 'POST');
  assert.equal((await request(search, device)).status, 200);
  for (const active of [false, true]) {
    assert.equal((await request(`admin/users/${id}`, admin, 'PATCH', { active })).status, 200);
    assert.equal((await request(search, device)).status, 401);
  }
  assert.equal((await request(search, admin)).status, 200);
});
