// The messages between a suspended account and support, set out as one chat.

// The messages between this account and support, oldest first. Only those from
// the moment the suspension began: an older exchange is not part of this chat.
export function supportConversation(messages, supportAddress, since = '') {
  const support = String(supportAddress || '').toLowerCase();
  if (!support) return [];
  const start = Date.parse(since || '');
  return messages
    .filter((message) => !Number.isFinite(start) || !message.timestamp || Date.parse(message.timestamp) >= start)
    .filter((message) => message.folder === 'sent'
      ? String(message.recipient || '').toLowerCase().includes(support)
      : message.folder === 'inbox' && String(message.senderEmail || '').toLowerCase().includes(support))
    // A message with no time yet is one that is just being sent: it is the newest.
    .sort((a, b) => (Date.parse(a.timestamp) || Infinity) - (Date.parse(b.timestamp) || Infinity) || 0);
}

// Everything in the support chat belongs to one conversation: each new message
// answers the previous one, so it stays a single thread for the person and for
// support instead of arriving as a separate email every time.
export function supportReplyContext(conversation) {
  const known = conversation.filter((message) => message.messageId);
  if (known.length === 0) return undefined;
  const first = known[0];
  const last = known[known.length - 1];
  return {
    messageId: last.messageId,
    threadId: first.threadId || first.messageId,
    references: [...new Set([first.messageId, ...(last.references || []), last.messageId].filter(Boolean))]
  };
}

export function supportSubject(conversation, reference) {
  return `${conversation.length ? 'Re: ' : ''}Account suspension ${reference}`;
}
