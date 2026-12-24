import os from 'node:os';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { runBrowserBenchmarks } from './browser-runner.js';
import { DEFAULT_REGISTRY_URL, resolveEngines } from './registry.js';
import { scenarioCounts } from './scenarios.js';
import type { BenchmarkReport, CliOptions, EngineCellResult, ScenarioDefinition, ScenarioResult } from './types.js';

export const TOOL_NAME = '@terbiumos/fs-bench';
export const TOOL_VERSION = '1.0.0';

export const DEFAULT_ENGINE_SPECS = ['native-opfs', 'tfs', 'lightningfs', 'filer', 'indexeddb'];

export const DEFAULT_CACHE_DIR = process.env.FS_BENCH_CACHE_DIR ?? join(homedir(), '.cache', 'fs-bench');

export const DEFAULT_OPTIONS: CliOptions = {
  engineSpecs: [...DEFAULT_ENGINE_SPECS],
  n: 200,
  warmup: 20,
  only: [],
  resultsPath: './results.md',
  jsonPath: null,
  includeSamples: true,
  cacheDir: DEFAULT_CACHE_DIR,
  registryUrl: process.env.FS_BENCH_NPM_REGISTRY ?? DEFAULT_REGISTRY_URL,
  browserPath: process.env.PUPPETEER_EXECUTABLE_PATH ?? null,
  headless: true,
  quiet: false,
  allowFailures: false,
  failOnConsoleErrors: false,
};

export async function runBenchmarks(
  options: CliOptions,
  scenarios: ScenarioDefinition[],
): Promise<BenchmarkReport> {
  if (!Number.isInteger(options.n) || options.n < 1) {
    throw new Error('--n must be a positive integer');
  }
  if (!Number.isInteger(options.warmup) || options.warmup < 0) {
    throw new Error('--warmup must be a non-negative integer');
  }
  if (options.engineSpecs.length === 0) {
    throw new Error('At least one engine is required');
  }

  const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const engines = await resolveEngines(options.engineSpecs, options.cacheDir, options.registryUrl);

  if (!options.quiet) {
    for (const engine of engines) {
      const location = engine.bundlePath ?? engine.bundleUrl ?? 'browser builtin';
      process.stderr.write(`Engine ${engine.id}: ${engine.label} [${engine.source}] ${location}\n`);
    }
  }

  const browserRun = await runBrowserBenchmarks(options, engines, scenarios, runId);

  const scenarioById = new Map(scenarios.map((scenario) => [scenario.id, scenario]));
  const results: ScenarioResult[] = browserRun.results.map((rawResult) => {
    const scenario = scenarioById.get(rawResult.id);
    const counts = scenario
      ? scenarioCounts(scenario, options.n, options.warmup)
      : rawResult.counts;
    const engineCells: Record<string, EngineCellResult> = {};

    for (const engine of engines) {
      const rawCell = rawResult.engines[engine.id];
      const cell: EngineCellResult = rawCell
        ? { ...rawCell }
        : { status: 'error', error: 'engine was not run for this scenario', iterations: 0, warmup: 0 };

      if (!options.includeSamples) {
        delete cell.samples;
      }

      engineCells[engine.id] = cell;
    }

    return {
      id: rawResult.id,
      category: rawResult.category,
      name: rawResult.name,
      counts,
      engines: engineCells,
    };
  });

  // Preserve the requested scenario order even if the browser returned them differently.
  results.sort((a, b) => {
    const order = scenarios.findIndex((scenario) => scenario.id === a.id) - scenarios.findIndex((scenario) => scenario.id === b.id);
    return order;
  });

  const errors: string[] = [];
  for (const result of results) {
    for (const engine of engines) {
      const cell = result.engines[engine.id];
      if (cell?.status === 'error') {
        errors.push(`${result.id} / ${engine.id}: ${cell.error ?? 'unknown error'}`);
      }
    }
  }

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    tool: {
      name: TOOL_NAME,
      version: TOOL_VERSION,
    },
    machine: {
      platform: os.platform(),
      arch: os.arch(),
      node: process.version,
      cpu: os.cpus()[0]?.model ?? 'unknown',
      cores: os.cpus().length,
      memoryGiB: Number((os.totalmem() / 1024 / 1024 / 1024).toFixed(2)),
    },
    browser: browserRun.browser,
    options: {
      engineSpecs: options.engineSpecs,
      n: options.n,
      warmup: options.warmup,
      only: options.only,
      cacheDir: options.cacheDir,
      registryUrl: options.registryUrl,
      headless: options.headless,
      includeSamples: options.includeSamples,
      resultsPath: options.resultsPath,
      jsonPath: options.jsonPath,
      failOnConsoleErrors: options.failOnConsoleErrors,
    },
    engines,
    scenarios: scenarios.map((scenario) => ({
      id: scenario.id,
      category: scenario.category,
      name: scenario.name,
      counts: scenarioCounts(scenario, options.n, options.warmup),
    })),
    results,
    errors,
    consoleErrors: browserRun.consoleErrors,
  };
}
