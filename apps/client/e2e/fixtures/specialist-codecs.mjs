// Original synthetic 128x96 quadrants, encoded with Pillow/OpenJPEG and
// libtiff. JBIG2 is a page-info segment followed by an immediate generic
// MMR region using the same Group 4 bytes. No external documents or assets.
// The three streams were independently decoded with MuPDF and Poppler.
import { PDFDocument, PDFName, PDFRawStream, PDFHexString,
  pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject, rgb } from 'pdf-lib';

const JPX = 'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAYAAAAIAAAwcHAAAAAAAPY29scgEAAAAAABAAAAPuanAyY/9P/1EALwAAAAAAgAAAAGAAAAAAAAAAAAAAAIAAAABgAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAAUEBAAB/1wAE0BASEhQSEhQSEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAADZwAB/5PfgHAQ7MXZ9KHUKxXvI+m2k8+0OAjnFAA3ZjdBL0jLnp2/34BwEy+TqkjHcGDv6Xa41X/H2hMHzioHziQO/0eps7Br4N8MXRkgMBIU1VE/EryKjX7rif9/x9oRAOiQAiAQLoWI/CcavwttmcwO78faEQfOKgPkDBNZfG4z7N/fC2R9ED+aI6fePxHmQX/7ssfaIR9olD7QkCIJMMqZww2qLHAmF49T2ksJxm5rRu0+y+RPBRkLbmLYRicjnqKMPGZ1Bn/H2hsB8JMAIyFtkH9KhXuye4GBAU8FhUgIGmDL40cieR/H2hsfaIQfUEhZc7j9c3H5/lrR7bl9BxaDDmlVkew70SnIFxjkTyLyoIw8ZnL/f8/Aan4EEPtCQIKSmQELgFtLBgyXhZmVFYRPKMLQR4ueuMyQgpIBhAtJHsgMbc9u4aqLADKhLa+Z5AwtVSXVRYUsUx+CkseJVCgdtLvH2icB8JcAdDA18j9pU4Q7t+dlRIgKEe9FOcR/Yt8RBbsLPWMv7z+DPkDH2isfaLwfUECDVI6C/HVSedpQx0BZwpGjqk7Y4oZi3v8+pKS/OXRwQAlbvTADLkI2zD9eLYJnxwlUKB2zz8CafgUx+ASAvrDx0L/bi2t5+UTe3fZSAfUQLfR4N5cjDMAiI78Om2PN9X053X++sOJYc73ZkMGY77AKDvOgQ11KYAMDZaMIpw2tJV4eCmtB1hYa8R72f76xAD8UgpsoKcfaNwPkGwAjXvrFPeVVbi3c7AAAAAAC6I0lO/FsWiSIwCwJrp6oE8vPX31uJl6AYL6bf8faPT8BuH2hAMgpWsagc6CoNbBuGkqZEmKsazKh1OyH5u0DFugQM76bYhhzvgM+XsEKS4CG0inMnGOaxsJ9UBjBX76bf9gKuwbfx9ozPwHYfaCgi2Exzgk0teer+QAAYSEKQjCQgyU+4ADCP+nNA4YGtfmvV4DG/Fiylhd4AAMI5xK4j0EYAGEf6c0XwEfH2jUB8JkAI4s2MU//f/iHyAAAADCQbVFwkIcgbuMIu6rH58gKpOi9RPADCQg76cu/x9o3H2i8H1Ao7fGXw3I4rBf1/lNN9sfzuBwip6AgGEhFG58R58gKoSByWctwihArQAMI5zeiAqpABGzpy7+8P//Z';
const CCITT = 'OzUDw3///////////////8moHhv///////////////////////4AIAI=';
const JBIG2 = 'AAAAATAAAQAAABMAAACAAAAAYAAAAAAAAAAAAAAAAAAAAiYAAQAAADsAAACAAAAAYAAAAAAAAAAAAAE7NQPDf///////////////yageG////////////////////////gAgAg==';
const color = [[230,30,30], [30,210,40], [25,45,230], [235,220,35]];
const mono = [[255,255,255], [0,0,0], [0,0,0], [255,255,255]];
const w = 128, h = 96;
const quadrant = (x,y) => (y >= h/2 ? 2 : 0) + (x >= w/2 ? 1 : 0);

