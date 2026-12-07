import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { LocalNotifications } from '@capacitor/local-notifications';
import { App as CapacitorApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { PushNotifications } from '@capacitor/push-notifications';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { accountForHint, sendPushRegistration } from './pushAccounts.js';

const UPDATE_ORIGIN = 'https://anchormail.top';
const MOBILE_UPDATE_MANIFEST = 'https://anchormail.top/downloads/mobile/latest.json';
const ANDROID_APK_URL = 'https://anchormail.top/api/android';
const E2EE_SPKI_PREFIX = new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00]);
const AUTH_SPKI_PREFIX = new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]);

function bufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBuffer(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function stringToBuffer(str) {
  return new TextEncoder().encode(str);
}

function bufferToString(buf) {
  return new TextDecoder().decode(buf);
}

function getRandomBytes(count) {
  const bytes = new Uint8Array(count);
  crypto.getRandomValues(bytes);
  return bytes;
}

function bytesToHex(bytes) {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256(data) {
  const buf = typeof data === 'string' ? stringToBuffer(data) : data;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
}

// A stable id per (account, install) pair, mirroring the desktop
// equivalent, so the "Devices" settings list can distinguish this phone
// from any other device signed into the same account. Plain metadata (not
// a secret) - plain Preferences storage is fine, no need for SecureStorage.
//
// Keyed by email rather than one id for the whole phone: this phone can
// hold several accounts, and revoking makes this device regenerate its id
// for that one account (see the exported regenerateDeviceId below) so it
// isn't permanently locked out of re-adding it later. A single shared id
// meant regenerating for account A silently changed the id account B
// already knew this same phone by too, making it look like "a new device"
// appeared on B's list and leaving the old entry there as a dead duplicate
// forever. The device NAME stays shared across accounts - there's nothing
// account-specific about the phone's own label.
const deviceIdentityCache = new Map();
const deviceIdentityLoads = new Map();
async function getOrCreateDeviceIdentity(email) {
  const key = String(email || '').toLowerCase().trim();
  if (deviceIdentityCache.has(key)) return deviceIdentityCache.get(key);
  // On a cold launch, several effects (inbox poll, push token registration,
  // active-account sync) each call this within the same tick. Without
  // coalescing, every one of them sees an empty cache and independently
  // reads/writes storage before any of the others finish, so each mints its
  // own random id and they all get registered as separate "devices" - the
  // duplicate-device bug. Sharing one in-flight promise per key means only
  // the first caller actually touches storage; everyone else just awaits it.
  if (deviceIdentityLoads.has(key)) return deviceIdentityLoads.get(key);
  const load = (async () => {
    const [{ value: storedId }, { value: storedName }] = await Promise.all([
      Preferences.get({ key: `device_id_${key}` }),
      Preferences.get({ key: 'device_name' })
    ]);
    const deviceId = storedId || bytesToHex(getRandomBytes(16));
    const deviceName = storedName || 'Android Device';
    if (!storedId || !storedName) {
      await Promise.all([
        Preferences.set({ key: `device_id_${key}`, value: deviceId }),
        Preferences.set({ key: 'device_name', value: deviceName })
      ]);
    }
    const identity = { deviceId, deviceName };
    deviceIdentityCache.set(key, identity);
    return identity;
  })();
  deviceIdentityLoads.set(key, load);
  try {
    return await load;
  } finally {
    deviceIdentityLoads.delete(key);
  }
}

async function sha256Base64(data) {
  const hash = await sha256(data);
  return bufferToBase64(hash);
}

// The .key backup files (used for account recovery after a reinstall - see
// scanDocumentKeys) live in Documents/ExternalStorage, which other apps with
// storage permission can read and which can end up in unencrypted phone
// backups. AES-GCM encrypting them with a random key that itself only ever
// lives in Keystore-backed SecureStorage keeps them unreadable outside this
// app, the same protection now applied to the account list and the desktop
// key file.
// Shared in-flight promise: two callers racing on first use used to each see
// "no key yet", each mint their own, and the second SecureStorage.set
// silently replaced the first - leaving anything already encrypted with the
// first key permanently unreadable.
let fileEncryptionKeyLoad = null;
async function getOrCreateFileEncryptionKey() {
  if (!fileEncryptionKeyLoad) {
    fileEncryptionKeyLoad = (async () => {
      const existing = await SecureStorage.get('file_encryption_key').catch(() => null);
      if (existing) return base64ToBuffer(existing);
      const keyBytes = getRandomBytes(32);
      await SecureStorage.set('file_encryption_key', bufferToBase64(keyBytes));
      return keyBytes;
    })().catch((error) => {
      fileEncryptionKeyLoad = null;
      throw error;
    });
  }
  return fileEncryptionKeyLoad;
}

async function encryptForKeyFile(payloadObj) {
  const keyBytes = await getOrCreateFileEncryptionKey();
  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
  const iv = getRandomBytes(12);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, stringToBuffer(JSON.stringify(payloadObj)));
  return JSON.stringify({ v: 2, iv: bufferToBase64(iv), data: bufferToBase64(ciphertext) });
}

async function decryptKeyFileContent(fileContent) {
  const parsed = JSON.parse(fileContent);
  if (parsed.v !== 2) return parsed; // legacy plaintext .key file
  const keyBytes = await getOrCreateFileEncryptionKey();
  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBuffer(parsed.iv) }, cryptoKey, base64ToBuffer(parsed.data));
  return JSON.parse(bufferToString(plainBuf));
}

// Same migration issue as accounts: app_lock_hash briefly lived in plain
// Preferences before moving to Keystore-backed SecureStorage. Anyone who set
// their PIN before that move has their hash stranded in the old store -
// without this fallback+migration, their correct PIN always reads as wrong.
async function getAppLockHash() {
  let value = null;
  try {
    value = await SecureStorage.get('app_lock_hash');
  } catch {
    value = null;
  }
  if (value) return value;
  const legacy = await Preferences.get({ key: 'app_lock_hash' });
  if (!legacy.value) return null;
  await SecureStorage.set('app_lock_hash', legacy.value);
  await Preferences.remove({ key: 'app_lock_hash' });
  return legacy.value;
}

// Matches desktop's crypto.timingSafeEqual for the same comparison - a
// plain === on hash strings leaks how many leading characters matched
// through response timing (low real-world risk for a local PIN, but
// there's no reason for mobile to be weaker than desktop here).
function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

// Every PIN check (unlock, disable, change) runs through ONE queue, one at a
// time, with the failure counter read fresh each time - otherwise a burst of
// concurrent guesses could all read the same low counter, skip the delay and be
// tried in parallel. Same brute-force throttle as the desktop build: every
// attempt past the third gets an exponentially growing delay (capped at 30s),
// stored in Preferences so it survives a restart, and a 3rd wrong PIN in a row
// signals a forced sign-out. The queue is capped so a flood cannot pile up.
let appLockQueue = Promise.resolve();
let appLockPending = 0;

function runAppLockExclusive(task) {
  if (appLockPending >= 5) return Promise.resolve({ correct: false, shouldLogOut: false, throttled: true });
  appLockPending += 1;
  const run = appLockQueue.then(task, task).finally(() => { appLockPending -= 1; });
  appLockQueue = run.catch(() => {});
  return run;
}

