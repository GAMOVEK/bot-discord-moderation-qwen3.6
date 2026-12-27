# PROJECT: discord-mod-bot

## Purpose
Discord moderation bot: slash commands (ban/kick/timeout/mute/warn/clear), case system with SQLite storage, modlog channel, auto-moderation (anti-spam, anti-links, anti-mentions, anti-raid).

## Stack
- Node.js >= 26.13.1 (engines, see package.json); local dev environment runs v26.13.1 (verified baseline)
- TypeScript 7.0.2 (strict, NodeNext ESM)
- discord.js 14.28.1 (v14 stable; v15 = dev builds only, not for production)
- better-sqlite3 13.2.0 (synchronous SQLite, N-API prebuilds)
- dotenv 18.0.10, tsx 4.23.16 (dev runner), @types/better-sqlite3 9.6.0, @types/node 26.6.12

## Package manager
npm 12.2.3

## Commands
- install: `npm install`
- build: `npm run build` (tsc -> dist/)
- dev: `npm run dev` (tsx watch)
- start: `npm start` (node dist/index.js)
- test: `npm test` (node --import tsx --test test/*.test.ts)

## Layout
- src/index.ts: entry point (client + events + command loading)
- src/config.ts: env loading/validation
- src/db/: SQLite schema + data access
- src/commands/: one file per slash command
- src/events/: gateway event handlers
- src/lib/: pure logic (duration parsing, checks, automod rules, modlog)
- test/: unit tests (node:test)

## Conventions
- ESM with explicit .js extensions in src imports (NodeNext)
- No enums (TS type-stripping friendly); string unions + const objects
- Errors: explicit, no swallowed exceptions except logged DM failures
- Secrets only via .env, never in code/logs
- Versioning: every push to main gets a sequential git tag vN (v1, v2...), tag pushed too; package.json untouched

## Do not touch
- .env (real token), *.db files (live data)

## Auto-commit
no

## Baseline
Green baseline (verified 2026-12-27): `npm run build` clean, `npm test` 332/332 passing, `npm audit` 0 vulnerabilities.