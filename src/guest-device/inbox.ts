import type { Confirmation } from '../shared/confirmation.ts';
import { DurableFile } from '../shared/durable-file.ts';

export type Message = Confirmation &
  Readonly<{
    /** False while the provider holds the message for a device that is offline. */
    hasArrived: boolean;
    repeatsDropped: number;
  }>;

/** `repeat` means that the message had already arrived earlier. */
export type Outcome = 'arrived' | 'held' | 'repeat';

type MessagesByDelivery = Readonly<Record<string, Message>>;

/**
 * Every message that the providers have accepted, one for each delivery ID.
 * It is saved, so restarting a provider does not cause a repeat or lose a message that it holds.
 */
export class Inbox {
  readonly #file: DurableFile<MessagesByDelivery>;

  private constructor(file: DurableFile<MessagesByDelivery>) {
    this.#file = file;
  }

  static async open(path: string): Promise<Inbox> {
    return new Inbox(await DurableFile.open<MessagesByDelivery>(path, {}));
  }

  /** Saves a new message, or counts a repeat. A device that is offline gets it once it is released. */
  receive(confirmation: Confirmation, isOnline = true): Promise<Outcome> {
    return this.#file.update<Outcome>((messages) => {
      const known = messages[confirmation.deliveryId];
      const outcome = known?.hasArrived ? 'repeat' : isOnline ? 'arrived' : 'held';
      const message = {
        ...confirmation,
        hasArrived: outcome !== 'held',
        repeatsDropped: known ? known.repeatsDropped + 1 : 0,
      };
      return { value: { ...messages, [confirmation.deliveryId]: message }, result: outcome };
    });
  }

  /** Delivers everything that was held for a guest, and resolves with it. */
  release(guest: string): Promise<Message[]> {
    return this.#file.update((messages) => {
      const released = Object.values(messages)
        .filter((message) => message.guest === guest && !message.hasArrived)
        .map((message) => ({ ...message, hasArrived: true }));
      const changes = Object.fromEntries(released.map((message) => [message.deliveryId, message]));
      return { value: { ...messages, ...changes }, result: released };
    });
  }

  async messagesFor(guest: string): Promise<Message[]> {
    return Object.values(await this.#file.read()).filter((message) => message.guest === guest);
  }
}