// Must only be called from inside runAppLockExclusive().
async function checkAppLockPin(pin) {
  const value = await getAppLockHash();
  if (!value) return { correct: false, shouldLogOut: false, noPin: true };
  const { value: storedAttempts } = await Preferences.get({ key: 'app_lock_failed_attempts' });
  const failedAttempts = Number(storedAttempts) || 0;
  if (failedAttempts >= 3) {
    const delayMs = Math.min(2 ** (failedAttempts - 2), 30) * 1000;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  const stored = JSON.parse(value);
  const attempt = await hashAppLockPin(String(pin || ''), base64ToBuffer(stored.salt));
  const correct = constantTimeEqual(attempt.hash, stored.hash);
  const newFailedAttempts = correct ? 0 : failedAttempts + 1;
  await Preferences.set({ key: 'app_lock_failed_attempts', value: String(newFailedAttempts) });
  return { correct, shouldLogOut: !correct && newFailedAttempts >= 3 };
}

async function hashAppLockPin(pin, saltBytes) {
  const salt = saltBytes || getRandomBytes(16);
  const keyMaterial = await crypto.subtle.importKey('raw', stringToBuffer(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return { salt: bufferToBase64(salt), hash: bufferToBase64(bits) };
}

async function getE2EESeed(secretKey) {
  const label = stringToBuffer('AnchorMail E2EE identity v1\0');
  const keyBytes = stringToBuffer(secretKey);
  const combined = new Uint8Array(label.length + keyBytes.length);
  combined.set(label, 0);
  combined.set(keyBytes, label.length);
  return await sha256(combined);
}

async function getAuthSeed(secretKey) {
  const label = stringToBuffer('AnchorMail API signing identity v1\0');
  const keyBytes = stringToBuffer(secretKey);
  const combined = new Uint8Array(label.length + keyBytes.length);
  combined.set(label, 0);
  combined.set(keyBytes, label.length);
  return await sha256(combined);
}

async function getE2EEPublicKeyB64(secretKey) {
  const seed = await getE2EESeed(secretKey);
  const rawPub = x25519.getPublicKey(seed);
  const spki = new Uint8Array(E2EE_SPKI_PREFIX.length + rawPub.length);
  spki.set(E2EE_SPKI_PREFIX, 0);
  spki.set(rawPub, E2EE_SPKI_PREFIX.length);
  return bufferToBase64(spki);
}

async function getAuthPublicKeyB64(secretKey) {
  const seed = await getAuthSeed(secretKey);
  const rawPub = ed25519.getPublicKey(seed);
  const spki = new Uint8Array(AUTH_SPKI_PREFIX.length + rawPub.length);
  spki.set(AUTH_SPKI_PREFIX, 0);
  spki.set(rawPub, AUTH_SPKI_PREFIX.length);
  return bufferToBase64(spki);
}

// --- Sender authentication, contact key pinning, signed updates -------------
// These mirror e2ee.mjs / main.js byte for byte (see tests/e2ee.test.mjs, which
// checks the signatures interoperate).
const SECRET_KEY_PATTERN = /^ANCHOR-KEY-[0-9A-F]{64}$/;
// Public half of the offline update-signing key; the private half never leaves
// the publisher's machine (scripts/generate-update-key.mjs).
const UPDATE_SIGNING_PUBLIC_KEY = 'MCowBQYDK2VwAyEAmmcbjD+WbTXLP2pH1L/VwZoK+NbLj41NuB8/P84hWl8=';

function verifyUpdateManifestSignature(kind, manifest) {
  try {
    if (typeof manifest?.signature !== 'string') return false;
    const rawPublicKey = base64ToBuffer(UPDATE_SIGNING_PUBLIC_KEY).subarray(AUTH_SPKI_PREFIX.length);
    const parts = ['AnchorMail update v1', kind, String(manifest.version), String(manifest.url), String(manifest.sha512)];
    if (manifest.sha256) parts.push(String(manifest.sha256));
    return ed25519.verify(base64ToBuffer(manifest.signature), stringToBuffer(parts.join('\n')), rawPublicKey);
  } catch {
    return false;
  }
}

async function envelopeSigningString(envelope, senderEmail, timestamp) {
  const payload = envelope?.payload || {};
  const wrapped = Object.keys(envelope?.wrappedKeys || {}).sort().map((email) => {
    const entry = envelope.wrappedKeys[email] || {};
    return `${email}:${entry.iv}:${entry.ciphertext}:${entry.tag}`;
  });
  return [
    'AnchorMail envelope signature v1',
    String(senderEmail || '').toLowerCase().trim(),
    String(timestamp),
    String(envelope?.ephemeralPublicKey || ''),
    String(envelope?.salt || ''),
    await sha256Base64(`${payload.iv}|${payload.ciphertext}|${payload.tag}`),
    await sha256Base64(wrapped.join('\n'))
  ].join('\n');
}

async function signEnvelope(envelope, senderEmail, secretKey) {
  const signer = String(senderEmail || '').toLowerCase().trim();
  const timestamp = Date.now();
  const authSeed = await getAuthSeed(secretKey);
  const signature = ed25519.sign(stringToBuffer(await envelopeSigningString(envelope, signer, timestamp)), authSeed);
  return { ...envelope, sig: { alg: 'Ed25519', signer, ts: timestamp, value: bufferToBase64(signature) } };
}

// status: 'valid' | 'missing' | 'invalid' | 'signer-mismatch' | 'no-key'
async function verifyEnvelopeSignature(envelope, claimedSender, authPublicKeyB64) {
  const sig = envelope?.sig;
  if (!sig) return 'missing';
  if (sig.alg !== 'Ed25519' || typeof sig.value !== 'string' || !Number.isFinite(Number(sig.ts))) return 'invalid';
  const claimed = String(claimedSender || '').toLowerCase().trim();
  if (String(sig.signer || '').toLowerCase().trim() !== claimed) return 'signer-mismatch';
  if (!authPublicKeyB64) return 'no-key';
  try {
    const spki = base64ToBuffer(authPublicKeyB64);
    if (spki.length !== AUTH_SPKI_PREFIX.length + 32 || !AUTH_SPKI_PREFIX.every((byte, index) => spki[index] === byte)) return 'invalid';
    const message = stringToBuffer(await envelopeSigningString(envelope, claimed, sig.ts));
    return ed25519.verify(base64ToBuffer(sig.value), message, spki.subarray(AUTH_SPKI_PREFIX.length)) ? 'valid' : 'invalid';
  } catch {
    return 'invalid';
  }
}

async function keyFingerprint(spkiB64) {
  const hex = bytesToHex(await sha256(base64ToBuffer(String(spkiB64 || '')))).slice(0, 30);
  return hex.match(/.{5}/g).join(' ');
}

// Trust on first use: the first key seen for a contact is remembered here; a
// different one later blocks sending (and flags signatures) until the user
// confirms. Serialized so two lookups cannot overwrite each other's update.
let keyPinQueue = Promise.resolve();

function checkAndPinContactKey(account, contact, kind, publicKey, accept = false) {
  if (!account || !contact || account === contact || !publicKey) return Promise.resolve({ status: 'match' });
  const run = keyPinQueue.then(async () => {
    let pins = {};
    try {
      const { value } = await Preferences.get({ key: 'key_pins' });
      const parsed = JSON.parse(value || '{}');
      if (parsed && typeof parsed === 'object') pins = parsed;
    } catch {
      pins = {};
    }
    const forAccount = pins[account] && typeof pins[account] === 'object' ? pins[account] : {};
    const entry = forAccount[contact] && typeof forAccount[contact] === 'object' ? forAccount[contact] : {};
    const known = entry[kind];
    if (known === publicKey) return { status: 'match' };
    if (known && !accept) return { status: 'changed', previous: known };
    entry[kind] = publicKey;
    if (!known) entry.firstSeen = entry.firstSeen || new Date().toISOString();
    else entry[`${kind}ChangedAt`] = new Date().toISOString();
    forAccount[contact] = entry;
    pins[account] = forAccount;
    await Preferences.set({ key: 'key_pins', value: JSON.stringify(pins) });
    return { status: known ? 'accepted-change' : 'new' };
  });
  keyPinQueue = run.catch(() => {});
  return run;
}

function extractRawX25519Pub(spkiB64) {
  const bytes = base64ToBuffer(spkiB64);
  if (bytes.length === 44) return bytes.subarray(12);
  if (bytes.length === 32) return bytes;
  throw new Error('Invalid X25519 public key format');
}

async function encryptAesGcm(keyBytes, plaintextBytes, iv = getRandomBytes(12)) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const ciphertextBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    cryptoKey,
    plaintextBytes
  );
  const fullBytes = new Uint8Array(ciphertextBuf);
  const cipherOnly = fullBytes.subarray(0, fullBytes.length - 16);
  const tag = fullBytes.subarray(fullBytes.length - 16);
  return {
    iv: bufferToBase64(iv),
    ciphertext: bufferToBase64(cipherOnly),
    tag: bufferToBase64(tag)
  };
}

async function decryptAesGcm(keyBytes, encrypted) {
  const iv = base64ToBuffer(encrypted.iv);
  const ciphertext = base64ToBuffer(encrypted.ciphertext);
  const tag = base64ToBuffer(encrypted.tag);
  const combined = new Uint8Array(ciphertext.length + tag.length);
  combined.set(ciphertext, 0);
  combined.set(tag, ciphertext.length);

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'AES-GCM' },
    false,
    ['decrypt']
  );

  const decryptedBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    cryptoKey,
    combined
  );
  return new Uint8Array(decryptedBuf);
}

