import { test, expect } from '@playwright/test';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

async function fixture(count=3, changed=false) {
  const doc=await PDFDocument.create();
  doc.setTitle('QA structural document');
  for(let i=0;i<count;i++){
    const sheet=doc.addPage(i===1?[240,360]:[360,240]);
    if(i===1) sheet.setRotation(degrees(90));
    sheet.drawText('SOURCE PAGE '+(i+1),{x:35,y:170,size:16});
    if(i===1 && changed) sheet.drawRectangle({x:30,y:30,width:130,height:150,color:rgb(.1,.3,.7)});
  }
  return Buffer.from(await doc.save({useObjectStreams:false}));
}

function upload(name,buffer){return {name,mimeType:'application/pdf',buffer};}
async function setup(page){
  for(const file of ['pdf.min.mjs','pdf.worker.min.mjs']){
    const path=fileURLToPath(import.meta.resolve('pdfjs-dist/build/'+file));
    await page.route('**/__final-tools-qa/'+file,route=>route.fulfill({path,contentType:'text/javascript'}));
  }
  await page.goto('/');
}

async function inspect(page,bytes,areas={}){
  return page.evaluate(async({encoded,areas})=>{
    const pdfjs=await import('/__final-tools-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/__final-tools-qa/pdf.worker.min.mjs';
    const task=pdfjs.getDocument({data:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),
      cMapUrl:'/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/pdfjs/standard_fonts/',
      iccUrl:'/pdfjs/iccs/',wasmUrl:'/pdfjs/wasm/',stopAtErrors:true});
    try{
      const doc=await task.promise,pages=[];
      for(let i=1;i<=doc.numPages;i++){
        const sheet=await doc.getPage(i),vp=sheet.getViewport({scale:2});
        const canvas=document.createElement('canvas');
        canvas.width=Math.ceil(vp.width);canvas.height=Math.ceil(vp.height);
        const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
        await sheet.render({canvas,canvasContext:ctx,viewport:vp,background:'#fff'}).promise;
        const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)));
        let ink=0,outsideInk=0;
        const a=areas[i];
        if(a)for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){
          const k=(y*canvas.width+x)*4;
          if(data[k]>160&&data[k+1]<100&&data[k+2]>120){
            if(x/canvas.width>=a.x-.01&&x/canvas.width<=a.x+a.w+.01&&y/canvas.height>=a.y-.01&&y/canvas.height<=a.y+a.h+.01)ink++;
            else outsideInk++;
          }
        }
        pages.push({size:[vp.width,vp.height],rotation:sheet.rotate,hash,ink,outsideInk,
          text:(await sheet.getTextContent()).items.map(item=>item.str||'').join(' ')});
        sheet.cleanup();canvas.width=canvas.height=0;
      }
      return pages;
    }finally{await task.destroy();}
  },{encoded:bytes.toString('base64'),areas});
}

async function download(page,button,name){
  const [file]=await Promise.all([page.waitForEvent('download'),button.click()]);
  expect(file.suggestedFilename()).toBe(name);
  expect(await file.failure()).toBeNull();
  return readFile(await file.path());
}

