import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  encodeBase32, decodeBase32, formatSyncCode, generateSyncCode, normalizeSyncCode, normalizeSyncEmail, deriveTransferKeys, sealTransfer, openTransfer, CODE_ALPHABET
} from '../src/utils/deviceSync.js';

const EMAIL = 'alice@anchormail.top';
const SECRET = `ANCHOR-KEY-${crypto.randomBytes(32).toString('hex').toUpperCase()}`;
const newCode = () => generateSyncCode();

test('base32 round-trips and a transfer code is 10 letters shown as XXXXX-XXXXX', () => {
  const bytes = crypto.randomBytes(10);
  assert.deepEqual(Buffer.from(decodeBase32(encodeBase32(bytes))), bytes);
  assert.match(formatSyncCode(newCode()), /^[A-Z]{5}-[A-Z]{5}$/);
});

test('generated codes are letters only, never look-alikes, and use every letter', () => {
  assert.equal(CODE_ALPHABET.length, 22);
  assert.doesNotMatch(CODE_ALPHABET, /[0-9ILOU]/);
  const seen = new Set();
  for (let i = 0; i < 300; i += 1) {
    const code = newCode();
    assert.match(code, /^[ABCDEFGHJKMNPQRSTVWXYZ]{10}$/);
    for (const char of code) seen.add(char);
  }
  assert.equal(seen.size, 22);
});

test('codes typed by hand are normalised (case, spaces, dashes)', () => {
  const code = newCode();
  const spaced = formatSyncCode(code).toLowerCase().replace(/-/g, ' ');
  assert.equal(normalizeSyncCode(spaced), code);
  assert.equal(normalizeSyncCode(formatSyncCode(code)), code);
  assert.equal(normalizeSyncCode(`${code.slice(0, 9)}`), null);
  assert.equal(normalizeSyncCode(`${code}A`), null);
  assert.equal(normalizeSyncCode(''), null);
  assert.equal(normalizeSyncCode(null), null);
  assert.equal(normalizeSyncCode('ABCDE-FGHJ1'), null);
  assert.equal(normalizeSyncCode('ABCDE-FGHJO'), null);
  assert.equal(normalizeSyncCode('7K3-QX9'), null);
});

test('the account key survives a transfer with the right code', async () => {
  const code = newCode();
  const { lookupId, blob } = await sealTransfer(code, EMAIL, SECRET);
  const { aesKey, lookupId: derivedId } = await deriveTransferKeys(code, EMAIL);
  assert.equal(derivedId, lookupId);
  assert.deepEqual(await openTransfer(code, lookupId, aesKey, blob), { email: EMAIL, secretKey: SECRET });
});

test('what the server stores reveals nothing and cannot be opened without the code', async () => {
  const code = newCode();
  const { lookupId, blob } = await sealTransfer(code, EMAIL, SECRET);
  const everythingTheServerSees = JSON.stringify({ lookupId, blob });
  assert.ok(!everythingTheServerSees.includes(SECRET));
  assert.ok(!everythingTheServerSees.includes(EMAIL));
  assert.ok(!everythingTheServerSees.includes(code));
  assert.match(lookupId, /^[A-Za-z0-9_-]{43}$/);

  // A different code derives a different id and a different key.
  const other = newCode();
  const otherKeys = await deriveTransferKeys(other, EMAIL);
  assert.notEqual(otherKeys.lookupId, lookupId);
  await assert.rejects(() => openTransfer(other, lookupId, otherKeys.aesKey, blob), /not valid/);
});

test('tampering with the stored ciphertext or swapping the lookup id is detected', async () => {
  const code = newCode();
  const { lookupId, blob } = await sealTransfer(code, EMAIL, SECRET);
  const { aesKey } = await deriveTransferKeys(code, EMAIL);

  const flipped = Buffer.from(blob.ciphertext, 'base64');
  flipped[0] ^= 1;
  await assert.rejects(() => openTransfer(code, lookupId, aesKey, { ...blob, ciphertext: flipped.toString('base64') }), /not valid/);
  const badTag = Buffer.from(blob.tag, 'base64');
  badTag[0] ^= 1;
  await assert.rejects(() => openTransfer(code, lookupId, aesKey, { ...blob, tag: badTag.toString('base64') }), /not valid/);
  // The ciphertext is bound to its lookup id, so it cannot be replayed under another one.
  await assert.rejects(() => openTransfer(code, `${lookupId.slice(0, 42)}A`, aesKey, blob), /not valid/);
});

test('every transfer uses a fresh nonce', async () => {
  const code = newCode();
  const a = await sealTransfer(code, EMAIL, SECRET);
  const b = await sealTransfer(code, EMAIL, SECRET);
  assert.notEqual(a.blob.iv, b.blob.iv);
  assert.notEqual(a.blob.ciphertext, b.blob.ciphertext);
});

test('the same code with a different account name opens nothing', async () => {
  const code = newCode();
  const { lookupId, blob } = await sealTransfer(code, EMAIL, SECRET);
  const bob = await deriveTransferKeys(code, 'bob@anchormail.top');
  assert.notEqual(bob.lookupId, lookupId);
  await assert.rejects(() => openTransfer(code, lookupId, bob.aesKey, blob), /not valid/);
  // "alice" and "ALICE@anchormail.top" are the same account.
  assert.equal((await deriveTransferKeys(code, 'ALICE')).lookupId, lookupId);
  assert.equal(normalizeSyncEmail('x y'), null);
});