// SECURITY: account secret keys used to live in plain Preferences
// (unencrypted SharedPreferences) - readable by anything with root or a
// storage exploit, and included in unencrypted app-data backups. Moved to
// SecureStorage, which is backed by the Android Keystore (AES-GCM with a
// key that never leaves the Keystore), matching the same fix applied to
// desktop's key file (Electron safeStorage / OS credential store).
async function getStoredDeviceAccounts() {
  // A transient native-bridge hiccup on cold start (plugin not fully
  // attached yet) must not be indistinguishable from "genuinely no accounts
  // saved" - that's what silently drops a real user back to the
  // registration screen ("randomly logged out") even though their key is
  // still safely on disk. Retry a few times before accepting the read.
  const attempts = 3;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      // Some secure-storage implementations throw for a key that was never
      // set, rather than resolving null/undefined like Preferences does -
      // that must NOT be treated as a real read failure (which retries and
      // eventually gives up), or migration below never runs and every
      // existing user looks logged out the moment this shipped.
      let value = null;
      try {
        value = await SecureStorage.get('anchormail_accounts');
      } catch {
        value = null;
      }
      if (value) return JSON.parse(value);
      // Nothing in the new store yet - check the old plaintext Preferences
      // key this used to live in before migrating storage backends. Without
      // this, every existing user would look logged-out after updating,
      // even though their account is still right there.
      const legacy = await Preferences.get({ key: 'anchormail_accounts' });
      if (!legacy.value) return [];
      const accounts = JSON.parse(legacy.value);
      await saveStoredDeviceAccounts(accounts);
      await Preferences.remove({ key: 'anchormail_accounts' });
      return accounts;
    } catch (error) {
      console.warn(`[Device Accounts] Read failed (attempt ${attempt}/${attempts}):`, error.message);
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
  return [];
}

async function saveStoredDeviceAccounts(accounts) {
  await SecureStorage.set('anchormail_accounts', JSON.stringify(accounts));
}

async function scanDocumentKeys() {
  const found = [];
  const candidates = [
    { directory: Directory.Data, path: 'keys' },
    { directory: Directory.Documents, path: '' },
    { directory: Directory.ExternalStorage, path: 'AnchorMail' }
  ];
  for (const source of candidates) {
    let files;
    try {
      files = await Filesystem.readdir({ path: source.path, directory: source.directory });
    } catch {
      continue;
    }
    for (const file of files.files || []) {
      if (!file.name.endsWith('.key')) continue;
      try {
        const filePath = source.path ? `${source.path}/${file.name}` : file.name;
        const res = await Filesystem.readFile({
          path: filePath,
          directory: source.directory,
          encoding: Encoding.UTF8
        });
        const wasLegacyPlaintext = !res.data.trimStart().startsWith('{"v":2');
        const data = await decryptKeyFileContent(res.data);
        // A key file is only accepted if it holds a well-formed key and address:
        // other apps can write to shared storage, so nothing in it is trusted blindly.
        if (data && /^[a-z0-9]{1,64}@anchormail\.top$/i.test(String(data.email || '')) && SECRET_KEY_PATTERN.test(String(data.secretKey || ''))) {
          const email = String(data.email).toLowerCase();
          found.push({
            email,
            username: data.username || email.split('@')[0],
            secretKey: data.secretKey,
            fileName: file.name
          });
          // Same opportunistic upgrade-on-read as desktop's key file: same
          // secret, just re-saved encrypted the moment it's next touched.
          if (wasLegacyPlaintext) {
            try {
              const upgraded = await encryptForKeyFile(data);
              await Filesystem.writeFile({ path: filePath, data: upgraded, directory: source.directory, encoding: Encoding.UTF8 });
            } catch {}
          }
        }
      } catch {}
    }
  }
  return found;
}

async function writeKeyFiles(email, username, secretKey) {
  const fileName = `AnchorMail-${username}.key`;
  const payload = await encryptForKeyFile({
    version: 1,
    email,
    username,
    secretKey,
    createdAt: new Date().toISOString()
  });

  await Filesystem.writeFile({
    path: `keys/${fileName}`,
    data: payload,
    directory: Directory.Data,
    encoding: Encoding.UTF8,
    recursive: true
  });

  let savedPath = `App Storage/${fileName}`;
  try {
    await Filesystem.requestPermissions();
    await Filesystem.writeFile({
      path: fileName,
      data: payload,
      directory: Directory.Documents,
      encoding: Encoding.UTF8
    });
    savedPath = `Documents/${fileName}`;
  } catch (error) {
    console.warn('Public key backup write:', error.message);
  }
  return { fileName, savedPath };
}

async function downloadMobileAttachment(attachment) {
  const rawName = String(attachment?.name || 'attachment');
  const fileName = Array.from(rawName, (character) => {
    return character.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(character) ? '_' : character;
  }).join('').slice(0, 120) || 'attachment';
  const dataUrl = String(attachment?.dataUrl || '');
  const match = /^data:[^;,]{0,127};base64,(.+)$/s.exec(dataUrl);
  if (!match) throw new Error('Attachment data is invalid.');

  await Filesystem.requestPermissions();
  const result = await Filesystem.writeFile({
    path: `AnchorMail/${Date.now()}-${fileName}`,
    data: match[1],
    directory: Directory.Documents,
    recursive: true
  });
  return { success: true, savePath: result.uri };
}

async function deleteKeyFiles(email, username) {
  const candidates = [
    { directory: Directory.Data, path: `keys/AnchorMail-${username}.key` },
    { directory: Directory.Documents, path: `AnchorMail-${username}.key` },
    { directory: Directory.ExternalStorage, path: `AnchorMail/AnchorMail-${username}.key` }
  ];
  for (const target of candidates) {
    try {
      await Filesystem.deleteFile({ path: target.path, directory: target.directory });
    } catch {}
  }
}

