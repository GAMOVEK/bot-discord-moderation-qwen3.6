import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function readSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');
}

// ── Review fix 1: anti-spam events recorded exactly once ─────────────
// register.ts is the sole recording point. enforce.ts used to call
// recordAutomodEvent too, which produced duplicate automod_events rows.

test('enforce.ts does not write automod events (no double logging)', () => {
  const source = readSource('../src/lib/enforce.ts');
  assert.ok(
    !source.includes('recordAutomodEvent'),
    'enforce.ts must not call recordAutomodEvent; register.ts is the sole recording point',
  );
});

test('register.ts is the only module calling recordAutomodEvent', () => {
  const registerSource = readSource('../src/events/register.ts');
  assert.ok(
    registerSource.includes("import { recordAutomodEvent } from '../db/automodEvents.js'"),
    'register.ts must import recordAutomodEvent',
  );
  assert.ok(
    registerSource.includes('recordAutomodEvent(ctx,'),
    'register.ts must call recordAutomodEvent',
  );

  // automodEvents.ts is excluded because it holds the definition itself.
  const candidates = [
    '../src/lib/automod.ts',
    '../src/lib/automodState.ts',
    '../src/db/cases.ts',
    '../src/lib/modlog.ts',
  ];
  for (const file of candidates) {
    const source = readSource(file);
    assert.ok(
      !source.includes('recordAutomodEvent(ctx'),
      `${file} must not call recordAutomodEvent`,
    );
  }
});

// ── Review fix 3: graceful shutdown on fatal process errors ──────────

test('index.ts routes both fatal handlers through the shared shutdown factory', () => {
  const source = readSource('../src/index.ts');
  assert.ok(source.includes("process.on('uncaughtException'"), 'must register uncaughtException handler');
  assert.ok(source.includes("process.on('unhandledRejection'"), 'must register unhandledRejection handler');
  assert.ok(source.includes('createFatalShutdown('), 'both handlers must share the shutdown factory');
  assert.ok(
    /closeDb:\s*\(\)\s*=>\s*\{\s*stopCleanup\?\.\(\);\s*db\.db\.close\(\);\s*\}/.test(source),
    'shutdown must stop the cleanup timer, then close the database to flush WAL',
  );

  const shutdownSource = readSource('../src/shutdown.ts');
  assert.ok(shutdownSource.includes('shuttingDown'), 'factory must guard against re-entrant shutdown');
  assert.ok(
    shutdownSource.includes('exit = (code: number) => process.exit(code)') && shutdownSource.includes('exit(1)'),
    'factory must exit with code 1 (via injectable exit defaulting to process.exit) after cleanup',
  );
  assert.ok(shutdownSource.includes('unref()'), 'factory must bound shutdown with a watchdog timeout');
});