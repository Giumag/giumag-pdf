import {
  PDFArray,
  PDFDocument,
  PDFDict,
  PDFRef,
  PDFNull,
  PDFName,
  PDFNumber,
  type PDFObject,
  PDFRawStream,
} from 'pdf-lib';
import { decodeFlateRgb, flatePredictor, flateGeometry, quantizeFlateSamples, imageChannels } from './compress-flate';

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

export type ImageEncoding = 'jpeg' | 'ascii85-jpeg' | 'flate';
export type ImageExclusion = 'not-image' | 'bit-depth' | 'special-semantics' |
  'geometry' | 'flate-colorspace' | 'flate-limit' | 'predictor' | 'jpeg-colorspace' |
  'jpeg-limit' | 'jpeg-parameters' | 'filter-chain' | 'mask-reference' | 'complex-soft-mask' |
  'unreadable-dictionary';

export type ImageEligibility = { encoding: ImageEncoding } | { reason: ImageExclusion };

// Only accept a small EXIF subset whose meaning survives full-resolution
// sample recompression. Unknown tags, non-normal orientation, linked IFDs
// (including thumbnails), and stale dimensions are deliberately excluded.
function simpleExif(bytes: Uint8Array, width: number, height: number): boolean {
  if (bytes.length < 14) return false;
  const tiff = bytes.subarray(6);
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const little = tiff[0] === 73 && tiff[1] === 73;
  if (!little && !(tiff[0] === 77 && tiff[1] === 77)) return false;
  const u16 = (p: number) => view.getUint16(p, little);
  const u32 = (p: number) => view.getUint32(p, little);
  if (u16(2) !== 42) return false;
  let sub = 0;
  function checkIfd(offset: number, nested: boolean): boolean {
    if (offset < 8 || offset + 2 > tiff.length) return false;
    const count = u16(offset);
    if (count > 16 || offset + 2 + 12 * count + 4 > tiff.length) return false;
    const seen = new Set<number>();
    for (let i=0;i<count;i++) {
      const p=offset+2+12*i, tag=u16(p), type=u16(p+2), n=u32(p+4), value=u32(p+8);
      if (seen.has(tag) || n !== 1) return false;
      seen.add(tag);
      if (!nested && tag === 0x112) {
        if (type !== 3 || u16(p+8) !== 1) return false;
      } else if (!nested && (tag === 0x11a || tag === 0x11b)) {
        if (type !== 5 || value < 8 || value+8 > tiff.length || !u32(value+4)) return false;
      } else if (!nested && tag === 0x128) {
        if (type !== 3 || ![1,2,3].includes(u16(p+8))) return false;
      } else if (!nested && tag === 0x8769) {
        if (type !== 4 || !value) return false;
        sub=value;
      } else if (nested && tag === 0xa001) {
        if (type !== 3 || ![1,65535].includes(u16(p+8))) return false;
      } else if (nested && (tag === 0xa002 || tag === 0xa003)) {
        if (![3,4].includes(type) || (type===3?u16(p+8):value)!==(tag===0xa002?width:height)) return false;
      } else return false;
    }
    return u32(offset+2+12*count) === 0;
  }
  const first=u32(4);
  return checkIfd(first,false) && (!sub || (sub!==first && checkIfd(sub,true)));
}

// Only IPTC and its digest may be copied. Thumbnail, preview, clipping
// path and other Photoshop resources may depend on the encoded pixels.
function simplePhotoshop(bytes: Uint8Array): boolean {
  let p=14;
  const seen=new Set<number>();
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  while (p<bytes.length) {
    if (p+12>bytes.length || view.getUint32(p)!==0x3842494d) return false;
    const id=view.getUint16(p+4), nameLength=bytes[p+6];
    if (seen.has(id) || (id!==0x0404 && id!==0x0425)) return false;
    seen.add(id);
    const sizeOffset=p+6+2*Math.ceil((nameLength+1)/2);
    if (sizeOffset+4>bytes.length) return false;
    const size=view.getUint32(sizeOffset);
    if (id===0x0425 && size!==16) return false;
    p=sizeOffset+4+size+(size%2);
    if (p>bytes.length) return false;
  }
  return !seen.has(0x0425) || seen.has(0x0404);
}

