import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNull, PDFNumber, PDFRawStream } from 'pdf-lib';
import { inflateExact, paeth } from './compress-flate';

// Separate bounded exact-sample path: no quantization or color conversion.
// It is safe to keep masks and their dependent images at their original grid.
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 128 * 1024 * 1024;
const name = PDFName.of;
function number(dict: PDFDict, key: string, fallback?: number) {
  const value = dict.lookup(name(key));
  if (value === undefined || value === PDFNull) return fallback;
  return value instanceof PDFNumber ? value.asNumber() : undefined;
}
function channels(stream: PDFRawStream) {
  const dict=stream.dict;
  if(dict.lookup(name('ImageMask'))?.toString()==='true')return 1;
  const cs=dict.lookup(name('ColorSpace'));
  const space=(cs instanceof PDFArray?cs.lookup(0):cs)?.toString();
  if(space==='/DeviceGray'||space==='/CalGray'||space==='/Indexed'||space==='/Separation')return 1;
  if(space==='/DeviceRGB'||space==='/CalRGB'||space==='/Lab')return 3;
  if(space==='/DeviceCMYK')return 4;
  if(space==='/ICCBased'&&cs instanceof PDFArray&&cs.size()===2){
    const profile=cs.lookup(1);
    if(profile instanceof PDFRawStream){
      const n=number(profile.dict,'N');
      if(n===1||n===3||n===4)return n;
    }
  }
  return undefined;
}
function geometry(stream:PDFRawStream) {
  const dict=stream.dict;
  if(dict.lookup(name('Subtype'))?.toString()!=='/Image'||dict.has(name('F'))||dict.has(name('FFilter'))||dict.has(name('FDecodeParms')))return;
  const width=number(dict,'Width'),height=number(dict,'Height'),colors=channels(stream);
  const bits=number(dict,'BitsPerComponent',dict.lookup(name('ImageMask'))?.toString()==='true'?1:undefined);
  if(width===undefined||height===undefined||colors===undefined||bits===undefined||
    !Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||width>65536||
    ![1,2,4,8,16].includes(bits))return;
  const stride=Math.ceil(width*colors*bits/8),bpp=Math.max(1,Math.ceil(colors*bits/8));
  if((stride+1)*height>MAX_IMAGE_BYTES)return;
  const f=dict.lookup(name('Filter'));
  const filter=f instanceof PDFArray?(f.size()===1?f.lookup(0):undefined):f;
  const plain=f===undefined||f===PDFNull;
  if(!plain&&filter?.toString()!=='/FlateDecode')return;
  let parms=dict.lookup(name('DecodeParms'));
  if(parms instanceof PDFArray){
    if(parms.size()!==1)return;
    parms=parms.lookup(0);
  }
  let predictor=1;
  if(parms&&parms!==PDFNull){
    if(plain||!(parms instanceof PDFDict))return;
    if(parms.entries().some(([key])=>!['/Predictor','/Colors','/Columns','/BitsPerComponent'].includes(key.toString())))return;
    const value=number(parms,'Predictor',1);
    if(value===undefined||![1,10,11,12,13,14,15].includes(value))return; // TIFF path is deliberately separate.
    predictor=value;
    if(predictor!==1&&(number(parms,'Colors',1)!==colors||number(parms,'Columns',1)!==width||number(parms,'BitsPerComponent',8)!==bits))return;
  }
  return {width,height,colors,bits,stride,bpp,plain,predictor,budget:(stride+1)*height};
}
type Geometry=NonNullable<ReturnType<typeof geometry>>;
async function decode(stream:PDFRawStream,g:Geometry){
  const png=g.predictor>=10;
  const size=(g.stride+(png?1:0))*g.height;
  const raw=g.plain?stream.contents.slice():await inflateExact(stream.contents,size);
  if(raw.length!==size)throw new Error('Invalid image sample length');
  if(!png)return raw;
  for(let y=0;y<g.height;y++){
    const src=y*(g.stride+1),dst=y*g.stride,filter=raw[src];
    if(filter>4)throw new Error('Invalid image predictor');
    for(let i=0;i<g.stride;i++){
      const left=i>=g.bpp?raw[dst+i-g.bpp]:0;
      const up=y?raw[dst+i-g.stride]:0;
      const upperLeft=y&&i>=g.bpp?raw[dst+i-g.stride-g.bpp]:0;
      const correction=filter===1?left:filter===2?up:filter===3?Math.floor((left+up)/2):filter===4?paeth(left,up,upperLeft):0;
      raw[dst+i]=(raw[src+i+1]+correction)&255;
    }
  }
  return raw.subarray(0,g.stride*g.height);
}
export async function decodeLosslessImageSamples(stream:PDFRawStream){
  const g=geometry(stream);
  if(!g)throw new Error('Unsupported exact-sample image');
  return decode(stream,g);
}
async function encode(data:Uint8Array,g:Geometry){
  let y=0;
  // Choose None, Sub or Up per row using the sum of signed residual
  // magnitudes. Only a single selected row is enqueued at a time.
  // Match CompressionStream's writable input type without unsafe casts.
  const source=new ReadableStream<BufferSource>({
    pull(controller){
      if(y>=g.height){controller.close();return;}
      const start=y*g.stride;
      const rows=[new Uint8Array(g.stride+1),new Uint8Array(g.stride+1),new Uint8Array(g.stride+1)];
      rows[1][0]=1;rows[2][0]=2;
      const scores=[0,0,0];
      for(let i=0;i<g.stride;i++){
        const raw=data[start+i];
        const left=i>=g.bpp?data[start+i-g.bpp]:0;
        const up=y?data[start+i-g.stride]:0;
        const sub=(raw-left)&255,vertical=(raw-up)&255;
        rows[0][i+1]=raw;rows[1][i+1]=sub;rows[2][i+1]=vertical;
        scores[0]+=Math.min(raw,256-raw);
        scores[1]+=Math.min(sub,256-sub);
        scores[2]+=Math.min(vertical,256-vertical);
      }
      const best=scores.indexOf(Math.min(...scores));
      controller.enqueue(rows[best]);y++;
    },
  });
  return new Uint8Array(await new Response(source.pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
}

export async function optimizeLosslessImageStreams(file:Uint8Array):Promise<Uint8Array>{
  const doc=await PDFDocument.load(file,{updateMetadata:false});
  let budget=0,changed=false;
  for(const [ref,stream] of doc.context.enumerateIndirectObjects()){
    if(!(stream instanceof PDFRawStream)||stream.contents.length<512)continue;
    try{
      const g=geometry(stream);
      if(!g||budget+g.budget>MAX_DOCUMENT_BYTES)continue;
      budget+=g.budget;
      const samples=await decode(stream,g);
      const encoded=await encode(samples,g);
      if(encoded.length+256>=stream.contents.length)continue;
      const dict=stream.dict.clone();
      dict.set(name('Filter'),name('FlateDecode'));
      dict.set(name('Length'),PDFNumber.of(encoded.length));
      dict.set(name('DecodeParms'),doc.context.obj({Predictor:15,Colors:g.colors,Columns:g.width,BitsPerComponent:g.bits}));
      const candidate=PDFRawStream.of(dict,encoded);
      const verified=await decodeLosslessImageSamples(candidate);
      if(verified.length!==samples.length||!verified.every((value,i)=>value===samples[i]))continue;
      doc.context.assign(ref,candidate);
      changed=true;
    }catch{
      // Unsupported or damaged streams retain their original bytes.
    }
  }
  if(!changed)return file;
  return doc.save({useObjectStreams:false,addDefaultPage:false,updateFieldAppearances:false});
}
