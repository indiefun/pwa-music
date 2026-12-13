import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(process.argv[2] || 'dist/standalone');
const executable = join(output, process.platform === 'win32' ? 'pwa-music.exe' : 'pwa-music');
const assets = Object.fromEntries(readdirSync(join(root, 'public'), { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [path.slice(root.length).replaceAll('\\', '/'), path];
  }));

mkdirSync(output, { recursive: true });
const config = join(output, 'sea-config.json');
writeFileSync(config, JSON.stringify({
  main: join(root, 'server.mjs'),
  mainFormat: 'module',
  output: executable,
  assets,
  disableExperimentalSEAWarning: true,
}));

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' exited with status ' + result.status);
}

run(process.execPath, ['--build-sea', config]);
if (process.platform === 'darwin') run('codesign', ['--force', '--sign', '-', executable]);

const nodeDirectory = dirname(process.execPath);
const license = join(process.platform === 'win32' ? nodeDirectory : dirname(nodeDirectory), 'LICENSE');
copyFileSync(license, join(output, 'NODE-LICENSE.txt'));
copyFileSync(join(root, 'LICENSE'), join(output, 'LICENSE'));
copyFileSync(join(root, 'public/vendor/qrcode.LICENSE.txt'), join(output, 'QRCODE-LICENSE.txt'));
copyFileSync(join(root, '.env.example'), join(output, '.env.example'));
