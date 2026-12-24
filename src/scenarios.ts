import type { ScenarioDefinition, ScenarioRunCounts } from './types.js';

export const PAYLOAD_SIZES: Record<string, number> = {
  '256b': 256,
  '1kb': 1024,
  '64kb': 64 * 1024,
  '1mb': 1024 * 1024,
};

/**
 * The 23-scenario suite from the TFS /bench benchmark.
 * Paths use `{i}` as the iteration index placeholder.
 */
export const SCENARIOS: ScenarioDefinition[] = [
  {
    id: 'write-256b',
    category: 'Writes',
    name: 'write new 256 B file (flat)',
    op: 'writeNew',
    data: '256b',
    pathPattern: 'flat-small/new-{i}.bin',
    dirs: ['flat-small'],
  },
  {
    id: 'write-1kb',
    category: 'Writes',
    name: 'write new 1 KB file (flat)',
    op: 'writeNew',
    data: '1kb',
    pathPattern: 'flat/new-{i}.bin',
    dirs: ['flat'],
  },
  {
    id: 'write-1kb-depth3',
    category: 'Writes',
    name: 'write new 1 KB file (depth 3)',
    op: 'writeNew',
    data: '1kb',
    pathPattern: 'deep/a/b/c/new-{i}.bin',
    dirs: ['deep/a/b/c'],
  },
  {
    id: 'write-64kb',
    category: 'Writes',
    name: 'write new 64 KB file',
    op: 'writeNew',
    data: '64kb',
    pathPattern: 'med/new-{i}.bin',
    dirs: ['med'],
    maxIterations: 80,
  },
  {
    id: 'write-1mb',
    category: 'Writes',
    name: 'write new 1 MB file',
    op: 'writeNew',
    data: '1mb',
    pathPattern: 'large/new-{i}.bin',
    dirs: ['large'],
    maxIterations: 25,
  },
  {
    id: 'overwrite-1kb',
    category: 'Writes',
    name: 'overwrite existing 1 KB file',
    op: 'overwrite',
    data: '1kb',
    pathPattern: 'over/file.bin',
    dirs: ['over'],
    files: [{ path: 'over/file.bin', data: '1kb' }],
  },
  {
    id: 'append-1kb',
    category: 'Writes',
    name: 'append 1 KB to growing file',
    op: 'append',
    data: '1kb',
    pathPattern: 'append/file.bin',
    dirs: ['append'],
    files: [{ path: 'append/file.bin', data: '1kb' }],
  },
  {
    id: 'write-read-1kb',
    category: 'Writes',
    name: 'write + read 1 KB round trip',
    op: 'writeRead',
    data: '1kb',
    pathPattern: 'roundtrip/new-{i}.bin',
    dirs: ['roundtrip'],
  },
  {
    id: 'batch-write-10',
    category: 'Stress',
    name: 'write 10 x 1 KB concurrently',
    op: 'writeBatch',
    count: 10,
    data: '1kb',
    pathPattern: 'batch10/b-{i}',
    dirs: ['batch10'],
    maxIterations: 60,
  },
  {
    id: 'batch-write-50',
    category: 'Stress',
    name: 'write 50 x 1 KB concurrently',
    op: 'writeBatch',
    count: 50,
    data: '1kb',
    pathPattern: 'batch50/b-{i}',
    dirs: ['batch50'],
    maxIterations: 20,
  },
  {
    id: 'read-1kb',
    category: 'Reads',
    name: 'read 1 KB file',
    op: 'read',
    data: '1kb',
    pathPattern: 'read/1kb.bin',
    dirs: ['read'],
    files: [{ path: 'read/1kb.bin', data: '1kb' }],
  },
  {
    id: 'read-64kb',
    category: 'Reads',
    name: 'read 64 KB file',
    op: 'read',
    data: '64kb',
    pathPattern: 'read/64kb.bin',
    dirs: ['read'],
    files: [{ path: 'read/64kb.bin', data: '64kb' }],
    maxIterations: 80,
  },
  {
    id: 'read-1mb',
    category: 'Reads',
    name: 'read 1 MB file',
    op: 'read',
    data: '1mb',
    pathPattern: 'read/1mb.bin',
    dirs: ['read'],
    files: [{ path: 'read/1mb.bin', data: '1mb' }],
    maxIterations: 25,
  },
  {
    id: 'stat-file',
    category: 'Metadata',
    name: 'stat file',
    op: 'stat',
    pathPattern: 'read/1kb.bin',
    dirs: ['read'],
    files: [{ path: 'read/1kb.bin', data: '1kb' }],
  },
  {
    id: 'stat-dir',
    category: 'Metadata',
    name: 'stat directory (depth 3)',
    op: 'statDir',
    pathPattern: 'deep/a/b/c',
    dirs: ['deep/a/b/c'],
  },
  {
    id: 'readdir-300',
    category: 'Metadata',
    name: 'readdir (300 entries)',
    op: 'readdir',
    pathPattern: 'many-300',
    dirs: ['many-300'],
    seed: { dir: 'many-300', count: 300 },
    maxIterations: 40,
  },
  {
    id: 'readdir-1000',
    category: 'Stress',
    name: 'readdir (1000 entries)',
    op: 'readdir',
    pathPattern: 'many-1000',
    dirs: ['many-1000'],
    seed: { dir: 'many-1000', count: 1000 },
    maxIterations: 12,
  },
  {
    id: 'list-stat-100',
    category: 'Stress',
    name: 'readdir + stat 100 files',
    op: 'listStat',
    pathPattern: 'list100',
    dirs: ['list100'],
    seed: { dir: 'list100', count: 100 },
    maxIterations: 30,
  },
  {
    id: 'unlink-1kb',
    category: 'Delete',
    name: 'unlink file',
    op: 'unlink',
    data: '1kb',
    pathPattern: 'unlink/f-{i}.bin',
    dirs: ['unlink'],
    precreateFiles: true,
  },
  {
    id: 'batch-unlink-20',
    category: 'Stress',
    name: 'unlink 20 files concurrently',
    op: 'unlinkBatch',
    count: 20,
    data: '1kb',
    pathPattern: 'batch-unlink/b-{i}',
    dirs: ['batch-unlink'],
    precreateBatch: true,
    maxIterations: 20,
  },
  {
    id: 'mkdir',
    category: 'Directories',
    name: 'mkdir single directory',
    op: 'mkdir',
    pathPattern: 'mk/d-{i}',
    dirs: ['mk'],
  },
  {
    id: 'rmdir',
    category: 'Directories',
    name: 'rmdir empty directory',
    op: 'rmdir',
    pathPattern: 'rm/d-{i}',
    dirs: ['rm'],
    precreateDirs: true,
  },
  {
    id: 'mixed-session',
    category: 'Mixed',
    name: 'mixed session (mkdir, 5 writes, 5 reads, stat, readdir, 5 unlinks, rmdir)',
    op: 'mixed',
    data: '1kb',
    pathPattern: 'mixed/s-{i}',
    dirs: ['mixed'],
    maxIterations: 40,
  },
];

export function pathForScenario(scenario: ScenarioDefinition, index: number): string {
  return scenario.pathPattern.replace(/\{i\}/g, String(index));
}

export function scenarioCounts(scenario: ScenarioDefinition, n: number, warmupBase: number): ScenarioRunCounts {
  const iterations = scenario.maxIterations !== undefined ? Math.min(n, scenario.maxIterations) : n;
  const warmup = Math.min(warmupBase, Math.max(1, Math.floor(iterations / 4)));
  return { iterations, warmup, total: iterations + warmup };
}

export function selectScenarios(only: string[]): ScenarioDefinition[] {
  if (only.length === 0) {
    return SCENARIOS;
  }

  const known = new Set(SCENARIOS.map((scenario) => scenario.id));
  const unknown = only.filter((id) => !known.has(id));

  if (unknown.length > 0) {
    throw new Error(`Unknown scenario(s): ${unknown.join(', ')}. Use --list-scenarios to see valid ids.`);
  }

  return SCENARIOS.filter((scenario) => only.includes(scenario.id));
}
