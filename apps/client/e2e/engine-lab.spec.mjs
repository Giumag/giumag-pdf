import {test,expect} from '@playwright/test';
import {PDFDocument,PDFName,PDFRawStream,PDFString,decodePDFRawStream,
  pushGraphicsState,popGraphicsState,concatTransformationMatrix,drawObject,rgb} from 'pdf-lib';
import {readFile,writeFile,mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {makeSpecialistFixture} from './fixtures/specialist-codecs.mjs';
import {makeBinaryFixture,iccProfile} from '../../../packages/pdf-engine/test/fixtures/binary-resources.mjs';

const exec=promisify(execFile),n=PDFName.of;
const privateDir=process.env.GIUMAG_COMPARISON_CORPUS;
test.skip(process.env.GIUMAG_ENGINE_LAB!=='1','Opt-in laboratory, never a production dependency');
if(process.env.CI&&privateDir)throw Error('Private corpus is not allowed in CI');
const adapter=fileURLToPath(new URL('../../../scripts/lab-hyper-compress.mjs',import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

function paint(doc,page,ref,w,h){
  page.node.setXObject(n('Fixture'),ref);
  page.pushOperators(pushGraphicsState(),concatTransformationMatrix(w,0,0,h,0,0),drawObject(n('Fixture')),popGraphicsState());
}
async function repeated(){
  const doc=await PDFDocument.create(),data=new Uint8Array(256*256);
  let seed=123456789;
  for(let i=0;i<data.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;data[i]=seed>>>24;}
  for(let i=0;i<6;i++){
    const p=doc.addPage([256,256]);
    const ref=doc.context.register(doc.context.flateStream(data,{
      Type:'XObject',Subtype:'Image',Width:256,Height:256,ColorSpace:'DeviceGray',BitsPerComponent:8,
      ...(i===5?{Decode:[1,0]}:{}),
    }));
    paint(doc,p,ref,256,256);
  }
  return Buffer.from(await doc.save());
}
async function tallNote(){
  const doc=await PDFDocument.create(),w=1200,h=8000,data=new Uint8Array(w*h*3);
  const profile=iccProfile(doc);
  let seed=7654321;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const i=3*(y*w+x),grid=(x%48===0||y%48===0);
    const line=y%96,stroke=x>65&&x<1100&&x%140<96&&Math.abs(line-38-11*Math.sin(x/12))<2;
    const value=(stroke?38:grid?218:244)+(seed>>>30);
    data[i]=value;data[i+1]=Math.min(255,value+(stroke?9:2));data[i+2]=Math.min(255,value+(stroke?55:4));
  }
  const ref=doc.context.register(doc.context.flateStream(data,{
    Type:'XObject',Subtype:'Image',Width:w,Height:h,BitsPerComponent:8,ColorSpace:['ICCBased',profile],
  }));
  paint(doc,doc.addPage([w,h]),ref,w,h);
  return Buffer.from(await doc.save());
}
async function vectorNote(){
  const doc=await PDFDocument.create();
  for(let i=0;i<4;i++){
    const p=doc.addPage([595,842]);
    p.drawText('Native vector notes '+(i+1),{x:32,y:800});
    for(let y=30;y<780;y+=24)p.drawLine({start:{x:24,y},end:{x:571,y},thickness:.25,color:rgb(.7,.8,.9)});
    for(let row=0;row<20;row++)for(let x=0;x<80;x++){
      const a=32+x*6,b=750-row*30;
      p.drawLine({start:{x:a,y:b+5*Math.sin(x/2)},end:{x:a+6,y:b+5*Math.sin((x+1)/2)},thickness:.9,color:rgb(.1,.2,.4)});
    }
  }
  return Buffer.from(await doc.save());
}
async function mixed(page){
  const jpeg=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=1600;canvas.height=1200;
    const ctx=canvas.getContext('2d'),im=ctx.createImageData(1600,1200);
    let seed=123456789;
    for(let y=0;y<1200;y++)for(let x=0;x<1600;x++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const i=4*(y*1600+x),noise=seed>>>28;
      im.data[i]=80+80*Math.sin(x/150)+noise;
      im.data[i+1]=130+70*Math.cos(y/100)+noise;
      im.data[i+2]=120+60*Math.sin((x+y)/100)+noise;im.data[i+3]=255;
    }
    ctx.putImageData(im,0,0);
    return canvas.toDataURL('image/jpeg',.98).split(',')[1];
  });
  const doc=await PDFDocument.create(),p=doc.addPage([595,842]);
  doc.setTitle('Public synthetic mixed fixture');doc.setAuthor('Giumag QA');
  p.drawText('Selectable native text and editable form',{x:32,y:790});
  p.drawImage(await doc.embedJpg(Buffer.from(jpeg,'base64')),{x:32,y:440,width:480,height:360});
  const field=doc.getForm().createTextField('answer');field.setText('Editable answer');
  field.addToPage(p,{x:32,y:360,width:200,height:28});
  const link=doc.context.register(doc.context.obj({Type:'Annot',Subtype:'Link',Rect:[32,780,300,800],
    A:{S:'URI',URI:PDFString.of('https://example.com/fixture')}}));
  p.node.addAnnot(link);
  await doc.attach(new TextEncoder().encode('Synthetic attachment for exact preservation.'),'fixture.txt',{mimeType:'text/plain'});
  return Buffer.from(await doc.save());
}
async function structure(bytes){
  const doc=await PDFDocument.load(bytes,{updateMetadata:false});
  const attachments=doc.context.enumerateIndirectObjects().map(([,o])=>o)
    .filter(o=>o instanceof PDFRawStream&&o.dict.lookup(n('Type'))?.toString()==='/EmbeddedFile')
    .map(s=>({mime:s.dict.lookup(n('Subtype'))?.decodeText?.()??null,hash:sha(decodePDFRawStream(s).decode())}))
    .sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const fields=doc.catalog.has(n('AcroForm'))?doc.getForm().getFields().map(f=>({
    name:f.getName(),type:f.constructor.name,value:f.getText?.()??f.isChecked?.()??f.getSelected?.()??null,
  })).sort((a,b)=>a.name.localeCompare(b.name)):[];
  return {boxes:doc.getPages().map(p=>({media:p.getMediaBox(),crop:p.getCropBox(),rotation:p.getRotation().angle})),
    attachments,fields,metadata:['getTitle','getAuthor','getSubject','getKeywords','getCreator','getProducer'].map(k=>doc[k]())};
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const sortedEntries=obj=>Object.entries(obj??{}).sort(([a],[b])=>a<b?-1:a>b?1:0);

// Independent parser from pdf-lib. Compare name-tree keys, all declared
// filenames and MIME values, descriptions and actual preferred payloads.
// Do not compare unstable object numbers or trust the embedded checksum.
async function qpdfAttachments(qpdf,path){
  const {stdout}=await exec(qpdf,[path,'--json=2','--json-key=attachments'],{
    timeout:30_000,maxBuffer:16*1024*1024,
  });
  const result=JSON.parse(stdout);
  if(!result.attachments||typeof result.attachments!=='object'||Array.isArray(result.attachments))
    throw Error('qpdf did not return an attachment inventory');
  const entries=[];
  for(const [key,a] of sortedEntries(result.attachments)){
    if(!a.streams||typeof a.streams!=='object')throw Error('Missing qpdf stream inventory');
    const {stdout:bytes}=await exec(qpdf,[path,'--show-attachment='+key],{
      encoding:'buffer',timeout:30_000,maxBuffer:128*1024*1024,
    });
    entries.push({key,name:a.preferredname,description:a.description,
      names:sortedEntries(a.names),mime:sortedEntries(a.streams).map(([role,stream])=>[role,stream.mimetype??null]),
      hash:sha(bytes)});
  }
  return entries;
}

async function oracle(page,before,after){
  return page.evaluate(async({before,after})=>{
    const pdfjs=await import('/__compression-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/__compression-qa/pdf.worker.min.mjs';
    const load=encoded=>pdfjs.getDocument({data:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),stopAtErrors:true,
      cMapUrl:'/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/pdfjs/standard_fonts/',iccUrl:'/pdfjs/iccs/',wasmUrl:'/pdfjs/wasm/'});
    const a=load(before),b=load(after);
    const render=async(p,scale)=>{
      const viewport=p.getViewport({scale}),canvas=document.createElement('canvas');
      canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
      const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
      await p.render({canvas,canvasContext:ctx,viewport,background:'#ffffff'}).promise;
      const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      const size=[canvas.width,canvas.height];canvas.width=0;canvas.height=0;
      return {pixels,size};
    };
    try{
      const first=await a.promise,second=await b.promise;
      if(first.numPages!==second.numPages)return {pagesEqual:false};
      const metrics=[];
      // Check every page for generated documents, up to 30 pages per input.
      // For larger private inputs, sample evenly and explicitly report coverage.
      const pages=first.numPages<=30?Array.from({length:first.numPages},(_,i)=>i+1):
        [...new Set(Array.from({length:30},(_,i)=>1+Math.round(i*(first.numPages-1)/29)))];
      for(const index of pages){
        const p=await first.getPage(index),q=await second.getPage(index);
        const v=p.getViewport({scale:1}),scale=Math.min(1,4000/Math.max(v.width,v.height),Math.sqrt(2_000_000/(v.width*v.height)));
        const text=async p=>(await p.getTextContent()).items.map(x=>x.str??'').join(' ').replace(/\s+/g,' ').trim();
        const ann=async p=>(await p.getAnnotations()).map(x=>JSON.stringify([x.subtype,x.url??x.unsafeUrl??null,x.fieldName??null,x.fieldValue??null])).sort();
        const t=await text(p),u=await text(q),ap=await ann(p),aq=await ann(q);
        const x=await render(p,scale),y=await render(q,scale);
        if(x.size.join()!==y.size.join())return {pagesEqual:true,renderGeometryEqual:false};
        let sum=0,squared=0,changed=0,worst=0;
        for(let i=0;i<x.pixels.length;i+=4){
          let differs=false;
          for(let c=0;c<3;c++){
            const d=Math.abs(x.pixels[i+c]-y.pixels[i+c]);
            sum+=d;squared+=d*d;worst=Math.max(worst,d);differs=differs||d!==0;
          }
          changed+=Number(differs);
        }
        const count=x.pixels.length/4,mse=squared/(count*3);
        metrics.push({page:index,scale,textEqual:t===u,annotationsEqual:ap.join()===aq.join(),
          changedPixels:changed,mae:sum/(count*3),maxChannelError:worst,psnr:mse?10*Math.log10(255*255/mse):null});
        p.cleanup();q.cleanup();
      }
      return {pagesEqual:true,renderGeometryEqual:true,checkedPages:pages.length,totalPages:first.numPages,
        textEqual:metrics.every(m=>m.textEqual),annotationsEqual:metrics.every(m=>m.annotationsEqual),
        maxPageMae:Math.max(...metrics.map(m=>m.mae)),changedPixels:metrics.reduce((a,m)=>a+m.changedPixels,0),metrics};
    }finally{await Promise.allSettled([a.destroy(),b.destroy()]);}
  },{before:before.toString('base64'),after:after.toString('base64')});
}

test('external engine comparison (measurement, not an integration gate)',async({page})=>{
  test.setTimeout(25*60_000);
  const hyper=process.env.GIUMAG_HYPER_ENTRY,pdfcpu=process.env.GIUMAG_PDFCPU,qpdf=process.env.GIUMAG_QPDF;
  expect(hyper,'Install the isolated Hyper module first').toBeTruthy();
  expect(pdfcpu,'Supply the pdfcpu executable').toBeTruthy();
  expect(qpdf,'Supply the independent native qpdf executable').toBeTruthy();
  console.log('ENGINE_LAB_QPDF_VERSION '+(await exec(qpdf,['--version'])).stdout.trim());
  const scratch=await mkdtemp(join(tmpdir(),'giumag-engine-lab-'));
  const cases=[];
  await page.context().route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.origin==='http://127.0.0.1:4173'||url.protocol==='blob:'||url.protocol==='data:'?route.continue():route.abort();
  });
  for(const name of ['pdf.min.mjs','pdf.worker.min.mjs']){
    const path=fileURLToPath(import.meta.resolve('pdfjs-dist/build/'+name));
    await page.route('**/__compression-qa/'+name,route=>route.fulfill({path,contentType:'text/javascript'}));
  }
  await page.goto('/');
  try{
    if(privateDir){
      const entries=(await readdir(resolve(privateDir),{withFileTypes:true})).filter(e=>e.isFile()&&e.name.toLowerCase().endsWith('.pdf')).sort((a,b)=>a.name.localeCompare(b.name));
      for(let i=0;i<entries.length;i++)cases.push({id:'private-'+(i+1),data:await readFile(join(resolve(privateDir),entries[i].name))});
    }else{
      cases.push({id:'specialist-codecs',data:(await makeSpecialistFixture()).source},
        {id:'font-programs',data:await makeBinaryFixture('font',8)},
        {id:'icc-profiles',data:await makeBinaryFixture('icc',8)},
        {id:'repeated-and-distinct-images',data:await repeated()},
        {id:'long-raster-note',data:await tallNote()},
        {id:'vector-note',data:await vectorNote()},
        {id:'jpeg-text-form-link-attachment',data:await mixed(page)});
    }
    expect(cases.length).toBeGreaterThan(0);
    const candidates=[['giumag','light','Qualità migliore'],['giumag','recommended','Equilibrata'],['giumag','strong','File più piccolo'],
      ['hyper','lossless'],['hyper','medium'],['hyper','high'],['pdfcpu','optimize']];
    const rows=[];
    for(const {id,data} of cases){
      const source=Buffer.from(data),original=await structure(source);
      const input=join(scratch,id+'-source.pdf');await writeFile(input,source);
      const originalQpdf=await qpdfAttachments(qpdf,input);
      if(id==='jpeg-text-form-link-attachment'){
        expect(originalQpdf).toHaveLength(1);
        expect(originalQpdf[0].key).toBe('fixture.txt');
        expect(originalQpdf[0].name).toBe('fixture.txt');
        expect(originalQpdf[0].mime.some(([,mime])=>mime==='text/plain')).toBe(true);
        expect(originalQpdf[0].hash).toBe(sha(Buffer.from('Synthetic attachment for exact preservation.')));
      }
      for(const [engine,preset,label] of candidates){
        const row={case:id,engine,preset,originalBytes:source.length};
        const outputPath=join(scratch,id+'-'+engine+'-'+preset+'.pdf');
        try{
          let output,extra;
          const start=performance.now();
          if(engine==='giumag'){
            await page.goto('/');
            await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).click();
            await page.locator('input[type=file]').setInputFiles({name:id+'.pdf',mimeType:'application/pdf',buffer:source});
            await page.getByRole('radio',{name:new RegExp(label)}).click();
            await page.locator('.compress-main-action').click();
            const button=page.getByRole('button',{name:/^(Scarica PDF|Scarica originale)$/}),error=page.getByRole('alert');
            await expect(button.or(error).first()).toBeVisible({timeout:120_000});
            if(await error.count()&&await error.first().isVisible())throw Error('Compression UI reported an error');
            const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
            output=await readFile(await download.path());
            await writeFile(outputPath,output,{flag:'wx'});
          }else if(engine==='hyper'){
            const result=await exec(process.execPath,[adapter,hyper,input,outputPath,preset],{timeout:120_000,maxBuffer:2*1024*1024});
            output=await readFile(outputPath);
            // Do not emit raw upstream warning text, which could contain local details.
            try{const x=JSON.parse(result.stdout.trim().split('\n').at(-1));extra={warnings:x.warnings?.length??0,pdfaOutcome:x.pdfaOutcome};}catch{}
          }else{
            await exec(pdfcpu,['optimize',input,outputPath],{timeout:120_000,maxBuffer:2*1024*1024});
            output=await readFile(outputPath);
          }
          row.elapsedMs=Math.round(performance.now()-start);
          row.bytes=output.length;row.savedPercent=100*(1-output.length/source.length);
          row.extra=extra;
          const after=await structure(output);
          row.boxesEqual=same(original.boxes,after.boxes);
          row.attachmentStreamsEqual=same(original.attachments,after.attachments);
          const afterQpdf=await qpdfAttachments(qpdf,outputPath);
          row.attachmentNameTreeEqual=same(originalQpdf,afterQpdf);
          row.attachmentsEqual=row.attachmentStreamsEqual&&row.attachmentNameTreeEqual;
          if(!privateDir&&id==='jpeg-text-form-link-attachment'){
            row.attachmentOracle={before:originalQpdf,after:afterQpdf};
          }
          row.fieldsEqual=same(original.fields,after.fields);
          row.metadataEqual=same(original.metadata,after.metadata);
          row.visual=await oracle(page,source,output);
          const lossless=preset==='light'||preset==='lossless'||engine==='pdfcpu';
          row.acceptedForReview=output.length<=source.length&&row.boxesEqual&&row.attachmentsEqual&&row.fieldsEqual&&row.metadataEqual&&
            row.visual.pagesEqual&&row.visual.renderGeometryEqual&&row.visual.textEqual&&row.visual.annotationsEqual&&
            (!lossless||row.visual.changedPixels===0);
        }catch(e){row.error=privateDir?'Engine or verification failed (private details suppressed)':String(e).slice(0,400);}
        rows.push(row);
        console.log('ENGINE_LAB '+JSON.stringify(row));
        await rm(outputPath,{force:true});
      }
      await rm(input,{force:true});
    }
    // An incomplete benchmark must not be presented as a successful comparison.
    // Integrity failures remain data, not a reason to hide results.
    for(const [engine] of candidates)expect(rows.some(r=>r.engine===engine&&Number.isFinite(r.bytes)&&r.visual),engine+' produced no verifiable output').toBe(true);
    console.log('ENGINE_LAB_SUMMARY '+JSON.stringify({cases:cases.length,attempts:rows.length,
      verified:rows.filter(r=>r.visual&&!r.error).length,acceptedForReview:rows.filter(r=>r.acceptedForReview).length}));
  }finally{await rm(scratch,{recursive:true,force:true});}
});
