import {test,expect} from '@playwright/test';
import {readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {PDFDocument,PDFName,PDFRawStream,decodePDFRawStream,rgb} from 'pdf-lib';

// Explicit local opt-in. Never enabled in CI and never writes user PDFs
// into the checkout. The normal Playwright download directory is temporary.
const directory=process.env.GIUMAG_COMPRESSION_CORPUS;
// Skip only the private test; a generated oracle self-test runs in CI.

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
    const render=async(p,viewport,region)=>{
      const canvas=document.createElement('canvas');
      canvas.width=region.width;canvas.height=region.height;
      const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
      try{
        await p.render({canvas,canvasContext:ctx,viewport,
          transform:[1,0,0,1,-region.x,-region.y],background:'#ffffff'}).promise;
        return ctx.getImageData(0,0,canvas.width,canvas.height).data;
      }finally{canvas.width=0;canvas.height=0;}
    };
    const differences=(a,b,width,height)=>{
      let sum=0,changedPixels=0,maxBlockMae=0;
      // Local 32px blocks expose small concentrated differences that whole-page MAE hides.
      for(let y=0;y<height;y+=32)for(let x=0;x<width;x+=32){
        let block=0,count=0;
        for(let yy=y;yy<Math.min(y+32,height);yy++)for(let xx=x;xx<Math.min(x+32,width);xx++){
          const i=(yy*width+xx)*4;
          let error=0;
          for(let c=0;c<3;c++)error+=Math.abs(a[i+c]-b[i+c]);
          block+=error;sum+=error;count+=3;changedPixels+=Number(error!==0);
        }
        maxBlockMae=Math.max(maxBlockMae,block/count);
      }
      return {mae:sum/(width*height*3),maxBlockMae,changedPixels};
    };
    const region=(w,h)=>({x:0,y:0,width:Math.ceil(w),height:Math.ceil(h)});
    const compare=async(p,q,scale,r)=>{
      const x=await render(p,p.getViewport({scale}),r),y=await render(q,q.getViewport({scale}),r);
      return differences(x,y,r.width,r.height);
    };
    const axes=(length,size,count)=>[...new Set(Array.from({length:count},(_,i)=>
      Math.round(Math.max(0,length-size)*i/Math.max(1,count-1))))];
    const text=async p=>(await p.getTextContent()).items.map(item=>item.str??'').join(' ').replace(/\s+/g,' ').trim();
    const annotations=async p=>(await p.getAnnotations()).map(a=>JSON.stringify([
      a.subtype,a.rect??null,a.url??a.unsafeUrl??null,a.fieldName??null,a.fieldValue??null,
      a.contentsObj?.str??null,a.titleObj?.str??null,
    ])).sort();
    const attachmentInventory=async doc=>{
      const map=await doc.getAttachments();
      if(map!==null&&!(map instanceof Map))throw Error('Unexpected PDF.js attachment API');
      const entries=[];
      for(const [id,a] of map??new Map()){
        const content=await doc.getAttachmentContent(id);
        if(!(content instanceof Uint8Array))throw Error('Unreadable attachment payload');
        const hash=await crypto.subtle.digest('SHA-256',content);
        entries.push([id,a.rawFilename,a.description,Array.from(new Uint8Array(hash))]);
      }
      return entries.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
    };
    try{
      const a=await first.promise,b=await second.promise;
      if(a.numPages!==b.numPages)throw Error('Page count changed');
      const pages=a.numPages<=30?Array.from({length:a.numPages},(_,i)=>i+1):
        [...new Set(Array.from({length:30},(_,i)=>1+Math.round(i*(a.numPages-1)/29)))];
      const attachmentsEqual=JSON.stringify(await attachmentInventory(a))===JSON.stringify(await attachmentInventory(b));
      const metrics=[];
      for(const index of pages){
        const p=await a.getPage(index),q=await b.getPage(index);
        try{
          const base=p.getViewport({scale:1}),other=q.getViewport({scale:1});
          if(base.width!==other.width||base.height!==other.height)throw Error('Rendered geometry changed');
          const scale=Math.min(1,1600/Math.max(base.width,base.height));
          const v=p.getViewport({scale});
          const overview=await compare(p,q,scale,region(v.width,v.height));
          const tiles=[];
          if(scale<1){
            // Up to six bounded 72-DPI detail tiles; never allocate a full tall-page canvas.
            const w=Math.ceil(base.width),h=Math.ceil(base.height),tw=Math.min(w,1024),th=Math.min(h,1024);
            for(const y of axes(h,th,3))for(const x of axes(w,tw,2)){
              const r={x,y,width:tw,height:th};
              tiles.push({...r,...await compare(p,q,1,r)});
            }
          }
          metrics.push({page:index,scale,textEqual:await text(p)===await text(q),
            annotationsEqual:JSON.stringify(await annotations(p))===JSON.stringify(await annotations(q)),
            ...overview,tiles});
        }finally{p.cleanup();q.cleanup();}
      }
      return {totalPages:a.numPages,checkedPages:pages.length,attachmentsEqual,metrics};
    }finally{await Promise.allSettled([first.destroy(),second.destroy()]);}
  },{before:before.toString('base64'),after:after.toString('base64')});
}

