import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import type { Rolldown } from 'vite';
import { UpdateChecker } from '../src/updateChecker.ts';

/** Answers each check with the next body; an Error stands for a failed request. */
function checkerWith(...bodies: unknown[]) {
  const counts = { requests: 0, updates: 0 };
  const checker = new UpdateChecker(
    'one',
    async () => {
      const body = bodies[counts.requests++];
      if (body instanceof Error) throw body;
      return body;
    },
    () => counts.updates++,
  );
  return { checker, counts };
}

test('a different version is announced once, and then no longer asked for', async () => {
  const { checker, counts } = checkerWith({ version: 'one' }, { version: 'two' }, { version: 'three' });
  await checker.check();
  assert.deepEqual(counts, { requests: 1, updates: 0 });
  await checker.check();
  await checker.check();
  assert.deepEqual(counts, { requests: 2, updates: 1 });
});

test('failed requests and odd answers are not updates, and later checks go on', async () => {
  const bad = [new Error('offline'), null, 'two', {}, { version: '' }, { version: 2 }];
  const { checker, counts } = checkerWith(...bad, { version: 'two' });
  for (let i = 0; i < bad.length; i++) await checker.check();
  assert.equal(counts.updates, 0);
  await checker.check();
  assert.equal(counts.updates, 1);
});

test('checks at the same moment share one request', async () => {
  const { checker, counts } = checkerWith({ version: 'two' }, { version: 'two' });
  await Promise.all([checker.check(), checker.check()]);
  assert.deepEqual(counts, { requests: 1, updates: 1 });
});

test('each build has its own version, the same in version.json as in the bundle', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const versions: string[] = [];
  for (let i = 0; i < 2; i++) {
    const result = (await build({ root, logLevel: 'silent', build: { write: false } })) as Rolldown.RolldownOutput;
    const file = result.output.find((item) => item.fileName === 'version.json');
    assert.ok(file?.type === 'asset');
    const { version } = JSON.parse(String(file.source)) as { version: string };
    const code = result.output.map((item) => (item.type === 'chunk' ? item.code : '')).join('');
    assert.ok(version && code.includes(version));
    assert.ok(!code.includes('__APP_VERSION__'));
    versions.push(version);
  }
  assert.notEqual(versions[0], versions[1]);
});
