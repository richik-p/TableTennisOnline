import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildStatic } from '../scripts/build-static.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tt-static-'));
const serverSetting = (dir) =>
  fs.readFileSync(path.join(dir, 'index.html'), 'utf8').match(/<meta name="tt-server" content="([^"]*)">/)?.[1];

function files(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? files(full, base) : [path.relative(base, full)];
  });
}

test('the static copy is complete and works from any folder of a site', () => {
  const out = path.join(tmp(), 'site');
  assert.equal(buildStatic(out), 'none');
  assert.equal(serverSetting(out), 'none');
  for (const file of ['index.html', 'css/style.css', 'js/main.js', 'shared/physics.js', '.nojekyll',
    'vendor/three/three.module.js', 'vendor/three/three.core.js']) {
    assert.ok(fs.existsSync(path.join(out, file)), `missing ${file}`);
  }

  // Every script reaches the files it imports by a relative path that exists.
  const scripts = files(out).filter((f) => f.endsWith('.js') && !f.startsWith('vendor'));
  assert.ok(scripts.length >= 10);
  for (const script of scripts) {
    const source = fs.readFileSync(path.join(out, script), 'utf8');
    for (const [, spec] of source.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
      if (spec === 'three') continue; // resolved by the page's import map, checked below
      assert.match(spec, /^\.\.?\//, `${script} imports "${spec}", which is not a relative path`);
      assert.ok(fs.existsSync(path.resolve(out, path.dirname(script), spec)), `${script} imports missing ${spec}`);
    }
  }

  // Nothing in the page is addressed from the root of the site: GitHub Pages
  // serves a project from a sub-folder.
  const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/\b(?:href|src)="([^"]+)"/g)].map((m) => m[1]).filter((r) => !r.startsWith('data:'));
  assert.ok(refs.length >= 2);
  for (const ref of refs) assert.doesNotMatch(ref, /^\/|^https?:/, `"${ref}" is not relative`);
  const map = JSON.parse(html.match(/<script type="importmap">(.*?)<\/script>/s)[1]);
  assert.ok(fs.existsSync(path.resolve(out, map.imports.three)));
});

test('the static copy can be pointed at a match server', () => {
  const out = path.join(tmp(), 'site');
  assert.equal(buildStatic(out, ' https://games.example.com '), 'https://games.example.com/');
  assert.equal(serverSetting(out), 'https://games.example.com/');
  // Rebuilding over a previous build is fine.
  assert.equal(buildStatic(out, 'http://127.0.0.1:3000/sub?a=1&b="2"'), 'http://127.0.0.1:3000/sub?a=1&b=%222%22');
  assert.equal(serverSetting(out), 'http://127.0.0.1:3000/sub?a=1&amp;b=%222%22');
  assert.throws(() => buildStatic(out, 'not a url'));
  assert.throws(() => buildStatic(out, 'ftp://example.com'), /https/);
});

test('the build never wipes a directory it did not make', () => {
  const mine = tmp();
  fs.writeFileSync(path.join(mine, 'holiday-photos.txt'), 'precious');
  assert.throws(() => buildStatic(mine), /not empty/);
  assert.ok(fs.existsSync(path.join(mine, 'holiday-photos.txt')));
  assert.throws(() => buildStatic(path.resolve('.')), /Refusing/);
  assert.throws(() => buildStatic(path.resolve('..')), /Refusing/);
  assert.throws(() => buildStatic(path.resolve('public')), /Refusing/);
  // An empty directory is fine.
  assert.equal(buildStatic(tmp()), 'none');
});
