import { WorkerSession } from './worker-session';
import type {
  PdfToImagesFormat,
  PdfToImagesOptions,
} from './pdf-to-images';

interface WorkerRequest {
  id: number;
  bytes: ArrayBuffer;
  options: PdfToImagesOptions;
}

interface WorkerRenderedImage {
  pageIndex: number;
  width: number;
  height: number;
  format: PdfToImagesFormat;
  mimeType:
    | 'image/png'
    | 'image/jpeg';
  bytes: ArrayBuffer;
}

interface WorkerPageResponse {
  id: number;
  type: 'page';
  image: WorkerRenderedImage;
}

interface WorkerProgressResponse {
  id: number;
  type: 'progress';
  completed: number;
  total: number;
  pageIndex: number;
}

interface WorkerSuccess {
  id: number;
  type: 'success';
}

interface WorkerFailure {
  id: number;
  type: 'failure';
  error: string;
}

type WorkerResponse =
  | WorkerPageResponse
  | WorkerProgressResponse
  | WorkerSuccess
  | WorkerFailure;

export interface PdfToImagesRenderedImage {
  /**
   * Indice originale della pagina PDF,
   * 0-based.
   */
  pageIndex: number;

  width: number;
  height: number;

  format: PdfToImagesFormat;

  mimeType:
    | 'image/png'
    | 'image/jpeg';

  bytes: Uint8Array;
}

export interface PdfToImagesProgress {
  completed: number;
  total: number;

  /**
   * Pagina originale appena completata,
   * 0-based.
   */
  pageIndex: number;
}

export interface PdfToImagesWorkerCallbacks {
  onPage?: (
    image:
      PdfToImagesRenderedImage,
  ) => void;

  onProgress?: (
    progress:
      PdfToImagesProgress,
  ) => void;
}

export class PdfToImagesWorkerClient {
  private readonly session = new WorkerSession(
    new Worker(new URL('../workers/pdf-to-images.worker.ts', import.meta.url), {
      type: 'module', name: 'giumag-pdf-to-images',
    }),
    'PDF in immagini',
    undefined,
    data => {
      // PDF.js can initialize its fake worker in this dedicated worker.
      // Its bootstrap message shares our transport but is not a render reply.
      const message = data as { sourceName?: string; targetName?: string; action?: string; data?: unknown; id?: unknown } | null;
      return message?.sourceName === 'worker' && message.targetName === 'main'
        && message.action === 'ready' && message.data === null && message.id === undefined;
    },
  );

  get isClosed() { return this.session.isClosed; }

  async render(
    bytes: Uint8Array,
    options: PdfToImagesOptions = {},
    callbacks: PdfToImagesWorkerCallbacks = {},
  ): Promise<PdfToImagesRenderedImage[]> {
    if (bytes.byteLength === 0) throw new Error('Il PDF da convertire è vuoto.');
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const request: Omit<WorkerRequest, 'id'> = { bytes: copy.buffer, options };
    const images: PdfToImagesRenderedImage[] = [];
    return this.session.request(request, [copy.buffer], data => {
      const response = data as WorkerResponse;
      if (response.type === 'page') {
        if (!(response.image?.bytes instanceof ArrayBuffer)) throw new Error('Risposta PDF in immagini non valida.');
        const image: PdfToImagesRenderedImage = { ...response.image, bytes: new Uint8Array(response.image.bytes) };
        images.push(image);
        try { callbacks.onPage?.(image); } catch { /* UI callbacks must not interrupt rendering. */ }
        return undefined;
      }
      if (response.type === 'progress') {
        try {
          callbacks.onProgress?.({ completed: response.completed, total: response.total, pageIndex: response.pageIndex });
        } catch { /* UI callbacks must not interrupt rendering. */ }
        return undefined;
      }
      if (response.type === 'failure') throw new Error(response.error);
      if (response.type !== 'success') throw new Error('Risposta PDF in immagini non valida.');
      images.sort((a, b) => a.pageIndex - b.pageIndex);
      return { value: images };
    });
  }

  terminate() { this.session.close(); }
}
