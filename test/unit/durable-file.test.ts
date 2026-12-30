import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { DurableFile } from '../../src/shared/durable-file.ts';
import { temporaryDirectory } from '../support/temporary-directory.ts';

const increment = (count: number) => ({ value: count + 1, result: count + 1 });

describe('durable file', () => {
  test('starts from the initial value and keeps later ones across restarts', async (t) => {
    const path = join(await temporaryDirectory(t), 'new-directory', 'count.json');

    const file = await DurableFile.open(path, 0);
    assert.equal(await file.read(), 0);
    assert.equal(await file.update(increment), 1);

    const reopened = await DurableFile.open(path, 0);
    assert.equal(await reopened.read(), 1);
  });

  test('runs changes one at a time, so none is lost', async (t) => {
    const path = join(await temporaryDirectory(t), 'count.json');
    const file = await DurableFile.open(path, 0);

    const results = await Promise.all(Array.from({ length: 50 }, () => file.update(increment)));

    assert.deepEqual(results, Array.from({ length: 50 }, (_, index) => index + 1));
    assert.equal(await (await DurableFile.open(path, 0)).read(), 50);
  });

  test('shows a new value only once it is on disk', async (t) => {
    const path = join(await temporaryDirectory(t), 'count.json');
    const file = await DurableFile.open(path, 0);

    const saving = file.update(increment);
    assert.equal(await file.read(), 0);
    await saving;
    assert.equal(await file.read(), 1);
  });

  test('reports a failed save, changes nothing, and works again once the disk recovers', async (t) => {
    const directory = join(await temporaryDirectory(t), 'data');
    const file = await DurableFile.open(join(directory, 'count.json'), 0);
    await file.update(increment);

    await rm(directory, { recursive: true });
    await assert.rejects(file.update(increment), { code: 'ENOENT' });
    assert.equal(await file.read(), 1);

    await mkdir(directory);
    assert.equal(await file.update(increment), 2);
  });

  test('does not touch the disk when nothing changes', async (t) => {
    const directory = join(await temporaryDirectory(t), 'data');
    const file = await DurableFile.open(join(directory, 'count.json'), 0);

    await rm(directory, { recursive: true }); // any save would now fail
    assert.equal(await file.update((value) => ({ value, result: 'unchanged' })), 'unchanged');
  });

  test('can only be read by the user who runs the program', { skip: process.platform === 'win32' }, async (t) => {
    const path = join(await temporaryDirectory(t), 'count.json');
    await (await DurableFile.open(path, 0)).update(increment);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  });

  test('refuses to open a damaged file and leaves it as it was', async (t) => {
    const path = join(await temporaryDirectory(t), 'count.json');

    for (const damaged of ['', '{"count": 1']) {
      await writeFile(path, damaged);
      await assert.rejects(DurableFile.open(path, 0), /damaged/);
      assert.equal(await readFile(path, 'utf8'), damaged);
    }
  });

  test('never loses a saved value or leaves half a file when killed while saving', async (t) => {
    const path = join(await temporaryDirectory(t), 'count.json');

    for (let round = 0; round < 5; round++) {
      const writer = spawn(process.execPath, ['test/support/count-forever.ts', path], {
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      let output = '';
      writer.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk));

      await once(writer.stdout, 'data');
      // Whatever a reader finds at any moment is what a crash at that moment would leave behind.
      for (const end = Date.now() + 20 + Math.random() * 60; Date.now() < end; ) JSON.parse(await readFile(path, 'utf8'));
      writer.kill('SIGKILL');
      await once(writer, 'close');

      const lastSaved = Number(output.trimEnd().split('\n').at(-1));
      const { count } = await (await DurableFile.open(path, { count: 0 })).read();
      assert.ok(count >= lastSaved, `round ${round}: saved ${lastSaved}, but found ${count}`);
    }
  });
});
