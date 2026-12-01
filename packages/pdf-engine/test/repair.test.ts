import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  PDFDocument,
} from 'pdf-lib';

import {
  repairPdfDocument,
} from '../src/index';

describe('repairPdfDocument', () => {
  it('riscrive un PDF valido mantenendolo leggibile', async () => {
    const source =
      await PDFDocument.create();

    source.addPage([
      300,
      400,
    ]);

    source.setTitle(
      'Giumag repair test',
    );

    const sourceBytes =
      await source.save({
        useObjectStreams: false,
      });

    const repaired =
      await repairPdfDocument(
        sourceBytes,
      );

    expect(
      repaired.byteLength,
    ).toBeGreaterThan(0);

    const reopened =
      await PDFDocument.load(
        repaired,
      );

    expect(
      reopened.getPageCount(),
    ).toBe(1);
  });

  it('recupera un PDF con puntatore startxref danneggiato', async () => {
    const doc=await PDFDocument.create();
    doc.setTitle('Damaged xref fixture');
    doc.addPage([320,480]).drawText('First page');
    doc.addPage([480,320]).drawText('Second page');
    const original=Buffer.from(await doc.save({useObjectStreams:false}));
    const damaged=original.toString('latin1').replace(
      /(startxref\s+)(\d+)(\s+%%EOF)/,
      (_,prefix,offset,suffix)=>prefix+'0'.repeat(offset.length)+suffix,
    );
    expect(damaged).not.toBe(original.toString('latin1'));
    const repaired=await repairPdfDocument(new Uint8Array(Buffer.from(damaged,'latin1')));
    const result=await PDFDocument.load(repaired,{updateMetadata:false});
    expect(result.getPageCount()).toBe(2);
    expect(result.getTitle()).toBe('Damaged xref fixture');
    expect(result.getPages().map(page=>page.getSize())).toEqual([{width:320,height:480},{width:480,height:320}]);
  });

  it('rifiuta un input vuoto', async () => {
    await expect(
      repairPdfDocument(
        new Uint8Array(),
      ),
    ).rejects.toThrow(
      'Il PDF è vuoto.',
    );
  });
});