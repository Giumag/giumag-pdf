import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName } from 'pdf-lib';
import { decodeFlateRgb, flatePredictor, decodeFlateSamples, flateGeometry, quantizeFlateSamples } from '../src/compress-flate';

describe('Flate RGB image decoding', () => {
  async function fixture(data: number[], predictor?: number, columns = 2) {
    const doc = await PDFDocument.create();
    return doc.context.flateStream(Uint8Array.from(data), {
      Width: 2, Height: 2, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
      ...(predictor === undefined ? {} : { DecodeParms: {
        Predictor: predictor, Columns: columns, Colors: 3, BitsPerComponent: 8,
      } }),
    });
  }

  const pixels = [10, 20, 30, 40, 50, 60, 11, 22, 33, 45, 55, 66];
  const rgba = [10,20,30,255,40,50,60,255,11,22,33,255,45,55,66,255];

  it('decodes plain RGB samples', async () => {
    const image = await decodeFlateRgb(await fixture(pixels));
    expect([image.width, image.height]).toEqual([2, 2]);
    expect(Array.from(image.data)).toEqual(rgba);
  });

  it('reverses TIFF horizontal differencing', async () => {
    const image = await decodeFlateRgb(await fixture(
      [10,20,30,30,30,30,11,22,33,34,33,33], 2,
    ));
    expect(Array.from(image.data)).toEqual(rgba);
  });

  it('reverses PNG Sub and Up filters', async () => {
    const image = await decodeFlateRgb(await fixture(
      [1,10,20,30,30,30,30,2,1,2,3,5,5,6], 15,
    ));
    expect(Array.from(image.data)).toEqual(rgba);
  });

  it('reverses PNG Average and Paeth filters', async () => {
    const image = await decodeFlateRgb(await fixture(
      [3,10,20,30,35,40,45,4,1,2,3,5,5,6], 15,
    ));
    expect(Array.from(image.data)).toEqual(rgba);
  });

  it('rejects invalid predictor geometry', async () => {
    expect(flatePredictor(await fixture(pixels, 15, 3))).toBeUndefined();
  });

  it('rejects truncated or excess decompressed data', async () => {
    await expect(decodeFlateRgb(await fixture(pixels.slice(1)))).rejects.toThrow();
    await expect(decodeFlateRgb(await fixture([...pixels, 0]))).rejects.toThrow();
  });
});

describe('adaptive sample-space compression', () => {
  it('accepts a large ICC RGB image without forcing a thumbnail', async () => {
    const doc = await PDFDocument.create();
    const profile = doc.context.register(doc.context.flateStream(new Uint8Array(128), { N: 3 }));
    const stream = doc.context.flateStream(new Uint8Array(0), {
      Width: 1462, Height: 11939, BitsPerComponent: 8,
      ColorSpace: ['ICCBased', profile],
    });
    expect(flateGeometry(stream)).toEqual({ width: 1462, height: 11939, channels: 3 });
    stream.dict.set(PDFName.of('Width'), doc.context.obj(100000));
    expect(flateGeometry(stream)).toBeUndefined();
  });

  it.each([['DeviceGray', 1], ['DeviceCMYK', 4]] as const)(
    'preserves %s channel count with TIFF predictor and bounded quantization',
    async (space, channels) => {
      const doc = await PDFDocument.create();
      const raw = new Uint8Array(channels * 4);
      raw.fill(17, 0, channels);
      raw.fill(13, channels, channels * 2);
      raw.fill(255, channels * 2, channels * 3);
      raw.fill(2, channels * 3);
      const stream = doc.context.flateStream(raw, {
        Width: 2, Height: 2, ColorSpace: space, BitsPerComponent: 8,
        DecodeParms: { Predictor: 2, Colors: channels, Columns: 2, BitsPerComponent: 8 },
      });
      const decoded = await decodeFlateSamples(stream);
      expect(Array.from(decoded.data)).toEqual([17,30,255,1].flatMap(x => Array(channels).fill(x)));
      const compressed = await quantizeFlateSamples(stream, 16);
      const out = await new Response(new Blob([compressed.slice().buffer]).stream()
        .pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
      expect(Array.from(new Uint8Array(out))).toEqual([16,32,255,0].flatMap(x => Array(channels).fill(x)));
    },
  );
});
