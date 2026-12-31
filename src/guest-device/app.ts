import Fastify, { type FastifyInstance } from 'fastify';
import type { Confirmation } from '../shared/confirmation.ts';
import { ProviderMessages } from './provider-messages.ts';

const MODES = ['online', 'offline', 'losing-acknowledgements'] as const;
type Mode = (typeof MODES)[number];

const PROVIDERS = [
  { path: '/sms', contact: '^\\+\\d+$' },
  { path: '/emails', contact: '@' },
];

export type GuestDevicesOptions = Readonly<{
  messagesFile: string;
  serverUrl: string;
  print: (line: string) => void;
}>;

/**
 * Simulates an SMS and an email provider, together with the phones and inboxes of all guests. Each of these
 * devices can be switched between working, being offline and losing the acknowledgements of its provider.
 */
export async function createGuestDevices(options: GuestDevicesOptions): Promise<FastifyInstance> {
  const { messagesFile, serverUrl, print } = options;
  const messages = await ProviderMessages.open(messagesFile);
  const modes = new Map<string, Mode>();
  const modeOf = (guest: string) => modes.get(guest) ?? 'online'; // guests are in lower case, as the server sends them
  const app = Fastify();

  for (const { path, contact } of PROVIDERS) {
    const properties = { guest: { type: 'string', pattern: contact } };
    const schema = { body: { type: 'object', required: ['deliveryId', 'guest'], properties } };

    app.post<{ Body: Confirmation }>(path, { schema }, async (request, reply) => {
      const { guest } = request.body;

      // Saved before it is acknowledged. The other way round, a crash in between would lose it.
      const outcome = await messages.receive(request.body, modeOf(guest) !== 'offline');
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
  function show({ guest, confirmationCode, reservationId, replacesEarlierCode }: Confirmation): void {
    const kind = guest.includes('@') ? 'email' : 'SMS';
    const note = replacesEarlierCode ? '. Any other code for this booking no longer works' : '';
    print(`${guest} gets an ${kind}: your code for ${reservationId} is ${confirmationCode}${note}`);
  }

  /** Nothing is lost if this fails, because the server tries again until it gets an acknowledgement. */
  function acknowledge({ guest, deliveryId }: Confirmation): void {
    if (modeOf(guest) === 'losing-acknowledgements') return print(`${guest}: acknowledgement lost`);
    fetch(new URL('/acknowledgements', serverUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deliveryId }),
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
        for (const message of await messages.release(guest)) {
          show(message);
          acknowledge(message);
        }
      }
      return { mode };
    },
  );

  app.get<{ Params: { guest: string } }>('/devices/:guest', async (request) => {
    const guest = request.params.guest.toLowerCase();
    const accepted = await messages.messagesFor(guest);
    const received = accepted.filter((message) => !message.isHeld);
    return { mode: modeOf(guest), held: accepted.length - received.length, received };
  });

  return app;
}
