/** Maximum length for a moderation reason before truncation (Discord embed limit is 4096). */
export const MAX_REASON_LENGTH_EMBED = 4000;

/** Maximum length for a moderation reason before truncation (Discord API limit for most endpoints). */
export const MAX_REASON_LENGTH_API = 512;

/** Maximum length of an embed field value (Discord per-field limit). */
export const MAX_EMBED_FIELD_LENGTH = 1024;

/** Maximum number of retry attempts for Discord 429 rate-limit errors. */
export const MAX_RETRIES = 3;

/** Base delay in milliseconds for the first 429 retry (exponential backoff). */
export const RETRY_BASE_DELAY_MS = 1_500;