// Confirm that a baseline interleaved scan has no later application
// markers, extra scans or trailing data that recompression would discard.
function singleScanEndsAtEoi(bytes: Uint8Array, offset: number): boolean {
  for (let p=offset;p<bytes.length;p++) {
    if (bytes[p]!==255) continue;
    while (p+1<bytes.length && bytes[p+1]===255) p++;
    const marker=bytes[++p];
    if (marker===0 || (marker>=0xd0 && marker<=0xd7)) continue;
    return marker===0xd9 && p===bytes.length-1;
  }
  return false;
}

// Bounded header scan for conventional baseline JFIF.
// Preserve recognized application metadata verbatim; reject ambiguous coding
// markers instead of changing their interpretation. This is not a full JPEG validator.
function scanBaselineJfif(bytes: Uint8Array) {
  if (bytes[0] !== 255 || bytes[1] !== 216) return;
  let p = 2, jfif = false, frame = false;
  const metadata: Uint8Array[] = [];
  let exif: Uint8Array | undefined;
  let photoshop = false;
  let width = 0, height = 0;
  while (p + 4 <= bytes.length && p < 256 * 1024) {
    const markerStart = p;
    if (bytes[p++] !== 255) return;
    while (p < bytes.length && bytes[p] === 255) p++;
    const marker = bytes[p++];
    if (marker === 0xda) {
      if (!jfif || !frame || bytes[p]!==0 || bytes[p+1]!==12 ||
          p+12>bytes.length || bytes[p+2]!==3 ||
          bytes[p+3]!==1 || bytes[p+5]!==2 || bytes[p+7]!==3 ||
          bytes[p+9]!==0 || bytes[p+10]!==63 || bytes[p+11]!==0 ||
          (exif && !simpleExif(exif,width,height)) ||
          !singleScanEndsAtEoi(bytes,p+12)) return;
      return { metadata, width, height };
    }
    if (marker === 0xd8 || marker === 0xd9 || marker === 0 || p + 2 > bytes.length) return;
    const length = bytes[p] * 256 + bytes[p + 1], start = p + 2, end = p + length;
    if (length < 2 || end > bytes.length || end > 256 * 1024) return;
    const prefix = (signature: string) => end-start >= signature.length &&
      Array.from(signature).every((c,k)=>bytes[start+k]===c.charCodeAt(0));
    if (marker === 0xe0) {
      if (jfif || length !== 16 || !prefix('JFIF\0') || bytes[start+12] || bytes[start+13]) return;
      jfif = true;
      metadata.push(bytes.subarray(markerStart,end));
    } else if (marker === 0xe1) {
      if (exif || !prefix('Exif\0\0')) return;
      exif=bytes.subarray(start,end);
      metadata.push(bytes.subarray(markerStart,end));
    } else if (marker === 0xed) {
      if (photoshop || !prefix('Photoshop 3.0\0') || !simplePhotoshop(bytes.subarray(start,end))) return;
      photoshop=true;
      metadata.push(bytes.subarray(markerStart,end));
    } else if (marker === 0xfe) {
      metadata.push(bytes.subarray(markerStart,end));
    } else if (marker >= 0xe0 && marker <= 0xef) {
      return; // ICC, Adobe, MPF, XMP or unrecognized APP markers.
    }
    if (marker === 0xc0) {
      if (frame || length !== 17 || bytes[start] !== 8 || bytes[start+5] !== 3 ||
          bytes[start+6] !== 1 || bytes[start+9] !== 2 || bytes[start+12] !== 3) return;
      height=bytes[start+1]*256+bytes[start+2];
      width=bytes[start+3]*256+bytes[start+4];
      frame = width>0 && height>0;
    } else if (marker !== 0xc4 && marker !== 0xdb && marker !== 0xdd &&
        marker !== 0xe0 && marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) return;
    p = end;
  }
}
function isIccRgbJpeg(stream: PDFRawStream): boolean {
  const space = stream.dict.lookup(PDFName.of('ColorSpace'));
  if (!(space instanceof PDFArray) || space.size() !== 2 ||
      space.lookup(0)?.toString() !== '/ICCBased' || imageChannels(stream) !== 3 ||
      stream.dict.lookup(PDFName.of('Filter'))?.toString() !== '/DCTDecode') return false;
  const profile=space.lookup(1);
  if (!(profile instanceof PDFRawStream) || profile.dict.has(PDFName.of('Range'))) return false;
  const info=scanBaselineJfif(stream.contents);
  return !!info && String(info.width)===stream.dict.lookup(PDFName.of('Width'))?.toString() &&
    String(info.height)===stream.dict.lookup(PDFName.of('Height'))?.toString();
}

