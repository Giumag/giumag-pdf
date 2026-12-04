import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { assertCompressionAllowed, BrowserPdfEngine, analyzePdfCompression } from '../src/index';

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

  it.each(['mime','relationship','filespec-string','direct-nested'] as const)(
    'blocks all rewrite modes for a synthetic C2PA marker: %s', async mode => {
      const doc = await PDFDocument.create();
      doc.addPage().drawText('Synthetic provenance marker');
      const n = PDFName.of;
      if (mode === 'mime') {
        // Deliberately invalid payload: a marker does not establish trust.
        await doc.attach(Uint8Array.of(0,1,2), 'fixture.bin', {mimeType:'application/c2pa'});
      } else if (mode === 'relationship') {
        const spec = doc.context.register(doc.context.obj({
          Type:'Filespec', F:PDFString.of('fixture.bin'), AFRelationship:'C2PA_Manifest',
          EF:{F:doc.context.register(doc.context.flateStream(Uint8Array.of(0,1,2),{Type:'EmbeddedFile'}))},
        }));
        doc.catalog.set(n('AF'),doc.context.obj([spec]));
      } else if (mode === 'filespec-string') {
        const spec = doc.context.register(doc.context.obj({Type:'Filespec',Subtype:PDFString.of('application/c2pa')}));
        doc.catalog.set(n('AF'),doc.context.obj([spec]));
      } else {
        doc.catalog.set(n('AF'),doc.context.obj([{Type:'Filespec',AFRelationship:'C2PA_Manifest'}]));
      }
      const bytes=await doc.save(), before=bytes.slice();
      for(const preset of ['light','recommended','strong'] as const)
        await expect(engine.compress(bytes,preset)).rejects.toThrow(/C2PA/);
      await expect(assertCompressionAllowed(bytes,true)).rejects.toThrow(/C2PA/);
      const analysis=await analyzePdfCompression(bytes);
      expect(analysis.features).toContain('c2pa-marker');
      expect(analysis.warnings).toContain('c2pa-rewrite-blocked');
      expect(bytes).toEqual(before);
    });
  it('does not block ordinary attachments merely named manifest or C2PA',async()=>{
    const doc=await PDFDocument.create();doc.addPage();
    await doc.attach(Uint8Array.of(0,1,2),'c2pa-manifest.bin',{mimeType:'application/octet-stream'});
    const bytes=await doc.save();
    await expect(assertCompressionAllowed(bytes)).resolves.toBeUndefined();
    await expect(assertCompressionAllowed(bytes,true)).resolves.toBeUndefined();
    expect((await analyzePdfCompression(bytes)).features).not.toContain('c2pa-marker');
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
