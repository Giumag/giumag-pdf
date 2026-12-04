# Compression regression corpus

Generated fixtures are committed as code rather than uploading personal documents.
The suite is run by the normal web CI and browser smoke workflows.

| Content class | Checks |
| --- | --- |
| Native text and vectors | Decoded page content, page geometry, metadata |
| Interactive forms and URI annotations | Editable value and link destination |
| RGB Flate image | All three preset sizes and JPEG conversion in browser |
| Elongated ICC notes | Full image geometry and ICC color space in browser |
| Grayscale and CMYK scans | Component count, pixel grid, sample error bound and actual file sizes |
| Native JPEG photo-like image | JPEG remains JPEG, intended size tiers and downsampling, native font resource |
| Mixed content with alpha mask and bilevel image | Untouched protected image streams, safe image compression, native page content |
| Already optimized flat image | No unnecessary recompression |
| 17.45 MP elongated RGB | Actual bounded inflate and quantization at original resolution |
| Incremental PDF metadata | Existing custom /Info regression |

Browser compression tests run in Chromium, Firefox and WebKit. Unit tests run in Linux and Windows CI.
Equal output sizes are valid when a safe improvement is unavailable.
Synthetic fixtures do not establish universal coverage, print color fidelity, signature validity or subjective readability for all documents. JPEG2000, unusual bit depths, complex transparency, signed PDFs and representative real-world documents need further dedicated tests. No automatic rasterization is enabled.

## Visual fallback and safety

The three normal presets still preserve PDF structure where supported.
An explicitly authorized visual copy uses the existing PDF.js renderer and encodes bounded page tiles as PNG or JPEG, whichever is smaller for each tile. It preserves the displayed page dimensions and orientation, not the original PDF page boxes or interactive semantics. It discards selectable text, forms, links, attachments, original metadata and other nonvisual content; never use it as an automatic replacement.
The result is offered only if smaller than the original and the best normal result already computed. Signed/certified and encrypted PDFs are rejected by a conservative structural check. This does not validate cryptographic signatures. XFA is excluded from visual copies.
The visual path requests strict rendering, uses bounded per-page and cumulative pixel budgets and supports cancellation. Resource limits, unsupported or malformed documents, incomplete renderer support and already optimized content can still prevent compression. This is broad compatibility, not a guarantee of savings or fidelity for every PDF.
Regression tests cover consent, rotation/crop dimensions, long-page tiling, unchanged optimized files, and protected/signed inputs.

## Specialist codecs: quantitative browser regression

Synthetic 128x96 quadrant images exercise JPEG2000 (JPX), CCITT Group 4,
JBIG2 generic MMR, indexed 4-bit color, 16-bit grayscale, an RGB soft mask,
and a long tiled vector page. The codec payloads are independently generated
and decoded by MuPDF and Poppler; no external documents are redistributed.

The new Playwright regression uses the exact installed PDF.js module and
worker on the local test origin, renders the original and outputs at 72 DPI,
compares independently known color patches and computes whole-page mean
absolute RGB error (0–255). Every normal preset must preserve specialist
page fidelity (MAE <= 2); the explicitly authorized visual copy must remain
within MAE <= 12 on these synthetic pages. The high-entropy mixed page is
excluded from the color/MAE thresholds because its purpose is size reduction.
All results must preserve displayed page geometry and not increase file size.
The test runs in all three browser engines using the existing compression
workflow. Thresholds are fixture-specific, not a general quality guarantee.
JBIG2 symbol dictionaries/global segments, unusual color spaces, print
fidelity, real-world damaged files and other codec variants remain separate
coverage goals.

## Resource and recovery regression

The normal compression worker now supports explicit cancellation, rejects
pending requests on fatal worker or message errors, and is recreated for
the next operation. A ten-minute per-request watchdog prevents silent
worker failures from holding the interface busy indefinitely. Cancellation
keeps the original and previously completed results.

The new stress suite generates a 180-page mixed PDF with over 6 MiB of
compressed RGB image data and shared image resources. It checks page count,
order, geometry, font resources, image count, metadata, size reduction and
reports wall-clock times for both lossy presets on all three browser engines.
A separate deterministic failure-injection browser test exercises a stalled
worker, cancellation, a simulated crash and a subsequent real compression.
Unit tests exercise deceptive Flate expansion, over-budget geometry and
invalid predictors. These are bounded robustness tests, not a measured
mobile memory benchmark or a guarantee against out-of-memory conditions.

