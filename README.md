# Anchor Mail (client)

> **For malware and security checking only. You are not allowed to use this code.**
> You may read it, and build it privately to check it. Do not use, copy, modify, share or sell it. See [LICENSE](LICENSE).

The desktop (Windows, Linux) and Android apps for [Anchor Mail](https://anchormail.top), an end-to-end encrypted email service. This repository contains the **client only**, so anyone can check how keys are made and how mail is encrypted. The server is not included.

## How the encryption works

- Each account has one secret key, generated on your device. X25519 (encryption) and Ed25519 (signing) keys are derived from it.
- A message between Anchor Mail users is encrypted with a random AES-256-GCM key, which is wrapped for each recipient using X25519 and HKDF-SHA256, then signed by the sender.
- The app remembers each contact's key the first time it sees it and warns you if it changes.
- On desktop the account key is stored with the operating system's credential protection.
- **Not end-to-end:** mail from other email services arrives unencrypted and is encrypted for you by the server. The server also handles delivery metadata (who, to whom, when).

Where to look: [`e2ee.mjs`](e2ee.mjs), [`main.js`](main.js) (desktop), [`src/utils/mobileBridge.js`](src/utils/mobileBridge.js) (Android), [`src/utils/deviceSync.js`](src/utils/deviceSync.js) (moving an account between devices).

## Building it to check it

Only for verifying what the app does. Needs Node.js 22 or newer.

```bash
npm ci
npm test
npm run build           # web interface
npm run electron:start  # run the desktop app locally
```

The app talks to the live Anchor Mail service and only accepts updates signed with Anchor Mail's key. Do not use test builds to access other people's accounts or data.

## Security

Please report problems privately; see [SECURITY.md](SECURITY.md).

## Licence

Source-available for inspection only, all rights reserved. This is **not** an open-source licence. See [LICENSE](LICENSE). Some bundled components have their own terms, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
