import {test,expect} from '@playwright/test';
import {readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {PDFDocument,PDFName,PDFRawStream,decodePDFRawStream} from 'pdf-lib';

// Explicit local opt-in. Never enabled in CI and never writes user PDFs
// into the checkout. The normal Playwright download directory is temporary.
const directory=process.env.GIUMAG_COMPRESSION_CORPUS;
test.skip(!directory||Boolean(process.env.CI),'Private local corpus: set GIUMAG_COMPRESSION_CORPUS outside CI');

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function attachmentInventory(doc){
  return doc.context.enumerateIndirectObjects().map(([,object])=>object)
    .filter(object=>object instanceof PDFRawStream&&object.dict.lookup(PDFName.of('Type'))?.toString()==='/EmbeddedFile')
    .map(stream=>{
      const subtype=stream.dict.lookup(PDFName.of('Subtype'));
      return JSON.stringify({
        mime:subtype instanceof PDFName?subtype.decodeText():null,
        sha256:digest(decodePDFRawStream(stream).decode()),
      });
    }).sort();
}

async function setupOracle(page){
  // The installed PDF.js distribution and its assets are served locally.
  await page.context().route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.origin==='http://127.0.0.1:4173'||url.protocol==='blob:'||url.protocol==='data:'
      ?route.continue():route.abort();
  });
  for(const name of ['pdf.min.mjs','pdf.worker.min.mjs']){
    const path=fileURLToPath(import.meta.resolve('pdfjs-dist/build/'+name));
    await page.route('**/__compression-qa/'+name,route=>route.fulfill({path,contentType:'text/javascript'}));
  }
}

async function compareSamplePages(page,before,after){
  return page.evaluate(async({before,after})=>{
    const pdfjs=await import('/__compression-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/__compression-qa/pdf.worker.min.mjs';
    const load=encoded=>pdfjs.getDocument({
      data:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),
      cMapUrl:'/pdfjs/cmaps/',cMapPacked:true,iccUrl:'/pdfjs/iccs/',
      standardFontDataUrl:'/pdfjs/standard_fonts/',wasmUrl:'/pdfjs/wasm/',stopAtErrors:true,
    });
    const first=load(before),second=load(after);
    const render=async(doc,index)=>{
      const p=await doc.getPage(index);
      const base=p.getViewport({scale:1});
      const scale=Math.min(1,1600/Math.max(base.width,base.height));
      const viewport=p.getViewport({scale});
      const canvas=document.createElement('canvas');
      canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
      const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
      try{
        await p.render({canvas,canvasContext:ctx,viewport,background:'#ffffff'}).promise;
        const text=(await p.getTextContent()).items.map(item=>item.str??'').join(' ').replace(/\s+/g,' ').trim();
        return {width:canvas.width,height:canvas.height,text,pixels:ctx.getImageData(0,0,canvas.width,canvas.height).data};
      }finally{p.cleanup();canvas.width=0;canvas.height=0;}
    };
    try{
      const a=await first.promise,b=await second.promise;
      if(a.numPages!==b.numPages)throw Error('Page count changed');
      const pages=[...new Set([1,Math.ceil(a.numPages/2),a.numPages])];
      const metrics=[];
      for(const index of pages){
        const x=await render(a,index),y=await render(b,index);
        if(x.width!==y.width||x.height!==y.height)throw Error('Rendered geometry changed');
        let error=0;
        for(let i=0;i<x.pixels.length;i+=4)for(let c=0;c<3;c++)error+=Math.abs(x.pixels[i+c]-y.pixels[i+c]);
        metrics.push({page:index,textEqual:x.text===y.text,mae:error/(x.width*x.height*3)});
      }
      return metrics;
    }finally{await Promise.allSettled([first.destroy(),second.destroy()]);}
  },{before:before.toString('base64'),after:after.toString('base64')});
}

test('compression private corpus compares structure, attachments and sampled rendering',async({page})=>{
  test.setTimeout(30*60_000);
  const files=(await readdir(directory,{withFileTypes:true}))
    .filter(entry=>entry.isFile()&&entry.name.toLowerCase().endsWith('.pdf')).map(entry=>entry.name).sort();
  expect(files.length,'Supply valid, unsigned, unencrypted PDFs in the local corpus directory').toBeGreaterThan(0);
  await setupOracle(page);
  for(let i=0;i<files.length;i++){
    const source=await readFile(join(directory,files[i]));
    const original=await PDFDocument.load(source,{updateMetadata:false});
    const boxes=original.getPages().map(p=>({media:p.getMediaBox(),crop:p.getCropBox(),rotation:p.getRotation().angle}));
    const attachments=attachmentInventory(original);
    await page.goto('/');
    await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).click();
    // Deliberately use anonymous names in the web UI and reports.
    await page.locator('input[type=file]').setInputFiles({name:'corpus-'+(i+1)+'.pdf',mimeType:'application/pdf',buffer:source});
    for(const label of ['Qualità migliore','Equilibrata','File più piccolo']){
      await page.getByRole('radio',{name:new RegExp(label)}).click();
      const start=performance.now();
      await page.locator('.compress-main-action').click();
      const download=page.getByRole('button',{name:/^(Scarica PDF|Scarica originale)$/});
      const error=page.getByRole('alert');
      await expect(download.or(error).first()).toBeVisible({timeout:10*60_000+5000});
      expect(await error.allTextContents(),'Corpus case '+(i+1)+' '+label).toEqual([]);
      const [file]=await Promise.all([page.waitForEvent('download'),download.click()]);
      expect(await file.failure()).toBeNull();
      const output=await readFile(await file.path());
      expect(output.byteLength).toBeLessThanOrEqual(source.byteLength);
      const result=await PDFDocument.load(output,{updateMetadata:false});
      expect(result.getPages().map(p=>({media:p.getMediaBox(),crop:p.getCropBox(),rotation:p.getRotation().angle}))).toEqual(boxes);
      expect(attachmentInventory(result),'Embedded-file bytes and media types must be preserved').toEqual(attachments);
      for(const get of ['getTitle','getAuthor','getSubject','getKeywords','getCreator','getProducer'])expect(result[get]()).toBe(original[get]());
      const metrics=await compareSamplePages(page,source,output);
      console.log('Private corpus case',i+1,label,JSON.stringify({input:source.length,output:output.length,elapsedMs:Math.round(performance.now()-start),metrics}));
      expect(metrics.every(m=>m.textEqual),'Native text on sampled pages').toBe(true);
      // Lossless mode should not alter appearance. For lossy modes report
      // measured error rather than imposing a universal quality threshold.
      if(label==='Qualità migliore')expect(Math.max(...metrics.map(m=>m.mae))).toBeLessThanOrEqual(1);
    }
  }
});
