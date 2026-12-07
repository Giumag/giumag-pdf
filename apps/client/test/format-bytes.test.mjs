import test from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes, formatCompactBytes } from '../src/lib/format-bytes.ts';

test('standard byte formatting retains existing units and precision', () => {
  for (const [bytes, expected] of [[0,'0 B'],[1023,'1023 B'],[1024,'1.0 KB'],[1536,'1.5 KB'],[10240,'10 KB'],[1048576,'1.0 MB'],[1073741824,'1.0 GB']]) assert.equal(formatBytes(bytes),expected);
});
test('compact byte formatting retains OCR and forms display', () => {
  for (const [bytes, expected] of [[0,'0 B'],[1023,'1023 B'],[1024,'1 KB'],[1536,'2 KB'],[1048576,'1.0 MB'],[1073741824,'1024.0 MB']]) assert.equal(formatCompactBytes(bytes),expected);
});
