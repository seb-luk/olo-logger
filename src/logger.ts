import type { JsonObject } from 'olo-platform';
import { type Conversion, DEFAULT_REDACT, toAttributes, toResult } from './convert.js';
import { runtime } from './runtime.js';
import { createTrace } from './trace.js';
import type {
  AppLogger,
  Attributes,
  AttributesInput,
  Level,
  Logger,
  LoggerOptions,
  LogRecord,
  Operation,
  OperationOptions,
  Outcome,
  Output,
  Result,
  Trace,
} from './types.js';

const RANK: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3, fatal: 4 };
const OUTCOME_LEVEL: Record<Outcome, Level> = { success: 'info', rejected: 'warn', failed: 'error' };

/** State shared by a logger, its children and its operations. */
interface Core {
  readonly app: string;
  readonly outputs: readonly { readonly output: Output; readonly rank: number }[];
  readonly minRank: number;
  readonly conversion: Conversion;
  readonly options: LoggerOptions;
  readonly report: (error: unknown) => void;
  /** Errors that were written in full, with the span that wrote them. */
  readonly recorded: WeakMap<object, string>;
  sequence: number;
  closed: boolean;
  reportedClosed: boolean;
}

/** The ids and name that a record carries. */
interface Ids {
  readonly name: string;
  readonly trace: Trace;
  readonly parentId?: string | undefined;
}

/** What a logger adds to its records. */
interface Scope {
  readonly attributes: JsonObject;
  readonly operation?: Ids;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Fields = Pick<Mutable<LogRecord>, 'outcome' | 'duration' | 'result' | 'message'>;

const safeAttributes = (
  core: Core,
  input: AttributesInput | (() => Attributes | undefined) | undefined,
): JsonObject => {
  try {
    return toAttributes(typeof input === 'function' ? input() : input, core.conversion);
  } catch (error) {
    core.report(error);
    return {};
  }
};

const write = (
  core: Core,
  scope: Scope,
  ids: Ids | undefined,
  level: Level,
  fields: () => Fields,
  input: AttributesInput | undefined,
  isEvent = false,
): void => {
  if (core.closed) {
    if (!core.reportedClosed) {
      core.reportedClosed = true;
      core.report(new Error('olo-logger: records written after close() are dropped.'));
    }
    return;
  }
  if (core.outputs.length === 0 || (!isEvent && RANK[level] < core.minRank)) {
    return;
  }

  const attributes = {
    ...(core.options.context && safeAttributes(core, core.options.context)),
    ...scope.attributes,
    ...(input && safeAttributes(core, input)),
  };
  const record: Mutable<LogRecord> = {
    time: new Date().toISOString(),
    sequence: ++core.sequence,
    app: core.app,
    level,
  };
  if (ids) {
    record.operation = ids.name;
    record.traceId = ids.trace.traceId;
    record.spanId = ids.trace.spanId;
    if (ids.parentId) {
      record.parentId = ids.parentId;
    }
  }
  Object.assign(record, fields());
  if (Object.keys(attributes).length > 0) {
    record.attributes = attributes;
  }

  for (const { output, rank } of core.outputs) {
    if (!isEvent && RANK[level] < rank) {
      continue;
    }
    try {
      if (!output.accepts || output.accepts(record)) {
        output.write(record);
      }
    } catch (error) {
      core.report(error);
    }
  }
};

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as { then?: unknown } | null)?.then === 'function';

/** Starts an operation. `isEnded` lets `run` end it only if `fn` didn't. */
const startOperation = (
  core: Core,
  scope: Scope,
  name: string,
  options: OperationOptions = {},
): { operation: Operation; isEnded: () => boolean } => {
  const parent = options.parent ?? scope.operation?.trace;
  const trace = createTrace(parent);
  const ids: Ids = { name, trace, parentId: parent?.spanId };
  const own: Scope = {
    attributes: { ...scope.attributes, ...(options.attributes && safeAttributes(core, options.attributes)) },
    operation: ids,
  };
  const startedAt = runtime.performance.now();
  let ended = false;

  const resultOf = (outcome: Outcome, value: unknown): Result => {
    if (outcome !== 'success' && typeof value === 'object' && value !== null) {
      const recordedIn = core.recorded.get(value);
      if (recordedIn) {
        const { name, message } = value as { name?: unknown; message?: unknown };
        return {
          ...(typeof name === 'string' && { name }),
          ...(typeof message === 'string' && { message }),
          recordedIn,
        };
      }
      core.recorded.set(value, trace.spanId);
    }
    return toResult(value, core.conversion);
  };

  const levelOf = (outcome: Outcome): Level => {
    if (outcome === 'success') {
      try {
        return core.options.successLevel?.(name) ?? OUTCOME_LEVEL.success;
      } catch (error) {
        core.report(error);
      }
    }
    return OUTCOME_LEVEL[outcome];
  };

  const end = (outcome: Outcome, value: unknown, hasResult: boolean): void => {
    if (ended) {
      core.report(new Error(`olo-logger: the operation ${name} was ended twice.`));
      return;
    }
    ended = true;
    const duration = Math.round((runtime.performance.now() - startedAt) * 1000) / 1000;
    const fields = (): Fields => ({
      outcome,
      duration,
      ...(hasResult && { result: resultOf(outcome, value) }),
    });
    write(core, own, ids, options.level ?? levelOf(outcome), fields, undefined);
  };

  const classify = (value: unknown): Outcome => {
    try {
      return core.options.isRejection?.(value) ? 'rejected' : 'failed';
    } catch (error) {
      core.report(error);
      return 'failed';
    }
  };

  const operation: Operation = {
    ...createScopedLogger(core, own),
    trace,
    succeed: (result) => end('success', result, result !== undefined),
    reject: (result) => end('rejected', result, true),
    fail: (error) => end(classify(error), error, true),
  };
  return { operation, isEnded: () => ended };
};

