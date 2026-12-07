import { test, expect } from '@playwright/test';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

async function fixture(ids) {
  const doc = await PDFDocument.create();
  for (const id of ids) {
    const sheet = doc.addPage([300 + 20 * id, 240 + 10 * id]);
    sheet.drawText('PAGE ID ' + id, { x: 40, y: 170, size: 20 });
    sheet.drawRectangle({ x: 40, y: 40, width: 90, height: 45, color: rgb(.1 * id, .4, .7) });
    if (id === 3) {
      sheet.setCropBox(10, 20, 320, 230);
      sheet.setRotation(degrees(90));
    }
  }
  return Buffer.from(await doc.save());
}

async function setupOracle(page) {
  for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const path = fileURLToPath(import.meta.resolve('pdfjs-dist/build/' + file));
    await page.route('**/__pages-qa/' + file, route => route.fulfill({ path, contentType: 'text/javascript' }));
  }
  await page.goto('/');
}

async function inspect(page, bytes, extraRotations = {}) {
  return page.evaluate(async ({ encoded, extraRotations }) => {
    const pdfjs = await import('/__pages-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/__pages-qa/pdf.worker.min.mjs';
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
        const rotation = (sheet.rotate + (extraRotations[i] || 0)) % 360;
        const viewport = sheet.getViewport({ scale: 1, rotation });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        await sheet.render({ canvas, canvasContext: ctx, viewport, background: '#ffffff' }).promise;
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', pixels)));
        pages.push({ size: [viewport.width, viewport.height], rotation,
          text: (await sheet.getTextContent()).items.map(item => item.str || '').join(' '), hash });
        sheet.cleanup();
        canvas.width = canvas.height = 0;
      }
      return pages;
    } finally { await task.destroy(); }
  }, { encoded: bytes.toString('base64'), extraRotations });
}

function upload(name, buffer) { return { name, mimeType: 'application/pdf', buffer }; }

async function download(page, button, filename) {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(file.suggestedFilename()).toBe(filename);
  expect(await file.failure()).toBeNull();
  return readFile(await file.path());
}

