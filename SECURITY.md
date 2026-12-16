# Audit de sécurité — bot-discord-moderation-qwen4

Date : 2026-12-16. Méthode : `npm audit` (plein + `--omit=dev`), scan des secrets sur
l'arbre git suivi, revue du code (voir `REVIEW.md`), vérification de la gestion des
permissions et du token.

## Dépendances

| Paquet | Version | Type | Audit |
| --- | --- | --- | --- |
| discord.js | 14.28.1 | runtime | 0 vulnérabilité |
| typescript | 7.0.2 | dev | 0 vulnérabilité |
| @types/node | 26.6.12 | dev | 0 vulnérabilité |

`npm audit` : **0 vulnérabilité** (plein et production uniquement). Aucun autre
dépendance runtime : `node:sqlite` est natif à Node 26.

## Secrets

- Scan `git grep` sur tous les fichiers suivis : aucun token Discord, aucune clé,
  aucune valeur secrète (seules des lignes d'exemple commentées dans `.env.example`).
- `.env` exclu par `.gitignore` ; `.env.example` ne contient que des placeholders.
- `DISCORD_TOKEN` est lu depuis l'environnement au démarrage uniquement ; il n'est
  jamais loggé, jamais écrit en base, jamais envoyé ailleurs que vers l'API Discord.

## Injection

- **SQL** : toutes les requêtes passent par des statements préparés paramétrés
  (`src/lib/db.ts`) ; aucune concaténation de valeurs utilisateur.
- **Markdown / mentions** : les textes utilisateur (raisons, pseudos) passent par
  `escapeMarkdown` avant d'être placés dans les embeds du modlog et des réponses.
  Correctif appliqué pendant la revue : `escapeMarkdown` échappe désormais aussi la
  syntaxe de liens (`[x](url)`) et de mentions (`<@id>`, `<#id>`), et les
  `displayName` sont échappés dans `buildModlogEmbed` (un pseudo forgé ne peut plus
  usurper la mise en forme du canal de modlog partagé).

## Permissions et autorisations

- Chaque commande slash déclare ses permissions requises (`defaultMemberPermissions`) :
  `ModerateMembers` (timeout), `KickMembers` (kick), `BanMembers` (ban/unban),
  `ManageMessages` (purge/clear), `ManageChannels` (slowmode, set-logs).
- `checkCanActOn` (`src/lib/guards.ts`) bloque l'auto-modération et impose une
  hiérarchie de rôles stricte avant chaque sanction ; `moderable`/`kickable`/
  `bannable` sont revérifiés avant l'appel API.
- L'anti-spam automatique ne sanctionne que des membres modérables et échoue proprement
  sinon (erreur loggée, pas de crash).

## Données

- SQLite local (`data/modbot.db`) : stocke les identifiants guild/user/modérateur,
  les types de cas et les raisons. Pas de chiffrement au repos : le fichier doit être
  protégé par les droits du système de fichiers (recommandation, voir ci-dessous).
- Le modlog expose les détails des cas dans un canal Discord : l'accès est limité par
  les permissions du canal côté Discord (canal réservé au staff).

## Recommandations (non implémentées, hors périmètre)

1. Chiffrer le disque / restreindre les droits d'accès au fichier SQLite en production.
2. Relancer `npm audit` à chaque mise à jour de dépendance avant déploiement.
3. Surveiller les logs au démarrage : `node:sqlite` est une API expérimentale de Node.

## Verdict

Aucune vulnérabilité connue en dépendances, aucun secret exposé, aucune injection
SQL/markdown possible dans les chemins audités. Les deux points de renforcement
trouvés pendant la revue (échappement des pseudos dans le modlog, timeout anti-spam
borné) ont été corrigés — voir `REVIEW.md`.