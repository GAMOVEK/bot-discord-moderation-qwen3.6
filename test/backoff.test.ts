import test from 'node:test';
import assert from 'node:assert/strict';
import { isRateLimitError, retryWithBackoff } from '../src/lib/backoff.js';

// ── isRateLimitError ──────────────────────────────────────────

test('isRateLimitError: discord 429 code with rate limit message', () => {
  const err = { code: 429, message: 'You are being rate limited.' };
  assert.equal(isRateLimitError(err), true);
});

test('isRateLimitError: discord 429 code without rate limit message', () => {
  const err = { code: 429, message: 'Overfast.' };
  assert.equal(isRateLimitError(err), false);
});

test('isRateLimitError: status 429 with rate limit message', () => {
  const err = { status: 429, message: 'rate limit hit' };
  assert.equal(isRateLimitError(err), true);
});

test('isRateLimitError: statusCode 429 with rate limit message', () => {
  const err = { statusCode: 429, message: 'rate limit' };
  assert.equal(isRateLimitError(err), true);
});

test('isRateLimitError: non-429 error', () => {
  const err = { code: 50013, message: 'Missing Access' };
  assert.equal(isRateLimitError(err), false);
});

test('isRateLimitError: null code', () => {
  const err = { code: null, message: 'Some error' };
  assert.equal(isRateLimitError(err), false);
});

test('isRateLimitError: throws', () => {
  assert.equal(isRateLimitError(new Error('boom')), false);
});

test('isRateLimitError: 429 code with "429" in message', () => {
  const err = { code: 429, message: '429 Too Many Requests' };
  assert.equal(isRateLimitError(err), true);
});

// ── retryWithBackoff ──────────────────────────────────────────

test('retryWithBackoff: succeeds on first attempt', async () => {
  let calls = 0;
  const result = await retryWithBackoff(async () => {
    calls++;
    return 'ok';
  }, 3, 10);
  assert.equal(result, 'ok');
  assert.equal(calls, 1);
});

test('retryWithBackoff: retries then succeeds', async () => {
  let calls = 0;
  const result = await retryWithBackoff(
    async () => {
      calls++;
      if (calls < 3) throw { code: 429, message: 'rate limit' };
      return 'ok';
    },
    3,
    10,
  );
  assert.equal(result, 'ok');
  assert.equal(calls, 3);
});

test('retryWithBackoff: exhausts retries on 429', async () => {
  let calls = 0;
  await assert.rejects(
    async () => {
      await retryWithBackoff(
        async () => {
          calls++;
          throw { code: 429, message: 'rate limit' };
        },
        3,
        10,
      );
    },
    (err: Record<string, unknown>) => err.code === 429,
  );
  assert.equal(calls, 4); // 1 initial + 3 retries
});

test('retryWithBackoff: does not retry non-429 errors', async () => {
  let calls = 0;
  await assert.rejects(
    async () => {
      await retryWithBackoff(
        async () => {
          calls++;
          throw { code: 50013, message: 'Missing Access' };
        },
        3,
        10,
      );
    },
    (err: Record<string, unknown>) => err.code === 50013,
  );
  assert.equal(calls, 1);
});

test('retryWithBackoff: retries on 429 then succeeds on final attempt', async () => {
  let calls = 0;
  const result = await retryWithBackoff(
    async () => {
      calls++;
      if (calls < 4) throw { code: 429, message: 'rate limit' };
      return 'done';
    },
    3,
    10,
  );
  assert.equal(result, 'done');
  assert.equal(calls, 4); // 1 initial + 3 retries, but only 3 retries allowed = throw
});

test('retryWithBackoff: zero retries still tries once', async () => {
  let calls = 0;
  await assert.rejects(
    async () => {
      await retryWithBackoff(
        async () => {
          calls++;
          throw { code: 429, message: 'rate limit' };
        },
        0,
        10,
      );
    },
    (err: Record<string, unknown>) => err.code === 429,
  );
  assert.equal(calls, 1);
});
