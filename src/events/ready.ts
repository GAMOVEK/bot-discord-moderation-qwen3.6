import { Events } from 'discord.js';
import type { Client } from 'discord.js';
import type { AppConfig } from '../config.js';
import { commands } from '../commands/index.js';

/**
 * On ready, deploy the slash commands: guild-scoped when GUILD_ID is set
 * (instant availability for testing), otherwise globally.
 */
export function registerReadyEvents(client: Client, config: AppConfig): void {
  client.once(Events.ClientReady, async readyClient => {
    try {
      const payload = commands.map(command => command.builder.toJSON());
      if (config.guildId !== null) {
        const guild = await readyClient.guilds.fetch(config.guildId);
        await guild.commands.set(payload);
        console.log(`Deployed ${payload.length} slash commands to guild ${config.guildId}.`);
      } else {
        await readyClient.application.commands.set(payload);
        console.log(`Deployed ${payload.length} slash commands globally.`);
      }
      console.log(`Logged in as ${readyClient.user.tag} (id: ${readyClient.user.id}).`);
    } catch (error) {
      console.error('Could not deploy slash commands:', error);
    }
  });
}