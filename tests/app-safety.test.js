import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import * as mapping from '../public/mapping.js';
import { validateMotion } from '../public/protocol.js';
import { getPeerOptions, relayConfigured, relayStatus } from '../public/rtc-config.js';

const source = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8')).replace(/^import .*;$/gm, '');

function workspace(options = {}) {
  let time = 10_000, sequence = 0;
  const diagnostics = [];
  const documentEvents = new Map(), windowEvents = new Map();
  const elements = new Map(), intervals = [], timeouts = [], peers = [], sockets = [], replacedUrls = [], qrCodes = [];
  class Element {
    constructor(tag = 'div') { this.tag = tag; this.dataset = {}; this.children = []; this.options = []; this.listeners = new Map(); this.style = {}; this.value = ''; this.clientWidth = 0; this.clientHeight = 0; this.classList = { toggle() {}, add() {}, remove() {} }; }
    addEventListener(name, callback) { this.listeners.set(name, callback); }
    async fire(name, event = {}) { return this.listeners.get(name)?.({ target: this, ...event }); }
    setAttribute(name, value) { if (name.startsWith('data-')) this.dataset[name.slice(5)] = String(value); else this[name] = value; }
    removeAttribute(name) { delete this[name]; }
    append(...children) { this.children.push(...children); }
    prepend(...children) { this.children.unshift(...children); }
    replaceChildren(...children) { this.children = children; this.options = children; if (this.tag === 'select') this.value = children[0]?.value || ''; }
    add(option) { const first = !this.children.length; this.children.push(option); this.options = this.children; if (this.tag === 'select' && first) this.value = option.value; }
    set innerHTML(value) { this.html = value; this.children = []; }
    get innerHTML() { return this.html || ''; }
    querySelector(tag) { return this.children.find(child => child.tag === tag) || this.children.map(child => child.querySelector?.(tag)).find(Boolean); }
    click() { return this.fire('click'); }
  }
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, new Element(['#ip-select', '#midi-outputs', '#receiver-os'].includes(selector) ? 'select' : 'div'));
    return elements.get(selector);
  };
  class Connection extends EventEmitter {
    constructor(open = true) { super(); this.open = open; this.sent = []; this.closeCalls = 0; }
    send(data) { if (!this.open) throw new Error('Closed'); this.sent.push(data); }
    close() { this.closeCalls++; if (this.open) { this.open = false; this.emit('close'); } }
  }
  class Peer extends EventEmitter {
    constructor(id, options) { super(); this.id = id; this.options = options; peers.push(this); }
    destroy() { this.destroyed = true; }
  }
  class Socket extends EventEmitter {
    static OPEN = 1;
    constructor(url) { super(); this.url = url; this.readyState = 1; sockets.push(this); }
    addEventListener(name, callback) { this.on(name, callback); }
    close() { if (this.readyState !== 3) { this.readyState = 3; this.emit('close'); } }
    packet(data) { this.emit('message', { data: JSON.stringify(data) }); }
  }
  const document = {
    hidden: false, querySelector: element, querySelectorAll: () => [],
    createElement: tag => new Element(tag), createTextNode: text => ({ textContent: text }),
    addEventListener(name, callback) { documentEvents.set(name, callback); },
  };
  const context = vm.createContext({
    getPeerOptions, relayConfigured, relayStatus,
    observeConnection(connection, callback) { const observer = {connection, callback, stopped:false}; diagnostics.push(observer); callback('ICE: new'); return () => { observer.stopped = true; }; },
    formatConnectionDiagnostics: report => report,
    ...mapping, validateMotion, Peer, QRCode: { toCanvas: async (_canvas, url) => { qrCodes.push(url); } },
    document, devicePixelRatio: 1, navigator: {}, window: { scrollTo() {}, addEventListener(name, callback) { windowEvents.set(name, callback); } },
    location: new URL(options.url || 'https://example.com/'),
    history: { replaceState(_state, _title, url) { replacedUrls.push(url); } }, localStorage: { getItem() { return null; }, setItem() {} },
    performance: { now: () => time }, Date: class extends Date { static now() { return time; } },
    crypto: { randomUUID: () => `uuid-${++sequence}` }, URL, URLSearchParams, WebSocket: Socket,
    Option: class extends Element { constructor(text, value = '') { super('option'); this.textContent = text; this.value = value; } },
    setInterval(callback, ms) { const timer = { callback, ms, active: true }; intervals.push(timer); return timer; },
    clearInterval(timer) { if (timer) timer.active = false; },
    setTimeout(callback, ms) { const timer = { callback, ms, at: time + ms, active: true }; timeouts.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.active = false; },
  });
  vm.runInContext(source + '\nglobalThis.hooks = {state, acceptSamples, renderStreams, clearSignals, disconnect, armProblem, selectSource};', context);
  const hooks = context.hooks;
  const sentMidi = [];
  hooks.state.output = { id: 'midi', state: 'connected', send: bytes => sentMidi.push(bytes) };
  function route(streamId) { hooks.state.mappings = [mapping.normalizeMapping({ id: 'route', streamId, label: 'Gesture', min: -1, max: 1, channel: 1, cc: 20, enabled: true })]; }
  async function offer(open = false) {
    await element('#pair').fire('click');
    const peer = peers.at(-1), connection = new Connection(open);
    peer.emit('open', peer.id);
    await Promise.resolve();
    peer.emit('connection', connection);
    return { peer, connection };
  }
  async function pair() {
    const { peer, connection } = await offer(true);
    connection.emit('data', { type: 'hello', version: 1, key: hooks.state.pairKey });
    return { peer, connection };
  }
  return {
    ...hooks, element, pair, offer, Connection, sentMidi, sockets, route, timeouts, replacedUrls, qrCodes, diagnostics,
    setHidden(hidden) { document.hidden = hidden; documentEvents.get('visibilitychange')?.(); },
    pagehide() { windowEvents.get('pagehide')?.(); },
    advance(ms) { time += ms; },
    elapse(ms) {
      const target = time + ms;
      for (;;) {
        const next = timeouts.filter(timer => timer.active && timer.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        time = next.at; next.active = false; next.callback();
      }
      time = target;
    },
    tick(ms) { intervals.filter(timer => timer.active && timer.ms === ms).forEach(timer => timer.callback()); },
  };
}
const motion = value => ({ type: 'motion', timestamp: 1000, values: [{ id: 'acceleration.x', label: 'Acceleration X', value }] });

