import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/index.js';
import { createFatalShutdown, DEFAULT_SHUTDOWN_TIMEOUT_MS } from '../src/shutdown.js';

function collectLogs(): {
  log: { error: (message: string, ...args: unknown[]) => void };
  errors: string[];
} {
  const errors: string[] = [];
  return {
    errors,
    log: {
      error: (message: string, ...args: unknown[]) => {
        errors.push([message, ...args].map(String).join(' '));
      },
    },
  };
}

test('default shutdown timeout is bounded', () => {
  assert.equal(DEFAULT_SHUTDOWN_TIMEOUT_MS, 5_000);
});

test('first fatal failure closes the database and exits with code 1', async () => {
  const opened = openDatabase(':memory:');
  opened.db.exec('CREATE TABLE t (x INTEGER)');
  opened.db.prepare('INSERT INTO t VALUES (1)').run();

  const exitCalls: number[] = [];
  const { log, errors } = collectLogs();
  const shutdown = createFatalShutdown({
    closeDb: () => opened.db.close(),
    exit: (code) => exitCalls.push(code),
    log,
  });

  await shutdown('Uncaught exception', new Error('boom'));

  assert.deepEqual(exitCalls, [1], 'must exit exactly once with code 1');
  assert.ok(errors.some((m) => m.startsWith('Uncaught exception:')), 'must log the error');
  assert.throws(() => opened.db.prepare('SELECT 1').get(), 'database must actually be closed');
});

test('re-entry during shutdown exits immediately without closing the database again', async () => {
  let closeCount = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const exitCalls: number[] = [];
  const { log, errors } = collectLogs();

  const shutdown = createFatalShutdown({
    closeDb: () => {
      closeCount += 1;
      return gate;
    },
    exit: (code) => exitCalls.push(code),
    log,
  });

  const first = shutdown('Uncaught exception', new Error('a'));
  await shutdown('Unhandled promise rejection', new Error('b'));

  assert.equal(closeCount, 1, 'database must be closed only once');
  assert.deepEqual(exitCalls, [1], 'second failure must exit immediately');
  assert.ok(errors.some((m) => m.includes('during shutdown')), 'must log the re-entrant failure');

  release();
  await first;
  assert.deepEqual(exitCalls, [1, 1], 'first failure also exits once cleanup completes');
});

test('a throwing closeDb still exits with code 1', async () => {
  const exitCalls: number[] = [];
  const { log, errors } = collectLogs();
  const shutdown = createFatalShutdown({
    closeDb: () => {
      throw new Error('close failed');
    },
    exit: (code) => exitCalls.push(code),
    log,
  });

  await shutdown('Uncaught exception', new Error('boom'));

  assert.deepEqual(exitCalls, [1]);
  assert.ok(errors.some((m) => m.includes('Failed to close database')));
});

test('watchdog force-exits when cleanup stalls past the timeout', async () => {
  const exitCalls: number[] = [];
  const { log, errors } = collectLogs();
  const shutdown = createFatalShutdown({
    closeDb: () => new Promise<void>(() => {}), // never settles
    exit: (code) => exitCalls.push(code),
    timeoutMs: 25,
    log,
  });

  void shutdown('Uncaught exception', new Error('boom'));

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(exitCalls, [1], 'watchdog must force the exit');
  assert.ok(errors.some((m) => m.includes('timed out')));
});