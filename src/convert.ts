import type { JsonObject, JsonValue } from 'olo-platform';
import { isPlainObject } from 'olo-platform';
import type { Converter, Result } from './types.js';

const MAX_DEPTH = 10;
const MAX_TEXT = 10_000;
const MAX_ITEMS = 100;

/** Names of fields that are always redacted, in lower case. */
export const DEFAULT_REDACT = [
  'authorization',
  'cookie',
  'set-cookie',
  'password',
  'token',
  'secret',
  'apikey',
  'x-api-key',
];

/** What converting needs from the logger. */
export interface Conversion {
  readonly converters: readonly Converter[];
  /** Field names in lower case. */
  readonly redact: ReadonlySet<string>;
}

const isError = (value: object): value is Error =>
  // The second check finds errors from another realm, such as an iframe.
  value instanceof Error || Object.prototype.toString.call(value) === '[object Error]';

/** Sets a field without ever changing the prototype, also for the key `__proto__`. */
const set = (target: JsonObject, key: string, value: JsonValue): void => {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
};

interface ErrorFields extends Record<string, unknown> {
  code?: string;
  stack?: string | undefined;
  cause?: unknown;
  errors?: unknown[];
}

const errorFields = (error: Error): ErrorFields => {
  const { name, message, stack } = error;
  const fields: ErrorFields = { name, message };
  const { code, cause, errors } = error as Error & Record<string, unknown>;

  if (code !== undefined && code !== null) {
    fields.code = String(code);
  }
  for (const key of Object.keys(error)) {
    if (!(key in fields)) {
      fields[key] = (error as unknown as Record<string, unknown>)[key];
    }
  }
  fields.stack = stack;
  // `cause` and the `errors` of an AggregateError are own fields, but not enumerable.
  if (cause !== undefined) {
    fields.cause = cause;
  }
  if (Array.isArray(errors)) {
    fields.errors = errors;
  }
  return fields;
};

const walk = (object: object, conversion: Conversion, depth: number, path: Set<object>): JsonObject => {
  const plain: JsonObject = {};
  for (const key of Object.keys(object)) {
    if (conversion.redact.has(key.toLowerCase())) {
      set(plain, key, '[redacted]');
      continue;
    }
    let value: unknown;
    try {
      value = (object as Record<string, unknown>)[key];
    } catch {
      set(plain, key, '[Unconvertible]');
      continue;
    }
    const converted = toPlain(value, conversion, depth + 1, path);
    if (converted !== undefined) {
      set(plain, key, converted);
    }
  }
  return plain;
};

const convertObject = (value: object, conversion: Conversion, depth: number, path: Set<object>): JsonValue => {
  for (const converter of conversion.converters) {
    if (converter.matches(value)) {
      return toPlain(converter.convert(value), conversion, depth + 1, path) ?? null;
    }
  }
  const { toJSON } = value as { toJSON?: unknown };
  if (typeof toJSON === 'function') {
    return toPlain(toJSON.call(value), conversion, depth + 1, path) ?? null;
  }
  if (isError(value)) {
    return walk(errorFields(value), conversion, depth, path);
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((item) => toPlain(item, conversion, depth + 1, path) ?? null);
    if (value.length > MAX_ITEMS) {
      items.push(`[${value.length - MAX_ITEMS} more]`);
    }
    return items;
  }
  if (isPlainObject(value)) {
    return walk(value, conversion, depth, path);
  }
  // Class instances can be huge, such as a socket or a database connection.
  return `[${(value.constructor as { name?: unknown } | undefined)?.name || 'Object'}]`;
};

/**
 * Turns any value into plain JSON data. Returns `undefined` for `undefined`, so that the field is left out.
 *
 * It never throws: a value that can't be converted becomes a marker in square brackets.
 */
export const toPlain = (
  value: unknown,
  conversion: Conversion,
  depth = 0,
  path = new Set<object>(),
): JsonValue | undefined => {
  switch (typeof value) {
    case 'string':
      return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}[${value.length - MAX_TEXT} more]` : value;
    case 'number':
      return Number.isFinite(value) ? value : null;
    case 'boolean':
      return value;
    case 'undefined':
      return undefined;
    case 'bigint':
    case 'symbol':
      return value.toString();
    case 'function':
      return `[Function${value.name ? ` ${value.name}` : ''}]`;
  }
  if (value === null) {
    return null;
  }
  // TypeScript doesn't narrow after the switch: only objects are left.
  const object = value as object;
  if (depth >= MAX_DEPTH) {
    return '[Too deep]';
  }
  // Only the objects on the current path count, so the same object may appear twice side by side.
  if (path.has(object)) {
    return '[Circular]';
  }
  path.add(object);
  try {
    return convertObject(object, conversion, depth, path);
  } catch {
    return '[Unconvertible]';
  } finally {
    path.delete(object);
  }
};

/** Converts attributes. Anything that isn't an object ends up in the field `value`. */
export const toAttributes = (value: unknown, conversion: Conversion): JsonObject => {
  const plain = toPlain(value, conversion);
  if (plain === undefined) {
    return {};
  }
  return isPlainObject(plain) ? (plain as JsonObject) : { value: plain };
};

const asText = (value: JsonValue): string => (typeof value === 'string' ? value : JSON.stringify(value));

/** Converts the result of an operation. A result is always an object, and `message` and `code` are always text. */
export const toResult = (value: unknown, conversion: Conversion): Result => {
  const plain = toPlain(value, conversion) ?? null;
  if (!isPlainObject(plain)) {
    return { message: asText(plain) };
  }
  const result = plain as Result;
  for (const key of ['message', 'code'] as const) {
    const field = result[key] as JsonValue | undefined;
    if (field !== undefined && typeof field !== 'string') {
      result[key] = asText(field);
    }
  }
  return result;
};
