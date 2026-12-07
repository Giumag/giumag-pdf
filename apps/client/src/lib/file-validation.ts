// File selection hints are not a guarantee of document validity.
// Preserve the individual parser's rules, especially for Repair and Unlock.
export function acceptsPdf(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

export function dataTransferHasFiles(dataTransfer: Pick<DataTransfer, 'types'>): boolean {
  return Array.from(dataTransfer.types).includes('Files');
}

// Preserve the existing 1024-byte header search and support leading bytes.
export function hasPdfHeader(bytes: Uint8Array): boolean {
  return new TextDecoder('ascii').decode(bytes.subarray(0, 1024)).includes('%PDF-');
}
