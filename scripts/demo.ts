/**
 * Plays the whole story with real processes: an offline device, a killed server and lost acknowledgements.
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

const GUEST = 'ana@example.com';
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

  step(1, "Ana's device is offline when the booking system books reservation R123");
  await setMode('offline');
  const booked = await request('POST', `${serverUrl}/bookings`, { reservationId: 'R123', guest: GUEST });
  check('the booking is accepted', booked.status === 201);

  step(2, 'The server keeps trying');
  const { attempts } = await until('several attempts', async () => {
    const delivery = await deliveryStatus();
    return delivery.attempts >= 3 && delivery;
  });
  check(`after ${attempts} attempts, the delivery is still pending`, (await deliveryStatus()).deliveryStatus === 'pending');
  check("nothing has reached Ana's device", (await received()).length === 0);

  step(3, 'The server is killed without warning (kill -9) and started again');
  server.kill('SIGKILL');
  await once(server, 'exit');
  server = await startServer();
  check('the booking is still there, and so are its attempts', (await deliveryStatus()).attempts >= attempts);

  step(4, "Ana's device is back online and tells the server, but its acknowledgements get lost");
  const nextAttemptAt = await until('a wait that is worth skipping', async () => {
    const dueAt = Date.parse((await deliveryStatus()).nextAttemptAt);
    return dueAt > Date.now() + 1_500 && dueAt;
  });
  await setMode('losing-acknowledgements');
  const { confirmationCode: code } = await until('the confirmation', async () => (await received())[0]);
  const secondsEarly = (nextAttemptAt - Date.now()) / 1_000;
  console.log(`   Ana sees: your code is ${styleText('bold', code)}`);
  check(`the server did not wait for the next due time, ${secondsEarly.toFixed(1)} seconds later`, secondsEarly > 0);
  await until('a repeat', async () => (await received())[0]!.repeatsDropped > 0);
  check('it could not know that the confirmation arrived, so it sent it again', (await deliveryStatus()).deliveryStatus === 'pending');
  check('the device dropped the repeat, so Ana saw it once', (await received()).length === 1);
  check('the code was not in the reply to the booking system', !booked.text.includes(code));

  step(5, 'The acknowledgements get through');
  await setMode('online');
  const delivered = await until('the delivery', async () => {
    const delivery = await deliveryStatus();
    return delivery.deliveryStatus === 'delivered' && delivery;
  });
  check(`delivered after ${delivered.attempts} attempts`, delivered.attempts > attempts);

  step(6, 'Ana looks up the booking with the code');
  const found = await request('GET', `${serverUrl}/${code}`);
  check('it leads to reservation R123', found.json.reservationId === 'R123');
  check('without revealing the full email address', !found.text.includes(GUEST));

  step(7, 'The booking system sends the same request again');
  const repeated = await request('POST', `${serverUrl}/bookings`, { reservationId: 'R123', guest: GUEST });
  check('it gets the same booking', repeated.status === 200);
  await sleep(4_000); // more than the longest wait
  check('no attempts follow, and Ana gets nothing new', (await deliveryStatus()).attempts === delivered.attempts && (await received()).length === 1);

  console.log(styleText('green', `\nEverything held: ${delivered.attempts} attempts, 1 confirmation received.`));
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
  return start('guest-devices', 'src/guest-device/main.ts', `${devicesUrl}/devices/${GUEST}`, {
    PORT: new URL(devicesUrl).port,
    INBOX_FILE: join(directory, 'guest-devices.json'),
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
  return (await response.json()) as { deliveryStatus: string; attempts: number; nextAttemptAt: string };
}

async function received() {
  const { received } = await (await fetch(`${devicesUrl}/devices/${GUEST}`)).json();
  return received as { confirmationCode: string; repeatsDropped: number }[];
}

async function setMode(mode: string): Promise<void> {
  const headers = { 'content-type': 'application/json' };
  await fetch(`${devicesUrl}/devices/${GUEST}`, { method: 'PUT', headers, body: JSON.stringify({ mode }) });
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
