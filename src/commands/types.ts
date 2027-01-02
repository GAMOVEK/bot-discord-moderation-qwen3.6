import { MessageFlags } from 'discord.js';
import type { ChatInputCommandInteraction, SlashCommandBuilder, SlashCommandOptionsOnlyBuilder } from 'discord.js';
import { ModerationStore } from '../lib/db.js';
import { hasRequiredPermission } from '../lib/guards.js';
import { safeReply } from './shared.js';

/** Shared dependencies passed to every command handler. */
export interface CommandDeps {
  store: ModerationStore;
}

/** One slash command: its builder for registration, plus its handler. */
export interface BotCommand {
  builder: SlashCommandBuilder | SlashCommandOptionsOnlyBuilder;
  /** Permissions re-checked in code, in addition to Discord's default member permissions. */
  requiredMemberPermission: bigint;
  execute(interaction: ChatInputCommandInteraction, deps: CommandDeps): Promise<void>;
}

/** Wrap a command so permission checks, deferral and unexpected errors are handled consistently. */
export function withErrorHandling(command: BotCommand): BotCommand {
  return {
    builder: command.builder,
    requiredMemberPermission: command.requiredMemberPermission,
    async execute(interaction, deps): Promise<void> {
      try {
        const guild = interaction.guild;
        if (
          guild !== null &&
          !hasRequiredPermission(
            interaction.memberPermissions,
            command.requiredMemberPermission,
            guild.ownerId === interaction.user.id,
          )
        ) {
          await safeReply(interaction, "❌ Tu n'as pas la permission requise pour utiliser cette commande.");
          return;
        }

        // Acknowledge within Discord's 3-second window; slow operations (purge,
        // multiple API calls) then edit this ephemeral reply.
        if (!interaction.deferred && !interaction.replied) {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        }
        await command.execute(interaction, deps);
      } catch (error) {
        console.error(`Command /${interaction.commandName} failed:`, error);
        await safeReply(interaction, '❌ Une erreur est survenue pendant l\'exécution de la commande.');
      }
    },
  };
}