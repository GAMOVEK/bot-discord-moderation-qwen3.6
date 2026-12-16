import type { ChatInputCommandInteraction, SlashCommandBuilder, SlashCommandOptionsOnlyBuilder } from 'discord.js';
import { ModerationStore } from '../lib/db.js';
import { safeReply } from './shared.js';

/** Shared dependencies passed to every command handler. */
export interface CommandDeps {
  store: ModerationStore;
}

/** One slash command: its builder for registration, plus its handler. */
export interface BotCommand {
  builder: SlashCommandBuilder | SlashCommandOptionsOnlyBuilder;
  execute(interaction: ChatInputCommandInteraction, deps: CommandDeps): Promise<void>;
}

/** Wrap a command so unexpected errors are logged and reported in French instead of crashing. */
export function withErrorHandling(command: BotCommand): BotCommand {
  return {
    builder: command.builder,
    async execute(interaction, deps): Promise<void> {
      try {
        await command.execute(interaction, deps);
      } catch (error) {
        console.error(`Command /${interaction.commandName} failed:`, error);
        await safeReply(interaction, '❌ Une erreur est survenue pendant l\'exécution de la commande.');
      }
    },
  };
}