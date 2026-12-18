import { runtime } from './runtime.js';
import type { Level, LogRecord, Output } from './types.js';

/** Options shared by the built-in outputs. */
export interface OutputOptions {
  /** The lowest level the output takes. */
  level?: Level;
}

/** Writes each record as one line of JSON through `console.log`. Default level: `info`. */
export const jsonOutput = ({ level = 'info' }: OutputOptions = {}): Output => ({
  level,
  write: (record) => runtime.console.log(JSON.stringify(record)),
});

const METHOD = { debug: 'debug', info: 'info', warn: 'warn', error: 'error', fatal: 'error' } as const;

/**
 * Writes records as readable text for people, in the terminal and the browser console. Default level: `info`.
 *
 * The result and the attributes follow as objects, so the browser console can expand them.
 */
export const consoleOutput = ({ level = 'info' }: OutputOptions = {}): Output => ({
  level,
  write: (record) => {
    const { time, operation, outcome, duration, result, attributes } = record;
    const text = record.message ?? result?.message;
    const line = [
      time.slice(11, 23),
      record.level.toUpperCase(),
      operation,
      outcome,
      duration === undefined ? undefined : `${duration} ms`,
      text,
    ].filter((part) => part !== undefined);
    const data = [result, attributes].filter((part) => part !== undefined);
    runtime.console[METHOD[record.level]](line.join(' '), ...data);
  },
});

/** An output that keeps its records in memory. */
export interface MemoryOutput extends Output {
  /** The records in the order they were written. */
  readonly records: LogRecord[];
}

/** Collects records in `records`, for specs. Default level: `debug`, so that nothing is left out. */
export const memoryOutput = ({ level = 'debug' }: OutputOptions = {}): MemoryOutput => {
  const records: LogRecord[] = [];
  return {
    level,
    records,
    write: (record) => {
      records.push(record);
    },
  };
};
