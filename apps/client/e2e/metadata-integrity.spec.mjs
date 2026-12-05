import { test, expect } from '@playwright/test';
import { PDFDocument, PDFName, PDFDict, PDFHexString, PDFStream, degrees, rgb } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const marker = 'QA PRIVATE METADATA';
const visibleText = 'KEEP THIS DOCUMENT CONTENT';

async function fixture(page) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setTitle(marker + ' TITLE');
  doc.setAuthor(marker + ' AUTHOR');
  doc.setSubject(marker + ' SUBJECT');
  doc.setKeywords([marker]);
  doc.setCreator(marker + ' CREATOR');
  doc.setProducer(marker + ' PRODUCER');
  doc.setCreationDate(new Date('2024-01-02T03:04:05Z'));
  doc.setModificationDate(new Date('2025-02-03T04:05:06Z'));
  doc.context.lookup(doc.context.trailerInfo.Info).set(PDFName.of('Company'), PDFHexString.fromText(marker + ' CUSTOM'));
  doc.context.trailerInfo.ID = doc.context.obj([PDFHexString.fromText(marker + ' ID1'), PDFHexString.fromText(marker + ' ID2')]);
  const first = doc.addPage([360, 240]);
  const second = doc.addPage([240, 360]);
  second.setCropBox(10, 20, 220, 320);
  second.setRotation(degrees(90));
  first.drawText(visibleText, { x: 25, y: 180, size: 15 });
  second.drawRectangle({ x: 30, y: 40, width: 100, height: 150, color: rgb(.2, .5, .8) });
  const imageData = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 32; canvas.height = 32;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#369'; ctx.fillRect(0, 0, 32, 32);
    ctx.fillStyle = '#fc0'; ctx.fillRect(8, 8, 16, 16);
    return canvas.toDataURL('image/png');
  });
  const image = await doc.embedPng(imageData);
  first.drawImage(image, { x: 250, y: 30, width: 72, height: 72 });
  const field = doc.getForm().createTextField('keep-field');
  field.setText('KEEP FORM');
  field.addToPage(first, { x: 25, y: 50, width: 180, height: 25 });
  await doc.attach(Buffer.from('KEEP ATTACHMENT'), 'keep.txt', { mimeType: 'text/plain' });
  await doc.flush();
  const xmp = label => doc.context.register(doc.context.flateStream(
    Buffer.from('<metadata>' + marker + ' ' + label + '</metadata>'),
    { Type: 'Metadata', Subtype: 'XML' },
  ));
  doc.catalog.set(PDFName.of('Metadata'), xmp('CATALOG'));
  second.node.set(PDFName.of('Metadata'), xmp('PAGE'));
  doc.context.lookup(image.ref).dict.set(PDFName.of('Metadata'), xmp('IMAGE'));
  xmp('UNREFERENCED');
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

function metadataObjects(doc) {
  const result = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    const dict = object instanceof PDFStream ? object.dict : object;
    if (dict instanceof PDFDict && (dict.has(PDFName.of('Metadata')) ||
      dict.get(PDFName.of('Type'))?.toString() === '/Metadata')) result.push(object);
  }
  return result;
}

async function setupOracle(page) {
  for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const path = fileURLToPath(import.meta.resolve('pdfjs-dist/build/' + file));
    await page.route('**/__metadata-qa/' + file, route => route.fulfill({ path, contentType: 'text/javascript' }));
  }
}

async function inspect(page, bytes) {
  return page.evaluate(async encoded => {
    const pdfjs = await import('/__metadata-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/__metadata-qa/pdf.worker.min.mjs';
    const task = pdfjs.getDocument({
      data: Uint8Array.from(atob(encoded), c => c.charCodeAt(0)),
      cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/', iccUrl: '/pdfjs/iccs/',
      wasmUrl: '/pdfjs/wasm/', stopAtErrors: true,
    });
    try {
      const doc = await task.promise;
      const pages = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const sheet = await doc.getPage(i);
        const viewport = sheet.getViewport({ scale: 1 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        await sheet.render({ canvas, canvasContext: ctx, viewport, background: '#ffffff' }).promise;
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
        pages.push({ size: [viewport.width, viewport.height], rotation: sheet.rotate,
          text: (await sheet.getTextContent()).items.map(item => item.str || '').join(' '), hash });
        sheet.cleanup();
        canvas.width = canvas.height = 0;
      }
      const map = await doc.getAttachments();
      if (map !== null && !(map instanceof Map)) throw Error('Unexpected attachment API');
      const attachments = [];
      for (const [id, entry] of map ?? new Map()) {
        const payload = await doc.getAttachmentContent(id);
        attachments.push({ name: entry.rawFilename, content: new TextDecoder().decode(payload) });
      }
      return { pages, attachments };
    } finally { await task.destroy(); }
  }, bytes.toString('base64'));
}

test('metadata removal strips document properties and all XMP objects without changing content', async ({ page }) => {
  test.setTimeout(120_000);
  await setupOracle(page);
  await page.goto('/');
  const source = await fixture(page);
  const original = await PDFDocument.load(source, { updateMetadata: false });
  expect(original.getTitle()).toBe(marker + ' TITLE');
  expect(original.context.trailerInfo.ID).toBeDefined();
  expect(metadataObjects(original)).toHaveLength(7);
  const before = await inspect(page, source);
  expect(before.pages.map(p => p.size)).toEqual([[360, 240], [320, 220]]);
  expect(before.pages[0].text).toContain(visibleText);
  expect(before.attachments).toEqual([{ name: 'keep.txt', content: 'KEEP ATTACHMENT' }]);

  await page.locator('#tools').getByRole('button', { name: /^Rimuovi metadati/ }).click();
  const input = page.locator('input[type=file]');
  await input.setInputFiles({ name: 'metadata-fixture.pdf', mimeType: 'application/pdf', buffer: source });
  const list = page.locator('.metadata-list');
  await expect(list).toContainText(marker + ' TITLE');
  await expect(list).toContainText(marker + ' AUTHOR');
  await expect(list).toContainText('Altre proprietà');
  await expect(list).toContainText('Metadati XMP');
  await expect(list).toContainText('Identificatore documento');
  await page.locator('.metadata-main-action').click();
  await expect(page.getByRole('heading', { name: 'PDF senza metadati' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.metadata-error')).toHaveCount(0);
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.locator('.metadata-result').getByRole('button', { name: 'Scarica PDF' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('metadata-fixture-senza-metadati.pdf');
  expect(await download.failure()).toBeNull();
  const bytes = await readFile(await download.path());
  const cleaned = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(cleaned.context.trailerInfo.Info).toBeUndefined();
  expect(cleaned.context.trailerInfo.ID).toBeUndefined();
  expect(metadataObjects(cleaned)).toHaveLength(0);
  expect(cleaned.getForm().getTextField('keep-field').getText()).toBe('KEEP FORM');
  expect(await inspect(page, bytes)).toEqual(before);

  await input.setInputFiles({ name: 'cleaned.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByRole('heading', { name: 'Nessun metadato rilevato' })).toBeVisible();
  await expect(page.locator('.metadata-main-action')).toHaveCount(0);
  await expect(page.locator('.metadata-result')).toHaveCount(0);
  await expect(page.locator('.metadata-error')).toHaveCount(0);
});
