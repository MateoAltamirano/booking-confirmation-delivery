import { WebhookChannel } from './channel.ts';
import { readConfig } from './config.ts';
import { createServer } from './server.ts';

const { host, port, dataFile, guestDeviceUrl, pushTimeoutMs, lookupsPerMinute, timings } = readConfig(process.env);

const { app, dispatcher } = await createServer({
  dataFile,
  channel: new WebhookChannel(guestDeviceUrl, pushTimeoutMs),
  timings,
  lookupsPerMinute,
  logTo: process.stdout,
});

await app.listen({ host, port });
dispatcher.start(); // also picks up whatever was pending when the server last stopped

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close());
