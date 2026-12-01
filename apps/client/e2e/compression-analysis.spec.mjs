import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {PDFDocument,PDFName} from 'pdf-lib';

test('compression content analysis reports exclusions and exports a private diagnostic',async({page})=>{
  const doc=await PDFDocument.create();const sheet=doc.addPage([240,1000]);
  const image=doc.context.register(doc.context.flateStream(new Uint8Array(128),{Type:'XObject',Subtype:'Image',Width:32,Height:32,BitsPerComponent:1,ColorSpace:'DeviceGray'}));
  sheet.node.setXObject(PDFName.of('Bitonal'),image);
  sheet.drawText('Diagnostic fixture');
  const source=Buffer.from(await doc.save());
  await page.goto('/');
  await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).click();
  await page.locator('input[type=file]').setInputFiles({name:'private-name.pdf',mimeType:'application/pdf',buffer:source});
  await page.getByRole('button',{name:'Analizza contenuto PDF',exact:true}).click();
  const exportButton=page.getByRole('button',{name:'Scarica rapporto diagnostico JSON',exact:true});
  await expect(exportButton).toBeVisible({timeout:30_000});
  const [download]=await Promise.all([page.waitForEvent('download'),exportButton.click()]);
  const report=JSON.parse(await readFile(await download.path(),'utf8'));
  expect(report.fileBytes).toBe(source.length);
  expect(report.pageCount).toBe(1);
  expect(report.excludedImages.count).toBe(1);
  expect(report.imageGroups[0].eligibility).toBe('bit-depth');
  expect(JSON.stringify(report)).not.toContain('private-name');
  await page.getByRole('radio',{name:/Qualità migliore/}).click();
  await page.locator('.compress-main-action').click();
  await expect(page.getByRole('button',{name:/^(Scarica PDF|Scarica originale)$/})).toBeVisible({timeout:30_000});
});
