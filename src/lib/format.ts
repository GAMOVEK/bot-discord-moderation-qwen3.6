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
 * links (`[x](url)`), mentions (`<@id>`, `<#id>`) or extra lines. Backslashes are
 * escaped first so an attacker cannot use them to cancel our escapes.
 */
export function escapeMarkdown(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\r\n?|\n/g, ' ')
    .replace(/[*_~`|><[\]]/g, '\\$&');
}

/** Cut text to `max` characters, appending an ellipsis when truncated. Never splits a surrogate pair. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return '';
  let cut = text.slice(0, max - 1);
  if (cut.length > 0) {
    const lastCodeUnit = cut.charCodeAt(cut.length - 1);
    if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
      cut = cut.slice(0, -1);
    }
  }
  return `${cut}…`;
}

/** Discord dynamic timestamp (e.g. "<t:1765922400:F>"), rendered in each viewer's timezone. */
export function discordTimestamp(date: Date, style: 't' | 'T' | 'd' | 'D' | 'f' | 'F' | 'R' = 'f'): string {
  return `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;
}