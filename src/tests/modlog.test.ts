import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import type { Guild } from 'discord.js';
import { ModerationStore } from '../lib/db.js';
import { buildModlogEmbed, resolveModlogChannel, type ModlogInput } from '../lib/modlog.js';

const baseInput: ModlogInput = {
  kind: 'warn',
  target: { id: '111', displayName: 'Alice' },
  actor: { id: '222', displayName: 'Mod' },
  reason: 'spam dans le salon',
  caseId: 7,
  occurredAt: new Date(1_765_922_400_000),
};

test('buildModlogEmbed renders target, moderator, reason and case', () => {
  const json = buildModlogEmbed(baseInput).toJSON();
  assert.equal(json.title, '⚠️ Avertissement');
  assert.equal(json.color, 0xf1c40f);
  const description = json.description ?? '';
  assert.match(description, /Alice \(111\)/);
  assert.match(description, /Mod \(222\)/);
  assert.match(description, /spam dans le salon/);
  assert.match(description, /Cas :\*\* #7/);
  assert.match(description, /<t:1765922400:F>/);
});

test('buildModlogEmbed omits moderator line for join/leave', () => {
  const json = buildModlogEmbed({ ...baseInput, kind: 'join', actor: null, reason: null, caseId: null }).toJSON();
  assert.equal(json.title, '📥 Nouveau membre');
  const description = json.description ?? '';
  assert.doesNotMatch(description, /Modérateur/);
  assert.doesNotMatch(description, /Raison/);
  assert.doesNotMatch(description, /Cas/);
});

test('buildModlogEmbed escapes markdown in the reason', () => {
  const json = buildModlogEmbed({ ...baseInput, reason: '**gravis**' }).toJSON();
  const description = json.description ?? '';
  assert.match(description, /\\\*\\\*gravis\\\*\\\*/);
  assert.ok(!description.includes('**gravis**'));
});

test('buildModlogEmbed escapes markdown in display names', () => {
  const json = buildModlogEmbed({
    ...baseInput,
    target: { id: '111', displayName: '**Alice** [x](https://evil.example)' },
  }).toJSON();
  const description = json.description ?? '';
  assert.ok(!description.includes('**Alice**'));
  assert.match(description, /\\\*\\\*Alice\\\*\\\*/);
});

test('buildModlogEmbed truncates long reasons', () => {
  const json = buildModlogEmbed({ ...baseInput, reason: 'x'.repeat(600) }).toJSON();
  const description = json.description ?? '';
  assert.ok(description.includes('…'));
  assert.ok(description.length < 700);
});

test('resolveModlogChannel never falls back to the system channel', () => {
  const store = new ModerationStore(':memory:');
  try {
    const systemChannel = { id: 'system', type: ChannelType.GuildText };
    const guild = {
      id: 'guild-1',
      systemChannel,
      channels: { cache: new Map() },
    } as unknown as Guild;
    assert.equal(resolveModlogChannel(guild, store), null);

    store.setModlogChannel('guild-1', 'missing');
    assert.equal(resolveModlogChannel(guild, store), null);

    const logChannel = { id: 'log', type: ChannelType.GuildText };
    const guildWithLog = {
      id: 'guild-1',
      systemChannel,
      channels: { cache: new Map([['log', logChannel]]) },
    } as unknown as Guild;
    store.setModlogChannel('guild-1', 'log');
    assert.equal(resolveModlogChannel(guildWithLog, store), logChannel);
  } finally {
    store.close();
  }
});