# Third-Party Notices

Inwitness's own source code and documentation are licensed under the MIT License ([LICENSE](LICENSE)).

This repository also vendors the third-party components listed below, each governed by its own upstream licence.

## PDF.js worker and viewer assets

- **Files:** `public/pdf-worker/` contains `pdfjs-dist/legacy/build/pdf.worker.min.mjs` with Inwitness’s `src/lib/pdf/pdfjs-compat.mjs` prepended for browsers missing `Promise.withResolvers` or `ArrayBuffer.prototype.transferToFixedLength`.
- **Upstream:** Mozilla PDF.js (`pdfjs-dist`)
- **Additional assets:** The versioned `cmaps` and `standard_fonts` directories include their upstream licences. The `wasm` directory contains the JavaScript JBIG2/CCITT and OpenJPEG decoders and their corresponding licence files.
- **Licence:** Apache License, Version 2.0
- **Licence copy:** [public/pdf-worker/LICENSE](public/pdf-worker/LICENSE) (kept in sync with `node_modules/pdfjs-dist/LICENSE` by `scripts/sync-pdf-worker.mjs`, which also copies `NOTICE` if upstream publishes one)

## Bundled fonts

- **Files:** `src/fonts/`, `public/fonts/`, and `public/fonts/v1/`
- **Licence:** SIL Open Font License, Version 1.1
- **Families and licence copies beside each font:**
  - **Alex Brush:** `src/fonts/OFL-alexbrush.txt`, `public/fonts/v1/OFL-alexbrush.txt`
  - **Allura:** `src/fonts/OFL-allura.txt`, `public/fonts/v1/OFL-allura.txt`
  - **Caveat:** `src/fonts/OFL-caveat.txt`, `public/fonts/v1/OFL-caveat.txt`
  - **Dancing Script:** `src/fonts/OFL-dancingscript.txt`, `public/fonts/v1/OFL-dancingscript.txt`
  - **Great Vibes:** `src/fonts/OFL-greatvibes.txt`, `public/fonts/v1/OFL-greatvibes.txt`
  - **Herr Von Muellerhoff:** `src/fonts/OFL-herrvonmuellerhoff.txt`, `public/fonts/OFL-herrvonmuellerhoff.txt`
  - **Parisienne:** `src/fonts/OFL-parisienne.txt`, `public/fonts/v1/OFL-parisienne.txt`
  - **Pinyon Script:** `src/fonts/OFL-pinyonscript.txt`, `public/fonts/v1/OFL-pinyonscript.txt`
  - **Sacramento:** `src/fonts/OFL-sacramento.txt`, `public/fonts/v1/OFL-sacramento.txt`
  - **Source Sans 3:** `src/fonts/OFL-sourcesans3.txt`, `public/fonts/v1/OFL-sourcesans3.txt`
  - **Source Serif 4:** `src/fonts/OFL-sourceserif4.txt`, `public/fonts/v1/OFL-sourceserif4.txt`

Inwitness Sans and Inwitness Serif are modified WOFF2 builds of Adobe Source Sans 3 and Source Serif 4. They retain the original copyrights and the SIL OFL and use separate internal family and file names. PDF stamping uses the unmodified upstream TTFs. Dancing Script uses the original TTF for its browser preview as well. The other handwriting WOFF2 files preserve the original character maps and font names.

The bundled font metadata and the accompanying OFL files carry these notices:

| Family | Embedded notice | Accompanying OFL notice |
|---|---|---|
| Great Vibes | © 2010 The Great Vibes Pro Project Authors | © 2015 The Great Vibes Pro Project Authors |
| Herr Von Muellerhoff | © 2004 Alejandro Paul. Reserved Font Name “Herr Von Mullerhoff”. | © 2011 Alejandro Paul. Reserved Font Name “Herr Von Muellerhoff”. |
| Pinyon Script | © 2022 The PinyonScript Project Authors | © 2024 The Pinyon Project Authors |
| Source Sans 3 | © 2023 Adobe. Reserved Font Name “Source”. | © 2010–2020 Adobe. Reserved Font Name “Source”. |
| Source Serif 4 | © 2014–2021 Adobe Systems Incorporated. Reserved Font Name “Source”. | © 2014–2021 Adobe Systems Incorporated. Reserved Font Name “Source”. © 2014 The Source Serif 4 Project Authors. |

## Vendored Supabase agent skills

- **Files:** `.claude/skills/supabase/` and `.claude/skills/supabase-postgres-best-practices/` (pinned in [skills-lock.json](skills-lock.json))
- **Upstream:** `supabase/agent-skills`
- **Licence:** MIT License (Copyright (c) 2026 Supabase)
- **Licence copies:** [.claude/skills/supabase/LICENSE](.claude/skills/supabase/LICENSE) and [.claude/skills/supabase-postgres-best-practices/LICENSE](.claude/skills/supabase-postgres-best-practices/LICENSE)

## GitHub mark

The public footer uses [Primer Octicons' 16 px GitHub mark](https://github.com/primer/octicons/blob/main/icons/mark-github-16.svg). Its MIT licence follows.

~~~text
MIT License

Copyright (c) 2026 GitHub Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
~~~
