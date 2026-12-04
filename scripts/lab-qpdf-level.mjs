import {readFile,writeFile} from 'node:fs/promises';
const variant=process.argv[2];
if(!['level-6','level-7','level-8'].includes(variant))throw Error('Unknown experiment');
const path='packages/pdf-engine/src/index.ts';
let source=await readFile(path,'utf8');
function replace(old,next){
  if(source.split(old).length!==2)throw Error('Source changed: '+old);
  source=source.replace(old,next);
}
const before='    // Normalize once; compare an exact-sample candidate independently of';
replace(before,`    // Lab instrumentation only, removed outside this experimental build.
    async function timed<T>(stage: string, operation: () => Promise<T>): Promise<T> {
      const start = performance.now();
      try { return await operation(); }
      finally { console.info('STRUCTURAL_STAGE ' + JSON.stringify({stage, ms: Math.round(performance.now()-start)})); }
    }

`+before);
const preserveInitial=false,preserveOutput=false;
const level=Number(variant.slice(-1));
replace('const normalized = await toolkit.compress(file);','const normalized = await timed("initial-normalize", () => '+(preserveInitial?'normalizePreservingEncodedStreams(file, toolkit)':'toolkit.compress(file, { compressionLevel: '+level+' })')+');');
replace('let preserveEncodedStreams = false;','let preserveEncodedStreams = '+preserveInitial+';');
replace('await deduplicateImageResources(normalized);','await timed("dedup-images", () => deduplicateImageResources(normalized));');
replace('await deduplicateBinaryResources(baseline);','await timed("dedup-binary", () => deduplicateBinaryResources(baseline));');
replace('await optimizeLosslessImageStreams(baseline);','await timed("lossless-images", () => optimizeLosslessImageStreams(baseline));');
replace('await recompressEmbeddedJpegs(baseline, selectedPreset);','await timed("lossy-images", () => recompressEmbeddedJpegs(baseline, selectedPreset));');
const needle='const candidate = await normalizePreservingEncodedStreams(deduplicated, toolkit);';
if(source.split(needle).length!==3)throw Error('Expected two dedup writers');
source=source.replace(needle,'const candidate = await timed("write-dedup-images", () => normalizePreservingEncodedStreams(deduplicated, toolkit));');
replace(needle,'const candidate = await timed("write-dedup-binary", () => normalizePreservingEncodedStreams(deduplicated, toolkit));');
replace('await normalizePreservingEncodedStreams(predicted, toolkit);','await timed("write-lossless", () => normalizePreservingEncodedStreams(predicted, toolkit));');
replace('await toolkit.compress(imageOptimized);','await timed("write-lossy", () => '+(preserveOutput?'normalizePreservingEncodedStreams(imageOptimized, toolkit)':'toolkit.compress(imageOptimized, { compressionLevel: '+level+' })')+');');
replace('            preserveEncodedStreams = false;','            preserveEncodedStreams = '+preserveOutput+';');
replace('? preserveCompressionInfo(file, result, toolkit, preserveEncodedStreams)','? timed("metadata-check", () => preserveCompressionInfo(file, result, toolkit, preserveEncodedStreams))');
replace(': await toolkit.compress(restoredBytes);', ': await toolkit.compress(restoredBytes, { compressionLevel: '+level+' });');
await writeFile(path,source);
// Keep the exact-byte deduplication assertion; its reference normalization
// must use the same level as the experimental engine. This is lab-only.
const testPath='packages/pdf-engine/test/compression-dedup.test.ts';
const testSource=await readFile(testPath,'utf8');
const anchor='const normalized=await inspect(await toolkit.compress(source));';
if(testSource.split(anchor).length!==2)throw Error('Dedup test anchor changed');
await writeFile(testPath,testSource.replace(anchor,'const normalized=await inspect(await toolkit.compress(source,{compressionLevel:'+level+'}));'));
console.log('Structural experiment: '+variant);
