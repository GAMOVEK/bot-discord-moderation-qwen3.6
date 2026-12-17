CURRENT: DONE | next: none — all tasks complete, 96/96 tests green
- [x] T1 Scaffold project (package.json, tsconfig, .gitignore, .env.example) -- done when: `npm install` exits 0
- [x] T2 Config + SQLite schema/data access (src/config.ts, src/db/*) -- done when: `npm run build` green
- [x] T3 Lib: duration parser, permission/hierarchy checks, automod pure rules -- done when: `npm run build` green
- [x] T4 Moderation commands: ban, kick, timeout, untimeout, mute, unmute -- done when: `npm run build` green
- [x] T5 Commands: warn, warnings, clearwarnings, clear, case, modlog, automod -- done when: `npm run build` green
- [x] T6 Events: ready, interactionCreate, messageCreate, member join/leave -- done when: `npm run build` green
- [x] T7 Unit tests (duration, automod, automodstate) -- done when: `npm test` green
- [x] T8 README (setup, intents, permissions) -- done when: README.md exists
- [x] T9 Deep security audit (no criticals, WAL, StatementCache, AppContext) -- done when: commit pushed
- [x] T10 DB schema audit: indexes, pragmas, constraints -- done when: all changes + tests green
- [x] T11 DB: add `busy_timeout`, change `synchronous` OFF→NORMAL, add missing indexes -- done when: `npm test` green
- [x] T12 DB: add `UNIQUE` constraint on warnings(case_id), fix `updateSettings` triple call -- done when: `npm test` green
- [x] T13 DB: add `reason` max-length validation, fix `enforce.ts` moderator_id fallback -- done when: `npm test` green
- [x] T14 Permissions: add `setContexts` to all commands (guild-only), add `warn` command permission -- done when: `npm test` green
- [x] T15 Commands: add `deferReply` for clear command, add audit trail for clearWarnings -- done when: `npm test` green
- [x] T16 Tests: fix no-op `assert.equal(true, true)` in modlog/enforce, fix mute duplicate import -- done when: `npm test` green
- [x] T17 Push to GitHub -- done when: `git push origin main` succeeds

NOTES:
- **Deep Security Audit (2026-12-16)**: No critical findings. 1 medium (DoS on channelCreate mute), 1 info (logging). `.env` excluded.
- **Unit Tests (2026-12-16)**: 96/96 passing.
- **Optimization (2026-12-17)**: SQLite WAL + pragmas, StatementCache, AppContext, Partials.Channel. Commit `9b696ab`.
- **Deep DB Audit (2026-12-17)**: Research confirms `synchronous=NORMAL` for WAL, `busy_timeout` essential. 3 indexes needed. `updateSettings` calls getOrInsertSettings 3x. `enforce.ts` moderator fallback to '0'.
- **Deep Permissions Audit (2026-12-17)**: No `setContexts` on slash commands. `warn` command has no `defaultMemberPermissions`. `clear` lacks `deferReply`. No audit trail for `clearWarnings`.
- GitHub: https://github.com/GAMOVEK/bot-discord-moderation-qwen3.6 (public, main branch)
- **Full code review (2026-12-18)**: All 24 source files + 13 test files read. No critical issues. Medium: mute sync on large servers (batch async needed), Muted role position unset, `rowToSettings` silent casts. Low: `afterCase` receives untrimmed reason, `joins_per_min` lacks min/max validation.
