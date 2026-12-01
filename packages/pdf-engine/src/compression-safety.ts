import { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream, type PDFObject } from 'pdf-lib';

const name = PDFName.of;

/** Do not rewrite encrypted or recognizably signed documents. This is a
 * conservative structural check, not a cryptographic signature validator. */
export async function assertCompressionAllowed(bytes: Uint8Array, visual = false): Promise<void> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    throw new Error('Impossibile verificare la struttura del PDF. Ripara il documento prima di comprimerlo.');
  }
  if (doc.isEncrypted) {
    throw new Error('Il PDF è protetto. Sbloccalo con la password autorizzata prima di comprimerlo.');
  }
  const pending: PDFObject[] = [doc.catalog, ...doc.context.enumerateIndirectObjects().map(([, object]) => object)];
  const visited = new Set<PDFObject>();
  while (pending.length) {
    const object = pending.pop()!;
    if (visited.has(object)) continue;
    visited.add(object);
    const dict = object instanceof PDFStream ? object.dict : object;
    if (dict instanceof PDFDict) {
      const type = dict.lookup(name('Type'))?.toString();
      if (type === '/Sig' || type === '/DocTimeStamp' ||
          (dict.has(name('ByteRange')) && dict.has(name('Contents'))) ||
          dict.has(name('DocMDP')) || dict.has(name('UR3'))) {
        throw new Error('Il PDF contiene una firma digitale o una certificazione. La compressione potrebbe invalidarla: conserva il documento originale.');
      }
      if (visual && dict.has(name('XFA'))) {
        throw new Error('Il PDF contiene un modulo XFA. La copia visiva non può garantirne la rappresentazione completa.');
      }
      for (const [, value] of dict.entries()) {
        if (value instanceof PDFDict || value instanceof PDFArray || value instanceof PDFStream) pending.push(value);
      }
    } else if (dict instanceof PDFArray) {
      for (const value of dict.asArray()) {
        if (value instanceof PDFDict || value instanceof PDFArray || value instanceof PDFStream) pending.push(value);
      }
    }
  }
}