test('page operations merge preserves rendered pages in the chosen document order', async ({ page }) => {
  await setupOracle(page);
  const a = await fixture([1, 2]);
  const b = await fixture([3, 4]);
  const c = await fixture([5]);
  const before = [...await inspect(page, b), ...await inspect(page, a)];
  await page.locator('#tools').getByRole('button', { name: /^Unisci PDF/ }).click();
  await page.locator('input[type=file]').setInputFiles([upload('a.pdf', a), upload('b.pdf', b), upload('c.pdf', c)]);
  await page.getByRole('button', { name: 'Rimuovi c.pdf', exact: true }).click();
  await page.getByRole('button', { name: 'Sposta b.pdf prima', exact: true }).click();
  const output = await download(page, page.getByRole('button', { name: 'Unisci PDF', exact: true }), 'b-unito.pdf');
  expect(await inspect(page, output)).toEqual(before);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('page operations split validates ranges and exports correct pages in both modes', async ({ page }) => {
  test.setTimeout(120_000);
  await setupOracle(page);
  const bytes = await fixture([1, 2, 3, 4]);
  const original = await inspect(page, bytes);
  await page.locator('#tools').getByRole('button', { name: /^Dividi PDF/ }).click();
  await page.locator('input[type=file]').setInputFiles(upload('source.pdf', bytes));
  const ranges = page.locator('#split-ranges');
  const all = page.getByRole('button', { name: 'Dividi PDF', exact: true });
  for (const invalid of ['', '0', '4-2', '5', '1,,3', 'abc']) {
    await ranges.fill(invalid);
    await expect(ranges).toHaveAttribute('aria-invalid', 'true');
    await expect(all).toBeDisabled();
    await expect(page.locator('.split-output-card')).toHaveCount(0);
  }
  await ranges.fill('3-4, 1, 2-3');
  await expect(ranges).toHaveAttribute('aria-invalid', 'false');
  await expect(all).toBeEnabled();
  const parts = page.locator('.split-output-download');
  await expect(parts).toHaveCount(3);
  const expected = [
    ['source-parte-01-pagine-3-4.pdf', [original[2], original[3]]],
    ['source-parte-02-pagina-1.pdf', [original[0]]],
    ['source-parte-03-pagine-2-3.pdf', [original[1], original[2]]],
  ];
  for (const [i, [name, pages]] of expected.entries()) {
    expect(await inspect(page, await download(page, parts.nth(i), name))).toEqual(pages);
  }
  await page.getByRole('button', { name: /^Separare ogni pagina/ }).click();
  await expect(parts).toHaveCount(4);
  for (const [i, sheet] of original.entries()) {
    const name = 'source-pagina-' + String(i+1).padStart(2, '0') + '.pdf';
    expect(await inspect(page, await download(page, parts.nth(i), name))).toEqual([sheet]);
  }
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('page operations organize supports reorder rotation extraction removal and history', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await setupOracle(page);
  const bytes = await fixture([1, 2, 3, 4]);
  const original = await inspect(page, bytes);
  const rotated = (await inspect(page, bytes, { 3: 90 }))[2];
  await page.locator('#tools').getByRole('button', { name: /^Organizza pagine/ }).click();
  await page.locator('input[type=file]').setInputFiles(upload('source.pdf', bytes));
  const thumbs = page.locator('.thumbnail-list button.thumbnail');
  await expect(thumbs).toHaveCount(4);
  const earlier = page.getByRole('button', { name: 'Sposta prima le pagine selezionate' });
  const remove = page.getByRole('button', { name: 'Rimuovi le pagine selezionate' });
  const undo = page.getByRole('button', { name: 'Annulla ultima modifica' });
  const redo = page.getByRole('button', { name: 'Ripeti ultima modifica' });
  await thumbs.nth(2).click();
  await earlier.click();
  await earlier.click();
  await expect(earlier).toBeDisabled();
  await page.getByRole('button', { name: 'Ruota le pagine selezionate' }).click();
  await thumbs.nth(2).click();
  await remove.click();
  await expect(thumbs).toHaveCount(3);
  await undo.click();
  await expect(thumbs).toHaveCount(4);
  await redo.click();
  await expect(thumbs).toHaveCount(3);
  await thumbs.nth(0).click();
  await thumbs.nth(2).click({ modifiers: ['Shift'] });
  await expect(remove).toBeDisabled();
  await thumbs.nth(0).click();
  await thumbs.nth(1).click({ modifiers: ['Shift'] });
  const extracted = await download(page, page.getByRole('button', { name: 'Estrai le pagine selezionate' }), 'source-pagine.pdf');
  expect(await inspect(page, extracted)).toEqual([rotated, original[0]]);
  const output = await download(page, page.getByRole('button', { name: 'Esporta PDF' }), 'source-organizzato.pdf');
  expect(await inspect(page, output)).toEqual([rotated, original[0], original[3]]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('page operations organize ignores superseded loads and releases abandoned documents', async ({page}) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const qa = { active: 0, created: 0, waiting: false, release: null };
    window.__organizeLifecycleQA = qa;
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        this.tracked = String(url).includes('pdf.worker.min');
        if (this.tracked) { qa.active++; qa.created++; }
      }
      terminate() {
        if (this.tracked) { this.tracked = false; qa.active--; }
        return super.terminate();
      }
    };
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name.startsWith('delayed-')) {
        qa.waiting = true;
        await new Promise(resolve => { qa.release = resolve; });
        qa.waiting = false;
      }
      return read.call(this);
    };
  });
  const state = () => page.evaluate(() => {
    const {active,created,waiting} = window.__organizeLifecycleQA;
    return {active,created,waiting};
  });
  const release = () => page.evaluate(() => window.__organizeLifecycleQA.release());
  await page.goto('/');
  const input = page.locator('input[type=file]');
  const tools = page.locator('#tools');
  const brand = page.getByRole('button', {name:'Torna alla home di Giumag PDF', exact:true});
  const first = await fixture([1,2]), second = await fixture([3,4,5]);
  await input.setInputFiles(upload('delayed-home.pdf', first));
  await expect.poll(state).toMatchObject({waiting:true,created:0});
  await tools.getByRole('button', {name:/^Unisci PDF/}).click();
  await expect(page.getByRole('heading', {name:'Unisci i tuoi PDF'})).toBeVisible();
  await release();
  await expect.poll(state).toMatchObject({waiting:false,active:0,created:1});
  await expect(page.getByRole('heading', {name:'Unisci i tuoi PDF'})).toBeVisible();
  await brand.click();

  await input.setInputFiles(upload('first.pdf', first));
  await expect(page.locator('.thumbnail-list button.thumbnail')).toHaveCount(2);
  await input.setInputFiles(upload('delayed-replacement.pdf', first));
  await expect.poll(state).toMatchObject({waiting:true,active:1,created:2});
  await brand.click();
  await expect(tools).toBeVisible();
  await expect.poll(state).toMatchObject({active:0,waiting:true});
  await input.setInputFiles(upload('second.pdf', second));
  await expect(page.locator('.thumbnail-list button.thumbnail')).toHaveCount(3);
  await release();
  await expect.poll(state).toMatchObject({waiting:false,active:1,created:4});
  await expect(page.locator('.document-title strong')).toHaveText('second.pdf');
  await expect(page.locator('.thumbnail-list button.thumbnail')).toHaveCount(3);
  await brand.click();
  await expect.poll(state).toMatchObject({active:0});
});
