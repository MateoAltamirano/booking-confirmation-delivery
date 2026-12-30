import { randomUUID } from 'node:crypto';
import { DurableFile } from '../shared/durable-file.ts';
import { drawUnusedCode } from './confirmation-code.ts';
import { type RetryTimings, shortestWait, waitAfterAttempt } from './retry-wait.ts';

export type Booking = Readonly<{
  confirmationCode: string;
  reservationId: string;
  contact: string;
  createdAt: number;
  /** Random and secret: knowing it is what allows a device to acknowledge this delivery. */
  deliveryId: string;
  attempts: number;
  lastAttemptAt: number | null;
  nextAttemptAt: number;
  deliveredAt: number | null;
}>;

export function isDelivered(booking: Booking): boolean {
  return booking.deliveredAt !== null;
}

/** Still not acknowledged after so long that a person should step in. */
export function isOverdue(booking: Booking, now: number, overdueAfterMs: number): boolean {
  return !isDelivered(booking) && now - booking.createdAt >= overdueAfterMs;
}

/** Keyed by confirmation code, so two bookings cannot share one. */
type BookingsByCode = Readonly<Record<string, Booking>>;

export type BookingsOptions = Readonly<{
  timings: RetryTimings;
  now?: () => number;
  /** Lets tests use so few codes that bookings compete for them. */
  codeAlphabet?: string | undefined;
}>;

export type BookResult =
  | { outcome: 'created' | 'already-booked'; booking: Booking }
  | { outcome: 'different-contact' }
  | { outcome: 'no-code-left' };

/**
 * All bookings and the rules that protect them.
 *
 * Every rule checks and changes the bookings inside a single update of the file. Updates run one at a time,
 * so two requests can never act on the same outdated picture. For the same reason, the clock is read inside
 * the update: a change may have to queue first.
 */
export class Bookings {
  readonly #file: DurableFile<BookingsByCode>;
  readonly #timings: RetryTimings;
  readonly #now: () => number;
  readonly #codeAlphabet: string | undefined;

  private constructor(file: DurableFile<BookingsByCode>, { timings, now = Date.now, codeAlphabet }: BookingsOptions) {
    this.#file = file;
    this.#timings = timings;
    this.#now = now;
    this.#codeAlphabet = codeAlphabet;
  }

  static async open(path: string, options: BookingsOptions): Promise<Bookings> {
    return new Bookings(await DurableFile.open<BookingsByCode>(path, {}), options);
  }

  /** Books a reservation once. Asking again returns the same booking, so callers can safely retry. */
  book(reservationId: string, contact: string): Promise<BookResult> {
    return this.#file.update<BookResult>((bookings) => {
      const existing = Object.values(bookings).find((booking) => booking.reservationId === reservationId);
      if (existing) {
        const isSameContact = existing.contact === contact;
        return {
          value: bookings,
          result: isSameContact ? { outcome: 'already-booked', booking: existing } : { outcome: 'different-contact' },
        };
      }

      const confirmationCode = drawUnusedCode(bookings, this.#codeAlphabet);
      if (!confirmationCode) return { value: bookings, result: { outcome: 'no-code-left' } };

      const now = this.#now();
      const booking: Booking = {
        confirmationCode,
        reservationId,
        contact,
        createdAt: now,
        deliveryId: randomUUID(),
        attempts: 0,
        lastAttemptAt: null,
        nextAttemptAt: now,
        deliveredAt: null,
      };
      return { value: { ...bookings, [confirmationCode]: booking }, result: { outcome: 'created', booking } };
    });
  }

  /**
   * Picks up to `limit` deliveries that are due and records an attempt for each, with the time of the next one.
   *
   * This is saved before anything is sent, and it is the only rule behind retries. If no acknowledgement arrives
   * in time, for whatever reason, the delivery is simply due again. That includes a crash of this server.
   *
   * Deliveries with the fewest attempts go first, so devices that never answer cannot hold up new bookings.
   */
  startDueAttempts(limit: number): Promise<Booking[]> {
    return this.#file.update((bookings) => {
      const now = this.#now();
      const started = Object.values(bookings)
        .filter((booking) => !isDelivered(booking) && booking.nextAttemptAt <= now)
        .sort((a, b) => a.attempts - b.attempts || a.nextAttemptAt - b.nextAttemptAt)
        .slice(0, limit)
        .map((booking) => {
          const attempts = booking.attempts + 1;
          const nextAttemptAt = now + waitAfterAttempt(attempts, this.#timings);
          return { ...booking, attempts, lastAttemptAt: now, nextAttemptAt };
        });
      return { value: withChanges(bookings, started), result: started };
    });
  }

  /**
   * Makes the pending deliveries to a guest due now, because their device says it is back online.
   *
   * Anyone can claim that. So it only ever brings an attempt forward, and never closer to the last one than the
   * shortest wait. However often it is repeated, it cannot flood a device or overlap with an attempt in progress.
   */
  bringAttemptsForward(contact: string): Promise<void> {
    return this.#file.update((bookings) => {
      const now = this.#now();
      const soonest = (booking: Booking) => Math.max(now, (booking.lastAttemptAt ?? 0) + shortestWait(this.#timings));
      const sooner = Object.values(bookings)
        .filter((booking) => booking.contact === contact && !isDelivered(booking))
        .filter((booking) => soonest(booking) < booking.nextAttemptAt)
        .map((booking) => ({ ...booking, nextAttemptAt: soonest(booking) }));
      return { value: withChanges(bookings, sooner), result: undefined };
    });
  }

  /** Marks a delivery as delivered. Repeated and late acknowledgements are fine. Resolves with whether it exists. */
  acknowledge(deliveryId: string): Promise<boolean> {
    return this.#file.update((bookings) => {
      const booking = Object.values(bookings).find((candidate) => candidate.deliveryId === deliveryId);
      if (!booking) return { value: bookings, result: false };
      if (isDelivered(booking)) return { value: bookings, result: true };

      const delivered = { ...booking, deliveredAt: this.#now() };
      return { value: { ...bookings, [booking.confirmationCode]: delivered }, result: true };
    });
  }

  async findByCode(confirmationCode: string): Promise<Booking | undefined> {
    return (await this.#file.read())[confirmationCode];
  }

  async findByReservation(reservationId: string): Promise<Booking | undefined> {
    return (await this.all()).find((booking) => booking.reservationId === reservationId);
  }

  async all(): Promise<Booking[]> {
    return Object.values(await this.#file.read());
  }
}

/** Returns the very same bookings if none changed, so that nothing has to be saved. */
function withChanges(bookings: BookingsByCode, changed: Booking[]): BookingsByCode {
  if (changed.length === 0) return bookings;
  return { ...bookings, ...Object.fromEntries(changed.map((booking) => [booking.confirmationCode, booking])) };
}
