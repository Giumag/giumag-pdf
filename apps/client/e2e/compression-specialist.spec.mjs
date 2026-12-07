import { installCompressionWorkerTrace, logCompressionFailure } from './helpers/compression-worker-trace.mjs';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { makeSpecialistFixture } from './fixtures/specialist-codecs.mjs';

// Serve the exact installed PDF.js distribution to the test page, using
// only the local test origin. This measures actual decoded pixels rather
// than treating a PDF that merely parses as proof of visual fidelity.
async function installRenderOracle(page) {
  for (const file of ['pdf.min.mjs','pdf.worker.min.mjs']) {
    const path = fileURLToPath(import.meta.resolve('pdfjs-dist/build/'+file));
    await page.route('**/__compression-qa/'+file, route =>
      route.fulfill({ path, contentType:'text/javascript' }));
  }
}

async function measure(page, before, after, expected) {
  return page.evaluate(async ({ before, after, expected }) => {
    const pdfjs = await import('/__compression-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/__compression-qa/pdf.worker.min.mjs';
    const load = encoded => pdfjs.getDocument({
      data: Uint8Array.from(atob(encoded), c=>c.charCodeAt(0)),
      cMapUrl:'/pdfjs/cmaps/',cMapPacked:true,
      standardFontDataUrl:'/pdfjs/standard_fonts/',iccUrl:'/pdfjs/iccs/',
      wasmUrl:'/pdfjs/wasm/',stopAtErrors:true,
    });
    const first = load(before), second = load(after);
    const render = async (doc,index) => {
      const pdfPage = await doc.getPage(index);
      const viewport=pdfPage.getViewport({scale:1});
      const canvas=document.createElement('canvas');
      canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
      const context=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
      try{
        await pdfPage.render({canvas,canvasContext:context,viewport,background:'#ffffff'}).promise;
        return {width:canvas.width,height:canvas.height,
          data:context.getImageData(0,0,canvas.width,canvas.height).data};
      }finally{pdfPage.cleanup();canvas.width=0;canvas.height=0;}
    };
    const patches = ({width,height,data}) => {
      return [[.25,.25],[.75,.25],[.25,.75],[.75,.75]].map(([x,y])=>{
        const sums=[0,0,0];let n=0;
        for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){
          const offset=((Math.floor(y*height)+dy)*width+Math.floor(x*width)+dx)*4;
          for(let c=0;c<3;c++)sums[c]+=data[offset+c];n++;
        }
        return sums.map(s=>s/n);
      });
    };
    try{
      const a=await first.promise,b=await second.promise;
      if(a.numPages!==expected.length||b.numPages!==expected.length)throw Error('Unexpected page count');
      const metrics=[];
      for(let i=0;i<expected.length;i++){
        const left=await render(a,i+1),right=await render(b,i+1);
        if(left.width!==right.width||left.height!==right.height)throw Error('Page geometry changed: '+i);
        let sum=0;
        for(let j=0;j<left.data.length;j+=4)for(let c=0;c<3;c++)sum+=Math.abs(left.data[j+c]-right.data[j+c]);
        metrics.push({label:expected[i].label,original:patches(left),result:patches(right),
          mae:sum/(left.width*left.height*3)});
      }
      return metrics;
    }finally{await Promise.allSettled([first.destroy(),second.destroy()]);}
  },{before:before.toString('base64'),after:after.toString('base64'),expected});
}

function verify(metrics, expected, limit) {
  for(let i=0;i<metrics.length;i++){
    const m=metrics[i],fixture=expected[i];
    console.log('Codec visual metric',fixture.label,'MAE',m.mae.toFixed(3));
    if(!fixture.colors) continue;
    // Independently known colors prevent a blank page in BOTH files
    // from passing a simple source/output comparison.
    for(let p=0;p<4;p++)for(let c=0;c<3;c++){
      expect(Math.abs(m.original[p][c]-fixture.colors[p][c]),fixture.label+' source patch').toBeLessThanOrEqual(16);
      expect(Math.abs(m.result[p][c]-fixture.colors[p][c]),fixture.label+' output patch').toBeLessThanOrEqual(20);
    }
    expect(m.mae,fixture.label+' whole-page pixel MAE').toBeLessThanOrEqual(limit);
  }
}

test('compression specialist codecs retain rendered content across all four modes', async ({page})=>{
  test.setTimeout(150_000);
  const {source,expected}=await makeSpecialistFixture();
  await installRenderOracle(page);
  await installCompressionWorkerTrace(page);
  await page.goto('/');
  await page.locator('#tools').getByRole('button',{name:/^Comprimi PDF/}).click();
  await page.locator('input[type=file]').setInputFiles({
    name:'specialist-codecs.pdf',mimeType:'application/pdf',buffer:source,
  });
  const sizes=[];
  for(const label of ['Qualità migliore','Equilibrata','File più piccolo']){
    await page.getByRole('radio',{name:new RegExp(label)}).click();
    await page.locator('.compress-main-action').click();
    const button=page.getByRole('button',{name:/^(Scarica PDF|Scarica originale)$/});
    const error=page.getByRole('alert');
    console.log('Compression specialist preset:', label);
    try {
      await expect(button.or(error).first()).toBeVisible({timeout:45_000});
    } catch (caught) {
      await logCompressionFailure(page, label);
      throw caught;
    }
    expect(await error.allTextContents(),label).toEqual([]);
    const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
    expect(await download.failure()).toBeNull();
    const bytes=await readFile(await download.path());
    sizes.push(bytes.byteLength);
    expect(bytes.byteLength).toBeLessThanOrEqual(source.byteLength);
    verify(await measure(page,source,bytes,expected),expected,2);
  }
  // Start fresh so visual fallback is compared against the original,
  // not rejected because a previously measured structural result wins.
  await page.locator('input[type=file]').setInputFiles({
    name:'specialist-visual.pdf',mimeType:'application/pdf',buffer:source,
  });
  await page.getByRole('checkbox',{name:/Accetto di creare una copia/}).check();
  await page.getByRole('button',{name:'Crea copia visiva',exact:true}).click();
  const button=page.getByRole('button',{name:'Scarica copia visiva',exact:true});
  const error=page.getByRole('alert');
  await expect(button.or(error).first()).toBeVisible({timeout:45_000});
  expect(await error.allTextContents()).toEqual([]);
  const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
  expect(await download.failure()).toBeNull();
  const visual=await readFile(await download.path());
  expect(visual.byteLength).toBeLessThan(source.byteLength);
  verify(await measure(page,source,visual,expected),expected,12);
  console.log('Specialist corpus bytes:',source.byteLength,...sizes,visual.byteLength);
});
