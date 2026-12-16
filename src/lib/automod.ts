const URL_REGEX = /https?:\/\/\S+/i;
const WWW_REGEX = /\bwww\.\S+/i;

export function containsLink(text: string): boolean {
  return URL_REGEX.test(text) || WWW_REGEX.test(text);
}

export function countMentions(userMentions: number, roleMentions: number, everyone: boolean): number {
  return userMentions + roleMentions + (everyone ? 1 : 0);
}

export function exceedsLimit(count: number, max: number): boolean {
  return count > max;
}

/** True when more than `max` timestamps fall inside the window ending at `nowMs`. */
export function shouldTriggerSpam(timestamps: number[], nowMs: number, windowS: number, max: number): boolean {
  const cutoff = nowMs - windowS * 1000;
  let recent = 0;
  for (const t of timestamps) {
    if (t > cutoff) recent += 1;
  }
  return recent > max;
}

/** True when more than `maxJoins` join timestamps fall inside the window ending at `nowMs`. */
export function shouldTriggerRaid(joinTimestamps: number[], nowMs: number, windowMs: number, maxJoins: number): boolean {
  const cutoff = nowMs - windowMs;
  let recent = 0;
  for (const t of joinTimestamps) {
    if (t > cutoff) recent += 1;
  }
  return recent > maxJoins;
}

export function pruneTimestamps(timestamps: number[], nowMs: number, keepMs: number): number[] {
  const cutoff = nowMs - keepMs;
  return timestamps.filter((t) => t > cutoff);
}