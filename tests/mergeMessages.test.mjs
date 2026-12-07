import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeServerMessages } from '../src/utils/mergeMessages.js';

const NOW = 1_000_000;
const empty = () => ({ pendingSendIds: new Set(), pendingDeleteIds: new Set(), recentSentIds: new Map() });
const ids = (list) => list.map((message) => message.id);

test('a message sent while a refresh was already in flight does not vanish when that older answer arrives', () => {
  // The refresh was requested before the send finished, so the server's answer
  // does not contain the new message yet - but this device just sent it.
  const sent = { id: 'sent-1', folder: 'sent', unread: false };
  const staleAnswer = [{ id: 'old-1', unread: true }];
  const state = empty();
  state.recentSentIds.set('sent-1', NOW + 90_000);

  const result = mergeServerMessages({ previous: [sent, { id: 'old-1', unread: true }], serverMessages: staleAnswer, ...state, now: NOW });
  assert.deepEqual(ids(result), ['sent-1', 'old-1']);

  // The old behaviour (nothing remembered) drops it - the "shows for a second" bug.
  const forgotten = mergeServerMessages({ previous: [sent, { id: 'old-1', unread: true }], serverMessages: staleAnswer, ...empty(), now: NOW });
  assert.deepEqual(ids(forgotten), ['old-1']);
});

test('once the server has the message there is no duplicate, and it stops being remembered after a while', () => {
  const state = empty();
  state.recentSentIds.set('sent-1', NOW + 90_000);
  const sent = { id: 'sent-1', folder: 'sent', unread: false };

  const withServerCopy = mergeServerMessages({ previous: [sent], serverMessages: [{ id: 'sent-1', folder: 'sent' }], ...state, now: NOW });
  assert.deepEqual(ids(withServerCopy), ['sent-1']);

  const afterExpiry = mergeServerMessages({ previous: [sent], serverMessages: [], ...state, now: NOW + 91_000 });
  assert.deepEqual(ids(afterExpiry), []);
});

test('a message still being sent stays visible, and one the person deleted stays gone', () => {
  const state = empty();
  state.pendingSendIds.add('email-1');
  state.pendingDeleteIds.add('gone');
  state.recentSentIds.set('also-gone', NOW + 90_000);
  state.pendingDeleteIds.add('also-gone');

  const result = mergeServerMessages({
    previous: [{ id: 'email-1' }, { id: 'also-gone' }],
    serverMessages: [{ id: 'gone' }, { id: 'kept' }],
    ...state,
    now: NOW
  });
  assert.deepEqual(ids(result), ['email-1', 'kept']);
});

test('local read and star changes win over the server until it catches up', () => {
  const result = mergeServerMessages({
    previous: [{ id: 'a', unread: false, starred: true }],
    serverMessages: [{ id: 'a', unread: true, starred: false }, { id: 'b', unread: true, starred: false }],
    ...empty(),
    now: NOW
  });
  assert.deepEqual(result.map(({ id, unread, starred }) => [id, unread, starred]), [['a', false, true], ['b', true, false]]);
});