## Final validation: memory, mobile and private corpus

The existing 180-page browser stress test additionally samples the sum of
Linux Chromium browser-process VmRSS every 100 ms using browser-level CDP
process IDs and /proc. It reports baseline, sampled peak and delta in KiB.
This includes browser overhead and may double-count shared pages or miss
brief peaks; it is not unique application memory or a mobile RAM guarantee.
No environment-specific RSS threshold is used. Firefox and WebKit do not
provide equivalent CDP process enumeration in this suite.

A 390x844 touch-viewport regression exercises normal and visual downloads
on Chromium, Firefox and WebKit. It is not a physical phone test. The repair
suite also generates a PDF with an invalid startxref pointer and checks the
recovered page geometry and metadata.

For real documents, the opt-in private corpus test reads valid, unsigned,
unencrypted PDFs from a directory outside the repository. It is skipped in CI,
blocks nonlocal HTTP requests during the test, uses anonymized file names, and
does not commit or save documents to the checkout. It checks all page boxes and
rotations, selected metadata fields, embedded-file byte hashes and MIME types,
non-increasing output size, form field values, PDF.js catalog attachment names,
descriptions and payload hashes, and text/annotation/render fidelity on all
pages for documents up to 30 pages, or 30 evenly spaced pages otherwise.
The overview is capped at a longest side of 1600 pixels. Larger pages also
have up to six 1024px detail tiles at 72 DPI, with whole-region MAE, maximum
32px-block MAE and changed pixel counts. The elapsed time excludes validation.
The anonymous log does not include filenames, extracted text or attachment
contents; local failure reports may still include document-derived details.
A generated self-test checks crop alignment and attachment-change detection
in normal CI, without private files. Sampling, 72 DPI and MAE do not prove
readability at every zoom level or in untested areas. Lossy quality is reported,
not certified; the existing light-mode MAE bound also applies to detail tiles.

From the repository root in PowerShell, after installing dependencies:

```powershell
pnpm build:web
pnpm --dir apps/client exec playwright install chromium
$env:GIUMAG_COMPRESSION_CORPUS = 'C:\path\to\private-pdfs'
pnpm --dir apps/client exec playwright test compression-private-corpus.spec.mjs --browser=chromium
Remove-Item Env:GIUMAG_COMPRESSION_CORPUS
```

On macOS/Linux, set GIUMAG_COMPRESSION_CORPUS to an absolute directory path
for the test process. Review the report and the original documents locally.
Do not add the private corpus directory to Git.

## Phase 1: read-only content diagnostics

The optional compression workspace analysis inventories parsed indirect stream
payloads, classifies resource roles, counts shared objects once, and reports
image filter chains, color spaces, bit depths and current direct-recompression
eligibility. It shares the existing image classifier and mask exclusion logic;
no new compression algorithm is enabled. The report is measured **before**
qpdf normalization. A candidate is not a guaranteed reduction.

The inventory is not exact physical disk attribution: parser object stream
handling, overhead, unreachable objects and incremental revisions can affect
counts. Inline images remain within page content. Actual operator analysis,
effective DPI, per-image visual classification, reachability analysis, font
subsetting and conformance validation are subsequent work. Unknown filter or
color names are grouped as other; the report contains no extracted text,
filenames or attachment contents. It is generated in the existing worker,
can be cancelled and may be downloaded as an anonymized technical JSON
report (geometry and structural details can still reveal characteristics
of the source document). No network upload is performed.

## Phase 2a: reversible image predictors

A separate exact-sample candidate uses bounded Flate decoding and a
row-adaptive PNG predictor (None, Sub, Up) for unfiltered or single-Flate
image XObjects at 1, 2, 4, 8 and 16 bits. Supported named device/calibrated
spaces, Indexed, Separation and recognized ICC component counts retain
their original dictionaries, masks, palettes, resolution and sample bytes.
Unsupported filters, external streams, TIFF predictors and unknown color
resources are skipped. The new stream is accepted only after an exact
decoded-byte comparison and meaningful stream savings. The new candidate
is structurally normalized and competes against the existing lossless
and lossy results; lossy processing still starts from the original normalized
PDF, not the predictor candidate. No extra image quality loss is introduced.

