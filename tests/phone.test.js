import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise the real sender in isolation, replacing only its PeerJS import and
// browser boundaries. This does not claim to test physical sensors or browser UI.
const senderSource = readFileSync(new URL('../public/phone.js', import.meta.url), 'utf8')
  .replace(/^import Peer from ['"]peerjs['"];?\s*/m, '');

class EventTargetStub {
  listeners = new Map();
  addEventListener(name, callback) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(callback);
  }
  removeEventListener(name, callback) { this.listeners.get(name)?.delete(callback); }
  dispatch(name, event) { return [...(this.listeners.get(name) ?? [])].map(callback => callback(event)); }
  count(name) { return this.listeners.get(name)?.size ?? 0; }
}

class PeerEmitter {
  handlers = new Map();
  on(name, callback) {
    if (!this.handlers.has(name)) this.handlers.set(name, []);
    this.handlers.get(name).push(callback);
  }
  emit(name, event) { for (const callback of this.handlers.get(name) ?? []) callback(event); }
}

function createPhone({ permissions = 'granted' } = {}) {
  const elements = new Map();
  const sent = [];
  const permissionCalls = [];
  const pendingPermissions = [];
  const timers = new Map();
  let timerId = 0;
  let now = 0;
  let peer;
  let connection;
  let replacedUrl;
  const element = id => {
    if (!elements.has(id)) elements.set(id, Object.assign(new EventTargetStub(), {
      textContent: '', dataset: {}, style: {}, disabled: false, hidden: false,
    }));
    return elements.get(id);
  };
  const classes = new Set();
  const document = Object.assign(new EventTargetStub(), {
    getElementById: element,
    visibilityState: 'visible',
    body: { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } },
  });
  const window = Object.assign(new EventTargetStub(), {
    isSecureContext: true,
    RTCPeerConnection() {},
  });
  for (const name of ['DeviceMotionEvent', 'DeviceOrientationEvent']) {
    window[name] = {
      requestPermission() {
        permissionCalls.push(name);
        return permissions === 'pending'
          ? new Promise(resolve => pendingPermissions.push(resolve))
          : Promise.resolve(typeof permissions === 'object' ? permissions[name] : permissions);
      },
    };
  }
  class PeerStub extends PeerEmitter {
    constructor() { super(); peer = this; }
    connect() {
      connection = Object.assign(new PeerEmitter(), {
        open: true,
        bufferSize: 0,
        dataChannel: { bufferedAmount: 0 },
        send: data => sent.push(data),
        close() { this.open = false; },
      });
      return connection;
    }
    destroy() {}
  }
  const context = vm.createContext({
    Peer: PeerStub, document, window, navigator: {}, URLSearchParams, Date,
    location: { hash: '#receiver=desktop-test&key=session-test-key', pathname: '/phone.html', search: '' },
    history: { replaceState(_state, _unused, url) { replacedUrl = url; } },
    performance: { now: () => now },
    setTimeout: callback => { timers.set(++timerId, { callback, interval: false }); return timerId; },
    clearTimeout: id => timers.delete(id),
    setInterval: callback => { timers.set(++timerId, { callback, interval: true }); return timerId; },
    clearInterval: id => timers.delete(id),
  });
  vm.runInContext(senderSource, context, { filename: 'phone.js' });
  return {
    element, window, document, sent, permissionCalls, pendingPermissions,
    get connection() { return connection; },
    get replacedUrl() { return replacedUrl; },
    get intervalCount() { return [...timers.values()].filter(timer => timer.interval).length; },
    pair() {
      peer.emit('open');
      connection.emit('open');
      connection.emit('data', { type: 'accepted' });
    },
    clickStart() { return element('start-sensors').dispatch('click')[0]; },
    motion(event) { window.dispatch('devicemotion', event); },
    orientation(event) { window.dispatch('deviceorientation', event); },
    tick(time) {
      now = time;
      for (const timer of [...timers.values()]) if (timer.interval) timer.callback();
    },
    setVisibility(state) { document.visibilityState = state; document.dispatch('visibilitychange'); },
    packets() { return sent.filter(message => message.type === 'motion'); },
  };
}

test('phone handshakes before sensor access and invokes both permissions within the click', async () => {
  const phone = createPhone({ permissions: 'pending' });
  assert.equal(phone.replacedUrl, '/phone.html', 'remove the session secret from the address bar');
  await phone.clickStart();
  assert.equal(phone.permissionCalls.length, 0, 'unpaired phones cannot start sensors');
  phone.pair();
  assert.equal(phone.sent[0].type, 'hello');
  assert.equal(phone.sent[0].key, 'session-test-key');
  const starting = phone.clickStart();
  assert.deepEqual(phone.permissionCalls, ['DeviceMotionEvent', 'DeviceOrientationEvent']);
  assert.equal(phone.window.count('devicemotion'), 0, 'do not subscribe before permission resolves');
  assert.equal(phone.window.count('deviceorientation'), 0);
  for (const resolve of phone.pendingPermissions) resolve('granted');
  await starting;
  assert.equal(phone.window.count('devicemotion'), 1);
  assert.equal(phone.window.count('deviceorientation'), 1);
});

