# Audit de sécurité — bot-discord-moderation-qwen4

Date : 2027-01-02. Méthode : audit indépendant (sans se fier aux cases du plan) :
`npm audit` (plein + `--omit=dev`), scan des secrets sur l'arbre git suivi et son
historique, revue du code (voir `REVIEW.md`), vérification de la gestion des
permissions, des intents et du token.

## Dépendances

| Paquet | Version | Type | Audit |
| --- | --- | --- | --- |
| discord.js | 14.28.1 | runtime | 0 vulnérabilité |
| ws (transitive via `@discordjs/ws`) | 8.23.4 | runtime | 0 vulnérabilité |
| typescript | 7.0.2 | dev | 0 vulnérabilité |
| @types/node | 26.6.12 | dev | 0 vulnérabilité |

`npm audit` : **0 vulnérabilité** (plein et production uniquement). Correctif appliqué
le 2027-01-02 : `ws@8.23.3` était touché par `GHSA-8862-65x6-997w` et
`GHSA-25qv-j4h4-x525` (high) ; `npm audit fix` l'a mis à jour vers 8.23.4.
Aucune autre dépendance runtime : `node:sqlite` est natif à Node 26.

## Secrets

- Scan `git grep` et `git log --all -p` (motifs de tokens Discord/GitHub/OpenAI/AWS,
  webhooks) sur tous les fichiers suivis et l'historique : aucun secret trouvé (seules
  des lignes d'exemple commentées dans `.env.example`).
- `.env` et `.env.*` exclus par `.gitignore` (sauf `.env.example`, placeholders uniquement) ;
  `data/`, `*.db`, `*.db-wal`, `*.db-shm` exclus.
- Aucun fichier `.env` présent dans le dossier de travail. Les trois scripts locaux non
  suivis (`.bat`/`.ps1`, serveur LLM local) ont été inspectés : aucun secret, hors périmètre.
- `DISCORD_TOKEN` est lu depuis l'environnement au démarrage uniquement ; il n'est
  jamais loggé, jamais écrit en base, jamais envoyé ailleurs que vers l'API Discord.

## Intents et données reçues

- Intents demandés : `Guilds`, `GuildMembers`, `GuildMessages` uniquement. Seul
  `GuildMembers` est privilégié ; `MessageContent` a été retiré car aucun code ne lit le
  contenu des messages (principe du moindre privilège).

## Injection

- **SQL** : toutes les requêtes passent par des statements préparés paramétrés
  (`src/lib/db.ts`) ; aucune concaténation de valeurs utilisateur.
- **Markdown / mentions** : `escapeMarkdown` échappe `\` (pour empêcher l'annulation
  des échappements), neutralise les retours à la ligne, la syntaxe de liens (`[x](url)`)
  et de mentions (`<@id>`, `<#id>`). Les pseudos et raisons sont échappés dans le modlog,
  dans l'embed `/warnings` et dans toutes les réponses de commandes ; `truncate` ne coupe
  pas les paires de substitution UTF-16. Toutes les réponses et tous les messages de
  modlog posent `allowedMentions: { parse: [] }`. Les raisons transmises aux actions de
  modération sont encodées par `@discordjs/rest` avant le header `X-Audit-Log-Reason`
  (pas d'injection d'en-tête HTTP).
- **Salon de modlog** : plus aucun repli vers le salon système ; seul le salon texte
  explicitement configuré via `/set-logs` (et vérifié par permissions du bot) reçoit
  les journaux. `/set-logs desactiver` permet de couper la publication.

## Permissions et autorisations

- Chaque commande déclare ses permissions requises (`defaultMemberPermissions`) et
  les revérifie en code côté bot (défense en profondeur contre une surcharge des
  permissions de commande côté Discord), avec override propriétaire du serveur :
  `ModerateMembers` (warn/warnings/timeout), `KickMembers` (kick), `BanMembers`
  (ban/unban), `ManageMessages` (purge/clear), `ManageChannels` (slowmode),
  `ManageGuild` (set-logs).
- Les commandes agissant dans un salon (`/purge`, `/clear`, `/slowmode`) vérifient
  les permissions effectives du salon (surcharges incluses) pour l'exécutant et
  pour le bot ; `/set-logs` vérifie que le bot peut voir, envoyer et intégrer des
  liens dans le salon choisi. Vérifié dans discord.js 14.28.1 : le propriétaire du
  serveur se voit accorder toutes les permissions de salon (`memberPermissions`).
- `checkCanActOn` (`src/lib/guards.ts`) bloque l'auto-modération et impose une
  hiérarchie de rôles stricte avant chaque sanction ; le propriétaire du serveur
  outranche tous les rôles et ne peut être modéré par personne. `moderatable`/
  `kickable`/`bannable` sont revérifiés avant l'appel API.
- L'anti-spam automatique ignore bots, webhooks et membres du staff, et ne
  sanctionne que des membres modérables.

## Données

- SQLite local (`data/modbot.db`) : stocke les identifiants guild/user/modérateur,
  les types de cas et les raisons. Pas de chiffrement au repos : le fichier doit être
  protégé par les droits du système de fichiers (recommandation, voir ci-dessous).
- Le modlog expose les détails des cas dans un canal Discord : l'accès est limité par
  les permissions du canal côté Discord (canal réservé au staff, à configurer via
  `/set-logs`).

## Recommandations (non implémentées, hors périmètre)

1. Chiffrer le disque / restreindre les droits d'accès au fichier SQLite en production.
2. Relancer `npm audit` à chaque mise à jour de dépendance avant déploiement.
3. Surveiller les logs au démarrage : `node:sqlite` est une API expérimentale de Node.

## Verdict

Aucune vulnérabilité connue en dépendances (après mise à jour de `ws`), aucun secret
exposé, aucune injection SQL/markdown possible dans les chemins audités. Les
correctifs de la revue du 2027-01-02 sont listés dans `REVIEW.md`.
