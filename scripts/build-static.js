// Builds a copy of the game that any plain file host can serve, such as
// GitHub Pages. Playing the computer works there as it is. Playing another
// person needs the match server (server/index.js) running somewhere: put its
// address in GAME_SERVER_URL and this copy connects to it. Without that the
// copy is practice only and says so.
//
//   node scripts/build-static.js [output directory]     (default: dist)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKER = '.nojekyll'; // also tells GitHub Pages to serve the files untouched
const SERVER_TAG = '<meta name="tt-server" content="">';

const escapeAttr = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Returns what the copy will use for online play: a server URL, or 'none'. */
export function buildStatic(outDir, serverUrl = '') {
  const out = path.resolve(outDir);
  let setting = 'none';
  if (serverUrl.trim()) {
    const url = new URL(serverUrl.trim()); // throws if it is not a URL
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new Error(`GAME_SERVER_URL must start with https:// or http://, got "${serverUrl}"`);
    }
    setting = url.href;
  }

  // The output directory is wiped first, so be sure it is ours to wipe.
  if (out === ROOT || ROOT.startsWith(out + path.sep) || out.startsWith(path.join(ROOT, 'public'))) {
    throw new Error(`Refusing to build into ${out}`);
  }
  if (fs.existsSync(out)) {
    const made = fs.existsSync(path.join(out, MARKER)) && fs.existsSync(path.join(out, 'index.html'));
    if (!made && fs.readdirSync(out).length > 0) {
      throw new Error(`${out} is not empty and was not made by this script; choose another directory`);
    }
    fs.rmSync(out, { recursive: true });
  }

  fs.cpSync(path.join(ROOT, 'public'), out, { recursive: true });
  fs.cpSync(path.join(ROOT, 'shared'), path.join(out, 'shared'), { recursive: true });
  const three = path.join(out, 'vendor', 'three');
  fs.mkdirSync(three, { recursive: true });
  for (const file of ['three.module.js', 'three.core.js']) {
    fs.copyFileSync(path.join(ROOT, 'node_modules', 'three', 'build', file), path.join(three, file));
  }

  const page = path.join(out, 'index.html');
  const html = fs.readFileSync(page, 'utf8');
  if (!html.includes(SERVER_TAG)) throw new Error('index.html has no empty tt-server meta tag to fill in');
  fs.writeFileSync(page, html.replace(SERVER_TAG, `<meta name="tt-server" content="${escapeAttr(setting)}">`));
  fs.writeFileSync(path.join(out, MARKER), '');
  return setting;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = process.argv[2] || 'dist';
  try {
    const setting = buildStatic(out, process.env.GAME_SERVER_URL ?? '');
    console.log(`Built ${path.resolve(out)}`);
    if (setting === 'none') {
      console.log('Practice only: set GAME_SERVER_URL to the address of a running match server to add online play.');
    } else {
      console.log(`Online play uses the match server at ${setting}`);
      if (setting.startsWith('http://')) {
        console.log('Note: a page served over https cannot reach an http server. Use an https address for a public site.');
      }
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
