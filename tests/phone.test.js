import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { getPeerOptions, relayConfigured, relayStatus } from '../public/rtc-config.js';

// Exercise the real sender in isolation, replacing only its PeerJS import and
// browser boundaries. This does not claim to test physical sensors or browser UI.
const senderSource = readFileSync(new URL('../public/phone.js', import.meta.url), 'utf8')
  .replace(/^import .*;$/gm, '');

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

function createPhone({ permissions = 'granted', hash = '#receiver=desktop-test&key=session-test-key', historyThrows = false, connectThrows = false, wakeLock = 'unsupported' } = {}) {
  const elements = new Map();
  const sent = [];
  const diagnostics = [];
  const permissionCalls = [];
  const pendingPermissions = [];
  const wakeRequests = [];
  const wakeLocks = [];
  const pendingWakeRequests = [];
  function makeWakeLock() {
    const lock = Object.assign(new EventTargetStub(), {
      released: wakeLock === 'released', releaseCalls: 0,
      revoke() { this.released = true; this.dispatch('release'); },
      release() { this.releaseCalls++; this.revoke(); return Promise.resolve(); },
    });
    wakeLocks.push(lock);
    return lock;
  }
  const navigator = wakeLock === 'unsupported' ? {} : {
    wakeLock: { request(type) {
      wakeRequests.push(type);
      if (wakeLock === 'pending') return new Promise((resolve, reject) => pendingWakeRequests.push({
        resolve() { const lock = makeWakeLock(); resolve(lock); return lock; }, reject,
      }));
      return wakeLock === 'denied' ? Promise.reject(new Error('NotAllowedError')) : Promise.resolve(makeWakeLock());
    } },
  };
  const timers = new Map();
  let timerId = 0;
  let now = 0;
  let peer;
  let connection;
  let replacedUrl;
  const peers = [];
  const connections = [];
  const reloadHashes = [];
  const location = { hash, pathname: '/phone.html', search: '', reload() { reloadHashes.push(this.hash); } };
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
    constructor(id, options) { super(); peer = this; peers.push(this); this.connections = []; this.options = options; }
    connect() {
      if (connectThrows) throw new Error('Simulated peer.connect failure');
      connection = Object.assign(new PeerEmitter(), {
        open: false,
        closed: false,
        bufferSize: 0,
        dataChannel: { bufferedAmount: 0 },
        peerConnection: Object.assign(new EventTargetStub(), { iceConnectionState: 'new', connectionState: 'new' }),
        send: data => sent.push(data),
        close() { if (this.closed) return; this.closed = true; this.open = false; this.emit('close'); },
      });
      this.connections.push(connection); connections.push(connection);
      return connection;
    }
    destroy() { this.destroyed = true; for (const active of this.connections) active.close(); }
  }
  const context = vm.createContext({
    getPeerOptions, relayConfigured, relayStatus,
    observeConnection(connection, callback) { const observer = {connection, callback, stopped:false}; diagnostics.push(observer); callback('ICE: new'); return () => { observer.stopped = true; }; },
    formatConnectionDiagnostics: report => report,
    Peer: PeerStub, document, window, navigator, URLSearchParams, Date,
    location,
    history: { replaceState(_state, _unused, url) { if (historyThrows) throw new Error('Simulated history SecurityError'); replacedUrl = url; location.hash = ''; } },
    performance: { now: () => now },
    setTimeout: (callback, delay = 0) => { timers.set(++timerId, { callback, interval: false, delay, due: now + delay }); return timerId; },
    clearTimeout: id => timers.delete(id),
    setInterval: (callback, delay = 0) => { timers.set(++timerId, { callback, interval: true, delay, due: now + delay }); return timerId; },
    clearInterval: id => timers.delete(id),
  });
  vm.runInContext(senderSource, context, { filename: 'phone.js' });
  function tick(time) {
    assert.ok(time >= now, 'fake clock cannot move backwards');
    // One-shot callbacks run at their due time, including callbacks scheduled by
    // earlier timers. Intervals run once on each explicit tick, like a delayed
    // browser timer; sensor tests intentionally exercise stale buffered samples.
    let safety = 0;
    while (true) {
      const next = [...timers.entries()].filter(([, timer]) => !timer.interval && timer.due <= time).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break;
      if (++safety > 1000) throw new Error('Timer loop did not settle.');
      const [id, timer] = next; now = timer.due; timers.delete(id); timer.callback();
    }
    now = time;
    for (const [id, timer] of [...timers.entries()]) {
      if (timer.interval && timer.due <= now && timers.has(id)) { timer.due = now + timer.delay; timer.callback(); }
    }
  }
  return {
    element, window, document, location, reloadHashes, sent, permissionCalls, pendingPermissions, peers, connections, diagnostics,
    wakeRequests, wakeLocks, pendingWakeRequests,
    setWakeBehavior(value) { wakeLock = value; },
    retryWake() { return element('wake-retry').dispatch('click')[0]; },
    get peer() { return peer; },
    get connection() { return connection; },
    get replacedUrl() { return replacedUrl; },
    get intervalCount() { return [...timers.values()].filter(timer => timer.interval).length; },
    pair() {
      peer.emit('open');
      connection.open = true;
      connection.emit('open');
      connection.emit('data', { type: 'accepted' });
    },
    openService(target = peer) { target.emit('open'); },
    openChannel(target = connection) { target.open = true; target.emit('open'); },
    accept(target = connection) { target.emit('data', { type: 'accepted' }); },
    retry() { return element('pair-again').dispatch('click')[0]; },
    peerError(type, target = peer) { target.emit('error', { type }); },
    closeChannel(target = connection) { target.close(); },
    setConnectThrows(value) { connectThrows = value; },
    changeHash(value) { location.hash = value; window.dispatch('hashchange'); },
    clickStart() { return element('start-sensors').dispatch('click')[0]; },
    motion(event) { window.dispatch('devicemotion', event); },
    orientation(event) { window.dispatch('deviceorientation', event); },
    tick,
    advance(milliseconds) { tick(now + milliseconds); },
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

test('a pairing service that never opens fails after 15 seconds and offers retry', () => {
  const phone = createPhone();
  assert.match(phone.element('pairing-detail').textContent, /pairing service/i);
  phone.advance(14_999);
  assert.equal(phone.element('pair-again').hidden, true);
  assert.equal(phone.element('start-sensors').disabled, true);
  phone.advance(1);
  assert.equal(phone.element('pair-again').hidden, false);
  assert.match(`${phone.element('sender-title').textContent} ${phone.element('status-message').textContent}`, /pairing service/i);
  assert.equal(phone.peer.destroyed, true);
  assert.equal(phone.permissionCalls.length, 0);
});

test('the direct network connection gets its own 30-second timeout after signaling opens', () => {
  const phone = createPhone();
  phone.advance(5000);
  phone.openService();
  assert.match(phone.element('pairing-detail').textContent, /network/i);
  assert.equal(phone.connection.open, false);
  phone.advance(29_999);
  assert.equal(phone.element('pair-again').hidden, true, 'the earlier service timeout must be cleared');
  phone.advance(1);
  assert.equal(phone.element('pair-again').hidden, false);
  assert.match(`${phone.element('sender-title').textContent} ${phone.element('status-message').textContent}`, /network/i);
  assert.equal(phone.element('start-sensors').disabled, true);
  assert.equal(phone.connection.closed, true);
  assert.equal(phone.permissionCalls.length, 0);
});

test('an open data channel cannot enable sensors until its session is confirmed within 10 seconds', async () => {
  const phone = createPhone();
  phone.advance(1000); phone.openService();
  phone.advance(2500); phone.openChannel();
  assert.match(phone.element('pairing-detail').textContent, /confirm/i);
  assert.equal(phone.sent.at(-1).type, 'hello');
  assert.equal(phone.element('start-sensors').disabled, true);
  await phone.clickStart();
  assert.equal(phone.permissionCalls.length, 0);
  phone.advance(9999);
  assert.equal(phone.element('pair-again').hidden, true);
  phone.advance(1);
  assert.equal(phone.element('pair-again').hidden, false);
  assert.match(`${phone.element('sender-title').textContent} ${phone.element('status-message').textContent}`, /confirm/i);
  assert.equal(phone.element('start-sensors').disabled, true);
});

test('missing pairing fragments show rescan guidance without contacting the service', () => {
  const phone = createPhone({ hash: '' });
  assert.equal(phone.peers.length, 0);
  assert.match(phone.element('sender-title').textContent, /scan/i);
  assert.equal(phone.element('start-sensors').disabled, true);
  assert.equal(phone.permissionCalls.length, 0);
  phone.advance(60_000);
  assert.match(phone.element('sender-title').textContent, /scan/i);
});

test('a blocked history.replaceState does not prevent pairing startup or completion', () => {
  const phone = createPhone({ historyThrows: true });
  assert.match(phone.element('pairing-detail').textContent, /pairing service/i);
  assert.equal(phone.peers.length, 1);
  phone.pair();
  assert.equal(phone.element('start-sensors').disabled, false);
  assert.equal(phone.permissionCalls.length, 0);
});

test('peer.connect exceptions from asynchronous open events become a visible recoverable failure', () => {
  const phone = createPhone({ connectThrows: true });
  assert.doesNotThrow(() => phone.openService());
  assert.equal(phone.element('pair-again').hidden, false);
  assert.equal(phone.element('start-sensors').disabled, true);
  assert.match(`${phone.element('sender-title').textContent} ${phone.element('status-message').textContent}`, /could not|failed|unable/i);
  assert.equal(phone.connections.length, 0);
  phone.setConnectThrows(false); phone.retry(); phone.pair();
  assert.equal(phone.element('start-sensors').disabled, false);
});

test('late acceptance and close events from an expired attempt cannot change the retry session', () => {
  const phone = createPhone();
  phone.openService(); phone.openChannel();
  const oldConnection = phone.connection;
  phone.advance(10_000);
  assert.equal(phone.element('pair-again').hidden, false);
  phone.retry();
  phone.accept(oldConnection);
  assert.equal(phone.element('start-sensors').disabled, true);
  assert.match(phone.element('pairing-detail').textContent, /pairing service/i);
  phone.openService(); phone.openChannel(); phone.accept();
  assert.equal(phone.element('start-sensors').disabled, false);
  oldConnection.emit('close'); oldConnection.emit('data', { type: 'accepted' });
  assert.equal(phone.element('start-sensors').disabled, false);
  assert.equal(phone.element('pair-again').hidden, true);
});

test('signaling errors offer retry before acceptance but do not kill an established direct channel', () => {
  const pending = createPhone();
  pending.peerError('network');
  assert.equal(pending.element('pair-again').hidden, false);
  assert.equal(pending.element('start-sensors').disabled, true);
  assert.equal(pending.permissionCalls.length, 0);
  const connected = createPhone();
  connected.pair(); connected.peerError('network');
  assert.equal(connected.element('start-sensors').disabled, false);
  assert.equal(connected.element('pair-again').hidden, true);
  assert.equal(connected.connection.open, true);
});

test('a fresh pairing fragment stops the active sensor session and reloads the new URL once', async () => {
  const phone = createPhone();
  phone.pair(); await phone.clickStart();
  phone.motion({ acceleration: { x: 1 } }); phone.tick(34);
  const oldConnection = phone.connection, oldPeer = phone.peer;
  const freshLink = '#receiver=new-desktop&key=new-session-key';
  phone.changeHash(freshLink);
  assert.equal(phone.window.count('devicemotion'), 0);
  assert.equal(phone.window.count('deviceorientation'), 0);
  assert.equal(phone.intervalCount, 0);
  assert.equal(oldConnection.closed, true);
  assert.equal(oldPeer.destroyed, true);
  assert.deepEqual(phone.reloadHashes, [freshLink]);
  assert.equal(phone.location.hash, freshLink, 'the new pairing secret must remain in the URL until the reload consumes it');
  oldConnection.emit('data', { type: 'accepted' });
  assert.equal(phone.element('start-sensors').disabled, true, 'the old session cannot re-enable sensors while reloading');
  phone.changeHash(freshLink);
  assert.equal(phone.reloadHashes.length, 1);
  phone.motion({ acceleration: { x: 2 } }); phone.tick(100);
  assert.equal(phone.packets().length, 1);
});

test('empty, unrelated or incomplete fragments leave the current sensor session running', async () => {
  const phone = createPhone();
  phone.pair(); await phone.clickStart();
  for (const fragment of ['', '#', '#help', '#receiver=new-desktop', '#key=new-key', '#receiver=&key=new-key', '#receiver=new-desktop&key=%20']) {
    phone.changeHash(fragment);
    assert.equal(phone.reloadHashes.length, 0, fragment);
    assert.equal(phone.connection.open, true, fragment);
    assert.equal(phone.window.count('devicemotion'), 1, fragment);
    assert.equal(phone.intervalCount, 1, fragment);
  }
});

test('phone keeps the last route report after timeout and ignores diagnostic updates from an old attempt', () => {
  const phone = createPhone();
  assert.deepEqual(phone.peer.options, getPeerOptions());
  phone.openService();
  const first = phone.diagnostics[0];
  first.callback('ICE: checking\nLocal routes: host 1, srflx 0, relay 0');
  phone.advance(30_000);
  assert.equal(first.stopped, true);
  assert.match(phone.element('phone-network').textContent, /host 1/);
  assert.match(phone.element('status-message').textContent, relayConfigured ? /network route/i : /no relay configured/i);
  phone.retry();
  first.callback('Late old report');
  assert.equal(phone.element('phone-network').textContent, 'Waiting for the pairing service');
  phone.openService();
  assert.equal(phone.element('phone-network').textContent, 'ICE: new');
});

const flushPromises = () => new Promise(resolve => setImmediate(resolve));

test('screen stays awake automatically during a sensor run and releases on Stop', async () => {
  const phone = createPhone({ wakeLock: 'granted' });
  await phone.clickStart();
  assert.equal(phone.wakeRequests.length, 0, 'pairing alone must not keep the screen awake');
  phone.pair();
  assert.equal(phone.wakeRequests.length, 0);
  await phone.clickStart();
  assert.deepEqual(phone.wakeRequests, ['screen']);
  assert.equal(phone.element('wake-note').dataset.state, 'active');
  assert.match(phone.element('wake-note').textContent, /Screen kept awake/);
  assert.equal(phone.element('wake-retry').hidden, true);
  await phone.retryWake();
  assert.equal(phone.wakeRequests.length, 1, 'no second lock while one is held');
  await phone.clickStart();
  assert.equal(phone.wakeLocks[0].releaseCalls, 1);
  assert.equal(phone.element('wake-note').dataset.state, 'idle');
  await phone.clickStart();
  assert.equal(phone.wakeRequests.length, 2, 'restarting sensors reacquires automatically');
  assert.equal(phone.wakeLocks[1].released, false);
  phone.wakeLocks[0].dispatch('release');
  assert.equal(phone.element('wake-note').dataset.state, 'active', 'old release event cannot change the new status');
});

test('no wake lock is requested when both sensor permissions are denied', async () => {
  const phone = createPhone({ permissions: 'denied', wakeLock: 'granted' });
  phone.pair(); await phone.clickStart();
  assert.equal(phone.wakeRequests.length, 0);
});

test('unsupported or denied wake lock shows guidance without interrupting sensor delivery', async () => {
  for (const behavior of ['unsupported', 'denied']) {
    const phone = createPhone({ wakeLock: behavior });
    phone.pair(); await phone.clickStart();
    assert.equal(phone.element('wake-note').dataset.state, behavior === 'unsupported' ? 'unsupported' : 'warning');
    assert.match(phone.element('wake-note').textContent, /manually/);
    assert.equal(phone.element('wake-retry').hidden, behavior === 'unsupported');
    phone.motion({ acceleration: { x: 1 } }); phone.tick(34);
    assert.equal(phone.packets().length, 1);
    if (behavior === 'denied') {
      phone.setWakeBehavior('granted');
      await phone.retryWake();
      assert.equal(phone.element('wake-note').dataset.state, 'active');
    }
  }
});

test('system release is reported and offers retry without an automatic request loop', async () => {
  for (const behavior of ['granted', 'released']) {
    const phone = createPhone({ wakeLock: behavior });
    phone.pair(); await phone.clickStart();
    if (behavior === 'granted') phone.wakeLocks[0].revoke();
    assert.equal(phone.element('wake-note').dataset.state, 'warning');
    assert.equal(phone.element('wake-retry').hidden, false);
    phone.advance(1000);
    assert.equal(phone.wakeRequests.length, 1);
    assert.equal(phone.window.count('devicemotion'), 1);
    phone.setWakeBehavior('granted');
    await phone.retryWake();
    assert.equal(phone.element('wake-note').dataset.state, 'active');
    assert.equal(phone.wakeRequests.length, 2);
  }
});

test('late wake acquisition from an earlier sensor run cannot replace or leak the current lock', async () => {
  const phone = createPhone({ wakeLock: 'pending' });
  phone.pair();
  const firstStart = phone.clickStart(); await flushPromises();
  assert.equal(phone.element('wake-note').dataset.state, 'pending');
  await phone.retryWake();
  assert.equal(phone.wakeRequests.length, 1, 'coalesce retries while a request is pending');
  await phone.clickStart();
  const secondStart = phone.clickStart(); await flushPromises();
  const currentLock = phone.pendingWakeRequests[1].resolve(); await secondStart;
  const oldLock = phone.pendingWakeRequests[0].resolve(); await firstStart;
  assert.equal(oldLock.releaseCalls, 1, 'release stale grants even while a newer run is active');
  assert.equal(currentLock.released, false);
  assert.equal(phone.element('wake-note').dataset.state, 'active');
  await phone.clickStart();
  assert.equal(currentLock.releaseCalls, 1, 'the current sentinel remains owned until Stop');
});

test('rejection from an earlier wake request cannot clear a newer pending request or overwrite its status', async () => {
  const phone = createPhone({ wakeLock: 'pending' });
  phone.pair();
  const firstStart = phone.clickStart(); await flushPromises();
  await phone.clickStart();
  const secondStart = phone.clickStart(); await flushPromises();
  phone.pendingWakeRequests[0].reject(new Error('Old denial')); await firstStart;
  assert.equal(phone.element('wake-note').dataset.state, 'pending');
  await phone.retryWake();
  assert.equal(phone.wakeRequests.length, 2);
  phone.pendingWakeRequests[1].resolve(); await secondStart;
  assert.equal(phone.element('wake-note').dataset.state, 'active');
});

test('backgrounding, disconnecting, and leaving release held or pending wake locks', async () => {
  for (const stop of [phone => phone.setVisibility('hidden'), phone => phone.closeChannel(), phone => phone.window.dispatch('pagehide')]) {
    for (const behavior of ['granted', 'pending']) {
      const phone = createPhone({ wakeLock: behavior });
      phone.pair();
      const starting = phone.clickStart(); await flushPromises();
      stop(phone);
      const lock = behavior === 'pending' ? phone.pendingWakeRequests[0].resolve() : phone.wakeLocks[0];
      await starting;
      assert.equal(lock.releaseCalls, 1);
      assert.equal(phone.element('wake-note').dataset.state, 'idle');
      assert.equal(phone.element('wake-retry').hidden, true);
      assert.equal(phone.window.count('devicemotion'), 0);
      phone.setVisibility('visible');
      await phone.retryWake();
      assert.equal(phone.wakeRequests.length, 1, 'returning must not restart sending or wake lock');
    }
  }
});
