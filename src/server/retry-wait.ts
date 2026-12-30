export type RetryTimings = Readonly<{ firstWaitMs: number; maxWaitMs: number }>;

/** Each wait is varied by up to this share, so guests who failed together are not retried together. */
export const WAIT_VARIATION = 0.2;

/** How long to wait for an acknowledgement after attempt 1, 2, 3… before trying again. */
export function waitAfterAttempt(attempt: number, timings: RetryTimings, random = Math.random): number {
  const wait = Math.min(timings.firstWaitMs * 2 ** (attempt - 1), timings.maxWaitMs);
  const variation = 1 + WAIT_VARIATION * (2 * random() - 1);
  return Math.round(wait * variation);
}
