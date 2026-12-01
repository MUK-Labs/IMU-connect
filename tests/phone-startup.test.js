import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const startupSource = readFileSync(new URL('../public/phone-startup.js', import.meta.url), 'utf8');

class Events {
  listeners = new Map();
  addEventListener(name, callback) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(callback);
  }
  emit(name, event = {}) { for (const callback of this.listeners.get(name) || []) callback(event); }
}

function startup({ mainAlreadyReady = false, documentLoading = false } = {}) {
  const elements = new Map();
  const timers = new Map();
  const attributes = new Map(mainAlreadyReady ? [['data-phone-ready', 'true']] : []);
  let time = 0, nextTimer = 0, reloads = 0;
  const element = id => {
    if (!elements.has(id)) elements.set(id, Object.assign(new Events(), {
      textContent: '', hidden: false, disabled: false, attributes: new Map(),
      setAttribute(name, value) { this.attributes.set(name, value); },
    }));
    return elements.get(id);
  };
  element('sender-title').textContent = mainAlreadyReady ? 'Connecting to your computer' : 'Loading your phone controls';
  element('phone-app-state').textContent = 'Loading';
  element('connection-badge').textContent = 'Loading app';
  element('reload-phone').hidden = true;
  element('start-sensors').disabled = true;
  const window = new Events();
  const document = Object.assign(new Events(), {
    readyState: documentLoading ? 'loading' : 'complete',
    getElementById: element,
    documentElement: { getAttribute: name => attributes.get(name) || null },
  });
  vm.runInNewContext(startupSource, {
    window, document,
    location: { hash: '#receiver=private-desktop&key=private-session-key', reload() { reloads++; } },
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, due: time + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  }, { filename: 'phone-startup.js' });
  return {
    element, window, document,
    get timerCount() { return timers.size; },
    get reloads() { return reloads; },
    ready() { window.imuPhoneStartup.ready(); },
    content() { return [...elements.values()].map(item => item.textContent).join('\n'); },
    tick(milliseconds) {
      time += milliseconds;
      for (const [id, timer] of [...timers]) if (timer.due <= time) { timers.delete(id); timer.callback(); }
    },
  };
}

test('a phone module load or execution error visibly fails and offers a working Reload button', () => {
  for (const event of [
    { target: { src: 'https://muk-labs.github.io/IMU-connect/phone.js?v=abc123' } },
    { filename: 'https://muk-labs.github.io/IMU-connect/phone.js?v=abc123', message: 'Unexpected syntax' },
  ]) {
    const app = startup();
    app.window.emit('error', event);
    assert.equal(app.element('phone-app-state').textContent, 'Could not load');
    assert.match(app.element('sender-title').textContent, /could not load/i);
    assert.equal(app.element('connection-badge').attributes.get('data-state'), 'error');
    assert.equal(app.element('reload-phone').hidden, false);
    assert.equal(app.element('start-sensors').disabled, true);
    assert.equal(app.timerCount, 0);
    app.element('reload-phone').emit('click');
    assert.equal(app.reloads, 1);
  }
});

test('the startup watchdog visibly fails after ten seconds without a main-app ready signal', () => {
  const app = startup();
  assert.equal(app.timerCount, 1);
  app.tick(9999);
  assert.equal(app.element('phone-app-state').textContent, 'Loading');
  assert.equal(app.element('reload-phone').hidden, true);
  app.tick(1);
  assert.equal(app.element('phone-app-state').textContent, 'Could not load');
  assert.match(app.element('status-message').textContent, /too long/i);
  assert.equal(app.element('reload-phone').hidden, false);
  assert.equal(app.timerCount, 0);
});

test('main-app readiness cancels the watchdog and late runtime errors cannot replace connection UI', () => {
  const app = startup();
  app.tick(5000); app.ready();
  assert.equal(app.timerCount, 0);
  assert.equal(app.element('phone-app-state').textContent, 'Loaded');
  app.element('sender-title').textContent = 'Ready for movement';
  app.element('status-message').textContent = 'Computer connected';
  app.tick(20_000);
  app.window.emit('error', { filename: '/IMU-connect/phone.js?v=abc123' });
  app.window.emit('unhandledrejection', { reason: new Error('Unrelated later error') });
  assert.equal(app.element('sender-title').textContent, 'Ready for movement');
  assert.equal(app.element('status-message').textContent, 'Computer connected');
  assert.equal(app.element('phone-app-state').textContent, 'Loaded');
  assert.equal(app.element('reload-phone').hidden, true);
});

test('a main module that ran before the classic bootstrap is recognized through its document marker', () => {
  const app = startup({ mainAlreadyReady: true });
  assert.equal(app.element('phone-app-state').textContent, 'Loaded');
  assert.equal(app.timerCount, 0);
  app.tick(30_000);
  app.window.emit('error', { target: { src: '/IMU-connect/phone.js?v=abc123' } });
  assert.equal(app.element('sender-title').textContent, 'Connecting to your computer');
  assert.equal(app.element('reload-phone').hidden, true);
});

test('the watchdog waits for DOM readiness and handles a main-ready signal before DOMContentLoaded', () => {
  const app = startup({ documentLoading: true });
  assert.equal(app.timerCount, 0);
  app.ready();
  app.document.readyState = 'interactive';
  app.document.emit('DOMContentLoaded');
  assert.equal(app.timerCount, 0);
  assert.equal(app.element('phone-app-state').textContent, 'Loaded');
  app.element('reload-phone').emit('click');
  assert.equal(app.reloads, 1, 'the handler is attached even when the main module was already ready');
});

test('startup diagnostics never display pairing secrets, script URLs or raw error contents', () => {
  const secret = 'private-session-key';
  const receiver = 'private-desktop';
  for (const kind of ['error', 'unhandledrejection']) {
    const app = startup();
    app.window.emit(kind, {
      target: { src: `https://example.com/phone.js?v=abc123#receiver=${receiver}&key=${secret}` },
      filename: `https://example.com/phone.js?key=${secret}`,
      message: `Failure with key ${secret}`,
      reason: new Error(`https://example.com/phone.html#receiver=${receiver}&key=${secret}`),
    });
    assert.equal(app.element('phone-app-state').textContent, 'Could not load');
    assert.equal(app.content().includes(secret), false);
    assert.equal(app.content().includes(receiver), false);
    assert.equal(app.content().includes('https://example.com'), false);
  }
});
