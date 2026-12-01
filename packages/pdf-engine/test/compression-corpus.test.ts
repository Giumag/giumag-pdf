import { describe, expect, it } from 'vitest';
import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString,
  concatTransformationMatrix, decodePDFRawStream, drawObject,
  popGraphicsState, pushGraphicsState, rgb,
} from 'pdf-lib';
import { BrowserPdfEngine, type CompressionPreset } from '../src/index';
import { recompressEmbeddedJpegs } from '../src/compress-images';
import { decodeFlateSamples, quantizeFlateSamples } from '../src/compress-flate';

const presets: CompressionPreset[] = ['light', 'recommended', 'strong'];
const name = PDFName.of;
const engine = new BrowserPdfEngine();

function addImage(doc: PDFDocument, page: ReturnType<PDFDocument['addPage']>, stream: PDFRawStream, key: string, width: number, height: number) {
  const ref = doc.context.register(stream);
  page.node.setXObject(name(key), ref);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(width, 0, 0, height, 0, 0),
    drawObject(name(key)), popGraphicsState());
  return ref;
}

function image(doc: PDFDocument, key: string) {
  const ref = doc.getPage(0).node.Resources()?.lookup(name('XObject'), PDFDict).get(name(key));
  const result = doc.context.lookup(ref);
  if (!(result instanceof PDFRawStream)) throw new Error('Expected image: ' + key);
  return result;
}

function samples(width: number, height: number, channels: number) {
  const data = new Uint8Array(width * height * channels);
  let seed = 123456789;
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = (i % 90 < 9 ? 224 : 24) + (seed >>> 28);
  }
  return data;
}

function stream(doc: PDFDocument, data: Uint8Array, width: number, height: number, space: string, bits = 8) {
  return doc.context.flateStream(data, {
    Type: 'XObject', Subtype: 'Image', ColorSpace: space,
    Width: width, Height: height, BitsPerComponent: bits,
  });
}

function content(page: ReturnType<PDFDocument['getPage']>) {
  const contents = page.node.Contents();
  const objects = contents instanceof PDFArray
    ? Array.from({ length: contents.size() }, (_, i) => contents.lookup(i))
    : [contents];
  return objects.map(object => {
    if (!(object instanceof PDFRawStream)) throw new Error('Expected serialized page stream');
    return Buffer.from(decodePDFRawStream(object).decode()).toString('latin1');
  }).join('\n');
}

