import React, { useEffect, useRef, useState } from 'react';
import { LifeBuoy, LogOut, RefreshCw, Send, ShieldAlert, ShieldCheck } from 'lucide-react';
import { supportConversation } from '../utils/supportChat';

const MAX_LENGTH = 2000;

function formatDate(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time)
    ? new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
    : '';
}

function formatTime(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time)
    ? new Date(time).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : '';
}

// Shown instead of the mailbox while an account is suspended. The server lets a
// suspended account do exactly one thing - exchange messages with support - so
// this screen is that conversation, set out like a chat.
export default function SuspendedScreen({ suspension, account, messages, onSend, onRefresh, onUseAnotherAccount, onQuit }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const endRef = useRef(null);

  const thread = supportConversation(messages, suspension.supportAddress, suspension.since);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [thread.length]);

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    // The box empties at once and the message appears in the chat right away.
    // Only if it cannot be sent are the words put back, with the reason.
    setText('');
    setError('');
    const result = await onSend(body);
    if (!result?.success) {
      setText((current) => current || body);
      setError(result?.error || 'Your message could not be sent. Please try again.');
    }
  };

  const check = async () => {
    setChecking(true);
    try { await onRefresh(); } finally { setChecking(false); }
  };

  return (
    <div className="flex h-full w-full justify-center overflow-y-auto bg-vault-ink-950 px-4 py-6">
      <div className="flex w-full max-w-xl flex-col">
        <div className="flex shrink-0 flex-col items-center text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/10 ring-1 ring-inset ring-amber-500/25">
            <ShieldAlert className="h-7 w-7 text-amber-300" strokeWidth={1.7} />
          </div>
          <h1 className="mt-4 text-xl font-semibold tracking-tight text-vault-text-100">This account has been suspended</h1>
          <p className="mt-1.5 max-w-md text-[13.5px] leading-relaxed text-vault-text-400">
            Access to the mailbox <span className="text-vault-text-300">{account?.email}</span> is paused while we look into it.
            Your messages are safe and nothing has been deleted.
          </p>
        </div>

        <div className="mt-5 shrink-0 rounded-xl bg-white/[0.04] p-4 ring-1 ring-inset ring-white/[0.07]">
          <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-[13px]">
            <dt className="text-vault-text-500">Reason</dt>
            <dd className="text-vault-text-100">{suspension.reason}</dd>
            <dt className="text-vault-text-500">Since</dt>
            <dd className="text-vault-text-300">{formatDate(suspension.since)}</dd>
            <dt className="text-vault-text-500">Reference</dt>
            <dd className="font-mono text-vault-text-300">{suspension.id}</dd>
          </dl>
        </div>

        <section className="mt-4 flex shrink-0 flex-col overflow-hidden rounded-xl bg-vault-ink-800 ring-1 ring-inset ring-white/[0.08]" aria-label="Message AnchorMail Support">
          <header className="flex items-center gap-3 border-b border-white/[0.06] px-4 py-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-vault-brass-400/15 text-vault-brass-300"><LifeBuoy className="h-[18px] w-[18px]" /></span>
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-[14px] font-semibold text-vault-text-100">
                AnchorMail Support
                <ShieldCheck className="h-3.5 w-3.5 text-vault-brass-400" aria-label="Official AnchorMail account" />
              </p>
              <p className="text-[12px] text-vault-text-400">Replies arrive here. You can only message support while suspended.</p>
            </div>
          </header>

          <div className="max-h-[320px] min-h-[160px] space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
            {thread.length === 0 && (
              <p className="py-6 text-center text-[13px] leading-relaxed text-vault-text-500">
                No messages yet. Tell us what happened and we will review your account.
              </p>
            )}
            {thread.map((message) => {
              const mine = message.folder === 'sent';
              return (
                <div key={message.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[13.5px] leading-relaxed ${mine ? 'rounded-br-md bg-vault-brass-400 text-vault-ink-950' : 'rounded-bl-md bg-white/[0.07] text-vault-text-100'}`}>
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message.body || message.snippet || ''}</p>
                    <p className={`mt-1 text-[11px] ${mine ? 'text-vault-ink-950/60' : 'text-vault-text-500'}`}>{formatTime(message.timestamp)}</p>
                  </div>
                </div>
              );
            })}
            <div ref={endRef} />
          </div>

          <div className="border-t border-white/[0.06] p-3">
            {error && <p className="mb-2 rounded-lg bg-red-500/10 px-3 py-2 text-[12.5px] text-red-200" role="alert">{error}</p>}
            <div className="flex items-end gap-2">
              <textarea
                value={text}
                onChange={(event) => setText(event.target.value.slice(0, MAX_LENGTH))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    send();
                  }
                }}
                rows={2}
                placeholder="Write to AnchorMail Support"
                aria-label="Message to AnchorMail Support"
                className="min-h-[44px] flex-1 resize-none rounded-lg bg-white/[0.05] px-3 py-2.5 text-[13.5px] text-vault-text-100 outline-none ring-1 ring-inset ring-white/[0.08] placeholder:text-vault-text-500 focus:ring-vault-brass-400/50"
              />
              <button
                type="button"
                onClick={send}
                disabled={!text.trim()}
                className="flex h-[44px] items-center gap-2 rounded-lg bg-vault-brass-400 px-4 text-[13.5px] font-semibold text-vault-ink-950 transition-colors hover:bg-vault-brass-300 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-4 w-4" /> Send
              </button>
            </div>
            <p className="mt-1.5 text-right text-[11px] tabular-nums text-vault-text-500">{text.length} / {MAX_LENGTH}</p>
          </div>
        </section>

        <div className="mt-4 flex shrink-0 flex-wrap items-center justify-center gap-2 pb-2">
          <button type="button" onClick={check} disabled={checking} className="flex items-center gap-2 rounded-lg px-3 py-2 text-[13px] font-medium text-vault-text-300 transition-colors hover:bg-white/[0.06] hover:text-vault-text-100 disabled:opacity-60">
            <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} /> Check for a reply
          </button>
          <button type="button" onClick={onUseAnotherAccount} className="rounded-lg px-3 py-2 text-[13px] font-medium text-vault-text-300 transition-colors hover:bg-white/[0.06] hover:text-vault-text-100">
            Use a different account
          </button>
          {onQuit && (
            <button type="button" onClick={onQuit} className="flex items-center gap-2 rounded-lg px-3 py-2 text-[13px] font-medium text-vault-text-400 transition-colors hover:bg-white/[0.06] hover:text-vault-text-100">
              <LogOut className="h-3.5 w-3.5" /> Quit
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
