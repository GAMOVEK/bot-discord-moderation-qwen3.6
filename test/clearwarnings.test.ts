import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import { createClearWarningsCommand } from '../src/commands/moderation/clearwarnings.js';
import type { AppContext } from '../src/context.js';
import type { DB } from '../src/db/index.js';
import { makeGuild, makeUser, makeMember, createMockAppContext, createMockInteraction, makeRole } from './helpers.js';

// ── clearwarnings: hierarchy check (T31) ───────────────────────

test('clearwarnings: hierarchy check passes when moderator above target', async () => {
  const cases: { type: string; userId: string }[] = [];
  let _nextId = 1;
  const db = {} as DB;
  db.prepare = function (sql: string) {
    return {
      run: (...args: any[]) => {
        if (sql.includes('INSERT INTO cases')) {
          const rid = _nextId++;
          cases.push({ type: args[1] as string, userId: args[2] as string });
          return { lastInsertRowid: rid } as any;
        }
        return { lastInsertRowid: _nextId++, changes: 0 } as any;
      },
      get: () => undefined,
      all: () => [],
    };
  } as never;
  db.transaction = ((fn: any) => fn) as never;

  const ctx = createMockAppContext(db as never);
  const guild = makeGuild();
  const target = makeMember({ user: makeUser({ id: 'target1' }), guild });
  // Human moderator (not the bot) with a role strictly above the target's,
  // so the moderator-side hierarchy check is actually exercised.
  const moderatorMember = makeMember({
    user: makeUser({ id: 'mod1' }),
    roles: { highest: makeRole({ name: 'Senior Mod', id: 'senior-mod', position: 8 }) } as any,
  });
  const interaction = createMockInteraction({ guild, targetMember: target, member: moderatorMember });
  const cmd = createClearWarningsCommand(ctx);

  await cmd.execute(interaction as never);

  assert.equal(cases.length, 1, 'should create a case');
  assert.equal(cases[0].type, 'clear_warnings');
  assert.ok(
    interaction.replies.some((r: any) => typeof r === 'string' ? r.includes('Cleared') : r.content?.includes('Cleared')),
    'expected reply containing "Cleared"'
  );
});

test('clearwarnings: hierarchy check blocks when moderator below target', async () => {
  const cases: { type: string; userId: string }[] = [];
  let _nextId = 1;

  const db = {} as DB;
  db.prepare = function (sql: string) {
    return {
      run: (...args: any[]) => {
        if (sql.includes('INSERT INTO cases')) {
          const rid = _nextId++;
          cases.push({ type: args[1] as string, userId: args[2] as string });
          return { lastInsertRowid: rid } as any;
        }
        return { lastInsertRowid: _nextId++, changes: 0 } as any;
      },
      get: () => undefined,
      all: () => [],
    };
  } as never;
  db.transaction = ((fn: any) => fn) as never;

  const ctx = createMockAppContext(db);

  const modRole = makeRole({ name: 'Mod', id: 'mod-role', position: 2 });
  const targetRole = makeRole({ name: 'Target', id: 'target-role', position: 5 });
  const botRole = makeRole({ name: 'Bot', id: 'bot-role', position: 6 });

  // Create moderator member without guild first (to avoid TDZ)
  const moderatorMember = makeMember({
    user: makeUser({ id: 'mod1' }),
    roles: { highest: modRole } as any,
  });
  const targetMember = makeMember({
    user: makeUser({ id: 'target1' }),
    roles: { highest: targetRole } as any,
  });

  const guild = makeGuild({
    roles: [modRole, targetRole, botRole],
    moderator: moderatorMember,
  });

  // Set interaction.member to the low-role moderator so checkHierarchy sees it
  const interaction = createMockInteraction({
    guild,
    targetMember,
    member: moderatorMember,
  });
  const cmd = createClearWarningsCommand(ctx);

  await cmd.execute(interaction as never);

  const lastReply = interaction.replies[interaction.replies.length - 1];
  assert.ok(
    typeof lastReply === 'string' ? lastReply.includes("Your highest role must be higher") : lastReply.content?.includes("Your highest role must be higher"),
    `expected hierarchy error, got: ${JSON.stringify(lastReply)}`
  );
  assert.equal(cases.length, 0, 'should NOT create a case');
});

