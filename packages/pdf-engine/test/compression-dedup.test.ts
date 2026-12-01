import {describe,expect,it} from 'vitest';
import {PDFDocument,PDFName,PDFDict,PDFRawStream,PDFRef,pushGraphicsState,popGraphicsState,concatTransformationMatrix,drawObject} from 'pdf-lib';
import {createPdfToolkit} from 'pdfstudio';
import {deduplicateImageResources} from '../src/compress-dedup';
import {BrowserPdfEngine} from '../src/index';

const name=PDFName.of;
function noise(length:number){
  const bytes=new Uint8Array(length);
  let seed=123456789;
  for(let i=0;i<length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;bytes[i]=seed>>>24;}
  return bytes;
}
function image(doc:PDFDocument,data:Uint8Array,extra:Record<string,unknown>={}){
  return doc.context.register(doc.context.flateStream(data,{
    Type:'XObject',Subtype:'Image',Width:256,Height:256,ColorSpace:'DeviceGray',BitsPerComponent:8,...extra,
  }));
}
function paint(doc:PDFDocument,ref:PDFRef){
  const p=doc.addPage([256,256]),key=name('Photo');
  p.node.setXObject(key,ref);
  p.pushOperators(pushGraphicsState(),concatTransformationMatrix(256,0,0,256,0,0),drawObject(key),popGraphicsState());
  return p;
}
async function inspect(bytes:Uint8Array){
  const doc=await PDFDocument.load(bytes,{updateMetadata:false});
  const refs=doc.getPages().map(p=>p.node.Resources()!.lookup(name('XObject'),PDFDict).get(name('Photo'))!.toString());
  const images=doc.context.enumerateIndirectObjects().filter(([,obj])=>obj instanceof PDFRawStream&&obj.dict.lookup(name('Subtype'))?.toString()==='/Image');
  return {refs,images,doc};
}
describe('exact encoded image resource deduplication',()=>{
  it('deduplicates independently stored repeated images in the final PDF without recoding them',async()=>{
    const doc=await PDFDocument.create();const raw=noise(256*256);
    for(let i=0;i<6;i++)paint(doc,image(doc,raw));
    const source=await doc.save();
    const before=await inspect(source);
    expect(new Set(before.refs).size).toBe(6);
    const out=await new BrowserPdfEngine().compress(source,'light');
    const after=await inspect(out);
    expect(after.doc.getPageCount()).toBe(6);
    expect(new Set(after.refs).size).toBe(1);
    expect(after.images.length).toBe(1);
    expect(out.length).toBeLessThan(source.length*0.25);
    const toolkit=await createPdfToolkit();
    const normalized=await inspect(await toolkit.compress(source));
    expect((after.images[0][1] as PDFRawStream).contents).toEqual((normalized.images[0][1] as PDFRawStream).contents);
    console.log('Exact resource dedup bytes:',source.length,out.length);
  },30_000);
  it('retains different encoded bytes, different Decode arrays and masked resources',async()=>{
    const doc=await PDFDocument.create();const raw=noise(256*256);
    const modified=raw.slice();modified[0]^=255;
    paint(doc,image(doc,raw));paint(doc,image(doc,modified));
    paint(doc,image(doc,raw,{Decode:[1,0]}));
    const mask=image(doc,new Uint8Array(256*256).fill(127));
    paint(doc,image(doc,raw,{SMask:mask}));paint(doc,image(doc,raw,{SMask:mask}));
    const source=await doc.save();
    expect(await deduplicateImageResources(source)).toBe(source);
  });
  it('does not merge a soft-mask stream even if also named as an image resource',async()=>{
    const doc=await PDFDocument.create();const raw=noise(256*256);
    const mask=image(doc,raw);
    paint(doc,mask);paint(doc,image(doc,raw));
    paint(doc,image(doc,raw,{SMask:mask}));
    const source=await doc.save();
    expect(await deduplicateImageResources(source)).toBe(source);
  });
  it('does not rewrite an already shared image or resource-specific default colors',async()=>{
    const doc=await PDFDocument.create();const raw=noise(256*256),shared=image(doc,raw);
    paint(doc,shared);paint(doc,shared);
    const source=await doc.save();
    expect(await deduplicateImageResources(source)).toBe(source);
    const p=paint(doc,image(doc,raw));
    p.node.Resources()!.set(name('ColorSpace'),doc.context.obj({DefaultGray:'DeviceGray'}));
    const withDefault=await doc.save();
    expect(await deduplicateImageResources(withDefault)).toBe(withDefault);
  });
  it('redirects duplicate images inside form resources while preserving form content',async()=>{
    const doc=await PDFDocument.create();const raw=noise(256*256);
    const direct=image(doc,raw),nested=image(doc,raw),page=paint(doc,direct);
    const form=doc.context.flateStream(new TextEncoder().encode('q 256 0 0 256 0 0 cm /Inner Do Q'),{
      Type:'XObject',Subtype:'Form',BBox:[0,0,256,256],Resources:{XObject:{Inner:nested}},
    });
    const formRef=doc.context.register(form);
    page.node.setXObject(name('Form'),formRef);
    page.pushOperators(drawObject(name('Form')));
    const source=await doc.save();
    const out=await deduplicateImageResources(source);
    expect(out).not.toBe(source);
    const result=await PDFDocument.load(out);
    const x=result.getPage(0).node.Resources()!.lookup(name('XObject'),PDFDict);
    const formAfter=result.context.lookup(x.get(name('Form')),PDFRawStream);
    const inner=formAfter.dict.lookup(name('Resources'),PDFDict).lookup(name('XObject'),PDFDict).get(name('Inner'));
    expect(inner?.toString()).toBe(x.get(name('Photo'))?.toString());
    expect(formAfter.contents).toEqual(form.contents);
  });
});
