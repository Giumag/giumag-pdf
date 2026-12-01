import {describe,expect,it} from 'vitest';
import {PDFDocument,PDFName,PDFDict,PDFArray,PDFRawStream} from 'pdf-lib';
import {createPdfToolkit} from 'pdfstudio';
import {inflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {deduplicateBinaryResources} from '../src/compress-dedup';
import {BrowserPdfEngine} from '../src/index';
import {makeBinaryFixture,addFontPage,addIccPage,fontProgram,iccProfile} from './fixtures/binary-resources.mjs';

const n=PDFName.of;
async function inventory(bytes:Uint8Array,kind:'font'|'icc'){
  const doc=await PDFDocument.load(bytes,{updateMetadata:false});
  const refs:string[]=[];const descriptors:string[]=[];const widths:string[]=[];
  const streams:PDFRawStream[]=[];
  for(const p of doc.getPages()){
    const resources=p.node.Resources()!;
    if(kind==='font'){
      const font=resources.lookup(n('Font'),PDFDict).lookup(n('FixtureFont'),PDFDict);
      const descriptor=font.lookup(n('FontDescriptor'),PDFDict);
      descriptors.push(font.get(n('FontDescriptor'))!.toString());
      widths.push(font.lookup(n('Widths'),PDFArray).toString());
      refs.push(descriptor.get(n('FontFile2'))!.toString());
      streams.push(descriptor.lookup(n('FontFile2'),PDFRawStream));
    }else{
      const image=resources.lookup(n('XObject'),PDFDict).lookup(n('FixtureImage'),PDFRawStream);
      const color=image.dict.lookup(n('ColorSpace'),PDFArray);
      refs.push(color.get(1).toString());streams.push(color.lookup(1,PDFRawStream));
    }
  }
  return {refs,descriptors,widths,streams};
}
// The structural writer may leave a binary resource unfiltered. Decode
// according to its declared filter, not an assumption about the original.
function decoded(stream:PDFRawStream):Uint8Array{
  const f=stream.dict.lookup(n('Filter'));
  if(!f)return Uint8Array.from(stream.contents);
  const filter=f instanceof PDFArray&&f.size()===1?f.lookup(0):f;
  if(filter?.toString()!=='/FlateDecode')throw Error('Unexpected fixture filter: '+f.toString());
  return Uint8Array.from(inflateSync(stream.contents));
}
const sha=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
function report(label:string,bytes:Uint8Array,view:Awaited<ReturnType<typeof inventory>>){
  console.log('Binary dedup stage:',label,JSON.stringify({
    bytes:bytes.length,refs:[...new Set(view.refs)],
    streams:view.streams.map(s=>({dict:s.dict.toString(),bytes:s.contents.length,encodedHash:sha(s.contents),decodedHash:sha(decoded(s))})),
  }));
}
describe('exact binary resource deduplication',()=>{
  it.each(['font','icc'] as const)('checks %s dedup before and after the structural writer',async kind=>{
    const source=await makeBinaryFixture(kind,8);
    const toolkit=await createPdfToolkit();
    const before=await inventory(source,kind);
    const direct=await deduplicateBinaryResources(source);
    const normalized=await toolkit.compress(source);
    const normalizedView=await inventory(normalized,kind);
    const candidate=await deduplicateBinaryResources(normalized);
    const candidateView=await inventory(candidate,kind);
    const preserveOnly=await toolkit.raw([candidate],['--stream-data=preserve','--object-streams=generate','$in0','$out']);
    const written=await toolkit.raw([candidate],['--decode-level=none','--compress-streams=y','--compression-level=9','--object-streams=generate','$in0','$out']);
    const writtenView=await inventory(written,kind);
    report(kind+' source',source,before);
    report(kind+' direct',direct,await inventory(direct,kind));
    report(kind+' normalized',normalized,normalizedView);
    report(kind+' candidate',candidate,candidateView);
    report(kind+' preserve-only',preserveOnly,await inventory(preserveOnly,kind));
    report(kind+' written',written,writtenView);
    const expected=decoded(before.streams[0]);
    if(kind==='font'){
      expect(Buffer.from(expected.subarray(0,4)).toString('hex')).toBe('00010000');
      expect(expected.length).toBe(864);
    }else{
      expect(Buffer.from(expected.subarray(36,40)).toString('ascii')).toBe('acsp');
      expect(Buffer.from(expected).readUInt32BE(0)).toBe(expected.length);
    }
    for(const stage of [normalizedView,candidateView,writtenView])
      for(const stream of stage.streams)expect(decoded(stream)).toEqual(expected);
    expect(new Set((await inventory(direct,kind)).refs).size).toBe(1);
    expect(new Set(candidateView.refs).size).toBe(1);
    expect(new Set(writtenView.refs).size).toBe(1);
    // The compact writer must keep the original encoded payloads intact.
    for(const stream of writtenView.streams)expect(stream.contents).toEqual(candidateView.streams[0].contents);
    expect(written.length).toBeLessThan(normalized.length);
  },30_000);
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
    const expected=decoded(before.streams[0]);
    for(const stream of after.streams)expect(decoded(stream)).toEqual(expected);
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