test('new pairing codes reload the phone document while keeping the secret in the fragment', async () => {
  const app = workspace({ url: 'http://localhost:8080/' });
  await app.offer();
  const first = new URL(app.qrCodes.at(-1));
  assert.equal(first.origin, 'https://muk-labs.github.io');
  assert.equal(first.pathname, '/IMU-connect/phone.html');
  assert.ok(first.searchParams.get('v'));
  assert.deepEqual([...first.searchParams.keys()], ['v']);
  assert.equal(new URLSearchParams(first.hash.slice(1)).get('key'), app.state.pairKey);
  assert.equal(app.state.phoneLink, first.href);
  app.advance(1);
  await app.offer();
  const second = new URL(app.qrCodes.at(-1));
  assert.notEqual(first.search, second.search, 'reopening a new code is not just a hash navigation');
  assert.notEqual(first.hash, second.hash);
  assert.deepEqual([...second.searchParams.keys()], ['v']);
  assert.equal(new URLSearchParams(second.hash.slice(1)).get('key'), app.state.pairKey);
  assert.equal(app.state.phoneLink, second.href, 'Copy phone link uses the same fresh URL as the QR code');
});

test('slow ICE negotiation gets its own deadline before the pairing handshake starts', async () => {
  const app = workspace(), { peer, connection } = await app.offer();
  assert.deepEqual(peer.options, getPeerOptions(), 'use the explicit project ICE configuration');
  app.elapse(7000);
  assert.equal(connection.closeCalls, 0);
  assert.equal(app.state.pendingConnections.size, 1);
  assert.match(app.element('#pair-status').textContent, /Establishing/);
  app.elapse(21000);
  connection.open = true; connection.emit('open');
  app.elapse(9000);
  assert.equal(connection.closeCalls, 0);
  connection.emit('data', { type: 'hello', version: 1, key: app.state.pairKey });
  assert.equal(app.state.connection, connection);
  assert.equal(connection.sent[0].type, 'accepted');
  app.elapse(40000);
  assert.equal(connection.closeCalls, 0, 'successful authentication clears both deadlines');
});

