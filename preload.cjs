const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('anchorMail', Object.freeze({
  getE2EEPublicKey: invoke('get-e2ee-public-key'),
  prepareRegistration: invoke('prepare-registration'),
  completeRegistration: invoke('complete-registration'),
  encryptE2EEMessage: invoke('encrypt-e2ee-message'),
  decryptE2EEMessage: invoke('decrypt-e2ee-message'),
  trustContactKey: invoke('trust-contact-key'),
  completeAuthChallenge: invoke('complete-auth-challenge'),
  signApiRequest: invoke('sign-api-request'),
  getPreferences: invoke('get-preferences'),
  getDeviceInfo: invoke('get-device-info'),
  regenerateDeviceId: invoke('regenerate-device-id'),
  setNotificationsEnabled: invoke('set-notifications-enabled'),
  setDefaultAccount: invoke('set-default-account'),
  setActiveAccount: invoke('set-active-account'),
  showNewMailNotification: invoke('show-new-mail-notification'),
  quitApplication: invoke('quit-application'),
  getDeviceAccounts: invoke('get-device-accounts'),
  registerAccount: invoke('register-account'),
  importSyncedAccount: invoke('import-synced-account'),
  findAccountKey: invoke('find-account-key'),
  removeLocalAccount: invoke('remove-local-account'),
  scanForKey: invoke('scan-for-key'),
  openKeyDirectory: invoke('open-key-directory'),
  downloadAttachment: invoke('download-attachment'),
  terminateMail: invoke('terminate-mail'),
  getUpdateStatus: invoke('get-update-status'),
  getAppVersion: invoke('get-app-version'),
  getContentVersion: invoke('get-content-version'),
  getAppLockStatus: invoke('get-app-lock-status'),
  setAppLockPin: invoke('set-app-lock-pin'),
  verifyAppLockPin: invoke('verify-app-lock-pin'),
  clearAppLock: invoke('clear-app-lock'),
  setAppLockOptions: invoke('set-app-lock-options'),
  onRelockApp: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('relock-app', listener);
    return () => ipcRenderer.removeListener('relock-app', listener);
  },
  retryUpdate: () => ipcRenderer.send('retry-update'),
  installUpdate: () => ipcRenderer.send('install-update'),
  openExternal: invoke('open-external'),
  windowControls: Object.freeze({
    minimize: invoke('window-minimize'),
    toggleMaximize: invoke('window-toggle-maximize'),
    isMaximized: invoke('window-is-maximized'),
    close: invoke('window-close'),
    onMaximizedChange: (callback) => {
      const listener = (_event, maximized) => callback(Boolean(maximized));
      ipcRenderer.on('window-maximized', listener);
      return () => ipcRenderer.removeListener('window-maximized', listener);
    }
  }),
  onOpenEmail: (callback) => {
    const listener = (_event, details) => callback(details);
    ipcRenderer.on('open-email', listener);
    return () => ipcRenderer.removeListener('open-email', listener);
  },
  onOpenSection: (callback) => {
    const listener = (_event, section) => callback(section);
    ipcRenderer.on('open-section', listener);
    return () => ipcRenderer.removeListener('open-section', listener);
  },
  onAppStateChange: () => () => {},
  onBackButton: () => () => {},
  getPushToken: async () => '',
  onPushToken: () => () => {},
  onUpdateStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.removeListener('update-status', listener);
  }
}));
