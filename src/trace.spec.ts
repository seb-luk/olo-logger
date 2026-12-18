import { describe, expect, it } from 'vitest';
import { formatTraceparent, parseTraceparent } from './index.js';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN_ID = '00f067aa0ba902b7';

describe('parseTraceparent', () => {
  it('reads a valid header', () => {
    expect(parseTraceparent(`00-${TRACE_ID}-${SPAN_ID}-01`)).toEqual({
      traceId: TRACE_ID,
      spanId: SPAN_ID,
      sampled: true,
    });
  });

  it('reads the sampled flag from the lowest bit', () => {
    expect(parseTraceparent(`00-${TRACE_ID}-${SPAN_ID}-00`)?.sampled).toBe(false);
    expect(parseTraceparent(`00-${TRACE_ID}-${SPAN_ID}-03`)?.sampled).toBe(true);
    expect(parseTraceparent(`00-${TRACE_ID}-${SPAN_ID}-02`)?.sampled).toBe(false);
  });

  it('ignores surrounding whitespace', () => {
    expect(parseTraceparent(` 00-${TRACE_ID}-${SPAN_ID}-01 `)?.traceId).toBe(TRACE_ID);
  });

  it('accepts extra parts in later versions', () => {
    expect(parseTraceparent(`01-${TRACE_ID}-${SPAN_ID}-01-future`)?.traceId).toBe(TRACE_ID);
  });

  it.each([
    ['not text', 42],
    ['missing', undefined],
    ['empty', ''],
    ['upper case', `00-${TRACE_ID.toUpperCase()}-${SPAN_ID}-01`],
    ['version ff', `ff-${TRACE_ID}-${SPAN_ID}-01`],
    ['extra parts in version 00', `00-${TRACE_ID}-${SPAN_ID}-01-extra`],
    ['a trace id of zeros', `00-${'0'.repeat(32)}-${SPAN_ID}-01`],
    ['a span id of zeros', `00-${TRACE_ID}-${'0'.repeat(16)}-01`],
    ['a short trace id', `00-${TRACE_ID.slice(1)}-${SPAN_ID}-01`],
    ['no flags', `00-${TRACE_ID}-${SPAN_ID}`],
  ])('returns undefined for %s', (_, header) => {
    expect(parseTraceparent(header)).toBeUndefined();
  });
});

describe('formatTraceparent', () => {
  it('writes version 00', () => {
    expect(formatTraceparent({ traceId: TRACE_ID, spanId: SPAN_ID, sampled: true })).toBe(
      `00-${TRACE_ID}-${SPAN_ID}-01`,
    );
    expect(formatTraceparent({ traceId: TRACE_ID, spanId: SPAN_ID, sampled: false })).toBe(
      `00-${TRACE_ID}-${SPAN_ID}-00`,
    );
  });

  it('is reversed by parseTraceparent', () => {
    const trace = { traceId: TRACE_ID, spanId: SPAN_ID, sampled: false };
    expect(parseTraceparent(formatTraceparent(trace))).toEqual(trace);
  });

  it('throws for invalid ids', () => {
    expect(() => formatTraceparent({ traceId: 'x', spanId: SPAN_ID, sampled: true })).toThrow(TypeError);
    expect(() => formatTraceparent({ traceId: TRACE_ID, spanId: '0'.repeat(16), sampled: true })).toThrow(TypeError);
  });
});
