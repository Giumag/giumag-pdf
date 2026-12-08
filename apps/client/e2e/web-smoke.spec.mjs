import { test, expect } from '@playwright/test';
import { PDFDocument, PDFName, PDFRawStream, degrees, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } from 'pdf-lib';
import { readFile } from 'node:fs/promises';

const origin = 'http://127.0.0.1:4173';
const names = [
  'Unisci PDF', 'Dividi PDF', 'Organizza pagine', 'Ritaglia PDF',
  'Comprimi PDF', 'Immagini in PDF', 'PDF in immagini', 'Filigrana',
  'Numeri di pagina', 'Moduli PDF', 'Proteggi PDF', 'Sblocca PDF',
  'OCR PDF', 'Oscura PDF', 'Rimuovi metadati', 'Confronta PDF',
  'Firma visiva', 'Ripara PDF',
];

async function syntheticPdf(name, widths) {
  const pdf = await PDFDocument.create();
  for (const width of widths) pdf.addPage([width, 500]);
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
}

async function openMerge(page) {
  await page.locator('#tools').getByRole('button', { name: /^Unisci PDF/ }).click();
  await expect(page.getByRole('heading', { name: 'Unisci i tuoi PDF' })).toBeVisible();
}

async function mergeAndVerify(page) {
  const first = await syntheticPdf('first.pdf', [300, 310]);
  const second = await syntheticPdf('second.pdf', [400]);
  await page.locator('input[type=file]').setInputFiles([first, second]);
  const reorder = page.getByRole('button', { name: 'Sposta second.pdf prima', exact: true });
  await expect(reorder).toBeEnabled();
  await reorder.click();
  const merge = page.getByRole('button', { name: 'Unisci PDF', exact: true });
  await expect(merge).toBeEnabled();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    merge.click(),
  ]);
  expect(download.suggestedFilename()).toBe('second-unito.pdf');
  expect(await download.failure()).toBeNull();
  const result = await PDFDocument.load(await readFile(await download.path()));
  expect(result.getPageCount()).toBe(3);
  expect(result.getPages().map(p => p.getWidth())).toEqual([400, 300, 310]);
  await expect(page.getByRole('status')).toContainText('uniti ed esportati localmente');
}

test('home exposes all 18 tools and search works', async ({ page }) => {
  await page.goto('/');
  const tools = page.locator('#tools');
  await expect(tools.getByRole('button')).toHaveCount(names.length);
  for (const name of names) {
    await expect(tools.getByRole('button', { name: new RegExp('^' + name) })).toBeVisible();
  }
  const search = page.getByRole('searchbox', { name: 'Cerca uno strumento' });
  await search.fill('filigrana');
  await expect(tools.getByRole('button')).toHaveCount(1);
  await search.fill('zzzz-no-such-tool');
  await expect(tools.getByRole('button')).toHaveCount(0);
  await expect(page.getByText('Nessuno strumento trovato')).toBeVisible();
  await search.clear();
  await expect(tools.getByRole('button')).toHaveCount(names.length);
});

test('rejects invalid PDF and merges valid documents locally in selected order', async ({ page, context }) => {
  const forbidden = [];
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  // Disable SW in this context so it cannot hide requests from interception.
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (/^https?:$/.test(url.protocol) &&
        (url.origin !== origin || !['GET', 'HEAD'].includes(req.method()) || req.postData() !== null)) {
      forbidden.push(req.method() + ' ' + url.origin + url.pathname);
      await route.abort();
      return;
    }
    await route.continue();
  });
  page.on('websocket', socket => forbidden.push('WebSocket ' + new URL(socket.url()).origin));
  await page.goto('/');
  await openMerge(page);
  await page.locator('input[type=file]').setInputFiles({
    name: 'invalid.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a PDF'),
  });
  await expect(page.getByRole('alert')).toContainText('non è un documento PDF valido');
  await mergeAndVerify(page);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(forbidden).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test.describe('installed service worker', () => {
  test.use({ serviceWorkers: 'allow' });

  test('reloads and merges fresh PDFs without network', async ({ page, context }) => {
    await page.goto('/');
    // A controlling worker can still be in the activating state.
    await page.waitForFunction(
      () => navigator.serviceWorker.controller?.state === 'activated',
      undefined, { timeout: 45_000 },
    );
    const registration = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return reg.active?.state;
    });
    expect(registration).toBe('activated');
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('heading', { name: /Lavora con i PDF/ })).toBeVisible();
    await openMerge(page);
    await mergeAndVerify(page);
  });
});

