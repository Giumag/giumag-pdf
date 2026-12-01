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