describe('compression corpus: document integrity and safe fallbacks', () => {
  it('preserves selectable text, vector operators, link and editable form in all presets', async () => {
    const doc = await PDFDocument.create();
    doc.setTitle('Vector and form fixture');
    doc.setAuthor('Giumag QA');
    const page = doc.addPage([612, 792]);
    page.drawText('Selectable text', { x: 30, y: 700 });
    page.drawRectangle({ x: 30, y: 500, width: 200, height: 100, color: rgb(0.2, 0.4, 0.8) });
    const field = doc.getForm().createTextField('answer');
    field.setText('Editable answer');
    field.addToPage(page, { x: 30, y: 350, width: 180, height: 30 });
    const link = doc.context.register(doc.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [30, 690, 180, 715],
      A: { S: 'URI', URI: PDFString.of('https://example.com/fixture') },
    }));
    page.node.addAnnot(link);
    const source = await doc.save();
    const before = await PDFDocument.load(source, { updateMetadata: false });
    for (const preset of presets) {
      const bytes = await engine.compress(source, preset);
      expect(bytes.byteLength).toBeLessThanOrEqual(source.byteLength);
      const after = await PDFDocument.load(bytes, { updateMetadata: false });
      expect(after.getPageCount()).toBe(1);
      expect(after.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
      expect(content(after.getPage(0))).toEqual(content(before.getPage(0)));
      expect(after.getTitle()).toBe('Vector and form fixture');
      expect(after.getAuthor()).toBe('Giumag QA');
      expect(after.getForm().getTextField('answer').getText()).toBe('Editable answer');
      const annots = after.getPage(0).node.Annots()!;
      const annotation = Array.from({ length: annots.size() }, (_, i) => annots.lookup(i))
        .find(a => a instanceof PDFDict && a.get(name('Subtype'))?.toString() === '/Link') as PDFDict;
      expect(annotation.lookup(name('A'), PDFDict).lookup(name('URI'), PDFString).decodeText())
        .toBe('https://example.com/fixture');
    }
  }, 30_000);

  it.each([['DeviceGray', 1], ['DeviceCMYK', 4]] as const)(
    'compresses %s scans while preserving their sample space and geometry',
    async (space, channels) => {
      const doc = await PDFDocument.create();
      const page = doc.addPage([300, 500]);
      const width = 300, height = 500;
      const raw = samples(width, height, channels);
      addImage(doc, page, stream(doc, raw, width, height, space), 'Scan', width, height);
      const source = await doc.save();
      const sizes = [];
      for (const preset of presets) {
        const bytes = await engine.compress(source, preset);
        sizes.push(bytes.byteLength);
        const after = await PDFDocument.load(bytes, { updateMetadata: false });
        const target = image(after, 'Scan');
        expect(target.dict.lookup(name('ColorSpace')).toString()).toBe('/' + space);
        const decoded = await decodeFlateSamples(target);
        expect([decoded.width, decoded.height, decoded.channels]).toEqual([width, height, channels]);
        let maxError = 0;
        for (let i = 0; i < raw.length; i++) maxError = Math.max(maxError, Math.abs(raw[i] - decoded.data[i]));
        expect(maxError).toBeLessThanOrEqual(preset === 'light' ? 0 : preset === 'recommended' ? 2 : 8);
        expect(bytes.byteLength).toBeLessThanOrEqual(source.byteLength);
      }
      expect(sizes[1]).toBeLessThan(sizes[0]);
      expect(sizes[2]).toBeLessThan(sizes[1]);
    }, 30_000,
  );

  it('keeps masked images and bilevel scans untouched while compressing safe images', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 500]);
    const width = 240, height = 400;
    const alpha = stream(doc, samples(width, height, 1), width, height, 'DeviceGray');
    const alphaRef = doc.context.register(alpha);
    const masked = stream(doc, samples(width, height, 3), width, height, 'DeviceRGB');
    masked.dict.set(name('SMask'), alphaRef);
    addImage(doc, page, masked, 'Masked', width, height);
    const bilevel = stream(doc, new Uint8Array(width / 8 * height).fill(0xaa), width, height, 'DeviceGray', 1);
    addImage(doc, page, bilevel, 'Bilevel', width, height);
    addImage(doc, page, stream(doc, samples(width, height, 1), width, height, 'DeviceGray'), 'Safe', width, height);
    page.drawText('Text must remain native');
    const source = await doc.save();
    const before = await PDFDocument.load(source, { updateMetadata: false });
    const bytes = await recompressEmbeddedJpegs(source, 'strong');
    const after = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(content(after.getPage(0))).toEqual(content(before.getPage(0)));
    for (const key of ['Masked', 'Bilevel']) {
      expect(image(after, key).contents).toEqual(image(before, key).contents);
      expect(image(after, key).dict.toString()).toBe(image(before, key).dict.toString());
    }
    const beforeMask = image(before, 'Masked').dict.lookup(name('SMask'), PDFRawStream);
    const afterMask = image(after, 'Masked').dict.lookup(name('SMask'), PDFRawStream);
    expect(afterMask.contents).toEqual(beforeMask.contents);
    expect(image(after, 'Safe').contents.byteLength).toBeLessThan(image(before, 'Safe').contents.byteLength);
  }, 30_000);

  it('does not force different output or degrade an already quantized image', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([80, 80]);
    addImage(doc, page, stream(doc, new Uint8Array(80 * 80).fill(32), 80, 80, 'DeviceGray'), 'Flat', 80, 80);
    const source = await doc.save();
    for (const preset of ['recommended', 'strong'] as const) {
      const bytes = await recompressEmbeddedJpegs(source, preset);
      expect(bytes).toBe(source);
    }
  });

  it('actually decodes and quantizes a 17.45 MP elongated image at full resolution', async () => {
    const doc = await PDFDocument.create();
    const width = 1462, height = 11939;
    const row = samples(width, 1, 3);
    const raw = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y++) raw.set(row, y * row.length);
    const target = stream(doc, raw, width, height, 'DeviceRGB');
    const compressed = await quantizeFlateSamples(target, 16);
    const decoded = await new Response(new Blob([compressed.slice().buffer]).stream()
      .pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
    const result = new Uint8Array(decoded);
    expect(result.length).toBe(raw.length);
    for (const offset of [0, Math.floor(height / 2) * row.length, (height - 1) * row.length]) {
      for (let i = 0; i < row.length; i++) {
        expect(result[offset + i]).toBe(Math.min(255, Math.round(row[i] / 16) * 16));
      }
    }
  }, 60_000);
});
