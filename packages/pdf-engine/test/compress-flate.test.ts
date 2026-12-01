import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { decodeFlateRgb, flatePredictor } from '../src/compress-flate';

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
