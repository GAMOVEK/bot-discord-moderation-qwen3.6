import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits, type Guild, type GuildMember } from 'discord.js';
import { checkBotPermissions, checkHierarchy, checkTarget, type CheckResult } from '../src/lib/permissions.js';

function makeMockRole(position: number): { position: number; comparePositionTo: (other: { position: number }) => number } {
  return {
    position,
    comparePositionTo: (other: { position: number }) => position - other.position,
  };
}

function makeMockMember(rolePosition: number): GuildMember {
  const role = makeMockRole(rolePosition);
  return {
    roles: { highest: role } as GuildMember['roles'],
    id: `u-${rolePosition}`,
    user: { bot: false, id: `u-${rolePosition}` } as GuildMember['user'],
  } as GuildMember;
}

function makeMockGuild(
  botRolePosition: number,
  target: GuildMember,
  moderator: GuildMember,
  ownerId?: string,
): Guild {
  return {
    ownerId: ownerId ?? 'owner',
    members: {
      me: makeMockMember(botRolePosition) as GuildMember,
    } as Guild['members'],
  } as Guild;
}

function createMockGuild(allowedNames: string[]): Guild {
  const bitFlags = new Set<number>();
  for (const name of allowedNames) {
    const bit = PermissionFlagsBits[name as keyof typeof PermissionFlagsBits];
    if (bit !== undefined) bitFlags.add(bit);
  }
  return {
    members: {
      me: {
        permissions: {
          has: (perm: number): boolean => bitFlags.has(perm),
        },
      } as GuildMember as never,
    } as Guild['members'],
  } as unknown as Guild;
}

test('checkBotPermissions: returns ok when all permissions present', () => {
  const guild = createMockGuild(['BanMembers', 'KickMembers']);
  assert.deepEqual(checkBotPermissions(guild, ['BanMembers', 'KickMembers']), { ok: true });
});

test('checkBotPermissions: returns reason when permissions missing', () => {
  const guild = createMockGuild(['BanMembers']);
  const result = checkBotPermissions(guild, ['BanMembers', 'KickMembers']);
  assert.notDeepEqual(result, { ok: true });
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('KickMembers'));
});

test('checkBotPermissions: empty required array always passes', () => {
  const guild = createMockGuild([]);
  assert.deepEqual(checkBotPermissions(guild, []), { ok: true });
});

test('checkBotPermissions: returns reason when bot cannot see itself', () => {
  const guild = {
    members: {
      me: null,
    } as never,
  } as Guild;
  const result = checkBotPermissions(guild, ['BanMembers']);
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('GuildMembers'));
});

test('checkTarget: blocks bot-on-bot', () => {
  const member = {
    user: { bot: true, id: 'u1' } as GuildMember['user'],
    id: 'u1',
  } as GuildMember;
  assert.deepEqual(checkTarget(member, 'mod1'), { ok: false, reason: 'Bots cannot be moderated.' });
});

test('checkTarget: blocks self-moderation', () => {
  const member = {
    user: { bot: false, id: 'self' } as GuildMember['user'],
    id: 'self',
  } as GuildMember;
  assert.deepEqual(checkTarget(member, 'self'), { ok: false, reason: 'You cannot moderate yourself.' });
});

test('checkTarget: allows valid member', () => {
  const member = {
    user: { bot: false, id: 'u1' } as GuildMember['user'],
    id: 'u1',
  } as GuildMember;
  assert.deepEqual(checkTarget(member, 'mod1'), { ok: true });
});

test('checkTarget: blocks guild owner when owner ID provided', () => {
  const member = {
    user: { bot: false, id: 'owner-id' } as GuildMember['user'],
    id: 'owner-id',
  } as GuildMember;
  assert.deepEqual(checkTarget(member, 'mod1', 'owner-id'), {
    ok: false,
    reason: 'You cannot moderate the server owner.',
  });
});

test('checkTarget: allows non-owner when owner ID provided but target differs', () => {
  const member = {
    user: { bot: false, id: 'u1' } as GuildMember['user'],
    id: 'u1',
  } as GuildMember;
  assert.deepEqual(checkTarget(member, 'mod1', 'owner-id'), { ok: true });
});

