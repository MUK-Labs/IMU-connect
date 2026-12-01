import Peer from 'peerjs';
import QRCode from 'qrcode';
import { normalizeMapping, mapValue, midiMessage, detectConflicts, parsePreset, exportPreset } from './mapping.js';
import { validateMotion } from './protocol.js';
import { getPeerOptions, relayConfigured, relayStatus } from './rtc-config.js';
import { observeConnection, formatConnectionDiagnostics } from './connection-diagnostics.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const diagnosticObservers = new Set();
let lastMappingTick = -Infinity;
let lastMappedPacketCount = 0;
$('#pair-relay').textContent = relayStatus;
const state = { source: 'browser', zigLastSample: 0, mode: 'idle', streams: new Map(), focus: null, count: 0, rate: 0, rateSince: performance.now(), lastSample: 0, peer: null, connection: null, pendingConnections: new Set(), socket: null, pairKey: null, phoneLink: null, midi: null, output: null, armed: false, mappings: [], routeValues: new Map(), sentValues: new Map(), lastRateCount: 0, demoTimer: null, generation: 0 };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasFields = (value, fields) => isRecord(value) && fields.every(field => Object.hasOwn(value, field));
const isFresh = updated => updated > 0 && Date.now() - updated >= 0 && Date.now() - updated < 2000;
function invalidateSignals() {
  state.lastSample = 0; state.zigLastSample = 0; state.rate = 0; state.lastRateCount = state.count; state.rateSince = performance.now();
  state.streams.forEach(stream => { stream.updated = 0; });
}
const params = new URLSearchParams(location.hash.slice(1));
if (params.has('token')) { $('#bridge-token').value = params.get('token'); $('#bridge-port').value = params.get('bridgePort') || '8080'; state.source = ['browser','hyperimu','zigsim','osc'].includes(params.get('source')) ? params.get('source') : 'hyperimu'; }
if (location.hash) history.replaceState(null, '', location.pathname + location.search);
try { const stored = localStorage.getItem('imu-connect:mappings'); if (stored) state.mappings = parsePreset(stored); } catch { /* Invalid/disabled local storage is nonessential. */ }

