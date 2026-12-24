import type { JsonObject } from 'olo-platform';

/** How important a record is, from `debug` to `fatal`. */
export type Level = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

/**
 * How an operation ended.
 *
 * - `success`: it did what it should.
 * - `rejected`: the caller made a mistake, such as invalid input.
 * - `failed`: it went wrong on our side.
 */
export type Outcome = 'success' | 'rejected' | 'failed';

/** Data that belongs to a record. Values are converted to plain data when the record is written. */
export type Attributes = Record<string, unknown>;

/** Attributes, or a function that returns them. The function is only called if the record is written. */
export type AttributesInput = Attributes | (() => Attributes);

/**
 * What an operation produced: a summary, a validation error or an error.
 *
 * A result is always an object. A text is always in `message`, and a machine-readable code always in `code`.
 */
export interface Result extends JsonObject {
  message?: string;
  code?: string;
}

/** The plain description of one note, event or end of an operation. Every record has this structure. */
export interface LogRecord {
  /** When the record was written, as ISO 8601 in UTC. */
  readonly time: string;
  /** Counts the records of one logger, starting at 1. Orders records when clocks can't be trusted. */
  readonly sequence: number;
  /** The app that wrote the record. */
  readonly app: string;
  readonly level: Level;
  /** The name of the operation, such as `entity.save`. Missing only for notes outside any operation. */
  readonly operation?: string;
  /** Groups all operations of one request or user action. 32 hex characters. */
  readonly traceId?: string;
  /** The operation or event. 16 hex characters. */
  readonly spanId?: string;
  /** The operation this one runs in. */
  readonly parentId?: string;
  /** How the operation ended. Only in the end record of an operation, and in events. */
  readonly outcome?: Outcome;
  /** How long the operation took, in milliseconds. Only in the end record of an operation. */
  readonly duration?: number;
  /** What the operation produced. Only in the end record of an operation. */
  readonly result?: Result;
  /** Text for people. Every note has one. */
  readonly message?: string;
  /** Other data, converted and redacted. */
  readonly attributes?: JsonObject;
}

/** Turns one kind of value into plain data. */
export interface Converter<T = unknown> {
  /** Whether this converter handles the value. */
  matches(value: unknown): value is T;
  /** Returns the plain form. The result is converted again, so it may contain values for other converters. */
  convert(value: T): unknown;
}

/** Receives records and writes them somewhere. */
export interface Output {
  /** The lowest level this output takes. Events are not filtered by level. Default: `info`. */
  readonly level?: Level;
  /** Called for every record. Returning `false` leaves the record out. */
  accepts?(record: LogRecord): boolean;
  /** Called once by `createLogger`. An output that works in the background reports its failures here. */
  start?(reportError: (error: unknown) => void): void;
  /** Writes the record. Must not change it, because all outputs get the same object. */
  write(record: LogRecord): void;
  /** Resolves when all records written so far have arrived. */
  flush?(): Promise<void>;
  /** Writes what is left and releases resources. */
  close?(): Promise<void>;
}

/** Identifies an operation within a trace, in the form W3C Trace Context uses. */
export interface Trace {
  /** 32 lowercase hex characters, not all zero. */
  readonly traceId: string;
  /** 16 lowercase hex characters, not all zero. */
  readonly spanId: string;
  /** Whether the trace is being recorded. */
  readonly sampled: boolean;
}

/** Options for `run` and `start`. */
export interface OperationOptions {
  /** Attributes of every record of the operation. */
  attributes?: AttributesInput;
  /** Continues a trace from another process, such as the one in a `traceparent` header. */
  parent?: Trace | undefined;
  /** Replaces the level that follows from the outcome. */
  level?: Level;
}

/** What code uses to log. Packages accept this type. */
export interface Logger {
  /**
   * Runs `fn` as an operation and returns what it returns, also a promise.
   *
   * The operation ends with `success` when `fn` returns, unless `fn` ended it itself.
   * If `fn` throws, the operation ends with `rejected` or `failed`, and the value is thrown again.
   */
  run<T>(operation: string, fn: (op: Operation) => T): T;
  run<T>(operation: string, options: OperationOptions, fn: (op: Operation) => T): T;
  /** Starts an operation that the caller ends with `succeed`, `reject` or `fail`. */
  start(operation: string, options?: OperationOptions): Operation;
  /** Records something that happened, such as `entity.opened`: an operation without duration. Not filtered by level. */
  event(operation: string, attributes?: AttributesInput): void;
  /** Writes a note for finding bugs. */
  debug(message: string, attributes?: AttributesInput): void;
  /** Writes a note about normal work. */
  info(message: string, attributes?: AttributesInput): void;
  /** Writes a note about something that might become a problem. */
  warn(message: string, attributes?: AttributesInput): void;
  /** Writes a note about a problem that the work survives. */
  error(message: string, attributes?: AttributesInput): void;
  /** Writes a note about a problem that stops the app. It doesn't stop the app itself. */
  fatal(message: string, attributes?: AttributesInput): void;
  /** Returns a logger that adds these attributes to every record. They are converted once, now. */
  child(attributes: Attributes): Logger;
}

/** A running operation. Its notes, events and operations belong to it. */
export interface Operation extends Logger {
  /** The ids of this operation, for `formatTraceparent`. */
  readonly trace: Trace;
  /** Ends the operation with `success`, and an optional summary as result. */
  succeed(result?: Attributes): void;
  /** Ends the operation with `rejected`. The result is usually a validation error. */
  reject(result: unknown): void;
  /** Ends the operation with `failed`, or `rejected` if `isRejection` says so. */
  fail(error: unknown): void;
}

/** The logger of the app. Only the app may flush or close it. */
export interface AppLogger extends Logger {
  /** Resolves when every output has written what it got. */
  flush(): Promise<void>;
  /** Flushes and closes every output. Records written afterwards are dropped. */
  close(): Promise<void>;
}

/** Options for `createLogger`. */
export interface LoggerOptions {
  /** The app that writes the records. */
  app: string;
  /** Where records go. */
  outputs: readonly Output[];
  /** Tried in order before the built-in conversions. */
  converters?: readonly Converter[];
  /** Decides whether a thrown value means `rejected` instead of `failed`. */
  isRejection?: (value: unknown) => boolean;
  /**
   * Returns the level of an operation that succeeds, by its name. Without a result, it is `info`. This way, an app can
   * have one record at `info` for a request, and those of its database queries at `debug`. Failures keep their level.
   */
  successLevel?: (operation: string) => Level | undefined;
  /** More names of fields to hide, in addition to the defaults. Upper and lower case don't matter. */
  redact?: readonly string[];
  /** Returns attributes for every record, for example from `AsyncLocalStorage`. */
  context?: () => Attributes | undefined;
  /** Called when an output or a hook fails. Default: `console.error`. */
  onError?: (error: unknown) => void;
}