test('compression differentiates all presets on an RGB Flate image', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Flate compression regression');
  const sheet = pdf.addPage([600, 700]);
  const width = 560, height = 560;
  const pixels = new Uint8Array(width * height * 3);
  let seed = 123456789;
  for (let i = 0; i < pixels.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels[i] = (seed >>> 24);
  }
  const stream = pdf.context.flateStream(pixels, {
    Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB',
    Width: width, Height: height, BitsPerComponent: 8,
  });
  // Cover the one-element filter array used in ReportLab PDFs.
  stream.dict.set(PDFName.of('Filter'), pdf.context.obj(['FlateDecode']));
  const name = PDFName.of('FixtureImage');
  sheet.node.setXObject(name, pdf.context.register(stream));
  sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(560, 0, 0, 560, 20, 20),
    drawObject(name), popGraphicsState());
  sheet.drawText('Selectable regression text', { x: 20, y: 650 });
  const source = Buffer.from(await pdf.save({ useObjectStreams: false }));
  await page.goto('/');
  await page.locator('#tools').getByRole('button', { name: /^Comprimi PDF/ }).click();
  await page.locator('input[type=file]').setInputFiles({
    name: 'flate-regression.pdf', mimeType: 'application/pdf', buffer: source,
  });
  const sizes = [];
  for (const [label, expectedFilter] of [
    ['Qualità migliore', '/FlateDecode'],
    ['Equilibrata', '/DCTDecode'],
    ['File più piccolo', '/DCTDecode'],
  ]) {
    await page.getByRole('radio', { name: new RegExp(label) }).click();
    await page.locator('.compress-main-action').click();
    const downloadButton = page.getByRole('button', { name: 'Scarica PDF', exact: true });
    await expect(downloadButton).toBeEnabled({ timeout: 45_000 });
    const [download] = await Promise.all([page.waitForEvent('download'), downloadButton.click()]);
    expect(await download.failure()).toBeNull();
    const bytes = await readFile(await download.path());
    sizes.push(bytes.byteLength);
    const result = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(result.getPageCount()).toBe(1);
    expect(result.getPage(0).getSize()).toEqual({ width: 600, height: 700 });
    expect(result.getTitle()).toBe('Flate compression regression');
    const images = result.context.enumerateIndirectObjects()
      .map(([, object]) => object)
      .filter(object => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
    expect(images).toHaveLength(1);
    expect(images[0].dict.get(PDFName.of('Filter'))?.toString()).toContain(expectedFilter);
    await expect(page.getByRole('alert')).toHaveCount(0);
  }
  expect(sizes[0]).toBeLessThanOrEqual(source.byteLength);
  expect(sizes[1]).toBeLessThan(sizes[0] * 0.8);
  expect(sizes[2]).toBeLessThan(sizes[1]);
});

