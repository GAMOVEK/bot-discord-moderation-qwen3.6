import test from 'node:test';
import assert from 'node:assert/strict';
import { Events } from 'discord.js';
import type { Client } from 'discord.js';
import { registerAutomodEvents } from '../events/automod.js';
import { SpamGuard, SpamGuardRegistry } from '../lib/automod.js';
import { ModerationStore } from '../lib/db.js';

const options = { windowMs: 5_000, maxMessages: 5 };

test('SpamGuard triggers on the maxMessages-th message inside the window', () => {
  const guard = new SpamGuard(options);
  assert.equal(guard.record(0), false);
  assert.equal(guard.record(100), false);
  assert.equal(guard.record(200), false);
  assert.equal(guard.record(300), false);
  assert.equal(guard.record(400), true);
});

test('SpamGuard resets the window after triggering', () => {
  const guard = new SpamGuard(options);
  for (let i = 0; i < 5; i++) guard.record(i * 100);
  assert.equal(guard.record(500), false);
  assert.equal(guard.record(600), false);
  assert.equal(guard.record(700), false);
  assert.equal(guard.record(800), false);
  assert.equal(guard.record(900), true);
});

test('SpamGuard slides the window: old messages expire', () => {
  const guard = new SpamGuard(options);
  guard.record(0);
  guard.record(100);
  guard.record(200);
  guard.record(300);
  // First four messages are now outside the 5 s window; only this one counts.
  assert.equal(guard.record(options.windowMs + 400), false);
  assert.equal(guard.record(options.windowMs + 500), false);
});

test('SpamGuard boundary: message exactly at the window edge is expired', () => {
  const guard = new SpamGuard({ windowMs: 1_000, maxMessages: 2 });
  guard.record(0);
  assert.equal(guard.record(1_000), false); // 0 is exactly windowMs old -> expired
  assert.equal(guard.record(1_001), true);
});

test('SpamGuardRegistry reuses one guard per key', () => {
  const registry = new SpamGuardRegistry(options);
  const first = registry.get('guild:user', 0);
  const same = registry.get('guild:user', 100);
  const other = registry.get('guild2:user', 100);
  assert.equal(first, same);
  assert.notEqual(first, other);
});

test('SpamGuardRegistry prunes idle guards after 10 windows', () => {
  const registry = new SpamGuardRegistry(options);
  const before = registry.get('guild:user', 0);
  const after = registry.get('guild:user', options.windowMs * 10 + PRUNE_TRIGGER);
  assert.notEqual(before, after);
});

// Larger than PRUNE_INTERVAL_MS (60 s) so the idle check actually runs.
const PRUNE_TRIGGER = 61_000;

function setupAutomod(options: { staff?: boolean; moderatable?: boolean } = {}) {
  const store = new ModerationStore(':memory:');
  const handlers = new Map<string, (arg: unknown) => Promise<void>>();
  const fakeClient = {
    on(event: string, handler: (arg: unknown) => Promise<void>) {
      handlers.set(event, handler);
    },
  } as unknown as Client;
  registerAutomodEvents(fakeClient, store, { windowMs: 5_000, maxMessages: 3, timeoutMs: 600_000 });

  const timeoutCalls: number[] = [];
  const member = {
    id: 'user-1',
    displayName: 'User',
    moderatable: options.moderatable ?? true,
    permissions: { any: () => options.staff ?? false },
    async timeout(durationMs: number) {
      timeoutCalls.push(durationMs);
    },
  };
  const message = {
    author: { id: member.id, bot: false },
    system: false,
    webhookId: null,
    guild: { id: 'guild-1', channels: { cache: new Map() } },
    member,
    client: { user: { id: 'bot-1' } },
  };
  const handler = handlers.get(Events.MessageCreate);
  if (handler === undefined) throw new Error('MessageCreate handler was not registered');
  return { store, handler, message, timeoutCalls };
}

test('automod event times out a spammer on threshold and records a case', async () => {
  const { store, handler, message, timeoutCalls } = setupAutomod();
  try {
    await handler(message);
    await handler(message);
    assert.equal(timeoutCalls.length, 0);
    await handler(message);
    assert.deepEqual(timeoutCalls, [600_000]);
    assert.equal(store.countCases('guild-1', 'user-1', 'automod_timeout'), 1);
  } finally {
    store.close();
  }
});

test('automod event skips staff members and unmoderatable members', async () => {
  const staff = setupAutomod({ staff: true });
  try {
    for (let i = 0; i < 3; i++) await staff.handler(staff.message);
    assert.equal(staff.timeoutCalls.length, 0);
    assert.equal(staff.store.countCases('guild-1', 'user-1'), 0);
  } finally {
    staff.store.close();
  }

  const unmoderatable = setupAutomod({ moderatable: false });
  try {
    for (let i = 0; i < 3; i++) await unmoderatable.handler(unmoderatable.message);
    assert.equal(unmoderatable.timeoutCalls.length, 0);
    assert.equal(unmoderatable.store.countCases('guild-1', 'user-1'), 0);
  } finally {
    unmoderatable.store.close();
  }
});