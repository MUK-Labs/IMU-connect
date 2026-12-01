import test from 'node:test';
import assert from 'node:assert/strict';
import { getPeerOptions, iceServers, relayConfigured, relayStatus } from '../public/rtc-config.js';

test('pairing explicitly supplies ICE servers instead of inheriting retired PeerJS relays', () => {
  const options = getPeerOptions();
  assert.ok(options.config.iceServers.length > 0);
  const urls = options.config.iceServers.flatMap(server => server.urls);
  assert.ok(urls.every(url => !/turn\.peerjs\.com/i.test(url)));
  assert.equal(relayConfigured, urls.some(url => /^turns?:/i.test(url)));
  if (!relayConfigured) assert.match(relayStatus, /not configured/);
});

test('changing one peer configuration cannot change another peer or the shared configuration', () => {
  const original = JSON.parse(JSON.stringify(iceServers));
  const first = getPeerOptions();
  const second = getPeerOptions();
  first.config.iceServers[0].username = 'changed';
  if (Array.isArray(first.config.iceServers[0].urls)) first.config.iceServers[0].urls.push('stun:example.invalid');
  else first.config.iceServers[0].urls = 'stun:example.invalid';
  first.config.iceServers.push({ urls: 'stun:another.invalid' });
  assert.deepEqual(second.config.iceServers, original);
  assert.deepEqual(iceServers, original);
});
