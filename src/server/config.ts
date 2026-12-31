import { type RetryTimings, shortestWait } from './retry-wait.ts';

export type Config = Readonly<{
  host: string;
  port: number;
  dataFile: string;
  smsUrl: string;
  emailUrl: string;
  pushTimeoutMs: number;
  lookupsPerMinute: number;
  stopWithinMs: number;
  timings: RetryTimings & Readonly<{ overdueAfterMs: number }>;
}>;

type Environment = Readonly<Record<string, string | undefined>>;

/** Reads the settings, or throws an error that names the one that is wrong. */
export function readConfig(env: Environment): Config {
  const config: Config = {
    host: env.HOST ?? 'localhost',
    port: wholeNumber(env, 'PORT', 3000, 0), // 0 picks any free port
    dataFile: env.DATA_FILE ?? 'data/bookings.json',
    smsUrl: url(env, 'SMS_URL', 'http://localhost:4000/sms'),
    emailUrl: url(env, 'EMAIL_URL', 'http://localhost:4000/emails'),
    pushTimeoutMs: wholeNumber(env, 'PUSH_TIMEOUT_MS', 3_000),
    lookupsPerMinute: wholeNumber(env, 'LOOKUPS_PER_MINUTE', 30),
    stopWithinMs: wholeNumber(env, 'STOP_WITHIN_MS', 5_000), // Docker kills after 10 seconds
    timings: {
      firstWaitMs: wholeNumber(env, 'FIRST_WAIT_MS', 5_000),
      maxWaitMs: wholeNumber(env, 'MAX_WAIT_MS', 60_000),
      overdueAfterMs: wholeNumber(env, 'OVERDUE_AFTER_MS', 600_000),
    },
  };

  const shortestWaitMs = shortestWait(config.timings);
  if (config.pushTimeoutMs >= shortestWaitMs) {
    throw new Error(
      `PUSH_TIMEOUT_MS must be below ${shortestWaitMs}, the shortest wait between attempts. Otherwise they could overlap.`,
    );
  }
  return config;
}

function wholeNumber(env: Environment, name: string, fallback: number, minimum = 1): number {
  const text = env[name];
  if (text === undefined) return fallback;
  if (!/^\d+$/.test(text) || Number(text) < minimum) {
    throw new Error(`${name} must be a whole number of at least ${minimum}, but it is "${text}".`);
  }
  return Number(text);
}

function url(env: Environment, name: string, fallback: string): string {
  const text = env[name] ?? fallback;
  if (!/^https?:\/\//.test(text) || !URL.canParse(text)) {
    throw new Error(`${name} must start with http:// or https://, but it is "${text}".`);
  }
  const { username, password } = new URL(text);
  if (username || password) throw new Error(`${name} must not contain a user name or password, which fetch refuses.`);
  return text;
}
