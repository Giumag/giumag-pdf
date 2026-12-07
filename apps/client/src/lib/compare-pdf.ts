import { runOneShotWorker } from './one-shot-worker';
import {
  PdfToImagesWorkerClient,
  type PdfToImagesRenderedImage,
} from './pdf-to-images-worker';

export type ComparePageStatus =
  | 'same'
  | 'changed'
  | 'only-left'
  | 'only-right';

export interface ComparePageResult {
  pageIndex: number;
  status: ComparePageStatus;
  differencePercent: number;
  diffBytes?: Uint8Array;
}

export type ComparePdfPhase =
  | 'left'
  | 'right'
  | 'compare';

export interface ComparePdfProgress {
  phase: ComparePdfPhase;
  completed: number;
  total: number;
  percent: number;
}

export interface ComparePdfCallbacks {
  signal?: AbortSignal;
  onProgress?: (
    progress: ComparePdfProgress,
  ) => void;
}

interface WorkerImage {
  pageIndex: number;
  width: number;
  height: number;
  mimeType:
    | 'image/png'
    | 'image/jpeg';
  bytes: ArrayBuffer;
}

interface WorkerRequest {
  left: WorkerImage[];
  right: WorkerImage[];
  threshold: number;
}

interface WorkerPageResult {
  pageIndex: number;
  status: ComparePageStatus;
  differencePercent: number;
  diffBytes?: ArrayBuffer;
}

type WorkerResponse =
  | {
      type: 'progress';
      completed: number;
      total: number;
    }
  | {
      type: 'success';
      pages: WorkerPageResult[];
    }
  | {
      type: 'failure';
      error: string;
    };

function cloneImage(
  image: PdfToImagesRenderedImage,
): WorkerImage {
  const copy =
    new Uint8Array(
      image.bytes.byteLength,
    );

  copy.set(image.bytes);

  return {
    pageIndex:
      image.pageIndex,
    width:
      image.width,
    height:
      image.height,
    mimeType:
      image.mimeType,
    bytes:
      copy.buffer,
  };
}

function report(callbacks: ComparePdfCallbacks, progress: ComparePdfProgress) {
  try { callbacks.onProgress?.(progress); } catch { /* UI callbacks must not interrupt worker cleanup. */ }
}

async function compareRenderedPages(
  left: PdfToImagesRenderedImage[],
  right: PdfToImagesRenderedImage[],
  callbacks: ComparePdfCallbacks,
): Promise<ComparePageResult[]> {
  callbacks.signal?.throwIfAborted();
  const leftImages = left.map(cloneImage);
  const rightImages = right.map(cloneImage);
  const request: WorkerRequest = { left: leftImages, right: rightImages, threshold: 28 };
  const transfer = [...leftImages, ...rightImages].map(image => image.bytes);
  return runOneShotWorker<ComparePageResult[]>({
    create: () => new Worker(new URL('../workers/compare-pdf.worker.ts', import.meta.url), {
      type: 'module', name: 'giumag-compare-pdf',
    }),
    request, transfer, label: 'Confronta PDF', signal: callbacks.signal,
    decode: data => {
      const response = data as WorkerResponse;
      if (response?.type === 'progress') {
        const ratio = response.total > 0 ? response.completed / response.total : 0;
        report(callbacks, { phase: 'compare', completed: response.completed, total: response.total, percent: 80 + Math.round(ratio * 20) });
        return { progress: true };
      }
      if (response?.type === 'failure') throw new Error(response.error);
      if (response?.type !== 'success' || !Array.isArray(response.pages)) throw new Error('Risposta confronto PDF non valida.');
      return { value: response.pages.map(page => ({
        pageIndex: page.pageIndex,
        status: page.status,
        differencePercent: page.differencePercent,
        diffBytes: page.diffBytes ? new Uint8Array(page.diffBytes) : undefined,
      })) };
    },
  });
}

async function renderSide(bytes: Uint8Array, phase: 'left' | 'right', callbacks: ComparePdfCallbacks) {
  const { signal } = callbacks;
  signal?.throwIfAborted();
  const renderer = new PdfToImagesWorkerClient();
  const abort = () => renderer.terminate();
  signal?.addEventListener('abort', abort, { once: true });
  const start = phase === 'left' ? 0 : 40;
  try {
    signal?.throwIfAborted();
    report(callbacks, { phase, completed: 0, total: 1, percent: start });
    signal?.throwIfAborted();
    const images = await renderer.render(bytes, { format: 'png', scale: 1 }, {
      onProgress: progress => {
        if (signal?.aborted) return;
        const ratio = progress.total > 0 ? progress.completed / progress.total : 0;
        report(callbacks, { phase, completed: progress.completed, total: progress.total, percent: start + Math.round(ratio * 40) });
      },
    });
    signal?.throwIfAborted();
    return images;
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    renderer.terminate();
  }
}

export async function comparePdfDocuments(
  leftBytes: Uint8Array,
  rightBytes: Uint8Array,
  callbacks: ComparePdfCallbacks = {},
): Promise<ComparePageResult[]> {
  if (!leftBytes.byteLength || !rightBytes.byteLength) {
    throw new Error('Carica entrambi i PDF prima del confronto.');
  }
  const left = await renderSide(leftBytes, 'left', callbacks);
  const right = await renderSide(rightBytes, 'right', callbacks);
  callbacks.signal?.throwIfAborted();
  report(callbacks, { phase: 'compare', completed: 0, total: Math.max(left.length, right.length), percent: 80 });
  const result = await compareRenderedPages(left, right, callbacks);
  callbacks.signal?.throwIfAborted();
  report(callbacks, { phase: 'compare', completed: result.length, total: result.length, percent: 100 });
  return result;
}
