import {
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type Interaction,
  type Member,
  type Role,
  type SlashCommandBuilder,
  type User,
  type ApplicationCommandUserOption,
  type Channel,
  type GuildChannel,
} from 'discord.js';
import type { DB } from '../src/db/index.js';
import type { AppContext } from '../src/context.js';
import type { SlashCommand } from '../src/commands/types.js';

// ── Helpers ─────────────────────────────────────────────────────

const mockChannel = {
  id: 'ch1',
  isSendable: async () => true,
  send: async () => ({ id: 'msg1' }) as never,
} as never;

// ── Role / Guild helpers ───────────────────────────────────────

// Benign permissions mock: `has()` returns false for every flag so roles
// default to "safe" in checkRolePermissions. Explicit overrides (including
// null) still win via the spread below.
const SAFE_PERMISSIONS = { has: () => false };

export function makeRole(overrides: Partial<Role> = {}): Role {
  const isBotRole = overrides.name === 'Bot';
  const pos = (overrides.position as number) ?? (isBotRole ? 2 : 1);
  return {
    name: overrides.name ?? 'Default',
    id: overrides.id ?? 'role1',
    permissions: overrides.permissions ?? SAFE_PERMISSIONS,
    position: pos,
    ...(overrides as object),
    comparePositionTo: (other: { position: number }) => pos - (other.position ?? 0),
  } as Role;
}

export function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: overrides.id ?? 'user1',
    bot: overrides.bot ?? false,
    tag: overrides.tag ?? 'user1#0001',
    username: overrides.username ?? 'user1',
    discriminator: overrides.discriminator ?? '0001',
    avatar: overrides.avatar ?? null,
    banner: overrides.banner ?? null,
    accentColor: overrides.accentColor ?? null,
    createdTimestamp: overrides.createdTimestamp ?? Date.now(),
    displayName: overrides.displayName ?? overrides.globalName ?? 'user1',
    displayAvatarURL: overrides.displayAvatarURL ?? null,
    toString: overrides.toString ?? (() => `<@user1>`),
    ...(overrides as object),
  } as User;
}

export function makeMember(overrides: Partial<GuildMember> = {}): GuildMember {
  const user = overrides.user ?? makeUser();
  const permissions: Map<number | bigint, boolean> = overrides.permissions ?? new Map();
  const highestRole = (overrides.roles as any)?.highest ?? makeRole({ position: 1 });
  const roleCache = (overrides.roles as any)?.cache ?? [makeRole({ position: 0, name: '@everyone' })];
  const { permissions: _p, roles: _r, user: _u, ...rest } = overrides;

  return {
    user,
    id: user.id,
    guild: overrides.guild as Guild,
    displayName: (overrides as any).displayName ?? (user as any).displayName ?? user.username,
    roles: {
      highest: highestRole,
      cache: roleCache,
      has: (role: string | { id: string }) =>
        roleCache.some((r: Role) => r.id === (typeof role === 'string' ? role : role.id)),
      add: async () => {},
      remove: async () => {},
      set: async () => {},
    } as GuildMember['roles'],
    permissions: {
      has: (perm: number | string) => {
        if (permissions.has(PermissionFlagsBits.Administrator)) return true;
        const key = typeof perm === 'string'
          ? PermissionFlagsBits[perm as keyof typeof PermissionFlagsBits] ?? BigInt(-1)
          : BigInt(perm);
        return permissions.has(key);
      },
    } as GuildMember['permissions'],
    timeout: async () => {},
    kick: async () => {},
    ban: async () => {},
    ...(rest as object),
  } as GuildMember;
}

export function makeGuild(overrides: {
  ownerId?: string;
  roles?: Role[];
  me?: GuildMember;
  moderator?: GuildMember;
  members?: Partial<Guild['members']>;
} = {}): Guild {
  const roles = overrides.roles ?? [];
  const everyoneRole = makeRole({ name: '@everyone', id: 'everyone', position: 0 });
  const mutedRole = makeRole({ name: 'Muted', id: 'muted-role', position: 1 });
  const botRole = makeRole({ name: 'Bot', id: 'bot-role', position: 100 });
  roles.push(mutedRole, botRole);
  const moderatorRole = makeRole({ name: 'Mod', id: 'mod-role', position: 4 });
  roles.push(moderatorRole);

  const meUser = makeUser({ id: 'bot1', bot: true });
  const botMember =
    overrides.me ??
    makeMember({
      user: meUser,
      roles: { highest: botRole, cache: roles } as any,
      permissions: new Map([
        [PermissionFlagsBits.Administrator, true],
        [PermissionFlagsBits.BanMembers, true],
        [PermissionFlagsBits.KickMembers, true],
        [PermissionFlagsBits.ModerateMembers, true],
        [PermissionFlagsBits.ManageRoles, true],
        [PermissionFlagsBits.ManageMessages, true],
        [PermissionFlagsBits.SendMessages, true],
        [PermissionFlagsBits.EmbedLinks, true],
        [PermissionFlagsBits.ManageGuild, true],
      ]),
      guild: {} as Guild,
    });

  const moderatorMember =
    overrides.moderator ??
    makeMember({
      user: makeUser({ id: 'mod1' }),
      roles: { highest: moderatorRole, cache: roles } as any,
      permissions: new Map(),
      guild: {} as Guild,
    });

  const membersCache = overrides.members?.cache ?? new Map([
    [meUser.id, botMember],
    [moderatorMember.id, moderatorMember],
  ]);

  const extraMembers = {
    fetch: async (id: string) => membersCache.get(id) ?? null,
    has: (id: string) => membersCache.has(id),
  } as Guild['members'];

  return {
    id: overrides.id ?? 'guild1',
    ownerId: overrides.ownerId ?? 'owner1',
    roles: {
      cache: roles as Role[] & { has: (id: string) => boolean; find: (fn: (r: Role) => boolean) => Role | undefined },
      everyone: everyoneRole,
      create: async function (opts: { name: string; permissions: any; reason: string }): Promise<Role> {
        const newRole = makeRole({ name: opts.name, permissions: opts.permissions || [] });
        roles.push(newRole);
        return newRole;
      },
      me: botMember,
      highest: botRole,
      has: (id: string) => roles.some(r => r.id === id),
      find: (fn: (r: Role) => boolean) => roles.find(fn) ?? undefined,
    } as unknown as Guild['roles'],
    members: {
      me: botMember,
      cache: membersCache,
      ...extraMembers,
      ...overrides.members,
    } as Guild['members'],
    channels: {
      cache: [],
      fetch: async () => mockChannel,
    } as Guild['channels'],
  } as unknown as Guild;
}

