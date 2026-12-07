// Own a reusable worker and all of its outstanding requests.
// A transport failure invalidates the entire session, never just one request.
type Reply<T> = { value: T } | undefined;

interface PendingRequest {
  receive: (response: unknown) => void;
  fail: (error: unknown) => void;
}

export class WorkerSession {
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private closed = false;

  private readonly worker: Worker;
  private readonly label: string;
  private readonly timeoutMs: number;
  private readonly ignoreMessage: (data: unknown) => boolean;

  constructor(worker: Worker, label: string, timeoutMs = 10 * 60 * 1000, ignoreMessage: (data: unknown) => boolean = () => false) {
    this.worker = worker;
    this.label = label;
    this.timeoutMs = timeoutMs;
    this.ignoreMessage = ignoreMessage;
    worker.addEventListener('message', this.onMessage);
    worker.addEventListener('error', this.onError);
    worker.addEventListener('messageerror', this.onMessageError);
  }

  get isClosed() { return this.closed; }

  private onMessage = (event: MessageEvent<unknown>) => {
    if (this.ignoreMessage(event.data)) return;
    const response = event.data as { id?: number } | null;
    if (!response || typeof response.id !== 'number' || !Number.isSafeInteger(response.id)) {
      this.close(new Error(this.label + ': risposta del motore non valida.'));
      return;
    }
    this.pending.get(response.id)?.receive(response);
  };

  private onError = (event: ErrorEvent) => {
    this.close(new Error(event.message || this.label + ': il motore si è arrestato.'));
  };

  private onMessageError = () => {
    this.close(new Error(this.label + ': errore di comunicazione con il motore. Riprova.'));
  };

  request<T>(
    payload: object,
    transfer: Transferable[],
    decode: (response: unknown) => Reply<T>,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error(this.label + ': motore non disponibile.'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (timer !== undefined) clearTimeout(timer);
        this.pending.delete(id);
      };
      const arm = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          this.close(new Error(this.label + ': tempo massimo senza risposta superato. Riprova con un PDF più piccolo.'));
        }, this.timeoutMs);
      };
      this.pending.set(id, {
        receive: (data) => {
          try {
            const reply = decode(data);
            if (this.closed || !this.pending.has(id)) return;
            if (reply === undefined) {
              // A valid streamed page/progress event renews the idle deadline.
              arm();
              return;
            }
            finish();
            resolve(reply.value);
          } catch (error) {
            finish();
            reject(error);
          }
        },
        fail: (error) => {
          finish();
          reject(error);
        },
      });
      arm();
      try {
        this.worker.postMessage({ ...payload, id }, transfer);
      } catch {
        this.close(new Error(this.label + ': impossibile inviare il documento al motore. Riprova.'));
      }
    });
  }

  close(error = new Error(this.label + ': elaborazione annullata.')) {
    if (this.closed) return;
    this.closed = true;
    this.worker.removeEventListener('message', this.onMessage);
    this.worker.removeEventListener('error', this.onError);
    this.worker.removeEventListener('messageerror', this.onMessageError);
    this.worker.terminate();
    for (const request of this.pending.values()) request.fail(error);
    this.pending.clear();
  }
}
