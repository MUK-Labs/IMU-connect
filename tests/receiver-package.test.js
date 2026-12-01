import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { unzipSync, strFromU8 } from 'fflate';
import { packageReceiver } from '../scripts/package-receiver.mjs';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const prefix = 'IMU-connect-receiver/';

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'imu receiver package '));
  const cleanup = [];
  t.after(async () => {
    for (const action of cleanup) await action();
    await rm(directory, { recursive: true, force: true });
  });
  const outdir = path.join(directory, 'built browser assets');
  for (const folder of ['', 'assets', 'downloads', 'nested/downloads', 'node_modules']) {
    await mkdir(path.join(outdir, folder), { recursive: true });
  }
  await Promise.all([
    writeFile(path.join(outdir, 'index.html'), '<!doctype html><title>Packaged receiver works</title>'),
    writeFile(path.join(outdir, 'app.js'), 'export const packaged = true;'),
    writeFile(path.join(outdir, 'assets/style.css'), 'body{color:teal}'),
    writeFile(path.join(outdir, 'third-party-licenses.txt'), 'Browser dependency license fixture'),
    writeFile(path.join(outdir, 'downloads/old.zip'), 'do not embed archives recursively'),
    writeFile(path.join(outdir, 'nested/downloads/old.zip'), 'exclude nested downloads too'),
    writeFile(path.join(outdir, 'node_modules/not-for-users.js'), 'exclude dependencies'),
    writeFile(path.join(outdir, '.private'), 'exclude hidden build leftovers'),
  ]);
  const result = await packageReceiver({ rootDir, outdir });
  const bytes = await readFile(result.archivePath);
  return { directory, cleanup, result, bytes, entries: unzipSync(bytes) };
}

function zipModes(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.notEqual(end, -1, 'ZIP end of central directory exists');
  let offset = bytes.readUInt32LE(end + 16);
  const count = bytes.readUInt16LE(end + 10);
  const records = new Map();
  for (let index = 0; index < count; index++) {
    assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLength);
    records.set(name, {
      os: bytes.readUInt16LE(offset + 4) >>> 8,
      mode: (bytes.readUInt32LE(offset + 38) >>> 16) & 0o777,
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return records;
}

async function extract(entries, directory) {
  for (const [name, content] of Object.entries(entries)) {
    const target = path.join(directory, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

test('receiver ZIP includes bundled runtime, app, notices and correctly marked launchers without dependencies or recursive downloads', async t => {
  const { directory, result, bytes, entries } = await fixture(t);
  const names = Object.keys(entries);
  assert.equal(path.basename(result.archivePath), 'imu-connect-receiver.zip');
  assert.equal(result.bytes, bytes.length);
  assert.deepEqual(result.files.sort(), names.sort());
  for (const name of names) {
    assert.ok(name.startsWith(prefix), name);
    assert.equal(name.includes('node_modules'), false, name);
    assert.equal(name.includes('/downloads/'), false, name);
    assert.equal(name.includes('\\'), false, name);
    assert.equal(name.includes('.private'), false, name);
  }
  for (const name of ['bridge/index.mjs', 'dist/index.html', 'dist/app.js', 'dist/assets/style.css', 'dist/third-party-licenses.txt', 'README.txt']) {
    assert.ok(entries[prefix + name], `missing ${name}`);
  }
  const notices = strFromU8(entries[prefix + 'receiver-third-party-licenses.txt']);
  assert.match(notices, /ws \d/);
  assert.match(notices, /Permission is hereby granted/);
  const readme = strFromU8(entries[prefix + 'README.txt']);
  assert.match(readme, /Node\.js 20/);
  assert.match(readme, /No npm, Git, or build commands/);
  assert.match(readme, /Extract this entire ZIP/);
  const modes = zipModes(bytes);
  for (const name of ['Start receiver.command', 'start-receiver.sh']) {
    assert.deepEqual(modes.get(prefix + name), { os: 3, mode: 0o755 });
    const launcher = strFromU8(entries[prefix + name]);
    assert.match(launcher, /cd "\$receiver_dir"/);
    assert.match(launcher, /node "\.\/bridge\/index\.mjs" --open --source zigsim "\$@"/);
  }
  const windows = strFromU8(entries[prefix + 'Start receiver.cmd']);
  assert.match(windows, /cd \/d "%~dp0"/);
  assert.match(windows, /node "bridge\\index\.mjs" --open --source zigsim %\*/);
  assert.ok(windows.includes('\r\n'), 'Windows launcher uses CRLF');
  assert.deepEqual(modes.get(prefix + 'Start receiver.cmd'), { os: 3, mode: 0o644 });
  await extract(entries, directory);
  if (process.platform !== 'win32') {
    for (const [shell, launcher] of [['bash', 'Start receiver.command'], ['sh', 'start-receiver.sh']]) {
      const check = spawnSync(shell, ['-n', path.join(directory, prefix, launcher)], { encoding: 'utf8' });
      assert.equal(check.status, 0, check.stderr || check.error?.message);
    }
  }
});

function waitForLocalLink(child) {
  return new Promise((resolve, reject) => {
    let output = '';
    let errors = '';
    const timer = setTimeout(() => finish(new Error('Packaged receiver did not print a local link in time.')), 6000);
    const onData = chunk => {
      output += chunk.toString();
      const match = /http:\/\/127\.0\.0\.1:\d+\/#token=[^\s]+/.exec(output);
      if (match) finish(null, new URL(match[0]));
    };
    const onErrorData = chunk => { errors += chunk.toString(); };
    const onExit = code => finish(new Error(`Packaged receiver exited before startup (${code}): ${errors.replace(/token=[A-Za-z0-9_-]+/g, 'token=[redacted]')}`));
    const onError = error => finish(error);
    function finish(error, value) {
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.stderr.off('data', onErrorData);
      child.off('exit', onExit);
      child.off('error', onError);
      if (error) reject(error); else resolve(value);
    }
    child.stdout.on('data', onData);
    child.stderr.on('data', onErrorData);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

async function stopChild(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    child.kill('SIGTERM');
  });
}

test('extracted receiver starts without node_modules and serves its included app from a path with spaces', async t => {
  const { directory, cleanup, entries } = await fixture(t);
  const extraction = path.join(directory, 'unpacked copy');
  await extract(entries, extraction);
  const bundle = path.join(extraction, prefix, 'bridge/index.mjs');
  // Deliberately omit --open: a test must not open the user's default browser.
  const child = spawn(process.execPath, [bundle, '--udp-port', '0', '--http-port', '0', '--source', 'zigsim'], {
    cwd: directory,
    env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  cleanup.push(() => stopChild(child));
  const localLink = await waitForLocalLink(child);
  const fragment = new URLSearchParams(localLink.hash.slice(1));
  assert.equal(fragment.get('source'), 'zigsim');
  const page = await fetch(localLink.origin, { signal: AbortSignal.timeout(3000) });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Packaged receiver works/);
  const script = await fetch(`${localLink.origin}/app.js`, { signal: AbortSignal.timeout(3000) });
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/);
  assert.equal(await script.text(), 'export const packaged = true;');
  const info = await fetch(`${localLink.origin}/api/info?token=${encodeURIComponent(fragment.get('token'))}`, { signal: AbortSignal.timeout(3000) });
  assert.equal(info.status, 200);
  const body = await info.json();
  assert.equal(body.type, 'hello');
  assert.ok(body.udpPort > 0);
});