test('compression preserves resolution and ICC profile on elongated notes', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.setTitle('ICC long notes regression');
  const width = 300, height = 1800;
  const sheet = pdf.addPage([width, height]);
  const profileBytes = Buffer.from('AAACTGxjbXMEQAAAbW50clJHQiBYWVogB+oADAABAA0ADwA7YWNzcEFQUEwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1sY21zAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAALZGVzYwAAAQgAAAA2Y3BydAAAAUAAAABMd3RwdAAAAYwAAAAUY2hhZAAAAaAAAAAsclhZWgAAAcwAAAAUYlhZWgAAAeAAAAAUZ1hZWgAAAfQAAAAUclRSQwAAAggAAAAgZ1RSQwAAAggAAAAgYlRSQwAAAggAAAAgY2hybQAAAigAAAAkbWx1YwAAAAAAAAABAAAADGVuVVMAAAAaAAAAHABzAFIARwBCACAAYgB1AGkAbAB0AC0AaQBuAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAADAAAAAcAE4AbwAgAGMAbwBwAHkAcgBpAGcAaAB0ACwAIAB1AHMAZQAgAGYAcgBlAGUAbAB5WFlaIAAAAAAAAPbWAAEAAAAA0y1zZjMyAAAAAAABDEIAAAXe///zJQAAB5MAAP2Q///7of///aIAAAPcAADAblhZWiAAAAAAAABvoAAAOPUAAAOQWFlaIAAAAAAAACSfAAAPhAAAtsNYWVogAAAAAAAAYpcAALeHAAAY2XBhcmEAAAAAAAMAAAACZmYAAPKnAAANWQAAE9AAAApbY2hybQAAAAAAAwAAAACj1wAAVHsAAEzNAACZmgAAJmYAAA9c', 'base64');
  const profile = pdf.context.register(pdf.context.flateStream(profileBytes, { N: 3, Alternate: 'DeviceRGB' }));
  const pixels = new Uint8Array(width * height * 3);
  let seed = 123456789;
  for (let i = 0; i < pixels.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels[i] = (i % 90 < 9 ? 224 : 24) + (seed >>> 28);
  }
  const stream = pdf.context.flateStream(pixels, {
    Type: 'XObject', Subtype: 'Image', ColorSpace: ['ICCBased', profile],
    Width: width, Height: height, BitsPerComponent: 8,
  });
  const name = PDFName.of('FixtureImage');
  sheet.node.setXObject(name, pdf.context.register(stream));
  sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(width, 0, 0, height, 0, 0),
    drawObject(name), popGraphicsState());
  const source = Buffer.from(await pdf.save({ useObjectStreams: false }));
  await page.goto('/');
  await page.locator('#tools').getByRole('button', { name: /^Comprimi PDF/ }).click();
  await page.locator('input[type=file]').setInputFiles({
    name: 'icc-long-notes.pdf', mimeType: 'application/pdf', buffer: source,
  });
  const sizes = [];
  for (const label of ['Qualità migliore', 'Equilibrata', 'File più piccolo']) {
    await page.getByRole('radio', { name: new RegExp(label) }).click();
    await page.locator('.compress-main-action').click();
    const button = page.getByRole('button', { name: 'Scarica PDF', exact: true });
    await expect(button).toBeEnabled({ timeout: 45_000 });
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    const bytes = await readFile(await download.path());
    sizes.push(bytes.byteLength);
    const result = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(result.getTitle()).toBe('ICC long notes regression');
    expect(result.getPage(0).getSize()).toEqual({ width, height });
    const image = result.context.enumerateIndirectObjects()
      .map(([, object]) => object)
      .find(object => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
    expect(image).toBeDefined();
    expect(image.dict.lookup(PDFName.of('Width')).asNumber()).toBe(width);
    expect(image.dict.lookup(PDFName.of('Height')).asNumber()).toBe(height);
    const space = image.dict.lookup(PDFName.of('ColorSpace'));
    expect(space.lookup(0).toString()).toBe('/ICCBased');
    const icc = space.lookup(1);
    expect(icc.dict.lookup(PDFName.of('N')).asNumber()).toBe(3);
    await expect(page.getByRole('alert')).toHaveCount(0);
  }
  expect(sizes[0]).toBeLessThanOrEqual(source.byteLength);
  expect(sizes[1]).toBeLessThan(sizes[0]);
  expect(sizes[2]).toBeLessThan(sizes[1]);
});

