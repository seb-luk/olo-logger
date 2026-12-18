/**
 * The global APIs the core uses beyond standard JavaScript. Browsers and server runtimes all have them.
 *
 * They are typed here, because the core is compiled without DOM and Node types.
 */
interface Runtime {
  readonly console: {
    log(...data: unknown[]): void;
    debug(...data: unknown[]): void;
    info(...data: unknown[]): void;
    warn(...data: unknown[]): void;
    error(...data: unknown[]): void;
  };
  readonly crypto: { getRandomValues<T extends Uint8Array>(array: T): T };
  readonly performance: { now(): number };
}

export const runtime = globalThis as unknown as Runtime;
