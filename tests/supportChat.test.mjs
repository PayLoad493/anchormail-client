import test from 'node:test';
import assert from 'node:assert/strict';
import { supportConversation, supportReplyContext, supportSubject } from '../src/utils/supportChat.js';
import { groupConversations } from '../src/utils/threads.js';

const SUPPORT = 'support@anchormail.top';
const minutes = (n) => new Date(Date.UTC(2026, 9, 10, 9, n)).toISOString();

test('only the conversation with support is picked out, oldest first', () => {
  const messages = [
    { id: '3', folder: 'sent', recipient: SUPPORT, timestamp: minutes(30) },
    { id: 'x', folder: 'inbox', senderEmail: 'friend@anchormail.top', timestamp: minutes(5) },
    { id: '1', folder: 'sent', recipient: SUPPORT, timestamp: minutes(0) },
    { id: '2', folder: 'inbox', senderEmail: '"AnchorMail Support" <support@anchormail.top>', timestamp: minutes(10) },
    { id: 'y', folder: 'sent', recipient: 'friend@anchormail.top', timestamp: minutes(15) },
    { id: 'z', folder: 'trash', senderEmail: SUPPORT, timestamp: minutes(20) }
  ];
  assert.deepEqual(supportConversation(messages, SUPPORT).map(message => message.id), ['1', '2', '3']);
  assert.deepEqual(supportConversation(messages, ''), []);
});

test('the first message starts a thread, and every later one answers the previous message', () => {
  assert.equal(supportReplyContext([]), undefined);
  // Not yet reconciled with the server (no message id): nothing to answer yet.
  assert.equal(supportReplyContext([{ id: 'pending', folder: 'sent' }]), undefined);

  const first = { messageId: 'a1', threadId: 'a1' };
  assert.deepEqual(supportReplyContext([first]), { messageId: 'a1', threadId: 'a1', references: ['a1'] });

  const reply = { messageId: 'b2', threadId: 'a1', inReplyTo: 'a1', references: ['a1'] };
  assert.deepEqual(supportReplyContext([first, reply]), { messageId: 'b2', threadId: 'a1', references: ['a1', 'b2'] });

  assert.equal(supportSubject([], 'S-1A2B3C'), 'Account suspension S-1A2B3C');
  assert.equal(supportSubject([first], 'S-1A2B3C'), 'Re: Account suspension S-1A2B3C');
});

test('a whole chat with support groups into one conversation, on both sides', () => {
  // Message 1 from the person, support's answer, then the person's second message
  // built from the context above (what the server stores and delivers).
  const mine1 = { id: 's1', folder: 'sent', recipient: SUPPORT, messageId: 'a1', threadId: 'a1', references: [], timestamp: minutes(0) };
  const support1 = { id: 'r1', folder: 'inbox', senderEmail: SUPPORT, messageId: 'b2', inReplyTo: 'a1', references: ['a1'], threadId: 'a1', timestamp: minutes(10) };
  const context = supportReplyContext(supportConversation([mine1, support1], SUPPORT));
  const mine2 = { id: 's2', folder: 'sent', recipient: SUPPORT, messageId: 'c3', inReplyTo: context.messageId, threadId: context.threadId, references: context.references, timestamp: minutes(20) };

  assert.equal(groupConversations([mine2, support1, mine1]).length, 1);
  // Support receives the same message with the same thread headers.
  const received = { id: 'in2', folder: 'inbox', senderEmail: 'test@anchormail.top', messageId: 'c3', inReplyTo: 'b2', references: ['a1', 'b2'], threadId: 'a1' };
  const supportInbox = [
    { id: 'in1', folder: 'inbox', senderEmail: 'test@anchormail.top', messageId: 'a1', threadId: 'a1' },
    { id: 'out1', folder: 'sent', recipient: 'test@anchormail.top', messageId: 'b2', inReplyTo: 'a1', references: ['a1'], threadId: 'a1' },
    received
  ];
  assert.equal(groupConversations(supportInbox).length, 1);

  // Without the context (the old behaviour) every message is its own conversation.
  const alone = [
    { id: 'x1', messageId: 'p1', threadId: 'p1', folder: 'sent', recipient: SUPPORT },
    { id: 'x2', messageId: 'p2', threadId: 'p2', folder: 'sent', recipient: SUPPORT }
  ];
  assert.equal(groupConversations(alone).length, 2);
});

test('the chat starts at the suspension: older messages with support are not shown', () => {
  const since = minutes(60);
  const messages = [
    { id: 'old', folder: 'inbox', senderEmail: SUPPORT, timestamp: minutes(10) },
    { id: 'old-mine', folder: 'sent', recipient: SUPPORT, timestamp: minutes(20) },
    { id: 'new', folder: 'inbox', senderEmail: SUPPORT, timestamp: minutes(70) },
    // A message that has just been typed has no server time yet and stays visible.
    { id: 'typing', folder: 'sent', recipient: SUPPORT }
  ];
  // The one still being sent is the newest, so it sits at the bottom of the chat.
  assert.deepEqual(supportConversation(messages, SUPPORT, since).map(message => message.id), ['new', 'typing']);
  assert.equal(supportConversation(messages, SUPPORT).length, 4);
});
