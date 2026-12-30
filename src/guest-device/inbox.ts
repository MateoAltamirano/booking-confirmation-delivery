import type { Confirmation } from '../shared/confirmation.ts';
import { DurableFile } from '../shared/durable-file.ts';

export type InboxEntry = Readonly<{
  guest: string;
  confirmationCode: string;
  reservationId: string;
  repeatsDropped: number;
}>;

type EntriesByDelivery = Readonly<Record<string, InboxEntry>>;

/** The confirmations that devices have received. It is saved, so restarting a device does not cause a repeat. */
export class Inbox {
  readonly #file: DurableFile<EntriesByDelivery>;

  private constructor(file: DurableFile<EntriesByDelivery>) {
    this.#file = file;
  }

  static async open(path: string): Promise<Inbox> {
    return new Inbox(await DurableFile.open<EntriesByDelivery>(path, {}));
  }

  /** Saves a new confirmation, or counts a repeat. Resolves with whether it is new and should be shown. */
  receive({ deliveryId, guest, confirmationCode, reservationId }: Confirmation): Promise<boolean> {
    return this.#file.update((entries) => {
      const known = entries[deliveryId];
      const entry = known
        ? { ...known, repeatsDropped: known.repeatsDropped + 1 }
        : { guest, confirmationCode, reservationId, repeatsDropped: 0 };
      return { value: { ...entries, [deliveryId]: entry }, result: !known };
    });
  }

  async entriesFor(guest: string): Promise<InboxEntry[]> {
    return Object.values(await this.#file.read()).filter((entry) => entry.guest === guest);
  }
}
