import { mkdir, open, readFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * One JSON value, kept safely on disk.
 *
 * - Changes run one at a time, so a change can check something and then act on it.
 * - Readers only see values that are already on disk.
 * - A crash leaves either the old value or the new one, never half of one.
 *
 * Values are never modified in place: a change returns a new value.
 */
export class DurableFile<T> {
  readonly #path: string;
  #value: T;
  #lastChange: Promise<unknown> = Promise.resolve();

  private constructor(path: string, value: T) {
    this.#path = path;
    this.#value = value;
  }

  /** Opens the file, or starts from `initialValue` if there is none yet. Rejects if the file is damaged. */
  static async open<T>(path: string, initialValue: T): Promise<DurableFile<T>> {
    await mkdir(dirname(path), { recursive: true });
    return new DurableFile(path, await readJson(path, initialValue));
  }

  async read(): Promise<T> {
    return this.#value;
  }

  /**
   * Saves the value that `change` makes out of the current one, then resolves with its `result`.
   * If saving fails, this rejects and the current value stays. Returning the same value saves nothing.
   */
  update<R>(change: (current: T) => { value: T; result: R }): Promise<R> {
    const update = this.#lastChange.then(async () => {
      const { value, result } = change(this.#value);
      if (value !== this.#value) {
        await replaceFile(this.#path, JSON.stringify(value));
        this.#value = value;
      }
      return result;
    });
    this.#lastChange = update.catch(() => {}); // a failed change must not block the next one
    return update;
  }
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw error;
  }

  try {
    return JSON.parse(text) as T;
  } catch (cause) {
    // Starting empty here would overwrite whatever can still be rescued.
    throw new Error(`${path} is damaged. Restore it from a backup, or move it away to start empty.`, { cause });
  }
}

/** Replaces a file in one step: write a copy, flush it to disk, then rename it over the original. */
async function replaceFile(path: string, contents: string): Promise<void> {
  const copy = `${path}.tmp`;
  const file = await open(copy, 'w', 0o600); // only for the user who runs this, as it holds personal data
  try {
    await file.writeFile(contents);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(copy, path);
  await syncDirectory(dirname(path));
}

/** Flushes the rename itself, which is recorded in the directory. Windows cannot open directories. */
async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  const directory = await open(path, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}
