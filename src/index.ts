import { Client, GatewayIntentBits, Partials } from 'discord.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { registerEvents } from './events/register.js';
import { createFatalShutdown } from './shutdown.js';

const config = loadConfig();
const db = openDatabase(config.databasePath);

// Unhandled rejections and uncaught exceptions both leave the process in an
// undefined state, so both are fatal: log, close the database so WAL data is
// flushed, then exit non-zero for the supervisor to restart. The factory in
// shutdown.ts guards against double shutdown and bounds cleanup with a
// watchdog timeout.
// Assigned once registerEvents runs; called before the database closes so the
// periodic cleanup timer cannot fire against a closed connection.
let stopCleanup: (() => void) | undefined;

const fatalShutdown = createFatalShutdown({
  closeDb: () => {
    stopCleanup?.();
    db.db.close();
  },
});

process.on('unhandledRejection', (reason) => {
  void fatalShutdown('Unhandled promise rejection', reason);
});

process.on('uncaughtException', (error) => {
  void fatalShutdown('Uncaught exception', error);
});

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
  // Partials.Message lets MessageUpdate fire for messages edited while the bot
  // was offline; their content is missing until fetched (see events/register.ts).
  partials: [Partials.Channel, Partials.Message],
});

stopCleanup = registerEvents(client, { db: db.db, cache: db.cache });

client.login(config.token).catch((error) => {
  console.error('Failed to log in. Is DISCORD_TOKEN set correctly in .env?');
  console.error(error);
  process.exit(1);
});