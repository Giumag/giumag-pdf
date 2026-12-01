import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFRawStream, PDFHexString } from 'pdf-lib';
import { analyzePdfCompression } from '../src/index';

describe('read-only compression inventory',()=>{
  it('counts shared resources once, classifies stream payloads and distinguishes candidates from exclusions',async()=>{
    const doc=await PDFDocument.create();
    const a=doc.addPage([200,1200]),b=doc.addPage();
    a.drawText('Native text and vector data');b.drawText('Shared resources');
    const image=(bits:number,space:unknown,filter?:string)=>doc.context.register(
      filter ? PDFRawStream.of(doc.context.obj({Type:'XObject',Subtype:'Image',Width:32,Height:16,
        BitsPerComponent:bits,ColorSpace:space as string,Filter:filter}),Uint8Array.of(1,2,3))
      : doc.context.flateStream(new Uint8Array(32*16*3),{Type:'XObject',Subtype:'Image',
        Width:32,Height:16,BitsPerComponent:bits,ColorSpace:space as string}));
    const shared=image(8,'DeviceRGB');
    a.node.setXObject(PDFName.of('Shared'),shared);b.node.setXObject(PDFName.of('Shared'),shared);
    a.node.setXObject(PDFName.of('Indexed'),image(4,['Indexed','DeviceRGB',1,PDFHexString.of('000000ffffff')]));
    b.node.setXObject(PDFName.of('Jpx'),image(8,'DeviceRGB','JPXDecode'));
    b.node.setXObject(PDFName.of('GrayJpeg'),image(8,'DeviceGray','DCTDecode'));
    await doc.attach(Uint8Array.of(1,2,3,4),'private-name.bin',{mimeType:'application/octet-stream'});
    const source=await doc.save();
    const before=source.slice();
    const result=await analyzePdfCompression(source);
    expect(source).toEqual(before);
    expect(result.fileBytes).toBe(source.length);
    expect(result.pageCount).toBe(2);
    expect(result.categories.images.count).toBe(4);
    expect(result.candidateImages.count).toBe(1);
    expect(result.excludedImages.count).toBe(3);
    expect(result.categories['page-content'].count).toBeGreaterThanOrEqual(2);
    expect(result.categories.attachments.count).toBe(1);
    expect(result.features).toContain('elongated-pages');
    expect(result.imageGroups.map(g=>g.eligibility)).toEqual(expect.arrayContaining(['candidate:flate','bit-depth','filter-chain','jpeg-colorspace']));
    expect(Object.values(result.categories).reduce((sum,bucket)=>sum+bucket.bytes,0)).toBe(result.streamBytes);
    expect(JSON.stringify(result)).not.toContain('private-name');
  });
  it('reports the existing global soft-mask exclusion instead of claiming direct eligibility',async()=>{
    const doc=await PDFDocument.create();const page=doc.addPage();
    const image=doc.context.register(doc.context.flateStream(new Uint8Array(300),{Type:'XObject',Subtype:'Image',Width:10,Height:10,BitsPerComponent:8,ColorSpace:'DeviceRGB'}));
    page.node.setXObject(PDFName.of('Photo'),image);
    const group=doc.context.register(doc.context.flateStream(new Uint8Array(0),{Type:'XObject',Subtype:'Form',BBox:[0,0,10,10]}));
    const state=doc.context.register(doc.context.obj({Type:'ExtGState',SMask:{S:'Luminosity',G:group}}));
    page.node.setExtGState(PDFName.of('State'),state);
    const report=await analyzePdfCompression(await doc.save());
    expect(report.candidateImages.count).toBe(0);
    expect(report.imageGroups[0].eligibility).toBe('complex-soft-mask');
    expect(report.warnings).toContain('complex-soft-mask');
  });
  it('identifies direct mask references separately from color images',async()=>{
    const doc=await PDFDocument.create();const page=doc.addPage();
    const mask=doc.context.register(doc.context.flateStream(new Uint8Array(100),{Type:'XObject',Subtype:'Image',Width:10,Height:10,BitsPerComponent:8,ColorSpace:'DeviceGray'}));
    const image=doc.context.register(doc.context.flateStream(new Uint8Array(300),{Type:'XObject',Subtype:'Image',Width:10,Height:10,BitsPerComponent:8,ColorSpace:'DeviceRGB',SMask:mask}));
    page.node.setXObject(PDFName.of('Masked'),image);
    const report=await analyzePdfCompression(await doc.save());
    expect(report.categories.images.count).toBe(1);
    expect(report.categories.masks.count).toBe(1);
    expect(report.excludedImages.count).toBe(2);
    expect(report.imageGroups.map(g=>g.eligibility)).toEqual(expect.arrayContaining(['mask-reference','special-semantics']));
  });
});
