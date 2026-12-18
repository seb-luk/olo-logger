import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FileOutputOptions, fileOutput } from './file.js';
import { type AppLogger, createLogger, type LogRecord } from './index.js';

let folder: string;
let path: string;
let loggers: AppLogger[];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'olo-logger-'));
  path = join(folder, 'logs', 'app.log');
  loggers = [];
});

afterEach(async () => {
  vi.useRealTimers();
  // Open files would be closed by the garbage collector, which Node treats as an error.
  await Promise.all(loggers.map((logger) => logger.close()));
  await rm(folder, { recursive: true, force: true });
});

const setup = (options: Partial<FileOutputOptions> = {}) => {
  const onError = vi.fn();
  const logger = createLogger({ app: 'test', outputs: [fileOutput({ path, ...options })], onError });
  loggers.push(logger);
  return { logger, onError };
};

const read = async (file = path): Promise<LogRecord[]> =>
  (await readFile(file, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LogRecord);

const files = async (): Promise<string[]> => (await readdir(join(folder, 'logs'))).sort();

describe('fileOutput', () => {
  it('creates the folder and writes one line of JSON per record, in order', async () => {
    const { logger } = setup();
    for (let index = 1; index <= 3; index++) {
      logger.info(`Record ${index}`);
    }
    await logger.flush();
    expect((await read()).map(({ message }) => message)).toEqual(['Record 1', 'Record 2', 'Record 3']);
  });

  it('appends to an existing file of the same period', async () => {
    const first = setup();
    first.logger.info('a');
    await first.logger.close();
    const second = setup();
    second.logger.info('b');
    await second.logger.close();
    expect((await read()).map(({ message }) => message)).toEqual(['a', 'b']);
    expect(await files()).toEqual(['app.log']);
  });

  it('uses info as the default level', async () => {
    const { logger } = setup();
    logger.debug('skipped');
    logger.info('written');
    await logger.flush();
    expect((await read()).map(({ message }) => message)).toEqual(['written']);
  });

  it('starts a new file when the size would grow beyond maxSize', async () => {
    const { logger } = setup({ maxSize: 400 });
    for (let index = 1; index <= 6; index++) {
      logger.info(`Record ${index}`);
      await logger.flush();
    }
    const names = await files();
    expect(names[0]).toBe('app.log');
    expect(names.length).toBeGreaterThan(1);
    const all = [];
    for (const name of [...names.slice(1)].reverse()) {
      all.push(...(await read(join(folder, 'logs', name))));
    }
    all.push(...(await read()));
    expect(all.map(({ message }) => message)).toEqual([1, 2, 3, 4, 5, 6].map((index) => `Record ${index}`));
  });

  it('keeps only the given number of old files', async () => {
    const { logger } = setup({ maxSize: 1, keep: 2 });
    for (let index = 1; index <= 5; index++) {
      logger.info(`Record ${index}`);
      await logger.flush();
    }
    expect(await files()).toEqual(['app.log', 'app.log.1', 'app.log.2']);
    expect((await read()).map(({ message }) => message)).toEqual(['Record 5']);
    expect((await read(`${path}.2`)).map(({ message }) => message)).toEqual(['Record 3']);
  });

  it('keeps no old files with keep 0', async () => {
    const { logger } = setup({ maxSize: 1, keep: 0 });
    logger.info('a');
    await logger.flush();
    logger.info('b');
    await logger.flush();
    expect(await files()).toEqual(['app.log']);
    expect((await read()).map(({ message }) => message)).toEqual(['b']);
  });

  it('rotates a file from an earlier week on start', async () => {
    await mkdir(join(folder, 'logs'));
    await writeFile(path, '{"message":"old"}\n');
    const lastWeek = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await utimes(path, lastWeek, lastWeek);

    const { logger } = setup();
    logger.info('new');
    await logger.close();
    expect(await files()).toEqual(['app.log', 'app.log.1']);
    expect((await read()).map(({ message }) => message)).toEqual(['new']);
  });

  it('rotates when the period changes while running', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-18T23:59:00Z') });
    const { logger } = setup({ rotate: 'daily' });
    logger.info('Friday');
    await logger.flush();
    vi.setSystemTime(new Date('2026-12-19T00:01:00Z'));
    logger.info('Saturday');
    await logger.close();
    expect((await read(`${path}.1`)).map(({ message }) => message)).toEqual(['Friday']);
    expect((await read()).map(({ message }) => message)).toEqual(['Saturday']);
  });

  it('starts weeks on Monday in UTC', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T23:00:00Z') });
    const { logger } = setup();
    logger.info('Sunday');
    await logger.flush();
    vi.setSystemTime(new Date('2026-12-21T00:30:00Z'));
    logger.info('Monday');
    await logger.close();
    expect((await read(`${path}.1`)).map(({ message }) => message)).toEqual(['Sunday']);
    expect((await read()).map(({ message }) => message)).toEqual(['Monday']);
  });

  it('drops records when the queue is full, and reports how many', async () => {
    const { logger, onError } = setup();
    for (let index = 0; index < 10_010; index++) {
      logger.info('a');
    }
    await logger.close();
    const written = (await read()).length;
    // The first record leaves the queue at once, so the queue holds 10,000 more.
    expect(written).toBe(10_001);
    expect(onError).toHaveBeenCalledWith(
      new Error('olo-logger: the file output dropped 9 records, because the disk was too slow.'),
    );
  });

  it('reports a failure to write, and keeps working', async () => {
    await writeFile(join(folder, 'logs'), 'a file where the folder should be').catch(() => {});
    const { logger, onError } = setup();
    logger.info('a');
    await logger.close();
    expect(onError).toHaveBeenCalled();
  });
});
