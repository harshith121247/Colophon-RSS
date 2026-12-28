// Proves the architecture rules in eslint.config.js actually fire (Phase 0 exit criterion).
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { beforeAll, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

// Snippets are virtual files, so type-aware rules are switched off for this test only;
// the rules under test do not need type information.
const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfig: [tseslint.configs.disableTypeChecked],
});

// ESLint's first run loads the config and every plugin, which takes several seconds on a
// slow CI runner. Pay that once here so the individual checks stay fast.
beforeAll(async () => {
  await eslint.lintText('export {};\n', {
    filePath: join(repoRoot, 'packages/core/src/warmup.ts'),
  });
}, 60_000);

async function ruleIds(relativePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: join(repoRoot, relativePath) });
  return (result?.messages ?? []).map((m) => m.ruleId ?? 'fatal');
}

describe('outbound HTTP must go through @colophon/fetcher', () => {
  it('rejects global fetch in a domain package', async () => {
    const ids = await ruleIds(
      'packages/core/src/bad.ts',
      `export const load = () => fetch('https://example.com');\n`,
    );
    expect(ids).toContain('no-restricted-globals');
  });

  it('rejects importing undici in an app', async () => {
    const ids = await ruleIds(
      'apps/api/src/bad.ts',
      `import { request } from 'undici';\nexport { request };\n`,
    );
    expect(ids).toContain('no-restricted-imports');
  });

  it('rejects http.request but allows creating a server', async () => {
    const bad = await ruleIds(
      'apps/worker/src/bad.ts',
      `import { request } from 'node:http';\nexport { request };\n`,
    );
    expect(bad).toContain('no-restricted-imports');
    const ok = await ruleIds(
      'apps/worker/src/ok.ts',
      `import { createServer } from 'node:http';\nexport const s = createServer();\n`,
    );
    expect(ok).not.toContain('no-restricted-imports');
  });

  it('allows fetch inside the fetcher package', async () => {
    const ids = await ruleIds(
      'packages/fetcher/src/client.ts',
      `export const load = () => fetch('https://example.com');\n`,
    );
    expect(ids).not.toContain('no-restricted-globals');
  });
});

describe('dependency direction', () => {
  it.each(['fetcher', 'feed-normalizer', 'content', 'query-lang', 'rate-limit'])(
    'rejects %s importing @colophon/db or @colophon/core',
    async (pkg) => {
      for (const target of ['@colophon/db', '@colophon/core']) {
        const ids = await ruleIds(
          `packages/${pkg}/src/bad.ts`,
          `import { packageInfo } from '${target}';\nexport { packageInfo };\n`,
        );
        expect(ids).toContain('no-restricted-imports');
      }
    },
  );

  it('allows core to import db', async () => {
    const ids = await ruleIds(
      'packages/core/src/ok.ts',
      `import { packageInfo } from '@colophon/db';\nexport { packageInfo };\n`,
    );
    expect(ids).not.toContain('no-restricted-imports');
  });

  it('rejects packages importing apps', async () => {
    const ids = await ruleIds(
      'packages/core/src/bad.ts',
      `import { x } from '@colophon/api';\nexport { x };\n`,
    );
    expect(ids).toContain('no-restricted-imports');
  });

  it('rejects @colophon/testing in production code but allows it in tests', async () => {
    const code = `import { FakeClock } from '@colophon/testing';\nexport { FakeClock };\n`;
    expect(await ruleIds('apps/scheduler/src/bad.ts', code)).toContain('no-restricted-imports');
    expect(await ruleIds('apps/scheduler/src/ok.test.ts', code)).not.toContain(
      'no-restricted-imports',
    );
  });
});

describe('the SSRF guard cannot be loosened from production code', () => {
  it('rejects importing the test-only address policy outside tests', async () => {
    const code = `import { allowFixtureServer } from '@colophon/fetcher/testing';\nexport { allowFixtureServer };\n`;
    expect(await ruleIds('apps/worker/src/bad.ts', code)).toContain('no-restricted-imports');
    expect(await ruleIds('packages/fetcher/src/bad.ts', code)).toContain('no-restricted-imports');
    expect(await ruleIds('apps/worker/src/fetch.int.test.ts', code)).not.toContain(
      'no-restricted-imports',
    );
  });
});

describe('time and randomness are injected in core', () => {
  it.each([
    ['new Date()', 'export const now = () => new Date();\n'],
    ['Date.now()', 'export const now = () => Date.now();\n'],
    ['Math.random()', 'export const r = () => Math.random();\n'],
  ])('rejects %s in packages/core', async (_label, code) => {
    expect(await ruleIds('packages/core/src/bad.ts', code)).toContain('no-restricted-syntax');
  });

  it('still allows new Date(value) for parsing', async () => {
    const ids = await ruleIds(
      'packages/core/src/ok.ts',
      `export const parse = (s: string) => new Date(s);\n`,
    );
    expect(ids).not.toContain('no-restricted-syntax');
  });
});
