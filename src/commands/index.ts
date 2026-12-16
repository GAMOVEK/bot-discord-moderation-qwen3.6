import type { BotCommand } from './types.js';
import { withErrorHandling } from './types.js';
import { banCommand } from './ban.js';
import { clearCommand } from './clear.js';
import { kickCommand } from './kick.js';
import { purgeCommand } from './purge.js';
import { setlogsCommand } from './setlogs.js';
import { slowmodeCommand } from './slowmode.js';
import { timeoutCommand } from './timeout.js';
import { unbanCommand } from './unban.js';
import { warnCommand } from './warn.js';
import { warningsCommand } from './warnings.js';

/** All slash commands of the bot, wrapped so errors never crash the process. */
export const commands: BotCommand[] = [
  warnCommand,
  warningsCommand,
  timeoutCommand,
  kickCommand,
  banCommand,
  unbanCommand,
  purgeCommand,
  clearCommand,
  slowmodeCommand,
  setlogsCommand,
].map(withErrorHandling);