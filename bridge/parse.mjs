/** Bounded parsers for UDP sensor packets. No network or browser state lives here. */
import { describeZigSim } from './zigsim.mjs';

const MAX_BYTES = 65_507;
const MAX_STREAMS = 256;
const MAX_SAMPLES = 128;
const MAX_DEPTH = 8;
const numberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const decoder = new TextDecoder('utf-8', { fatal: true });

export class PacketError extends Error {
  constructor(message) { super(message); this.name = 'PacketError'; }
}

function finite(value) {
  if (!Number.isFinite(value)) throw new PacketError('A numeric value is not finite.');
  return value;
}

/** Returns one sample per CSV row or OSC message, or one sample for a JSON object. */
export function parseDatagram(input, source = 'unknown') {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (!buffer.length || buffer.length > MAX_BYTES) throw new PacketError('Packet size is outside the UDP limit.');
  const address = typeof source === 'string' ? source : source.address;
  if (buffer[0] === 47 || buffer.subarray(0, 8).equals(Buffer.from('#bundle\0'))) {
    return parseOsc(buffer, address);
  }
  let text;
  try { text = decoder.decode(buffer).trim(); }
  catch { throw new PacketError('Packet is neither OSC nor valid UTF-8 text.'); }
  if (text.startsWith('{') || text.startsWith('[')) return parseJson(text, address);
  return parseCsv(text, address);
}