async function getDeviceAccountsImpl() {
  const stored = await getStoredDeviceAccounts();
  const fileAccounts = await scanDocumentKeys();
  const byEmail = new Map();
  for (const account of [...stored, ...fileAccounts]) {
    const email = String(account.email || '').toLowerCase().trim();
    if (!/^[a-z0-9]{1,64}@anchormail\.top$/.test(email)) continue;
    if (byEmail.has(email)) continue;
    byEmail.set(email, {
      email,
      username: account.username || email.split('@')[0],
      secretKey: account.secretKey,
      fileName: account.fileName || `AnchorMail-${email.split('@')[0]}.key`
    });
  }
  return [...byEmail.values()];
}

function isNative() {
  return Boolean(window.Capacitor?.isNativePlatform?.());
}

const pendingRegistrationKeys = new Map();

function getPendingRegistrationKey(email) {
  if (pendingRegistrationKeys.has(email)) return pendingRegistrationKeys.get(email);
  try {
    return sessionStorage.getItem(`pending_reg_${email}`) || '';
  } catch {
    return '';
  }
}

function setPendingRegistrationKey(email, secretKey) {
  pendingRegistrationKeys.set(email, secretKey);
  try {
    sessionStorage.setItem(`pending_reg_${email}`, secretKey);
  } catch {}
}

function clearPendingRegistrationKey(email) {
  pendingRegistrationKeys.delete(email);
  try {
    sessionStorage.removeItem(`pending_reg_${email}`);
  } catch {}
}

async function readNotificationPreference() {
  try {
    const { value } = await Preferences.get({ key: 'notifications_enabled' });
    return value === null ? true : value === 'true';
  } catch {
    return false;
  }
}

async function requestNotificationPermission() {
  try {
    if (!isNative()) return true;
    let permission = await LocalNotifications.checkPermissions();
    if (permission.display !== 'granted') {
      permission = await LocalNotifications.requestPermissions();
    }
    const granted = permission.display === 'granted';
    if (!granted) {
      await Preferences.set({ key: 'notifications_enabled', value: 'false' });
    }
    return granted;
  } catch (error) {
    console.warn('[Notification Permission]', error.message);
    return true;
  }
}

async function showMobileNotification(title, body, extra) {
  try {
    if (!isNative() || !(await readNotificationPreference())) return { success: false };
    try {
      await LocalNotifications.createChannel({
        id: 'anchormail-new-mail',
        name: 'New Mail',
        description: 'New AnchorMail message alerts',
        importance: 5,
        visibility: 1,
        lights: true,
        vibration: true,
        sound: 'default'
      });
    } catch (error) {
      console.warn('[Notification Channel]', error.message);
    }
    await LocalNotifications.schedule({
      notifications: [{
        id: (Date.now() % 100000) + Math.floor(Math.random() * 1000),
        title: title || 'New AnchorMail Message',
        body: body || 'You have a new message',
        channelId: 'anchormail-new-mail',
        extra: extra || {}
      }]
    });
    return { success: true };
  } catch (error) {
    console.warn('[Notification Show]', error.message);
    return { success: false, error: error.message };
  }
}

function isNewerVersion(latest, current) {
  const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  const a = semver.exec(String(latest || ''));
  const b = semver.exec(String(current || ''));
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i += 1) {
    if (Number(a[i]) !== Number(b[i])) return Number(a[i]) > Number(b[i]);
  }
  return false;
}

const mobileUpdateListeners = new Set();
let mobileUpdateState = { status: 'idle', version: undefined, message: undefined };

const openEmailListeners = new Set();
let pendingOpenEmail = null;
const appStateListeners = new Set();
const backButtonListeners = new Set();
const pushTokenListeners = new Set();
let currentPushToken = '';

async function setCurrentPushToken(token) {
  currentPushToken = String(token || '');
  if (!currentPushToken) return;
  await Preferences.set({ key: 'fcm_push_token', value: currentPushToken });
  for (const callback of pushTokenListeners) {
    try { callback(currentPushToken); } catch {}
  }
  syncPushRegistrations().catch((error) => console.warn('[Push Register]', error.message));
}

// Every account on the phone gets its own notifications. Remembered per run so
// each account is only registered once; one that fails (its PIN not entered on
// this phone yet) is tried again next time.
const registeredPush = new Set();

async function storedPushToken() {
  if (currentPushToken) return currentPushToken;
  const { value } = await Preferences.get({ key: 'fcm_push_token' });
  currentPushToken = value || '';
  return currentPushToken;
}

async function syncPushRegistrations() {
  if (!isNative() || !(await readNotificationPreference())) return;
  const token = await storedPushToken();
  if (!token) return;
  for (const account of await getDeviceAccountsImpl()) {
    const key = `${String(account.email).toLowerCase()}|${token}`;
    if (registeredPush.has(key)) continue;
    try {
      if (await sendPushRegistration(window.anchorMail.signApiRequest, account, token)) registeredPush.add(key);
    } catch (error) {
      console.warn('[Push Register]', error.message);
    }
  }
}

// Stops notifications for these accounts (turned off, or removed from the phone).
async function removePushRegistrations(accounts) {
  const token = await storedPushToken();
  if (!token) return;
  for (const account of accounts) {
    registeredPush.delete(`${String(account.email).toLowerCase()}|${token}`);
    try {
      await sendPushRegistration(window.anchorMail.signApiRequest, account, token, 'unregister');
    } catch (error) {
      console.warn('[Push Unregister]', error.message);
    }
  }
}

async function registerForPushNotifications() {
  let permission = await PushNotifications.checkPermissions();
  if (permission.receive !== 'granted') permission = await PushNotifications.requestPermissions();
  if (permission.receive === 'granted') await PushNotifications.register();
}

function handleOpenEmail(details) {
  pendingOpenEmail = details;
  for (const callback of openEmailListeners) {
    try {
      callback(details);
    } catch {}
  }
}

async function registerNotificationActionListener() {
  try {
    if (!isNative()) return;
    await LocalNotifications.addListener('localNotificationActionPerformed', (notificationAction) => {
      const data = notificationAction?.notification?.extra || {};
      if (data.email || data.messageId) {
        handleOpenEmail({ email: data.email, messageId: data.messageId });
      }
    });
  } catch (error) {
    console.warn('[Notification Action Listener]', error.message);
  }
}

function setMobileUpdateState(state) {
  mobileUpdateState = { status: 'idle', version: undefined, message: undefined, ...state };
  for (const listener of mobileUpdateListeners) {
    try {      listener(mobileUpdateState);
    } catch (error) {
      console.warn('[Update Status Listener]', error.message);
    }
  }
}

