// Keep the URL alive briefly so browsers can consume the local download.
const DOWNLOAD_URL_LIFETIME_MS = 1500;

export function downloadBytes(bytes: Uint8Array, mimeType: string, fileName: string): void {
  // Copy precisely the visible byte range, even for a subarray.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  let anchor: HTMLAnchorElement | undefined;
  try {
    anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    try {
      anchor?.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
    }
  }
}

export function downloadPdf(bytes: Uint8Array, fileName: string): void {
  downloadBytes(bytes, 'application/pdf', fileName);
}