test('compression handles native JPEG photographs without rasterizing pages', async ({ page }) => {
  await page.goto('/');
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 2200; canvas.height = 1400;
    const ctx = canvas.getContext('2d');
    const data = ctx.createImageData(canvas.width, canvas.height);
    let seed = 123456789;
    for (let i = 0; i < data.data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const x = (i / 4) % canvas.width, y = Math.floor(i / 4 / canvas.width);
      data.data[i] = (x + (seed >>> 25)) % 256;
      data.data[i + 1] = (y + (seed >>> 24)) % 256;
      data.data[i + 2] = seed >>> 24;
      data.data[i + 3] = 255;
    }
    ctx.putImageData(data, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.98).split(',')[1];
  });
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([600, 500]);
  const embedded = await pdf.embedJpg(Buffer.from(jpeg, 'base64'));
  sheet.drawImage(embedded, { x: 20, y: 20, width: 560, height: 356 });
  sheet.drawText('Native text and vector elements', { x: 20, y: 450 });
  sheet.drawRectangle({ x: 20, y: 400, width: 40, height: 20 });
  const source = Buffer.from(await pdf.save());
  await page.locator('#tools').getByRole('button', { name: /^Comprimi PDF/ }).click();
  await page.locator('input[type=file]').setInputFiles({
    name: 'jpeg-regression.pdf', mimeType: 'application/pdf', buffer: source,
  });
  const sizes = [];
  for (const [label, expectedWidth] of [
    ['Qualità migliore', 2200], ['Equilibrata', 1800], ['File più piccolo', 1200],
  ]) {
    await page.getByRole('radio', { name: new RegExp(label) }).click();
    await page.locator('.compress-main-action').click();
    // A JPEG PDF created with object streams can already be lossless-optimal.
    // The UI intentionally labels that case "Scarica originale".
    const button = page.getByRole('button', { name: label === 'Qualità migliore'
      ? /^(Scarica PDF|Scarica originale)$/ : 'Scarica PDF' });
    const error = page.getByRole('alert');
    await expect(button.or(error).first(), 'Result or explicit error for ' + label)
      .toBeVisible({ timeout: 45_000 });
    expect(await error.allTextContents(), 'Compression error for ' + label).toEqual([]);
    await expect(button).toBeEnabled();
    console.log('JPEG preset ready:', label, await button.innerText());
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    expect(await download.failure()).toBeNull();
    const bytes = await readFile(await download.path());
    sizes.push(bytes.byteLength);
    const result = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(result.getPageCount()).toBe(1);
    expect(result.getPage(0).getSize()).toEqual({ width: 600, height: 500 });
    expect(result.getPage(0).node.Resources()?.lookup(PDFName.of('Font'))).toBeDefined();
    const images = result.context.enumerateIndirectObjects()
      .map(([, object]) => object)
      .filter(object => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
    expect(images).toHaveLength(1);
    expect(images[0].dict.lookup(PDFName.of('Width')).asNumber()).toBe(expectedWidth);
    expect(images[0].dict.get(PDFName.of('Filter'))?.toString()).toContain('/DCTDecode');
    await expect(page.getByRole('alert')).toHaveCount(0);
  }
  expect(sizes[0]).toBeLessThanOrEqual(source.byteLength);
  expect(sizes[1]).toBeLessThan(sizes[0]);
  expect(sizes[2]).toBeLessThan(sizes[1]);
});

test('compression visual fallback requires consent and preserves visible page geometry', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([320, 420]);
  sheet.setCropBox(10, 20, 300, 380);
  sheet.setRotation(degrees(90));
  const width = 1100, height = 1100;
  const pixels = new Uint8Array(width * height * 3);
  let seed = 123456789;
  for (let i = 0; i < pixels.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels[i] = seed >>> 24;
  }
  const stream = pdf.context.flateStream(pixels, {
    Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB',
    Width: width, Height: height, BitsPerComponent: 8,
  });
  const imageName = PDFName.of('FixtureImage');
  sheet.node.setXObject(imageName, pdf.context.register(stream));
  sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(300, 0, 0, 300, 10, 30),
    drawObject(imageName), popGraphicsState());
  sheet.drawText('Native text', { x: 25, y: 370 });
  const long = pdf.addPage([200, 1900]);
  long.drawText('Start of long page', { x: 20, y: 1850, size: 12 });
  long.drawText('End of long page', { x: 20, y: 20, size: 12 });
  const source = Buffer.from(await pdf.save());
  await page.goto('/');
  await page.locator('#tools').getByRole('button', { name: /^Comprimi PDF/ }).click();
  await page.locator('input[type=file]').setInputFiles({
    name: 'visual-fixture.pdf', mimeType: 'application/pdf', buffer: source,
  });
  const action = page.getByRole('button', { name: 'Crea copia visiva', exact: true });
  await expect(action).toBeDisabled();
  await page.getByRole('checkbox', { name: /Accetto di creare una copia/ }).check();
  await expect(action).toBeEnabled();
  await action.click();
  const downloadButton = page.getByRole('button', { name: 'Scarica copia visiva', exact: true });
  const error = page.getByRole('alert');
  await expect(downloadButton.or(error).first()).toBeVisible({ timeout: 45_000 });
  expect(await error.allTextContents()).toEqual([]);
  const [download] = await Promise.all([page.waitForEvent('download'), downloadButton.click()]);
  expect(download.suggestedFilename()).toBe('visual-fixture-copia-visiva.pdf');
  const bytes = await readFile(await download.path());
  expect(bytes.byteLength).toBeLessThan(source.byteLength);
  const result = await PDFDocument.load(bytes);
  expect(result.getPageCount()).toBe(2);
  expect(result.getPage(0).getSize()).toEqual({ width: 380, height: 300 });
  expect(result.getPage(1).getSize()).toEqual({ width: 200, height: 1900 });
  for (const sheet of result.getPages()) {
    const fonts = sheet.node.Resources()?.lookup(PDFName.of('Font'));
    expect(fonts?.keys().length ?? 0).toBe(0);
  }
  const images = result.context.enumerateIndirectObjects().map(([, object]) => object)
    .filter(object => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
  expect(images.length).toBeGreaterThanOrEqual(3);
});

