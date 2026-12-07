// Combines the mailbox list the server just sent with what this device already
// knows. Kept in one place because the background refresh and the manual refresh
// must treat messages identically.

// - Local read / star changes win until the server reflects them.
// - A message that is mid-send, or was sent in the last moments, stays in the
//   list even if this particular server answer was requested before the send
//   finished (otherwise it vanishes until the next refresh).
// - A message the person just deleted stays out.
export function mergeServerMessages({ previous, serverMessages, pendingSendIds, pendingDeleteIds, recentSentIds, now = Date.now() }) {
  const localReadSet = new Set(previous.filter((message) => !message.unread).map((message) => message.id));
  const localStarMap = new Map(previous.map((message) => [message.id, message.starred]));

  const merged = serverMessages
    .filter((message) => !pendingDeleteIds.has(message.id))
    .map((message) => ({
      ...message,
      unread: localReadSet.has(message.id) ? false : message.unread,
      starred: localStarMap.has(message.id) ? localStarMap.get(message.id) : message.starred
    }));
  const serverIds = new Set(merged.map((message) => message.id));

  const pending = previous.filter((message) => pendingSendIds.has(message.id) && !serverIds.has(message.id));
  const justSent = previous.filter((message) => (recentSentIds.get(message.id) || 0) > now
    && !serverIds.has(message.id) && !pendingDeleteIds.has(message.id));
  return [...pending, ...justSent, ...merged];
}