test('visual signature imported transparent stamp preserves pages and placement on rotated output',async({page})=>{
  test.setTimeout(120_000);
  await page.setViewportSize({width:1440,height:1100});
  await setup(page);
  const source=await PDFDocument.load(await fixture());
  // Exercise all quarter turns, including a nonzero CropBox origin.
  source.getPage(1).setCropBox(12,20,216,320);
  source.getPage(2).setRotation(degrees(180));
  const last=source.addPage([240,360]);
  last.setRotation(degrees(270));
  last.setCropBox(10,15,220,330);
  const bytes=Buffer.from(await source.save()),before=await inspect(page,bytes);
  const png=await page.evaluate(()=>{
    const c=document.createElement('canvas');c.width=160;c.height=64;
    const ctx=c.getContext('2d');ctx.strokeStyle='#ed00ba';ctx.lineWidth=7;
    ctx.beginPath();ctx.moveTo(12,48);ctx.lineTo(50,10);ctx.lineTo(75,49);ctx.lineTo(135,18);ctx.stroke();
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.locator('#tools').getByRole('button',{name:/^Firma visiva/}).click();
  await page.locator('input[accept="application/pdf,.pdf"]').setInputFiles(upload('source.pdf',bytes));
  const exportButton=page.locator('.visual-signature-export');
  await expect(exportButton).toBeDisabled();
  await page.getByRole('button',{name:'Importa',exact:true}).click();
  await page.locator('input[accept^="image/png"]').setInputFiles({name:'qa-stamp.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
  await expect(page.locator('.visual-signature-selected')).toContainText('qa-stamp.png');
  const place=page.locator('.visual-signature-place-button');
  const stamp=page.locator('.visual-signature-stamp');
  await place.click();
  await expect(stamp).toBeVisible();
  await page.getByRole('button',{name:'Rimuovi firma da questa pagina'}).click();
  await expect(exportButton).toBeDisabled();
  const areas={};
  for(let i=2;i<=4;i++){
    await page.getByRole('button',{name:'Successiva',exact:false}).click();
    await expect(page.locator('.visual-signature-document-toolbar')).toContainText('Pagina '+i+' di 4');
    await place.click();
    await expect(stamp).toBeVisible();
    areas[i]=await stamp.evaluate(el=>({x:parseFloat(el.style.left)/100,y:parseFloat(el.style.top)/100,w:parseFloat(el.style.width)/100,h:parseFloat(el.style.height)/100}));
  }
  const output=await download(page,exportButton,'source-firmato.pdf');
  const after=await inspect(page,output,areas);
  expect(after[0]).toEqual(before[0]);
  expect(after.map(p=>p.size)).toEqual(before.map(p=>p.size));
  expect(after.map(p=>p.rotation)).toEqual(before.map(p=>p.rotation));
  expect(after.map(p=>p.text)).toEqual(before.map(p=>p.text));
  for(let i=1;i<4;i++){
    expect(after[i].ink).toBeGreaterThan(100);
    expect(after[i].outsideInk).toBe(0);
    expect(after[i].hash).not.toEqual(before[i].hash);
  }
  await expect(page.locator('.visual-signature-error')).toHaveCount(0);
});

test('compare identifies identical changed and added or removed pages and refreshes results',async({page})=>{
  test.setTimeout(120_000);
  await setup(page);
  const left=await fixture(),right=await fixture(2,true);
  await page.locator('#tools').getByRole('button',{name:/^Confronta PDF/}).click();
  const slots=page.locator('.compare-file-slot');
  await slots.nth(0).locator('input').setInputFiles(upload('a.pdf',left));
  await expect(slots.nth(0)).toHaveClass(/has-file/);
  await expect(slots.nth(1).locator('.compare-file-button')).toBeEnabled();
  await slots.nth(1).locator('input').setInputFiles(upload('b.pdf',right));
  const list=page.locator('.compare-page-list-item');
  await expect(list).toHaveCount(3,{timeout:60_000});
  await expect(list.nth(0)).toHaveClass(/is-same/);
  await expect(list.nth(1)).toHaveClass(/is-changed/);
  await expect(list.nth(2)).toHaveClass(/is-only-left/);
  await expect(page.locator('.compare-summary-item strong')).toHaveText(['1','1','1','3']);
  await list.nth(1).click();
  const diff=page.getByAltText('Differenze pagina 2');
  await expect(diff).toBeVisible();
  await expect.poll(()=>diff.evaluate(img=>img.complete&&img.naturalWidth>0)).toBe(true);
  await list.nth(2).click();
  await expect(page.locator('.compare-diff-card')).toContainText('solo nel PDF A');
  await slots.nth(1).locator('input').setInputFiles(upload('identical.pdf',left));
  await expect(page.locator('.compare-summary-item strong')).toHaveText(['3','0','0','3'],{timeout:60_000});
  for(const item of await list.all())await expect(item).toHaveClass(/is-same/);
  await slots.nth(0).locator('input').setInputFiles(upload('short.pdf',right));
  await expect(page.locator('.compare-summary-item strong')).toHaveText(['1','1','1','3'],{timeout:60_000});
  await expect(list.nth(2)).toHaveClass(/is-only-right/);
  await list.nth(2).click();
  await expect(page.locator('.compare-diff-card')).toContainText('solo nel PDF B');
  await expect(page.locator('.compare-error')).toHaveCount(0);
});

test('repair reconstructs damaged startxref and rejects unrecoverable input without download',async({page})=>{
  test.setTimeout(120_000);
  await setup(page);
  const bytes=await fixture(),before=await inspect(page,bytes);
  const damaged=Buffer.from(bytes.toString('latin1').replace(/(startxref\s+)(\d+)(\s+%%EOF)/,(_,p,n,s)=>p+'0'.repeat(n.length)+s),'latin1');
  expect(damaged.equals(bytes)).toBe(false);
  await page.locator('#tools').getByRole('button',{name:/^Ripara PDF/}).click();
  const input=page.locator('input[type=file]');
  await input.setInputFiles(upload('damaged.pdf',damaged));
  const action=page.getByRole('button',{name:'Ripara e scarica',exact:true});
  const repaired=await download(page,action,'damaged-riparato.pdf');
  expect(await inspect(page,repaired)).toEqual(before);
  const doc=await PDFDocument.load(repaired,{updateMetadata:false});
  expect(doc.getTitle()).toBe('QA structural document');
  const xref=repaired.toString('latin1').match(/startxref\s+(\d+)\s+%%EOF/);
  expect(xref).not.toBeNull();expect(Number(xref[1])).toBeGreaterThan(0);
  await expect(page.locator('.repair-message-success')).toBeVisible();
  const downloads=[];
  page.on('download',file=>downloads.push(file.suggestedFilename()));
  await input.setInputFiles(upload('broken.pdf',Buffer.from('%PDF-1.7\nUNRECOVERABLE QA\n%%EOF')));
  await action.click();
  await expect(page.getByRole('alert')).toBeVisible({timeout:60_000});
  await expect(page.locator('.repair-message-success')).toHaveCount(0);
  expect(downloads).toEqual([]);
  await input.setInputFiles(upload('valid.pdf',bytes));
  expect(await inspect(page,await download(page,action,'valid-riparato.pdf'))).toEqual(before);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('compare cancels a silent worker, disposes on navigation and can run again', async ({page}) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const qa = { created: 0, started: 0, terminated: 0 };
    window.__compareLifecycleQA = qa;
    window.Worker = new Proxy(window.Worker, {
      construct(target, args) {
        const worker = Reflect.construct(target, args);
        if (args[1]?.name !== 'giumag-compare-pdf') return worker;
        const count = ++qa.created;
        if (count <= 2) worker.postMessage = () => { qa.started++; };
        const terminate = worker.terminate.bind(worker);
        worker.terminate = () => { qa.terminated++; terminate(); };
        return worker;
      },
    });
  });
  await setup(page);
  const left = await fixture(), right = await fixture(2, true);
  const open = async () => {
    await page.locator('#tools').getByRole('button', {name:/^Confronta PDF/}).click();
    const slots = page.locator('.compare-file-slot');
    await slots.nth(0).locator('input').setInputFiles(upload('a.pdf', left));
    await expect(slots.nth(1).locator('.compare-file-button')).toBeEnabled();
    await slots.nth(1).locator('input').setInputFiles(upload('b.pdf', right));
  };
  const count = name => page.evaluate(name => window.__compareLifecycleQA[name], name);
  await open();
  await expect.poll(() => count('started'), {timeout:60_000}).toBe(1);
  await page.getByRole('button',{name:'Annulla confronto',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Confronto annullato');
  await expect.poll(() => count('terminated')).toBe(1);
  await expect(page.locator('.compare-page-list-item')).toHaveCount(0);
  await page.locator('.compare-recompare-button').click();
  await expect.poll(() => count('started'), {timeout:60_000}).toBe(2);
  await page.getByRole('button',{name:'Torna alla home di Giumag PDF'}).click();
  await expect(page.locator('#tools')).toBeVisible();
  await expect.poll(() => count('terminated')).toBe(2);
  await open();
  await expect(page.locator('.compare-summary-item strong')).toHaveText(['1','1','1','3'],{timeout:60_000});
  await expect.poll(() => count('terminated')).toBe(3);
  await expect(page.locator('.compare-error')).toHaveCount(0);
});

test('compare rejects oversized combined raster geometry and recovers with a compatible document', async ({page}) => {
  test.setTimeout(120_000);
  await setup(page);
  async function sheet(size) {
    const doc = await PDFDocument.create();
    doc.addPage(size).drawText('Geometry fixture', {x: 10,y: 15,size: 12});
    return Buffer.from(await doc.save());
  }
  const wide = await sheet([8000,100]);
  const tall = await sheet([100,8000]);
  await page.locator('#tools').getByRole('button',{name:/^Confronta PDF/}).click();
  const slots = page.locator('.compare-file-slot');
  await slots.nth(0).locator('input').setInputFiles(upload('wide.pdf',wide));
  await expect(slots.nth(1).locator('.compare-file-button')).toBeEnabled();
  await slots.nth(1).locator('input').setInputFiles(upload('tall.pdf',tall));
  await expect(page.getByRole('alert')).toContainText('superficie di confronto',{timeout:60_000});
  await expect(page.locator('.compare-page-list-item')).toHaveCount(0);
  await slots.nth(1).locator('input').setInputFiles(upload('wide-copy.pdf',wide));
  await expect(page.locator('.compare-summary-item strong')).toHaveText(['1','0','0','1'],{timeout:60_000});
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('repair releases its worker on navigation and a new repair still succeeds', async ({page}) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const qa = { created: 0, started: 0, terminated: 0 };
    window.__repairLifecycleQA = qa;
    window.Worker = new Proxy(window.Worker, {
      construct(target, args) {
        const worker = Reflect.construct(target, args);
        if (args[1]?.name !== 'giumag-repair-pdf') return worker;
        const count = ++qa.created;
        if (count === 1) worker.postMessage = () => { qa.started++; };
        const terminate = worker.terminate.bind(worker);
        worker.terminate = () => { qa.terminated++; terminate(); };
        return worker;
      },
    });
  });
  await setup(page);
  const bytes = await fixture();
  const open = async () => {
    await page.locator('#tools').getByRole('button', {name:/^Ripara PDF/}).click();
    await page.locator('input[type=file]').setInputFiles(upload('valid.pdf', bytes));
  };
  const count = name => page.evaluate(name => window.__repairLifecycleQA[name], name);
  const downloads = [];
  page.on('download', file => downloads.push(file.suggestedFilename()));
  await open();
  await page.getByRole('button', {name:'Ripara e scarica',exact:true}).click();
  await expect.poll(() => count('started')).toBe(1);
  await page.getByRole('button', {name:'Torna alla home di Giumag PDF'}).click();
  await expect(page.locator('#tools')).toBeVisible();
  await expect.poll(() => count('terminated')).toBe(1);
  expect(downloads).toEqual([]);
  await open();
  const repaired = await download(page, page.getByRole('button', {name:'Ripara e scarica',exact:true}), 'valid-riparato.pdf');
  expect(await inspect(page, repaired)).toEqual(await inspect(page, bytes));
  await expect.poll(() => count('terminated')).toBe(2);
  expect(downloads).toEqual(['valid-riparato.pdf']);
});