Limits: 64 MiB decoded per candidate image, 128 MiB attempted decoded
samples per document; this is not a total browser memory guarantee.
Tests isolate each bit depth, verify indexed palettes and sample equality,
check that a single-image PDF actually shrinks after final normalization,
and compare all rendered pixels in Chromium, Firefox and WebKit. These
fixtures measure an optimization opportunity, not a universal saving claim.
The existing diagnostic candidate counts describe direct lossy eligibility;
they do not yet inventory this new exact-sample pathway.

### Preserving predictor streams during structural normalization

The pdfstudio 0.4.0 wrapper's compress method explicitly requests
`--recompress-flate`, which can undo predictor-based size savings.
The exact-sample candidate instead uses the existing qpdf WASM writer
with `--stream-data=preserve --object-streams=generate`. Its metadata
restoration path uses the same stream-preserving writer if needed.
The legacy structural and lossy paths are unchanged. The regression
requires both exact encoded stream preservation across qpdf and exact
decoded sample equality; the existing final-size and browser-render
requirements are not relaxed.

## Phase 2b (part 1): exact image resource deduplication

The engine redirects duplicate named image XObject entries in page, form,
pattern and Type3 resource dictionaries to one representative. Only images
with allowed dictionary keys, explicit device color spaces, matching
dictionary signatures (excluding Length), SHA-256 and exact encoded bytes
are merged. Resource-specific default color spaces disable this path.
Masks, optional content, image metadata, external streams and unknown
extensions are excluded. Objects are not deleted manually; the qpdf
stream-preserving structural writer removes unreachable copies.

Only a smaller final candidate is used. It becomes the baseline for
independent predictor and lossy processing. Existing shared images and
nonidentical resources remain unchanged. No fuzzy comparison, vector
simplification, font or form deduplication is performed in this phase.
Inspection is limited to 4096 references, 32 MiB per image and 128 MiB
hashed per document. The test corpus includes repeated identical noise
images, dictionary differences, different payloads, masks, defaults,
shared resources and nested forms. Browser tests require actual final
size reduction and exact rendered pixels on all six fixture pages.

## Phase 2b (part 2): embedded font programs and ICC profiles

The exact encoded-resource strategy also handles FontFile, FontFile2 and
FontFile3 entries of recognized font descriptors, ICCBased color-space
arrays and DestOutputProfile of recognized output intents. Only the binary
stream references are redirected, not font descriptors, font dictionaries,
widths, encodings, Unicode mappings or color-space definitions. The
dictionary allowlist, role, SHA-256 and exact encoded bytes must match.
Objects used across different recognized roles or with unknown dictionary
entries are skipped. Unreferenced copies are removed by qpdf's structural
writer; other references remain valid. Independent budgets are 4096
inspected stream references, 32 MiB per stream and 128 MiB hashed.

The new isolated corpus uses an original small TrueType QA font generated
with fontTools and a LittleCMS sRGB profile. Tests require actual savings
for each family, one shared stream, unchanged decoded data, distinct font
descriptors and widths, identical text extraction and zero changed
rendered pixels across all pages in the three browser engines. Negative
fixtures exercise different stream parameters, extra dictionary entries,
existing sharing and output intent references. No font subsetting,
equivalent-but-differently-encoded stream matching, whole Form XObject or
pattern deduplication is included in this step.

### Binary-resource normalization diagnostics

The original TrueType and ICC payloads were independently decompressed and
parsed with fontTools (including table checksums) and LittleCMS respectively.
The font is 864 bytes decoded, the profile 588 bytes. The regression now
reads the actual stream filter after normalization (single Flate or no
filter), rather than unconditionally inflating bytes. It also checks the
source, direct deduplication, normalized input, deduplicated candidate and
final stream-preserving output separately, logging only synthetic fixture
dictionary data and hashes to identify the stage responsible for a failure.
The final file-size, shared-reference and exact-byte requirements remain.

### Compact structural writer without decoding optimized streams

The intermediate diagnostic run showed that both font and ICC reference
deduplication worked and all decoded resource hashes matched. However, the
strict preserve-only writer produced 6,879 bytes for the font fixture,
versus 6,597 bytes after initial normalization. It therefore lost the
candidate comparison. The ICC fixture did reduce to 5,590 bytes.

