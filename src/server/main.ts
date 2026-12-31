import { byContact, WebhookChannel } from './channel.ts';
import { readConfig } from './config.ts';
import { createServer } from './server.ts';

const config = readConfig(process.env);
const { host, port, dataFile, smsUrl, emailUrl, pushTimeoutMs, lookupsPerMinute, stopWithinMs, timings } = config;

const { app, dispatcher, stop } = await createServer({
  dataFile,
  channel: byContact({
    sms: new WebhookChannel(smsUrl, pushTimeoutMs),
    email: new WebhookChannel(emailUrl, pushTimeoutMs),
  }),
  timings,
  lookupsPerMinute,
  logTo: process.stdout,
});

await app.listen({ host, port });
dispatcher.start(); // also picks up whatever was pending when the server last stopped

// `on` and not `once`: with `npm start`, Ctrl+C arrives twice, and the second one would end the process at once.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    // A client that never finishes its request must not keep us alive. Exiting is always safe: see DurableFile.
    setTimeout(() => process.exit(), stopWithinMs).unref();
    void stop();
  });
}
