import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [address, mode] = process.argv.slice(2);
const password = process.env.SMOKE_PASSWORD;
assert.ok(address && password, 'Provide an app URL or executable and SMOKE_PASSWORD.');

async function check(base) {
  const request = (path, options) => fetch(new URL(path, base), { signal: AbortSignal.timeout(12_000), ...options });
  const health = await request('/healthz');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  const page = await request('/');
  assert.equal(page.status, 200);
  const script = (await page.text()).match(/\/assets\/[a-f0-9]+\/app\.js/)?.[0];
  assert.ok(script, 'The homepage points to the versioned player.');
  for (const asset of [script, script.replace('app.js', 'qrcode.mjs'), '/sw.js', '/manifest.webmanifest']) {
    const response = await request(asset);
    assert.equal(response.status, 200, asset);
    await response.arrayBuffer();
  }
  const login = await request('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'smoke-admin', password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  await login.arrayBuffer();
  const session = await request('/api/session', { headers: { Cookie: cookie } });
  assert.equal(session.status, 200);
  const { user, sources } = await session.json();
  assert.equal(user.role, 'admin');
  assert.deepEqual(sources, ['netease', 'qq', 'kuwo', 'kugou', 'migu', 'qianqian', 'joox', 'bilibili', 'fivesing', 'jamendo']);
  if (mode === 'upstream') {
    const search = await request('/api/search?q=Hello', { headers: { Cookie: cookie } });
    assert.equal(search.status, 200, 'Search works through the pinned upstream.');
    assert.ok(Array.isArray((await search.json()).songs), 'Search response has the expected format.');
  }
}

if (URL.canParse(address) && /^https?:/.test(address)) {
  await check(address);
} else {
  const work = await mkdtemp(join(tmpdir(), 'pwa-music-smoke-'));
  let child, startupTimer;
  try {
    const source = resolve(address);
    const executable = join(work, basename(source));
    await copyFile(source, executable);
    if (process.platform !== 'win32') await chmod(executable, 0o755);
    await writeFile(join(work, '.env'), [
      'PORT=0',
      'HOME_MUSIC_ADMIN_USERNAME=smoke-admin',
      'HOME_MUSIC_ADMIN_PASSWORD=' + password,
    ].join('\n'));
    child = spawn(executable, [], { stdio: ['ignore', 'pipe', 'inherit'] });
    const lines = createInterface({ input: child.stdout });
    const started = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => reject(new Error('Executable exited with status ' + code)));
      lines.on('line', line => {
        const port = line.match(/is listening on port (\d+)/)?.[1];
        if (port) resolve(port);
      });
      startupTimer = setTimeout(() => reject(new Error('Executable startup timed out')), 10_000);
    });
    await check('http://127.0.0.1:' + await started);
  } finally {
    clearTimeout(startupTimer);
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(work, { recursive: true, force: true });
  }
}
console.log('Home Music smoke test passed.');
