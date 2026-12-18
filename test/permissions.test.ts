import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import { checkBotPermissions, checkTarget, type CheckResult } from '../src/lib/permissions.js';
import { type Guild, type GuildMember } from 'discord.js';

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
