import {describe,expect,it} from 'vitest';
import {PDFDocument,PDFName,PDFRawStream,PDFDict,PDFHexString,pushGraphicsState,popGraphicsState,concatTransformationMatrix,drawObject} from 'pdf-lib';
import {decodeLosslessImageSamples,optimizeLosslessImageStreams} from '../src/compress-lossless-images';
import {BrowserPdfEngine} from '../src/index';
import {createPdfToolkit} from 'pdfstudio';

const name=PDFName.of;
function data(width:number,height:number,bits:number,colors=1){
  const stride=Math.ceil(width*bits*colors/8);
  const row=new Uint8Array(stride);
  let seed=123456789;
  for(let x=0;x<stride;x++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;row[x]=seed>>>24;}
  const bytes=new Uint8Array(stride*height);
  for(let y=0;y<height;y++)for(let x=0;x<stride;x++)bytes[y*stride+x]=(row[x]+y)&255;
  return bytes;
}
async function fixture(bits:number,indexed=false){
  const doc=await PDFDocument.create();const width=1024,height=512;
  const samples=data(width,height,bits);
  const color=indexed?['Indexed','DeviceRGB',15,PDFHexString.of(Array.from({length:16},(_,i)=>(i*17).toString(16).padStart(2,'0').repeat(3)).join(''))]:'DeviceGray';
  const stream=doc.context.flateStream(samples,{Type:'XObject',Subtype:'Image',Width:width,Height:height,BitsPerComponent:bits,ColorSpace:color});
  const ref=doc.context.register(stream),page=doc.addPage([512,256]);
  page.node.setXObject(name('Scan'),ref);
  page.pushOperators(pushGraphicsState(),concatTransformationMatrix(512,0,0,256,0,0),drawObject(name('Scan')),popGraphicsState());
  return {samples,source:await doc.save(),encoded:stream.contents.length};
}
async function image(bytes:Uint8Array){
  const doc=await PDFDocument.load(bytes,{updateMetadata:false});
  const ref=doc.getPage(0).node.Resources()!.lookup(name('XObject'),PDFDict).get(name('Scan'));
  return doc.context.lookup(ref,PDFRawStream);
}
describe('exact-sample isolated compression',()=>{
  it.each([1,2,4,8,16])('reduces isolated %i-bit grayscale images without sample changes',async bits=>{
    const f=await fixture(bits);
    const out=await optimizeLosslessImageStreams(f.source);
    const result=await image(out);
    expect(result.contents.length).toBeLessThan(f.encoded*0.8);
    expect(result.dict.lookup(name('BitsPerComponent')).toString()).toBe(String(bits));
    expect(await decodeLosslessImageSamples(result)).toEqual(f.samples);
    const again=await optimizeLosslessImageStreams(out);
    expect(again).toBe(out);
  },30_000);
  it('preserves indexed palette and samples in an isolated 4-bit document',async()=>{
    const f=await fixture(4,true);
    const before=await image(f.source);
    const after=await image(await optimizeLosslessImageStreams(f.source));
    expect(after.contents.length).toBeLessThan(before.contents.length*0.8);
    expect(after.dict.lookup(name('ColorSpace')).toString()).toBe(before.dict.lookup(name('ColorSpace')).toString());
    expect(await decodeLosslessImageSamples(after)).toEqual(f.samples);
  },30_000);
  it('keeps the optimized predictor through the real qpdf structural writer',async()=>{
    const f=await fixture(8);
    const toolkit=await createPdfToolkit();
    const predicted=await optimizeLosslessImageStreams(await toolkit.compress(f.source));
    const before=await image(predicted);
    expect(before.dict.lookup(name('DecodeParms'),PDFDict).lookup(name('Predictor')).toString()).toBe('15');
    const written=await toolkit.raw([predicted],['--decode-level=none','--compress-streams=y','--compression-level=9','--object-streams=generate','$in0','$out']);
    const after=await image(written);
    expect(after.contents).toEqual(before.contents);
    expect(after.dict.lookup(name('DecodeParms'),PDFDict).lookup(name('Predictor')).toString()).toBe('15');
    expect(written.length).toBeLessThan(f.source.length*0.8);
    expect(await decodeLosslessImageSamples(after)).toEqual(f.samples);
    console.log('Predictor normalization bytes:',f.source.length,predicted.length,written.length);
  },30_000);
  it('actually improves the final light-preset PDF after structural normalization',async()=>{
    const f=await fixture(8);
    const engine=new BrowserPdfEngine();
    const out=await engine.compress(f.source,'light');
    expect(out.length).toBeLessThan(f.source.length*0.8);
    const result=await image(out);
    expect(result.dict.lookup(name('DecodeParms'),PDFDict).lookup(name('Predictor')).toString()).toBe('15');
    expect(await decodeLosslessImageSamples(result)).toEqual(f.samples);
    console.log('Final light-preset bytes:',f.source.length,out.length);
  },30_000);
});
