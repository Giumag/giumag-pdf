import type { CompressionAnalysis, StreamCategory } from '@giumag/pdf-engine';
import { formatBytes } from '../lib/format-bytes';

const labels: Record<StreamCategory,string> = {
  images:'Immagini',masks:'Maschere', 'page-content':'Flussi pagina (testo, vettori, immagini inline)',
  'forms-patterns':'Form e pattern','annotation-appearances':'Aspetto delle annotazioni',
  fonts:'Font e mappe caratteri','color-profiles':'Profili colore',attachments:'Allegati',
  metadata:'Metadati','object-streams':'Struttura PDF','shadings-functions':'Gradienti e funzioni',other:'Altri flussi',
};
const reasons:Record<string,string>={
  'candidate:flate':'Candidato Flate','candidate:jpeg':'Candidato JPEG','candidate:ascii85-jpeg':'Candidato ASCII85 + JPEG',
  'not-image':'Non è un’immagine','bit-depth':'Profondità diversa da 8 bit','special-semantics':'Maschere, Decode o semantica speciale',
  geometry:'Geometria non valida','flate-colorspace':'Spazio colore Flate non gestito','flate-limit':'Limite geometria/memoria Flate',
  predictor:'Predictor non gestito','jpeg-colorspace':'Spazio colore o metadati JPEG non compatibili','jpeg-limit':'Limite pixel JPEG',
  'jpeg-parameters':'Parametri JPEG speciali','filter-chain':'Filtro o catena non gestiti',
  'mask-reference':'Risorsa maschera','complex-soft-mask':'Gruppo di trasparenza complesso (blocco globale attuale)',
  'unreadable-dictionary':'Dizionario non interpretabile',other:'Altri casi',
};
export function CompressionAnalysisPanel({analysis}:{analysis:CompressionAnalysis}) {
  const rows=Object.entries(analysis.categories).filter(([,v])=>v.count>0).sort((a,b)=>b[1].bytes-a[1].bytes);
  function exportReport(){
    const blob=new Blob([JSON.stringify(analysis,null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=url;link.download='giumag-compression-analysis.json';
    document.body.appendChild(link);link.click();link.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),1500);
  }
  return <div>
    <p>{analysis.pageCount} pagine · {analysis.indirectObjects} oggetti indiretti · {formatBytes(analysis.streamBytes)} di flussi censiti.</p>
    <p className="ux-panel-intro">I valori rappresentano i byte dei flussi letti dal parser, non una ripartizione esatta del file. Il documento originale non viene modificato.</p>
    {analysis.features.includes('c2pa-marker')&&<p className="ux-panel-intro">Rilevato un indicatore C2PA (Content Credentials): compressione e copia visiva bloccate per evitare di invalidare la provenienza. La validità delle credenziali non è stata verificata.</p>}
    <div className="compress-stats-grid">
      <div className="compress-stat-card"><span>Immagini candidate prima della normalizzazione</span><strong>{analysis.candidateImages.count}</strong><small>{formatBytes(analysis.candidateImages.bytes)}</small></div>
      <div className="compress-stat-card"><span>Immagini escluse dalla ricodifica diretta</span><strong>{analysis.excludedImages.count}</strong><small>{formatBytes(analysis.excludedImages.bytes)}</small></div>
    </div>
    <h3>Distribuzione dei flussi</h3>
    {rows.map(([key,bucket])=><div key={key} style={{marginBlock:'10px'}}>
      <div style={{display:'flex',justifyContent:'space-between',gap:'8px',flexWrap:'wrap'}}>
        <span>{labels[key as StreamCategory]} ({bucket.count})</span><strong>{formatBytes(bucket.bytes)}</strong>
      </div>
      <progress style={{width:'100%'}} value={bucket.bytes} max={Math.max(1,analysis.streamBytes)} aria-label={labels[key as StreamCategory]}/>
    </div>)}
    {analysis.imageGroups.length>0&&<details>
      <summary>Codifiche immagini e motivi di esclusione</summary>
      {analysis.imageGroups.map((group,i)=><p key={i}>
        <strong>{group.filter} · {group.color} · {group.bits??'—'} bit</strong><br/>
        {reasons[group.eligibility]??group.eligibility} · {group.count} immagini · {formatBytes(group.bytes)}
      </p>)}
    </details>}
    {analysis.features.length>0&&<details><summary>Caratteristiche strutturali rilevate</summary><p>{analysis.features.join(' · ')}</p></details>}
    <p className="ux-panel-intro">La candidatura non garantisce una riduzione. La normalizzazione può cambiare i filtri. Immagini inline, DPI effettivi e contenuto visivo non sono ancora analizzati separatamente.</p>
    <button className="secondary-button compact-button" type="button" onClick={exportReport}>Scarica rapporto diagnostico JSON</button>
  </div>;
}