test('a timed-out connection cannot authenticate through late open or data events', async () => {
  const app = workspace(), { connection } = await app.offer();
  app.elapse(30000);
  assert.equal(connection.closeCalls, 1);
  assert.equal(app.state.pendingConnections.size, 0);
  assert.match(app.element('#pair-status').textContent, /timed out/);
  connection.open = true; connection.emit('open');
  connection.emit('data', { type: 'hello', version: 1, key: app.state.pairKey });
  assert.equal(app.state.connection, null);
  assert.equal(connection.sent.length, 0);
  assert.equal(app.state.armed, false);
});

test('the ten-second hello deadline starts only after the data channel opens', async () => {
  const app = workspace(), { connection } = await app.offer();
  app.elapse(14000);
  assert.equal(connection.closeCalls, 0);
  connection.open = true; connection.emit('open');
  assert.match(app.element('#pair-status').textContent, /Confirming/);
  app.elapse(9999);
  assert.equal(connection.closeCalls, 0);
  app.elapse(1);
  assert.equal(connection.closeCalls, 1);
  assert.equal(app.state.pendingConnections.size, 0);
  assert.match(app.element('#pair-status').textContent, /did not confirm/);
  connection.open = true;
  connection.emit('data', { type: 'hello', version: 1, key: app.state.pairKey });
  assert.equal(app.state.connection, null);
  assert.equal(connection.sent.length, 0);
});

test('MIDI needs explicit arming, suppresses repeated values, and invalid data cannot keep it alive', async () => {
  const app = workspace(), { connection } = await app.pair();
  connection.emit('data', motion(0.5)); app.route('phone:acceleration.x');
  app.tick(34); assert.equal(app.sentMidi.length, 0);
  await app.element('#arm').fire('click'); app.tick(34);
  assert.deepEqual(app.sentMidi[0], [0xb0, 20, 95]);
  app.tick(34); assert.equal(app.sentMidi.length, 1);
  const lastSample = app.state.lastSample;
  app.advance(1000); connection.emit('data', motion(NaN));
  assert.equal(app.state.lastSample, lastSample);
  assert.equal(app.state.count, 1);
  app.advance(1100); app.tick(34);
  assert.equal(app.state.armed, false);
  assert.equal(app.sentMidi.length, 1);
});

test('phone pause immediately invalidates readings and resuming requires an explicit MIDI restart', async () => {
  const app = workspace(), { connection } = await app.pair();
  connection.emit('data', motion(0)); app.route('phone:acceleration.x');
  await app.element('#arm').fire('click'); app.tick(34);
  connection.emit('data', { type: 'paused' });
  assert.equal(app.state.armed, false);
  assert.equal(app.state.streams.get('phone:acceleration.x').updated, 0);
  assert.equal(app.state.rate, 0);
  await app.element('#arm').fire('click'); assert.equal(app.state.armed, false);
  connection.emit('data', motion(0.8)); app.tick(34);
  assert.equal(app.sentMidi.length, 1);
  await app.element('#arm').fire('click'); app.tick(34);
  assert.equal(app.sentMidi.length, 2);
});

