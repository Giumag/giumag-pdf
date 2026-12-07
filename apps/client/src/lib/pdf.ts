import { acceptsPdf, hasPdfHeader } from './file-validation';
import {
  GlobalWorkerOptions,
  getDocument,
  type PDFDocumentProxy,
} from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PDFJS_ASSET_BASE = `${import.meta.env.BASE_URL}pdfjs/`;

export interface LoadedPdf {
  document: PDFDocumentProxy;
  bytes: Uint8Array;
  name: string;
  size: number;
}

export function createPdfLoadingTask(bytes: Uint8Array, strict = false) {
  return getDocument({
    data: bytes.slice(),
    cMapUrl: `${PDFJS_ASSET_BASE}cmaps/`,
    cMapPacked: true,
    iccUrl: `${PDFJS_ASSET_BASE}iccs/`,
    standardFontDataUrl: `${PDFJS_ASSET_BASE}standard_fonts/`,
    wasmUrl: `${PDFJS_ASSET_BASE}wasm/`,
    useSystemFonts: true,
    stopAtErrors: strict,
  });
}

export async function loadPdfFile(file: File): Promise<LoadedPdf> {
  if (!acceptsPdf(file)) {
    throw new Error('Seleziona un documento PDF.');
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (!hasPdfHeader(bytes)) {
    throw new Error('Il file selezionato non è un documento PDF valido.');
  }

  const task = createPdfLoadingTask(bytes);
  let document: PDFDocumentProxy;
  try {
    document = await task.promise;
  } catch (error) {
    await task.destroy().catch(() => undefined);
    throw error;
  }

  return {
    document,
    bytes,
    name: file.name,
    size: file.size,
  };
}

export { formatBytes } from './format-bytes';
