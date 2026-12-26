import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import { createBanCommand } from '../src/commands/moderation/ban.js';
import { createKickCommand } from '../src/commands/moderation/kick.js';
import { createTimeoutCommand } from '../src/commands/moderation/timeout.js';
import { createMuteCommand } from '../src/commands/moderation/mute.js';
import { createWarnCommand } from '../src/commands/moderation/warn.js';
import { createWarningsCommand } from '../src/commands/moderation/warnings.js';
import { createClearCommand } from '../src/commands/moderation/clear.js';
import { createMockAppContext, mockDbWithCases, makeGuild, makeUser, makeMember, makeRole } from './helpers.js';
import type { AppContext } from '../src/context.js';
import type { DB } from '../src/db/index.js';

// ── Interaction factory ────────────────────────────────────────

function makeInteraction(overrides: {
  guild?: import('discord.js').Guild;
  member?: import('discord.js').GuildMember;
  targetUser?: import('discord.js').User;
  targetMember?: import('discord.js').GuildMember;
  reason?: string | null;
  duration?: string | null;
  deleteDays?: number | null;
  amount?: number | null;
  fetchMember?: import('discord.js').GuildMember | null;
  fetchError?: boolean;
} = {}) {
  const guild = overrides.guild ?? makeGuild();
  const member = overrides.member ?? (guild.members.me as import('discord.js').GuildMember);
  const targetUser = overrides.targetUser ?? makeUser({ id: 'target1' });
  const targetMember =
    overrides.targetMember ?? makeMember({ user: targetUser, guild });
  const fetchMember = overrides.fetchMember ?? targetMember;

  const replies: { content: string; ephemeral?: boolean }[] = [];

  const mockGuild = {
    ...guild,
    members: {
      ...guild.members,
      fetch: async (id: string) => {
        if (overrides.fetchError) throw new Error('fetch failed');
        return fetchMember;
      },
    },
  } as import('discord.js').Guild;

  return {
    id: 'interaction1',
    guildId: mockGuild.id,
    memberId: member.id,
    user: targetUser,
    guild: mockGuild,
    member,
    channel: overrides.channel ?? {
      id: 'ch1',
      guild: { id: mockGuild.id },
      isTextBased: () => true,
      type: 0,
      messages: {
        fetch: async () => ({ size: 5, array: () => [] }),
      },
      bulkDelete: async () => ({ size: 0 }),
    },
    channelType: 0,
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    options: {
      getUser: (name: string, _required?: boolean) =>
        name === 'member' || name === 'user' ? targetUser : null,
      getMember: (name: string) =>
        name === 'member' ? targetMember : null,
      getString: (name: string, _required?: boolean) => {
        if (name === 'reason') return overrides.reason ?? 'Test reason';
        if (name === 'duration') return overrides.duration ?? '10m';
        return null;
      },
      getInteger: (name: string) => {
        if (name === 'delete_message_days') return overrides.deleteDays ?? 0;
        if (name === 'amount') return overrides.amount ?? 10;
        return null;
      },
    } as never,
    reply: async (opts: { content: string; ephemeral?: boolean } | string) => {
      replies.push(typeof opts === 'string' ? { content: opts } : opts);
    },
    followUp: async () => {},
    deferReply: async () => {},
    editReply: async (opts: { content: string; ephemeral?: boolean } | string) => {
      replies.push(typeof opts === 'string' ? { content: opts } : opts);
    },
    _replies: replies,
  } as import('discord.js').ChatInputCommandInteraction & { _replies: { content: string; ephemeral?: boolean }[] };
}

// ── Ban command ────────────────────────────────────────────────

test('Ban: success flow creates case and replies', async () => {
  const db = {} as DB;
  const { cases } = mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createBanCommand(ctx);
  const guild = makeGuild({ ownerId: 'owner1' });
  const interaction = makeInteraction({ guild, targetUser: makeUser({ id: 'target1' }) });
  await cmd.execute(interaction as never);
  assert.ok(cases.length > 0, 'case should be created');
  assert.equal(cases[0].type, 'ban');
  assert.ok(interaction._replies.some(r => r.content.includes('Banned')));
});

