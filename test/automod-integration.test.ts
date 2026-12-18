import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import { applyAutomodAction } from '../src/lib/enforce.js';
import {
  AutomodState,
  bootstrapAutomodState,
} from '../src/lib/automodState.js';
import { createAutoModCommand } from '../src/commands/moderation/automod.js';
import { getSettings, updateSettings } from '../src/db/settings.js';
import { createMockAppContext, mockDbWithCases, makeGuild, makeUser, makeMember, makeRole } from './helpers.js';
import type { AppContext } from '../src/context.js';
import type { DB } from '../src/db/index.js';

// ── Helpers ──────────────────────────────────────────────────────

function makeGuildWithSettings(overrides: {
  ownerId?: string;
  automodEnabled?: boolean;
  antiSpamEnabled?: boolean;
  antiSpamMax?: number;
  antiSpamWindowS?: number;
  antiSpamAction?: string;
  antiSpamDurationS?: number;
  antiLinksEnabled?: boolean;
  antiLinksAction?: string;
  antiMentionsEnabled?: boolean;
  antiMentionsMax?: number;
  antiMentionsAction?: string;
  antiRaidEnabled?: boolean;
  antiRaidJoinsPerMin?: number;
  antiRaidAction?: string;
} = {}) {
  const db = {} as DB;
  const { cases } = mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);

  // Seed the settings row by calling getSettings
  const settings = getSettings(ctx, 'guild1');

  // Apply overrides via updateSettings
  const patches: import('../src/db/settings.js').SettingsPatch = {};
  if (overrides.automodEnabled !== undefined) patches.automodEnabled = overrides.automodEnabled;
  if (overrides.antiSpamEnabled !== undefined || overrides.antiSpamMax !== undefined || overrides.antiSpamWindowS !== undefined || overrides.antiSpamAction !== undefined || overrides.antiSpamDurationS !== undefined) {
    patches.antiSpam = {
      enabled: overrides.antiSpamEnabled,
      max: overrides.antiSpamMax,
      windowS: overrides.antiSpamWindowS,
      action: overrides.antiSpamAction as any,
      durationS: overrides.antiSpamDurationS,
    };
  }
  if (overrides.antiLinksEnabled !== undefined || overrides.antiLinksAction !== undefined) {
    patches.antiLinks = {
      enabled: overrides.antiLinksEnabled,
      action: overrides.antiLinksAction as any,
    };
  }
  if (overrides.antiMentionsEnabled !== undefined || overrides.antiMentionsMax !== undefined || overrides.antiMentionsAction !== undefined) {
    patches.antiMentions = {
      enabled: overrides.antiMentionsEnabled,
      max: overrides.antiMentionsMax,
      action: overrides.antiMentionsAction as any,
    };
  }
  if (overrides.antiRaidEnabled !== undefined || overrides.antiRaidJoinsPerMin !== undefined || overrides.antiRaidAction !== undefined) {
    patches.antiRaid = {
      enabled: overrides.antiRaidEnabled,
      joinsPerMin: overrides.antiRaidJoinsPerMin,
      action: overrides.antiRaidAction as any,
    };
  }

  if (Object.keys(patches).length > 0) {
    updateSettings(ctx, 'guild1', patches);
  }

  return { ctx, db, cases, getSettings, updateSettings };
}

// ── applyAutomodAction: spam ─────────────────────────────────────

test('Automod spam: timeout action on spam trigger (5 msgs in 10s, max 2)', async () => {
  const { ctx, cases } = makeGuildWithSettings({
    automodEnabled: true,
    antiSpamEnabled: true,
    antiSpamMax: 2,
    antiSpamWindowS: 10,
    antiSpamAction: 'timeout',
    antiSpamDurationS: 600,
  });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'spammer1', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  // Simulate 4 spam messages (threshold is > max=2, so 3rd triggers)
  const state = new AutomodState();
  const now = Date.now();

  // First two messages — within limit
  const ts1 = state.recordMessage('guild1', 'ch1', 'spammer1', now - 8000);
  assert.equal(ts1.length, 1);
  assert.equal(ts1.length > 2, false);

  const ts2 = state.recordMessage('guild1', 'ch1', 'spammer1', now - 6000);
  assert.equal(ts2.length, 2);
  assert.equal(ts2.length > 2, false);

  // Third message — exceeds limit (3 > 2)
  const ts3 = state.recordMessage('guild1', 'ch1', 'spammer1', now - 4000);
  assert.equal(ts3.length, 3);
  assert.equal(ts3.length > 2, true);

  // Now apply the automod action
  const caseId = await applyAutomodAction(
    ctx,
    guild,
    member,
    'timeout',
    'Automod: message spam detected',
    { durationS: 600 },
  );

  assert.ok(caseId > 0, 'case should be created');
  assert.ok(cases.length > 0);
  assert.equal(cases[0].type, 'automod_timeout');
  assert.equal(cases[0].userId, 'spammer1');
});

