import authenticatedFetch from './authenticatedFetch.js';

const API_BASE = 'https://anchormail.top';

// Best-effort, silent check of ONE account's server-side PIN (see
// /api/account/pin/*) with a PIN the person just typed for that same account.
// If it matches, this device is quietly trusted so they are not asked twice.
//
// It never creates a PIN. A PIN belongs to one account and is only ever set by
// the person, for that account, in Settings - it must not spread to an account
// that has none just because another account (or the device's App Lock) has one.
export async function syncAccountPin(email, secretKey, pin) {
  if (!email || !secretKey || !pin) return;
  try {
    const statusRes = await authenticatedFetch(
      `${API_BASE}/api/account/pin/status?email=${encodeURIComponent(email)}`,
      {},
      email,
      secretKey
    );
    const status = await statusRes.json().catch(() => null);
    if (!status?.success) return;
    if (status.hasPin && status.required) {
      await authenticatedFetch(`${API_BASE}/api/account/pin/verify`, {
        method: 'POST',
        body: JSON.stringify({ email, pin })
      }, email, secretKey).catch(() => {});
    }
  } catch {
    // Silent by design - this is a background convenience sync, not a user-facing action.
  }
}
