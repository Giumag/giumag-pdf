import { acceptsPdf } from '../lib/file-validation';
import { downloadPdf } from '../lib/download';
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
} from 'react';

import { formatBytes } from '../lib/format-bytes';

import {
  repairPdfInWorker,
} from '../lib/repair-pdf-worker';

import {
  DocumentIcon,
  ReplaceIcon,
  ShieldIcon,
} from './Icons';

import {
  WorkspaceHeader,
  WorkspaceIntro,
} from './ui/WorkspaceChrome';

interface RepairPdfWorkspaceProps {
  onClose: () => void;
}

interface RepairResult {
  bytes: Uint8Array;
  size: number;
}

function repairedFileName(
  originalName: string,
) {
  const base =
    originalName.replace(
      /\.pdf$/i,
      '',
    );

  return `${base}-riparato.pdf`;
}

export function RepairPdfWorkspace({
  onClose,
}: RepairPdfWorkspaceProps) {
  const inputRef =
    useRef<HTMLInputElement>(
      null,
    );

  const [file, setFile] =
    useState<File | null>(
      null,
    );

  const [bytes, setBytes] =
    useState<Uint8Array | null>(
      null,
    );

  const [dragActive, setDragActive] =
    useState(false);

  const [repairing, setRepairing] =
    useState(false);

  const [error, setError] =
    useState<string | null>(
      null,
    );

  const [result, setResult] =
    useState<RepairResult | null>(
      null,
    );

  const mountedRef = useRef(true);
  const operationRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      operationRef.current?.abort();
      operationRef.current = null;
    };
  }, []);

  const selectFile = async (
    nextFile: File,
  ) => {
    if (!mountedRef.current || operationRef.current) return;
    if (!acceptsPdf(nextFile)) {
      setError(
        'Seleziona un file PDF.',
      );

      return;
    }

    try {
      const nextBytes =
        new Uint8Array(
          await nextFile.arrayBuffer(),
        );

      if (!mountedRef.current || operationRef.current) return;

      if (
        nextBytes.byteLength === 0
      ) {
        throw new Error(
          'Il file selezionato è vuoto.',
        );
      }

      setFile(nextFile);
      setBytes(nextBytes);
      setResult(null);
      setError(null);
    } catch (caught) {
      if (!mountedRef.current || operationRef.current) return;
      setError(
        caught instanceof Error
          ? caught.message
          : 'Impossibile leggere il PDF.',
      );
    }
  };

  const replaceFile = () => {
    if (repairing) {
      return;
    }

    inputRef.current?.click();
  };

  const handleDrop = (
    event:
      DragEvent<HTMLDivElement>,
  ) => {
    event.preventDefault();

    setDragActive(false);

    if (repairing) {
      return;
    }

    const dropped =
      event.dataTransfer.files?.[0];

    if (dropped) {
      void selectFile(
        dropped,
      );
    }
  };

  const repair = async () => {
    if (
      !file ||
      !bytes ||
      repairing ||
      !mountedRef.current ||
      operationRef.current
    ) {
      return;
    }

    const controller = new AbortController();
    operationRef.current = controller;
    setRepairing(true);
    setError(null);
    setResult(null);

    try {
      const repaired =
        await repairPdfInWorker(
          bytes,
          controller.signal,
        );

      if (!mountedRef.current || controller.signal.aborted) return;

      const nextResult = {
        bytes: repaired,
        size:
          repaired.byteLength,
      };

      setResult(
        nextResult,
      );

      downloadPdf(
        repaired,
        repairedFileName(
          file.name,
        ),
      );
    } catch (caught) {
      if (!mountedRef.current || controller.signal.aborted) return;
      setError(
        caught instanceof Error
          ? caught.message
          : 'Impossibile riparare il PDF.',
      );
    } finally {
      if (operationRef.current === controller) {
        operationRef.current = null;
        if (mountedRef.current) setRepairing(false);
      }
    }
  };

  return (
    <section
      className="workspace-shell repair-shell"
      aria-busy={repairing}
    >
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(event) => {
          const selected =
            event.target.files?.[0];

          if (selected) {
            void selectFile(
              selected,
            );
          }

          event.currentTarget.value =
            '';
        }}
      />

            <WorkspaceHeader empty={!file}>
        <button
          className="brand-button"
          type="button"
          onClick={onClose}
          aria-label="Torna alla home di Giumag PDF"
        >
          <span className="brand-mark">
            G
          </span>

          <span>
            Giumag PDF
          </span>
        </button>

        {file ? (
          <div className="document-title">
            <strong>
              Ripara PDF
            </strong>

            <span>
              <ShieldIcon />
              {formatBytes(file.size)} · locale
            </span>
          </div>
        ) : null}

        <div className="topbar-actions">
          {!file ? (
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
                type="button"
                className="secondary-button compact-button"
                disabled={repairing}
                onClick={
                  replaceFile
                }
              >
                <ReplaceIcon />
                Sostituisci PDF
              </button>

              <button
                type="button"
                className="primary-button compact-button"
                disabled={
                  repairing ||
                  !bytes
                }
                onClick={() => {
                  void repair();
                }}
              >
                {repairing
                  ? 'Riparazione…'
                  : 'Ripara PDF'}
              </button>
            </>
          )}
        </div>
      </WorkspaceHeader>

      <main className="repair-main">
                <WorkspaceIntro
          eyebrow="Ripara PDF"
          title="Prova a recuperare un PDF danneggiato"
          description="Riscrive la struttura del documento e prova a recuperare i problemi riparabili, interamente sul dispositivo."
        />

        <div className="repair-local-note">
          <ShieldIcon />

          <div>
            <strong>
              Elaborazione completamente locale
            </strong>

            <span>
              Il motore qpdf tenta di recuperare i problemi
              strutturali riparabili. Un file gravemente corrotto
              può comunque non essere recuperabile.
            </span>
          </div>
        </div>

        {error ? (
          <div
            className="repair-message repair-message-error"
            role="alert"
          >
            <strong>
              Riparazione non completata
            </strong>

            <span>
              {error}
            </span>
          </div>
        ) : null}

        {!file ? (
          <div
            className={
              dragActive
                ? 'repair-dropzone is-dragging'
                : 'repair-dropzone'
            }
            onDragEnter={(event) => {
              event.preventDefault();
              setDragActive(true);
            }}
            onDragOver={(event) => {
              event.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={(event) => {
              event.preventDefault();

              if (
                event.currentTarget ===
                event.target
              ) {
                setDragActive(false);
              }
            }}
            onDrop={handleDrop}
            onClick={() => {
              inputRef.current?.click();
            }}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' ||
                event.key === ' '
              ) {
                event.preventDefault();

                inputRef.current?.click();
              }
            }}
            role="button"
            tabIndex={0}
          >
            <div className="repair-dropzone-icon">
              <DocumentIcon />
            </div>

            <div className="repair-dropzone-copy">
              <span className="repair-dropzone-label">
                PDF da riparare
              </span>

              <h2>
                Trascina qui il PDF danneggiato
              </h2>

              <p>
                oppure selezionalo dal dispositivo
              </p>
            </div>

            <button
              type="button"
              className="primary-button"
              onClick={(event) => {
                event.stopPropagation();

                inputRef.current?.click();
              }}
            >
              Scegli PDF
            </button>
          </div>
        ) : (
          <div className="repair-file-card">
            <div className="repair-file-icon">
              <DocumentIcon />
            </div>

            <div className="repair-file-copy">
              <span className="repair-file-label">
                PDF selezionato
              </span>

              <strong>
                {file.name}
              </strong>

              <small>
                {formatBytes(
                  file.size,
                )}
              </small>
            </div>

            <div className="repair-file-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={repairing}
                onClick={
                  replaceFile
                }
              >
                Sostituisci
              </button>

              <button
                type="button"
                className="primary-button"
                disabled={
                  repairing ||
                  !bytes
                }
                onClick={() => {
                  void repair();
                }}
              >
                {repairing
                  ? 'Riparazione in corso…'
                  : 'Ripara e scarica'}
              </button>
            </div>
          </div>
        )}

        {repairing ? (
          <div className="repair-progress-card">
            <div className="repair-progress-heading">
              <div>
                <strong>
                  Analisi e ricostruzione in corso
                </strong>

                <span>
                  qpdf sta riscrivendo la struttura del documento.
                </span>
              </div>

              <span>
                Attendi…
              </span>
            </div>

            <div className="repair-progress-track">
              <div className="repair-progress-bar" />
            </div>
          </div>
        ) : null}

        {result && file ? (
          <div className="repair-message repair-message-success">
            <div>
              <strong>
                PDF riscritto correttamente
              </strong>

              <span>
                Il download è partito automaticamente.
                Risultato: {formatBytes(result.size)}.
              </span>
            </div>

            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                downloadPdf(
                  result.bytes,
                  repairedFileName(
                    file.name,
                  ),
                );
              }}
            >
              Scarica di nuovo
            </button>
          </div>
        ) : null}

        <section className="repair-explanation">
          <div>
            <span className="repair-explanation-number">
              1
            </span>

            <strong>
              Legge la struttura
            </strong>

            <p>
              qpdf analizza oggetti, riferimenti e cross-reference
              table del documento.
            </p>
          </div>

          <div>
            <span className="repair-explanation-number">
              2
            </span>

            <strong>
              Ricostruisce ciò che può
            </strong>

            <p>
              Le incongruenze strutturali recuperabili vengono
              corrette durante la riscrittura.
            </p>
          </div>

          <div>
            <span className="repair-explanation-number">
              3
            </span>

            <strong>
              Crea un nuovo PDF
            </strong>

            <p>
              Il risultato viene scaricato come file separato,
              senza sovrascrivere l’originale.
            </p>
          </div>
        </section>
      </main>
    </section>
  );
}