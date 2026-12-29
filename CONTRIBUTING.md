# Contributing

This project follows the [umpty handbook](https://github.com/umpty/handbook). Read `process.md` there before the first change.

```sh
make check
```

runs the lint, tests and audit of CI. `make fmt` formats, `make dev` serves the site and reloads it on every change. A change is ready when `make check` passes.

## Requirements

- Node 26
- make and jq
- `make setup` installs the rest, with Chromium, Firefox and WebKit in the cache of Playwright. On Linux the browsers also need system libraries: `sudo npx playwright install-deps`

## Layout

| Path | Holds |
|---|---|
| `src/xml.ts`, `src/report.ts` | The XML reader and the reader of a report. A file is refused as a whole when one row cannot be read |
| `src/inflate.ts`, `src/zip.ts`, `src/sniff.ts` | Gzip and zip with a limit on the output, and the kind of a file by its first bytes |
| `src/ingest.ts` | Every file, nested, with what became of it, doubles, and every limit |
| `src/analyze.ts` | Groups by sender, coverage, and the answer. `decide` is the only place that says yes |
| `src/render.ts`, `src/dom.ts` | The page, from text and elements only |
| `src/work.ts`, `src/run.ts` | The worker that reads the files |
| `test/support/generate.ts` | Reports, gzip, zip and mail made here, from invented domains and the documentation ranges of addresses, with the right answer known |
| `compare/compare.mjs` | Compares totals per address with parsedmarc in a container. Needs Docker and a network, and is not part of `make check` |

## Rules of this project

- A limit that cuts something off names it in the table of files, and a file that could not be read stops a yes. A new limit gets a test with a small limit that shows both.
- A value from a report reaches the page through `safe` and `textContent` only. biome rejects markup from strings, and `test/e2e/read.spec.ts` proves it with hostile reports.
- The thresholds of a yes are in `needs` in `src/analyze.ts`, and each one has a test that fails when it is changed.
- biome only knows the classes of the HTML files, so what code makes is marked with `data-part`.
- Test reports are never taken from the internet. Use `scenario` and `xml` in `test/support/generate.ts`.
