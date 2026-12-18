import { MAX_RETRIES, RETRY_BASE_DELAY_MS } from './constants.js';

/** Checks whether an error is a Discord 429 rate-limit error. */
export function isRateLimitError(error: unknown): boolean {
  const e = error as Record<string, unknown>;
  const msg = typeof e.message === 'string' ? e.message : '';
  const is429 = e.code === 429 || e.status === 429 || e.statusCode === 429;
  if (!is429) return false;
  return msg.includes('rate limit') || msg.includes('429');
}

/**
 * Wraps a function in a retry loop with exponential backoff and jitter.
 * Only retries on 429 rate-limit errors (via `isRateLimitError`).
 * Throws the last error if all retries are exhausted.
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxRetries: number = MAX_RETRIES,
  baseDelayMs: number = RETRY_BASE_DELAY_MS,
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      if (attempt >= maxRetries || !isRateLimitError(error)) {
        throw error;
      }

      // Exponential backoff with jitter: baseDelay * 2^attempt ± 25%
      const jitter = (Math.random() * 0.5 - 0.25) * baseDelayMs * Math.pow(2, attempt);
      const delay = Math.max(100, baseDelayMs * Math.pow(2, attempt) + jitter);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}
