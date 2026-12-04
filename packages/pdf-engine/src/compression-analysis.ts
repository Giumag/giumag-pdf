import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFObject } from 'pdf-lib';
import { collectImageMaskConstraints, imageEligibility, type ImageEligibility } from './compress-images';
import { hasC2paMarker } from './compression-safety';

export type StreamCategory = 'images' | 'masks' | 'page-content' | 'forms-patterns' |
  'annotation-appearances' | 'fonts' | 'color-profiles' | 'attachments' | 'metadata' |
  'object-streams' | 'shadings-functions' | 'other';
export interface AnalysisBucket { count: number; bytes: number }
export interface ImageInventory extends AnalysisBucket {
  filter: string;
  color: string;
  bits: number | null;
  eligibility: string;
}
export interface LargeImage {
  object: string;
  bytes: number;
  width: number | null;
  height: number | null;
  bits: number | null;
  filter: string;
  color: string;
  eligibility: string;
}
export interface CompressionAnalysis {
  schemaVersion: 1;
  fileBytes: number;
  pageCount: number;
  indirectObjects: number;
  streamBytes: number;
  categories: Record<StreamCategory, AnalysisBucket>;
  imageGroups: ImageInventory[];
  largestImages: LargeImage[];
  candidateImages: AnalysisBucket;
  excludedImages: AnalysisBucket;
  features: string[];
  warnings: string[];
}

const name = PDFName.of;
const categoryNames: StreamCategory[] = ['images','masks','page-content','forms-patterns',
  'annotation-appearances','fonts','color-profiles','attachments','metadata',
  'object-streams','shadings-functions','other'];
const filters = new Set(['FlateDecode','DCTDecode','JPXDecode','CCITTFaxDecode','JBIG2Decode','LZWDecode',
  'RunLengthDecode','ASCII85Decode','ASCIIHexDecode','Crypt','BrotliDecode']);
const spaces = new Set(['DeviceRGB','DeviceGray','DeviceCMYK','ICCBased','Indexed','CalRGB',
  'CalGray','Lab','Separation','DeviceN','Pattern']);
