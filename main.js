import { app, BrowserWindow, ipcMain, shell, dialog, screen, powerMonitor, Notification, Tray, Menu, safeStorage, session, net } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import { fileURLToPath, pathToFileURL } from 'url';
import updaterPackage from 'electron-updater';
import unzipper from 'unzipper';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {
  isValidSecretKey, signEnvelope, verifyEnvelopeSignature, keyFingerprint, verifyUpdateSignature
} from './e2ee.mjs';

const { autoUpdater } = updaterPackage;
const execFileAsync = promisify(execFile);
const UPDATE_ORIGIN = 'https://anchormail.top';

// Some routers and providers fail to resolve .top domains at all, which showed
// up as "fetch failed". Names are therefore looked up over encrypted DNS first
// (set in whenReady), falling back to the computer's own DNS. Requests must go
// through Electron's network stack for that to apply - Node's global fetch
// only ever uses the computer's DNS. The network allowlist below still limits
// the app to AnchorMail, so these are the only names ever looked up.
const SECURE_DNS_SERVERS = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'];

async function appFetch(url, init) {
  try {
    return await net.fetch(url, init);
  } catch (error) {
    if (!/net::ERR_(NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|INTERNET_DISCONNECTED|CONNECTION_|NETWORK_)/.test(String(error?.message))) throw error;
    throw new Error(`Could not reach AnchorMail. Check your internet connection, or set your DNS to 1.1.1.1 (${error.message}).`, { cause: error });
  }
}
// Public half of the offline update-signing key (private half lives only on the
// publisher's machine, see scripts/generate-update-key.mjs). Every live-update
// and native-update manifest must verify against this, so a compromised server
// cannot push code to installed apps.
const UPDATE_SIGNING_PUBLIC_KEY = 'MCowBQYDK2VwAyEAmmcbjD+WbTXLP2pH1L/VwZoK+NbLj41NuB8/P84hWl8=';
// Live web-content updates (see checkWebBundleUpdate) reuse the same
// dist/-only bundle the mobile app hot-patches with — same content, no
// native/main-process code, safe to swap into a running window without
// restarting the app.
const WEB_BUNDLE_MANIFEST_URL = `${UPDATE_ORIGIN}/downloads/mobile/latest.json`;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const USERNAME_PATTERN = /^[A-Za-z0-9]{1,64}$/;
const EMAIL_PATTERN = /^[A-Za-z0-9]{1,64}@anchormail\.top$/i;
const pendingRegistrations = new Map();
let hardwareUUID;

function getPreferencesPath() {
  return path.join(app.getPath('userData'), 'preferences.json');
}

function getPreferences() {
  try {
    return {
      notificationsEnabled: true,
      trayNoticeDismissed: false,
      defaultAccountEmail: '',
      appLockEnabled: false,
      appLockHash: null,
      appLockOnMinimize: true,
      appLockOnBackground: true,
      appLockFailedAttempts: 0,
      deviceIds: {},
      deviceName: null,
      ...JSON.parse(fs.readFileSync(getPreferencesPath(), 'utf8'))
    };
  } catch {
    return {
      notificationsEnabled: true,
      trayNoticeDismissed: false,
      defaultAccountEmail: '',
      appLockEnabled: false,
      appLockHash: null,
      appLockOnMinimize: true,
      appLockOnBackground: true,
      appLockFailedAttempts: 0,
      deviceIds: {},
      deviceName: null
    };
  }
}

function savePreferences(preferences) {
  const preferencesPath = getPreferencesPath();
  const temporaryPath = `${preferencesPath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(preferences, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporaryPath, preferencesPath);
}

// A stable id per (account, installation) pair so the server's device list
// (see the "Devices" settings card) can tell this machine apart from any
// other one signed into the same account, and so a remote "sign out this
// device" can target it specifically. It's plain metadata, not a secret.
//
// Keyed by email rather than one single id for the whole install: this
// install can hold several accounts (the app supports switching between
// them), and revoking causes THIS device to regenerate its id for that one
// account (see regenerateDeviceIdentity) so it isn't permanently locked out
// of re-adding it later. A single shared id meant that regenerating for
// account A silently changed the id account B already knew this same
// physical machine by too, making it look like "a new device" appeared on
// B's list and leaving the old entry there as a dead duplicate forever -
// exactly the bug this per-account keying avoids. The device NAME (just a
// human-readable label for the physical machine) is still shared across
// every account, since there's nothing account-specific about it.
function getOrCreateDeviceIdentity(email) {
  const key = String(email || '').toLowerCase().trim();
  const preferences = getPreferences();
  const deviceIds = preferences.deviceIds && typeof preferences.deviceIds === 'object' ? preferences.deviceIds : {};
  const platformLabel = process.platform === 'linux' ? 'Linux' : process.platform === 'darwin' ? 'Mac' : 'Windows';
  const deviceName = preferences.deviceName || `${os.hostname()} (${platformLabel})`;
  if (deviceIds[key] && preferences.deviceName) {
    return { deviceId: deviceIds[key], deviceName };
  }
  const deviceId = deviceIds[key] || crypto.randomUUID();
  savePreferences({ ...preferences, deviceIds: { ...deviceIds, [key]: deviceId }, deviceName });
  return { deviceId, deviceName };
}

function regenerateDeviceIdentity(email) {
  const key = String(email || '').toLowerCase().trim();
  const preferences = getPreferences();
  const deviceIds = preferences.deviceIds && typeof preferences.deviceIds === 'object' ? preferences.deviceIds : {};
  delete deviceIds[key];
  savePreferences({ ...preferences, deviceIds });
  return getOrCreateDeviceIdentity(key);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Window/tray icons must be real files on disk. Inside the asar archive the
// OS window manager cannot read them (Linux falls back to the default
// Electron logo), so packaged builds use the unpacked extraResources copy.
function getAppIconPath() {
  const fileName = process.platform === 'linux' ? 'icon.png' : 'icon.ico';
  if (app.isPackaged) return path.join(process.resourcesPath, fileName);
  return path.join(__dirname, fileName);
}
const E2EE_PRIVATE_KEY_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const AUTH_PRIVATE_KEY_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function isTrustedSender(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return false;
  try {
    const senderUrl = new URL(event.senderFrame.url);
    // Trust whichever content is actually loaded right now - the built-in
    // dist/, or a hash-verified live-swapped bundle (see checkWebBundleUpdate).
    if (app.isPackaged) return senderUrl.protocol === 'file:' && path.normalize(fileURLToPath(senderUrl)) === path.normalize(activeContentPath || path.join(__dirname, 'dist', 'index.html'));
    return senderUrl.origin === 'http://localhost:5173';
  } catch {
    return false;
  }
}

function requireTrustedSender(event) {
  if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender');
}

function normalizeUsername(value) {
  const username = String(value || '').trim();
  if (!USERNAME_PATTERN.test(username)) throw new Error('Username must contain 1-64 ASCII letters or numbers.');
  return username;
}

function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new Error('Invalid AnchorMail address.');
  return email;
}

function ensureContained(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Path escapes its allowed directory.');
  return candidate;
}

// --- Live web-content updates (desktop) ---------------------------------
// Swaps the window's HTML/CSS/JS in place with no restart. Only ever used
// for content that changed independently of main.js/preload.cjs/native
// code - isTrustedSender() and the will-navigate guard in createWindow()
// track whichever bundle is actually active so IPC trust always matches
// what's loaded, and a full native update (which brings its own newer
// dist/) always takes priority over this.
let activeContentPath = null;

function getWebBundlesDir() {
  return path.join(app.getPath('userData'), 'web-bundles');
}

function getWebBundleStateFile() {
  return path.join(app.getPath('userData'), 'web-bundle-state.json');
}

function readWebBundleState() {
  try {
    const data = JSON.parse(fs.readFileSync(getWebBundleStateFile(), 'utf8'));
    if (data?.version && data?.indexPath && fs.existsSync(data.indexPath)) {
      // The state file is plain JSON in the user's profile; never let it point
      // the trusted window at a file outside the bundle directory.
      ensureContained(getWebBundlesDir(), data.indexPath);
      if (!/^\d+\.\d+\.\d+$/.test(String(data.version))) return null;
      return data;
    }
  } catch {}
  return null;
}

// The dist/ shipped with this install is always the floor: a previously
// live-swapped bundle only wins if it's still newer than what's baked into
// the currently running binary (e.g. after a real update supersedes it).
function resolveActiveContent() {
  const builtIn = { version: app.getVersion(), indexPath: path.join(__dirname, 'dist', 'index.html') };
  // Only ever engage for a real packaged install - checkWebBundleUpdate()
  // (which writes this state) already guards the same way, but this must
  // hold independently of that so an unpackaged/dev run never picks up a
  // stale bundle regardless of how NODE_ENV happens to be set.
  if (!app.isPackaged) return builtIn;
  const state = readWebBundleState();
  if (state && isNewerVersion(state.version, builtIn.version)) return state;
  return builtIn;
}

async function checkWebBundleUpdate() {
  if (!app.isPackaged) return;
  // A full native update already brings its own (newer) dist/ and takes
  // priority - don't race a live-reload against an in-progress restart.
  if (['downloading', 'ready'].includes(currentUpdateStatus.status)) return;
  try {
    const response = await appFetch(`${WEB_BUNDLE_MANIFEST_URL}?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok) return;
    const manifest = await response.json();
    if (!manifest?.version || !manifest?.url || !manifest?.sha512) return;
    const current = resolveActiveContent();
    if (!isNewerVersion(manifest.version, current.version)) return;
    if (!/^[A-Za-z0-9+/]{86}==$/.test(String(manifest.sha512))) throw new Error('Web bundle hash is invalid');
    // The hash alone only proves the download matches the manifest - and the
    // manifest comes from the same server. The signature, made with a key that
    // never leaves the publisher's machine, is what proves it is genuine.
    if (!verifyUpdateSignature(UPDATE_SIGNING_PUBLIC_KEY, 'web-bundle', manifest)) {
      throw new Error('Web bundle manifest signature is invalid');
    }
    const bundleUrl = assertTrustedUpdateUrl(manifest.url, `/downloads/mobile/anchor-mail-mobile-${manifest.version}.zip`);

    const download = await appFetch(bundleUrl, { cache: 'no-store', signal: AbortSignal.timeout(120000) });
    if (!download.ok) throw new Error(`Download returned HTTP ${download.status}`);
    const archive = Buffer.from(await download.arrayBuffer());
    const actualHash = crypto.createHash('sha512').update(archive).digest('base64');
    if (actualHash !== manifest.sha512) throw new Error('Web bundle verification failed');

    const bundlesDir = getWebBundlesDir();
    const destDir = ensureContained(bundlesDir, path.join(bundlesDir, manifest.version));
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
    const tempZip = path.join(app.getPath('temp'), `anchormail-web-${manifest.version}-${crypto.randomBytes(4).toString('hex')}.zip`);
    fs.writeFileSync(tempZip, archive, { mode: 0o600, flag: 'wx' });
    try {
      const directory = await unzipper.Open.file(tempZip);
      // Refuse archives with entries that would land outside destDir.
      for (const entry of directory.files) {
        ensureContained(destDir, path.join(destDir, entry.path));
      }
      await directory.extract({ path: destDir });
    } finally {
      fs.rmSync(tempZip, { force: true });
    }
    const indexPath = path.join(destDir, 'index.html');
    if (!fs.existsSync(indexPath)) throw new Error('Web bundle is missing index.html');

    fs.writeFileSync(getWebBundleStateFile(), JSON.stringify({ version: manifest.version, indexPath }), { encoding: 'utf8', mode: 0o600 });
    activeContentPath = indexPath;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadFile(indexPath);

    // Keep only the bundle just swapped to, so this can't grow unbounded
    // across many small live updates.
    try {
      for (const name of fs.readdirSync(bundlesDir)) {
        if (name !== manifest.version) fs.rmSync(path.join(bundlesDir, name), { recursive: true, force: true });
      }
    } catch {}

    sendUpdateStatus('refreshed', manifest.version);
    setTimeout(() => {
      if (currentUpdateStatus.status === 'refreshed') sendUpdateStatus('idle', app.getVersion());
    }, 4000);
  } catch (err) {
    console.error('[Web Bundle Update]', err.message);
  }
}

