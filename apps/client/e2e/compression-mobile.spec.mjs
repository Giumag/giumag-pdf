import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {PDFDocument} from 'pdf-lib';
import {makeSpecialistFixture} from './fixtures/specialist-codecs.mjs';

// Touch and viewport simulation on desktop engines, not a physical mobile
// device or a simulation of its memory budget.
test.use({viewport:{width:390,height:844},hasTouch:true,deviceScaleFactor:2});

test('compression mobile touch layout supports normal and visual downloads',async({page})=>{
  test.setTimeout(120_000);
  const {source,expected}=await makeSpecialistFixture();
  await page.goto('/');
  await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).tap();
  const file=page.locator('input[type=file]');
  await file.setInputFiles({name:'mobile-mixed.pdf',mimeType:'application/pdf',buffer:source});
  await page.getByRole('radio',{name:/File più piccolo/}).tap();
  await page.locator('.compress-main-action').tap();
  const normal=page.getByRole('button',{name:'Scarica PDF',exact:true});
  const error=page.getByRole('alert');
  await expect(normal.or(error).first()).toBeVisible({timeout:45_000});
  expect(await error.allTextContents()).toEqual([]);
  const [first]=await Promise.all([page.waitForEvent('download'),normal.tap()]);
  expect(await first.failure()).toBeNull();
  const normalBytes=await readFile(await first.path());
  expect(normalBytes.byteLength).toBeLessThan(source.byteLength);
  expect((await PDFDocument.load(normalBytes)).getPageCount()).toBe(expected.length);
  const visual=page.getByRole('button',{name:'Crea copia visiva',exact:true});
  await expect(visual).toBeDisabled();
  await page.getByRole('checkbox',{name:/Accetto di creare una copia/}).tap();
  await visual.tap();
  const button=page.getByRole('button',{name:'Scarica copia visiva',exact:true});
  await expect(button.or(error).first()).toBeVisible({timeout:45_000});
  expect(await error.allTextContents()).toEqual([]);
  const [second]=await Promise.all([page.waitForEvent('download'),button.tap()]);
  expect(await second.failure()).toBeNull();
  const visualBytes=await readFile(await second.path());
  expect(visualBytes.byteLength).toBeLessThan(normalBytes.byteLength);
  expect((await PDFDocument.load(visualBytes)).getPageCount()).toBe(expected.length);
});
