import {describe,expect,it} from 'vitest';
import {PDFDocument,PDFName,PDFDict,PDFArray,PDFRawStream} from 'pdf-lib';
import {deduplicateBinaryResources} from '../src/compress-dedup';
import {BrowserPdfEngine} from '../src/index';
import {makeBinaryFixture,addFontPage,addIccPage,fontProgram,iccProfile} from './fixtures/binary-resources.mjs';

const n=PDFName.of;
async function inventory(bytes:Uint8Array,kind:'font'|'icc'){
  const doc=await PDFDocument.load(bytes,{updateMetadata:false});
  const refs:string[]=[];const descriptors:string[]=[];const widths:string[]=[];
  const payloads:Uint8Array[]=[];
  for(const p of doc.getPages()){
    const resources=p.node.Resources()!;
    if(kind==='font'){
      const font=resources.lookup(n('Font'),PDFDict).lookup(n('FixtureFont'),PDFDict);
      const descriptor=font.lookup(n('FontDescriptor'),PDFDict);
      descriptors.push(font.get(n('FontDescriptor'))!.toString());
      widths.push(font.lookup(n('Widths'),PDFArray).toString());
      refs.push(descriptor.get(n('FontFile2'))!.toString());
      payloads.push(descriptor.lookup(n('FontFile2'),PDFRawStream).contents);
    }else{
      const image=resources.lookup(n('XObject'),PDFDict).lookup(n('FixtureImage'),PDFRawStream);
      const color=image.dict.lookup(n('ColorSpace'),PDFArray);
      refs.push(color.get(1).toString());payloads.push(color.lookup(1,PDFRawStream).contents);
    }
  }
  return {refs,descriptors,widths,payloads};
}
describe('exact binary resource deduplication',()=>{
  it.each(['font','icc'] as const)('shrinks isolated repeated %s resources in the final light-preset PDF',async kind=>{
    const source=await makeBinaryFixture(kind,8);
    const before=await inventory(source,kind);
    const out=await new BrowserPdfEngine().compress(source,'light');
    const after=await inventory(out,kind);
    expect(new Set(before.refs).size).toBe(8);
    expect(new Set(after.refs).size).toBe(1);
    expect(after.refs.length).toBe(8);
    expect(after.widths).toEqual(before.widths);
    if(kind==='font')expect(new Set(after.descriptors).size).toBe(8);
    // Compare decoded programs/profiles; structural normalization may
    // change the original Flate encoding but not the resource bytes.
    const inflate=async(bytes:Uint8Array)=>new Uint8Array(await new Response(
      new Blob([bytes.slice().buffer]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    const expected=await inflate(before.payloads[0]);
    for(const payload of after.payloads)expect(await inflate(payload)).toEqual(expected);
    expect(out.length).toBeLessThan(source.length*0.9);
    console.log('Exact binary dedup bytes:',kind,source.length,out.length);
  },30_000);
  it('does not merge font programs with different stream semantics or ICC profiles with different ranges',async()=>{
    const doc=await PDFDocument.create();
    addFontPage(doc,fontProgram(doc));addFontPage(doc,fontProgram(doc,{Length1:865}));
    addIccPage(doc,iccProfile(doc));addIccPage(doc,iccProfile(doc,{Range:[0,1,0,1,0,0.9]}));
    const source=await doc.save();
    expect(await deduplicateBinaryResources(source)).toBe(source);
  });
  it('does not rewrite an already shared program or profiles with extra metadata',async()=>{
    const doc=await PDFDocument.create();
    const shared=fontProgram(doc);addFontPage(doc,shared);addFontPage(doc,shared);
    addIccPage(doc,iccProfile(doc,{CustomFlag:1}));addIccPage(doc,iccProfile(doc,{CustomFlag:1}));
    const source=await doc.save();
    expect(await deduplicateBinaryResources(source)).toBe(source);
  });
  it('redirects ICCBased arrays and OutputIntent references without merging their parent dictionaries',async()=>{
    const doc=await PDFDocument.create();
    const p=iccProfile(doc),q=iccProfile(doc);
    addIccPage(doc,p);
    const intent=doc.context.register(doc.context.obj({
      Type:'OutputIntent',S:'GTS_PDFA1',OutputConditionIdentifier:PDFName.of('Fixture'),DestOutputProfile:q,
    }));
    doc.catalog.set(n('OutputIntents'),doc.context.obj([intent]));
    const out=await deduplicateBinaryResources(await doc.save());
    const parsed=await PDFDocument.load(out);
    const color=parsed.getPage(0).node.Resources()!.lookup(n('XObject'),PDFDict).lookup(n('FixtureImage'),PDFRawStream).dict.lookup(n('ColorSpace'),PDFArray);
    const output=parsed.catalog.lookup(n('OutputIntents'),PDFArray).lookup(0,PDFDict);
    expect(output.get(n('DestOutputProfile'))!.toString()).toBe(color.get(1).toString());
    expect(output.get(n('S'))!.toString()).toBe('/GTS_PDFA1');
  });
});
