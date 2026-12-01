import { PDFDocument } from 'pdf-lib';
import { AnnotationMode } from 'pdfjs-dist';
import { assertCompressionAllowed } from '@giumag/pdf-engine';
import { createPdfLoadingTask } from './pdf';

export type VisualDpi = 216 | 144 | 108;

export interface VisualCompressionResult {
  bytes: Uint8Array;
  minDpi: number;
  pages: number;
}

const MAX_PAGE_PIXELS = 32_000_000;
const MAX_DOCUMENT_PIXELS = 400_000_000;
const MAX_TILE_EDGE = 3072;
const MAX_ENCODED_BYTES = 128 * 1024 * 1024;

function encodeCanvas(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob || blob.type !== type) reject(new Error('Il browser non riesce a codificare una pagina.'));
      else resolve(blob);
    }, type, quality);
  });
}

/** Explicit visual-only fallback. Render one bounded tile at a time, retaining
 * displayed page dimensions and orientation. Never return a larger result. */
export async function compressVisualCopy(
  bytes: Uint8Array,
  dpi: VisualDpi,
  maxBytes: number,
  signal: AbortSignal,
  onProgress: (completed: number, total: number) => void,
): Promise<VisualCompressionResult | null> {
  if (![216, 144, 108].includes(dpi)) throw new Error('Risoluzione non valida.');
  signal.throwIfAborted();
  await assertCompressionAllowed(bytes, true);
  signal.throwIfAborted();

  const task = createPdfLoadingTask(bytes, true);
  const abortLoading = () => { void task.destroy().catch(() => undefined); };
  signal.addEventListener('abort', abortLoading, { once: true });
  try {
    const source = await task.promise;
    if (source.isPureXfa || source.numPages < 1) throw new Error('Il documento non contiene pagine renderizzabili in modo sicuro.');
    if (source.numPages > 1000) throw new Error('Il documento è troppo lungo per una copia visiva unica. Dividilo in più PDF.');
    const output = await PDFDocument.create();
    let minDpi: number = dpi;
    let processedPixels = 0;
    let encodedBytes = 0;
    for (let index = 1; index <= source.numPages; index++) {
      signal.throwIfAborted();
      const page = await source.getPage(index);
      try {
        const base = page.getViewport({ scale: 1 });
        if (!Number.isFinite(base.width) || !Number.isFinite(base.height) ||
            base.width <= 0 || base.height <= 0 || Math.max(base.width, base.height) > 14400) {
          throw new Error('Dimensioni pagina non supportate per una copia visiva sicura.');
        }
        // Choose a scale based on pixel budget, not longest side. Tiling avoids
        // allocating an entire long page as one browser canvas.
        const scale = Math.min(dpi / 72, Math.sqrt((MAX_PAGE_PIXELS * 0.99) / (base.width * base.height)));
        if (scale < 1) throw new Error('Una pagina è troppo grande per essere renderizzata mantenendo una risoluzione minima di 72 DPI.');
        minDpi = Math.min(minDpi, Math.floor(scale * 72));
        const viewport = page.getViewport({ scale });
        const width = Math.ceil(viewport.width), height = Math.ceil(viewport.height);
        processedPixels += width * height;
        if (width * height > MAX_PAGE_PIXELS || processedPixels > MAX_DOCUMENT_PIXELS) {
          throw new Error('Limite di elaborazione locale raggiunto. Scegli una risoluzione inferiore o dividi il PDF.');
        }
        const target = output.addPage([base.width, base.height]);
        for (let top = 0; top < height; top += MAX_TILE_EDGE) {
          for (let left = 0; left < width; left += MAX_TILE_EDGE) {
            signal.throwIfAborted();
            const tileWidth = Math.min(MAX_TILE_EDGE, width - left);
            const tileHeight = Math.min(MAX_TILE_EDGE, height - top);
            const canvas = document.createElement('canvas');
            canvas.width = tileWidth;
            canvas.height = tileHeight;
            try {
              const context = canvas.getContext('2d', { alpha: false });
              if (!context) throw new Error('Impossibile inizializzare il rendering locale.');
              const render = page.render({
                canvas,
                canvasContext: context,
                viewport,
                transform: [1, 0, 0, 1, -left, -top],
                background: '#ffffff',
                annotationMode: AnnotationMode.ENABLE,
              });
              const cancelRender = () => render.cancel();
              signal.addEventListener('abort', cancelRender, { once: true });
              try {
                await render.promise;
              } finally {
                signal.removeEventListener('abort', cancelRender);
              }
              signal.throwIfAborted();
              const jpeg = await encodeCanvas(canvas, 'image/jpeg', dpi === 216 ? 0.82 : dpi === 144 ? 0.72 : 0.60);
              // A lossless PNG is often smaller for notes, line art and text.
              const png = await encodeCanvas(canvas, 'image/png');
              signal.throwIfAborted();
              const chosen = png.size <= jpeg.size ? png : jpeg;
              encodedBytes += chosen.size;
              if (encodedBytes > MAX_ENCODED_BYTES) throw new Error('Limite di memoria della copia visiva raggiunto.');
              const data = await chosen.arrayBuffer();
              const image = chosen.type === 'image/png' ? await output.embedPng(data) : await output.embedJpg(data);
              await image.embed();
              target.drawImage(image, {
                x: left / width * base.width,
                y: (height - top - tileHeight) / height * base.height,
                width: tileWidth / width * base.width,
                height: tileHeight / height * base.height,
              });
            } finally {
              canvas.width = 0;
              canvas.height = 0;
            }
          }
        }
        onProgress(index, source.numPages);
      } finally {
        page.cleanup();
      }
    }
    signal.throwIfAborted();
    const result = await output.save({ useObjectStreams: true });
    signal.throwIfAborted();
    if (result.byteLength >= Math.min(bytes.byteLength, maxBytes)) return null;
    // Reopen the generated PDF to verify the output structure and page count.
    const verified = await PDFDocument.load(result, { updateMetadata: false });
    if (verified.getPageCount() !== source.numPages) throw new Error('La verifica finale della copia visiva non è riuscita.');
    return { bytes: result, minDpi, pages: source.numPages };
  } finally {
    signal.removeEventListener('abort', abortLoading);
    await task.destroy().catch(() => undefined);
  }
}
