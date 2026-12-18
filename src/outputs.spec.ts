import { afterEach, describe, expect, it, vi } from 'vitest';
import { consoleOutput, createLogger, jsonOutput, memoryOutput } from './index.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('jsonOutput', () => {
  it('writes one line of JSON per record', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    createLogger({ app: 'test', outputs: [jsonOutput()] }).info('Started', { port: 3000 });
    expect(log).toHaveBeenCalledOnce();
    const [line] = log.mock.calls[0] ?? [];
    expect(JSON.parse(line as string)).toMatchObject({ app: 'test', message: 'Started', attributes: { port: 3000 } });
    expect(line).not.toContain('\n');
  });

  it('uses info as the default level', () => {
    expect(jsonOutput().level).toBe('info');
    expect(jsonOutput({ level: 'debug' }).level).toBe('debug');
  });
});

describe('consoleOutput', () => {
  it('writes a line for people, and the data as objects', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logger = createLogger({ app: 'test', outputs: [consoleOutput()] });
    logger.start('entity.save', { attributes: { entity: 'lotr/sam' } }).fail(new Error('Disk full'));

    const [line, result, attributes] = error.mock.calls[0] ?? [];
    expect(line).toMatch(/^\d\d:\d\d:\d\d\.\d{3} ERROR entity\.save failed [\d.]+ ms Disk full$/);
    expect(result).toMatchObject({ message: 'Disk full' });
    expect(attributes).toEqual({ entity: 'lotr/sam' });
  });

  it('uses the console method of the level', () => {
    const mute = (method: 'debug' | 'info' | 'warn' | 'error') =>
      vi.spyOn(console, method).mockImplementation(() => {});
    const spies = { debug: mute('debug'), info: mute('info'), warn: mute('warn'), error: mute('error') };
    const logger = createLogger({ app: 'test', outputs: [consoleOutput({ level: 'debug' })] });
    logger.debug('a');
    logger.info('b');
    logger.warn('c');
    logger.error('d');
    logger.fatal('e');
    expect(spies.debug.mock.calls[0]?.[0]).toMatch(/DEBUG a$/);
    expect(spies.info.mock.calls[0]?.[0]).toMatch(/INFO b$/);
    expect(spies.warn.mock.calls[0]?.[0]).toMatch(/WARN c$/);
    expect(spies.error.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(/ERROR d$/),
      expect.stringMatching(/FATAL e$/),
    ]);
  });

  it('passes no data if there is none', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    createLogger({ app: 'test', outputs: [consoleOutput()] }).info('Started');
    expect(info.mock.calls[0]).toHaveLength(1);
  });
});

describe('memoryOutput', () => {
  it('collects every level by default', () => {
    const output = memoryOutput();
    createLogger({ app: 'test', outputs: [output] }).debug('a');
    expect(output.records).toHaveLength(1);
  });
});
