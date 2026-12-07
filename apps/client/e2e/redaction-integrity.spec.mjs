import { test, expect } from '@playwright/test';
import { PDFDocument, PDFName, PDFRawStream, degrees, rgb, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const secret = 'SECRET-REDACTION-QA';
const background = [51, 153, 204];

async function fixture() {
  const pdf = await PDFDocument.create();
  pdf.setTitle(secret);
  pdf.setAuthor(secret);
  pdf.setSubject(secret);
  await pdf.attach(Buffer.from(secret), 'secret.txt', { mimeType: 'text/plain' });
  pdf.catalog.set(PDFName.of('Metadata'), pdf.context.register(
    pdf.context.flateStream(Buffer.from('<metadata>' + secret + '</metadata>'), {
      Type: 'Metadata', Subtype: 'XML',
    }),
  ));
  const first = pdf.addPage([360, 240]);
  const rotated = pdf.addPage([200, 300]);
  rotated.setCropBox(20, 30, 160, 240);
  rotated.setRotation(degrees(90));
  const untouched = pdf.addPage([360, 240]);
  for (const sheet of [first, rotated, untouched]) {
    sheet.drawRectangle({ x: 0, y: 0, ...sheet.getSize(), color: rgb(.2, .6, .8) });
  }
  first.drawText(secret, { x: 120, y: 114, size: 10 });
  rotated.drawText(secret, { x: 70, y: 145, size: 5 });
  // An independently identifiable original image must not survive as a
  // separate object, even if its visible position is covered.
  const image = pdf.context.flateStream(new Uint8Array(7 * 9 * 3).fill(230), {
    Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB',
    Width: 7, Height: 9, BitsPerComponent: 8,
  });
  const imageName = PDFName.of('OriginalSecretImage');
  first.node.setXObject(imageName, pdf.context.register(image));
  first.pushOperators(pushGraphicsState(), concatTransformationMatrix(30, 0, 0, 30, 165, 135),
    drawObject(imageName), popGraphicsState());
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

async function installOracle(page) {
  for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const path = fileURLToPath(import.meta.resolve('pdfjs-dist/build/' + file));
    await page.route('**/__redaction-qa/' + file, route =>
      route.fulfill({ path, contentType: 'text/javascript' }));
  }
}

async function preview(page) {
  const frame = page.locator('.redact-canvas-frame');
  await expect(frame).toBeVisible();
  await expect(frame).not.toHaveClass(/is-disabled/);
  await expect(frame.locator('.crop-canvas-loading')).toHaveCount(0);
  await expect(frame.locator('.crop-canvas-error')).toHaveCount(0);
  await frame.scrollIntoViewIfNeeded();
  return frame;
}

async function draw(page, frame, from, to, count) {
  const box = await frame.boundingBox();
  expect(box.width).toBeGreaterThan(100);
  expect(box.height).toBeGreaterThan(100);
  await page.mouse.move(box.x + from[0] * box.width, box.y + from[1] * box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + to[0] * box.width, box.y + to[1] * box.height, { steps: 12 });
  await page.mouse.up();
  await expect(frame.locator('button.redact-area')).toHaveCount(count);
}

async function inspect(page, bytes) {
  return page.evaluate(async encoded => {
    const pdfjs = await import('/__redaction-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/__redaction-qa/pdf.worker.min.mjs';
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
        const viewport = sheet.getViewport({ scale: 2 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        await sheet.render({ canvas, canvasContext: context, viewport, background: '#ffffff' }).promise;
        const { width, height } = canvas;
        const pixels = context.getImageData(0, 0, width, height).data;
        const region = (left, top, right, bottom) => {
          const min = [255, 255, 255], max = [0, 0, 0];
          for (let y = Math.floor(top * height); y < Math.ceil(bottom * height); y++) {
            for (let x = Math.floor(left * width); x < Math.ceil(right * width); x++) {
              const offset = (y * width + x) * 4;
              for (let c = 0; c < 3; c++) {
                min[c] = Math.min(min[c], pixels[offset + c]);
                max[c] = Math.max(max[c], pixels[offset + c]);
              }
            }
          }
          return { min, max };
        };
        pages.push({
          size: [viewport.width / 2, viewport.height / 2],
          text: (await sheet.getTextContent()).items.map(item => item.str || '').join(' '),
          center: region(.26, .26, .74, .74),
          edge: region(0, 0, .15, .15),
          outside: region(.82, .82, .92, .92),
        });
        sheet.cleanup();
        canvas.width = canvas.height = 0;
      }
      const map = await doc.getAttachments();
      if (map !== null && !(map instanceof Map)) throw Error('Unexpected PDF.js attachment API');
      const attachments = [];
      for (const [id, entry] of map ?? new Map()) {
        const payload = await doc.getAttachmentContent(id);
        if (!(payload instanceof Uint8Array)) throw Error('Unreadable attachment payload');
        attachments.push({ name: entry.rawFilename, content: new TextDecoder().decode(payload) });
      }
      return { pages, attachments };
    } finally {
      await task.destroy();
    }
  }, bytes.toString('base64'));
}

function black(region) {
  expect(Math.max(...region.max)).toBeLessThanOrEqual(2);
}

function colored(region) {
  for (const [i, value] of background.entries()) {
    expect(Math.abs(region.min[i] - value)).toBeLessThanOrEqual(5);
    expect(Math.abs(region.max[i] - value)).toBeLessThanOrEqual(5);
  }
}

test('redaction permanently removes source content and preserves displayed page geometry', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const source = await fixture();
  await installOracle(page);
  await page.goto('/');
  const original = await inspect(page, source);
  expect(original.pages.map(p => p.size)).toEqual([[360, 240], [240, 160], [360, 240]]);
  expect(original.pages[0].text).toContain(secret);
  expect(original.pages[1].text).toContain(secret);
  expect(original.attachments).toEqual([{ name: 'secret.txt', content: secret }]);
  colored(original.pages[0].edge);
  colored(original.pages[2].center);

  await page.locator('#tools').getByRole('button', { name: /^Oscura PDF/ }).click();
  await page.locator('input[type=file]').setInputFiles({
    name: 'redaction-fixture.pdf', mimeType: 'application/pdf', buffer: source,
  });
  const exportButton = page.locator('.redact-export-topbar');
  let frame = await preview(page);
  await expect(exportButton).toBeDisabled();
  await draw(page, frame, [.25, .25], [.75, .75], 1);
  // Reverse drag to the page edge exercises clamping and pixel coverage.
  await draw(page, frame, [.20, .20], [-.01, -.01], 2);
  await page.getByRole('button', { name: 'Pagina successiva', exact: true }).click();
  frame = await preview(page);
  await draw(page, frame, [.75, .75], [.25, .25], 1);
  await expect(exportButton).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
  expect(download.suggestedFilename()).toBe('redaction-fixture-oscurato.pdf');
  expect(await download.failure()).toBeNull();
  const bytes = await readFile(await download.path());

  const result = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(result.getPageCount()).toBe(3);
  expect(result.getTitle()).not.toBe(secret);
  expect(result.getAuthor()).not.toBe(secret);
  expect(result.getSubject()).not.toBe(secret);
  for (const key of ['Names', 'Metadata', 'AcroForm']) {
    expect(result.catalog.has(PDFName.of(key))).toBe(false);
  }
  const objects = result.context.enumerateIndirectObjects().map(([, object]) => object);
  expect(objects.filter(object => object instanceof PDFRawStream &&
    object.dict.get(PDFName.of('Type'))?.toString() === '/EmbeddedFile')).toHaveLength(0);
  const images = objects
    .filter(object => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
  expect(images.length).toBeGreaterThanOrEqual(3);
  for (const image of images) {
    expect([image.dict.get(PDFName.of('Width'))?.toString(),
      image.dict.get(PDFName.of('Height'))?.toString()]).not.toEqual(['7', '9']);
  }

  const output = await inspect(page, bytes);
  expect(output.attachments).toEqual([]);
  expect(output.pages.map(p => p.size)).toEqual(original.pages.map(p => p.size));
  expect(output.pages.map(p => p.text)).toEqual(['', '', '']);
  black(output.pages[0].center);
  black(output.pages[0].edge);
  black(output.pages[1].center);
  colored(output.pages[1].edge);
  for (const sheet of output.pages) colored(sheet.outside);
  colored(output.pages[2].center);
  colored(output.pages[2].edge);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('redaction refuses an oversized page without exporting a partial document and recovers', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await installOracle(page);
  await page.goto('/');
  await page.locator('#tools').getByRole('button', { name: /^Oscura PDF/ }).click();
  const input = page.locator('input[type=file]');
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([360, 240]);
  first.drawRectangle({ x: 0, y: 0, width: 360, height: 240, color: rgb(.2, .6, .8) });
  // At the normal 2x export scale this second page exceeds the
  // 40 million pixel guard, without allocating a large fixture.
  pdf.addPage([4000, 4000]);
  const downloads = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));
  await input.setInputFiles({
    name: 'oversized.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  const button = page.locator('.redact-export-topbar');
  await draw(page, await preview(page), [.25, .25], [.75, .75], 1);
  await button.click();
  await expect(page.getByRole('alert')).toContainText(/pagina 2.*troppo grande/i);
  await expect(button).toBeEnabled();
  expect(downloads).toEqual([]);

  const valid = await PDFDocument.create();
  valid.addPage([360, 240]).drawRectangle({
    x: 0, y: 0, width: 360, height: 240, color: rgb(.2, .6, .8),
  });
  await input.setInputFiles({
    name: 'recovery.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await valid.save()),
  });
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(button).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Sostituisci PDF', exact: true })).toBeEnabled();
  const frame = await preview(page);
  await expect(frame.locator('button.redact-area')).toHaveCount(0);
  await draw(page, frame, [.25, .25], [.75, .75], 1);
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(await download.failure()).toBeNull();
  expect(downloads).toEqual(['recovery-oscurato.pdf']);
  const output = await inspect(page, await readFile(await download.path()));
  expect(output.pages.map(p => p.size)).toEqual([[360, 240]]);
  expect(output.pages[0].text).toBe('');
  black(output.pages[0].center);
  colored(output.pages[0].outside);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
