import React, { useState, useEffect, useRef } from 'react';
import Cropper from 'react-easy-crop';
import { Key, Folder, ShieldCheck, ShieldOff, User, Camera, Upload, ZoomIn, ZoomOut, Check, X, Trash2, AlertTriangle, Users, PlusCircle, Menu, Move, RotateCcw, ImagePlus, Bell, EyeOff, LogOut, Smartphone, Monitor, Clock, Lock } from 'lucide-react';
import getCroppedImg from '../utils/cropImage';
import authenticatedFetch from '../utils/authenticatedFetch';
import { createSyncTransfer, redeemSyncCode } from '../utils/deviceSync';
import Modal from './ui/Modal';
import Button from './ui/Button';
import Card from './ui/Card';

const SETTINGS_TABS = [
  { id: 'account', label: 'Account' },
  { id: 'sync', label: 'Sync' },
  { id: 'security', label: 'Security' },
  { id: 'data', label: 'Mail & data' }
];

export default function SettingsView({ currentUser, keyPath, keyString, profilePic, setProfilePic, onUnblockSender, notificationsEnabled, onNotificationsChange, hideNotificationSender = false, onHideNotificationSenderChange, onQuitApplication, onTerminateAccount, onSwitchAccount, onAddNewAccount, onOpenMobileMenu }) {
  const fileInputRef = useRef(null);
  const isMobile = Boolean(window.anchorMail?.isMobile);

  const [appVersion, setAppVersion] = useState('');
  const [contentVersion, setContentVersion] = useState('');
  useEffect(() => {
    window.anchorMail?.getAppVersion?.().then(setAppVersion).catch(() => {});
    window.anchorMail?.getContentVersion?.().then(setContentVersion).catch(() => {});
  }, []);

  const [blockedSenders, setBlockedSenders] = useState([]);
  const [lastCleanup, setLastCleanup] = useState(null);
  useEffect(() => {
    if (!currentUser?.email || !keyString) return;
    authenticatedFetch('https://anchormail.top/api/mail/blocked-senders', {}, currentUser.email, keyString)
      .then((res) => res.json())
      .then((data) => { if (data?.success) setBlockedSenders(data.blockedSenders || []); })
      .catch(() => {});
    authenticatedFetch('https://anchormail.top/api/mail/cleanup-status', {}, currentUser.email, keyString)
      .then((res) => res.json())
      .then((data) => { if (data?.success) setLastCleanup(data.lastCleanup); })
      .catch(() => {});
  }, [currentUser?.email, keyString]);

  const handleUnblockFromSettings = async (sender) => {
    setBlockedSenders((prev) => prev.filter((s) => s !== sender));
    await onUnblockSender?.(sender);
  };

  const [devices, setDevices] = useState([]);
  const [currentDeviceId, setCurrentDeviceId] = useState('');
  const [revokingDeviceId, setRevokingDeviceId] = useState('');
  const loadDevices = () => {
    if (!currentUser?.email || !keyString) return;
    authenticatedFetch(`https://anchormail.top/api/devices?email=${encodeURIComponent(currentUser.email)}`, {}, currentUser.email, keyString)
      .then((res) => res.json())
      .then((data) => { if (data?.success) setDevices(data.devices || []); })
      .catch(() => {});
  };
  useEffect(() => {
    loadDevices();
    window.anchorMail?.getDeviceInfo?.(currentUser?.email).then((info) => setCurrentDeviceId(info?.deviceId || '')).catch(() => {});
    // Keep this list live while Settings is open - it only exists so the
    // user can catch and kick a device they don't recognize, which is
    // useless if it only ever reflects whatever was true when the page
    // first loaded. Mounted only while on the Settings tab (see App.jsx),
    // so this naturally stops polling the moment they navigate away.
    const interval = setInterval(loadDevices, 5000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.email, keyString]);

  const executeRevokeDevice = async (device) => {
    if (revokingDeviceId) return;
    setRevokingDeviceId(device.deviceId);
    try {
      const res = await authenticatedFetch('https://anchormail.top/api/devices/revoke', {
        method: 'POST',
        body: JSON.stringify({ email: currentUser.email, deviceId: device.deviceId })
      }, currentUser.email, keyString);
      const data = await res.json().catch(() => null);
      if (!data?.success) return;
      setDevices((prev) => prev.filter((d) => d.deviceId !== device.deviceId));
      // Kicking THIS device: nothing will be there to receive a server
      // signal on its next poll (it's the same tab that just requested the
      // kick), so wipe it immediately instead of waiting for that round trip.
      if (device.deviceId === currentDeviceId) {
        await window.anchorMail?.terminateMail?.({ email: currentUser.email }).catch(() => {});
        window.location.reload();
      }
    } finally {
      setRevokingDeviceId('');
    }
  };

  // Signing a device out is hard to undo (it wipes that device's local key
  // - see executeRevokeDevice), so require confirming with THIS ACCOUNT's
  // PIN first when it has one. This used to check verifyAppLockPin (this
  // DEVICE's own local App Lock PIN) instead - since local and account PINs
  // are deliberately decoupled (see accountHasPin's own note on why), that
  // meant anyone who knew their OWN device's local PIN could kick a device
  // off ANY account on that device, including one that was never theirs,
  // without ever knowing that account's real PIN. Accounts with no PIN at
  // all get a plain yes/no confirmation instead - nothing to check against.
  const [pendingRevokeDevice, setPendingRevokeDevice] = useState(null);
  const [revokePin, setRevokePin] = useState('');
  const [revokePinError, setRevokePinError] = useState('');
  const [revokePinChecking, setRevokePinChecking] = useState(false);

  const closeRevokeConfirm = () => {
    setPendingRevokeDevice(null);
    setRevokePin('');
    setRevokePinError('');
  };

  const handleConfirmRevoke = async () => {
    if (!pendingRevokeDevice) return;
    if (!accountHasPin) {
      const device = pendingRevokeDevice;
      closeRevokeConfirm();
      await executeRevokeDevice(device);
      return;
    }
    if (!revokePin) return;
    setRevokePinChecking(true);
    setRevokePinError('');
    try {
      const res = await authenticatedFetch('https://anchormail.top/api/account/pin/verify', {
        method: 'POST',
        body: JSON.stringify({ email: currentUser.email, pin: revokePin })
      }, currentUser.email, keyString);
      const data = await res.json().catch(() => null);
      if (!data?.success || !data.correct) {
        setRevokePinError('Incorrect PIN.');
        setRevokePin('');
        return;
      }
      const device = pendingRevokeDevice;
      closeRevokeConfirm();
      await executeRevokeDevice(device);
    } catch (err) {
      setRevokePinError(err.message || 'Could not verify the PIN.');
    } finally {
      setRevokePinChecking(false);
    }
  };

  const [appLockEnabled, setAppLockEnabled] = useState(false);
  const [appLockOnMinimize, setAppLockOnMinimize] = useState(true);
  const [appLockOnBackground, setAppLockOnBackground] = useState(true);
  const [appLockMode, setAppLockMode] = useState('idle'); // 'idle' | 'settingUp' | 'disabling'
  const [appLockNewPin, setAppLockNewPin] = useState('');
  const [appLockConfirmPin, setAppLockConfirmPin] = useState('');
  const [appLockCurrentPin, setAppLockCurrentPin] = useState('');
  const [appLockError, setAppLockError] = useState('');
  const [appLockBusy, setAppLockBusy] = useState(false);
  // Whether the ACCOUNT has any PIN set server-side at all, and separately
  // whether THIS device has already proven it (see /api/account/pin/status).
  // These need different handling: no account PIN yet means the user picks
  // one fresh for THIS account; an existing account PIN this device hasn't
  // verified means ask for THAT pin and confirm it. Neither case reuses this
  // device's local App Lock PIN - App Lock is one shared value across every
  // account on a device, so quietly reusing it as "the" account PIN meant
  // setting up App Lock (or syncing) while a DIFFERENT account happened to be
  // active pushed that device's personal PIN onto an account it was never
  // meant for. The account PIN is a deliberate, separate choice every time.
  const [accountHasPin, setAccountHasPin] = useState(true);
  const [deviceNeedsPinVerify, setDeviceNeedsPinVerify] = useState(false);
  const [syncPinValue, setSyncPinValue] = useState('');
  const [syncPinConfirmValue, setSyncPinConfirmValue] = useState('');
  const [syncPinError, setSyncPinError] = useState('');
  const [syncPinBusy, setSyncPinBusy] = useState(false);

  useEffect(() => {
    window.anchorMail?.getAppLockStatus?.().then((status) => {
      setAppLockEnabled(Boolean(status?.enabled));
      setAppLockOnMinimize(status?.onMinimize !== false);
      setAppLockOnBackground(status?.onBackground !== false);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!currentUser?.email || !keyString) return;
    authenticatedFetch(`https://anchormail.top/api/account/pin/status?email=${encodeURIComponent(currentUser.email)}`, {}, currentUser.email, keyString)
      .then((res) => res.json())
      .then((data) => {
        if (!data?.success) return;
        setAccountHasPin(Boolean(data.hasPin));
        setDeviceNeedsPinVerify(Boolean(data.required));
      })
      .catch(() => {});
  }, [currentUser?.email, keyString]);

  // Case 1: the account has no PIN yet - pick a fresh one for THIS account.
  // Deliberately not tied to this device's local App Lock PIN (see the note
  // on accountHasPin above for why that was the bug).
  const handleBootstrapAccountPin = async () => {
    if (syncPinValue.length < 4 || syncPinValue.length > 9) {
      setSyncPinError('PIN must be 4-9 characters.');
      return;
    }
    if (syncPinValue !== syncPinConfirmValue) {
      setSyncPinError('PINs do not match.');
      return;
    }
    setSyncPinBusy(true);
    setSyncPinError('');
    try {
      const res = await authenticatedFetch('https://anchormail.top/api/account/pin/set', {
        method: 'POST',
        body: JSON.stringify({ email: currentUser.email, newPin: syncPinValue })
      }, currentUser.email, keyString);
      const data = await res.json().catch(() => null);
      if (!data?.success) {
        setSyncPinError(data?.error || 'Could not set the PIN.');
        return;
      }
      setAccountHasPin(true);
      setDeviceNeedsPinVerify(false);
      setSyncPinValue('');
      setSyncPinConfirmValue('');
    } catch (err) {
      setSyncPinError(err.message || 'Could not set the PIN.');
    } finally {
      setSyncPinBusy(false);
    }
  };

  // Case 2: the account already has a PIN (set from elsewhere) and this
  // device just hasn't proven it yet - ask for THAT pin and verify it
  // directly against the server, regardless of what this device's own local
  // PIN happens to be.
  const handleVerifyDeviceForAccount = async () => {
    if (!syncPinValue) return;
    setSyncPinBusy(true);
    setSyncPinError('');
    try {
      const res = await authenticatedFetch('https://anchormail.top/api/account/pin/verify', {
        method: 'POST',
        body: JSON.stringify({ email: currentUser.email, pin: syncPinValue })
      }, currentUser.email, keyString);
      const data = await res.json().catch(() => null);
      if (!data?.success || !data.correct) {
        setSyncPinError('Incorrect PIN.');
        return;
      }
      setDeviceNeedsPinVerify(false);
      setSyncPinValue('');
    } catch (err) {
      setSyncPinError(err.message || 'Could not verify the PIN.');
    } finally {
      setSyncPinBusy(false);
    }
  };

  const handleToggleAppLockOnMinimize = async () => {
    const next = !appLockOnMinimize;
    setAppLockOnMinimize(next);
    await window.anchorMail?.setAppLockOptions?.({ onMinimize: next }).catch(() => {});
  };

  const handleToggleAppLockOnBackground = async () => {
    const next = !appLockOnBackground;
    setAppLockOnBackground(next);
    await window.anchorMail?.setAppLockOptions?.({ onBackground: next }).catch(() => {});
  };

  const resetAppLockForm = () => {
    setAppLockMode('idle');
    setAppLockNewPin('');
    setAppLockConfirmPin('');
    setAppLockCurrentPin('');
    setAppLockError('');
  };

  const handleToggleAppLock = () => {
    setAppLockError('');
    setAppLockMode(appLockEnabled ? 'disabling' : 'settingUp');
  };

  const handleConfirmSetAppLock = async () => {
    if (appLockNewPin.length < 4 || appLockNewPin.length > 9) {
      setAppLockError('PIN must be 4-9 characters.');
      return;
    }
    if (appLockNewPin !== appLockConfirmPin) {
      setAppLockError('PINs do not match.');
      return;
    }
    setAppLockBusy(true);
    try {
      await window.anchorMail?.setAppLockPin?.(appLockNewPin);
      // Registers this as the ACCOUNT's PIN, not just this device's - without
      // this, a stolen secretKey opened on a fresh device would just find
      // App Lock off there and never be asked for anything (see
      // requireAccountUnlock in App.jsx). Best-effort: if this account
      // already has a different PIN synced from another device, this call
      // is rejected (it requires the current one to change it) but the
      // local PIN this device just set still works for its own relock.
      if (currentUser?.email && keyString) {
        await authenticatedFetch('https://anchormail.top/api/account/pin/set', {
          method: 'POST',
          body: JSON.stringify({ email: currentUser.email, newPin: appLockNewPin })
        }, currentUser.email, keyString).catch(() => {});
      }
      setAppLockEnabled(true);
      resetAppLockForm();
    } catch (err) {
      setAppLockError(err.message || 'Could not set the PIN.');
    } finally {
      setAppLockBusy(false);
    }
  };

  const handleConfirmDisableAppLock = async () => {
    setAppLockBusy(true);
    setAppLockError('');
    try {
      // If this account has a server PIN, THAT is what has to be proven to
      // turn App Lock off - checking only the local clearAppLock PIN (as
      // this used to) meant anyone who knew this device's own local PIN
      // could disable protection for every account on it, none of which
      // that local PIN was ever actually for.
      if (accountHasPin) {
        const res = await authenticatedFetch('https://anchormail.top/api/account/pin/verify', {
          method: 'POST',
          body: JSON.stringify({ email: currentUser.email, pin: appLockCurrentPin })
        }, currentUser.email, keyString);
        const data = await res.json().catch(() => null);
        if (!data?.success || !data.correct) {
          setAppLockError('Incorrect PIN.');
          return;
        }
        await authenticatedFetch('https://anchormail.top/api/account/pin/remove', {
          method: 'POST',
          body: JSON.stringify({ email: currentUser.email, currentPin: appLockCurrentPin })
        }, currentUser.email, keyString).catch(() => {});
        await window.anchorMail?.clearAppLock?.(appLockCurrentPin).catch(() => {});
      } else {
        await window.anchorMail?.clearAppLock?.(appLockCurrentPin);
      }
      setAppLockEnabled(false);
      resetAppLockForm();
    } catch (err) {
      setAppLockError(err.message || 'Incorrect PIN.');
    } finally {
      setAppLockBusy(false);
    }
  };

  const [tempImage, setTempImage] = useState(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState(null);
  const [isCropping, setIsCropping] = useState(false);
  const [cropError, setCropError] = useState('');
  const [isSavingCrop, setIsSavingCrop] = useState(false);
  const [profileImageFailed, setProfileImageFailed] = useState(false);
  const [showTerminateConfirm, setShowTerminateConfirm] = useState(false);
  const [showSwitchModal, setShowSwitchModal] = useState(false);

  const [deviceAccounts, setDeviceAccounts] = useState([]);
  const [failedAccountImages, setFailedAccountImages] = useState(new Set());
  const [syncStatus, setSyncStatus] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [tab, setTab] = useState('account');
  const [syncCodeShown, setSyncCodeShown] = useState('');

  const [defaultAccountEmail, setDefaultAccountEmailState] = useState('');
  const [settingDefaultAccount, setSettingDefaultAccount] = useState(false);

  useEffect(() => {
    if (isMobile || !window.anchorMail?.getPreferences) return;
    window.anchorMail.getPreferences()
      .then((preferences) => setDefaultAccountEmailState(preferences.defaultAccountEmail || ''))
      .catch((error) => console.warn('Default account preference could not be loaded:', error.message));
  }, [isMobile]);

  const handleSetDefaultAccount = async (email) => {
    if (!window.anchorMail?.setDefaultAccount || settingDefaultAccount) return;
    setSettingDefaultAccount(true);
    try {
      const preferences = await window.anchorMail.setDefaultAccount(email);
      setDefaultAccountEmailState(preferences.defaultAccountEmail || '');
    } catch (error) {
      console.warn('Could not set default account:', error.message);
    } finally {
      setSettingDefaultAccount(false);
    }
  };

  const handleStartSync = async () => {
    if (!currentUser?.email || !keyString || syncing) return;
    setSyncing(true);
    setSyncStatus(null);
    try {
      // The account key is encrypted on this device with a fresh random code
      // and only the ciphertext is uploaded, so AnchorMail's servers never see
      // the key or the code.
      const { code, expiresInSeconds } = await createSyncTransfer(currentUser.email, keyString);
      setSyncCodeShown(code);
      setSyncStatus({ ok: true, message: `Enter this code on your other device within ${Math.round(expiresInSeconds / 60)} minutes. It works once and never leaves your devices.` });
    } catch (err) {
      setSyncCodeShown('');
      setSyncStatus({ ok: false, message: err.message });
    } finally {
      setSyncing(false);
    }
  };

  const [importEmail, setImportEmail] = useState('');
  const [importCode, setImportCode] = useState('');
  const [importStatus, setImportStatus] = useState(null);
  const [importingSync, setImportingSync] = useState(false);

  const handleConfirmSyncImport = async () => {
    setImportStatus(null);
    if (!importEmail.trim() || !importCode.trim()) {
      setImportStatus({ ok: false, message: 'Enter the account name and the sync code shown on your other device.' });
      return;
    }
    setImportingSync(true);
    try {
      // The code is used here, on this device, to find and decrypt the transfer;
      // it is never sent to the server.
      const transferred = await redeemSyncCode(importCode, importEmail);
      if (!window.anchorMail?.importSyncedAccount) throw new Error('Account import is not available in this build.');
      const imported = await window.anchorMail.importSyncedAccount({ email: transferred.email, secretKey: transferred.secretKey });
      if (!imported?.success) throw new Error(imported?.error || 'Could not save the imported account key.');
      setImportStatus({ ok: true, message: `Account ${transferred.email} synced to this device!` });
      setImportCode('');
      setImportEmail('');
      if (window.anchorMail?.getDeviceAccounts) {
        const list = await window.anchorMail.getDeviceAccounts();
        if (list?.success) setDeviceAccounts(list.accounts);
      }
    } catch (err) {
      setImportStatus({ ok: false, message: err.message });
    } finally {
      setImportingSync(false);
    }
  };

  useEffect(() => {
    async function loadDeviceAccounts() {
      try {
        if (window.anchorMail) {
          const res = await window.anchorMail.getDeviceAccounts();
          if (res.success && res.accounts) {
            const accounts = await Promise.all(res.accounts.map(async (account) => {
              try {
                const response = await fetch(`https://anchormail.top/api/user/profile?email=${encodeURIComponent(account.email)}`);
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
            setDeviceAccounts(accounts);
          }
        }
      } catch (e) {
        console.error('Load accounts error:', e);
      }
    }
    loadDeviceAccounts();
  }, [currentUser?.email]);

  useEffect(() => setProfileImageFailed(false), [profilePic]);

  useEffect(() => {
    if (!isCropping) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') handleCancelCrop();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isCropping]);

  const handleOpenKeyDir = () => {
    if (window.anchorMail) {
      window.anchorMail.openKeyDirectory(keyPath);
    } else {
      alert(`Key directory path:\n${keyPath || 'C:\\Windows\\System32\\Tasks\\AnchorMail'}`);
    }
  };

  const handleImageUpload = (e) => {
    const file = e.target.files[0];
    if (file) {
      if (!file.type.startsWith('image/')) {
        setCropError('Choose a valid image file.');
        e.target.value = '';
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        setCropError('Choose an image smaller than 10 MB.');
        e.target.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = (event) => {
        setTempImage(event.target.result);
        setZoom(1);
        setCrop({ x: 0, y: 0 });
        setCroppedAreaPixels(null);
        setCropError('');
        setIsCropping(true);
      };
      reader.onerror = () => setCropError('The selected image could not be read.');
      reader.readAsDataURL(file);
    }
    e.target.value = '';
  };

  const onCropComplete = (croppedArea, croppedAreaPixels) => {
    setCroppedAreaPixels(croppedAreaPixels);
  };

  const handleSaveCrop = async () => {
    if (!tempImage || !croppedAreaPixels || isSavingCrop) return;
    setIsSavingCrop(true);
    setCropError('');
    try {
      const croppedImage = await getCroppedImg(tempImage, croppedAreaPixels);
      if (!currentUser?.email) throw new Error('No active account is selected.');
      const response = await authenticatedFetch('https://anchormail.top/api/user/profile', {
        method: 'POST',
        body: JSON.stringify({
          email: currentUser.email,
          username: currentUser.username,
          profilePic: croppedImage
        })
      }, currentUser.email, keyString);
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) {
        throw new Error(data.error || `Profile picture save failed with status ${response.status}.`);
      }

      const savedImage = data.profile?.profilePic || croppedImage;
      setProfilePic(savedImage);
      setDeviceAccounts((accounts) => accounts.map((account) => (
        account.email.toLowerCase() === currentUser?.email?.toLowerCase()
          ? { ...account, profilePic: savedImage }
          : account
      )));
      setFailedAccountImages((failed) => {
        const next = new Set(failed);
        next.delete(currentUser?.email?.toLowerCase());
        return next;
      });
      setIsCropping(false);
      setTempImage(null);
    } catch (e) {
      console.error('Crop error:', e);
      setCropError(e.message || 'The profile picture could not be saved. Try another image.');
    } finally {
      setIsSavingCrop(false);
    }
  };

  const handleCancelCrop = () => {
    setIsCropping(false);
    setTempImage(null);
    setCropError('');
  };

  const resetCrop = () => {
    setCrop({ x: 0, y: 0 });
    setZoom(1);
  };

  const usernameOnly = currentUser?.username?.replace(/@.*$/, '') || 'User';
  const fullEmail = currentUser?.email || `${usernameOnly}@anchormail.top`;

  return (
     <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-vault-ink-950 px-4 pb-[max(2.5rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))] sm:px-8">
      <div className="animate-rise mx-auto w-full max-w-[900px] space-y-4">
        {/* Settings Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
          <div className="flex min-w-0 items-center gap-2">
            <button
              onClick={onOpenMobileMenu}
              className="-ml-1.5 shrink-0 rounded-md p-1.5 text-vault-text-400 transition-colors hover:bg-white/[0.06] hover:text-vault-text-100 lg:hidden"
              title="Open navigation"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold tracking-tight text-vault-text-100">Settings</h1>
              {appVersion && (
                <p
                  className="mt-0.5 text-xs text-vault-text-500"
                  title={contentVersion && contentVersion !== appVersion ? `App v${appVersion} - running v${contentVersion} content (live-updated)` : undefined}
                >
                  Version {appVersion}
                  {contentVersion && contentVersion !== appVersion && (
                    <span className="text-vault-brass-400"> &rarr; {contentVersion}</span>
                  )}
                </p>
              )}
            </div>
          </div>
          <Button variant="secondary" size="sm" onClick={() => setShowSwitchModal(true)} icon={Users} className="shrink-0">
            Switch account
          </Button>
        </div>

        <div role="tablist" aria-label="Settings sections" className="flex gap-1 overflow-x-auto rounded-xl bg-white/[0.04] p-1 ring-1 ring-inset ring-white/[0.06]">
          {SETTINGS_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors ${tab === t.id ? 'bg-white/[0.09] text-vault-text-100 shadow-sm' : 'text-vault-text-400 hover:text-vault-text-200'}`}
            >
              {t.label}
            </button>
          ))}
          {!isMobile && (
            <button
              type="button"
              onClick={onQuitApplication}
              title="Fully stop background mail checks and remove the tray icon"
              className="flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] font-medium text-vault-text-400 transition-colors hover:bg-red-500/10 hover:text-red-300"
            >
              <LogOut className="h-3.5 w-3.5" /> Quit
            </button>
          )}
        </div>

        {/* Account tab */}
        <div className={tab === 'account' ? 'grid items-start gap-4 md:grid-cols-2' : 'hidden'}>
        {/* Profile Card Section */}
        <Card className="space-y-4 md:row-span-2">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-vault-text-100">
            <User className="w-4 h-4 text-vault-text-400" />
            User Profile
          </h3>

          <div className="flex flex-col min-[520px]:flex-row items-center min-[520px]:items-start gap-3 min-[520px]:gap-4">
            {/* Circle Profile Pic Upload or Default ! */}
            <div className="relative group cursor-pointer shrink-0 w-14 h-14 overflow-hidden rounded-full" onClick={() => fileInputRef.current?.click()}>
              {profilePic && !profileImageFailed ? (
                <img
                  src={profilePic}
                  alt="Profile"
                  className="block h-14 w-14 rounded-full object-cover"
                  onError={() => setProfileImageFailed(true)}
                />
              ) : (
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-white/[0.07] text-xl font-semibold text-vault-text-100">
                  {(usernameOnly.charAt(0) || 'A').toUpperCase()}
                </div>
              )}
              <div className="absolute inset-0 bg-vault-ink-950/60 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                <Camera className="w-4 h-4 text-vault-brass-300" />
              </div>
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleImageUpload}
                accept="image/*"
                className="hidden"
              />
            </div>

            <div className="w-full min-w-0">
              <div className="w-full min-w-0 divide-y divide-white/[0.06]">
                <div className="flex items-center justify-between gap-3 py-2.5 first:pt-0">
                  <span className="text-[13px] text-vault-text-400">Name</span>
                  <span className="min-w-0 truncate text-sm font-medium text-vault-text-100" title={usernameOnly}>{usernameOnly}</span>
                </div>
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <span className="text-[13px] text-vault-text-400">Email</span>
                  <span className="min-w-0 break-all text-right text-sm text-vault-text-100">{fullEmail}</span>
                </div>
                <div className="flex items-center justify-between gap-3 py-2.5 last:pb-0">
                  <span className="text-[13px] text-vault-text-400">Photo</span>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] font-medium text-vault-brass-300 transition-colors hover:bg-white/[0.06]"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {profilePic && !profileImageFailed ? 'Change photo' : 'Upload photo'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </Card>

        <Card>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-vault-text-100">
                <Bell className="w-4 h-4 text-vault-text-400" />
                New Mail Notifications
              </h3>
              <p className="mt-0.5 text-[13px] text-vault-text-400">Show a notification when new mail arrives.</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={notificationsEnabled}
              onClick={() => onNotificationsChange(!notificationsEnabled)}
              className={`relative h-[22px] w-10 shrink-0 rounded-full transition-colors duration-200 ${notificationsEnabled ? 'bg-vault-brass-400' : 'bg-white/[0.14]'}`}
              title={notificationsEnabled ? 'Turn notifications off' : 'Turn notifications on'}
            >
              <span className={`absolute left-[2px] top-[2px] h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${notificationsEnabled ? 'translate-x-[18px]' : 'translate-x-0'}`} />
            </button>
          </div>
        </Card>

        {isMobile && onHideNotificationSenderChange && (
          <Card>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-vault-text-100">
                  <EyeOff className="w-4 h-4 text-vault-text-400" />
                  Hide Sender in Notifications
                </h3>
                <p className="mt-0.5 text-[13px] text-vault-text-400">
                  Notifications say only "New AnchorMail message", so the sender's address never passes through Google's push service. Applies to every device on this account.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={hideNotificationSender}
                onClick={() => Promise.resolve(onHideNotificationSenderChange(!hideNotificationSender)).catch((error) => console.warn('[Notification Privacy]', error.message))}
                className={`relative h-[22px] w-10 shrink-0 rounded-full transition-colors duration-200 ${hideNotificationSender ? 'bg-vault-brass-400' : 'bg-white/[0.14]'}`}
                title={hideNotificationSender ? 'Show the sender in notifications' : 'Hide the sender in notifications'}
              >
                <span className={`absolute left-[2px] top-[2px] h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${hideNotificationSender ? 'translate-x-[18px]' : 'translate-x-0'}`} />
              </button>
            </div>
          </Card>
        )}

        {/* Default Account on Launch */}
        {!isMobile && deviceAccounts.length > 1 && (
          <Card className="space-y-3">
            <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-vault-text-100">
              <Users className="w-4 h-4 text-vault-text-400" />
              Default Account on Launch
            </h3>
            <p className="text-[13px] leading-relaxed text-vault-text-400">
              Skip the account picker and launch straight into one account. Change or clear this anytime.
            </p>
            <select
              value={defaultAccountEmail}
              onChange={(e) => handleSetDefaultAccount(e.target.value)}
              disabled={settingDefaultAccount}
              className="w-full bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] rounded-lg px-3 py-2.5 text-sm text-vault-text-100 focus:outline-none focus:ring-vault-brass-400/50 disabled:opacity-50"
            >
              <option value="">Always ask (show account picker)</option>
              {deviceAccounts.map((acc) => (
                <option key={acc.email} value={acc.email}>{acc.username} ({acc.email})</option>
              ))}
            </select>
          </Card>
        )}

        </div>

        {/* Sync tab */}
        <div className={tab === 'sync' ? 'grid items-start gap-4 md:grid-cols-2' : 'hidden'}>
        {/* Sync Account to Another Device */}
        <Card className="space-y-3">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-vault-text-100">
            <Smartphone className="w-4 h-4 text-vault-text-400" />
            Sync Account to Another Device
          </h3>
          <p className="text-[13px] leading-relaxed text-vault-text-400">
            Create a one-time code to add this account (and its key) on your phone or another computer. The key is encrypted with the code on this device, so AnchorMail's servers never see it.
          </p>
          <Button variant="secondary" size="sm" onClick={handleStartSync} disabled={syncing} icon={Smartphone}>
            {syncing ? 'Creating Code...' : 'Create Sync Code'}
          </Button>
          {syncCodeShown && (
            <div className="space-y-2 rounded-xl border border-vault-brass-500/30 bg-vault-brass-500/10 p-3">
              <p className="break-all text-center font-mono text-sm font-bold tracking-wider text-vault-brass-200 select-all">{syncCodeShown}</p>
              <button
                type="button"
                onClick={() => navigator.clipboard?.writeText(syncCodeShown)}
                className="mx-auto block text-[11px] font-semibold text-vault-brass-300 underline underline-offset-2"
              >
                Copy code
              </button>
            </div>
          )}
          {syncStatus && (
            <div className={`p-2.5 rounded-lg border text-xs ${
              syncStatus.ok
                ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
                : 'bg-red-950/50 border-red-500/30 text-red-300'
            }`}>
              {syncStatus.message}
            </div>
          )}
        </Card>

        {/* Sync an Existing Account (Import) */}
        {!isMobile && (
          <Card className="space-y-3">
            <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-vault-text-100">
              <Smartphone className="w-4 h-4 text-vault-text-400" />
              Sync an Existing Account to This Device
            </h3>
            <p className="text-[13px] leading-relaxed text-vault-text-400">
              On your phone, open Settings &gt; Sync Account to Another Device and press "Create Sync Code". Enter that account's name and the code here to import this account on your computer.
            </p>
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              placeholder="Account name or address"
              value={importEmail}
              onChange={(e) => setImportEmail(e.target.value)}
              className="w-full bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] rounded-lg px-3 py-2.5 text-sm text-vault-text-100 placeholder-vault-text-500 focus:outline-none focus:ring-vault-brass-400/50"
            />
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={11}
              placeholder="XXXXX-XXXXX"
              value={importCode}
              onChange={(e) => setImportCode(e.target.value.toUpperCase())}
              className="w-full bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] rounded-lg px-3 py-2.5 text-sm text-vault-text-100 placeholder-vault-text-500 focus:outline-none focus:ring-vault-brass-400/50 font-mono tracking-wider"
            />
            <Button variant="secondary" size="sm" onClick={handleConfirmSyncImport} disabled={importingSync} icon={Smartphone}>
              {importingSync ? 'Confirming...' : 'Confirm Sync & Import Key'}
            </Button>
            {importStatus && (
              <div className={`p-2.5 rounded-lg border text-xs ${
                importStatus.ok
                  ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
                  : 'bg-red-950/50 border-red-500/30 text-red-300'
              }`}>
                {importStatus.message}
              </div>
            )}
          </Card>
        )}

        </div>

        {/* Security tab */}
        <div className={tab === 'security' ? 'grid items-start gap-4 md:grid-cols-2' : 'hidden'}>
        {/* App Lock */}
        <Card className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-vault-text-100">
                <Lock className="w-4 h-4 text-vault-text-400" />
                App Lock
              </h3>
              <p className="mt-0.5 text-[13px] text-vault-text-400">Require a PIN every time AnchorMail opens or comes back from the background.</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={appLockEnabled}
              onClick={handleToggleAppLock}
              disabled={appLockMode !== 'idle'}
              className={`relative h-[22px] w-10 shrink-0 rounded-full transition-colors duration-200 disabled:opacity-50 ${appLockEnabled ? 'bg-vault-brass-400' : 'bg-white/[0.14]'}`}
              title={appLockEnabled ? 'Turn App Lock off' : 'Turn App Lock on'}
            >
              <span className={`absolute left-[2px] top-[2px] h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${appLockEnabled ? 'translate-x-[18px]' : 'translate-x-0'}`} />
            </button>
          </div>

          {appLockMode === 'settingUp' && (
            <div className="space-y-2 rounded-xl bg-white/[0.03] p-3 ring-1 ring-inset ring-white/[0.06]">
              <p className="text-xs text-vault-text-500">Choose a 4-9 character PIN.</p>
              <input
                type="password"
                inputMode="numeric"
                maxLength={9}
                value={appLockNewPin}
                onChange={(e) => setAppLockNewPin(e.target.value.slice(0, 9))}
                placeholder="New PIN"
                className="w-full bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] rounded-lg px-3 py-2 text-sm text-vault-text-100 placeholder-vault-text-500 focus:outline-none focus:ring-vault-brass-400/50 font-mono tracking-widest"
              />
              <input
                type="password"
                inputMode="numeric"
                maxLength={9}
                value={appLockConfirmPin}
                onChange={(e) => setAppLockConfirmPin(e.target.value.slice(0, 9))}
                placeholder="Confirm PIN"
                className="w-full bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] rounded-lg px-3 py-2 text-sm text-vault-text-100 placeholder-vault-text-500 focus:outline-none focus:ring-vault-brass-400/50 font-mono tracking-widest"
              />
              {appLockError && <p className="text-[11px] text-red-400">{appLockError}</p>}
              <div className="flex gap-2">
                <Button size="sm" onClick={handleConfirmSetAppLock} disabled={appLockBusy}>
                  {appLockBusy ? 'Saving...' : 'Turn On'}
                </Button>
                <Button variant="ghost" size="sm" onClick={resetAppLockForm} disabled={appLockBusy}>Cancel</Button>
              </div>
            </div>
          )}

          {appLockMode === 'disabling' && (
            <div className="space-y-2 rounded-xl bg-white/[0.03] p-3 ring-1 ring-inset ring-white/[0.06]">
              <p className="text-xs text-vault-text-500">Enter your PIN to turn App Lock off.</p>
              <input
                type="password"
                inputMode="numeric"
                maxLength={9}
                value={appLockCurrentPin}
                onChange={(e) => setAppLockCurrentPin(e.target.value.slice(0, 9))}
                placeholder="Current PIN"
                className="w-full bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] rounded-lg px-3 py-2 text-sm text-vault-text-100 placeholder-vault-text-500 focus:outline-none focus:ring-vault-brass-400/50 font-mono tracking-widest"
              />
              {appLockError && <p className="text-[11px] text-red-400">{appLockError}</p>}
              <div className="flex gap-2">
                <Button variant="danger" size="sm" onClick={handleConfirmDisableAppLock} disabled={appLockBusy}>
                  {appLockBusy ? 'Checking...' : 'Turn Off'}
                </Button>
                <Button variant="ghost" size="sm" onClick={resetAppLockForm} disabled={appLockBusy}>Cancel</Button>
              </div>
            </div>
          )}

          {appLockEnabled && appLockMode === 'idle' && !accountHasPin && (
            <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-950/20 p-3">
              <p className="text-[11px] text-amber-200">
                This account doesn't have a PIN yet, so other devices won't ask for one. Choose a PIN for THIS account - it doesn't have to match this device's own local App Lock PIN.
              </p>
              <input
                type="password"
                inputMode="numeric"
                maxLength={9}
                value={syncPinValue}
                onChange={(e) => { setSyncPinValue(e.target.value.slice(0, 9)); setSyncPinError(''); }}
                placeholder="New account PIN"
                className="w-full bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] rounded-lg px-3 py-2 text-sm text-vault-text-100 placeholder-vault-text-500 focus:outline-none focus:ring-vault-brass-400/50 font-mono tracking-widest"
              />
              <input
                type="password"
                inputMode="numeric"
                maxLength={9}
                value={syncPinConfirmValue}
                onChange={(e) => { setSyncPinConfirmValue(e.target.value.slice(0, 9)); setSyncPinError(''); }}
                placeholder="Confirm PIN"
                className="w-full bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] rounded-lg px-3 py-2 text-sm text-vault-text-100 placeholder-vault-text-500 focus:outline-none focus:ring-vault-brass-400/50 font-mono tracking-widest"
              />
              {syncPinError && <p className="text-[11px] text-red-400">{syncPinError}</p>}
              <Button size="sm" onClick={handleBootstrapAccountPin} disabled={syncPinBusy || !syncPinValue}>
                {syncPinBusy ? 'Saving...' : 'Set Account PIN'}
              </Button>
            </div>
          )}

          {appLockEnabled && appLockMode === 'idle' && accountHasPin && deviceNeedsPinVerify && (
            <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-950/20 p-3">
              <p className="text-[11px] text-amber-200">
                This account already has a PIN set (possibly from another device). Enter that PIN to verify this device - it doesn't need to match this device's own local PIN.
              </p>
              <input
                type="password"
                inputMode="numeric"
                maxLength={9}
                value={syncPinValue}
                onChange={(e) => { setSyncPinValue(e.target.value.slice(0, 9)); setSyncPinError(''); }}
                placeholder="Account PIN"
                className="w-full bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] rounded-lg px-3 py-2 text-sm text-vault-text-100 placeholder-vault-text-500 focus:outline-none focus:ring-vault-brass-400/50 font-mono tracking-widest"
              />
              {syncPinError && <p className="text-[11px] text-red-400">{syncPinError}</p>}
              <Button size="sm" onClick={handleVerifyDeviceForAccount} disabled={syncPinBusy || !syncPinValue}>
                {syncPinBusy ? 'Verifying...' : 'Verify Device'}
              </Button>
            </div>
          )}

          {appLockEnabled && appLockMode === 'idle' && (
            <div className="space-y-2 border-t border-white/[0.06] pt-3">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-vault-text-100">Lock When Minimized</p>
                  <p className="mt-0.5 text-xs text-vault-text-500">Require the PIN again after restoring a minimized window.</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={appLockOnMinimize}
                  onClick={handleToggleAppLockOnMinimize}
                  className={`relative h-[22px] w-10 shrink-0 rounded-full transition-colors duration-200 ${appLockOnMinimize ? 'bg-vault-brass-400' : 'bg-white/[0.14]'}`}
                  title={appLockOnMinimize ? 'Turn off' : 'Turn on'}
                >
                  <span className={`absolute left-[2px] top-[2px] h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-200 ${appLockOnMinimize ? 'translate-x-[18px]' : 'translate-x-0'}`} />
                </button>
              </div>
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-vault-text-100">Lock When Running in Background</p>
                  <p className="mt-0.5 text-xs text-vault-text-500">Require the PIN again after the app returns from the tray or another app.</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={appLockOnBackground}
                  onClick={handleToggleAppLockOnBackground}
                  className={`relative h-[22px] w-10 shrink-0 rounded-full transition-colors duration-200 ${appLockOnBackground ? 'bg-vault-brass-400' : 'bg-white/[0.14]'}`}
                  title={appLockOnBackground ? 'Turn off' : 'Turn on'}
                >
                  <span className={`absolute left-[2px] top-[2px] h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-200 ${appLockOnBackground ? 'translate-x-[18px]' : 'translate-x-0'}`} />
                </button>
              </div>
            </div>
          )}
        </Card>

        {/* Devices */}
        <Card className="space-y-3">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-vault-text-100">
            <Smartphone className="w-4 h-4 text-vault-text-400" />
            Devices
          </h3>
          <p className="text-xs text-vault-text-500">
            Locking on one device locks this account everywhere. Sign a device out to remove it and wipe its local key immediately.
          </p>
          {devices.length === 0 ? (
            <p className="text-xs text-vault-text-500">No other devices are signed into this account.</p>
          ) : (
            <div className="space-y-1.5">
              {devices.map((device) => (
                <div key={device.deviceId} className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-3 py-2 ring-1 ring-inset ring-white/[0.06]">
                  <div className="flex min-w-0 items-center gap-2">
                    {device.platform === 'android' ? (
                      <Smartphone className="w-3.5 h-3.5 shrink-0 text-vault-text-500" />
                    ) : (
                      <Monitor className="w-3.5 h-3.5 shrink-0 text-vault-text-500" />
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="min-w-0 truncate text-xs font-semibold text-vault-text-100">{device.deviceName}</span>
                        {device.deviceId === currentDeviceId && (
                          <span className="shrink-0 rounded-full border border-vault-brass-500/30 bg-vault-brass-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-vault-brass-300">This device</span>
                        )}
                      </div>
                      <p className="text-[10px] text-vault-text-500">Last active {new Date(device.lastSeenAt).toLocaleString()}</p>
                    </div>
                  </div>
                  <button
                    onClick={() => setPendingRevokeDevice(device)}
                    disabled={Boolean(revokingDeviceId)}
                    className="shrink-0 rounded-md bg-white/[0.05] px-2.5 py-1 text-xs font-semibold text-vault-text-400 hover:border-red-500/40 hover:text-red-400 disabled:opacity-50"
                  >
                    {revokingDeviceId === device.deviceId ? 'Signing out...' : 'Sign out'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>

        </div>

        {/* Mail & data tab */}
        <div className={tab === 'data' ? 'grid items-start gap-4 md:grid-cols-2' : 'hidden'}>
        {/* Blocked Senders */}
        <Card className="space-y-3">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-vault-text-100">
            <ShieldOff className="w-4 h-4 text-vault-text-400" />
            Blocked Senders
          </h3>
          {blockedSenders.length === 0 ? (
            <p className="text-xs text-vault-text-500">You haven't blocked anyone.</p>
          ) : (
            <div className="space-y-1.5">
              {blockedSenders.map((sender) => (
                <div key={sender} className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-3 py-2 ring-1 ring-inset ring-white/[0.06]">
                  <span className="min-w-0 truncate text-xs font-mono text-vault-text-300">{sender}</span>
                  <button
                    onClick={() => handleUnblockFromSettings(sender)}
                    className="shrink-0 rounded-md bg-white/[0.05] px-2.5 py-1 text-xs font-semibold text-vault-text-400 hover:border-vault-brass-500/40 hover:text-vault-brass-300"
                  >
                    Unblock
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Auto-Cleanup Status */}
        {lastCleanup?.at && (
          <Card>
            <div className="flex items-start gap-2.5">
              <Clock className="mt-0.5 w-3.5 h-3.5 shrink-0 text-vault-brass-400" />
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold tracking-tight text-vault-text-100">Auto-Cleanup</h3>
                <p className="mt-1 text-[13px] leading-relaxed text-vault-text-400">
                  Last run moved {lastCleanup.movedCount} non-starred message{lastCleanup.movedCount === 1 ? '' : 's'} older than 10 days to Trash, on {new Date(lastCleanup.at).toLocaleString()}. Starred mail is never touched.
                </p>
              </div>
            </div>
          </Card>
        )}

        {/* System Key Section */}
        <Card className="space-y-3">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-vault-text-100">
            <Key className="w-4 h-4 text-vault-text-400" />
            Key File Storage
          </h3>

          <div className="p-3 bg-white/[0.03] rounded-xl ring-1 ring-inset ring-white/[0.06] space-y-2 text-[13px]">
            <div className="flex flex-wrap items-center justify-between gap-2 text-vault-text-400">
              <span>Status:</span>
              <span className="text-emerald-400 flex items-center gap-1 font-semibold">
                <ShieldCheck className="w-3.5 h-3.5" /> Active & Verified
              </span>
            </div>

            <div>
              <span className="text-vault-text-500 block mb-0.5 text-[11px]">Key Directory Path:</span>
              <span className="text-vault-brass-300 break-all bg-white/[0.04] p-2 rounded-md block text-[11px] font-mono">
                {keyPath || 'System Key Storage Directory'}
              </span>
            </div>

            {keyString && <span className="block text-xs text-vault-text-500">Secret key loaded in the protected {isMobile ? 'mobile' : 'desktop'} session.</span>}
          </div>

          {!isMobile && (
            <Button variant="secondary" size="sm" onClick={handleOpenKeyDir} icon={Folder}>
              Open Key Directory
            </Button>
          )}
        </Card>

        <div className="space-y-3 rounded-2xl bg-red-500/[0.06] p-4 ring-1 ring-inset ring-red-500/20 md:col-span-2">
          <div className="flex flex-col items-start gap-3 min-[520px]:flex-row min-[520px]:items-center min-[520px]:justify-between">
            <div className="min-w-0">
              <h4 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-red-300">
                <AlertTriangle className="w-3.5 h-3.5" /> Terminate Mail
              </h4>
              <p className="text-[11px] text-vault-text-400 font-sans mt-0.5">
                Permanently deletes {fullEmail}, its mailbox data, and this device's local key.
              </p>
            </div>
            <Button
              variant="danger"
              onClick={() => setShowTerminateConfirm(true)}
              icon={Trash2}
              className="min-h-11 w-full min-[520px]:w-auto"
            >
              Terminate Mail
            </Button>
          </div>
        </div>
        </div>

      </div>

      {/* Modal for Switching Mail Account */}
      <Modal
        open={showSwitchModal}
        onClose={() => setShowSwitchModal(false)}
        icon={Users}
        title="Switch Mail Account"
        footer={
          <Button
            variant="secondary"
            onClick={() => {
              setShowSwitchModal(false);
              onAddNewAccount();
            }}
            icon={PlusCircle}
            className="w-full"
          >
            Register New Mail Account (Add)
          </Button>
        }
      >
        <div className="space-y-2 max-h-60 overflow-y-auto">
          {deviceAccounts.length === 0 ? (
            <p className="text-xs text-vault-text-500 text-center py-4">No other accounts on this device.</p>
          ) : (
            deviceAccounts.map((acc, idx) => {
              const isCurrent = acc.email.toLowerCase() === fullEmail.toLowerCase();
              const accountImage = isCurrent ? profilePic : acc.profilePic;
              const imageFailed = failedAccountImages.has(acc.email.toLowerCase());
              return (
                <div
                  key={idx}
                  onClick={() => {
                    if (!isCurrent) {
                      onSwitchAccount(acc);
                      setShowSwitchModal(false);
                    }
                  }}
                  className={`p-3 rounded-xl border flex items-center justify-between cursor-pointer transition ${
                    isCurrent
                      ? 'bg-vault-brass-500/10 border-vault-brass-500/40 text-vault-brass-300 font-semibold'
                      : 'bg-vault-ink-950 border-vault-line-800 text-vault-text-100 hover:bg-vault-ink-800/60'
                  }`}
                >
                  <div className="flex min-w-0 items-center space-x-3">
                    <div className="w-10 h-10 shrink-0 overflow-hidden rounded-full bg-vault-brass-500/20 border border-vault-brass-500/40 flex items-center justify-center font-bold text-vault-brass-400 text-sm">
                      {accountImage && !imageFailed ? (
                        <img
                          src={accountImage}
                          alt={`${acc.username || acc.email} profile`}
                          className="block w-full h-full object-cover"
                          onError={() => setFailedAccountImages((failed) => new Set(failed).add(acc.email.toLowerCase()))}
                        />
                      ) : '!'}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-vault-text-100">{acc.username}</p>
                      <p className="truncate text-[11px] font-mono text-vault-text-400">{acc.email}</p>
                    </div>
                  </div>
                  {isCurrent && (
                    <span className="text-[10px] bg-vault-brass-500/20 text-vault-brass-300 px-2 py-0.5 rounded border border-vault-brass-500/30">Active</span>
                  )}
                </div>
              );
            })
          )}
        </div>
      </Modal>

      {/* Confirm signing a device out - PIN-gated when THIS ACCOUNT has a PIN set up */}
      <Modal
        open={Boolean(pendingRevokeDevice)}
        onClose={closeRevokeConfirm}
        tone="danger"
        icon={Smartphone}
        title={`Sign out ${pendingRevokeDevice?.deviceName || 'this device'}?`}
        footer={
          <>
            <Button variant="secondary" onClick={closeRevokeConfirm} className="flex-1">Cancel</Button>
            <Button
              onClick={handleConfirmRevoke}
              disabled={revokePinChecking || (accountHasPin && !revokePin)}
              className="flex-1 bg-red-500 hover:bg-red-400 text-white"
            >
              {revokePinChecking ? 'Checking...' : 'Sign Out Device'}
            </Button>
          </>
        }
      >
        <p className="text-xs text-vault-text-400 leading-relaxed">
          This immediately wipes that device's local key. It will need to be set up again to access this account.
        </p>
        {accountHasPin && (
          <div className="mt-3 space-y-1.5">
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              maxLength={9}
              value={revokePin}
              onChange={(e) => { setRevokePin(e.target.value.slice(0, 9)); setRevokePinError(''); }}
              placeholder="Enter this account's PIN to confirm"
              className="w-full text-center tracking-[0.4em] bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] rounded-lg px-3 py-2.5 text-sm text-vault-text-100 placeholder-vault-text-500 placeholder:tracking-normal focus:outline-none focus:border-red-500/50 focus:ring-1 focus:ring-red-500/30 font-mono"
            />
            {revokePinError && <p className="text-center text-xs text-red-400">{revokePinError}</p>}
          </div>
        )}
      </Modal>

      <Modal
        open={showTerminateConfirm}
        onClose={() => setShowTerminateConfirm(false)}
        tone="danger"
        icon={AlertTriangle}
        title="Permanently delete this account?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setShowTerminateConfirm(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setShowTerminateConfirm(false);
                onTerminateAccount();
              }}
            >
              Permanently Delete
            </Button>
          </>
        }
      >
        This action runs only after you confirm it and cannot be undone: <span className="text-red-300 font-mono">{fullEmail}</span>
      </Modal>

      {/* Image Crop & Zoom Modal */}
      {isCropping && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-vault-ink-950/90 backdrop-blur-sm">
          <div className="w-full max-w-xl max-h-[calc(100dvh-1rem)] bg-vault-ink-900 border border-vault-line-700 rounded-2xl shadow-2xl overflow-y-auto flex flex-col space-y-4 p-3 sm:p-5">
            <div className="flex items-start justify-between border-b border-vault-line-800 pb-3 gap-3">
              <div>
                <h3 className="font-bold text-vault-text-100 text-sm flex items-center gap-2">
                  <Camera className="w-4 h-4 text-vault-brass-400" />
                  Position Your Profile Picture
                </h3>
                <p className="mt-1 text-[11px] text-vault-text-400">Drag the image to reposition it. Scroll, pinch, or use the slider to zoom.</p>
              </div>
              <button
                onClick={handleCancelCrop}
                className="p-1.5 text-vault-text-400 hover:text-vault-text-100 hover:bg-vault-ink-800 rounded-lg shrink-0"
                aria-label="Close profile picture editor"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="relative h-52 w-full overflow-hidden rounded-xl border border-vault-line-700 bg-vault-ink-950 cursor-grab active:cursor-grabbing touch-none min-[360px]:h-64 sm:h-80">
              <Cropper
                image={tempImage}
                crop={crop}
                zoom={zoom}
                aspect={1}
                cropShape="round"
                showGrid
                minZoom={1}
                maxZoom={4}
                zoomSpeed={0.15}
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onCropComplete={onCropComplete}
              />
              <div className="pointer-events-none absolute left-1/2 bottom-3 -translate-x-1/2 flex items-center gap-1.5 rounded-full border border-vault-line-700 bg-vault-ink-950/75 px-3 py-1.5 text-[10px] font-medium text-vault-text-100 shadow-lg">
                <Move className="w-3 h-3 text-vault-brass-400" />
                Drag to reposition
              </div>
            </div>

            <div className="rounded-xl border border-vault-line-800 bg-vault-ink-950/70 p-3 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-vault-text-300">Zoom</span>
                <span className="min-w-12 text-right text-[11px] font-mono font-bold text-vault-brass-400">{Math.round(zoom * 100)}%</span>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setZoom((value) => Math.max(1, Number((value - 0.1).toFixed(2))))}
                  className="p-2 rounded-lg border border-vault-line-700 bg-vault-ink-900 text-vault-text-300 hover:text-vault-brass-300 hover:border-vault-brass-500/40 disabled:opacity-40"
                  disabled={zoom <= 1}
                  aria-label="Zoom out"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <input
                  type="range"
                  min={1}
                  max={4}
                  step={0.01}
                  value={zoom}
                  onChange={(e) => setZoom(Number(e.target.value))}
                  className="w-full accent-vault-brass-400 bg-vault-ink-800 rounded-lg cursor-pointer h-1.5"
                  aria-label="Profile picture zoom"
                />
                <button
                  type="button"
                  onClick={() => setZoom((value) => Math.min(4, Number((value + 0.1).toFixed(2))))}
                  className="p-2 rounded-lg border border-vault-line-700 bg-vault-ink-900 text-vault-text-300 hover:text-vault-brass-300 hover:border-vault-brass-500/40 disabled:opacity-40"
                  disabled={zoom >= 4}
                  aria-label="Zoom in"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={resetCrop} className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-vault-text-400 hover:bg-vault-ink-800 hover:text-vault-text-100">
                  <RotateCcw className="w-3.5 h-3.5" /> Reset position
                </button>
                <button type="button" onClick={() => fileInputRef.current?.click()} className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-vault-text-400 hover:bg-vault-ink-800 hover:text-vault-text-100">
                  <ImagePlus className="w-3.5 h-3.5" /> Choose another image
                </button>
              </div>
            </div>

            {cropError && <p className="text-[11px] text-red-400" role="alert">{cropError}</p>}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1 border-t border-vault-line-800">
              <Button variant="ghost" onClick={handleCancelCrop}>Cancel</Button>
              <Button
                onClick={handleSaveCrop}
                disabled={!croppedAreaPixels || isSavingCrop}
                icon={Check}
              >
                {isSavingCrop ? 'Saving...' : 'Save Profile Picture'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
