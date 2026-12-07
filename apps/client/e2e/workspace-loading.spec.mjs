import { test, expect } from '@playwright/test';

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
