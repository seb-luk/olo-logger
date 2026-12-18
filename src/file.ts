import { type FileHandle, mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Level, Output } from './types.js';

const MAX_QUEUE = 10_000;

/** Options for `fileOutput`. */
export interface FileOutputOptions {
  /** The current file. Old files get a number at the end: `app.log.1` is the newest. Use one path per process. */
  path: string;
  /** The lowest level the output takes. Default: `info`. */
  level?: Level;
  /** Starts a new file every day or every week, in UTC. Weeks start on Monday. Default: `weekly`. */
  rotate?: 'daily' | 'weekly';
  /** Starts a new file early when the current one would grow beyond this many bytes. Default: 50 MB. */
  maxSize?: number;
  /** How many old files to keep. Default: 5. */
  keep?: number;
}

/** The first day of the period that contains the time, such as `2026-12-14` for a weekly period. */
const periodOf = (time: number, rotate: 'daily' | 'weekly'): string => {
  const date = new Date(time);
  if (rotate === 'weekly') {
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  }
  return date.toISOString().slice(0, 10);
};

const ignoreMissing = (error: unknown): void => {
  if ((error as { code?: unknown } | null)?.code !== 'ENOENT') {
    throw error;
  }
};

/**
 * Writes each record as one line of JSON to a file, and starts a new file every week or day. Node only.
 *
 * Records are written in the background, in order. If the disk can't keep up, new records are dropped and their
 * number is reported. Call `flush()` or `close()` on the logger to wait until the records are in the file.
 */
export const fileOutput = ({
  path,
  level = 'info',
  rotate = 'weekly',
  maxSize = 50 * 1024 * 1024,
  keep = 5,
}: FileOutputOptions): Output => {
  let report: (error: unknown) => void = () => {};
  let queue: string[] = [];
  let dropped = 0;
  let file: FileHandle | undefined;
  let size = 0;
  let period = '';
  let loaded: Promise<void> | undefined;
  let draining: Promise<void> | undefined;

  // The size and the time of the last write of an existing file decide whether it has to be rotated first.
  const load = async (): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    try {
      const stats = await stat(path);
      size = stats.size;
      period = periodOf(stats.mtimeMs, rotate);
    } catch (error) {
      ignoreMissing(error);
    }
  };

  const shift = async (): Promise<void> => {
    await file?.close();
    file = undefined;
    if (keep < 1) {
      await rm(path, { force: true });
      return;
    }
    await rm(`${path}.${keep}`, { force: true });
    for (let index = keep - 1; index >= 1; index--) {
      await rename(`${path}.${index}`, `${path}.${index + 1}`).catch(ignoreMissing);
    }
    await rename(path, `${path}.1`).catch(ignoreMissing);
  };

  const append = async (text: string): Promise<void> => {
    // After a failure, the next write tries again, for example once the folder can be created.
    loaded ??= load().catch((error: unknown) => {
      loaded = undefined;
      throw error;
    });
    await loaded;
    const bytes = Buffer.byteLength(text);
    const current = periodOf(Date.now(), rotate);
    if (size > 0 && (period !== current || size + bytes > maxSize)) {
      await shift();
      size = 0;
    }
    period = current;
    file ??= await open(path, 'a');
    await file.write(text);
    size += bytes;
  };

  const drain = async (): Promise<void> => {
    while (queue.length > 0) {
      const text = queue.join('');
      queue = [];
      try {
        await append(text);
      } catch (error) {
        report(error);
      }
      if (dropped > 0) {
        report(new Error(`olo-logger: the file output dropped ${dropped} records, because the disk was too slow.`));
        dropped = 0;
      }
    }
  };

  const schedule = (): void => {
    draining ??= drain().finally(() => {
      draining = undefined;
      // Records that arrived after the loop ended but before this callback.
      if (queue.length > 0) {
        schedule();
      }
    });
  };

  const flush = async (): Promise<void> => {
    while (draining) {
      await draining;
    }
  };

  return {
    level,
    start: (reportError) => {
      report = reportError;
    },
    write: (record) => {
      if (queue.length >= MAX_QUEUE) {
        dropped++;
        return;
      }
      queue.push(`${JSON.stringify(record)}\n`);
      schedule();
    },
    flush,
    close: async () => {
      await flush();
      await file?.close();
      file = undefined;
    },
  };
};
