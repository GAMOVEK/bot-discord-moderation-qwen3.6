import type { AppContext } from '../context.js';

export const AUTOMOD_ACTIONS = ['delete', 'timeout', 'kick', 'ban'] as const;
export type AutoModAction = (typeof AUTOMOD_ACTIONS)[number];

export interface AntiSpamSettings {
  enabled: boolean;
  max: number;
  windowS: number;
  action: AutoModAction;
  durationS: number;
}

export interface AntiLinksSettings {
  enabled: boolean;
  action: AutoModAction;
}

export interface AntiMentionsSettings {
  enabled: boolean;
  max: number;
  action: AutoModAction;
}

export interface AntiRaidSettings {
  enabled: boolean;
  joinsPerMin: number;
  action: AutoModAction;
}

export interface GuildSettings {
  guildId: string;
  modlogChannelId: string | null;
  messageLogEnabled: boolean;
  messageLogChannelId: string | null;
  automodEnabled: boolean;
  antiSpam: AntiSpamSettings;
  antiLinks: AntiLinksSettings;
  antiMentions: AntiMentionsSettings;
  antiRaid: AntiRaidSettings;
}

export type SettingsPatch = {
  modlogChannelId?: string | null;
  messageLogEnabled?: boolean;
  messageLogChannelId?: string | null;
  automodEnabled?: boolean;
  antiSpam?: Partial<AntiSpamSettings>;
  antiLinks?: Partial<AntiLinksSettings>;
  antiMentions?: Partial<AntiMentionsSettings>;
  antiRaid?: Partial<AntiRaidSettings>;
};

interface SettingsRow {
  guild_id: string;
  modlog_channel_id: string | null;
  message_log_enabled: number;
  message_log_channel_id: string | null;
  automod_enabled: number;
  anti_spam_enabled: number;
  anti_spam_max: number;
  anti_spam_window_s: number;
  anti_spam_action: string;
  anti_spam_duration_s: number;
  anti_links_enabled: number;
  anti_links_action: string;
  anti_mentions_enabled: number;
  anti_mentions_max: number;
  anti_mentions_action: string;
  anti_raid_enabled: number;
  anti_raid_joins_per_min: number;
  anti_raid_action: string;
}

/** Validates that an action string is one of the known AutoModAction values. */
function validateAction(action: string): AutoModAction {
  if (AUTOMOD_ACTIONS.includes(action as AutoModAction)) {
    return action as AutoModAction;
  }
  throw new Error(`Invalid automod action "${action}". Expected one of: ${AUTOMOD_ACTIONS.join(', ')}`);
}

/**
 * Ensures a guild_settings row exists, then returns it.
 * Uses INSERT OR IGNORE ... RETURNING for the common case (first lookup),
 * falling back to SELECT when the row already exists. Single transaction.
 *
 * Requires SQLite 3.35+ (RETURNING clause); better-sqlite3 ≥10.0.0.
 */
function getOrInsertSettings(ctx: AppContext, guildId: string): SettingsRow {
  const ensure = ctx.db.transaction((id: string): SettingsRow | undefined => {
    let row = ctx.db
      .prepare('INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?) RETURNING *')
      .get(id) as SettingsRow | undefined;
    if (row) return row;
    row = ctx.db
      .prepare('SELECT * FROM guild_settings WHERE guild_id = ?')
      .get(id) as SettingsRow | undefined;
    return row;
  });
  const row = ensure(guildId);
  if (!row) {
    throw new Error(`Failed to initialize settings for guild ${guildId}: INSERT OR IGNORE succeeded but row not found. This indicates external deletion of the row.`);
  }
  return row;
}

function rowToSettings(row: SettingsRow): GuildSettings {
  return {
    guildId: row.guild_id,
    modlogChannelId: row.modlog_channel_id,
    messageLogEnabled: row.message_log_enabled === 1,
    messageLogChannelId: row.message_log_channel_id,
    automodEnabled: row.automod_enabled === 1,
    antiSpam: {
      enabled: row.anti_spam_enabled === 1,
      max: row.anti_spam_max,
      windowS: row.anti_spam_window_s,
      action: validateAction(row.anti_spam_action),
      durationS: row.anti_spam_duration_s,
    },
    antiLinks: {
      enabled: row.anti_links_enabled === 1,
      action: validateAction(row.anti_links_action),
    },
    antiMentions: {
      enabled: row.anti_mentions_enabled === 1,
      max: row.anti_mentions_max,
      action: validateAction(row.anti_mentions_action),
    },
    antiRaid: {
      enabled: row.anti_raid_enabled === 1,
      joinsPerMin: row.anti_raid_joins_per_min,
      action: validateAction(row.anti_raid_action),
    },
  };
}

