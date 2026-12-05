import { test, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

async function fixture() {
  const doc = await PDFDocument.create();
  const first = doc.addPage([420, 500]);
  const second = doc.addPage([500, 300]);
  first.drawText('FORM SOURCE', { x: 25, y: 460, size: 16 });
  second.drawText('SECOND PAGE', { x: 25, y: 260, size: 16 });
  const form = doc.getForm();
  const text = form.createTextField('customer.name');
  text.setMaxLength(32);
  text.enableRequired();
  text.setText('INITIAL');
  text.addToPage(first, { x: 25, y: 400, width: 250, height: 28 });
  const notes = form.createTextField('notes');
  notes.enableMultiline();
  notes.addToPage(first, { x: 25, y: 305, width: 250, height: 72 });
  const check = form.createCheckBox('accepted');
  check.addToPage(first, { x: 25, y: 265, width: 20, height: 20 });
  const radio = form.createRadioGroup('choice');
  radio.addOptionToPage('Alpha', first, { x: 25, y: 225, width: 20, height: 20 });
  radio.addOptionToPage('Beta', first, { x: 65, y: 225, width: 20, height: 20 });
  radio.select('Alpha');
  const menu = form.createDropdown('city');
  menu.addOptions(['ROME', 'MILAN']);
  menu.select('ROME');
  menu.addToPage(first, { x: 25, y: 175, width: 160, height: 28 });
  const list = form.createOptionList('languages');
  list.addOptions(['ITALIAN', 'ENGLISH', 'FRENCH']);
  list.enableMultiselect();
  list.select(['FRENCH']);
  list.addToPage(second, { x: 25, y: 120, width: 200, height: 100 });
  const locked = form.createTextField('reference');
  locked.setText('LOCKED REFERENCE');
  locked.enableReadOnly();
  locked.addToPage(second, { x: 25, y: 60, width: 250, height: 28 });
  form.createButton('action').addToPage('BUTTON', second, { x: 300, y: 60, width: 100, height: 28 });
  return Buffer.from(await doc.save());
}

async function setupOracle(page) {
  for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const path = fileURLToPath(import.meta.resolve('pdfjs-dist/build/' + file));
    await page.route('**/__forms-qa/' + file, route => route.fulfill({ path, contentType: 'text/javascript' }));
  }
}

async function inspect(page, bytes) {
  return page.evaluate(async encoded => {
    const pdfjs = await import('/__forms-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/__forms-qa/pdf.worker.min.mjs';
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
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        // Count dark pixels inside a field, excluding the widget border.
        const dark = (x, y, w, h) => {
          let count = 0;
          for (let row = y; row < y+h; row++) for (let col = x; col < x+w; col++) {
            const offset = (row * canvas.width + col) * 4;
            if (pixels[offset] < 100 && pixels[offset+1] < 100 && pixels[offset+2] < 100) count++;
          }
          return count;
        };
        pages.push({
          size: [viewport.width, viewport.height],
          text: (await sheet.getTextContent()).items.map(item => item.str || '').join(' '),
          widgets: (await sheet.getAnnotations()).filter(a => a.subtype === 'Widget').length,
          marks: i === 1 ? [dark(29, 219, 12, 12), dark(29, 259, 12, 12), dark(69, 259, 12, 12)] : [],
        });
        sheet.cleanup();
        canvas.width = canvas.height = 0;
      }
      return pages;
    } finally { await task.destroy(); }
  }, bytes.toString('base64'));
}

