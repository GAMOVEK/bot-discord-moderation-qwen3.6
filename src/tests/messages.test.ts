import test from 'node:test';
import assert from 'node:assert/strict';
import type { TextChannel } from 'discord.js';
import { LIMITS } from '../config.js';
import { purgeMessages } from '../lib/messages.js';

interface FakeMessage {
  id: string;
  pinned: boolean;
  createdTimestamp: number;
  author: { id: string };
  deleted: boolean;
  delete(): Promise<void>;
}

function makeMessage(
  id: string,
  options: { pinned?: boolean; ageMs?: number; authorId?: string } = {},
): FakeMessage {
  const message: FakeMessage = {
    id,
    pinned: options.pinned ?? false,
    createdTimestamp: Date.now() - (options.ageMs ?? 0),
    author: { id: options.authorId ?? 'user-1' },
    deleted: false,
    async delete() {
      message.deleted = true;
    },
  };
  return message;
}

function makeChannel(messages: FakeMessage[]): { channel: TextChannel; bulkCalls: string[][] } {
  const bulkCalls: string[][] = [];
  const fetched = new Map(messages.map(message => [message.id, message]));
  const channel = {
    messages: {
      async fetch() {
        return fetched;
      },
    },
    async bulkDelete(chunk: FakeMessage[]) {
      bulkCalls.push(chunk.map(message => message.id));
      for (const message of chunk) message.deleted = true;
      return new Map(chunk.map(message => [message.id, message]));
    },
  } as unknown as TextChannel;
  return { channel, bulkCalls };
}

test('purgeMessages preserves pinned messages and deletes recent and old unpinned ones', async () => {
  const recent = makeMessage('recent');
  const pinned = makeMessage('pinned', { pinned: true });
  const old = makeMessage('old', { ageMs: LIMITS.bulkDeleteMaxAgeMs + 1_000 });
  const { channel, bulkCalls } = makeChannel([recent, pinned, old]);

  const result = await purgeMessages(channel, { limit: 50 });

  assert.deepEqual(result, { fetched: 3, deleted: 2, skippedPinned: 1 });
  assert.deepEqual(bulkCalls, [['recent']]);
  assert.equal(recent.deleted, true);
  assert.equal(old.deleted, true);
  assert.equal(pinned.deleted, false);
});

test('purgeMessages filters by author without deleting other members messages', async () => {
  const mine = makeMessage('mine', { authorId: 'user-1' });
  const other = makeMessage('other', { authorId: 'user-2' });
  const { channel, bulkCalls } = makeChannel([mine, other]);

  const result = await purgeMessages(channel, { limit: 50, authorId: 'user-1' });

  assert.deepEqual(result, { fetched: 2, deleted: 1, skippedPinned: 0 });
  assert.deepEqual(bulkCalls, [['mine']]);
  assert.equal(mine.deleted, true);
  assert.equal(other.deleted, false);
});

test('purgeMessages reports pinned messages when nothing can be deleted', async () => {
  const pinned = makeMessage('pinned', { pinned: true });
  const { channel, bulkCalls } = makeChannel([pinned]);

  const result = await purgeMessages(channel, { limit: 50 });

  assert.deepEqual(result, { fetched: 1, deleted: 0, skippedPinned: 1 });
  assert.deepEqual(bulkCalls, []);
  assert.equal(pinned.deleted, false);
});
