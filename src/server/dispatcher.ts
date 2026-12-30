import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import type { Booking, Bookings } from './bookings.ts';
import type { Channel } from './channel.ts';
import { type RetryTimings, waitAfterAttempt } from './retry-wait.ts';

const POLL_INTERVAL_MS = 250;
const MAX_ATTEMPTS_AT_ONCE = 100;

export type DispatcherOptions = Readonly<{
  bookings: Bookings;
  channel: Channel;
  timings: RetryTimings;
  log: FastifyBaseLogger;
}>;

/** Makes delivery attempts when they are due, until each delivery is acknowledged. */
export class Dispatcher {
  readonly #options: DispatcherOptions;
  readonly #inProgress = new Set<Promise<void>>();
  readonly #stopping = new AbortController();
  #polling: Promise<void> = Promise.resolve();

  constructor(options: DispatcherOptions) {
    this.#options = options;
  }

  start(): void {
    this.#polling = this.#poll();
  }

  /** Starts no more attempts, and resolves once those in progress have finished. */
  async stop(): Promise<void> {
    this.#stopping.abort();
    await this.#polling;
    await Promise.all(this.#inProgress);
  }

  /** Makes the attempts that are due now, and resolves once they have finished. */
  async deliverDue(): Promise<void> {
    await this.#startDueAttempts();
    await Promise.all(this.#inProgress);
  }

  async #poll(): Promise<void> {
    const { signal } = this.#stopping;
    while (!signal.aborted) {
      // Does not wait for the attempts to finish, so one slow device cannot hold up the others.
      await this.#startDueAttempts().catch((error) => {
        this.#options.log.error({ err: error }, 'could not start the due attempts, will try again');
      });
      await sleep(POLL_INTERVAL_MS, undefined, { signal }).catch(() => {});
    }
  }

  async #startDueAttempts(): Promise<void> {
    const { bookings, timings } = this.#options;
    const due = await bookings.startDueAttempts(MAX_ATTEMPTS_AT_ONCE - this.#inProgress.size, (attempt) =>
      waitAfterAttempt(attempt, timings),
    );
    for (const booking of due) {
      const attempt = this.#attempt(booking).finally(() => this.#inProgress.delete(attempt));
      this.#inProgress.add(attempt);
    }
  }

  async #attempt({ deliveryId, confirmationCode, reservationId, contact, attempts }: Booking): Promise<void> {
    const { channel, log } = this.#options;
    try {
      await channel.push({ deliveryId, confirmationCode, reservationId, guest: contact });
      log.info({ reservationId, attempt: attempts }, 'confirmation pushed, waiting for the acknowledgement');
    } catch (error) {
      log.info({ reservationId, attempt: attempts, reason: reasonOf(error) }, 'guest device not reached, will try again');
    }
  }
}

/** `fetch` hides the useful part, such as ECONNREFUSED, in the cause. */
function reasonOf(error: unknown): string {
  const { message, cause } = error as Error & { cause?: { code?: string; message?: string } };
  return cause?.code ?? cause?.message ?? message;
}
