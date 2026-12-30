import { type RetryTimings, WAIT_VARIATION } from './retry-wait.ts';

export type Config = Readonly<{
  host: string;
  port: number;
  dataFile: string;
  guestDeviceUrl: string;
  pushTimeoutMs: number;
  lookupsPerMinute: number;
  timings: RetryTimings & Readonly<{ overdueAfterMs: number }>;
}>;

/** Reads the settings, or throws an error that names the one that is wrong. */
export function readConfig(env: Readonly<Record<string, string | undefined>>): Config {
  const config: Config = {
    host: env.HOST ?? 'localhost',
    port: positiveInteger(env, 'PORT', 3000),
    dataFile: env.DATA_FILE ?? 'data/bookings.json',
    guestDeviceUrl: url(env, 'GUEST_DEVICE_URL', 'http://localhost:4000/confirmations'),
    pushTimeoutMs: positiveInteger(env, 'PUSH_TIMEOUT_MS', 3_000),
    lookupsPerMinute: positiveInteger(env, 'LOOKUPS_PER_MINUTE', 30),
    timings: {
      firstWaitMs: positiveInteger(env, 'FIRST_WAIT_MS', 5_000),
      maxWaitMs: positiveInteger(env, 'MAX_WAIT_MS', 60_000),
      overdueAfterMs: positiveInteger(env, 'OVERDUE_AFTER_MS', 600_000),
    },
  };

  const { firstWaitMs, maxWaitMs } = config.timings;
  const shortestWaitMs = Math.min(firstWaitMs, maxWaitMs) * (1 - WAIT_VARIATION);
  if (config.pushTimeoutMs >= shortestWaitMs) {
    throw new Error(
      `PUSH_TIMEOUT_MS must be below ${shortestWaitMs}, the shortest wait between attempts. Otherwise they could overlap.`,
    );
  }
  return config;
}

function positiveInteger(env: Readonly<Record<string, string | undefined>>, name: string, fallback: number): number {
  const text = env[name];
  if (text === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`${name} must be a positive whole number, but it is "${text}".`);
  return Number(text);
}

function url(env: Readonly<Record<string, string | undefined>>, name: string, fallback: string): string {
  const text = env[name] ?? fallback;
  if (!URL.canParse(text)) throw new Error(`${name} must be a URL, but it is "${text}".`);
  return text;
}
