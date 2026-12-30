import { randomUUID } from 'node:crypto';
import { DurableFile } from '../shared/durable-file.ts';
import { drawUnusedCode } from './confirmation-code.ts';

export type Booking = Readonly<{
  confirmationCode: string;
  reservationId: string;
  contact: string;
  createdAt: number;
  /** Random and secret: knowing it is what allows a device to acknowledge this delivery. */
  deliveryId: string;
  attempts: number;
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

export type BookResult =
  | { outcome: 'created' | 'already-booked'; booking: Booking }
  | { outcome: 'different-contact' }
  | { outcome: 'no-code-left' };

/**
 * All bookings and the rules that protect them.
 *
 * Every rule checks and changes the bookings inside a single update of the file. Updates run one at a time,
 * so two requests can never act on the same outdated picture.
 */
export class Bookings {
  readonly #file: DurableFile<BookingsByCode>;
  readonly #codeAlphabet: string | undefined;

  private constructor(file: DurableFile<BookingsByCode>, codeAlphabet?: string) {
    this.#file = file;
    this.#codeAlphabet = codeAlphabet;
  }

  /** `codeAlphabet` lets tests use so few codes that they run into each other. */
  static async open(path: string, codeAlphabet?: string): Promise<Bookings> {
    return new Bookings(await DurableFile.open<BookingsByCode>(path, {}), codeAlphabet);
  }

  /** Books a reservation once. Asking again returns the same booking, so callers can safely retry. */
  book(reservationId: string, contact: string, now: number): Promise<BookResult> {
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

      const booking: Booking = {
        confirmationCode,
        reservationId,
        contact,
        createdAt: now,
        deliveryId: randomUUID(),
        attempts: 0,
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
   */
  startDueAttempts(now: number, limit: number, waitAfterAttempt: (attempt: number) => number): Promise<Booking[]> {
    return this.#file.update((bookings) => {
      const started = Object.values(bookings)
        .filter((booking) => !isDelivered(booking) && booking.nextAttemptAt <= now)
        .sort((a, b) => a.nextAttemptAt - b.nextAttemptAt)
        .slice(0, limit)
        .map((booking) => {
          const attempts = booking.attempts + 1;
          return { ...booking, attempts, nextAttemptAt: now + waitAfterAttempt(attempts) };
        });
      if (started.length === 0) return { value: bookings, result: [] };

      const changed = Object.fromEntries(started.map((booking) => [booking.confirmationCode, booking]));
      return { value: { ...bookings, ...changed }, result: started };
    });
  }

  /** Marks a delivery as delivered. Repeated and late acknowledgements are fine. Resolves with whether it exists. */
  acknowledge(deliveryId: string, now: number): Promise<boolean> {
    return this.#file.update((bookings) => {
      const booking = Object.values(bookings).find((candidate) => candidate.deliveryId === deliveryId);
      if (!booking) return { value: bookings, result: false };
      if (isDelivered(booking)) return { value: bookings, result: true };

      const delivered = { ...booking, deliveredAt: now };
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