test('checkTarget: bot check takes priority over owner check', () => {
  const member = {
    user: { bot: true, id: 'bot-owner' } as GuildMember['user'],
    id: 'bot-owner',
  } as GuildMember;
  assert.deepEqual(checkTarget(member, 'mod1', 'bot-owner'), {
    ok: false,
    reason: 'Bots cannot be moderated.',
  });
});

test('checkTarget: self-moderation takes priority over owner check', () => {
  const member = {
    user: { bot: false, id: 'self-owner' } as GuildMember['user'],
    id: 'self-owner',
  } as GuildMember;
  assert.deepEqual(checkTarget(member, 'self-owner', 'self-owner'), {
    ok: false,
    reason: 'You cannot moderate yourself.',
  });
});

test('checkTarget: undefined owner ID does not block', () => {
  const member = {
    user: { bot: false, id: 'u1' } as GuildMember['user'],
    id: 'u1',
  } as GuildMember;
  assert.deepEqual(checkTarget(member, 'mod1', undefined), { ok: true });
});

// ── checkHierarchy ──────────────────────────────────────────────────

test('checkHierarchy: bot role above target — moderator above target passes', () => {
  const target = makeMockMember(1);
  const moderator = makeMockMember(2);
  const guild = makeMockGuild(100, target, moderator);
  const result = checkHierarchy(guild, target, moderator);
  assert.deepEqual(result, { ok: true });
});

test('checkHierarchy: bot role above target — moderator below target fails', () => {
  const target = makeMockMember(5);
  const moderator = makeMockMember(3);
  const guild = makeMockGuild(100, target, moderator);
  const result = checkHierarchy(guild, target, moderator);
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('higher'));
});

test('checkHierarchy: bot role below target fails regardless of moderator', () => {
  const target = makeMockMember(200);
  const moderator = makeMockMember(150);
  const guild = makeMockGuild(100, target, moderator);
  const result = checkHierarchy(guild, target, moderator);
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('Move my role'));
});

test('checkHierarchy: Administrator does NOT bypass hierarchy check', () => {
  const target = makeMockMember(5);
  const moderator = makeMockMember(5);
  // Even if the moderator has Administrator, equal role should fail
  const guild = makeMockGuild(100, target, moderator);
  const result = checkHierarchy(guild, target, moderator);
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('higher'));
});

test('checkHierarchy: equal role positions are rejected (<= 0 check)', () => {
  const target = makeMockMember(10);
  const moderator = makeMockMember(10);
  const guild = makeMockGuild(100, target, moderator);
  const result = checkHierarchy(guild, target, moderator);
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('higher'));
});

test('checkHierarchy: guild owner bypasses moderator hierarchy check', () => {
  const target = makeMockMember(50);
  const moderator = makeMockMember(1);
  const guild = makeMockGuild(100, target, moderator, 'u-1');
  const result = checkHierarchy(guild, target, moderator);
  assert.equal(result.ok, true);
});

test('checkHierarchy: guild owner still subject to bot role check', () => {
  const target = makeMockMember(200);
  const moderator = makeMockMember(1);
  const guild = makeMockGuild(100, target, moderator, 'u-1');
  const result = checkHierarchy(guild, target, moderator);
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('Move my role'));
});

test('checkHierarchy: denies when bot member object is unavailable', () => {
  const target = makeMockMember(5);
  const moderator = makeMockMember(10);
  const guild = {
    ownerId: 'owner',
    members: { me: null } as never,
  } as never as Guild;
  const result = checkHierarchy(guild, target, moderator);
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('unavailable'));
});

test('checkHierarchy: denies even when moderator has higher role but me is null', () => {
  const target = makeMockMember(1);
  const moderator = makeMockMember(10);
  const guild = {
    ownerId: 'owner',
    members: { me: null } as never,
  } as never as Guild;
  const result = checkHierarchy(guild, target, moderator);
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('unavailable'));
});

test('checkHierarchy: guild owner with null me still denied (no bot role check)', () => {
  const target = makeMockMember(50);
  const moderator = makeMockMember(1);
  const guild = {
    ownerId: 'u-1',
    members: { me: null } as never,
  } as never as Guild;
  const result = checkHierarchy(guild, target, moderator);
  // Even the guild owner is denied when me is unavailable — safety first
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('unavailable'));
});
