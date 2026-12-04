import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {PDFDocument,PDFName,PDFRawStream,decodePDFRawStream} from 'pdf-lib';

// Explicit local opt-in. Never enabled in CI and never writes user PDFs
// into the checkout. The normal Playwright download directory is temporary.
const directory=process.env.GIUMAG_PUBLIC_CORPUS;
const cases=[
  {
    "id": "latex-image",
    "path": "003-pdflatex-image/pdflatex-image.pdf",
    "gitBlob": "e185abd5c34c1f04328ea2ba2359279e48310245"
  },
  {
    "id": "latex-map-original",
    "path": "009-pdflatex-geotopo/GeoTopo.pdf",
    "gitBlob": "8f6bc2028ed1167878d2444bc5c26a286e6326ed"
  },
  {
    "id": "latex-map-compressed",
    "path": "009-pdflatex-geotopo/GeoTopo-komprimiert.pdf",
    "gitBlob": "f97c590e7c8263a2f3822ed4d29e4eea3dbba64c"
  },
  {
    "id": "latex-multicolumn",
    "path": "026-latex-multicolumn/multicolumn.pdf",
    "gitBlob": "3cdc19d6a99caac412a89d42ccdeae4b6f177c52"
  },
  {
    "id": "forms",
    "path": "010-pdflatex-forms/pdflatex-forms.pdf",
    "gitBlob": "a2d0dcab927fbeb6a040dc3f10604ed454302d48"
  },
  {
    "id": "inline-image",
    "path": "008-reportlab-inline-image/inline-image.pdf",
    "gitBlob": "e38695c590f5bc7465e125d8893727a30cd51131"
  },
  {
    "id": "gray",
    "path": "019-grayscale-image/grayscale-image.pdf",
    "gitBlob": "29af08a39fd033da506afae2759475d4cf90f0ed"
  },
  {
    "id": "cmyk",
    "path": "023-cmyk-image/cmyk-image.pdf",
    "gitBlob": "c4ea523b393dafe26423a9ee21ce5bb88801d868"
  },
  {
    "id": "annotations",
    "path": "024-annotations/annotated_pdf.pdf",
    "gitBlob": "d40b8c7a052878aceb8d2a8b525206ddf4408dd3"
  },
  {
    "id": "attachment",
    "path": "025-attachment/with-attachment.pdf",
    "gitBlob": "c54c152a49d11f0486f7f698ef49244d1ec5bc8d"
  },
  {
    "id": "rotated-crop",
    "path": "027-cropped-rotated-scaled/cropped-rotated-scaled.pdf",
    "gitBlob": "5686652e59ece0109c624da74edc5502ad746fbc"
  },
  {
    "id": "pdfa",
    "path": "021-pdfa/crazyones-pdfa.pdf",
    "gitBlob": "b457ef9f91c6aff53c0194a91cc2cab27431e2b1"
  },
  {
    "id": "optional-content",
    "path": "029-optional-content-groups/ocg_map_test.pdf",
    "gitBlob": "a5951d1733230ce9dac7adaf01def555c456056c"
  },
  {
    "id": "tagged",
    "path": "030-tagged-pdf/tagged.pdf",
    "gitBlob": "3b726c29cab550f915c597711475a83c457999c1"
  },
  {
    "id": "predictors",
    "path": "031-png-predictors/png-predictors.pdf",
    "gitBlob": "7b699e73caec838a6e396e4f08b4b7b4d1056801"
  },
  {
    "id": "imagemagick",
    "path": "007-imagemagick-images/imagemagick-images.pdf",
    "gitBlob": "a5b13392a229a7442de81fb7a2d1e4cc432ecdc5"
  }
];
// Public pinned sources only; no private data can be supplied to this lab.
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

for(const entry of cases)for(const label of ['Qualità migliore','Equilibrata','File più piccolo']){
  test('public corpus '+entry.id+' / '+label,async({page})=>{
    test.skip(process.env.GIUMAG_PUBLIC_LAB!=='1'||!directory,'Opt-in public PDF lab');
    test.setTimeout(180_000);
    const row={case:entry.id,preset:label,stage:'source'};
    try{
      const source=await readFile(join(directory,entry.id+'.pdf'));
      row.input=source.length;
      const original=await PDFDocument.load(source,{updateMetadata:false});
      row.pages=original.getPageCount();
      const boxes=doc=>doc.getPages().map(p=>({media:p.getMediaBox(),crop:p.getCropBox(),rotation:p.getRotation().angle}));
      const fields=doc=>doc.catalog.has(PDFName.of('AcroForm'))?doc.getForm().getFields().map(f=>[f.getName(),f.constructor.name,f.getText?.()??f.isChecked?.()??f.getSelected?.()??null]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0):[];
      const metadata=doc=>['getTitle','getAuthor','getSubject','getKeywords','getCreator','getProducer'].map(get=>doc[get]());
      const attachments=attachmentInventory(original);
      await setupOracle(page);
      await page.goto('/');
      await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).click();
      await page.locator('input[type=file]').setInputFiles({name:entry.id+'.pdf',mimeType:'application/pdf',buffer:source});
      await page.getByRole('radio',{name:new RegExp(label)}).click();
      row.stage='compression';
      const start=performance.now();
      await page.locator('.compress-main-action').click();
      const button=page.getByRole('button',{name:/^(Scarica PDF|Scarica originale)$/}),error=page.getByRole('alert');
      await expect(button.or(error).first()).toBeVisible({timeout:120_000});
      if(await error.count()&&await error.first().isVisible())throw Error('Compression UI: '+await error.first().innerText());
      const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
      expect(await download.failure()).toBeNull();
      const output=await readFile(await download.path());
      row.elapsedMs=Math.round(performance.now()-start);
      row.output=output.length;
      row.stage='structure';
      const result=await PDFDocument.load(output,{updateMetadata:false});
      const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
      row.structure={nonIncreasing:output.length<=source.length,boxes:same(boxes(original),boxes(result)),metadata:same(metadata(original),metadata(result)),fields:same(fields(original),fields(result)),attachments:same(attachments,attachmentInventory(result))};
      row.stage='render';
      const comparison=await compareSamplePages(page,source,output);
      row.comparison=comparison;
      const metrics=comparison.metrics;
      row.integrity=Object.values(row.structure).every(Boolean)&&comparison.attachmentsEqual&&metrics.every(m=>m.textEqual&&m.annotationsEqual);
      row.lightFidelity=label!=='Qualità migliore'||Math.max(...metrics.flatMap(m=>[m.mae,...m.tiles.map(t=>t.mae)]))<=1;
      row.stage='finished';
      expect(row.integrity,'Structure and sampled semantics').toBe(true);
      expect(row.lightFidelity,'Lossless sampled rendering').toBe(true);
    }catch(error){row.error=String(error).slice(0,800);throw error;}
    finally{console.log('PUBLIC_CORPUS '+JSON.stringify(row));}
  });
}
