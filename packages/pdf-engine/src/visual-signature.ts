import { PDFDocument, degrees } from 'pdf-lib';

export type VisualSignatureMimeType =
  | 'image/png'
  | 'image/jpeg';

export interface VisualSignaturePlacement {
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ApplyVisualSignatureOptions {
  pdfBytes: Uint8Array;
  signatureBytes: Uint8Array;
  mimeType: VisualSignatureMimeType;
  placements: VisualSignaturePlacement[];
}

function assertNormalized(
  value: number,
  label: string,
): void {
  if (
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    throw new Error(
      `${label} deve essere compreso tra 0 e 1.`,
    );
  }
}

function validatePlacement(
  placement: VisualSignaturePlacement,
  pageCount: number,
): void {
  if (
    !Number.isInteger(placement.pageIndex) ||
    placement.pageIndex < 0 ||
    placement.pageIndex >= pageCount
  ) {
    throw new Error(
      `Pagina firma non valida: ${placement.pageIndex + 1}.`,
    );
  }

  assertNormalized(placement.x, 'x');
  assertNormalized(placement.y, 'y');
  assertNormalized(placement.width, 'width');
  assertNormalized(placement.height, 'height');

  if (
    placement.width <= 0 ||
    placement.height <= 0
  ) {
    throw new Error(
      'La firma deve avere dimensioni maggiori di zero.',
    );
  }

  if (
    placement.x + placement.width > 1.000001 ||
    placement.y + placement.height > 1.000001
  ) {
    throw new Error(
      'La firma deve rimanere entro i limiti della pagina.',
    );
  }
}

export async function applyVisualSignature(
  options: ApplyVisualSignatureOptions,
): Promise<Uint8Array> {
  if (options.pdfBytes.byteLength === 0) {
    throw new Error('Il PDF è vuoto.');
  }

  if (options.signatureBytes.byteLength === 0) {
    throw new Error('La firma è vuota.');
  }

  if (options.placements.length === 0) {
    throw new Error(
      'Aggiungi almeno una firma prima di esportare.',
    );
  }

  const document = await PDFDocument.load(
    options.pdfBytes,
  );

  const pages = document.getPages();

  for (const placement of options.placements) {
    validatePlacement(
      placement,
      pages.length,
    );
  }

  const image =
    options.mimeType === 'image/png'
      ? await document.embedPng(
          options.signatureBytes,
        )
      : await document.embedJpg(
          options.signatureBytes,
        );

  for (const placement of options.placements) {
    const page = pages[placement.pageIndex];
    // Placement is normalized to the displayed page (PDF.js viewport),
    // not to the unrotated MediaBox. Use the same visible box intersection.
    const media = page.getMediaBox();
    const crop = page.getCropBox();
    const left = Math.max(media.x, crop.x);
    const bottom = Math.max(media.y, crop.y);
    const right = Math.min(media.x + media.width, crop.x + crop.width);
    const top = Math.min(media.y + media.height, crop.y + crop.height);
    const box = right > left && top > bottom
      ? { x: left, y: bottom, width: right - left, height: top - bottom }
      : media;
    const angle = ((page.getRotation().angle % 360) + 360) % 360;
    const rotation = angle % 90 === 0 ? angle : 0;
    const sideways = rotation === 90 || rotation === 270;
    const visualWidth = sideways ? box.height : box.width;
    const visualHeight = sideways ? box.width : box.height;
    const width = placement.width * visualWidth;
    const height = placement.height * visualHeight;
    const u = placement.x * visualWidth;
    const v = placement.y * visualHeight + height;

    // Transform the image's lower-left corner from top-left visual space
    // into PDF coordinates, then cancel the page's clockwise rotation.
    let x = box.x + u;
    let y = box.y + box.height - v;
    if (rotation === 90) {
      x = box.x + v;
      y = box.y + u;
    } else if (rotation === 180) {
      x = box.x + box.width - u;
      y = box.y + v;
    } else if (rotation === 270) {
      x = box.x + box.width - v;
      y = box.y + box.height - u;
    }

    page.drawImage(image, { x, y, width, height, rotate: degrees(rotation) });
  }

  return document.save();
}