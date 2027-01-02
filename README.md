# bot discord moderation qwen4

**bot discord moderation qwen4** est un bot de modération pour Discord, écrit en TypeScript avec [discord.js 14](https://discord.js.org) et
Node.js ≥ 26 (base de données SQLite intégrée via `node:sqlite`, aucun pilote SQLite externe).

Fonctionnalités :

- Avertissements (`/warn`, `/warnings`) persistés en SQLite
- Timeout (`/timeout`), exclusion (`/kick`), bannissement / levée de bannissement (`/ban`, `/unban`)
- Purge de messages (`/purge`, `/clear`), slowmode (`/slowmode`)
- Canal de modlog configurable (`/set-logs`) : sanctions, arrivées et départs de membres
- Anti-spam automatique : détection par fenêtre glissante + timeout automatique, avec cas et modlog

## Prérequis

- Node.js **26 ou plus** (utilisé pour `node:sqlite` et `node --env-file`)
- npm

## 1. Créer l'application Discord

1. Ouvrez le [Portail développeur](https://discord.com/developers/applications) → **New Application**.
2. Onglet **Bot** :
   - **Reset Token** → copiez le token (il ne sera plus affiché ensuite).
   - Sous *Privileged Gateway Intents*, activez **SERVER MEMBERS INTENT** (nécessaire pour les
     logs d'arrivée/départ et l'anti-spam, qui n'utilise pas le contenu des messages).
3. Onglet **General Information** : copiez l'**Application ID**.

## 2. Inviter le bot sur votre serveur

Générez une URL avec le générateur d'URL OAuth2 (onglet **OAuth2 → URL Generator**) :

- Scopes : `bot` et `applications.commands`
- Permissions : View Channels, Send Messages, Embed Links, Read Message History, Moderate Members,
  Kick Members, Ban Members, Manage Messages, Manage Channels, Manage Guild

Ou utilisez directement cette URL (remplacez `<APPLICATION_ID>`) :

```
https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot%20applications.commands&permissions=1099511721014
```

> Le rôle du bot doit être placé **au-dessus** des rôles des membres à modérer, sinon Discord
> refusera les sanctions (le bot le détecte et répond en français).

## 3. Configuration

Copiez `.env.example` vers `.env` puis remplissez :

| Variable | Obligatoire | Description |
| --- | --- | --- |
| `DISCORD_TOKEN` | oui | Token du bot |
| `GUILD_ID` | non | ID du serveur : enregistrement **instantané** des commandes (utile en test). Sans cette valeur, enregistrement global (propagation ~1 h). |
| `DB_PATH` | non | Chemin SQLite (défaut : `data/modbot.db`) |
| `AUTOMOD_WINDOW_MS` | non | Fenêtre de détection spam, en ms (défaut : 5000) |
| `AUTOMOD_MAX_MESSAGES` | non | Messages dans la fenêtre qui déclenchent la sanction (défaut : 5) |
| `AUTOMOD_TIMEOUT_MS` | non | Durée du timeout automatique, en ms (défaut : 600000 = 10 min) |

## 4. Installation et lancement

```bash
npm install        # installer les dépendances
npm run build      # compiler TypeScript -> dist/
npm start          # démarrer le bot (lit .env)
```

Développement et vérification :

```bash
npm run typecheck  # vérification des types sans compiler
npm test           # build + tests unitaires (node --test)
```

Au démarrage, le bot déploie automatiquement les commandes (dans le serveur de `GUILD_ID` s'il est
renseigné, sinon globalement) et affiche son identifiant.

## 5. Commandes

| Commande | Options | Permission Discord requise |
| --- | --- | --- |
| `/warn` | `membre` (obligatoire), `raison` (obligatoire) | Modérer les membres |
| `/warnings` | `membre` (obligatoire) — liste les avertissements du membre | Modérer les membres |
| `/timeout` | `membre`, `minutes` (1–40320), `raison` (facultatif) | Modérer les membres |
| `/kick` | `membre`, `raison` (facultatif) | Expulser les membres |
| `/ban` | `membre`, `raison` (facultatif), `jours_de_messages` (0–7, défaut 0) | Bannir les membres |
| `/unban` | `user_id` (ID de l'utilisateur banni), `raison` (facultatif) | Bannir les membres |
| `/purge` | `membre` (facultatif : filtre par auteur), `nombre` (1–100, défaut 50) | Gérer les messages |
| `/clear` | `nombre` (1–100, défaut 50) | Gérer les messages |
| `/slowmode` | `secondes` (0–21600), `raison` (facultatif) | Gérer les salons |
| `/set-logs` | `salon` (facultatif : sans option, affiche le canal actuel), `desactiver` (facultatif : coupe les journaux) | Gérer le serveur |

Chaque sanction est enregistrée dans SQLite (table `cases`) et publiée dans le canal de modlog
configuré via `/set-logs`. Sans salon configuré (ou après `desactiver`), aucun journal n'est
publié : il n'y a pas de repli vers le salon système. Les arrivées et départs de membres y sont
également journalisés. Les permissions sont revérifiées côté bot (y compris les surcharges de
salon pour `/purge`, `/clear` et `/slowmode`), et les messages épinglés sont conservés par les purges.

## 6. Anti-spam automatique

Le bot compte les messages de chaque membre sur une fenêtre glissante (défaut : 5 messages en
5 secondes). Dès le seuil atteint, le membre est timeout (défaut : 10 minutes), un cas
`automod_timeout` est enregistré et le modlog est publié. Les bots, les webhook, les membres du
staff (permissions de modération) et les membres que le bot ne peut pas modérer sont ignorés.
Réglages via `AUTOMOD_*` dans `.env`.

## 7. Données

Les sanctions et le canal de modlog sont stockés dans SQLite (`data/modbot.db`, table `cases` et
table `guild_settings`). Supprimez le fichier pour repartir de zéro.