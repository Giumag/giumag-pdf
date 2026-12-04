import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFRawStream } from 'pdf-lib';
import { imageEligibility } from '../src/compress-images';

// Marker-level classification fixtures; intentionally not complete JPEG
// bitstreams. Actual JPEG decoding/recompression is covered in browser CI.
function marker(id:number,payload:Uint8Array) {
  const size=payload.length+2;
  return Buffer.concat([Buffer.from([255,id,size>>>8,size&255]),payload]);
}
const app0=marker(0xe0,Buffer.from([74,70,73,70,0,1,1,0,0,1,0,1,0,0]));
const frame=marker(0xc0,Buffer.from([8,0,16,0,32,3,1,0x22,0,2,0x11,1,3,0x11,1]));
const scan=marker(0xda,Buffer.from([3,1,0,2,0x11,3,0x11,0,63,0]));
function jpeg(extra:Uint8Array[]=[],tail=Buffer.from([0x12,0xff,0,0x34,0xff,0xd9])) {
  return Buffer.concat([Buffer.from([255,216]),app0,...extra,frame,scan,tail]);
}
function exif(orientation=1,nextIfd=0,tag=0x112) {
  const tiff=Buffer.alloc(26);
  tiff.write('II');tiff.writeUInt16LE(42,2);tiff.writeUInt32LE(8,4);
  tiff.writeUInt16LE(1,8);tiff.writeUInt16LE(tag,10);tiff.writeUInt16LE(3,12);
  tiff.writeUInt32LE(1,14);tiff.writeUInt16LE(orientation,18);tiff.writeUInt32LE(nextIfd,22);
  return marker(0xe1,Buffer.concat([Buffer.from('Exif\0\0'),tiff]));
}
function photoshop(id:number,payload=Buffer.alloc(0)) {
  const header=Buffer.alloc(12);header.write('8BIM');header.writeUInt16BE(id,4);header.writeUInt32BE(payload.length,8);
  return marker(0xed,Buffer.concat([Buffer.from('Photoshop 3.0\0'),header,payload,Buffer.alloc(payload.length%2)]));
}
async function classify(bytes:Uint8Array,extra:Record<string,unknown>={},profileExtra:Record<string,unknown>={}) {
  const doc=await PDFDocument.create();
  const profile=doc.context.register(doc.context.flateStream(new Uint8Array(128),{N:3,Alternate:'DeviceRGB',...profileExtra} as never));
  const dict=doc.context.obj({Type:'XObject',Subtype:'Image',Width:32,Height:16,
    BitsPerComponent:8,ColorSpace:['ICCBased',profile],Filter:'DCTDecode',...extra} as never);
  return imageEligibility(PDFRawStream.of(dict as import('pdf-lib').PDFDict,bytes));
}
describe('ICC RGB baseline JPEG eligibility',()=>{
  it('accepts a bounded baseline header and simple preserved metadata',async()=>{
    expect(await classify(jpeg([exif(),photoshop(0x0404)]))).toEqual({encoding:'jpeg'});
  });
  it.each([
    ['rotated EXIF',jpeg([exif(6)])],
    ['linked EXIF thumbnail IFD',jpeg([exif(1,8)])],
    ['unrecognized EXIF tag',jpeg([exif(1,0,0x927c)])],
    ['Photoshop thumbnail',jpeg([photoshop(0x040c)])],
    ['orphan IPTC digest',jpeg([photoshop(0x0425,Buffer.alloc(16))])],
    ['unknown APP marker',jpeg([marker(0xe3,Buffer.from([1]))])],
    ['embedded ICC',jpeg([marker(0xe2,Buffer.from('ICC_PROFILE\0'))])],
    ['bytes after EOI',jpeg([],Buffer.from([0xff,0xd9,0]))],
    ['missing EOI',jpeg([],Buffer.from([0x12]))],
    ['later APP marker',jpeg([],Buffer.from([0xff,0xe1,0,2,0xff,0xd9]))],
  ] as const)('preserves %s without attempting JPEG recompression',async(_name,bytes)=>{
    expect(await classify(bytes)).toEqual({reason:'jpeg-colorspace'});
  });
  it('keeps PDF color and geometry exclusions',async()=>{
    expect(await classify(jpeg(),{Decode:[1,0,1,0,1,0]})).toEqual({reason:'special-semantics'});
    expect(await classify(jpeg(),{DecodeParms:{ColorTransform:0}})).toEqual({reason:'jpeg-parameters'});
    expect(await classify(jpeg(),{Width:33})).toEqual({reason:'jpeg-colorspace'});
    expect(await classify(jpeg(),{},{Range:[0,1,0,1,0,1]})).toEqual({reason:'jpeg-colorspace'});
  });
});
