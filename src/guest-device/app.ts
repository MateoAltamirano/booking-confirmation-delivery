import Fastify, { type FastifyInstance } from 'fastify';
import type { Confirmation } from '../shared/confirmation.ts';
import { Inbox } from './inbox.ts';

const MODES = ['online', 'offline', 'losing-acknowledgements'] as const;
type Mode = (typeof MODES)[number];

export type GuestDevicesOptions = Readonly<{
  inboxFile: string;
  serverUrl: string;
  print: (line: string) => void;
}>;

/**
 * Simulates the devices of all guests, which can be switched between working, being offline and losing
 * their acknowledgements. A real device would be an app on the guest's phone.
 */
export async function createGuestDevices({ inboxFile, serverUrl, print }: GuestDevicesOptions): Promise<FastifyInstance> {
  const inbox = await Inbox.open(inboxFile);
  const modes = new Map<string, Mode>();
  const modeOf = (guest: string) => modes.get(guest) ?? 'online'; // guests are in lower case, as the server sends them
  const app = Fastify();

  app.post<{ Body: Confirmation }>('/confirmations', async (request, reply) => {
    const { guest, confirmationCode, reservationId, deliveryId } = request.body;
    if (modeOf(guest) === 'offline') {
      request.raw.socket.destroy(); // no answer at all, as if the device were unreachable
      return reply.hijack();
    }

    // Saved before it is acknowledged. The other way round, a crash in between would lose it.
    // The saved inbox is what the guest sees. Printing only draws attention to it.
    const isNew = await inbox.receive(request.body);
    print(isNew ? `${guest} sees: your code for ${reservationId} is ${confirmationCode}` : `${guest}: repeat dropped`);

    if (modeOf(guest) === 'losing-acknowledgements') print(`${guest}: acknowledgement lost`);
    else void tellServer('/acknowledgements', { deliveryId });
    return reply.code(202).send();
  });

  /** Nothing is lost if this fails, because the server tries again until it gets an acknowledgement. */
  async function tellServer(path: string, message: object): Promise<void> {
    await fetch(new URL(path, serverUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
    }).catch((error) => print(`could not reach the server: ${error}`));
  }

  app.put<{ Params: { guest: string }; Body: { mode: Mode } }>(
    '/devices/:guest',
    { schema: { body: { type: 'object', required: ['mode'], properties: { mode: { enum: MODES } } } } },
    async (request) => {
      const guest = request.params.guest.toLowerCase();
      const { mode } = request.body;
      modes.set(guest, mode);
      print(`${guest} is now ${mode}`);
      if (mode !== 'offline') void tellServer('/reconnections', { guest });
      return { mode };
    },
  );

  app.get<{ Params: { guest: string } }>('/devices/:guest', async (request) => {
    const guest = request.params.guest.toLowerCase();
    return { mode: modeOf(guest), received: await inbox.entriesFor(guest) };
  });

  return app;
}
