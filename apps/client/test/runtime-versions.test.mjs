import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

test('React and React DOM resolve to the same runtime version', () => {
  const react = require('react/package.json').version;
  const reactDom = require('react-dom/package.json').version;
  assert.equal(react, reactDom, 'React and its DOM renderer must be updated together');
});
