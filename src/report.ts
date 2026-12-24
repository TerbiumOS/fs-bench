import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import type { BenchmarkReport, EngineCellResult, ResolvedEngine, ScenarioResult } from './types.js';

function formatNumber(value: number | undefined, digits = 3): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : 'n/a';
}

function formatMs(value: number | undefined): string {
  return formatNumber(value, 3);
}

function formatOps(value: number | undefined): string {
  return formatNumber(value, 1);
}

function formatRatio(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(2)}x` : 'n/a';
}

function markdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function formatCell(cell: EngineCellResult | undefined): string {
  if (!cell) {
    return 'N/A';
  }
  if (cell.status === 'error') {
    return 'ERROR';
  }
  if (cell.status === 'na') {
    return 'N/A';
  }
  return formatMs(cell.medianMs);
}

function formatEngineCell(cell: EngineCellResult | undefined): string {
  if (!cell) {
    return 'not run';
  }
  if (cell.status === 'error') {
    return `error: ${cell.error ?? 'unknown error'}`;
  }
  return cell.status;
}

function renderEngineTable(engines: ResolvedEngine[]): string[] {
  const lines: string[] = [];
  lines.push('| Engine | ID | Kind | Version | Source | Bundle | SHA-256 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const engine of engines) {
    const bundle = engine.bundlePath ? engine.bundlePath : engine.bundleUrl ?? 'builtin';
    const hash = engine.bundleSha256 ? engine.bundleSha256.slice(0, 16) : 'n/a';
    lines.push(
      `| ${markdownCell(engine.label)} | ${markdownCell(engine.id)} | ${engine.kind} | ${markdownCell(engine.resolvedVersion)} | ${engine.source} | ${markdownCell(bundle)} | ${hash} |`,
    );
  }
  return lines;
}

function renderSummary(report: BenchmarkReport): string[] {
  const lines: string[] = [];
  const header = ['Operation', ...report.engines.map((engine) => engine.label)];
  lines.push(`| ${header.map(markdownCell).join(' | ')} |`);
  lines.push(`| ${header.map(() => '---').join(' | ')} |`);
  for (const result of report.results) {
    const cells = report.engines.map((engine) => formatCell(result.engines[engine.id]));
    lines.push(`| ${markdownCell(result.name)} | ${cells.join(' | ')} |`);
  }
  return lines;
}

function renderRatios(report: BenchmarkReport): string[] {
  const native = report.engines.find((engine) => engine.kind === 'native-opfs');
  if (!native) {
    return [];
  }
  const lines: string[] = [];
  const header = ['Operation', ...report.engines.map((engine) => engine.label)];
  lines.push(`| ${header.map(markdownCell).join(' | ')} |`);
  lines.push(`| ${header.map(() => '---').join(' | ')} |`);
  for (const result of report.results) {
    const nativeCell = result.engines[native.id];
    const baseline = nativeCell?.status === 'ok' ? nativeCell.medianMs : undefined;
    const cells = report.engines.map((engine) => {
      const cell = result.engines[engine.id];
      if (!cell || cell.status !== 'ok' || typeof cell.medianMs !== 'number' || typeof baseline !== 'number' || baseline <= 0) {
        return 'n/a';
      }
      return formatRatio(cell.medianMs / baseline);
    });
    lines.push(`| ${markdownCell(result.name)} | ${cells.join(' | ')} |`);
  }
  return lines;
}

function renderScenarioDetails(result: ScenarioResult, engines: ResolvedEngine[]): string[] {
  const lines: string[] = [];
  lines.push(`### ${result.name}`);
  lines.push('');
  lines.push(`Scenario id: \`${result.id}\` (${result.category}); measured iterations: ${result.counts.iterations}, warmup: ${result.counts.warmup}`);
  lines.push('');
  lines.push('| Engine | Status | Median (ms) | p95 (ms) | p99 (ms) | Mean (ms) | Min (ms) | Max (ms) | Std dev (ms) | Ops/s | Error |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const engine of engines) {
    const cell = result.engines[engine.id];
    if (!cell) {
      lines.push(`| ${markdownCell(engine.label)} | not run | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | |`);
      continue;
    }
    if (cell.status !== 'ok') {
      lines.push(
        `| ${markdownCell(engine.label)} | ${markdownCell(formatEngineCell(cell))} | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | ${markdownCell(cell.error ?? '')} |`,
      );
      continue;
    }
    lines.push(
      `| ${markdownCell(engine.label)} | ok | ${formatMs(cell.medianMs)} | ${formatMs(cell.p95Ms)} | ${formatMs(cell.p99Ms)} | ${formatMs(cell.meanMs)} | ${formatMs(cell.minMs)} | ${formatMs(cell.maxMs)} | ${formatMs(cell.stddevMs)} | ${formatOps(cell.opsPerSec)} | |`,
    );
  }
  lines.push('');
  return lines;
}

