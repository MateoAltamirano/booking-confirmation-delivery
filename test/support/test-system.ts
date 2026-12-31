import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { ProviderMessages } from '../../src/guest-device/provider-messages.ts';
import { createServer, type Server, type ServerOptions } from '../../src/server/server.ts';
import { temporaryDirectory } from './temporary-directory.ts';
import { TestGuestDevices } from './test-guest-devices.ts';

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;

const DEFAULTS = {
  timings: { firstWaitMs: 5 * SECOND, maxWaitMs: MINUTE, overdueAfterMs: 10 * MINUTE },
  lookupsPerMinute: 1_000,
};

/**
 * The real server, reached through its HTTP interface and saving to a real file.
 * Only the clock, the provider and the guest devices are simulated.
 */
export class TestSystem {
  readonly directory: string;
  readonly devices: TestGuestDevices;
  readonly logs: string[] = [];
  #server!: Server;
  #now = Date.parse('2026-01-01T12:00:00.000Z');
  readonly #options: ServerOptions;

  static async start(t: TestContext, options: Partial<ServerOptions> = {}): Promise<TestSystem> {
    let system: TestSystem | undefined;
    t.after(() => system?.shutDown()); // registered first, so that nothing is still being saved when the directory goes

    const directory = await temporaryDirectory(t);
    const devices = new TestGuestDevices(await ProviderMessages.open(join(directory, 'messages.json')));
    system = new TestSystem(directory, devices, options);
    await system.restart();
    return system;
  }

  private constructor(directory: string, devices: TestGuestDevices, options: Partial<ServerOptions>) {
    this.directory = directory;
    this.devices = devices;
    devices.acknowledge = (deliveryId) => this.acknowledge(deliveryId);
    this.#options = {
      ...DEFAULTS,
      dataFile: join(directory, 'server', 'bookings.json'),
      channel: devices,
      now: () => this.#now,
      logTo: { write: (line) => this.logs.push(line) },
      ...options,
    };
  }

  /** Starts a new server from the data file. The old one gets no chance to clean up, as in a crash. */
  async restart(): Promise<void> {
    this.#server = await createServer(this.#options);
  }

  /** Stops the server the way a deployment does. */
  shutDown(): Promise<void> {
    return this.#server.stop();
  }

  get dispatcher() {
    return this.#server.dispatcher;
  }

  addRoute(url: string): void {
    this.#server.app.get(url, () => '');
  }

  /** Lets time pass. */
  wait(milliseconds: number): void {
    this.#now += milliseconds;
  }

  /** Lets time pass, then makes the attempts that have become due. */
  async pass(milliseconds: number): Promise<void> {
    this.wait(milliseconds);
    await this.dispatcher.deliverDue();
  }

  get(url: string) {
    return this.#server.app.inject({ method: 'GET', url });
  }

  head(url: string) {
    return this.#server.app.inject({ method: 'HEAD', url });
  }

  post(url: string, payload: object) {
    return this.#server.app.inject({ method: 'POST', url, payload });
  }

  book(reservationId: string, guest: string) {
    return this.post('/bookings', { reservationId, guest });
  }

  changeContact(reservationId: string, guest: string) {
    return this.#server.app.inject({ method: 'PATCH', url: `/bookings/${reservationId}`, payload: { guest } });
  }

  acknowledge(deliveryId: string) {
    return this.post('/acknowledgements', { deliveryId });
  }
}
