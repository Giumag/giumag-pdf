import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { decodeAscii85Pdf } from '../src/compress-images';

import {
  BrowserPdfEngine,
  type CompressionPreset,
} from '../src/index';

async function createSyntheticPdf() {
  const doc = await PDFDocument.create();

  doc.addPage([320, 480]);
  doc.addPage([480, 320]);

  return doc.save();
}

async function createIncrementalCatalogPdf() {
  const doc = await PDFDocument.create();
  doc.addPage([320, 480]);
  doc.setTitle('Incremental metadata test');
  doc.setAuthor('Giumag QA');
  doc.setSubject('Retain original info fields');
  const info = doc.context.lookup(doc.context.trailerInfo.Info);
  if (!(info instanceof PDFDict)) {
    throw new Error('Dizionario /Info della fixture assente.');
  }
  info.set(PDFName.of('CustomQA'), PDFString.of('custom value'));
  const bytes = await doc.save({ useObjectStreams: false });
  const source = new TextDecoder('latin1').decode(bytes);
  const root = /\/Root\s+(\d+)\s+0\s+R/.exec(source);
  const count = /\/Size\s+(\d+)/.exec(source);
  const xref = /startxref\s+(\d+)/.exec(source);

  if (!root || !count || !xref) {
    throw new Error('Fixture PDF senza trailer atteso.');
  }

  const rootBody = new RegExp(
    `(?:^|\\n)${root[1]} 0 obj([\\s\\S]*?)endobj`,
  ).exec(source);

  if (!rootBody) {
    throw new Error('Catalogo PDF non trovato.');
  }

  const catalogOffset = bytes.length;
  const catalog = `\n${root[1]} 1 obj${rootBody[1]}endobj\n`;
  const nextXref = catalogOffset + catalog.length;
  const appendix =
    catalog +
    `xref\n${root[1]} 1\n${catalogOffset.toString().padStart(10, '0')} 00001 n \n` +
    `trailer\n<< /Size ${count[1]} /Root ${root[1]} 1 R /Prev ${xref[1]} >>\n` +
    `startxref\n${nextXref}\n%%EOF\n`;

  const extra = new TextEncoder().encode(appendix);
  const output = new Uint8Array(bytes.length + extra.length);
  output.set(bytes);
  output.set(extra, bytes.length);
  return output;
}

describe('BrowserPdfEngine compression', () => {
  const engine = new BrowserPdfEngine();

  const presets: CompressionPreset[] = [
    'light',
    'recommended',
    'strong',
  ];

  it.each(presets)(
    'produce un PDF valido con preset %s',
    async (preset) => {
      const source = await createSyntheticPdf();
      const result = await engine.compress(
        source,
        preset,
      );

      expect(result.byteLength).toBeGreaterThan(0);
      expect(result.byteLength).toBeLessThanOrEqual(
        source.byteLength,
      );

      const output = await PDFDocument.load(result);

      expect(output.getPageCount()).toBe(2);
    },
  );

  it('gestisce il trailer tradizionale anche nei preset con immagini', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 300]);
    const source = await doc.save({ useObjectStreams: false });

    for (const preset of ['recommended', 'strong'] as const) {
      const result = await engine.compress(source, preset);
      const opened = await PDFDocument.load(result);
      expect(opened.getPageCount()).toBe(1);
      expect(result.byteLength).toBeLessThanOrEqual(source.byteLength);
    }
  });

  it("conserva /Info anche quando l'ultimo trailer incrementale lo omette", async () => {
    const source = await createIncrementalCatalogPdf();
    const before = await PDFDocument.load(source, { updateMetadata: false });
    const beforeInfo = before.context.lookup(before.context.trailerInfo.Info);
    expect(beforeInfo).toBeInstanceOf(PDFDict);

    for (const preset of presets) {
      const result = await engine.compress(source, preset);
      const after = await PDFDocument.load(result, { updateMetadata: false });
      const afterInfo = after.context.lookup(after.context.trailerInfo.Info);
      expect(after.getPageCount()).toBe(1);
      expect(result.byteLength).toBeLessThanOrEqual(source.byteLength);
      expect(after.getTitle()).toBe('Incremental metadata test');
      expect(after.getAuthor()).toBe('Giumag QA');
      expect(after.getSubject()).toBe('Retain original info fields');
      expect(afterInfo).toBeInstanceOf(PDFDict);
      expect((afterInfo as PDFDict).lookup(PDFName.of('CustomQA'))?.toString())
        .toBe('(custom value)');
    }
  });

  it('non aumenta il file dopo un secondo passaggio', async () => {
    const source = await createSyntheticPdf();
    const first = await engine.compress(source, 'recommended');
    const second = await engine.compress(first, 'strong');

    expect(second.byteLength).toBeLessThanOrEqual(first.byteLength);
    expect((await PDFDocument.load(second)).getPageCount()).toBe(2);
  });

  it('decodifica correttamente ASCII85 e rifiuta stream invalidi', () => {
    const encoded = new TextEncoder().encode('87cURD]j7BEbo80~>');

    expect(new TextDecoder().decode(decodeAscii85Pdf(encoded)))
      .toBe('Hello world!');
    expect(Array.from(decodeAscii85Pdf(new TextEncoder().encode('z~>'))))
      .toEqual([0, 0, 0, 0]);
    expect(() => decodeAscii85Pdf(new TextEncoder().encode('!~>')))
      .toThrow('Sequenza ASCII85 incompleta.');
  });

  it('rifiuta un PDF vuoto', async () => {
    await expect(
      engine.compress(
        new Uint8Array(),
        'light',
      ),
    ).rejects.toThrow(
      'Il PDF da comprimere è vuoto.',
    );
  });
});
