import { STATUS_CODES } from 'node:http';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { Booking, Bookings } from './bookings.ts';
import { normalizeCode } from './confirmation-code.ts';
import { maskContact } from './contact.ts';

export type LogDestination = Readonly<{ write(line: string): void }>;

export type HttpOptions = Readonly<{
  bookings: Bookings;
  now: () => number;
  lookupsPerMinute: number;
  logTo?: LogDestination | undefined;
}>;

const bookingRequest = {
  type: 'object',
  required: ['reservationId', 'guest'],
  properties: {
    reservationId: { type: 'string', pattern: '^\\S{1,100}$' },
    guest: { type: 'string', format: 'email', maxLength: 254 },
  },
};

const acknowledgement = {
  type: 'object',
  required: ['deliveryId'],
  properties: { deliveryId: { type: 'string' } },
};

/**
 * Translates between HTTP and the bookings. It holds no rules about codes or delivery.
 *
 * Codes are looked up at the top level (`GET /a2b34`), so no other top-level route may be five letters or digits.
 * A route such as `/stats` would hide the booking whose code is "stats".
 */
export async function createHttpInterface(options: HttpOptions): Promise<FastifyInstance> {
  const { bookings, now, lookupsPerMinute, logTo } = options;
  const app = Fastify({
    logger: logTo ? { stream: logTo, serializers: { req: withoutUrl } } : false,
    ajv: { customOptions: { coerceTypes: false } }, // 123 is not "123"
  });
  await app.register(rateLimit, { global: false });

  app.post<{ Body: { reservationId: string; guest: string } }>(
    '/bookings',
    { schema: { body: bookingRequest } },
    async (request, reply) => {
      const { reservationId, guest } = request.body;
      const result = await bookings.book(reservationId, guest.toLowerCase(), now());
      switch (result.outcome) {
        case 'created':
          return reply.code(201).send(status(result.booking));
        case 'already-booked':
          return status(result.booking);
        case 'different-contact':
          return fail(reply, 409, 'This reservation is already booked with a different contact.');
        case 'no-code-left':
          return fail(reply, 503, 'No confirmation code is free. Try again later.');
      }
    },
  );

  app.post<{ Body: { deliveryId: string } }>(
    '/acknowledgements',
    { schema: { body: acknowledgement } },
    async (request, reply) => {
      const isKnown = await bookings.acknowledge(request.body.deliveryId, now());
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
      return {
        ...status(booking),
        guest: maskContact(booking.contact),
        createdAt: new Date(booking.createdAt).toISOString(),
      };
    },
  );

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
    deliveryStatus: booking.deliveredAt === null ? 'pending' : 'delivered',
  };
}

function fail(reply: FastifyReply, statusCode: number, message: string): FastifyReply {
  return reply.code(statusCode).send({ statusCode, error: STATUS_CODES[statusCode], message });
}
