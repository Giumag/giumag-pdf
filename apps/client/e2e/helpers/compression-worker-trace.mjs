// Test-only, bounded trace. Never retain document bytes, paths or filenames.
export async function installCompressionWorkerTrace(page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const entries = [];
    let nextWorker = 0;
    window.__compressionWorkerTrace = entries;
    const record = (worker, event, details = {}) => {
      entries.push({ worker, event, atMs: Math.round(performance.now()), ...details });
      if (entries.length > 40) entries.shift();
    };
    window.Worker = class extends NativeWorker {
      qaWorkerId = 0;
      constructor(url, options) {
        super(url, options);
        if (options?.name !== 'giumag-pdf-compress') return;
        this.qaWorkerId = ++nextWorker;
        record(this.qaWorkerId, 'created');
        this.addEventListener('message', event => {
          record(this.qaWorkerId, 'reply', {
            id: event.data?.id,
            ok: event.data?.ok,
            kind: event.data?.bytes instanceof ArrayBuffer ? 'pdf' : event.data?.analysis ? 'analysis' : 'other',
          });
        });
        this.addEventListener('error', () => record(this.qaWorkerId, 'error'));
        this.addEventListener('messageerror', () => record(this.qaWorkerId, 'messageerror'));
      }
      postMessage(...args) {
        if (this.qaWorkerId) record(this.qaWorkerId, 'request', {
          id: args[0]?.id, preset: args[0]?.preset,
        });
        try { return super.postMessage(...args); }
        catch (error) {
          if (this.qaWorkerId) record(this.qaWorkerId, 'postMessage-error');
          throw error;
        }
      }
      terminate() {
        if (this.qaWorkerId) record(this.qaWorkerId, 'terminate');
        return super.terminate();
      }
    };
  });
}

export async function logCompressionFailure(page, preset) {
  try {
    const trace = await page.evaluate(() => ({
      events: window.__compressionWorkerTrace || [],
      actionDisabled: document.querySelector('.compress-main-action')?.disabled ?? null,
      cancelAvailable: [...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Annulla compressione'),
    }));
    console.log('Compression timeout diagnostic:', JSON.stringify({ preset, ...trace }));
  } catch {
    console.log('Compression timeout diagnostic unavailable:', preset);
  }
}
