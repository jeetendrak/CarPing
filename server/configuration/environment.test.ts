import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveCarPingEnvironment } from './environment.ts';

test('server environment selection requires an explicit valid value', () => {
  assert.equal(resolveCarPingEnvironment(' development '), 'development');
  assert.equal(resolveCarPingEnvironment(' staging '), 'staging');
  assert.equal(resolveCarPingEnvironment('production'), 'production');
  assert.throws(() => resolveCarPingEnvironment(undefined), /explicitly set/);
  assert.throws(() => resolveCarPingEnvironment(''), /explicitly set/);
  assert.throws(() => resolveCarPingEnvironment('preview'), /explicitly set/);
});
