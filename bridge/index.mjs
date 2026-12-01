#!/usr/bin/env node
import { createBridge } from './server.mjs';

function parseArgs(args) {
  const options = {};
  const names = { '--udp-port': 'udpPort', '--http-port': 'httpPort' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--help' || args[i] === '-h') return null;
    const key = names[args[i]];
    if (!key || !/^\d+$/.test(args[i + 1] ?? '')) throw new Error('Use --udp-port NUMBER and --http-port NUMBER.');
    const value = Number(args[++i]);
    if (value < 1 || value > 65535) throw new Error('Ports must be between 1 and 65535.');
    options[key] = value;
  }
  return options;
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options === null) {
    console.log('IMU Connect receiver\nUsage: npm start -- [--udp-port 2055] [--http-port 8080]');
  } else {
    const bridge = createBridge(options);
    await bridge.start();
    const fragment = `token=${encodeURIComponent(bridge.token)}&bridgePort=${bridge.httpPort}`;
    console.log('\nIMU Connect receiver is ready.');
    console.log(`UDP receive port: ${bridge.udpPort}`);
    for (const { name, address } of bridge.info().addresses) console.log(`Phone destination: ${address} (${name})`);
    console.log(`\nOpen the local app:\nhttp://127.0.0.1:${bridge.httpPort}/#${fragment}`);
    console.log(`\nOr pair the GitHub Pages app:\nhttps://muk-labs.github.io/IMU-connect/#${fragment}`);
    console.log('\nThe token is private to this receiver session. Keep this terminal open; Ctrl+C stops it.\n');
    const shutdown = async () => { await bridge.close(); process.exitCode = 0; };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  }
} catch (error) {
  console.error(`IMU Connect could not start: ${error.message}`);
  process.exitCode = 1;
}
