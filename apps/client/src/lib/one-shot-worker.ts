// A one-shot worker owns exactly one request and is disposed on every exit.
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

type Reply<T> = { value: T } | { progress: true } | undefined;

interface OneShotOptions<T> {
  create: () => Worker;
  request: unknown;
  transfer?: Transferable[];
  decode: (response: unknown) => Reply<T>;
  label: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export function runOneShotWorker<T>(options: OneShotOptions<T>): Promise<T> {
  const { create, request, transfer = [], decode, label, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = options;
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Elaborazione annullata.', 'AbortError'));
      return;
    }
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;

    function finish(error: unknown, reply?: { value: T }) {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (worker) {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        worker.removeEventListener('messageerror', onMessageError);
        worker.terminate();
      }
      if (reply) resolve(reply.value);
      else reject(error);
    }

    function onAbort() {
      finish(new DOMException('Elaborazione annullata.', 'AbortError'));
    }

    function armDeadline() {
      if (settled) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        finish(new Error(label + ': tempo massimo di elaborazione superato. Riprova con un PDF più piccolo.'));
      }, timeoutMs);
    }

    function onMessage(event: MessageEvent<unknown>) {
      try {
        const reply = decode(event.data);
        if (reply && 'progress' in reply) armDeadline();
        else if (reply !== undefined) finish(undefined, reply);
      } catch (error) {
        finish(error);
      }
    }

    function onError(event: ErrorEvent) {
      finish(new Error(event.message || label + ': il motore si è arrestato.'));
    }

    function onMessageError() {
      finish(new Error(label + ': risposta del motore non valida. Riprova.'));
    }

    try {
      worker = create();
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      worker.addEventListener('messageerror', onMessageError);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      armDeadline();
      worker.postMessage(request, transfer);
    } catch (error) {
      finish(error);
    }
  });
}
