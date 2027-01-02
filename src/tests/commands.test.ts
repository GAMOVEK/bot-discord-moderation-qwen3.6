import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { ChatInputCommandInteraction, GuildChannel } from 'discord.js';
import { requireChannelPermission, safeReply } from '../commands/shared.js';
import { withErrorHandling } from '../commands/types.js';
import type { BotCommand, CommandDeps } from '../commands/types.js';

type Payload = Record<string, unknown>;

interface Calls {
  defer: unknown[];
  reply: Payload[];
  edit: Payload[];
  followUp: Payload[];
}

function makeInteraction(options: { canUse: boolean | null; isOwner?: boolean }): {
  interaction: ChatInputCommandInteraction;
  calls: Calls;
} {
  const calls: Calls = { defer: [], reply: [], edit: [], followUp: [] };
  const raw: Record<string, unknown> = {
    deferred: false,
    replied: false,
    commandName: 'test',
    user: { id: 'user-1' },
    guild: { ownerId: options.isOwner === true ? 'user-1' : 'owner-1' },
    memberPermissions: options.canUse === null ? null : { has: () => options.canUse },
  };
  raw['deferReply'] = async (payload: unknown) => {
    calls.defer.push(payload);
    raw['deferred'] = true;
  };
  raw['reply'] = async (payload: Payload) => {
    calls.reply.push(payload);
    raw['replied'] = true;
  };
  raw['editReply'] = async (payload: Payload) => {
    calls.edit.push(payload);
    raw['replied'] = true;
  };
  raw['followUp'] = async (payload: Payload) => {
    calls.followUp.push(payload);
    raw['replied'] = true;
  };
  return { interaction: raw as unknown as ChatInputCommandInteraction, calls };
}

function makeCommand(execute: BotCommand['execute']): BotCommand {
  return {
    builder: new SlashCommandBuilder().setName('test').setDescription('test'),
    requiredMemberPermission: 1n,
    execute,
  };
}

const deps = {} as CommandDeps;

test('withErrorHandling rejects members without the required permission', async () => {
  const { interaction, calls } = makeInteraction({ canUse: false });
  let executed = false;
  const wrapped = withErrorHandling(
    makeCommand(async () => {
      executed = true;
    }),
  );

  await wrapped.execute(interaction, deps);

  assert.equal(executed, false);
  assert.equal(calls.defer.length, 0);
  assert.equal(calls.reply.length, 1);
  assert.equal(calls.reply[0]?.['flags'], MessageFlags.Ephemeral);
  assert.deepEqual(calls.reply[0]?.['allowedMentions'], { parse: [] });
  assert.match(String(calls.reply[0]?.['content']), /permission/);
});

test('withErrorHandling allows the guild owner and defers ephemerally', async () => {
  const { interaction, calls } = makeInteraction({ canUse: null, isOwner: true });
  let executed = false;
  const wrapped = withErrorHandling(
    makeCommand(async () => {
      executed = true;
    }),
  );

  await wrapped.execute(interaction, deps);

  assert.equal(executed, true);
  assert.equal(calls.defer.length, 1);
  assert.equal((calls.defer[0] as Payload)['flags'], MessageFlags.Ephemeral);
});

test('withErrorHandling defers and safeReply edits the deferred ephemeral reply', async () => {
  const { interaction, calls } = makeInteraction({ canUse: true });
  const wrapped = withErrorHandling(
    makeCommand(async received => {
      await safeReply(received, 'ok');
    }),
  );

  await wrapped.execute(interaction, deps);

  assert.equal(calls.defer.length, 1);
  assert.equal(calls.reply.length, 0);
  assert.equal(calls.edit.length, 1);
  assert.equal(calls.edit[0]?.['content'], 'ok');
  assert.deepEqual(calls.edit[0]?.['allowedMentions'], { parse: [] });
  assert.equal(calls.followUp.length, 0);
});

test('withErrorHandling reports unexpected errors after deferral', async () => {
  const { interaction, calls } = makeInteraction({ canUse: true });
  const originalError = console.error;
  console.error = () => {};
  try {
    const wrapped = withErrorHandling(
      makeCommand(async () => {
        throw new Error('boom');
      }),
    );
    await wrapped.execute(interaction, deps);
  } finally {
    console.error = originalError;
  }

  assert.equal(calls.edit.length, 1);
  assert.match(String(calls.edit[0]?.['content']), /erreur/);
});

test('safeReply disables mentions in a plain ephemeral reply', async () => {
  const { interaction, calls } = makeInteraction({ canUse: true });

  await safeReply(interaction, 'hello @everyone');

  assert.equal(calls.reply.length, 1);
  assert.equal(calls.reply[0]?.['content'], 'hello @everyone');
  assert.equal(calls.reply[0]?.['flags'], MessageFlags.Ephemeral);
  assert.deepEqual(calls.reply[0]?.['allowedMentions'], { parse: [] });
});

test('requireChannelPermission denies a member without channel-specific permission', async () => {
  const { interaction, calls } = makeInteraction({ canUse: true });
  const member = { id: 'user-1' };
  const makeChannel = (allowed: boolean) =>
    ({
      guild: {
        id: 'guild-1',
        members: {
          async fetch(id: string) {
            assert.equal(id, 'user-1');
            return member;
          },
        },
      },
      permissionsFor(candidate: unknown) {
        assert.equal(candidate, member);
        return { has: () => allowed };
      },
    }) as unknown as GuildChannel;

  assert.equal(await requireChannelPermission(interaction, makeChannel(false), 1n), false);
  assert.match(String(calls.reply[0]?.['content']), /permission/);
  assert.equal(await requireChannelPermission(interaction, makeChannel(true), 1n), true);
});
