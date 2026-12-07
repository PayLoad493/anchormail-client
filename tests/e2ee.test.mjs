// Run with: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  isValidSecretKey, signEnvelope, verifyEnvelopeSignature, envelopeSigningString, keyFingerprint,
  signUpdateManifest, verifyUpdateSignature, originStamp, verifyOriginStamp
} from '../e2ee.mjs';

const AUTH_PRIVATE_KEY_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const AUTH_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function makeIdentity() {
  const seed = crypto.randomBytes(32);
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([AUTH_PRIVATE_KEY_PREFIX, seed]), format: 'der', type: 'pkcs8' });
  const publicKeyB64 = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64');
  return { seed, privateKey, publicKeyB64 };
}

function makeEnvelope(sender, recipient) {
  const wrap = () => ({ iv: crypto.randomBytes(12).toString('base64'), ciphertext: crypto.randomBytes(48).toString('base64'), tag: crypto.randomBytes(16).toString('base64') });
  return {
    version: 1,
    algorithm: 'X25519+HKDF-SHA256+AES-256-GCM',
    bodyLength: 12,
    ephemeralPublicKey: crypto.randomBytes(44).toString('base64'),
    salt: crypto.randomBytes(32).toString('base64'),
    wrappedKeys: { [sender]: wrap(), [recipient]: wrap() },
    payload: wrap()
  };
}

test('secret key format', () => {
  assert.ok(isValidSecretKey(`ANCHOR-KEY-${'A1'.repeat(32)}`));
  assert.ok(!isValidSecretKey('KEY-FOUND'));
  assert.ok(!isValidSecretKey(`ANCHOR-KEY-${'a1'.repeat(32)}`));
  assert.ok(!isValidSecretKey(`ANCHOR-KEY-${'A1'.repeat(31)}`));
  assert.ok(!isValidSecretKey(null));
});

test('a signed envelope verifies, and any tampering breaks it', () => {
  const alice = makeIdentity();
  const envelope = signEnvelope(makeEnvelope('alice@anchormail.top', 'bob@anchormail.top'), 'Alice@anchormail.top', alice.privateKey);
  assert.equal(verifyEnvelopeSignature(envelope, 'alice@anchormail.top', alice.publicKeyB64), 'valid');

  const tamper = (mutate) => {
    const copy = structuredClone(envelope);
    mutate(copy);
    return verifyEnvelopeSignature(copy, 'alice@anchormail.top', alice.publicKeyB64);
  };
  assert.equal(tamper((e) => { e.payload.ciphertext = crypto.randomBytes(48).toString('base64'); }), 'invalid');
  assert.equal(tamper((e) => { e.ephemeralPublicKey = crypto.randomBytes(44).toString('base64'); }), 'invalid');
  assert.equal(tamper((e) => { e.salt = crypto.randomBytes(32).toString('base64'); }), 'invalid');
  assert.equal(tamper((e) => { e.wrappedKeys['mallory@anchormail.top'] = e.wrappedKeys['bob@anchormail.top']; }), 'invalid');
  assert.equal(tamper((e) => { e.wrappedKeys['bob@anchormail.top'].tag = crypto.randomBytes(16).toString('base64'); }), 'invalid');
  assert.equal(tamper((e) => { e.sig.ts += 1; }), 'invalid');
});

test('a forged or missing signature is never accepted as valid', () => {
  const alice = makeIdentity();
  const mallory = makeIdentity();
  const unsigned = makeEnvelope('alice@anchormail.top', 'bob@anchormail.top');
  assert.equal(verifyEnvelopeSignature(unsigned, 'alice@anchormail.top', alice.publicKeyB64), 'missing');

  // Mallory signs with her own key but claims to be Alice.
  const forged = signEnvelope(unsigned, 'alice@anchormail.top', mallory.privateKey);
  assert.equal(verifyEnvelopeSignature(forged, 'alice@anchormail.top', alice.publicKeyB64), 'invalid');
  // Signed as Mallory, presented as Alice.
  const asMallory = signEnvelope(unsigned, 'mallory@anchormail.top', mallory.privateKey);
  assert.equal(verifyEnvelopeSignature(asMallory, 'alice@anchormail.top', mallory.publicKeyB64), 'signer-mismatch');
  assert.equal(verifyEnvelopeSignature(forged, 'alice@anchormail.top', ''), 'no-key');
});

