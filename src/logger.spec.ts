import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  type AppLogger,
  createLogger,
  type Logger,
  type LoggerOptions,
  type LogRecord,
  memoryOutput,
  type Operation,
  type Output,
  silentLogger,
} from './index.js';

const setup = (options: Partial<LoggerOptions> = {}) => {
  const output = memoryOutput();
  const onError = vi.fn();
  const logger = createLogger({ app: 'test', outputs: [output], onError, ...options });
  return { logger, records: output.records, onError };
};

const HEX32 = /^[\da-f]{32}$/;
const HEX16 = /^[\da-f]{16}$/;

class ValidationError extends Error {
  override name = 'ValidationError';
}

describe('notes', () => {
  it('writes the fields of a note in a fixed order', () => {
    const { logger, records } = setup();
    logger.info('Started', { port: 3000 });

    expect(records).toEqual([
      {
        time: expect.any(String),
        sequence: 1,
        app: 'test',
        level: 'info',
        message: 'Started',
        attributes: { port: 3000 },
      },
    ]);
    expect(Object.keys(records[0] ?? {})).toEqual(['time', 'sequence', 'app', 'level', 'message', 'attributes']);
    expect(new Date(records[0]?.time ?? '').toISOString()).toBe(records[0]?.time);
  });

  it('leaves out empty attributes', () => {
    const { logger, records } = setup();
    logger.info('Started');
    expect(records[0]).not.toHaveProperty('attributes');
  });

  it('writes every level', () => {
    const { logger, records } = setup();
    logger.debug('a');
    logger.info('b');
    logger.warn('c');
    logger.error('d');
    logger.fatal('e');
    expect(records.map(({ level }) => level)).toEqual(['debug', 'info', 'warn', 'error', 'fatal']);
    expect(records.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4, 5]);
  });

  it('only calls a function for attributes if the record is written', () => {
    const { logger, records } = setup({ outputs: [memoryOutput({ level: 'info' })] });
    const attributes = vi.fn(() => ({ rows: 3 }));
    logger.debug('Query', attributes);
    expect(attributes).not.toHaveBeenCalled();
    expect(records).toEqual([]);
  });

  it('calls a function for attributes when the record is written', () => {
    const { logger, records } = setup();
    logger.debug('Query', () => ({ rows: 3 }));
    expect(records[0]?.attributes).toEqual({ rows: 3 });
  });

  it('reports a function for attributes that throws, and still writes the record', () => {
    const { logger, records, onError } = setup();
    logger.info('Query', () => {
      throw new Error('boom');
    });
    expect(records[0]?.message).toBe('Query');
    expect(onError).toHaveBeenCalledOnce();
  });
});

describe('levels', () => {
  it('gives each output the records of its level and above', () => {
    const all = memoryOutput({ level: 'debug' });
    const warnings = memoryOutput({ level: 'warn' });
    const logger = createLogger({ app: 'test', outputs: [all, warnings] });
    logger.debug('a');
    logger.info('b');
    logger.error('c');
    expect(all.records.map(({ message }) => message)).toEqual(['a', 'b', 'c']);
    expect(warnings.records.map(({ message }) => message)).toEqual(['c']);
  });

  it('uses info as the default level of an output', () => {
    const records: LogRecord[] = [];
    const logger = createLogger({ app: 'test', outputs: [{ write: (record) => records.push(record) }] });
    logger.debug('a');
    logger.info('b');
    expect(records.map(({ message }) => message)).toEqual(['b']);
  });

  it('counts only written records', () => {
    const { logger, records } = setup({ outputs: [memoryOutput({ level: 'info' })] });
    logger.debug('skipped');
    logger.info('written');
    expect(records).toEqual([]);
    const output = memoryOutput({ level: 'info' });
    const other = createLogger({ app: 'test', outputs: [output] });
    other.debug('skipped');
    other.info('written');
    expect(output.records[0]?.sequence).toBe(1);
  });
});

