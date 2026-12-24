# fs-bench

Benchmark web file system implementations in a real headless Chromium browser.

It runs the 23-scenario suite from the TFS benchmark against:

- **Native OPFS** (`FileSystemDirectoryHandle` / `FileSystemFileHandle`)
- **Native IndexedDB** (raw object store, one record per path)
- **Filer** (`filer`, IndexedDB provider)
- **LightningFS** (`@isomorphic-git/lightning-fs`, any version)
- **TFS** (`@terbiumos/tfs`, any version)

Every engine can be selected by spec, and every scenario runs in its own fresh, isolated root / IndexedDB database.

## Requirements

- Node.js 20+
- A Chromium-based browser (Chrome, Chromium or Edge). fs-bench auto-detects one; you can also pass `--browser <path>` or set `PUPPETEER_EXECUTABLE_PATH`.
- Network access only when fetching a version from npm. Downloaded bundles are cached.

If Puppeteer's own Chrome is not installed and no system browser is found:

```bash
npx puppeteer browsers install chrome
```

## Quick start

```bash
npm install
npm run build
npm run bench
```

The default run uses `native-opfs,tfs,lightningfs,filer,indexeddb` with the locally installed `tfs`, `lightningfs` and `filer`, `n=200`, `warmup=20`, and writes `results.md`.

Choose specific TFS and LightningFS versions (fetched from npm and cached):

```bash
npm run bench -- \
  --engines native-opfs,tfs@1.1.0,tfs@1.1.0-dev.1,lightningfs@4.10.5,filer,indexeddb \
  --n 200 \
  --results results.md \
  --json results.json
```

Shorthand flags also work:

```bash
npm run bench -- --tfs 1.1.0,1.1.0-dev.1 --lightningfs 4.10.5 --filer local
```

### Comparing multiple versions of the same engine

List the same engine more than once with different versions, builds or sources. The report gets one column/cell per entry:

```bash
# Compare several TFS versions against each other and Native OPFS
npm run bench -- \
  --engines native-opfs,tfs@1.1.0,tfs@1.1.0-dev.1,tfs@local

# Compare specific LightningFS versions and local Filer
npm run bench -- --lightningfs 4.10.5,4.6.2 --filer local

# Compare multiple local TFS builds (file paths may contain @, e.g. node_modules/@terbiumos/tfs)
npm run bench -- \
  --engines native-opfs,tfs@file:../TFS-old/dist/web/tfs.js,tfs@file:../TFS-new/dist/web/tfs.js,indexeddb

# Everything at once, with per-version JSON output
npm run bench -- \
  --engines native-opfs,tfs@1.1.0,tfs@1.1.0-dev.1,tfs@file:../TFS/dist/web/tfs.js,lightningfs@4.10.5,lightningfs@4.6.2,filer@1.4.1,indexeddb \
  --n 100 --json results.json --results results.md
```

Notes:

- Identical specs are de-duplicated (running `--tfs 1.1.0,1.1.0` once).
- Different specs that resolve to the same version (for example `tfs@1.1.0` and `tfs@latest` when `latest` is `1.1.0`) both run; their ids get a `#2` suffix so every engine has a unique id.
- Local file builds with the same filename get disambiguating path labels; compare them by id or label in the report.
- If comparing an older TFS version that emits browser console/page errors, the run still completes and exits `0` by default (errors are printed and included in both reports). Use `--fail-on-console-errors` for strict CI runs.

Use a local build (for example, the TFS repo next to this one):

```bash
npm run bench -- \
  --engines native-opfs,tfs@file:../TFS/dist/web/tfs.js,lightningfs@4.10.5,indexeddb \
  --n 50 --quiet --json results.json
```

Run a focused CI/agent subset:

