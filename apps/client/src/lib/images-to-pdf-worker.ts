import { WorkerSession } from './worker-session';
import type {
  ImagesToPdfOptions,
  PdfImageFormat,
  PageRotation,
} from '@giumag/pdf-engine';

interface WorkerImage {
  bytes: ArrayBuffer;
  format: PdfImageFormat;
  rotation: PageRotation;
}

interface WorkerRequest {
  id: number;
  images: WorkerImage[];
  options: ImagesToPdfOptions;
}

interface WorkerSuccess {
  id: number;
  ok: true;
  bytes: ArrayBuffer;
}

interface WorkerFailure {
  id: number;
  ok: false;
  error: string;
}

type WorkerResponse =
  | WorkerSuccess
  | WorkerFailure;

export interface ImagesToPdfWorkerImage {
  bytes: Uint8Array;
  format: PdfImageFormat;
  rotation: PageRotation;
}

export class ImagesToPdfWorkerClient {
  private readonly session = new WorkerSession(
    new Worker(new URL('../workers/images-to-pdf.worker.ts', import.meta.url), {
      type: 'module', name: 'giumag-images-to-pdf',
    }),
    'Immagini in PDF',
  );

  get isClosed() { return this.session.isClosed; }

  async generate(images: ImagesToPdfWorkerImage[], options: ImagesToPdfOptions): Promise<Uint8Array> {
    const workerImages: WorkerImage[] = [];
    const transfer: Transferable[] = [];
    for (const image of images) {
      const copy = new Uint8Array(image.bytes.byteLength);
      copy.set(image.bytes);
      workerImages.push({ bytes: copy.buffer, format: image.format, rotation: image.rotation });
      transfer.push(copy.buffer);
    }
    const request: Omit<WorkerRequest, 'id'> = { images: workerImages, options };
    return this.session.request(request, transfer, data => {
      const response = data as WorkerResponse;
      if (response.ok === false) throw new Error(response.error);
      if (response.ok !== true || !(response.bytes instanceof ArrayBuffer)) throw new Error('Risposta Immagini in PDF non valida.');
      return { value: new Uint8Array(response.bytes) };
    });
  }

  terminate() { this.session.close(); }
}