test('disconnect and transport errors stop output before another phone can reuse stale readings', async () => {
  const app = workspace(), { peer, connection } = await app.pair();
  connection.emit('data', motion(0)); app.route('phone:acceleration.x');
  await app.element('#arm').fire('click'); app.tick(34);
  connection.emit('error', new Error('Transport lost'));
  assert.equal(app.state.armed, false);
  assert.equal(app.state.lastSample, 0);
  const next = new app.Connection(); peer.emit('connection', next);
  next.emit('data', { type: 'hello', version: 1, key: app.state.pairKey });
  await app.element('#arm').fire('click');
  assert.equal(app.state.armed, false);
  assert.match(app.armProblem(), /fresh signal/);
  next.emit('data', motion(1)); app.tick(34);
  assert.equal(app.sentMidi.length, 1);
});

test('only one authenticated phone can own a session; inherited handshake fields are rejected', async () => {
  const app = workspace(), { peer, connection } = await app.pair();
  const duplicate = new app.Connection(); peer.emit('connection', duplicate);
  assert.equal(duplicate.open, false);
  assert.equal(app.state.connection, connection);
  connection.close();
  const inherited = new app.Connection(); peer.emit('connection', inherited);
  inherited.emit('data', Object.create({ type: 'hello', version: 1, key: app.state.pairKey }));
  assert.equal(inherited.open, false);
  assert.equal(app.state.connection, null);
  const pending = Array.from({ length: 5 }, () => new app.Connection());
  pending.forEach(candidate => peer.emit('connection', candidate));
  assert.equal(app.state.pendingConnections.size, 4);
  assert.equal(pending[4].open, false);
});

test('malformed bridge data never counts as a sample; receiver failure invalidates active mappings', async () => {
  const app = workspace();
  app.element('#bridge-token').value = 'token'; app.element('#bridge-port').value = '8080';
  await app.element('#bridge-connect').fire('click');
  const socket = app.sockets.at(-1);
  socket.packet({ type: 'hello', protocolVersion: 1, udpPort: 2055, addresses: [] });
  const packet = streams => ({ type: 'packet', format: 'csv', source: { address: '127.0.0.1' }, streams });
  for (const data of [null, [], { type: 'packet' }, packet([]), packet([{}]), packet(Array(257).fill({ id: 'x', label: 'X', value: 1 }))]) socket.packet(data);
  assert.equal(app.state.lastSample, 0);
  assert.equal(app.state.count, 0);
  socket.packet(packet([{ id: 'udp:1', label: 'Column 1', value: 0.5 }])); app.route('udp:1');
  await app.element('#arm').fire('click'); app.tick(34);
  assert.equal(app.sentMidi.length, 1);
  socket.emit('error', {});
  assert.equal(app.state.armed, false);
  assert.equal(app.state.streams.get('udp:1').updated, 0);
  assert.equal(app.state.lastSample, 0);
});

test('resetting and restarting an identical stream set rebuilds its UI; leaving demo disables its routes', () => {
  const app = workspace(), sample = [{ id: 'demo:acceleration.x', label: 'X', value: 0 }];
  app.state.mode = 'demo'; app.acceptSamples(sample, 'Demo'); app.renderStreams();
  assert.equal(app.element('#streams').children.length, 1);
  app.clearSignals(); assert.equal(app.element('#streams').dataset.signature, undefined);
  app.acceptSamples(sample, 'Demo'); app.renderStreams();
  assert.equal(app.element('#streams').children[0].tag, 'button');
  app.route('demo:acceleration.x'); app.disconnect();
  assert.equal(app.state.mappings[0].enabled, false);
});

test('rate uses elapsed time and sample bounds prevent arbitrary arrays refreshing the heartbeat', () => {
  const app = workspace();
  for (let i = 0; i < 30; i++) app.acceptSamples([{ id: 'x', label: 'X', value: i }], 'Test');
  const lastSample = app.state.lastSample;
  assert.equal(app.acceptSamples(Array(1), 'Test'), false);
  assert.equal(app.acceptSamples([{ id: 'x', label: 'X', value: 1 }, { id: 'x', label: 'X', value: 2 }], 'Test'), false);
  app.advance(2000); app.tick(1000);
  assert.equal(app.state.rate, 15);
  assert.equal(app.state.lastSample, lastSample);
});

