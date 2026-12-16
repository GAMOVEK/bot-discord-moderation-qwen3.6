const UNITS: ReadonlyArray<readonly [string, number]> = [
  ['j', 86_400_000],
  ['h', 3_600_000],
  ['min', 60_000],
  ['s', 1_000],
];

/** Human-readable French duration, at most two units. Example: 3_660_000 -> "1 h 1 min". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 s';
  const parts: string[] = [];
  let rest = Math.floor(ms);
  for (const [label, size] of UNITS) {
    const value = Math.floor(rest / size);
    if (value > 0) {
      parts.push(`${value} ${label}`);
      rest -= value * size;
    }
    if (parts.length === 2) break;
  }
  return parts.length > 0 ? parts.join(' ') : '0 s';
}

/**
 * Escape Discord markdown special characters so user text cannot forge formatting,
 * links (`[x](url)`) or mentions (`<@id>`, `<#id>`).
 */
export function escapeMarkdown(text: string): string {
  return text.replace(/[*_~`|><[\]]/g, '\\$&');
}

/** Cut text to `max` characters, appending an ellipsis when truncated. */
export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Discord dynamic timestamp (e.g. "<t:1765922400:F>"), rendered in each viewer's timezone. */
export function discordTimestamp(date: Date, style: 't' | 'T' | 'd' | 'D' | 'f' | 'F' | 'R' = 'f'): string {
  return `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;
}