async function checkMobileForUpdate() {
  if (!isNative()) return;
  let manifest = null;
  try {
    const response = await fetch(`${MOBILE_UPDATE_MANIFEST}?t=${Date.now()}`, { cache: 'no-store' });
    if (response.ok) manifest = await response.json();
  } catch (error) {
    console.warn('[Mobile Update Check]', error.message);
  }
  if (!manifest?.version || !manifest?.url) {
    setMobileUpdateState({ status: 'idle' });
    return;
  }
  try {
    const current = await CapacitorUpdater.current();
    const currentVersion = current?.bundle?.version || current?.native || '';
    // The installed APK already contains the latest code, so there is nothing to
    // download even if a stale live bundle is still stored on the device.
    if (!isNewerVersion(manifest.version, current?.native || '')) {
      setMobileUpdateState({ status: 'idle' });
      return;
    }
    if (!isNewerVersion(manifest.version, currentVersion)) {
      setMobileUpdateState({ status: 'idle' });
      return;
    }
    // The manifest comes from the same server as the bundle, so it is only
    // trusted if it carries a signature from the offline update key. The
    // plugin is also handed the signed SHA-256 so it rejects any other file,
    // and the URL is pinned to our own downloads path.
    const bundleUrl = new URL(String(manifest.url));
    if (!verifyUpdateManifestSignature('web-bundle', manifest)
      || !/^[0-9a-f]{64}$/.test(String(manifest.sha256 || ''))
      || bundleUrl.origin !== UPDATE_ORIGIN
      || bundleUrl.pathname !== `/downloads/mobile/anchor-mail-mobile-${manifest.version}.zip`
      || bundleUrl.search || bundleUrl.hash) {
      console.warn('[Mobile Update Check] Rejected an update manifest that is not signed by the update key.');
      setMobileUpdateState({ status: 'idle' });
      return;
    }
    setMobileUpdateState({ status: 'downloading', version: manifest.version });
    const bundle = await CapacitorUpdater.download({ url: bundleUrl.href, version: manifest.version, checksum: manifest.sha256 });
    if (!bundle?.id) {
      setMobileUpdateState({ status: 'idle' });
      return;
    }
    await CapacitorUpdater.set({ id: bundle.id });
    setMobileUpdateState({
      status: 'ready',
      version: manifest.version,
      message: 'Update downloaded. Restarting to apply it.'
    });
    // Matches the desktop auto-install behavior: no button, just a short
    // grace period so the "ready" toast is visible before it applies.
    setTimeout(() => applyMobileUpdateNow(), 5000);
  } catch (error) {
    console.warn('[Mobile Update Apply]', error.message);
    setMobileUpdateState({ status: 'error', message: error.message });
  }
}

async function applyMobileUpdateNow() {
  try {
    if (!isNative()) return;
    await CapacitorUpdater.reload();
  } catch (error) {
    console.warn('[Mobile Update Reload]', error.message);
  }
}