function notice(message) { $('#notice').textContent = message; $('#notice').hidden = !message; }
function navigate(step) {
  $$('.page').forEach(page => { page.hidden = page.id !== step; page.classList.toggle('active', page.id === step); });
  $$('.step').forEach(button => { button.classList.toggle('active', button.dataset.step === step); if (button.dataset.step === step) button.setAttribute('aria-current', 'step'); else button.removeAttribute('aria-current'); });
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (step === 'monitor') drawPlot();
}
$$('[data-step]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.step)));
$$('[data-go]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.go)));

function disarm(message = '') {
  const wasArmed = state.armed;
  state.armed = false; state.sentValues.clear(); state.routeValues.clear();
  if (wasArmed && message) notice(message);
  updateArm();
}
function disconnect() {
  const wasDemo = state.mode === 'demo';
  disarm(); state.generation++;
  for (const stop of diagnosticObservers) stop();
  diagnosticObservers.clear();
  $('#pair-network').textContent = 'Waiting for a phone';
  clearInterval(state.demoTimer); state.demoTimer = null;
  const connection = state.connection, peer = state.peer, socket = state.socket;
  state.connection = null; state.peer = null; state.socket = null;
  for (const pending of state.pendingConnections) pending.close();
  state.pendingConnections.clear();
  connection?.close(); peer?.destroy(); socket?.close();
  state.mode = 'idle'; state.pairKey = null; state.phoneLink = null;
  invalidateSignals();
  if (wasDemo && state.mappings.some(mapping => mapping.enabled && mapping.streamId.startsWith('demo:'))) {
    state.mappings = state.mappings.map(mapping => mapping.streamId.startsWith('demo:') ? { ...mapping, enabled: false } : mapping);
    persist(); renderMappings();
  }
  $('#copy-link').disabled = true; $('#qr').hidden = true; $('#qr-empty').hidden = false;
  $('#pair').disabled = false; $('#pair').textContent = 'Create pairing code';
  $('#demo').textContent = 'Try a demo';
  $('#pair-status').textContent = 'Create a private session, then scan it with your phone camera.';
  $('#diag-transport').textContent = 'Not connected';
  $('#setup-status').textContent = 'Waiting for a connection';
  updateStats();
}
function clearSignals() {
  state.streams.clear(); state.focus = null; state.count = 0; invalidateSignals();
  renderStreams(); updateStats(); drawPlot();
}
function updateReceiverUI() {
  const ready = state.mode === 'bridge' && state.socket?.readyState === WebSocket.OPEN;
  $('#receiver-ready').hidden = !ready;
  $('#receiver-install').hidden = ready;
  $('#copy-ip').disabled = !ready || !$('#ip-select').value;
  if (!ready) {
    $('#ip-select').disabled = true;
    $('#ip-select').replaceChildren(new Option('Start receiver to detect IP', ''));
  }
  const live = ready && isFresh(state.zigLastSample);
  $('#zig-reception').classList.toggle('live', live);
  $('#zig-reception').textContent = !ready ? 'Waiting for the receiver. Your sensor names will appear automatically.'
    : live ? 'ZIG SIM is sending motion. Open the signal monitor to choose a sensor.'
      : isFresh(state.lastSample) ? 'Data is arriving, but no recognized ZIG SIM motion stream yet. Select Gyro and use OSC format.'
        : 'Receiver ready. Open ZIG SIM’s Start tab and rotate your phone.';
}
function updateLauncher() {
  const descriptions = {
    mac: 'Double-click Start receiver.command in the extracted folder.',
    windows: 'Double-click Start receiver.cmd in the extracted folder.',
    linux: 'In the extracted folder, open a terminal and run: sh start-receiver.sh',
  };
  $('#launcher-instruction').textContent = descriptions[$('#receiver-os').value] || descriptions.mac;
}
const platform = navigator.userAgentData?.platform || navigator.platform || '';
$('#receiver-os').value = /win/i.test(platform) ? 'windows' : /linux/i.test(platform) ? 'linux' : 'mac';
$('#receiver-os').addEventListener('change', updateLauncher);
updateLauncher();
async function copySetting(value, button, label) {
  try { await navigator.clipboard.writeText(value); button.textContent = 'Copied'; setTimeout(() => { button.textContent = label; }, 1800); }
  catch { notice('Clipboard access is unavailable. Select and copy the displayed value.'); }
}
$('#copy-command').addEventListener('click', () => copySetting($('#receiver-command').textContent, $('#copy-command'), 'Copy command'));
$('#copy-ip').addEventListener('click', () => { if ($('#ip-select').value) copySetting($('#ip-select').value, $('#copy-ip'), 'Copy IP address'); });
$('#ip-select').addEventListener('change', updateReceiverUI);
function selectSource(source) {
  if (!['browser','hyperimu','zigsim','osc'].includes(source)) return;
  if (source !== state.source) {
    if (source !== 'browser' && state.source !== 'browser' && state.mode === 'bridge') disarm();
    else disconnect();
    clearSignals(); notice('');
  }
  state.source = source;
  $$('.source-card').forEach(card => { const selected = card.dataset.source === source; card.classList.toggle('selected', selected); card.setAttribute('aria-pressed', String(selected)); card.querySelector('.card-footer b').textContent = selected ? 'Selected' : 'Choose'; });
  $('#browser-setup').hidden = source !== 'browser'; $('#bridge-setup').hidden = source === 'browser';
  $('#hyper-guide').hidden = source !== 'hyperimu'; $('#osc-guide').hidden = source !== 'osc';
  for (const id of ['#zig-install','#zig-guide','#zig-format','#zig-rate']) $(id).hidden = source !== 'zigsim';
  if (source === 'zigsim') QRCode.toCanvas($('#zig-store-qr'), 'https://apps.apple.com/app/id1112909974', {width:156,margin:2,color:{dark:'#153e35',light:'#ffffff'}}).catch(() => { $('#zig-store-qr').hidden = true; });
  $('#app-guide-title').textContent = source === 'zigsim' ? 'Set up ZIG SIM' : source === 'hyperimu' ? 'Configure HyperIMU' : 'Configure your OSC app';
  $('#connect-title').textContent = source === 'zigsim' ? 'Connect ZIG SIM' : source === 'browser' ? 'Meet your new instrument.' : 'Connect your sensor app';
  $('#app-settings-intro').textContent = source === 'zigsim' ? 'Open ZIG SIM’s Settings tab and enter these values.' : 'Copy these values into your phone app.';
  $('#receiver-command').textContent = `node bridge/index.mjs --open --source ${source === 'browser' ? 'zigsim' : source}`;
  $('#connect-lead').textContent = source === 'browser' ? 'A phone, a browser, and a little movement.' : source === 'zigsim' ? 'Install the free iOS app, start the receiver, then copy your connection settings.' : 'Use your existing app with the local UDP receiver.';
  updateReceiverUI();
}
$$('[data-source]').forEach(button => button.addEventListener('click', () => selectSource(button.dataset.source)));
selectSource(state.source);

function updateConnection() {
  const fresh = isFresh(state.lastSample);
  const labels = { idle: 'No source connected', pairing: 'Ready to pair', phone: fresh ? 'Phone · receiving' : 'Phone · waiting for motion', bridge: fresh ? 'UDP · receiving' : 'Receiver · waiting for data', demo: 'Demo · simulated signals' };
  $('#connection-badge').textContent = labels[state.mode];
  $('#connection-badge').className = 'badge' + (state.mode === 'demo' ? ' demo' : fresh && ['phone','bridge'].includes(state.mode) ? ' live' : '');
  $('#stat-source').textContent = { idle:'Not connected', pairing:'Waiting for phone', phone:'Phone browser', bridge:state.source === 'zigsim' ? 'ZIG SIM / OSC' : state.source === 'hyperimu' ? 'HyperIMU / UDP' : 'OSC / UDP', demo:'Simulated demo' }[state.mode];
  updateArm(); updateReceiverUI();
}
function acceptSamples(values, source) {
  if (!Array.isArray(values) || !values.length || values.length > 256) return false;
  const ids = new Set();
  for (const sample of values) {
    if (!hasFields(sample, ['id','label','value']) || typeof sample.id !== 'string' || !sample.id.trim() || sample.id.length > 2048 ||
        typeof sample.label !== 'string' || !sample.label.trim() || sample.label.length > 256 || !Number.isFinite(sample.value) || ids.has(sample.id)) return false;
    ids.add(sample.id);
  }
  const now = Date.now();
  // Check before refreshing timestamps: a packet after sleep must not hide a
  // stale input gap and silently resume an armed MIDI output.
  checkMidiReady();
  let accepted = 0;
  for (const sample of values) {
    if (!state.streams.has(sample.id) && state.streams.size >= 256) continue;
    const stream = state.streams.get(sample.id) || { id:sample.id, label:sample.label, source, value:0, min:Infinity, max:-Infinity, history:[] };
    if (isRecord(sample.range) && Number.isFinite(sample.range.min) && Number.isFinite(sample.range.max) && sample.range.min < sample.range.max) stream.range = {min:sample.range.min,max:sample.range.max};
    stream.value = sample.value; stream.min = Math.min(stream.min, sample.value); stream.max = Math.max(stream.max, sample.value); stream.updated = now;
    stream.history.push({ time:now, value:sample.value });
    if (stream.history.length > 500) stream.history.splice(0, stream.history.length - 500);
    state.streams.set(sample.id, stream);
    if (!state.focus) state.focus = sample.id;
    accepted++;
  }
  if (!accepted) return false;
  state.lastSample = now; state.count++;
  if (values.some(sample => sample.label.startsWith('ZIG SIM · '))) state.zigLastSample = now;
  $('#setup-status').textContent = state.mode === 'demo' ? 'Simulated values arriving. Demo never sends MIDI.' : 'Sensor values are arriving. Open the signal monitor.';
  // Hidden-tab timers may run only once a second. Network events keep control
  // changes responsive while the user works in a DAW or another browser tab.
  if (document.hidden && state.armed) processMappings();
  return true;
}

$('#pair').addEventListener('click', async () => {
  disconnect(); clearSignals(); notice('');
  const generation = state.generation;
  state.mode = 'pairing'; state.pairKey = crypto.randomUUID();
  $('#pair').disabled = true; $('#pair-status').textContent = 'Contacting the pairing service…';
  let peer;
  try { peer = new Peer(`imu-${crypto.randomUUID()}`, getPeerOptions()); }
  catch { state.mode = 'idle'; $('#pair').disabled = false; $('#pair-status').textContent = 'This browser could not start pairing. Use a current desktop browser with WebRTC support.'; updateConnection(); return; }
  state.peer = peer;
  const readyTimeout = setTimeout(() => { if (state.peer === peer && !state.phoneLink) { $('#pair-status').textContent = 'Pairing service did not respond. Check internet access and try again.'; $('#pair').disabled = false; } }, 15000);
  peer.on('open', async id => {
    clearTimeout(readyTimeout); if (generation !== state.generation) return;
    const local = ['127.0.0.1','localhost'].includes(location.hostname);
    const phone = new URL('phone.html', local ? 'https://muk-labs.github.io/IMU-connect/' : location.href);
    // A fresh document URL avoids stale HTML and fragment-only navigation to an old session.
    phone.searchParams.set('v', Date.now().toString(36));
    phone.hash = new URLSearchParams({receiver:id, key:state.pairKey}).toString();
    state.phoneLink = phone.href;
    try { await QRCode.toCanvas($('#qr'), phone.href, { width:220, margin:2, color:{dark:'#153e35',light:'#ffffff'} }); }
    catch { notice('QR code could not be drawn. Use Copy phone link.'); }
    if (generation !== state.generation) return;
    $('#qr').hidden = false; $('#qr-empty').hidden = true; $('#copy-link').disabled = false;
    $('#pair').disabled = false; $('#pair').textContent = 'Create a new session';
    $('#pair-status').textContent = 'Scan this code with your phone camera, then tap Start sensors.';
    if (local) notice('The phone link opens the HTTPS GitHub Pages app; phone motion access needs HTTPS. The published version must be available for this local preview to pair.');
    updateConnection();
  });
  peer.on('connection', connection => {
    if (generation !== state.generation || state.connection || state.pendingConnections.size >= 4) return connection.close();
    state.pendingConnections.add(connection);
    let authenticated = false, closed = false, channelReady = false, windowStart = performance.now(), received = 0;
    const stopDiagnostics = observeConnection(connection, snapshot => {
      if (closed || generation !== state.generation || (state.connection && state.connection !== connection)) return;
      $('#pair-network').textContent = formatConnectionDiagnostics(snapshot);
    });
    diagnosticObservers.add(stopDiagnostics);
    let negotiationTimer = null, handshakeTimer = null;
    const clearTimers = () => { clearTimeout(negotiationTimer); clearTimeout(handshakeTimer); };
    const ended = (message = 'Phone disconnected. Scan the code again to reconnect.') => {
      if (closed) return;
      closed = true; clearTimers(); stopDiagnostics(); diagnosticObservers.delete(stopDiagnostics); state.pendingConnections.delete(connection);
      if (state.connection === connection) { state.connection = null; disarm('Phone disconnected. MIDI output stopped.'); state.mode = 'pairing'; invalidateSignals(); $('#pair-status').textContent = message; updateStats(); }
      else if (generation === state.generation && !state.connection && !state.pendingConnections.size) $('#pair-status').textContent = message;
    };
    const fail = message => { ended(message); connection.close(); };
    const opened = () => {
      if (closed || generation !== state.generation || (state.connection && state.connection !== connection)) return fail();
      if (channelReady || authenticated) return;
      channelReady = true; clearTimeout(negotiationTimer);
      $('#pair-status').textContent = 'Phone connection open. Confirming the pairing code…';
      handshakeTimer = setTimeout(() => fail('Phone did not confirm the pairing code. Tap Pair again on your phone or scan a fresh code.'), 10000);
    };
    $('#pair-status').textContent = 'Phone found. Establishing an encrypted connection…';
    // PeerJS emits connection when an offer arrives, before ICE negotiation finishes.
    negotiationTimer = setTimeout(() => fail(relayConfigured
      ? 'Phone connection timed out. Open Connection details below to check the network route.'
      : 'Phone connection timed out. No direct route opened, and this site has no relay configured. Open Connection details below.'), 30000);
    connection.on('open', opened);
    connection.on('error', () => fail('Phone connection failed. Tap Pair again on your phone, or try another network.'));
    connection.on('data', data => {
      if (closed || generation !== state.generation || !connection.open) return fail();
      if (!authenticated) {
        if (!hasFields(data, ['type','version','key']) || data.type !== 'hello' || data.version !== 1 || data.key !== state.pairKey || state.connection) return fail('Pairing code was not accepted. Scan the current code from your computer.');
        authenticated = true; clearTimers(); state.pendingConnections.delete(connection); state.connection = connection; state.mode = 'phone';
        disarm(); invalidateSignals();
        try { connection.send({type:'accepted'}); } catch { fail(); return; }
        $('#pair-status').textContent = 'Phone connected. Tap Start sensors on your phone.';
        $('#diag-transport').textContent = 'Encrypted WebRTC data channel';
        $('#diag-detail').textContent = 'Phone browser. Sensor availability depends on the device and browser.';
        updateConnection(); return;
      }
      if (state.connection !== connection) return fail();
      if (!hasFields(data, ['type'])) return;
      if (data.type === 'paused') { disarm('Phone sensors paused. MIDI output stopped.'); invalidateSignals(); $('#pair-status').textContent = 'Phone connected; sensors paused.'; updateStats(); return; }
      if (performance.now() - windowStart >= 1000) { windowStart = performance.now(); received = 0; }
      if (++received > 60) return;
      if (!hasFields(data, ['values']) || !Array.isArray(data.values) || data.values.some(value => !hasFields(value, ['id','label','value']))) return;
      try { acceptSamples(validateMotion(data), 'Phone browser'); $('#pair-status').textContent = 'Connected and receiving motion.'; } catch { /* Drop malformed peer data. */ }
    });
    connection.on('close', () => ended());
    if (connection.open) opened();
  });
  peer.on('error', error => {
    clearTimeout(readyTimeout); if (generation !== state.generation) return;
    $('#pair').disabled = false;
    $('#pair-status').textContent = `Pairing unavailable (${error.type || 'connection error'}). Check internet access, disable a VPN, or try another network.`;
    if (!state.connection) updateConnection();
  });
  peer.on('disconnected', () => { if (generation === state.generation && !state.connection) { $('#pair-status').textContent = 'Pairing service disconnected. Create a new session to retry.'; $('#pair').disabled = false; } });
  updateConnection();
});
$('#copy-link').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(state.phoneLink); $('#copy-link').textContent = 'Link copied'; setTimeout(() => $('#copy-link').textContent = 'Copy phone link', 2000); }
  catch { notice('Clipboard access is unavailable. Scan the QR code with your phone camera.'); }
});
function connectReceiver() {
  const token = $('#bridge-token').value.trim(), port = Number($('#bridge-port').value);
  if (!token || !Number.isInteger(port) || port < 1 || port > 65535) return notice('Enter the receiver’s session token and a port from 1 to 65535.');
  disconnect(); clearSignals(); notice('');
  const generation = state.generation;
  let socket;
  try { socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`); }
  catch { return notice('The browser blocked the local connection. Open the local link printed by the receiver.'); }
  state.socket = socket;
  let receivedHello = false;
  $('#setup-status').textContent = 'Connecting to the local receiver…';
  socket.addEventListener('message', event => {
    if (generation !== state.generation) return;
    if (typeof event.data !== 'string' || event.data.length > 1024 * 1024) return;
    let data; try { data = JSON.parse(event.data); } catch { return; }
    if (!hasFields(data, ['type'])) return;
    if (data.type === 'hello' && data.protocolVersion === 1) {
      if (receivedHello || !Number.isInteger(data.udpPort) || data.udpPort < 1 || data.udpPort > 65535 || !Array.isArray(data.addresses) || data.addresses.length > 64 ||
          data.addresses.some(entry => !hasFields(entry, ['name','address']) || typeof entry.name !== 'string' || entry.name.length > 128 ||
            typeof entry.address !== 'string' || !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(entry.address))) return;
      receivedHello = true;
      state.mode = 'bridge'; $('#udp-port').textContent = data.udpPort;
      $('#ip-select').replaceChildren();
      for (const entry of data.addresses || []) { const option = new Option(`${entry.address} (${entry.name})`, entry.address); $('#ip-select').add(option); }
      if (!$('#ip-select').options.length) $('#ip-select').add(new Option('No LAN IPv4 address found', ''));
      $('#ip-select').disabled = data.addresses.length === 0;
      $('#diag-transport').textContent = `Local WebSocket · UDP port ${data.udpPort}`;
      $('#setup-status').textContent = 'Receiver connected. Set the destination in your phone app.';
      updateConnection();
    } else if (data.type === 'packet' && receivedHello && state.mode === 'bridge' && ['csv','json','osc'].includes(data.format) &&
        hasFields(data.source, ['address']) && typeof data.source.address === 'string' && data.source.address.length <= 64) {
      acceptSamples(data.streams, `${data.format.toUpperCase()} · ${data.source.address}`);
    } else if (data.type === 'stats' && receivedHello && Number.isSafeInteger(data.invalidPackets) && data.invalidPackets >= 0 &&
        Number.isSafeInteger(data.droppedPackets) && data.droppedPackets >= 0 &&
        (data.lastError === null || typeof data.lastError === 'string' && data.lastError.length <= 300)) {
      $('#diag-invalid').textContent = data.invalidPackets;
      $('#diag-detail').textContent = data.lastError || `UDP receiver ready. ${data.droppedPackets} packets dropped.`;
    }
  });
  socket.addEventListener('close', () => { if (state.socket === socket) { state.socket = null; state.mode = 'idle'; disarm('Receiver disconnected. MIDI output stopped.'); invalidateSignals(); updateStats(); $('#setup-status').textContent = 'Receiver disconnected. Reopen the receiver launcher to reconnect.'; } });
  socket.addEventListener('error', () => { if (state.socket === socket) { disarm(); invalidateSignals(); state.mode = 'idle'; updateStats(); socket.close(); notice('Could not reach the receiver. Check its token and port, allow local-network access, or use its printed localhost link.'); } });
}
$('#bridge-connect').addEventListener('click', connectReceiver);

$('#demo').addEventListener('click', () => {
  if (state.mode === 'demo') { disconnect(); clearSignals(); notice(''); return; }
  disconnect(); clearSignals(); state.mode = 'demo';
  $('#demo').textContent = 'Stop demo';
  notice('Demo mode: these are simulated signals. MIDI output is disabled. Pair your phone for live control.');
  $('#diag-transport').textContent = 'Browser simulation';
  const start = performance.now();
  state.demoTimer = setInterval(() => { const t = (performance.now() - start) / 1000; acceptSamples([
    {id:'demo:acceleration.x',label:'Acceleration X',value:Math.sin(t * 1.4) * 7.5},
    {id:'demo:acceleration.y',label:'Acceleration Y',value:Math.cos(t * .9) * 4.2},
    {id:'demo:acceleration.z',label:'Acceleration Z',value:Math.sin(t * .8 + 1) * 2.8},
    {id:'demo:rotationRate.alpha',label:'Rotation α',value:Math.sin(t * .6) * 55},
    {id:'demo:orientation.beta',label:'Tilt β',value:Math.sin(t * .45) * 70}
  ], 'Simulated · not a phone'); }, 33);
  navigate('monitor'); updateConnection();
});

function renderStreams() {
  const container = $('#streams');
  if (!state.streams.size) { delete container.dataset.signature; container.innerHTML = '<div class="empty">Your signals will appear here.<br>Connect your phone or try the demo.</div>'; $('#stream-count').textContent = '0'; $('#add-mapping').disabled = true; return; }
  // Rebuild only when the stream set changes, so focus and keyboard navigation remain stable.
  const signature = JSON.stringify([...state.streams.keys()]);
  if (container.dataset.signature !== signature) {
    container.replaceChildren();
    for (const stream of state.streams.values()) {
      const button = document.createElement('button'); button.className = 'stream-item'; button.dataset.id = stream.id;
      const description = document.createElement('span'), label = document.createElement('span'), origin = document.createElement('small'), value = document.createElement('b');
      label.textContent = stream.label; origin.textContent = stream.source; description.append(label, origin); button.append(description, value);
      button.addEventListener('click', () => { state.focus = stream.id; renderStreams(); drawPlot(); }); container.append(button);
    }
    container.dataset.signature = signature;
  }
  for (const button of container.children) { const stream = state.streams.get(button.dataset.id); if (!stream) continue; button.classList.toggle('active', state.focus === stream.id); button.setAttribute('aria-pressed', String(state.focus === stream.id)); button.querySelector('b').textContent = isFresh(stream.updated) ? format(stream.value) : 'stale'; }
  $('#stream-count').textContent = state.streams.size; $('#add-mapping').disabled = !state.focus;
}
function format(value) { return Math.abs(value) >= 10000 ? value.toExponential(2) : value.toFixed(2); }
function drawPlot() {
  const canvas = $('#plot'); if ($('#monitor').hidden) return;
  const width = canvas.clientWidth, height = canvas.clientHeight, ratio = Math.min(devicePixelRatio || 1, 2);
  if (!width || !height) return;
  canvas.width = width * ratio; canvas.height = height * ratio;
  const context = canvas.getContext('2d'); context.scale(ratio, ratio);
  const stream = state.streams.get(state.focus);
  context.strokeStyle = '#e3ece6'; context.lineWidth = 1;
  for (let i=0;i<5;i++) { const y=15 + i*(height-30)/4; context.beginPath(); context.moveTo(0,y); context.lineTo(width,y); context.stroke(); }
  if (!stream) { $('#plot-name').textContent = 'Waiting for movement'; $('#plot-value').textContent = '—'; $('#plot-range').textContent = 'Range appears as values arrive'; $('#plot-source').textContent = 'Select a signal to inspect it.'; return; }
  const now = Date.now(), history = stream.history.filter(point => point.time > now - 8000);
  const min = Math.min(...history.map(p => p.value)), max = Math.max(...history.map(p => p.value));
  const range = Math.max(max-min, .01), padding = range * .15;
  if (history.length > 1) {
    context.beginPath(); history.forEach((point,index) => { const x = width * (1-(now-point.time)/8000), y = height-18-(point.value-min+padding)/(range+2*padding)*(height-36); if (!index) context.moveTo(x,y); else context.lineTo(x,y); });
    context.strokeStyle = '#2c8a64'; context.lineWidth = 2; context.stroke();
  }
  $('#plot-name').textContent = stream.label; $('#plot-value').textContent = isFresh(stream.updated) ? format(stream.value) : 'Paused';
  $('#plot-range').textContent = `Observed ${format(stream.min)} to ${format(stream.max)}`; $('#plot-source').textContent = stream.source;
}
function updateStats() {
  $('#stat-count').textContent = state.count.toLocaleString(); $('#stat-rate').textContent = `${state.rate} Hz`;
  $('#stat-streams').textContent = [...state.streams.values()].filter(s => isFresh(s.updated)).length;
  $('#diag-last').textContent = state.lastSample ? `${((Date.now()-state.lastSample)/1000).toFixed(1)} seconds ago` : 'None';
  updateConnection();
}

function persist() { try { localStorage.setItem('imu-connect:mappings', exportPreset(state.mappings)); } catch { /* Storage may be disabled. */ } }
function suggestedRange(stream) {
  if (stream.range && Number.isFinite(stream.range.min) && Number.isFinite(stream.range.max) && stream.range.min < stream.range.max) return [stream.range.min, stream.range.max];
  if (stream.id.includes('orientation.alpha')) return [0,360];
  if (stream.id.includes('orientation')) return [-180,180];
  if (stream.id.includes('rotationRate')) return [-90,90];
  if (stream.id.includes('acceleration')) return [-15,15];
  if (stream.min < stream.max) return [Math.floor(stream.min), Math.ceil(stream.max)];
  return [-1,1];
}
$('#add-mapping').addEventListener('click', () => {
  const stream = state.streams.get(state.focus); if (!stream) return;
  if (state.mappings.length >= 128) return notice('The workspace supports up to 128 mappings. Remove a mapping before adding another.');
  const [min,max] = suggestedRange(stream); let cc = 20;
  while (cc < 119 && state.mappings.some(m => m.channel===1 && m.cc===cc)) cc++;
  state.mappings.push(normalizeMapping({id:crypto.randomUUID(),streamId:stream.id,label:stream.label,min,max,cc,enabled:true,smoothing:.2}));
  disarm(); persist(); renderMappings(); navigate('midi');
});
function element(tag, attributes = {}, text = '') { const node = document.createElement(tag); for (const [key,value] of Object.entries(attributes)) { if (key === 'checked') node.checked = value; else node.setAttribute(key, value); } if (text) node.textContent = text; return node; }
function renderMappings() {
  const container = $('#mappings'); container.replaceChildren();
  $('#mapping-count').textContent = state.mappings.length; $('#mapping-help').hidden = state.mappings.length > 0;
  for (const mapping of state.mappings) {
    const card = element('div',{class:'mapping-card','data-route':mapping.id});
    const top = element('div',{class:'mapping-top'}), enabledLabel = element('label'), enabled = element('input',{type:'checkbox',checked:mapping.enabled,'aria-label':`Enable ${mapping.label}`});
    enabledLabel.append(enabled,document.createTextNode(mapping.label));
    enabled.addEventListener('change', () => commit({...mapping,enabled:enabled.checked}));
    const reading = element('strong',{'data-reading':mapping.id},'CC —');
    const remove = element('button',{},'Remove'); remove.addEventListener('click',()=> {disarm(); state.mappings = state.mappings.filter(m => m.id !== mapping.id); persist(); renderMappings();});
    top.append(enabledLabel,reading,remove); card.append(top);
    const fields = element('div',{class:'mapping-fields'});
    for (const [key,label,type,min,max,step] of [['label','Name','text'],['min','Input minimum','number',null,null,'any'],['max','Input maximum','number',null,null,'any'],['channel','MIDI channel','number',1,16,1],['cc','CC number','number',0,119,1]]) {
      const field = element('label',{},label), input = element('input',{type,value:mapping[key],'aria-label':`${mapping.label}: ${label}`});
      if (min!==undefined && min!==null) input.min=min; if(max!==undefined&&max!==null) input.max=max; if(step) input.step=step; if(key==='label')input.maxLength=256;
      input.addEventListener('change',()=> {if(!commit({...mapping,[key]:input.value})) input.value=mapping[key];}); field.append(input); fields.append(field);
    }
    card.append(fields);
    const extras = element('div',{class:'mapping-extras'}), invertLabel=element('label',{},'Invert'), invert=element('input',{type:'checkbox',checked:mapping.invert});
    invertLabel.prepend(invert); invert.addEventListener('change',()=>commit({...mapping,invert:invert.checked}));
    const smoothLabel=element('label',{},'Smoothing'), smoothing=element('input',{type:'range',min:0,max:.95,step:.05,value:mapping.smoothing,'aria-label':`${mapping.label}: smoothing`}); smoothing.addEventListener('change',()=>commit({...mapping,smoothing:smoothing.value})); smoothLabel.append(smoothing);
    const calibrate=element('button',{},'Use observed range'); calibrate.addEventListener('click',()=> {const s=state.streams.get(mapping.streamId); if(!s || s.max<=s.min)return notice('Move this sensor through its full range first.');commit({...mapping,min:s.min,max:s.max});});
    extras.append(invertLabel,smoothLabel,calibrate); card.append(extras,element('div',{class:'route-source'},`Source: ${mapping.streamId} · output 0–127`));container.append(card);
  }
  updateArm();
}
function commit(input) {
  try { const mapping=normalizeMapping(input); disarm(); state.mappings=state.mappings.map(m=>m.id===mapping.id?mapping:m); persist(); renderMappings(); notice(''); return true; }
  catch(error) { notice(error.message); return false; }
}
$('#export').addEventListener('click',()=> {const url=URL.createObjectURL(new Blob([exportPreset(state.mappings)],{type:'application/json'}));const link=element('a',{href:url,download:'imu-connect-preset.json'});link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
$('#import').addEventListener('click',()=>$('#preset-file').click());
$('#preset-file').addEventListener('change',async event=> {const file=event.target.files?.[0];if(!file)return;try{if(file.size>1024*1024)throw new Error('Preset must be smaller than 1 MB.');const mappings=parsePreset(await file.text());disarm();state.mappings=mappings;persist();renderMappings();notice('Preset loaded. Review the sources, then enable each mapping you want to use.');}catch(error){notice(error.message);}event.target.value='';});

$('#midi-access').addEventListener('click',async()=> {
  if(!navigator.requestMIDIAccess)return notice('Web MIDI is unavailable in this browser. Use a current desktop Chrome or Edge browser. The phone can still use its own browser.');
  try {state.midi=await navigator.requestMIDIAccess({sysex:false});state.midi.onstatechange=refreshOutputs;refreshOutputs();$('#midi-access').textContent='Refresh MIDI';}
  catch {notice('MIDI permission was denied or blocked. Allow MIDI access in this site’s browser settings, then try again.');}
});
function refreshOutputs() {
  if(!state.midi)return;
  const old=state.output?.id; const available=[...state.midi.outputs.values()].filter(port=>port.state==='connected');
  const select=$('#midi-outputs');select.replaceChildren(new Option('Choose an output port',''));for(const port of available)select.add(new Option(port.name||'Unnamed MIDI output',port.id));select.disabled=!available.length;
  state.output=available.find(port=>port.id===old)||null; if(state.output)select.value=state.output.id;else disarm('MIDI output disconnected. Sending stopped.');
  $('#midi-status').textContent=available.length ? 'Select the MIDI bus connected to your DAW or patch.' : 'No MIDI output ports found. Set up a virtual bus below, then refresh.';updateArm();
}
$('#midi-outputs').addEventListener('change',async event=> {disarm();state.output=null;const output=state.midi?.outputs.get(event.target.value);if(output){try{await output.open();if($('#midi-outputs').value===output.id)state.output=output;}catch{notice('Could not open this MIDI port. Close other apps using it and try again.');}}updateArm();});
function armProblem() {
  if(state.mode==='demo')return 'Demo cannot send MIDI.';
  if(!['phone','bridge'].includes(state.mode))return 'Connect a live source first.';
  if(state.mode==='phone'&&!state.connection?.open || state.mode==='bridge'&&state.socket?.readyState!==WebSocket.OPEN)return 'The source connection is closed. Reconnect before sending MIDI.';
  if(!state.output||state.output.state!=='connected')return 'Choose an available MIDI output.';
  const enabled=state.mappings.filter(m=>m.enabled);if(!enabled.length)return 'Enable at least one mapping.';
  if(detectConflicts(enabled).length)return 'Enabled mappings share a MIDI channel and CC. Give each route a unique destination.';
  if(enabled.some(m=>!state.streams.has(m.streamId)||!isFresh(state.streams.get(m.streamId).updated)))return 'An enabled mapping has no fresh signal. Reconnect its source or disable that mapping.';
  return null;
}
function updateArm() {const problem=armProblem();const button=$('#arm');button.disabled=!state.armed&&!!problem;button.textContent=state.armed?'Stop MIDI output':'Start MIDI output';button.classList.toggle('armed',state.armed);button.title=problem||'Send mapped CC values to the selected MIDI port';if(state.armed)$('#midi-status').textContent='MIDI output is running. Move your phone to send control changes.';else if(state.output)$('#midi-status').textContent=problem||'Ready. Output stays off until you start it.';}
$('#arm').addEventListener('click',()=> {if(state.armed){disarm();return;}const problem=armProblem();if(problem)return notice(problem);state.routeValues.clear();state.sentValues.clear();state.armed=true;notice('');updateArm();});
function checkMidiReady() {
  if(state.armed&&armProblem())disarm('MIDI output stopped because a source or output is no longer ready. Check the connection, then start output again.');
}
function processMappings() {
  checkMidiReady();
  const now = performance.now();
  // Match the phone's 34 ms cadence with a little room for arrival jitter, and
  // coalesce faster input bursts instead of flooding the MIDI port.
  if(document.hidden && now-lastMappingTick<33)return;
  lastMappingTick=now;
  lastMappedPacketCount=state.count;
  for(const mapping of state.mappings) {
    const stream=state.streams.get(mapping.streamId);if(!mapping.enabled||!stream||!isFresh(stream.updated))continue;
    const value=mapValue(stream.value,mapping,state.routeValues.get(mapping.id)??null);state.routeValues.set(mapping.id,value.value);
    if(!document.hidden){const reading=[...document.querySelectorAll('[data-reading]')].find(node=>node.dataset.reading===mapping.id);if(reading)reading.textContent=`CC ${value.midi}`;}
    if(state.armed && state.sentValues.get(mapping.id)!==value.midi) {try{state.output.send(midiMessage(mapping.channel,mapping.cc,value.midi));state.sentValues.set(mapping.id,value.midi);}catch{disarm('The MIDI port stopped accepting messages. Reconnect it and try again.');break;}}
  }
}
setInterval(()=>{
  if(document.hidden){
    checkMidiReady();
    // Flush the last coalesced packet even if no later packet arrives. Do not
    // advance smoothing again for input already handled by a network event.
    if(state.armed&&state.count!==lastMappedPacketCount)processMappings();
  }else processMappings();
},34);
setInterval(()=>{const now=performance.now(), elapsed=now-state.rateSince;state.rate=elapsed>0?Math.round((state.count-state.lastRateCount)*1000/elapsed):0;state.lastRateCount=state.count;state.rateSince=now;updateStats();},1000);
setInterval(()=>{if(!document.hidden){renderStreams();drawPlot();}},100);
document.addEventListener('visibilitychange',()=>{checkMidiReady();if(!document.hidden){renderStreams();drawPlot();updateStats();}});
window.addEventListener('pagehide',()=>disconnect());
window.addEventListener('resize',drawPlot);
renderMappings();updateStats();
if(params.has('token')) {
  navigate('connect');
  if (['localhost','127.0.0.1'].includes(location.hostname) && String(location.port || '80') === $('#bridge-port').value && state.source !== 'browser') connectReceiver();
}