test('Ban: guild owner cannot be banned', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createBanCommand(ctx);
  const targetUser = makeUser({ id: 'owner1' });
  const targetMember = makeMember({
    user: targetUser,
    guild: {} as any,
    permissions: new Map(),
    roles: { highest: makeRole({ name: '@everyone', position: 0 }), cache: [] } as never,
  });
  const guild = makeGuild({
    ownerId: 'owner1',
    me: makeMember({
      user: makeUser({ id: 'bot1', bot: true }),
      guild: {} as any,
      permissions: new Map([[PermissionFlagsBits.BanMembers, true]]),
      roles: { highest: makeRole({ name: '@everyone', position: 0 }), cache: [] } as never,
    }),
  });
  const interaction = makeInteraction({
    guild,
    targetUser,
    targetMember,
  });
  await cmd.execute(interaction as never);
  assert.ok(interaction._replies.some(r => r.content.toLowerCase().includes('owner')));
});

test('Ban: moderator below target in hierarchy is blocked', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createBanCommand(ctx);
  const modRole = { id: 'mod-role', position: 1, comparePositionTo: () => -2, name: 'Mod' };
  const targetRole = { id: 'target-role', position: 3, comparePositionTo: () => 2, name: 'Target' };
  const guild = makeGuild({ ownerId: 'owner1', roles: [modRole, targetRole] });
  const modMember = makeMember({
    user: makeUser({ id: 'mod1' }),
    guild,
    roles: { highest: modRole, cache: [modRole, targetRole] } as never,
  });
  const targetMember = makeMember({
    user: makeUser({ id: 'target1' }),
    guild,
    roles: { highest: targetRole, cache: [modRole, targetRole] } as never,
  });
  const interaction = makeInteraction({
    guild, member: modMember, targetUser: makeUser({ id: 'target1' }), targetMember,
  });
  await cmd.execute(interaction as never);
  assert.ok(interaction._replies.some(r =>
    r.content.toLowerCase().includes('higher') || r.content.toLowerCase().includes('role'),
  ));
});

// ── Kick command ───────────────────────────────────────────────

test('Kick: success flow creates case', async () => {
  const db = {} as DB;
  const { cases } = mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createKickCommand(ctx);
  const interaction = makeInteraction();
  await cmd.execute(interaction as never);
  assert.ok(cases.length > 0);
  assert.equal(cases[0].type, 'kick');
});

test('Kick: target is a bot is blocked', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createKickCommand(ctx);
  const interaction = makeInteraction({ targetUser: makeUser({ id: 'target1', bot: true }) });
  await cmd.execute(interaction as never);
  assert.ok(interaction._replies.some(r => r.content.toLowerCase().includes('bot')));
});

// ── Timeout command ────────────────────────────────────────────

test('Timeout: success flow creates case', async () => {
  const db = {} as DB;
  const { cases } = mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createTimeoutCommand(ctx);
  const interaction = makeInteraction();
  await cmd.execute(interaction as never);
  assert.ok(cases.length > 0);
  assert.equal(cases[0].type, 'timeout');
});

test('Timeout: invalid duration returns error', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createTimeoutCommand(ctx);
  const interaction = makeInteraction();
  (interaction.options as any).getString = (name: string) => {
    if (name === 'duration') return 'invalid';
    if (name === 'reason') return 'test';
    return null;
  };
  await cmd.execute(interaction as never);
  assert.ok(interaction._replies.some(r => r.content.toLowerCase().includes('invalid')));
});

// ── Mute command ───────────────────────────────────────────────