test('receiver links choose the requested source and auto-connect only on a matching loopback port', () => {
  for (const host of ['127.0.0.1', 'localhost']) {
    const app = workspace({ url: `http://${host}:8080/#token=private-token&bridgePort=8080&source=zigsim` });
    assert.equal(app.state.source, 'zigsim');
    assert.equal(app.element('#bridge-token').value, 'private-token');
    assert.equal(app.sockets.length, 1);
    assert.equal(app.sockets[0].url, 'ws://127.0.0.1:8080/ws?token=private-token');
    assert.deepEqual(app.replacedUrls, ['/']);
    assert.equal(app.state.armed, false);
  }
  for (const url of [
    'https://muk-labs.github.io/IMU-connect/#token=secret&bridgePort=8080&source=zigsim',
    'http://localhost:8080/#token=secret&bridgePort=9090&source=zigsim',
    'http://127.0.0.1:8080/#token=secret&bridgePort=8080&source=browser',
    'http://192.168.1.25:8080/#token=secret&bridgePort=8080&source=zigsim',
    'http://localhost.example.com:8080/#token=secret&bridgePort=8080&source=zigsim',
    'http://localhost:8080/#token=&bridgePort=8080&source=zigsim',
  ]) assert.equal(workspace({ url }).sockets.length, 0, url);
  for (const source of ['browser', 'hyperimu', 'zigsim', 'osc']) {
    const app = workspace({ url: `https://muk-labs.github.io/IMU-connect/#token=secret&source=${source}` });
    assert.equal(app.state.source, source);
  }
  assert.equal(workspace({ url: 'https://example.com/#token=secret&source=unknown' }).state.source, 'hyperimu');
});

test('switching between native app guides keeps the receiver and selected IP but stops MIDI', async () => {
  const app = workspace({ url: 'http://localhost:8080/#token=secret&bridgePort=8080&source=zigsim' });
  const socket = app.sockets[0];
  socket.packet({ type: 'hello', protocolVersion: 1, udpPort: 2055, addresses: [{ name: 'Wi-Fi', address: '192.168.1.25' }, { name: 'Ethernet', address: '10.0.0.5' }] });
  app.element('#ip-select').value = '10.0.0.5';
  socket.packet({ type: 'packet', format: 'osc', source: { address: '192.168.1.20' }, streams: [{ id: 'sensor:1', label: 'Gesture', value: 0.5 }] });
  app.route('sensor:1'); await app.element('#arm').fire('click');
  assert.equal(app.state.armed, true);
  for (const source of ['hyperimu', 'osc', 'zigsim']) {
    app.selectSource(source);
    assert.equal(app.state.source, source);
    assert.equal(app.state.socket, socket);
    assert.equal(socket.readyState, 1);
    assert.equal(app.state.mode, 'bridge');
    assert.equal(app.state.armed, false);
    assert.equal(app.state.streams.size, 0);
    assert.equal(app.state.lastSample, 0);
    app.tick(1000);
    assert.equal(app.element('#ip-select').value, '10.0.0.5');
    assert.equal(app.element('#ip-select').options.length, 2);
    assert.equal(app.element('#receiver-install').hidden, true);
    assert.equal(app.element('#receiver-ready').hidden, false);
    assert.equal(app.element('#copy-ip').disabled, false);
  }
  app.selectSource('browser');
  assert.equal(app.state.socket, null);
  assert.equal(socket.readyState, 3);
  assert.equal(app.element('#receiver-install').hidden, false);
  assert.equal(app.element('#copy-ip').disabled, true);
});

