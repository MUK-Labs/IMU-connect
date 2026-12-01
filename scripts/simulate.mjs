import dgram from 'node:dgram';
const port = Number(process.env.UDP_PORT || 2055);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('UDP_PORT must be 1–65535');
const socket = dgram.createSocket('udp4');
const start = Date.now();
const interval = setInterval(() => {
  const t = (Date.now() - start) / 1000;
  const values = [Math.sin(t) * 8, Math.cos(t * 0.7) * 8, 9.81 + Math.sin(t * 1.4) * 2];
  socket.send(Buffer.from(values.map(v => v.toFixed(5)).join(',') + '#'), port, '127.0.0.1');
}, 20);
socket.on('error', error => { console.error(error.message); clearInterval(interval); socket.close(); process.exitCode = 1; });
process.on('SIGINT', () => { clearInterval(interval); socket.close(); });
console.log(`Sending synthetic HyperIMU CSV to 127.0.0.1:${port}. Ctrl+C to stop.`);
