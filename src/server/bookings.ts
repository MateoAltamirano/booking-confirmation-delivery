import { randomUUID } from 'node:crypto';
import { DurableFile } from '../shared/durable-file.ts';
import { drawUnusedCode } from './confirmation-code.ts';
import { type RetryTimings, waitAfterAttempt } from './retry-wait.ts';

export type Booking = Readonly<{
  confirmationCode: string;
  reservationId: string;
  contact: string;
  createdAt: number;
  /** Missing until the contact changes for the first time. */
  contactChangedAt?: number;
  /** Random and secret: knowing it is what allows the provider to acknowledge this delivery. */
  deliveryId: string;
  attempts: number;
  nextAttemptAt: number;
  deliveredAt: number | null;
}>;

export function isDelivered(booking: Booking): boolean {
  return booking.deliveredAt !== null;
}

/** Still not acknowledged after so long that a person should step in. A new contact gets the full time again. */
export function isOverdue(booking: Booking, now: number, overdueAfterMs: number): boolean {
  return !isDelivered(booking) && now - (booking.contactChangedAt ?? booking.createdAt) >= overdueAfterMs;
}

/**
 * What is left of a confirmation once it is replaced. Its place under the code keeps that code from ever being used
 * again, and the delivery ID recognises a late acknowledgement. The old contact is not kept.
 */
type Replaced = Readonly<{ replacedAt: number; deliveryId: string }>;

/** Keyed by confirmation code, so two bookings cannot share one. */
type BookingsByCode = Readonly<Record<string, Booking | Replaced>>;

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

export type ChangeContactResult =
  | { outcome: 'changed' | 'same-contact'; booking: Booking }
  | { outcome: 'not-booked' }
  | { outcome: 'already-delivered' }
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
      const existing = current(bookings).find((booking) => booking.reservationId === reservationId);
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
      const confirmation = newConfirmation(confirmationCode, contact, now);
      const booking: Booking = { reservationId, createdAt: now, ...confirmation };
      return { value: { ...bookings, [confirmationCode]: booking }, result: { outcome: 'created', booking } };
    });
  }

  /**
   * Replaces the confirmation of a booking by one for another contact, unless it is already acknowledged.
   *
   * The old contact may have the old code, or may still get it: acknowledgements get lost, and a message that is on
   * its way cannot be called back. So the old code stops working in the same step. The guest never receives the same
   * confirmation twice, because this is a different one, with its own code and delivery ID.
   */
  changeContact(reservationId: string, contact: string): Promise<ChangeContactResult> {
    return this.#file.update<ChangeContactResult>((bookings) => {
      const booking = current(bookings).find((candidate) => candidate.reservationId === reservationId);
      if (!booking) return { value: bookings, result: { outcome: 'not-booked' } };
      if (booking.contact === contact) return { value: bookings, result: { outcome: 'same-contact', booking } };
      if (isDelivered(booking)) return { value: bookings, result: { outcome: 'already-delivered' } };

      const confirmationCode = drawUnusedCode(bookings, this.#codeAlphabet);
      if (!confirmationCode) return { value: bookings, result: { outcome: 'no-code-left' } };

      const now = this.#now();
      const replaced: Replaced = { replacedAt: now, deliveryId: booking.deliveryId };
      const changed: Booking = {
        ...booking,
        ...newConfirmation(confirmationCode, contact, now),
        contactChangedAt: now,
      };
      return {
        value: { ...bookings, [booking.confirmationCode]: replaced, [confirmationCode]: changed },
        result: { outcome: 'changed', booking: changed },
      };
    });
  }

  /**
   * Picks up to `limit` deliveries that are due and records an attempt for each, with the time of the next one.
   *
   * This is saved before anything is sent, and it is the only rule behind retries. If no acknowledgement arrives
   * in time, for whatever reason, the delivery is simply due again. That includes a crash of this server.
   *
   * Deliveries with the fewest attempts go first, so the ones that are never acknowledged cannot hold up new bookings.
   */
  startDueAttempts(limit: number): Promise<Booking[]> {
    return this.#file.update((bookings) => {
      const now = this.#now();
      const started = current(bookings)
        .filter((booking) => !isDelivered(booking) && booking.nextAttemptAt <= now)
        .sort((a, b) => a.attempts - b.attempts || a.nextAttemptAt - b.nextAttemptAt)
        .slice(0, limit)
        .map((booking) => {
          const attempts = booking.attempts + 1;
          const nextAttemptAt = now + waitAfterAttempt(attempts, this.#timings);
          return { ...booking, attempts, nextAttemptAt };
        });
      return { value: withChanges(bookings, started), result: started };
    });
  }

  /**
   * Marks a delivery as delivered. Repeated and late acknowledgements are fine, and one for a replaced confirmation
   * changes nothing. Resolves with whether the delivery exists.
   */
  acknowledge(deliveryId: string): Promise<boolean> {
    return this.#file.update((bookings) => {
      const entry = Object.values(bookings).find((candidate) => candidate.deliveryId === deliveryId);
      if (!entry) return { value: bookings, result: false };
      if (!isCurrent(entry) || isDelivered(entry)) return { value: bookings, result: true };

      const delivered = { ...entry, deliveredAt: this.#now() };
      return { value: { ...bookings, [entry.confirmationCode]: delivered }, result: true };
    });
  }

  async findByCode(confirmationCode: string): Promise<Booking | undefined> {
    const entry = (await this.#file.read())[confirmationCode];
    return entry && isCurrent(entry) ? entry : undefined;
  }

  async findByReservation(reservationId: string): Promise<Booking | undefined> {
    return (await this.all()).find((booking) => booking.reservationId === reservationId);
  }

  async all(): Promise<Booking[]> {
    return current(await this.#file.read());
  }
}

/** Everything about a booking that starts over when its contact changes. */
function newConfirmation(confirmationCode: string, contact: string, now: number) {
  return { confirmationCode, contact, deliveryId: randomUUID(), attempts: 0, nextAttemptAt: now, deliveredAt: null };
}

function isCurrent(entry: Booking | Replaced): entry is Booking {
  return !('replacedAt' in entry);
}

/** Every booking once, without what is left of replaced confirmations. */
function current(bookings: BookingsByCode): Booking[] {
  return Object.values(bookings).filter(isCurrent);
}

/** Returns the very same bookings if none changed, so that nothing has to be saved. */
function withChanges(bookings: BookingsByCode, changed: Booking[]): BookingsByCode {
  if (changed.length === 0) return bookings;
  return { ...bookings, ...Object.fromEntries(changed.map((booking) => [booking.confirmationCode, booking])) };
}