describe('child', () => {
  it('adds its attributes to every record', () => {
    const { logger, records } = setup();
    logger.child({ package: 'olo-mongo-client' }).info('Connected', { host: 'db' });
    expect(records[0]?.attributes).toEqual({ package: 'olo-mongo-client', host: 'db' });
  });

  it('converts its attributes once, when it is created', () => {
    const { logger, records } = setup();
    const user = { name: 'sam' };
    const child = logger.child({ user });
    user.name = 'frodo';
    child.info('Hello');
    expect(records[0]?.attributes).toEqual({ user: { name: 'sam' } });
  });

  it('lets the attributes of the call win', () => {
    const { logger, records } = setup({ context: () => ({ a: 'context', b: 'context', c: 'context' }) });
    logger.child({ b: 'child', c: 'child' }).info('Hello', { c: 'call' });
    expect(records[0]?.attributes).toEqual({ a: 'context', b: 'child', c: 'call' });
  });

  it('shares the outputs and the sequence with its parent', () => {
    const { logger, records } = setup();
    logger.info('a');
    logger.child({}).info('b');
    expect(records.map(({ sequence }) => sequence)).toEqual([1, 2]);
  });
});

describe('context', () => {
  it('is called for every record', () => {
    let requestId = 'r1';
    const { logger, records } = setup({ context: () => ({ requestId }) });
    logger.info('a');
    requestId = 'r2';
    logger.info('b');
    expect(records.map(({ attributes }) => attributes)).toEqual([{ requestId: 'r1' }, { requestId: 'r2' }]);
  });

  it('may return undefined', () => {
    const { logger, records } = setup({ context: () => undefined });
    logger.info('a');
    expect(records[0]).not.toHaveProperty('attributes');
  });

  it('is reported if it throws, and the record is still written', () => {
    const { logger, records, onError } = setup({
      context: () => {
        throw new Error('boom');
      },
    });
    logger.info('a');
    expect(records).toHaveLength(1);
    expect(onError).toHaveBeenCalledOnce();
  });
});

