import React, { useState, useEffect, useRef } from 'react';
import { X, Send, Lock, ShieldOff, Paperclip, FileText, AlertCircle, Loader2 } from 'lucide-react';
import Button from './ui/Button';

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export default function ComposeModal({ isOpen, onClose, onSend, initialRecipient = '', initialSubject = '', replyContext = null, currentUserEmail = '' }) {
  const [recipient, setRecipient] = useState(initialRecipient);
  const [subject, setSubject] = useState(initialSubject);
  const [body, setBody] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [attachmentError, setAttachmentError] = useState('');
  const [sendError, setSendError] = useState('');
  const [encrypting, setEncrypting] = useState(false);
  const fileInputRef = useRef(null);
  const submittingRef = useRef(false);
  const normalizedRecipient = recipient.trim().toLowerCase();
  const isInternalRecipient = normalizedRecipient
    ? (normalizedRecipient.includes('@')
      ? normalizedRecipient.endsWith('@anchormail.top')
      : true)
    : false;

  useEffect(() => {
    submittingRef.current = false;
    setRecipient(initialRecipient);
    setSubject(initialSubject);
    setBody('');
    setAttachments([]);
    setAttachmentError('');
    setSendError('');
    setEncrypting(false);
  }, [isOpen, initialRecipient, initialSubject]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !submittingRef.current) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const readFileAsDataUrl = (file) => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target.result);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  };

  const handleFileAttach = async (e) => {
    setAttachmentError('');
    const files = Array.from(e.target.files);
    if (files.length > 0) {
      if (attachments.length + files.length > 5) {
        setAttachmentError('Limit reached: Maximum 5 attachments allowed per email.');
        e.target.value = '';
        return;
      }
      const existingBytes = attachments.reduce((total, attachment) => total + (attachment.byteSize || 0), 0);
      if (files.some((file) => file.size > MAX_ATTACHMENT_BYTES) || existingBytes + files.reduce((total, file) => total + file.size, 0) > MAX_TOTAL_ATTACHMENT_BYTES) {
        setAttachmentError('Each attachment must be 10 MB or smaller, with a 25 MB total limit.');
        e.target.value = '';
        return;
      }
      const BLOCKED_TYPES = ['text/html', 'image/svg+xml', 'application/javascript', 'application/x-msdownload', 'application/x-sh'];
      const BLOCKED_EXT = ['.exe', '.bat', '.cmd', '.com', '.scr', '.js', '.html', '.htm', '.svg'];
      const blocked = files.find((file) => {
        const type = (file.type || '').toLowerCase();
        const name = (file.name || '').toLowerCase();
        return BLOCKED_TYPES.includes(type) || BLOCKED_EXT.some((ext) => name.endsWith(ext));
      });
      if (blocked) {
        setAttachmentError(`Attachment type not allowed: ${blocked.name}`);
        e.target.value = '';
        return;
      }

      const newAtts = [];
      for (const file of files) {
        let dataUrl = null;
        try {
          dataUrl = await readFileAsDataUrl(file);
        } catch (err) {
          console.error('File read error:', err);
        }

        if (!dataUrl) {
          setAttachmentError(`Could not read ${file.name}. Please try attaching it again.`);
          continue;
        }

        newAtts.push({
          name: file.name,
          size: (file.size / 1024).toFixed(1) + ' KB',
          byteSize: file.size,
          type: file.type || 'application/octet-stream',
          dataUrl: dataUrl
        });
      }

      setAttachments((prev) => [...prev, ...newAtts].slice(0, 5));
    }
    e.target.value = '';
  };

  const handleRemoveAttachment = (index) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index));
    setAttachmentError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setSendError('');

    const cleanRecipient = recipient.trim().toLowerCase();
    const fullRecipient = cleanRecipient.includes('@') ? cleanRecipient : `${cleanRecipient}@anchormail.top`;
    const cleanUserEmail = (currentUserEmail || '').trim().toLowerCase();

    if (cleanUserEmail && fullRecipient === cleanUserEmail) {
      setSendError('Error: You cannot send yourself emails');
      return;
    }

    submittingRef.current = true;
    setEncrypting(true);
    let result;
    try {
      result = await onSend({ recipient, subject, body, attachments, replyContext });
    } finally {
      submittingRef.current = false;
      setEncrypting(false);
    }

    if (result && result.success) {
      onClose();
    } else if (result && result.error) {
      setSendError(`Error: ${result.error}`);
    }
  };

  const fieldLabel = 'w-14 shrink-0 text-[13px] text-vault-text-500';
  const fieldInput = 'min-w-0 flex-1 bg-transparent py-3 text-sm text-vault-text-100 outline-none placeholder:text-vault-text-500';

  return (
    <div className="animate-fadeIn fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 pb-[env(safe-area-inset-bottom)] backdrop-blur-[3px] sm:items-center sm:p-4">
      <div className="animate-sheetIn flex max-h-[100dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-vault-ink-900 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.7)] ring-1 ring-white/[0.08] sm:max-h-[90dvh] sm:rounded-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between px-5 pb-1 pt-4">
          <h3 className="text-[15px] font-semibold tracking-tight text-vault-text-100">New message</h3>
          <button
            onClick={onClose}
            disabled={encrypting}
            className="-mr-1.5 rounded-md p-1.5 text-vault-text-400 transition-colors hover:bg-white/[0.07] hover:text-vault-text-100 disabled:opacity-40"
            aria-label="Close"
          >
            <X className="h-[18px] w-[18px]" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          {/* Recipient and subject sit on hairline rows, like a letter header */}
          <div className="shrink-0 px-5">
            <label className="flex items-center border-b border-white/[0.06]">
              <span className={fieldLabel}>To</span>
              <input
                type="text"
                required
                autoFocus
                placeholder="name@anchormail.top"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value.replace(/[^a-zA-Z0-9@._+-]/g, ''))}
                className={fieldInput}
              />
            </label>
            <label className="flex items-center border-b border-white/[0.06]">
              <span className={fieldLabel}>Subject</span>
              <input
                type="text"
                required
                placeholder="What is this about?"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className={fieldInput}
              />
            </label>
          </div>

          {/* Body */}
          <div className="flex min-h-[10rem] flex-1 flex-col px-5 pt-3 sm:min-h-[14rem]">
            <textarea
              required
              maxLength={2000}
              placeholder="Write your message..."
              aria-label="Message"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="w-full flex-1 resize-none bg-transparent text-[15px] leading-relaxed text-vault-text-100 outline-none placeholder:text-vault-text-500"
            />
          </div>

          {/* Errors */}
          {(attachmentError || sendError) && (
            <div className="mx-5 mb-2 flex items-center gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-[13px] text-red-300 ring-1 ring-inset ring-red-500/20" role="alert">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{sendError || attachmentError}</span>
            </div>
          )}

          {/* Attachments */}
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 px-5 pb-3">
              {attachments.map((att, idx) => (
                <div key={idx} className="flex items-center gap-2 rounded-lg bg-white/[0.05] py-1.5 pl-2.5 pr-1.5 text-xs text-vault-text-300 ring-1 ring-inset ring-white/[0.06]">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-vault-text-400" />
                  <span className="max-w-[10rem] truncate">{att.name}</span>
                  <span className="text-vault-text-500">{att.size}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveAttachment(idx)}
                    className="rounded p-0.5 text-vault-text-500 transition-colors hover:bg-white/[0.08] hover:text-red-300"
                    aria-label={`Remove ${att.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Footer */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/[0.06] px-4 py-3 sm:px-5">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={attachments.length >= 5}
                className="rounded-lg p-2 text-vault-text-400 transition-colors hover:bg-white/[0.07] hover:text-vault-text-100 disabled:opacity-40"
                title={attachments.length >= 5 ? 'Maximum 5 attachments' : 'Attach files'}
                aria-label="Attach files"
              >
                <Paperclip className="h-4 w-4" />
              </button>
              <input type="file" ref={fileInputRef} onChange={handleFileAttach} multiple className="hidden" />
              {normalizedRecipient && (
                <span className={`flex min-w-0 items-center gap-1.5 text-xs ${isInternalRecipient ? 'text-vault-text-400' : 'text-amber-300/90'}`}>
                  {isInternalRecipient ? <Lock className="h-3.5 w-3.5 shrink-0" /> : <ShieldOff className="h-3.5 w-3.5 shrink-0" />}
                  <span className="truncate">
                    {isInternalRecipient ? 'End-to-end encrypted' : 'Other email service - not end-to-end encrypted'}
                  </span>
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <span className="hidden text-xs tabular-nums text-vault-text-500 sm:inline">{body.length}/2000</span>
              <Button type="button" variant="ghost" onClick={onClose} disabled={encrypting}>
                Discard
              </Button>
              <Button type="submit" disabled={encrypting} icon={encrypting ? undefined : Send}>
                {encrypting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Sending
                  </>
                ) : (
                  'Send'
                )}
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
