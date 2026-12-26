/**
 * Fatal shutdown logic shared by the process-level handlers in index.ts.
 * Extracted into a factory so it can be unit-tested without killing the
 * test runner: `exit` is injectable and defaults to process.exit.
 */

/** Upper bound on shutdown cleanup before we force-exit anyway. */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;

export interface FatalShutdownLogger {
  error: (message: string, ...args: unknown[]) => void;
}

export interface FatalShutdownOptions {
  /** Close the database (flushes WAL). May be async. */
  closeDb: () => void | Promise<void>;
  /** Exit hook; inject a recorder in tests. Defaults to process.exit. */
  exit?: (code: number) => void;
  timeoutMs?: number;
  log?: FatalShutdownLogger;
}

/**
 * Builds the fatal-shutdown function used for uncaughtException and
 * unhandledRejection. The first failure logs, closes the database and exits
 * with code 1. Re-entry while shutting down exits immediately without
 * touching the database again. A watchdog timer force-exits if cleanup
 * stalls past timeoutMs.
 */
export function createFatalShutdown(
  options: FatalShutdownOptions,
): (label: string, error: unknown) => Promise<void> {
  const {
    closeDb,
    exit = (code: number) => process.exit(code),
    timeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
    log = console,
  } = options;
  let shuttingDown = false;

  return async function fatalShutdown(label: string, error: unknown): Promise<void> {
    if (shuttingDown) {
      log.error(`${label} occurred during shutdown, exiting immediately:`, error);
      exit(1);
      return;
    }
    shuttingDown = true;
    log.error(`${label}:`, error);

    const watchdog = setTimeout(() => {
      log.error(`Shutdown timed out after ${timeoutMs}ms, forcing exit.`);
      exit(1);
    }, timeoutMs);
    watchdog.unref();

    try {
      await closeDb();
    } catch (closeError) {
      log.error('Failed to close database during shutdown:', closeError);
    }
    clearTimeout(watchdog);
    exit(1);
  };
}