// Shared by register-account and import-synced-account: same candidate
// directories, same write-with-fallback semantics, only the file content differs.
// New key files are only ever written inside the current user's own profile.
// Shared, world-writable locations (C:\Windows\Temp, C:\Windows\Tasks) used to
// be candidates here: another local user could pre-create the folder or plant a
// link in it, so nothing is written there any more (existing files in them are
// still read for migration, see getKeySearchPaths).
function getKeyStorageTargetDirs() {
  return process.platform === 'linux'
    ? [
        path.join(app.getPath('home'), '.config', 'AnchorMail'),
        path.join(app.getPath('home'), '.local', 'share', 'AnchorMail')
      ]
    : [
        path.join(app.getPath('userData'), 'keys'),
        path.join(process.env.APPDATA || app.getPath('appData'), 'AnchorMail')
      ];
}

function writeKeyFileWithFallback(keyFileName, fileContent) {
  for (const dir of getKeyStorageTargetDirs()) {
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
      const filePath = ensureContained(dir, path.join(dir, keyFileName));
      fs.writeFileSync(filePath, fileContent, { encoding: 'utf8', mode: 0o600 });
      return filePath;
    } catch (err) {
      console.error(`Failed writing to ${dir}:`, err.message);
    }
  }

  if (process.platform === 'linux') throw new Error('No secure key storage directory is writable.');
  const fallbackDir = path.join(app.getPath('userData'), 'keys');
  if (!fs.existsSync(fallbackDir)) {
    fs.mkdirSync(fallbackDir, { recursive: true, mode: 0o700 });
  }
  const fallbackPath = ensureContained(fallbackDir, path.join(fallbackDir, keyFileName));
  fs.writeFileSync(fallbackPath, fileContent, { encoding: 'utf8', mode: 0o600 });
  return fallbackPath;
}

function validateAttachments(attachments) {
  if (!Array.isArray(attachments) || attachments.length > 5) throw new Error('A message may contain at most 5 attachments.');
  let totalBytes = 0;
  for (const attachment of attachments) {
    const dataUrl = String(attachment?.dataUrl || '');
    if (!/^data:[^;,]{0,127};base64,/.test(dataUrl)) throw new Error('Attachment data is invalid.');
    const encoded = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (encoded.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4) throw new Error('Attachment exceeds the 10 MB limit.');
    const bytes = Buffer.from(encoded, 'base64').length;
    if (bytes > MAX_ATTACHMENT_BYTES) throw new Error('Attachment exceeds the 10 MB limit.');
    totalBytes += bytes;
  }
  if (totalBytes > 25 * 1024 * 1024) throw new Error('Attachments exceed the 25 MB total limit.');
}

function getE2EEPrivateKey(secretKey) {
  if (!secretKey) throw new Error('Account key is required for encryption');
  const seed = crypto.createHash('sha256')
    .update('AnchorMail E2EE identity v1\0')
    .update(secretKey)
    .digest();
  return crypto.createPrivateKey({
    key: Buffer.concat([E2EE_PRIVATE_KEY_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8'
  });
}

function exportE2EEPublicKey(privateKey) {
  return crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64');
}

function getAuthPrivateKey(secretKey) {
  if (!secretKey) throw new Error('Account key is required for authentication');
  const seed = crypto.createHash('sha256')
    .update('AnchorMail API signing identity v1\0')
    .update(secretKey)
    .digest();
  return crypto.createPrivateKey({
    key: Buffer.concat([AUTH_PRIVATE_KEY_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8'
  });
}

function exportAuthPublicKey(privateKey) {
  return crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64');
}

function encryptAesGcm(key, plaintext, iv = crypto.randomBytes(12)) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64')
  };
}

function decryptAesGcm(key, encrypted) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(encrypted.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(encrypted.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, 'base64')),
    decipher.final()
  ]);
}

// --- Contact key pinning (trust on first use) ------------------------------
// The server is where public keys are looked up, so it could hand out a
// substitute key. The first key seen for a contact is remembered on this
// device; if it ever changes, sending is blocked until the user confirms, and
// signatures from the new key are flagged. Own keys are never pinned (they are
// derived from the account secret).
function getKeyPinsPath() {
  return path.join(app.getPath('userData'), 'key-pins.json');
}

