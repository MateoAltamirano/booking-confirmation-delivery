import { setTimeout as sleep } from 'node:timers/promises';

/** Waits until something becomes true, for the few tests that run in real time. */
export async function eventually(what: string, condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`this never happened: ${what}`);
    await sleep(10);
  }
}