test('compression private corpus compares structure, attachments and sampled rendering',async({page})=>{
  test.skip(!directory||Boolean(process.env.CI),'Private local corpus: set GIUMAG_COMPRESSION_CORPUS outside CI');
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
      const elapsedMs=Math.round(performance.now()-start);
      expect(output.byteLength).toBeLessThanOrEqual(source.byteLength);
      const result=await PDFDocument.load(output,{updateMetadata:false});
      expect(result.getPages().map(p=>({media:p.getMediaBox(),crop:p.getCropBox(),rotation:p.getRotation().angle}))).toEqual(boxes);
      expect(JSON.stringify(attachmentInventory(result))===JSON.stringify(attachments),'Embedded-file bytes and media types must be preserved').toBe(true);
      for(const get of ['getTitle','getAuthor','getSubject','getKeywords','getCreator','getProducer'])expect(result[get]()===original[get](),'Metadata '+get).toBe(true);
      const fields=doc=>doc.getForm().getFields().map(f=>[f.getName(),f.constructor.name,f.getText?.()??f.isChecked?.()??f.getSelected?.()??null]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
      expect(JSON.stringify(fields(result))===JSON.stringify(fields(original)),'Interactive form fields').toBe(true);
      const comparison=await compareSamplePages(page,source,output);
      const {metrics}=comparison;
      console.log('Private corpus case',i+1,label,JSON.stringify({input:source.length,output:output.length,elapsedMs,...comparison}));
      expect(comparison.attachmentsEqual,'Catalog attachment names, descriptions and payloads').toBe(true);
      expect(metrics.every(m=>m.textEqual&&m.annotationsEqual),'Native text and annotations on sampled pages').toBe(true);
      // Lossless mode should not alter appearance. For lossy modes report
      // measured error rather than imposing a universal quality threshold.
      if(label==='Qualità migliore')expect(Math.max(...metrics.flatMap(m=>[m.mae,...m.tiles.map(t=>t.mae)]))).toBeLessThanOrEqual(1);
    }
  }
});

test('compression corpus oracle detects a small alteration on a long page and changed attachment content',async({page})=>{
  test.setTimeout(60_000);
  await setupOracle(page);
  await page.goto('/');
  const fixture=async changed=>{
    const doc=await PDFDocument.create();
    const p=doc.addPage([200,2400]);
    p.drawText('Native text',{x:10,y:2300});
    // PDF origin is bottom left; the altered mark lies in the central tile.
    p.drawRectangle({x:80,y:1200,width:32,height:32,color:changed?rgb(1,1,1):rgb(0,0,0)});
    await doc.attach(new TextEncoder().encode(changed?'changed':'original'),'fixture.txt',{mimeType:'text/plain',description:'Synthetic attachment'});
    return Buffer.from(await doc.save());
  };
  const source=await fixture(false),altered=await fixture(true);
  const same=await compareSamplePages(page,source,source);
  expect(same.attachmentsEqual).toBe(true);
  expect(same.checkedPages).toBe(1);
  expect(same.metrics[0].tiles).toHaveLength(3);
  expect(same.metrics[0].tiles.every(t=>t.changedPixels===0)).toBe(true);
  const diff=await compareSamplePages(page,source,altered);
  expect(diff.attachmentsEqual).toBe(false);
  expect(diff.metrics[0].textEqual).toBe(true);
  expect(diff.metrics[0].tiles[0].changedPixels).toBe(0);
  expect(diff.metrics[0].tiles[1].changedPixels).toBe(1024);
  expect(diff.metrics[0].tiles[2].changedPixels).toBe(0);
  expect(diff.metrics[0].tiles[1].maxBlockMae).toBeGreaterThan(60);
});
