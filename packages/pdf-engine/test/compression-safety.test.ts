import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { assertCompressionAllowed, BrowserPdfEngine } from '../src/index';

describe('compression safety', () => {
  const engine = new BrowserPdfEngine();

  it('does not rewrite a structurally signed PDF with any preset', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const sig = doc.context.register(doc.context.obj({
      Type: 'Sig', ByteRange: [0, 1, 2, 1], Contents: PDFHexString.of('00'),
    }));
    const field = doc.context.register(doc.context.obj({
      FT: 'Sig', T: PDFString.of('Signature'), V: sig,
    }));
    doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [field] }));
    const bytes = await doc.save({ updateFieldAppearances: false });
    for (const preset of ['light', 'recommended', 'strong'] as const) {
      await expect(engine.compress(bytes, preset)).rejects.toThrow(/firma digitale/);
    }
    await expect(assertCompressionAllowed(bytes, true)).rejects.toThrow(/firma digitale/);
  });

  it('does not treat an unsigned signature field as a digital signature', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const field = doc.context.register(doc.context.obj({ FT: 'Sig', T: PDFString.of('Unsigned') }));
    doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [field] }));
    await expect(assertCompressionAllowed(await doc.save({ updateFieldAppearances: false }))).resolves.toBeUndefined();
  });

  it('requires explicit unlocking before rewriting encrypted documents', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const bytes = await engine.protect(await doc.save(), { password: 'Test-password-123!' });
    await expect(assertCompressionAllowed(bytes)).rejects.toThrow(/protetto/);
    await expect(assertCompressionAllowed(bytes, true)).rejects.toThrow(/protetto/);
  }, 30_000);

  it('refuses visual flattening of XFA forms', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [], XFA: PDFString.of('<xfa/>') }));
    const bytes = await doc.save({ updateFieldAppearances: false });
    await expect(assertCompressionAllowed(bytes, true)).rejects.toThrow(/XFA/);
  });
});
