import { test, expect } from '@playwright/test';
import { PDFDocument, degrees } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

async function setup(page) {
  for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const path = fileURLToPath(import.meta.resolve('pdfjs-dist/build/' + file));
    await page.route('**/__layout-qa/' + file, route => route.fulfill({ path, contentType: 'text/javascript' }));
  }
  await page.goto('/');
}

async function fixture() {
  const doc = await PDFDocument.create();
  for (let i=0;i<3;i++) {
    const sheet=doc.addPage(i===1?[260,360]:[360,240]);
    if(i===1) sheet.setRotation(degrees(90));
    sheet.drawText(['ALPHA SOURCE','BETA SOURCE','GAMMA SOURCE'][i],{x:60,y:120,size:16});
  }
  return Buffer.from(await doc.save());
}

async function inspect(page, bytes) {
  return page.evaluate(async encoded => {
    const pdfjs=await import('/__layout-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/__layout-qa/pdf.worker.min.mjs';
    const task=pdfjs.getDocument({
      data:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),
      cMapUrl:'/pdfjs/cmaps/',cMapPacked:true,
      standardFontDataUrl:'/pdfjs/standard_fonts/',iccUrl:'/pdfjs/iccs/',
      wasmUrl:'/pdfjs/wasm/',stopAtErrors:true,
    });
    try {
      const doc=await task.promise;
      const pages=[];
      for(let i=1;i<=doc.numPages;i++){
        const sheet=await doc.getPage(i);
        const vp=sheet.getViewport({scale:1});
        const canvas=document.createElement('canvas');
        canvas.width=Math.ceil(vp.width); canvas.height=Math.ceil(vp.height);
        const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
        await sheet.render({canvas,canvasContext:ctx,viewport:vp,background:'#fff'}).promise;
        const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',ctx.getImageData(0,0,canvas.width,canvas.height).data)));
        const sample=(x,y)=>Array.from(ctx.getImageData(Math.floor(x*canvas.width),Math.floor(y*canvas.height),1,1).data).slice(0,3);
        const items=(await sheet.getTextContent()).items.filter(item=>item.str?.trim()).map(item=>{
          const p=vp.convertToViewportPoint(item.transform[4],item.transform[5]);
          return {text:item.str,x:p[0],y:p[1]};
        });
        pages.push({size:[vp.width,vp.height],rotation:sheet.rotate,hash,items,
          samples:[sample(.25,.25),sample(.75,.25),sample(.25,.75),sample(.75,.75),sample(.02,.02)]});
        sheet.cleanup();canvas.width=canvas.height=0;
      }
      return pages;
    }finally{await task.destroy();}
  },bytes.toString('base64'));
}

async function download(page,result,filename) {
  await expect(result).toBeVisible({timeout:60_000});
  const [file]=await Promise.all([page.waitForEvent('download'),result.getByRole('button',{name:'Scarica PDF'}).click()]);
  expect(file.suggestedFilename()).toBe(filename);
  expect(await file.failure()).toBeNull();
  return readFile(await file.path());
}

test('image layout converts reordered rotated PNG and JPEG with automatic page geometry',async({page})=>{
  test.setTimeout(120_000);
  await setup(page);
  const input=await page.evaluate(()=>{
    const make=(width,height,colors,mime)=>{
      const c=document.createElement('canvas');c.width=width;c.height=height;
      const ctx=c.getContext('2d');
      ctx.fillStyle=colors[0];ctx.fillRect(0,0,width/2,height);
      ctx.fillStyle=colors[1];ctx.fillRect(width/2,0,width/2,height);
      return c.toDataURL(mime,.98).split(',')[1];
    };
    return [make(160,100,['#ff0000','#00ff00'],'image/png'),
      make(120,180,['#0000ff','#ffff00'],'image/jpeg'),
      make(100,100,['#000','#fff'],'image/png')];
  });
  await page.locator('#tools').getByRole('button',{name:/^Immagini in PDF/}).click();
  await page.locator('input[type=file]').setInputFiles([
    {name:'a.png',mimeType:'image/png',buffer:Buffer.from(input[0],'base64')},
    {name:'b.jpg',mimeType:'image/jpeg',buffer:Buffer.from(input[1],'base64')},
    {name:'discard.png',mimeType:'image/png',buffer:Buffer.from(input[2],'base64')},
  ]);
  const cards=page.locator('.images-pdf-card');
  await expect(cards).toHaveCount(3);
  await cards.filter({hasText:'discard.png'}).getByRole('button',{name:'Rimuovi immagine'}).click();
  await cards.filter({hasText:'b.jpg'}).getByRole('button',{name:'Sposta indietro'}).click();
  await cards.filter({hasText:'b.jpg'}).getByRole('button',{name:'Ruota immagine'}).click();
  await expect(cards.nth(0)).toContainText('b.jpg');
  await page.locator('details.ux-advanced summary').click();
  await page.getByLabel('Formato pagina').selectOption('auto');
  await page.locator('input[type=range]').fill('0');
  await page.locator('.images-pdf-generate').click();
  const output=await download(page,page.locator('.images-pdf-result'),'giumag-immagini.pdf');
  const pages=await inspect(page,output);
  expect(pages.map(p=>p.size)).toEqual([[180,120],[160,100]]);
  const close=(actual,expected)=>actual.forEach((v,i)=>expect(Math.abs(v-expected[i])).toBeLessThan(12));
  close(pages[0].samples[0],[0,0,255]);close(pages[0].samples[1],[0,0,255]);
  close(pages[0].samples[2],[255,255,0]);close(pages[0].samples[3],[255,255,0]);
  close(pages[1].samples[0],[255,0,0]);close(pages[1].samples[1],[0,255,0]);
  expect(await page.getByRole('alert').count()).toBe(0);
});

