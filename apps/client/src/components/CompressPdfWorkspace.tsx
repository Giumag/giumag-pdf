import { useEffect, useRef, useState } from 'react';
import type { CompressionPreset, CompressionAnalysis } from '@giumag/pdf-engine';
import type { LoadedPdf } from '../lib/pdf';
import { formatBytes, loadPdfFile } from '../lib/pdf';
import { CompressionWorkerClient } from '../lib/compress-worker';
import { CompressionAnalysisPanel } from './CompressionAnalysisPanel';
import type { VisualCompressionResult, VisualDpi } from '../lib/visual-compression';
import {
  DocumentIcon,
  DownloadIcon,
  ReplaceIcon,
  ShieldIcon,
  ToolIcon,
} from './Icons';
import { WorkspaceHeader, WorkspaceIntro } from './ui/WorkspaceChrome';

interface CompressPdfWorkspaceProps {
  onClose: () => void;
}

interface CompressionResult {
  bytes: Uint8Array;
  size: number;
  preset: CompressionPreset;
}

type CompressionResults =
  Partial<Record<CompressionPreset, CompressionResult>>;

interface PresetOption {
  id: CompressionPreset;
  name: string;
  description: string;
  detail: string;
}

const PRESETS: PresetOption[] = [
  {
    id: 'light',
    name: 'Qualità migliore',
    description:
      'Mantiene al massimo la qualità e prova a ridurre il peso senza cambiamenti visivi evidenti.',
    detail: 'Meno riduzione',
  },
  {
    id: 'recommended',
    name: 'Equilibrata',
    description:
      'Riduce il peso mantenendo una buona qualità per documenti, testo e immagini.',
    detail: 'Qualità e peso',
  },
  {
    id: 'strong',
    name: 'File più piccolo',
    description:
      'Riduce maggiormente le immagini quando la priorità è ottenere un PDF più leggero.',
    detail: 'Più riduzione',
  },
];

function acceptsPdf(file: File) {
  return (
    file.type === 'application/pdf' ||
    file.name.toLowerCase().endsWith('.pdf')
  );
}

function dataTransferHasFiles(dataTransfer: DataTransfer) {
  return Array.from(dataTransfer.types).includes('Files');
}

function baseFileName(fileName: string) {
  const base = fileName
    .replace(/\.pdf$/i, '')
    .trim();

  return base || 'documento';
}

function downloadPdf(
  bytes: Uint8Array,
  fileName: string,
) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);

  const blob = new Blob(
    [copy.buffer],
    { type: 'application/pdf' },
  );

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');

  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';

  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  window.setTimeout(
    () => URL.revokeObjectURL(url),
    1500,
  );
}

function reductionPercent(
  originalSize: number,
  outputSize: number,
) {
  if (originalSize <= 0) {
    return 0;
  }

  return (
    (originalSize - outputSize) /
    originalSize
  ) * 100;
}

function deltaLabel(
  originalSize: number,
  outputSize: number,
) {
  const percent = reductionPercent(
    originalSize,
    outputSize,
  );

  if (percent > 0.05) {
    return `-${percent.toFixed(1)}%`;
  }

  if (percent < -0.05) {
    return `+${Math.abs(percent).toFixed(1)}%`;
  }

  return '0%';
}

function presetName(preset: CompressionPreset) {
  return (
    PRESETS.find(
      (option) => option.id === preset,
    )?.name ?? preset
  );
}

