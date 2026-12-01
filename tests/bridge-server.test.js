import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createBridge } from '../bridge/server.mjs';

function request(port, route, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: route, headers, method }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end();
  });
}
function rejectedSocket(url, options = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, options);
    ws.on('error', () => {});
    ws.on('open', () => { ws.terminate(); reject(new Error('Unauthorized socket was accepted.')); });
    ws.on('unexpected-response', (req, res) => {
      const status = res.statusCode;
      res.resume(); req.destroy(); resolve(status);
    });
  });
}
function waitFor(client, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { client.off('message', received); reject(new Error('Timed out waiting for bridge message.')); }, 2500);
    function received(data) {
      const value = JSON.parse(data.toString());
      if (predicate(value)) { clearTimeout(timer); client.off('message', received); resolve(value); }
    }
    client.on('message', received);
  });
}

test('bridge enforces host, origin and token while serving public assets and streaming actual UDP', async t => {
  const publicDir = await mkdtemp(path.join(tmpdir(), 'imu-connect-test-'));
  await writeFile(path.join(publicDir, 'index.html'), '<!doctype html><title>IMU Connect</title>');
  await writeFile(path.join(publicDir, 'app.js'), 'export const ready = true;');
  const bridge = createBridge({ udpPort: 0, httpPort: 0, publicDir });
  const sender = dgram.createSocket('udp4');
  let client;
  t.after(async () => {
    client?.terminate();
    try { sender.close(); } catch {}
    await bridge.close();
    await rm(publicDir, { recursive: true, force: true });
  });
  await bridge.start();
  const origin = `http://127.0.0.1:${bridge.httpPort}`;
  const url = `ws://127.0.0.1:${bridge.httpPort}/ws?token=${bridge.token}`;
  const page = await request(bridge.httpPort, '/');
  assert.equal(page.status, 200);
  assert.match(page.body, /IMU Connect/);
  assert.match((await request(bridge.httpPort, '/app.js')).headers['content-type'], /javascript/);
  assert.equal((await request(bridge.httpPort, '/', { Host: 'attacker.example' })).status, 403);
  assert.equal((await request(bridge.httpPort, '/api/info')).status, 401);
  assert.equal((await request(bridge.httpPort, `/api/info?token=${bridge.token}`, { Origin: 'https://attacker.example' })).status, 403);
  assert.equal((await request(bridge.httpPort, '/.git/config')).status, 404);
  assert.equal((await request(bridge.httpPort, '/%2e%2e/bridge/server.mjs')).status, 404);
  const info = await request(bridge.httpPort, `/api/info?token=${bridge.token}`, { Origin: 'https://muk-labs.github.io' });
  assert.equal(info.status, 200);
  assert.equal(JSON.parse(info.body).udpPort, bridge.udpPort);
  assert.equal(info.headers['access-control-allow-origin'], 'https://muk-labs.github.io');
  assert.equal(await rejectedSocket(url), 403);
  assert.equal(await rejectedSocket(url, { origin: 'https://attacker.example' }), 403);
  assert.equal(await rejectedSocket(url.replace(bridge.token, 'wrong'), { origin }), 401);

  client = new WebSocket(url, { origin });
  const helloPromise = waitFor(client, value => value.type === 'hello');
  const hello = await helloPromise;
  assert.equal(hello.protocolVersion, 1);
  assert.equal(hello.udpPort, bridge.udpPort);
  assert.ok(Array.isArray(hello.addresses));
  const samplePromise = waitFor(client, value => value.type === 'packet');
  await new Promise((resolve, reject) => sender.send(Buffer.from('1.5,-2,0.25#'), bridge.udpPort, '127.0.0.1', error => error ? reject(error) : resolve()));
  const sample = await samplePromise;
  assert.equal(sample.source.address, '127.0.0.1');
  assert.equal(sample.format, 'csv');
  assert.deepEqual(sample.streams.map(stream => stream.value), [1.5, -2, 0.25]);
  assert.equal(bridge.stats.packets, 1);
  const statsPromise = waitFor(client, value => value.type === 'stats' && value.invalidPackets === 1);
  sender.send(Buffer.from('not,sensor,data'), bridge.udpPort, '127.0.0.1');
  const stats = await statsPromise;
  assert.equal(stats.packets, 1);
  assert.match(stats.lastError, /CSV contains text/);
  assert.ok(stats.lastPacketAt > 0);
  const closed = once(client, 'close');
  client.send('reconfigure');
  assert.equal((await closed)[0], 1008);
});

test('startup reports occupied UDP ports and shuts down without leaked servers', async () => {
  const first = createBridge({ udpPort: 0, httpPort: 0 });
  await first.start();
  const second = createBridge({ udpPort: first.udpPort, httpPort: 0 });
  try { await assert.rejects(second.start(), /EADDRINUSE/); }
  finally { await Promise.all([first.close(), second.close()]); }
});
