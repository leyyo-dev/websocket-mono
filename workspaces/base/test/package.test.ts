import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';

describe('package', () => {
  test('[websocket-t52] loads', async () => {
    assert.notEqual(await import('@leyyo/websocket'), undefined);
  });

  test('[websocket-t186] the package never imports @leyyo/app-infra: no dependency, no import in its source', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as Record<string, unknown>;
    for (const section of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ]) {
      const names = Object.keys(manifest[section] ?? {});
      assert.ok(!names.includes('@leyyo/app-infra'), section);
    }
    const source = new URL('../src/', import.meta.url);
    const files = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter((f) =>
      f.endsWith('.ts'),
    );
    assert.ok(files.length > 0);
    for (const file of files) {
      const text = readFileSync(new URL(file, source), 'utf8');
      assert.ok(!/from\s+['"]@leyyo\/app-infra|import\(\s*['"]@leyyo\/app-infra/.test(text), file);
    }
  });
});