test('compression visual fallback does not offer a larger copy of an optimized PDF', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([300, 400]);
  sheet.drawText('Small vector PDF');
  const source = Buffer.from(await pdf.save());
  await page.goto('/');
  await page.locator('#tools').getByRole('button', { name: /^Comprimi PDF/ }).click();
  await page.locator('input[type=file]').setInputFiles({
    name: 'small.pdf', mimeType: 'application/pdf', buffer: source,
  });
  await page.getByRole('checkbox', { name: /Accetto di creare una copia/ }).check();
  await page.getByRole('button', { name: 'Crea copia visiva', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('non offre un vantaggio', { timeout: 45_000 });
  await expect(page.getByRole('button', { name: 'Scarica copia visiva', exact: true })).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('closing a workspace releases staged and late PDF.js documents', async ({ page }) => {
  await page.addInitScript(() => {
    const qa = { active: 0, created: 0, waiting: false, release: null };
    window.__documentLifecycleQA = qa;
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        this.tracked = String(url).includes('pdf.worker.min');
        if (this.tracked) { qa.created++; qa.active++; }
      }
      terminate() {
        if (this.tracked) { this.tracked = false; qa.active--; }
        return super.terminate();
      }
    };
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === 'delayed.pdf') {
        qa.waiting = true;
        await new Promise(resolve => { qa.release = resolve; });
        qa.waiting = false;
      }
      return read.call(this);
    };
  });
  const state = () => page.evaluate(() => {
    const {active,created,waiting} = window.__documentLifecycleQA;
    return {active,created,waiting};
  });
  await page.goto('/');
  await openMerge(page);
  await page.locator('input[type=file]').setInputFiles([
    await syntheticPdf('first.pdf',[300]),
    await syntheticPdf('delayed.pdf',[400]),
  ]);
  await expect.poll(state).toMatchObject({active:1,created:1,waiting:true});
  await page.getByRole('button',{name:'Torna alla home di Giumag PDF'}).click();
  await expect.poll(state).toMatchObject({active:0,waiting:true});
  await page.evaluate(() => window.__documentLifecycleQA.release());
  await expect.poll(state).toMatchObject({active:0,created:2,waiting:false});
  await page.locator('#tools').getByRole('button',{name:/^PDF in immagini/}).click();
  await page.locator('input[type=file]').setInputFiles(await syntheticPdf('delayed.pdf',[300]));
  await expect.poll(state).toMatchObject({active:0,waiting:true});
  await page.getByRole('button',{name:'Torna alla home',exact:true}).click();
  await page.evaluate(() => window.__documentLifecycleQA.release());
  await expect.poll(state).toMatchObject({active:0,created:3,waiting:false});
  await openMerge(page);
  await mergeAndVerify(page);
});
