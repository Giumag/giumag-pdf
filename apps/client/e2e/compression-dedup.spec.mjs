import {test,expect} from '@playwright/test';
import {PDFDocument,PDFName,PDFDict,pushGraphicsState,popGraphicsState,concatTransformationMatrix,drawObject} from 'pdf-lib';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';

test('compression exact resource dedup reduces repeated images and preserves every rendered pixel',async({page})=>{
  test.setTimeout(90_000);
  const doc=await PDFDocument.create(),width=256,height=256;
  let seed=123456789;const data=new Uint8Array(width*height);
  for(let x=0;x<data.length;x++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;data[x]=seed>>>24;}
  for(let i=0;i<6;i++){
    const ref=doc.context.register(doc.context.flateStream(data,{Type:'XObject',Subtype:'Image',Width:width,Height:height,BitsPerComponent:8,ColorSpace:'DeviceGray'}));
    const sheet=doc.addPage([width,height]),key=PDFName.of('Scan');
    sheet.node.setXObject(key,ref);
    sheet.pushOperators(pushGraphicsState(),concatTransformationMatrix(width,0,0,height,0,0),drawObject(key),popGraphicsState());
  }
  const source=Buffer.from(await doc.save());
  for(const name of ['pdf.min.mjs','pdf.worker.min.mjs']){
    const path=fileURLToPath(import.meta.resolve('pdfjs-dist/build/'+name));
    await page.route('**/__compression-qa/'+name,route=>route.fulfill({path,contentType:'text/javascript'}));
  }
  await page.goto('/');
  await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).click();
  await page.locator('input[type=file]').setInputFiles({name:'repeated-scan.pdf',mimeType:'application/pdf',buffer:source});
  await page.getByRole('radio',{name:/Qualità migliore/}).click();
  await page.locator('.compress-main-action').click();
  const button=page.getByRole('button',{name:'Scarica PDF',exact:true});
  // Fail promptly with the actual UI outcome, not a 45-second timeout
  // if the engine retained the original or surfaced an error.
  const original=page.getByRole('button',{name:'Scarica originale',exact:true});
  const error=page.getByRole('alert');
  await expect(button.or(original).or(error).first()).toBeVisible({timeout:45_000});
  expect(await error.allTextContents()).toEqual([]);
  expect(await original.isVisible(),'Repeated image resources must not fall back to the original').toBe(false);
  await expect(button).toBeVisible();
  const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
  const output=await readFile(await download.path());
  expect(output.length).toBeLessThan(source.length*0.25);
  const reopened=await PDFDocument.load(output);
  expect(reopened.getPageCount()).toBe(6);
  const refs=reopened.getPages().map(p=>p.node.Resources().lookup(PDFName.of('XObject'),PDFDict).get(PDFName.of('Scan')).toString());
  expect(new Set(refs).size).toBe(1);
  const metric=await page.evaluate(async({before,after})=>{
    const pdfjs=await import('/__compression-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/__compression-qa/pdf.worker.min.mjs';
    async function render(encoded,pageIndex){
      const task=pdfjs.getDocument({data:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),stopAtErrors:true,
        cMapUrl:'/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/pdfjs/standard_fonts/',iccUrl:'/pdfjs/iccs/',wasmUrl:'/pdfjs/wasm/'});
      try{
        const doc=await task.promise,p=await doc.getPage(pageIndex),viewport=p.getViewport({scale:1});
        const canvas=document.createElement('canvas');canvas.width=viewport.width;canvas.height=viewport.height;
        const ctx=canvas.getContext('2d',{alpha:false});
        await p.render({canvas,canvasContext:ctx,viewport}).promise;
        const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        canvas.width=0;canvas.height=0;return pixels;
      }finally{await task.destroy();}
    }
    let differences=0,min=255,max=0,lengthEqual=true;
    for(const pageIndex of [1,2,3,4,5,6]){
      const a=await render(before,pageIndex),b=await render(after,pageIndex);
      lengthEqual=lengthEqual&&a.length===b.length;
      for(let i=0;i<a.length;i+=4){if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2])differences++;min=Math.min(min,a[i]);max=Math.max(max,a[i]);}
    }
    return {differences,min,max,lengthEqual};
  },{before:source.toString('base64'),after:output.toString('base64')});
  expect(metric.lengthEqual).toBe(true);
  expect(metric.max-metric.min).toBeGreaterThan(100);
  expect(metric.differences).toBe(0);
  console.log('Exact dedup browser bytes:',source.length,output.length,'different rendered pixels:',metric.differences);
});
