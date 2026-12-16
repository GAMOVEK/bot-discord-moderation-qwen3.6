const UNIT_SECONDS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
};

export const MAX_TIMEOUT_SECONDS = 28 * 86400;

const TOKEN_REGEX = /(\d+)\s*([smhdw])/g;

/** Parses "30s", "10m", "2h", "1d", "1w" and combinations like "1h30m" into seconds. Returns null if invalid or non-positive. */
export function parseDuration(input: string): number | null {
  const normalized = input.trim().toLowerCase();
  const matches = [...normalized.matchAll(TOKEN_REGEX)];
  if (matches.length === 0) return null;
  if (normalized.replace(TOKEN_REGEX, '').trim() !== '') return null;
  let total = 0;
  for (const match of matches) {
    const value = Number(match[1]);
    const unit = match[2] ?? '';
    const seconds = UNIT_SECONDS[unit];
    if (seconds === undefined) return null;
    total += value * seconds;
  }
  return total > 0 ? total : null;
}

export function formatDuration(totalSeconds: number): string {
  const units: ReadonlyArray<readonly [string, number]> = [
    ['w', 604800],
    ['d', 86400],
    ['h', 3600],
    ['m', 60],
    ['s', 1],
  ];
  let rest = totalSeconds;
  const parts: string[] = [];
  for (const [label, size] of units) {
    const count = Math.floor(rest / size);
    if (count > 0) {
      parts.push(`${count}${label}`);
      rest -= count * size;
    }
  }
  return parts.join(' ') || '0s';
}