/** Settings are read on every message; cache per guild for a short TTL. */
const SETTINGS_CACHE_TTL_MS = 30_000;

interface CacheEntry {
  settings: GuildSettings;
  expiresAt: number;
}

// Keyed by ctx.db so distinct databases (e.g. in tests) never share entries.
const settingsCache = new WeakMap<object, Map<string, CacheEntry>>();

export function getSettings(ctx: AppContext, guildId: string): GuildSettings {
  let byGuild = settingsCache.get(ctx.db);
  if (!byGuild) {
    byGuild = new Map();
    settingsCache.set(ctx.db, byGuild);
  }
  const now = Date.now();
  const cached = byGuild.get(guildId);
  if (cached && cached.expiresAt > now) return cached.settings;
  const row = getOrInsertSettings(ctx, guildId);
  const settings = rowToSettings(row);
  byGuild.set(guildId, { settings, expiresAt: now + SETTINGS_CACHE_TTL_MS });
  return settings;
}

/** Whitelist of updatable columns to prevent SQL injection from dynamic queries. */
const UPDATE_COLUMNS: ReadonlySet<string> = new Set([
  'modlog_channel_id',
  'message_log_enabled',
  'message_log_channel_id',
  'automod_enabled',
  'anti_spam_enabled',
  'anti_spam_max',
  'anti_spam_window_s',
  'anti_spam_action',
  'anti_spam_duration_s',
  'anti_links_enabled',
  'anti_links_action',
  'anti_mentions_enabled',
  'anti_mentions_max',
  'anti_mentions_action',
  'anti_raid_enabled',
  'anti_raid_joins_per_min',
  'anti_raid_action',
]);

export function updateSettings(
  ctx: AppContext,
  guildId: string,
  patch: SettingsPatch,
): GuildSettings {
  getOrInsertSettings(ctx, guildId);

  const pairs: [string, string | number | null][] = [];
  const push = (col: string, value: string | number | null): void => {
    if (!UPDATE_COLUMNS.has(col)) return; // safety guard
    pairs.push([col, value]);
  };

  if (patch.modlogChannelId !== undefined) push('modlog_channel_id', patch.modlogChannelId);
  if (patch.messageLogEnabled !== undefined) push('message_log_enabled', patch.messageLogEnabled ? 1 : 0);
  if (patch.messageLogChannelId !== undefined) push('message_log_channel_id', patch.messageLogChannelId);
  if (patch.automodEnabled !== undefined) push('automod_enabled', patch.automodEnabled ? 1 : 0);

  if (patch.antiSpam) {
    const s = patch.antiSpam;
    if (s.enabled !== undefined) push('anti_spam_enabled', s.enabled ? 1 : 0);
    if (s.max !== undefined) push('anti_spam_max', s.max);
    if (s.windowS !== undefined) push('anti_spam_window_s', s.windowS);
    if (s.action !== undefined) push('anti_spam_action', s.action);
    if (s.durationS !== undefined) push('anti_spam_duration_s', s.durationS);
  }
  if (patch.antiLinks) {
    const s = patch.antiLinks;
    if (s.enabled !== undefined) push('anti_links_enabled', s.enabled ? 1 : 0);
    if (s.action !== undefined) push('anti_links_action', s.action);
  }
  if (patch.antiMentions) {
    const s = patch.antiMentions;
    if (s.enabled !== undefined) push('anti_mentions_enabled', s.enabled ? 1 : 0);
    if (s.max !== undefined) push('anti_mentions_max', s.max);
    if (s.action !== undefined) push('anti_mentions_action', s.action);
  }
  if (patch.antiRaid) {
    const s = patch.antiRaid;
    if (s.enabled !== undefined) push('anti_raid_enabled', s.enabled ? 1 : 0);
    if (s.joinsPerMin !== undefined) push('anti_raid_joins_per_min', s.joinsPerMin);
    if (s.action !== undefined) push('anti_raid_action', s.action);
  }

  if (pairs.length > 0) {
    const sql = `UPDATE guild_settings SET ${pairs.map(([col]) => `${col} = ?`).join(', ')} WHERE guild_id = ?`;
    ctx.db.prepare(sql).run(...pairs.map(([, v]) => v), guildId);
  }

  // Invalidate so the next getSettings reflects the update.
  settingsCache.get(ctx.db)?.delete(guildId);

  const row = ctx.db
    .prepare('SELECT * FROM guild_settings WHERE guild_id = ?')
    .get(guildId) as SettingsRow | undefined;
  if (!row) {
    throw new Error(`guild_settings row missing after update for guild ${guildId}`);
  }
  const settings = rowToSettings(row);
  settingsCache.get(ctx.db)?.set(guildId, { settings, expiresAt: Date.now() + SETTINGS_CACHE_TTL_MS });
  return settings;
}
