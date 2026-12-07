import test from 'node:test';
import assert from 'node:assert/strict';
import { awaitOcrStage } from '../src/lib/ocr-stage.ts';

function deferred() {
  let resolve, reject;
  const promise = new Promise((a,b) => { resolve=a; reject=b; });
  return { promise, resolve, reject };
}

test('OCR stage resolves normally and clears its deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const job = deferred();
  const result = awaitOcrStage(() => job.promise, controller.signal, 100, 'timeout');
  job.resolve(42);
  assert.equal(await result, 42);
  t.mock.timers.tick(1000);
  controller.abort();
});

test('OCR cancellation settles even if the underlying job never responds', async () => {
  const controller = new AbortController();
  const job = deferred();
  const result = assert.rejects(awaitOcrStage(() => job.promise, controller.signal, 1000, 'timeout'), { name: 'AbortError' });
  controller.abort();
  await result;
  job.reject(new Error('late rejection'));
});

test('OCR setup timeout rejects and disposes a late worker', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const job = deferred();
  const released = [];
  const result = assert.rejects(awaitOcrStage(() => job.promise, controller.signal, 100, 'setup timeout', value => released.push(value)), /setup timeout/);
  t.mock.timers.tick(100);
  await result;
  job.resolve('late worker');
  await Promise.resolve();
  assert.deepEqual(released, ['late worker']);
});

test('pre-aborted OCR stage never starts the job', async () => {
  const controller = new AbortController();
  controller.abort();
  let started = false;
  await assert.rejects(awaitOcrStage(() => { started=true; return Promise.resolve(1); }, controller.signal, 1000, 'timeout'), { name: 'AbortError' });
  assert.equal(started, false);
});
