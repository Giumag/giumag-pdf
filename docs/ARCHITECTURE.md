# Giumag PDF — Technical Architecture

## 1. Design goals

1. Process documents on-device by default and by design.
2. Keep one product UI across web, desktop and mobile.
3. Keep the core tool behavior consistent across platforms.
4. Scale down gracefully when a capability is unavailable instead of silently uploading files.
5. Keep third-party licensing compatible with future commercial distribution.
6. Make large or untrusted PDFs unable to freeze the main UI.

## 2. Logical architecture

```text
┌──────────────────────────────────────────────────────────────┐
│                    React / TypeScript UI                     │
│ tool registry · workspace · previews · progress · settings   │
└──────────────────────────────┬───────────────────────────────┘
                               │ PdfEngine contract
                 ┌─────────────┴─────────────┐
                 │                           │
       ┌─────────▼──────────┐      ┌────────▼─────────┐
       │ Browser/WASM engine│      │ Native bridge     │
       │ PWA + mobile       │      │ Desktop additions │
       └─────────┬──────────┘      └────────┬─────────┘
                 │                           │
       PDF.js / pdf-lib /             native sidecars /
       audited WASM engines           Rust commands /
       Tesseract worker               installed tools
```

The UI never knows which low-level library performed an operation. It asks the `PdfEngine` for a declared capability.

## 3. Frontend

Recommended stack:

- React + TypeScript
- Vite
- CSS variables/design tokens; no runtime CDN dependency
- PWA manifest + service worker
- Web Workers for PDF/OCR/CPU-heavy operations
- PDF.js for preview/rendering
- IndexedDB/OPFS only for explicit temporary workspace needs; normal behavior should prefer in-memory `Blob`/`ArrayBuffer` handling

### UI principles

- Tool-first home page with search and categories.
- One consistent processing workspace rather than a different page implementation for every tool.
- Explicit status: `On-device`, file count, total size, current processing stage.
- Mobile layouts are first-class, not a responsive afterthought.
- No fake progress bars; engines emit measurable stages or indeterminate status.
- Destructive operations such as redaction clearly distinguish preview from permanent application.

## 4. PDF engines

### 4.1 Rendering: PDF.js

Use PDF.js for page preview and canvas rendering. Rendering is deliberately separate from structural modification.

### 4.2 High-level document edits: pdf-lib

Use for operations well covered by its API: page copy/reorder, drawing text/images, forms and basic document creation. It must not be used as the only engine for encrypted PDFs because encrypted-document modification is not supported by pdf-lib.

### 4.3 Structural/encryption engine

The current Web/PWA implementation uses qpdf through `pdfstudio` (WASM),
with the resolved version controlled by the pnpm lockfile. pdf-lib handles
high-level structural changes that require its object model.

Reproducible upstream WASM builds and signed artifact provenance remain
release-hardening goals, not properties established by the current dependency
lockfile. Keep auditing dependency versions and test actual output integrity
before upgrading or introducing a replacement engine.

### 4.4 OCR

Use Tesseract through a worker-backed browser/WASM integration for universal OCR. Language packs are downloaded as application assets or optional language modules, never fetched from an arbitrary CDN at processing time.

Desktop may later add a native OCR provider if profiling proves it materially better.

### 4.5 Office conversion

Office conversion is a **desktop-enhanced** capability for v1:

- Detect an installed LibreOffice instance and invoke it locally.
- Do not silently send Office documents to a server.
- Do not promise identical feature availability in the PWA/mobile app.

A browser/WASM LibreOffice path can be researched later, but it is not required for the first stable release.

### 4.6 Compression

Current compression is implemented in `packages/pdf-engine`, with a worker
client in the Web/PWA. qpdf/pdfstudio performs structural normalization
and compact serialization. The application uses pdf-lib to inspect and
modify resource references and supported image streams, with local
Flate/JPEG processing for image candidates.

| Preset | Intent | Structural recompression |
| --- | --- | --- |
| `light` / Qualità migliore | Lossless optimization | qpdf level 9 |
| `recommended` / Equilibrata | Controlled image losses | qpdf level 8 |
| `strong` / File più piccolo | Stronger image losses | qpdf level 8 |

