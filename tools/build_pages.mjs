#!/usr/bin/env node
// Builds a self-contained static bundle in ./dist for GitHub Pages deployment.
// Copies ./mobile, ./public/assets/aistudio, and Three.js ES modules + addons.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyRecursive(src, dst) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required source path: ${src}`);
  }
  fs.cpSync(src, dst, { recursive: true, force: true });
}

// 1. Clean ./dist
fs.rmSync(DIST, { recursive: true, force: true });
ensureDir(DIST);

// 2. Copy static app files from ./mobile (excluding internal Node package.json)
copyRecursive(path.join(ROOT, 'mobile'), DIST);
fs.rmSync(path.join(DIST, 'js', 'package.json'), { force: true });

// 3. Copy historical woodblock print assets from ./public/assets/aistudio
const aistudioSrc = path.join(ROOT, 'public', 'assets', 'aistudio');
if (fs.existsSync(aistudioSrc)) {
  copyRecursive(aistudioSrc, path.join(DIST, 'assets', 'aistudio'));
}

// 4. Copy Three.js ES modules & addons into ./dist/vendor
const threeBuild = path.join(ROOT, 'node_modules', 'three', 'build');
const threeJsm = path.join(ROOT, 'node_modules', 'three', 'examples', 'jsm');
const vendorDir = path.join(DIST, 'vendor');
ensureDir(vendorDir);

for (const file of ['three.module.js', 'three.core.js']) {
  const srcFile = path.join(threeBuild, file);
  if (!fs.existsSync(srcFile)) {
    throw new Error(`Missing Three.js build artifact: ${srcFile}. Run "npm ci" first.`);
  }
  fs.copyFileSync(srcFile, path.join(vendorDir, file));
}
copyRecursive(threeJsm, path.join(vendorDir, 'three-addons'));

// 5. Disable Jekyll processing on GitHub Pages
fs.writeFileSync(path.join(DIST, '.nojekyll'), '', 'utf8');

// 6. Sanity verification
const required = [
  'index.html',
  'manifest.json',
  'js/main.js',
  'js/core.js',
  'js/boards.js',
  'vendor/three.module.js',
  'vendor/three.core.js',
  'vendor/three-addons/controls/OrbitControls.js',
];
for (const rel of required) {
  const full = path.join(DIST, rel);
  if (!fs.existsSync(full)) {
    throw new Error(`Pages build verification failed — missing dist/${rel}`);
  }
}

console.log(`Built GitHub Pages bundle at ${DIST} (${required.length} core artifacts verified).`);
