/**
 * Plays the whole story with real processes: a phone that is off, a killed server, a new contact and lost
 * acknowledgements.
 * It exits with an error if a promise is broken, so CI also runs it as the end-to-end test.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { styleText } from 'node:util';

const PHONE = '+59171234567';
const EMAIL = 'ana@example.com';
const directory = await mkdtemp(join(tmpdir(), 'booking-demo-'));
const serverUrl = `http://localhost:${await freePort()}`;
const devicesUrl = `http://localhost:${await freePort()}`;
const running = new Set<ChildProcess>();

try {
  await playStory();
} catch (error) {
  console.error(styleText('red', `\n   ✗ ${(error as Error).message}\n`));
  console.error('Last lines of the server log:');
  console.error((await readFile(join(directory, 'server.log'), 'utf8')).split('\n').slice(-15).join('\n'));
  process.exitCode = 1;
} finally {
  for (const child of running) child.kill('SIGKILL');
  await rm(directory, { recursive: true, force: true });
}

async function playStory(): Promise<void> {
  console.log('The waits between attempts are shortened to about 1, 2 and then 3 seconds.');
  await startDevices();
  let server = await startServer();

  step(1, "Ana's phone is off when the booking system books reservation R123");
  await setMode(PHONE, 'offline');
  const booked = await request('POST', `${serverUrl}/bookings`, { reservationId: 'R123', guest: PHONE });
  check('the booking is accepted', booked.status === 201);

  step(2, 'The server keeps trying, because nobody acknowledges the SMS');
  const { attempts } = await until('several attempts', async () => {
    const delivery = await deliveryStatus();
    return delivery.attempts >= 3 && delivery;
  });
  check(`after ${attempts} attempts, the delivery is still pending`, (await deliveryStatus()).deliveryStatus === 'pending');
  const phone = await device(PHONE);
  check('the provider holds one SMS, and nothing has reached the phone', phone.held === 1 && phone.received.length === 0);

  step(3, 'The server is killed without warning (kill -9) and started again');
  server.kill('SIGKILL');
  await once(server, 'exit');
  server = await startServer();
  check('the booking is still there, and so are its attempts', (await deliveryStatus()).attempts >= attempts);

  step(4, 'Ana changes the contact to an email address, but its acknowledgements get lost');
  await setMode(EMAIL, 'losing-acknowledgements');
  const changed = await request('PATCH', `${serverUrl}/bookings/R123`, { guest: EMAIL });
  check('the change is accepted', changed.status === 200);
  const { confirmationCode: code, replacesEarlierCode } = await until('the email', async () => (await device(EMAIL)).received[0]);
  console.log(`   Ana's inbox: your code is ${styleText('bold', code)}`);
  check('the email says that any other code no longer works', replacesEarlierCode);
  await until('a repeat', async () => (await device(EMAIL)).received[0]!.repeatsDropped > 0);
  check('the server could not know that it arrived, so it sent it again', (await deliveryStatus()).deliveryStatus === 'pending');
  check('the provider dropped the repeat, so Ana got one email', (await timesShown(EMAIL)) === 1);
  check('the code was in no reply to the booking system', ![booked, changed].some(({ text }) => text.includes(code)));

  step(5, 'The old phone is switched on, and gets the SMS that the provider was holding');
  await setMode(PHONE, 'online');
  const { confirmationCode: oldCode } = await until('the SMS', async () => (await device(PHONE)).received[0]);
  console.log(`   Ana's old phone: your code is ${styleText('bold', oldCode)}`);
  await sleep(300); // enough for its acknowledgement to reach the server
  check('its acknowledgement does not count', (await deliveryStatus()).deliveryStatus === 'pending');
  check('its code no longer works', (await request('GET', `${serverUrl}/${oldCode}`)).status === 404);

  step(6, 'The acknowledgements of the email get through');
  await setMode(EMAIL, 'online');
  const delivered = await until('the delivery', async () => {
    const delivery = await deliveryStatus();
    return delivery.deliveryStatus === 'delivered' && delivery;
  });
  check(`delivered after ${delivered.attempts} attempts at the new contact`, delivered.attempts > 1);

  step(7, 'Ana looks up the booking with the new code');
  const found = await request('GET', `${serverUrl}/${code}`);
  check('it leads to reservation R123', found.json.reservationId === 'R123');
  check('without revealing the full email address', !found.text.includes(EMAIL));

  step(8, 'Once it is delivered, nothing changes any more');
  const repeated = await request('PATCH', `${serverUrl}/bookings/R123`, { guest: EMAIL });
  check('repeating the change does nothing', repeated.status === 200);
  const tooLate = await request('PATCH', `${serverUrl}/bookings/R123`, { guest: PHONE });
  check('another change comes too late', tooLate.status === 409);
  await sleep(4_000); // more than the longest wait
  check('no attempts follow', (await deliveryStatus()).attempts === delivered.attempts);
  check('Ana gets nothing new', (await timesShown(PHONE)) === 1 && (await timesShown(EMAIL)) === 1);

  console.log(styleText('green', '\nEverything held: Ana got one email, and its code is the only one that works.'));
}

function startServer(): Promise<ChildProcess> {
  return start('server', 'src/server/main.ts', `${serverUrl}/healthz`, {
    PORT: new URL(serverUrl).port,
    DATA_FILE: join(directory, 'bookings.json'),
    SMS_URL: `${devicesUrl}/sms`,
    EMAIL_URL: `${devicesUrl}/emails`,
    FIRST_WAIT_MS: '1000',
    MAX_WAIT_MS: '3000',
    PUSH_TIMEOUT_MS: '500',
  });
}

function startDevices(): Promise<ChildProcess> {
  return start('guest-devices', 'src/guest-device/main.ts', `${devicesUrl}/devices/${PHONE}`, {
    PORT: new URL(devicesUrl).port,
    MESSAGES_FILE: join(directory, 'guest-devices.json'),
    SERVER_URL: serverUrl,
  });
}

async function start(name: string, script: string, readyUrl: string, settings: Record<string, string>): Promise<ChildProcess> {
  const log = await open(join(directory, `${name}.log`), 'a');
  const child = spawn(process.execPath, [script], { env: { ...process.env, ...settings }, stdio: ['ignore', log.fd, log.fd] });
  await log.close();
  running.add(child);
  child.once('exit', () => running.delete(child));
  await until(`the ${name} to start`, () => fetch(readyUrl).then((response) => response.ok, () => false));
  return child;
}

async function request(method: string, url: string, body?: object) {
  const headers = { 'content-type': 'application/json' };
  const response = await fetch(url, body ? { method, headers, body: JSON.stringify(body) } : { method });
  const text = await response.text();
  console.log(styleText('dim', `   ${method} ${new URL(url).pathname} → ${response.status} ${text}`));
  return { status: response.status, text, json: JSON.parse(text) };
}

async function deliveryStatus() {
  const response = await fetch(`${serverUrl}/bookings/R123`);
  return (await response.json()) as { deliveryStatus: string; attempts: number };
}

async function device(contact: string) {
  const response = await fetch(`${devicesUrl}/devices/${contact}`);
  type Received = { confirmationCode: string; replacesEarlierCode: boolean; repeatsDropped: number };
  return (await response.json()) as { held: number; received: Received[] };
}

/** How often a message appeared on a device. The simulator prints a line each time. */
async function timesShown(contact: string): Promise<number> {
  const log = await readFile(join(directory, 'guest-devices.log'), 'utf8');
  return log.split('\n').filter((line) => line.startsWith(`${contact} gets an`)).length;
}

async function setMode(contact: string, mode: string): Promise<void> {
  const headers = { 'content-type': 'application/json' };
  await fetch(`${devicesUrl}/devices/${contact}`, { method: 'PUT', headers, body: JSON.stringify({ mode }) });
}

async function until<T>(what: string, attempt: () => Promise<T | false | undefined>): Promise<T> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = await attempt();
    if (result) return result;
    await sleep(50);
  }
  throw new Error(`waited 15 seconds for ${what}`);
}

function step(number: number, title: string): void {
  console.log(styleText('bold', `\n${number}. ${title}`));
}

function check(claim: string, holds: boolean): void {
  if (!holds) throw new Error(`not true: ${claim}`);
  console.log(`   ${styleText('green', '✓')} ${claim}`);
}

async function freePort(): Promise<number> {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  return port;
}
