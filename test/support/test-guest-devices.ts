import { Inbox } from '../../src/guest-device/inbox.ts';
import type { Channel } from '../../src/server/channel.ts';
import type { Confirmation } from '../../src/shared/confirmation.ts';

export type Behaviour = 'online' | 'unreachable' | 'losing-acknowledgements';

/** The provider and every guest's device, in memory. It recognises repeats with the same inbox as the simulated provider. */
export class TestGuestDevices implements Channel {
  behaviour: Behaviour = 'online';
  /** Every push the server made, whether or not it arrived. */
  readonly pushes: Confirmation[] = [];
  /** Every confirmation that appeared on a screen. */
  readonly shown: Confirmation[] = [];
  /** Set by the test system, because acknowledgements go to the server's HTTP interface. */
  acknowledge: (deliveryId: string) => Promise<unknown> = async () => {};
  readonly #inbox: Inbox;

  constructor(inbox: Inbox) {
    this.#inbox = inbox;
  }

  async push(confirmation: Confirmation): Promise<void> {
    this.pushes.push(confirmation);
    if (this.behaviour === 'unreachable') throw new Error('unreachable');

    await this.receive(confirmation);
    if (this.behaviour === 'online') await this.acknowledge(confirmation.deliveryId);
  }

  async receive(confirmation: Confirmation): Promise<void> {
    if ((await this.#inbox.receive(confirmation)) === 'arrived') this.shown.push(confirmation);
  }
}
