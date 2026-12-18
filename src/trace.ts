import { runtime } from './runtime.js';
import type { Trace } from './types.js';

const ALL_ZERO = /^0+$/;
const TRACE_ID = /^[\da-f]{32}$/;
const SPAN_ID = /^[\da-f]{16}$/;
const TRACEPARENT = /^([\da-f]{2})-([\da-f]{32})-([\da-f]{16})-([\da-f]{2})(-.*)?$/;

const randomHex = (bytes: number): string => {
  let hex = '';
  for (const byte of runtime.crypto.getRandomValues(new Uint8Array(bytes))) {
    hex += byte.toString(16).padStart(2, '0');
  }
  // An id of zeros is invalid. The chance is tiny, but it costs one line.
  return ALL_ZERO.test(hex) ? randomHex(bytes) : hex;
};

/** Creates the ids of a new operation. With a parent, the operation joins the parent's trace. */
export const createTrace = (parent?: Trace): Trace => ({
  traceId: parent?.traceId ?? randomHex(16),
  spanId: randomHex(8),
  sampled: parent?.sampled ?? true,
});

/**
 * Reads a `traceparent` header in the format of W3C Trace Context.
 *
 * Returns `undefined` for anything that isn't a valid header, so a missing or broken header starts a new trace.
 *
 * @example
 * parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01');
 * // { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7', sampled: true }
 */
export const parseTraceparent = (header: unknown): Trace | undefined => {
  if (typeof header !== 'string') {
    return undefined;
  }
  const match = TRACEPARENT.exec(header.trim());
  if (!match) {
    return undefined;
  }
  const [, version, traceId, spanId, flags, rest] = match as unknown as [
    string,
    string,
    string,
    string,
    string,
    string?,
  ];
  // Version ff is forbidden. Version 00 has exactly four parts. Later versions may add parts at the end.
  if (version === 'ff' || (version === '00' && rest !== undefined) || ALL_ZERO.test(traceId) || ALL_ZERO.test(spanId)) {
    return undefined;
  }
  return { traceId, spanId, sampled: (Number.parseInt(flags, 16) & 1) === 1 };
};

/**
 * Writes a trace as a `traceparent` header. Send it only to your own backends.
 *
 * @throws TypeError if the ids are not valid.
 */
export const formatTraceparent = (trace: Trace): string => {
  const { traceId, spanId, sampled } = trace;
  if (!TRACE_ID.test(traceId) || !SPAN_ID.test(spanId) || ALL_ZERO.test(traceId) || ALL_ZERO.test(spanId)) {
    throw new TypeError('formatTraceparent needs a trace with valid ids.');
  }
  return `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`;
};