function knownName(object: PDFObject | undefined, allowed: Set<string>) {
  if (!(object instanceof PDFName)) return 'unknown';
  const decoded = object.decodeText();
  return allowed.has(decoded) ? decoded : 'other';
}
function number(dict: PDFDict, key: string) {
  const object = dict.lookup(name(key));
  const value = object instanceof PDFNumber ? object.asNumber() : NaN;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function filterLabel(dict: PDFDict) {
  const f = dict.lookup(name('Filter'));
  if (!f) return 'unfiltered';
  if (f instanceof PDFArray) {
    if (f.size()>16) return 'long-filter-chain';
    return Array.from({length:f.size()},(_,i)=>knownName(f.lookup(i),filters)).join(' + ') || 'unfiltered';
  }
  return knownName(f,filters);
}
function colorLabel(dict: PDFDict) {
  const c = dict.lookup(name('ColorSpace'));
  if (!c) return 'unspecified';
  return knownName(c instanceof PDFArray ? c.lookup(0) : c, spaces);
}
function add(bucket: AnalysisBucket, bytes: number) { bucket.count++; bucket.bytes += bytes; }

/**
 * Read-only inventory of parsed stream payloads. No image/content stream decode,
 * no action execution, no reserialization. Counts indirect stream objects once.
 * Object streams may contain parsed non-stream objects; the numbers are not a
 * physical byte-by-byte allocation of the source file.
 */
export async function analyzePdfCompression(bytes: Uint8Array): Promise<CompressionAnalysis> {
  const doc = await PDFDocument.load(bytes,{updateMetadata:false,ignoreEncryption:true});
  if (doc.isEncrypted) throw new Error('Il PDF è protetto. Sbloccalo prima di analizzarne le risorse.');
  const objects=doc.context.enumerateIndirectObjects();
  const constraints=collectImageMaskConstraints(objects);
  const roles=new Map<PDFRawStream,StreamCategory>();
  const features=new Set<string>();
  const warnings=new Set<string>();
  const mark=(object:PDFObject|undefined,category:StreamCategory) => {
    const resolved=doc.context.lookup(object);
    if(resolved instanceof PDFRawStream && !roles.has(resolved)) roles.set(resolved,category);
  };
  const pageList=doc.getPages();
  for(const page of pageList) {
    const contents=page.node.Contents();
    if(contents instanceof PDFArray) for(let i=0;i<contents.size();i++)mark(contents.get(i),'page-content');
    else mark(contents,'page-content');
    if(page.node.Annots()?.size())features.add('annotations');
    const size=page.getSize();
    if(Math.min(size.width,size.height)>0 && Math.max(size.width,size.height)/Math.min(size.width,size.height)>3)features.add('elongated-pages');
  }
  // Inspect dictionaries and direct arrays without following reference cycles.
  // All indirect objects are already visited from the enumeration.
  const stack:PDFObject[]=[doc.catalog,...objects.map(([,object])=>object)];
  const visited=new Set<PDFObject>();
  while(stack.length) {
    const item=stack.pop()!;
    if(visited.has(item))continue;
    visited.add(item);
    const dict=item instanceof PDFRawStream?item.dict:item;
    if(dict instanceof PDFDict) {
      for(const key of ['FontFile','FontFile2','FontFile3','ToUnicode','CIDToGIDMap'])mark(dict.get(name(key)),'fonts');
      mark(dict.get(name('Metadata')),'metadata');
      const cs=dict.lookup(name('ColorSpace'));
      if(cs instanceof PDFArray&&cs.lookup(0)?.toString()==='/ICCBased')mark(cs.get(1),'color-profiles');
      if(dict.has(name('SMask'))||dict.has(name('Mask'))||dict.has(name('SMaskInData')))features.add('transparency-or-mask');
      if(dict.has(name('AcroForm')))features.add('forms');
      if(dict.has(name('XFA')))features.add('xfa');
      if(dict.has(name('OCProperties')))features.add('optional-content');
      if(dict.has(name('StructTreeRoot')))features.add('tagged-structure');
      if(dict.has(name('OutputIntents')))features.add('output-intents');
      if(dict.has(name('Collection')))features.add('portfolio');
      if(dict.has(name('Outlines')))features.add('bookmarks');
      if(hasC2paMarker(dict)){features.add('c2pa-marker');warnings.add('c2pa-rewrite-blocked');}
      if(dict.has(name('ByteRange'))&&dict.has(name('Contents')))features.add('signature-marker');
      if(dict.has(name('DocMDP'))||dict.has(name('UR3')))features.add('certification-marker');
      const type=dict.lookup(name('Type'))?.toString();
      const subtype=dict.lookup(name('Subtype'))?.toString();
      if(type==='/Sig'||type==='/DocTimeStamp')features.add('signature-marker');
      if(type==='/EmbeddedFile')features.add('embedded-files');
      if(subtype==='/Link')features.add('links');
      if(subtype==='/RichMedia'||subtype==='/3D'||subtype==='/Movie'||subtype==='/Sound')features.add('multimedia');
      if(dict.lookup(name('S'))?.toString()==='/JavaScript'||dict.has(name('JS')))features.add('javascript-marker');
      const appearance=dict.lookup(name('AP'));
      if(appearance instanceof PDFDict) {
        for(const key of ['N','R','D']){
          const value=appearance.lookup(name(key));
          mark(value,'annotation-appearances');
          if(value instanceof PDFDict)for(const [,state] of value.entries())mark(state,'annotation-appearances');
        }
      }
      const intents=dict.lookup(name('OutputIntents'));
      if(intents instanceof PDFArray)for(let i=0;i<intents.size();i++){
        const intent=intents.lookup(i);
        if(intent instanceof PDFDict)mark(intent.get(name('DestOutputProfile')),'color-profiles');
      }
      for(const [,value] of dict.entries())if(value instanceof PDFDict||value instanceof PDFArray||value instanceof PDFRawStream)stack.push(value);
    }else if(dict instanceof PDFArray){
      for(const value of dict.asArray())if(value instanceof PDFDict||value instanceof PDFArray||value instanceof PDFRawStream)stack.push(value);
    }
  }
  const categories=Object.fromEntries(categoryNames.map(key=>[key,{count:0,bytes:0}])) as Record<StreamCategory,AnalysisBucket>;
  const imageGroups=new Map<string,ImageInventory>();
  const largestImages:LargeImage[]=[];
  const candidateImages:AnalysisBucket={count:0,bytes:0};
  const excludedImages:AnalysisBucket={count:0,bytes:0};
  let streamBytes=0;
  for(const [ref,object] of objects) {
    if(!(object instanceof PDFRawStream))continue;
    const size=object.contents.byteLength;
    streamBytes+=size;
    const dict=object.dict;
    const type=dict.lookup(name('Type'))?.toString(),subtype=dict.lookup(name('Subtype'))?.toString();
    let category:StreamCategory=roles.get(object)??'other';
    if(subtype==='/Image') {
      const isMask=constraints.maskRefs.has(ref.toString())||dict.lookup(name('ImageMask'))?.toString()==='true';
      category=isMask?'masks':'images';
      let eligibility:ImageEligibility;
      try{
        eligibility=constraints.complexSoftMask?{reason:'complex-soft-mask'}:
          constraints.maskRefs.has(ref.toString())?{reason:'mask-reference'}:imageEligibility(object);
      }catch{eligibility={reason:'unreadable-dictionary'};}
      const status='encoding' in eligibility?'candidate:'+eligibility.encoding:eligibility.reason;
      add('encoding' in eligibility?candidateImages:excludedImages,size);
      const filter=filterLabel(dict),color=colorLabel(dict),bits=number(dict,'BitsPerComponent');
      const key=JSON.stringify([filter,color,bits,status]);
      let group=imageGroups.get(key);
      if(!group){
        // Bound diagnostic cardinality for hostile or unusually varied inputs.
        const groupKey=imageGroups.size>=200?'overflow':key;
        group=imageGroups.get(groupKey);
        if(!group){
          group={count:0,bytes:0,filter:groupKey==='overflow'?'other':filter,
            color:groupKey==='overflow'?'other':color,bits:groupKey==='overflow'?null:bits,
            eligibility:groupKey==='overflow'?'other':status};
          imageGroups.set(groupKey,group);
        }
      }
      add(group,size);
      const width=number(dict,'Width'),height=number(dict,'Height');
      if(width&&height&&Math.max(width,height)/Math.min(width,height)>3)features.add('elongated-images');
      const detail={object:ref.toString(),bytes:size,width,height,bits,filter,color,eligibility:status};
      if(largestImages.length<25||size>largestImages[largestImages.length-1].bytes){
        largestImages.push(detail);
        largestImages.sort((a,b)=>b.bytes-a.bytes);
        if(largestImages.length>25)largestImages.pop();
      }
    }else if(type==='/EmbeddedFile')category='attachments';
    else if(type==='/Metadata'||subtype==='/XML')category='metadata';
    else if(type==='/ObjStm'||type==='/XRef')category='object-streams';
    else if(category==='other'&&(subtype==='/Form'||dict.has(name('PatternType'))))category='forms-patterns';
    else if(category==='other'&&(dict.has(name('ShadingType'))||dict.has(name('FunctionType'))))category='shadings-functions';
    add(categories[category],size);
  }
  if(constraints.complexSoftMask)warnings.add('complex-soft-mask');
  if(streamBytes>bytes.byteLength)warnings.add('stream-sum-exceeds-file');
  if(!candidateImages.count)warnings.add('no-direct-image-candidates');
  warnings.add('pre-normalization-inventory');
  warnings.add('inline-images-not-separated');
  warnings.add('no-effective-dpi-or-render-analysis');
  return {
    schemaVersion:1,fileBytes:bytes.byteLength,pageCount:pageList.length,indirectObjects:objects.length,
    streamBytes,categories,imageGroups:[...imageGroups.values()].sort((a,b)=>b.bytes-a.bytes),
    largestImages,candidateImages,excludedImages,features:[...features].sort(),warnings:[...warnings].sort(),
  };
}
