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

// ── Role / Guild helpers ───────────────────────────────────────

export function makeRole(overrides: Partial<Role> = {}): Role {
  const isBotRole = overrides.name === 'Bot';
  const pos = (overrides.position as number) ?? (isBotRole ? 2 : 1);
  return {
    name: overrides.name ?? 'Default',
    id: overrides.id ?? 'role1',
    permissions: overrides.permissions ?? null,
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
    displayAvatarURL: overrides.displayAvatarURL ?? null,
    toString: overrides.toString ?? (() => `<@user1>`),
    ...(overrides as object),
  } as User;
}

export function makeMember(overrides: Partial<GuildMember> = {}): GuildMember {
  const user = overrides.user ?? makeUser();
  const permissions: Map<number, boolean> = overrides.permissions ?? new Map();
  const highestRole = (overrides.roles as any)?.highest ?? makeRole({ position: 1 });
  const roleCache = (overrides.roles as any)?.cache ?? [makeRole({ position: 0, name: '@everyone' })];

  return {
    user,
    id: user.id,
    guild: overrides.guild as Guild,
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
        if (typeof perm === 'string')
          return permissions.has(PermissionFlagsBits[perm as keyof typeof PermissionFlagsBits] ?? -1);
        return permissions.has(perm);
      },
    } as GuildMember['permissions'],
    timeout: async () => {},
    kick: async () => {},
    ban: async () => {},
    ...(overrides as object),
  } as GuildMember;
}

export function makeGuild(overrides: {
  ownerId?: string;
  roles?: Role[];
  me?: GuildMember;
  moderator?: GuildMember;
} = {}): Guild {
  const roles = overrides.roles ?? [];
  const everyoneRole = makeRole({ name: '@everyone', id: 'everyone', position: 0 });
  const botRole = makeRole({ name: 'Bot', id: 'bot-role', position: 5 });
  roles.push(botRole);
  const moderatorRole = makeRole({ name: 'Mod', id: 'mod-role', position: 4 });
  roles.push(moderatorRole);

  const meUser = makeUser({ id: 'bot1', bot: true });
  const botMember =
    overrides.me ??
    makeMember({
      user: meUser,
      roles: { highest: botRole, cache: roles } as any,
      permissions: new Map([[PermissionFlagsBits.Administrator, true]]),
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

  return {
    id: overrides.id ?? 'guild1',
    ownerId: overrides.ownerId ?? 'owner1',
    roles: {
      cache: roles,
      everyone: everyoneRole,
      create: async function (opts: { name: string; permissions: any; reason: string }): Promise<Role> {
        const newRole = makeRole({ name: opts.name, permissions: opts.permissions || [] });
        roles.push(newRole);
        return newRole;
      },
      me: botMember,
      highest: botRole,
    } as unknown as Guild['roles'],
    members: {
      me: botMember,
      cache: new Map([
        [meUser.id, botMember],
        [moderatorMember.id, moderatorMember],
      ]),
    } as Guild['members'],
    channels: {
      cache: [],
      fetch: async () => ({ id: 'ch1' } as GuildChannel),
    } as Guild['channels'],
    ...overrides,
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

export function mockDbWithCases(db: DB): { cases: { type: string; userId: string }[]; db: DB } {
  const cases: { type: string; userId: string }[] = [];
  let nextId = 1;
  db.prepare = function (sql: string) {
    return {
      run: (...args: any[]) => {
        if (sql.includes('INSERT INTO cases')) {
          const result = { lastInsertRowid: nextId++ };
          return result as any;
        }
        return { lastInsertRowid: nextId++, changes: 0 } as any;
      },
      get: () => undefined,
      all: () => [],
    };
  } as never;
  db.transaction = ((fn: any) => fn) as never;
  return { cases, db };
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
    } as never,
    reply: async (opts: { content: string; ephemeral?: boolean } | string) => {
      replies.push(opts);
    },
    followUp: async () => {},
    deferReply: async () => {},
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
