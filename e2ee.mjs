// Shared, dependency-free crypto helpers for sender authentication and key
// validation. The desktop app (main.js) and the server (server/e2ee.mjs - an
// identical copy, enforced by tests/e2ee.test.mjs) both import this, and the
// mobile bridge re-implements the same canonical string with @noble/curves.
// Keep every change here byte-for-byte compatible across all three.
import crypto from 'node:crypto';

export const ENVELOPE_SIG_CONTEXT = 'AnchorMail envelope signature v1';
export const SECRET_KEY_PATTERN = /^ANCHOR-KEY-[0-9A-F]{64}$/;

export function isValidSecretKey(value) {
  return typeof value === 'string' && SECRET_KEY_PATTERN.test(value);
}

const sha256b64 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('base64');

function wrappedKeysDigest(wrappedKeys) {
  const entries = Object.keys(wrappedKeys || {}).sort().map((email) => {
    const wrapped = wrappedKeys[email] || {};
    return `${email}:${wrapped.iv}:${wrapped.ciphertext}:${wrapped.tag}`;
  });
  return sha256b64(entries.join('\n'));
}

// The signature covers the sender, the timestamp, the ephemeral key, the salt,
// the encrypted payload and every wrapped key (which also pins the exact set of
// recipients), so none of them can be swapped without invalidating it.
export function envelopeSigningString(envelope, senderEmail, timestamp) {
  const payload = envelope?.payload || {};
  return [
    ENVELOPE_SIG_CONTEXT,
    String(senderEmail || '').toLowerCase().trim(),
    String(timestamp),
    String(envelope?.ephemeralPublicKey || ''),
    String(envelope?.salt || ''),
    sha256b64(`${payload.iv}|${payload.ciphertext}|${payload.tag}`),
    wrappedKeysDigest(envelope?.wrappedKeys)
  ].join('\n');
}

export function signEnvelope(envelope, senderEmail, authPrivateKey, timestamp = Date.now()) {
  const signer = String(senderEmail || '').toLowerCase().trim();
  const value = crypto.sign(null, Buffer.from(envelopeSigningString(envelope, signer, timestamp)), authPrivateKey).toString('base64');
  return { ...envelope, sig: { alg: 'Ed25519', signer, ts: timestamp, value } };
}

// status: 'valid' | 'missing' | 'invalid' | 'signer-mismatch' | 'no-key'
export function verifyEnvelopeSignature(envelope, claimedSender, authPublicKeyB64) {
  const sig = envelope?.sig;
  if (!sig) return 'missing';
  if (sig.alg !== 'Ed25519' || typeof sig.value !== 'string' || !Number.isFinite(Number(sig.ts))) return 'invalid';
  const claimed = String(claimedSender || '').toLowerCase().trim();
  if (String(sig.signer || '').toLowerCase().trim() !== claimed) return 'signer-mismatch';
  if (!authPublicKeyB64) return 'no-key';
  try {
    const publicKey = crypto.createPublicKey({ key: Buffer.from(authPublicKeyB64, 'base64'), format: 'der', type: 'spki' });
    if (publicKey.asymmetricKeyType !== 'ed25519') return 'invalid';
    const ok = crypto.verify(null, Buffer.from(envelopeSigningString(envelope, claimed, sig.ts)), publicKey, Buffer.from(sig.value, 'base64'));
    return ok ? 'valid' : 'invalid';
  } catch {
    return 'invalid';
  }
}

// Human-comparable fingerprint of a public key (SPKI, base64): 30 hex chars in
// six groups of five. Shown when a contact's key changes.
export function keyFingerprint(spkiB64) {
  const hex = crypto.createHash('sha256').update(Buffer.from(String(spkiB64 || ''), 'base64')).digest('hex').slice(0, 30);
  return hex.match(/.{5}/g).join(' ');
}

// Signed update manifests. The signing key never lives on the server, so a
// compromised server cannot push code to clients that verify this.
export const UPDATE_SIG_CONTEXT = 'AnchorMail update v1';

// sha256 (lowercase hex of the same file) is optional and only part of the signed
// text when present: the Android updater's plugin verifies SHA-256, the desktop
// verifies SHA-512, and one signed manifest serves both.
export function updateSigningString(kind, version, url, sha512, sha256 = '') {
  const parts = [UPDATE_SIG_CONTEXT, kind, String(version), String(url), String(sha512)];
  if (sha256) parts.push(String(sha256));
  return parts.join('\n');
}

export function verifyUpdateSignature(publicKeyB64, kind, manifest) {
  try {
    if (!publicKeyB64 || typeof manifest?.signature !== 'string') return false;
    const publicKey = crypto.createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
    if (publicKey.asymmetricKeyType !== 'ed25519') return false;
    return crypto.verify(
      null,
      Buffer.from(updateSigningString(kind, manifest.version, manifest.url, manifest.sha512, manifest.sha256)),
      publicKey,
      Buffer.from(manifest.signature, 'base64')
    );
  } catch {
    return false;
  }
}

export function signUpdateManifest(privateKeyPem, kind, manifest) {
  const privateKey = crypto.createPrivateKey(privateKeyPem);
  const signature = crypto.sign(null, Buffer.from(updateSigningString(kind, manifest.version, manifest.url, manifest.sha512, manifest.sha256)), privateKey).toString('base64');
  return { ...manifest, signature };
}

// Origin stamp the server puts on mail it relays itself, so mail that claims an
// internal sender but did not come through the server can be told apart.
export function originStamp(secret, messageId, from, to) {
  return crypto.createHmac('sha256', crypto.createHash('sha256').update('AnchorMail origin stamp v1\0').update(secret).digest())
    .update(`${messageId}\n${String(from).toLowerCase()}\n${String(to).toLowerCase()}`)
    .digest('base64url');
}

export function verifyOriginStamp(secret, stamp, messageId, from, to) {
  if (!secret || typeof stamp !== 'string' || !stamp || !messageId) return false;
  const expected = Buffer.from(originStamp(secret, messageId, from, to));
  const supplied = Buffer.from(stamp);
  return expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
}
