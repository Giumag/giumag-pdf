import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadBytes, downloadPdf } from '../src/lib/download.ts';

function mockDownload(t, shouldThrow = false) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  let blob;
  const anchor = {
    style: {},
    click() {
      calls.push('click');
      if (shouldThrow) throw new Error('simulated download failure');
    },
    remove() { calls.push('remove'); },
  };
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement(tag) {
        assert.equal(tag, 'a');
        return anchor;
      },
      body: { appendChild(element) { assert.equal(element, anchor); calls.push('append'); } },
    },
  });
  t.after(() => {
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument);
    else delete globalThis.document;
  });
  t.mock.method(URL, 'createObjectURL', value => {
    blob = value;
    return 'blob:local-test';
  });
  t.mock.method(URL, 'revokeObjectURL', value => {
    assert.equal(value, 'blob:local-test');
    calls.push('revoke');
  });
  return { calls, anchor, getBlob: () => blob };
}

test('PDF download preserves only the requested bytes, MIME and filename', async t => {
  const mock = mockDownload(t);
  const source = Uint8Array.of(9, 1, 2, 3, 8);
  downloadPdf(source.subarray(1, 4), 'originale.pdf');
  source.fill(0);
  assert.equal(mock.anchor.download, 'originale.pdf');
  assert.equal(mock.anchor.href, 'blob:local-test');
  assert.equal(mock.anchor.style.display, 'none');
  assert.equal(mock.getBlob().type, 'application/pdf');
  assert.deepEqual(new Uint8Array(await mock.getBlob().arrayBuffer()), Uint8Array.of(1, 2, 3));
  assert.deepEqual(mock.calls, ['append', 'click', 'remove']);
  t.mock.timers.tick(1499);
  assert.equal(mock.calls.includes('revoke'), false);
  t.mock.timers.tick(1);
  assert.deepEqual(mock.calls, ['append', 'click', 'remove', 'revoke']);
});

test('generic download keeps supplied MIME and releases resources after click errors', t => {
  const mock = mockDownload(t, true);
  assert.throws(() => downloadBytes(Uint8Array.of(1), 'application/zip', 'pagine.zip'), /simulated/);
  assert.equal(mock.anchor.download, 'pagine.zip');
  assert.equal(mock.getBlob().type, 'application/zip');
  assert.deepEqual(mock.calls, ['append', 'click', 'remove']);
  t.mock.timers.tick(1500);
  assert.deepEqual(mock.calls, ['append', 'click', 'remove', 'revoke']);
});
