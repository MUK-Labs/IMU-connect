import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDatagram, PacketError } from '../bridge/parse.mjs';

const oscString = value => {
  const result = Buffer.alloc(Math.ceil((Buffer.byteLength(value) + 1) / 4) * 4);
  result.write(value);
  return result;
};
const i32 = value => { const b = Buffer.alloc(4); b.writeInt32BE(value); return b; };
const f32 = value => { const b = Buffer.alloc(4); b.writeFloatBE(value); return b; };
const f64 = value => { const b = Buffer.alloc(8); b.writeDoubleBE(value); return b; };
const i64 = value => { const b = Buffer.alloc(8); b.writeBigInt64BE(value); return b; };
const message = (address, tags, ...args) => Buffer.concat([oscString(address), oscString(`,${tags}`), ...args]);
const bundle = (...children) => Buffer.concat([oscString('#bundle'), Buffer.alloc(8), ...children.flatMap(child => [i32(child.length), child])]);

test('HyperIMU preserves timestamp and column order, scientific notation, and row boundaries', () => {
  const samples = parseDatagram(Buffer.from('1518819953744, -1.5, 7.2458386E-4,0#\r\n1518819953745,2,3,4#'), '192.168.1.4');
  assert.equal(samples.length, 2);
  assert.deepEqual(samples[0].streams.map(stream => stream.value), [1518819953744, -1.5, 0.00072458386, 0]);
  assert.equal(samples[0].streams[0].label, 'Column 1');
  assert.equal(samples[0].streams[2].id, samples[1].streams[2].id);
  assert.notEqual(samples[0].streams[0].id, parseDatagram(Buffer.from('1'), '192.168.1.5')[0].streams[0].id);
});

test('CSV rejects prequel names, empty fields, infinities and malformed numeric text', () => {
  for (const text of ['Accelerometer.x,Accelerometer.y,Accelerometer.z#', '1,,3', '1,NaN,3', '1,Infinity', '1,1e999', '1,2oops', '', '1,2,']) {
    assert.throws(() => parseDatagram(Buffer.from(text)), PacketError, text);
  }
  assert.deepEqual(parseDatagram(Buffer.from('1,2;'))[0].streams.map(stream => stream.value), [1, 2]);
});

test('JSON flattens only finite numeric values with collision-free JSON pointer paths', () => {
  const sample = parseDatagram(Buffer.from('{"sensor":{"x":1,"values":[2,3]},"sensor/x":4,"~x":5,"op":"hyperimu","flag":true}'), 'phone')[0];
  assert.equal(sample.format, 'json');
  assert.deepEqual(sample.streams.map(stream => stream.label), ['/sensor/x', '/sensor/values/0', '/sensor/values/1', '/sensor~1x', '/~0x']);
  assert.equal(new Set(sample.streams.map(stream => stream.id)).size, 5);
  for (const text of ['{}', '{"n":1e999}', '{invalid}', '['.repeat(10) + '1' + ']'.repeat(10)]) {
    assert.throws(() => parseDatagram(Buffer.from(text)), PacketError);
  }
});

test('OSC numeric types retain argument positions while metadata strings and nil are skipped', () => {
  const bytes = message('/imu/gyro', 'ifsdhSTFN', i32(-2), f32(0.5), oscString('sensor'), f64(2.25), i64(123n), oscString('name'));
  const sample = parseDatagram(bytes, 'phone')[0];
  assert.equal(sample.format, 'osc');
  assert.deepEqual(sample.streams.map(stream => stream.value), [-2, 0.5, 2.25, 123, 1, 0]);
  assert.deepEqual(sample.streams.map(stream => stream.label), [
    '/imu/gyro · argument 1', '/imu/gyro · argument 2', '/imu/gyro · argument 4',
    '/imu/gyro · argument 5', '/imu/gyro · argument 7', '/imu/gyro · argument 8',
  ]);
});

test('OSC bundles and nested bundles preserve independent message addresses', () => {
  const first = message('/imu/x', 'f', f32(0.25));
  const second = message('/imu/y', 'i', i32(4));
  const samples = parseDatagram(bundle(first, bundle(second)), 'phone');
  assert.equal(samples.length, 2);
  assert.deepEqual(samples.map(sample => sample.streams[0].value), [0.25, 4]);
  assert.notEqual(samples[0].streams[0].id, samples[1].streams[0].id);
});

test('OSC rejects truncated frames, unsafe int64, NaN and unsupported typetags', () => {
  for (const bytes of [
    message('/x', 'f'), message('/x', 'f', f32(NaN)),
    message('/x', 'h', i64(9007199254740992n)), message('/x', 'z'),
    message('/x', '[f', f32(1)), message('/x', 'f]', f32(1)),
    Buffer.concat([message('/x', 'i', i32(1)), i32(2)]),
    Buffer.concat([oscString('#bundle'), Buffer.alloc(8), i32(16), i32(0)]),
    Buffer.from([47, 120, 0, 1, 44, 105, 0, 0, 0, 0, 0, 1]),
  ]) assert.throws(() => parseDatagram(bytes), PacketError);
});

test('bounds reject oversized payloads, column lists, deeply nested bundles and invalid UTF-8', () => {
  assert.throws(() => parseDatagram(Buffer.alloc(65_508)), PacketError);
  assert.throws(() => parseDatagram(Buffer.from(Array(257).fill('1').join(','))), PacketError);
  assert.throws(() => parseDatagram(Buffer.from([0xff, 0xfe])), PacketError);
  let bytes = message('/x', 'i', i32(1));
  for (let i = 0; i < 10; i++) bytes = bundle(bytes);
  assert.throws(() => parseDatagram(bytes), PacketError);
});