test('watermark applies readable overlay only to selected pages including rotated pages',async({page})=>{
  test.setTimeout(120_000);
  await setup(page);
  const bytes=await fixture(), before=await inspect(page,bytes);
  await page.locator('#tools').getByRole('button',{name:/^Filigrana/}).click();
  await page.locator('input[type=file]').setInputFiles({name:'source.pdf',mimeType:'application/pdf',buffer:bytes});
  await page.getByPlaceholder('Es. RISERVATO').fill('QA WATERMARK');
  await page.locator('details.ux-advanced summary').click();
  await page.locator('.watermark-fields-grid select').selectOption('top-right');
  await page.getByLabel('Dimensione').fill('24');
  await page.getByLabel('Rotazione').fill('0');
  await page.getByLabel('Dalla pagina',{exact:true}).fill('2');
  await page.getByLabel('Alla pagina',{exact:true}).fill('3');
  await page.locator('.watermark-main-action').click();
  const output=await download(page,page.locator('.watermark-result'),'source-filigrana.pdf');
  const after=await inspect(page,output);
  expect(after[0]).toEqual(before[0]);
  expect(after.map(p=>p.size)).toEqual(before.map(p=>p.size));
  expect(after.map(p=>p.rotation)).toEqual(before.map(p=>p.rotation));
  for(let i=1;i<3;i++){
    expect(after[i].hash).not.toEqual(before[i].hash);
    expect(after[i].items).toEqual(expect.arrayContaining(before[i].items));
    const mark=after[i].items.find(item=>item.text==='QA WATERMARK');
    expect(mark).toBeDefined();
    expect(mark.y).toBeLessThan(after[i].size[1]/3);
    expect(mark.x).toBeGreaterThan(after[i].size[0]/4);
  }
  await expect(page.locator('.watermark-error')).toHaveCount(0);
});

test('page numbering starts at chosen page and number with correct rotated-page placement',async({page})=>{
  test.setTimeout(120_000);
  await setup(page);
  const bytes=await fixture(),before=await inspect(page,bytes);
  await page.locator('#tools').getByRole('button',{name:/^Numeri di pagina/}).click();
  await page.locator('input[type=file]').setInputFiles({name:'source.pdf',mimeType:'application/pdf',buffer:bytes});
  await page.getByRole('button',{name:/In basso a destra/}).click();
  await page.locator('details.page-numbers-advanced summary').click();
  await page.getByLabel('Inizia dalla pagina').fill('2');
  await page.getByLabel('Primo numero').fill('17');
  await page.getByLabel('Dimensione').fill('14');
  await page.getByLabel('Distanza dal bordo').fill('24');
  await page.locator('.page-numbers-main-action').click();
  const output=await download(page,page.locator('.page-numbers-result'),'source-numerato.pdf');
  const after=await inspect(page,output);
  expect(after[0]).toEqual(before[0]);
  expect(after.map(p=>p.size)).toEqual(before.map(p=>p.size));
  expect(after.map(p=>p.rotation)).toEqual(before.map(p=>p.rotation));
  for(let i=1;i<3;i++){
    expect(after[i].hash).not.toEqual(before[i].hash);
    expect(after[i].items).toEqual(expect.arrayContaining(before[i].items));
    const number=after[i].items.find(item=>item.text===String(16+i));
    expect(number).toBeDefined();
    expect(number.y).toBeCloseTo(after[i].size[1]-24,0);
    expect(number.x).toBeGreaterThan(after[i].size[0]-60);
  }
  await expect(page.locator('.page-numbers-error')).toHaveCount(0);
});