test('ZIG SIM ranges reach new mappings and reception status distinguishes recognized motion', async () => {
  const app = workspace({ url: 'http://localhost:8080/#token=secret&bridgePort=8080&source=zigsim' });
  const socket = app.sockets[0];
  socket.packet({ type: 'hello', protocolVersion: 1, udpPort: 2055, addresses: [{ name: 'Wi-Fi', address: '192.168.1.25' }] });
  const packet = streams => ({ type: 'packet', format: 'osc', source: { address: '192.168.1.20' }, streams });
  socket.packet(packet([{ id: 'generic', label: '/unknown · argument 1', value: 1 }])); app.tick(1000);
  assert.match(app.element('#zig-reception').textContent, /no recognized ZIG SIM motion stream/);
  const id = '192.168.1.20|osc|%2FZIGSIM%2Fphone%2Fgyro|0';
  socket.packet(packet([{ id, label: 'ZIG SIM · Gyro X (rad/s)', value: 0.5, range: { min: -Math.PI, max: Math.PI } }]));
  app.state.focus = id; app.tick(1000);
  assert.match(app.element('#zig-reception').textContent, /ZIG SIM is sending motion/);
  await app.element('#add-mapping').fire('click');
  assert.equal(app.state.mappings[0].streamId, id);
  assert.equal(app.state.mappings[0].min, -Math.PI);
  assert.equal(app.state.mappings[0].max, Math.PI);
  assert.equal(app.state.armed, false);
  app.advance(2100); app.tick(1000);
  assert.match(app.element('#zig-reception').textContent, /Receiver ready/);
  assert.equal(app.element('#receiver-install').hidden, true);
  socket.close();
  assert.equal(app.state.zigLastSample, 0);
  assert.equal(app.element('#receiver-install').hidden, false);
});

test('invalid suggested ranges cannot become mapping settings', async () => {
  for (const range of [{ min: 2, max: 1 }, { min: '0', max: 1 }, { min: -Infinity, max: 1 }]) {
    const app = workspace();
    app.acceptSamples([{ id: 'generic', label: 'Test stream', value: 0, range }], 'Test');
    await app.element('#add-mapping').fire('click');
    assert.equal(app.state.mappings[0].min, -1);
    assert.equal(app.state.mappings[0].max, 1);
  }
});

test('desktop retains failed route diagnostics and stops observers when the session is replaced', async () => {
  const app = workspace();
  await app.offer();
  const first = app.diagnostics[0];
  first.callback('ICE: checking\nLocal routes: host 1, srflx 0, relay 0');
  app.elapse(30_000);
  assert.equal(first.stopped, true);
  assert.match(app.element('#pair-network').textContent, /host 1/);
  assert.match(app.element('#pair-status').textContent, relayConfigured ? /network route/i : /no relay configured/i);
  await app.offer();
  const second = app.diagnostics[1];
  first.callback('Late old report');
  assert.equal(app.element('#pair-network').textContent, 'ICE: new');
  app.disconnect();
  assert.equal(second.stopped, true);
  second.callback('Late disconnected report');
  assert.equal(app.element('#pair-network').textContent, 'Waiting for a phone');
});

test('hidden desktop keeps MIDI armed and sends fresh phone data without timer ticks', async () => {
  const app = workspace(), {connection} = await app.pair();
  app.element('#monitor').hidden = true;
  connection.emit('data', motion(0)); app.route('phone:acceleration.x');
  app.state.mappings[0].smoothing = 0.5;
  await app.element('#arm').fire('click'); app.tick(34);
  assert.equal(app.sentMidi.at(-1)[2], 64);
  app.setHidden(true);
  assert.equal(app.state.armed, true);
  assert.equal(app.armProblem(), null);
  app.advance(34); connection.emit('data', motion(1));
  assert.equal(app.sentMidi.at(-1)[2], 95, 'hiding preserves the smoothing history');
  assert.equal(app.sentMidi.length, 2, 'new data drives MIDI without a timer callback');
  app.advance(1); connection.emit('data', motion(-1));
  assert.equal(app.sentMidi.length, 2, 'bursts are coalesced');
  assert.equal(app.state.streams.get('phone:acceleration.x').value, -1);
  app.advance(33); connection.emit('data', motion(-1));
  assert.equal(app.sentMidi.at(-1)[2], 48);
  app.tick(34);
  assert.equal(app.sentMidi.length, 3, 'hidden timer does not double-advance smoothing');
  app.setHidden(false);
  assert.equal(app.state.armed, true, 'returning to the tab preserves output');
  await app.element('#arm').fire('click'); app.setHidden(true);
  app.advance(34); connection.emit('data', motion(1));
  assert.equal(app.sentMidi.length, 3, 'explicit Stop remains effective in the background');
});

