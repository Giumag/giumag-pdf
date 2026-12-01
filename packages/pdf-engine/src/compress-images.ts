import {
  PDFArray,
  PDFDocument,
  PDFNull,
  PDFName,
  PDFNumber,
  PDFRawStream,
} from 'pdf-lib';
import { decodeFlateRgb, flatePredictor } from './compress-flate';

export type ImageCompressionPreset =
  | 'recommended'
  | 'strong';

interface ImageCompressionProfile {
  maxSide: number;
  quality: number;
}

const PROFILES: Record<
  ImageCompressionPreset,
  ImageCompressionProfile
> = {
  recommended: {
    maxSide: 1800,
    quality: 78,
  },
  strong: {
    maxSide: 1200,
    quality: 58,
  },
};

/** Decode the outer ASCII85 layer, leaving the embedded JPEG untouched. */
export function decodeAscii85Pdf(
  source: Uint8Array,
): Uint8Array {
  const result: number[] = [];
  const group: number[] = [];
  let terminated = false;

  const appendGroup = (values: number[], count: number) => {
    let word = 0;

    for (const digit of values) {
      word = word * 85 + digit;
    }

    if (word > 0xffffffff) {
      throw new Error('Sequenza ASCII85 non valida.');
    }

    for (let index = 0; index < count; index += 1) {
      result.push((word >>> (24 - index * 8)) & 0xff);
    }
  };

  for (let index = 0; index < source.byteLength; index += 1) {
    const byte = source[index];

    if (
      byte === 0 || byte === 9 || byte === 10 ||
      byte === 12 || byte === 13 || byte === 32
    ) {
      continue;
    }

    if (byte === 126 && source[index + 1] === 62) {
      terminated = true;
      break;
    }

    if (byte === 122 && group.length === 0) {
      result.push(0, 0, 0, 0);
      continue;
    }

    if (byte < 33 || byte > 117) {
      throw new Error('Sequenza ASCII85 non valida.');
    }

    group.push(byte - 33);

    if (group.length === 5) {
      appendGroup(group, 4);
      group.length = 0;
    }
  }

  if (!terminated || group.length === 1) {
    throw new Error('Sequenza ASCII85 incompleta.');
  }

  if (group.length > 1) {
    const length = group.length;

    while (group.length < 5) {
      group.push(84);
    }

    appendGroup(group, length - 1);
  }

  return new Uint8Array(result);
}

type ImageEncoding = 'jpeg' | 'ascii85-jpeg' | 'flate';

function imageEncoding(stream: PDFRawStream): ImageEncoding | undefined {
  const dict = stream.dict;
  if (
    dict.lookup(PDFName.of('Subtype'))?.toString() !== '/Image' ||
    dict.lookup(PDFName.of('ColorSpace'))?.toString() !== '/DeviceRGB' ||
    dict.lookup(PDFName.of('BitsPerComponent'))?.toString() !== '8'
  ) {
    return undefined;
  }

  // Preserve special image semantics; do not flatten masks or color profiles.
  if (['SMask', 'Mask', 'ImageMask', 'Decode', 'SMaskInData',
       'Alternates', 'Matte', 'OPI'].some(key => dict.has(PDFName.of(key)))) {
    return undefined;
  }

  const width = dict.lookup(PDFName.of('Width'));
  const height = dict.lookup(PDFName.of('Height'));
  if (!(width instanceof PDFNumber) || !(height instanceof PDFNumber) ||
      !Number.isSafeInteger(width.asNumber()) || !Number.isSafeInteger(height.asNumber()) ||
      width.asNumber() <= 0 || height.asNumber() <= 0 ||
      width.asNumber() * height.asNumber() > 16_000_000) {
    return undefined;
  }

  const filter = dict.lookup(PDFName.of('Filter'));
  const filters = filter instanceof PDFArray
    ? Array.from({ length: filter.size() }, (_, i) => filter.lookup(i)?.toString())
    : [filter?.toString()];

  const parms = dict.lookup(PDFName.of('DecodeParms'));
  if (filters.length === 1 && filters[0] === '/FlateDecode') {
    // Includes both /Filter /FlateDecode and /Filter [/FlateDecode].
    return flatePredictor(stream) !== undefined ? 'flate' : undefined;
  }

  if (parms && parms !== PDFNull) return undefined;
  if (filters.length === 1 && filters[0] === '/DCTDecode') return 'jpeg';
  if (filters.length === 2 && filters[0] === '/ASCII85Decode' &&
      filters[1] === '/DCTDecode') return 'ascii85-jpeg';
  return undefined;
}

function copyArrayBuffer(
  bytes: Uint8Array,
): ArrayBuffer {
  const copy =
    new Uint8Array(bytes.byteLength);

  copy.set(bytes);

  return copy.buffer;
}

