import {describe,expect,it} from 'vitest';
import {PDFDocument,PDFName,PDFRawStream,PDFDict,PDFHexString,PDFString,decodePDFRawStream,
  pushGraphicsState,popGraphicsState,concatTransformationMatrix,drawObject} from 'pdf-lib';
import {createPdfToolkit} from 'pdfstudio';
import {BrowserPdfEngine} from '../src/index';

const n=PDFName.of;
async function fixture(){
  const doc=await PDFDocument.create();
  const width=1024,height=512,row=new Uint8Array(width);
  let seed=123456789;
  for(let i=0;i<width;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;row[i]=seed>>>24;}
  const bytes=new Uint8Array(width*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)bytes[y*width+x]=(row[x]+y)&255;
  const ref=doc.context.register(doc.context.flateStream(bytes,{
    Type:'XObject',Subtype:'Image',Width:width,Height:height,BitsPerComponent:8,ColorSpace:'DeviceGray',
  }));
  const p=doc.addPage([width,height]),key=n('Scan');
  p.node.setXObject(key,ref);
  p.pushOperators(pushGraphicsState(),concatTransformationMatrix(width,0,0,height,0,0),drawObject(key),popGraphicsState());
  await doc.attach(new TextEncoder().encode('Original attachment data'),'note.txt',{mimeType:'text/plain',description:'Original text'});
  // Ordinary binary attachment; C2PA markers are tested in compression-safety.
  await doc.attach(Uint8Array.from([0,1,2,127,128,255]),'manifest.bin',{mimeType:'application/octet-stream',description:'Binary fixture'});
  return doc.save();
}
function readString(dict:PDFDict,key:string){
  const value=dict.lookup(n(key));
  if(!(value instanceof PDFHexString)&&!(value instanceof PDFString))throw Error('Missing PDF string: '+key);
  return {text:value.decodeText(),bytes:Array.from(value.asBytes())};
}
async function inventory(bytes:Uint8Array){
  const doc=await PDFDocument.load(bytes,{updateMetadata:false});
  const result=[];
  for(const [,o] of doc.context.enumerateIndirectObjects()){
    if(!(o instanceof PDFDict)||o.lookup(n('Type'))?.toString()!=='/Filespec')continue;
    const ef=o.lookup(n('EF'),PDFDict).lookup(n('F'),PDFRawStream);
    result.push({
      file:readString(o,'UF'),legacyFile:readString(o,'F'),description:readString(o,'Desc'),
      mime:ef.dict.lookup(n('Subtype'),PDFName).decodeText(),
      data:Array.from(decodePDFRawStream(ef).decode()),
    });
  }
  return result.sort((a,b)=>a.file.text.localeCompare(b.file.text));
}
describe('PDF name escaping and attachment integrity',()=>{
  it('accepts lower, upper and mixed-case hexadecimal escapes without double decoding',()=>{
    for(const encoded of ['text#2fplain','text#2Fplain'])expect(n(encoded).decodeText()).toBe('text/plain');
    expect(n('a#3ab#3Ac').decodeText()).toBe('a:b:c');
    expect(n('text#232fplain').decodeText()).toBe('text#2fplain');
    expect(n('text#2gplain').decodeText()).toBe('text#2gplain');
  });
  it('preserves attachment bytes, names, descriptions and MIME values through qpdf and all three presets',async()=>{
    const source=await fixture(),expected=await inventory(source);
    expect(expected.length).toBe(2);
    expect(expected.map(e=>e.file.text).sort()).toEqual(['manifest.bin','note.txt']);
    expect(expected.map(e=>e.description.text).sort()).toEqual(['Binary fixture','Original text']);
    expect(expected.map(e=>e.mime).sort()).toEqual(['application/octet-stream','text/plain']);
    const toolkit=await createPdfToolkit();
    const normalized=await toolkit.compress(source);
    expect(await inventory(normalized)).toEqual(expected);
    const intermediate=await PDFDocument.load(normalized,{updateMetadata:false});
    expect(await inventory(await intermediate.save())).toEqual(expected);
    for(const preset of ['light','recommended','strong'] as const){
      const output=await new BrowserPdfEngine().compress(source,preset);
      expect(output.byteLength).toBeLessThan(source.byteLength*0.8);
      expect(await inventory(output)).toEqual(expected);
      console.log('Attachment regression',preset,source.length,output.length);
    }
  },30_000);
});