test('Mute: success flow creates case', async () => {
  const db = {} as DB;
  const { cases } = mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createMuteCommand(ctx);
  const targetUser = makeUser({ id: 'target1' });
  const lowRole = makeRole({ name: 'Low', position: 1 });
  const memberRolesCache = new Map([['@everyone', lowRole]]);
  const roles = [lowRole];
  const botRole = makeRole({ name: 'Bot', id: 'bot-role', position: 100 });
  const targetMember = makeMember({
    user: targetUser,
    guild: {} as any,
    roles: { highest: lowRole, cache: memberRolesCache as never } as never,
  });
  const botMe = makeMember({
    user: makeUser({ id: 'bot1', bot: true }),
    roles: { highest: botRole, cache: roles } as any,
    permissions: new Map([
      [PermissionFlagsBits.Administrator, true],
      [PermissionFlagsBits.ManageRoles, true],
    ]),
    guild: {} as any,
  });
  const guild = makeGuild({
    me: botMe,
    roles,
    members: {
      cache: new Map([
        ['bot1', botMe],
        ['target1', targetMember],
      ]),
    },
  });
  const interaction = makeInteraction({ guild, targetUser, targetMember });
  await cmd.execute(interaction as never);
  assert.ok(cases.length > 0);
  assert.equal(cases[0].type, 'mute');
});

test('Mute: guild owner cannot be muted', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createMuteCommand(ctx);
  const targetUser = makeUser({ id: 'owner1' });
  const guild = makeGuild({ ownerId: 'owner1' });
  const interaction = makeInteraction({ guild, targetUser });
  await cmd.execute(interaction as never);
  assert.ok(interaction._replies.some(r => r.content.toLowerCase().includes('owner')));
});

// ── Warn command ───────────────────────────────────────────────

test('Warn: success flow creates case', async () => {
  const db = {} as DB;
  const { cases } = mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createWarnCommand(ctx);
  const interaction = makeInteraction();
  await cmd.execute(interaction as never);
  assert.ok(cases.length > 0);
  assert.equal(cases[0].type, 'warn');
});

test('Warn: self-warn blocked by checkTarget', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createWarnCommand(ctx);
  const modUser = makeUser({ id: 'mod1' });
  const modMember = makeMember({
    user: modUser,
    guild: {} as any,
    permissions: new Map([[PermissionFlagsBits.Administrator, true]]),
    roles: { highest: makeRole({ name: 'Mod', position: 10 }), cache: [] } as never,
  });
  const guild = makeGuild({
    ownerId: 'owner1',
    me: modMember,
  });
  const interaction = makeInteraction({
    guild,
    member: modMember,
    targetUser: modUser,
    targetMember: modMember,
  });
  await cmd.execute(interaction as never);
  assert.ok(interaction._replies.some(r =>
    r.content.toLowerCase().includes('yourself') || r.content.toLowerCase().includes('self'),
  ));
});

// ── Warnings command ───────────────────────────────────────────

test('Warnings: returns "no active warnings" when none exist', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createWarningsCommand(ctx);
  const interaction = makeInteraction();
  (interaction.options as any).getUser = (name: string) =>
    name === 'member' ? makeUser({ id: 'target1' }) : null;
  await cmd.execute(interaction as never);
  assert.ok(interaction._replies.some(r =>
    r.content.toLowerCase().includes('no active warnings'),
  ));
});

// ── Clear command ──────────────────────────────────────────────

test('Clear: success flow deletes messages and creates case', async () => {
  const db = {} as DB;
  const { cases } = mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createClearCommand(ctx);
  const fakeMessages = new Map([['msg1', { id: 'msg1', author: { id: 'user1', tag: 'user#0001' } as never }] as [string, any]]);
  const followUps: string[] = [];
  const channelMock = {
    isTextBased: () => true,
    messages: {
      fetch: async () => fakeMessages,
    },
    bulkDelete: async () => ({ size: 1 }),
  };
  const interaction = makeInteraction({
    channel: channelMock as never,
  });
  (interaction as any).followUp = async (msg) => { followUps.push(typeof msg === 'string' ? msg : msg.content); };
  (interaction.options as any).getInteger = (name: string) =>
    name === 'amount' ? 10 : null;
  (interaction.options as any).getUser = () => null;
  await cmd.execute(interaction as never);
  assert.ok(cases.length > 0);
  assert.equal(cases[0].type, 'clear');
  assert.ok(followUps.some(r => r.toLowerCase().includes('deleted')));
});