```bash
npm run bench -- \
  --engines native-opfs,tfs@1.1.0,lightningfs@4.10.5,indexeddb \
  --only write-1kb,append-1kb,read-1kb,stat-file,readdir-1000,batch-write-10,mixed-session \
  --n 100 --warmup 10 --quiet \
  --results results.md --json results.json --no-samples
```

The published binary works the same way:

```bash
npx @terbiumos/fs-bench --engines native-opfs,tfs@1.1.0,indexeddb --n 100
```

## Commands

```bash
npm run bench -- --help
npm run bench -- --list-engines
npm run bench -- --list-scenarios
npm run bench -- --list-versions tfs
npm run bench -- --list-versions lightningfs
npm run bench -- --list-versions filer
```

## Engine specs

| Spec | Meaning |
| --- | --- |
| `native-opfs` | Native OPFS (aliases: `native`, `opfs`) |
| `indexeddb` | Native IndexedDB object store (aliases: `native-indexeddb`, `idb`) |
| `tfs` | Locally installed `@terbiumos/tfs` in `node_modules` |
| `tfs@1.1.0` | Fetch `@terbiumos/tfs@1.1.0` from npm |
| `tfs@latest` / `tfs@beta` | Resolve the npm dist-tag |
| `tfs@file:../TFS/dist/web/tfs.js` | Use a local JS bundle (a directory also works) |
| `tfs@url:https://.../tfs.js` | Fetch a JS bundle from a URL |
| `lightningfs@4.10.5` | Fetch `@isomorphic-git/lightning-fs@4.10.5` from npm |
| `filer@1.4.1` | Fetch `filer@1.4.1` from npm |

The same `@local`, `@file:`, `@url:` forms are supported for `lightningfs` and `filer`.

- npm retrieval resolves `dist-tags` and exact versions through the registry, downloads the package tarball, extracts only the browser bundle, and verifies its path. The resolved version, tarball URL, bundle path and SHA-256 are written to the report.
- Cache location: `~/.cache/fs-bench` by default, or `--cache-dir <path>` / `FS_BENCH_CACHE_DIR`.
- Registry override: `--registry <url>` or `FS_BENCH_NPM_REGISTRY`.

## CLI options

```text
--engines <list>        Comma-separated engine specs (alias: --backends)
--tfs <list>             Shorthand for tfs@<version> (comma-separated)
--lightningfs <list>     Shorthand for lightningfs@<version>
--filer <list>           Shorthand for filer@<version>
--n <count>              Base measured iterations per scenario (alias: --iterations, default: 200)
--warmup <count>         Base warmup iterations per scenario (default: 20)
--only <ids>             Comma-separated scenario ids
--results <path>         Markdown output (default: results.md; use - for stdout)
--json <path>            JSON output (alias: --json-results; use - for stdout)
--no-samples             Omit raw per-iteration samples from JSON
--cache-dir <path>       Bundle cache directory
--registry <url>         npm registry URL
--browser <path>         Browser executable path
--headed                   Launch a visible browser
--quiet, -q               Suppress progress output
--allow-failures         Exit 0 even when some engine/scenario cells fail
--fail-on-console-errors Exit 1 when the browser logs console/page errors (off by default)
--list-scenarios         Print scenario ids and exit
--list-engines           Print supported engines and exit
--list-versions <pkg>    Print npm dist-tags and versions for a package and exit
```

### CI and agent behavior

- Exit code `0`: all requested engine/scenario cells succeeded. Browser console/page errors are printed and reported but do not fail the run by default.
- Exit code `1`: a fatal setup error, or at least one engine/scenario cell failed. Add `--fail-on-console-errors` to also fail on browser console/page errors. Use `--allow-failures` to keep exit code `0` even then.
- Progress and resolved engine/bundle lines go to stderr; final written paths and a one-line completion summary go to stdout.
- `--quiet` suppresses progress lines.
- Machine-readable output is written by `--json <path>` (schema version `1`); `--no-samples` keeps the file small.
- Browser console errors are captured in both reports (`consoleErrors`) and counted in the completion line.

