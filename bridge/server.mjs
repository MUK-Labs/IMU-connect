import dgram from 'node:dgram';
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { parseDatagram } from './parse.mjs';

const defaultPublic = fileURLToPath(new URL('../dist/', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2',
};

export function listAddresses() {
  return Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
    (entries || []).filter(entry => entry.family === 'IPv4' && !entry.internal)
      .map(entry => ({ name, address: entry.address })),
  );
}

export function createBridge(options = {}) {
  const udpPort = options.udpPort ?? 2055;
  const httpPort = options.httpPort ?? 8080;
  for (const port of [udpPort, httpPort]) {
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Ports must be integers from 0 to 65535.');
  }
  const publicDir = path.resolve(options.publicDir ?? defaultPublic);
  const token = randomBytes(24).toString('base64url');
  const expectedToken = Buffer.from(token);
  const udp = dgram.createSocket('udp4');
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  const stats = { type: 'stats', packets: 0, invalidPackets: 0, droppedPackets: 0, lastError: null, lastPacketAt: null };
  let actualHttpPort = httpPort;
  let actualUdpPort = udpPort;
  let started = false;
  let closed = false;
  let statsTimer;
  let budgetSince = Date.now();
  let budgetCount = 0;

  function tokenValid(candidate) {
    if (typeof candidate !== 'string' || candidate.length !== token.length) return false;
    const incoming = Buffer.from(candidate);
    return incoming.length === expectedToken.length && timingSafeEqual(expectedToken, incoming);
  }
  function hostValid(host) {
    return host === `127.0.0.1:${actualHttpPort}` || host === `localhost:${actualHttpPort}`;
  }
  function originValid(origin) {
    return origin === `http://127.0.0.1:${actualHttpPort}` ||
      origin === `http://localhost:${actualHttpPort}` || origin === 'https://muk-labs.github.io';
  }
  function info() {
    return { type: 'hello', protocolVersion: 1, udpPort: actualUdpPort, addresses: listAddresses(), version: '0.1.0' };
  }
  function reply(res, status, message) {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(message);
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    if (!hostValid(req.headers.host)) return reply(res, 403, 'Unrecognized host. Use 127.0.0.1 or localhost.');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return reply(res, 405, 'Method not allowed.');
    let url;
    try { url = new URL(req.url, `http://${req.headers.host}`); }
    catch { return reply(res, 400, 'Invalid URL.'); }
    if (url.pathname === '/api/info') {
      if (req.headers.origin && !originValid(req.headers.origin)) return reply(res, 403, 'Origin not allowed.');
      if (req.headers.origin) {
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET');
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
        res.writeHead(204); return res.end();
      }
      if (!tokenValid(url.searchParams.get('token'))) return reply(res, 401, 'Pairing token required.');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(req.method === 'HEAD' ? undefined : JSON.stringify(info()));
    }
    if (req.method === 'OPTIONS') return reply(res, 404, 'Not found.');
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); }
    catch { return reply(res, 400, 'Invalid path.'); }
    if (pathname === '/') pathname = '/index.html';
    if (pathname.includes('\\') || pathname.split('/').some(part => part.startsWith('.'))) return reply(res, 404, 'Not found.');
    const extension = path.extname(pathname).toLowerCase();
    if (!MIME[extension]) return reply(res, 404, 'Not found.');
    const requested = path.resolve(publicDir, `.${pathname}`);
    if (!requested.startsWith(publicDir + path.sep)) return reply(res, 404, 'Not found.');
    try {
      const [realRoot, realFile] = await Promise.all([realpath(publicDir), realpath(requested)]);
      if (!realFile.startsWith(realRoot + path.sep)) return reply(res, 404, 'Not found.');
      const content = await readFile(realFile);
      res.writeHead(200, { 'Content-Type': MIME[extension], 'Content-Length': content.length });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch { reply(res, 404, 'Not found.'); }
  });
  server.on('upgrade', (req, socket, head) => {
    const deny = (status, message) => {
      socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`);
    };
    if (!hostValid(req.headers.host) || !originValid(req.headers.origin)) return deny(403, 'Forbidden');
    let url;
    try { url = new URL(req.url, `http://${req.headers.host}`); }
    catch { return deny(400, 'Bad Request'); }
    if (url.pathname !== '/ws') return deny(404, 'Not Found');
    if (!tokenValid(url.searchParams.get('token'))) return deny(401, 'Unauthorized');
    if (wss.clients.size >= 8) return deny(503, 'Too Many Clients');
    wss.handleUpgrade(req, socket, head, client => wss.emit('connection', client, req));
  });
  wss.on('connection', client => {
    client.on('error', () => {});
    client.send(JSON.stringify(info()));
    client.send(JSON.stringify(stats));
    // The bridge is receive-only; browser commands cannot reconfigure the LAN listener.
    client.on('message', () => client.close(1008, 'This endpoint only sends sensor data.'));
  });
  function broadcast(value) {
    const serialized = JSON.stringify(value);
    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (client.bufferedAmount > 262_144) { stats.droppedPackets++; continue; }
      client.send(serialized);
    }
  }
  udp.on('message', (buffer, source) => {
    const now = Date.now();
    if (now - budgetSince >= 1000) { budgetSince = now; budgetCount = 0; }
    // Bound a noisy sender before parsing, while leaving room for several 100 Hz sensors.
    if (++budgetCount > 1000) { stats.droppedPackets++; return; }
    try {
      const samples = parseDatagram(buffer, source.address);
      stats.packets++;
      stats.lastPacketAt = now;
      for (const sample of samples) broadcast({
        type: 'packet', receivedAt: now,
        source: { address: source.address, port: source.port }, ...sample,
      });
    } catch (error) {
      stats.invalidPackets++;
      stats.lastError = error.message.slice(0, 300);
    }
  });
  udp.on('error', error => { stats.lastError = `UDP: ${error.message}`; });
  server.on('clientError', (_error, socket) => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'));

  return {
    get token() { return token; },
    get httpPort() { return actualHttpPort; },
    get udpPort() { return actualUdpPort; },
    get stats() { return { ...stats }; },
    info,
    async start() {
      if (started || closed) throw new Error('Bridge can only be started once.');
      started = true;
      try {
        await new Promise((resolve, reject) => {
          const failed = error => reject(error);
          udp.once('error', failed);
          udp.bind(udpPort, '0.0.0.0', () => { udp.off('error', failed); resolve(); });
        });
        actualUdpPort = udp.address().port;
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(httpPort, '127.0.0.1', () => { server.off('error', reject); resolve(); });
        });
        actualHttpPort = server.address().port;
        statsTimer = setInterval(() => broadcast(stats), 1000);
        statsTimer.unref();
      } catch (error) {
        await this.close();
        throw error;
      }
      return this;
    },
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(statsTimer);
      for (const client of wss.clients) client.terminate();
      await Promise.all([
        new Promise(resolve => wss.close(() => resolve())),
        new Promise(resolve => { try { udp.close(resolve); } catch { resolve(); } }),
        new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
      ]);
    },
  };
}
