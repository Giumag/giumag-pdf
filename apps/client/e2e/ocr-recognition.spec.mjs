import { test, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const origin = 'http://127.0.0.1:4173';
const italian = ['IL DOCUMENTO CONTIENE TESTO', 'LA PAGINA RESTA LEGGIBILE'];
const english = ['THE DOCUMENT CONTAINS TEXT', 'THE PAGE REMAINS READABLE'];
const cases = [
  { id: 'ita', language: /^Italiano Documenti/, sheets: [italian] },
  { id: 'eng', language: /^Inglese Documenti/, sheets: [english] },
  { id: 'mixed', language: /^Italiano \+ inglese Documenti/, sheets: [italian, english, []] },
];

async function scannedPdf(page, sheets) {
  const scans = await page.evaluate(linesByPage => linesByPage.map(lines => {
    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 600;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000';
    ctx.font = 'bold 42px Arial, sans-serif';
    for (const [i, line] of lines.entries()) ctx.fillText(line, 72, 180 + i * 100);
    return canvas.toDataURL('image/png');
  }), sheets);
  const pdf = await PDFDocument.create();
  for (const scan of scans) {
    const image = await pdf.embedPng(scan);
    pdf.addPage([540, 300]).drawImage(image, { x: 0, y: 0, width: 540, height: 300 });
  }
  return Buffer.from(await pdf.save());
}

async function setupOracle(page) {
  for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const path = fileURLToPath(import.meta.resolve('pdfjs-dist/build/' + file));
    await page.route('**/__ocr-qa/' + file, route => route.fulfill({ path, contentType: 'text/javascript' }));
  }
}

