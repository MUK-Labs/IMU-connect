import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { strToU8, zipSync } from 'fflate';

const PACKAGE_DIRECTORY = 'IMU-connect-receiver';
const launcherDirectory = fileURLToPath(new URL('./receiver-launchers/', import.meta.url));
const readme = `IMU Connect receiver
====================

This receiver lets ZIG SIM, HyperIMU, and other UDP/OSC apps send sensor
readings to the IMU Connect browser workspace on this computer.

ONE-TIME SETUP
1. Install Node.js 20 or newer using the installer for your computer:
   https://nodejs.org/en/download
   You only need the Node.js runtime. No npm, Git, or build commands are needed.
2. Extract this entire ZIP. Keep the bridge and dist folders beside the launchers.
   Do not run a launcher from inside a compressed-folder preview.

START THE RECEIVER
macOS: Double-click "Start receiver.command".
Windows: Double-click "Start receiver.cmd".
Linux: Open a terminal in this folder and run: sh ./start-receiver.sh

The receiver opens the local app in your default browser with the ZIG SIM
guide selected. If it does not open, copy the printed local link into Chrome
or Edge. That link includes a temporary pairing token; keep it private.
Choose another phone app in the workspace when needed.

Keep the terminal window open while using the receiver. Press Ctrl+C to stop.
Connect the phone and computer to the same Wi-Fi network. The browser will
show this computer's destination IP address and UDP port (2055 by default).
If the operating system asks, allow incoming receiver traffic on your trusted
local network. No router port forwarding is needed.

IF IT DOES NOT START
- Install Node.js 20 or newer, then reopen the launcher. Node is not bundled.
- Extract the whole ZIP again if files or folders are missing.
- On macOS, if the launcher is not executable, open Terminal in this folder
  and run: bash "Start receiver.command"
- If a port is already in use, stop the other receiver first. You can also run:
  node bridge/index.mjs --open --source zigsim --udp-port 2056 --http-port 8081
  Then use the port printed by that receiver in your phone app.
- For MIDI output, the computer still needs a MIDI port (for example macOS IAC
  or a Windows virtual MIDI cable) and browser MIDI permission.

The receiver uses local UDP and a browser connection bound to this computer.
Sensor packets are not uploaded to GitHub. Browser UI files are included for
local use. The original source and setup guide are available here:
https://github.com/MUK-Labs/IMU-connect

Dependency licenses are in receiver-third-party-licenses.txt and
dist/third-party-licenses.txt. Browser setup still needs your own device check.
`;

async function browserAssets(directory, relative = '') {
  const files = [];
  const entries = (await readdir(path.join(directory, relative), { withFileTypes: true }))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    // Exclude the archive from its next build and never ship dependencies or hidden files.
    if (['downloads', 'node_modules'].includes(entry.name) || entry.name.startsWith('.')) continue;
    const child = path.join(relative, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Receiver assets must not contain symbolic links: ${child}`);
    if (entry.isDirectory()) files.push(...await browserAssets(directory, child));
    else if (entry.isFile()) files.push({ name: child.split(path.sep).join('/'), content: await readFile(path.join(directory, child)) });
  }
  return files;
}

async function dependencyNotices(rootDir, inputs) {
  const packageDirectories = new Set();
  for (const input of Object.keys(inputs)) {
    const absolute = path.resolve(rootDir, input).split(path.sep).join('/');
    const matches = [...absolute.matchAll(/\/node_modules\/(?:@[^/]+\/)?[^/]+/g)];
    const last = matches.at(-1);
    if (last) packageDirectories.add(absolute.slice(0, last.index + last[0].length));
  }
  const sections = ['IMU Connect receiver: bundled third-party license notices\n'];
  for (const directory of [...packageDirectories].sort()) {
    const metadata = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
    sections.push(`${metadata.name} ${metadata.version}\nLicense: ${metadata.license || 'See below'}\n`);
    const licenses = (await readdir(directory, { withFileTypes: true }))
      .filter(entry => entry.isFile() && /^(license|licence|copying)(\.|$)/i.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!licenses.length) throw new Error(`No license notice found for bundled dependency ${metadata.name}.`);
    for (const file of licenses) sections.push(await readFile(path.join(directory, file.name), 'utf8'));
    sections.push('\n' + '='.repeat(72) + '\n');
  }
  return sections.join('\n');
}

/** Package a previously built browser app and a standalone Node receiver. */
export async function packageReceiver({ rootDir, outdir }) {
  if (!path.isAbsolute(rootDir ?? '') || !path.isAbsolute(outdir ?? '')) {
    throw new TypeError('packageReceiver requires absolute rootDir and outdir paths.');
  }
  if (!(await stat(path.join(outdir, 'index.html'))).isFile()) throw new Error('Build the browser app before packaging its receiver.');
  const result = await build({
    absWorkingDir: rootDir,
    entryPoints: [path.join(rootDir, 'bridge/index.mjs')],
    // No disk write: the bundled file is placed at bridge/index.mjs inside the ZIP.
    outfile: path.join(rootDir, '.receiver-package-output/bridge/index.mjs'),
    write: false,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    external: ['bufferutil', 'utf-8-validate'],
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    metafile: true,
    legalComments: 'inline',
  });
  const entries = {};
  const add = (name, content, executable = false) => {
    entries[`${PACKAGE_DIRECTORY}/${name}`] = [
      typeof content === 'string' ? strToU8(content) : content,
      { os: 3, attrs: ((executable ? 0o100755 : 0o100644) << 16) >>> 0 },
    ];
  };
  add('bridge/index.mjs', result.outputFiles[0].contents);
  add('receiver-third-party-licenses.txt', await dependencyNotices(rootDir, result.metafile.inputs));
  add('README.txt', readme);
  for (const filename of ['Start receiver.command', 'Start receiver.cmd', 'start-receiver.sh']) {
    let content = await readFile(path.join(launcherDirectory, filename), 'utf8');
    if (filename.endsWith('.cmd')) content = content.replace(/\r?\n/g, '\r\n');
    add(filename, content, !filename.endsWith('.cmd'));
  }
  for (const asset of await browserAssets(outdir)) add(`dist/${asset.name}`, asset.content);
  const archive = zipSync(entries, { level: 6, mtime: new Date(2020, 0, 1) });
  const archivePath = path.join(outdir, 'downloads/imu-connect-receiver.zip');
  await mkdir(path.dirname(archivePath), { recursive: true });
  await writeFile(archivePath, archive);
  return { archivePath, files: Object.keys(entries), bytes: archive.length };
}
