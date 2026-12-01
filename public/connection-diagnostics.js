// Only report connection states and candidate types. Addresses, SDP, credentials,
// browser error messages and stats IDs must never enter a diagnostic snapshot.
const candidateTypes = ['host', 'srflx', 'relay', 'prflx'];
const connectionStates = ['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed'];
const iceStates = ['new', 'checking', 'connected', 'completed', 'disconnected', 'failed', 'closed'];
const gatheringStates = ['new', 'gathering', 'complete'];
const blankCounts = () => ({ host: 0, srflx: 0, relay: 0, prflx: 0 });
const allowed = (value, values) => values.includes(value) ? value : 'unknown';
const candidateType = value => candidateTypes.includes(value) ? value : null;

/** Observe a PeerJS DataConnection without changing its transport. */
export function observeConnection(connection, callback) {
  let stopped = false, pc = null, statsPending = false, statsState = 'pending';
  let local = blankCounts(), observedLocal = blankCounts(), remote = null, selectedPair = null;
  let previous = '';
  const listeners = [];

  const publish = () => {
    if (stopped) return;
    const snapshot = {
      connection: allowed(pc?.connectionState, connectionStates),
      ice: allowed(pc?.iceConnectionState, iceStates),
      gathering: allowed(pc?.iceGatheringState, gatheringStates),
      local: { ...local },
      remote: remote ? { ...remote } : null,
      selectedPair: selectedPair ? { ...selectedPair } : null,
      stats: statsState,
    };
    const serialized = JSON.stringify(snapshot);
    if (serialized === previous) return;
    previous = serialized;
    callback(snapshot);
  };

  const readStats = async () => {
    if (stopped || statsPending || !pc) return;
    if (typeof pc.getStats !== 'function') { statsState = 'unavailable'; publish(); return; }
    statsPending = true;
    try {
      const report = await pc.getStats();
      if (stopped) return;
      const entries = [];
      report.forEach(entry => entries.push(entry));
      const localCounts = blankCounts(), remoteCounts = blankCounts();
      for (const entry of entries) {
        const type = candidateType(entry.candidateType);
        if (!type) continue;
        if (entry.type === 'local-candidate') localCounts[type]++;
        if (entry.type === 'remote-candidate') remoteCounts[type]++;
      }
      for (const type of candidateTypes) localCounts[type] = Math.max(localCounts[type], observedLocal[type]);
      local = localCounts;
      remote = remoteCounts;
      const transport = entries.find(entry => entry.type === 'transport' && entry.selectedCandidatePairId);
      const pair = transport
        ? entries.find(entry => entry.type === 'candidate-pair' && entry.id === transport.selectedCandidatePairId)
        : entries.find(entry => entry.type === 'candidate-pair' && entry.state === 'succeeded' && (entry.selected === true || entry.nominated === true));
      const localType = candidateType(entries.find(entry => entry.type === 'local-candidate' && entry.id === pair?.localCandidateId)?.candidateType);
      const remoteType = candidateType(entries.find(entry => entry.type === 'remote-candidate' && entry.id === pair?.remoteCandidateId)?.candidateType);
      selectedPair = localType && remoteType ? { local: localType, remote: remoteType } : null;
      statsState = 'available';
    } catch {
      // getStats may reject during teardown or in a restricted browser. Do not
      // expose its error, which may contain a hostname or another private value.
      statsState = 'unavailable';
    } finally {
      statsPending = false;
      publish();
    }
  };

  const refresh = () => { publish(); void readStats(); };
  const attach = () => {
    if (stopped || pc || !connection?.peerConnection) return;
    pc = connection.peerConnection;
    if (typeof pc.addEventListener !== 'function') return;
    const listen = (event, handler) => {
      pc.addEventListener(event, handler);
      listeners.push([event, handler]);
    };
    for (const event of ['connectionstatechange', 'iceconnectionstatechange', 'icegatheringstatechange']) listen(event, refresh);
    listen('icecandidate', event => {
      const type = candidateType(event.candidate?.type);
      if (type) {
        observedLocal[type]++;
        local[type] = Math.max(local[type], observedLocal[type]);
      }
      refresh();
    });
  };

  attach();
  refresh();
  const timer = setInterval(() => { attach(); refresh(); }, 1000);
  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    for (const [event, handler] of listeners) pc?.removeEventListener?.(event, handler);
  };
}

/** A shareable summary that contains no network addresses or pairing secrets. */
export function formatConnectionDiagnostics(snapshot) {
  const safeCount = value => Number.isInteger(value) && value >= 0 && value <= 1000000 ? value : 0;
  const counts = value => value
    ? `local ${safeCount(value.host)}, public ${safeCount(value.srflx) + safeCount(value.prflx)}, relay ${safeCount(value.relay)}`
    : 'not available yet';
  const names = { host: 'local', srflx: 'public', prflx: 'public', relay: 'relay' };
  const selectedLocal = candidateType(snapshot.selectedPair?.local);
  const selectedRemote = candidateType(snapshot.selectedPair?.remote);
  const selected = selectedLocal && selectedRemote ? `${names[selectedLocal]} → ${names[selectedRemote]}` : 'none yet';
  return `WebRTC: ${allowed(snapshot.connection, connectionStates)} · ICE: ${allowed(snapshot.ice, iceStates)} · Gathering: ${allowed(snapshot.gathering, gatheringStates)}.\n`
    + `Routes on this device: ${counts(snapshot.local)}.\nOther device: ${counts(snapshot.remote)}.\nSelected route: ${selected}.`
    + (snapshot.stats === 'unavailable' ? ' Detailed browser statistics unavailable.' : '');
}