async function compare(page, source, output) {
  return page.evaluate(async ({ before, after }) => {
    const pdfjs = await import('/__ocr-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/__ocr-qa/pdf.worker.min.mjs';
    const load = encoded => pdfjs.getDocument({
      data: Uint8Array.from(atob(encoded), c => c.charCodeAt(0)),
      cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/', iccUrl: '/pdfjs/iccs/',
      wasmUrl: '/pdfjs/wasm/', stopAtErrors: true,
    });
    const first = load(before), second = load(after);
    const render = async sheet => {
      const viewport = sheet.getViewport({ scale: 1 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
      await sheet.render({ canvas, canvasContext: ctx, viewport, background: '#ffffff' }).promise;
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const size = [viewport.width, viewport.height];
      const text = (await sheet.getTextContent()).items.map(item => item.str || '').join(' ');
      canvas.width = canvas.height = 0;
      sheet.cleanup();
      return { size, text, pixels };
    };
    try {
      const [a, b] = await Promise.all([first.promise, second.promise]);
      if (a.numPages !== b.numPages) throw Error('Page count changed');
      const pages = [];
      for (let i = 1; i <= a.numPages; i++) {
        const original = await render(await a.getPage(i));
        const result = await render(await b.getPage(i));
        if (original.pixels.length !== result.pixels.length) throw Error('Page geometry changed');
        let error = 0;
        for (let k = 0; k < original.pixels.length; k += 4) {
          for (let c = 0; c < 3; c++) error += Math.abs(original.pixels[k+c] - result.pixels[k+c]);
        }
        pages.push({ original: original.text, recognized: result.text, size: result.size,
          mae: error / (original.pixels.length / 4 * 3) });
      }
      return pages;
    } finally { await Promise.allSettled([first.destroy(), second.destroy()]); }
  }, { before: source.toString('base64'), after: output.toString('base64') });
}

for (const fixture of cases) {
  test('ocr local recognition and searchable output: ' + fixture.id, async ({ page, context }) => {
    test.setTimeout(180_000);
    const unexpected = [];
    // Prevent external fetches and document uploads observed by Playwright.
    await context.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (['blob:', 'data:'].includes(url.protocol)) return route.continue();
      if (url.origin !== origin || !['GET', 'HEAD'].includes(request.method())) {
        unexpected.push(request.method() + ' ' + request.url());
        return route.abort();
      }
      return route.continue();
    });
    await setupOracle(page);
    await page.goto('/');
    const source = await scannedPdf(page, fixture.sheets);
    await page.locator('#tools').getByRole('button', { name: /^OCR PDF/ }).click();
    await page.locator('input[type=file]').setInputFiles({
      name: fixture.id + '-scan.pdf', mimeType: 'application/pdf', buffer: source,
    });
    const language = page.getByRole('button', { name: fixture.language });
    await language.click();
    await expect(language).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.ocr-action-card').getByRole('button', { name: 'Avvia OCR' }).click();
    await expect(page.getByRole('heading', { name: 'PDF ricercabile pronto' })).toBeVisible({ timeout: 150_000 });
    await expect(page.getByRole('alert')).toHaveCount(0);
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.locator('.ocr-result-card').getByRole('button', { name: 'Scarica PDF' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(fixture.id + '-scan-ocr.pdf');
    expect(await download.failure()).toBeNull();
    const output = await readFile(await download.path());
    const pages = await compare(page, source, output);
    expect(pages).toHaveLength(fixture.sheets.length);
    for (const [i, sheet] of pages.entries()) {
      expect(sheet.original.trim()).toBe('');
      expect(sheet.size).toEqual([540, 300]);
      const normalized = sheet.recognized.replace(/\s+/g, ' ').trim().toUpperCase();
      expect(normalized).toBe(fixture.sheets[i].join(' '));
      expect(sheet.mae).toBeLessThan(6);
    }
    expect(unexpected).toEqual([]);
  });
}

test('ocr cancels stalled recognition and PDF building, then succeeds on retry', async ({page}) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const qa = { recognitionStalled: 0, buildStalled: 0, recognitionTerminated: 0, buildTerminated: 0 };
    window.__ocrLifecycleQA = qa;
    window.Worker = class extends NativeWorker {
      kind = '';
      stalled = false;
      constructor(url, options) {
        super(url, options);
        if (options?.name === 'giumag-ocr-pdf-build') this.kind = 'build';
        else if (String(url).includes('/tesseract/worker/worker.min.js')) this.kind = 'recognition';
      }
      postMessage(...args) {
        if (this.kind === 'recognition' && args[0]?.action === 'recognize' && qa.recognitionStalled === 0) {
          this.stalled = true; qa.recognitionStalled++; return;
        }
        if (this.kind === 'build' && qa.buildStalled === 0) {
          this.stalled = true; qa.buildStalled++; return;
        }
        return super.postMessage(...args);
      }
      terminate() {
        if (this.stalled) {
          if (this.kind === 'recognition') qa.recognitionTerminated++;
          if (this.kind === 'build') qa.buildTerminated++;
          this.stalled = false;
        }
        return super.terminate();
      }
    };
  });
  await setupOracle(page);
  await page.goto('/');
  const source = await scannedPdf(page, [italian]);
  await page.locator('#tools').getByRole('button', {name:/^OCR PDF/}).click();
  await page.locator('input[type=file]').setInputFiles({name:'cancel-scan.pdf',mimeType:'application/pdf',buffer:source});
  await page.getByRole('button',{name:/^Italiano Documenti/}).click();
  const action = page.locator('.ocr-action-card').getByRole('button');
  const count = key => page.evaluate(key => window.__ocrLifecycleQA[key],key);
  for (const phase of ['recognition','build']) {
    await action.click();
    await expect.poll(() => count(phase+'Stalled'), {timeout:60_000}).toBe(1);
    await page.getByRole('button',{name:'Annulla OCR',exact:true}).click();
    await expect(page.getByRole('status')).toContainText('OCR annullato');
    await expect.poll(() => count(phase+'Terminated')).toBe(1);
    await expect(action).toBeEnabled();
    await expect(page.locator('.ocr-result-card')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
  }
  await action.click();
  await expect(page.getByRole('heading',{name:'PDF ricercabile pronto'})).toBeVisible({timeout:60_000});
  const [download] = await Promise.all([page.waitForEvent('download'),page.locator('.ocr-result-card').getByRole('button',{name:'Scarica PDF'}).click()]);
  expect(await download.failure()).toBeNull();
  const result = await compare(page,source,await readFile(await download.path()));
  expect(result[0].recognized.replace(/\s+/g,' ').trim().toUpperCase()).toBe(italian.join(' '));
  expect(result[0].mae).toBeLessThan(6);
});
