import Peer from 'peerjs';

const $ = id => document.getElementById(id);
const ui = {
  connection: $('connection-badge'), sensor: $('sensor-badge'), title: $('sender-title'),
  message: $('status-message'), start: $('start-sensors'), pair: $('pair-again'),
  permissions: $('permission-note'), count: $('stream-count'), rate: $('send-rate'),
  wake: $('wake-note'), glyph: $('phone-glyph'),
};
const params = new URLSearchParams(location.hash.slice(1));
const receiver = params.get('receiver');
const key = params.get('key');
// The pairing secret is session-only. Refreshing this page requires a fresh scan.
if (location.hash) history.replaceState(null, '', location.pathname + location.search);

let peer = null;
let connection = null;
let accepted = false;
let running = false;
let requesting = false;
let generation = 0;
let pairingTimer = null;
let sendTimer = null;
let noDataTimer = null;
let screenLock = null;
let sentInWindow = 0;
let rateWindow = performance.now();
let lastSendAt = -Infinity;
let latest = new Map();
let dirty = false;
let hasSent = false;
let permissionSummary = '';

function setStatus(title, message) {
  ui.title.textContent = title;
  ui.message.textContent = message;
}

function connectionStatus(label, state) {
  ui.connection.textContent = label;
  ui.connection.dataset.state = state;
}

function resetReadings() {
  for (const id of ['acceleration-reading', 'gravity-reading', 'rotation-reading', 'orientation-reading']) $(id).textContent = 'Waiting';
  ui.count.textContent = '0';
  ui.rate.textContent = '0';
  ui.glyph.style.transform = '';
}

function stopSensors({ notify = true, message = 'Tap Start sensors whenever you are ready to move again.' } = {}) {
  const wasRunning = running;
  running = false;
  requesting = false;
  window.removeEventListener('devicemotion', onMotion);
  window.removeEventListener('deviceorientation', onOrientation);
  clearInterval(sendTimer);
  clearTimeout(noDataTimer);
  sendTimer = null;
  noDataTimer = null;
  latest.clear();
  dirty = false;
  hasSent = false;
  sentInWindow = 0;
  if (screenLock) {
    screenLock.release().catch(() => {});
    screenLock = null;
  }
  ui.wake.textContent = 'Keep this page visible and the screen awake. Switching apps pauses sensor sending.';
  document.body.classList.remove('is-streaming');
  ui.start.textContent = 'Start sensors';
  ui.start.dataset.running = 'false';
  ui.start.disabled = !accepted;
  ui.sensor.textContent = wasRunning ? 'Sensors paused' : 'Sensors off';
  resetReadings();
  if (notify && wasRunning && accepted && connection?.open) {
    try { connection.send({ type: 'paused' }); } catch { /* The disconnected UI is handled by the connection event. */ }
  }
  if (accepted && wasRunning) setStatus('Movement paused', message);
}

function destroyPairing() {
  clearTimeout(pairingTimer);
  pairingTimer = null;
  accepted = false;
  stopSensors({ notify: false });
  const oldConnection = connection;
  const oldPeer = peer;
  connection = null;
  peer = null;
  oldConnection?.close();
  oldPeer?.destroy();
}

function pairingFailed(title, message, attempt) {
  if (attempt !== generation) return;
  generation++;
  destroyPairing();
  connectionStatus('Not connected', 'error');
  ui.pair.hidden = false;
  setStatus(title, message);
}

