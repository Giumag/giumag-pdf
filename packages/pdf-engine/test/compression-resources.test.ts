import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { decodeFlateSamples, flateGeometry, MAX_FLATE_BYTES } from '../src/compress-flate';

describe('compression resource boundaries', () => {
  it('rejects compressed streams that expand beyond declared image size', async () => {
    const doc = await PDFDocument.create();
    const raw = new Uint8Array(1024 * 1024);
    const stream = doc.context.flateStream(raw, {
      Width: 2, Height: 2, BitsPerComponent: 8, ColorSpace: 'DeviceGray',
    });
    expect(stream.contents.byteLength).toBeLessThan(2048);
    await expect(decodeFlateSamples(stream)).rejects.toThrow(/troppo grande/);
  });

  it('rejects oversized geometry before allocating decoded samples', async () => {
    const doc = await PDFDocument.create();
    const stream = doc.context.flateStream(new Uint8Array(1), {
      Width: 8192, Height: 8192, BitsPerComponent: 8, ColorSpace: 'DeviceCMYK',
    });
    expect(8192 * 8192 * 4).toBeGreaterThan(MAX_FLATE_BYTES);
    expect(flateGeometry(stream)).toBeUndefined();
    await expect(decodeFlateSamples(stream)).rejects.toThrow(/non supportata/);
  });

  it('rejects a malformed PNG predictor without producing a partial image', async () => {
    const doc = await PDFDocument.create();
    const stream = doc.context.flateStream(Uint8Array.from([9, 0, 0, 0, 0, 0]), {
      Width: 2, Height: 2, BitsPerComponent: 8, ColorSpace: 'DeviceGray',
      DecodeParms: { Predictor: 15, Columns: 2, Colors: 1, BitsPerComponent: 8 },
    });
    await expect(decodeFlateSamples(stream)).rejects.toThrow(/Predictor PNG non valido/);
  });
});
