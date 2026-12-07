import { runOneShotWorker } from './one-shot-worker';
import type {
  VisualSignatureMimeType,
  VisualSignaturePlacement,
} from '@giumag/pdf-engine';

export type {
  VisualSignatureMimeType,
  VisualSignaturePlacement,
};

interface WorkerSuccess {
  id: number;
  ok: true;
  bytes: Uint8Array;
}

interface WorkerFailure {
  id: number;
  ok: false;
  error: string;
}

type WorkerResponse =
  | WorkerSuccess
  | WorkerFailure;

let nextRequestId = 1;

export async function buildVisualSignaturePdf(
  pdfBytes: Uint8Array,
  signatureBytes: Uint8Array,
  mimeType: VisualSignatureMimeType,
  placements: VisualSignaturePlacement[],
): Promise<Uint8Array> {
  const id = nextRequestId++;
  const pdfCopy = pdfBytes.slice();
  const signatureCopy = signatureBytes.slice();
  return runOneShotWorker({
    create: () => new Worker(new URL('../workers/visual-signature.worker.ts', import.meta.url), {
      type: 'module', name: 'giumag-visual-signature',
    }),
    request: { id, pdfBytes: pdfCopy, signatureBytes: signatureCopy, mimeType, placements },
    transfer: [pdfCopy.buffer, signatureCopy.buffer],
    label: 'Firma visiva',
    decode: (data) => {
      const response = data as WorkerResponse;
      if (!response || typeof response.id !== 'number') throw new Error('Risposta Firma visiva non valida.');
      if (response.id !== id) return undefined;
      if (response.ok === false) throw new Error(response.error);
      if (response.ok !== true || !(response.bytes instanceof Uint8Array)) throw new Error('Risposta Firma visiva non valida.');
      return { value: response.bytes };
    },
  });
}
