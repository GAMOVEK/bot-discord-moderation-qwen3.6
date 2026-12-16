export interface SpamGuardOptions {
  windowMs: number;
  maxMessages: number;
}

/**
 * Sliding-window message counter. One instance tracks one user in one guild.
 * Time is always passed in explicitly so the logic stays deterministic and testable.
 */
export class SpamGuard {
  private readonly timestamps: number[] = [];

  constructor(private readonly options: SpamGuardOptions) {}

  /**
   * Record one message. Returns true — and resets the window — when
   * `maxMessages` messages are present inside the window (inclusive).
   */
  record(nowMs: number): boolean {
    this.timestamps.push(nowMs);
    this.prune(nowMs);
    if (this.timestamps.length >= this.options.maxMessages) {
      this.timestamps.length = 0;
      return true;
    }
    return false;
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.options.windowMs;
    let drop = 0;
    while (drop < this.timestamps.length && this.timestamps[drop] <= cutoff) {
      drop++;
    }
    if (drop > 0) this.timestamps.splice(0, drop);
  }
}

const PRUNE_INTERVAL_MS = 60_000;

interface TrackedGuard {
  guard: SpamGuard;
  lastAccess: number;
}

/** Holds one SpamGuard per key (guild + user) and prunes idle entries to bound memory. */
export class SpamGuardRegistry {
  private readonly tracked = new Map<string, TrackedGuard>();
  private lastPrune = 0;

  constructor(private readonly options: SpamGuardOptions) {}

  get(key: string, nowMs: number = Date.now()): SpamGuard {
    if (nowMs - this.lastPrune > PRUNE_INTERVAL_MS) {
      this.pruneIdle(nowMs);
    }
    const existing = this.tracked.get(key);
    if (existing !== undefined) {
      existing.lastAccess = nowMs;
      return existing.guard;
    }
    const guard = new SpamGuard(this.options);
    this.tracked.set(key, { guard, lastAccess: nowMs });
    return guard;
  }

  /** Drop guards untouched for more than 10 windows. */
  private pruneIdle(nowMs: number): void {
    this.lastPrune = nowMs;
    const idleMs = this.options.windowMs * 10;
    for (const [key, entry] of this.tracked) {
      if (nowMs - entry.lastAccess > idleMs) {
        this.tracked.delete(key);
      }
    }
  }
}