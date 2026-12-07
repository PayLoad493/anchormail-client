// Push notifications for every account on the phone, not just the one on screen.
// Each account registers the phone's push token with its own signature, and a
// notification carries a fingerprint (see server/pushHint.mjs) that says which
// account it is for, so tapping it can open that account.
const API_BASE = 'https://anchormail.top';

export async function pushAccountHint(email) {
  const text = `AnchorMail push account\0${String(email || '').toLowerCase().trim()}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  let binary = '';
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 22);
}

// Which of these accounts a notification's fingerprint belongs to ('' if none).
export async function accountForHint(accounts, hint) {
  if (!hint) return '';
  for (const account of accounts || []) {
    if (await pushAccountHint(account.email) === hint) return String(account.email).toLowerCase();
  }
  return '';
}

// Signs and sends one register/unregister call for one account. Deliberately not
// authenticatedFetch: a background call for an account that is not on screen
// must not lock, suspend or reload the screen.
export async function sendPushRegistration(sign, account, token, action = 'register', fetchImpl = fetch) {
  const email = String(account?.email || '').toLowerCase();
  if (!email || !account?.secretKey || !token) return false;
  const path = `/api/push/${action}`;
  const body = JSON.stringify(action === 'register' ? { email, token, platform: 'android' } : { email, token });
  const signed = await sign({ method: 'POST', path, body, email, secretKey: account.secretKey });
  if (!signed?.success) return false;
  const response = await fetchImpl(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...signed.headers },
    body
  });
  return response.ok;
}
