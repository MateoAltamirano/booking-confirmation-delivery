// Saves a growing number until it is killed, and prints each number once it has been saved.
import { DurableFile } from '../../src/shared/durable-file.ts';

const file = await DurableFile.open(process.argv[2]!, { count: 0, padding: '' });
const padding = 'x'.repeat(500_000); // makes each save slow enough to be interrupted

while (true) {
  const count = await file.update((value) => {
    const next = value.count + 1;
    return { value: { count: next, padding }, result: next };
  });
  process.stdout.write(`${count}\n`);
}