export function renderMarkdown(report: BenchmarkReport): string {
  const lines: string[] = [];
  lines.push('# fs-bench Results');
  lines.push('');
  lines.push(`Generated at: ${report.generatedAt}`);
  lines.push(`Tool: ${report.tool.name} ${report.tool.version}`);
  lines.push('');
  lines.push('## Machine');
  lines.push('');
  lines.push(`- Platform: ${report.machine.platform}`);
  lines.push(`- Architecture: ${report.machine.arch}`);
  lines.push(`- Node: ${report.machine.node}`);
  lines.push(`- CPU: ${report.machine.cpu}`);
  lines.push(`- Cores: ${report.machine.cores}`);
  lines.push(`- Memory: ${report.machine.memoryGiB} GiB`);
  if (report.browser.userAgent) lines.push(`- Browser: ${report.browser.userAgent}`);
  if (report.browser.version) lines.push(`- Browser version: ${report.browser.version}`);
  if (report.browser.executablePath) lines.push(`- Browser executable: ${report.browser.executablePath}`);
  if (report.browser.platform) lines.push(`- Browser platform: ${report.browser.platform}`);
  if (typeof report.browser.hardwareConcurrency === 'number') {
    lines.push(`- Browser hardware concurrency: ${report.browser.hardwareConcurrency}`);
  }
  if (typeof report.browser.deviceMemoryGiB === 'number') {
    lines.push(`- Browser device memory: ${report.browser.deviceMemoryGiB} GiB`);
  }
  lines.push('');
  lines.push('## Benchmark Settings');
  lines.push('');
  lines.push(`- Engine specs: ${report.options.engineSpecs.join(', ')}`);
  lines.push(`- Base iterations: ${report.options.n}`);
  lines.push(`- Warmup iterations: ${report.options.warmup}`);
  lines.push(`- Scenarios: ${report.scenarios.map((scenario) => scenario.id).join(', ')}`);
  lines.push(`- Registry: ${report.options.registryUrl}`);
  lines.push(`- Cache directory: ${report.options.cacheDir}`);
  lines.push(`- JSON samples included: ${report.options.includeSamples ? 'yes' : 'no'}`);
  lines.push('');
  lines.push('## Engines');
  lines.push('');
  lines.push(...renderEngineTable(report.engines));
  lines.push('');
  lines.push('## Summary (median ms per operation)');
  lines.push('');
  lines.push(...renderSummary(report));
  lines.push('');
  const ratioLines = renderRatios(report);
  if (ratioLines.length > 0) {
    lines.push('## Ratios vs Native OPFS');
    lines.push('');
    lines.push('Lower is better; 1.00x means the same median latency as Native OPFS.');
    lines.push('');
    lines.push(...ratioLines);
    lines.push('');
  }
  lines.push('## Detailed Statistics');
  lines.push('');
  for (const result of report.results) {
    lines.push(...renderScenarioDetails(result, report.engines));
  }
  if (report.errors.length > 0) {
    lines.push('## Errors');
    lines.push('');
    for (const error of report.errors) lines.push(`- ${error}`);
    lines.push('');
  }
  if (report.consoleErrors.length > 0) {
    lines.push('## Browser Console Errors');
    lines.push('');
    for (const error of report.consoleErrors) lines.push(`- ${error.replace(/\r?\n/g, ' ')}`);
    lines.push('');
  }
  lines.push('## Notes');
  lines.push('');
  lines.push('- Each scenario runs every engine against a fresh, isolated OPFS root / IndexedDB database.');
  lines.push('- Warmup is discarded; the warmup count is min(warmup, max(1, floor(iterations / 4))). Heavy scenarios are capped (see scenario details).');
  lines.push('- TFS coalesces `.TSD` metadata writes (~250 ms) and flushes on `flushMetadata()` or page hide; file data writes are awaited normally.');
  lines.push('- LightningFS keeps metadata in an in-memory CacheFS and debounces superblock persistence to IndexedDB by 500 ms, so its metadata numbers are not directly comparable to durable stores. LightningFS emulates append with read + write because it has no appendFile.');
  lines.push('- The Native IndexedDB engine is a raw single-object-store adapter (one record per path, directories stored as records, readdir via a parent index), not a POSIX file system.');
  lines.push('- Native OPFS resolves parent directories on every operation, the way most OPFS code does.');
  lines.push('- The append scenario appends to the same growing file on every iteration (the file grows to ~(n + 1) KB).');
  lines.push('- Benchmark numbers depend on browser version, hardware, and background load; compare engines within the same run.');
  lines.push('');
  return lines.join('\n');
}

export function renderJson(report: BenchmarkReport): string {
  return JSON.stringify(report, null, 2);
}

export async function writeTextFile(resultsPath: string, content: string): Promise<string> {
  const absolutePath = resolve(process.cwd(), resultsPath);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, content, 'utf8');
  return absolutePath;
}

export async function writeResultsMarkdown(resultsPath: string, markdown: string): Promise<string> {
  return writeTextFile(resultsPath, markdown);
}
