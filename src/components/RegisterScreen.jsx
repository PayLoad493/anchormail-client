import React, { useState, useEffect } from 'react';
import {
  Anchor, Key, CheckCircle2,
  ArrowRight, ArrowLeft, AlertCircle, ShieldAlert, Users, ChevronRight, Smartphone, Plus, Lock, ShieldCheck
} from 'lucide-react';
import Button from './ui/Button';
import { redeemSyncCode } from '../utils/deviceSync';

const API_BASE = import.meta.env.VITE_API_BASE_URL || 'https://anchormail.top';

// Addresses AnchorMail uses for itself (same list as the server's).
const RESERVED_NAMES = new Set([
  'support', 'legal', 'privacy', 'security', 'system', 'admin', 'postmaster', 'abuse', 'noreply',
  'root', 'info', 'contact', 'hello', 'help', 'billing', 'mail', 'webmaster', 'hostmaster'
]);

export default function RegisterScreen({ onRegisterSuccess }) {
  const [username, setUsername] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [limitReached, setLimitReached] = useState(false);
  const [registeredData, setRegisteredData] = useState(null);
  const [existingAccounts, setExistingAccounts] = useState([]);
  const [failedAccountImages, setFailedAccountImages] = useState(new Set());
  const [recoveryCode, setRecoveryCode] = useState('');
  const [showRecovery, setShowRecovery] = useState(false);
  const [syncCode, setSyncCode] = useState('');
  const [showSync, setShowSync] = useState(false);
  const [syncEmail, setSyncEmail] = useState('');
  const [syncStatus, setSyncStatus] = useState(null);
  const [syncingSync, setSyncingSync] = useState(false);
  const [showRegisterForm, setShowRegisterForm] = useState(false);
  const [selectingEmail, setSelectingEmail] = useState('');
  const [keyRevealed, setKeyRevealed] = useState(false);

  // Desktop gets a Steam-style "choose an account" screen up front when
  // accounts already exist on this machine; mobile keeps its existing flow.
  const isDesktopClient = Boolean(window.anchorMail && !window.anchorMail.isMobile);
  const showPicker = isDesktopClient && !registeredData && existingAccounts.length > 0 && !showRegisterForm;

  // Fetch accounts already registered on this device
  useEffect(() => {
    async function loadAccounts() {
      if (window.anchorMail) {
        try {
          const res = await window.anchorMail.getDeviceAccounts();
          if (res.success && Array.isArray(res.accounts)) {
            const accounts = await Promise.all(res.accounts.map(async (account) => {
              try {
                const response = await fetch(`${API_BASE}/api/user/profile?email=${encodeURIComponent(account.email)}`);
                const data = await response.json();
                return {
                  ...account,
                  profilePic: data.success ? data.profile?.profilePic || null : null
                };
              } catch (error) {
                console.warn(`Profile image load failed for ${account.email}:`, error);
                return { ...account, profilePic: null };
              }
            }));
            setExistingAccounts(accounts);
          }
        } catch (e) {
          console.error('Failed to get device accounts:', e);
        }
      }
    }
    loadAccounts();
  }, []);

  const handleSelectAccount = async (account) => {
    setLoading(true);
    setSelectingEmail(account.email);
    setError('');
    try {
      if (window.anchorMail) {
        const res = await window.anchorMail.scanForKey(account.email);
        if (res && res.found) {
          onRegisterSuccess(res.user, res.path, res.key);
          return;
        } else {
          setError(`Key file for ${account.email} was missing or deleted. Cannot log in.`);
          // Refresh list of valid accounts
          const listRes = await window.anchorMail.getDeviceAccounts();
          if (listRes.success) setExistingAccounts(listRes.accounts);
          return;
        }
      }
      setError('Key validation requires desktop client.');
    } catch (err) {
      setError('Failed to load key for selected account.');
    } finally {
      setLoading(false);
      setSelectingEmail('');
    }
  };

  const handleInputChange = (e) => {
    const rawVal = e.target.value;
    const sanitized = rawVal.replace(/[^a-zA-Z0-9]/g, '');
    setUsername(sanitized);
  };

  const cleanInput = username.trim().toLowerCase();
  const fullEmail = cleanInput
    ? (cleanInput.includes('@') ? cleanInput : `${cleanInput}@anchormail.top`)
    : '@anchormail.top';
  const namePart = cleanInput ? cleanInput.split('@')[0] : '';

  const handleRegister = async (e) => {
    e.preventDefault();
    setError('');
    setLimitReached(false);

    if (!cleanInput) {
      setError('Please enter a valid email or username.');
      return;
    }

    // Addresses AnchorMail itself uses can never be registered. Say so before
    // anything is created on this device (the server enforces it as well).
    if (RESERVED_NAMES.has(namePart)) {
      setError('That address is reserved for AnchorMail itself. Please choose another name.');
      return;
    }

    setLoading(true);

    let localResult = null;
    try {
      if (window.anchorMail) {
        const existingKey = await window.anchorMail.findAccountKey(fullEmail);
        if (existingKey?.found) {
          onRegisterSuccess(existingKey.user, existingKey.path, existingKey.key);
          return;
        }
        if (existingKey?.hardwareMismatch) {
          throw new Error(existingKey.error || 'This account key belongs to a different device.');
        }
      }

      if (!window.anchorMail) throw new Error('Secure registration requires the AnchorMail desktop client.');
      const identity = await window.anchorMail.prepareRegistration(namePart);
      if (!identity?.success) throw new Error(identity?.error || 'Could not prepare account security.');

      localResult = await window.anchorMail.registerAccount({ username: cleanInput });
      if (!localResult?.success) {
        if (localResult?.limitReached) setLimitReached(true);
        throw new Error(localResult?.error || 'Could not save the account key. No mailbox was created.');
      }

      const registration = await window.anchorMail.completeRegistration({
        email: fullEmail,
        username: namePart,
        encryptionPublicKey: identity.encryptionPublicKey,
        authPublicKey: identity.authPublicKey
      });
      if (!registration?.success) throw new Error(registration?.error || 'Mailbox creation failed.');

      setLoading(false);
      setRegisteredData(localResult);
      onRegisterSuccess(localResult.user, localResult.path, localResult.key);
    } catch (err) {
      setLoading(false);
      if (window.anchorMail?.removeLocalAccount && localResult?.key) {
        window.anchorMail.removeLocalAccount(fullEmail, localResult.key).catch(() => {});
      }
      setError(err.message || 'An error occurred during registration.');
    }
  };

  const handleLegacyRecovery = async () => {
    setError('');
    if (!namePart || !recoveryCode.trim() || !window.anchorMail) {
      setError('Enter the legacy account name and its one-time recovery code.');
      return;
    }
    setLoading(true);
    try {
      const identity = await window.anchorMail.prepareRegistration(namePart);
      if (!identity?.success) throw new Error(identity?.error || 'Could not prepare the replacement key.');
      const response = await fetch(`${API_BASE}/api/user/legacy-recover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: fullEmail,
          recoveryCode,
          encryptionPublicKey: identity.encryptionPublicKey,
          authPublicKey: identity.authPublicKey
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.error || 'Legacy recovery failed.');
      const result = await window.anchorMail.registerAccount({ username: namePart });
      if (!result?.success) throw new Error(result?.error || 'Could not save the recovered account key.');
      setRegisteredData(result);
      onRegisterSuccess(result.user, result.path, result.key);
    } catch (err) {
      setError(err.message || 'Legacy recovery failed.');
    } finally {
      setLoading(false);
    }
  };

  const content = (
    <>
      {isDesktopClient && showRegisterForm && existingAccounts.length > 0 && !registeredData && (
        <button
          type="button"
          onClick={() => { setError(''); setShowRegisterForm(false); }}
          className="-mb-1 flex items-center gap-1.5 text-[13px] font-medium text-vault-text-400 transition-colors hover:text-vault-text-100"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back
        </button>
      )}
      <div className="animate-rise space-y-1.5 text-center">
        <Anchor className="mx-auto mb-4 h-6 w-6 text-vault-brass-400" strokeWidth={1.8} />
        <h1 className="text-2xl font-semibold tracking-tight text-vault-text-100">
          {showPicker ? 'Welcome back' : 'Create your address'}
        </h1>
        <p className="text-sm text-vault-text-400">
          {showPicker ? 'Choose an account to continue.' : 'Private, end-to-end encrypted email.'}
        </p>
      </div>

      {showPicker ? (
          <div className="animate-fadeIn space-y-5">
            <div className="grid grid-cols-2 gap-3 min-[420px]:grid-cols-3">
              {existingAccounts.map((acc, idx) => (
                <button
                  key={idx}
                  type="button"
                  disabled={loading}
                  onClick={() => handleSelectAccount(acc)}
                  className="group flex flex-col items-center gap-3 rounded-xl bg-white/[0.04] p-4 ring-1 ring-inset ring-white/[0.06] transition-colors duration-150 hover:bg-white/[0.07] disabled:opacity-50"
                >
                  <div className="relative">
                    <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-full bg-white/[0.08] text-lg font-semibold text-vault-text-100">
                      {acc.profilePic && !failedAccountImages.has(acc.email.toLowerCase()) ? (
                        <img
                          src={acc.profilePic}
                          alt={`${acc.username || acc.email} profile`}
                          className="h-full w-full object-cover"
                          onError={() => setFailedAccountImages((failed) => new Set(failed).add(acc.email.toLowerCase()))}
                        />
                      ) : (acc.username?.charAt(0).toUpperCase() || 'A')}
                    </div>
                    {loading && selectingEmail === acc.email && (
                      <div className="absolute inset-0 flex items-center justify-center rounded-full bg-vault-ink-950/70">
                        <Key className="h-5 w-5 animate-pulse text-vault-brass-300" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 text-center">
                    <div className="truncate text-[13px] font-medium text-vault-text-100">{acc.username}</div>
                    <div className="mt-0.5 truncate text-[11px] text-vault-text-500">{acc.email}</div>
                  </div>
                </button>
              ))}
              <button
                type="button"
                onClick={() => { setError(''); setShowRegisterForm(true); }}
                className="group flex flex-col items-center justify-center gap-3 rounded-xl p-4 border border-dashed border-white/[0.12] transition-colors duration-150 hover:bg-white/[0.04]"
              >
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-white/[0.04] text-vault-text-400 transition-colors group-hover:text-vault-text-100">
                  <Plus className="h-5 w-5" />
                </div>
                <div className="text-center text-[13px] font-medium text-vault-text-400 group-hover:text-vault-text-100">
                  Add account
                </div>
              </button>
            </div>
            {error && (
              <div className="flex items-start gap-2.5 rounded-lg bg-red-500/10 p-3 text-[13px] text-red-300 ring-1 ring-inset ring-red-500/20" role="alert">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <p>{error}</p>
              </div>
            )}
          </div>
        ) : registeredData ? (
          <div className="animate-fadeIn space-y-5">
            <div className="space-y-2 rounded-xl bg-emerald-500/[0.07] p-5 text-center ring-1 ring-inset ring-emerald-500/20">
              <CheckCircle2 className="mx-auto h-9 w-9 text-emerald-400" strokeWidth={1.6} />
              <div>
                <h3 className="text-[15px] font-semibold text-vault-text-100">Your account is ready</h3>
                <p className="mt-1 text-[13px] text-vault-text-400">
                  Your account key was created and stored on this device.
                </p>
              </div>
            </div>

            <div className="divide-y divide-white/[0.06] rounded-xl bg-white/[0.03] px-4 ring-1 ring-inset ring-white/[0.06]">
              <div className="flex items-center justify-between gap-3 py-3">
                <span className="text-[13px] text-vault-text-400">Address</span>
                <span className="min-w-0 break-all text-right text-sm text-vault-text-100">{registeredData.user.email}</span>
              </div>
              <div className="flex items-center justify-between gap-3 py-3">
                <span className="text-[13px] text-vault-text-400">Stored at</span>
                <span className="min-w-0 break-all text-right text-xs text-vault-text-300">{registeredData.path}</span>
              </div>
              <div className="flex items-center justify-between gap-3 py-3">
                <span className="text-[13px] text-vault-text-400">Account key</span>
                <button
                  type="button"
                  onClick={() => setKeyRevealed((visible) => !visible)}
                  className="rounded-md px-2 py-1 text-[13px] font-medium text-vault-brass-300 transition-colors hover:bg-white/[0.06]"
                >
                  {keyRevealed ? 'Hide' : 'Show'}
                </button>
              </div>
              {keyRevealed && (
                <p className="select-text break-all py-3 font-mono text-xs leading-relaxed text-vault-text-300">{registeredData.key}</p>
              )}
            </div>
            <p className="text-xs leading-relaxed text-vault-text-500">
              Keep a private copy of your key if you want a backup. Anyone who has it can read your mail, and it cannot be recovered if you lose every copy.
            </p>

            <Button
              onClick={() => onRegisterSuccess(registeredData.user, registeredData.path, registeredData.key)}
              icon={ArrowRight}
              iconPosition="right"
              className="h-10 w-full"
            >
              Continue
            </Button>

            <div className="border-t border-white/[0.06] pt-3">
              <button
                type="button"
                onClick={() => setShowRecovery((visible) => !visible)}
                className="w-full text-[13px] font-medium text-vault-text-400 transition-colors hover:text-vault-text-100"
              >
                Recover a legacy account
              </button>
              {showRecovery && (
                <div className="mt-3 space-y-2 rounded-xl bg-amber-500/[0.07] p-3 ring-1 ring-inset ring-amber-500/20">
                  <p className="text-[13px] leading-relaxed text-vault-text-400">
                    Enter the account name above and the one-time recovery code issued by AnchorMail support.
                  </p>
                  <input
                    type="text"
                    value={recoveryCode}
                    onChange={(event) => setRecoveryCode(event.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))}
                    placeholder="Recovery code"
                    autoComplete="one-time-code"
                    className="h-10 w-full rounded-lg bg-white/[0.04] px-3 font-mono text-sm text-vault-text-100 outline-none ring-1 ring-inset ring-white/[0.07] placeholder:text-vault-text-500 focus:ring-vault-brass-400/50"
                  />
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleLegacyRecovery}
                    className="h-9 w-full rounded-lg bg-amber-500/15 px-4 text-[13px] font-medium text-amber-100 transition-colors hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    Generate replacement key
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
          <form onSubmit={handleRegister} className="space-y-4">
            {error && (
              <div
                className={`flex items-start gap-2.5 rounded-lg p-3 text-[13px] ring-1 ring-inset ${
                  limitReached
                    ? 'bg-amber-500/10 text-amber-200 ring-amber-500/20'
                    : 'bg-red-500/10 text-red-300 ring-red-500/20'
                }`}
                role="alert"
              >
                {limitReached ? (
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                )}
                <div>
                  <p className="font-medium">{limitReached ? 'Device limit reached' : 'Could not create the account'}</p>
                  <p className="mt-0.5 opacity-90">{error}</p>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <label htmlFor="register-username" className="text-[13px] font-medium text-vault-text-300">Choose your address</label>
              <div className="flex h-11 items-center rounded-lg bg-white/[0.04] pr-3 ring-1 ring-inset ring-white/[0.07] transition-shadow duration-150 focus-within:bg-white/[0.06] focus-within:ring-vault-brass-400/50">
                <input
                  id="register-username"
                  type="text"
                  required
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="yourname"
                  value={username}
                  onChange={handleInputChange}
                  className="h-full min-w-0 flex-1 bg-transparent pl-3 text-sm text-vault-text-100 outline-none placeholder:text-vault-text-500"
                />
                <span className="shrink-0 text-sm text-vault-text-500">@anchormail.top</span>
              </div>
              {namePart && <p className="text-xs text-vault-text-500">Your address will be <span className="text-vault-text-300">{fullEmail}</span></p>}
            </div>

            {/* Quick Login Existing Accounts List - desktop uses the picker screen instead */}
            {!isDesktopClient && existingAccounts.length > 0 && (
              <div className="space-y-2 border-t border-white/[0.06] pt-4">
                <label className="flex items-center gap-1.5 text-[13px] font-medium text-vault-text-300">
                  <Users className="h-3.5 w-3.5 text-vault-text-400" /> Accounts on this device
                </label>
                <div className="max-h-44 space-y-1.5 overflow-y-auto">
                  {existingAccounts.map((acc, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleSelectAccount(acc)}
                      className="group flex w-full items-center justify-between rounded-lg bg-white/[0.04] p-2.5 text-left ring-1 ring-inset ring-white/[0.06] transition-colors duration-150 hover:bg-white/[0.07]"
                    >
                      <div className="flex min-w-0 items-center space-x-2.5">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white/[0.08] text-xs font-semibold text-vault-text-100">
                          {acc.profilePic && !failedAccountImages.has(acc.email.toLowerCase()) ? (
                            <img
                              src={acc.profilePic}
                              alt={`${acc.username || acc.email} profile`}
                              className="block w-full h-full object-cover"
                              onError={() => setFailedAccountImages((failed) => new Set(failed).add(acc.email.toLowerCase()))}
                            />
                          ) : (acc.username?.charAt(0).toUpperCase() || 'A')}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium text-vault-text-100">{acc.username}</div>
                          <div className="truncate text-[11px] text-vault-text-500">{acc.email}</div>
                        </div>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-vault-text-500 transition-colors group-hover:text-vault-text-100" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            <Button
              type="submit"
              disabled={loading}
              loading={loading}
              className="mt-2 h-11 w-full"
            >
              Create account
            </Button>

            <p className="pt-1 text-center text-xs text-vault-text-500">
              {window.Capacitor?.isNativePlatform()
                ? 'Your account key stays in private app storage on this phone.'
                : typeof navigator !== 'undefined' && navigator.platform?.toLowerCase().includes('linux')
                  ? 'Your account key stays on this computer, protected by your system keyring.'
                  : 'Your account key stays on this computer, protected by Windows.'}
            </p>
          </form>

          {(window.Capacitor?.isNativePlatform?.() || !window.anchorMail?.isMobile) && (
          <div className="mt-6 border-t border-white/[0.06] pt-4 text-center">
            <button
              type="button"
              onClick={() => setShowSync((v) => !v)}
              aria-expanded={showSync}
              className="text-[13px] font-medium text-vault-text-400 transition-colors hover:text-vault-text-100"
            >
              Already have an account? Connect with a sync code
            </button>
            {showSync && (
            <div className="animate-fadeIn mt-4 space-y-3 text-left">
            <p className="text-[13px] leading-relaxed text-vault-text-400">
              On your other device, open Settings &gt; Sync and press "Create Sync Code", then enter that account's name and the code here. The code stays on your devices and is never sent to AnchorMail.
            </p>
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              placeholder="Account name or address"
              value={syncEmail}
              onChange={(e) => setSyncEmail(e.target.value)}
              className="h-10 w-full rounded-lg bg-white/[0.04] px-3 text-sm text-vault-text-100 outline-none ring-1 ring-inset ring-white/[0.07] transition-shadow duration-150 placeholder:text-vault-text-500 focus:bg-white/[0.06] focus:ring-vault-brass-400/50"
            />
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={11}
              placeholder="XXXXX-XXXXX"
              value={syncCode}
              onChange={(e) => setSyncCode(e.target.value.toUpperCase())}
              className="h-10 w-full rounded-lg bg-white/[0.04] px-3 font-mono text-sm tracking-wider text-vault-text-100 outline-none ring-1 ring-inset ring-white/[0.07] transition-shadow duration-150 placeholder:text-vault-text-500 focus:bg-white/[0.06] focus:ring-vault-brass-400/50"
            />
            <Button
              type="button"
              variant="secondary"
              disabled={syncingSync}
              icon={Smartphone}
              className="w-full"
              onClick={async () => {
                setSyncStatus(null);
                if (!syncEmail.trim() || !syncCode.trim()) {
                  setSyncStatus({ ok: false, message: 'Enter the account name and the sync code shown on your other device.' });
                  return;
                }
                if (!window.anchorMail) {
                  setSyncStatus({ ok: false, message: 'Secure sync requires the AnchorMail app.' });
                  return;
                }
                setSyncingSync(true);
                try {
                  // The code is used on this device to find and decrypt the
                  // transfer; it is never sent to the server.
                  const transferred = await redeemSyncCode(syncCode, syncEmail);
                  const imported = await window.anchorMail.importSyncedAccount({ email: transferred.email, secretKey: transferred.secretKey });
                  if (!imported?.success) throw new Error(imported?.error || 'Could not save the synced account key.');
                  setSyncStatus({ ok: true, message: `Account ${transferred.email} synced successfully!` });
                  onRegisterSuccess(imported.user, imported.path, imported.key);
                } catch (err) {
                  setSyncStatus({ ok: false, message: err.message });
                } finally {
                  setSyncingSync(false);
                }
              }}
            >
              {syncingSync ? 'Connecting...' : 'Connect this device'}
            </Button>
            {syncStatus && (
              <div className={`rounded-lg p-2.5 text-[13px] ring-1 ring-inset ${
                syncStatus.ok
                  ? 'bg-emerald-500/10 text-emerald-300 ring-emerald-500/20'
                  : 'bg-red-500/10 text-red-300 ring-red-500/20'
              }`} role="status">
                {syncStatus.message}
              </div>
            )}
                      </div>
            )}
          </div>
          )}
          </>
        )}
    </>
  );

  if (isDesktopClient) {
    return (
      <div className="flex h-full w-full items-center justify-center overflow-y-auto bg-vault-ink-950 p-6 text-vault-text-100">
        <div className={`w-full space-y-6 transition-[max-width] duration-200 ${showPicker ? 'max-w-lg' : 'max-w-sm'}`}>
          {content}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-full w-full items-start justify-center overflow-y-auto overflow-x-hidden bg-vault-ink-950 px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(3.5rem,env(safe-area-inset-top))] text-vault-text-100">
      <div className="animate-rise w-full max-w-sm space-y-6">
        {content}
      </div>
    </div>
  );
}
