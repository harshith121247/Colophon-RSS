# Third-party XSS vectors

`vectors.json` holds attack payloads used to test the sanitizer (`packages/content`). Only
the payloads are kept, never the expected outputs, because our allowlist differs from
DOMPurify's defaults.

| Source | What | Licence |
| --- | --- | --- |
| [DOMPurify](https://github.com/cure53/DOMPurify) `test/fixtures/expect.mjs` (Cure53) | 223 payloads | CC BY-SA 4.0 (that file's SPDX header) |
| [OWASP Cheat Sheet Series](https://github.com/OWASP/CheatSheetSeries), `XSS_Filter_Evasion_Cheat_Sheet.md` | 101 code blocks | CC BY-SA 4.0 |

`vectors.json` is a derived collection of these works and is shared under the same licence,
CC BY-SA 4.0 (`LICENSE-CC-BY-SA-4.0.md`). Each entry records its `source` and the original
`title` or section heading.

To refresh: clone both repositories into an empty directory and run the extraction script
described in ADR 0010 (it reads the DOMPurify file as data and never executes it).
