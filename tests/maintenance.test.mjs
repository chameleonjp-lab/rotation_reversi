import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

test('documents use the checked-in online command and Pages workflow', () => {
  const check = JSON.parse(read('package.json')).scripts?.['test:online'];
  const parts = check?.split(' ') ?? [];
  assert.deepEqual(parts.slice(0, 2), ['node', '--test']);
  for (const path of parts.slice(2)) {
    assert.match(path, /^tests\/[\w-]+\.test\.mjs$/u);
    assert.ok(statSync(new URL(path, root), { throwIfNoEntry: false })?.isFile(), path);
  }
  assert.match(read('.github/workflows/online-check.yml'), /^\s+npm run test:online\s*$/mu);
  assert.match(read('worker/README.md'), /`npm run test:online`/u);
  assert.match(read('README.md'), /\]\(\.github\/workflows\/pages\.yml\)/u);
  assert.match(read('.github/workflows/pages.yml'), /actions\/upload-pages-artifact/u);
});
