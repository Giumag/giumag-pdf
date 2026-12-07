import { runOneShotWorker } from './one-shot-worker';
import type {
  OcrPdfPage,
} from '@giumag/pdf-engine';

interface BuildRequest {
  type: 'build';
  pages: OcrPdfPage[];
}

interface BuildSuccess {
  type: 'success';
  bytes: ArrayBuffer;
}

interface BuildFailure {
  type: 'failure';
  error: string;
}

type BuildResponse =
  | BuildSuccess
  | BuildFailure;

export async function buildSearchablePdfInWorker(pages: OcrPdfPage[], signal?: AbortSignal): Promise<Uint8Array> {
  if (pages.length === 0) throw new Error('Nessuna pagina OCR da esportare.');
  const request: BuildRequest = { type: 'build', pages };
  const transfers = [...new Set(pages.map(page => page.image.bytes.buffer as ArrayBuffer))];
  return runOneShotWorker({
    create: () => new Worker(new URL('../workers/ocr-pdf-build.worker.ts', import.meta.url), {
      type: 'module', name: 'giumag-ocr-pdf-build',
    }),
    request,
    transfer: transfers,
    label: 'Creazione PDF OCR',
    signal,
    decode: (data) => {
      const response = data as BuildResponse;
      if (response?.type === 'failure') throw new Error(response.error);
      if (response?.type !== 'success' || !(response.bytes instanceof ArrayBuffer)) throw new Error('Risposta OCR non valida.');
      return { value: new Uint8Array(response.bytes) };
    },
  });
}
