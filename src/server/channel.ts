import type { Confirmation } from '../shared/confirmation.ts';
import { channelOf } from './contact.ts';

/** How confirmations leave the server. */
export interface Channel {
  /**
   * Hands a confirmation over, or rejects if it could not.
   * Success does not mean the guest received it. Only an acknowledgement means that.
   */
  push(confirmation: Confirmation): Promise<void>;
}

/** Hands confirmations to a messaging provider over HTTP. */
export class WebhookChannel implements Channel {
  readonly #url: string;
  readonly #timeoutMs: number;

  constructor(url: string, timeoutMs: number) {
    this.#url = url;
    this.#timeoutMs = timeoutMs;
  }

  async push(confirmation: Confirmation): Promise<void> {
    const response = await fetch(this.#url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(confirmation),
      signal: AbortSignal.timeout(this.#timeoutMs),
      redirect: 'error', // the code must not go to an address we did not choose
    });
    await response.body?.cancel(); // we only need the status, and this frees the connection
    if (!response.ok) throw new Error(`the provider answered ${response.status}`);
  }
}

/** Sends each confirmation by SMS or by email, depending on its contact. */
export function byContact(channels: Readonly<Record<'sms' | 'email', Channel>>): Channel {
  return { push: (confirmation) => channels[channelOf(confirmation.guest)].push(confirmation) };
}
