import { STATUS_CODES } from 'node:http';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { type Booking, type Bookings, isDelivered, isOverdue } from './bookings.ts';
import { normalizeCode } from './confirmation-code.ts';
import { maskContact } from './contact.ts';

export type LogDestination = Readonly<{ write(line: string): void }>;

export type HttpOptions = Readonly<{
  bookings: Bookings;
  now: () => number;
  overdueAfterMs: number;
  lookupsPerMinute: number;
  logTo?: LogDestination | undefined;
}>;

const emailAddress = { type: 'string', format: 'email', maxLength: 254 };
const phoneNumber = { type: 'string', pattern: '^\\+[1-9]\\d{6,14}$' }; // international, so each number has one spelling
const contact = { anyOf: [emailAddress, phoneNumber] };

const bookingRequest = {
  type: 'object',
  required: ['reservationId', 'guest'],
  properties: {
    reservationId: { type: 'string', pattern: '^\\S{1,100}$' },
    guest: contact,
  },
};

const contactChange = {
  type: 'object',
  required: ['guest'],
  properties: { guest: contact },
};

const acknowledgement = {
  type: 'object',
  required: ['deliveryId'],
  properties: { deliveryId: { type: 'string' } },
};

const NOT_BOOKED = 'This reservation has not been booked.';
const NO_CODE_LEFT = 'No confirmation code is free. Try again later.';

/** Translates between HTTP and the bookings. It holds no rules about delivery. */
export async function createHttpInterface(options: HttpOptions): Promise<FastifyInstance> {
  const { bookings, now, overdueAfterMs, lookupsPerMinute, logTo } = options;
  const app = Fastify({
    logger: logTo ? { stream: logTo, serializers: { req: withoutUrl } } : false,
    ajv: { customOptions: { coerceTypes: false } }, // 123 is not "123"
    exposeHeadRoutes: false, // HEAD would get its own limit, and so a second chance to guess codes
  });
  await app.register(rateLimit, { global: false });

  // Codes are looked up at the top level (`GET /a2b34`), so a route such as `/stats` would hide a booking.
  app.addHook('onRoute', ({ url }) => {
    if (normalizeCode(url.slice(1))) throw new Error(`The route ${url} would hide the booking with that code.`);
  });

  app.post<{ Body: { reservationId: string; guest: string } }>(
    '/bookings',
    { schema: { body: bookingRequest } },
    async (request, reply) => {
      const { reservationId, guest } = request.body;
      const result = await bookings.book(reservationId, guest.toLowerCase());
      switch (result.outcome) {
        case 'created':
          return reply.code(201).send(status(result.booking));
        case 'already-booked':
          return status(result.booking);
        case 'different-contact':
          return fail(reply, 409, 'This reservation is already booked with a different contact.');
        case 'no-code-left':
          return fail(reply, 503, NO_CODE_LEFT);
      }
    },
  );

  // Whoever can call this can redirect a guest's code. Like the other booking routes, it is for internal systems only.
  app.patch<{ Params: { reservationId: string }; Body: { guest: string } }>(
    '/bookings/:reservationId',
    { schema: { body: contactChange } },
    async (request, reply) => {
      const result = await bookings.changeContact(request.params.reservationId, request.body.guest.toLowerCase());
      switch (result.outcome) {
        case 'changed':
        case 'same-contact':
          return status(result.booking);
        case 'not-booked':
          return fail(reply, 404, NOT_BOOKED);
        case 'already-delivered':
          return fail(reply, 409, 'The confirmation is already delivered, so its contact can no longer change.');
        case 'no-code-left':
          return fail(reply, 503, NO_CODE_LEFT);
      }
    },
  );

  app.post<{ Body: { deliveryId: string } }>(
    '/acknowledgements',
    { schema: { body: acknowledgement } },
    async (request, reply) => {
      const isKnown = await bookings.acknowledge(request.body.deliveryId);
      return isKnown ? reply.code(204).send() : fail(reply, 404, 'There is no such delivery.');
    },
  );

  app.get<{ Params: { code: string } }>(
    '/:code',
    { config: { rateLimit: { max: lookupsPerMinute, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const code = normalizeCode(request.params.code);
      const booking = code && (await bookings.findByCode(code));
      if (!booking) return fail(reply, 404, 'No booking has this confirmation code.');
      return details(booking);
    },
  );

  // For support staff: did the guest get it? Deliberately without the code.
  app.get<{ Params: { reservationId: string } }>('/bookings/:reservationId', async (request, reply) => {
    const booking = await bookings.findByReservation(request.params.reservationId);
    if (!booking) return fail(reply, 404, NOT_BOOKED);
    return {
      ...details(booking),
      contactChangedAt: booking.contactChangedAt === undefined ? null : toIso(booking.contactChangedAt),
      overdue: isOverdue(booking, now(), overdueAfterMs),
      attempts: booking.attempts,
      nextAttemptAt: isDelivered(booking) ? null : toIso(booking.nextAttemptAt),
      deliveredAt: booking.deliveredAt === null ? null : toIso(booking.deliveredAt),
    };
  });

  app.get('/metrics', async (_request, reply) => {
    const all = await bookings.all();
    const delivered = all.filter(isDelivered).length;
    const overdue = all.filter((booking) => isOverdue(booking, now(), overdueAfterMs)).length;
    return reply
      .type('text/plain; version=0.0.4')
      .send(
        gauge('confirmations_pending', 'Not acknowledged yet, including overdue ones.', all.length - delivered) +
          gauge('confirmations_overdue', 'Pending for so long that a person should step in.', overdue) +
          gauge('confirmations_delivered', 'Acknowledged by the guest device.', delivered),
      );
  });

  app.get('/healthz', async () => ({ status: 'ok' }));

  // Fastify's own handler would log the URL, which can contain a code.
  app.setNotFoundHandler((_request, reply) => fail(reply, 404, 'There is nothing at this address.'));

  app.setErrorHandler<Error & { statusCode?: number }>((error, request, reply) => {
    const isCallersMistake = error.statusCode !== undefined && error.statusCode < 500;
    if (isCallersMistake) return reply.send(error);

    request.log.error({ err: error }, 'request failed');
    return fail(reply, 500, 'Something went wrong on our side. Try again later.');
  });

  return app;
}

/** Logs the route instead of the URL, because the URL of a lookup contains the code. */
function withoutUrl(request: FastifyRequest) {
  return { method: request.method, route: request.routeOptions?.url };
}

function status(booking: Booking) {
  return {
    reservationId: booking.reservationId,
    deliveryStatus: isDelivered(booking) ? 'delivered' : 'pending',
  };
}

function details(booking: Booking) {
  return { ...status(booking), guest: maskContact(booking.contact), createdAt: toIso(booking.createdAt) };
}

function toIso(time: number): string {
  return new Date(time).toISOString();
}

/** One number in the text format that Prometheus reads. */
function gauge(name: string, help: string, value: number): string {
  return `# HELP ${name} ${help}\n# TYPE ${name} gauge\n${name} ${value}\n`;
}

function fail(reply: FastifyReply, statusCode: number, message: string): FastifyReply {
  return reply.code(statusCode).send({ statusCode, error: STATUS_CODES[statusCode], message });
}