// ── DB / Context helpers ───────────────────────────────────────

export function createMockDB(): DB {
  return {} as DB;
}

export function createMockCache(db: DB) {
  return { statements: { get(_sql: string) { return db.prepare(_sql); } } };
}

export function createMockAppContext(db: DB = createMockDB()): AppContext {
  return { db, cache: createMockCache(db) };
}

export function mockDbWithCases(db: DB): { cases: { type: string; userId: string; guildId: string; moderatorId: string; reason: string | null; durationS: number | null; id: number }[]; settings: Map<string, Record<string, any>>; db: DB } {
  const cases: { type: string; userId: string; guildId: string; moderatorId: string; reason: string | null; durationS: number | null; id: number }[] = [];
  let nextCaseId = 1;
  let nextWarningId = 1;
  const warnings: { guild_id: string; user_id: string; case_id: number; reason: string | null; active: number }[] = [];

  function makeDefault(guildId: string): Record<string, any> {
    return {
      guild_id: guildId,
      guildId,
      modlog_channel_id: null,
      message_log_enabled: 0,
      message_log_channel_id: null,
      automod_enabled: 1,
      anti_spam_enabled: 1,
      anti_spam_max: 5,
      anti_spam_window_s: 10,
      anti_spam_action: 'timeout',
      anti_spam_duration_s: 600,
      anti_links_enabled: 1,
      anti_links_action: 'timeout',
      anti_mentions_enabled: 1,
      anti_mentions_max: 5,
      anti_mentions_action: 'timeout',
      anti_raid_enabled: 1,
      anti_raid_joins_per_min: 10,
      anti_raid_action: 'timeout',
    };
  }

  const mockSettings = new Map<string, Record<string, any>>();

  const preparedStatements = new Map<string, { sql: string }>();
  let orIgnoreCallCount = 0;

  db.prepare = function (sql: string) {
    const stmt = { sql };
    preparedStatements.set(sql, stmt);

    function getGuildSettings(guildId: string): Record<string, any> {
      if (!mockSettings.has(guildId)) {
        mockSettings.set(guildId, makeDefault(guildId));
      }
      return mockSettings.get(guildId)!;
    }

    return {
      run: (...args: any[]) => {
        if (sql.includes('INSERT INTO cases')) {
          const [guildId, type, userId, moderatorId, channelId, reason, durationS] = args;
          const id = nextCaseId++;
          cases.push({ type, userId, guildId, moderatorId, channelId, reason, durationS, id });
          return { lastInsertRowid: id } as any;
        }
        if (sql.includes('INSERT INTO warnings')) {
          const id = nextWarningId++;
          warnings.push({ guild_id: args[0], user_id: args[1], case_id: args[2], reason: args[3], active: 1 });
          return { lastInsertRowid: id } as any;
        }
        if (sql.includes('UPDATE warnings SET active = 0')) {
          return { changes: warnings.filter(w => w.active === 1).length } as any;
        }
        if (sql.includes('UPDATE guild_settings SET')) {
          // Parse column names from SET clause
          const setMatch = sql.match(/SET\s+(.+?)\s+WHERE/i);
          const columns: string[] = [];
          if (setMatch) {
            const setPart = setMatch[1];
            columns.push(...setPart.split(',').map(s => s.trim().split('=')[0].trim()));
          }
          // Extract guild_id from WHERE clause
          const whereMatch = sql.match(/WHERE\s+guild_id\s*=\s*\?/);
          const guildId = whereMatch ? args[args.length - 1] : null;

          for (let i = 0; i < columns.length; i++) {
            const col = columns[i];
            const val = args[i];
            if (guildId) {
              const gs = getGuildSettings(guildId);
              gs[col] = val;
            }
          }
          return { changes: columns.length } as any;
        }
        return { lastInsertRowid: 0, changes: 0 } as any;
      },
      get: function (this: any, ...args: any[]) {
        if (sql.includes('INSERT OR IGNORE INTO guild_settings') && sql.includes('RETURNING')) {
          orIgnoreCallCount++;
          const guildId = args[0];
          const gs = getGuildSettings(guildId);
          return { ...gs };
        }
        if (sql.includes('SELECT * FROM guild_settings WHERE guild_id')) {
          const guildId = args[0];
          const gs = getGuildSettings(guildId);
          return { ...gs };
        }
        if (sql.includes('SELECT * FROM cases WHERE guild_id = ? AND id = ?')) {
          const [guildId, id] = args;
          const match = cases.find(c => c.guildId === guildId && c.id === id);
          if (!match) return undefined;
          return {
            id: match.id,
            guild_id: guildId,
            guildId: guildId,
            type: match.type,
            user_id: match.userId,
            userId: match.userId,
            moderator_id: match.moderatorId,
            moderatorId: match.moderatorId,
            channel_id: match.channelId ?? null,
            reason: match.reason,
            duration_s: match.durationS,
            durationS: match.durationS,
            created_at: Date.now(),
          };
        }
        if (sql.includes('SELECT COUNT(*) AS n')) {
          return { n: warnings.length };
        }
        return undefined;
      },
      all: (...args: any[]) => {
        if (sql.includes('SELECT * FROM warnings WHERE guild_id = ? AND user_id = ? AND active = 1 ORDER BY id')) {
          return warnings.filter(w => w.active === 1);
        }
        if (sql.includes('SELECT * FROM cases WHERE guild_id = ? AND type IN')) {
          const [guildId] = args;
          return cases.filter(c => c.guildId === guildId);
        }
        if (sql.includes('SELECT * FROM cases WHERE guild_id = ? ORDER BY id DESC LIMIT ?')) {
          const [, guildId, limit] = args;
          return cases.filter(c => c.guildId === guildId).slice(0, limit as number);
        }
        return [];
      },
    } as never;
  } as never;
  db.transaction = ((fn: any) => fn) as never;
  return { cases, settings: mockSettings, db };
}

