import { describe, expect, it } from 'vitest';
import { type Converter, createLogger, type LoggerOptions, memoryOutput } from './index.js';

/** Writes the value as an attribute and returns what was recorded. */
const convert = (value: unknown, options: Partial<LoggerOptions> = {}) => {
  const output = memoryOutput();
  createLogger({ app: 'test', outputs: [output], ...options }).info('a', { value });
  const { value: converted } = output.records[0]?.attributes ?? {};
  return converted;
};

describe('values', () => {
  it('keeps JSON values', () => {
    const value = { text: 'a', number: 1.5, yes: true, nothing: null, list: [1, 'b'], nested: { deep: [{}] } };
    expect(convert(value)).toEqual(value);
  });

  it('leaves out undefined fields, and turns undefined in lists into null', () => {
    expect(convert({ a: undefined, b: 1 })).toEqual({ b: 1 });
    expect(convert([undefined, 1])).toEqual([null, 1]);
  });

  it("turns numbers that JSON can't hold into null", () => {
    expect(convert([Number.NaN, Number.POSITIVE_INFINITY, -0])).toEqual([null, null, -0]);
  });

  it('turns bigints and symbols into text', () => {
    expect(convert([10n ** 20n, Symbol('id')])).toEqual(['100000000000000000000', 'Symbol(id)']);
  });

  it('turns functions into a marker', () => {
    expect(convert([function save() {}, () => {}])).toEqual(['[Function save]', '[Function]']);
  });

  it('turns dates into ISO text', () => {
    expect(convert(new Date('2026-12-18T09:12:00Z'))).toBe('2026-12-18T09:12:00.000Z');
  });

  it('uses toJSON', () => {
    class Entity {
      readonly data = { id: 'lotr/sam' };
      toJSON() {
        return this.data;
      }
    }
    expect(convert(new Entity())).toEqual({ id: 'lotr/sam' });
  });

  it('turns other class instances into their name', () => {
    class Socket {
      readonly host = 'db';
    }
    expect(convert([new Socket(), new Map([['a', 1]]), Object.create({})])).toEqual(['[Socket]', '[Map]', '[Object]']);
  });

  it('accepts objects without a prototype', () => {
    const value = Object.assign(Object.create(null), { a: 1 });
    expect(convert(value)).toEqual({ a: 1 });
  });

  it('keeps a field named __proto__ as a field', () => {
    const value = JSON.parse('{"__proto__": {"polluted": true}}');
    const converted = convert(value) as Record<string, unknown>;
    expect(Object.getPrototypeOf(converted)).toBe(Object.prototype);
    expect(Object.keys(converted)).toEqual(['__proto__']);
    expect(Object.prototype).not.toHaveProperty('polluted');
  });

  it('turns non-object attributes into the field value', () => {
    const output = memoryOutput();
    const logger = createLogger({ app: 'test', outputs: [output] });
    logger.info('a', [1, 2] as unknown as Record<string, unknown>);
    expect(output.records[0]?.attributes).toEqual({ value: [1, 2] });
  });
});

describe('errors', () => {
  it('keeps name, message, code, stack, cause and own fields', () => {
    const cause = new Error('Socket closed');
    const error = Object.assign(new TypeError('Could not save', { cause }), { code: 'E_SAVE', entity: 'lotr/sam' });
    expect(convert(error)).toEqual({
      name: 'TypeError',
      message: 'Could not save',
      code: 'E_SAVE',
      entity: 'lotr/sam',
      stack: expect.any(String),
      cause: { name: 'Error', message: 'Socket closed', stack: expect.any(String) },
    });
  });

  it('turns a numeric code into text', () => {
    expect(convert(Object.assign(new Error('a'), { code: 11000 }))).toMatchObject({ code: '11000' });
  });

  it('keeps the errors of an AggregateError', () => {
    const error = new AggregateError([new Error('a'), new Error('b')], 'Both failed');
    expect(convert(error)).toMatchObject({
      name: 'AggregateError',
      message: 'Both failed',
      errors: [{ message: 'a' }, { message: 'b' }],
    });
  });

  it('marks a circular cause', () => {
    const error = new Error('a');
    error.cause = error;
    expect(convert(error)).toMatchObject({ cause: '[Circular]' });
  });
});

