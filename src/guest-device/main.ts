import { createGuestDevices } from './app.ts';

const {
  PORT = '4000',
  INBOX_FILE = 'data/guest-devices.json',
  ACKNOWLEDGEMENTS_URL = 'http://localhost:3000/acknowledgements',
} = process.env;

const app = await createGuestDevices({
  inboxFile: INBOX_FILE,
  acknowledgementsUrl: ACKNOWLEDGEMENTS_URL,
  print: console.log,
});
const address = await app.listen({ host: 'localhost', port: Number(PORT) });
console.log(`Simulated guest devices are listening on ${address}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close());