// ── SlashCommandInteraction helper ─────────────────────────────

export function createMockInteraction(overrides: {
  guild?: Guild;
  member?: GuildMember;
  targetMember?: GuildMember;
  replied?: boolean;
  deferred?: boolean;
} = {}): Interaction & {
  replies: { content: string }[];
  reply: (opts: { content: string; ephemeral?: boolean }) => Promise<void>;
} {
  const guild = overrides.guild ?? makeGuild();
  const member = overrides.member ?? guild.members.me as GuildMember;
  const targetMember = overrides.targetMember ?? makeMember({ user: makeUser({ id: 'target1' }), guild });
  // Make the target resolvable via guild.members.fetch (runModerationAction fetches the member by id).
  if (guild.members.cache && !guild.members.cache.has(targetMember.id)) {
    guild.members.cache.set(targetMember.id, targetMember);
  }
  const replies: { content: string }[] = [];

  return {
    id: 'interaction1',
    guildId: guild.id,
    memberId: member.id,
    channel: { id: 'ch1' } as never,
    channelType: 0,
    guild,
    member,
    replied: overrides.replied ?? false,
    deferred: overrides.deferred ?? false,
    options: {
      getMember: (name: string) => (name === 'member' ? targetMember : null) as GuildMember | null,
      getUser: (name: string) => (name === 'member' ? targetMember.user : null) as User | null,
      getString: (name: string) => (name === 'reason' ? ((overrides as any).reason ?? null) : null) as string | null,
      getBoolean: (name: string) => (name === 'delete_message_seconds' ? ((overrides as any).deleteMessageSeconds ?? false) : false) as boolean,
      getInteger: (name: string) => (name === 'duration' ? ((overrides as any).duration ?? null) : null) as number | null,
    } as never,
    reply: async (opts: { content: string; ephemeral?: boolean } | string) => {
      replies.push(opts);
    },
    followUp: async () => {},
    deferReply: async () => {},
    editReply: async (opts: { content: string; ephemeral?: boolean } | string) => {
      replies.push(typeof opts === 'string' ? { content: opts } : opts);
    },
    update: async () => {},
    webhook: {} as never,
    inCachedGuild: () => true,
    guildId: guild.id,
    replies,
    ...(overrides as object),
  } as Interaction & {
    replies: { content: string }[];
    reply: (opts: { content: string; ephemeral?: boolean }) => Promise<void>;
  };
}

// ── SlashCommandBuilder helper ─────────────────────────────────

export function createMockSlashBuilder(name: string, description: string) {
  const data = new (require('discord.js').SlashCommandBuilder)()
    .setName(name)
    .setDescription(description)
    .setDefaultMemberPermissions(0)
    .setContexts([0])
    .addUserOption((option: ApplicationCommandUserOption) =>
      option.setName('member').setDescription('Target member').setRequired(true)
    );
  return data;
}
