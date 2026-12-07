import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import DesktopTitleBar from './DesktopTitleBar';

// onVerify, when given, replaces the local device-only PIN check with a
// server-verified one for a SPECIFIC account (see App.jsx's
// requireAccountUnlock/pendingAccountSwitch) - opening a different mailbox
// this device hasn't proven the account's PIN for yet needs to actually ask
// the account, not just check whatever this device's own local App Lock
// hash happens to be (which may not even be this account's PIN at all).
export default function AppLockScreen({ onUnlock, onForceLogout, onVerify, subtitle }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [verifying, setVerifying] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (verifying || !pin) return;
    setVerifying(true);
    setError('');
    try {
      if (onVerify) {
        const result = await onVerify(pin);
        if (result?.correct) {
          onUnlock(pin);
          return;
        }
        setError(result?.error || 'Incorrect PIN.');
        setPin('');
        return;
      }
      const result = await window.anchorMail?.verifyAppLockPin?.(pin);
      // Older builds (before the 3-strikes logout) returned a plain
      // boolean - keep accepting that shape too.
      const correct = typeof result === 'boolean' ? result : Boolean(result?.correct);
      if (correct) {
        // Passed along so a plain local unlock (the common cold-boot case)
        // can also quietly reconcile the CURRENT account's server-side PIN
        // in the background - see syncAccountPin in App.jsx. Without this,
        // that account's server PIN was never touched again after its first
        // setup, so it could silently drift from whatever this device's
        // local PIN gets changed to later.
        onUnlock(pin);
        return;
      }
      if (result?.shouldLogOut) {
        setError('Too many incorrect attempts. Signing out for security...');
        setTimeout(() => onForceLogout?.(), 1200);
        return;
      }
      setError('Incorrect PIN.');
      setPin('');
    } catch (err) {
      setError(err.message || 'Could not verify the PIN.');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="app">
      <DesktopTitleBar />
      <div className="page-content flex flex-col items-center justify-center px-4">
        <div className="animate-rise flex w-full max-w-[260px] flex-col items-center">
          <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-full bg-white/[0.06] text-vault-text-100">
            <Lock className="h-5 w-5" strokeWidth={1.7} />
          </div>
          <h3 className="text-lg font-semibold tracking-tight text-vault-text-100">Anchor Mail is locked</h3>
          <p className="mt-1 text-center text-[13px] text-vault-text-400">{subtitle || 'Enter your PIN to continue.'}</p>
          <form onSubmit={handleSubmit} className="mt-6 w-full space-y-3">
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              maxLength={9}
              value={pin}
              onChange={(e) => { setPin(e.target.value.slice(0, 9)); setError(''); }}
              placeholder="PIN"
              aria-label="PIN"
              className="h-12 w-full rounded-xl bg-white/[0.04] text-center text-lg tracking-[0.5em] text-vault-text-100 outline-none ring-1 ring-inset ring-white/[0.07] transition-shadow duration-150 placeholder:text-sm placeholder:tracking-normal placeholder:text-vault-text-500 focus:bg-white/[0.06] focus:ring-vault-brass-400/50"
            />
            {error && <p className="text-center text-[13px] text-red-300" role="alert">{error}</p>}
            <button
              type="submit"
              disabled={verifying || pin.length < 4}
              className="flex h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-vault-brass-400 text-sm font-medium text-vault-ink-950 transition-[background-color,transform,opacity] duration-150 hover:bg-vault-brass-300 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45"
            >
              {verifying ? 'Checking...' : 'Unlock'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
