import test from 'node:test';
import assert from 'node:assert/strict';
import { observeConnection, formatConnectionDiagnostics } from '../public/connection-diagnostics.js';

class Connection extends EventTarget {
  connectionState = 'connecting';
  iceConnectionState = 'checking';
  iceGatheringState = 'complete';
  report = new Map();
  getStats() { return Promise.resolve(this.report); }
}
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };
const report = entries => new Map(entries.map(entry => [entry.id, entry]));

test('reports candidates gathered before observation and the selected pair without exposing private data', async t => {
  const pc = new Connection();
  pc.report = report([
    { id: 'secret-host-id', type: 'local-candidate', candidateType: 'host', address: '192.168.9.9', port: 34567, usernameFragment: 'secret-fragment' },
    { id: 'secret-relay-id', type: 'local-candidate', candidateType: 'relay', address: '203.0.113.8', url: 'turns:private.example:443' },
    { id: 'secret-remote-id', type: 'remote-candidate', candidateType: 'srflx', address: '203.0.113.9' },
    { id: 'secret-pair-id', type: 'candidate-pair', state: 'succeeded', localCandidateId: 'secret-relay-id', remoteCandidateId: 'secret-remote-id' },
    { id: 'secret-transport-id', type: 'transport', selectedCandidatePairId: 'secret-pair-id' },
  ]);
  const snapshots = [];
  const stop = observeConnection({ peerConnection: pc }, value => snapshots.push(value));
  t.after(stop);
  assert.equal(snapshots[0].ice, 'checking');
  await settle();
  const latest = snapshots.at(-1);
  assert.deepEqual(latest.local, { host: 1, srflx: 0, relay: 1, prflx: 0 });
  assert.deepEqual(latest.remote, { host: 0, srflx: 1, relay: 0, prflx: 0 });
  assert.deepEqual(latest.selectedPair, { local: 'relay', remote: 'srflx' });
  assert.match(formatConnectionDiagnostics(latest), /Selected route: relay → public/);
  assert.doesNotMatch(JSON.stringify(snapshots), /secret|192\.168|203\.0|private\.example|34567/);
});

test('updates state immediately and counts new ICE types without double-counting stats', async t => {
  const pc = new Connection();
  pc.iceGatheringState = 'gathering';
  const snapshots = [];
  const stop = observeConnection({ peerConnection: pc }, value => snapshots.push(value));
  t.after(stop);
  await settle();
  pc.report = report([{ id: 'host', type: 'local-candidate', candidateType: 'host' }]);
  const candidate = new Event('icecandidate');
  candidate.candidate = { type: 'host', address: 'secret-address' };
  pc.dispatchEvent(candidate);
  assert.equal(snapshots.at(-1).local.host, 1);
  await settle();
  assert.equal(snapshots.at(-1).local.host, 1);
  pc.iceConnectionState = 'failed';
  pc.connectionState = 'failed';
  pc.dispatchEvent(new Event('iceconnectionstatechange'));
  assert.equal(snapshots.at(-1).ice, 'failed');
  assert.equal(snapshots.at(-1).connection, 'failed');
});

test('cleanup removes event observation and ignores stats completing after disposal', async () => {
  const pc = new Connection();
  let resolve;
  pc.getStats = () => new Promise(done => { resolve = done; });
  const snapshots = [];
  const stop = observeConnection({ peerConnection: pc }, value => snapshots.push(value));
  const before = snapshots.length;
  stop();
  stop();
  pc.iceConnectionState = 'closed';
  pc.dispatchEvent(new Event('iceconnectionstatechange'));
  resolve(report([{ id: 'late', type: 'local-candidate', candidateType: 'relay' }]));
  await settle();
  assert.equal(snapshots.length, before);
});

test('getStats failure remains nonfatal and exposes no raw error or unknown state', async t => {
  const pc = new Connection();
  pc.connectionState = 'secret-state-value';
  pc.getStats = async () => { throw new Error('Failure at secret-host.example with secret-key'); };
  const snapshots = [];
  const stop = observeConnection({ peerConnection: pc }, value => snapshots.push(value));
  t.after(stop);
  await settle();
  assert.equal(snapshots.at(-1).stats, 'unavailable');
  assert.equal(snapshots.at(-1).connection, 'unknown');
  assert.doesNotMatch(JSON.stringify(snapshots), /secret/);
  assert.match(formatConnectionDiagnostics(snapshots.at(-1)), /statistics unavailable/);
  pc.iceConnectionState = 'connected';
  pc.dispatchEvent(new Event('iceconnectionstatechange'));
  assert.equal(snapshots.at(-1).ice, 'connected');
});

test('supports partial browser objects and rejects unknown candidate types in summaries', async t => {
  let snapshot;
  const stop = observeConnection({ peerConnection: { iceConnectionState: 'new' } }, value => { snapshot = value; });
  t.after(stop);
  assert.equal(snapshot.ice, 'new');
  assert.equal(snapshot.stats, 'unavailable');
  const summary = formatConnectionDiagnostics({
    connection: 'private-host', ice: 'private-key', gathering: 'private-url',
    local: { host: 'private-value' }, selectedPair: { local: 'private', remote: 'relay' },
  });
  assert.doesNotMatch(summary, /private/);
  assert.match(summary, /Selected route: none yet/);
});

test('falls back to nominated successful pairs when transport stats omit selectedCandidatePairId', async t => {
  const pc = new Connection();
  pc.report = report([
    { id: 'h', type: 'local-candidate', candidateType: 'host' },
    { id: 'r', type: 'remote-candidate', candidateType: 'host' },
    { id: 'failed', type: 'candidate-pair', nominated: true, state: 'failed', localCandidateId: 'h', remoteCandidateId: 'r' },
    { id: 'working', type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'h', remoteCandidateId: 'r' },
    { id: 'bad-type', type: 'local-candidate', candidateType: 'private-url' },
  ]);
  let snapshot;
  const stop = observeConnection({ peerConnection: pc }, value => { snapshot = value; });
  t.after(stop);
  await settle();
  assert.deepEqual(snapshot.selectedPair, { local: 'host', remote: 'host' });
  assert.deepEqual(snapshot.local, { host: 1, srflx: 0, relay: 0, prflx: 0 });
});
