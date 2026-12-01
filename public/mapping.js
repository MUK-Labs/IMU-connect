/** Pure signal-to-MIDI mapping. No browser APIs or MIDI side effects. */
const MAX_MAPPINGS = 128;
const MAX_PRESET_LENGTH = 1024 * 1024;
const DEFAULTS = Object.freeze({
  min: -1,
  max: 1,
  invert: false,
  smoothing: 0,
  channel: 1,
  cc: 1,
  enabled: false,
});

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);
const isText = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
const isIntegerIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const clamp = value => Math.max(0, Math.min(1, value));

/** Validate a complete mapping without coercion or mutations. */
export function validateMapping(mapping) {
  if (!isRecord(mapping)) return { valid: false, errors: ['A mapping must be an object.'] };
  const errors = [];
  if (!isText(mapping.id, 256)) errors.push('Mapping ID must be nonempty text of at most 256 characters.');
  if (!isText(mapping.streamId, 2048)) errors.push('Choose a stream for this mapping.');
  if (!isText(mapping.label, 256)) errors.push('Label must be nonempty text of at most 256 characters.');
  if (!isFiniteNumber(mapping.min)) errors.push('Input minimum must be a finite number.');
  if (!isFiniteNumber(mapping.max)) errors.push('Input maximum must be a finite number.');
  if (isFiniteNumber(mapping.min) && isFiniteNumber(mapping.max) && mapping.min >= mapping.max) {
    errors.push('Input maximum must be greater than input minimum.');
  }
  if (typeof mapping.invert !== 'boolean') errors.push('Invert must be true or false.');
  if (!isFiniteNumber(mapping.smoothing) || mapping.smoothing < 0 || mapping.smoothing > 0.95) {
    errors.push('Smoothing must be a number from 0 to 0.95.');
  }
  if (!isIntegerIn(mapping.channel, 1, 16)) errors.push('MIDI channel must be an integer from 1 to 16.');
  // 120–127 are channel-mode commands, including All Sound Off and Reset All Controllers.
  if (!isIntegerIn(mapping.cc, 0, 119)) errors.push('MIDI CC must be an integer from 0 to 119; 120–127 are channel-mode commands.');
  if (typeof mapping.enabled !== 'boolean') errors.push('Enabled must be true or false.');
  return { valid: errors.length === 0, errors };
}

function fromNumericInput(value) {
  // Number(''), Number(null), and Number(true) must never silently become settings.
  return typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
}

/** Fill defaults and convert nonempty numeric DOM input strings. IDs remain required. */
export function normalizeMapping(input) {
  if (!isRecord(input)) throw new TypeError('A mapping must be an object.');
  const mapping = {
    id: input.id,
    streamId: input.streamId,
    label: input.label ?? input.streamId,
    ...Object.fromEntries(Object.entries(DEFAULTS).map(([key, fallback]) => [key, input[key] === undefined ? fallback : input[key]])),
  };
  for (const key of ['min', 'max', 'smoothing', 'channel', 'cc']) mapping[key] = fromNumericInput(mapping[key]);
  const result = validateMapping(mapping);
  if (!result.valid) throw new TypeError(result.errors.join(' '));
  return mapping;
}

/**
 * Scale and clamp one sample, invert if requested, then apply exponential smoothing.
 * previous is the prior result.value (normalized 0..1), or null for a new stream.
 * smoothing is the previous value's weight; 0 means no smoothing.
 */
export function mapValue(value, mapping, previous = null) {
  if (!isFiniteNumber(value)) throw new TypeError('A sample must be a finite number.');
  if (!isRecord(mapping) || !isFiniteNumber(mapping.min) || !isFiniteNumber(mapping.max) || mapping.max <= mapping.min) {
    throw new TypeError('Input maximum must be greater than a finite input minimum.');
  }
  if (!isFiniteNumber(mapping.smoothing) || mapping.smoothing < 0 || mapping.smoothing > 0.95 || typeof mapping.invert !== 'boolean') {
    throw new TypeError('Use a valid invert setting and smoothing from 0 to 0.95.');
  }
  if (previous !== null && (!isFiniteNumber(previous) || previous < 0 || previous > 1)) {
    throw new TypeError('Previous value must be null or a normalized number from 0 to 1.');
  }
  // Use direct subtraction for tiny ranges; halve only when the range overflows.
  const range = mapping.max - mapping.min;
  const scaled = value <= mapping.min ? 0 : value >= mapping.max ? 1
    : Number.isFinite(range) ? (value - mapping.min) / range
      : (value / 2 - mapping.min / 2) / (mapping.max / 2 - mapping.min / 2);
  const target = mapping.invert ? 1 - scaled : scaled;
  const normalized = previous === null ? target : clamp(previous * mapping.smoothing + target * (1 - mapping.smoothing));
  return { value: normalized, midi: Math.round(normalized * 127) };
}

/** Build a Control Change message. Channels in the UI are 1-based. */
export function midiMessage(channel, cc, value) {
  if (!isIntegerIn(channel, 1, 16)) throw new RangeError('MIDI channel must be an integer from 1 to 16.');
  if (!isIntegerIn(cc, 0, 119)) throw new RangeError('MIDI CC must be an integer from 0 to 119.');
  if (!isIntegerIn(value, 0, 127)) throw new RangeError('MIDI value must be an integer from 0 to 127.');
  return [0xb0 + channel - 1, cc, value];
}

/** Return each conflicting enabled destination once, as "channel:cc". */
export function detectConflicts(mappings) {
  if (!Array.isArray(mappings)) throw new TypeError('Mappings must be an array.');
  const seen = new Set();
  const conflicts = new Set();
  for (const mapping of mappings) {
    if (!mapping.enabled) continue;
    const key = `${mapping.channel}:${mapping.cc}`;
    if (seen.has(key)) conflicts.add(key);
    seen.add(key);
  }
  return [...conflicts];
}

function validateCollection(mappings) {
  if (!Array.isArray(mappings) || mappings.length > MAX_MAPPINGS) {
    throw new TypeError(`A preset must contain an array of at most ${MAX_MAPPINGS} mappings.`);
  }
  const ids = new Set();
  return mappings.map((mapping, index) => {
    const result = validateMapping(mapping);
    if (!result.valid) throw new TypeError(`Mapping ${index + 1}: ${result.errors.join(' ')}`);
    if (ids.has(mapping.id)) throw new TypeError(`Mapping ${index + 1}: duplicate mapping ID.`);
    ids.add(mapping.id);
    return normalizeMapping(mapping);
  });
}

/** Parse a complete version-1 preset. Imported routes always start disabled. */
export function parsePreset(text) {
  if (typeof text !== 'string' || text.length > MAX_PRESET_LENGTH) throw new TypeError('Preset must be JSON text no larger than 1 MB.');
  let preset;
  try { preset = JSON.parse(text); } catch { throw new TypeError('Preset is not valid JSON.'); }
  if (!isRecord(preset) || preset.version !== 1) throw new TypeError('Unsupported preset format. Expected version 1.');
  return validateCollection(preset.mappings).map(mapping => ({ ...mapping, enabled: false }));
}

/** Export only the documented fields, never session tokens or MIDI device IDs. */
export function exportPreset(mappings) {
  return JSON.stringify({ version: 1, mappings: validateCollection(mappings) }, null, 2) + '\n';
}
