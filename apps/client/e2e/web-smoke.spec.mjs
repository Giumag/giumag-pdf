import { test, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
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
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 45_000 });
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
