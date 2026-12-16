CURRENT: DONE | next: commit + push review/security docs and fixes | last green: npm test (29/29)

- [x] T10 Revue complète du code à l'oeil nu -- done when: findings in REVIEW.md, fixes applied, npm test green
- [x] T11 Audit de sécurité -- done when: findings in SECURITY.md, npm audit clean, fixes applied
- [x] T01 Scaffold projet (package.json, tsconfig, .gitignore, .env.example) -- done when: npm install exit 0 && npm run typecheck vert
- [x] T02 Config + libs pures (config.ts, lib/format.ts, lib/guards.ts) + tests format/guards -- done when: npm test vert
- [x] T03 DB lib/db.ts (ModerationStore: cases, settings) + tests -- done when: npm test vert
- [x] T04 Automod lib/automod.ts (SpamGuard) + tests -- done when: npm test vert
- [x] T05 Modlog lib/modlog.ts + lib/messages.ts (purge groupé) -- done when: typecheck vert
- [x] T06 Commandes (warn, warnings, timeout, kick, ban, unban, purge, clear, slowmode, set-logs) + registre -- done when: typecheck vert
- [x] T07 Events (ready+déploiement, interactionCreate, memberLog, automod) + index.ts -- done when: typecheck vert
- [x] T08 Build complet + tests verts -- done when: npm run build && npm test exit 0
- [x] T09 README (setup app Discord, intents, permissions, env, commandes) -- done when: README.md cohérent avec le code

NOTES:
- discord.js 14.28.1 vérifié (npm view + registry npm) ; v15 = dev tag seulement.
- node:sqlite DatabaseSync vérifié sous Node 26 (exec/prepare/run/get).
- typescript latest = 7.0.2, @types/node = 26.6.12 (npm view).
- Limites Discord: timeout <= 40320 min (28 j), ban deleteMessageDays <= 7 j,
  bulkDelete <= 100 messages et < 14 jours, slowmode <= 21600 s.
- Intents GuildMembers + MessageContent = privilégiés, à activer sur le portail dev.
- ASSUMPTION: /clear = purge de la chaîne sans filtre membre ; /purge [member] filtre par auteur.
- ASSUMPTION: avertissements = cas de type 'warn' dans la table cases (pas de table séparée).
- Décision T07: pas de log des suppressions de messages (hors périmètre demandé ; noierait le
  modlog à chaque /purge). sendModlog déplacé de commands/shared.ts vers lib/modlog.ts (ré-export
  conservé dans shared.ts pour les commandes).