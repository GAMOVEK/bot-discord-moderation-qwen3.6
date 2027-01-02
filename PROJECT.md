# PROJECT: discord-bot

Bot de modération Discord (Node.js 26 + TypeScript + discord.js 14 + node:sqlite).

## Stack (vérifié le 2027-01-02)
- Node.js 26.15.1, npm 12.2.3
- discord.js 14.28.1 (`latest` sur npm ; v15 existe uniquement en tag `dev`) — requiert Node >= 18
- typescript 7.0.2 (latest), @types/node 26.6.12
- node:sqlite natif (DatabaseSync) — vérifié fonctionnel sous Node 26
- ESM (`"type": "module"`), imports relatifs avec extension `.js`

## Commandes
- install: `npm install`
- build: `npm run build` (tsc -> dist/)
- start: `npm start` (node --env-file=.env dist/index.js)
- test: `npm test` (build + node --test dist/tests/)
- typecheck: `npm run typecheck`

## Layout
- src/index.ts : entrée (client, intents, branchement des events)
- src/config.ts : variables d'env + constantes automod
- src/commands/*.ts : une commande slash par fichier + src/commands/index.ts (registre)
- src/events/*.ts : ready (déploiement commandes), interactionCreate, logs membres (joins/leaves), automod
- src/lib/*.ts : db (ModerationStore), guards, modlog, automod (SpamGuard), format, messages
- src/tests/*.ts : tests node:test (db, automod, format, guards, modlog, config, messages, commands)
- dist/ : sortie du build (ne pas éditer)

## Conventions
- Code/commentaires en anglais ; textes visibles par les utilisateurs du bot en français
- TS strict, erreurs explicites, pas de secret dans les logs
- Intents: Guilds, GuildMembers, GuildMessages (seul GuildMembers est privilégié ; activation
  requise sur le portail développeur Discord)

## Ne pas toucher
- node_modules/, dist/, package-lock.json (édition manuelle interdite)

## Auto-commit: no

## Baseline
- Dossier vide au démarrage (pas de repo git, pas de build) ; premier build/tests créés par T01..T09.
- 2027-01-02 (relecture complète) : `npm run typecheck` vert, `npm test` 50/50 verts,
  `npm audit` 0 vulnérabilité.