import { WorkerSession } from './worker-session';
import type {
  PdfProtectionInfo,
} from '@giumag/pdf-engine';

type WorkerRequest =
  | {
      id: number;
      type: 'inspect';
      bytes: ArrayBuffer;
    }
  | {
      id: number;
      type: 'unlock';
      bytes: ArrayBuffer;
      password: string;
    };

type WorkerResponse =
  | {
      id: number;
      ok: true;
      type: 'inspect';
      info: PdfProtectionInfo;
    }
  | {
      id: number;
      ok: true;
      type: 'unlock';
      bytes: ArrayBuffer;
    }
  | {
      id: number;
      ok: false;
      message: string;
    };

let session: WorkerSession | null = null;

function getSession() {
  if (!session || session.isClosed) {
    session = new WorkerSession(
      new Worker(new URL('../workers/unlock-pdf.worker.ts', import.meta.url), {
        type: 'module', name: 'giumag-unlock-pdf',
      }),
      'Sblocca PDF',
    );
  }
  return session;
}

function copiedBuffer(
  bytes: Uint8Array,
) {
  const copy =
    new Uint8Array(
      bytes.byteLength,
    );

  copy.set(bytes);

  return copy.buffer;
}

type WorkerRequestWithoutId =
  | Omit<
      Extract<
        WorkerRequest,
        {
          type: 'inspect';
        }
      >,
      'id'
    >
  | Omit<
      Extract<
        WorkerRequest,
        {
          type: 'unlock';
        }
      >,
      'id'
    >;

async function run(request: WorkerRequestWithoutId): Promise<WorkerResponse> {
  return getSession().request(request, [request.bytes], data => {
    const response = data as WorkerResponse;
    if (response.ok === false) throw new Error(response.message);
    if (response.ok !== true || response.type !== request.type) throw new Error('Risposta Sblocca PDF non valida.');
    if (response.type !== 'inspect' && !(response.bytes instanceof ArrayBuffer)) throw new Error('Risposta Sblocca PDF non valida.');
    if (response.type === 'inspect' && (!response.info || typeof response.info !== 'object')) throw new Error('Risposta Sblocca PDF non valida.');
    return { value: response };
  });
}

export async function inspectUnlockPdfProtection(
  bytes: Uint8Array,
) {
  const response =
    await run({
      type: 'inspect',
      bytes:
        copiedBuffer(bytes),
    });

  if (
    !response.ok ||
    response.type !==
      'inspect'
  ) {
    throw new Error(
      'Risposta inattesa dal motore di sblocco.',
    );
  }

  return response.info;
}

export async function unlockPdfInWorker(
  bytes: Uint8Array,
  password: string,
) {
  const response =
    await run({
      type: 'unlock',
      bytes:
        copiedBuffer(bytes),
      password,
    });

  if (
    !response.ok ||
    response.type !==
      'unlock'
  ) {
    throw new Error(
      'Risposta inattesa dal motore di sblocco.',
    );
  }

  return new Uint8Array(
    response.bytes,
  );
}

export function terminateUnlockPdfWorker() {
  session?.close();
  session = null;
}
