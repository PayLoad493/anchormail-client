// Signs update manifests with the offline private key so installed apps can
// verify them (see verifyUpdateSignature in e2ee.mjs / main.js).
//
//   node scripts/sign-manifest.mjs sign <web-bundle|linux> <manifest.json>
//       Adds a "signature" field to an existing {version,url,sha512} manifest.
//
//   node scripts/sign-manifest.mjs windows <installer.exe> <out.json>
//       Hashes the installer and writes a signed {version,url,sha512,signature}.
//
// The key defaults to ~/.anchormail/update-signing-key.pem; override with
// ANCHOR_UPDATE_KEY=<path>.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { signUpdateManifest } from '../e2ee.mjs';

const keyPath = process.env.ANCHOR_UPDATE_KEY || path.join(os.homedir(), '.anchormail', 'update-signing-key.pem');
const [mode, first, second] = process.argv.slice(2);

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!fs.existsSync(keyPath)) fail(`Signing key not found at ${keyPath}. Run scripts/generate-update-key.mjs first.`);
const privateKeyPem = fs.readFileSync(keyPath, 'utf8');

if (mode === 'sign') {
  const kind = first;
  const file = second;
  if (!['web-bundle', 'linux'].includes(kind) || !file) fail('Usage: sign <web-bundle|linux> <manifest.json>');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  if (!manifest.version || !manifest.url || !manifest.sha512) fail(`${file} must contain version, url and sha512.`);
  const { signature: _old, ...unsigned } = manifest;
  fs.writeFileSync(file, `${JSON.stringify(signUpdateManifest(privateKeyPem, kind, unsigned), null, 2)}\n`);
  console.log(`Signed ${kind} manifest ${file} (version ${manifest.version}).`);
} else if (mode === 'windows') {
  const installer = first;
  const out = second;
  if (!installer || !out || !fs.existsSync(installer)) fail('Usage: windows <installer.exe> <out.json>');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const sha512 = crypto.createHash('sha512').update(fs.readFileSync(installer)).digest('base64');
  const manifest = {
    version,
    url: `https://anchormail.top/downloads/${path.basename(installer)}`,
    sha512
  };
  fs.writeFileSync(out, `${JSON.stringify(signUpdateManifest(privateKeyPem, 'windows', manifest), null, 2)}\n`);
  console.log(`Signed Windows installer manifest ${out} (version ${version}).`);
} else {
  fail('Usage: sign <web-bundle|linux> <manifest.json> | windows <installer.exe> <out.json>');
}
