export default async function authenticatedFetch(url, options = {}, email, secretKey) {
  if (!window.anchorMail || !email || !secretKey) throw new Error('Mailbox authentication is unavailable.');
  const doSignedFetch = async () => {
    const method = String(options.method || 'GET').toUpperCase();
    const body = options.body || '';
    const parsedUrl = new URL(url);
    const result = await window.anchorMail.signApiRequest({
      method,
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      body,
      email,
      secretKey
    });
    if (!result.success) throw new Error(result.error);
    return fetch(url, {
      ...options,
      method,
      cache: options.cache || 'no-store',
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
        ...result.headers
      }
    });
  };

  let response = await doSignedFetch();
  if (response.status === 401) {
    const body = await response.clone().json().catch(() => null);
    if (body?.error && /account authentication has not been enrolled/i.test(body.error)) {
      const enrolled = await enrollAccountAuth(url, email, secretKey);
      if (enrolled) response = await doSignedFetch();
    }
  }
  if (response.status === 403) {
    const body = await response.clone().json().catch(() => null);
    // The server refused because the account is suspended: tell the app, which
    // swaps the mailbox for the support screen.
    if (body?.code === 'ACCOUNT_SUSPENDED' && body.suspension) {
      window.dispatchEvent(new CustomEvent('anchormail-suspended', { detail: { email, suspension: body.suspension } }));
    }
    if (body?.code === 'DEVICE_REVOKED') {
      // Someone (very possibly the user, from another device) kicked this
      // one off the account. Wipe the local key immediately so a lost/stolen
      // device that later runs the app again finds nothing to decrypt with,
      // then force back to the login/register screen. The reload discards
      // this whole page anyway, but return here too so no caller briefly
      // sees (and surfaces) the stale 403 in the moment before it does.
      await window.anchorMail?.terminateMail?.({ email }).catch(() => {});
      // Without this, this same device's id stays on that account's revoked
      // list forever - re-adding the account here later would just get
      // silently rejected again the exact same way. Scoped to just this
      // email so other accounts on the same install keep the id they
      // already know this device by.
      await window.anchorMail?.regenerateDeviceId?.(email).catch(() => {});
      window.location.reload();
      return response;
    }
  }
  return response;
}

async function enrollAccountAuth(url, email, secretKey) {
  try {
    const origin = new URL(url).origin;
    const challengeRes = await fetch(`${origin}/api/user/auth-challenge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });
    const challengeData = await challengeRes.json().catch(() => ({}));
    if (!challengeRes.ok || !challengeData.success || !window.anchorMail?.completeAuthChallenge) return false;

    const resolved = await window.anchorMail.completeAuthChallenge({
      email,
      secretKey,
      challenge: challengeData.challenge
    });
    if (!resolved?.success) return false;

    const enrollRes = await fetch(`${origin}/api/user/auth-enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        challengeId: challengeData.challengeId,
        token: resolved.token,
        publicKey: resolved.publicKey
      })
    });
    const enrollData = await enrollRes.json().catch(() => ({}));
    return enrollRes.ok && enrollData.success === true;
  } catch (err) {
    console.warn('[Auth Auto-Enroll] Failed:', err.message);
    return false;
  }
}