export function CompressPdfWorkspace({
  onClose,
}: CompressPdfWorkspaceProps) {
  const [pdf, setPdf] =
    useState<LoadedPdf | null>(null);

  const [preset, setPreset] =
    useState<CompressionPreset>('recommended');

  const [results, setResults] =
    useState<CompressionResults>({});

  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [normalBusy, setNormalBusy] = useState(false);
  const [analysis, setAnalysis] = useState<CompressionAnalysis | null>(null);
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [visualConsent, setVisualConsent] = useState(false);
  const [visualDpi, setVisualDpi] = useState<VisualDpi>(144);
  const [visualResult, setVisualResult] = useState<VisualCompressionResult | null>(null);
  const [visualProgress, setVisualProgress] = useState<string | null>(null);
  const visualAbortRef = useRef<AbortController | null>(null);

  const [error, setError] =
    useState<string | null>(null);

  const [statusMessage, setStatusMessage] =
    useState<string | null>(null);

  const [externalDragging, setExternalDragging] =
    useState(false);

  const fileInputRef =
    useRef<HTMLInputElement>(null);

  const pdfRef =
    useRef<LoadedPdf | null>(null);

  const workerRef =
    useRef<CompressionWorkerClient | null>(null);

  const mountedRef = useRef(true);
  const loadingRef = useRef(false);
  const compressingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;

      visualAbortRef.current?.abort();
      workerRef.current?.terminate();
      workerRef.current = null;

      const current = pdfRef.current;

      if (current) {
        void current.document.loadingTask.destroy();
      }
    };
  }, []);

  function getWorker() {
    if (!workerRef.current || workerRef.current.isClosed) {
      workerRef.current =
        new CompressionWorkerClient();
    }

    return workerRef.current;
  }

  async function openFile(file: File) {
    if (loadingRef.current || compressingRef.current) {
      return;
    }

    if (!acceptsPdf(file)) {
      setError('Seleziona un documento PDF.');
      return;
    }

    loadingRef.current = true;
    setLoading(true);
    setError(null);
    setStatusMessage(null);
    setResults({});
    setAnalysis(null);
    setAnalysisError(null);
    setVisualConsent(false);
    setVisualResult(null);
    setVisualProgress(null);

    try {
      const loaded = await loadPdfFile(file);

      if (!mountedRef.current) {
        await loaded.document.loadingTask.destroy();
        return;
      }

      const previous = pdfRef.current;

      pdfRef.current = loaded;

      setPdf(loaded);
      setPreset('recommended');

      if (previous) {
        await previous.document.loadingTask.destroy();
      }
    } catch (caught) {
      if (!mountedRef.current) {
        return;
      }

      setError(
        caught instanceof Error
          ? caught.message
          : 'Impossibile aprire questo PDF.',
      );
    } finally {
      loadingRef.current = false;

      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }

  function openDroppedFiles(files: File[]) {
    const file = files.find(acceptsPdf);

    if (!file) {
      setError('Trascina un documento PDF valido.');
      return;
    }

    void openFile(file);
  }

  async function compressPdf() {
    if (loadingRef.current || compressingRef.current) {
      return;
    }

    const currentPdf = pdfRef.current;

    if (!currentPdf) {
      setError(
        'Apri un documento PDF prima di comprimerlo.',
      );

      return;
    }

    const selectedPreset = preset;

    compressingRef.current = true;
    setNormalBusy(true);
    setBusy(true);
    setError(null);
    setStatusMessage(null);

    let worker: CompressionWorkerClient | undefined;
    try {
      worker = getWorker();
      const bytes = await worker.compress(currentPdf.bytes, selectedPreset);

      if (!mountedRef.current || pdfRef.current !== currentPdf) {
        return;
      }

      const nextResult: CompressionResult = {
        bytes,
        size: bytes.byteLength,
        preset: selectedPreset,
      };

      setResults((current) => ({
        ...current,
        [selectedPreset]: nextResult,
      }));

      const percent = reductionPercent(
        currentPdf.size,
        bytes.byteLength,
      );

      const name = presetName(selectedPreset);

      if (percent >= 0.05) {
        setStatusMessage(
          `${name}: ${percent.toFixed(1)}% in meno rispetto all'originale.`,
        );
      } else if (percent > 0) {
        setStatusMessage(
          `${name}: riduzione minima (${formatBytes(currentPdf.size - bytes.byteLength)} risparmiati).`,
        );
      } else {
        setStatusMessage(
          `${name}: nessuna riduzione possibile. L'originale è stato preservato.`,
        );
      }
    } catch (caught) {
      if (!mountedRef.current) {
        return;
      }

      if (worker && workerRef.current !== worker) {
        setStatusMessage('Compressione annullata. Il documento originale è rimasto invariato.');
      } else {
        setError(
          caught instanceof Error
            ? caught.message
            : 'Impossibile comprimere questo documento PDF.',
        );
      }
    } finally {
      compressingRef.current = false;

      if (mountedRef.current) {
        setNormalBusy(false);
        setBusy(false);
      }
    }
  }

  function cancelNormalCompression() {
    if (!normalBusy || !workerRef.current) return;
    const worker = workerRef.current;
    workerRef.current = null;
    worker.terminate();
  }

  async function analyzeDocument() {
    const currentPdf = pdfRef.current;
    if (!currentPdf || loadingRef.current || compressingRef.current) return;
    compressingRef.current = true;
    setBusy(true);
    setAnalysisBusy(true);
    setAnalysisError(null);
    let worker: CompressionWorkerClient | undefined;
    try {
      worker = getWorker();
      const report = await worker.analyze(currentPdf.bytes);
      if (mountedRef.current && pdfRef.current === currentPdf) setAnalysis(report);
    } catch (caught) {
      if (mountedRef.current) setAnalysisError(worker && workerRef.current !== worker
        ? 'Analisi annullata.' : caught instanceof Error ? caught.message : 'Analisi non riuscita.');
    } finally {
      compressingRef.current = false;
      if (mountedRef.current) { setAnalysisBusy(false); setBusy(false); }
    }
  }

  function cancelAnalysis() {
    if (!analysisBusy || !workerRef.current) return;
    const worker = workerRef.current;
    workerRef.current = null;
    worker.terminate();
  }

  const activeResult = results[preset] ?? null;
  const bestSafeSize = pdf ? Math.min(pdf.size, ...Object.values(results).map(result => result.size)) : 0;
  const visualUseful = visualResult !== null && visualResult.bytes.byteLength < bestSafeSize;

  async function createVisualCopy() {
    const currentPdf = pdfRef.current;
    if (!currentPdf || !visualConsent || loadingRef.current || compressingRef.current) return;
    const controller = new AbortController();
    visualAbortRef.current = controller;
    compressingRef.current = true;
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    setVisualResult(null);
    setVisualProgress('Preparazione della copia visiva…');
    try {
      const { compressVisualCopy } = await import('../lib/visual-compression');
      const result = await compressVisualCopy(currentPdf.bytes, visualDpi, bestSafeSize, controller.signal,
        (completed, total) => {
          if (mountedRef.current && !controller.signal.aborted) setVisualProgress(`Pagine elaborate: ${completed}/${total}`);
        });
      if (!mountedRef.current || controller.signal.aborted || pdfRef.current !== currentPdf) return;
      setVisualResult(result);
      setStatusMessage(result
        ? 'Copia visiva pronta. Controlla la leggibilità prima di sostituire l’originale.'
        : 'La copia visiva non offre un vantaggio rispetto al miglior risultato disponibile. Conserva quel documento.');
    } catch (caught) {
      if (!mountedRef.current) return;
      if (controller.signal.aborted) setStatusMessage('Creazione della copia visiva annullata.');
      else setError(caught instanceof Error ? caught.message : 'Impossibile creare la copia visiva.');
    } finally {
      visualAbortRef.current = null;
      compressingRef.current = false;
      if (mountedRef.current) {
        setBusy(false);
        setVisualProgress(null);
      }
    }
  }

  function downloadResult() {
    if (!pdf || !activeResult) {
      return;
    }

    downloadPdf(
      activeResult.bytes,
      activeResult.size >= pdf.size
        ? pdf.name
        : `${baseFileName(pdf.name)}-compresso-${activeResult.preset}.pdf`,
    );
  }

  const controlsDisabled = loading || busy;
  const pageCount = pdf?.document.numPages ?? 0;
  const measuredPresetCount = Object.keys(results).length;

  return (
    <main className="workspace-shell compress-shell">
      <WorkspaceHeader empty={!pdf}>
        <button
          className="brand-button"
          type="button"
          onClick={onClose}
          aria-label="Torna alla home di Giumag PDF"
        >
          <span className="brand-mark">G</span>
          <span>Giumag PDF</span>
        </button>

        {pdf && (
<div className="document-title">
          <strong>Comprimi PDF</strong>

          <span>
            <ShieldIcon />

            {pdf
              ? `Area di lavoro locale · ${pageCount} ${
                  pageCount === 1
                    ? 'pagina'
                    : 'pagine'
                }`
              : 'Area di lavoro locale'}
          </span>
        </div>
        )}

        <div className="topbar-actions">
<input
            ref={fileInputRef}
            className="visually-hidden"
            type="file"
            accept="application/pdf,.pdf"
            onChange={(event) => {
              const file =
                event.currentTarget.files?.[0];

              if (file) {
                void openFile(file);
              }

              event.currentTarget.value = '';
            }}
          />

          {!pdf ? (
            <button
              type="button"
              className="secondary-button coherence-close-button"
              onClick={onClose}
            >
              Chiudi
            </button>
          ) : (
            <>
<button
            className="secondary-button compact-button"
            type="button"
            disabled={controlsDisabled}
            onClick={() =>
              fileInputRef.current?.click()
            }
          >
            <ReplaceIcon />

            <span>
              {pdf
                ? 'Sostituisci PDF'
                : 'Scegli PDF'}
            </span>
          </button>

          <button
            className="primary-button compact-button"
            type="button"
            disabled={controlsDisabled || !pdf}
            onClick={() => void compressPdf()}
          >
            <ToolIcon id="compress" />

            <span>
              {busy
                ? 'Compressione...'
                : activeResult
                  ? 'Ricalcola'
                  : 'Comprimi'}
            </span>
          </button>
            </>
          )}
        </div>
      </WorkspaceHeader>

      <div
        className={[
          'compress-workspace',
          !pdf
            ? 'ui-empty-workspace'
            : '',
          externalDragging
            ? 'compress-workspace-dragging'
            : '',
        ].filter(Boolean).join(' ')}
        onDragEnter={(event) => {
          if (
            !dataTransferHasFiles(
              event.dataTransfer,
            )
          ) {
            return;
          }

          event.preventDefault();
          setExternalDragging(true);
        }}
        onDragOver={(event) => {
          if (
            !dataTransferHasFiles(
              event.dataTransfer,
            )
          ) {
            return;
          }

          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setExternalDragging(true);
        }}
        onDragLeave={(event) => {
          if (
            event.currentTarget === event.target
          ) {
            setExternalDragging(false);
          }
        }}
        onDrop={(event) => {
          if (
            !dataTransferHasFiles(
              event.dataTransfer,
            )
          ) {
            return;
          }

          event.preventDefault();
          setExternalDragging(false);

          openDroppedFiles(
            Array.from(
              event.dataTransfer.files,
            ),
          );
        }}
      >
        <div className="compress-content">
          <WorkspaceIntro
            eyebrow="Comprimi PDF"
            title="Comprimi il tuo PDF"
            description="Scegli il livello di compressione e confronta la riduzione realmente ottenuta sul documento."
          />

          {!pdf ? (
            <section
              className={[
                'compress-empty-dropzone',
                externalDragging
                  ? 'is-dragging'
                  : '',
              ].filter(Boolean).join(' ')}
              aria-label="Apri un documento PDF da comprimere"
            >
              <div
                className="compress-empty-icon"
                aria-hidden="true"
              >
                <DocumentIcon />

                <span className="compress-empty-badge">
                  <ToolIcon id="compress" />
                </span>
              </div>

              <div className="compress-empty-copy">
                <strong>
                  {loading
                    ? 'Apertura documento...'
                    : 'Trascina qui un PDF'}
                </strong>

                <span>
                  Il documento viene aperto,
                  analizzato e compresso interamente
                  sul dispositivo.
                </span>
              </div>

              <button
                className="primary-button"
                type="button"
                disabled={loading}
                onClick={() =>
                  fileInputRef.current?.click()
                }
              >
                {loading
                  ? 'Apertura...'
                  : 'Scegli PDF'}
              </button>
            </section>
          ) : (
            <>
              <section className="compress-document-card">
                <div className="compress-document-icon">
                  <DocumentIcon />
                </div>

                <div className="compress-document-copy">
                  <strong title={pdf.name}>
                    {pdf.name}
                  </strong>

                  <span>
                    {pageCount}
                    {' '}
                    {pageCount === 1
                      ? 'pagina'
                      : 'pagine'}
                    {' · '}
                    {formatBytes(pdf.size)}
                  </span>

                  <small>
                    Elaborazione locale,
                    nessun caricamento
                  </small>
                </div>

                <button
                  className="secondary-button compact-button"
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() =>
                    fileInputRef.current?.click()
                  }
                >
                  <ReplaceIcon />
                  <span>Sostituisci</span>
                </button>
              </section>

              <section className="compress-result-section" aria-labelledby="compression-analysis-title">
                <h2 id="compression-analysis-title">Analisi del contenuto</h2>
                <p className="ux-panel-intro">Scopri quali risorse occupano spazio e quali immagini il motore attuale può tentare di ricodificare. L’analisi è facoltativa e locale.</p>
                <button className="secondary-button compact-button" type="button" disabled={controlsDisabled}
                  onClick={() => void analyzeDocument()}>{analysisBusy ? 'Analisi in corso…' : analysis ? 'Ricalcola analisi' : 'Analizza contenuto PDF'}</button>
                {analysisBusy && <button className="secondary-button compact-button" type="button" onClick={cancelAnalysis}>Annulla analisi</button>}
                {analysisError && <p role="alert">{analysisError}</p>}
                {analysis && <CompressionAnalysisPanel analysis={analysis}/>}
              </section>

              <section
                className="compress-preset-section"
                aria-labelledby="compress-preset-title"
              >
                <div className="compress-section-heading">
                  <div>
                    <p className="compress-kicker">
                      Scegli il risultato
                    </p>

                    <h2 id="compress-preset-title">
                      Quanto vuoi ridurre il PDF?
                    </h2>

                    <p className="ux-panel-intro">
                      Se non sai quale scegliere,
                      usa “Equilibrata”.
                    </p>
                  </div>

                  <span>
                    {measuredPresetCount > 0
                      ? `${measuredPresetCount} ${
                          measuredPresetCount === 1
                            ? 'risultato confrontato'
                            : 'risultati confrontati'
                        }`
                      : 'Equilibrata è consigliata'}
                  </span>
                </div>

                <div
                  className="compress-preset-grid"
                  role="radiogroup"
                  aria-label="Livello di compressione"
                >
                  {PRESETS.map((option) => {
                    const cachedResult =
                      results[option.id];

                    return (
                      <button
                        key={option.id}
                        className={[
                          'compress-preset-card',
                          preset === option.id
                            ? 'is-active'
                            : '',
                          cachedResult
                            ? 'is-measured'
                            : '',
                        ].filter(Boolean).join(' ')}
                        type="button"
                        role="radio"
                        aria-checked={
                          preset === option.id
                        }
                        disabled={controlsDisabled}
                        onClick={() => {
                          setPreset(option.id);
                          setError(null);
                          setStatusMessage(null);
                        }}
                      >
                        <span className="compress-preset-topline">
                          <span className="ux-title-row">
                            <strong>
                              {option.name}
                            </strong>

                            {option.id === 'recommended' && (
                              <em className="ux-badge">
                                Consigliato
                              </em>
                            )}
                          </span>

                          <small
                            className={
                              cachedResult
                                ? 'is-calculated'
                                : undefined
                            }
                          >
                            {cachedResult
                              ? deltaLabel(
                                  pdf.size,
                                  cachedResult.size,
                                )
                              : option.detail}
                          </small>
                        </span>

                        <span className="compress-preset-description">
                          {option.description}
                        </span>

                        <span className="compress-preset-result">
                          {cachedResult
                            ? `${formatBytes(
                                cachedResult.size,
                              )} · risultato reale`
                            : 'Percentuale calcolata dopo la prova'}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {measuredPresetCount === 3 &&
                  new Set(Object.values(results).map(result => result.size)).size === 1 && (
                    <p className="ux-panel-intro" role="note">
                      I tre livelli hanno ottenuto lo stesso peso. Il documento può essere già
                      ottimizzato oppure contenere elementi che non è sicuro ricodificare.
                      Non viene aggiunta una perdita di qualità solo per differenziare i risultati.
                    </p>
                  )}
              </section>

              <section className="compress-action-panel">
                <div>
                  <p className="compress-kicker">
                    {activeResult
                      ? 'Risultato disponibile'
                      : 'Pronto'}
                  </p>

                  <h2>
                    {busy
                      ? 'Sto comprimendo il PDF...'
                      : activeResult
                        ? 'Vuoi provare di nuovo?'
                        : `Comprimi con “${presetName(preset)}”`}
                  </h2>

                  <p>
                    Il risultato reale viene mostrato
                    prima del download, così puoi
                    confrontare peso e qualità.
                  </p>
                </div>

                <button
                  className="primary-button compress-main-action"
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() =>
                    void compressPdf()
                  }
                >
                  <ToolIcon id="compress" />

                  <span>
                    {busy
                      ? 'Compressione...'
                      : activeResult
                        ? 'Ricalcola'
                        : 'Comprimi PDF'}
                  </span>
                </button>
                {normalBusy && (
                  <button className="secondary-button" type="button" onClick={cancelNormalCompression}>
                    Annulla compressione
                  </button>
                )}
              </section>

              {activeResult && (
                <section
                  className="compress-result-section"
                  aria-labelledby="compress-result-title"
                >
                  <div className="compress-section-heading">
                    <div>
                      <p className="compress-kicker">
                        Risultato reale
                      </p>

                      <h2 id="compress-result-title">
                        {presetName(activeResult.preset)}
                      </h2>
                    </div>

                    <span>
                      Misurato sul documento corrente
                    </span>
                  </div>

                  <div className="compress-stats-grid">
                    <div className="compress-stat-card">
                      <span>Originale</span>

                      <strong>
                        {formatBytes(pdf.size)}
                      </strong>
                    </div>

                    <div className="compress-stat-card">
                      <span>Risultato</span>

                      <strong>
                        {formatBytes(
                          activeResult.size,
                        )}
                      </strong>
                    </div>

                    <div
                      className={[
                        'compress-stat-card',
                        'compress-stat-highlight',
                        activeResult.size > pdf.size
                          ? 'is-negative'
                          : '',
                      ].filter(Boolean).join(' ')}
                    >
                      <span>Variazione reale</span>

                      <strong>
                        {deltaLabel(
                          pdf.size,
                          activeResult.size,
                        )}
                      </strong>
                    </div>
                  </div>

                  <div className="compress-result-actions">
                    <div>
                      <strong>
                        {activeResult.size < pdf.size
                          ? `${formatBytes(
                              pdf.size -
                                activeResult.size,
                            )} risparmiati`
                          : activeResult.size > pdf.size
                            ? `${formatBytes(
                                activeResult.size -
                                  pdf.size,
                              )} in più`
                            : 'Dimensione invariata'}
                      </strong>

                      <span>
                        Gli altri livelli già
                        calcolati restano disponibili
                        nelle card sopra.
                      </span>
                    </div>

                    <button
                      className="primary-button compact-button"
                      type="button"
                      onClick={downloadResult}
                    >
                      <DownloadIcon />
                      <span>
                        {activeResult.size < pdf.size
                          ? 'Scarica PDF'
                          : 'Scarica originale'}
                      </span>
                    </button>
                  </div>
                </section>
              )}

              <section className="compress-result-section" aria-labelledby="visual-compression-title">
                <div className="compress-section-heading">
                  <div>
                    <p className="compress-kicker">Alternativa facoltativa</p>
                    <h2 id="visual-compression-title">Compressione visiva avanzata</h2>
                  </div>
                </div>
                <p className="ux-panel-intro">
                  Per documenti che non si comprimono abbastanza con i tre livelli normali.
                  Ricrea le pagine come immagini, senza caricare file su server.
                  Il nuovo PDF conserva l'aspetto delle pagine renderizzate, ma perde testo selezionabile,
                  collegamenti, moduli, allegati, metadati originali e altre funzioni interattive.
                  I PDF firmati o protetti non vengono riscritti.
                </p>
                <label style={{ display: 'block', marginBlock: '12px' }}>
                  <input type="checkbox" checked={visualConsent} disabled={controlsDisabled}
                    onChange={event => {
                      setVisualConsent(event.target.checked);
                      if (!event.target.checked) setVisualResult(null);
                    }} />
                  {' '}Accetto di creare una copia di sole immagini delle pagine.
                </label>
                <label style={{ display: 'block', marginBlock: '12px' }}>
                  Risoluzione richiesta{' '}
                  <select value={visualDpi} disabled={controlsDisabled}
                    onChange={event => {
                      setVisualDpi(Number(event.target.value) as VisualDpi);
                      setVisualResult(null);
                    }}>
                    <option value={216}>216 DPI — maggiore dettaglio</option>
                    <option value={144}>144 DPI — equilibrata</option>
                    <option value={108}>108 DPI — file più piccolo</option>
                  </select>
                </label>
                <button className="primary-button compact-button" type="button"
                  disabled={controlsDisabled || !visualConsent}
                  onClick={() => void createVisualCopy()}>
                  Crea copia visiva
                </button>
                {visualProgress && (
                  <div>
                    <p role="status">{visualProgress}</p>
                    <button className="secondary-button" type="button"
                      onClick={() => visualAbortRef.current?.abort()}>
                      Annulla copia visiva
                    </button>
                  </div>
                )}
                {visualResult && visualConsent && (
                  <div className="compress-result-actions">
                    <div>
                      <strong>{formatBytes(visualResult.bytes.byteLength)} · {deltaLabel(pdf.size, visualResult.bytes.byteLength)}</strong>
                      <span>{visualResult.pages} pagine · almeno {visualResult.minDpi} DPI.
                        {visualResult.minDpi < visualDpi ? ' Risoluzione ridotta per rispettare i limiti di memoria.' : ''}
                        {' '}Controlla il documento prima di usarlo.
                      </span>
                    </div>
                    {visualUseful ? (
                      <button className="primary-button compact-button" type="button" disabled={controlsDisabled}
                        onClick={() => downloadPdf(visualResult.bytes, `${baseFileName(pdf.name)}-copia-visiva.pdf`)}>
                        <DownloadIcon /> Scarica copia visiva
                      </button>
                    ) : <p>Un livello normale ha prodotto un file più conveniente.</p>}
                  </div>
                )}
              </section>
            </>
          )}

          {error && (
            <div
              className="compress-message compress-error"
              role="alert"
            >
              {error}
            </div>
          )}

          {statusMessage && (
            <div
              className="compress-message compress-success"
              role="status"
            >
              {statusMessage}
            </div>
          )}

          <div className="compress-privacy-note">
            <ShieldIcon />

            <span>
              Nessun caricamento. Tutta
              l'elaborazione avviene sul dispositivo.
              La riduzione dipende dal contenuto del
              PDF e da quanto il file originale è
              già ottimizzato.
            </span>
          </div>
        </div>
      </div>
    </main>
  );
}