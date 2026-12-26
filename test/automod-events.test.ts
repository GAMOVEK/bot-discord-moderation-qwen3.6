import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import { openDatabase, type DB } from '../src/db/index.js';
import type { AppContext } from '../src/context.js';
import {
  recordAutomodEvent,
  getRecentAutomodEvents,
} from '../src/db/automodEvents.js';
import { applyAutomodAction } from '../src/lib/enforce.js';
import { AutomodState, bootstrapAutomodState } from '../src/lib/automodState.js';
import { shouldTriggerSpam } from '../src/lib/automod.js';
import type { Guild, GuildMember, Message } from 'discord.js';

function createTestCtx(): AppContext & { db: DB } {
  const { db, cache } = openDatabase(':memory:');
  return { db, cache };
}

function countAutomodEvents(ctx: AppContext, guildId: string): number {
  const row = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM automod_events WHERE guild_id = ?')
    .get(guildId) as { n: number };
  return row.n;
}

function countCases(ctx: AppContext, guildId: string): number {
  const row = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM cases WHERE guild_id = ?')
    .get(guildId) as { n: number };
  return row.n;
}

/** Minimal discord.js mocks sufficient for applyAutomodAction('delete'). */
function createMockMessage(channelId = 'ch1'): Message {
  return {
    id: 'msg1',
    channelId,
    delete: async () => {},
  } as unknown as Message;
}

function createMockGuildAndMember(): { guild: Guild; member: GuildMember } {
  const guild = {
    id: 'g1',
    ownerId: 'owner1',
    members: {
      me: {
        user: { id: 'bot1' },
        permissions: { has: (bit: string) => bit === PermissionFlagsBits.ManageMessages },
      },
    },
    channels: {
      fetch: async () => null,
    },
  } as unknown as Guild;
  const member = {
    id: 'member1',
    permissions: { has: () => false },
  } as unknown as GuildMember;
  return { guild, member };
}

// ── Single event per trigger message, no double logging ────────────

test('recordAutomodEvent: exactly one row per recorded message', () => {
  const ctx = createTestCtx();
  for (let i = 0; i < 5; i++) {
    recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer');
  }
  assert.equal(countAutomodEvents(ctx, 'g1'), 5);
  const events = getRecentAutomodEvents(ctx, 'g1');
  assert.equal(events.length, 5);
  db_close(ctx);
});

test('applyAutomodAction: records a case but zero automod_events (no double logging)', async () => {
  const ctx = createTestCtx();
  // Simulate the register.ts flow: one event recorded per message seen.
  recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer');
  recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer');
  const before = countAutomodEvents(ctx, 'g1');

  const { guild, member } = createMockGuildAndMember();
  const caseId = await applyAutomodAction(
    ctx,
    guild,
    member,
    'delete',
    'spam',
    { message: createMockMessage() },
  );

  assert.notEqual(caseId, null, 'sanctioned member must produce a case');
  assert.equal(countCases(ctx, 'g1'), 1, 'exactly one case created');
  // Enforcement must NOT log a second automod event for the same message.
  assert.equal(countAutomodEvents(ctx, 'g1'), before, 'no duplicate automod_events row');
  db_close(ctx);
});

test('applyAutomodAction: repeated sanctions still log no automod_events', async () => {
  const ctx = createTestCtx();
  const { guild, member } = createMockGuildAndMember();
  for (let i = 0; i < 3; i++) {
    const caseId = await applyAutomodAction(
      ctx,
      guild,
      member,
      'delete',
      'spam',
      { message: createMockMessage() },
    );
    assert.notEqual(caseId, null);
  }
  assert.equal(countCases(ctx, 'g1'), 3);
  assert.equal(countAutomodEvents(ctx, 'g1'), 0, 'enforcement never writes automod_events');
  db_close(ctx);
});

// ── Restart: correct event count and surviving spam window ─────────

test('restart: bootstrap keeps event count and rebuilds the spam window', () => {
  const ctx = createTestCtx();
  // Pre-restart: 4 spam messages recorded, then the bot restarts.
  for (let i = 0; i < 4; i++) {
    recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer');
  }
  assert.equal(countAutomodEvents(ctx, 'g1'), 4);

  // Post-restart: fresh in-memory state seeded from the DB.
  // bootstrapAutomodState returns raidSeeded (false when no automod cases),
  // so we verify seeding via the timestamp check below instead.
  const state = new AutomodState();
  bootstrapAutomodState(state, ctx, 'g1');
  // Bootstrap reads only; it must not write new event rows.
  assert.equal(countAutomodEvents(ctx, 'g1'), 4);

  // One more message arrives: the seeded window must make spam detection fire.
  const now = Date.now();
  const timestamps = state.recordMessage('g1', 'ch1', 'spammer', now);
  assert.equal(timestamps.length, 5, '4 seeded timestamps + 1 new message');
  // Window 30s, max 4: the 5th in-window message must trigger anti-spam.
  assert.equal(shouldTriggerSpam(timestamps, now, 30, 4), true);
  db_close(ctx);
});

test('restart: no events recorded means nothing seeded and no spam trigger', () => {
  const ctx = createTestCtx();
  const state = new AutomodState();
  bootstrapAutomodState(state, ctx, 'g1');
  const now = Date.now();
  const timestamps = state.recordMessage('g1', 'ch1', 'spammer', now);
  assert.equal(timestamps.length, 1);
  assert.equal(shouldTriggerSpam(timestamps, now, 30, 4), false);
  db_close(ctx);
});

function db_close(ctx: AppContext): void {
  (ctx.db as DB).close();
}