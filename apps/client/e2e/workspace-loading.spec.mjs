import { test, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

test('workspace loading defers tool chunks until selected and reuses loaded modules', async ({page}) => {
  const requested = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/\/assets\/\w*Workspace-[^/]+\.js$/.test(path)) requested.push(path);
  });
  await page.goto('/');
  const tools = page.locator('#tools');
  await expect(tools.getByRole('button')).toHaveCount(18);
  expect(requested).toEqual([]);

  const open = async () => {
    await tools.getByRole('button',{name:/^Unisci PDF/}).click();
    await expect(page.getByRole('heading',{name:'Unisci i tuoi PDF'})).toBeVisible();
  };
  await open();
  expect(requested.filter(path => /\/MergePdfWorkspace-/.test(path))).toHaveLength(1);
  expect(requested.filter(path => /\/(OcrPdfWorkspace|ComparePdfWorkspace|CompressPdfWorkspace)-/.test(path))).toEqual([]);
  await page.getByRole('button',{name:'Torna alla home di Giumag PDF'}).click();
  await open();
  expect(requested.filter(path => /\/MergePdfWorkspace-/.test(path))).toHaveLength(1);
});

test('workspace loading failure allows returning home and opening another tool', async ({page}) => {
  await page.route('**/assets/RepairPdfWorkspace-*.js', route => route.abort());
  await page.goto('/');
  await page.locator('#tools').getByRole('button',{name:/^Ripara PDF/}).click();
  await expect(page.getByRole('heading',{name:'Strumento non disponibile'})).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Non è stato possibile');
  await page.getByRole('button',{name:'Torna alla home di Giumag PDF'}).click();
  await page.locator('#tools').getByRole('button',{name:/^Unisci PDF/}).click();
  await expect(page.getByRole('heading',{name:'Unisci i tuoi PDF'})).toBeVisible();
});

test('workspace loading preserves the home control for all 18 tools', async ({page}) => {
  test.setTimeout(120_000);
  const names = [
    'Unisci PDF', 'Dividi PDF', 'Organizza pagine', 'Ritaglia PDF',
    'Comprimi PDF', 'Immagini in PDF', 'PDF in immagini', 'Filigrana',
    'Numeri di pagina', 'Moduli PDF', 'Proteggi PDF', 'Sblocca PDF',
    'OCR PDF', 'Oscura PDF', 'Rimuovi metadati', 'Confronta PDF',
    'Firma visiva', 'Ripara PDF',
  ];
  await page.goto('/');
  const tools = page.locator('#tools');
  for (const name of names) {
    const tool = tools.getByRole('button', {name:new RegExp('^' + name)});
    if (name === 'Organizza pagine') {
      const pdf = await PDFDocument.create();
      pdf.addPage([300,400]);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), tool.click()]);
      await chooser.setFiles({name:'organize.pdf', mimeType:'application/pdf', buffer:Buffer.from(await pdf.save())});
    } else {
      await tool.click();
    }
    const brand = page.locator('.soft-workspace-topbar .brand-button');
    await expect(brand, name).toBeVisible();
    if (name === 'Firma visiva') {
      await expect(brand).toHaveAccessibleName('Giumag PDF');
      await expect(brand).toHaveAttribute('title', 'Torna agli strumenti');
      await expect(brand.locator('.visual-signature-brand-mark')).toHaveAttribute('aria-hidden', 'true');
    } else {
      const shortLabel = ['Immagini in PDF','PDF in immagini','Moduli PDF'].includes(name);
      await expect(brand).toHaveAccessibleName(shortLabel ? 'Torna alla home' : 'Torna alla home di Giumag PDF');
    }
    await brand.click();
    await expect(tools.getByRole('button')).toHaveCount(18);
  }
});
