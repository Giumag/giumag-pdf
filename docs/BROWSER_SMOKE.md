# Browser smoke tests

The Browser Smoke workflow exercises the production Vite build in Chromium,
and the selected PDF tool regression suites also run in Firefox and WebKit. All normal CI
fixtures are synthetic. CI generates the independent ICC JPEG fixture
with Pillow; local runs without that fixture skip the corresponding optional
test. The private-corpus test is opt-in and disabled in CI.
See [compression regression coverage](COMPRESSION_REGRESSION.md).

Run locally after installing workspace dependencies:

    pnpm build:web
    pnpm --dir apps/client exec playwright install chromium
    pnpm --dir apps/client exec playwright test

Coverage: all 18 tool entries and search, invalid input rejection, merge and reordering, downloadable PDF integrity (page count and dimensions), HTTP request interception with service workers blocked, and a fresh merge following an offline reload under an active service worker. Tests never use real documents. The offline test deliberately does not warm PDF-specific assets before switching offline.

Additional suites in `apps/client/e2e` exercise compression, crop and image export, page operations, image layout, annotations, watermark and page numbering, forms, metadata, protection, OCR, redaction, comparison, visual signature and repair. The cross-browser job selects tool regressions by their test names, as defined in `.github/workflows/browser-smoke.yml`. This is not exhaustive coverage of every PDF type, operation or device. Local Vite preview does not reproduce Cloudflare security headers; production header and native wrapper verification remain separate. Network interception is a regression check, not a proof of absence of all possible data egress.

For the ICC JPEG regression locally, generate an original fixture with
`python scripts/generate-icc-jpeg-fixture.py /path/icc.jpg` (Pillow and
DejaVu Sans Mono required), then set `GIUMAG_ICC_JPEG_FIXTURE` to that path.
For Firefox or WebKit install the matching Playwright browser and run
`pnpm --dir apps/client exec playwright test --browser=firefox --grep "compression "`
(or use `webkit`). WebKit on CI does not replace physical iOS testing.

Use the committed lockfile for Playwright and its matching browser revisions. Do not fetch a floating test package during CI. Add the browser-smoke and dependency-review jobs to the main ruleset only after successful runs; preserve existing required checks. Do not weaken tests to hide genuine offline or security regressions.