// Replace only the encoder's application metadata with the original segments.
// All coding tables, frame, scan data and entropy coding stay from the encoder.
function restoreJpegMetadata(original:Uint8Array, encoded:Uint8Array):Uint8Array|undefined {
  const before=scanBaselineJfif(original),after=scanBaselineJfif(encoded);
  if(!before||!after||before.width!==after.width||before.height!==after.height)return;
  // The new encoder must emit only one conventional JFIF APP0 marker, with
  // no unexpected APP segments. It can be removed by its precise byte range.
  if(after.metadata.length!==1||after.metadata[0][1]!==0xe0)return;
  const marker=after.metadata[0],offset=marker.byteOffset-encoded.byteOffset;
  const size=encoded.length-marker.length+before.metadata.reduce((sum,m)=>sum+m.length,0);
  const out=new Uint8Array(size);out.set(encoded.subarray(0,2));let p=2;
  for(const segment of before.metadata){out.set(segment,p);p+=segment.length;}
  out.set(encoded.subarray(2,offset),p);p+=offset-2;
  out.set(encoded.subarray(offset+marker.length),p);
  return out;
}

export function imageEligibility(stream: PDFRawStream): ImageEligibility {
  const dict = stream.dict;
  if (dict.lookup(PDFName.of('Subtype'))?.toString() !== '/Image') return { reason: 'not-image' };
  if (dict.lookup(PDFName.of('BitsPerComponent'))?.toString() !== '8') return { reason: 'bit-depth' };
  if (['SMask', 'Mask', 'ImageMask', 'Decode', 'SMaskInData',
       'Alternates', 'Matte', 'OPI'].some(key => dict.has(PDFName.of(key)))) {
    return { reason: 'special-semantics' };
  }
  const width = dict.lookup(PDFName.of('Width'));
  const height = dict.lookup(PDFName.of('Height'));
  if (!(width instanceof PDFNumber) || !(height instanceof PDFNumber) ||
      !Number.isSafeInteger(width.asNumber()) || !Number.isSafeInteger(height.asNumber()) ||
      width.asNumber() <= 0 || height.asNumber() <= 0) return { reason: 'geometry' };

  const filter = dict.lookup(PDFName.of('Filter'));
  const filters = filter instanceof PDFArray
    ? Array.from({ length: filter.size() }, (_, i) => filter.lookup(i)?.toString())
    : [filter?.toString()];
  const parms = dict.lookup(PDFName.of('DecodeParms'));
  if (filters.length === 1 && filters[0] === '/FlateDecode') {
    if (!imageChannels(stream)) return { reason: 'flate-colorspace' };
    if (!flateGeometry(stream)) return { reason: 'flate-limit' };
    if (flatePredictor(stream) === undefined) return { reason: 'predictor' };
    return { encoding: 'flate' };
  }
  const jpeg = filters.length === 1 && filters[0] === '/DCTDecode';
  const ascii = filters.length === 2 && filters[0] === '/ASCII85Decode' && filters[1] === '/DCTDecode';
  if (!jpeg && !ascii) return { reason: 'filter-chain' };
  if (width.asNumber() * height.asNumber() > 16_000_000) return { reason: 'jpeg-limit' };
  if (parms && parms !== PDFNull) return { reason: 'jpeg-parameters' };
  if (dict.lookup(PDFName.of('ColorSpace'))?.toString() !== '/DeviceRGB' && !isIccRgbJpeg(stream)) return { reason: 'jpeg-colorspace' };
  return { encoding: jpeg ? 'jpeg' : 'ascii85-jpeg' };
}

function imageEncoding(stream: PDFRawStream): ImageEncoding | undefined {
  const eligibility = imageEligibility(stream);
  return 'encoding' in eligibility ? eligibility.encoding : undefined;
}

