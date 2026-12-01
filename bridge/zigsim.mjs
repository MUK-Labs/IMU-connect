/**
 * ZIG SIM motion names and wire order are documented by its developer:
 * https://github.com/1-10/ZIGSIM_docs/blob/master/src/features/motion.md
 * The legacy documentation shows /<deviceUUID>/<sensor>. Version 1.3.1's
 * official release notes confirm /ZIGSIM/<UUID>/<sensor>:
 * https://apps.apple.com/us/app/zig-sim/id1112909974
 *
 * Acceleration and gravity use g; gyro uses radians/second, not Euler angles.
 * Quaternion components are unitless and ordered x, y, z, w.
 */
const sensors = {
  // These are editable gesture mapping defaults, not accelerometer/gyro limits.
  accel: { name: 'Acceleration', unit: 'g', axes: ['X', 'Y', 'Z'], min: -2, max: 2 },
  gyro: { name: 'Gyro', unit: 'rad/s', axes: ['X', 'Y', 'Z'], min: -Math.PI, max: Math.PI },
  gravity: { name: 'Gravity', unit: 'g', axes: ['X', 'Y', 'Z'], min: -1, max: 1 },
  quaternion: { name: 'Quaternion', unit: '', axes: ['X', 'Y', 'Z', 'W'], min: -1, max: 1 },
};
const currentPath = /^\/ZIGSIM\/([A-Za-z0-9._-]{1,128})\/(accel|gravity|gyro|quaternion)$/;
// Requiring a UUID on legacy paths avoids relabeling generic /phone/gyro messages.
const legacyPath = /^\/([a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})\/(accel|gravity|gyro|quaternion)$/;

/** Return optional presentation metadata; unknown OSC must stay fully generic. */
export function describeZigSim(address, tags) {
  const match = currentPath.exec(address) || legacyPath.exec(address);
  if (!match) return null;
  const sensor = sensors[match[2]];
  // A changed schema (strings, arrays, extra fields) must not acquire false axes.
  if (tags.length !== sensor.axes.length + 1 || !/^,[ifdh]+$/.test(tags)) return null;
  return sensor.axes.map(axis => ({
    label: `ZIG SIM · ${sensor.name} ${axis}${sensor.unit ? ` (${sensor.unit})` : ''}`,
    range: { min: sensor.min, max: sensor.max },
  }));
}