test('phone preserves real zero readings, omits null/nonfinite values, and bounds send cadence', async () => {
  const phone = createPhone();
  phone.pair();
  await phone.clickStart();
  phone.motion({
    acceleration: { x: 0, y: null, z: NaN },
    accelerationIncludingGravity: { x: 1, y: 2, z: 9.8 },
    rotationRate: { alpha: 0, beta: Infinity, gamma: null },
  });
  phone.orientation({ alpha: null, beta: 15, gamma: -20 });
  phone.tick(34);
  const packet = phone.packets()[0];
  assert.equal(packet.values.length, 7);
  assert.equal(packet.values.find(value => value.id === 'acceleration.x').value, 0);
  assert.equal(packet.values.find(value => value.id === 'rotationRate.alpha').value, 0);
  for (const id of ['acceleration.y', 'acceleration.z', 'rotationRate.beta', 'rotationRate.gamma', 'orientation.alpha']) {
    assert.equal(packet.values.some(value => value.id === id), false, id);
  }
  phone.orientation({ alpha: 0, beta: 16, gamma: -20 });
  phone.tick(50);
  assert.equal(phone.packets().length, 1, 'no second packet inside 1/30 second');
  phone.tick(68);
  assert.equal(phone.packets().length, 2);
});

test('Stop removes sensor listeners and timer immediately and notifies the computer', async () => {
  const phone = createPhone();
  phone.pair();
  await phone.clickStart();
  phone.motion({ acceleration: { x: 1 } });
  phone.tick(34);
  await phone.clickStart();
  assert.equal(phone.window.count('devicemotion'), 0);
  assert.equal(phone.window.count('deviceorientation'), 0);
  assert.equal(phone.intervalCount, 0);
  assert.equal(phone.sent.at(-1).type, 'paused');
  phone.motion({ acceleration: { x: 2 } });
  phone.tick(100);
  assert.equal(phone.packets().length, 1);
  assert.equal(phone.element('start-sensors').textContent, 'Start sensors');
});

test('buffered samples expire instead of being sent later and stale sensor status clears', async () => {
  const phone = createPhone();
  phone.pair();
  await phone.clickStart();
  phone.motion({ acceleration: { x: 1 } });
  phone.tick(34);
  phone.connection.bufferSize = 1;
  phone.motion({ acceleration: { x: 2 } });
  phone.tick(68);
  assert.equal(phone.packets().length, 1);
  phone.connection.bufferSize = 0;
  phone.tick(1100);
  assert.equal(phone.packets().length, 1, 'expired unsent reading must never enter a later packet');
  phone.tick(1600);
  assert.equal(phone.element('sensor-badge').textContent, 'No fresh readings');
  assert.equal(phone.element('stream-count').textContent, '0');
  phone.motion({ acceleration: { x: 3 } });
  phone.tick(1634);
  assert.equal(phone.packets().length, 2);
  assert.equal(phone.packets().at(-1).values[0].value, 3);
});

test('backgrounding pauses sensor sending and returning does not restart without a click', async () => {
  const phone = createPhone();
  phone.pair();
  await phone.clickStart();
  phone.setVisibility('hidden');
  assert.equal(phone.sent.at(-1).type, 'paused');
  assert.equal(phone.window.count('devicemotion'), 0);
  assert.equal(phone.window.count('deviceorientation'), 0);
  assert.equal(phone.intervalCount, 0);
  phone.setVisibility('visible');
  assert.equal(phone.window.count('devicemotion'), 0);
  assert.equal(phone.intervalCount, 0);
  assert.equal(phone.element('start-sensors').textContent, 'Start sensors');
});

test('denied motion permission never installs motion listeners or invents readings', async () => {
  const phone = createPhone({ permissions: { DeviceMotionEvent: 'denied', DeviceOrientationEvent: 'granted' } });
  phone.pair();
  await phone.clickStart();
  assert.equal(phone.window.count('devicemotion'), 0);
  assert.equal(phone.window.count('deviceorientation'), 1);
  phone.tick(1000);
  assert.equal(phone.packets().length, 0);
  phone.orientation({ alpha: null, beta: null, gamma: null });
  phone.tick(1034);
  assert.equal(phone.packets().length, 0, 'all-null browser events are not sensor values');
});

test('permission resolution after the computer disconnects does not start sensors', async () => {
  const phone = createPhone({ permissions: 'pending' });
  phone.pair();
  const starting = phone.clickStart();
  phone.connection.emit('close');
  for (const resolve of phone.pendingPermissions) resolve('granted');
  await starting;
  assert.equal(phone.window.count('devicemotion'), 0);
  assert.equal(phone.window.count('deviceorientation'), 0);
  assert.equal(phone.intervalCount, 0);
  assert.equal(phone.element('start-sensors').disabled, true);
});
