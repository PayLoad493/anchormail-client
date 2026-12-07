import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as pinSync from '../src/utils/pinSync.js';

const calls = [];
let account = { hasPin: false, required: false };
const originalWindow = globalThis.window;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  calls.length = 0;
  account = { hasPin: false, required: false };
  globalThis.window = {
    anchorMail: { signApiRequest: async () => ({ success: true, headers: {} }) },
    location: { reload() {} }
  };
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(url);
    calls.push(pathname);
    const body = pathname.endsWith('/pin/status')
      ? { success: true, ...account }
      : { success: true, correct: true };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
});

afterEach(() => {
  globalThis.window = originalWindow;
  globalThis.fetch = originalFetch;
});

test('a PIN is never created for an account that has none', async () => {
  account = { hasPin: false, required: false };
  await pinSync.syncAccountPin('b@anchormail.top', 'KEY', '1234');
  assert.deepEqual(calls, ['/api/account/pin/status']);
  assert.ok(!calls.some(path => path.endsWith('/pin/set')), 'no PIN may be set on the account');
});

test('an account with its own PIN only ever gets a check of the PIN typed for it', async () => {
  account = { hasPin: true, required: true };
  await pinSync.syncAccountPin('a@anchormail.top', 'KEY', '1234');
  assert.deepEqual(calls, ['/api/account/pin/status', '/api/account/pin/verify']);

  // A device that is already trusted is not asked anything further.
  calls.length = 0;
  account = { hasPin: true, required: false };
  await pinSync.syncAccountPin('a@anchormail.top', 'KEY', '1234');
  assert.deepEqual(calls, ['/api/account/pin/status']);
});

test('nothing happens without the three things it needs', async () => {
  await pinSync.syncAccountPin('', 'KEY', '1234');
  await pinSync.syncAccountPin('a@anchormail.top', '', '1234');
  await pinSync.syncAccountPin('a@anchormail.top', 'KEY', '');
  assert.deepEqual(calls, []);
});

test('the function that used to copy a PIN to every account on the device is gone', () => {
  assert.equal(pinSync.propagatePinToDeviceAccounts, undefined);
  assert.deepEqual(Object.keys(pinSync).sort(), ['syncAccountPin']);
});
