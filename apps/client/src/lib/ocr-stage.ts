// Tesseract's terminate() does not settle already outstanding jobs.
// Bound the caller's wait independently and dispose late initialization results.
export function awaitOcrStage<T>(
  start: () => Promise<T>,
  signal: AbortSignal,
  timeoutMs: number,
  timeoutMessage: string,
  onLateSuccess?: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function cleanup() {
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
    function fail(error: unknown) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    }
    function onAbort() { fail(signal.reason); }
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => fail(new Error(timeoutMessage)), timeoutMs);
    try {
      start().then(value => {
        if (settled) {
          try { onLateSuccess?.(value); } catch { /* Cleanup must not mask cancellation. */ }
          return;
        }
        settled = true;
        cleanup();
        resolve(value);
      }, fail);
    } catch (error) {
      fail(error);
    }
  });
}
