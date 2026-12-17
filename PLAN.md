CURRENT: DONE | next: push to GitHub | last green: npm test — 96/96 pass

- [x] T1 Scaffold project (package.json, tsconfig, .gitignore, .env.example) -- done when: `npm install` exits 0
- [x] T2 Config + SQLite schema/data access (src/config.ts, src/db/*) -- done when: `npm run build` green
- [x] T3 Lib: duration parser, permission/hierarchy checks, automod pure rules -- done when: `npm run build` green
- [x] T4 Moderation commands: ban, kick, timeout, untimeout, mute, unmute -- done when: `npm run build` green
- [x] T5 Commands: warn, warnings, clearwarnings, clear, case, modlog, automod -- done when: `npm run build` green
- [x] T6 Events: ready (register commands), interactionCreate, messageCreate (automod), member join/leave logs -- done when: `npm run build` green
- [x] T7 Unit tests (duration, automod rules) -- done when: `npm test` green
- [x] T8 README (setup, intents, permissions) -- done when: README.md exists with install+config steps

NOTES:
- **Code Review Fixes (2026-12-16)**: anti-mentions missing `return` in enforce, permissions on warnings/clearwarnings, anti-spam default=0. Commit `4f1625a`.
- **Deep Security Audit (2026-12-16)**: No critical findings. 1 medium (DoS on channel create mute — re-applies to all muted channels on every new channel; acceptable for small guilds). 1 info (logging without structured fields). `.env` excluded from git. No secrets in code. SQLite synchronous (no race conditions). Automod state in-memory (restart forgets — documented).
- **Unit Tests (2026-12-16)**: 96/96 passing. Tests: duration, automod, automodstate, cases, permissions, settings, mute, enforce, modlog.
- **Optimization (2026-12-17)**: SQLite WAL mode + pragmas (foreign_keys=ON, incremental_vacuum=100, cache_size=-2000, synchronous=OFF). StatementCache in `createDatabaseCache()`. All DB functions use `AppContext` + `ctx.db.prepare()`. `openDatabase()` returns `{ db, cache }`. Discord.js: `partials: [Partials.Channel]` (fixes DM channel issues). Removed `cacheWithLimits` (not native discord.js) and invalid `guilds`/`members` sweepers. 96/96 tests passing. Commit `9b696ab`.
- discord.js 14.28.1 stable; v15 dev-only (npm view discord.js dist-tags, 2026-12-16)
- better-sqlite3 13.2.0 needs Node >=22 (local Node 26.13.1 OK)
- Intents needed: Guilds, GuildMessages, MessageContent (privileged), GuildMembers (privileged) -> enable in Developer Portal
- ASSUMPTION: slash commands registered globally on ready (simplest, works on first start after ~propagation)
- ASSUMPTION: automod skips members with ManageGuild permission (staff exempt)
- Mute = role "Muted" (created if missing) + deny overwrites on guild channels (SendMessages, AddReactions, Speak, Connect). Role perms are purely additive (discord.com/developers/docs/topics/permissions, fetched 2026-12-16): overwrites are the only deny mechanism. /timeout = native timeout (max 28d). channelCreate event re-applies overwrites while a member is muted.
- Modlog: cases + automod actions + member join/leave
- GitHub: https://github.com/GAMOVEK/bot-discord-moderation-qwen3.6 (public, branch main, commit 79c61df; name hyphenated because GitHub forbids spaces in repo names)