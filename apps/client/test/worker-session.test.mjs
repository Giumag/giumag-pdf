import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkerSession } from '../src/lib/worker-session.ts';

class FakeWorker extends EventTarget {
  terminated = 0;
  sent = [];
  postMessage(request, transfer) { this.sent.push({ request, transfer }); }
  terminate() { this.terminated++; }
  reply(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
}

function create(timeout = 1000) {
  const worker = new FakeWorker();
  const session = new WorkerSession(worker, 'QA worker', timeout);
  const request = () => session.request({ input: 1 }, [], data => {
    if (data.type === 'progress') return undefined;
    if (data.type === 'failure') throw new Error(data.error);
    return { value: data.result };
  });
  return { worker, session, request };
}

test('reusable session routes concurrent replies by id and ignores unrelated or late messages', async () => {
  const { worker, session, request } = create();
  const a = request(), b = request();
  assert.deepEqual(worker.sent.map(x => x.request.id), [1, 2]);
  worker.reply({ id: 99, result: 99 });
  worker.reply({ id: 2, result: 'second' });
  worker.reply({ id: 1, result: 'first' });
  assert.equal(await a, 'first');
  assert.equal(await b, 'second');
  worker.reply({ id: 1, result: 'late' });
  const c = request();
  worker.reply({ id: 3, result: 'third' });
  assert.equal(await c, 'third');
  assert.equal(session.isClosed, false);
  session.close(); session.close();
  assert.equal(worker.terminated, 1);
});

test('normal operation error does not invalidate the session', async () => {
  const { worker, session, request } = create();
  const a = request();
  worker.reply({ id: 1, type: 'failure', error: 'wrong password' });
  await assert.rejects(a, /wrong password/);
  const b = request();
  worker.reply({ id: 2, result: 42 });
  assert.equal(await b, 42);
  session.close();
});

test('fatal transport errors reject all requests and prevent reuse', async () => {
  for (const type of ['error', 'messageerror']) {
    const { worker, session, request } = create();
    const a = assert.rejects(request(), /QA worker/);
    const b = assert.rejects(request(), /QA worker/);
    worker.dispatchEvent(new Event(type));
    await Promise.all([a, b]);
    assert.equal(session.isClosed, true);
    assert.equal(worker.terminated, 1);
    await assert.rejects(request(), /non disponibile/);
    assert.equal(worker.sent.length, 2);
  }
});

test('silence closes session and rejects all pending operations', async () => {
  const { worker, session, request } = create(10);
  await Promise.all([assert.rejects(request(), /tempo massimo/), assert.rejects(request(), /tempo massimo/)]);
  assert.equal(session.isClosed, true);
  assert.equal(worker.terminated, 1);
});

test('valid progress renews the inactivity deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { worker, session, request } = create(100);
  const a = request();
  t.mock.timers.tick(80);
  worker.reply({ id: 1, type: 'progress' });
  t.mock.timers.tick(80);
  assert.equal(session.isClosed, false);
  worker.reply({ id: 1, result: 'done' });
  assert.equal(await a, 'done');
  t.mock.timers.tick(200);
  assert.equal(session.isClosed, false);
  session.close();
});

test('invalid envelopes and synchronous postMessage failures close session', async () => {
  const a = create();
  const first = assert.rejects(a.request(), /non valida/);
  a.worker.reply(null);
  await first;
  assert.equal(a.worker.terminated, 1);
  const b = create();
  b.worker.postMessage = () => { throw new Error('clone failure'); };
  await assert.rejects(b.request(), /impossibile inviare/);
  assert.equal(b.worker.terminated, 1);
});

test('explicit termination rejects pending work and is idempotent', async () => {
  const { worker, session, request } = create();
  const a = assert.rejects(request(), /annullata/);
  session.close(); session.close();
  await a;
  assert.equal(worker.terminated, 1);
});

test('closing inside a progress callback cannot arm another timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { worker, session } = create(100);
  const a = assert.rejects(session.request({}, [], () => {
    session.close();
    return undefined;
  }), /annullata/);
  worker.reply({ id: 1, type: 'progress' });
  await a;
  t.mock.timers.tick(1000);
  assert.equal(worker.terminated, 1);
});

test('foreign bootstrap messages do not invalidate or extend an active request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = new FakeWorker();
  const bootstrap = { sourceName: 'worker', targetName: 'main', action: 'ready', data: null };
  const session = new WorkerSession(worker, 'QA worker', 100,
    data => data?.sourceName === 'worker' && data.targetName === 'main' && data.action === 'ready' && data.data === null && data.id === undefined);
  const a = session.request({}, [], data => ({ value: data.result }));
  worker.reply(bootstrap);
  assert.equal(session.isClosed, false);
  worker.reply({ id: 1, result: 42 });
  assert.equal(await a, 42);
  const b = assert.rejects(session.request({}, [], data => ({ value: data.result })), /tempo massimo/);
  t.mock.timers.tick(80);
  worker.reply(bootstrap);
  t.mock.timers.tick(20);
  await b;
  assert.equal(worker.terminated, 1);
});