async function exportPdf(page) {
  await page.locator('.forms-create-button').click();
  await expect(page.getByRole('heading', { name: 'PDF compilato pronto' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('alert')).toHaveCount(0);
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.locator('.forms-result-card').getByRole('button', { name: 'Scarica PDF' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('forms-fixture-compilato.pdf');
  expect(await download.failure()).toBeNull();
  return readFile(await download.path());
}

test('forms editable and flattened AcroForm output preserves values and page content', async ({ page }) => {
  test.setTimeout(150_000);
  await setupOracle(page);
  await page.goto('/');
  const source = await fixture();
  await page.locator('#tools').getByRole('button', { name: /^Moduli PDF/ }).click();
  const input = page.locator('input[type=file]');
  await input.setInputFiles({ name: 'forms-fixture.pdf', mimeType: 'application/pdf', buffer: source });
  const card = name => page.locator('.forms-field-card').filter({ has: page.getByText(name, { exact: true }) });
  await expect(page.locator('.forms-field-card')).toHaveCount(8);
  const name = card('customer.name').locator('input');
  await expect(name).toHaveValue('INITIAL');
  await expect(name).toHaveAttribute('maxlength', '32');
  await expect(card('customer.name')).toContainText('obbligatorio');
  await name.fill('MARIO ROSSI');
  await card('notes').locator('textarea').fill('FIRST LINE\nSECOND LINE');
  await card('accepted').locator('input').check();
  await card('choice').locator('select').selectOption('Beta');
  await card('city').locator('select').selectOption('MILAN');
  await card('languages').locator('select').selectOption(['ITALIAN', 'ENGLISH']);
  await expect(card('reference').locator('input')).toBeDisabled();
  await expect(card('reference').locator('input')).toHaveValue('LOCKED REFERENCE');
  await expect(card('action')).toContainText('Nessun valore da compilare');
  const flatten = page.locator('.forms-flatten-option input');
  await expect(flatten).toBeChecked();
  await flatten.uncheck();
  const editable = await exportPdf(page);
  const doc = await PDFDocument.load(editable, { updateMetadata: false });
  const form = doc.getForm();
  expect(form.getFields()).toHaveLength(8);
  expect(form.getTextField('customer.name').getText()).toBe('MARIO ROSSI');
  expect(form.getTextField('notes').getText()).toBe('FIRST LINE\nSECOND LINE');
  expect(form.getCheckBox('accepted').isChecked()).toBe(true);
  expect(form.getRadioGroup('choice').getSelected()).toBe('Beta');
  expect(form.getDropdown('city').getSelected()).toEqual(['MILAN']);
  expect(form.getOptionList('languages').getSelected().sort()).toEqual(['ENGLISH', 'ITALIAN']);
  expect(form.getTextField('reference').isReadOnly()).toBe(true);
  expect(form.getTextField('reference').getText()).toBe('LOCKED REFERENCE');
  const interactive = await inspect(page, editable);
  expect(interactive.map(p => p.widgets)).toEqual([6, 3]);

  await flatten.check();
  await expect(page.locator('.forms-result-card')).toHaveCount(0);
  const flat = await exportPdf(page);
  expect((await PDFDocument.load(flat, { updateMetadata: false })).getForm().getFields()).toHaveLength(0);
  const flattened = await inspect(page, flat);
  expect(flattened.map(p => p.size)).toEqual([[420, 500], [500, 300]]);
  expect(flattened.map(p => p.widgets)).toEqual([0, 0]);
  for (const text of ['FORM SOURCE', 'MARIO ROSSI', 'FIRST LINE', 'SECOND LINE', 'MILAN']) {
    expect(flattened[0].text).toContain(text);
  }
  expect(flattened[1].text).toContain('SECOND PAGE');
  expect(flattened[1].text).toContain('LOCKED REFERENCE');
  expect(flattened[0].marks[0]).toBeGreaterThan(0);
  expect(flattened[0].marks[2]).toBeGreaterThan(flattened[0].marks[1]);
  await input.setInputFiles({ name: 'flattened.pdf', mimeType: 'application/pdf', buffer: flat });
  await expect(page.getByRole('alert')).toContainText('non contiene campi');
  await expect(page.locator('.forms-create-button')).toHaveCount(0);
  await expect(page.locator('.forms-result-card')).toHaveCount(0);
});