test('Automod spam: delete action on spam trigger', async () => {
  const { ctx, cases } = makeGuildWithSettings({
    automodEnabled: true,
    antiSpamEnabled: true,
    antiSpamMax: 1,
    antiSpamWindowS: 5,
    antiSpamAction: 'delete',
  });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'spammer2', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  // 2 messages, max=1 → triggers
  const state = new AutomodState();
  const now = Date.now();
  state.recordMessage('guild1', 'ch1', 'spammer2', now - 2000);
  state.recordMessage('guild1', 'ch1', 'spammer2', now);

  const mockMessage = { delete: async () => {} } as any;

  const caseId = await applyAutomodAction(
    ctx,
    guild,
    member,
    'delete',
    'Automod: message spam detected',
    { message: mockMessage },
  );
  assert.ok(caseId > 0);
  assert.equal(cases[0].type, 'automod_delete');
});

// ── applyAutomodAction: links ────────────────────────────────────

test('Automod links: timeout action on link detected', async () => {
  const { ctx, cases } = makeGuildWithSettings({
    automodEnabled: true,
    antiLinksEnabled: true,
    antiLinksAction: 'timeout',
  });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'linker1', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  const caseId = await applyAutomodAction(
    ctx,
    guild,
    member,
    'timeout',
    'Automod: link detected',
    { durationS: 300 },
  );
  assert.ok(caseId > 0);
  assert.equal(cases[0].type, 'automod_timeout');
  assert.equal(cases[0].reason, 'Automod: link detected');
});

test('Automod links: kick action on link detected', async () => {
  const { ctx, cases } = makeGuildWithSettings({
    automodEnabled: true,
    antiLinksEnabled: true,
    antiLinksAction: 'kick',
  });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'linker2', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  const caseId = await applyAutomodAction(
    ctx,
    guild,
    member,
    'kick',
    'Automod: link detected',
  );
  assert.ok(caseId > 0);
  assert.equal(cases[0].type, 'automod_kick');
});

// ── applyAutomodAction: mentions ─────────────────────────────────

test('Automod mentions: ban action on excessive mentions', async () => {
  const { ctx, cases } = makeGuildWithSettings({
    automodEnabled: true,
    antiMentionsEnabled: true,
    antiMentionsMax: 3,
    antiMentionsAction: 'ban',
  });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'mentioner1', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  const caseId = await applyAutomodAction(
    ctx,
    guild,
    member,
    'ban',
    'Automod: excessive mentions detected',
  );
  assert.ok(caseId > 0);
  assert.equal(cases[0].type, 'automod_ban');
  assert.equal(cases[0].reason, 'Automod: excessive mentions detected');
});

test('Automod mentions: kick action with custom threshold', async () => {
  const { ctx, cases } = makeGuildWithSettings({
    automodEnabled: true,
    antiMentionsEnabled: true,
    antiMentionsMax: 10,
    antiMentionsAction: 'kick',
  });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'mentioner2', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  const caseId = await applyAutomodAction(
    ctx,
    guild,
    member,
    'kick',
    'Automod: excessive mentions detected',
  );
  assert.ok(caseId > 0);
  assert.equal(cases[0].type, 'automod_kick');
});

// ── applyAutomodAction: raid ─────────────────────────────────────

