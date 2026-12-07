import React, { useState, useEffect } from 'react';
import {
  Search, Star, Trash2, RefreshCw, Menu, Paperclip, Inbox, AlertTriangle,
  ChevronLeft, ChevronRight, RotateCcw, ShieldOff, ShieldAlert, ShieldCheck
} from 'lucide-react';
import { groupConversations } from '../utils/threads';
import { cleanSenderName, isOfficialSender } from '../utils/senders';
import { mailStamp } from '../utils/mailStamp';
import Modal from './ui/Modal';
import Button from './ui/Button';

// Muted, desaturated tints so initials avatars are told apart without shouting.
const AVATAR_TONES = [
  'bg-slate-500/20 text-slate-200',
  'bg-stone-500/20 text-stone-200',
  'bg-emerald-500/15 text-emerald-200',
  'bg-sky-500/15 text-sky-200',
  'bg-violet-500/15 text-violet-200',
  'bg-rose-500/15 text-rose-200',
  'bg-amber-500/15 text-amber-200'
];

function avatarTone(seed) {
  let hash = 0;
  for (const char of String(seed || '')) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

function initialsOf(name) {
  const cleaned = String(name || '').replace(/[^\p{L}\p{N} ]/gu, '').trim();
  if (!cleaned) return '?';
  const parts = cleaned.split(/\s+/);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)).toUpperCase();
}

const EMPTY_COPY = {
  inbox: ['Your inbox is empty', 'New messages will show up here.'],
  starred: ['Nothing starred', 'Star a message to keep it close.'],
  sent: ['No sent messages', 'Messages you send will be kept here.'],
  junk: ['No junk', 'Suspicious mail is filed here.'],
  blocked: ['No blocked senders', 'Mail from people you block is hidden here.'],
  trash: ['Trash is empty', 'Deleted messages stay here for 30 days.']
};

