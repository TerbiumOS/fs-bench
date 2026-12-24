#!/usr/bin/env node
import { pathToFileURL } from 'node:url';

import { DEFAULT_OPTIONS, runBenchmarks, TOOL_NAME, TOOL_VERSION } from './bench.js';
import { listPackageVersions } from './registry.js';
import { renderJson, renderMarkdown, writeTextFile } from './report.js';
import { SCENARIOS, selectScenarios } from './scenarios.js';
import type { CliOptions } from './types.js';

interface ParsedCli {
  options: CliOptions;
  action:
    | { kind: 'help' }
    | { kind: 'version' }
    | { kind: 'list-scenarios' }
    | { kind: 'list-engines' }
    | { kind: 'list-versions'; packageName: string }
    | null;
}

function parsePositiveInt(flag: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return parsed;
}

function parseNonNegativeInt(flag: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${flag} must be a non-negative integer`);
  }
  return parsed;
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function addPrefixedVersion(specs: string[], prefix: string, value: string): void {
  const aliases =
    prefix === 'tfs'
      ? ['tfs@', '@terbiumos/tfs@']
      : prefix === 'lightningfs'
        ? ['lightningfs@', 'lightning@', '@isomorphic-git/lightning-fs@']
        : ['filer@'];

  for (const entry of splitList(value)) {
    const lowered = entry.toLowerCase();
    if (aliases.some((alias) => lowered.startsWith(alias))) {
      specs.push(entry);
    } else {
      specs.push(`${prefix}@${entry}`);
    }
  }
}

function printHelp(): void {
  console.log(`fs-bench - benchmark web file systems in a headless browser

Usage:
  fs-bench [options]

Engines:
  native-opfs                         Raw File System Access API (OPFS)
  indexeddb                             Raw IndexedDB object store (single records per path)
  tfs[ @<version> | @latest | @beta | @local | @file:<path> | @url:<url> ]
  lightningfs[ @<version> | @latest | @local | @file:<path> | @url:<url> ]
  filer[ @<version> | @latest | @local | @file:<path> | @url:<url> ]

  Package versions are fetched from the npm registry and cached on disk.
  Without @<version>, the locally installed package in node_modules is used.

Options:
  --engines <list>        Comma-separated engine specs (alias: --backends)
                            Default: native-opfs,tfs,lightningfs,filer,indexeddb
  --tfs <list>             Shorthand for tfs@<version> (comma-separated, e.g. 1.1.0,1.1.0-dev.1)
  --lightningfs <list>     Shorthand for lightningfs@<version>
  --filer <list>           Shorthand for filer@<version>
  --n <count>              Base measured iterations per scenario (alias: --iterations, default: 200)
  --warmup <count>         Base warmup iterations per scenario (default: 20)
  --only <ids>             Comma-separated scenario ids (see --list-scenarios)
  --results <path>         Markdown output path (default: results.md; use - for stdout)
  --json <path>            JSON output path (alias: --json-results; use - for stdout)
  --no-samples            Omit raw per-iteration samples from JSON output
  --cache-dir <path>       Bundle cache directory (default: ~/.cache/fs-bench or FS_BENCH_CACHE_DIR)
  --registry <url>         npm registry URL (default: https://registry.npmjs.org or FS_BENCH_NPM_REGISTRY)
  --browser <path>         Browser executable path (default: auto-detect; env PUPPETEER_EXECUTABLE_PATH)
  --headed                   Launch a visible browser instead of headless
  --quiet, -q               Suppress progress output
  --allow-failures         Exit 0 even when some engine/scenario cells fail
  --fail-on-console-errors Exit 1 when the browser logs console/page errors (off by default)
  --list-scenarios         Print all scenario ids and exit
  --list-engines           Print supported engines and exit
  --list-versions <pkg>    Print npm dist-tags/versions for tfs, lightningfs, filer or a package name
  --version, -v            Print the fs-bench version
  --help, -h               Show this message

Examples:
  fs-bench --n 100
  fs-bench --engines native-opfs,tfs@1.1.0,tfs@1.1.0-dev.1,lightningfs@4.10.5,filer,indexeddb
  fs-bench --tfs 1.1.0,1.1.0-dev.1 --lightningfs 4.10.5 --only write-1kb,append-1kb,mixed-session
  fs-bench --engines tfs@file:../TFS/dist/web/tfs.js,indexeddb --json results.json --results results.md --quiet
  fs-bench --list-versions tfs
`);
}

function parseCli(argv: string[]): ParsedCli {
  const options: CliOptions = {
    ...DEFAULT_OPTIONS,
    engineSpecs: [],
    only: [],
  };
  let action: ParsedCli['action'] = null;
  let onlySet = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    const equalsIndex = argument.indexOf('=');
    const flag = equalsIndex > 0 ? argument.slice(0, equalsIndex) : argument;
    const inlineValue = equalsIndex > 0 ? argument.slice(equalsIndex + 1) : undefined;

    const nextValue = (): string => {
      if (inlineValue !== undefined) {
        return inlineValue;
      }
      const value = argv[++index];
      if (value === undefined) {
        throw new Error(`Missing value for ${flag}`);
      }
      return value;
    };

    if (flag === '--help' || flag === '-h') {
      action = { kind: 'help' };
      continue;
    }
    if (flag === '--version' || flag === '-v') {
      action = { kind: 'version' };
      continue;
    }
    if (flag === '--list-scenarios') {
      action = { kind: 'list-scenarios' };
      continue;
    }
    if (flag === '--list-engines') {
      action = { kind: 'list-engines' };
      continue;
    }
    if (flag === '--list-versions') {
      action = { kind: 'list-versions', packageName: nextValue() };
      continue;
    }
    if (flag === '--engines' || flag === '--backends') {
      options.engineSpecs.push(...splitList(nextValue()));
      continue;
    }
    if (flag === '--tfs') {
      addPrefixedVersion(options.engineSpecs, 'tfs', nextValue());
      continue;
    }
    if (flag === '--lightningfs' || flag === '--lightning') {
      addPrefixedVersion(options.engineSpecs, 'lightningfs', nextValue());
      continue;
    }
    if (flag === '--filer') {
      addPrefixedVersion(options.engineSpecs, 'filer', nextValue());
      continue;
    }
    if (flag === '--n' || flag === '--iterations') {
      options.n = parsePositiveInt(flag, nextValue());
      continue;
    }
    if (flag === '--warmup') {
      options.warmup = parseNonNegativeInt(flag, nextValue());
      continue;
    }
    if (flag === '--only') {
      if (!onlySet) {
        options.only = [];
        onlySet = true;
      }
      options.only.push(...splitList(nextValue()));
      continue;
    }
    if (flag === '--results') {
      options.resultsPath = nextValue();
      continue;
    }
    if (flag === '--json' || flag === '--json-results') {
      options.jsonPath = nextValue();
      continue;
    }
    if (flag === '--no-samples') {
      options.includeSamples = false;
      continue;
    }
    if (flag === '--include-samples') {
      options.includeSamples = true;
      continue;
    }
    if (flag === '--cache-dir') {
      options.cacheDir = nextValue();
      continue;
    }
    if (flag === '--registry') {
      options.registryUrl = nextValue();
      continue;
    }
    if (flag === '--browser') {
      options.browserPath = nextValue();
      continue;
    }
    if (flag === '--headed') {
      options.headless = false;
      continue;
    }
    if (flag === '--quiet' || flag === '-q') {
      options.quiet = true;
      continue;
    }
    if (flag === '--allow-failures') {
      options.allowFailures = true;
      continue;
    }
    if (flag === '--fail-on-console-errors') {
      options.failOnConsoleErrors = true;
      continue;
    }

    throw new Error(`Unknown argument: ${argument}`);
  }

  if (options.engineSpecs.length === 0) {
    options.engineSpecs = [...DEFAULT_OPTIONS.engineSpecs];
  }

  // De-duplicate engine specs while preserving order.
  options.engineSpecs = [...new Set(options.engineSpecs)];
  options.only = [...new Set(options.only)];

  return { options, action };
}

function printScenarios(): void {
  console.log('Scenarios:');
  for (const scenario of SCENARIOS) {
    const cap = scenario.maxIterations !== undefined ? ` (max ${scenario.maxIterations} iterations)` : '';
    console.log(`  ${scenario.id.padEnd(20)} ${scenario.category.padEnd(13)} ${scenario.name}${cap}`);
  }
}

function printEngines(): void {
  console.log(`Engine specs:
  native-opfs                     Native OPFS (File System Access API)
  indexeddb                         Native IndexedDB object store
  tfs[ @<version>|@latest|@beta|@local|@file:<path>|@url:<url> ]
  lightningfs[ @<version>|@latest|@local|@file:<path>|@url:<url> ]
  filer[ @<version>|@latest|@local|@file:<path>|@url:<url> ]

Default engines: ${DEFAULT_OPTIONS.engineSpecs.join(', ')}`);
}

async function main(): Promise<void> {
  const { options, action } = parseCli(process.argv.slice(2));

  if (action?.kind === 'help') {
    printHelp();
    return;
  }
  if (action?.kind === 'version') {
    console.log(TOOL_VERSION);
    return;
  }
  if (action?.kind === 'list-scenarios') {
    printScenarios();
    return;
  }
  if (action?.kind === 'list-engines') {
    printEngines();
    return;
  }
  if (action?.kind === 'list-versions') {
    const info = await listPackageVersions(action.packageName, options.registryUrl);
    console.log(`Package: ${info.packageName}`);
    console.log('Dist-tags:');
    for (const [tag, version] of Object.entries(info.distTags)) {
      console.log(`  ${tag}: ${version}`);
    }
    console.log(`Versions (${info.versions.length}):`);
    for (const version of info.versions) {
      console.log(`  ${version}`);
    }
    return;
  }

  const scenarios = selectScenarios(options.only);
  const report = await runBenchmarks(options, scenarios);
  const markdown = renderMarkdown(report);
  const json = renderJson(report);

  if (options.resultsPath === '-') {
    process.stdout.write(markdown);
  } else {
    const absolute = await writeTextFile(options.resultsPath, markdown);
    console.log(`Wrote ${absolute}`);
  }

  if (options.jsonPath !== null) {
    if (options.jsonPath === '-') {
      process.stdout.write(json);
    } else {
      const absolute = await writeTextFile(options.jsonPath, json);
      console.log(`Wrote ${absolute}`);
    }
  }

  const failedCells = report.errors.length;
  const consoleErrors = report.consoleErrors.length;
  const engineCount = report.engines.length;
  console.log(
    `fs-bench completed: ${report.results.length} scenario(s), ${engineCount} engine(s), ${failedCells} failed cell(s), ${consoleErrors} browser console error(s)`,
  );

  for (const error of report.errors) {
    console.error(`FAILED ${error}`);
  }
  for (const error of report.consoleErrors) {
    console.error(`BROWSER ERROR ${error.replace(/\r?\n/g, ' ')}`);
  }
  const failed = failedCells > 0 || (options.failOnConsoleErrors && consoleErrors > 0);
  if (failed && !options.allowFailures) {
    process.exitCode = 1;
  }
}

const entryPoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';

if (import.meta.url === entryPoint) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