function parseCsv(text, address) {
  // HyperIMU uses comma-separated values and optionally a # terminator. Keep
  // timestamp columns: without configuration we cannot identify sensors reliably.
  const rows = text.split(/[\r\n#]+/).map(row => row.trim()).filter(Boolean);
  if (!rows.length || rows.length > MAX_SAMPLES) throw new PacketError('CSV sample count is outside the limit.');
  return rows.map(row => {
    const fields = row.replace(/;$/, '').split(',').map(value => value.trim());
    if (fields.length > MAX_STREAMS) throw new PacketError('CSV has too many columns.');
    if (fields.some(value => !numberPattern.test(value))) {
      throw new PacketError('CSV contains text or empty columns. Turn off HyperIMU prequel, MAC and NMEA extras.');
    }
    return {
      format: 'csv',
      streams: fields.map((value, index) => ({
        id: `${address}|csv|${index + 1}`,
        label: `Column ${index + 1}`,
        value: finite(Number(value)),
      })),
    };
  });
}

function parseJson(text, address) {
  let parsed;
  try { parsed = JSON.parse(text); }
  catch { throw new PacketError('Invalid JSON packet.'); }
  const streams = [];
  let nodes = 0;
  function visit(value, path, depth) {
    if (depth > MAX_DEPTH || ++nodes > 2048) throw new PacketError('JSON nesting or size exceeds the limit.');
    if (typeof value === 'number') {
      if (streams.length >= MAX_STREAMS) throw new PacketError('JSON has too many numeric fields.');
      streams.push({ id: `${address}|json|${path}`, label: path || '/', value: finite(value) });
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        const escaped = key.replace(/~/g, '~0').replace(/\//g, '~1');
        visit(child, `${path}/${escaped}`, depth + 1);
      }
    }
  }
  visit(parsed, '', 0);
  if (!streams.length) throw new PacketError('JSON has no numeric fields.');
  return [{ format: 'json', streams }];
}

function parseOsc(buffer, sender) {
  const samples = [];
  let totalStreams = 0;
  function packet(bytes, depth) {
    if (depth > MAX_DEPTH) throw new PacketError('OSC bundle nesting exceeds the limit.');
    if (bytes.length % 4) throw new PacketError('OSC packet is not four-byte aligned.');
    let offset = 0;
    const requireBytes = count => {
      if (count < 0 || offset + count > bytes.length) throw new PacketError('OSC packet is truncated.');
    };
    const readString = () => {
      const end = bytes.indexOf(0, offset);
      if (end < 0 || end - offset > 2048) throw new PacketError('OSC string is missing a terminator or too long.');
      let value;
      try { value = decoder.decode(bytes.subarray(offset, end)); }
      catch { throw new PacketError('OSC string is not UTF-8.'); }
      const next = (end + 4) & ~3;
      requireBytes(next - offset);
      for (let i = end; i < next; i++) if (bytes[i] !== 0) throw new PacketError('OSC string padding is invalid.');
      offset = next;
      return value;
    };
    const address = readString();
    if (address === '#bundle') {
      requireBytes(8);
      offset += 8; // This live controller deliberately processes bundles on receipt.
      while (offset < bytes.length) {
        requireBytes(4);
        const size = bytes.readInt32BE(offset);
        offset += 4;
        if (size <= 0 || size % 4) throw new PacketError('OSC bundle element size is invalid.');
        requireBytes(size);
        packet(bytes.subarray(offset, offset + size), depth + 1);
        offset += size;
      }
      return;
    }
    if (!address.startsWith('/') || address.length > 512) throw new PacketError('OSC address is invalid.');
    if (samples.length >= MAX_SAMPLES) throw new PacketError('OSC has too many messages.');
    const tags = readString();
    if (!tags.startsWith(',') || tags.length > 513) throw new PacketError('OSC type tags are missing or too long.');
    const descriptions = describeZigSim(address, tags);
    const streams = [];
    let index = 0;
    let arrayDepth = 0;
    for (const tag of tags.slice(1)) {
      if (tag === '[') { if (++arrayDepth > MAX_DEPTH) throw new PacketError('OSC array nesting exceeds the limit.'); continue; }
      if (tag === ']') { if (--arrayDepth < 0) throw new PacketError('OSC array tags are unbalanced.'); continue; }
      let value;
      switch (tag) {
        case 'i': requireBytes(4); value = bytes.readInt32BE(offset); offset += 4; break;
        case 'f': requireBytes(4); value = bytes.readFloatBE(offset); offset += 4; break;
        case 'd': requireBytes(8); value = bytes.readDoubleBE(offset); offset += 8; break;
        case 'h': {
          requireBytes(8);
          const integer = bytes.readBigInt64BE(offset);
          if (integer > BigInt(Number.MAX_SAFE_INTEGER) || integer < BigInt(Number.MIN_SAFE_INTEGER)) {
            throw new PacketError('OSC int64 is outside the exact JavaScript integer range.');
          }
          value = Number(integer); offset += 8; break;
        }
        case 's': case 'S': readString(); break;
        case 'T': value = 1; break;
        case 'F': value = 0; break;
        case 'N': case 'I': break;
        case 't': requireBytes(8); offset += 8; break;
        case 'c': case 'r': case 'm': requireBytes(4); offset += 4; break;
        case 'b': {
          requireBytes(4);
          const length = bytes.readInt32BE(offset); offset += 4;
          if (length < 0) throw new PacketError('OSC blob length is negative.');
          const padded = Math.ceil(length / 4) * 4;
          requireBytes(padded); offset += padded; break;
        }
        default: throw new PacketError(`Unsupported OSC type tag: ${tag}.`);
      }
      if (value !== undefined) {
        if (++totalStreams > MAX_STREAMS) throw new PacketError('OSC has too many numeric arguments.');
        streams.push({
          id: `${sender}|osc|${encodeURIComponent(address)}|${index}`,
          label: descriptions?.[index]?.label ?? `${address} · argument ${index + 1}`,
          value: finite(value),
          ...(descriptions?.[index] ? { range: descriptions[index].range } : {}),
        });
      }
      index++;
    }
    if (arrayDepth !== 0) throw new PacketError('OSC array tags are unbalanced.');
    if (offset !== bytes.length) throw new PacketError('OSC packet has unexpected trailing bytes.');
    if (streams.length) samples.push({ format: 'osc', streams });
  }
  packet(buffer, 0);
  if (!samples.length) throw new PacketError('OSC packet has no numeric arguments.');
  return samples;
}
