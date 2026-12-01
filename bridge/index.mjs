#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createBridge } from './server.mjs';

const SOURCES = new Set(['browser', 'hyperimu', 'zigsim', 'osc']);
const USAGE = 'Usage: node bridge/index.mjs [--udp-port 2055] [--http-port 8080] [--source browser|hyperimu|zigsim|osc] [--open]\nUse port 0 to choose an available port automatically. The source defaults to hyperimu.';

export function parseArgs(args) {
  const options = { source: 'hyperimu', open: false };
  const names = { '--udp-port': 'udpPort', '--http-port': 'httpPort' };
  for (let i = 0; i < args.length; i++) {
    const argument = args[i];
    if (argument === '--help' || argument === '-h') return null;
    if (argument === '--open') { options.open = true; continue; }
    if (argument === '--source') {
      const source = args[++i];
      if (!SOURCES.has(source)) throw new Error('--source must be browser, hyperimu, zigsim, or osc.');
      options.source = source;
      continue;
    }
    const key = names[argument];
    if (!key || !/^\d+$/.test(args[i + 1] ?? '')) throw new Error(USAGE);
    const value = Number(args[++i]);
    if (!Number.isSafeInteger(value) || value < 0 || value > 65535) throw new Error('Ports must be integers from 0 to 65535; 0 selects an available port.');
    options[key] = value;
  }
  return options;
}

export function receiverLinks({ token, httpPort, source = 'hyperimu' }) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('Receiver token must be a URL-safe session token.');
  if (!Number.isInteger(httpPort) || httpPort < 1 || httpPort > 65535) throw new Error('Receiver links need the bound HTTP port.');
  if (!SOURCES.has(source)) throw new Error('Unknown receiver source.');
  const fragment = new URLSearchParams({ token, bridgePort: String(httpPort), source }).toString();
  return {
    local: `http://127.0.0.1:${httpPort}/#${fragment}`,
    pages: `https://muk-labs.github.io/IMU-connect/#${fragment}`,
  };
}

/** Open only a generated local receiver URL, never arbitrary shell input. */
export function openLocalApp(url, { platform = process.platform, spawnProcess = spawn, warn = console.warn } = {}) {
  const match = /^http:\/\/127\.0\.0\.1:(\d+)\/#token=([A-Za-z0-9_-]+)&bridgePort=(\d+)&source=(browser|hyperimu|zigsim|osc)$/.exec(url);
  if (!match || match[1] !== match[3] || Number(match[1]) < 1 || Number(match[1]) > 65535) throw new Error('Only a generated local receiver URL can be opened.');
  const options = { detached: true, stdio: 'ignore', shell: false };
  let command;
  let args;
  if (platform === 'darwin') {
    command = 'open'; args = [url];
  } else if (platform === 'win32') {
    command = 'cmd.exe';
    // start's first quoted argument is a window title. Keep the generated URL
    // in the second quoted argument so its ampersands cannot split commands.
    args = ['/d', '/s', '/c', `start "" "${url}"`];
    options.windowsVerbatimArguments = true;
  } else {
    command = 'xdg-open'; args = [url];
  }
  let reported = false;
  const fallback = () => {
    if (!reported) warn('The browser could not be opened automatically. Open the local app link printed above.');
    reported = true;
  };
  try {
    const child = spawnProcess(command, args, options);
    child.once('error', fallback);
    child.once('exit', code => { if (code !== 0) fallback(); });
    child.unref();
  } catch { fallback(); }
}

export async function runCli(args = process.argv.slice(2)) {
  try {
    const options = parseArgs(args);
    if (options === null) { console.log(`IMU Connect receiver\n${USAGE}`); return; }
    const { source, open, ...serverOptions } = options;
    const bridge = createBridge(serverOptions);
    await bridge.start();
    const links = receiverLinks({ token: bridge.token, httpPort: bridge.httpPort, source });
    console.log('\nIMU Connect receiver is ready.');
    console.log(`UDP receive port: ${bridge.udpPort}`);
    for (const { name, address } of bridge.info().addresses) console.log(`Phone destination: ${address} (${name})`);
    console.log(`\nOpen the local app:\n${links.local}`);
    console.log(`\nOr pair the GitHub Pages app:\n${links.pages}`);
    console.log('\nThe token is private to this receiver session. Keep this terminal open; Ctrl+C stops it.\n');
    const shutdown = async () => { await bridge.close(); process.exitCode = 0; };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    if (open) openLocalApp(links.local);
  } catch (error) {
    console.error(`IMU Connect could not start: ${error.message}`);
    process.exitCode = 1;
  }
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    // Node resolves module symlinks, while argv can retain aliases such as
    // macOS /var → /private/var or a user-created launcher symlink.
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch { return false; }
}

if (isDirectExecution()) await runCli();