function draw(doc, page, stream) {
  const name = PDFName.of('FixtureImage');
  page.node.setXObject(name, doc.context.register(stream));
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(w,0,0,h,0,0),
    drawObject(name), popGraphicsState());
}

export async function makeSpecialistFixture() {
  const doc = await PDFDocument.create();
  doc.setTitle('Synthetic specialist codec regression');
  const expected = [];
  const dict = { Type: 'XObject', Subtype: 'Image', Width: w, Height: h };
  for (const [label, filter, encoded, space, bits, parms, colors] of [
    ['JPEG2000', 'JPXDecode', JPX, 'DeviceRGB', 8, undefined, color],
    ['CCITT Group 4', 'CCITTFaxDecode', CCITT, 'DeviceGray', 1,
      { K: -1, Columns: w, Rows: h, BlackIs1: false }, mono],
    ['JBIG2 MMR', 'JBIG2Decode', JBIG2, 'DeviceGray', 1, undefined, mono],
  ]) {
    const bytes = Buffer.from(encoded, 'base64');
    const stream = PDFRawStream.of(doc.context.obj({
      ...dict, Filter: filter, ColorSpace: space, BitsPerComponent: bits, Length: bytes.length,
      ...(parms ? { DecodeParms: parms } : {}),
    }), bytes);
    draw(doc, doc.addPage([w,h]), stream);
    expected.push({ label, colors });
  }

  const indexed = new Uint8Array(w*h/2);
  for (let y=0;y<h;y++) for (let x=0;x<w;x+=2) {
    indexed[y*w/2+x/2] = quadrant(x,y)*16+quadrant(x+1,y);
  }
  draw(doc, doc.addPage([w,h]), doc.context.flateStream(indexed, {
    ...dict, BitsPerComponent: 4, ColorSpace: ['Indexed','DeviceRGB',3,
      PDFHexString.of(color.flat().map(n=>n.toString(16).padStart(2,'0')).join(''))],
  }));
  expected.push({ label: 'Indexed 4-bit', colors: color });

  const gray = new Uint8Array(w*h*2);
  const levels = [32,96,160,224];
  for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    gray.fill(levels[quadrant(x,y)], (y*w+x)*2, (y*w+x)*2+2);
  }
  draw(doc, doc.addPage([w,h]), doc.context.flateStream(gray, {
    ...dict, BitsPerComponent: 16, ColorSpace: 'DeviceGray',
  }));
  expected.push({ label: 'Grayscale 16-bit', colors: levels.map(v=>[v,v,v]) });

  const page = doc.addPage([w,h]);
  page.drawRectangle({ x:0,y:0,width:w,height:h,color:rgb(0,0,1) });
  const mask = new Uint8Array(w*h);
  const red = new Uint8Array(w*h*3);
  for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    mask[y*w+x]=x<w/2?255:0; red[(y*w+x)*3]=255;
  }
  const maskRef = doc.context.register(doc.context.flateStream(mask, {
    ...dict, BitsPerComponent:8, ColorSpace:'DeviceGray',
  }));
  draw(doc,page,doc.context.flateStream(red, {
    ...dict, BitsPerComponent:8,ColorSpace:'DeviceRGB',SMask:maskRef,
  }));
  expected.push({ label:'Soft mask', colors:[[255,0,0],[0,0,255],[255,0,0],[0,0,255]] });

  // Long page with solid bands crossing the 3072px tile boundary at 144 DPI.
  const tall = doc.addPage([200,1900]);
  tall.drawRectangle({x:0,y:0,width:200,height:950,color:rgb(0,0,1)});
  tall.drawRectangle({x:0,y:950,width:200,height:950,color:rgb(1,0,0)});
  expected.push({label:'Tiled long page',colors:[[255,0,0],[255,0,0],[0,0,255],[0,0,255]]});

  // Genuine high-resolution mixed-content page gives the visual copy
  // room to reduce overall size without padding the file with unused data.
  const noisy = new Uint8Array(512*512*3);
  let seed=123456789;
  for(let i=0;i<noisy.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;noisy[i]=seed>>>24;}
  draw(doc,doc.addPage([w,h]),doc.context.flateStream(noisy,{
    ...dict,Width:512,Height:512,BitsPerComponent:8,ColorSpace:'DeviceRGB',
  }));
  expected.push({label:'Mixed RGB photo-like page',colors:null});
  return {source:Buffer.from(await doc.save()),expected};
}