The JPEG route uses the existing jSquash codecs. Compatible long Flate
notes use bounded sample-space quantization at original resolution;
compatible ICC RGB baseline JPEGs retain the pixel grid, ICC profile and
the supported subset of safe application metadata. Unsupported image
semantics are conservatively excluded. A smaller output is not a proof of
visual fidelity. Equal preset outputs and an unchanged original are valid
outcomes. Exact-sample/resource-preserving candidates and original-file
fallback remain part of the existing pipeline.

The separate visual-copy operation requires explicit consent: it renders
page tiles via PDF.js and does not retain the original interactive or
nonvisual semantics. It is not an automatic fallback. See the
[regression documentation](COMPRESSION_REGRESSION.md) for limits,
protection rules and reproduction instructions. The shared safety gate
rejects encrypted, recognizably signed/certified and structurally C2PA-marked
PDFs in all compression modes, including the visual copy. It does not
cryptographically validate credentials; XFA is additionally excluded from
the visual copy.

### Compression research decisions

The experiments below are historical evidence, not runtime dependencies
or a requirement to keep developing multiple compression engines.

| Experiment | Reproducible run | Decision |
| --- | --- | --- |
| Alternative engines / independent qpdf attachment oracle | [47320171547](https://github.com/Giumag/giumag-pdf/actions/runs/47320171547) | No replacement adopted |
| Hyper Decode isolation | [47321655714](https://github.com/Giumag/giumag-pdf/actions/runs/47321655714) | Severe image errors in default lossy settings |
| Conservative Hyper | [47322275780](https://github.com/Giumag/giumag-pdf/actions/runs/47322275780) | Avoided tested severe errors but lost important raster savings; AGPL obligations also unresolved |
| Structural write comparison | [47323506876](https://github.com/Giumag/giumag-pdf/actions/runs/47323506876) | Preserve-only alternatives not adopted |
| qpdf levels | [47326221343](https://github.com/Giumag/giumag-pdf/actions/runs/47326221343) | Level 8 for lossy presets; level 9 for lossless |
| ICC RGB JPEG | [47332732617](https://github.com/Giumag/giumag-pdf/actions/runs/47332732617) | Narrow full-resolution extension, followed by PR 66 |
| Independent public corpus before and after PR 66 | [47329851119](https://github.com/Giumag/giumag-pdf/actions/runs/47329851119), [47407156512](https://github.com/Giumag/giumag-pdf/actions/runs/47407156512) | 144/144 sampled integrity checks in each run, unchanged output sizes across the rerun |

Keep a single production pipeline. Reopen an alternative-engine evaluation
only for a reproducible failure or a material measured advantage with
acceptable licensing and fidelity. Historical research is preserved in Git tags, not active branches or release dependencies. Do not copy private documents to GitHub or infer universal compatibility from these samples.

### Archived research

The 12 former `lab/*` branches were archived at their exact reviewed commit tips before deletion. The [archive verification run](https://github.com/Giumag/giumag-pdf/actions/runs/47944118324) checked each tag before and after branch removal. These are historical references, not supported product releases.

| Archive tag | Verified commit |
| --- | --- |
| `archive/lab/compression-engines` | [`e7701a01959d`](https://github.com/Giumag/giumag-pdf/commit/e7701a01959d53bd9e9bd3a402789b5fb4db8801) |
| `archive/lab/compression-engines-v2` | [`44ad9d46065d`](https://github.com/Giumag/giumag-pdf/commit/44ad9d46065d714e8eb1539b1d9fb652bc949972) |
| `archive/lab/compression-structural-ab` | [`478a60b354f3`](https://github.com/Giumag/giumag-pdf/commit/478a60b354f38e3df995b8bb7f3292d86f71760d) |
| `archive/lab/hyper-conservative` | [`57d828d31722`](https://github.com/Giumag/giumag-pdf/commit/57d828d31722819a9b520af927711218567c52f0) |
| `archive/lab/hyper-decode-isolation` | [`d367646fc1e7`](https://github.com/Giumag/giumag-pdf/commit/d367646fc1e79d78259cf55d6149af8b80aeeb61) |
| `archive/lab/icc-rgb-jpeg` | [`3c37de0ae8f8`](https://github.com/Giumag/giumag-pdf/commit/3c37de0ae8f807549f45fe14af94d086708ad995) |
| `archive/lab/pdf-name-escape-fix` | [`20a009b4d864`](https://github.com/Giumag/giumag-pdf/commit/20a009b4d8642ee76ec6f9f6d83f07c0fa35580b) |
| `archive/lab/public-pdf-corpus` | [`96c1d2109671`](https://github.com/Giumag/giumag-pdf/commit/96c1d210967195f76f8f123267e971c3e67e095c) |
| `archive/lab/public-pdf-corpus-post-66` | [`6b5651ad8ff2`](https://github.com/Giumag/giumag-pdf/commit/6b5651ad8ff211b1ad576d0504191cd3b08e9e69) |
| `archive/lab/qpdf-compression-level` | [`662a9c79e98a`](https://github.com/Giumag/giumag-pdf/commit/662a9c79e98a8999030de2ea5052049129738739) |
| `archive/lab/security-lock-20261204` | [`94d7d98fd8d9`](https://github.com/Giumag/giumag-pdf/commit/94d7d98fd8d979facbe98c68222c7a3619470566) |
| `archive/lab/security-lock-20261205` | [`fba50a0435d2`](https://github.com/Giumag/giumag-pdf/commit/fba50a0435d2f18f9e22a44c6453eb619a25b636) |

To inspect an archived experiment without changing the current branch:

```sh
git fetch origin 'refs/tags/archive/lab/*:refs/tags/archive/lab/*'
git show archive/lab/compression-engines
```

If a new investigation is justified, create a new branch from the relevant archive tag, for example `git switch -c lab/revisit-compression-engines archive/lab/compression-engines`. Preserve the archive tag itself. Use non-release archive tags (`archive/lab/*`), never `v*`, for historical snapshots.

## 5. Platform adapters

### Web/PWA

- File input via File API / picker.
- Save via File System Access API when available, standard download/share fallback elsewhere.
- All core operations run locally.
- Service worker caches application assets for offline reuse.

### Desktop / Tauri

- Native open/save dialogs.
- Large-file temporary workspace in app cache.
- Native sidecar execution for selected audited processors.
- Optional installed-application detection (e.g. LibreOffice).
- Signed auto-update channel.
- OS-native “Open with Giumag PDF” integration later.

### Mobile / Capacitor

- Native document picker and share sheet.
- Import from Files/Drive providers exposed by the OS.
- Camera-based scan flow later.
- Temporary files stored only in application cache and deleted after successful export/cancel.

## 6. Capability contract

Every tool declares:

```ts
interface ToolCapability {
  id: string;
  platforms: Array<'web' | 'windows' | 'macos' | 'linux' | 'ios' | 'android'>;
  minEngine: string;
  supportsEncryptedInput: boolean;
  supportsOffline: boolean;
  largeFileClass: 'normal' | 'heavy';
}
```

A tool is hidden or clearly marked unavailable when the runtime cannot provide its capability. It must never fall back to cloud upload without a separate, explicit future product decision.

## 7. Network policy

Production application code may access the network only for:

- initial static app delivery and updates;
- optional update metadata/native update packages;
- optional language/model asset downloads initiated by the user.

Document content is never sent by the normal processing path.

Recommended web CSP baseline:

```text
default-src 'self';
script-src 'self' 'wasm-unsafe-eval';
worker-src 'self' blob:;
img-src 'self' blob: data:;
style-src 'self' 'unsafe-inline';
font-src 'self';
connect-src 'self';
object-src 'none';
base-uri 'none';
frame-ancestors 'none';
```

Tighten this further as the selected WASM toolchain permits.

## 8. Error model

All engine errors are normalized to stable codes:

- `INVALID_PDF`
- `PASSWORD_REQUIRED`
- `WRONG_PASSWORD`
- `UNSUPPORTED_ENCRYPTION`
- `OUT_OF_MEMORY`
- `FILE_TOO_LARGE_FOR_RUNTIME`
- `CORRUPT_DOCUMENT`
- `ENGINE_NOT_AVAILABLE`
- `OPERATION_CANCELLED`
- `OUTPUT_WRITE_FAILED`

UI copy can be localized independently of engine code.
