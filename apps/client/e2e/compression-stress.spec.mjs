import { installCompressionWorkerTrace, logCompressionFailure } from './helpers/compression-worker-trace.mjs';
import { test, expect } from '@playwright/test';
import { PDFDocument, PDFName, PDFRawStream, pushGraphicsState, popGraphicsState,
  concatTransformationMatrix, drawObject } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { startBrowserRssMonitor } from './helpers/browser-rss.mjs';

async function openCompression(page, buffer, filename) {
  await page.goto('/');
  await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).click();
  await page.locator('input[type=file]').setInputFiles({name:filename,mimeType:'application/pdf',buffer});
}

async function downloadNormal(page, label) {
  await page.getByRole('radio',{name:new RegExp(label)}).click();
  const start = performance.now();
  await page.locator('.compress-main-action').click();
  const button = page.getByRole('button',{name:/^(Scarica PDF|Scarica originale)$/});
  const error = page.getByRole('alert');
  try {
    await expect(button.or(error).first()).toBeVisible({timeout:90_000});
  } catch (caught) {
    await logCompressionFailure(page, label);
    throw caught;
  }
  expect(await error.allTextContents(),label).toEqual([]);
  const [download] = await Promise.all([page.waitForEvent('download'),button.click()]);
  expect(await download.failure()).toBeNull();
  const bytes = await readFile(await download.path());
  console.log('Compression stress preset:',label, 'bytes:',bytes.byteLength,'wall ms:',Math.round(performance.now()-start));
  return bytes;
}

test('compression stress preserves 180 pages and reduces a multi-megabyte mixed document', async ({page,browser,browserName})=>{
  test.setTimeout(180_000);
  const pdf = await PDFDocument.create();
  pdf.setTitle('180-page synthetic stress fixture');
  const width=1024,height=768;
  const refs=[];
  let seed=123456789;
  for(let n=0;n<3;n++){
    const raw=new Uint8Array(width*height*3);
    for(let i=0;i<raw.length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      raw[i]=seed>>>24;
    }
    const stream=pdf.context.flateStream(raw,{
      Type:'XObject',Subtype:'Image',ColorSpace:'DeviceRGB',
      Width:width,Height:height,BitsPerComponent:8,
    });
    refs.push(pdf.context.register(stream));
  }
  for(let i=0;i<180;i++){
    const sheet=pdf.addPage([400+i,600]);
    sheet.drawText('Native text page '+(i+1),{x:20,y:570,size:12});
    if(i%30===0){
      const name=PDFName.of('SharedPhoto');
      sheet.node.setXObject(name,refs[(i/30)%3]);
      sheet.pushOperators(pushGraphicsState(),concatTransformationMatrix(300,0,0,225,20,20),
        drawObject(name),popGraphicsState());
    }
  }
  const source=Buffer.from(await pdf.save());
  expect(source.byteLength).toBeGreaterThan(6*1024*1024);
  console.log('Stress source bytes:',source.byteLength);
  const monitor = browserName==='chromium' && process.platform==='linux'
    ? await startBrowserRssMonitor(browser) : null;
  try {
  await installCompressionWorkerTrace(page);
  await openCompression(page,source,'stress-180.pdf');
  const sizes=[];
  for(const label of ['Equilibrata','File più piccolo']){
    const bytes=await downloadNormal(page,label);
    sizes.push(bytes.byteLength);
    const result=await PDFDocument.load(bytes,{updateMetadata:false});
    expect(result.getPageCount()).toBe(180);
    expect(result.getTitle()).toBe('180-page synthetic stress fixture');
    for(let i=0;i<180;i++){
      const sheet=result.getPage(i);
      expect(sheet.getSize()).toEqual({width:400+i,height:600});
      expect(sheet.node.Resources()?.lookup(PDFName.of('Font'))).toBeDefined();
    }
    const images=result.context.enumerateIndirectObjects().map(([,object])=>object)
      .filter(object=>object instanceof PDFRawStream&&object.dict.get(PDFName.of('Subtype'))?.toString()==='/Image');
    expect(images).toHaveLength(3);
    expect(bytes.byteLength).toBeLessThan(source.byteLength*0.8);
  }
  expect(sizes[1]).toBeLessThan(sizes[0]);
  } finally {
    if(monitor){
      const rss=await monitor.stop();
      expect(rss.samples).toBeGreaterThan(1);
      expect(rss.baselineKiB).toBeGreaterThan(0);
      console.log('Compression browser RSS sample:',JSON.stringify(rss));
    }
  }
});

test('compression stress recovers from cancellation and a simulated worker crash',async({page})=>{
  test.setTimeout(90_000);
  // Deterministic failure injection affects ONLY the compression worker,
  // not PDF.js or other workers. Subsequent requests use the real worker.
  await page.addInitScript(()=>{
    const NativeWorker=window.Worker;
    let attempts=0;
    window.Worker=class extends NativeWorker{
      mode=0;
      constructor(url,options){
        super(url,options);
        if(options?.name==='giumag-pdf-compress')this.mode=++attempts;
      }
      postMessage(...args){
        if(this.mode===1)return; // deliberately non-responsive
        if(this.mode===2){
          setTimeout(()=>this.dispatchEvent(new ErrorEvent('error',{message:'Simulated worker crash'})),100);
          return;
        }
        if(this.mode===3){
          setTimeout(()=>this.dispatchEvent(new MessageEvent('messageerror')),100);
          return;
        }
        return super.postMessage(...args);
      }
    };
  });
  const doc=await PDFDocument.create();
  doc.addPage([320,480]).drawText('Recovery fixture');
  const source=Buffer.from(await doc.save());
  await openCompression(page,source,'recovery.pdf');
  const action=page.locator('.compress-main-action');
  await expect(action).toBeEnabled();
  await action.click();
  const cancel=page.getByRole('button',{name:'Annulla compressione',exact:true});
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(page.getByRole('status')).toContainText('Compressione annullata');
  await expect(action).toBeEnabled();
  await action.click();
  await expect(page.getByRole('alert')).toContainText('Simulated worker crash');
  await expect(action).toBeEnabled();
  await action.click();
  await expect(page.getByRole('alert')).toContainText('Risposta non valida');
  await expect(action).toBeEnabled();
  const bytes=await downloadNormal(page,'Qualità migliore');
  expect(bytes.byteLength).toBeLessThanOrEqual(source.byteLength);
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
});