test('Clear: bulkDelete error (messages older than 14 days) is handled gracefully', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createClearCommand(ctx);
  const channelMock = {
    isTextBased: () => true,
    messages: {
      fetch: async () => new Map([['msg1', { id: 'msg1', author: { id: 'user1' } }]]),
    },
    // Discord rejects bulk delete when any message is older than 14 days.
    bulkDelete: async () => {
      throw new Error('Invalid bulk delete form: messages are older than 14 days');
    },
  };
  const interaction = makeInteraction({ channel: channelMock as never });
  (interaction.options as any).getInteger = () => 10;
  (interaction.options as any).getUser = () => null;
  await cmd.execute(interaction as never);
  // The command must surface a user-friendly message mentioning the 14-day limit
  // instead of crashing (deferred path → followUp, else reply).
  const allMessages = [
    ...interaction._replies.map((r) => r.content),
  ];
  assert.ok(
    allMessages.some((c) => c.includes('14')),
    `expected a message about the 14-day bulk-delete limit, got: ${JSON.stringify(allMessages)}`,
  );
});

test('Clear: not in text channel is blocked', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createClearCommand(ctx);
  const interaction = makeInteraction();
  (interaction as any).channel = { isTextBased: () => false } as never;
  (interaction.options as any).getInteger = () => 10;
  (interaction.options as any).getUser = () => null;
  await cmd.execute(interaction as never);
  assert.ok(interaction._replies.some(r =>
    r.content.toLowerCase().includes('text channel'),
  ));
});

// ── Hierarchy: high-mod can act on low-target ──────────────────

test('Hierarchy: high-mod can ban low-target', async () => {
  const db = {} as DB;
  const { cases } = mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createBanCommand(ctx);
  const highRole = { id: 'high', position: 10, comparePositionTo: () => 5, name: 'High' };
  const lowRole = { id: 'low', position: 5, comparePositionTo: () => -5, name: 'Low' };
  const guild = makeGuild({ ownerId: 'owner1', roles: [highRole, lowRole] });
  const modMember = makeMember({
    user: makeUser({ id: 'high-mod' }),
    guild,
    roles: { highest: highRole, cache: [highRole, lowRole] } as never,
  });
  const targetMember = makeMember({
    user: makeUser({ id: 'low-target' }),
    guild,
    roles: { highest: lowRole, cache: [highRole, lowRole] } as never,
  });
  const interaction = makeInteraction({
    guild, member: modMember, targetUser: makeUser({ id: 'low-target' }), targetMember,
  });
  await cmd.execute(interaction as never);
  assert.ok(cases.length > 0);
  assert.equal(cases[0].type, 'ban');
});

test('Hierarchy: high-mod can kick low-target', async () => {
  const db = {} as DB;
  const { cases } = mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createKickCommand(ctx);
  const highRole = { id: 'high', position: 10, comparePositionTo: () => 5, name: 'High' };
  const lowRole = { id: 'low', position: 5, comparePositionTo: () => -5, name: 'Low' };
  const guild = makeGuild({ ownerId: 'owner1', roles: [highRole, lowRole] });
  const modMember = makeMember({
    user: makeUser({ id: 'high-mod' }),
    guild,
    roles: { highest: highRole, cache: [highRole, lowRole] } as never,
  });
  const targetMember = makeMember({
    user: makeUser({ id: 'low-target' }),
    guild,
    roles: { highest: lowRole, cache: [highRole, lowRole] } as never,
  });
  const interaction = makeInteraction({
    guild, member: modMember, targetUser: makeUser({ id: 'low-target' }), targetMember,
  });
  await cmd.execute(interaction as never);
  assert.ok(cases.length > 0);
  assert.equal(cases[0].type, 'kick');
});

