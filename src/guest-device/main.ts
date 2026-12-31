import { createGuestDevices } from './app.ts';

const {
  PORT = '4000',
  MESSAGES_FILE = 'data/guest-devices.json',
  SERVER_URL = 'http://localhost:3000',
} = process.env;

const app = await createGuestDevices({
  messagesFile: MESSAGES_FILE,
  serverUrl: SERVER_URL,
  print: console.log,
});
const address = await app.listen({ host: 'localhost', port: Number(PORT) });
console.log(`Simulated providers and guest devices are listening on ${address}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close());
