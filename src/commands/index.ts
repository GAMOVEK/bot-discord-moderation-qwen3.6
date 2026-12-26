import type { AppContext } from '../context.js';
import type { SlashCommand } from './types.js';
import { createAutoModCommand } from './moderation/automod.js';
import { createBanCommand } from './moderation/ban.js';
import { createCaseCommand } from './moderation/case.js';
import { createClearCommand } from './moderation/clear.js';
import { createClearWarningsCommand } from './moderation/clearwarnings.js';
import { createKickCommand } from './moderation/kick.js';
import { createModlogCommand } from './moderation/modlog.js';
import { createMsglogCommand } from './moderation/msglog.js';
import { createMuteCommand } from './moderation/mute.js';
import { createTimeoutCommand } from './moderation/timeout.js';
import { createUnmuteCommand } from './moderation/unmute.js';
import { createUntimeoutCommand } from './moderation/untimeout.js';
import { createWarnCommand } from './moderation/warn.js';
import { createWarningsCommand } from './moderation/warnings.js';

export function createCommands(ctx: AppContext): SlashCommand[] {
  return [
    createBanCommand(ctx),
    createKickCommand(ctx),
    createTimeoutCommand(ctx),
    createUntimeoutCommand(ctx),
    createMuteCommand(ctx),
    createUnmuteCommand(ctx),
    createWarnCommand(ctx),
    createWarningsCommand(ctx),
    createClearWarningsCommand(ctx),
    createClearCommand(ctx),
    createCaseCommand(ctx),
    createModlogCommand(ctx),
    createMsglogCommand(ctx),
    createAutoModCommand(ctx),
  ];
}