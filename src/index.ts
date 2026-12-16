import { Client, GatewayIntentBits } from 'discord.js';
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
    GatewayIntentBits.MessageContent,
  ],
});

const store = new ModerationStore(config.dbPath);

registerReadyEvents(client, config);
registerInteractionEvents(client, { store });
registerMemberLogEvents(client, store);
registerAutomodEvents(client, store, config.automod);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    client.destroy();
    store.close();
  });
}

try {
  await client.login(config.token);
} catch (error) {
  console.error('Login failed: check DISCORD_TOKEN in your .env.', error);
  process.exitCode = 1;
}