export function collectImageMaskConstraints(objects: [PDFRef, PDFObject][]) {
  const maskRefs = new Set<string>();
  let complexSoftMask = false;
  for (const [, object] of objects) {
    const dict = object instanceof PDFRawStream ? object.dict : object;
    if (!(dict instanceof PDFDict)) continue;
    for (const key of ['SMask', 'Mask']) {
      const mask = dict.get(PDFName.of(key));
      if (mask instanceof PDFRef) maskRefs.add(mask.toString());
      const resolved = dict.lookup(PDFName.of(key));
      if (key === 'SMask' && resolved instanceof PDFDict && resolved.has(PDFName.of('G'))) {
        complexSoftMask = true;
      }
    }
  }
  return { maskRefs, complexSoftMask };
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

  const objects = doc.context.enumerateIndirectObjects();
  const { maskRefs, complexSoftMask } = collectImageMaskConstraints(objects);
  // Transparency groups can refer to images indirectly; preserve these PDFs.
  if (complexSoftMask) return file;
  const targets = objects
    .filter(
      (
        entry,
      ): entry is [
        typeof entry[0],
        PDFRawStream,
      ] => (
        entry[1] instanceof PDFRawStream &&
        !maskRefs.has(entry[0].toString()) &&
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

  let changed = false;
  let succeeded = 0;
  let failed = 0;

  for (const [ref, stream] of targets) {
    try {
      const original = stream.contents;
      const encoding = imageEncoding(stream);
      const geometry = encoding === 'flate' ? flateGeometry(stream) : undefined;
      const keepIccJpeg = encoding === 'jpeg' && isIccRgbJpeg(stream);
      const minimumUsefulSaving = Math.max(256, Math.round(original.byteLength * 0.005));
      const quantize = async () => {
        const encoded = await quantizeFlateSamples(stream, preset === 'recommended' ? 4 : 16);
        if (encoded.byteLength >= original.byteLength - minimumUsefulSaving) return false;
        const dict = stream.dict.clone();
        dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
        dict.set(PDFName.of('Length'), PDFNumber.of(encoded.byteLength));
        dict.delete(PDFName.of('DecodeParms'));
        doc.context.assign(ref, PDFRawStream.of(dict, encoded));
        return true;
      };
      // Screenshots/diagrams with dense lossless coding, long pages, non-RGB
      // spaces and ICC images use sample-space quantization at full resolution.
      // Ordinary photo-like RGB images keep the existing JPEG route.
      if (geometry && (
        stream.dict.lookup(PDFName.of('ColorSpace'))?.toString() !== '/DeviceRGB' ||
        geometry.width * geometry.height > 16_000_000 ||
        Math.max(geometry.width, geometry.height) / Math.min(geometry.width, geometry.height) > 3 ||
        original.byteLength / (geometry.width * geometry.height) < 0.35
      )) {
        if (await quantize()) changed = true;
        succeeded += 1;
        continue;
      }

      const [{ decode, encode }, { default: resize }] = await Promise.all([
        import('@jsquash/jpeg'), import('@jsquash/resize'),
      ]);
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

      if (!keepIccJpeg && longestSide > profile.maxSide &&
          longestSide / Math.min(imageData.width, imageData.height) <= 3) {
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
            ...(keepIccJpeg ? { baseline: true, progressive: false, arithmetic: false } : {}),
          },
        );

      let encoded: Uint8Array = new Uint8Array(encodedBuffer);
      if (keepIccJpeg) {
        const restored=restoreJpegMetadata(original,encoded);
        if (!restored) { succeeded += 1; continue; }
        encoded=restored;
      }
      succeeded += 1;

      /*
       * Non sostituiamo l'immagine se il guadagno
       * è trascurabile o inesistente.
       *
       * Oltre a evitare lavoro inutile, questo impedisce
       * di peggiorare PDF già ben ottimizzati.
       */
      if (
        encoded.byteLength >=
        original.byteLength -
          minimumUsefulSaving
      ) {
        if (geometry && await quantize()) changed = true;
        continue;
      }

      const dict = stream.dict.clone();

      /*
       * Il nuovo stream è un JPEG RGB 8 bit:
       * la dictionary PDF deve descrivere
       * esattamente i nuovi dati.
       */
      dict.set(
        PDFName.of('Filter'),
        PDFName.of('DCTDecode'),
      );

      if (!keepIccJpeg) dict.set(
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