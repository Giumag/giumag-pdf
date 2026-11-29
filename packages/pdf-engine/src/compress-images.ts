import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
} from 'pdf-lib';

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

function isJpegImageStream(
  stream: PDFRawStream,
): boolean {
  const dict = stream.dict;

  if (
    dict.get(PDFName.of('Subtype'))?.toString() !== '/Image' ||
    dict.get(PDFName.of('ColorSpace'))?.toString() !== '/DeviceRGB' ||
    dict.get(PDFName.of('BitsPerComponent'))?.toString() !== '8'
  ) {
    return false;
  }

  // Non reinterpretare maschere, profili colore o parametri speciali.
  if (
    dict.has(PDFName.of('SMask')) ||
    dict.has(PDFName.of('Mask')) ||
    dict.has(PDFName.of('ImageMask')) ||
    dict.has(PDFName.of('Decode')) ||
    dict.has(PDFName.of('DecodeParms'))
  ) {
    return false;
  }

  const filter = dict.get(PDFName.of('Filter'));

  if (filter?.toString() === '/DCTDecode') {
    return true;
  }

  // Diffuso nei PDF scannerizzati e generati da ReportLab.
  return (
    filter instanceof PDFArray &&
    filter.size() === 2 &&
    filter.get(0)?.toString() === '/ASCII85Decode' &&
    filter.get(1)?.toString() === '/DCTDecode'
  );
}

function jpegContents(stream: PDFRawStream): Uint8Array {
  const filter = stream.dict.get(PDFName.of('Filter'));

  return filter instanceof PDFArray
    ? decodeAscii85Pdf(stream.contents)
    : stream.contents;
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
        isJpegImageStream(entry[1])
      ),
    );

  /*
   * Importiamo i WASM solo se il PDF contiene
   * effettivamente JPEG compatibili.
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

  for (const [ref, stream] of targets) {
    try {
      const original = stream.contents;
      const jpeg = jpegContents(stream);

      let imageData = await decode(
        copyArrayBuffer(jpeg),
      );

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
      /*
       * Un'immagine problematica non deve mai
       * compromettere l'intero PDF.
       */
      continue;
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