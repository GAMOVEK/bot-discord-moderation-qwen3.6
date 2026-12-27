# discord-mod-bot

Bot de modération Discord en TypeScript (discord.js 14 + SQLite) : ban, kick, timeout, mute, warnings, purge, système de cas, salon de modlog et auto-modération (anti-spam, anti-liens, anti-mentions, anti-raid).

## Prérequis

- Node.js >= 26.13.1
- Un bot Discord : https://discord.com/developers/applications

## Configuration du bot (Developer Portal)

1. **Intents** (onglet *Bot*) — activez les intents **privégiés** suivants, sinon le bot ne démarrera pas ou ne verra rien :
   - `SERVER MEMBERS INTENT` (GuildMembers) — nécessaire pour les logs de join/leave, le mute et l'anti-raid
   - `MESSAGE CONTENT INTENT` (MessageContent) — nécessaire pour l'anti-spam, l'anti-liens et l'anti-mentions
2. **Permissions** (onglet *OAuth2 → URL Generator*) — scope `bot`, permissions :
   - `Ban Members`, `Kick Members`, `Moderate Members` (timeout)
   - `Manage Messages` (suppression des messages en auto-mod et purge)
   - `Manage Roles` (création/gestion du rôle « Muted »)
   - `Send Messages` + `Embed Links` (modlog)
3. Invitez le bot avec ces permissions, puis récupérez le token dans l'onglet *Bot*.

## Installation et lancement

```bash
npm install
copy .env.example .env   # puis renseignez DISCORD_TOKEN dans .env (optionnel : DATABASE_PATH, défaut data/modbot.db)
npm run build
npm start
```

En développement (redémarrage automatique) :

```bash
npm run dev
```

Tests unitaires :

```bash
npm test
```

Les slash commands sont enregistrées **globalement** au démarrage : la première propagation peut prendre jusqu'à une heure sur les nouveaux serveurs.

## Commandes (ManageGuild requis)

