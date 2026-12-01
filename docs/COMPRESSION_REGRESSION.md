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
