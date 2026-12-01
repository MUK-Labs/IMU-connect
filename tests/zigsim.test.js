import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDatagram, PacketError } from '../bridge/parse.mjs';

// Synthetic OSC wire fixtures follow the developer's XYZ / XYZW schema; these
// are protocol regression fixtures, not a capture from a physical ZIG SIM phone.
// https://github.com/1-10/ZIGSIM_docs/blob/master/src/features/motion.md
const UUID = '12345678-9ABC-DEF0-1234-56789ABCDEF0';
const sender = '192.168.1.25';
const oscString = value => {
  const bytes = Buffer.alloc(Math.ceil((Buffer.byteLength(value) + 1) / 4) * 4);
  bytes.write(value); return bytes;
};
const i32 = value => { const bytes = Buffer.alloc(4); bytes.writeInt32BE(value); return bytes; };
const f32 = value => { const bytes = Buffer.alloc(4); bytes.writeFloatBE(value); return bytes; };
const message = (address, tags, ...args) => Buffer.concat([oscString(address), oscString(`,${tags}`), ...args]);
const motion = (sensor, values, device = UUID) => message(`/ZIGSIM/${device}/${sensor}`, 'f'.repeat(values.length), ...values.map(f32));
const bundle = (...children) => Buffer.concat([oscString('#bundle'), Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), ...children.flatMap(child => [i32(child.length), child])]);

test('ZIG SIM OSC bundle maps acceleration, gravity, gyro and XYZW quaternion without changing IDs', () => {
  const bytes = bundle(
    message(`/ZIGSIM/${UUID}/deviceinfo`, 'sss', oscString('iPhone'), oscString('iOS'), oscString('26')),
    motion('accel', [0.25, -0.5, 1]),
    motion('gravity', [0, -1, 0]),
    motion('gyro', [0.5, -0.25, 2]),
    motion('quaternion', [0, 0, 0, 1]),
  );
  const samples = parseDatagram(bytes, sender);
  assert.equal(samples.length, 4);
  assert.ok(samples.every(sample => sample.format === 'osc'));
  assert.deepEqual(samples[0].streams.map(stream => stream.label), ['ZIG SIM · Acceleration X (g)', 'ZIG SIM · Acceleration Y (g)', 'ZIG SIM · Acceleration Z (g)']);
  assert.deepEqual(samples[0].streams.map(stream => stream.value), [0.25, -0.5, 1]);
  assert.deepEqual(samples[0].streams.map(stream => stream.range), Array(3).fill({ min: -2, max: 2 }));
  assert.equal(samples[0].streams[1].id, `${sender}|osc|${encodeURIComponent(`/ZIGSIM/${UUID}/accel`)}|1`);
  assert.equal(samples[1].streams[1].label, 'ZIG SIM · Gravity Y (g)');
  assert.deepEqual(samples[1].streams[1].range, { min: -1, max: 1 });
  assert.equal(samples[2].streams[2].label, 'ZIG SIM · Gyro Z (rad/s)');
  assert.deepEqual(samples[2].streams[2].range, { min: -Math.PI, max: Math.PI });
  assert.deepEqual(samples[3].streams.map(stream => stream.label), ['ZIG SIM · Quaternion X', 'ZIG SIM · Quaternion Y', 'ZIG SIM · Quaternion Z', 'ZIG SIM · Quaternion W']);
  assert.deepEqual(samples[3].streams.map(stream => stream.value), [0, 0, 0, 1]);
  assert.deepEqual(samples[3].streams[3].range, { min: -1, max: 1 });
});

test('legacy UUID addresses and current short device IDs annotate while generic /phone/gyro stays unchanged', () => {
  const legacy = `/${UUID}/gyro`;
  const [sample] = parseDatagram(message(legacy, 'fff', f32(1), f32(2), f32(3)), sender);
  assert.equal(sample.streams[0].label, 'ZIG SIM · Gyro X (rad/s)');
  assert.equal(sample.streams[0].id, `${sender}|osc|${encodeURIComponent(legacy)}|0`);
  const [named] = parseDatagram(motion('accel', [1, 2, 3], 'phone-one'), sender);
  assert.equal(named.streams[2].label, 'ZIG SIM · Acceleration Z (g)');
  const [generic] = parseDatagram(message('/phone/gyro', 'fff', f32(1), f32(2), f32(3)), sender);
  assert.equal(generic.streams[0].label, '/phone/gyro · argument 1');
  assert.equal(Object.hasOwn(generic.streams[0], 'range'), false);
});

test('unknown ZIG SIM numeric messages and numeric device metadata are retained as generic streams', () => {
  const address = `/ZIGSIM/${UUID}/deviceinfo`;
  const samples = parseDatagram(bundle(
    message(address, 'siis', oscString('iPhone'), i32(1170), i32(2532), oscString('iOS')),
    motion('futureSensor', [0.5, 1]),
  ), sender);
  assert.equal(samples.length, 2);
  assert.deepEqual(samples[0].streams.map(stream => stream.value), [1170, 2532]);
  assert.deepEqual(samples[0].streams.map(stream => stream.label), [`${address} · argument 2`, `${address} · argument 3`]);
  assert.equal(samples[0].streams[0].id, `${sender}|osc|${encodeURIComponent(address)}|1`);
  assert.equal(Object.hasOwn(samples[0].streams[0], 'range'), false);
  assert.equal(samples[1].streams.length, 2);
  assert.match(samples[1].streams[0].label, /futureSensor · argument 1$/);
});

test('unknown paths or changed sensor signatures do not acquire misleading axis labels', () => {
  const address = `/ZIGSIM/${UUID}/gyro`;
  for (const bytes of [
    message(address, 'sfff', oscString('metadata'), f32(1), f32(2), f32(3)),
    message(address, 'ffff', f32(1), f32(2), f32(3), f32(4)),
    message(address, '[fff]', f32(1), f32(2), f32(3)),
    message(`/zigsim/${UUID}/gyro`, 'fff', f32(1), f32(2), f32(3)),
    message(`/ZIGSIM/${UUID}/gyro/extra`, 'fff', f32(1), f32(2), f32(3)),
  ]) {
    const [sample] = parseDatagram(bytes, sender);
    assert.ok(sample.streams.length > 0);
    assert.ok(sample.streams.every(stream => stream.label.includes(' · argument ') && !Object.hasOwn(stream, 'range')));
  }
});

test('suggested ranges never clip incoming values, leak mutations or merge devices', () => {
  const [first] = parseDatagram(motion('accel', [4, -5, 6]), sender);
  assert.deepEqual(first.streams.map(stream => stream.value), [4, -5, 6]);
  first.streams[0].range.min = -999;
  const [next] = parseDatagram(motion('accel', [4, -5, 6]), sender);
  assert.equal(next.streams[0].range.min, -2);
  assert.equal(first.streams[1].range.min, -2);
  const [other] = parseDatagram(motion('accel', [4, -5, 6], 'other-phone'), sender);
  assert.notEqual(next.streams[0].id, other.streams[0].id);
  assert.throws(() => parseDatagram(motion('gyro', [NaN, 0, 0]), sender), PacketError);
});
