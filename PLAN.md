CURRENT: DONE | next: - | last green: npm test (50/50) + npm run typecheck + npm audit (0)

- [x] T16 Relecture complète à l'œil nu, sans se fier aux cases précédentes -- done when: tout src/ relu, typecheck/test/audit relancés, constats dans REVIEW.md
- [x] T17 Audit de sécurité complet indépendant -- done when: npm audit 0, scans secrets arbre+historique sans résultat, constats dans SECURITY.md
- [x] T18 Corriger les constats de la relecture (intent MessageContent inutile, troncature paires de substitution, .gitignore, doc intents) -- done when: tests/typecheck verts et docs à jour
- [x] T10 Revue complète du code à l'œil nu -- revérifiée lors de T16 -- done when: findings in REVIEW.md, fixes applied, npm test green
- [x] T11 Audit de sécurité -- revérifié lors de T17 -- done when: findings in SECURITY.md, npm audit clean, fixes applied
- [x] T12 Corriger la vulnérabilité transitive ws (npm audit) -- done when: npm audit exit 0 && npm test vert
- [x] T13 Durcir permissions, réponses/mentions, modlog et hiérarchie -- done when: tests ajoutés verts (defer, permissions, escaping, owner, modlog sans fallback)
- [x] T14 Fiabiliser entrées, purge, automod, cycle de vie client -- done when: tests config/purge/automod verts && npm run typecheck vert
- [x] T15 Mettre à jour REVIEW.md, SECURITY.md et README -- done when: docs cohérents avec le code et npm test vert
- [x] T01 Scaffold projet (package.json, tsconfig, .gitignore, .env.example) -- done when: npm install exit 0 && npm run typecheck vert
- [x] T02 Config + libs pures (config.ts, lib/format.ts, lib/guards.ts) + tests format/guards -- done when: npm test vert
- [x] T03 DB lib/db.ts (ModerationStore: cases, settings) + tests -- done when: npm test vert
- [x] T04 Automod lib/automod.ts (SpamGuard) + tests -- done when: npm test vert
- [x] T05 Modlog lib/modlog.ts + lib/messages.ts (purge groupée) -- done when: typecheck vert
- [x] T06 Commandes (warn, warnings, timeout, kick, ban, unban, purge, clear, slowmode, set-logs) + registre -- done when: typecheck vert
- [x] T07 Events (ready+déploiement, interactionCreate, memberLog, automod) + index.ts -- done when: typecheck vert
- [x] T08 Build complet + tests verts -- done when: npm run build && npm test exit 0
- [x] T09 README (setup app Discord, intents, permissions, env, commandes) -- done when: README.md cohérent avec le code

NOTES:
- Relecture T16/T17 : tous les fichiers de src/ et les tests relus à nouveau ; aucun correctif
  précédent n'a été tenu pour acquis sans vérification du code, des tests et des sources
  discord.js 14.28.1.
- T18 décision : suppression de l'intent privilégié MessageContent (jamais utilisé), seul
  GuildMembers reste privilégié ; README/PROJECT.md corrigés (PROJECT.md disait à tort que
  GuildMessages était privilégié).
- T18 décision : truncate recule d'une unité si la coupure tombe dans une paire de
  substitution (test ajouté, 50 tests au total).
- T18 décision : .gitignore couvre .env.* (sauf .env.example), *.db-wal, *.db-shm.
- Sources T16/T17 : discord.js 14.28.1 (GuildChannel.memberPermissions, GuildMember.permissions,
  PermissionsBitField.any/has incluent Administrator), @discordjs/rest (encodeURIComponent
  sur X-Audit-Log-Reason, DiscordAPIError), discord-api-types UnknownBan=10026.
- npm audit 2027-01-02 : 0 vulnérabilité ; `npm ls ws` -> discord.js@14.28.1 ->
  @discordjs/ws@1.2.3 -> ws@8.23.4 (package-lock.json : 8.23.4).
- Scan secrets : arbre suivi et historique git sans motif de token/webhook ; pas de .env.
- Limites Discord: timeout <= 40320 min (28 j), ban deleteMessageSeconds <= 604800 (7 j),
  bulkDelete <= 100 messages et < 14 jours, slowmode <= 21600 s.
- ASSUMPTION: /clear = purge du salon sans filtre membre ; /purge [membre] filtre par auteur.
- ASSUMPTION: avertissements = cas de type 'warn' dans la table cases.
