// Moves an account to another device WITHOUT the server ever seeing the account
// key. The sending device makes a short random transfer code, encrypts the
// account key with a key derived from it (PBKDF2 + HKDF -> AES-256-GCM), and uploads only
// that ciphertext under an id derived from the same code. The receiving device
// is given the code by the user, derives the same id and key, downloads the
// ciphertext (which the server hands out once and deletes) and decrypts it
// locally. The code itself is never sent anywhere, so neither the server nor
// anything in front of it can open the transfer.
import authenticatedFetch from './authenticatedFetch.js';

const API_BASE = 'https://anchormail.top';
// Crockford base32: no I, L, O or U, so a code read aloud or typed by hand is hard to get wrong.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
// Transfer codes are letters only (no digits), leaving out I, L, O and U, which
// are easy to misread. 22 letters.
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ';
// A transfer code is 10 letters (XXXXX-XXXXX), about 44.6 bits. On top of that
// the code is stretched with 600,000 rounds of PBKDF2 together with the account
// name (about a fifth of a second per guess), so even someone holding a copy of
// the server's stored transfers would need centuries of GPU time to guess one.
// A transfer also lives for 10 minutes, works once, and the server limits how
// often anyone can try.
const CODE_CHARS = 10;
const CODE_GROUP = 5;
const PBKDF2_ROUNDS = 600000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeBase32(bytes) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function decodeBase32(text) {
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of text) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(bytes);
}

export function formatSyncCode(raw) {
  return `${raw.slice(0, CODE_GROUP)}-${raw.slice(CODE_GROUP)}`;
}

// Uniformly random letters from CODE_ALPHABET. Bytes at or above the largest
// multiple of 22 are thrown away so every letter is equally likely.
export function generateSyncCode() {
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let code = '';
  while (code.length < CODE_CHARS) {
    for (const byte of crypto.getRandomValues(new Uint8Array(CODE_CHARS * 2))) {
      if (byte < limit && code.length < CODE_CHARS) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    }
  }
  return code;
}

// Accepts whatever the user typed or pasted: any case, spaces or dashes.
// Returns the raw 10 letters, or null if it cannot be a transfer code.
export function normalizeSyncCode(input) {
  const cleaned = String(input || '').toUpperCase().replace(/[\s-]/g, '');
  if (cleaned.length !== CODE_CHARS) return null;
  for (const char of cleaned) if (!CODE_ALPHABET.includes(char)) return null;
  return cleaned;
}

function toBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64Url(bytes) {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// The account name is part of the key derivation, so a code only works together
// with the address it was made for. Accepts "name" or "name@anchormail.top".
export function normalizeSyncEmail(input) {
  const name = String(input || '').trim().toLowerCase().replace(/@anchormail\.top$/, '');
  return /^[a-z0-9]{1,64}$/.test(name) ? `${name}@anchormail.top` : null;
}

export async function deriveTransferKeys(rawCode, email) {
  const account = normalizeSyncEmail(email);
  if (!account) throw new Error('Enter the account name or address this code was made for.');
  if (typeof rawCode !== 'string' || rawCode.length !== CODE_CHARS) throw new Error('That sync code is not valid.');
  const password = await crypto.subtle.importKey('raw', textEncoder.encode(rawCode), 'PBKDF2', false, ['deriveBits']);
  const stretched = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: PBKDF2_ROUNDS, salt: textEncoder.encode(`AnchorMail device sync v4
${account}`) },
    password,
    256
  );
  const base = await crypto.subtle.importKey('raw', stretched, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const salt = textEncoder.encode('AnchorMail device sync v4');
  const idBits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: textEncoder.encode('lookup id') }, base, 256);
  const aesKey = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: textEncoder.encode('payload key') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  return { lookupId: toBase64Url(new Uint8Array(idBits)), aesKey };
}

export async function sealTransfer(rawCode, email, secretKey) {
  const { lookupId, aesKey } = await deriveTransferKeys(rawCode, email);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = textEncoder.encode(JSON.stringify({ v: 1, email, secretKey }));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: textEncoder.encode(lookupId), tagLength: 128 },
    aesKey,
    plaintext
  ));
  return {
    lookupId,
    blob: {
      iv: toBase64(iv),
      ciphertext: toBase64(sealed.slice(0, sealed.length - 16)),
      tag: toBase64(sealed.slice(sealed.length - 16))
    }
  };
}

export async function openTransfer(rawCode, lookupId, aesKey, blob) {
  const combined = new Uint8Array([...fromBase64(blob.ciphertext), ...fromBase64(blob.tag)]);
  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(blob.iv), additionalData: textEncoder.encode(lookupId), tagLength: 128 },
      aesKey,
      combined
    );
  } catch {
    throw new Error('That sync code is not valid.');
  }
  const data = JSON.parse(textDecoder.decode(plaintext));
  const email = String(data?.email || '').toLowerCase();
  if (data?.v !== 1 || !/^[a-z0-9]{1,64}@anchormail\.top$/.test(email) || !/^ANCHOR-KEY-[0-9A-F]{64}$/.test(String(data?.secretKey || ''))) {
    throw new Error('The transferred account data is not valid.');
  }
  return { email, secretKey: data.secretKey };
}

// Sending device: returns the formatted code to show the user.
export async function createSyncTransfer(email, secretKey) {
  const rawCode = generateSyncCode();
  const { lookupId, blob } = await sealTransfer(rawCode, email, secretKey);
  const response = await authenticatedFetch(`${API_BASE}/api/account/sync-upload`, {
    method: 'POST',
    body: JSON.stringify({ email, lookupId, blob })
  }, email, secretKey);
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) throw new Error(data.error || `Sync request failed (${response.status})`);
  return { code: formatSyncCode(rawCode), expiresInSeconds: data.expiresIn || 600 };
}

// Receiving device: returns { email, secretKey } to hand to importSyncedAccount.
export async function redeemSyncCode(input, emailInput) {
  const rawCode = normalizeSyncCode(input);
  if (!rawCode) throw new Error('That sync code is not valid. It has 10 letters, like ABCDE-FGHJK.');
  const { lookupId, aesKey } = await deriveTransferKeys(rawCode, emailInput);
  const response = await fetch(`${API_BASE}/api/account/sync-fetch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lookupId })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) throw new Error(data.error || 'The sync code is invalid or has expired.');
  return openTransfer(rawCode, lookupId, aesKey, data.blob);
}