test('signatures made with @noble/curves (Android) and Node interoperate', () => {
  const identity = makeIdentity();
  const envelope = makeEnvelope('alice@anchormail.top', 'bob@anchormail.top');
  const ts = 1760000000000;

  // Android signs the canonical string with noble; desktop/server verify it.
  const message = new TextEncoder().encode(envelopeSigningString(envelope, 'alice@anchormail.top', ts));
  const nobleSignature = Buffer.from(ed25519.sign(message, identity.seed)).toString('base64');
  const nobleSigned = { ...envelope, sig: { alg: 'Ed25519', signer: 'alice@anchormail.top', ts, value: nobleSignature } };
  assert.equal(verifyEnvelopeSignature(nobleSigned, 'alice@anchormail.top', identity.publicKeyB64), 'valid');

  // Desktop signs; Android verifies with noble.
  const nodeSigned = signEnvelope(envelope, 'alice@anchormail.top', identity.privateKey, ts);
  const rawPublic = Buffer.from(identity.publicKeyB64, 'base64').subarray(AUTH_SPKI_PREFIX.length);
  assert.ok(ed25519.verify(Buffer.from(nodeSigned.sig.value, 'base64'), message, rawPublic));
});

test('key fingerprints are stable and well formed', () => {
  const identity = makeIdentity();
  assert.match(keyFingerprint(identity.publicKeyB64), /^([0-9a-f]{5} ){5}[0-9a-f]{5}$/);
  assert.equal(keyFingerprint(identity.publicKeyB64), keyFingerprint(identity.publicKeyB64));
  assert.notEqual(keyFingerprint(identity.publicKeyB64), keyFingerprint(makeIdentity().publicKeyB64));
});

test('update manifests: only the offline key can produce an accepted one', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const manifest = { version: '1.2.163', url: 'https://anchormail.top/downloads/x.zip', sha512: 'abc' };
  const signed = signUpdateManifest(pem, 'web-bundle', manifest);

  assert.ok(verifyUpdateSignature(pub, 'web-bundle', signed));
  // Same signature cannot be replayed as a different kind of update.
  assert.ok(!verifyUpdateSignature(pub, 'linux', signed));
  assert.ok(!verifyUpdateSignature(pub, 'windows', signed));
  // Any change to version, url or hash breaks it.
  assert.ok(!verifyUpdateSignature(pub, 'web-bundle', { ...signed, version: '9.9.9' }));
  assert.ok(!verifyUpdateSignature(pub, 'web-bundle', { ...signed, url: 'https://evil.example/x.zip' }));
  assert.ok(!verifyUpdateSignature(pub, 'web-bundle', { ...signed, sha512: 'def' }));
  // An attacker's own key, or no signature at all, is rejected.
  const attacker = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.ok(!verifyUpdateSignature(pub, 'web-bundle', signUpdateManifest(attacker, 'web-bundle', manifest)));
  assert.ok(!verifyUpdateSignature(pub, 'web-bundle', manifest));
});

test('a signed sha256 cannot be added, changed or removed afterwards', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const base = { version: '1.2.163', url: 'https://anchormail.top/downloads/mobile/x.zip', sha512: 'abc' };
  const withHash = signUpdateManifest(pem, 'web-bundle', { ...base, sha256: 'a'.repeat(64) });
  assert.ok(verifyUpdateSignature(pub, 'web-bundle', withHash));
  assert.ok(!verifyUpdateSignature(pub, 'web-bundle', { ...withHash, sha256: 'b'.repeat(64) }));
  const { sha256: _dropped, ...stripped } = withHash;
  assert.ok(!verifyUpdateSignature(pub, 'web-bundle', stripped));
  // A manifest signed without a sha256 cannot have one slipped in either.
  const withoutHash = signUpdateManifest(pem, 'web-bundle', base);
  assert.ok(verifyUpdateSignature(pub, 'web-bundle', withoutHash));
  assert.ok(!verifyUpdateSignature(pub, 'web-bundle', { ...withoutHash, sha256: 'a'.repeat(64) }));
});

test('origin stamps bind a message to its id, sender and recipient', () => {
  const secret = 'server-secret';
  const stamp = originStamp(secret, '<id@anchormail.top>', 'Alice@anchormail.top', 'bob@anchormail.top');
  assert.ok(verifyOriginStamp(secret, stamp, '<id@anchormail.top>', 'alice@anchormail.top', 'bob@anchormail.top'));
  assert.ok(!verifyOriginStamp(secret, stamp, '<other@anchormail.top>', 'alice@anchormail.top', 'bob@anchormail.top'));
  assert.ok(!verifyOriginStamp(secret, stamp, '<id@anchormail.top>', 'mallory@anchormail.top', 'bob@anchormail.top'));
  assert.ok(!verifyOriginStamp(secret, stamp, '<id@anchormail.top>', 'alice@anchormail.top', 'carol@anchormail.top'));
  assert.ok(!verifyOriginStamp('wrong-secret', stamp, '<id@anchormail.top>', 'alice@anchormail.top', 'bob@anchormail.top'));
  assert.ok(!verifyOriginStamp(secret, '', '<id@anchormail.top>', 'alice@anchormail.top', 'bob@anchormail.top'));
  assert.ok(!verifyOriginStamp(secret, undefined, '<id@anchormail.top>', 'alice@anchormail.top', 'bob@anchormail.top'));
});