const createScopedLogger = (core: Core, scope: Scope): Logger => {
  const note =
    (level: Level) =>
    (message: string, attributes?: AttributesInput): void =>
      write(core, scope, scope.operation, level, () => ({ message }), attributes);

  const run = (name: string, second: unknown, third?: unknown): unknown => {
    const [options, fn] = (typeof second === 'function' ? [{}, second] : [second, third]) as [
      OperationOptions,
      (op: Operation) => unknown,
    ];
    const { operation, isEnded } = startOperation(core, scope, name, options);
    const succeed = () => {
      if (!isEnded()) {
        operation.succeed();
      }
    };
    const fail = (error: unknown) => {
      if (!isEnded()) {
        operation.fail(error);
      }
    };

    let value: unknown;
    try {
      value = fn(operation);
    } catch (error) {
      fail(error);
      throw error;
    }
    if (isThenable(value)) {
      return value.then(
        (resolved) => {
          succeed();
          return resolved;
        },
        (error: unknown) => {
          fail(error);
          throw error;
        },
      );
    }
    succeed();
    return value;
  };

  return {
    run: run as Logger['run'],
    start: (name, options) => startOperation(core, scope, name, options).operation,
    event: (name, attributes) => {
      if (core.outputs.length === 0) {
        return;
      }
      const parent = scope.operation?.trace;
      const ids: Ids = { name, trace: createTrace(parent), parentId: parent?.spanId };
      write(core, scope, ids, 'info', () => ({ outcome: 'success' }), attributes, true);
    },
    debug: note('debug'),
    info: note('info'),
    warn: note('warn'),
    error: note('error'),
    fatal: note('fatal'),
    child: (attributes) =>
      createScopedLogger(core, { ...scope, attributes: { ...scope.attributes, ...safeAttributes(core, attributes) } }),
  };
};

/**
 * Creates the logger of an app. Create one per app and pass it to the packages it uses.
 *
 * @example
 * const logger = createLogger({ app: 'olo-content', outputs: [jsonOutput()] });
 * await logger.run('entity.save', async () => db.save(entity));
 */
export const createLogger = (options: LoggerOptions): AppLogger => {
  const { onError } = options;
  const report = (error: unknown): void => {
    try {
      if (onError) {
        onError(error);
      } else {
        runtime.console.error('olo-logger:', error);
      }
    } catch {
      // A failing error handler has nowhere left to report to.
    }
  };
  const outputs = options.outputs.map((output) => ({ output, rank: RANK[output.level ?? 'info'] ?? RANK.info }));
  const core: Core = {
    app: options.app,
    outputs,
    minRank: Math.min(...outputs.map(({ rank }) => rank)),
    conversion: {
      converters: options.converters ?? [],
      redact: new Set([...DEFAULT_REDACT, ...(options.redact ?? []).map((name) => name.toLowerCase())]),
    },
    options,
    report,
    recorded: new WeakMap(),
    sequence: 0,
    closed: false,
    reportedClosed: false,
  };
  for (const { output } of outputs) {
    try {
      output.start?.(report);
    } catch (error) {
      report(error);
    }
  }

  const settle = async (close: boolean): Promise<void> => {
    await Promise.all(
      outputs.map(async ({ output }) => {
        try {
          await (close && output.close ? output.close() : output.flush?.());
        } catch (error) {
          report(error);
        }
      }),
    );
  };

  return {
    ...createScopedLogger(core, { attributes: {} }),
    flush: () => settle(false),
    close: () => {
      core.closed = true;
      return settle(true);
    },
  };
};

/** A logger without outputs. Packages use it when no logger is passed in. Operations still run and return. */
export const silentLogger: Logger = /* @__PURE__ */ createLogger({ app: '', outputs: [] });