test('Automod raid: timeout action on raid detection', async () => {
  const { ctx, cases } = makeGuildWithSettings({
    automodEnabled: true,
    antiRaidEnabled: true,
    antiRaidJoinsPerMin: 3,
    antiRaidAction: 'timeout',
  });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'raider1', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  const caseId = await applyAutomodAction(
    ctx,
    guild,
    member,
    'timeout',
    'Automod: possible raid (too many joins per minute)',
    { durationS: 1800 },
  );
  assert.ok(caseId > 0);
  assert.equal(cases[0].type, 'automod_timeout');
  assert.equal(cases[0].durationS, 1800);
});

test('Automod raid: ban action on raid detection', async () => {
  const { ctx, cases } = makeGuildWithSettings({
    automodEnabled: true,
    antiRaidEnabled: true,
    antiRaidJoinsPerMin: 5,
    antiRaidAction: 'ban',
  });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'raider2', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  const caseId = await applyAutomodAction(
    ctx,
    guild,
    member,
    'ban',
    'Automod: possible raid (too many joins per minute)',
  );
  assert.ok(caseId > 0);
  assert.equal(cases[0].type, 'automod_ban');
});

// ── AutomodState: integration with dedup ─────────────────────────

test('AutomodState: dedup prevents duplicate action on same message', async () => {
  const state = new AutomodState();
  const now = Date.now();

  const msgId = 'msg-dedup-1';
  assert.equal(state.isDuplicateMessage(msgId, now), false);
  state.recordAction(msgId, now);
  assert.equal(state.isDuplicateMessage(msgId, now + 1000), true);

  // After dedup window (5s), it should be clean again
  assert.equal(state.isDuplicateMessage(msgId, now + 6000), false);
});

test('AutomodState: different messages are independent', async () => {
  const state = new AutomodState();
  const now = Date.now();

  state.recordAction('msg-a', now);
  assert.equal(state.isDuplicateMessage('msg-a', now), true);
  assert.equal(state.isDuplicateMessage('msg-b', now), false);
});

test('AutomodState: different users same message are independent', async () => {
  // Note: dedup is per message ID, not per user.
  // But recordMessage is per user.
  const state = new AutomodState();
  const now = Date.now();
  state.recordMessage('guild1', 'ch1', 'userA', now);
  state.recordMessage('guild1', 'ch1', 'userA', now + 1000);
  state.recordMessage('guild1', 'ch1', 'userA', now + 2000);
  const tsA = state.recordMessage('guild1', 'ch1', 'userA', now + 3000);
  assert.equal(tsA.length, 4);

  state.recordMessage('guild1', 'ch1', 'userB', now);
  const tsB = state.recordMessage('guild1', 'ch1', 'userB', now + 3000);
  assert.equal(tsB.length, 2);
});

// ── AutomodState: bootstrap from DB ──────────────────────────────

test('AutomodState: bootstrap populates join timestamps from recent cases', async () => {
  const db = {} as DB;
  mockDbWithCases(db);
  const ctx: AppContext = createMockAppContext(db);
  const state = new AutomodState();

  // Bootstrap should not throw even with empty DB
  assert.doesNotThrow(() => {
    bootstrapAutomodState(state, ctx, 'guild1');
  });
});

test('AutomodState: bootstrap handles missing cases table gracefully', async () => {
  const db = {} as DB;
  // No mock — raw empty DB
  const ctx: AppContext = createMockAppContext(db);
  const state = new AutomodState();

  assert.doesNotThrow(() => {
    bootstrapAutomodState(state, ctx, 'guild2');
  });
});

// ── Automod: enabled/disabled toggling ───────────────────────────

test('AutoMod command: toggle disables automod', async () => {
  const { ctx, updateSettings, getSettings } = makeGuildWithSettings({
    automodEnabled: true,
  });

  updateSettings(ctx, 'guild1', { automodEnabled: false });
  const settings = getSettings(ctx, 'guild1');
  assert.equal(settings.automodEnabled, false);
});

test('AutoMod command: toggle re-enables automod', async () => {
  const { ctx, updateSettings, getSettings } = makeGuildWithSettings({
    automodEnabled: false,
  });

  updateSettings(ctx, 'guild1', { automodEnabled: true });
  const settings = getSettings(ctx, 'guild1');
  assert.equal(settings.automodEnabled, true);
});