qpdf documents that --stream-data=preserve also disables compression of
unfiltered streams (--compress-streams=n). Use --decode-level=none with
--compress-streams=y, --compression-level=9 and --object-streams=generate
instead. This is intended to keep already encoded streams unchanged while
compressing new structural streams. No --recompress-flate is used. The
predictor test now exercises these same options and requires unchanged
encoded bytes and predictor parameters. The binary regression additionally
compares encoded stream bytes and records the old preserve-only size.
Existing final-size, binary-equality and rendering thresholds are unchanged.

## Structural compression performance

The isolated A/B/C benchmark (run 47323506876) identified qpdf level-9
Flate recompression as the dominant cost on a synthetic 1200x8000 ICC
raster note. Avoiding recompression entirely was not adopted: it increased
the result size, eliminated light-mode savings on that fixture and changed
the reference encoded bytes expected by one deduplication regression.

The subsequent level comparison (run 47326221343) measured 63 browser
downloads across seven generated fixtures, and 115 engine tests per level.
All 63 preliminary integrity checks and 345 engine tests passed. Rendered
MAE matched the level-9 reference on these fixtures. On the long-note
strong preset, levels 9, 8, 7 and 6 produced respectively 2,099,110,
2,232,393, 2,370,173 and 2,451,634 bytes, with UI wall times of 75.591,
31.502, 10.457 and 7.747 seconds. Level 9 is from the prior CI run;
timings are single-run observations, not controlled cross-device guarantees.

Keep level 9 for light mode, since reducing it significantly reduced
lossless savings on the long-note fixture. Use level 8 for recommended
and strong, including initial normalization, final lossy output and any
metadata-restoration recompression. This is a deliberate speed/size
trade-off: the measured strong result was about 6.35% larger but 2.4x
faster. Stream-preserving raw writes, image quality settings, exact
resource deduplication, protection checks and original-file fallback
remain unchanged. No new dependency or codec is introduced.
Real-world corpus validation remains necessary; unchanged MAE on these
generated fixtures does not establish universal visual equivalence.

## Full-resolution ICC RGB JPEGs

Lab run 47332732617 used identical independently generated JPEGs in three
browser engines (matching source SHA-256). The compatible image decreased
from 2,246,892 to 397,094 / 248,094 bytes with identical measured results
across browsers; light and the two excluded controls were pixel-exact.
This supports a narrow extension of existing JPEG compression, not a
universal ICC/EXIF implementation. The production proposal additionally
limits JPEGs to baseline, single interleaved JFIF scans, rejects trailing
bytes, embedded ICC/Adobe/unknown markers and nondefault PDF ICC Range,
limits EXIF to orientation 1, resolution and matching pixel dimensions
without thumbnails or unknown tags, and Photoshop to IPTC and its digest.
Original safe APP segments and PDF ICC profile are retained byte-for-byte;
no resizing is done for these JPEGs. Existing size limits, masks, Decode
and DecodeParms exclusions, savings checks and original-file fallback stay.
The normal browser CI generates its independent fixture with Pillow; for
local optional testing generate it with python scripts/generate-icc-jpeg-fixture.py /path/icc.jpg
and set GIUMAG_ICC_JPEG_FIXTURE to that path before running the browser test.
This does not certify ICC conformance, subjective readability, or arbitrary
JPEG metadata. No private source data is included.

## Embedded Content Credentials (C2PA)

PDF-level C2PA embedding is described in the C2PA specification 2.2,
appendix A.4 (https://spec.c2pa.org/specifications/specifications/2.2/specs/C2PA_Specification).
Keeping the manifest bytes does not ensure the document hash remains valid
after structural rewriting. The compression safety gate now treats either
AFRelationship=C2PA_Manifest or Subtype=application/c2pa (PDF name or
string) as a structural marker and refuses all three normal presets and
the visual copy. The read-only inventory reports the marker and explains
the restriction. This may block a malformed or untrusted manifest too;
no cryptographic validation is performed. It does not discover remote
manifests or arbitrary provenance embedded inside other media formats,
and is not a general PDF signature validator. No stripping, signing or
network lookup is introduced. Ordinary binary attachments still undergo
the existing exact-payload/MIME preservation tests, now using
application/octet-stream. Synthetic marker tests cover both conventions,
a direct nested dictionary and an ordinary attachment with a similar name.
No private data is included.