describe('operations', () => {
  it('writes an end record with outcome and duration', () => {
    const { logger, records } = setup();
    const op = logger.start('db.connect');
    op.succeed();

    const [record] = records;
    expect(record).toEqual({
      time: expect.any(String),
      sequence: 1,
      app: 'test',
      level: 'info',
      operation: 'db.connect',
      traceId: expect.stringMatching(HEX32),
      spanId: expect.stringMatching(HEX16),
      outcome: 'success',
      duration: expect.any(Number),
    });
    expect(record?.traceId).toBe(op.trace.traceId);
    expect(record?.spanId).toBe(op.trace.spanId);
    expect(record).not.toHaveProperty('parentId');
    expect(record).not.toHaveProperty('result');
  });

  it('writes a summary as result', () => {
    const { logger, records } = setup();
    logger.start('entity.save').succeed({ message: 'Saved', created: 3 });
    expect(records[0]?.result).toEqual({ message: 'Saved', created: 3 });
  });

  it('gives the attributes of the operation to all its records', () => {
    const { logger, records } = setup();
    const op = logger.child({ package: 'p' }).start('entity.save', { attributes: { entity: 'lotr/sam' } });
    op.debug('Validated', { step: 1 });
    op.succeed();
    expect(records.map(({ attributes }) => attributes)).toEqual([
      { package: 'p', entity: 'lotr/sam', step: 1 },
      { package: 'p', entity: 'lotr/sam' },
    ]);
  });

  it('gives its notes the name and ids of the operation', () => {
    const { logger, records } = setup();
    const op = logger.start('entity.save');
    op.info('Validated');
    expect(records[0]).toMatchObject({
      operation: 'entity.save',
      traceId: op.trace.traceId,
      spanId: op.trace.spanId,
      message: 'Validated',
    });
    expect(records[0]).not.toHaveProperty('outcome');
  });

  it('nests operations in one trace', () => {
    const { logger, records } = setup();
    const request = logger.start('request');
    const save = request.start('entity.save');
    const write = save.child({ table: 'entities' }).start('db.write');
    write.succeed();
    save.succeed();
    request.succeed();

    const [writeRecord, saveRecord, requestRecord] = records;
    expect(new Set(records.map(({ traceId }) => traceId))).toEqual(new Set([request.trace.traceId]));
    expect(writeRecord?.parentId).toBe(save.trace.spanId);
    expect(saveRecord?.parentId).toBe(request.trace.spanId);
    expect(requestRecord).not.toHaveProperty('parentId');
  });

  it('starts a new trace without a parent', () => {
    const { logger } = setup();
    expect(logger.start('a').trace.traceId).not.toBe(logger.start('b').trace.traceId);
  });

  it('continues a trace from another process', () => {
    const { logger, records } = setup();
    const parent = { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7', sampled: false };
    const op = logger.start('request', { parent });
    op.succeed();
    expect(op.trace).toEqual({ traceId: parent.traceId, spanId: expect.stringMatching(HEX16), sampled: false });
    expect(records[0]).toMatchObject({ traceId: parent.traceId, parentId: parent.spanId });
  });

  it('starts a new trace if the parent is undefined', () => {
    const { logger } = setup();
    expect(logger.start('request', { parent: undefined }).trace.traceId).toMatch(HEX32);
  });

  it('takes the level from the outcome', () => {
    const { logger, records } = setup();
    logger.start('a').succeed();
    logger.start('b').reject(new ValidationError('Invalid'));
    logger.start('c').fail(new Error('Broken'));
    expect(records.map(({ level, outcome }) => [level, outcome])).toEqual([
      ['info', 'success'],
      ['warn', 'rejected'],
      ['error', 'failed'],
    ]);
  });

  it('lets the options override the level', () => {
    const { logger, records } = setup();
    logger.start('health.check', { level: 'info' }).fail(new Error('Not ready'));
    expect(records[0]).toMatchObject({ level: 'info', outcome: 'failed' });
  });

  describe('successLevel', () => {
    const successLevel = (operation: string) => (operation.startsWith('db.') ? ('debug' as const) : undefined);

    it('decides about operations that succeed, by their name', () => {
      const { logger, records } = setup({ successLevel });
      logger.start('db.query').succeed();
      logger.start('request').succeed();
      expect(records.map(({ level }) => level)).toEqual(['debug', 'info']);
    });

    it('changes neither failures, nor notes, nor events, nor a level of their own', () => {
      const { logger, records } = setup({ successLevel });
      logger.start('db.query').fail(new Error('Broken'));
      logger.start('db.query').reject('Wrong');
      logger.start('db.query', { level: 'info' }).succeed();
      logger.start('db.query').info('Note');
      logger.event('db.connected');
      expect(records.map(({ level }) => level)).toEqual(['error', 'warn', 'info', 'info', 'info']);
    });

    it('writes the record at info if it throws, and reports the error', () => {
      const error = new Error('Broken');
      const { logger, records, onError } = setup({
        successLevel: () => {
          throw error;
        },
      });
      logger.start('db.query').succeed();
      expect(records).toMatchObject([{ level: 'info', outcome: 'success' }]);
      expect(onError).toHaveBeenCalledWith(error);
    });
  });

  it('writes nothing for an operation below the level of every output', () => {
    const { logger, records } = setup({ outputs: [memoryOutput({ level: 'warn' })] });
    logger.start('a').succeed();
    expect(records).toEqual([]);
  });

  it('ends once and reports a second end', () => {
    const { logger, records, onError } = setup();
    const op = logger.start('a');
    op.succeed();
    op.fail(new Error('late'));
    expect(records).toHaveLength(1);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('measures the duration with performance.now', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1070.1234);
    const { logger, records } = setup();
    logger.start('a').succeed();
    now.mockRestore();
    expect(records[0]?.duration).toBe(70.123);
  });
});

describe('results of failures', () => {
  it('converts an error into a result', () => {
    const { logger, records } = setup();
    const error = Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    logger.start('entity.save').fail(error);
    expect(records[0]?.result).toEqual({
      name: 'Error',
      message: 'E11000 duplicate key',
      code: '11000',
      stack: expect.any(String),
    });
  });

  it('turns a thrown text into a result with a message', () => {
    const { logger, records } = setup();
    logger.start('a').fail('Broken');
    logger.start('b').fail(42);
    logger.start('c').fail(undefined);
    expect(records.map(({ result }) => result)).toEqual([
      { message: 'Broken' },
      { message: '42' },
      { message: 'null' },
    ]);
  });

  it('turns message and code into text', () => {
    const { logger, records } = setup();
    logger.start('a').reject({ message: 404, code: { reason: 'gone' } });
    expect(records[0]?.result).toEqual({ message: '404', code: '{"reason":"gone"}' });
  });

  it('writes the full error once, and only a reference in parent operations', () => {
    const { logger, records } = setup();
    const error = new Error('Disk full');
    const request = logger.start('request');
    const save = request.start('entity.save');
    save.fail(error);
    request.fail(error);

    expect(records[0]?.result).toHaveProperty('stack');
    expect(records[1]?.result).toEqual({ name: 'Error', message: 'Disk full', recordedIn: save.trace.spanId });
  });

  it('writes the full error again for a value that is no object', () => {
    const { logger, records } = setup();
    logger.start('a').fail('Broken');
    logger.start('b').fail('Broken');
    expect(records.map(({ result }) => result)).toEqual([{ message: 'Broken' }, { message: 'Broken' }]);
  });

  it('uses isRejection to tell rejected from failed', () => {
    const { logger, records } = setup({ isRejection: (value) => value instanceof ValidationError });
    logger.start('a').fail(new ValidationError('Invalid'));
    logger.start('b').fail(new Error('Broken'));
    expect(records.map(({ outcome }) => outcome)).toEqual(['rejected', 'failed']);
  });

  it('counts as failed if isRejection throws', () => {
    const { logger, records, onError } = setup({
      isRejection: () => {
        throw new Error('boom');
      },
    });
    logger.start('a').fail(new Error('Broken'));
    expect(records[0]?.outcome).toBe('failed');
    expect(onError).toHaveBeenCalledOnce();
  });

  it('always uses rejected for reject', () => {
    const { logger, records } = setup({ isRejection: () => false });
    logger.start('a').reject({ message: 'Invalid' });
    expect(records[0]?.outcome).toBe('rejected');
  });
});

describe('run', () => {
  it('returns the value of fn and ends with success', () => {
    const { logger, records } = setup();
    const value = logger.run('a', () => 42);
    expect(value).toBe(42);
    expect(records[0]).toMatchObject({ operation: 'a', outcome: 'success' });
    expect(records[0]).not.toHaveProperty('result');
  });

  it('waits for a promise', async () => {
    const { logger, records } = setup();
    const promise = logger.run('a', async () => 42);
    expect(records).toEqual([]);
    await expect(promise).resolves.toBe(42);
    expect(records[0]?.outcome).toBe('success');
  });

  it('passes options', () => {
    const { logger, records } = setup();
    logger.run('a', { attributes: { entity: 'sam' } }, () => undefined);
    expect(records[0]?.attributes).toEqual({ entity: 'sam' });
  });

  it('ends with failed and throws the same value again', () => {
    const { logger, records } = setup();
    const error = new Error('Broken');
    expect(() =>
      logger.run('a', () => {
        throw error;
      }),
    ).toThrow(error);
    expect(records[0]).toMatchObject({ outcome: 'failed', result: { message: 'Broken' } });
  });

  it('ends with failed when the promise rejects', async () => {
    const { logger, records } = setup();
    const error = new Error('Broken');
    await expect(
      logger.run('a', async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(records[0]?.outcome).toBe('failed');
  });

  it('ends with rejected for a rejection', async () => {
    const { logger, records } = setup({ isRejection: (value) => value instanceof ValidationError });
    await expect(
      logger.run('a', async () => {
        throw new ValidationError('Invalid');
      }),
    ).rejects.toThrow('Invalid');
    expect(records[0]?.outcome).toBe('rejected');
  });

  it('keeps an end that fn wrote itself', () => {
    const { logger, records, onError } = setup();
    logger.run('a', (op) => op.succeed({ created: 3 }));
    logger.run('b', (op) => op.reject({ message: 'Invalid' }));
    expect(records.map(({ outcome, result }) => [outcome, result])).toEqual([
      ['success', { created: 3 }],
      ['rejected', { message: 'Invalid' }],
    ]);
    expect(onError).not.toHaveBeenCalled();
  });

  it('nests operations started from the operation', async () => {
    const { logger, records } = setup();
    await logger.run('request', async (request) => {
      await request.run('entity.save', async (save) => {
        save.debug('Validated');
      });
    });
    const [note, save, request] = records;
    expect(note).toMatchObject({ operation: 'entity.save', message: 'Validated' });
    expect(save?.parentId).toBe(request?.spanId);
    expect(save?.traceId).toBe(request?.traceId);
  });

  it('logs a failure in every operation, and the error in full only once', async () => {
    const { logger, records } = setup();
    const error = new Error('Disk full');
    await expect(
      logger.run('request', () =>
        logger.run('entity.save', async () => {
          throw error;
        }),
      ),
    ).rejects.toBe(error);
    // logger.run doesn't nest: these are two traces, but the error is still written once.
    expect(records[0]?.result).toHaveProperty('stack');
    expect(records[1]?.result).toEqual({ name: 'Error', message: 'Disk full', recordedIn: records[0]?.spanId });
  });

  it('has precise types', () => {
    const { logger } = setup();
    expectTypeOf(logger.run('a', () => 1)).toEqualTypeOf<number>();
    expectTypeOf(logger.run('a', async () => 'x')).toEqualTypeOf<Promise<string>>();
    expectTypeOf(logger.run('a', {}, (op) => op)).toEqualTypeOf<Operation>();
  });
});

describe('events', () => {
  it('writes an operation without duration', () => {
    const { logger, records } = setup();
    logger.event('entity.opened', { entity: 'lotr/sam' });
    expect(records[0]).toEqual({
      time: expect.any(String),
      sequence: 1,
      app: 'test',
      level: 'info',
      operation: 'entity.opened',
      traceId: expect.stringMatching(HEX32),
      spanId: expect.stringMatching(HEX16),
      outcome: 'success',
      attributes: { entity: 'lotr/sam' },
    });
  });

  it('belongs to the operation it is written in', () => {
    const { logger, records } = setup();
    const op = logger.start('page.view');
    op.event('entity.opened');
    expect(records[0]).toMatchObject({ traceId: op.trace.traceId, parentId: op.trace.spanId });
    expect(records[0]?.spanId).not.toBe(op.trace.spanId);
  });

  it('is not filtered by level', () => {
    const output = memoryOutput({ level: 'fatal' });
    const logger = createLogger({ app: 'test', outputs: [output] });
    logger.event('entity.opened');
    logger.error('skipped');
    expect(output.records.map(({ operation }) => operation)).toEqual(['entity.opened']);
  });

  it('can be left out by accepts, for example without consent', () => {
    let consent = false;
    const output: Output = { ...memoryOutput(), accepts: (record) => consent || record.outcome === undefined };
    const records = (output as ReturnType<typeof memoryOutput>).records;
    const logger = createLogger({ app: 'test', outputs: [output] });
    logger.event('entity.opened');
    consent = true;
    logger.event('entity.opened');
    expect(records).toHaveLength(1);
  });
});

describe('failures', () => {
  it('keeps writing to other outputs if one throws, and reports the error', () => {
    const working = memoryOutput();
    const onError = vi.fn();
    const broken: Output = {
      write: () => {
        throw new Error('broken');
      },
    };
    const logger = createLogger({ app: 'test', outputs: [broken, working], onError });
    expect(() => logger.info('a')).not.toThrow();
    expect(working.records).toHaveLength(1);
    expect(onError).toHaveBeenCalledWith(new Error('broken'));
  });

  it('reports an accepts that throws', () => {
    const onError = vi.fn();
    const logger = createLogger({
      app: 'test',
      outputs: [
        {
          accepts: () => {
            throw new Error('boom');
          },
          write: () => {},
        },
      ],
      onError,
    });
    logger.info('a');
    expect(onError).toHaveBeenCalledOnce();
  });

  it('survives an onError that throws', () => {
    const logger = createLogger({
      app: 'test',
      outputs: [
        {
          write: () => {
            throw new Error('broken');
          },
        },
      ],
      onError: () => {
        throw new Error('worse');
      },
    });
    expect(() => logger.info('a')).not.toThrow();
  });

  it('reports to console.error by default', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logger = createLogger({
      app: 'test',
      outputs: [
        {
          write: () => {
            throw new Error('broken');
          },
        },
      ],
    });
    logger.info('a');
    expect(error).toHaveBeenCalledWith('olo-logger:', new Error('broken'));
    error.mockRestore();
  });

  it('starts outputs and passes them the error handler', () => {
    const onError = vi.fn();
    const start = vi.fn((report: (error: unknown) => void) => report('late failure'));
    createLogger({ app: 'test', outputs: [{ start, write: () => {} }], onError });
    expect(start).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith('late failure');
  });
});

describe('flush and close', () => {
  it('waits for every output', async () => {
    const order: string[] = [];
    const output = (name: string): Output => ({
      write: () => {},
      flush: async () => {
        order.push(`flush ${name}`);
      },
      close: async () => {
        order.push(`close ${name}`);
      },
    });
    const logger = createLogger({ app: 'test', outputs: [output('a'), output('b')] });
    await logger.flush();
    await logger.close();
    expect(order).toEqual(['flush a', 'flush b', 'close a', 'close b']);
  });

  it('flushes an output without close', async () => {
    const flush = vi.fn(async () => {});
    const logger = createLogger({ app: 'test', outputs: [{ write: () => {}, flush }] });
    await logger.close();
    expect(flush).toHaveBeenCalledOnce();
  });

  it('reports an output that fails to close, and still resolves', async () => {
    const onError = vi.fn();
    const logger = createLogger({
      app: 'test',
      outputs: [{ write: () => {}, close: () => Promise.reject(new Error('stuck')) }],
      onError,
    });
    await expect(logger.close()).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith(new Error('stuck'));
  });

  it('drops records written after close, and reports it once', async () => {
    const { logger, records, onError } = setup();
    await logger.close();
    logger.info('a');
    logger.start('b').succeed();
    logger.event('c');
    expect(records).toEqual([]);
    expect(onError).toHaveBeenCalledOnce();
  });
});

describe('silentLogger', () => {
  it('writes nothing, but still runs operations', async () => {
    expect(silentLogger.run('a', () => 42)).toBe(42);
    await expect(silentLogger.run('a', async () => 42)).resolves.toBe(42);
    expect(() =>
      silentLogger.run('a', () => {
        throw new Error('passes through');
      }),
    ).toThrow('passes through');
  });

  it('creates traces, so that they can be passed on', () => {
    expect(silentLogger.start('a').trace.traceId).toMatch(HEX32);
  });

  it('only offers the methods of a Logger', () => {
    expectTypeOf(silentLogger).toEqualTypeOf<Logger>();
    expectTypeOf(silentLogger).not.toHaveProperty('close');
    expectTypeOf(createLogger({ app: 'a', outputs: [] })).toEqualTypeOf<AppLogger>();
  });
});
