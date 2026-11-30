# Browser smoke tests

The Browser Smoke workflow exercises the production Vite build in Chromium using synthetic documents. Run locally after installing workspace dependencies:

    pnpm build:web
    pnpm --dir apps/client exec playwright install chromium
    pnpm --dir apps/client exec playwright test

Coverage: all 18 tool entries and search, invalid input rejection, merge and reordering, downloadable PDF integrity (page count and dimensions), HTTP request interception with service workers blocked, and a fresh merge following an offline reload under an active service worker. Tests never use real documents. The offline test deliberately does not warm PDF-specific assets before switching offline.

These are initial end-to-end checks, not functional coverage of all 18 tools. Local Vite preview does not reproduce Cloudflare security headers; production header and native wrapper verification remain separate. Network interception is a regression check, not a proof of absence of all possible data egress.

Use the committed lockfile for Playwright and its matching Chromium revision. Do not fetch a floating test package during CI. Add the browser-smoke and dependency-review jobs to the main ruleset only after successful runs; preserve existing required checks. Do not weaken tests to hide genuine offline or security regressions.
