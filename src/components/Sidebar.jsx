import React from 'react';
import {
  Anchor, Inbox, Star, Send, FileText, Archive, Trash2,
  Plus, Settings, ShieldOff, AlertOctagon, X
} from 'lucide-react';
import Button from './ui/Button';

const ICONS = {
  Inbox, Star, Send, FileText, Archive, Trash2, ShieldOff, AlertOctagon, Settings
};

export default function Sidebar({
  currentFolder,
  setCurrentFolder,
  folders,
  emails,
  onCompose,
  mobileOpen,
  setMobileOpen,
  currentUser,
  profilePic
}) {
  // Unread count per folder, updated live.
  const getFolderCount = (folderId) => {
    if (folderId === 'starred') {
      return emails.filter((e) => e.starred && e.unread && e.folder !== 'trash').length;
    }
    return emails.filter((e) => e.unread && e.folder === folderId).length;
  };

  const displayName = currentUser?.username || (currentUser?.email || '').split('@')[0] || 'Account';
  const initial = displayName.charAt(0).toUpperCase() || 'A';

  return (
    <>
      {mobileOpen && (
        <div
          className="animate-fadeIn fixed inset-0 z-30 bg-black/60 backdrop-blur-[3px] lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}
      <aside
        className={`
          fixed inset-y-0 left-0 z-40 flex w-[min(17rem,88vw)] flex-col bg-vault-ink-950 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] ring-1 ring-white/[0.06] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]
          lg:static lg:w-60 lg:translate-x-0 lg:ring-0 lg:border-r lg:border-white/[0.05]
          ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}
        `}
      >
        {/* Brand */}
        <div className="flex h-14 shrink-0 items-center justify-between px-4">
          <div className="flex items-center gap-2.5">
            <Anchor className="h-[18px] w-[18px] text-vault-brass-400" strokeWidth={2} />
            <span className="text-[15px] font-semibold tracking-tight text-vault-text-100">Anchor Mail</span>
          </div>
          <button
            onClick={() => setMobileOpen(false)}
            className="rounded-md p-1.5 text-vault-text-400 transition-colors hover:bg-white/[0.06] hover:text-vault-text-100 lg:hidden"
            aria-label="Close menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Compose */}
        <div className="px-3 pb-3">
          <Button onClick={onCompose} icon={Plus} className="w-full">
            New message
          </Button>
        </div>

        {/* Folders */}
        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-1" aria-label="Folders">
          {folders.filter((f) => f.id !== 'drafts' && f.id !== 'archive').map((folder) => {
            const isActive = currentFolder === folder.id;
            const liveCount = getFolderCount(folder.id);
            const Icon = ICONS[folder.icon] || Inbox;

            return (
              <button
                key={folder.id}
                onClick={() => {
                  setCurrentFolder(folder.id);
                  setMobileOpen(false);
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`group flex h-9 w-full items-center justify-between rounded-lg px-2.5 text-[13.5px] transition-[background-color,color] duration-150 ease-out ${
                  isActive
                    ? 'bg-white/[0.07] font-medium text-vault-text-100'
                    : 'text-vault-text-300 hover:bg-white/[0.04] hover:text-vault-text-100'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon
                    className={`h-4 w-4 transition-colors duration-150 ${isActive ? 'text-vault-brass-400' : 'text-vault-text-400 group-hover:text-vault-text-300'}`}
                    strokeWidth={1.9}
                  />
                  {folder.name}
                </span>
                {liveCount > 0 && (
                  <span className={`text-xs tabular-nums ${isActive ? 'text-vault-text-300' : 'text-vault-text-400'}`}>
                    {liveCount > 99 ? '99+' : liveCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Account */}
        <div className="shrink-0 border-t border-white/[0.05] p-3">
          <div className="flex items-center gap-2.5 rounded-lg p-1.5">
            {profilePic ? (
              <img src={profilePic} alt="" className="h-8 w-8 shrink-0 rounded-full object-cover" />
            ) : (
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/[0.07] text-[13px] font-semibold text-vault-text-100">
                {initial}
              </div>
            )}
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-[13px] font-medium text-vault-text-100">{displayName}</p>
              <p className="mt-0.5 truncate text-xs text-vault-text-400">{currentUser?.email}</p>
            </div>
            <button
              onClick={() => {
                setCurrentFolder('settings');
                setMobileOpen(false);
              }}
              aria-label="Settings"
              title="Settings"
              className={`rounded-md p-1.5 transition-colors duration-150 ${
                currentFolder === 'settings'
                  ? 'bg-white/[0.07] text-vault-brass-400'
                  : 'text-vault-text-400 hover:bg-white/[0.06] hover:text-vault-text-100'
              }`}
            >
              <Settings className="h-4 w-4" strokeWidth={1.9} />
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
