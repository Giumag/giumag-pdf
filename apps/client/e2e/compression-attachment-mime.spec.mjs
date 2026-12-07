import { installCompressionWorkerTrace, logCompressionFailure } from './helpers/compression-worker-trace.mjs';
import {test,expect} from '@playwright/test';
import {PDFDocument,PDFName,PDFDict,PDFRawStream,PDFString,PDFHexString,decodePDFRawStream,
  pushGraphicsState,popGraphicsState,concatTransformationMatrix,drawObject} from 'pdf-lib';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const expected=[
  {name:'manifest.bin',description:'Binary fixture',mime:'application/octet-stream',data:[0,1,2,127,128,255]},
  {name:'note.txt',description:'Original text',mime:'text/plain',data:Array.from(new TextEncoder().encode('Original attachment data'))},
];
const n=PDFName.of;

async function fixture(){
  const doc=await PDFDocument.create();
  const width=1024,height=512,row=new Uint8Array(width);
  let seed=123456789;
  for(let i=0;i<width;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;row[i]=seed>>>24;}
  const bytes=new Uint8Array(width*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)bytes[y*width+x]=(row[x]+y)&255;
  const ref=doc.context.register(doc.context.flateStream(bytes,{
    Type:'XObject',Subtype:'Image',Width:width,Height:height,BitsPerComponent:8,ColorSpace:'DeviceGray',
  }));
  const p=doc.addPage([width,height]),key=n('Scan');
  p.node.setXObject(key,ref);
  p.pushOperators(pushGraphicsState(),concatTransformationMatrix(width,0,0,height,0,0),drawObject(key),popGraphicsState());
  for(const entry of expected)await doc.attach(Uint8Array.from(entry.data),entry.name,{mimeType:entry.mime,description:entry.description});
  return Buffer.from(await doc.save());
}

async function inventory(bytes){
  const doc=await PDFDocument.load(bytes,{updateMetadata:false});
  const read=(dict,key)=>{
    const value=dict.lookup(n(key));
    if(!(value instanceof PDFString)&&!(value instanceof PDFHexString))throw Error('Missing PDF string '+key);
    return value.decodeText();
  };
  const entries=[];
  for(const [,o] of doc.context.enumerateIndirectObjects()){
    if(!(o instanceof PDFDict)||o.lookup(n('Type'))?.toString()!=='/Filespec')continue;
    const ef=o.lookup(n('EF'),PDFDict).lookup(n('F'),PDFRawStream);
    entries.push({name:read(o,'UF'),legacy:read(o,'F'),description:read(o,'Desc'),
      mime:ef.dict.lookup(n('Subtype'),PDFName).decodeText(),data:Array.from(decodePDFRawStream(ef).decode())});
  }
  expect(doc.getPageCount()).toBe(1);
  return entries.sort((a,b)=>a.name.localeCompare(b.name));
}

test('compression preserves attachment MIME and independently accessible attachment bytes in all presets',async({page})=>{
  test.setTimeout(150_000);
  const source=await fixture();
  await installCompressionWorkerTrace(page);
  for(const name of ['pdf.min.mjs','pdf.worker.min.mjs']){
    const path=fileURLToPath(import.meta.resolve('pdfjs-dist/build/'+name));
    await page.route('**/__compression-qa/'+name,route=>route.fulfill({path,contentType:'text/javascript'}));
  }
  await page.goto('/');
  const independent=async bytes=>page.evaluate(async encoded=>{
    const pdfjs=await import('/__compression-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/__compression-qa/pdf.worker.min.mjs';
    const task=pdfjs.getDocument({data:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),stopAtErrors:true});
    try{
      const doc=await task.promise;
      const attachments=await doc.getAttachments();
      // PDF.js 6 returns a Map of descriptors; payloads are fetched on demand.
      if(!(attachments instanceof Map))throw Error('Missing attachment name tree');
      const entries=[];
      for(const [id,attachment] of attachments){
        const content=await doc.getAttachmentContent(id);
        if(!(content instanceof Uint8Array))throw Error('Missing attachment payload: '+id);
        entries.push({name:attachment.rawFilename,description:attachment.description,data:Array.from(content)});
      }
      return entries.sort((a,b)=>a.name.localeCompare(b.name));
    }finally{await task.destroy();}
  },bytes.toString('base64'));
  const expectedFull=expected.map(e=>({...e,legacy:e.name}));
  const expectedAccessible=expected.map(({name,description,data})=>({name,description,data}));
  expect(await inventory(source)).toEqual(expectedFull);
  expect(await independent(source)).toEqual(expectedAccessible);
  await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).click();
  await page.locator('input[type=file]').setInputFiles({name:'attachment-regression.pdf',mimeType:'application/pdf',buffer:source});
  for(const label of ['Qualità migliore','Equilibrata','File più piccolo']){
    await page.getByRole('radio',{name:new RegExp(label)}).click();
    await page.locator('.compress-main-action').click();
    const button=page.getByRole('button',{name:'Scarica PDF',exact:true});
    const original=page.getByRole('button',{name:'Scarica originale',exact:true});
    const alert=page.getByRole('alert');
    console.log('Compression attachment preset:', label);
    try {
      await expect(button.or(original).or(alert).first()).toBeVisible({timeout:45_000});
    } catch (error) {
      await logCompressionFailure(page, label);
      throw error;
    }
    expect(await alert.allTextContents(),label).toEqual([]);
    expect(await original.isVisible(),label).toBe(false);
    const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
    expect(await download.failure()).toBeNull();
    const output=await readFile(await download.path());
    expect(output.length,label).toBeLessThan(source.length*0.8);
    expect(await inventory(output),label).toEqual(expectedFull);
    expect(await independent(output),label).toEqual(expectedAccessible);
  }
});

test('compression refuses C2PA-marked PDFs in every mode without a rewritten download',async({page})=>{
  test.setTimeout(60_000);
  const doc=await PDFDocument.create();
  doc.addPage().drawText('Synthetic marker, not a valid C2PA signature');
  await doc.attach(Uint8Array.of(0,1,2),'fixture.bin',{mimeType:'application/c2pa'});
  const source=Buffer.from(await doc.save());
  await page.goto('/');
  await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).click();
  const upload=async()=>page.locator('input[type=file]').setInputFiles({name:'c2pa-fixture.pdf',mimeType:'application/pdf',buffer:source});
  for(const label of ['Qualità migliore','Equilibrata','File più piccolo']){
    await upload();
    await page.getByRole('radio',{name:new RegExp(label)}).click();
    await page.locator('.compress-main-action').click();
    await expect(page.getByRole('alert')).toContainText('C2PA',{timeout:20_000});
    await expect(page.getByRole('button',{name:'Scarica PDF',exact:true})).toHaveCount(0);
  }
  await upload();
  await page.getByRole('checkbox',{name:/Accetto di creare una copia/}).check();
  await page.getByRole('button',{name:'Crea copia visiva',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('C2PA',{timeout:20_000});
  await expect(page.getByRole('button',{name:'Scarica copia visiva',exact:true})).toHaveCount(0);
});
