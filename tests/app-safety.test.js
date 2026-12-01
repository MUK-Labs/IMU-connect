import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import * as mapping from '../public/mapping.js';
import { validateMotion } from '../public/protocol.js';

const source = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8')).replace(/^import .*;$/gm, '');

function workspace() {
  let time = 10_000, sequence = 0;
  const elements = new Map(), intervals = [], timeouts = [], peers = [], sockets = [];
  class Element {
    constructor(tag = 'div') { this.tag = tag; this.dataset = {}; this.children = []; this.options = []; this.listeners = new Map(); this.style = {}; this.value = ''; this.clientWidth = 0; this.clientHeight = 0; this.classList = { toggle() {}, add() {}, remove() {} }; }
    addEventListener(name, callback) { this.listeners.set(name, callback); }
    async fire(name, event = {}) { return this.listeners.get(name)?.({ target: this, ...event }); }
    setAttribute(name, value) { if (name.startsWith('data-')) this.dataset[name.slice(5)] = String(value); else this[name] = value; }
    removeAttribute(name) { delete this[name]; }
    append(...children) { this.children.push(...children); }
    prepend(...children) { this.children.unshift(...children); }
    replaceChildren(...children) { this.children = children; this.options = children; }
    add(option) { this.children.push(option); this.options = this.children; }
    set innerHTML(value) { this.html = value; this.children = []; }
    get innerHTML() { return this.html || ''; }
    querySelector(tag) { return this.children.find(child => child.tag === tag) || this.children.map(child => child.querySelector?.(tag)).find(Boolean); }
    click() { return this.fire('click'); }
  }
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, new Element());
    return elements.get(selector);
  };
  class Connection extends EventEmitter {
    constructor() { super(); this.open = true; this.sent = []; }
    send(data) { if (!this.open) throw new Error('Closed'); this.sent.push(data); }
    close() { if (this.open) { this.open = false; this.emit('close'); } }
  }
  class Peer extends EventEmitter {
    constructor() { super(); peers.push(this); }
    destroy() { this.destroyed = true; }
  }
  class Socket extends EventEmitter {
    static OPEN = 1;
    constructor() { super(); this.readyState = 1; sockets.push(this); }
    addEventListener(name, callback) { this.on(name, callback); }
    close() { if (this.readyState !== 3) { this.readyState = 3; this.emit('close'); } }
    packet(data) { this.emit('message', { data: JSON.stringify(data) }); }
  }
  const document = {
    hidden: false, querySelector: element, querySelectorAll: () => [],
    createElement: tag => new Element(tag), createTextNode: text => ({ textContent: text }),
    addEventListener() {},
  };
  const context = vm.createContext({
    ...mapping, validateMotion, Peer, QRCode: { toCanvas: async () => {} },
    document, devicePixelRatio: 1, navigator: {}, window: { scrollTo() {}, addEventListener() {} },
    location: { hash: '', pathname: '/', search: '', hostname: 'example.com', href: 'https://example.com/' },
    history: { replaceState() {} }, localStorage: { getItem() { return null; }, setItem() {} },
    performance: { now: () => time }, Date: class extends Date { static now() { return time; } },
    crypto: { randomUUID: () => `uuid-${++sequence}` }, URL, URLSearchParams, WebSocket: Socket,
    Option: class extends Element { constructor(text, value = '') { super('option'); this.textContent = text; this.value = value; } },
    setInterval(callback, ms) { const timer = { callback, ms, active: true }; intervals.push(timer); return timer; },
    clearInterval(timer) { if (timer) timer.active = false; },
    setTimeout(callback, ms) { const timer = { callback, ms, active: true }; timeouts.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.active = false; },
  });
  vm.runInContext(source + '\nglobalThis.hooks = {state, acceptSamples, renderStreams, clearSignals, disconnect, armProblem};', context);
  const hooks = context.hooks;
  const sentMidi = [];
  hooks.state.output = { id: 'midi', state: 'connected', send: bytes => sentMidi.push(bytes) };
  function route(streamId) { hooks.state.mappings = [mapping.normalizeMapping({ id: 'route', streamId, label: 'Gesture', min: -1, max: 1, channel: 1, cc: 20, enabled: true })]; }
  async function pair() {
    await element('#pair').fire('click');
    const peer = peers.at(-1), connection = new Connection();
    peer.emit('connection', connection);
    connection.emit('data', { type: 'hello', version: 1, key: hooks.state.pairKey });
    return { peer, connection };
  }
  return {
    ...hooks, element, pair, Connection, sentMidi, sockets, route, timeouts,
    advance(ms) { time += ms; },
    tick(ms) { intervals.filter(timer => timer.active && timer.ms === ms).forEach(timer => timer.callback()); },
  };
}
const motion = value => ({ type: 'motion', timestamp: 1000, values: [{ id: 'acceleration.x', label: 'Acceleration X', value }] });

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