export default function EmailList({
  emails,
  selectedEmailId,
  onSelectEmail,
  currentFolder,
  searchQuery,
  setSearchQuery,
  onToggleStar,
  onDeleteEmail,
  onRestoreEmail,
  onUnblockSender,
  onEmptyTrash,
  onRefresh,
  isSyncing,
  onOpenMobileMenu
}) {
  const [deleteCandidateId, setDeleteCandidateId] = useState(null);
  const [showEmptyTrashModal, setShowEmptyTrashModal] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 20;

  // Reset to page 1 whenever folder or search query changes
  useEffect(() => {
    setCurrentPage(1);
  }, [currentFolder, searchQuery]);

  // Priority sorting for search: Title match first, then body match
  const getFilteredAndSortedEmails = () => {
    const groupedEmails = groupConversations(emails)
      .filter((messages) => {
        if (currentFolder === 'starred') return messages.some((email) => email.starred && email.folder !== 'trash');
        if (currentFolder === 'trash') return messages.some((email) => email.folder === 'trash');
        if (currentFolder === 'settings') return false;
        return messages.some((email) => email.folder === currentFolder);
      })
      .map((messages) => {
        const visibleMessages = currentFolder === 'starred'
          ? messages.filter((email) => email.starred && email.folder !== 'trash')
          : messages.filter((email) => email.folder === currentFolder);
        const latest = visibleMessages.reduce((current, email) =>
          new Date(email.timestamp || 0) > new Date(current.timestamp || 0) ? email : current
        );
        const conversationParticipant = visibleMessages.find((email) =>
          email.senderEmail?.toLowerCase() !== email.ownerEmail?.toLowerCase()
        );
        // Extract unique senders in this thread
        const senderNames = [...new Set(visibleMessages.map(m => m.senderName ? cleanSenderName(m.senderName) : m.senderEmail.split('@')[0]))].join(', ');
        return {
          ...latest,
          officialSender: isOfficialSender(conversationParticipant || latest),
          senderAvatar: conversationParticipant?.senderAvatar || latest.senderAvatar,
          threadSenders: senderNames,
          threadCount: visibleMessages.length,
          threadMessageIds: visibleMessages.map((email) => email.id),
          unread: visibleMessages.some((email) => email.unread),
          starred: visibleMessages.some((email) => email.starred)
        };
      })
      .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));

    if (!searchQuery.trim()) return groupedEmails;

    const q = searchQuery.toLowerCase();

    const titleMatches = [];
    const bodyMatches = [];

    groupedEmails.forEach((email) => {
      const subjectMatch = (email.subject || '').toLowerCase().includes(q);
      const bodyMatch = (email.body || '').toLowerCase().includes(q) ||
                        (email.snippet || '').toLowerCase().includes(q) ||
                        (email.senderName || '').toLowerCase().includes(q) ||
                        (email.senderEmail || '').toLowerCase().includes(q);

      if (subjectMatch) {
        titleMatches.push(email);
      } else if (bodyMatch) {
        bodyMatches.push(email);
      }
    });

    return [...titleMatches, ...bodyMatches];
  };

  const allFilteredEmails = getFilteredAndSortedEmails();

  // Pagination calculation
  const totalPages = Math.max(1, Math.ceil(allFilteredEmails.length / PAGE_SIZE));
  const validPage = Math.min(currentPage, totalPages);
  const startIndex = (validPage - 1) * PAGE_SIZE;
  const paginatedEmails = allFilteredEmails.slice(startIndex, startIndex + PAGE_SIZE);

  const handleTrashClick = (e, emailId) => {
    e.stopPropagation();
    if (currentFolder === 'trash') {
      setDeleteCandidateId(emailId);
    } else {
      const email = allFilteredEmails.find((item) => item.id === emailId);
      onDeleteEmail(emailId, false, email?.threadMessageIds);
    }
  };

  const confirmPermanentDelete = () => {
    if (deleteCandidateId) {
      const email = allFilteredEmails.find((item) => item.id === deleteCandidateId);
      onDeleteEmail(deleteCandidateId, true, email?.threadMessageIds);
      setDeleteCandidateId(null);
    }
  };

  if (currentFolder === 'settings') return null;

  const folderTitle = currentFolder.charAt(0).toUpperCase() + currentFolder.slice(1);
  const [emptyTitle, emptyHint] = searchQuery.trim()
    ? ['No results', `Nothing matches "${searchQuery.trim()}".`]
    : (EMPTY_COPY[currentFolder] || ['Nothing here', 'This folder is empty.']);

  const iconButton = 'flex h-7 w-7 items-center justify-center rounded-md text-vault-text-400 transition-colors duration-150 hover:bg-white/[0.08] hover:text-vault-text-100';

  return (
    <div className={`relative flex h-full w-full flex-col overflow-hidden border-r border-white/[0.05] bg-vault-ink-900 lg:w-[22rem] lg:shrink-0 xl:w-[25rem] ${selectedEmailId ? 'hidden lg:flex' : 'flex'}`}>
      {/* Header */}
      <div className="shrink-0 px-4 pb-3 pt-[max(.75rem,env(safe-area-inset-top))]">
        <div className="flex h-8 items-center justify-between">
          <div className="flex min-w-0 items-center gap-2">
            <button
              onClick={onOpenMobileMenu}
              className="-ml-1.5 rounded-md p-1.5 text-vault-text-400 transition-colors hover:bg-white/[0.06] hover:text-vault-text-100 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h2 className="truncate text-[17px] font-semibold tracking-tight text-vault-text-100">{folderTitle}</h2>
            <span className="text-[13px] tabular-nums text-vault-text-500">{allFilteredEmails.length}</span>
          </div>
          <div className="flex items-center gap-0.5">
            {currentFolder === 'trash' && allFilteredEmails.length > 0 && (
              <button
                onClick={() => setShowEmptyTrashModal(true)}
                className="mr-1 rounded-md px-2 py-1 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/10"
              >
                Empty trash
              </button>
            )}
            <button onClick={onRefresh} disabled={isSyncing} className={iconButton} title="Sync mailbox" aria-label="Sync mailbox">
              <RefreshCw className={`h-[15px] w-[15px] ${isSyncing ? 'animate-spin text-vault-brass-400' : ''}`} />
            </button>
          </div>
        </div>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-[15px] w-[15px] -translate-y-1/2 text-vault-text-500" />
          <input
            type="text"
            placeholder="Search"
            aria-label="Search mail"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-9 w-full rounded-lg bg-white/[0.04] pl-9 pr-3 text-sm text-vault-text-100 outline-none ring-1 ring-inset ring-white/[0.06] transition-shadow duration-150 placeholder:text-vault-text-500 focus:bg-white/[0.06] focus:ring-vault-brass-400/50"
          />
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {paginatedEmails.length === 0 ? (
          <div className="animate-rise flex h-full flex-col items-center justify-center gap-1 px-8 pb-16 text-center">
            <Inbox className="mb-2 h-8 w-8 text-vault-text-500" strokeWidth={1.4} />
            <p className="text-sm font-medium text-vault-text-300">{emptyTitle}</p>
            <p className="text-[13px] text-vault-text-500">{emptyHint}</p>
          </div>
        ) : (
          <ul className="space-y-0.5" role="list">
            {paginatedEmails.map((email, index) => {
              const isSelected = selectedEmailId === email.id;
              const isBlockedFolder = currentFolder === 'blocked';
              const displayName = isBlockedFolder
                ? email.senderEmail
                : (email.threadSenders || (email.senderName ? cleanSenderName(email.senderName) : email.senderEmail.split('@')[0]));
              const snippet = isBlockedFolder
                ? `Content hidden - mail from ${email.senderEmail} is blocked.`
                : (email.snippet || '').replace(/<[^>]+>/g, '').replace(/https?:\/\/[^\s]+/g, '').replace(/Open Link/g, '').trim();

              return (
                <li key={email.id} className="animate-rise" style={{ animationDelay: `${Math.min(index, 10) * 18}ms` }}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelectEmail(email.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onSelectEmail(email.id);
                      }
                    }}
                    aria-current={isSelected ? 'true' : undefined}
                    className={`group relative flex cursor-pointer gap-3 rounded-lg py-2.5 pl-5 pr-3 transition-colors duration-150 ${
                      isSelected ? 'bg-white/[0.08]' : 'hover:bg-white/[0.045]'
                    }`}
                  >
                    {email.unread && (
                      <span className="absolute left-2 top-[1.4rem] h-1.5 w-1.5 rounded-full bg-vault-brass-400" aria-label="Unread" />
                    )}

                    {email.senderAvatar ? (
                      <img src={email.senderAvatar} alt="" className="mt-0.5 h-9 w-9 shrink-0 rounded-full object-cover" />
                    ) : (
                      <div className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold ${avatarTone(email.senderEmail)}`}>
                        {initialsOf(displayName)}
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className={`truncate text-[13.5px] ${email.unread ? 'font-semibold text-vault-text-100' : 'font-medium text-vault-text-300'}`}>
                            {displayName}
                          </span>
                          {!isBlockedFolder && email.officialSender && (
                            <ShieldCheck
                              className="h-3.5 w-3.5 shrink-0 text-vault-brass-400"
                              title="Official AnchorMail account"
                              aria-label="Official AnchorMail account"
                            />
                          )}
                        </span>
                        <span className={`shrink-0 text-xs tabular-nums ${email.unread ? 'text-vault-text-300' : 'text-vault-text-500'}`}>
                          {mailStamp(email.timestamp)}
                        </span>
                      </div>

                      <div className="mt-0.5 flex items-center gap-1.5">
                        <span className={`truncate text-[13px] ${email.unread ? 'text-vault-text-100' : 'text-vault-text-300'}`}>
                          {isBlockedFolder ? 'Blocked sender' : email.subject}
                        </span>
                        {!isBlockedFolder && email.threadCount > 1 && (
                          <span className="shrink-0 rounded bg-white/[0.07] px-1 text-[11px] tabular-nums text-vault-text-400">{email.threadCount}</span>
                        )}
                        {email.spoofedSender && <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-red-400" aria-label="Forged sender" />}
                        {email.attachments && email.attachments.length > 0 && (
                          <Paperclip className="h-3 w-3 shrink-0 text-vault-text-500" aria-label="Has attachments" />
                        )}
                        {email.starred && <Star className="h-3 w-3 shrink-0 fill-vault-brass-400 text-vault-brass-400" aria-label="Starred" />}
                      </div>

                      <p className="mt-0.5 line-clamp-1 text-[12.5px] leading-snug text-vault-text-400">{snippet}</p>
                    </div>

                    {/* Quick actions appear on hover or keyboard focus only */}
                    <div className="absolute bottom-1.5 right-2 flex items-center gap-0.5 rounded-md bg-vault-ink-800 p-0.5 opacity-0 shadow-lg ring-1 ring-white/[0.08] transition-opacity duration-150 has-[:focus-visible]:opacity-100 group-hover:opacity-100">
                      {currentFolder === 'trash' && (
                        <button
                          onClick={(e) => { e.stopPropagation(); onRestoreEmail?.(email.id, email.threadMessageIds); }}
                          className={iconButton}
                          title="Restore to inbox"
                          aria-label="Restore to inbox"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {currentFolder === 'blocked' && (
                        <button
                          onClick={(e) => { e.stopPropagation(); onUnblockSender?.(email.senderEmail); }}
                          className={iconButton}
                          title={`Unblock ${email.senderEmail}`}
                          aria-label="Unblock sender"
                        >
                          <ShieldOff className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        onClick={(e) => { e.stopPropagation(); e.currentTarget.blur(); onToggleStar(email.id); }}
                        className={iconButton}
                        title={email.starred ? 'Remove star' : 'Star'}
                        aria-label={email.starred ? 'Remove star' : 'Star'}
                      >
                        <Star className={`h-3.5 w-3.5 ${email.starred ? 'fill-vault-brass-400 text-vault-brass-400' : ''}`} />
                      </button>
                      <button
                        onClick={(e) => handleTrashClick(e, email.id)}
                        className={`${iconButton} hover:!text-red-300`}
                        title={currentFolder === 'trash' ? 'Delete permanently' : 'Move to trash'}
                        aria-label={currentFolder === 'trash' ? 'Delete permanently' : 'Move to trash'}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Pagination, only when there is more than one page */}
      {totalPages > 1 && (
        <div className="flex shrink-0 items-center justify-between border-t border-white/[0.05] px-4 py-2 text-xs text-vault-text-400 pb-[max(.5rem,env(safe-area-inset-bottom))]">
          <span className="tabular-nums">
            {startIndex + 1}-{Math.min(startIndex + PAGE_SIZE, allFilteredEmails.length)} of {allFilteredEmails.length}
          </span>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={validPage === 1}
              className={`${iconButton} disabled:pointer-events-none disabled:opacity-30`}
              aria-label="Previous page"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={validPage >= totalPages}
              className={`${iconButton} disabled:pointer-events-none disabled:opacity-30`}
              aria-label="Next page"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Confirmation Modal for Permanent Trash Deletion */}
      <Modal
        open={Boolean(deleteCandidateId)}
        onClose={() => setDeleteCandidateId(null)}
        tone="danger"
        icon={AlertTriangle}
        title="Delete this message?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteCandidateId(null)}>Cancel</Button>
            <Button variant="danger" onClick={confirmPermanentDelete}>Delete</Button>
          </>
        }
      >
        It will be removed permanently and cannot be recovered.
      </Modal>

      {/* Confirmation Modal for Empty Trash */}
      <Modal
        open={showEmptyTrashModal}
        onClose={() => setShowEmptyTrashModal(false)}
        tone="danger"
        icon={AlertTriangle}
        title="Empty trash?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setShowEmptyTrashModal(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                onEmptyTrash?.();
                setShowEmptyTrashModal(false);
              }}
            >
              Empty trash
            </Button>
          </>
        }
      >
        Every message in Trash will be deleted permanently. This cannot be undone.
      </Modal>
    </div>
  );
}