function readKeyPins() {
  try {
    const data = JSON.parse(fs.readFileSync(getKeyPinsPath(), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeKeyPins(pins) {
  const target = getKeyPinsPath();
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(pins, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, target);
}

// kind: 'enc' (X25519 encryption key) or 'auth' (Ed25519 signing key)
// Returns { status: 'new' | 'match' | 'accepted-change' | 'changed', previous? }.
function checkAndPinContactKey(account, contact, kind, publicKey, accept = false) {
  if (!account || !contact || account === contact || !publicKey) return { status: 'match' };
  const pins = readKeyPins();
  const forAccount = pins[account] && typeof pins[account] === 'object' ? pins[account] : {};
  const entry = forAccount[contact] && typeof forAccount[contact] === 'object' ? forAccount[contact] : {};
  const known = entry[kind];
  if (!known) {
    entry[kind] = publicKey;
    entry.firstSeen = entry.firstSeen || new Date().toISOString();
    forAccount[contact] = entry;
    pins[account] = forAccount;
    writeKeyPins(pins);
    return { status: 'new' };
  }
  if (known === publicKey) return { status: 'match' };
  if (!accept) return { status: 'changed', previous: known };
  entry[kind] = publicKey;
  entry[`${kind}ChangedAt`] = new Date().toISOString();
  forAccount[contact] = entry;
  pins[account] = forAccount;
  writeKeyPins(pins);
  return { status: 'accepted-change' };
}

ipcMain.handle('trust-contact-key', async (event, request) => {
  try {
    requireTrustedSender(event);
    const account = normalizeEmail(request?.account);
    const contact = normalizeEmail(request?.contact);
    const kind = request?.kind === 'enc' ? 'enc' : 'auth';
    const publicKey = String(request?.publicKey || '');
    if (!publicKey || publicKey.length > 1000) throw new Error('A public key is required.');
    checkAndPinContactKey(account, contact, kind, publicKey, true);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('get-e2ee-public-key', async (event, secretKey) => {
  try {
    requireTrustedSender(event);
    return { success: true, publicKey: exportE2EEPublicKey(getE2EEPrivateKey(secretKey)) };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('prepare-registration', async (event, usernameInput) => {
  try {
    requireTrustedSender(event);
    const username = normalizeUsername(usernameInput).toLowerCase();
    const email = normalizeEmail(`${username}@anchormail.top`);
    const secretKey = `ANCHOR-KEY-${crypto.randomBytes(32).toString('hex').toUpperCase()}`;
    pendingRegistrations.set(email, { secretKey, expiresAt: Date.now() + 5 * 60 * 1000 });
    return {
      success: true,
      email,
      encryptionPublicKey: exportE2EEPublicKey(getE2EEPrivateKey(secretKey)),
      authPublicKey: exportAuthPublicKey(getAuthPrivateKey(secretKey))
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('complete-registration', async (event, request) => {
  try {
    requireTrustedSender(event);
    const email = normalizeEmail(request?.email);
    const username = normalizeUsername(request?.username).toLowerCase();
    const pending = pendingRegistrations.get(email);
    if (!pending || pending.expiresAt <= Date.now()) throw new Error('Registration identity expired. Please register again.');

    const challengeResponse = await appFetch(`${UPDATE_ORIGIN}/api/user/register-challenge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        username,
        encryptionPublicKey: request.encryptionPublicKey,
        authPublicKey: request.authPublicKey
      })
    });
    const challenge = await challengeResponse.json().catch(() => ({}));
    if (!challengeResponse.ok || !challenge.success) throw new Error(challenge.error || 'Could not start secure registration.');

    const registrationProof = [
      'AnchorMail registration v2',
      challenge.challengeId,
      challenge.nonce,
      email,
      request.encryptionPublicKey,
      request.authPublicKey
    ].join('\n');
    const proof = crypto.sign(null, Buffer.from(registrationProof), getAuthPrivateKey(pending.secretKey)).toString('base64');
    const registrationResponse = await appFetch(`${UPDATE_ORIGIN}/api/user/register`, {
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
    const result = await registrationResponse.json().catch(() => ({}));
    if (!registrationResponse.ok || !result.success) throw new Error(result.error || `Mailbox creation failed with status ${registrationResponse.status}.`);
    pendingRegistrations.delete(email);
    return result;
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('encrypt-e2ee-message', async (event, request) => {
  try {
    requireTrustedSender(event);
    validateAttachments(request?.payload?.attachments || []);
    const senderEmail = String(request.senderEmail || '').toLowerCase().trim();
    const recipientEmail = String(request.recipientEmail || '').toLowerCase().trim();
    const senderPrivateKey = getE2EEPrivateKey(request.secretKey);
    const senderPublicKey = exportE2EEPublicKey(senderPrivateKey);
    const recipientPublicKey = String(request.recipientPublicKey || '');
    // Trust on first use: refuse to encrypt to a key that differs from the one
    // this device first saw for this contact, unless the user has confirmed it.
    const pin = checkAndPinContactKey(senderEmail, recipientEmail, 'enc', recipientPublicKey, Boolean(request.acceptKeyChange));
    if (pin.status === 'changed') {
      return {
        success: false,
        code: 'KEY_CHANGED',
        contact: recipientEmail,
        previousFingerprint: keyFingerprint(pin.previous),
        newFingerprint: keyFingerprint(recipientPublicKey),
        error: `The encryption key for ${recipientEmail} has changed since you last wrote to them. This can happen if they recreated their account - or if someone is intercepting your mail. Confirm the new key only if you trust it.`
      };
    }
    const ephemeral = crypto.generateKeyPairSync('x25519');
    const salt = crypto.randomBytes(32);
    const contentKey = crypto.randomBytes(32);
    const payload = encryptAesGcm(contentKey, Buffer.from(JSON.stringify(request.payload), 'utf8'));
    const wrappedKeys = {};

    for (const [email, publicKey] of [[senderEmail, senderPublicKey], [recipientEmail, recipientPublicKey]]) {
      const sharedSecret = crypto.diffieHellman({
        privateKey: ephemeral.privateKey,
        publicKey: crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' })
      });
      const wrappingKey = Buffer.from(crypto.hkdfSync(
        'sha256',
        sharedSecret,
        salt,
        Buffer.from(`AnchorMail E2EE wrap v1\0${email}`),
        32
      ));
      wrappedKeys[email] = encryptAesGcm(wrappingKey, contentKey);
    }

    // Signed with the sender's own Ed25519 key, so recipients (and the server)
    // can tell this really came from the sender and was not forged or altered.
    const envelope = signEnvelope({
      version: 1,
      algorithm: 'X25519+HKDF-SHA256+AES-256-GCM',
      bodyLength: String(request.payload?.body || '').length,
      ephemeralPublicKey: ephemeral.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
      salt: salt.toString('base64'),
      wrappedKeys,
      payload
    }, senderEmail, getAuthPrivateKey(request.secretKey));
    return { success: true, envelope };
  } catch (err) {
    return { success: false, error: `Encryption failed: ${err.message}` };
  }
});

ipcMain.handle('decrypt-e2ee-message', async (event, request) => {
  try {
    requireTrustedSender(event);
    const email = String(request.email || '').toLowerCase().trim();
    const envelope = request.envelope;
    if (envelope?.version !== 1 || !envelope.wrappedKeys?.[email]) {
      throw new Error('This message is not encrypted for the active account');
    }
    const privateKey = getE2EEPrivateKey(request.secretKey);
    const ephemeralPublicKey = crypto.createPublicKey({
      key: Buffer.from(envelope.ephemeralPublicKey, 'base64'),
      format: 'der',
      type: 'spki'
    });
    const sharedSecret = crypto.diffieHellman({ privateKey, publicKey: ephemeralPublicKey });
    const wrappingKey = Buffer.from(crypto.hkdfSync(
      'sha256',
      sharedSecret,
      Buffer.from(envelope.salt, 'base64'),
      Buffer.from(`AnchorMail E2EE wrap v1\0${email}`),
      32
    ));
    const contentKey = decryptAesGcm(wrappingKey, envelope.wrappedKeys[email]);
    const payload = JSON.parse(decryptAesGcm(contentKey, envelope.payload).toString('utf8'));

    // Who really sent this? Mail sealed on the sender's device carries an
    // Ed25519 signature; mail encrypted by the server on arrival (from outside
    // AnchorMail) has none. A forged "from" address can never produce a valid one.
    const claimedSender = String(request.senderEmail || '').toLowerCase().trim();
    let signatureStatus = 'missing';
    let signerKey = '';
    if (claimedSender) {
      signerKey = claimedSender === email
        ? exportAuthPublicKey(getAuthPrivateKey(request.secretKey))
        : String(request.senderAuthPublicKey || '');
      signatureStatus = verifyEnvelopeSignature(envelope, claimedSender, signerKey);
      if (signatureStatus === 'valid') {
        const pin = checkAndPinContactKey(email, claimedSender, 'auth', signerKey);
        if (pin.status === 'changed') signatureStatus = 'key-changed';
      }
    }
    return {
      success: true,
      payload,
      signature: {
        status: signatureStatus,
        signer: claimedSender,
        keyFingerprint: signerKey ? keyFingerprint(signerKey) : '',
        signerKey
      }
    };
  } catch (err) {
    return { success: false, error: `Decryption failed: ${err.message}` };
  }
});

ipcMain.handle('complete-auth-challenge', async (event, request) => {
  try {
    requireTrustedSender(event);
    const email = String(request.email || '').toLowerCase().trim();
    const privateKey = getE2EEPrivateKey(request.secretKey);
    const challenge = request.challenge;
    const sharedSecret = crypto.diffieHellman({
      privateKey,
      publicKey: crypto.createPublicKey({
        key: Buffer.from(challenge.ephemeralPublicKey, 'base64'),
        format: 'der',
        type: 'spki'
      })
    });
    const challengeKey = Buffer.from(crypto.hkdfSync(
      'sha256',
      sharedSecret,
      Buffer.from(challenge.salt, 'base64'),
      Buffer.from(`AnchorMail auth enrollment v1\0${email}`),
      32
    ));
    const token = decryptAesGcm(challengeKey, challenge.encryptedToken).toString('utf8');
    const authPrivateKey = getAuthPrivateKey(request.secretKey);
    return {
      success: true,
      token,
      publicKey: exportAuthPublicKey(authPrivateKey)
    };
  } catch (err) {
    return { success: false, error: `Authentication enrollment failed: ${err.message}` };
  }
});

ipcMain.handle('sign-api-request', async (event, request) => {
  try {
    requireTrustedSender(event);
    const method = String(request.method || 'GET').toUpperCase();
    const requestPath = String(request.path || '/');
    const body = String(request.body || '');
    const timestamp = Date.now().toString();
    const nonce = crypto.randomBytes(16).toString('base64url');
    const bodyHash = crypto.createHash('sha256').update(body).digest('base64');
    const canonical = `${method}\n${requestPath}\n${timestamp}\n${nonce}\n${bodyHash}`;
    const signature = crypto.sign(null, Buffer.from(canonical), getAuthPrivateKey(request.secretKey)).toString('base64');
    const { deviceId, deviceName } = getOrCreateDeviceIdentity(request.email);
    return {
      success: true,
      headers: {
        'X-Anchor-Email': String(request.email || '').toLowerCase().trim(),
        'X-Anchor-Timestamp': timestamp,
        'X-Anchor-Nonce': nonce,
        'X-Anchor-Body-SHA256': bodyHash,
        'X-Anchor-Signature': signature,
        'X-Anchor-Device-Id': deviceId,
        'X-Anchor-Device-Name': deviceName,
        'X-Anchor-Device-Platform': process.platform
      }
    };
  } catch (err) {
    return { success: false, error: `Request signing failed: ${err.message}` };
  }
});

ipcMain.handle('get-preferences', (event) => {
  requireTrustedSender(event);
  return getPreferences();
});

ipcMain.handle('get-device-info', (event, email) => {
  requireTrustedSender(event);
  return { ...getOrCreateDeviceIdentity(email), platform: process.platform };
});

// Called when this device gets a DEVICE_REVOKED response for a specific
// account (see authenticatedFetch.js). Without this, that account's id for
// this install is permanent, so once revoked, this SAME device could never
// authenticate to THAT account again even if the user genuinely wants to
// re-add it later - every attempt would just get rejected again with the
// same id. A fresh id lets it re-register as a "new" device for that one
// account only - every other account on this install keeps the id it
// already knows this machine by.
ipcMain.handle('regenerate-device-id', (event, email) => {
  requireTrustedSender(event);
  return regenerateDeviceIdentity(email);
});

ipcMain.handle('set-notifications-enabled', (event, enabled) => {
  requireTrustedSender(event);
  const preferences = { ...getPreferences(), notificationsEnabled: Boolean(enabled) };
  savePreferences(preferences);
  return preferences;
});

// Which account (if any) to skip the account picker for and launch straight
// into. Empty string clears it, restoring the normal picker/single-account
// behavior. Changeable anytime from Settings - never a one-time/permanent choice.
ipcMain.handle('set-default-account', (event, email) => {
  requireTrustedSender(event);
  const cleanEmail = email ? normalizeEmail(email) : '';
  if (cleanEmail && !getDeviceRegistrations().some((a) => a.email.toLowerCase() === cleanEmail)) {
    throw new Error('That account is not registered on this device.');
  }
  const preferences = { ...getPreferences(), defaultAccountEmail: cleanEmail };
  savePreferences(preferences);
  return preferences;
});

function hashAppLockPin(pin, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(pin, salt, 32);
  return { salt: salt.toString('base64'), hash: hash.toString('base64') };
}

ipcMain.handle('get-app-lock-status', (event) => {
  requireTrustedSender(event);
  const preferences = getPreferences();
  return {
    enabled: Boolean(preferences.appLockEnabled),
    onMinimize: Boolean(preferences.appLockOnMinimize),
    onBackground: Boolean(preferences.appLockOnBackground)
  };
});

ipcMain.handle('set-app-lock-options', (event, options) => {
  requireTrustedSender(event);
  const preferences = getPreferences();
  const updated = {
    ...preferences,
    appLockOnMinimize: options?.onMinimize !== undefined ? Boolean(options.onMinimize) : preferences.appLockOnMinimize,
    appLockOnBackground: options?.onBackground !== undefined ? Boolean(options.onBackground) : preferences.appLockOnBackground
  };
  savePreferences(updated);
  return { onMinimize: updated.appLockOnMinimize, onBackground: updated.appLockOnBackground };
});

ipcMain.handle('set-app-lock-pin', async (event, pin, currentPin) => {
  requireTrustedSender(event);
  if (typeof pin !== 'string' || pin.length < 4 || pin.length > 9) {
    throw new Error('The PIN must be 4-9 characters.');
  }
  // Replacing an existing PIN requires proving the current one; otherwise
  // anyone at an unlocked screen could silently swap it.
  if (getPreferences().appLockHash) {
    const result = await runAppLockExclusive(() => checkAppLockPin(currentPin));
    if (!result.correct) throw new Error('The current PIN is incorrect.');
  }
  const preferences = { ...getPreferences(), appLockEnabled: true, appLockHash: hashAppLockPin(pin), appLockFailedAttempts: 0 };
  savePreferences(preferences);
  return { enabled: true };
});

// A 4-digit PIN is only 10,000 combinations - with no throttling, a scripted
// caller of this exact IPC channel could brute-force it in well under a
// minute. Failed attempts are counted and persisted (so a restart doesn't
// reset the count), and each attempt past the third is delayed with
// exponentially increasing backoff before it's even checked, capped so a
// single call never hangs the renderer for more than 30s.
function getAppLockLockoutDelayMs(failedAttempts) {
  if (failedAttempts < 3) return 0;
  return Math.min(2 ** (failedAttempts - 2), 30) * 1000;
}

// A 3rd wrong PIN in a row forces a full quit (see AppLockScreen.jsx), not
// just another delayed retry - someone with physical access to an unlocked
// device gets three tries, then has to relaunch the whole app, which is
// both a much stronger deterrent than a delay alone and still counted the
// same way, so relaunching immediately and trying again doesn't reset it.
const APP_LOCK_LOGOUT_THRESHOLD = 3;

// Every PIN check (unlock, disable, change) runs through ONE queue, one at a
// time, and reads the failure counter fresh each time. Without that, a burst of
// concurrent guesses could all read the same low counter, skip the delay, and
// be tried in parallel - defeating the lockout entirely. The queue is also
// capped so a flood cannot pile up unbounded work.
let appLockQueue = Promise.resolve();
let appLockPending = 0;
const APP_LOCK_MAX_PENDING = 5;

function runAppLockExclusive(task) {
  if (appLockPending >= APP_LOCK_MAX_PENDING) {
    return Promise.resolve({ correct: false, shouldLogOut: false, throttled: true });
  }
  appLockPending += 1;
  const run = appLockQueue.then(task, task).finally(() => { appLockPending -= 1; });
  appLockQueue = run.catch(() => {});
  return run;
}

// Must only be called from inside runAppLockExclusive().
async function checkAppLockPin(pin) {
  const preferences = getPreferences();
  if (!preferences.appLockHash) return { correct: false, shouldLogOut: false, noPin: true };
  const failedAttempts = Number(preferences.appLockFailedAttempts) || 0;
  const delayMs = getAppLockLockoutDelayMs(failedAttempts);
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));

  const salt = Buffer.from(preferences.appLockHash.salt, 'base64');
  const expected = Buffer.from(preferences.appLockHash.hash, 'base64');
  const actual = Buffer.from(hashAppLockPin(String(pin || ''), salt).hash, 'base64');
  const correct = actual.length === expected.length && crypto.timingSafeEqual(actual, expected);

  const newFailedAttempts = correct ? 0 : failedAttempts + 1;
  savePreferences({ ...getPreferences(), appLockFailedAttempts: newFailedAttempts });
  return { correct, shouldLogOut: !correct && newFailedAttempts >= APP_LOCK_LOGOUT_THRESHOLD };
}

ipcMain.handle('verify-app-lock-pin', async (event, pin) => {
  requireTrustedSender(event);
  const result = await runAppLockExclusive(() => checkAppLockPin(pin));
  return { correct: result.correct, shouldLogOut: result.shouldLogOut };
});

ipcMain.handle('clear-app-lock', async (event, pin) => {
  requireTrustedSender(event);
  if (getPreferences().appLockHash) {
    const result = await runAppLockExclusive(() => checkAppLockPin(pin));
    if (!result.correct) throw new Error('Incorrect PIN.');
  }
  const updated = { ...getPreferences(), appLockEnabled: false, appLockHash: null };
  savePreferences(updated);
  return { enabled: false };
});


ipcMain.handle('set-active-account', (event, email) => {
  requireTrustedSender(event);
  activeNotificationEmail = email ? normalizeEmail(email) : '';
  knownBackgroundInboxIds.clear();
  return { success: true };
});

ipcMain.handle('show-new-mail-notification', (event, details = {}) => {
  requireTrustedSender(event);
  return showMailNotification(details);
});

function showMailNotification(details = {}) {
  if (!getPreferences().notificationsEnabled || !Notification.isSupported()) return { shown: false };
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) {
    return { shown: false };
  }
  const notification = new Notification({
    title: 'New Email!',
    body: 'You received a new message in AnchorMail.'
  });
  notification.on('click', () => {
    showMainWindow();
    mainWindow?.webContents.send('open-email', {
      email: String(details.email || '').toLowerCase().trim(),
      messageId: String(details.messageId || '')
    });
  });
  notification.show();
  setTimeout(() => notification.close(), 3000).unref();
  return { shown: true };
}

// Windows: GPU rendering is turned off. Opening Settings crashed the renderer
// with an access violation (exit code -1073741819 / 0xC0000005) on at least
// one machine, and the same build did not crash with the GPU disabled. A mail
// client doesn't need GPU compositing, and software rendering also works with
// the transparent, frameless window. The forced enable-gpu-rasterization and
// enable-zero-copy switches that used to be here push exactly the driver paths
// that crash, so they're gone on every platform and Chromium picks its own
// defaults.
if (process.platform === 'win32') app.disableHardwareAcceleration();

// Chromium, the engine under Electron, makes its own background connections
// (component and extension updates, usage pings, safe-browsing and translation
// lookups, domain-reliability reports). A mail client needs none of them, so
// they are all switched off.
for (const flag of [
  'disable-background-networking',
  'disable-component-update',
  'disable-domain-reliability',
  'disable-client-side-phishing-detection',
  'disable-default-apps',
  'disable-sync',
  'no-pings',
  'no-default-browser-check'
]) app.commandLine.appendSwitch(flag);
app.commandLine.appendSwitch(
  'disable-features',
  'Translate,OptimizationHints,MediaRouter,AutofillServerCommunication,CertificateTransparencyComponentUpdater,InterestFeedContentSuggestions'
);

let mainWindow;
let splashWindow;
let tray;
let isQuitting = false;
let backgroundMailTimer;
let backgroundMailCheckRunning = false;
const knownBackgroundInboxIds = new Map();
let activeNotificationEmail = '';
let linuxUpdate = null;
// Set only after a downloaded Windows installer's hash has been checked against
// a manifest signed with the offline update key (see verifyDownloadedWindowsUpdate).
let windowsUpdateVerified = false;
let automaticUpdatesStarted = false;
let lastUpdateCheckAt = 0;
let currentUpdateStatus = { status: 'idle', version: app.getVersion() };
const UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const UPDATE_CHECK_THROTTLE_MS = 60 * 1000;

function sendUpdateStatus(status, version, details = {}) {
  currentUpdateStatus = { status, version, ...details };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update-status', currentUpdateStatus);
  }
}

function checkForAutomaticUpdates() {
  if (!app.isPackaged || !automaticUpdatesStarted || ['downloading', 'ready'].includes(currentUpdateStatus.status)) return;
  if (Date.now() - lastUpdateCheckAt < UPDATE_CHECK_THROTTLE_MS) return;
  lastUpdateCheckAt = Date.now();
  if (process.platform === 'win32') {
    autoUpdater.checkForUpdates().catch((err) => {
      console.error('[Windows Update Check]', err.message);
      // The background check must surface failures the same way the manual
      // retry does — otherwise a transient network hiccup on launch fails
      // silently and the update never downloads until the app is restarted.
      sendUpdateStatus('error', autoUpdater.updateInfo?.version, {
        message: 'The update check failed. Check your connection and try again.'
      });
    });
  } else if (process.platform === 'linux') {
    checkLinuxUpdate();
  }
  checkWebBundleUpdate();
}

function showMainWindow(section) {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (section) mainWindow.webContents.send('open-section', section);
}

function requestUpdateCheck() {
  lastUpdateCheckAt = 0;
  checkForAutomaticUpdates();
}

function quitApplication() {
  isQuitting = true;
  // A downloaded-but-not-yet-installed update sets electron-updater up to
  // install-and-relaunch on quit (see autoInstallOnAppQuit in
  // setupAutomaticUpdates). That's the right behavior for a normal app
  // close, but a security-motivated quit (App Lock's 3-strikes logout, or
  // the plain "Quit" button) needs an actual clean exit - relaunching
  // straight back into the unlocked app would defeat the whole point, and
  // silently looks to the user like the quit did nothing at all.
  autoUpdater.autoInstallOnAppQuit = false;
  if (backgroundMailTimer) clearInterval(backgroundMailTimer);
  tray?.destroy();
  tray = null;
  app.quit();
}

function prepareForUpdateQuit() {
  isQuitting = true;
  if (backgroundMailTimer) clearInterval(backgroundMailTimer);
  try { tray?.destroy(); } catch {}
  tray = null;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.removeAllListeners('close');
    try { mainWindow.close(); } catch {}
  }
}

function getMailboxSecretKey(email) {
  const keyFileName = `${normalizeEmail(email).split('@')[0]}_key.txt`;
  for (const filePath of getKeySearchPaths(keyFileName)) {
    if (!fs.existsSync(filePath)) continue;
    const parsed = parseKeyFile(filePath);
    if (!parsed?.hwMismatch && parsed?.user?.email?.toLowerCase() === email.toLowerCase()) return parsed.key;
  }
  return '';
}

function getSignedMailboxHeaders(email, secretKey, requestPath) {
  const timestamp = Date.now().toString();
  const nonce = crypto.randomBytes(16).toString('base64url');
  const bodyHash = crypto.createHash('sha256').update('').digest('base64');
  const canonical = `GET\n${requestPath}\n${timestamp}\n${nonce}\n${bodyHash}`;
  return {
    'X-Anchor-Email': email,
    'X-Anchor-Timestamp': timestamp,
    'X-Anchor-Nonce': nonce,
    'X-Anchor-Body-SHA256': bodyHash,
    'X-Anchor-Signature': crypto.sign(null, Buffer.from(canonical), getAuthPrivateKey(secretKey)).toString('base64')
  };
}

async function checkBackgroundMail() {
  if (backgroundMailCheckRunning || isQuitting) return;
  backgroundMailCheckRunning = true;
  try {
    for (const account of getDeviceRegistrations().filter(item => item.email?.toLowerCase() === activeNotificationEmail)) {
      const email = String(account?.email || '').toLowerCase().trim();
      if (!email) continue;
      try {
        const secretKey = getMailboxSecretKey(email);
        if (!secretKey) continue;
        const requestPath = `/api/mail/inbox?email=${encodeURIComponent(email)}`;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        const response = await appFetch(`${UPDATE_ORIGIN}${requestPath}`, {
          cache: 'no-store',
          headers: getSignedMailboxHeaders(email, secretKey, requestPath),
          signal: controller.signal
        }).finally(() => clearTimeout(timeout));
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success || !Array.isArray(data.messages)) continue;
        const inbox = data.messages.filter((message) => message.folder === 'inbox');
        const currentIds = new Set(inbox.map((message) => message.id));
        const previousIds = knownBackgroundInboxIds.get(email);
        if (previousIds) {
          for (const message of inbox) {
            if (!previousIds.has(message.id)) {
              showMailNotification({
                sender: message.senderName || message.senderEmail,
                email,
                messageId: message.id
              });
            }
          }
        }
        knownBackgroundInboxIds.set(email, currentIds);
      } catch (error) {
        console.error(`[Background Mail Check] ${email}:`, error.message);
      }
    }
  } finally {
    backgroundMailCheckRunning = false;
  }
}

function startBackgroundMailChecks() {
  checkBackgroundMail();
  backgroundMailTimer = setInterval(checkBackgroundMail, 60000);
  backgroundMailTimer.unref();
}

// Tarball installs ship no .desktop launcher, so docks/taskbars (especially
// Wayland) fall back to the generic Electron icon. Install our own launcher
// with the real icon so pinning and the app grid show AnchorMail.
function installLinuxDesktopEntry() {
  if (process.platform !== 'linux' || !app.isPackaged) return;
  try {
    const appsDir = path.join(app.getPath('home'), '.local', 'share', 'applications');
    const desktopPath = path.join(appsDir, 'AnchorMail.desktop');
    const entry = [
      '[Desktop Entry]',
      'Type=Application',
      'Name=AnchorMail',
      `Exec="${process.execPath}" %U`,
      `Icon=${getAppIconPath()}`,
      'StartupWMClass=AnchorMail',
      'Categories=Network;Email;',
      'Terminal=false',
      ''
    ].join('\n');
    fs.mkdirSync(appsDir, { recursive: true, mode: 0o700 });
    const current = fs.existsSync(desktopPath) ? fs.readFileSync(desktopPath, 'utf8') : '';
    if (current !== entry) fs.writeFileSync(desktopPath, entry, { mode: 0o644 });
  } catch (err) {
    console.error('[Desktop Entry]', err.message);
  }
}

function createTray() {
  if (tray || !['win32', 'linux'].includes(process.platform)) return;
  tray = new Tray(getAppIconPath());
  tray.setToolTip('AnchorMail');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open AnchorMail', click: () => showMainWindow() },
    { label: 'Check for Updates', click: requestUpdateCheck },
    { label: 'Settings', click: () => showMainWindow('settings') },
    { type: 'separator' },
    { label: 'Quit', click: quitApplication }
  ]));
  tray.on('double-click', () => showMainWindow());
}

function isNewerVersion(latest, current) {
  const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  const a = semver.exec(String(latest));
  const b = semver.exec(String(current));
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i += 1) {
    if (Number(a[i]) !== Number(b[i])) return Number(a[i]) > Number(b[i]);
  }
  return false;
}

const UPDATE_ORIGINS = new Set([UPDATE_ORIGIN, 'https://www.anchormail.top']);

// The update archive is hash-verified before extraction, so authenticity is
// already established. Still prefer hardened tar flags, but fall back to a
// plain extraction for older tar versions (e.g. missing
// --no-absolute-filenames) instead of bricking updates on those systems.
async function extractLinuxUpdate(archivePath, stageDir) {
  const attempts = [
    ['/bin/tar', ['-xzf', archivePath, '-C', stageDir, '--no-same-owner', '--no-same-permissions', '--no-absolute-filenames']],
    ['/bin/tar', ['-xzf', archivePath, '-C', stageDir]],
    ['tar', ['-xzf', archivePath, '-C', stageDir]]
  ];
  let lastErr = null;
  for (const [cmd, args] of attempts) {
    try {
      await execFileAsync(cmd, args, { timeout: 180000 });
      return;
    } catch (err) {
      lastErr = err;
      // Strict flags unsupported by this tar, or binary missing here:
      // try the next fallback. Any other failure on a plain extraction
      // (e.g. corrupt archive, no space) is fatal.
      if (args.length > 3 || err?.code === 'ENOENT') continue;
      throw err;
    }
  }
  throw lastErr;
}

function assertTrustedUpdateUrl(value, expectedPath, options = {}) {
  const parsed = new URL(String(value || ''));
  if (!UPDATE_ORIGINS.has(parsed.origin)
    || parsed.pathname !== expectedPath
    || (!options.allowSearch && parsed.search) || parsed.hash) {
    throw new Error('Update URL is not trusted');
  }
  return parsed;
}

// electron-updater trusts the hash in latest.yml, which comes from the same
// server as the installer. Before anything is run, check the downloaded
// installer against a separately signed manifest instead.
async function verifyDownloadedWindowsUpdate(info) {
  const manifestUrl = `${UPDATE_ORIGIN}/downloads/windows-latest.json?t=${Date.now()}`;
  const response = await appFetch(manifestUrl, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Signed installer manifest returned HTTP ${response.status}`);
  const manifest = await response.json();
  if (!verifyUpdateSignature(UPDATE_SIGNING_PUBLIC_KEY, 'windows', manifest)) {
    throw new Error('Windows installer manifest signature is invalid');
  }
  if (manifest.version !== info.version) throw new Error('Windows installer manifest is for a different version');
  const file = String(info.downloadedFile || '');
  if (!file || !fs.existsSync(file)) throw new Error('Downloaded installer could not be found');
  const actual = crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
  if (actual !== manifest.sha512) throw new Error('Downloaded installer does not match the signed manifest');
}

async function checkLinuxUpdate() {
  if (!app.isPackaged || process.platform !== 'linux' || linuxUpdate) return;
  try {
    const manifestUrl = `${UPDATE_ORIGIN}/downloads/linux-latest.json?t=${Date.now()}`;
    const response = await appFetch(manifestUrl, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok) return;
    const manifest = await response.json();
    if (!isNewerVersion(manifest.version, app.getVersion())) return;
    assertTrustedUpdateUrl(response.url || manifestUrl, '/downloads/linux-latest.json', { allowSearch: true });
    if (!verifyUpdateSignature(UPDATE_SIGNING_PUBLIC_KEY, 'linux', manifest)) {
      throw new Error('Linux update manifest signature is invalid');
    }
    const downloadUrl = assertTrustedUpdateUrl(manifest.url, `/downloads/anchor-mail-${manifest.version}.tar.gz`);
    if (!/^[A-Za-z0-9+/]{86}==$/.test(String(manifest.sha512 || ''))) throw new Error('Linux update hash is invalid');

    sendUpdateStatus('downloading', manifest.version);
    const updateDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'anchormail-update-'));
    fs.chmodSync(updateDir, 0o700);
    const archivePath = ensureContained(updateDir, path.join(updateDir, 'update.tar.gz'));
    const download = await appFetch(downloadUrl, { cache: 'no-store', signal: AbortSignal.timeout(600000) });
    if (!download.ok) throw new Error(`Download returned HTTP ${download.status}`);
    const archive = Buffer.from(await download.arrayBuffer());
    const actualHash = crypto.createHash('sha512').update(archive).digest('base64');
    if (actualHash !== manifest.sha512) throw new Error('Linux update verification failed');
    fs.writeFileSync(archivePath, archive, { mode: 0o600, flag: 'wx' });

    const stageDir = ensureContained(updateDir, path.join(updateDir, 'stage'));
    fs.mkdirSync(stageDir, { mode: 0o700 });
    await extractLinuxUpdate(archivePath, stageDir);
    const stagedApp = [
      path.join(stageDir, 'linux-unpacked'),
      path.join(stageDir, `anchor-mail-${manifest.version}`),
      stageDir
    ].find((candidate) => fs.existsSync(path.join(candidate, 'anchor-mail')));
    if (!stagedApp) throw new Error('Linux update package is incomplete');
    linuxUpdate = { version: manifest.version, stagedApp };
    sendUpdateStatus('ready', manifest.version);
    setTimeout(installUpdateNow, AUTO_INSTALL_DELAY_MS);
  } catch (err) {
    console.error('[Linux Update Error]', err.message);
    linuxUpdate = null;
    try {
      // Surface the real reason (including tar/stderr detail) so a failed
      // update can actually be diagnosed from the error popup.
      const stderrTail = String(err?.stderr || '').trim().split('\n').filter(Boolean).pop() || '';
      const detail = stderrTail && !String(err?.message || '').includes(stderrTail)
        ? `${err?.message || err} (${stderrTail})`
        : String(err?.message || err);
      sendUpdateStatus('error', app.getVersion(), { message: detail.slice(0, 220) });
    } catch {}
  }
}

function setupAutomaticUpdates() {
  if (!app.isPackaged || automaticUpdatesStarted) return;
  automaticUpdatesStarted = true;
  if (process.platform === 'win32') {
    const updaterCache = path.join(process.env.LOCALAPPDATA || '', 'anchor-mail-updater');
    if (path.isAbsolute(updaterCache)) {
      try {
        for (const name of fs.readdirSync(updaterCache)) {
          if (name === 'package.7z' || /^package-.*\.7z$/i.test(name)) {
            fs.rmSync(path.join(updaterCache, name), { force: true });
          }
        }
      } catch {}
    }
    autoUpdater.autoDownload = false;
    // Never install on quit: only a verified installer may run (see below).
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.on('checking-for-update', () => sendUpdateStatus('checking', app.getVersion()));
    autoUpdater.on('update-available', (info) => {
      sendUpdateStatus('downloading', info.version, { percent: 0 });
      autoUpdater.downloadUpdate().catch((err) => {
        console.error('[Windows Update Download]', err.message);
        // Without this, a failed download leaves currentUpdateStatus stuck
        // at 'downloading' forever, which permanently blocks the periodic
        // re-check above (see its guard) until the app is restarted.
        sendUpdateStatus('error', info.version, {
          message: 'The update could not be downloaded. Check your connection and try again.'
        });
      });
    });
    autoUpdater.on('update-not-available', () => sendUpdateStatus('idle', app.getVersion()));
    autoUpdater.on('download-progress', (progress) => {
      sendUpdateStatus('downloading', autoUpdater.updateInfo?.version, {
        percent: Math.max(0, Math.min(100, Math.round(progress.percent || 0)))
      });
    });
    autoUpdater.on('update-downloaded', async (info) => {
      windowsUpdateVerified = false;
      try {
        await verifyDownloadedWindowsUpdate(info);
      } catch (err) {
        console.error('[Windows Update Verification]', err.message);
        try { fs.rmSync(String(info.downloadedFile || ''), { force: true }); } catch {}
        sendUpdateStatus('error', info.version, {
          message: 'The downloaded update could not be verified and was discarded.'
        });
        return;
      }
      windowsUpdateVerified = true;
      sendUpdateStatus('ready', info.version);
      setTimeout(installUpdateNow, AUTO_INSTALL_DELAY_MS);
    });
    autoUpdater.on('before-quit-for-update', () => prepareForUpdateQuit());
    autoUpdater.on('error', (err) => {
      console.error('[Windows Update Error]', err.message);
      sendUpdateStatus('error', autoUpdater.updateInfo?.version, {
        message: 'The update could not be downloaded. Check your connection and try again.'
      });
    });
  }
  checkForAutomaticUpdates();
  setInterval(checkForAutomaticUpdates, UPDATE_CHECK_INTERVAL_MS).unref();
  powerMonitor.on('resume', checkForAutomaticUpdates);
}

ipcMain.handle('get-update-status', (event) => {
  requireTrustedSender(event);
  return currentUpdateStatus;
});

ipcMain.handle('get-app-version', (event) => {
  requireTrustedSender(event);
  return app.getVersion();
});

// Distinct from get-app-version: a live-reloaded web bundle can be newer
// than the installed native package (see checkWebBundleUpdate), which was
// a real source of "why does it still say the old version" confusion.
ipcMain.handle('get-content-version', (event) => {
  requireTrustedSender(event);
  return resolveActiveContent().version;
});

ipcMain.on('retry-update', (event) => {
  if (!isTrustedSender(event)) return;
  if (!app.isPackaged) return;
  if (process.platform === 'linux') {
    // Retry actually works on Linux now: clear the failed state and check again.
    linuxUpdate = null;
    lastUpdateCheckAt = 0;
    sendUpdateStatus('checking', app.getVersion());
    checkLinuxUpdate();
    return;
  }
  if (process.platform !== 'win32') return;
  sendUpdateStatus('checking', app.getVersion());
  autoUpdater.checkForUpdates().catch((err) => {
    console.error('[Windows Update Retry]', err.message);
    sendUpdateStatus('error', autoUpdater.updateInfo?.version, {
      message: 'The update check failed. Check your connection and try again.'
    });
  });
});

// Shared by the (legacy/manual) install-update IPC call and the automatic
// timers below, so a downloaded update applies itself without requiring a
// button press.
function installUpdateNow() {
  if (!app.isPackaged) return;
  if (process.platform === 'win32') {
    if (!windowsUpdateVerified) return;
    prepareForUpdateQuit();
    autoUpdater.quitAndInstall(true, true);
    return;
  }
  if (process.platform === 'linux' && linuxUpdate) {
    const installDir = path.dirname(process.execPath);
    const scriptDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'anchormail-installer-'));
    fs.chmodSync(scriptDir, 0o700);
    const scriptPath = path.join(scriptDir, 'apply-update.sh');
    const installedSandbox = path.join(installDir, 'chrome-sandbox');
    const stagedSandbox = path.join(linuxUpdate.stagedApp, 'chrome-sandbox');
    const setupScript = path.join(installDir, 'setup-linux.sh');
    const script = '#!/bin/sh\nset -eu\npid=$1\nstaged=$2\ninstall=$3\ninstalled_sandbox=$4\nstaged_sandbox=$5\nsetup=$6\nwhile kill -0 "$pid" 2>/dev/null; do sleep 1; done\nif [ -u "$installed_sandbox" ]; then rm -f -- "$staged_sandbox"; fi\ncp -a -- "$staged"/. "$install"/\nchmod +x -- "$install/anchor-mail"\n[ ! -f "$setup" ] || chmod +x -- "$setup"\n"$install/anchor-mail" >/dev/null 2>&1 &\nrm -rf -- "$(dirname -- "$0")"\n';
    fs.writeFileSync(scriptPath, script, { mode: 0o700, flag: 'wx' });
    const child = spawn(scriptPath, [String(process.pid), linuxUpdate.stagedApp, installDir, installedSandbox, stagedSandbox, setupScript], { detached: true, stdio: 'ignore' });
    child.unref();
    isQuitting = true;
    tray?.destroy();
    app.quit();
  }
}

// Grace period before an automatic restart-to-update, so the "ready" toast
// is at least visible for a moment instead of the app vanishing instantly.
const AUTO_INSTALL_DELAY_MS = 5000;

ipcMain.on('install-update', (event) => {
  if (!isTrustedSender(event)) return;
  installUpdateNow();
});

// Single Instance Lock: Ensure only one instance runs.
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());
}

// Shown immediately on launch, before mainWindow's real dist/ content has
// had a chance to load and paint. Pure inline HTML/CSS - no external files,
// no network, nothing to wait on - so it appears within milliseconds and
// the user always sees *something* the instant they open the app, instead
// of nothing at all during the (up to 5s) gap before mainWindow is shown.
function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 320,
    height: 220,
    frame: false,
    resizable: false,
    movable: true,
    center: true,
    show: true,
    skipTaskbar: false,
    backgroundColor: '#0a0c10',
    icon: getAppIconPath(),
    webPreferences: { sandbox: true },
  });
  splashWindow.setTitle('AnchorMail');
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;height:100%;background:#0a0c10;display:flex;align-items:center;
      justify-content:center;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;
      -webkit-user-select:none;overflow:hidden;-webkit-app-region:drag;}
    .wrap{display:flex;flex-direction:column;align-items:center;gap:14px;}
    .icon{width:44px;height:44px;padding:14px;border-radius:16px;background:rgba(207,159,82,0.1);
      border:1px solid rgba(207,159,82,0.3);box-sizing:content-box;animation:pulse 1.8s ease-in-out infinite;}
    h1{margin:0;color:#eef0f3;font-size:14px;font-weight:700;letter-spacing:0.02em;}
    p{margin:2px 0 0;color:#666c7a;font-size:11px;}
    .track{position:relative;width:160px;height:5px;border-radius:99px;background:#1b1f27;
      border:1px solid #23262e;overflow:hidden;}
    .sweep{position:absolute;inset:0;width:40%;border-radius:inherit;
      background:linear-gradient(90deg,transparent,#cf9f52,transparent);
      animation:sweep 1.3s ease-in-out infinite;}
    @keyframes sweep{0%{transform:translateX(-100%);}100%{transform:translateX(350%);}}
    @keyframes pulse{0%,100%{opacity:1;}50%{opacity:.55;}}
  </style></head><body><div class="wrap">
    <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="#cf9f52" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round"><path d="M12 22V8"/><path d="M5 12H2a10 10 0 0 0 20 0h-3"/><circle cx="12" cy="5" r="3"/></svg>
    <div style="text-align:center;"><h1>ANCHOR MAIL</h1><p>Starting up...</p></div>
    <div class="track"><div class="sweep"></div></div>
  </div></body></html>`;
  splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  splashWindow.on('closed', () => { splashWindow = null; });
}

function closeSplashWindow() {
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
  splashWindow = null;
}

function createWindow() {
  const isDev = process.env.NODE_ENV === 'development';
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize;

  // Calculate dynamic window bounds based on screen resolution
  const targetWidth = Math.min(1280, Math.max(900, Math.floor(screenWidth * 0.9)));
  const targetHeight = Math.min(850, Math.max(600, Math.floor(screenHeight * 0.9)));

  mainWindow = new BrowserWindow({
    width: targetWidth,
    height: targetHeight,
    minWidth: 720,
    minHeight: 480,
    title: 'AnchorMail',
    frame: false,
    icon: getAppIconPath(),
    // Transparent so the CSS-rounded, drop-shadowed .app box (see index.css)
    // sits inset within the window instead of filling a hard-edged rectangle.
    transparent: true,
    backgroundColor: '#00000000',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      devTools: isDev,
    },
  });

  // Keep the window hidden until the renderer has actually painted its first
  // frame; showing it immediately on creation exposes the OS/Chromium's raw
  // pre-paint surface (a brief blue/white flash) before our dark background renders.
  // Falls back to showing after 5s regardless, so a failed/slow load never
  // leaves the window invisible with no way to tell it's stuck.
  const showOnce = () => {
    clearTimeout(showFallback);
    if (!mainWindow.isDestroyed() && !mainWindow.isVisible()) mainWindow.show();
    closeSplashWindow();
  };
  const showFallback = setTimeout(showOnce, 5000);
  mainWindow.once('ready-to-show', showOnce);

  mainWindow.setTitle('AnchorMail');
  mainWindow.on('page-title-updated', (e) => {
    e.preventDefault();
  });

  mainWindow.webContents.on('context-menu', (event) => event.preventDefault());
  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (level >= 2) console.error(`[Renderer] ${message} (${sourceId}:${line})`);
  });
  let crashRecoveryCount = 0;
  let lastCrashAt = 0;
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[Renderer Process Gone]', details.reason, details.exitCode);
    if (mainWindow.isDestroyed()) return;
    // A renderer crash (GPU/driver access violations, etc.) takes down the
    // page but leaves this window and the main process running - without
    // this the user is just left staring at a permanently blank/invisible
    // window until they notice and restart the whole app themselves.
    const now = Date.now();
    // Only guard against a tight crash loop - an isolated crash hours or
    // days apart shouldn't count against a later, unrelated one.
    if (now - lastCrashAt > 60000) crashRecoveryCount = 0;
    lastCrashAt = now;
    crashRecoveryCount += 1;
    if (crashRecoveryCount > 3) {
      console.error('[Renderer Process Gone] Too many crashes in a row - not auto-reloading again.');
      return;
    }
    const reloadPath = activeContentPath || path.join(__dirname, 'dist', 'index.html');
    mainWindow.loadFile(reloadPath).catch((err) => console.error('[Renderer Recovery] Failed to reload:', err.message));
  });
  mainWindow.webContents.on('before-input-event', (event, input) => {
    const blockedShortcut = input.key === 'F12'
      || (input.control && input.shift && ['I', 'J', 'C'].includes(input.key.toUpperCase()))
      || (input.control && input.key.toUpperCase() === 'U');
    if (!isDev && blockedShortcut) event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    const allowedUrl = isDev ? 'http://localhost:5173/' : pathToFileURL(activeContentPath || path.join(__dirname, 'dist', 'index.html')).href;
    if (navigationUrl !== allowedUrl) event.preventDefault();
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    activeContentPath = resolveActiveContent().indexPath;
    mainWindow.loadFile(activeContentPath);
  }

  mainWindow.webContents.once('did-finish-load', () => {
    mainWindow.webContents.setZoomFactor(1);
    setupAutomaticUpdates();
    sendUpdateStatus(currentUpdateStatus.status, currentUpdateStatus.version, currentUpdateStatus);
  });
  mainWindow.on('focus', checkForAutomaticUpdates);
  const sendMaximizedState = () => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send('window-maximized', mainWindow.isMaximized());
  };
  mainWindow.on('maximize', sendMaximizedState);
  mainWindow.on('unmaximize', sendMaximizedState);
  // App Lock: re-lock whenever the window comes back from being minimized or
  // hidden to the tray - "closing" this app just hides it, it doesn't quit.
  // The two triggers are independently toggleable in Settings (some people
  // found relocking on every minimize too aggressive), so each is tracked
  // separately rather than one combined "was backgrounded" flag.
  let wasMinimized = false;
  let wasHidden = false;
  mainWindow.on('minimize', () => { wasMinimized = true; });
  mainWindow.on('hide', () => { wasHidden = true; });
  // 'restore' and 'show' are both wired to this below - on many Linux window
  // managers, a single unminimize/restore action reliably fires BOTH events
  // (Windows tends to coalesce this more, which is why this went unnoticed
  // there). Without a debounce, that meant two 'relock-app' messages for one
  // restore: the PIN screen the user just correctly cleared would reopen
  // again immediately after, every single time. wasMinimized/wasHidden still
  // reset unconditionally either way, so a genuinely new minimize afterward
  // still relocks normally once this debounce window passes.
  let lastRelockSentAt = 0;
  const RELOCK_DEBOUNCE_MS = 1000;
  const relockIfNeeded = () => {
    if (mainWindow.isDestroyed()) return;
    const preferences = getPreferences();
    const shouldRelock = preferences.appLockEnabled
      && ((wasMinimized && preferences.appLockOnMinimize) || (wasHidden && preferences.appLockOnBackground));
    wasMinimized = false;
    wasHidden = false;
    if (!shouldRelock) return;
    const now = Date.now();
    if (now - lastRelockSentAt < RELOCK_DEBOUNCE_MS) return;
    lastRelockSentAt = now;
    mainWindow.webContents.send('relock-app');
  };
  mainWindow.on('restore', relockIfNeeded);
  mainWindow.on('show', relockIfNeeded);
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow.hide();
    const preferences = getPreferences();
    if (preferences.trayNoticeDismissed) return;
    savePreferences({ ...preferences, trayNoticeDismissed: true });
    if (!Notification.isSupported()) return;
    const trayNotice = new Notification({
      title: 'AnchorMail is still running',
      body: 'AnchorMail is running in the system tray. Use Quit from the tray menu to completely exit.'
    });
    trayNotice.on('click', () => showMainWindow());
    trayNotice.show();
  });
}

ipcMain.handle('quit-application', (event) => {
  requireTrustedSender(event);
  quitApplication();
  return { success: true };
});

ipcMain.handle('window-minimize', (event) => {
  requireTrustedSender(event);
  mainWindow.minimize();
});

ipcMain.handle('window-toggle-maximize', (event) => {
  requireTrustedSender(event);
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return mainWindow.isMaximized();
});

ipcMain.handle('window-is-maximized', (event) => {
  requireTrustedSender(event);
  return mainWindow.isMaximized();
});

ipcMain.handle('window-close', (event) => {
  requireTrustedSender(event);
  mainWindow.close();
});

// Helper: Get unique Hardware System UUID / Motherboard Fingerprint

// SECURITY NOTE (fixed after a real report of a stolen Gmail account raising
// concern about AnchorMail's own key security): this used to derive the AES
// key from the hardware UUID plus a hardcoded salt baked into the app. The
// hardware UUID is NOT a secret - any local process (including malware
// running as the logged-in user, no admin/root needed) can read it via the
// exact same OS calls this app uses. That made the "encryption" fully
// reversible by anything that could already read the key file, i.e. no real
// protection at all against the most common real-world threat (local
// infostealer malware). safeStorage is Electron's built-in wrapper around
// the OS's own credential protection (DPAPI on Windows, Keychain on macOS,
// libsecret/Keyring on Linux) - it doesn't depend on any value we derive or
// bake into the app, so there's nothing here for an attacker to precompute.
function getDerivedEnclaveKey(hwUUID) {
  if (!hwUUID) throw new Error('Hardware UUID is unavailable');
  const salt = 'ANCHOR-ENCLAVE-SECRET-SALT-v2.4';
  return crypto.pbkdf2Sync(hwUUID + salt, 'anchor_salt_hash', 100000, 32, 'sha256');
}

function encryptEnclaveData(dataObj, hwUUID) {
  const payload = JSON.stringify({ ...dataObj, hardwareUUID: hwUUID || '' });
  if (safeStorage.isEncryptionAvailable()) {
    return [
      '-----BEGIN ANCHOR ENCRYPTED ENCLAVE KEY-----',
      'Version: AnchorEnclave/3.0',
      'Algorithm: OS-SafeStorage',
      '',
      safeStorage.encryptString(payload).toString('base64'),
      '-----END ANCHOR ENCRYPTED ENCLAVE KEY-----'
    ].join('\r\n');
  }
  // No weaker fallback: a key derived from the (non-secret) hardware ID, or
  // stored in plaintext, can be read by any local process, so writing one would
  // only look like protection. Refuse instead, and say how to fix it.
  throw new Error(process.platform === 'linux'
    ? 'No system keyring is available to protect your account key. Install and unlock a Secret Service keyring (for example gnome-keyring or KWallet) and try again.'
    : 'The operating system credential store is unavailable, so your account key cannot be stored safely.');
}

function decryptEnclaveData(fileContent, currentHW) {
  const withMismatchFlag = (data) => {
    const fileHW = String(data.hardwareUUID || '').trim().toUpperCase();
    const hwMismatch = Boolean(fileHW && currentHW && fileHW !== currentHW.trim().toUpperCase());
    return { ...data, hwMismatch };
  };
  const lines = fileContent.split(/\r?\n/);
  const payloadIndex = lines.findIndex(l => l.trim() === '') + 1;
  const endIndex = lines.findIndex(l => l.includes('END ANCHOR ENCRYPTED ENCLAVE KEY'));
  if (payloadIndex <= 0 || endIndex <= payloadIndex) return null;

  if (fileContent.includes('Algorithm: OS-SafeStorage')) {
    try {
      const encryptedBuf = Buffer.from(lines.slice(payloadIndex, endIndex).join('').trim(), 'base64');
      return withMismatchFlag(JSON.parse(safeStorage.decryptString(encryptedBuf)));
    } catch {
      return null;
    }
  }

  // Legacy AES-256-GCM (hwUUID-derived) format, from before this file
  // switched to safeStorage - still readable so existing keys keep working.
  try {
    const ivMatch = fileContent.match(/IV:\s*(.+)/);
    const tagMatch = fileContent.match(/Tag:\s*(.+)/);
    if (!ivMatch || !tagMatch) return null;
    const iv = Buffer.from(ivMatch[1].trim(), 'base64');
    const authTag = Buffer.from(tagMatch[1].trim(), 'base64');
    const ciphertext = lines.slice(payloadIndex, endIndex).join('').trim();
    const derivedKey = getDerivedEnclaveKey(currentHW);
    const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv);
    decipher.setAuthTag(authTag);
    let decrypted = decipher.update(ciphertext, 'base64', 'utf8');
    decrypted += decipher.final('utf8');
    return withMismatchFlag(JSON.parse(decrypted));
  } catch {
    return null;
  }
}

function getSystemHardwareUUID() {
  if (hardwareUUID) return hardwareUUID;
  if (process.platform === 'linux') {
    try {
      if (fs.existsSync('/etc/machine-id')) {
        const id = fs.readFileSync('/etc/machine-id', 'utf8').trim();
        if (id && id.length > 5) return (hardwareUUID = id.toUpperCase());
      }
      if (fs.existsSync('/var/lib/dbus/machine-id')) {
        const id = fs.readFileSync('/var/lib/dbus/machine-id', 'utf8').trim();
        if (id && id.length > 5) return (hardwareUUID = id.toUpperCase());
      }
    } catch (e) {
      // Fallback
    }
    // Some minimal/containerized Linux setups have no machine-id at all.
    // DMI product UUID is the next best universally-present identifier on
    // real hardware and most VMs (readable without root on most distros).
    try {
      if (fs.existsSync('/sys/class/dmi/id/product_uuid')) {
        const id = fs.readFileSync('/sys/class/dmi/id/product_uuid', 'utf8').trim();
        if (id && id.length > 5) return (hardwareUUID = id.toUpperCase());
      }
    } catch (e) {
      // Often root-only; fall through.
    }
  }
  try {
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance -Class Win32_ComputerSystemProduct).UUID']).toString().trim();
    if (raw && raw.length > 5) {
      return (hardwareUUID = raw.toUpperCase());
    }
  } catch (e) {
    // Fallback if PowerShell query fails
  }
  // Fail closed: never return a constant ID shared by all devices. A missing
  // HW id means enclave keys cannot be bound; callers must handle ''.
  return '';
}

function getKeySearchPaths(keyFileName) {
  if (process.platform === 'linux') {
    const home = app.getPath('home');
    return [
      path.join(home, '.config', 'AnchorMail', keyFileName),
      path.join(home, '.local', 'share', 'AnchorMail', keyFileName),
      path.join(home, 'Desktop', keyFileName),
      path.join(home, 'Downloads', keyFileName),
      path.join(home, keyFileName)
    ];
  }
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  // Order matters: the current user's own folders come first, then folders only
  // an administrator can write to, and last the legacy shared/world-writable
  // locations. A file planted in a shared folder can therefore never shadow the
  // user's real key.
  return [
    path.join(app.getPath('userData'), 'keys', keyFileName),
    path.join(process.env.APPDATA || app.getPath('appData'), 'AnchorMail', keyFileName),
    path.join(systemRoot, 'System32', 'Tasks', 'AnchorMail', keyFileName),
    path.join(systemRoot, 'System32', 'config', 'systemprofile', 'AppData', 'Local', 'AnchorMail', keyFileName),
    path.join(process.env.USERPROFILE || '', 'Desktop', keyFileName),
    path.join(process.env.USERPROFILE || '', 'Documents', keyFileName),
    path.join(process.env.USERPROFILE || '', 'Downloads', keyFileName),
    path.join(process.env.TEMP || '', 'AnchorMail', keyFileName),
    path.join(systemRoot, 'Tasks', 'AnchorMail', keyFileName),
    path.join(systemRoot, 'Temp', 'AnchorMailKeys', keyFileName)
  ];
}

// World-writable folders: any local user can create files or links here. A key
// found in one of them is migrated into the user's own folder and the original
// removed, rather than being rewritten in place (which a planted link could
// redirect onto some other file).
function isSharedKeyLocation(filePath) {
  const resolved = path.resolve(filePath).toLowerCase();
  const systemRoot = (process.env.SystemRoot || process.env.windir || 'C:\\Windows').toLowerCase();
  const temp = (process.env.TEMP || '').toLowerCase();
  return resolved.startsWith(path.join(systemRoot, 'temp').toLowerCase())
    || resolved.startsWith(path.join(systemRoot, 'tasks').toLowerCase())
    || Boolean(temp && resolved.startsWith(temp));
}

// Helper: Get path to local registration counter tracker file
function getRegistryTrackerPath() {
  if (process.platform === 'linux') {
    const home = app.getPath('home');
    const trackerDir = path.join(home, '.config', 'AnchorMailData');
    if (!fs.existsSync(trackerDir)) {
      fs.mkdirSync(trackerDir, { recursive: true, mode: 0o700 });
    }
    return path.join(trackerDir, 'registrations.json');
  }
  const appData = process.env.APPDATA || 'C:\\Users\\Public';
  const trackerDir = path.join(appData, 'AnchorMailData');
  if (!fs.existsSync(trackerDir)) {
    fs.mkdirSync(trackerDir, { recursive: true, mode: 0o700 });
  }
  return path.join(trackerDir, 'registrations.json');
}

// Helper: Read registration list for this device
function getDeviceRegistrations() {
  const trackerPath = getRegistryTrackerPath();
  if (fs.existsSync(trackerPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(trackerPath, 'utf8'));
      if (Array.isArray(data.accounts)) {
        return data.accounts;
      }
    } catch (e) {
      console.error('Tracker read error:', e.message);
    }
  }
  return [];
}

// Helper: Save registration entry for this device
function addDeviceRegistration(email, username) {
  email = normalizeEmail(email);
  username = normalizeUsername(username);
  const trackerPath = getRegistryTrackerPath();
  const accounts = getDeviceRegistrations();
  if (!accounts.some(a => a.email.toLowerCase() === email.toLowerCase())) {
    accounts.push({
      email,
      username,
      timestamp: new Date().toISOString()
    });
    fs.writeFileSync(trackerPath, JSON.stringify({ accounts }, null, 2), { encoding: 'utf8', mode: 0o600 });
  }
}

// Helper: Remove registration entry on Terminate Mail
function removeDeviceRegistration(email) {
  const trackerPath = getRegistryTrackerPath();
  let accounts = getDeviceRegistrations();
  accounts = accounts.filter(a => a.email.toLowerCase() !== email.toLowerCase());
  fs.writeFileSync(trackerPath, JSON.stringify({ accounts }, null, 2), { encoding: 'utf8', mode: 0o600 });
}

// Helper: Ensure full address has @anchormail.top suffix
function formatAnchorEmail(input) {
  if (!input) return 'user@anchormail.top';
  const clean = input.trim();
  if (clean.includes('@')) {
    const parts = clean.split('@');
    return `${parts[0]}@anchormail.top`;
  }
  return `${clean}@anchormail.top`;
}

// Helper: Verify if a valid key file exists for a given email
function verifyKeyExists(email) {
  let normalizedEmail;
  try {
    normalizedEmail = normalizeEmail(email);
  } catch {
    return false;
  }
  const cleanUser = normalizedEmail.split('@')[0];
  const keyFileName = `${cleanUser}_key.txt`;
  const priorityPaths = getKeySearchPaths(keyFileName);

  for (const p of priorityPaths) {
    if (fs.existsSync(p)) {
      const parsed = parseKeyFile(p);
      if (parsed && !parsed.hwMismatch && parsed.user?.email?.toLowerCase() === normalizedEmail) {
        return true;
      }
    }
  }
  return false;
}

// IPC Handler: Get all registered emails on this device that have valid key files
ipcMain.handle('get-device-accounts', async (event) => {
  try {
    requireTrustedSender(event);
    let accounts = getDeviceRegistrations();
    // Filter out any accounts whose key file was deleted from disk
    const validAccounts = accounts.filter((account) => verifyKeyExists(account?.email));
    
    // Update tracker if any invalid/deleted key accounts were found
    if (validAccounts.length !== accounts.length) {
      const trackerPath = getRegistryTrackerPath();
      fs.writeFileSync(trackerPath, JSON.stringify({ accounts: validAccounts }, null, 2), { encoding: 'utf8', mode: 0o600 });
    }

    return { success: true, accounts: validAccounts };
  } catch (err) {
    return { success: false, error: err.message, accounts: [] };
  }
});

// IPC Handler: Register Account - Writes to {user}_key.txt
ipcMain.handle('register-account', async (event, userData) => {
  try {
    requireTrustedSender(event);
    const username = normalizeUsername(userData?.username);
    const fullEmail = formatAnchorEmail(username);
    const namePart = fullEmail.split('@')[0];
    const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    const hwUUID = getSystemHardwareUUID();

    // Check 5 Mails Per Device Limit
    const existingAccounts = getDeviceRegistrations();
    if (existingAccounts.length >= 5 && !existingAccounts.some(a => a.email.toLowerCase() === fullEmail.toLowerCase())) {
      return {
        success: false,
        limitReached: true,
        error: 'This device has reached the max mails (5/5 accounts).'
      };
    }

    const pending = pendingRegistrations.get(fullEmail);
    if (!pending || pending.expiresAt <= Date.now()) throw new Error('Registration identity expired. Please register again.');
    // Bound pending map to avoid renderer-spam memory growth.
    if (pendingRegistrations.size > 50) {
      for (const [k, v] of pendingRegistrations) {
        if (v.expiresAt <= Date.now()) pendingRegistrations.delete(k);
      }
    }
    const randomKey = pending.secretKey;
    // The key is only ever written protected by the OS credential store. If
    // that is unavailable this fails with a clear message rather than quietly
    // saving a readable copy.
    if (!hwUUID) throw new Error('Could not read this device\'s hardware ID, so the account key cannot be bound to it.');
    const fileContent = encryptEnclaveData({ username: namePart, email: fullEmail, secretKey: randomKey }, hwUUID);

    // Key file named specifically as {user}_key.txt
    const keyFileName = `${namePart}_key.txt`;
    const savedPath = writeKeyFileWithFallback(keyFileName, fileContent, systemRoot);

    addDeviceRegistration(fullEmail, namePart);

    return {
      success: true,
      path: savedPath,
      key: randomKey,
      user: { username: namePart, email: fullEmail }
    };
  } catch (error) {
    return {
      success: false,
      error: error.message
    };
  }
});

// IPC Handler: Import a synced account (6-digit code from another device)
ipcMain.handle('import-synced-account', async (event, request) => {
  try {
    requireTrustedSender(event);
    const email = String(request?.email || '').trim().toLowerCase();
    const secretKey = String(request?.secretKey || '').trim();
    if (!EMAIL_PATTERN.test(email)) throw new Error('Invalid AnchorMail address.');
    if (!isValidSecretKey(secretKey)) throw new Error('Invalid account key.');

    // Same 5-accounts-per-device cap as register-account below - this path
    // (syncing an already-existing account onto the device via its 6-digit
    // code) used to skip the check entirely, so it was a straightforward way
    // to blow past the limit that register-account otherwise enforced.
    const existingAccounts = getDeviceRegistrations();
    if (existingAccounts.length >= 5 && !existingAccounts.some(a => a.email.toLowerCase() === email)) {
      return {
        success: false,
        limitReached: true,
        error: 'This device has reached the max mails (5/5 accounts).'
      };
    }

    const namePart = email.split('@')[0];
    const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    const hwUUID = getSystemHardwareUUID();

    // Same rule as register-account: only ever stored protected by the OS
    // credential store, never as a readable fallback.
    if (!hwUUID) throw new Error('Could not read this device\'s hardware ID, so the account key cannot be bound to it.');
    const fileContent = encryptEnclaveData({ username: namePart, email, secretKey }, hwUUID);

    const keyFileName = `${namePart}_key.txt`;
    const savedPath = writeKeyFileWithFallback(keyFileName, fileContent, systemRoot);

    addDeviceRegistration(email, namePart);

    return {
      success: true,
      path: savedPath,
      key: secretKey,
      user: { username: namePart, email }
    };
  } catch (error) {
    return {
      success: false,
      error: error.message
    };
  }
});

// Removable-device roots on Linux (USB sticks, external drives, SD cards),
// mirroring the Windows full-drive scan: /media and /run/media hold
// desktop-mounted devices, /mnt covers manually mounted ones.
function getLinuxRemovableRoots() {
  const roots = [];
  const user = path.basename(app.getPath('home')) || process.env.USER || process.env.LOGNAME || '';
  const candidates = [
    ...(user ? [path.join('/media', user), path.join('/run/media', user)] : []),
    '/mnt'
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory() && !roots.includes(candidate)) {
        roots.push(candidate);
      }
    } catch {}
  }
  // Also cover media mounted under a different username (shared machines).
  for (const base of ['/media', '/run/media']) {
    let entries = [];
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {}
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(base, entry.name);
      if (!roots.includes(full)) {
        try {
          if (fs.statSync(full).isDirectory()) roots.push(full);
        } catch {}
      }
    }
  }
  return roots;
}

// Helper function to search recursively for *_key.txt down a directory tree.
// Async so each directory's readdir yields the event loop back to Electron's
// main-process message pump (window controls, tray, IPC) instead of blocking
// it for the whole walk. A per-root time/entry budget bounds worst case on a
// huge or slow drive.
const KEY_SEARCH_BUDGET_MS = 8000;
const KEY_SEARCH_MAX_ENTRIES = 50000;

function createKeySearchBudget() {
  return { deadline: Date.now() + KEY_SEARCH_BUDGET_MS, entries: 0 };
}

async function searchDirectoryForKey(dirPath, targetEmail = null, depth = 0, maxDepth = 4, budget = null) {
  if (!budget) budget = createKeySearchBudget();
  if (depth > maxDepth || Date.now() > budget.deadline || budget.entries > KEY_SEARCH_MAX_ENTRIES) return null;
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      budget.entries += 1;
      if (budget.entries > KEY_SEARCH_MAX_ENTRIES || Date.now() > budget.deadline) return null;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isFile()) {
        const lowerName = entry.name.toLowerCase();
        if (lowerName.endsWith('_key.txt') || lowerName === 'key.txt' || (lowerName.includes('anchor') && lowerName.endsWith('.txt'))) {
          const parsed = parseKeyFile(fullPath, { encryptedOnly: true });
          if (parsed && !parsed.hwMismatch) {
            if (!targetEmail || parsed.user.email.toLowerCase() === targetEmail.toLowerCase()) {
              return { path: fullPath, ...parsed };
            }
          }
        }
      } else if (entry.isDirectory()) {
        const lowerName = entry.name.toLowerCase();
        if (lowerName.includes('system volume') || lowerName.includes('recycle') || lowerName === 'winsxs' || lowerName === 'node_modules') continue;
        if (lowerName === 'proc' || lowerName === 'sys' || lowerName === 'dev' || lowerName === 'snap' || lowerName === 'lost+found') continue;

        const found = await searchDirectoryForKey(fullPath, targetEmail, depth + 1, maxDepth, budget);
        if (found) return found;
      }
    }
  } catch (e) {
    // Permission denied
  }
  return null;
}

// IPC Handler: Comprehensive key search with support for specific email key file lookup
ipcMain.handle('scan-for-key', async (event, targetEmail) => {
  try {
    requireTrustedSender(event);
    const normalizedTarget = targetEmail ? normalizeEmail(targetEmail) : null;
    const cleanUser = normalizedTarget ? normalizedTarget.split('@')[0] : '';
    const keyFileName = cleanUser ? `${cleanUser}_key.txt` : 'key.txt';
    const priorityPaths = getKeySearchPaths(keyFileName);

    let hardwareMismatch = false;

    for (const p of priorityPaths) {
      if (fs.existsSync(p)) {
        const parsed = parseKeyFile(p);
        if (parsed?.hwMismatch) {
          hardwareMismatch = true;
          continue;
        }
        if (parsed && !parsed.hwMismatch) {
          if (!normalizedTarget || parsed.user.email.toLowerCase() === normalizedTarget) {
            addDeviceRegistration(parsed.user.email, parsed.user.username);
            return { found: true, path: p, ...parsed };
          }
        }
      }
    }

    const searchRoot = process.platform === 'linux' ? app.getPath('home') : (process.env.SystemRoot || process.env.windir || 'C:\\Windows');
    const homeSearch = await searchDirectoryForKey(searchRoot, normalizedTarget, 0, 3);
    if (homeSearch && !homeSearch.hwMismatch) {
      addDeviceRegistration(homeSearch.user.email, homeSearch.user.username);
      return { found: true, ...homeSearch };
    }

    // Linux equivalent of the Windows every-drive scan: walk mounted
    // removable devices (USB sticks, external drives, SD cards).
    if (process.platform === 'linux') {
      for (const root of getLinuxRemovableRoots()) {
        const found = await searchDirectoryForKey(root, normalizedTarget, 0, 3);
        if (found && !found.hwMismatch) {
          addDeviceRegistration(found.user.email, found.user.username);
          return { found: true, ...found };
        }
      }
    }

    if (process.platform !== 'linux') {
      const driveLetters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
      for (const letter of driveLetters) {
        const drivePath = `${letter}:\\`;
        if (!fs.existsSync(drivePath)) continue;

        const driveSearchResult = await searchDirectoryForKey(drivePath, normalizedTarget, 0, 3);
        if (driveSearchResult && !driveSearchResult.hwMismatch) return { found: true, ...driveSearchResult };
      }
    }

    return {
      found: false,
      hardwareMismatch,
      error: hardwareMismatch ? 'This key was generated for a different hardware UUID.' : undefined
    };
  } catch (err) {
    console.error('Key search error:', err);
    return { found: false, error: err.message };
  }
});

// Opportunistically re-saves a key file in the current (safeStorage-backed)
// format when it's successfully read in an older one - same secret key, no
// account/mail impact, just closes the weak-encryption/plaintext exposure on
// every device the moment it next opens the app, with no user action needed.
function upgradeKeyFileIfPossible(filePath, currentContent, user, key, currentHW) {
  try {
    if (currentContent.includes('Algorithm: OS-SafeStorage')) return;
    if (!safeStorage.isEncryptionAvailable()) return;
    const upgraded = encryptEnclaveData({ username: user.username, email: user.email, secretKey: key }, currentHW);
    if (isSharedKeyLocation(filePath)) {
      const trustedDir = getKeyStorageTargetDirs()[0];
      fs.mkdirSync(trustedDir, { recursive: true, mode: 0o700 });
      const trustedPath = ensureContained(trustedDir, path.join(trustedDir, path.basename(filePath)));
      fs.writeFileSync(trustedPath, upgraded, { encoding: 'utf8', mode: 0o600 });
      // unlink removes a link itself, never what it points at.
      fs.unlinkSync(filePath);
      return;
    }
    fs.writeFileSync(filePath, upgraded, { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    console.error(`[Key File Upgrade Error] ${filePath}:`, err.message);
  }
}

// Helper to parse key.txt content & check hardware UUID
function parseKeyFile(filePath, options = {}) {
  try {
    // A key file is a few hundred bytes; never read anything larger, so a wide
    // scan cannot be made to load a huge file.
    if (fs.statSync(filePath).size > 64 * 1024) return null;
    const content = fs.readFileSync(filePath, 'utf8');
    const currentHW = getSystemHardwareUUID();
    const isProtected = content.includes('BEGIN ANCHOR ENCRYPTED ENCLAVE KEY');
    // Files found by a wide disk scan are only trusted when they are protected
    // by the OS credential store - something an attacker cannot forge for this
    // user. Plain/legacy-format files are never picked up from arbitrary places.
    if (options.encryptedOnly && !(isProtected && content.includes('Algorithm: OS-SafeStorage'))) return null;

    if (isProtected) {
      const decryptedData = decryptEnclaveData(content, currentHW);
      if (!decryptedData) return { hwMismatch: true };
      if (!isValidSecretKey(decryptedData.secretKey) || !EMAIL_PATTERN.test(String(decryptedData.email || ''))) return null;
      const user = { username: decryptedData.username, email: decryptedData.email };
      if (!decryptedData.hwMismatch) {
        upgradeKeyFileIfPossible(filePath, content, user, decryptedData.secretKey, currentHW);
      }
      return {
        user,
        key: decryptedData.secretKey,
        hwMismatch: Boolean(decryptedData.hwMismatch)
      };
    }
    if (!content.includes('ANCHOR MAIL SYSTEM LICENSE KEY') && !content.includes('Secret Key:')) return null;

    const usernameMatch = content.match(/Registered User:\s*(.+)/);
    const emailMatch = content.match(/User Email:\s*(.+)/);
    const keyMatch = content.match(/Secret Key:\s*(.+)/);
    const hwMatch = content.match(/Hardware UUID:\s*(.+)/);
    // Default-deny: a key file without a HW binding must not be accepted.
    let hwMismatch = true;

    if (hwMatch) {
      const fileHW = hwMatch[1].trim().toUpperCase();
      if (!fileHW) {
        // No hardware ID was available when this key was written (e.g. no
        // readable /etc/machine-id on this Linux system) - there is nothing
        // to bind against, so don't lock the account out over it.
        hwMismatch = false;
      } else if (currentHW && fileHW === currentHW.trim().toUpperCase()) {
        hwMismatch = false;
      }
    }

    // A file without a real, well-formed key and address is not a key file.
    if (!keyMatch || !emailMatch) return null;
    const userEmail = formatAnchorEmail(emailMatch[1].trim());
    const userName = usernameMatch ? usernameMatch[1].trim() : userEmail.split('@')[0];
    const legacyKey = keyMatch[1].trim();
    if (!isValidSecretKey(legacyKey) || !EMAIL_PATTERN.test(userEmail)) return null;

    if (!hwMismatch && keyMatch) {
      upgradeKeyFileIfPossible(filePath, content, { username: userName, email: userEmail }, legacyKey, currentHW);
    }

    return {
      user: {
        username: userName,
        email: userEmail,
      },
      key: legacyKey,
      hwMismatch
    };
  } catch (err) {
    return null;
  }
}

// IPC Handler: Open Key Directory in Windows Explorer / File Manager
ipcMain.handle('open-key-directory', async (event, keyPath) => {
  try {
    requireTrustedSender(event);
    const parsed = keyPath && getKeySearchPaths(path.basename(keyPath)).find((candidate) => path.resolve(candidate) === path.resolve(keyPath));
    if (parsed && fs.existsSync(parsed)) {
      shell.showItemInFolder(parsed);
    } else {
      const fallback = process.platform === 'linux'
        ? path.join(app.getPath('home'), '.config')
        : path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'Tasks');
      shell.openPath(fallback);
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// IPC Handler: Save attachment asking user for save location dialog
ipcMain.handle('download-attachment', async (event, { name, dataUrl }) => {
  try {
    requireTrustedSender(event);
    const safeName = path.basename(String(name || 'attachment')).replace(/[<>:"/\\|?*]/g, '_').replace(/[\u0000-\u001f]/g, '_').slice(0, 255) || 'attachment';
    if (typeof dataUrl !== 'string' || !/^data:[^;,]{0,127};base64,/.test(dataUrl)) throw new Error('Attachment data is invalid.');
    const base64Data = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (base64Data.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4) throw new Error('Attachment exceeds the 10 MB limit.');
    const buffer = Buffer.from(base64Data, 'base64');
    if (buffer.length > MAX_ATTACHMENT_BYTES) throw new Error('Attachment exceeds the 10 MB limit.');
    const userHome = process.env.HOME || process.env.USERPROFILE || 'C:\\Users\\Public';
    const defaultDownloads = path.join(userHome, 'Downloads', safeName);
    
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Save Attachment',
      defaultPath: defaultDownloads,
      buttonLabel: 'Save Attachment'
    });

    if (canceled || !filePath) {
      return { success: false, canceled: true };
    }

    fs.writeFileSync(filePath, buffer, { mode: 0o600 });
    
    shell.showItemInFolder(filePath);
    return { success: true, savePath: filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// IPC Handler: Terminate Mail (Deletes {user}_key.txt & removes from registration counter)
ipcMain.handle('terminate-mail', async (event, { email }) => {
  try {
    requireTrustedSender(event);
    const normalizedEmail = normalizeEmail(email);
    const cleanUser = normalizedEmail.split('@')[0];
    const keyFileName = `${cleanUser}_key.txt`;
    const possibleKeyPaths = getKeySearchPaths(keyFileName);
    const failedPaths = [];

    for (const p of possibleKeyPaths) {
      if (p && fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch (e) {
          console.error(`Error unlinking ${p}:`, e.message);
          failedPaths.push(p);
        }
      }
    }

    removeDeviceRegistration(normalizedEmail);
    pendingRegistrations.delete(normalizedEmail);

    // Return remaining accounts on this device after termination
    const remainingAccounts = getDeviceRegistrations();

    return {
      success: failedPaths.length === 0,
      error: failedPaths.length > 0 ? 'The account was deleted remotely, but one or more local key files could not be removed.' : undefined,
      failedPaths,
      remainingAccounts
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Undoes a registration that the server then refused (for example a reserved
// address such as system@): the key file and the entry in this device's account
// list that were created a moment earlier. The key is checked first, so this can
// never remove an account whose key is a different one.
ipcMain.handle('remove-local-account', async (event, emailInput, expectedSecretKey) => {
  try {
    requireTrustedSender(event);
    const normalizedEmail = normalizeEmail(emailInput);
    const keyFileName = `${normalizedEmail.split('@')[0]}_key.txt`;
    for (const filePath of getKeySearchPaths(keyFileName)) {
      if (!filePath || !fs.existsSync(filePath)) continue;
      const parsed = parseKeyFile(filePath);
      if (parsed?.user?.email?.toLowerCase() !== normalizedEmail) continue;
      if (expectedSecretKey && parsed.key !== expectedSecretKey) continue;
      try { fs.unlinkSync(filePath); } catch (error) { console.error(`Could not remove ${filePath}:`, error.message); }
    }
    removeDeviceRegistration(normalizedEmail);
    pendingRegistrations.delete(normalizedEmail);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('find-account-key', async (event, targetEmail) => {
  try {
    requireTrustedSender(event);
    const normalizedTarget = normalizeEmail(targetEmail);
    const keyFileName = `${normalizedTarget.split('@')[0]}_key.txt`;
    let hardwareMismatch = false;

    for (const filePath of getKeySearchPaths(keyFileName)) {
      if (!fs.existsSync(filePath)) continue;
      const parsed = parseKeyFile(filePath);
      if (parsed?.hwMismatch) {
        hardwareMismatch = true;
        continue;
      }
      if (parsed?.user?.email?.toLowerCase() === normalizedTarget) {
        addDeviceRegistration(parsed.user.email, parsed.user.username);
        return { found: true, path: filePath, ...parsed };
      }
    }

    return {
      found: false,
      hardwareMismatch,
      error: hardwareMismatch ? 'This key was generated for a different hardware UUID.' : undefined
    };
  } catch (err) {
    return { found: false, error: err.message };
  }
});

ipcMain.handle('open-external', async (event, rawUrl) => {
  requireTrustedSender(event);
  const url = new URL(String(rawUrl || ''));
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS links may be opened.');
  await shell.openExternal(url.href);
  return { success: true };
});

// The window never needs camera, microphone, location, etc. Deny every web
// permission except writing to the clipboard (the "copy" buttons), and never let
// any content attach a <webview> or open a second window.
const ALLOWED_WEB_PERMISSIONS = new Set(['clipboard-sanitized-write']);
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (attachEvent) => attachEvent.preventDefault());
});

// The only network destination the app is allowed to reach is AnchorMail's own
// server. Anything else - a tracker, an analytics call, a library that phones
// home, a remote image that slipped past the mail sanitizer - is refused here,
// whatever the page asks for. Local app content (file:, data:, blob:) is
// always fine. Only the host is ever logged, never the full address.
const ALLOWED_NETWORK_HOSTS = new Set(['anchormail.top', 'www.anchormail.top']);
const blockedNetworkHosts = new Set();
function isAllowedRequest(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (['file:', 'data:', 'blob:', 'devtools:'].includes(url.protocol)) return true;
  if (!app.isPackaged && url.origin === 'http://localhost:5173') return true;
  if (!app.isPackaged && url.origin === 'ws://localhost:5173') return true;
  return url.protocol === 'https:' && !url.port && ALLOWED_NETWORK_HOSTS.has(url.hostname.toLowerCase());
}

app.whenReady().then(() => {
  app.configureHostResolver({ secureDnsMode: 'automatic', secureDnsServers: SECURE_DNS_SERVERS });
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (isAllowedRequest(details.url)) return callback({});
    try {
      const host = new URL(details.url).hostname;
      if (!blockedNetworkHosts.has(host)) {
        blockedNetworkHosts.add(host);
        console.warn(`[Network Allowlist] Blocked a request to ${host}`);
      }
    } catch {
      // Unparseable address: blocked all the same.
    }
    callback({ cancel: true });
  });
  // Spell-check dictionaries would otherwise be downloaded from Google's servers.
  session.defaultSession.setSpellCheckerDictionaryDownloadURL(`${UPDATE_ORIGIN}/spellcheck-dictionaries/`);
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => callback(ALLOWED_WEB_PERMISSIONS.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => ALLOWED_WEB_PERMISSIONS.has(permission));
  if (process.platform === 'win32') app.setAppUserModelId('com.anchormail.app');
  createSplashWindow();
  installLinuxDesktopEntry();
  createWindow();
  createTray();
  startBackgroundMailChecks();

  app.on('activate', () => {
    showMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform === 'darwin' && isQuitting) app.quit();
});

app.on('before-quit', () => { isQuitting = true; });
