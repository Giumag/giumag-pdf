import { PDFArray, PDFDict, PDFName, PDFNull, PDFNumber, PDFRawStream } from 'pdf-lib';

function number(dict: PDFDict, key: string, fallback?: number): number | undefined {
  const value = dict.lookup(PDFName.of(key));
  if (value === undefined || value === PDFNull) return fallback;
  return value instanceof PDFNumber ? value.asNumber() : undefined;
}

/** Recognize only 8-bit RGB predictors whose geometry matches the image. */
export function flatePredictor(stream: PDFRawStream): number | undefined {
  let params = stream.dict.lookup(PDFName.of('DecodeParms'));
  if (params instanceof PDFArray) {
    if (params.size() !== 1) return undefined;
    params = params.lookup(0);
  }
  if (!params || params === PDFNull) return 1;
  if (!(params instanceof PDFDict)) return undefined;
  const predictor = number(params, 'Predictor', 1);
  if (predictor === 1) return 1;
  if (predictor === undefined || ![2, 10, 11, 12, 13, 14, 15].includes(predictor)) {
    return undefined;
  }
  if (number(params, 'Colors', 1) !== 3 ||
      number(params, 'BitsPerComponent', 8) !== 8 ||
      number(params, 'Columns', 1) !== number(stream.dict, 'Width')) {
    return undefined;
  }
  return predictor;
}

/** Bound decompressed output by the declared image dimensions. */
async function inflateExact(bytes: Uint8Array, size: number): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const reader = new Blob([copy.buffer]).stream()
    .pipeThrough(new DecompressionStream('deflate')).getReader();
  const result = new Uint8Array(size);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > size) throw new Error('Stream Flate troppo grande.');
      result.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== size) throw new Error('Stream Flate incompleto.');
    return result;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export async function decodeFlateRgb(stream: PDFRawStream): Promise<ImageData> {
  const width = number(stream.dict, 'Width');
  const height = number(stream.dict, 'Height');
  const predictor = flatePredictor(stream);
  if (width === undefined || height === undefined || predictor === undefined ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width <= 0 || height <= 0 || width * height > 16_000_000) {
    throw new Error('Immagine Flate non supportata.');
  }
  const stride = width * 3;
  const png = predictor >= 10;
  const raw = await inflateExact(stream.contents, (stride + (png ? 1 : 0)) * height);
  const rgba = new Uint8ClampedArray(width * height * 4);
  // Decode predictors a row at a time; the previous decoded row is enough.
  let previous = new Uint8Array(stride);
  let row = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const offset = y * (stride + (png ? 1 : 0));
    const filter = png ? raw[offset] : predictor === 2 ? 1 : 0;
    if (filter > 4) throw new Error('Predictor PNG non valido.');
    for (let i = 0; i < stride; i++) {
      const left = i >= 3 ? row[i - 3] : 0;
      const up = previous[i];
      const upperLeft = i >= 3 ? previous[i - 3] : 0;
      const correction = filter === 1 ? left : filter === 2 ? up :
        filter === 3 ? Math.floor((left + up) / 2) :
        filter === 4 ? paeth(left, up, upperLeft) : 0;
      row[i] = (raw[offset + (png ? 1 : 0) + i] + correction) & 255;
    }
    for (let x = 0; x < width; x++) {
      const from = x * 3, to = (y * width + x) * 4;
      rgba[to] = row[from];
      rgba[to + 1] = row[from + 1];
      rgba[to + 2] = row[from + 2];
      rgba[to + 3] = 255;
    }
    [previous, row] = [row, previous];
  }
  // Structural ImageData also works in Node regression tests without a DOM.
  return { data: rgba, width, height, colorSpace: 'srgb' };
}
