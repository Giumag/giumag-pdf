import {test,expect} from '@playwright/test';
import {PDFDocument,PDFName,PDFRawStream,PDFArray,decodePDFRawStream,pushGraphicsState,popGraphicsState,concatTransformationMatrix,drawObject} from 'pdf-lib';
import {iccProfile} from '../../../packages/pdf-engine/test/fixtures/binary-resources.mjs';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const n=PDFName.of, width=1600,height=2240;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function renderMetrics(page,source,output){
  return page.evaluate(async({source,output})=>{
    const pdfjs=await import('/__compression-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/__compression-qa/pdf.worker.min.mjs';
    const load=data=>pdfjs.getDocument({data:Uint8Array.from(atob(data),c=>c.charCodeAt(0)),stopAtErrors:true,
      cMapUrl:'/pdfjs/cmaps/',cMapPacked:true,iccUrl:'/pdfjs/iccs/',standardFontDataUrl:'/pdfjs/standard_fonts/',wasmUrl:'/pdfjs/wasm/'});
    const a=load(source),b=load(output);
    const render=async(doc,index)=>{
      const p=await doc.getPage(index),v=p.getViewport({scale:4});
      const canvas=document.createElement('canvas');canvas.width=Math.ceil(v.width);canvas.height=Math.ceil(v.height);
      const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
      try{
        await p.render({canvas,canvasContext:ctx,viewport:v,background:'#fff'}).promise;
        return {width:canvas.width,height:canvas.height,pixels:ctx.getImageData(0,0,canvas.width,canvas.height).data};
      }finally{p.cleanup();canvas.width=0;canvas.height=0;}
    };
    try{
      const first=await a.promise,second=await b.promise,metrics=[];
      for(let index=1;index<=first.numPages;index++){
        const x=await render(first,index),y=await render(second,index);
        if(x.width!==y.width||x.height!==y.height)throw Error('Different render geometry');
        let sum=0,changed=0,maxBlockMae=0;
        for(let by=0;by<x.height;by+=32)for(let bx=0;bx<x.width;bx+=32){
          let block=0,count=0;
          for(let yy=by;yy<Math.min(by+32,x.height);yy++)for(let xx=bx;xx<Math.min(bx+32,x.width);xx++){
            const i=(yy*x.width+xx)*4;
            let e=0;for(let c=0;c<3;c++)e+=Math.abs(x.pixels[i+c]-y.pixels[i+c]);
            block+=e;sum+=e;count+=3;changed+=Number(e!==0);
          }
          maxBlockMae=Math.max(maxBlockMae,block/count);
        }
        metrics.push({page:index,mae:sum/(x.width*x.height*3),changed,maxBlockMae});
      }
      return metrics;
    }finally{await Promise.allSettled([a.destroy(),b.destroy()]);}
  },{source:source.toString('base64'),output:output.toString('base64')});
}
function insertApp2(jpeg,profile){
  const payload=Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01'),Buffer.from(profile)]);
  const length=payload.length+2;
  const marker=Buffer.from([255,226,length>>>8,length&255]);
  // Use a real ICC payload rather than a malformed profile that might make
  // the source renderer fail before compression is even exercised.
  return Buffer.concat([jpeg.subarray(0,2),marker,payload,jpeg.subarray(2)]);
}
function images(doc){
  return doc.getPages().map(p=>p.node.Resources().lookup(n('XObject')).lookup(n('Photo'),PDFRawStream));
}
test('compression ICC RGB baseline JPEG full-resolution laboratory',async({page})=>{
  test.setTimeout(180_000);
  for(const name of ['pdf.min.mjs','pdf.worker.min.mjs']){
    const path=fileURLToPath(import.meta.resolve('pdfjs-dist/build/'+name));
    await page.route('**/__compression-qa/'+name,route=>route.fulfill({path,contentType:'text/javascript'}));
  }
  await page.goto('/');
  const encoded=await page.evaluate(async({width,height})=>{
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d',{alpha:false});const im=ctx.createImageData(width,height);let seed=1234567;
    // Fine paper texture and narrow, colored synthetic marks; no user content.
    for(let i=0;i<im.data.length;i+=4){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;const v=244+(seed%12);
      im.data[i]=v;im.data[i+1]=v;im.data[i+2]=v;im.data[i+3]=255;
    }
    ctx.putImageData(im,0,0);ctx.lineWidth=1;ctx.strokeStyle='#c9d4db';
    for(let x=0;x<width;x+=36){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,height);ctx.stroke();}
    for(let y=0;y<height;y+=36){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke();}
    ctx.font='30px monospace';
    for(let y=60;y<height;y+=55){
      ctx.fillStyle=y%3===0?'#142e9f':'#161616';ctx.fillText('A_1 + B_2 = 42  /  x^2 + y^2',35,y);
      ctx.strokeStyle='#bc391c';ctx.beginPath();ctx.moveTo(900,y);ctx.lineTo(1200,y+8);ctx.stroke();
    }
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.98));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  },{width,height});
  const jpeg=Buffer.from(encoded);
  const doc=await PDFDocument.create();doc.setTitle('Synthetic ICC JPEG regression');
  const profile=iccProfile(doc);
  // Positive JFIF, explicit Decode negative, embedded-ICC marker negative.
  const cases=[{payload:jpeg,extra:{}},{payload:jpeg,extra:{Decode:[1,0,1,0,1,0]}},{payload:insertApp2(jpeg,decodePDFRawStream(doc.context.lookup(profile,PDFRawStream)).decode()),extra:{}}];
  for(const fixture of cases){
    const stream=PDFRawStream.of(doc.context.obj({Type:'XObject',Subtype:'Image',Width:width,Height:height,BitsPerComponent:8,ColorSpace:['ICCBased',profile],Filter:'DCTDecode',Length:fixture.payload.length,...fixture.extra}),fixture.payload);
    const ref=doc.context.register(stream),p=doc.addPage([width/4,height/4]);
    p.node.setXObject(n('Photo'),ref);
    p.pushOperators(pushGraphicsState(),concatTransformationMatrix(width/4,0,0,height/4,0,0),drawObject(n('Photo')),popGraphicsState());
  }
  const source=Buffer.from(await doc.save()),original=await PDFDocument.load(source,{updateMetadata:false}),before=images(original);
  const profileHash=hash(decodePDFRawStream(before[0].dict.lookup(n('ColorSpace'),PDFArray).lookup(1,PDFRawStream)).decode());
  await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).click();
  await page.locator('input[type=file]').setInputFiles({name:'synthetic-icc.pdf',mimeType:'application/pdf',buffer:source});
  for(const label of ['Qualità migliore','Equilibrata','File più piccolo']){
    await page.getByRole('radio',{name:new RegExp(label)}).click();
    await page.locator('.compress-main-action').click();
    const button=page.getByRole('button',{name:/^(Scarica PDF|Scarica originale)$/}),error=page.getByRole('alert');
    await expect(button.or(error).first()).toBeVisible({timeout:120_000});
    expect(await error.allTextContents()).toEqual([]);
    const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
    const output=await readFile(await download.path()),result=await PDFDocument.load(output,{updateMetadata:false}),after=images(result);
    expect(result.getPageCount()).toBe(3);expect(result.getTitle()).toBe(original.getTitle());
    expect(output.length).toBeLessThanOrEqual(source.length);
    for(let i=0;i<3;i++){
      const stream=after[i],space=stream.dict.lookup(n('ColorSpace'),PDFArray);
      expect(space.lookup(0).toString()).toBe('/ICCBased');
      expect(hash(decodePDFRawStream(space.lookup(1,PDFRawStream)).decode())).toBe(profileHash);
      expect(stream.dict.lookup(n('Width')).asNumber()).toBe(width);
      expect(stream.dict.lookup(n('Height')).asNumber()).toBe(height);
      if(label==='Qualità migliore'||i>0)expect(hash(stream.contents)).toBe(hash(before[i].contents));
      else expect(stream.contents.length).toBeLessThan(before[i].contents.length*.9);
    }
    expect(after[1].dict.lookup(n('Decode')).toString()).toBe(before[1].dict.lookup(n('Decode')).toString());
    const metrics=await renderMetrics(page,source,output);
    console.log('ICC_JPEG_LAB '+JSON.stringify({label,original:source.length,output:output.length,jpegBefore:before[0].contents.length,jpegAfter:after[0].contents.length,metrics}));
    for(const m of metrics){
      if(label==='Qualità migliore'||m.page>1)expect(m.mae).toBeLessThanOrEqual(1);
      else expect(m.mae).toBeLessThanOrEqual(8);
    }
  }
});
