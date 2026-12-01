/** Validate the small, known message surface accepted from a paired phone. */
const SENSOR_IDS = new Set([
  'acceleration.x', 'acceleration.y', 'acceleration.z',
  'accelerationIncludingGravity.x', 'accelerationIncludingGravity.y', 'accelerationIncludingGravity.z',
  'rotationRate.alpha', 'rotationRate.beta', 'rotationRate.gamma',
  'orientation.alpha', 'orientation.beta', 'orientation.gamma',
]);

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Returns normalized streams, or throws TypeError for an invalid message.
 * The optional sender timestamp is checked but never used as a receipt time.
 */
export function validateMotion(message) {
  if (!record(message) || message.type !== 'motion') throw new TypeError('Expected a motion message.');
  if (!Array.isArray(message.values) || message.values.length < 1 || message.values.length > 32) {
    throw new TypeError('Motion messages must contain between 1 and 32 values.');
  }
  if (message.timestamp !== undefined &&
      (typeof message.timestamp !== 'number' || !Number.isFinite(message.timestamp) || message.timestamp < 0)) {
    throw new TypeError('Motion timestamp must be a finite, nonnegative number.');
  }
  const seen = new Set();
  return Array.from(message.values, stream => {
    if (!record(stream) || typeof stream.id !== 'string' || !SENSOR_IDS.has(stream.id)) {
      throw new TypeError('Unknown motion sensor.');
    }
    if (seen.has(stream.id)) throw new TypeError('Motion message contains a duplicate sensor.');
    seen.add(stream.id);
    if (typeof stream.label !== 'string' || stream.label.length < 1 || stream.label.length > 80 ||
        !stream.label.trim() || /[\u0000-\u001f\u007f]/.test(stream.label)) {
      throw new TypeError('Motion labels must contain between 1 and 80 printable characters.');
    }
    if (typeof stream.value !== 'number' || !Number.isFinite(stream.value)) {
      throw new TypeError('Motion sensor values must be finite numbers.');
    }
    return { id: `phone:${stream.id}`, label: stream.label, value: stream.value };
  });
}