function pair() {
  const attempt = ++generation;
  destroyPairing();
  ui.pair.hidden = true;
  ui.start.disabled = true;
  if (!receiver || !key || receiver.length > 256 || key.length > 512 || !/^[a-zA-Z0-9_-]+$/.test(receiver)) {
    connectionStatus('Not paired', 'waiting');
    setStatus('Scan your computer’s QR code', 'Open IMU Connect on your computer and scan its current pairing code with this phone.');
    ui.permissions.textContent = 'Pairing links are temporary. If this page was refreshed, scan the code again.';
    return;
  }
  if (!window.isSecureContext) {
    connectionStatus('HTTPS needed', 'error');
    setStatus('Open the secure pairing link', 'Phone sensors need HTTPS. Scan the QR code from the published IMU Connect workspace.');
    return;
  }
  if (!('RTCPeerConnection' in window)) {
    connectionStatus('Browser unsupported', 'error');
    setStatus('Try your phone’s full browser', 'This browser cannot make the connection. Open the pairing link in Safari on iPhone or Chrome on Android.');
    return;
  }
  connectionStatus('Connecting', 'waiting');
  setStatus('Connecting to your computer', 'Keep the desktop workspace open while your phone pairs.');
  ui.permissions.textContent = 'You choose when sensor access starts. Camera and microphone access are not needed.';
  pairingTimer = setTimeout(() => pairingFailed('The connection is taking too long', 'Keep both devices on the same Wi-Fi network, then try Pair again. If needed, scan a fresh code from the computer.', attempt), 20000);
  try {
    peer = new Peer(undefined, { debug: 0, config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] } });
    peer.on('open', () => {
      if (attempt !== generation || !peer) return;
      connection = peer.connect(receiver, { reliable: false, serialization: 'json', metadata: { app: 'imu-connect', version: 1 } });
      const current = connection;
      current.on('open', () => {
        if (attempt !== generation || current !== connection) return;
        try { current.send({ type: 'hello', key, version: 1, name: 'Phone browser' }); }
        catch { pairingFailed('Could not complete pairing', 'Try Pair again, or scan a fresh code from the computer.', attempt); }
      });
      current.on('data', data => {
        if (attempt !== generation || current !== connection || !data || typeof data !== 'object') return;
        if (data.type === 'accepted') {
          if (accepted) return;
          clearTimeout(pairingTimer);
          accepted = true;
          connectionStatus('Computer connected', 'connected');
          ui.start.disabled = false;
          ui.pair.hidden = true;
          setStatus('Ready for movement', 'Start sensors, allow motion access, then tilt or turn your phone. Your streams will appear on the computer.');
        } else if (data.type === 'rejected') {
          pairingFailed('Pairing was not accepted', 'The code may have expired or another phone may already be connected. Scan the current code from your computer.', attempt);
        }
      });
      current.on('close', () => pairingFailed('Your computer disconnected', 'Sensor sending has stopped. Keep the desktop workspace open, then try Pair again or scan its new code.', attempt));
      current.on('error', () => pairingFailed('The connection was interrupted', 'Sensor sending has stopped. Check the Wi-Fi connection and try Pair again.', attempt));
    });
    peer.on('error', error => {
      if (attempt !== generation) return;
      // Signaling is not needed to keep an established direct data connection alive.
      if (accepted && connection?.open && ['network', 'server-error', 'socket-error', 'socket-closed'].includes(error?.type)) return;
      pairingFailed('Could not reach your computer', 'Check that its workspace is still open. Use the same Wi-Fi network, then try Pair again or scan a fresh code.', attempt);
    });
    peer.on('disconnected', () => {
      if (attempt !== generation || (accepted && connection?.open)) return;
      pairingFailed('Pairing service disconnected', 'Check your internet connection, then try Pair again.', attempt);
    });
  } catch {
    pairingFailed('This browser could not connect', 'Open the pairing link in your phone’s full browser and try again.', attempt);
  }
}

function updateGroup(prefix, label, axes, source, unit) {
  const time = performance.now();
  for (const axis of axes) {
    const id = `${prefix}.${axis}`;
    const value = source?.[axis];
    if (typeof value === 'number' && Number.isFinite(value)) {
      latest.set(id, { id, label: `${label} ${axis.length === 1 ? axis.toUpperCase() : axis} (${unit})`, value, updatedAt: time });
    } else latest.delete(id);
  }
  dirty = true;
}

function onMotion(event) {
  if (!running) return;
  updateGroup('acceleration', 'Acceleration', ['x', 'y', 'z'], event.acceleration, 'm/s²');
  updateGroup('accelerationIncludingGravity', 'Acceleration + gravity', ['x', 'y', 'z'], event.accelerationIncludingGravity, 'm/s²');
  updateGroup('rotationRate', 'Rotation', ['alpha', 'beta', 'gamma'], event.rotationRate, '°/s');
}

function onOrientation(event) {
  if (!running) return;
  updateGroup('orientation', 'Orientation', ['alpha', 'beta', 'gamma'], event, '°');
}

function renderReadings(values) {
  const groups = [
    ['acceleration', 'acceleration-reading'], ['accelerationIncludingGravity', 'gravity-reading'],
    ['rotationRate', 'rotation-reading'], ['orientation', 'orientation-reading'],
  ];
  for (const [prefix, target] of groups) {
    const readings = values.filter(item => item.id.startsWith(`${prefix}.`));
    $(target).textContent = readings.length ? readings.map(item => `${item.id.split('.').at(-1)} ${item.value.toFixed(1)}`).join(' · ') : 'Not available';
  }
  const tilt = values.find(item => item.id === 'orientation.gamma');
  if (tilt) ui.glyph.style.transform = `rotate(${Math.max(-30, Math.min(30, tilt.value))}deg)`;
  ui.count.textContent = String(values.length);
}

