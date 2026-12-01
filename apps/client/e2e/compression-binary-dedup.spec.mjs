import {test,expect} from '@playwright/test';
import {PDFDocument,PDFName,PDFDict,PDFRawStream,PDFArray} from 'pdf-lib';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {makeBinaryFixture} from '../../../packages/pdf-engine/test/fixtures/binary-resources.mjs';

for(const kind of ['font','icc']){
  test('compression exact binary dedup preserves '+kind+' appearance and reduces isolated resources',async({page})=>{
    test.setTimeout(90_000);
    const source=await makeBinaryFixture(kind,8);
    for(const name of ['pdf.min.mjs','pdf.worker.min.mjs']){
      const path=fileURLToPath(import.meta.resolve('pdfjs-dist/build/'+name));
      await page.route('**/__compression-qa/'+name,route=>route.fulfill({path,contentType:'text/javascript'}));
    }
    await page.goto('/');
    await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).click();
    await page.locator('input[type=file]').setInputFiles({name:'isolated-'+kind+'.pdf',mimeType:'application/pdf',buffer:source});
    await page.getByRole('radio',{name:/Qualità migliore/}).click();
    await page.locator('.compress-main-action').click();
    const button=page.getByRole('button',{name:'Scarica PDF',exact:true});
    const original=page.getByRole('button',{name:'Scarica originale',exact:true});
    const alert=page.getByRole('alert');
    await expect(button.or(original).or(alert).first()).toBeVisible({timeout:45_000});
    expect(await alert.allTextContents()).toEqual([]);
    expect(await original.isVisible()).toBe(false);
    const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
    const output=await readFile(await download.path());
    expect(output.length).toBeLessThan(source.length*0.9);
    const parsed=await PDFDocument.load(output),n=PDFName.of;
    expect(parsed.getPageCount()).toBe(8);
    const refs=parsed.getPages().map(p=>{
      const resources=p.node.Resources();
      return kind==='font'?
        resources.lookup(n('Font'),PDFDict).lookup(n('FixtureFont'),PDFDict).lookup(n('FontDescriptor'),PDFDict).get(n('FontFile2')).toString():
        resources.lookup(n('XObject'),PDFDict).lookup(n('FixtureImage'),PDFRawStream).dict.lookup(n('ColorSpace'),PDFArray).get(1).toString();
    });
    expect(new Set(refs).size).toBe(1);
    const result=await page.evaluate(async({before,after,kind})=>{
      const pdfjs=await import('/__compression-qa/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc='/__compression-qa/pdf.worker.min.mjs';
      const load=encoded=>pdfjs.getDocument({data:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),stopAtErrors:true,
        cMapUrl:'/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/pdfjs/standard_fonts/',iccUrl:'/pdfjs/iccs/',wasmUrl:'/pdfjs/wasm/'});
      const a=load(before),b=load(after);
      const render=async(doc,index)=>{
        const p=await doc.getPage(index),viewport=p.getViewport({scale:2});
        const canvas=document.createElement('canvas');canvas.width=viewport.width;canvas.height=viewport.height;
        const ctx=canvas.getContext('2d',{alpha:false});
        await p.render({canvas,canvasContext:ctx,viewport}).promise;
        const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        const text=(await p.getTextContent()).items.map(x=>x.str??'').join('');
        canvas.width=0;canvas.height=0;p.cleanup();
        return {pixels,text};
      };
      try{
        const first=await a.promise,second=await b.promise;
        let differences=0,ink=0,textEqual=true,expectedText=true;
        for(let i=1;i<=first.numPages;i++){
          const x=await render(first,i),y=await render(second,i);
          if(x.pixels.length!==y.pixels.length)throw Error('Different page geometry');
          textEqual=textEqual&&x.text===y.text;
          if(kind==='font')expectedText=expectedText&&x.text==='AB';
          for(let j=0;j<x.pixels.length;j+=4){
            if(x.pixels[j]!==y.pixels[j]||x.pixels[j+1]!==y.pixels[j+1]||x.pixels[j+2]!==y.pixels[j+2])differences++;
            if(Math.min(x.pixels[j],x.pixels[j+1],x.pixels[j+2])<180)ink++;
          }
        }
        return {differences,ink,textEqual,expectedText};
      }finally{await Promise.allSettled([a.destroy(),b.destroy()]);}
    },{before:source.toString('base64'),after:output.toString('base64'),kind});
    expect(result.ink).toBeGreaterThan(100);
    expect(result.textEqual).toBe(true);
    expect(result.expectedText).toBe(true);
    expect(result.differences).toBe(0);
    console.log('Exact binary dedup browser bytes:',kind,source.length,output.length,'different pixels:',result.differences);
  });
}
