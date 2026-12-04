# Independent public PDF corpus

Source: https://github.com/py-pdf/sample-files/tree/ef81aaf7595f8662f063375a9cd5cb6671ffb295 (CC-BY-SA-4.0, attribution to the pypdf sample-files contributors). Each of the 16 selected files is downloaded into runner temporary storage from this exact revision and verified against its Git blob hash. No PDF copies or compressed outputs are committed or published as artifacts. The software retains Apache-2.0. No user documents are permitted in this workflow.

48 source/preset combinations per browser, 144 total. This uses the production compression UI and the already validated private-corpus oracle (PDF.js rendering with up to 30 pages, detail tiles, catalog attachments, text and annotations; pdf-lib geometry, fields and metadata). Each combination is an independent test; failures do not suppress remaining cases. All bytes/timings and sampled comparisons are logged. PDF/A and tagged-document examples are useful for regression checks, but this lab does not certify PDF/A, accessibility, optional-content semantics or print color conformance. The corpus is externally produced test material, not representative of all real handwritten tablet notes. No change to production algorithms.

## Post-PR 66 rerun
This rerun uses the exact merged production source at 975326a7af9f84b5fbdd399b2d83eaae5cfb5358. The original 16 sample manifest and oracle are unchanged. Compare against run 47329851119. No private PDFs or new production code.
