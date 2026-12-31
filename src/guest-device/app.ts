import Fastify, { type FastifyInstance } from 'fastify';
import type { Confirmation } from '../shared/confirmation.ts';
import { Inbox } from './inbox.ts';

const MODES = ['online', 'offline', 'losing-acknowledgements'] as const;
type Mode = (typeof MODES)[number];

const PROVIDERS = [
  { path: '/sms', contact: '^\\+\\d+$' },
  { path: '/emails', contact: '@' },
];

export type GuestDevicesOptions = Readonly<{
  inboxFile: string;
  serverUrl: string;
  print: (line: string) => void;
}>;

/**
 * Simulates an SMS and an email provider, together with the phones and inboxes of all guests. Each of these
 * devices can be switched between working, being offline and losing the acknowledgements of its provider.
 */
export async function createGuestDevices({ inboxFile, serverUrl, print }: GuestDevicesOptions): Promise<FastifyInstance> {
  const inbox = await Inbox.open(inboxFile);
  const modes = new Map<string, Mode>();
  const modeOf = (guest: string) => modes.get(guest) ?? 'online'; // guests are in lower case, as the server sends them
  const app = Fastify();

  for (const { path, contact } of PROVIDERS) {
    const properties = { guest: { type: 'string', pattern: contact } };
    const schema = { body: { type: 'object', required: ['deliveryId', 'guest'], properties } };

    app.post<{ Body: Confirmation }>(path, { schema }, async (request, reply) => {
      const { guest } = request.body;

      // Saved before it is acknowledged. The other way round, a crash in between would lose it.
      const outcome = await inbox.receive(request.body, modeOf(guest) !== 'offline');
      if (outcome === 'held') {
        print(`${guest}: offline, so the provider holds the message`);
      } else {
        if (outcome === 'arrived') show(request.body);
        else print(`${guest}: repeat dropped`);
        acknowledge(request.body);
      }
      return reply.code(202).send();
    });
  }

  /** The saved message is what the guest sees. Printing only draws attention to it. */
  function show({ guest, confirmationCode, reservationId }: Confirmation): void {
    print(`${guest} gets an ${guest.includes('@') ? 'email' : 'SMS'}: your code for ${reservationId} is ${confirmationCode}`);
  }

  function acknowledge({ guest, deliveryId }: Confirmation): void {
    if (modeOf(guest) === 'losing-acknowledgements') print(`${guest}: acknowledgement lost`);
    else void tellServer('/acknowledgements', { deliveryId });
  }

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
      if (mode !== 'offline') {
        void tellServer('/reconnections', { guest });
        for (const message of await inbox.release(guest)) {
          show(message);
          acknowledge(message);
        }
      }
      return { mode };
    },
  );

  app.get<{ Params: { guest: string } }>('/devices/:guest', async (request) => {
    const guest = request.params.guest.toLowerCase();
    const messages = await inbox.messagesFor(guest);
    const received = messages.filter((message) => message.hasArrived);
    return { mode: modeOf(guest), held: messages.length - received.length, received };
  });

  return app;
}
