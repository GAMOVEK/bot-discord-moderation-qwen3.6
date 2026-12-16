export interface AutomodConfig {
  windowMs: number;
  maxMessages: number;
  timeoutMs: number;
}

export interface AppConfig {
  token: string;
  guildId: string | null;
  dbPath: string;
  automod: AutomodConfig;
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required (copy .env.example to .env and fill it in)`);
  }
  return value;
}

function positiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid ${name}: expected a positive integer, got "${raw}"`);
  }
  return value;
}

export function loadConfig(): AppConfig {
  return {
    token: requiredEnv('DISCORD_TOKEN'),
    guildId: process.env.GUILD_ID?.trim() || null,
    dbPath: process.env.DB_PATH?.trim() || 'data/modbot.db',
    automod: {
      windowMs: positiveIntEnv('AUTOMOD_WINDOW_MS', 5_000),
      maxMessages: positiveIntEnv('AUTOMOD_MAX_MESSAGES', 5),
      // Discord caps timeouts at 28 days; clamp so a huge value cannot make every
      // automod sanction fail at the API level.
      timeoutMs: Math.min(positiveIntEnv('AUTOMOD_TIMEOUT_MS', 600_000), LIMITS.maxAutomodTimeoutMs),
    },
  };
}

/** Hard limits enforced by the Discord API (verified against discord.js 14.28 typings). */
export const LIMITS = {
  maxTimeoutMinutes: 40_320, // 28 days
  maxAutomodTimeoutMs: 2_419_200_000, // 28 days, the maximum timeout the API accepts
  maxBanDeleteDays: 7,
  maxBulkDelete: 100,
  bulkDeleteMaxAgeMs: 14 * 24 * 60 * 60 * 1000,
  maxSlowmodeSeconds: 21_600, // 6 hours
} as const;