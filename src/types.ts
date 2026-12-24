export type EngineKind = 'native-opfs' | 'tfs' | 'lightningfs' | 'filer' | 'indexeddb';

export type BundleSource = 'builtin' | 'local' | 'npm' | 'file' | 'url';

export interface EngineSpec {
  kind: EngineKind;
  raw: string;
  requestedVersion: string;
}

export interface ResolvedEngine {
  id: string;
  kind: EngineKind;
  label: string;
  displayName: string;
  packageName?: string | undefined;
  requestedVersion?: string | undefined;
  resolvedVersion: string;
  source: BundleSource;
  bundlePath?: string | undefined;
  bundleUrl?: string | undefined;
  bundleSha256?: string | undefined;
  globalName?: 'tfs' | 'LightningFS' | 'Filer' | undefined;
  registryUrl?: string | undefined;
  tarballUrl?: string | undefined;
  cachePath?: string | undefined;
}

export interface ScenarioDefinition {
  id: string;
  category: string;
  name: string;
  op: string;
  data?: string | undefined;
  count?: number | undefined;
  pathPattern: string;
  dirs?: string[] | undefined;
  files?: Array<{ path: string; data: string }> | undefined;
  seed?: { dir: string; count: number } | undefined;
  precreateFiles?: boolean | undefined;
  precreateBatch?: boolean | undefined;
  precreateDirs?: boolean | undefined;
  maxIterations?: number | undefined;
}

export interface ScenarioRunCounts {
  iterations: number;
  warmup: number;
  total: number;
}

export interface StatsSummary {
  count: number;
  medianMs: number;
  p95Ms: number;
  p99Ms: number;
  meanMs: number;
  minMs: number;
  maxMs: number;
  stddevMs: number;
  opsPerSec: number;
}

export interface EngineCellResult {
  status: 'ok' | 'error' | 'na';
  error?: string | undefined;
  iterations?: number | undefined;
  warmup?: number | undefined;
  count?: number | undefined;
  medianMs?: number | undefined;
  p95Ms?: number | undefined;
  p99Ms?: number | undefined;
  meanMs?: number | undefined;
  minMs?: number | undefined;
  maxMs?: number | undefined;
  stddevMs?: number | undefined;
  opsPerSec?: number | undefined;
  samples?: number[] | undefined;
}

export interface ScenarioResult {
  id: string;
  category: string;
  name: string;
  counts: ScenarioRunCounts;
  engines: Record<string, EngineCellResult>;
}

export interface CliOptions {
  engineSpecs: string[];
  n: number;
  warmup: number;
  only: string[];
  resultsPath: string;
  jsonPath: string | null;
  includeSamples: boolean;
  cacheDir: string;
  registryUrl: string;
  browserPath: string | null;
  headless: boolean;
  quiet: boolean;
  allowFailures: boolean;
  failOnConsoleErrors: boolean;
}

export interface MachineInfo {
  platform: string;
  arch: string;
  node: string;
  cpu: string;
  cores: number;
  memoryGiB: number;
}

export interface BrowserInfo {
  userAgent?: string | undefined;
  platform?: string | undefined;
  hardwareConcurrency?: number | undefined;
  deviceMemoryGiB?: number | undefined;
  version?: string | undefined;
  executablePath?: string | undefined;
}

export interface BenchmarkReport {
  schemaVersion: number;
  generatedAt: string;
  tool: {
    name: string;
    version: string;
  };
  machine: MachineInfo;
  browser: BrowserInfo;
  options: {
    engineSpecs: string[];
    n: number;
    warmup: number;
    only: string[];
    cacheDir: string;
    registryUrl: string;
    headless: boolean;
    includeSamples: boolean;
    resultsPath: string;
    jsonPath: string | null;
    failOnConsoleErrors: boolean;
  };
  engines: ResolvedEngine[];
  scenarios: Array<{
    id: string;
    category: string;
    name: string;
    counts: ScenarioRunCounts;
  }>;
  results: ScenarioResult[];
  errors: string[];
  consoleErrors: string[];
}