test('a packet after suspension disarms MIDI before it can hide a stale input gap', async () => {
  const app = workspace(), {connection} = await app.pair();
  connection.emit('data', motion(0)); app.route('phone:acceleration.x');
  await app.element('#arm').fire('click'); app.tick(34); app.setHidden(true);
  app.advance(2100); // No timer runs while the page is suspended.
  connection.emit('data', motion(1));
  assert.equal(app.state.armed, false);
  assert.equal(app.sentMidi.length, 1);
  assert.equal(app.state.streams.get('phone:acceleration.x').value, 1, 'monitor may receive fresh data without restarting MIDI');
  app.advance(34); connection.emit('data', motion(-1));
  assert.equal(app.sentMidi.length, 1);
});

test('hidden desktop still stops on phone pause, disconnect, unavailable MIDI, or page exit', async () => {
  for (const reason of ['pause', 'disconnect', 'midi', 'pagehide']) {
    const app = workspace(), {connection} = await app.pair();
    connection.emit('data', motion(0)); app.route('phone:acceleration.x');
    await app.element('#arm').fire('click'); app.tick(34); app.setHidden(true);
    if(reason==='pause')connection.emit('data',{type:'paused'});
    if(reason==='disconnect')connection.close();
    if(reason==='midi'){app.state.output.state='disconnected';app.advance(34);connection.emit('data',motion(1));}
    if(reason==='pagehide')app.pagehide();
    assert.equal(app.state.armed,false,reason);
    assert.equal(app.sentMidi.length,1,reason);
  }
});

test('hidden desktop forwards local receiver samples without a polling timer', async () => {
  const app = workspace({url:'http://localhost:8080/#token=test&bridgePort=8080&source=zigsim'});
  const socket = app.sockets[0];
  socket.packet({type:'hello',protocolVersion:1,udpPort:2055,addresses:[]});
  const packet = value => ({type:'packet',format:'osc',source:{address:'127.0.0.1'},streams:[{id:'motion:x',label:'Motion X',value}]});
  socket.packet(packet(0)); app.route('motion:x');
  await app.element('#arm').fire('click'); app.tick(34); app.setHidden(true);
  app.advance(34); socket.packet(packet(1));
  assert.equal(app.state.armed,true);
  assert.equal(app.sentMidi.at(-1)[2],127);
  assert.equal(app.sentMidi.length,2);
});

test('hidden timer flushes a final coalesced sample once without repeatedly advancing smoothing', async () => {
  const app = workspace(), {connection} = await app.pair();
  connection.emit('data', motion(0)); app.route('phone:acceleration.x');
  app.state.mappings[0].smoothing = 0.5;
  await app.element('#arm').fire('click'); app.tick(34); app.setHidden(true);
  app.advance(1); connection.emit('data', motion(1));
  assert.equal(app.sentMidi.length,1);
  app.advance(33); app.tick(34);
  assert.equal(app.sentMidi.length,2,'a final burst value must not require another incoming packet');
  assert.equal(app.sentMidi.at(-1)[2],95);
  app.advance(34); app.tick(34);
  assert.equal(app.sentMidi.length,2,'already-mapped data must not be processed twice');
  assert.equal(app.state.routeValues.get('route'),0.75);
});
