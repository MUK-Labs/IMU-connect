import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMotion } from '../public/protocol.js';

const reading = (id = 'acceleration.x', value = 0.5) => ({ id, label: 'Acceleration X (m/s²)', value });
const message = values => ({ type: 'motion', timestamp: 1000, values });

test('paired phone motion validates known IDs and normalizes stable stream IDs', () => {
  const packet = message([
    reading('acceleration.x', 0), reading('acceleration.y', -0.5), reading('acceleration.z', 0.25),
    reading('accelerationIncludingGravity.x', 1), reading('accelerationIncludingGravity.y', 2), reading('accelerationIncludingGravity.z', 9.81),
    reading('rotationRate.alpha', -4), reading('rotationRate.beta', 5), reading('rotationRate.gamma', 6),
    reading('orientation.alpha', 90), reading('orientation.beta', 20), reading('orientation.gamma', -10),
  ]);
  const result = validateMotion(packet);
  assert.equal(result.length, 12);
  assert.equal(result[0].id, 'phone:acceleration.x');
  assert.equal(result[5].value, 9.81);
  assert.deepEqual(result[0], { id: 'phone:acceleration.x', label: 'Acceleration X (m/s²)', value: 0 });
  assert.equal(Object.keys(result[0]).length, 3);
  assert.equal(packet.values[0].id, 'acceleration.x');
  assert.notEqual(result[0], packet.values[0]);
});

test('validator rejects non-motion payloads, malformed shapes and duplicate or unknown IDs', () => {
  for (const packet of [
    null, undefined, true, 'motion', [], {}, { type: 'hello', values: [reading()] },
    message(null), message([]), message({ 0: reading() }), message(Array(1)), message(Array(33).fill(reading())),
    message([reading(), reading()]), message([reading('made-up.x')]), message([null]),
    message([{ ...reading(), id: { toString: () => 'acceleration.x' } }]),
  ]) assert.throws(() => validateMotion(packet), TypeError);
});

test('nonfinite and coerced numeric values never enter the mapping pipeline', () => {
  for (const value of [NaN, Infinity, -Infinity, '1.5', null, undefined, true, {}, []]) {
    assert.throws(() => validateMotion(message([{ ...reading(), value }])), TypeError);
  }
  assert.equal(validateMotion(message([reading('acceleration.x', Number.MIN_VALUE)]))[0].value, Number.MIN_VALUE);
});

test('labels are bounded and extra message fields cannot become stream properties', () => {
  for (const label of ['', '   ', 'x'.repeat(81), 'x\ny', '\u0000', 123, null]) {
    assert.throws(() => validateMotion(message([{ ...reading(), label }])), TypeError);
  }
  const packet = message([{ ...reading(), label: 'x'.repeat(80), enabled: true, cc: 123 }]);
  packet.timestamp = undefined;
  const result = validateMotion(packet);
  assert.equal(result[0].label.length, 80);
  assert.equal(result[0].enabled, undefined);
  assert.equal(result[0].cc, undefined);
});

test('optional remote timestamps are validated but never copied into streams', () => {
  assert.equal(validateMotion({ type: 'motion', values: [reading()] }).length, 1);
  for (const timestamp of ['1000', -1, NaN, Infinity, null]) {
    assert.throws(() => validateMotion({ ...message([reading()]), timestamp }), TypeError);
  }
  assert.equal(validateMotion({ ...message([reading()]), timestamp: 0 })[0].timestamp, undefined);
});