export function initMobileBridge() {
  if (window.anchorMail) {
    console.log('AnchorMail Desktop Electron API active');
    return;
  }

  console.log('Initializing AnchorMail Mobile & Web Native Bridge');

  window.anchorMail = {
    getE2EEPublicKey: async (secretKey) => {
      try {
        const pub = await getE2EEPublicKeyB64(secretKey);
        return { success: true, publicKey: pub };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    prepareRegistration: async (usernameInput) => {
      try {
        const username = String(usernameInput || '').trim().toLowerCase();
        if (!/^[a-z0-9]{3,32}$/.test(username)) throw new Error('Username must be 3-32 lowercase letters or numbers.');
        const email = `${username}@anchormail.top`;
        const randomBytes = getRandomBytes(32);
        const secretKey = `ANCHOR-KEY-${bytesToHex(randomBytes).toUpperCase()}`;

        const e2eePub = await getE2EEPublicKeyB64(secretKey);
        const authPub = await getAuthPublicKeyB64(secretKey);

        setPendingRegistrationKey(email, secretKey);

        return {
          success: true,
          email,
          encryptionPublicKey: e2eePub,
          authPublicKey: authPub
        };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    completeRegistration: async (request) => {
      try {
        const email = String(request?.email || '').trim().toLowerCase();
        const username = String(request?.username || '').trim().toLowerCase();
        const secretKey = getPendingRegistrationKey(email);
        if (!secretKey) throw new Error('Registration identity expired. Please register again.');

        const challengeRes = await fetch(`${UPDATE_ORIGIN}/api/user/register-challenge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email,
            username,
            encryptionPublicKey: request.encryptionPublicKey,
            authPublicKey: request.authPublicKey
          })
        });
        const challenge = await challengeRes.json().catch(() => ({}));
        if (!challengeRes.ok || !challenge.success) throw new Error(challenge.error || 'Could not start secure registration.');

        const proofText = [
          'AnchorMail registration v2',
          challenge.challengeId,
          challenge.nonce,
          email,
          request.encryptionPublicKey,
          request.authPublicKey
        ].join('\n');

        const authSeed = await getAuthSeed(secretKey);
        const proofBuf = ed25519.sign(stringToBuffer(proofText), authSeed);
        const proof = bufferToBase64(proofBuf);

        const regRes = await fetch(`${UPDATE_ORIGIN}/api/user/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email,
            username,
            challengeId: challenge.challengeId,
            encryptionPublicKey: request.encryptionPublicKey,
            authPublicKey: request.authPublicKey,
            proof
          })
        });
        const result = await regRes.json().catch(() => ({}));
        if (!regRes.ok || !result.success) {
          throw new Error(result.error || `Registration failed (${regRes.status})`);
        }

        clearPendingRegistrationKey(email);

        return result;
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    signApiRequest: async (request) => {
      try {
        const { method, path, body, email, secretKey } = request;
        const timestamp = String(Date.now());
        const nonce = bytesToHex(getRandomBytes(16));
        const bodyHash = await sha256Base64(body || '');

        const canonical = `${String(method).toUpperCase()}\n${path}\n${timestamp}\n${nonce}\n${bodyHash}`;
        const authSeed = await getAuthSeed(secretKey);
        const sigBuf = ed25519.sign(stringToBuffer(canonical), authSeed);
        const signature = bufferToBase64(sigBuf);
        const { deviceId, deviceName } = await getOrCreateDeviceIdentity(email);

        return {
          success: true,
          headers: {
            'X-Anchor-Email': email,
            'X-Anchor-Timestamp': timestamp,
            'X-Anchor-Nonce': nonce,
            'X-Anchor-Body-SHA256': bodyHash,
            'X-Anchor-Signature': signature,
            'X-Anchor-Device-Id': deviceId,
            'X-Anchor-Device-Name': deviceName,
            'X-Anchor-Device-Platform': 'android'
          }
        };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    encryptE2EEMessage: async (request) => {
      try {
        const senderEmail = String(request.senderEmail || '').trim().toLowerCase();
        const recipientEmail = String(request.recipientEmail || '').trim().toLowerCase();
        const recipientPublicKey = String(request.recipientPublicKey || '');

        // Trust on first use: never silently encrypt to a key that differs
        // from the one this device first saw for this contact.
        const pin = await checkAndPinContactKey(senderEmail, recipientEmail, 'enc', recipientPublicKey, Boolean(request.acceptKeyChange));
        if (pin.status === 'changed') {
          return {
            success: false,
            code: 'KEY_CHANGED',
            contact: recipientEmail,
            previousFingerprint: await keyFingerprint(pin.previous),
            newFingerprint: await keyFingerprint(recipientPublicKey),
            error: `The encryption key for ${recipientEmail} has changed since you last wrote to them. This can happen if they recreated their account - or if someone is intercepting your mail. Confirm the new key only if you trust it.`
          };
        }

        const senderPubB64 = await getE2EEPublicKeyB64(request.secretKey);

        const ephemeralSeed = getRandomBytes(32);
        const ephemeralRawPub = x25519.getPublicKey(ephemeralSeed);
        const ephemeralSpki = new Uint8Array(E2EE_SPKI_PREFIX.length + ephemeralRawPub.length);
        ephemeralSpki.set(E2EE_SPKI_PREFIX, 0);
        ephemeralSpki.set(ephemeralRawPub, E2EE_SPKI_PREFIX.length);
        const ephemeralPubB64 = bufferToBase64(ephemeralSpki);

        const salt = getRandomBytes(32);
        const contentKey = getRandomBytes(32);
        const payloadBytes = stringToBuffer(JSON.stringify(request.payload));
        const payloadEncrypted = await encryptAesGcm(contentKey, payloadBytes);

        const wrappedKeys = {};

        for (const [targetEmail, targetPubB64] of [[senderEmail, senderPubB64], [recipientEmail, recipientPublicKey]]) {
          const targetRawPub = extractRawX25519Pub(targetPubB64);
          const sharedSecret = x25519.getSharedSecret(ephemeralSeed, targetRawPub);

          const hkdfKey = await crypto.subtle.importKey(
            'raw',
            sharedSecret,
            { name: 'HKDF' },
            false,
            ['deriveKey']
          );

          const info = stringToBuffer(`AnchorMail E2EE wrap v1\0${targetEmail}`);

          const wrappingKey = await crypto.subtle.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt, info },
            hkdfKey,
            { name: 'AES-GCM', length: 256 },
            true,
            ['encrypt']
          );

          const exportedWrapRaw = new Uint8Array(await crypto.subtle.exportKey('raw', wrappingKey));
          wrappedKeys[targetEmail] = await encryptAesGcm(exportedWrapRaw, contentKey);
        }

        // Signed with the sender's own Ed25519 key so recipients and the server
        // can tell this really came from the sender and was not altered.
        const envelope = await signEnvelope({
          version: 1,
          algorithm: 'X25519+HKDF-SHA256+AES-256-GCM',
          bodyLength: String(request.payload?.body || '').length,
          ephemeralPublicKey: ephemeralPubB64,
          salt: bufferToBase64(salt),
          payload: payloadEncrypted,
          wrappedKeys
        }, senderEmail, request.secretKey);
        return { success: true, envelope };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    decryptE2EEMessage: async (request) => {
      try {
        const email = String(request.email || '').trim().toLowerCase();
        const envelope = request.envelope;
        if (!envelope || envelope.version !== 1 || !envelope.wrappedKeys?.[email]) {
          throw new Error('Envelope cannot be decrypted for this recipient.');
        }

        const recipientSeed = await getE2EESeed(request.secretKey);
        const ephemeralRawPub = extractRawX25519Pub(envelope.ephemeralPublicKey);
        const sharedSecret = x25519.getSharedSecret(recipientSeed, ephemeralRawPub);

        const hkdfKey = await crypto.subtle.importKey(
          'raw',
          sharedSecret,
          { name: 'HKDF' },
          false,
          ['deriveKey']
        );

        const salt = base64ToBuffer(envelope.salt);
        const info = stringToBuffer(`AnchorMail E2EE wrap v1\0${email}`);

        const wrappingKey = await crypto.subtle.deriveKey(
          { name: 'HKDF', hash: 'SHA-256', salt, info },
          hkdfKey,
          { name: 'AES-GCM', length: 256 },
          true,
          ['encrypt']
        );

        const exportedWrapRaw = new Uint8Array(await crypto.subtle.exportKey('raw', wrappingKey));
        const contentKey = await decryptAesGcm(exportedWrapRaw, envelope.wrappedKeys[email]);
        const payloadBytes = await decryptAesGcm(contentKey, envelope.payload);
        const payload = JSON.parse(bufferToString(payloadBytes));

        // Who really sent this? Mail sealed on the sender's device carries a
        // signature; mail encrypted by the server on arrival (from outside
        // AnchorMail) has none. A forged "from" can never produce a valid one.
        const claimedSender = String(request.senderEmail || '').trim().toLowerCase();
        let signatureStatus = 'missing';
        let signerKey = '';
        if (claimedSender) {
          signerKey = claimedSender === email
            ? await getAuthPublicKeyB64(request.secretKey)
            : String(request.senderAuthPublicKey || '');
          signatureStatus = await verifyEnvelopeSignature(envelope, claimedSender, signerKey);
          if (signatureStatus === 'valid') {
            const pin = await checkAndPinContactKey(email, claimedSender, 'auth', signerKey);
            if (pin.status === 'changed') signatureStatus = 'key-changed';
          }
        }
        return {
          success: true,
          payload,
          signature: {
            status: signatureStatus,
            signer: claimedSender,
            keyFingerprint: signerKey ? await keyFingerprint(signerKey) : '',
            signerKey
          }
        };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    trustContactKey: async (request) => {
      try {
        const account = String(request?.account || '').trim().toLowerCase();
        const contact = String(request?.contact || '').trim().toLowerCase();
        const kind = request?.kind === 'enc' ? 'enc' : 'auth';
        const publicKey = String(request?.publicKey || '');
        if (!/^[a-z0-9]{1,64}@anchormail\.top$/.test(account) || !/^[a-z0-9]{1,64}@anchormail\.top$/.test(contact)) {
          throw new Error('A valid AnchorMail address is required.');
        }
        if (!publicKey || publicKey.length > 1000) throw new Error('A public key is required.');
        await checkAndPinContactKey(account, contact, kind, publicKey, true);
        return { success: true };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    completeAuthChallenge: async (request) => {
      try {
        const email = String(request.email || '').trim().toLowerCase();
        const challenge = request.challenge;
        if (!challenge?.ephemeralPublicKey || !challenge?.salt || !challenge?.encryptedToken) {
          throw new Error('Invalid authentication challenge.');
        }

        const e2eeSeed = await getE2EESeed(request.secretKey);
        const ephemeralRawPub = extractRawX25519Pub(challenge.ephemeralPublicKey);
        const sharedSecret = x25519.getSharedSecret(e2eeSeed, ephemeralRawPub);

        const hkdfKey = await crypto.subtle.importKey(
          'raw',
          sharedSecret,
          { name: 'HKDF' },
          false,
          ['deriveKey']
        );

        const salt = base64ToBuffer(challenge.salt);
        const info = stringToBuffer(`AnchorMail auth enrollment v1\0${email}`);

        const challengeSharingKey = await crypto.subtle.deriveKey(
          { name: 'HKDF', hash: 'SHA-256', salt, info },
          hkdfKey,
          { name: 'AES-GCM', length: 256 },
          true,
          ['encrypt', 'decrypt']
        );

        const exportedChallengeRaw = new Uint8Array(await crypto.subtle.exportKey('raw', challengeSharingKey));
        const tokenBytes = await decryptAesGcm(exportedChallengeRaw, challenge.encryptedToken);
        const token = bufferToString(tokenBytes);
        const publicKey = await getAuthPublicKeyB64(request.secretKey);

        return { success: true, token, publicKey };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    getDeviceAccounts: async () => {
      try {
        const accounts = await getDeviceAccountsImpl();
        return { success: true, accounts };
      } catch (err) {
        return { success: false, error: err.message, accounts: [] };
      }
    },

    scanForKey: async (targetEmail) => {
      try {
        const cleanEmail = String(targetEmail || '').trim().toLowerCase();
        const accounts = await getDeviceAccountsImpl();
        const foundAcc = accounts.find(a => a.email.toLowerCase() === cleanEmail);
        if (foundAcc) {
          return {
            found: true,
            path: `Mobile Device Storage (${foundAcc.fileName || 'Preferences'})`,
            key: foundAcc.secretKey,
            user: { email: foundAcc.email, username: foundAcc.username || foundAcc.email.split('@')[0] }
          };
        }
        return { found: false };
      } catch (err) {
        return { found: false, error: err.message };
      }
    },

    registerAccount: async (userData) => {
      try {
        const input = String(typeof userData === 'string' ? userData : userData?.username || '').trim().toLowerCase();
        const username = input.split('@')[0];
        if (!/^[a-z0-9]{3,32}$/.test(username)) throw new Error('Username must be 3-32 lowercase letters or numbers.');
        const email = `${username}@anchormail.top`;

        const secretKey = getPendingRegistrationKey(email);
        if (!secretKey) throw new Error('Registration identity expired. Please register again.');

        // Same 5-accounts-per-device cap as desktop's register-account -
        // mobile never enforced this at all, so a phone could hold an
        // unbounded number of accounts.
        // Merged view (Keystore list + recovered key files), not the
        // Keystore list alone: a single failed Keystore read returns [] and
        // saving "[] + this account" below would otherwise drop every other
        // saved account from the list, and file-only accounts never counted
        // toward the cap.
        const priorAccounts = await getDeviceAccountsImpl();
        if (priorAccounts.length >= 5 && !priorAccounts.some(a => a.email.toLowerCase() === email)) {
          return { success: false, limitReached: true, error: 'This device has reached the max mails (5/5 accounts).' };
        }

        const { fileName, savedPath } = await writeKeyFiles(email, username, secretKey);

        const existing = priorAccounts.filter(a => a.email.toLowerCase() !== email);
        existing.push({ email, username, secretKey, fileName });
        await saveStoredDeviceAccounts(existing);

        return {
          success: true,
          path: savedPath,
          key: secretKey,
          user: { username, email }
        };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    importSyncedAccount: async (request) => {
      try {
        const email = String(request?.email || '').trim().toLowerCase();
        const secretKey = String(request?.secretKey || '').trim();
        if (!email || !/^[a-z0-9]{1,64}@anchormail\.top$/.test(email)) throw new Error('Invalid AnchorMail address.');
        if (!SECRET_KEY_PATTERN.test(secretKey)) throw new Error('Invalid account key.');

        // Same 5-accounts-per-device cap as registerAccount above - this path
        // (syncing an already-existing account via its 6-digit code) used to
        // skip the check entirely.
        // Merged view for the same reason as registerAccount above.
        const priorAccounts = await getDeviceAccountsImpl();
        if (priorAccounts.length >= 5 && !priorAccounts.some(a => a.email.toLowerCase() === email)) {
          return { success: false, limitReached: true, error: 'This device has reached the max mails (5/5 accounts).' };
        }

        const username = email.split('@')[0];
        const { fileName, savedPath } = await writeKeyFiles(email, username, secretKey);

        const existing = priorAccounts.filter(a => a.email.toLowerCase() !== email);
        existing.push({ email, username, secretKey, fileName });
        await saveStoredDeviceAccounts(existing);

        return {
          success: true,
          path: savedPath,
          key: secretKey,
          user: { username, email }
        };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    findAccountKey: async (targetEmail) => {
      try {
        const email = String(targetEmail || '').trim().toLowerCase();
        const accounts = await getDeviceAccountsImpl();
        const match = accounts.find(a => a.email.toLowerCase() === email);
        if (match) {
          return {
            found: true,
            path: `Mobile Device Storage (${match.fileName})`,
            key: match.secretKey,
            user: { email: match.email, username: match.username }
          };
        }
        return { found: false };
      } catch (err) {
        return { found: false, error: err.message };
      }
    },

    removeLocalAccount: async (emailInput, expectedSecretKey) => {
      try {
        const email = String(emailInput || '').trim().toLowerCase();
        // Merged view: an account recovered only from a key file (e.g. after
        // a reinstall) is not in the Keystore list, so looking only there
        // meant it was never found, never deleted, and came straight back.
        const accounts = await getDeviceAccountsImpl();
        const target = accounts.find(a => a.email.toLowerCase() === email);
        if (!target) return { success: true };
        if (expectedSecretKey && target.secretKey !== expectedSecretKey) return { success: true };
        await removePushRegistrations([target]);
        await saveStoredDeviceAccounts(accounts.filter(a => a.email.toLowerCase() !== email));
        await deleteKeyFiles(email, target.username || email.split('@')[0]);
        return { success: true };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    terminateMail: async (request) => {
      try {
        const email = String(request?.email || '').trim().toLowerCase();
        // Merged view, and always sweep the default key-file name too, so a
        // terminated account whose only copy is a recovered key file is
        // actually gone instead of reappearing on the next launch.
        const accounts = await getDeviceAccountsImpl();
        const remaining = accounts.filter(a => a.email.toLowerCase() !== email);
        await removePushRegistrations(accounts.filter(a => a.email.toLowerCase() === email));
        await saveStoredDeviceAccounts(remaining);

        const usernames = new Set([email.split('@')[0]]);
        for (const account of accounts) {
          if (account.email.toLowerCase() === email && account.username) usernames.add(account.username);
        }
        for (const username of usernames) {
          await deleteKeyFiles(email, username);
        }
        return { success: true };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    getPreferences: async () => ({ notificationsEnabled: await readNotificationPreference() }),
    getDeviceInfo: async (email) => ({ ...(await getOrCreateDeviceIdentity(email)), platform: 'android' }),
    // See main.js's regenerate-device-id for why this exists: without it, a
    // device revoked from one account could never re-authenticate to it.
    // Scoped to just this email so other accounts on the same phone keep
    // the id they already know this device by.
    regenerateDeviceId: async (email) => {
      const key = String(email || '').toLowerCase().trim();
      await Preferences.remove({ key: `device_id_${key}` });
      deviceIdentityCache.delete(key);
      return { ...(await getOrCreateDeviceIdentity(key)), platform: 'android' };
    },
    setNotificationsEnabled: async (enabled) => {
      const wanted = Boolean(enabled);
      await Preferences.set({ key: 'notifications_enabled', value: String(wanted) });
      const granted = wanted ? await requestNotificationPermission() : true;
      if (wanted && granted) syncPushRegistrations().catch((error) => console.warn('[Push Register]', error.message));
      if (!wanted) await removePushRegistrations(await getDeviceAccountsImpl()).catch(() => {});
      return { success: true, notificationsEnabled: granted && wanted };
    },
    syncPushRegistrations: async () => syncPushRegistrations(),
    showNewMailNotification: async (details) => {
      // The server's push already announces this mail, so a second alert from
      // the app itself would double it. The app only raises its own for an
      // account that has no working push (no Google services, or the
      // registration failed).
      const pushKey = `${String(details?.email || '').toLowerCase()}|${currentPushToken}`;
      if (currentPushToken && registeredPush.has(pushKey)) return { success: true, coveredByPush: true };
      return showMobileNotification(
        details?.title,
        details?.body || details?.snippet,
        { email: details?.email, messageId: details?.messageId }
      );
    },
    // Was a no-op; now actually exits so the App Lock 3-strikes logout (see
    // verifyAppLockPin above) has a real effect on Android too, not just
    // desktop - Android has no equivalent of "sign the current session out"
    // short of terminating the app itself.
    quitApplication: async () => { CapacitorApp.exitApp(); },
    openKeyDirectory: async () => {},
    downloadAttachment: async (attachment) => {
      try {
        return await downloadMobileAttachment(attachment);
      } catch (error) {
        return { success: false, error: error.message };
      }
    },
    getUpdateStatus: async () => mobileUpdateState,
    getAppVersion: async () => {
      try {
        const current = await CapacitorUpdater.current();
        return current?.bundle?.version || current?.native || 'unknown';
      } catch {
        return 'unknown';
      }
    },
    // getAppVersion already reports the active bundle version on mobile (not
    // the native APK version), so there's no separate "content" concept to
    // expose here - this just mirrors it so SettingsView's divergence check
    // (desktop can genuinely differ via live-reload) is a no-op on mobile.
    getContentVersion: async () => {
      try {
        const current = await CapacitorUpdater.current();
        return current?.bundle?.version || current?.native || 'unknown';
      } catch {
        return 'unknown';
      }
    },
    getAppLockStatus: async () => {
      // This is what decides whether the lock screen shows at launch and on
      // resume, so one transient native-bridge hiccup (common on cold start)
      // must not read as "App Lock is off" and let the app open with no PIN.
      // Retry a few times before giving up on the answer.
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const [enabled, onMinimize, onBackground] = await Promise.all([
            Preferences.get({ key: 'app_lock_enabled' }),
            Preferences.get({ key: 'app_lock_on_minimize' }),
            Preferences.get({ key: 'app_lock_on_background' })
          ]);
          return {
            enabled: enabled.value === 'true',
            onMinimize: onMinimize.value !== 'false',
            onBackground: onBackground.value !== 'false'
          };
        } catch (error) {
          console.warn(`[App Lock Status] Read failed (attempt ${attempt}/3):`, error.message);
          if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
        }
      }
      return { enabled: false, onMinimize: true, onBackground: true };
    },
    setAppLockOptions: async (options) => {
      if (options?.onMinimize !== undefined) {
        await Preferences.set({ key: 'app_lock_on_minimize', value: String(Boolean(options.onMinimize)) });
      }
      if (options?.onBackground !== undefined) {
        await Preferences.set({ key: 'app_lock_on_background', value: String(Boolean(options.onBackground)) });
      }
      const [onMinimize, onBackground] = await Promise.all([
        Preferences.get({ key: 'app_lock_on_minimize' }),
        Preferences.get({ key: 'app_lock_on_background' })
      ]);
      return { onMinimize: onMinimize.value !== 'false', onBackground: onBackground.value !== 'false' };
    },
    setAppLockPin: async (pin, currentPin) => {
      if (typeof pin !== 'string' || pin.length < 4 || pin.length > 9) {
        throw new Error('The PIN must be 4-9 characters.');
      }
      // Replacing an existing PIN requires proving the current one.
      if (await getAppLockHash().catch(() => null)) {
        const result = await runAppLockExclusive(() => checkAppLockPin(currentPin));
        if (!result.correct) throw new Error('The current PIN is incorrect.');
      }
      const hashed = await hashAppLockPin(pin);
      await SecureStorage.set('app_lock_hash', JSON.stringify(hashed));
      await Preferences.set({ key: 'app_lock_enabled', value: 'true' });
      await Preferences.set({ key: 'app_lock_failed_attempts', value: '0' });
      return { enabled: true };
    },
    verifyAppLockPin: async (pin) => {
      try {
        const result = await runAppLockExclusive(() => checkAppLockPin(pin));
        return { correct: result.correct, shouldLogOut: result.shouldLogOut };
      } catch {
        return { correct: false, shouldLogOut: false };
      }
    },
    clearAppLock: async (pin) => {
      if (await getAppLockHash().catch(() => null)) {
        const result = await runAppLockExclusive(() => checkAppLockPin(pin));
        if (!result.correct) throw new Error('Incorrect PIN.');
      }
      await Preferences.set({ key: 'app_lock_enabled', value: 'false' });
      await SecureStorage.remove('app_lock_hash').catch(() => {});
      return { enabled: false };
    },
    checkForUpdates: async () => {
      await checkMobileForUpdate();
      return mobileUpdateState;
    },
    retryUpdate: async () => {
      await checkMobileForUpdate();
    },
    downloadAndroidUpdate: async () => {
      await Browser.open({ url: ANDROID_APK_URL });
    },
    installUpdate: async () => {
      await applyMobileUpdateNow();
    },
    openExternal: async (url) => {
      const parsed = new URL(String(url || ''));
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP and HTTPS links may be opened.');
      return Browser.open({ url: parsed.href });
    },
    onOpenEmail: (callback) => {
      openEmailListeners.add(callback);
      if (pendingOpenEmail) {
        try {
          callback(pendingOpenEmail);
        } catch {}
        pendingOpenEmail = null;
      }
      return () => openEmailListeners.delete(callback);
    },
    onOpenSection: () => () => {},
    onAppStateChange: (callback) => {
      appStateListeners.add(callback);
      return () => appStateListeners.delete(callback);
    },
    setActiveAccount: async () => ({ success: true }),
    onBackButton: (callback) => {
      backButtonListeners.add(callback);
      return () => backButtonListeners.delete(callback);
    },
    minimizeApplication: async () => CapacitorApp.minimizeApp(),
    getPushToken: async () => {
      if (currentPushToken) return currentPushToken;
      const { value } = await Preferences.get({ key: 'fcm_push_token' });
      currentPushToken = value || '';
      return currentPushToken;
    },
    onPushToken: (callback) => {
      pushTokenListeners.add(callback);
      if (currentPushToken) callback(currentPushToken);
      return () => pushTokenListeners.delete(callback);
    },
    onUpdateStatus: (callback) => {
      mobileUpdateListeners.add(callback);
      return () => mobileUpdateListeners.delete(callback);
    },
    isMobile: true
  };

  if (isNative()) {
    CapacitorUpdater.notifyAppReady().catch(() => {});
    // Scheduled independently of notification setup below: a Preferences
    // API failure there must never silently prevent update checks from
    // ever running.
    setTimeout(() => checkMobileForUpdate(), 4000);
    setInterval(() => checkMobileForUpdate(), 30 * 60 * 1000);
    (async () => {
      try {
        await LocalNotifications.createChannel({
          id: 'anchormail-new-mail',
          name: 'New Mail',
          description: 'New AnchorMail message alerts',
          importance: 5,
          visibility: 1,
          lights: true,
          vibration: true,
          sound: 'default'
        });
      } catch (error) {
        console.warn('[Notification Channel Init]', error.message);
      }
      try {
        if (await readNotificationPreference()) {
          requestNotificationPermission().catch(() => {});
        }
      } catch (error) {
        console.warn('[Notification Preference Read]', error.message);
      }
      registerNotificationActionListener().catch(() => {});
      (async () => {
        await PushNotifications.addListener('registration', ({ value }) => {
          setCurrentPushToken(value).catch((error) => console.warn('[Push Token Save]', error.message));
        });
        await PushNotifications.addListener('registrationError', (error) => {
          console.warn('[Push Registration]', error?.error || 'Registration failed');
        });
        await PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
          const data = notification?.data || {};
          // The notification says which account it is for; open that one.
          getDeviceAccountsImpl()
            .then((accounts) => accountForHint(accounts, data.account))
            .catch(() => '')
            .then((email) => handleOpenEmail({ email, messageId: data.messageId }));
        });
        await registerForPushNotifications();
      })().catch((error) => console.warn('[Push Setup]', error.message));
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) registerForPushNotifications().catch((error) => console.warn('[Push Resume]', error.message));
        for (const callback of appStateListeners) {
          try {
            callback(Boolean(isActive));
          } catch {}
        }
      }).catch((error) => console.warn('[App State Listener]', error.message));
      CapacitorApp.addListener('backButton', () => {
        for (const callback of backButtonListeners) {
          try { callback(); } catch {}
        }
      }).catch((error) => console.warn('[Back Button Listener]', error.message));
    })();
  }
}
