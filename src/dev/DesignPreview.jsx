// Development-only preview of the signed-in screens with fake data, so the
// design can be reviewed without an account. Reached with ?preview in the dev
// server (see main.jsx); it is never included in a production build.
//   ?preview            inbox with a selected message
//   ?preview=settings   settings
//   ?preview=compose    inbox with the compose window open
//   ?preview=lock       app lock screen
//   ?preview=register   sign-in / register screen
//   ?preview=loading    startup loading screen
import React, { useMemo, useState } from 'react';
import { Anchor } from 'lucide-react';
import Sidebar from '../components/Sidebar';
import EmailList from '../components/EmailList';
import EmailViewer from '../components/EmailViewer';
import ComposeModal from '../components/ComposeModal';
import SettingsView from '../components/SettingsView';
import AppLockScreen from '../components/AppLockScreen';
import RegisterScreen from '../components/RegisterScreen';
import DesktopTitleBar from '../components/DesktopTitleBar';
import { INITIAL_FOLDERS } from '../mockData';

const ME = 'alex@anchormail.top';
const now = Date.now();
const ago = (minutes) => new Date(now - minutes * 60000).toISOString();

const RICH_HTML = `<table width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:24px;font-family:Arial">
<h2 style="margin:0 0 8px">Your receipt from Northwind</h2><p style="color:#555">Thanks for your order. Here is a summary of what you bought.</p>
<table width="100%" style="border-top:1px solid #ddd;margin-top:16px"><tr><td style="padding:10px 0">Annual plan</td><td align="right">$48.00</td></tr><tr><td style="padding:10px 0">Tax</td><td align="right">$3.84</td></tr><tr><td style="padding:10px 0;border-top:1px solid #ddd"><b>Total</b></td><td align="right" style="border-top:1px solid #ddd"><b>$51.84</b></td></tr></table>
<p style="margin-top:20px"><a href="https://example.com/receipt">View full receipt</a></p></td></tr></table>`;

const m = (id, props) => ({
  ownerEmail: ME,
  recipient: ME,
  attachments: [],
  starred: false,
  unread: false,
  folder: 'inbox',
  ...props,
  id,
});

const EMAILS = [
  m('e1', { senderName: 'Maya Lindqvist', senderEmail: 'maya@anchormail.top', subject: 'Contract draft - final comments', snippet: 'Looks good on my side. I made two small edits to section 4 and attached the signed copy for your records...', body: 'Looks good on my side.\n\nI made two small edits to section 4 and attached the signed copy for your records. Let me know if anything looks off before Friday.\n\nThanks,\nMaya', date: '09:41', timestamp: ago(40), unread: true, trust: 'verified', encryptionLevel: 'End-to-end encrypted, sender verified', attachments: [{ name: 'contract-signed.pdf', size: '184.2 KB', type: 'application/pdf', dataUrl: 'data:application/pdf;base64,AA==' }] }),
  m('e2', { senderName: 'Northwind Billing', senderEmail: 'billing@northwind.example', subject: 'Your receipt for September', snippet: 'Thanks for your payment. A copy of your receipt is below.', body: 'Thanks for your payment.', htmlBody: RICH_HTML, date: '08:12', timestamp: ago(150), unread: true, origin: 'external', trust: 'external', encryptionLevel: 'Encrypted on arrival (not end-to-end)' }),
  m('e3', { senderName: 'Jonas Weber', senderEmail: 'jonas@anchormail.top', subject: 'Lunch on Thursday?', snippet: 'Are you free around 12:30? There is a new place near the station I want to try.', body: 'Are you free around 12:30? There is a new place near the station I want to try.', date: 'Yesterday', timestamp: ago(60 * 20), starred: true, trust: 'verified' }),
  m('e4', { senderName: 'AnchorMail Security', senderEmail: 'security@anchormail.top', subject: 'New device signed in to your account', snippet: 'A new device just signed in to your AnchorMail account: Windows laptop.', body: 'A new device just signed in to your AnchorMail account.\n\nDevice: Windows laptop\nTime: today 07:58\n\nIf this was not you, contact support immediately.', date: 'Yesterday', timestamp: ago(60 * 26), origin: 'system', trust: 'system' }),
  m('e5', { senderName: 'Priya Nair', senderEmail: 'priya@anchormail.top', subject: 'Re: Design review notes', snippet: 'Thanks for sending these over. I will fold the feedback into the next round.', body: 'Thanks for sending these over. I will fold the feedback into the next round.', date: 'Oct 7', timestamp: ago(60 * 52), trust: 'verified', threadId: 't1' }),
  m('e6', { senderName: 'You', senderEmail: ME, recipient: 'priya@anchormail.top', subject: 'Design review notes', snippet: 'Here are my notes from the review. Main themes: spacing, hierarchy, motion.', body: 'Here are my notes from the review. Main themes: spacing, hierarchy, motion.', date: 'Oct 7', timestamp: ago(60 * 54), folder: 'sent', trust: 'own', threadId: 't1' }),
  m('e7', { senderName: 'Daniel Okafor', senderEmail: 'daniel@anchormail.top', subject: 'Sender key changed example', snippet: 'This message shows the changed-key banner.', body: 'This message shows how a changed signing key is flagged.', date: 'Oct 6', timestamp: ago(60 * 80), trust: 'key-changed', signature: { status: 'key-changed', keyFingerprint: 'a1b2c 3d4e5 f6a7b 8c9d0 e1f2a 3b4c5', signerKey: 'x' } }),
  m('e8', { senderName: 'Account Services', senderEmail: 'support@anchormail.top', subject: 'Please confirm your recovery key', snippet: 'URGENT: confirm your key within 24 hours or your account will be closed.', body: 'URGENT: confirm your key within 24 hours or your account will be closed.', date: 'Oct 5', timestamp: ago(60 * 100), folder: 'junk', origin: 'external', spoofedSender: true, trust: 'spoofed' }),
  m('e10', { senderName: '"support"', senderEmail: 'support@anchormail.top', subject: 'Welcome to AnchorMail', snippet: 'Thanks for joining. Here is how to get the most out of your mailbox.', body: 'Thanks for joining. Here is how to get the most out of your mailbox.', date: '08:29', timestamp: ago(5), unread: true, trust: 'verified' }),
  m('e9', { senderName: 'Sam Rivera', senderEmail: 'sam@anchormail.top', subject: 'Photos from the weekend', snippet: 'Sharing the best ones. The sunset shots are my favourite.', body: 'Sharing the best ones. The sunset shots are my favourite.', date: 'Oct 4', timestamp: ago(60 * 120), trust: 'unverified' })
];

