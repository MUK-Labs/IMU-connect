import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseArgs, receiverLinks, openLocalApp } from '../bridge/index.mjs';

test('receiver CLI executes through a symlink with spaces instead of silently exiting', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'imu cli link '));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const launcher = path.join(directory, 'receiver link.mjs');
  try { symlinkSync(fileURLToPath(new URL('../bridge/index.mjs', import.meta.url)), launcher, 'file'); }
  catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('Creating symlinks needs Windows developer mode or elevated privileges.');
    throw error;
  }
  const result = spawnSync(process.execPath, [launcher, '--help'], { encoding: 'utf8', timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /IMU Connect receiver/);
  assert.match(result.stdout, /--source browser\|hyperimu\|zigsim\|osc/);
});

test('receiver CLI defaults preserve HyperIMU and browser opening is explicit', () => {
  assert.deepEqual(parseArgs([]), { source: 'hyperimu', open: false });
  assert.deepEqual(parseArgs(['--source', 'zigsim', '--open', '--udp-port', '0', '--http-port', '8081']), {
    source: 'zigsim', open: true, udpPort: 0, httpPort: 8081,
  });
  for (const source of ['browser', 'hyperimu', 'zigsim', 'osc']) assert.equal(parseArgs(['--source', source]).source, source);
  assert.equal(parseArgs(['--help']), null);
});

test('receiver CLI rejects invalid sources, incomplete flags and unsafe port values', () => {
  for (const args of [
    ['--source'], ['--source', 'other'], ['--source', 'zigsim;echo'], ['--http-port'],
    ['--udp-port', '-1'], ['--udp-port', '65536'], ['--http-port', '1e3'], ['--http-port', '1.2'],
    ['--http-port', '99999999999999999999'], ['--unknown'], ['--open=true'],
  ]) assert.throws(() => parseArgs(args));
});

test('receiver links include the selected source and actual bound port', () => {
  const links = receiverLinks({ token: 'test_token-123', httpPort: 8082, source: 'zigsim' });
  assert.equal(links.local, 'http://127.0.0.1:8082/#token=test_token-123&bridgePort=8082&source=zigsim');
  const params = new URLSearchParams(new URL(links.pages).hash.slice(1));
  assert.equal(params.get('source'), 'zigsim');
  assert.equal(params.get('bridgePort'), '8082');
  assert.equal(params.get('token'), 'test_token-123');
  assert.throws(() => receiverLinks({ token: 'invalid"&token', httpPort: 8080 }));
  assert.throws(() => receiverLinks({ token: 'safe', httpPort: 0 }));
});

test('platform browser launch commands keep the generated URL as data', () => {
  const url = receiverLinks({ token: 'safe-token', httpPort: 8080, source: 'zigsim' }).local;
  for (const [platform, expectedCommand, expectedArgs] of [
    ['darwin', 'open', [url]],
    ['linux', 'xdg-open', [url]],
    ['win32', 'cmd.exe', ['/d', '/s', '/c', `start "" "${url}"`]],
  ]) {
    let unreferenced = false;
    const child = new EventEmitter(); child.unref = () => { unreferenced = true; };
    openLocalApp(url, { platform, spawnProcess(command, args, options) {
      assert.equal(command, expectedCommand); assert.deepEqual(args, expectedArgs);
      assert.equal(options.shell, false); assert.equal(options.detached, true);
      assert.equal(options.stdio, 'ignore');
      assert.equal(options.windowsVerbatimArguments, platform === 'win32' ? true : undefined);
      return child;
    } });
    assert.equal(unreferenced, true);
  }
  for (const bad of [url + '&echo=bad', url.replace('127.0.0.1', 'example.com'), url.replace('safe-token', 'bad"&echo')]) {
    assert.throws(() => openLocalApp(bad, { spawnProcess() { assert.fail('Must not launch'); } }));
  }
});

test('browser launch failure falls back once without throwing or waiting for the child', () => {
  const url = receiverLinks({ token: 'safe-token', httpPort: 8080 }).local;
  let warnings = 0;
  const child = new EventEmitter(); child.unref = () => {};
  openLocalApp(url, { spawnProcess: () => child, warn: () => warnings++ });
  child.emit('error', new Error('not installed')); child.emit('exit', 1);
  assert.equal(warnings, 1);
  openLocalApp(url, { spawnProcess: () => { throw new Error('not available'); }, warn: () => warnings++ });
  assert.equal(warnings, 2);
});