| Commande | Description |
| --- | --- |
| `/ban <member> [reason] [delete_message_days]` | Bannit un membre |
| `/kick <member> [reason]` | Expulse un membre |
| `/timeout <member> <duration> [reason]` | Timeout natif (max 28 jours), ex. `10m`, `2h`, `1d` |
| `/untimeout <member>` | Lève un timeout |
| `/mute <member> [reason]` | Ajoute le rôle « Muted » (créé automatiquement s'il n'existe pas) et bloque l'écriture/voix dans les salons |
| `/unmute <member>` | Retire le rôle « Muted » |
| `/warn <member> [reason]` | Ajoute un avertissement (cas + warning) |
| `/warnings <member>` | Liste les avertissements actifs d'un membre |
| `/clearwarnings <member>` | Supprime tous les avertissements actifs |
| `/clear <amount> [user]` | Purge les messages (1–100, messages de plus de 14 jours exclus par l'API) |
| `/case <id>` | Affiche un cas du serveur |
| `/modlog channel:<salon>` | Définit le salon de modlog |
| `/msglog` | Journalise les messages supprimés/modifiés (voir ci-dessous) |
| `/automod` | Configure l'auto-modération (voir ci-dessous) |

Chaque action manuelle crée un **cas** (id incrémental par serveur) et est envoyée dans le salon de modlog configuré via `/modlog`.

## Journal des messages supprimés/modifiés

Désactivé par défaut, activable par serveur (`Gérer le serveur` requis) :

- `/msglog channel:<salon>` — choisit le salon qui reçoit les journaux
- `/msglog toggle enabled:<bool>` — active ou désactive la journalisation

Quand la fonctionnalité est activée **et** qu'un salon est choisi, le bot envoie dans ce salon un embed rouge pour chaque message supprimé et un embed jaune pour chaque message modifié (avant/après, avec lien vers le message).

Limites de la journalisation :

- Le bot s'abonne aux messages partiels (`Partials.Message`) : les modifications survenues pendant qu'il était hors ligne sont quand même détectées. Si le bot vient de redémarrer, un message peut être « partiel » (contenu absent du cache). Le bot le récupère alors via l'API avant de le journaliser.
- Limite API : un message partiel n'est récupérable que tant qu'il existe encore côté Discord (non supprimé entre-temps). Un message supprimé avant la récupération est ignoré — son contenu est alors introuvable.
- Pour une modification : si le **nouveau** message ne peut pas être récupéré, la journalisation est ignorée (impossible de vérifier que le contenu a changé). Si seul l'**ancien** message est irrécupérable, le log est quand même envoyé avec `[Content unavailable]` comme contenu d'origine — rien n'est présenté comme original s'il ne l'est pas.
- Le contenu est tronqué à 1024 caractères par champ d'embed et les syntaxes de mention (`@user`, `#salon`, `@role`) sont échappées pour éviter toute injection de mention dans le salon de log.

## Auto-modération

Désactivée par défaut : activez-la avec `/automod toggle enabled:true`. Sous-commandes :

- `/automod status` — affiche les réglages actuels
- `/automod toggle enabled:<bool>` — active/désactive toute l'auto-mod
- `/automod spam [enabled] [max] [window] [action] [duration]` — anti-spam. Par défaut : **activé**, 5 messages max en 10 s → timeout de 10 min (`max` 2–20, `window` 1–300 s)
- `/automod links [enabled] [action]` — supprime les messages contenant des liens. Par défaut : désactivé, action `delete`
- `/automod mentions [enabled] [max] [action]` — sanctionne les messages trop nombreux en mentions. Par défaut : désactivé, max 10, action `delete` (`max` 2–50)
- `/automod raid [enabled] [joins_per_min] [action]` — sanctionne les arrivées massives en moins d'une minute (fenêtre fixe de 60 s). Par défaut : désactivé, 10 arrivées/min, action `kick` (`joins_per_min` 1–100)

Actions possibles : `delete`, `timeout`, `kick`, `ban`.

Notes :
- Les membres avec la permission *Gérer le serveur* ne sont jamais sanctionnés par l'auto-mod.
- L'état de l'anti-spam/anti-raid est reconstruit au démarrage depuis la base SQLite : les événements de la dernière heure sont restaurés, donc la détection survit aux redémarrages du bot.

## Données

- SQLite dans `data/modbot.db` (créé automatiquement) : `cases`, `warnings`, `guild_settings`, `automod_events`, `mute_overwrite_snapshots`, `muted_members`.
- Le rôle « Muted » est créé au premier `/mute` s'il n'existe pas ; ses overwrites sont réappliqués aux nouveaux salons.
- Chaque `/mute` enregistre les overwrites d'origine d'un canal dans `mute_overwrite_snapshots` (avant application) ; `/unmute` restaure ces snapshots une fois le **dernier** membre muted démuté (suivi via `muted_members`).
- Un membre déjà muted est détecté via `muted_members` : le bot ne re-mute pas aveuglément et n'écrase pas un snapshot existant.

Limites du mute :

- Le mute est **sûr pour les membres multiples** : plusieurs `/mute` sur le même serveur suivent chacun leur snapshot ; les overwrites ne sont restaurés qu'après le démutage du dernier membre muted.
- La vérification des permissions du rôle « Muted » est **fail-closed** : si les permissions ne peuvent pas être lues (rôle introuvable, API en erreur), le mute est refusé plutôt que toléré.
- En cas d'échec **partiel** (certains salons appliqués, d'autres non), le bot **restaure les snapshots** des salons déjà modifiés pour éviter un état incohérent.
- Avant d'appliquer un overwrite sur un salon créé (`channelCreate`), le bot **snapshot** les permissions existantes du salon pour que le `/unmute` ultérieur puisse restaurer l'état d'origine.
- Le rôle « Muted » existant ne doit porter **aucune permission dangereuse** (*Administrator*, *Gérer les rôles*, *Gérer les surnoms*, *Expulser*, *Bannir*, *Mentionner @everyone*) : sinon le mute est refusé tant que ces permissions ne sont pas retirées.
- Le rôle du bot doit être au-dessus du rôle `@everyone` dans la hiérarchie pour pouvoir créer le rôle « Muted ».
- Le mute couvre les salons texte, vocal, scène, annonce, forum et média ; les fils de discussion sont verrouillés via le déni de *SendMessagesInThreads*.
- Après application, le bot vérifie que l'overwrite refuse bien toutes les permissions requises ; en cas d'échec, le mute est considéré comme non appliqué.