import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build, type Rolldown } from 'vite';
import { expect, it } from 'vitest';

const LIMIT = 3 * 1024;
const platformSource = join(import.meta.dirname, '../../olo-platform/src/index.ts');

it('keeps the core at most 3 kB, minified and gzipped, including olo-platform', async () => {
  // In the standalone repository, olo-platform comes from node_modules.
  const result = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: existsSync(platformSource) ? { alias: { 'olo-platform': platformSource } } : {},
    // Built like an app, because a library build keeps whitespace. The exports stay, so nothing is dropped as unused.
    build: {
      write: false,
      minify: true,
      rolldownOptions: { input: join(import.meta.dirname, 'index.ts'), preserveEntrySignatures: 'strict' },
    },
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];

  const [output] = Array.isArray(result) ? result : [result];
  const code = output?.output.find((chunk) => chunk.type === 'chunk')?.code ?? '';
  expect(code).toContain('createLogger');
  expect(code).not.toMatch(/from\s*["']node:/);
  expect(gzipSync(code, { level: 9 }).length).toBeLessThanOrEqual(LIMIT);
}, 20_000);
