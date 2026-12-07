import { runOneShotWorker } from './one-shot-worker';

type RepairResponse =
  | {
      id: number;
      ok: true;
      bytes: ArrayBuffer;
    }
  | {
      id: number;
      ok: false;
      message: string;
    };

let nextRepairId = 1;

function copiedBuffer(
  bytes: Uint8Array,
): ArrayBuffer {
  const copy =
    new Uint8Array(
      bytes.byteLength,
    );

  copy.set(bytes);

  return copy.buffer;
}

export async function repairPdfInWorker(bytes: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
  const id = nextRepairId++;
  const input = copiedBuffer(bytes);
  return runOneShotWorker({
    create: () => new Worker(new URL('../workers/repair-pdf.worker.ts', import.meta.url), {
      type: 'module', name: 'giumag-repair-pdf',
    }),
    request: { id, bytes: input },
    transfer: [input],
    label: 'Ripara PDF',
    signal,
    decode: (data) => {
      const response = data as RepairResponse;
      if (!response || typeof response.id !== 'number') throw new Error('Risposta Ripara PDF non valida.');
      if (response.id !== id) return undefined;
      if (response.ok === false) throw new Error(response.message);
      if (response.ok !== true || !(response.bytes instanceof ArrayBuffer)) throw new Error('Risposta Ripara PDF non valida.');
      return { value: new Uint8Array(response.bytes) };
    },
  });
}