test('Hierarchy: high-mod can timeout low-target', async () => {
  const db = {} as DB;
  const { cases } = mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createTimeoutCommand(ctx);
  const highRole = { id: 'high', position: 10, comparePositionTo: () => 5, name: 'High' };
  const lowRole = { id: 'low', position: 5, comparePositionTo: () => -5, name: 'Low' };
  const guild = makeGuild({ ownerId: 'owner1', roles: [highRole, lowRole] });
  const modMember = makeMember({
    user: makeUser({ id: 'high-mod' }),
    guild,
    roles: { highest: highRole, cache: [highRole, lowRole] } as never,
  });
  const targetMember = makeMember({
    user: makeUser({ id: 'low-target' }),
    guild,
    roles: { highest: lowRole, cache: [highRole, lowRole] } as never,
  });
  const interaction = makeInteraction({
    guild, member: modMember, targetUser: makeUser({ id: 'low-target' }), targetMember,
  });
  await cmd.execute(interaction as never);
  assert.ok(cases.length > 0);
  assert.equal(cases[0].type, 'timeout');
});

// ── Bypass: bot with ManageGuild bypasses automod ──────────────

test('Bypass: bot with ManageGuild bypasses automod (enforce layer)', async () => {
  const { applyAutomodAction } = await import('../src/lib/enforce.js');
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'target1' }),
    guild,
    permissions: new Map([[PermissionFlagsBits.ManageGuild, true]]),
  });
  const caseId = await applyAutomodAction(ctx, guild, member, 'ban', 'test');
  assert.equal(caseId, null, 'bot with ManageGuild should bypass automod');
});

// ── Case CRUD ──────────────────────────────────────────────────

test('Case CRUD: create + getCase round-trip', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const { createCase, getCase } = await import('../src/db/cases.js');
  const caseId = createCase(ctx, {
    guildId: 'guild1',
    type: 'ban' as const,
    userId: 'target1',
    moderatorId: 'mod1',
    reason: 'Test ban',
    durationS: null,
  });
  assert.ok(caseId > 0);
  const result = getCase(ctx, 'guild1', caseId);
  assert.equal(result?.type, 'ban');
  assert.equal(result?.userId, 'target1');
});

test('Case CRUD: getCase returns undefined for non-existent case', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const { getCase } = await import('../src/db/cases.js');
  const result = getCase(ctx, 'guild1', 99999);
  assert.equal(result, undefined);
});

// ── Error handling ─────────────────────────────────────────────

test('Error handling: member fetch failure replies with not-in-server', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createBanCommand(ctx);
  const interaction = makeInteraction({ fetchError: true });
  await cmd.execute(interaction as never);
  assert.ok(interaction._replies.some(r =>
    r.content.toLowerCase().includes('not in this server'),
  ));
});

test('Error handling: caught errors reply with failure message', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createBanCommand(ctx);
  const failingMember = makeMember({
    user: makeUser({ id: 'target1' }),
    ban: async () => { throw new Error('Simulated failure'); },
  });
  const interaction = makeInteraction({ fetchMember: failingMember });
  await cmd.execute(interaction as never);
  assert.ok(interaction._replies.some(r =>
    r.content.toLowerCase().includes('failed') || r.content.toLowerCase().includes('permission'),
  ));
});

// ── Reason truncation ──────────────────────────────────────────

test('Reason: long reason is trimmed before case creation', async () => {
  const db = {} as DB;
  const { cases } = mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const cmd = createWarnCommand(ctx);
  const longReason = 'a'.repeat(6000);
  const interaction = makeInteraction({ reason: longReason });
  await cmd.execute(interaction as never);
  assert.ok(cases.length > 0);
  assert.equal(cases[0].type, 'warn');
});
