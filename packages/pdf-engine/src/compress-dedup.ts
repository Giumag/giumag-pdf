import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNull, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib';
import { collectImageMaskConstraints } from './compress-images';

// Limit both the amount of data inspected and the size of an individual hash.
const MAX_IMAGE_BYTES=32*1024*1024;
const MAX_HASH_BYTES=128*1024*1024;
const MAX_IMAGES=4096;
const name=PDFName.of;
const keys=new Set(['/Type','/Subtype','/Width','/Height','/BitsPerComponent',
  '/ColorSpace','/Filter','/DecodeParms','/Decode','/Interpolate','/Intent','/Length']);
const deviceSpaces=new Set(['/DeviceGray','/DeviceRGB','/DeviceCMYK']);

function signature(stream:PDFRawStream):string|undefined {
  const d=stream.dict;
  if(d.lookup(name('Subtype'))?.toString()!=='/Image'||
    !deviceSpaces.has(d.lookup(name('ColorSpace'))?.toString()??'')||
    stream.contents.length<512||stream.contents.length>MAX_IMAGE_BYTES)return;
  // Do not merge objects carrying masks, external data, optional content,
  // structural identifiers, metadata or unknown image dictionary extensions.
  if(d.entries().some(([key])=>!keys.has(key.toString())))return;
  // Compare primitive values and bounded arrays/dictionaries, not arbitrary
  // object graphs. Indirect resources must be the same reference.
  function token(value:unknown,depth=0):unknown {
    if(depth>4)throw Error('Complex image dictionary');
    if(value===PDFNull||value instanceof PDFName||value instanceof PDFNumber||
      value instanceof PDFBool||value instanceof PDFRef)return value.toString();
    if(value instanceof PDFArray&&value.size()<=16)return value.asArray().map(item=>token(item,depth+1));
    if(value instanceof PDFDict&&value.entries().length<=16)return value.entries()
      .sort(([a],[b])=>a.toString().localeCompare(b.toString())).map(([k,v])=>[k.toString(),token(v,depth+1)]);
    throw Error('Unsupported dictionary value');
  }
  try{
    return JSON.stringify(d.entries().filter(([key])=>key.toString()!=='/Length')
      .sort(([a],[b])=>a.toString().localeCompare(b.toString()))
      .map(([key,value])=>[key.toString(),token(value)]));
  }catch{return;}
}
function equal(a:Uint8Array,b:Uint8Array) {
  return a.length===b.length&&a.every((byte,i)=>byte===b[i]);
}
async function digest(bytes:Uint8Array) {
  const copy=new Uint8Array(bytes.length);
  copy.set(bytes);
  const hash=await crypto.subtle.digest('SHA-256',copy);
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}

/** Redirect only named image XObject resource entries. Never delete an object
 * manually: qpdf's reachability pass removes unreferenced copies. */
export async function deduplicateImageResources(file:Uint8Array):Promise<Uint8Array>{
  const doc=await PDFDocument.load(file,{updateMetadata:false});
  const objects=doc.context.enumerateIndirectObjects();
  const { maskRefs }=collectImageMaskConstraints(objects);
  const resourceDictionaries=new Set<PDFDict>();
  function addResources(value:unknown) {
    if(value instanceof PDFDict)resourceDictionaries.add(value);
  }
  for(const page of doc.getPages())addResources(page.node.Resources());
  for(const [,object] of objects){
    const d=object instanceof PDFRawStream?object.dict:object;
    if(!(d instanceof PDFDict))continue;
    const type=d.lookup(name('Type'))?.toString(),subtype=d.lookup(name('Subtype'))?.toString();
    if(type==='/Page'||type==='/Pages'||subtype==='/Form'||subtype==='/Type3'||d.lookup(name('PatternType'))?.toString()==='1')
      addResources(d.lookup(name('Resources')));
  }
  // Resource-specific default color spaces can change image interpretation.
  // Leave the entire document alone when such defaults are present.
  for(const resources of resourceDictionaries){
    const spaces=resources.lookup(name('ColorSpace'));
    if(spaces instanceof PDFDict&&['DefaultGray','DefaultRGB','DefaultCMYK'].some(key=>spaces.has(name(key))))return file;
  }
  const xobjects=new Set<PDFDict>();
  for(const resources of resourceDictionaries){
    const x=resources.lookup(name('XObject'));
    if(x instanceof PDFDict)xobjects.add(x);
  }
  const representatives=new Map<string,{ref:PDFRef;stream:PDFRawStream}>();
  const resolved=new Map<string,PDFRef>();
  const examined=new Set<string>();
  let hashBytes=0,changed=false;
  for(const resources of xobjects){
    for(const [key,value] of resources.entries()){
      if(!(value instanceof PDFRef))continue;
      const id=value.toString();
      const previous=resolved.get(id);
      if(previous){
        if(previous.toString()!==id){resources.set(key,previous);changed=true;}
        continue;
      }
      if(maskRefs.has(id)||examined.has(id)||examined.size>=MAX_IMAGES)continue;
      examined.add(id);
      const stream=doc.context.lookup(value);
      if(!(stream instanceof PDFRawStream))continue;
      const descriptor=signature(stream);
      if(!descriptor||hashBytes+stream.contents.length>MAX_HASH_BYTES)continue;
      hashBytes+=stream.contents.length;
      const identity=JSON.stringify([descriptor,await digest(stream.contents)]);
      const match=representatives.get(identity);
      if(match&&equal(stream.contents,match.stream.contents)){
        resolved.set(id,match.ref);
        resources.set(key,match.ref);
        changed=true;
      }else if(!match){
        representatives.set(identity,{ref:value,stream});
        resolved.set(id,value);
      }
    }
  }
  if(!changed)return file;
  return doc.save({useObjectStreams:false,addDefaultPage:false,updateFieldAppearances:false});
}