const noop = () => {};
const PARAMS = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
const PREVIEW = PARAMS.get('preview') || 'app';

// ?desktop fakes the Electron bridge so the desktop-only screens (title bar,
// account picker, branded sign-in panel) can be reviewed in a normal browser.
if (typeof window !== 'undefined' && PARAMS.has('desktop')) {
  window.anchorMail = {
    windowControls: {
      isMaximized: async () => false,
      onMaximizedChange: () => () => {},
      minimize: noop,
      toggleMaximize: async () => false,
      close: noop
    },
    getDeviceAccounts: async () => ({
      success: true,
      accounts: PARAMS.has('accounts')
        ? [{ email: ME, username: 'alex' }, { email: 'work@anchormail.top', username: 'work' }]
        : []
    })
  };
  document.documentElement.classList.add('is-desktop');
}

export default function DesignPreview() {
  const [folder, setFolder] = useState(PREVIEW === 'settings' ? 'settings' : 'inbox');
  const [selected, setSelected] = useState(PREVIEW === 'app' || PREVIEW === 'compose' ? 'e1' : null);
  const [search, setSearch] = useState('');
  const [compose, setCompose] = useState(PREVIEW === 'compose');
  const [menu, setMenu] = useState(false);
  const [emails, setEmails] = useState(EMAILS);

  const selectedEmail = emails.find((e) => e.id === selected) || null;
  const thread = useMemo(() => (selectedEmail?.threadId ? emails.filter((e) => e.threadId === selectedEmail.threadId).sort((a, b) => a.timestamp.localeCompare(b.timestamp)) : []), [emails, selectedEmail]);
  const toggleStar = (id) => setEmails((prev) => prev.map((e) => (e.id === id ? { ...e, starred: !e.starred } : e)));

  if (PREVIEW === 'lock') return <AppLockScreen onUnlock={noop} onForceLogout={noop} />;
  if (PREVIEW === 'register') return <div className="app"><DesktopTitleBar /><div className="page-content"><RegisterScreen onRegisterSuccess={noop} /></div></div>;
  if (PREVIEW === 'loading') {
    return (
      <div className="app"><div className="page-content flex flex-col items-center justify-center gap-4 px-4">
        <Anchor className="h-8 w-8 text-vault-brass-400" /><p className="text-sm text-vault-text-300">Opening your mailbox...</p>
      </div></div>
    );
  }

  return (
    <div className="app">
      <DesktopTitleBar />
      <div className="page-content flex overflow-hidden">
        <Sidebar
          currentFolder={folder}
          setCurrentFolder={(f) => { setFolder(f); setSelected(null); }}
          folders={INITIAL_FOLDERS}
          emails={emails}
          onCompose={() => setCompose(true)}
          mobileOpen={menu}
          setMobileOpen={setMenu}
          currentUser={{ email: ME, username: 'alex' }}
        />
        {folder !== 'settings' && (
          <EmailList
            emails={emails}
            selectedEmailId={selected}
            onSelectEmail={setSelected}
            currentFolder={folder}
            searchQuery={search}
            setSearchQuery={setSearch}
            onToggleStar={toggleStar}
            onDeleteEmail={noop}
            onRestoreEmail={noop}
            onUnblockSender={noop}
            onEmptyTrash={noop}
            onRefresh={noop}
            isSyncing={false}
            onOpenMobileMenu={() => setMenu(true)}
          />
        )}
        {folder === 'settings' ? (
          <SettingsView
            currentUser={{ email: ME, username: 'alex' }}
            keyPath="~/.config/AnchorMail/alex_key.txt"
            keyString={`ANCHOR-KEY-${'AB12'.repeat(16)}`}
            profilePic={null}
            setProfilePic={noop}
            onUnblockSender={noop}
            notificationsEnabled
            onNotificationsChange={noop}
            onQuitApplication={noop}
            onTerminateAccount={noop}
            onSwitchAccount={noop}
            onAddNewAccount={noop}
            onOpenMobileMenu={() => setMenu(true)}
          />
        ) : (
          <div className={`h-full min-w-0 flex-1 overflow-hidden ${selected ? 'flex' : 'hidden lg:flex'}`}>
            <EmailViewer
              key={selectedEmail?.id || 'empty'}
              email={selectedEmail}
              threadMessages={thread}
              currentUserEmail={ME}
              onToggleStar={toggleStar}
              onDeleteEmail={noop}
              onRestoreEmail={noop}
              onBlockSender={noop}
              onReply={() => setCompose(true)}
              onCloseView={() => setSelected(null)}
            />
          </div>
        )}
        <ComposeModal isOpen={compose} onClose={() => setCompose(false)} onSend={async () => ({ success: true })} currentUserEmail={ME} />
      </div>
    </div>
  );
}
