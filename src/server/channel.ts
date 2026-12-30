import type { Confirmation } from '../shared/confirmation.ts';

/** How confirmations leave the server. */
export interface Channel {
  /**
   * Hands a confirmation over, or rejects if it could not.
   * Success does not mean the guest received it. Only an acknowledgement means that.
   */
  push(confirmation: Confirmation): Promise<void>;
}
