import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptsPdf, dataTransferHasFiles, hasPdfHeader } from '../src/lib/file-validation.ts';

test('PDF selection accepts extension or MIME independently', () => {
  for (const [file, accepted] of [
    [{name:'FILE.PDF', type:''}, true],
    [{name:'scan.pdf', type:'application/octet-stream'}, true],
    [{name:'document', type:'application/pdf'}, true],
    [{name:'file.pdf.exe', type:''}, false],
    [{name:'photo.png', type:'image/png'}, false],
    [{name:'', type:''}, false],
  ]) assert.equal(acceptsPdf(file), accepted);
});

test('drag and drop recognizes files without accepting text-only drags', () => {
  assert.equal(dataTransferHasFiles({types:['text/plain','Files']}), true);
  assert.equal(dataTransferHasFiles({types:['text/uri-list']}), false);
  assert.equal(dataTransferHasFiles({types:[]}), false);
});

test('PDF header check preserves the exact first-1024-byte boundary', () => {
  const marker = new TextEncoder().encode('%PDF-');
  const bytes = new Uint8Array(1050);
  assert.equal(hasPdfHeader(new Uint8Array()), false);
  assert.equal(hasPdfHeader(marker), true);
  bytes.set(marker,1019);
  assert.equal(hasPdfHeader(bytes), true);
  bytes.fill(0);
  bytes.set(marker,1020);
  assert.equal(hasPdfHeader(bytes), false);
  assert.equal(hasPdfHeader(bytes.subarray(1020)), true);
  assert.equal(hasPdfHeader(new TextEncoder().encode('%pdf-')), false);
});
