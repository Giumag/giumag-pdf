import { test, expect } from '@playwright/test';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { readFile } from 'node:fs/promises';

async function fixture() {
  const doc = await PDFDocument.create();
  const first = doc.addPage([360, 240]);
  const second = doc.addPage([200, 300]);
  const third = doc.addPage([360, 240]);
  second.setCropBox(20, 30, 160, 240);
  second.setRotation(degrees(90));
  for (const [i, sheet] of [first, second, third].entries()) {
    sheet.drawRectangle({ x: 0, y: 0, ...sheet.getSize(), color: rgb(.2 + .2*i, .4, .7) });
    sheet.drawText('PAGE ' + (i+1), { x: 70, y: 120, size: 15 });
  }
  return Buffer.from(await doc.save());
}

async function download(page, button, filename) {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  if (filename) expect(file.suggestedFilename()).toBe(filename);
  expect(await file.failure()).toBeNull();
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

function checkBox(sheet, expected) {
  const box = sheet.getCropBox();
  for (const key of ['x', 'y', 'width', 'height']) expect(box[key]).toBeCloseTo(expected[key], 1);
}

test('crop preserves media and maps display margins to rotated PDF coordinates', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/');
  const source = await fixture();
  const original = await PDFDocument.load(source, { updateMetadata: false });
  await page.locator('#tools').getByRole('button', { name: /^Ritaglia PDF/ }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'crop.pdf', mimeType: 'application/pdf', buffer: source });
  const button = page.getByRole('button', { name: 'Esporta PDF', exact: true });
  const frame = page.locator('.crop-canvas-frame');
  await expect(frame).toHaveClass(/is-rendered/);
  await expect(button).toBeDisabled();
  await page.getByRole('button', { name: 'Tutte le 3 pagine', exact: true }).click();
  let exported = await download(page, button, 'crop-ritagliato.pdf');
  let doc = await PDFDocument.load(exported.bytes, { updateMetadata: false });
  expect(doc.getPageCount()).toBe(3);
  checkBox(doc.getPage(0), { x:18, y:12, width:324, height:216 });
  checkBox(doc.getPage(1), { x:28, y:42, width:144, height:216 });
  checkBox(doc.getPage(2), { x:18, y:12, width:324, height:216 });
  await page.getByRole('button', { name: 'Ripristina tutto il documento' }).click();
  await expect(button).toBeDisabled();
  await page.getByRole('button', { name: 'Pagina successiva', exact: true }).click();
  await expect(frame).toHaveClass(/is-rendered/);
  await frame.scrollIntoViewIfNeeded();
  const bounds = await frame.boundingBox();
  const handle = frame.locator('.crop-handle-nw');
  const h = await handle.boundingBox();
  await page.mouse.move(h.x+h.width/2, h.y+h.height/2);
  await page.mouse.down();
  await page.mouse.move(bounds.x+.20*bounds.width, bounds.y+.30*bounds.height, { steps: 12 });
  await page.mouse.up();
  const area = await frame.locator('.crop-selection').evaluate(el => ({
    x: parseFloat(el.style.left)/100, y: parseFloat(el.style.top)/100,
    w: parseFloat(el.style.width)/100, h: parseFloat(el.style.height)/100,
  }));
  expect(area.x).toBeCloseTo(.20, 1);
  expect(area.y).toBeCloseTo(.30, 1);
  await page.getByRole('button', { name: 'Solo questa pagina', exact: true }).click();
  exported = await download(page, button, 'crop-ritagliato.pdf');
  doc = await PDFDocument.load(exported.bytes, { updateMetadata: false });
  checkBox(doc.getPage(0), original.getPage(0).getCropBox());
  checkBox(doc.getPage(1), { x:20+area.y*160, y:30+area.x*240, width:area.h*160, height:area.w*240 });
  checkBox(doc.getPage(2), original.getPage(2).getCropBox());
  expect(doc.getPages().map(p => p.getMediaBox())).toEqual(original.getPages().map(p => p.getMediaBox()));
  expect(doc.getPages().map(p => p.getRotation().angle)).toEqual([0,90,0]);
  await page.getByRole('button', { name: 'Ripristina questa pagina' }).click();
  await expect(button).toBeDisabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

function storedZip(bytes) {
  const entries = [];
  let pos = 0;
  while (bytes.readUInt32LE(pos) === 0x04034b50) {
    expect(bytes.readUInt16LE(pos+8)).toBe(0);
    expect(bytes.readUInt16LE(pos+6) & 8).toBe(0);
    const length = bytes.readUInt32LE(pos+18);
    const nameLength = bytes.readUInt16LE(pos+26);
    const extraLength = bytes.readUInt16LE(pos+28);
    const start = pos+30+nameLength+extraLength;
    entries.push({name:bytes.toString('utf8',pos+30,pos+30+nameLength),bytes:bytes.subarray(start,start+length)});
    pos = start+length;
  }
  expect(bytes.readUInt32LE(pos)).toBe(0x02014b50);
  expect(bytes.readUInt32LE(bytes.length-22)).toBe(0x06054b50);
  expect(bytes.readUInt16LE(bytes.length-12)).toBe(entries.length);
  return entries;
}

async function imageInfo(page, bytes, mime) {
  return page.evaluate(async ({encoded,mime}) => {
    const img = new Image();
    img.src = 'data:'+mime+';base64,'+encoded;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width=img.naturalWidth; canvas.height=img.naturalHeight;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(img,0,0);
    return {size:[canvas.width,canvas.height],pixel:Array.from(ctx.getImageData(5,5,1,1).data)};
  }, {encoded:bytes.toString('base64'),mime});
}

test('image export respects page selection rotation PNG JPEG and ZIP payloads', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  const source = await fixture();
  await page.locator('#tools').getByRole('button', { name: /^PDF in immagini/ }).click();
  await page.locator('input[type=file]').setInputFiles({name:'pages.pdf',mimeType:'application/pdf',buffer:source});
  const cards=page.locator('.pdf-images-page-card');
  await expect(cards).toHaveCount(3);
  const generate=page.locator('.pdf-images-export');
  await page.getByRole('button',{name:'Nessuna',exact:true}).click();
  await expect(generate).toBeDisabled();
  await cards.nth(1).click();
  await cards.nth(2).click();
  await generate.click();
  const result=page.locator('.pdf-images-result');
  await expect(result).toBeVisible({timeout:60_000});
  const zip=await download(page,result.getByRole('button',{name:'Scarica ZIP'}),'pages-immagini.zip');
  const entries=storedZip(zip.bytes);
  expect(entries).toHaveLength(2);
  for (const [i, entry] of entries.entries()) {
    expect(entry.name).toMatch(/\.png$/);
    const individual=await download(page,result.getByRole('button',{name:'Scarica pagina '+(i+2)}));
    expect(individual.name).toBe(entry.name);
    expect(individual.bytes.equals(entry.bytes)).toBe(true);
    expect(entry.bytes.subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a');
    const info=await imageInfo(page,entry.bytes,'image/png');
    expect(info.size).toEqual(i===0?[480,320]:[720,480]);
    expect(Math.abs(info.pixel[0]-(i===0?102:153))).toBeLessThan(5);
    expect(Math.abs(info.pixel[1]-102)).toBeLessThan(5);
  }
  await page.getByRole('button',{name:/^JPEG/}).click();
  await expect(result).toHaveCount(0);
  await cards.nth(2).click();
  await generate.click();
  await expect(result).toBeVisible({timeout:60_000});
  const jpg=await download(page,result.getByRole('button',{name:'Scarica immagine'}));
  expect(jpg.name).toMatch(/\.jpe?g$/i);
  expect(jpg.bytes.subarray(0,2).toString('hex')).toBe('ffd8');
  const info=await imageInfo(page,jpg.bytes,'image/jpeg');
  expect(info.size).toEqual([480,320]);
  expect(Math.abs(info.pixel[0]-102)).toBeLessThan(12);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