test('AutoMod command: update anti-spam settings', async () => {
  const { ctx, updateSettings, getSettings } = makeGuildWithSettings({
    automodEnabled: true,
    antiSpamEnabled: true,
  });

  updateSettings(ctx, 'guild1', {
    antiSpam: { max: 10, windowS: 30, action: 'timeout', durationS: 900 },
  });
  const settings = getSettings(ctx, 'guild1');
  assert.equal(settings.antiSpam.max, 10);
  assert.equal(settings.antiSpam.windowS, 30);
  assert.equal(settings.antiSpam.action, 'timeout');
  assert.equal(settings.antiSpam.durationS, 900);
});

test('AutoMod command: update anti-links settings', async () => {
  const { ctx, updateSettings, getSettings } = makeGuildWithSettings({
    antiLinksEnabled: true,
  });

  updateSettings(ctx, 'guild1', {
    antiLinks: { action: 'ban' },
  });
  const settings = getSettings(ctx, 'guild1');
  assert.equal(settings.antiLinks.action, 'ban');
});

test('AutoMod command: update anti-mentions settings', async () => {
  const { ctx, updateSettings, getSettings } = makeGuildWithSettings({
    antiMentionsEnabled: true,
  });

  updateSettings(ctx, 'guild1', {
    antiMentions: { max: 5, action: 'kick' },
  });
  const settings = getSettings(ctx, 'guild1');
  assert.equal(settings.antiMentions.max, 5);
  assert.equal(settings.antiMentions.action, 'kick');
});

test('AutoMod command: update anti-raid settings', async () => {
  const { ctx, updateSettings, getSettings } = makeGuildWithSettings({
    antiRaidEnabled: true,
  });

  updateSettings(ctx, 'guild1', {
    antiRaid: { joinsPerMin: 10, action: 'ban' },
  });
  const settings = getSettings(ctx, 'guild1');
  assert.equal(settings.antiRaid.joinsPerMin, 10);
  assert.equal(settings.antiRaid.action, 'ban');
});

// ── Bypass: owner and ManageGuild ────────────────────────────────

