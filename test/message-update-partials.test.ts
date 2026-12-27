import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, Events } from 'discord.js';
import type { AppContext } from '../src/context.js';
import { openDatabase } from '../src/db/index.js';
import { updateSettings } from '../src/db/settings.js';
import { registerEvents } from '../src/events/register.js';

/**
 * Register-level tests for the MessageUpdate handler (T79).
 *
 * They exercise the handler decision logic in src/events/register.ts through
 * a real discord.js Client (never logged in): registerEvents wires the
 * listener, we invoke it directly and assert what reached the log channel.
 * Complements test/modlog.test.ts, which covers postMessageEditLog itself.
 */

type AnyMessage = {
  id: string;
  channelId: string;
  content?: string;
  partial: boolean;
  author: { id: string; bot: boolean };
  guild: unknown;
  url?: string;
  fetch: () => Promise<AnyMessage>;
};

function setupGuild(sentEmbeds: unknown[][]): Record<string, unknown> {
  return {
    id: 'guild1',
    channels: {
      fetch: async (id: string) =>
        id === 'logch'
          ? {
              isSendable: () => true,
              send: async (payload: { embeds: unknown[] }) => {
                sentEmbeds.push(payload.embeds);
                return {};
              },
            }
          : null,
    },
  };
}

function setup() {
  const { db, cache } = openDatabase(':memory:');
  const ctx: AppContext = { db, cache };
  updateSettings(ctx, 'guild1', { messageLogEnabled: true, messageLogChannelId: 'logch' });

  const sentEmbeds: unknown[][] = [];
  const guild = setupGuild(sentEmbeds);

  const client = new Client({ intents: [], partials: [] });
  const stop = registerEvents(client, ctx);
  const handler = client.listeners(Events.MessageUpdate)[0] as
    | ((oldMessage: AnyMessage, newMessage: AnyMessage) => Promise<void>)
    | undefined;
  assert.ok(handler, 'MessageUpdate handler should be registered');

  return {
    guild,
    sentEmbeds,
    emit: (oldMessage: AnyMessage, newMessage: AnyMessage) => handler!(oldMessage, newMessage),
    teardown: () => {
      stop();
      db.close();
    },
  };
}

function mockMessage(
  guild: unknown,
  opts: {
    id: string;
    content?: string;
    partial?: boolean;
    fetchImpl?: () => Promise<AnyMessage>;
  },
): AnyMessage {
  return {
    id: opts.id,
    channelId: 'ch1',
    content: opts.content,
    partial: opts.partial ?? false,
    author: { id: 'user1', bot: false },
    guild,
    url: `https://discord.com/channels/guild1/ch1/${opts.id}`,
    fetch: opts.fetchImpl ?? (async () => {
      throw new Error('fetch not implemented for this mock');
    }),
  };
}

/** Recovers a partial message from a canned full payload. */
function recoverableMessage(guild: unknown, id: string, content: string): AnyMessage {
  return mockMessage(guild, {
    id,
    partial: true,
    fetchImpl: async () =>
      mockMessage(guild, { id, content }),
  });
}

function embedFields(sentEmbeds: unknown[][], embedIndex = 0): Record<string, string>[] {
  const embed = (sentEmbeds[embedIndex][0] as { toJSON(): { fields: Record<string, string>[] } }).toJSON();
  return embed.fields;
}

test('MessageUpdate: cached messages with identical content are skipped', async (t) => {
  const h = setup();
  t.after(h.teardown);
  const oldMsg = mockMessage(h.guild, { id: 'm1', content: 'hello' });
  const newMsg = mockMessage(h.guild, { id: 'm1', content: 'hello' });

  await h.emit(oldMsg, newMsg);

  assert.equal(h.sentEmbeds.length, 0);
});

test('MessageUpdate: cached messages with changed content are logged', async (t) => {
  const h = setup();
  t.after(h.teardown);
  const oldMsg = mockMessage(h.guild, { id: 'm1', content: 'hello' });
  const newMsg = mockMessage(h.guild, { id: 'm1', content: 'hello world' });

  await h.emit(oldMsg, newMsg);

  assert.equal(h.sentEmbeds.length, 1);
  const fields = embedFields(h.sentEmbeds);
  assert.equal(fields.find((f) => f.name === 'Before')?.value, 'hello');
  assert.equal(fields.find((f) => f.name === 'After')?.value, 'hello world');
});

test('MessageUpdate: both partial with recoverable changed content are logged (regression: partial content equality must not skip)', async (t) => {
  const h = setup();
  t.after(h.teardown);
  const oldMsg = recoverableMessage(h.guild, 'm1', 'before restart');
  const newMsg = recoverableMessage(h.guild, 'm1', 'edited while offline');

  await h.emit(oldMsg, newMsg);

  assert.equal(h.sentEmbeds.length, 1);
  const fields = embedFields(h.sentEmbeds);
  assert.equal(fields.find((f) => f.name === 'Before')?.value, 'before restart');
  assert.equal(fields.find((f) => f.name === 'After')?.value, 'edited while offline');
});

test('MessageUpdate: both partial recovering identical content are skipped', async (t) => {
  const h = setup();
  t.after(h.teardown);
  const oldMsg = recoverableMessage(h.guild, 'm1', 'same content');
  const newMsg = recoverableMessage(h.guild, 'm1', 'same content');

  await h.emit(oldMsg, newMsg);

  assert.equal(h.sentEmbeds.length, 0);
});

test('MessageUpdate: unrecoverable new message is skipped', async (t) => {
  const h = setup();
  t.after(h.teardown);
  const oldMsg = mockMessage(h.guild, { id: 'm1', content: 'old' });
  const newMsg = mockMessage(h.guild, {
    id: 'm1',
    partial: true,
    fetchImpl: async () => {
      throw new Error('Unknown Message');
    },
  });

  await h.emit(oldMsg, newMsg);

  assert.equal(h.sentEmbeds.length, 0);
});

test('MessageUpdate: unrecoverable old message still logs with placeholder', async (t) => {
  const h = setup();
  t.after(h.teardown);
  const oldMsg = mockMessage(h.guild, {
    id: 'm1',
    partial: true,
    fetchImpl: async () => {
      throw new Error('Unknown Message');
    },
  });
  const newMsg = recoverableMessage(h.guild, 'm1', 'recovered new content');

  await h.emit(oldMsg, newMsg);

  assert.equal(h.sentEmbeds.length, 1);
  const fields = embedFields(h.sentEmbeds);
  assert.equal(fields.find((f) => f.name === 'Before')?.value, '[Content unavailable]');
  assert.equal(fields.find((f) => f.name === 'After')?.value, 'recovered new content');
});

test('MessageUpdate: consecutive partial edits each log once', async (t) => {
  const h = setup();
  t.after(h.teardown);

  await h.emit(recoverableMessage(h.guild, 'm1', 'v1'), recoverableMessage(h.guild, 'm1', 'v2'));
  await h.emit(recoverableMessage(h.guild, 'm1', 'v2'), recoverableMessage(h.guild, 'm1', 'v3'));

  assert.equal(h.sentEmbeds.length, 2);
  assert.equal(embedFields(h.sentEmbeds, 0).find((f) => f.name === 'After')?.value, 'v2');
  assert.equal(embedFields(h.sentEmbeds, 1).find((f) => f.name === 'Before')?.value, 'v2');
  assert.equal(embedFields(h.sentEmbeds, 1).find((f) => f.name === 'After')?.value, 'v3');
});