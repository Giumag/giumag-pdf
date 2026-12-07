import test from 'node:test';
import assert from 'node:assert/strict';
import { runOneShotWorker } from '../src/lib/one-shot-worker.ts';

class FakeWorker extends EventTarget {
  terminated = 0;
  sent = [];
  postMessage(request, transfer) { this.sent.push({ request, transfer }); }
  terminate() { this.terminated++; }
  reply(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
}

function start(worker, extra = {}) {
  const input = new ArrayBuffer(8);
  const promise = runOneShotWorker({
    create: () => worker,
    request: { id: 1, input },
    transfer: [input],
    label: 'QA worker',
    timeoutMs: 1000,
    decode: data => {
      if (data.id !== 1) return undefined;
      if (!data.ok) throw new Error(data.error);
      return { value: data.result };
    },
    ...extra,
  });
  return { promise, input };
}

test('ignores unrelated replies, resolves once and disposes listeners', async () => {
  const worker = new FakeWorker();
  const { promise, input } = start(worker);
  assert.deepEqual(worker.sent, [{ request: { id: 1, input }, transfer: [input] }]);
  worker.reply({ id: 9, ok: true, result: 99 });
  assert.equal(worker.terminated, 0);
  worker.reply({ id: 1, ok: true, result: 42 });
  assert.equal(await promise, 42);
  worker.reply({ id: 1, ok: false, error: 'late failure' });
  assert.equal(worker.terminated, 1);
});

test('rejects worker failures and decoding exceptions', async () => {
  const worker = new FakeWorker();
  const { promise } = start(worker);
  worker.reply({ id: 1, ok: false, error: 'processing failed' });
  await assert.rejects(promise, /processing failed/);
  assert.equal(worker.terminated, 1);
  const invalid = new FakeWorker();
  const next = start(invalid);
  invalid.reply(null);
  await assert.rejects(next.promise, TypeError);
  assert.equal(invalid.terminated, 1);
});

test('rejects error and messageerror events', async () => {
  for (const type of ['error', 'messageerror']) {
    const worker = new FakeWorker();
    const { promise } = start(worker);
    worker.dispatchEvent(new Event(type));
    await assert.rejects(promise, /QA worker/);
    assert.equal(worker.terminated, 1);
  }
});

test('rejects silent workers at deadline and ignores late replies', async () => {
  const worker = new FakeWorker();
  const { promise } = start(worker, { timeoutMs: 10 });
  await assert.rejects(promise, /tempo massimo/);
  worker.reply({ id: 1, ok: true, result: 42 });
  assert.equal(worker.terminated, 1);
});

test('terminates on synchronous postMessage failure and rejects constructor failure', async () => {
  const worker = new FakeWorker();
  worker.postMessage = () => { throw new Error('clone failure'); };
  await assert.rejects(start(worker).promise, /clone failure/);
  assert.equal(worker.terminated, 1);
  await assert.rejects(start(new FakeWorker(), { create: () => { throw new Error('constructor failure'); } }).promise, /constructor failure/);
});

test('abort terminates the worker once; pre-abort avoids creating one', async () => {
  const controller = new AbortController();
  const worker = new FakeWorker();
  const { promise } = start(worker, { signal: controller.signal });
  controller.abort();
  await assert.rejects(promise, { name: 'AbortError' });
  assert.equal(worker.terminated, 1);
  let created = false;
  await assert.rejects(start(worker, { signal: controller.signal, create: () => { created = true; return worker; } }).promise, { name: 'AbortError' });
  assert.equal(created, false);
});

test('only explicit progress renews the one-shot inactivity deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = new FakeWorker();
  const { promise } = start(worker, { timeoutMs: 100, decode: data => data.progress ? { progress: true } : data.done ? { value: 42 } : undefined });
  t.mock.timers.tick(80);
  worker.reply({ progress: true });
  t.mock.timers.tick(80);
  assert.equal(worker.terminated, 0);
  worker.reply({ done: true });
  assert.equal(await promise, 42);
  t.mock.timers.tick(200);
  assert.equal(worker.terminated, 1);
  const second = new FakeWorker();
  const result = assert.rejects(start(second, { timeoutMs: 100 }).promise, /tempo massimo/);
  t.mock.timers.tick(80);
  second.reply({ id: 99 });
  t.mock.timers.tick(20);
  await result;
  assert.equal(second.terminated, 1);
});