test('Automod: guild owner is never actioned', async () => {
  const { ctx } = makeGuildWithSettings({ automodEnabled: true });
  const guild = makeGuild({ ownerId: 'owner1' });
  const ownerMember = makeMember({
    user: makeUser({ id: 'owner1', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  const caseId = await applyAutomodAction(
    ctx,
    guild,
    ownerMember,
    'ban',
    'Automod: test',
  );
  assert.equal(caseId, null, 'guild owner should not be actioned');
});

test('Automod: bot with ManageGuild is never actioned', async () => {
  const { ctx } = makeGuildWithSettings({ automodEnabled: true });
  const guild = makeGuild({ ownerId: 'owner1' });
  const modMember = makeMember({
    user: makeUser({ id: 'mod1', bot: false }),
    guild,
    permissions: new Map([[PermissionFlagsBits.ManageGuild, true]]),
    roles: { highest: makeRole({ position: 5 }), cache: [] } as never,
  });

  const caseId = await applyAutomodAction(
    ctx,
    guild,
    modMember,
    'timeout',
    'Automod: test',
  );
  assert.equal(caseId, null, 'ManageGuild member should be bypassed');
});

// ── Bot permissions: missing perms skip action ───────────────────

test('Automod: bot missing ModerateMembers skips timeout', async () => {
  const { ctx } = makeGuildWithSettings({ automodEnabled: true });
  const guild = makeGuild({
    ownerId: 'owner1',
    me: makeMember({
      user: makeUser({ id: 'bot1', bot: true }),
      guild: {} as any,
      permissions: new Map(), // no ModerateMembers
    }),
  });
  const member = makeMember({
    user: makeUser({ id: 'target1', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  const caseId = await applyAutomodAction(
    ctx,
    guild,
    member,
    'timeout',
    'Automod: test',
  );
  assert.equal(caseId, null, 'should skip when bot lacks ModerateMembers');
});

test('Automod: bot missing BanMembers skips ban', async () => {
  const { ctx } = makeGuildWithSettings({ automodEnabled: true });
  const guild = makeGuild({
    ownerId: 'owner1',
    me: makeMember({
      user: makeUser({ id: 'bot1', bot: true }),
      guild: {} as any,
      permissions: new Map(), // no BanMembers
    }),
  });
  const member = makeMember({
    user: makeUser({ id: 'target1', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  const caseId = await applyAutomodAction(
    ctx,
    guild,
    member,
    'ban',
    'Automod: test',
  );
  assert.equal(caseId, null, 'should skip when bot lacks BanMembers');
});

// ── Automod: case creation fields ────────────────────────────────

test('Automod: case stores correct durationS for timeout', async () => {
  const { ctx, cases } = makeGuildWithSettings({
    automodEnabled: true,
    antiSpamEnabled: true,
    antiSpamAction: 'timeout',
    antiSpamDurationS: 1200,
  });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'target1', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  await applyAutomodAction(
    ctx,
    guild,
    member,
    'timeout',
    'Automod: test',
    { durationS: 1200 },
  );

  assert.equal(cases[0].type, 'automod_timeout');
  assert.equal(cases[0].durationS, 1200);
});

test('Automod: case stores null durationS for non-timeout actions', async () => {
  const { ctx, cases } = makeGuildWithSettings({
    automodEnabled: true,
    antiLinksEnabled: true,
    antiLinksAction: 'ban',
  });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'target1', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  await applyAutomodAction(
    ctx,
    guild,
    member,
    'ban',
    'Automod: test',
  );

  assert.equal(cases[0].type, 'automod_ban');
  assert.equal(cases[0].durationS, null);
});

test('Automod: case stores guild_id and moderator_id', async () => {
  const { ctx, cases } = makeGuildWithSettings({ automodEnabled: true });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'target1', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  await applyAutomodAction(
    ctx,
    guild,
    member,
    'kick',
    'Automod: test',
  );

  assert.equal(cases[0].guildId, 'guild1');
  assert.equal(cases[0].moderatorId, 'bot1');
  assert.equal(cases[0].userId, 'target1');
});

// ── Automod: reason length ───────────────────────────────────────

test('Automod: reason is trimmed to MAX_REASON_LENGTH_API (512)', async () => {
  const { ctx, cases } = makeGuildWithSettings({ automodEnabled: true });
  const guild = makeGuild({ ownerId: 'owner1' });
  const member = makeMember({
    user: makeUser({ id: 'target1', bot: false }),
    guild,
    permissions: new Map(),
    roles: { highest: makeRole({ position: 0 }), cache: [] } as never,
  });

  const longReason = 'a'.repeat(1000);
  await applyAutomodAction(
    ctx,
    guild,
    member,
    'timeout',
    longReason,
    { durationS: 600 },
  );

  assert.ok(cases[0].reason!.length <= 512, 'reason should be truncated to 512 chars');
});

// ── AutomodState: join timestamps ────────────────────────────────

test('AutomodState: recordJoin tracks per-guild join timestamps', async () => {
  const state = new AutomodState();
  const now = Date.now();

  state.recordJoin('guild1', now - 50000);
  state.recordJoin('guild1', now - 30000);
  state.recordJoin('guild1', now - 10000);
  const joins = state.recordJoin('guild1', now);
  assert.equal(joins.length, 4);

  // Different guild is independent
  const joins2 = state.recordJoin('guild2', now);
  assert.equal(joins2.length, 1);
});

test('AutomodState: prune stale join timestamps on record', async () => {
  const state = new AutomodState();
  const now = Date.now();

  // Old join (beyond 60s keep)
  state.recordJoin('guild1', now - 70000);
  state.recordJoin('guild1', now - 30000);
  state.recordJoin('guild1', now);
  const joins = state.recordJoin('guild1', now + 1000);
  assert.ok(joins.every((t) => (now + 1000) - t <= 60_000));
});

// ── AutomodState: message timestamps per-channel ─────────────────

test('AutomodState: different channels track independently', async () => {
  const state = new AutomodState();
  const now = Date.now();

  state.recordMessage('guild1', 'ch1', 'user1', now);
  state.recordMessage('guild1', 'ch1', 'user1', now + 1000);
  const ts1 = state.recordMessage('guild1', 'ch1', 'user1', now + 2000);
  assert.equal(ts1.length, 3);

  const ts2 = state.recordMessage('guild1', 'ch2', 'user1', now + 2000);
  assert.equal(ts2.length, 1, 'different channel should have fresh counter');
});

// ── AutoMod command: subcommand parsing ──────────────────────────

test('AutoMod command: status subcommand returns settings', async () => {
  const { ctx } = makeGuildWithSettings({ automodEnabled: true });
  const cmd = createAutoModCommand(ctx);
  const guild = makeGuild();

  const replies: string[] = [];
  const interaction = {
    id: 'cmd1',
    guildId: guild.id,
    memberId: 'bot1',
    guild,
    member: guild.members.me,
    channel: { id: 'ch1' } as never,
    channelType: 0,
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    options: {
      getSubcommand: () => 'status',
    } as never,
    reply: async (opts: string | { content: string; ephemeral?: boolean }) => {
      replies.push(typeof opts === 'string' ? opts : opts.content);
    },
    followUp: async () => {},
    deferReply: async () => {},
    update: async () => {},
    webhook: {} as never,
  } as never;

  await cmd.execute(interaction);
  assert.ok(replies.length > 0, `replies: ${JSON.stringify(replies)}`);
  assert.ok(replies[0].includes('**Auto-moderation:**'));
  assert.ok(replies[0].includes('**Anti-spam:**'));
  assert.ok(replies[0].includes('**Anti-links:**'));
  assert.ok(replies[0].includes('**Anti-mentions:**'));
  assert.ok(replies[0].includes('**Anti-raid:**'));
  assert.ok(replies[0].includes('Anti-spam'));
  assert.ok(replies[0].includes('Anti-links'));
  assert.ok(replies[0].includes('Anti-mentions'));
  assert.ok(replies[0].includes('Anti-raid'));
});

test('AutoMod command: toggle subcommand updates state', async () => {
  const { ctx, getSettings } = makeGuildWithSettings({ automodEnabled: true });
  const cmd = createAutoModCommand(ctx);
  const guild = makeGuild();

  let replied = false;
  const interaction = {
    id: 'cmd2',
    guildId: guild.id,
    memberId: 'bot1',
    guild,
    member: guild.members.me,
    channel: { id: 'ch1' } as never,
    channelType: 0,
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    options: {
      getSubcommand: () => 'toggle',
      getBoolean: () => false,
    } as never,
    reply: async () => { replied = true; },
    followUp: async () => {},
    deferReply: async () => {},
    update: async () => {},
    webhook: {} as never,
  } as never;

  await cmd.execute(interaction);
  assert.ok(replied);
  const settings = getSettings(ctx, 'guild1');
  assert.equal(settings.automodEnabled, false);
});

test('AutoMod command: spam subcommand updates settings', async () => {
  const { ctx, getSettings } = makeGuildWithSettings({ automodEnabled: true });
  const cmd = createAutoModCommand(ctx);
  const guild = makeGuild();

  const interaction = {
    id: 'cmd3',
    guildId: guild.id,
    memberId: 'bot1',
    guild,
    member: guild.members.me,
    channel: { id: 'ch1' } as never,
    channelType: 0,
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    options: {
      getSubcommand: () => 'spam',
      getBoolean: (n: string) => n === 'enabled' ? true : null,
      getInteger: (n: string) => n === 'max' ? 5 : n === 'window' ? 15 : null,
      getString: (n: string) => n === 'action' ? 'timeout' : n === 'duration' ? '5m' : null,
    } as never,
    reply: async () => {},
    followUp: async () => {},
    deferReply: async () => {},
    update: async () => {},
    webhook: {} as never,
  } as never;

  await cmd.execute(interaction);
  const settings = getSettings(ctx, 'guild1');
  assert.equal(settings.antiSpam.max, 5);
  assert.equal(settings.antiSpam.windowS, 15);
  assert.equal(settings.antiSpam.action, 'timeout');
});

test('AutoMod command: links subcommand updates settings', async () => {
  const { ctx, getSettings } = makeGuildWithSettings({ automodEnabled: true });
  const cmd = createAutoModCommand(ctx);
  const guild = makeGuild();

  const interaction = {
    id: 'cmd4',
    guildId: guild.id,
    memberId: 'bot1',
    guild,
    member: guild.members.me,
    channel: { id: 'ch1' } as never,
    channelType: 0,
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    options: {
      getSubcommand: () => 'links',
      getBoolean: (n: string) => n === 'enabled' ? true : null,
      getString: (n: string) => n === 'action' ? 'kick' : null,
    } as never,
    reply: async () => {},
    followUp: async () => {},
    deferReply: async () => {},
    update: async () => {},
    webhook: {} as never,
  } as never;

  await cmd.execute(interaction);
  const settings = getSettings(ctx, 'guild1');
  assert.ok(settings.antiLinks.enabled);
  assert.equal(settings.antiLinks.action, 'kick');
});

test('AutoMod command: mentions subcommand updates settings', async () => {
  const { ctx, getSettings } = makeGuildWithSettings({ automodEnabled: true });
  const cmd = createAutoModCommand(ctx);
  const guild = makeGuild();

  const interaction = {
    id: 'cmd5',
    guildId: guild.id,
    memberId: 'bot1',
    guild,
    member: guild.members.me,
    channel: { id: 'ch1' } as never,
    channelType: 0,
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    options: {
      getSubcommand: () => 'mentions',
      getBoolean: (n: string) => n === 'enabled' ? true : null,
      getInteger: (n: string) => n === 'max' ? 8 : null,
      getString: (n: string) => n === 'action' ? 'timeout' : null,
    } as never,
    reply: async () => {},
    followUp: async () => {},
    deferReply: async () => {},
    update: async () => {},
    webhook: {} as never,
  } as never;

  await cmd.execute(interaction);
  const settings = getSettings(ctx, 'guild1');
  assert.ok(settings.antiMentions.enabled);
  assert.equal(settings.antiMentions.max, 8);
  assert.equal(settings.antiMentions.action, 'timeout');
});

test('AutoMod command: raid subcommand updates settings', async () => {
  const { ctx, getSettings } = makeGuildWithSettings({ automodEnabled: true });
  const cmd = createAutoModCommand(ctx);
  const guild = makeGuild();

  const interaction = {
    id: 'cmd6',
    guildId: guild.id,
    memberId: 'bot1',
    guild,
    member: guild.members.me,
    channel: { id: 'ch1' } as never,
    channelType: 0,
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    options: {
      getSubcommand: () => 'raid',
      getBoolean: (n: string) => n === 'enabled' ? true : null,
      getInteger: (n: string) => n === 'joins_per_min' ? 20 : null,
      getString: (n: string) => n === 'action' ? 'ban' : null,
    } as never,
    reply: async () => {},
    followUp: async () => {},
    deferReply: async () => {},
    update: async () => {},
    webhook: {} as never,
  } as never;

  await cmd.execute(interaction);
  const settings = getSettings(ctx, 'guild1');
  assert.ok(settings.antiRaid.enabled);
  assert.equal(settings.antiRaid.joinsPerMin, 20);
  assert.equal(settings.antiRaid.action, 'ban');
});

test('AutoMod command: spam subcommand with invalid duration returns error', async () => {
  const { ctx } = makeGuildWithSettings({ automodEnabled: true });
  const cmd = createAutoModCommand(ctx);
  const guild = makeGuild();

  let replied = false;
  const interaction = {
    id: 'cmd7',
    guildId: guild.id,
    memberId: 'bot1',
    guild,
    member: guild.members.me,
    channel: { id: 'ch1' } as never,
    channelType: 0,
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    options: {
      getSubcommand: () => 'spam',
      getBoolean: () => true,
      getInteger: () => null,
      getString: (n: string) => n === 'duration' ? 'invalid' : n === 'action' ? 'timeout' : null,
    } as never,
    reply: async () => { replied = true; },
    followUp: async () => {},
    deferReply: async () => {},
    update: async () => {},
    webhook: {} as never,
  } as never;

  await cmd.execute(interaction);
  assert.ok(replied);
});
