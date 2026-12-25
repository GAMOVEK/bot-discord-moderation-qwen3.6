import { Client, GatewayIntentBits, Partials } from 'discord.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { registerEvents } from './events/register.js';

const config = loadConfig();
const db = openDatabase(config.databasePath);

let shuttingDown = false;

// Unhandled rejections are non-fatal: log and keep serving.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

// Uncaught exceptions leave the process in an undefined state: log, close the
// database so WAL data is flushed, then exit for the supervisor to restart.
process.on('uncaughtException', (error) => {
  if (shuttingDown) {
    console.error('Uncaught exception during shutdown, exiting immediately:', error);
    process.exit(1);
  }
  shuttingDown = true;
  console.error('Uncaught exception:', error);
  try {
    db.db.close();
  } catch (closeError) {
    console.error('Failed to close database during shutdown:', closeError);
  }
  process.exit(1);
});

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