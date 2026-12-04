// Laboratory only. No imports from or bundling into the application.
import { readFile,writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const [entry,source,target,preset,overrides='{}']=process.argv.slice(2);
if(!entry||!source||!target||!['lossless','medium','high'].includes(preset))
  throw Error('Expected module path, source, target and preset');
const {compress,HYPER_PRESETS,normalizeHyperOptions,buildHyperTokens}=await import(pathToFileURL(resolve(entry)).href);
const input=new Uint8Array(await readFile(source));
const options={
    preserveConformance:true,
    removeAppData:false,removeThumbnails:false,flattenIcc:false,
    removeAlternates:false,removeStandardFonts:false,unembedAliasedFonts:false,
    removeThreads:false,removeSpiderInfo:false,removeMetadata:false,
    removeAttachments:false,removeOutputIntents:false,removeActions:false,
    removeNamedDests:false,removeBookmarks:false,removeStructTree:false,
    removePrintSettings:false,removeSearchIndex:false,removeSignatures:false,
    removeSignatureAppearances:false,removeAnnots:false,
    annotations:'keep',flattenForms:false,flattenLinks:false,
    rasterizePages:false,rasterizeText:false,mrc:'off',jbig2Symbols:false,
    ...JSON.parse(overrides),
};
const effective=normalizeHyperOptions({...HYPER_PRESETS[preset],...options});
const result=await compress(input,{preset,options});
if(!(result.data instanceof Uint8Array)||!result.data.byteLength)throw Error('Missing PDF result');
await writeFile(target,result.data,{flag:'wx'});
console.log(JSON.stringify({bytes:result.data.byteLength,warnings:result.warnings,pdfaOutcome:result.pdfaOutcome,effective,tokens:buildHyperTokens(effective)}));