describe('limits', () => {
  it('marks circular references', () => {
    const value: { a: number; self?: unknown } = { a: 1 };
    value.self = value;
    expect(convert(value)).toEqual({ a: 1, self: '[Circular]' });
  });

  it('keeps the same object twice side by side', () => {
    const shared = { a: 1 };
    expect(convert({ x: shared, y: shared })).toEqual({ x: { a: 1 }, y: { a: 1 } });
  });

  it('marks values that are too deep', () => {
    let value: unknown = 'bottom';
    for (let index = 0; index < 20; index++) {
      value = { next: value };
    }
    expect(JSON.stringify(convert(value))).toContain('[Too deep]');
  });

  it('shortens long text', () => {
    const converted = convert('x'.repeat(10_050)) as string;
    expect(converted).toBe(`${'x'.repeat(10_000)}[50 more]`);
  });

  it('shortens long lists', () => {
    const converted = convert(Array.from({ length: 105 }, (_, index) => index)) as unknown[];
    expect(converted).toHaveLength(101);
    expect(converted.at(-1)).toBe('[5 more]');
  });

  it('marks a getter that throws, and keeps the other fields', () => {
    const value = {
      a: 1,
      get b() {
        throw new Error('boom');
      },
    };
    expect(convert(value)).toEqual({ a: 1, b: '[Unconvertible]' });
  });

  it('marks a toJSON that throws', () => {
    expect(
      convert({
        toJSON() {
          throw new Error('boom');
        },
      }),
    ).toBe('[Unconvertible]');
  });

  it('stops a toJSON that never ends', () => {
    const endless = { toJSON: (): unknown => ({ toJSON: endless.toJSON }) };
    expect(convert(endless)).toBe('[Too deep]');
  });
});

describe('converters', () => {
  class Money {
    constructor(
      readonly amount: number,
      readonly currency: string,
    ) {}
  }
  const money: Converter<Money> = {
    matches: (value): value is Money => value instanceof Money,
    convert: ({ amount, currency }) => `${amount} ${currency}`,
  };

  it('are applied at any depth', () => {
    expect(convert({ prices: [new Money(3, 'EUR')] }, { converters: [money] })).toEqual({ prices: ['3 EUR'] });
  });

  it('are tried before toJSON and the built-in conversions', () => {
    const error: Converter<Error> = {
      matches: (value): value is Error => value instanceof Error,
      convert: (value) => ({ short: value.message }),
    };
    expect(convert(new Error('a'), { converters: [error] })).toEqual({ short: 'a' });
  });

  it('convert their result again', () => {
    const wrapper: Converter<Money> = { ...money, convert: (value) => ({ price: new Date(value.amount) }) };
    expect(convert(new Money(0, 'EUR'), { converters: [wrapper] })).toEqual({ price: '1970-01-01T00:00:00.000Z' });
  });

  it('are marked if they throw', () => {
    const broken: Converter<Money> = {
      ...money,
      convert: () => {
        throw new Error('boom');
      },
    };
    expect(convert({ a: 1, price: new Money(3, 'EUR') }, { converters: [broken] })).toEqual({
      a: 1,
      price: '[Unconvertible]',
    });
  });
});

describe('redaction', () => {
  it('hides the default fields at any depth, in any case', () => {
    const value = {
      headers: { Authorization: 'Bearer x', Cookie: 'a=b', 'X-API-Key': 'k', accept: 'json' },
      user: { name: 'sam', password: 'secret', apiKey: 'k', token: 't', secret: 's' },
      'set-cookie': ['a=b'],
    };
    expect(convert(value)).toEqual({
      headers: { Authorization: '[redacted]', Cookie: '[redacted]', 'X-API-Key': '[redacted]', accept: 'json' },
      user: { name: 'sam', password: '[redacted]', apiKey: '[redacted]', token: '[redacted]', secret: '[redacted]' },
      'set-cookie': '[redacted]',
    });
  });

  it('hides more fields from the options, and keeps the defaults', () => {
    expect(convert({ IBAN: 'DE00', password: 'p' }, { redact: ['iban'] })).toEqual({
      IBAN: '[redacted]',
      password: '[redacted]',
    });
  });

  it('applies to the output of converters and errors', () => {
    const error = Object.assign(new Error('Request failed'), { config: { headers: { authorization: 'Bearer x' } } });
    expect(convert(error)).toMatchObject({ config: { headers: { authorization: '[redacted]' } } });
  });

  it('applies to attribute names, results and child attributes', () => {
    const output = memoryOutput();
    const logger = createLogger({ app: 'test', outputs: [output] });
    const child = logger.child({ token: 't' });
    child.info('a', { password: 'p' });
    child.start('b').succeed({ secret: 's' });
    expect(output.records[0]?.attributes).toEqual({ token: '[redacted]', password: '[redacted]' });
    expect(output.records[1]?.result).toEqual({ secret: '[redacted]' });
  });

  it("doesn't look inside text", () => {
    expect(convert('password=secret')).toBe('password=secret');
  });
});
