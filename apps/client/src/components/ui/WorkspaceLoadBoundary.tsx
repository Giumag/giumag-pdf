import { Component, Suspense, type ReactNode } from 'react';
import { WorkspaceHeader, WorkspaceIntro } from './WorkspaceChrome';

interface Props {
  children: ReactNode;
  onClose: () => void;
}

function WorkspaceLoadState({ onClose, failed = false }: { onClose: () => void; failed?: boolean }) {
  return (
    <main className="workspace-shell" aria-busy={!failed}>
      <WorkspaceHeader empty>
        <button type="button" className="brand-button" aria-label="Torna alla home di Giumag PDF" onClick={onClose}>
          <span className="brand-mark" aria-hidden="true">G</span>
          <span>Giumag PDF</span>
        </button>
        <button type="button" className="secondary-button coherence-close-button" onClick={onClose}>Chiudi</button>
      </WorkspaceHeader>
      <WorkspaceIntro
        eyebrow="Giumag PDF"
        title={failed ? 'Strumento non disponibile' : 'Apertura dello strumento'}
        description={failed ? 'Torna alla home oppure ricarica l’applicazione. I file originali restano sul dispositivo.' : 'Caricamento delle risorse locali…'}
      />
      {failed ? (
        <div role="alert">
          <p>Non è stato possibile aprire o mantenere attivo lo strumento. Ricaricando, le modifiche non esportate andranno perse.</p>
          <button type="button" className="secondary-button" onClick={() => window.location.reload()}>Ricarica applicazione</button>
        </div>
      ) : <p role="status">Caricamento dello strumento…</p>}
    </main>
  );
}

export class WorkspaceLoadBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    const { children, onClose } = this.props;
    if (this.state.failed) return <WorkspaceLoadState onClose={onClose} failed />;
    return <Suspense fallback={<WorkspaceLoadState onClose={onClose} />}>{children}</Suspense>;
  }
}
