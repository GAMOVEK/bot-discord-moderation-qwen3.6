import type { DB } from './index.js';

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
  automodEnabled: boolean;
  antiSpam: AntiSpamSettings;
  antiLinks: AntiLinksSettings;
  antiMentions: AntiMentionsSettings;
  antiRaid: AntiRaidSettings;
}

export type SettingsPatch = {
  modlogChannelId?: string | null;
  automodEnabled?: boolean;
  antiSpam?: Partial<AntiSpamSettings>;
  antiLinks?: Partial<AntiLinksSettings>;
  antiMentions?: Partial<AntiMentionsSettings>;
  antiRaid?: Partial<AntiRaidSettings>;
};

interface SettingsRow {
  guild_id: string;
  modlog_channel_id: string | null;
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

function ensureRow(db: DB, guildId: string): void {
  db.prepare('INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?)').run(guildId);
}

function rowToSettings(row: SettingsRow): GuildSettings {
  return {
    guildId: row.guild_id,
    modlogChannelId: row.modlog_channel_id,
    automodEnabled: row.automod_enabled === 1,
    antiSpam: {
      enabled: row.anti_spam_enabled === 1,
      max: row.anti_spam_max,
      windowS: row.anti_spam_window_s,
      action: row.anti_spam_action as AutoModAction,
      durationS: row.anti_spam_duration_s,
    },
    antiLinks: {
      enabled: row.anti_links_enabled === 1,
      action: row.anti_links_action as AutoModAction,
    },
    antiMentions: {
      enabled: row.anti_mentions_enabled === 1,
      max: row.anti_mentions_max,
      action: row.anti_mentions_action as AutoModAction,
    },
    antiRaid: {
      enabled: row.anti_raid_enabled === 1,
      joinsPerMin: row.anti_raid_joins_per_min,
      action: row.anti_raid_action as AutoModAction,
    },
  };
}

export function getSettings(db: DB, guildId: string): GuildSettings {
  ensureRow(db, guildId);
  const row = db.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guildId) as
    | SettingsRow
    | undefined;
  if (!row) {
    throw new Error(`guild_settings row missing after insert for guild ${guildId}`);
  }
  return rowToSettings(row);
}

export function updateSettings(db: DB, guildId: string, patch: SettingsPatch): GuildSettings {
  ensureRow(db, guildId);
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  const add = (column: string, value: string | number | null): void => {
    sets.push(`${column} = ?`);
    values.push(value);
  };

  if (patch.modlogChannelId !== undefined) add('modlog_channel_id', patch.modlogChannelId);
  if (patch.automodEnabled !== undefined) add('automod_enabled', patch.automodEnabled ? 1 : 0);

  if (patch.antiSpam) {
    const s = patch.antiSpam;
    if (s.enabled !== undefined) add('anti_spam_enabled', s.enabled ? 1 : 0);
    if (s.max !== undefined) add('anti_spam_max', s.max);
    if (s.windowS !== undefined) add('anti_spam_window_s', s.windowS);
    if (s.action !== undefined) add('anti_spam_action', s.action);
    if (s.durationS !== undefined) add('anti_spam_duration_s', s.durationS);
  }
  if (patch.antiLinks) {
    const s = patch.antiLinks;
    if (s.enabled !== undefined) add('anti_links_enabled', s.enabled ? 1 : 0);
    if (s.action !== undefined) add('anti_links_action', s.action);
  }
  if (patch.antiMentions) {
    const s = patch.antiMentions;
    if (s.enabled !== undefined) add('anti_mentions_enabled', s.enabled ? 1 : 0);
    if (s.max !== undefined) add('anti_mentions_max', s.max);
    if (s.action !== undefined) add('anti_mentions_action', s.action);
  }
  if (patch.antiRaid) {
    const s = patch.antiRaid;
    if (s.enabled !== undefined) add('anti_raid_enabled', s.enabled ? 1 : 0);
    if (s.joinsPerMin !== undefined) add('anti_raid_joins_per_min', s.joinsPerMin);
    if (s.action !== undefined) add('anti_raid_action', s.action);
  }

  if (sets.length > 0) {
    db.prepare(`UPDATE guild_settings SET ${sets.join(', ')} WHERE guild_id = ?`).run(...values, guildId);
  }
  return getSettings(db, guildId);
}