## Scenarios

All 23 scenarios match the TFS `/bench` suite. Heavy scenarios have an iteration cap. Each engine/scenario pair starts from a fresh root.

| ID | Category | Scenario | Iteration cap |
| --- | --- | --- | --- |
| `write-256b` | Writes | write new 256 B file (flat) | — |
| `write-1kb` | Writes | write new 1 KB file (flat) | — |
| `write-1kb-depth3` | Writes | write new 1 KB file (depth 3) | — |
| `write-64kb` | Writes | write new 64 KB file | 80 |
| `write-1mb` | Writes | write new 1 MB file | 25 |
| `overwrite-1kb` | Writes | overwrite existing 1 KB file | — |
| `append-1kb` | Writes | append 1 KB to growing file | — |
| `write-read-1kb` | Writes | write + read 1 KB round trip | — |
| `batch-write-10` | Stress | write 10 x 1 KB concurrently | 60 |
| `batch-write-50` | Stress | write 50 x 1 KB concurrently | 20 |
| `read-1kb` | Reads | read 1 KB file | — |
| `read-64kb` | Reads | read 64 KB file | 80 |
| `read-1mb` | Reads | read 1 MB file | 25 |
| `stat-file` | Metadata | stat file | — |
| `stat-dir` | Metadata | stat directory (depth 3) | — |
| `readdir-300` | Metadata | readdir (300 entries) | 40 |
| `readdir-1000` | Stress | readdir (1000 entries) | 12 |
| `list-stat-100` | Stress | readdir + stat 100 files | 30 |
| `unlink-1kb` | Delete | unlink file | — |
| `batch-unlink-20` | Stress | unlink 20 files concurrently | 20 |
| `mkdir` | Directories | mkdir single directory | — |
| `rmdir` | Directories | rmdir empty directory | — |
| `mixed-session` | Mixed | mkdir, 5 writes, 5 reads, stat, readdir, 5 unlinks, rmdir | 40 |

Warmup per scenario is `min(--warmup, max(1, floor(iterations / 4)))` and is discarded.

## Metrics and report

Each cell reports:

- median, p95, p99, mean, min, max, standard deviation, ops/s (all in milliseconds for latencies)
- measured and warmup iteration counts
- error message when a cell fails

The Markdown report contains engine resolution details (version, source, bundle path, SHA-256), a median summary table, ratios vs Native OPFS, and full per-engine statistics for every scenario. The JSON report contains the same data plus raw samples unless `--no-samples` is given.

## Fairness notes and caveats

- **Isolation:** every scenario/engine pair uses a fresh OPFS root, IndexedDB database, or LightningFS/Filer database.
- **Order rotation:** engine order is rotated per scenario to reduce ordering bias.
- **Native OPFS** resolves parent directories on every operation, as typical OPFS code does.
- **TFS** coalesces `.TSD` metadata writes (~250 ms) and flushes on `flushMetadata()` or page hide; file data writes are awaited normally.
- **LightningFS** keeps metadata in an in-memory CacheFS and debounces superblock persistence to IndexedDB by 500 ms, so its metadata operations (stat, readdir, mkdir, rmdir) are not directly comparable to durable stores.
- **Append:** TFS and Native OPFS append in place; Filer uses its `appendFile`; LightningFS has no `appendFile` and emulates append with `readFile` + `writeFile`. The append scenario appends to the same growing file every iteration (it grows to roughly `(n + 1)` KB).
- **Native IndexedDB** is a raw single-object-store adapter (one record per path, directories stored as records, `readdir` via a parent-path index), not a POSIX file system.
- **Filer** uses its IndexedDB provider.
- Results depend on browser version, hardware, and load; compare engines within the same run.

## Development

```bash
npm run typecheck
npm run build
npm run prepack
```

&copy; Copyright 2027 TerbiumOS Development

Licensed under the [Apache 2.0 License](./LICENSE)