test('clearwarnings: hierarchy check skipped for guild owner as moderator', async () => {
  const cases: { type: string; userId: string }[] = [];
  let _nextId = 1;

  const db = {} as DB;
  db.prepare = function (sql: string) {
    return {
      run: (...args: any[]) => {
        if (sql.includes('INSERT INTO cases')) {
          const rid = _nextId++;
          cases.push({ type: args[1] as string, userId: args[2] as string });
          return { lastInsertRowid: rid } as any;
        }
        return { lastInsertRowid: _nextId++, changes: 0 } as any;
      },
      get: () => undefined,
      all: () => [],
    };
  } as never;
  db.transaction = ((fn: any) => fn) as never;

  const ctx = createMockAppContext(db);

  const modRole = makeRole({ name: 'Mod', id: 'mod-role', position: 1 });
  const targetRole = makeRole({ name: 'Target', id: 'target-role', position: 5 });
  const botRole = makeRole({ name: 'Bot', id: 'bot-role', position: 6 });

  const targetMember = makeMember({
    user: makeUser({ id: 'target1' }),
    roles: { highest: targetRole } as any,
  });

  // Owner is 'mod1' with a low role — guild owner bypasses hierarchy
  const guild = makeGuild({
    ownerId: 'mod1',
    roles: [modRole, targetRole, botRole],
  });

  // The interaction member IS the owner ('mod1') with a role below the target's,
  // so without the owner bypass this would fail the hierarchy check.
  const ownerMember = makeMember({
    user: makeUser({ id: 'mod1' }),
    roles: { highest: modRole } as any,
  });
  const interaction = createMockInteraction({ guild, targetMember, member: ownerMember });
  const cmd = createClearWarningsCommand(ctx);

  await cmd.execute(interaction as never);

  assert.equal(cases.length, 1, 'owner should succeed despite lower role');
  assert.equal(cases[0].type, 'clear_warnings');
});

test('clearwarnings: target is bot — checkTarget blocks', async () => {
  const cases: { type: string; userId: string }[] = [];
  let _nextId = 1;

  const db = {} as DB;
  db.prepare = function (sql: string) {
    return {
      run: (...args: any[]) => {
        if (sql.includes('INSERT INTO cases')) {
          const rid = _nextId++;
          cases.push({ type: args[1] as string, userId: args[2] as string });
          return { lastInsertRowid: rid } as any;
        }
        return { lastInsertRowid: _nextId++, changes: 0 } as any;
      },
      get: () => undefined,
      all: () => [],
    };
  } as never;
  db.transaction = ((fn: any) => fn) as never;

  const ctx = createMockAppContext(db);
  const guild = makeGuild();
  const botTarget = makeMember({
    user: makeUser({ id: 'bot-target', bot: true }),
    guild,
  });
  const interaction = createMockInteraction({ guild, targetMember: botTarget });
  const cmd = createClearWarningsCommand(ctx);

  await cmd.execute(interaction as never);

  const lastReply = interaction.replies[interaction.replies.length - 1];
  assert.equal(lastReply.content, 'Bots cannot be moderated.');
  assert.equal(cases.length, 0, 'should NOT create a case');
});

test('clearwarnings: target is guild owner — checkTarget blocks', async () => {
  const cases: { type: string; userId: string }[] = [];
  let _nextId = 1;

  const db = {} as DB;
  db.prepare = function (sql: string) {
    return {
      run: (...args: any[]) => {
        if (sql.includes('INSERT INTO cases')) {
          const rid = _nextId++;
          cases.push({ type: args[1] as string, userId: args[2] as string });
          return { lastInsertRowid: rid } as any;
        }
        return { lastInsertRowid: _nextId++, changes: 0 } as any;
      },
      get: () => undefined,
      all: () => [],
    };
  } as never;
  db.transaction = ((fn: any) => fn) as never;

  const ctx = createMockAppContext(db);
  const guild = makeGuild({ ownerId: 'owner1' });
  const ownerTarget = makeMember({
    user: makeUser({ id: 'owner1' }),
    guild,
  });
  const interaction = createMockInteraction({ guild, targetMember: ownerTarget });
  const cmd = createClearWarningsCommand(ctx);

  await cmd.execute(interaction as never);

  const lastReply = interaction.replies[interaction.replies.length - 1];
  assert.equal(lastReply.content, 'You cannot moderate the server owner.');
  assert.equal(cases.length, 0, 'should NOT create a case');
});
