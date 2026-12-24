# olo-logger

A small structured logger for the server and the browser. It records your app as operations with an outcome and a result, so every log line has the same structure, and the lines of one request can be grouped across browser and backend.

The core has no dependency apart from `olo-platform`, and is about 3 kB in a browser bundle, minified and gzipped.

> [!NOTE]
> This repository is a public distribution mirror of `olo-logger`. Core development takes place in a private monorepo; commits here correspond to tagged releases and verified syncs.

## Installation

```sh
npm install olo-logger
```

The package is ESM only. `olo-logger` runs in browsers and server runtimes. `olo-logger/file` needs Node.

## Create the logger

Create one logger in your app, and pass it to the code that logs:

```ts
import { createLogger, jsonOutput } from 'olo-logger';
import { fileOutput } from 'olo-logger/file';

const logger = createLogger({
  app: 'olo-content',
  outputs: [
    jsonOutput({ level: 'info' }),
    fileOutput({ path: 'logs/olo-content.log' }),
  ],
});
```

| Option | Meaning | Default |
| --- | --- | --- |
| `app` | The name of your app, in every record | required |
| `outputs` | Where records go | required |
| `converters` | Turn your own types into plain data, see [Converters](#converters) | `[]` |
| `isRejection` | Decides whether a thrown value means `rejected` instead of `failed` | always `false` |
| `successLevel` | Returns the level of operations that succeed, by their name, see [Outcomes](#outcomes-and-results) | always `'info'` |
| `redact` | Names of more fields to hide, see [Redaction](#redaction) | `[]` |
| `context` | A function that returns attributes for every record | none |
| `onError` | Called when an output fails. Logging itself never throws. | `console.error` |

Before your app stops, call `await logger.close()`. It waits until every output has written its records.

## Operations

An operation is a piece of work with a name, a duration and an outcome. `run` runs your function, measures it and records how it ended:

```ts
const entity = await logger.run('entity.save', { attributes: { entity: id } }, async (op) => {
  op.debug('Validated');
  const saved = await db.save(data);
  op.succeed({ created: 1 });
  return saved;
});
```

- `run` returns what your function returns, also a promise.
- If the function returns, the outcome is `success`.
- If it throws, the outcome is `rejected` or `failed`, and `run` throws the same value again.
- Your function may end the operation itself with `op.succeed(summary)`, `op.reject(result)` or `op.fail(error)`.

For work that doesn't fit into one function, start the operation yourself and end it once:

```ts
const op = logger.start('db.connect');
op.succeed({ message: 'Connected', collections: 4 });
// or op.reject(validationError), or op.fail(error)
```

Operations started from an operation become its children, so one request forms a tree:

```text
request GET /entities/sam   success  85 ms
├─ entity.load              success  12 ms
└─ entity.save              failed   70 ms
   └─ db.write              failed   68 ms
```

### Outcomes and results

| Outcome | Meaning | Result | Level |
| --- | --- | --- | --- |
| `success` | It did what it should | The summary passed to `succeed`, if any | `info` |
| `rejected` | The caller made a mistake, such as invalid input | The validation error | `warn` |
| `failed` | It went wrong on our side | The error | `error` |

A result is always an object. A text is always in `message`, and a code always in `code`, as a string.

`isRejection` tells the logger which thrown values are rejections:

```ts
createLogger({ app, outputs, isRejection: (value) => value instanceof ValidationError });
```

Set `level` in the options of `run` or `start` to replace the level that follows from the outcome, for example for a health check that is expected to fail during startup.

A request to a server can consist of many operations, such as database queries. With `successLevel`, the app chooses which of them are written at `info` when they succeed:

```ts
createLogger({ app, outputs, successLevel: (operation) => (operation.startsWith('db.') ? 'debug' : 'info') });
```

Operations that are rejected or fail keep their level, and so does an operation with a `level` of its own.

### Name operations

Use lowercase words joined by dots, from general to specific: `entity.save`, `db.write`. Name the work, not the result: `entity.save`, not `entity.saved`.

### Errors

Let errors pass through. The operation they happen in records them, and every operation around it records that it failed. The full error, with its stack, is written only once. The operations around it get its `name`, its `message` and `recordedIn`, the `spanId` of the operation that has the full error.

Code in between can add what it knows:

```ts
throw new Error(`Could not save entity ${id}`, { cause: error });
```

Catch an error only where you handle it, for example to retry or to answer the request.

## Notes and events

Notes are texts written during an operation. They carry the operation's name and ids:

```ts
op.debug('Validated', { fields: 12 });
op.warn('Cache is cold');
```

The levels are `debug`, `info`, `warn`, `error` and `fatal`. `fatal` doesn't stop the app. Notes can also be written outside any operation, but then they can't be grouped. Running the start of your app as an operation helps.

An event is something that happened at one moment, such as a user opening a page. It is recorded as an operation without duration, and output levels don't filter it:

```ts
logger.event('entity.opened', { entity: id });
```

Attributes can be a function. It is only called if the record is written:

```ts
op.debug('Query result', () => ({ rows: describe(rows) }));
```

## Child loggers

A child adds attributes to every record and shares everything else with its parent:

```ts
const log = logger.child({ package: 'olo-mongo-client' });
```

Its attributes are converted once, when the child is created. The attributes of a call win over those of the child, which win over `context`.

## Records

Every record has the same structure:

```json
{
  "time": "2026-12-18T09:12:00.000Z",
  "sequence": 42,
  "app": "olo-content",
  "level": "error",
  "operation": "entity.save",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "spanId": "00f067aa0ba902b7",
  "parentId": "b7ad6b7169203331",
  "outcome": "failed",
  "duration": 70.25,
  "result": { "name": "MongoServerError", "message": "E11000 duplicate key", "code": "11000", "stack": "…" },
  "attributes": { "entity": "lotr/sam" }
}
```

| Field | When |
| --- | --- |
| `time`, `sequence`, `app`, `level` | Always. `sequence` counts the records of one logger, for clocks that can't be trusted. |
| `operation`, `traceId`, `spanId`, `parentId` | In operations, their notes and events. `parentId` only if there is a parent. |
| `outcome` | At the end of an operation, and in events |
| `duration` | At the end of an operation, in milliseconds |
| `result` | At the end of an operation, if there is one |
| `message` | In notes |
| `attributes` | If there are any |

## Outputs

| Output | Import | Writes | Default level |
| --- | --- | --- | --- |
| `jsonOutput()` | `olo-logger` | One line of JSON per record, through `console.log` | `info` |
| `consoleOutput()` | `olo-logger` | Readable lines for people, with the data as objects the browser can expand | `info` |
| `memoryOutput()` | `olo-logger` | Records into its `records` array, for tests | `debug` |
| `fileOutput(options)` | `olo-logger/file` | One line of JSON per record into a file, with rotation | `info` |

Each output takes the records of its level and above. An output can be any object with a `write(record)` method. Optional members are `level`, `accepts(record)`, `start(reportError)`, `flush()` and `close()`. `accepts` can leave out records, for example events while a user hasn't agreed to tracking:

```ts
const analytics = { ...myAnalyticsOutput, accepts: (record) => hasConsent() || record.outcome === undefined };
```

All outputs get the same record object, so an output must not change it.

### Log files

```ts
fileOutput({ path: 'logs/olo-content.log', rotate: 'weekly', maxSize: 50 * 1024 * 1024, keep: 5 });
```

| Option | Meaning | Default |
| --- | --- | --- |
| `path` | The current file. Old files are `olo-content.log.1` (the newest) to `.5`. | required |
| `rotate` | A new file every `daily` or `weekly`, in UTC. Weeks start on Monday. | `'weekly'` |
| `maxSize` | Starts a new file early when this size in bytes would be exceeded | 50 MB |
| `keep` | Number of old files | 5 |
| `level` | The lowest level | `'info'` |

- Records are written in the background, in order. `logger.flush()` waits until they are in the file.
- If the disk can't keep up, more than 10,000 waiting records are dropped, and `onError` gets their number.
- Use one path per process. Two processes rotating the same file lose records.
- Records still waiting when a process is killed are lost. Close the logger when the app stops.

## Traces across browser and backend

A trace groups everything one action causes. Pass it to your backend in the standard `traceparent` header of [W3C Trace Context](https://www.w3.org/TR/trace-context/):

```ts
import { formatTraceparent, parseTraceparent } from 'olo-logger';

// Browser
await logger.run('entity.save-clicked', async (op) => {
  await fetch(url, { method: 'POST', headers: { traceparent: formatTraceparent(op.trace) } });
});

// Backend: continues the trace, or starts a new one if the header is missing or invalid
await logger.run('request', { parent: parseTraceparent(request.headers.get('traceparent')) }, handle);
```

- Send the header only to your own backends. A backend on another origin has to allow it in CORS.
- Ids and logs from a browser can be faked. Don't use them for security or billing.
- A session id is not part of the trace. Add it with `logger.child({ sessionId })`.

## Converters

The logger turns every value into plain JSON before an output gets it:

| Value | Becomes |
| --- | --- |
| Errors | `name`, `message`, `code`, own fields, `stack`, `cause` and the `errors` of an `AggregateError` |
| Objects with `toJSON`, such as dates | What `toJSON` returns |
| Other class instances | Their class name, such as `"[Socket]"` |
| Bigints and symbols | Text |
| Functions | `"[Function name]"` |
| `NaN` and infinite numbers | `null` |
| Circular references | `"[Circular]"` |
| A value whose conversion throws | `"[Unconvertible]"` |

Text longer than 10,000 characters, lists longer than 100 items and objects nested deeper than 10 levels are cut off, and the cut is marked.

Add a converter for a type of your own. It is tried before the built-in conversions, at any depth:

```ts
import type { Converter } from 'olo-logger';

const money: Converter<Money> = {
  matches: (value): value is Money => value instanceof Money,
  convert: (value) => `${value.amount} ${value.currency}`,
};

createLogger({ app, outputs, converters: [money] });
```

## Redaction

Fields with these names are replaced by `"[redacted]"`, at any depth and in any case: `authorization`, `cookie`, `set-cookie`, `password`, `token`, `secret`, `apiKey` and `x-api-key`. The `redact` option adds names:

```ts
createLogger({ app, outputs, redact: ['iban'] });
```

Redaction doesn't look inside text. A password in a message or a URL stays visible, so put data into attributes.

## In a package

A package accepts a logger and stays silent without one:

```ts
import { type Logger, silentLogger } from 'olo-logger';

export class MongoSetup {
  readonly #logger: Logger;

  constructor({ logger = silentLogger }: { logger?: Logger } = {}) {
    this.#logger = logger.child({ package: 'olo-mongo-client' });
  }

  setup(): Promise<void> {
    return this.#logger.run('db.setup', async (op) => {
      await op.run('db.collections', () => this.createCollections());
    });
  }
}
```

`silentLogger` writes nothing, but still runs operations and creates traces.

## Moving from 0.1 to 0.2

Version 0.2 is a rewrite without bunyan.

| 0.1 | 0.2 |
| --- | --- |
| `new OloLog().logger`, shared by all code | `createLogger(...)`, created once by the app and passed on |
| `env: 'development'` or `'production'` | A `level` per output |
| `name` | `app` |
| `path`, `OLO_APP_LOG_DIR` | `fileOutput({ path })` |
| `logger.info(context, 'text')` | `logger.info('text', attributes)`, or better an operation |
| `logger.error(error)` | Let the error end the operation, or `op.fail(error)` |
| `jsonFilter: 'Koa'` | Removed. Log chosen fields of the request instead of the whole context. |
| `logReadRequest`, `logWriteRequest`, `ActionType` | Removed. Run the request as an operation, and add a summary with `op.succeed`. |

## Development

```sh
npm install
npm test
npm run typecheck
npm run build
```
