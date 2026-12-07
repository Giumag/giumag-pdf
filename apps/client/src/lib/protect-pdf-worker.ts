import { WorkerSession } from './worker-session';
import type {
  PdfProtectionInfo,
  ProtectPdfOptions,
} from '@giumag/pdf-engine';

type WorkerRequest =
  | {
      id: number;
      type: 'inspect';
      bytes: ArrayBuffer;
      password?: string;
    }
  | {
      id: number;
      type: 'protect';
      bytes: ArrayBuffer;
      options: ProtectPdfOptions;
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
      type: 'protect';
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
      new Worker(new URL('../workers/protect-pdf.worker.ts', import.meta.url), {
        type: 'module', name: 'giumag-protect-pdf',
      }),
      'Proteggi PDF',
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
          type: 'protect';
        }
      >,
      'id'
    >;

async function run(request: WorkerRequestWithoutId): Promise<WorkerResponse> {
  return getSession().request(request, [request.bytes], data => {
    const response = data as WorkerResponse;
    if (response.ok === false) throw new Error(response.message);
    if (response.ok !== true || response.type !== request.type) throw new Error('Risposta Proteggi PDF non valida.');
    if (response.type !== 'inspect' && !(response.bytes instanceof ArrayBuffer)) throw new Error('Risposta Proteggi PDF non valida.');
    if (response.type === 'inspect' && (!response.info || typeof response.info !== 'object')) throw new Error('Risposta Proteggi PDF non valida.');
    return { value: response };
  });
}

export async function inspectPdfProtection(
  bytes: Uint8Array,
  password?: string,
) {
  const request:
    Omit<
      Extract<
        WorkerRequest,
        {
          type: 'inspect';
        }
      >,
      'id'
    > = {
      type: 'inspect',
      bytes:
        copiedBuffer(bytes),
      ...(password !== undefined
        ? {
            password,
          }
        : {}),
    };

  const response =
    await run(
      request,
    );

  if (
    !response.ok ||
    response.type !==
      'inspect'
  ) {
    throw new Error(
      'Risposta inattesa dal motore di protezione.',
    );
  }

  return response.info;
}

export async function protectPdfInWorker(
  bytes: Uint8Array,
  options: ProtectPdfOptions,
) {
  const response =
    await run({
      type: 'protect',
      bytes:
        copiedBuffer(bytes),
      options,
    });

  if (
    !response.ok ||
    response.type !==
      'protect'
  ) {
    throw new Error(
      'Risposta inattesa dal motore di protezione.',
    );
  }

  return new Uint8Array(
    response.bytes,
  );
}

export function terminateProtectPdfWorker() {
  session?.close();
  session = null;
}
