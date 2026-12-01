import type { CompressionPreset, CompressionAnalysis } from '@giumag/pdf-engine';

interface WorkerRequest {
  id: number;
  bytes: ArrayBuffer;
  preset: CompressionPreset | 'analyze';
}

type WorkerSuccess =
  | { id: number; ok: true; bytes: ArrayBuffer }
  | { id: number; ok: true; analysis: CompressionAnalysis };

interface WorkerFailure {
  id: number;
  ok: false;
  error: string;
}

type WorkerResponse = WorkerSuccess | WorkerFailure;

// A silent worker failure must not leave the workspace busy forever.
const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

interface PendingRequest {
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: WorkerSuccess) => void;
  reject: (error: Error) => void;
}

export class CompressionWorkerClient {
  private readonly worker: Worker;
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private closed = false;

  constructor() {
    this.worker = new Worker(
      new URL('../workers/compress.worker.ts', import.meta.url),
      {
        type: 'module',
        name: 'giumag-pdf-compress',
      },
    );

    this.worker.addEventListener(
      'message',
      (event: MessageEvent<WorkerResponse>) => {
        const response = event.data;
        const request = this.pending.get(response.id);

        if (!request) {
          return;
        }

        this.pending.delete(response.id);
        clearTimeout(request.timer);

        if (response.ok) {
          request.resolve(response);
          return;
        }

        request.reject(
          new Error(response.error),
        );
      },
    );

    this.worker.addEventListener('error', (event) => {
      const message = event.message ||
        'Il motore di compressione si è arrestato in modo inatteso.';

      this.close(new Error(message));
    });

    this.worker.addEventListener('messageerror', () => {
      this.close(new Error('Risposta non valida dal motore di compressione. Riprova.'));
    });
  }

  get isClosed() {
    return this.closed;
  }

  async compress(bytes: Uint8Array, preset: CompressionPreset): Promise<Uint8Array> {
    const response = await this.request(bytes, preset);
    if (!('bytes' in response)) throw new Error('Risposta di compressione non valida.');
    return new Uint8Array(response.bytes);
  }

  async analyze(bytes: Uint8Array): Promise<CompressionAnalysis> {
    const response = await this.request(bytes, 'analyze');
    if (!('analysis' in response)) throw new Error('Risposta di analisi non valida.');
    return response.analysis;
  }

  private request(
    bytes: Uint8Array,
    preset: CompressionPreset | 'analyze',
  ): Promise<WorkerSuccess> {
    if (this.closed) {
      return Promise.reject(
        new Error('Il motore di compressione non è più disponibile.'),
      );
    }

    const id = this.nextId;
    this.nextId += 1;

    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);

    const request: WorkerRequest = {
      id,
      bytes: copy.buffer,
      preset,
    };

    return new Promise<WorkerSuccess>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close(new Error('La compressione ha superato il limite di 10 minuti. Dividi il PDF o prova un altro livello.'));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });

      try {
        this.worker.postMessage(request, [request.bytes]);
      } catch {
        this.close(new Error('Impossibile inviare il documento al motore di compressione. Riprova.'));
      }
    });
  }

  terminate() {
    this.close(new Error('Compressione annullata.'));
  }

  private close(error: Error) {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    this.rejectAll(error);
  }

  private rejectAll(error: Error) {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }

    this.pending.clear();
  }
}
