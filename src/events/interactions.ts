import { Events } from 'discord.js';
import type { Client } from 'discord.js';
import { commands } from '../commands/index.js';
import type { CommandDeps } from '../commands/types.js';

/** Dispatch chat input commands to the registry; anything else is ignored. */
export function registerInteractionEvents(client: Client, deps: CommandDeps): void {
  client.on(Events.InteractionCreate, async interaction => {
    if (!interaction.isChatInputCommand()) return;
    const command = commands.find(candidate => candidate.builder.name === interaction.commandName);
    if (command === undefined) return;
    try {
      await command.execute(interaction, deps);
    } catch (error) {
      // Commands are already wrapped with withErrorHandling; this only catches
      // failures of the error reply itself, so the process never crashes.
      console.error(`Interaction /${interaction.commandName} could not be answered:`, error);
    }
  });
}