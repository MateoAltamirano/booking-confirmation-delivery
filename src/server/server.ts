import type { FastifyInstance } from 'fastify';
import { Bookings } from './bookings.ts';
import type { Channel } from './channel.ts';
import { Dispatcher } from './dispatcher.ts';
import { createHttpInterface, type LogDestination } from './http.ts';
import type { RetryTimings } from './retry-wait.ts';

export type ServerOptions = Readonly<{
  dataFile: string;
  channel: Channel;
  timings: RetryTimings & Readonly<{ overdueAfterMs: number }>;
  lookupsPerMinute: number;
  now?: () => number;
  logTo?: LogDestination;
  codeAlphabet?: string;
}>;

export type Server = Readonly<{ app: FastifyInstance; dispatcher: Dispatcher }>;

/** Puts the server together. The caller decides when it starts listening and delivering. */
export async function createServer(options: ServerOptions): Promise<Server> {
  const { dataFile, channel, timings, lookupsPerMinute, now = Date.now, logTo, codeAlphabet } = options;
  const bookings = await Bookings.open(dataFile, codeAlphabet);
  const { overdueAfterMs } = timings;
  const app = await createHttpInterface({ bookings, now, overdueAfterMs, lookupsPerMinute, logTo });
  const dispatcher = new Dispatcher({ bookings, channel, timings, now, log: app.log });
  app.addHook('onClose', () => dispatcher.stop());
  return { app, dispatcher };
}
