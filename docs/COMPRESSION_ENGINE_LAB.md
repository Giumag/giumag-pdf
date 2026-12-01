# Compression engine comparison (isolated laboratory)

This branch is experimental and is not intended for deployment or merging as an
application dependency. Baseline: main commit 29994ac348c72260e46167b1e7cc2beecd25d618.
No change to the GiumagPDF application, engine, dependency manifest or lockfile.

## Candidates

* GiumagPDF current browser app: light, recommended, strong.
* Hyper Compress WASM 1.2.2 (AGPL-3.0): standalone process, npm installed only
  outside the checkout for evaluation. Presets lossless/medium/high with
  destructive removal, rasterization, ICC flattening and signature-removal
  flags explicitly disabled. No runtime integration; no license change.
* pdfcpu 0.16.4 (Apache-2.0): native CLI optimize, official release with
  publisher checksum checked. This is a feasibility test, not yet a browser
  benchmark. The upstream release also ships an official JS/WASM artifact.

Modern-pdf-lib 0.40.9 is not shortlisted: its tagged image guide documents
no effective downsampling, no recompression of existing JPEG streams, manual
JPEG WASM initialization and skipped JPX/JBIG2. Its tagged dedup implementation
keys by dimensions, filter and hash of the stream, rather than exact comparison
of all relevant dictionary semantics. See upstream tagged source and guide.

## Evidence

CI generates seven synthetic fixtures only (specialist codecs, fonts, ICC,
repeated/distinct images, long raster notes, vector notes and mixed JPEG/native
text/editable form/link/attachment). It emits ENGINE_LAB JSON lines with sizes,
elapsed time, geometry, attachment digests, fields, selected metadata, extracted
text and rendered PDF.js pixel metrics. For synthetic documents all pages are
checked, with bounded render resolution. A failed integrity comparison remains
visible even if the engine returns a much smaller file. No blanket quality
claim for lossy presets; visual metrics require subsequent review. Native CLI,
Node WASM process and browser UI elapsed times include different startup costs
and are not equivalent speed measurements. No device/mobile memory benchmark
or PDF/A conformance certification. No user PDFs in CI or Git.

For local use only, with Node >=22, pnpm and a pdfcpu executable:

    pnpm install --frozen-lockfile
    pnpm build:web
    pnpm --dir apps/client exec playwright install chromium

Install hyper-compress-wasm@1.2.2 with npm --ignore-scripts into a separate
temporary directory, set GIUMAG_HYPER_ENTRY to its absolute index.js path,
GIUMAG_PDFCPU to the executable, and GIUMAG_ENGINE_LAB=1. Optionally set
GIUMAG_COMPARISON_CORPUS to an absolute directory of unsigned, unencrypted
private PDFs. This option is explicitly refused in CI; file names are
anonymized and external browser requests blocked. Run:

    pnpm --dir apps/client exec playwright test engine-lab.spec.mjs

The comparison uses temporary copies, deletes them afterward and never
overwrites the source documents. Use a separate offline environment after
installing dependencies for sensitive PDFs. Do not copy upstream AGPL code
or ship its engine in GiumagPDF before an explicit license decision.
