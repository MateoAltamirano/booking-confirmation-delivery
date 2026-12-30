import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { join } from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { eventually } from './support/eventually.ts';
import { temporaryDirectory } from './support/temporary-directory.ts';

/** Starts the real server process, and a device that takes a moment to answer. */
async function startProcess(t: TestContext) {
  const pushes: string[] = [];
  const device = createServer((_request, response) => {
    pushes.push('started');
    setTimeout(() => response.writeHead(202).end(() => pushes.push('answered')), 300);
  }).listen(0, '127.0.0.1');
  await once(device, 'listening');
  t.after(() => device.close());

  const child: ChildProcess = spawn(process.execPath, ['src/server/main.ts'], {
    env: {
      ...process.env,
      PORT: '0', // any free port
      HOST: '127.0.0.1',
      DATA_FILE: join(await temporaryDirectory(t), 'bookings.json'),
      GUEST_DEVICE_URL: `http://127.0.0.1:${(device.address() as AddressInfo).port}/confirmations`,
      STOP_WITHIN_MS: '1000',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => child.kill('SIGKILL'));
  let logs = '';
  child.stdout!.setEncoding('utf8').on('data', (chunk) => (logs += chunk));
  const address = /http:\/\/127\.0\.0\.1:(\d+)/;
  await eventually('the server listens', () => address.test(logs));
  return { child, port: Number(logs.match(address)![1]), pushes };
}

describe('stopping the server process', { skip: process.platform === 'win32' && 'Windows has no signals' }, () => {
  test('lets an attempt in progress finish, even when Ctrl+C arrives twice', async (t) => {
    const { child, port, pushes } = await startProcess(t);
    await fetch(`http://127.0.0.1:${port}/bookings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reservationId: 'R123', guest: 'ana@example.com' }),
    });
    await eventually('the attempt starts', () => pushes.length > 0);

    child.kill('SIGINT'); // from the terminal
    await sleep(50);
    child.kill('SIGINT'); // and again from npm

    assert.deepEqual(await once(child, 'exit'), [0, null]);
    assert.deepEqual(pushes, ['started', 'answered']);
  });

  test('does not wait forever for a client that never finishes its request', async (t) => {
    const { child, port } = await startProcess(t);
    const client = connect(port, '127.0.0.1');
    t.after(() => client.destroy());
    await once(client, 'connect');
    client.write('POST /bookings HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\n{"reserv');
    await sleep(100);

    child.kill('SIGTERM');

    const exited = await Promise.race([once(child, 'exit').then(() => true), sleep(4_000, false)]);
    assert.equal(exited, true);
  });
});
