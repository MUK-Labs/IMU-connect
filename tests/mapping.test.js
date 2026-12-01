import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMapping, normalizeMapping, mapValue, midiMessage, detectConflicts, parsePreset, exportPreset } from '../public/mapping.js';

const mapping = overrides => normalizeMapping({ id: 'm1', streamId: '192.168.1.5/csv/0', label: 'Tilt X', ...overrides });

test('scaling clamps values, rounds the middle, and respects arbitrary calibrated ranges', () => {
  const settings = mapping({ min: -10, max: 30 });
  assert.deepEqual(mapValue(-20, settings), { value: 0, midi: 0 });
  assert.deepEqual(mapValue(-10, settings), { value: 0, midi: 0 });
  assert.deepEqual(mapValue(10, settings), { value: 0.5, midi: 64 });
  assert.deepEqual(mapValue(30, settings), { value: 1, midi: 127 });
  assert.deepEqual(mapValue(50, settings), { value: 1, midi: 127 });
  assert.deepEqual(mapValue(0, mapping({ min: -Number.MAX_VALUE, max: Number.MAX_VALUE })), { value: 0.5, midi: 64 });
  assert.deepEqual(mapValue(0, mapping({ min: -Number.MIN_VALUE, max: Number.MIN_VALUE })), { value: 0.5, midi: 64 });
});

test('inversion precedes smoothing and an initial sample does not ramp from zero', () => {
  const settings = mapping({ invert: true, smoothing: 0.8 });
  assert.deepEqual(mapValue(-1, settings), { value: 1, midi: 127 });
  assert.deepEqual(mapValue(1, settings, 1), { value: 0.8, midi: 102 });
  assert.deepEqual(mapValue(1, mapping({ smoothing: 0 }), 0), { value: 1, midi: 127 });
  assert.throws(() => mapValue(0, settings, 128), /normalized/);
  assert.throws(() => mapValue(Infinity, settings), /finite/);
});

test('normalization supplies defaults and accepts nonempty numeric DOM strings', () => {
  const normalized = normalizeMapping({ id: 'm1', streamId: '/gyro/x', min: '-2', max: ' 2 ', cc: '74', channel: '16', smoothing: '0.5' });
  assert.equal(normalized.label, '/gyro/x');
  assert.equal(normalized.enabled, false);
  assert.equal(normalized.cc, 74);
  assert.equal(normalized.channel, 16);
  assert.equal(normalized.min, -2);
  assert.equal(normalized.max, 2);
  assert.deepEqual(validateMapping(normalized), { valid: true, errors: [] });
});

test('settings reject ambiguous numbers, invalid bounds, commands, and nonboolean flags', () => {
  const invalid = [
    { min: '' }, { max: ' ' }, { min: null }, { max: true }, { min: NaN }, { max: Infinity },
    { min: 1, max: 1 }, { min: 2, max: 1 }, { smoothing: -0.1 }, { smoothing: 0.96 },
    { channel: 0 }, { channel: 17 }, { channel: 1.5 }, { cc: -1 }, { cc: 120 }, { cc: 127 },
    { enabled: 'true' }, { invert: 1 }, { id: '' }, { streamId: '   ' }, { label: '' },
  ];
  for (const settings of invalid) assert.throws(() => mapping(settings), undefined, JSON.stringify(settings));
  assert.equal(validateMapping({ ...mapping(), cc: '74' }).valid, false);
  assert.equal(validateMapping(null).valid, false);
  assert.equal(validateMapping([]).valid, false);
});

test('MIDI messages correctly encode all channels and reject values outside MIDI ranges', () => {
  assert.deepEqual(midiMessage(1, 0, 0), [0xb0, 0, 0]);
  assert.deepEqual(midiMessage(16, 119, 127), [0xbf, 119, 127]);
  for (let channel = 1; channel <= 16; channel++) assert.equal(midiMessage(channel, 74, 64)[0], 175 + channel);
  for (const args of [[0, 1, 1], [17, 1, 1], [1, 120, 0], [1, 1, 128], [1, 1, 1.2], ['1', 1, 0]]) {
    assert.throws(() => midiMessage(...args), RangeError);
  }
});

test('destination conflicts distinguish channels and ignore disabled routes', () => {
  const enabled = overrides => mapping({ enabled: true, cc: 74, ...overrides });
  assert.deepEqual(detectConflicts([
    enabled({ id: 'a' }), enabled({ id: 'b' }), enabled({ id: 'c' }),
    enabled({ id: 'd', channel: 2 }), enabled({ id: 'e', channel: 2, enabled: false }),
    enabled({ id: 'f', cc: 10 }),
  ]), ['1:74']);
});

test('preset round trips strip unrelated fields and import every route disabled', () => {
  const original = mapping({ enabled: true, cc: 74, channel: 3 });
  const text = exportPreset([{ ...original, token: 'must-not-export' }]);
  assert.equal(text.includes('must-not-export'), false);
  assert.equal(JSON.parse(text).version, 1);
  assert.deepEqual(parsePreset(text), [{ ...original, enabled: false }]);
  assert.equal(original.enabled, true);
  assert.deepEqual(parsePreset(exportPreset([])), []);
});

test('preset rejects malformed schema, duplicate IDs, invalid mapping types, and excessive routes', () => {
  const encode = mappings => JSON.stringify({ version: 1, mappings });
  for (const text of ['oops', 'null', '[]', '{}', '{"version":2,"mappings":[]}', '{"version":1,"mappings":{}}']) {
    assert.throws(() => parsePreset(text), TypeError);
  }
  assert.throws(() => parsePreset(encode([mapping(), mapping()])), /duplicate/);
  assert.throws(() => parsePreset(encode([{ ...mapping(), min: '-1' }])));
  assert.throws(() => parsePreset(encode([{ ...mapping(), cc: 123 }])));
  assert.throws(() => parsePreset(encode(Array.from({ length: 129 }, (_, n) => mapping({ id: `m${n}` })))), /128/);
  assert.throws(() => parsePreset(' '.repeat(1024 * 1024 + 1)), /1 MB/);
  assert.throws(() => exportPreset([mapping(), mapping()]), /duplicate/);
});
