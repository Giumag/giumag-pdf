import { runOneShotWorker } from './one-shot-worker';
import type {
  FillPdfFormOptions,
  PdfFormSummary,
  PdfFormValueUpdate,
} from '@giumag/pdf-engine';

export type FormsPdfWorkerRequest =
  | {
      action: 'inspect';
      bytes: Uint8Array;
    }
  | {
      action: 'fill';
      bytes: Uint8Array;
      updates: PdfFormValueUpdate[];
      options: FillPdfFormOptions;
    };

export type FormsPdfWorkerResponse =
  | {
      ok: true;
      result:
        | PdfFormSummary
        | Uint8Array;
    }
  | {
      ok: false;
      error: string;
    };

function runWorker<T>(request: FormsPdfWorkerRequest): Promise<T> {
  return runOneShotWorker<T>({
    create: () => new Worker(new URL('../workers/forms-pdf.worker.ts', import.meta.url), {
      type: 'module', name: 'giumag-forms-pdf',
    }),
    request,
    label: 'Moduli PDF',
    decode: (data) => {
      const response = data as FormsPdfWorkerResponse;
      if (response?.ok === false) throw new Error(response.error);
      if (response?.ok !== true || response.result === undefined) throw new Error('Risposta Moduli PDF non valida.');
      return { value: response.result as T };
    },
  });
}

export function inspectPdfFormWorker(
  bytes: Uint8Array,
) {
  return runWorker<PdfFormSummary>({
    action: 'inspect',
    bytes,
  });
}

export function fillPdfFormWorker(
  bytes: Uint8Array,
  updates: PdfFormValueUpdate[],
  options: FillPdfFormOptions,
) {
  return runWorker<Uint8Array>({
    action: 'fill',
    bytes,
    updates,
    options,
  });
}