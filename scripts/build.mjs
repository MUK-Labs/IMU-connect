import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { packageReceiver } from './package-receiver.mjs';
const outdir = fileURLToPath(new URL('../dist/', import.meta.url));
await rm(outdir, { recursive: true, force: true });
await mkdir(outdir);
await cp(new URL('../public/', import.meta.url), outdir, { recursive: true });
const result = await build({ entryPoints: ['public/app.js', 'public/phone.js'], outdir, bundle: true, format: 'esm', target: ['es2020'], minify: true, metafile: true });
// Keep returning visitors on a matching set of HTML, scripts, and styles.
for (const [page, assets] of [['index.html', ['style.css', 'app.js']], ['phone.html', ['phone.css', 'phone-startup.js', 'phone.js']]]) {
  let html = await readFile(path.join(outdir, page), 'utf8');
  for (const asset of assets) {
    const digest = createHash('sha256').update(await readFile(path.join(outdir, asset))).digest('hex').slice(0, 12);
    const reference = `"./${asset}"`;
    if (!html.includes(reference)) throw new Error(`Missing ${asset} reference in ${page}.`);
    html = html.replaceAll(reference, `"./${asset}?v=${digest}"`);
  }
  await writeFile(path.join(outdir, page), html);
}
const packages = new Set(Object.keys(result.metafile.inputs).filter(file => file.startsWith('node_modules/')).map(file => file.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)[0]));
const notices = [];
for (const directory of [...packages].sort()) {
  const metadata = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
  const files = (await readdir(directory)).filter(file => /^(license|licence|copying)(\.|$)/i.test(file));
  notices.push(`${metadata.name} ${metadata.version}\nLicense: ${metadata.license || 'See included notices'}\n`);
  for (const file of files) notices.push(await readFile(path.join(directory, file), 'utf8'));
  notices.push('\n' + '='.repeat(72) + '\n');
}
await writeFile(path.join(outdir, 'third-party-licenses.txt'), notices.join('\n'));
const receiver = await packageReceiver({rootDir:fileURLToPath(new URL('../', import.meta.url)),outdir});
console.log(`Static app built in dist/; receiver download ${(receiver.bytes / 1024).toFixed(0)} KB.`);
