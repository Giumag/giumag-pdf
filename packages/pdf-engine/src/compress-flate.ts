import { PDFArray, PDFDict, PDFName, PDFNull, PDFNumber, PDFRawStream } from 'pdf-lib';

function number(dict: PDFDict, key: string, fallback?: number): number | undefined {
  const value = dict.lookup(PDFName.of(key));
  if (value === undefined || value === PDFNull) return fallback;
  return value instanceof PDFNumber ? value.asNumber() : undefined;
}

// Bound decoded samples, not the longest image side. Long notes and scans
// must not be reduced to thumbnail resolution just because of their aspect ratio.
export const MAX_FLATE_BYTES = 96 * 1024 * 1024;

export function imageChannels(stream: PDFRawStream): number | undefined {
  const space = stream.dict.lookup(PDFName.of('ColorSpace'));
  const name = space?.toString();
  if (name === '/DeviceGray') return 1;
  if (name === '/DeviceRGB') return 3;
  if (name === '/DeviceCMYK') return 4;
  if (space instanceof PDFArray && space.size() === 2 &&
      space.lookup(0)?.toString() === '/ICCBased') {
    const profile = space.lookup(1);
    if (profile instanceof PDFRawStream) {
      const channels = number(profile.dict, 'N');
      if (channels === 1 || channels === 3 || channels === 4) return channels;
    }
  }
  return undefined;
}

export function flateGeometry(stream: PDFRawStream) {
  const width = number(stream.dict, 'Width');
  const height = number(stream.dict, 'Height');
  const channels = imageChannels(stream);
  if (width === undefined || height === undefined || channels === undefined ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width <= 0 || height <= 0 || width > 65536 ||
      number(stream.dict, 'BitsPerComponent') !== 8 ||
      (width * channels + 1) * height > MAX_FLATE_BYTES) return undefined;
  return { width, height, channels };
}

/** Recognize 8-bit predictors whose geometry matches the image's color space. */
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
  if (number(params, 'Colors', 1) !== imageChannels(stream) ||
      number(params, 'BitsPerComponent', 8) !== 8 ||
      number(params, 'Columns', 1) !== number(stream.dict, 'Width')) {
    return undefined;
  }
  return predictor;
}

/** Bound decompressed output by the declared image dimensions. */
export async function inflateExact(bytes: Uint8Array, size: number): Promise<Uint8Array> {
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

export function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export async function decodeFlateSamples(stream: PDFRawStream) {
  const geometry = flateGeometry(stream);
  const predictor = flatePredictor(stream);
  if (!geometry || predictor === undefined) throw new Error('Immagine Flate non supportata.');
  const { width, height, channels } = geometry;
  const stride = width * channels;
  const png = predictor >= 10;
  const raw = await inflateExact(stream.contents, (stride + (png ? 1 : 0)) * height);
  if (predictor === 1) return { ...geometry, data: raw };
  // Compact decoded rows in place: the unread input is always ahead of output.
  for (let y = 0; y < height; y++) {
    const offset = y * (stride + (png ? 1 : 0));
    const filter = png ? raw[offset] : 1;
    if (filter > 4) throw new Error('Predictor PNG non valido.');
    for (let i = 0; i < stride; i++) {
      const dest = y * stride + i;
      const left = i >= channels ? raw[dest - channels] : 0;
      const up = y > 0 ? raw[dest - stride] : 0;
      const upperLeft = y > 0 && i >= channels ? raw[dest - stride - channels] : 0;
      const correction = filter === 1 ? left : filter === 2 ? up :
        filter === 3 ? Math.floor((left + up) / 2) :
        filter === 4 ? paeth(left, up, upperLeft) : 0;
      raw[dest] = (raw[offset + (png ? 1 : 0) + i] + correction) & 255;
    }
  }
  return { ...geometry, data: raw.subarray(0, stride * height) };
}

export async function decodeFlateRgb(stream: PDFRawStream): Promise<ImageData> {
  const { width, height, channels, data } = await decodeFlateSamples(stream);
  if (channels !== 3 || width * height > 16_000_000) throw new Error('Immagine RGB troppo grande.');
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
    rgba[j] = data[i]; rgba[j + 1] = data[i + 1]; rgba[j + 2] = data[i + 2]; rgba[j + 3] = 255;
  }
  return { data: rgba, width, height, colorSpace: 'srgb' };
}

/** Quantize in the original sample space, keeping the ICC profile, pixel grid
 * and component count. This avoids JPEG halos and arbitrary downsampling. */
export async function quantizeFlateSamples(stream: PDFRawStream, step: 4 | 16) {
  const { data } = await decodeFlateSamples(stream);
  const lut = Uint8Array.from({ length: 256 }, (_, i) =>
    Math.min(255, Math.round(i / step) * step));
  for (let i = 0; i < data.length; i++) data[i] = lut[data[i]];
  const blob = new Blob([data.slice().buffer]);
  const result = await new Response(
    blob.stream().pipeThrough(new CompressionStream('deflate')),
  ).arrayBuffer();
  return new Uint8Array(result);
}
