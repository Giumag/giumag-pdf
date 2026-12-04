# ICC RGB JPEG experiment — not production-approved

Independent local profiling identified a common iOS-style note-export case:
high-resolution baseline JFIF JPEG images with an indirect three-component ICCBased
PDF color space. The production JPEG eligibility check accepts only DeviceRGB.
A local independent reference indicated useful savings from recompression at
original image resolution. No user files, images, profile bytes, extracted text,
or private document names are included in this branch.

This lab extends the existing JPEG route only for bounded, baseline JFIF
three-component ICCBased RGB JPEGs, rejects APP2 and Adobe marker ambiguity,
and retains the PDF ICC object and original dimensions. The synthetic fixture
is generated in the browser, includes fine colored strokes and a LittleCMS
sRGB profile from the existing repository fixture, and has two negative
controls for Decode and embedded ICC markers. Actual production UI downloads
are verified in Chromium, Firefox and WebKit using exact profile/stream hashes,
geometry and 4x PDF.js rendering. Lossy MAE bounds are fixture-specific.
The experimental marker parser is not a complete JPEG validator. Embedded
JPEG metadata (e.g. EXIF, Photoshop) retention, decoder color-space behavior,
additional ICC profiles and real-document quality require separate evaluation.
Do not merge this branch or treat the local reference numbers as GiumagPDF
measurements.

## Follow-up
The first run (47331793489) succeeded in Firefox, but Chromium and WebKit preserved the eligible candidate, failing the savings assertion. Browser-created JPEGs differed in size, and their precise marker differences were not captured. Use an independently generated Pillow baseline JPEG, identical in all three browser jobs (SHA-256 logged). Add EXIF and Photoshop APP13 and preserve original APP0/APP1/APP13/COM segments byte for byte while keeping the pixel grid and PDF ICC profile. Reject unknown APP markers and embedded ICC/Adobe ambiguity. This is still experimental: copied metadata may include stale derived thumbnails or vendor-specific information; general metadata semantics and color handling are not certified. No private bytes are used.
