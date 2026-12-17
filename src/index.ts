import { Client, GatewayIntentBits, Partials } from 'discord.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { registerEvents } from './events/register.js';

const config = loadConfig();
const db = openDatabase(config.databasePath);

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
  partials: [Partials.Channel],
});

registerEvents(client, { db: db.db, cache: db.cache });

client.login(config.token).catch((error) => {
  console.error('Failed to log in. Is DISCORD_TOKEN set correctly in .env?');
  console.error(error);
  process.exit(1);
});