import assert from 'node:assert/strict';
import test from 'node:test';
import { revisionOf } from '../src/runtime-manifest.ts';

const revision = 'ecd685adc6a19c47b3b3310586644db9d1e5e828';

test('a build is named by the commit it was made from', () => {
  const of = (source: unknown) => revisionOf({ app: { source } });
  assert.equal(of({ revision, modified: false }), 'ecd685a');
  assert.equal(of({ revision, modified: true }), 'ecd685a, modified');
  // A source archive has no Git metadata, and a run from source has no manifest.
  assert.equal(of({ revision: null, modified: null }), null);
  for (const source of [undefined, null, 7, { revision: '<b>1</b>' }, { revision: 'ecd685a' }]) assert.equal(of(source), null);
  for (const manifest of [null, {}, { app: null }, { app: 'x' }]) assert.equal(revisionOf(manifest), null);
});
