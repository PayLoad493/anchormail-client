const normalizeId = (value) => String(value || '').trim().replace(/^<+|>+$/g, '').toLowerCase();

const getReferences = (message) => {
  if (Array.isArray(message.references)) return message.references;
  if (typeof message.references === 'string') return message.references.split(/\s+/);
  return [];
};

const getMessageIds = (message) => new Set([
  message.threadId,
  message.messageId,
  message.inReplyTo,
  ...getReferences(message)
].map(normalizeId).filter(Boolean));

export function groupConversations(messages) {
  const groups = [];

  messages.forEach((message) => {
    const ids = getMessageIds(message);
    const matchingIndexes = groups
      .map((group, index) => [...ids].some((id) => group.ids.has(id)) ? index : -1)
      .filter((index) => index >= 0);

    if (matchingIndexes.length === 0) {
      groups.push({ ids, messages: [message] });
      return;
    }

    const target = groups[matchingIndexes[0]];
    target.messages.push(message);
    ids.forEach((id) => target.ids.add(id));

    for (let i = matchingIndexes.length - 1; i > 0; i -= 1) {
      const merged = groups[matchingIndexes[i]];
      merged.messages.forEach((item) => target.messages.push(item));
      merged.ids.forEach((id) => target.ids.add(id));
      groups.splice(matchingIndexes[i], 1);
    }
  });

  return groups.map((group) => group.messages);
}

export function getConversation(messages, selectedMessage) {
  if (!selectedMessage) return [];
  return groupConversations(messages).find((group) =>
    group.some((message) => message.id === selectedMessage.id)
  ) || [selectedMessage];
}
