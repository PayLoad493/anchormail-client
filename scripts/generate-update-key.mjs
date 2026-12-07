// One-time setup for signed updates. Creates an Ed25519 key pair:
//   - the PRIVATE key is written outside this repo (never commit it, never
//     upload it to the server) and is used by scripts/sign-manifest.mjs
//   - the PUBLIC key is printed so it can be pasted into main.js
// Usage: node scripts/generate-update-key.mjs [--force]
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const keyDir = path.join(os.homedir(), '.anchormail');
const keyPath = path.join(keyDir, 'update-signing-key.pem');

if (fs.existsSync(keyPath) && !process.argv.includes('--force')) {
  console.error(`A signing key already exists at ${keyPath}.`);
  console.error('Replacing it would lock every installed app out of future updates. Pass --force only if you mean to.');
  process.exit(1);
}

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });

console.log(`Private key written to ${keyPath}`);
console.log('BACK THIS FILE UP somewhere safe and offline. If it is lost, installed apps can never receive another update.');
console.log('');
console.log('Public key (SPKI, base64) for main.js:');
console.log(publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
