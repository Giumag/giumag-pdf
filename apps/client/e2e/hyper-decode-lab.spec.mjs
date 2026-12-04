import {test,expect} from '@playwright/test';
import {PDFDocument,PDFName,PDFDict,PDFRawStream,PDFArray,
  pushGraphicsState,popGraphicsState,concatTransformationMatrix,drawObject} from 'pdf-lib';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {iccProfile} from '../../../packages/pdf-engine/test/fixtures/binary-resources.mjs';

test.skip(process.env.GIUMAG_HYPER_DECODE_LAB!=='1','Isolated Hyper diagnostic only');
const exec=promisify(execFile),n=PDFName.of;
const adapter=fileURLToPath(new URL('../../../scripts/lab-hyper-decode.mjs',import.meta.url));
const fixtures=[
  {id:'gray-default',images:[{}]},
  {id:'gray-explicit-default',images:[{decode:[0,1]}]},
  {id:'gray-inverted-alone',images:[{decode:[1,0]}]},
  {id:'gray-limited-alone',images:[{decode:[.2,.8]}]},
  {id:'gray-reversed-limited',images:[{decode:[.8,.2]}]},
  {id:'gray-duplicate-different-decode',images:[{},{decode:[1,0]}]},
  {id:'gray-duplicate-same-decode',images:[{decode:[1,0]},{decode:[1,0]}]},
  {id:'gray-shared-image',images:[{decode:[1,0]},{shared:true}]},
  {id:'gray-inverted-high-dpi',images:[{decode:[1,0],small:true}]},
  {id:'rgb-inverted',images:[{rgb:true,decode:[1,0,1,0,1,0]}]},
  {id:'icc-inverted',images:[{icc:true,rgb:true,decode:[1,0,1,0,1,0]}]},
  {id:'gray-inverted-soft-mask',images:[{decode:[1,0],mask:true}]},
];
const configs=[
  {id:'lossless',preset:'lossless',options:{}},
  {id:'medium',preset:'medium',options:{}},
  {id:'high',preset:'high',options:{}},
  {id:'medium-no-merge',preset:'medium',options:{mergeFonts:false}},
  {id:'medium-no-palette',preset:'medium',options:{reduceColor:false}},
  {id:'medium-no-jpx',preset:'medium',options:{preferJpx:false}},
  {id:'medium-no-resample',preset:'medium',options:{maxDpi:0,maxDpiColor:0,maxDpiGray:0,maxDpiMono:0,clipImages:false}},
  {id:'medium-jpeg-focused',preset:'medium',options:{mergeFonts:false,reduceColor:false,preferJpx:false,speed:'fast',maxDpi:0,maxDpiColor:0,maxDpiGray:0,maxDpiMono:0,clipImages:false,contentPrecision:0}},
];
async function fixture(c){
  const doc=await PDFDocument.create(),w=256,h=256;
  let previous;
  for(const image of c.images){
    let ref=previous;
    if(!image.shared){
      const components=image.rgb?3:1;
      const data=new Uint8Array(w*h*components);
      // Four stable gray patches plus bounded seeded noise. Unlike white
      // noise alone, their ordering makes a polarity error unambiguous.
      let seed=123456789;
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        const value=(x<w/2?35:210)+(y<h/2?0:8)+(seed>>>27);
        for(let c=0;c<components;c++)data[(y*w+x)*components+c]=Math.min(255,value+c*3);
      }
      const dict={Type:'XObject',Subtype:'Image',Width:w,Height:h,BitsPerComponent:8,
        ColorSpace:image.icc?['ICCBased',iccProfile(doc)]:image.rgb?'DeviceRGB':'DeviceGray'};
      if(image.decode)dict.Decode=image.decode;
      if(image.mask){
        const alpha=Uint8Array.from({length:w*h},(_,i)=>i%w<w/2?128:255);
        dict.SMask=doc.context.register(doc.context.flateStream(alpha,{Type:'XObject',Subtype:'Image',Width:w,Height:h,BitsPerComponent:8,ColorSpace:'DeviceGray'}));
      }
      ref=doc.context.register(doc.context.flateStream(data,dict));previous=ref;
    }
    const size=image.small?64:256,p=doc.addPage([size,size]),key=n('Fixture');
    p.node.setXObject(key,ref);
    p.pushOperators(pushGraphicsState(),concatTransformationMatrix(size,0,0,size,0,0),drawObject(key),popGraphicsState());
  }
  return Buffer.from(await doc.save());
}
async function inspect(bytes){
  const doc=await PDFDocument.load(bytes,{updateMetadata:false});
  return doc.getPages().map(p=>{
    const resources=p.node.Resources(),map=resources?.lookupMaybe(n('XObject'),PDFDict);
    return (map?.entries()??[]).flatMap(([key,ref])=>{
      const o=doc.context.lookup(ref);
      if(!(o instanceof PDFRawStream)||o.dict.lookup(n('Subtype'))?.toString()!=='/Image')return [];
      const d=o.dict;
      return [{key:key.toString(),ref:ref.toString(),width:d.lookup(n('Width'))?.toString(),height:d.lookup(n('Height'))?.toString(),
        filter:d.lookup(n('Filter'))?.toString(),decode:d.lookup(n('Decode'))?.toString()??null,
        colorspace:d.lookup(n('ColorSpace'))?.toString()??null,mask:!!(d.has(n('SMask'))||d.has(n('Mask')))}];
    });
  });
}
async function render(page,bytes){
  return page.evaluate(async encoded=>{
    const pdfjs=await import('/__compression-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/__compression-qa/pdf.worker.min.mjs';
    const task=pdfjs.getDocument({data:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),stopAtErrors:true,
      cMapUrl:'/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/pdfjs/standard_fonts/',iccUrl:'/pdfjs/iccs/',wasmUrl:'/pdfjs/wasm/'});
    try{
      const doc=await task.promise,out=[];
      for(let i=1;i<=doc.numPages;i++){
        const p=await doc.getPage(i),v=p.getViewport({scale:1}),canvas=document.createElement('canvas');
        canvas.width=Math.ceil(v.width);canvas.height=Math.ceil(v.height);
        const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
        await p.render({canvas,canvasContext:ctx,viewport:v,background:'#ffffff'}).promise;
        const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        const patches=[];
        for(const [fx,fy] of [[.25,.25],[.75,.25],[.25,.75],[.75,.75]]){
          const x=Math.floor(fx*canvas.width),y=Math.floor(fy*canvas.height);
          let sum=0,count=0;
          for(let dy=-4;dy<=4;dy++)for(let dx=-4;dx<=4;dx++){
            const offset=((y+dy)*canvas.width+x+dx)*4;
            for(let c=0;c<3;c++){sum+=rgba[offset+c];count++;}
          }
          patches.push(sum/count);
        }
        // Transfer the full small rendered pixel arrays for exact MAE.
        out.push({width:canvas.width,height:canvas.height,patches,pixels:Array.from(rgba)});
        canvas.width=0;canvas.height=0;p.cleanup();
      }
      return out;
    }finally{await task.destroy();}
  },bytes.toString('base64'));
}
function measure(before,after){
  if(before.length!==after.length)throw Error('Page count changed');
  return before.map((a,i)=>{
    const b=after[i];
    if(a.width!==b.width||a.height!==b.height)throw Error('Geometry changed');
    let sum=0,changed=0;
    for(let j=0;j<a.pixels.length;j+=4){
      let diff=false;
      for(let c=0;c<3;c++){const d=Math.abs(a.pixels[j+c]-b.pixels[j+c]);sum+=d;diff||=d!==0;}
      changed+=Number(diff);
    }
    const mae=sum/(a.width*a.height*3),patchError=Math.max(...a.patches.map((v,j)=>Math.abs(v-b.patches[j])));
    const polarity=(a.patches[1]-a.patches[0])*(b.patches[1]-b.patches[0]);
    return {page:i+1,mae,changed,patchError,before:a.patches,after:b.patches,polarityReversed:polarity<0,
      severe:polarity<0||patchError>30};
  });
}
test('isolated Decode behavior across Hyper configurations',async({page})=>{
  test.setTimeout(20*60_000);
  const entry=process.env.GIUMAG_HYPER_ENTRY;
  expect(entry).toBeTruthy();
  const scratch=await mkdtemp(join(tmpdir(),'hyper-decode-'));
  const rows=[];
  await page.context().route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.origin==='http://127.0.0.1:4173'||url.protocol==='blob:'||url.protocol==='data:'?route.continue():route.abort();
  });
  for(const file of ['pdf.min.mjs','pdf.worker.min.mjs']){
    const path=fileURLToPath(import.meta.resolve('pdfjs-dist/build/'+file));
    await page.route('**/__compression-qa/'+file,route=>route.fulfill({path,contentType:'text/javascript'}));
  }
  await page.goto('/');
  try{
    for(const c of fixtures){
      const source=await fixture(c),input=join(scratch,c.id+'.pdf');
      await writeFile(input,source);
      const before=await render(page,source),sourceImages=await inspect(source);
      if(!c.images.some(x=>x.mask)){
        for(let i=0;i<c.images.length;i++){
          const im=c.images[i].shared?c.images[0]:c.images[i];
          const delta=before[i].patches[1]-before[i].patches[0];
          expect(Math.abs(delta),c.id+' source contrast').toBeGreaterThan(50);
          expect(Math.sign(delta),c.id+' source polarity').toBe(im.decode&&im.decode[0]>im.decode[1]?-1:1);
        }
      }
      for(const cfg of configs){
        const target=join(scratch,c.id+'-'+cfg.id+'.pdf'),row={case:c.id,config:cfg.id,originalBytes:source.length};
        try{
          const {stdout}=await exec(process.execPath,[adapter,entry,input,target,cfg.preset,JSON.stringify(cfg.options)],{timeout:120_000,maxBuffer:2*1024*1024});
          const output=await readFile(target),after=await render(page,output);
          const details=JSON.parse(stdout.trim().split('\n').at(-1));
          Object.assign(row,{bytes:output.length,tokens:details.tokens,sourceImages,outputImages:await inspect(output),metrics:measure(before,after)});
          row.severe=row.metrics.some(m=>m.severe);
          row.losslessExact=row.metrics.every(m=>m.changed===0);
        }catch(e){row.error=String(e).slice(0,350);}
        rows.push(row);
        console.log('HYPER_DECODE '+JSON.stringify(row));
        await rm(target,{force:true});
      }
    }
    console.log('HYPER_DECODE_SUMMARY '+JSON.stringify({attempts:rows.length,verified:rows.filter(r=>!r.error).length,
      configs:configs.map(c=>({id:c.id,verified:rows.filter(r=>r.config===c.id&&!r.error).length,
        severe:rows.filter(r=>r.config===c.id&&r.severe).length,losslessExact:rows.filter(r=>r.config===c.id&&r.losslessExact).length}))}));
    expect(rows.filter(r=>r.error),'Incomplete diagnostic').toEqual([]);
    expect(rows.filter(r=>r.config==='lossless'&&!r.losslessExact),'Lossless regression').toEqual([]);
  }finally{await rm(scratch,{recursive:true,force:true});}
});
