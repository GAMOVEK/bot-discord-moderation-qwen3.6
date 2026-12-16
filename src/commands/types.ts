import type { ChatInputCommandInteraction, RESTPostAPIApplicationCommandsJSONBody } from 'discord.js';

export interface SlashCommand {
  /** Builder (SlashCommandBuilder or its options-only variant): name is used for lookup, toJSON() for registration. */
  data: { name: string; toJSON(): RESTPostAPIApplicationCommandsJSONBody };
  execute(interaction: ChatInputCommandInteraction): Promise<void>;
}