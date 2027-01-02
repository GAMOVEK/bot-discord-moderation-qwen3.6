import { Client, Events, GatewayIntentBits } from 'discord.js';
import { loadConfig } from './config.js';
import { registerAutomodEvents } from './events/automod.js';
import { registerInteractionEvents } from './events/interactions.js';
import { registerMemberLogEvents } from './events/memberLog.js';
import { registerReadyEvents } from './events/ready.js';
import { ModerationStore } from './lib/db.js';

const config = loadConfig();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
  ],
});

const store = new ModerationStore(config.dbPath);

client.on(Events.Error, error => {
  console.error('Discord client error:', error);
});
client.on(Events.Warn, message => {
  console.warn('Discord client warning:', message);
});

registerReadyEvents(client, config);
registerInteractionEvents(client, { store });
registerMemberLogEvents(client, store);
registerAutomodEvents(client, store, config.automod);

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down.`);
  try {
    await client.destroy();
  } catch (error) {
    console.error('Error while destroying the Discord client:', error);
  }
  try {
    store.close();
  } catch (error) {
    console.error('Error while closing the database:', error);
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void shutdown(signal).finally(() => process.exit(0));
  });
}

try {
  await client.login(config.token);
} catch (error) {
  console.error('Login failed: check DISCORD_TOKEN in your .env.', error);
  try {
    store.close();
  } catch (closeError) {
    console.error('Error while closing the database:', closeError);
  }
  process.exitCode = 1;
}