export async function recompressEmbeddedJpegs(
  file: Uint8Array,
  preset: ImageCompressionPreset,
): Promise<Uint8Array> {
  const profile = PROFILES[preset];

  const doc = await PDFDocument.load(
    file,
    {
      updateMetadata: false,
    },
  );

  const targets = doc.context
    .enumerateIndirectObjects()
    .filter(
      (
        entry,
      ): entry is [
        typeof entry[0],
        PDFRawStream,
      ] => (
        entry[1] instanceof PDFRawStream &&
        imageEncoding(entry[1]) !== undefined
      ),
    );

  /*
   * Importiamo i WASM solo se il PDF contiene
   * effettivamente immagini compatibili.
   *
   * Questo mantiene i PDF testuali/vettoriali
   * sul percorso leggero.
   */
  if (targets.length === 0) {
    return file;
  }

  const [
    jpegModule,
    resizeModule,
  ] = await Promise.all([
    import('@jsquash/jpeg'),
    import('@jsquash/resize'),
  ]);

  const {
    decode,
    encode,
  } = jpegModule;

  const resize = resizeModule.default;

  let changed = false;
  let succeeded = 0;
  let failed = 0;

  for (const [ref, stream] of targets) {
    try {
      const original = stream.contents;
      const encoding = imageEncoding(stream);
      let imageData = encoding === 'flate'
        ? await decodeFlateRgb(stream)
        : await decode(copyArrayBuffer(
            encoding === 'ascii85-jpeg' ? decodeAscii85Pdf(original) : original,
          ));

      // Do not change the declared geometry for inconsistent JPEG streams.
      const width = stream.dict.lookup(PDFName.of('Width')) as PDFNumber;
      const height = stream.dict.lookup(PDFName.of('Height')) as PDFNumber;
      if (imageData.width !== width.asNumber() || imageData.height !== height.asNumber()) {
        throw new Error('Dimensioni immagine non coerenti.');
      }

      const longestSide =
        Math.max(
          imageData.width,
          imageData.height,
        );

      if (longestSide > profile.maxSide) {
        const scale =
          profile.maxSide /
          longestSide;

        const width =
          Math.max(
            1,
            Math.round(
              imageData.width * scale,
            ),
          );

        const height =
          Math.max(
            1,
            Math.round(
              imageData.height * scale,
            ),
          );

        imageData = await resize(
          imageData,
          {
            width,
            height,
            method: 'lanczos3',
          },
        );
      }

      const encodedBuffer =
        await encode(
          imageData,
          {
            quality: profile.quality,
          },
        );

      const encoded =
        new Uint8Array(encodedBuffer);
      succeeded += 1;

      /*
       * Non sostituiamo l'immagine se il guadagno
       * è trascurabile o inesistente.
       *
       * Oltre a evitare lavoro inutile, questo impedisce
       * di peggiorare PDF già ben ottimizzati.
       */
      const minimumUsefulSaving =
        Math.max(
          256,
          Math.round(
            original.byteLength * 0.005,
          ),
        );

      if (
        encoded.byteLength >=
        original.byteLength -
          minimumUsefulSaving
      ) {
        continue;
      }

      const dict = stream.dict;

      /*
       * Il nuovo stream è un JPEG RGB 8 bit:
       * la dictionary PDF deve descrivere
       * esattamente i nuovi dati.
       */
      dict.set(
        PDFName.of('Filter'),
        PDFName.of('DCTDecode'),
      );

      dict.set(
        PDFName.of('ColorSpace'),
        PDFName.of('DeviceRGB'),
      );

      dict.set(
        PDFName.of('BitsPerComponent'),
        PDFNumber.of(8),
      );

      dict.set(
        PDFName.of('Width'),
        PDFNumber.of(imageData.width),
      );

      dict.set(
        PDFName.of('Height'),
        PDFNumber.of(imageData.height),
      );

      dict.set(
        PDFName.of('Length'),
        PDFNumber.of(encoded.byteLength),
      );

      /*
       * Questi parametri appartenevano al vecchio
       * encoding e non devono sopravvivere.
       */
      dict.delete(
        PDFName.of('DecodeParms'),
      );

      dict.delete(
        PDFName.of('Decode'),
      );

      doc.context.assign(
        ref,
        PDFRawStream.of(
          dict,
          encoded,
        ),
      );

      changed = true;
    } catch {
      // Preserve problematic images; do not report an engine-wide failure as success.
      failed += 1;
    }
  }

  if (failed > 0) {
    console.warn('GiumagPDF: image compression skipped failed images.', { failed, succeeded });
    if (succeeded === 0) {
      throw new Error('La compressione delle immagini non è riuscita. Prova il livello Qualità migliore per preservare il documento.');
    }
  }

  if (!changed) {
    return file;
  }

  // Un trailer classico con /Root esplicito evita di affidare
  // al passaggio qpdf successivo uno stream di oggetti PDF.
  // qpdf generera' object streams nell'output finale, se possibile.
  return doc.save({
    useObjectStreams: false,
    addDefaultPage: false,
    updateFieldAppearances: false,
  });
}