function sendLatest() {
  if (!running || !accepted || !connection?.open) return;
  const now = performance.now();
  for (const [id, item] of latest) if (now - item.updatedAt > 1000) latest.delete(id);
  if (now - rateWindow >= 1000) {
    ui.rate.textContent = String(Math.round(sentInWindow * 1000 / (now - rateWindow)));
    sentInWindow = 0;
    rateWindow = now;
  }
  if (hasSent && now - lastSendAt > 1500) {
    hasSent = false;
    ui.sensor.textContent = 'No fresh readings';
    document.body.classList.remove('is-streaming');
    renderReadings([]);
    setStatus('Waiting for fresh movement data', 'The phone has stopped providing fresh readings. Keep this page visible and check motion access if readings do not return.');
  }
  if (!dirty || now - lastSendAt < 1000 / 30) return;
  // Drop old samples and skip frames under backpressure rather than queue movement.
  const values = [...latest.values()].map(({ id, label, value }) => ({ id, label, value }));
  if (!values.length) {
    dirty = false;
    renderReadings([]);
    return;
  }
  if (connection.bufferSize > 0 || (connection.dataChannel?.bufferedAmount ?? 0) > 65536) return;
  try {
    connection.send({ type: 'motion', timestamp: Date.now(), values });
  } catch {
    pairingFailed('The connection was interrupted', 'Sensor sending has stopped. Check the Wi-Fi connection and try Pair again.', generation);
    return;
  }
  dirty = false;
  lastSendAt = now;
  sentInWindow++;
  renderReadings(values);
  if (!hasSent) {
    hasSent = true;
    clearTimeout(noDataTimer);
    ui.sensor.textContent = 'Sending live';
    document.body.classList.add('is-streaming');
    setStatus('Your movement is connected', 'Choose streams and map them to MIDI controls in the workspace on your computer.');
  }
}

function requestSensorPermission(Constructor) {
  if (!Constructor) return Promise.resolve('unsupported');
  try {
    // Called synchronously from the click handler before either permission is awaited.
    return typeof Constructor.requestPermission === 'function'
      ? Promise.resolve(Constructor.requestPermission()).catch(() => 'denied')
      : Promise.resolve('granted');
  } catch { return Promise.resolve('denied'); }
}

async function startSensors() {
  if (running) { stopSensors(); return; }
  if (!accepted || requesting || document.visibilityState !== 'visible') return;
  const attempt = generation;
  requesting = true;
  ui.start.disabled = true;
  ui.start.textContent = 'Requesting sensor access…';
  const motionPermission = requestSensorPermission(window.DeviceMotionEvent);
  const orientationPermission = requestSensorPermission(window.DeviceOrientationEvent);
  const [motion, orientation] = await Promise.all([motionPermission, orientationPermission]);
  if (attempt !== generation || !accepted) return;
  requesting = false;
  ui.start.disabled = false;
  if (motion !== 'granted' && orientation !== 'granted') {
    ui.start.textContent = 'Start sensors';
    ui.sensor.textContent = 'No sensor access';
    const unsupported = motion === 'unsupported' && orientation === 'unsupported';
    setStatus(unsupported ? 'Sensors are not available here' : 'Motion permission is needed', unsupported
      ? 'Try opening this link in your phone’s full browser. This device or browser does not expose motion sensors.'
      : 'Allow motion and orientation access in this browser’s site settings, then try Start sensors again.');
    return;
  }
  if (document.visibilityState !== 'visible') {
    ui.start.textContent = 'Start sensors';
    setStatus('Ready when you return', 'Keep this page visible, then tap Start sensors.');
    return;
  }
  running = true;
  latest.clear();
  dirty = false;
  hasSent = false;
  lastSendAt = -Infinity;
  rateWindow = performance.now();
  sentInWindow = 0;
  if (motion === 'granted') window.addEventListener('devicemotion', onMotion, { passive: true });
  if (orientation === 'granted') window.addEventListener('deviceorientation', onOrientation, { passive: true });
  permissionSummary = motion !== 'granted' ? 'Motion readings are unavailable. Orientation access is enabled.'
    : orientation !== 'granted' ? 'Orientation readings are unavailable. Motion access is enabled.'
      : 'Only available sensor readings are sent. Tap Stop sensors to pause immediately.';
  ui.permissions.textContent = permissionSummary;
  ui.sensor.textContent = 'Waiting for readings';
  ui.start.textContent = 'Stop sensors';
  ui.start.dataset.running = 'true';
  setStatus('Listening to your phone', 'Tilt or turn your phone. Readings will appear here as soon as the browser provides them.');
  sendTimer = setInterval(sendLatest, 34);
  noDataTimer = setTimeout(() => {
    if (running && !hasSent) setStatus('No sensor readings yet', 'This browser has not provided motion data. Try moving your phone, check motion permissions, or open the link in your phone’s full browser.');
  }, 4500);
  if (navigator.wakeLock?.request) {
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (!running || attempt !== generation) { await lock.release(); return; }
      screenLock = lock;
      ui.wake.textContent = 'The screen is being kept awake while this page is visible. Switching apps pauses sensor sending.';
      lock.addEventListener('release', () => {
        if (screenLock === lock) {
          screenLock = null;
          ui.wake.textContent = 'Keep this page visible and the screen awake. Switching apps pauses sensor sending.';
        }
      });
    } catch { /* Keeping the screen awake is optional and may be denied by the OS. */ }
  }
}

ui.start.addEventListener('click', startSensors);
ui.pair.addEventListener('click', pair);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && running) stopSensors({ message: 'Sending paused when this page moved into the background. Tap Start sensors to resume.' });
});
window.addEventListener('pagehide', () => {
  stopSensors();
  generation++;
  destroyPairing();
  connectionStatus('Not connected', 'waiting');
  ui.pair.hidden = false;
  setStatus('Connection closed', 'Tap Pair again to reconnect to your computer.');
});
pair();
