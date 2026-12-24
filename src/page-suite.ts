import type { EngineCellResult, EngineKind, ScenarioDefinition, ScenarioResult, StatsSummary } from './types.js';

export interface PageEngine {
  id: string;
  kind: EngineKind;
  label: string;
  globalName?: 'tfs' | 'LightningFS' | 'Filer' | undefined;
}

export interface PageRunArgs {
  runId: string;
  rootName: string;
  engines: PageEngine[];
  scenarios: ScenarioDefinition[];
  iterations: number;
  warmup: number;
}

export interface PageRunOutput {
  results: ScenarioResult[];
  browser: {
    userAgent?: string | undefined;
    platform?: string | undefined;
    hardwareConcurrency?: number | undefined;
    deviceMemoryGiB?: number | undefined;
  };
}

/**
 * This function is serialized with `Function.prototype.toString()` and executed
 * inside the headless browser page, so it must be completely self-contained:
 * no references to module-level values or imports at runtime.
 */
export async function runPageSuite(args: PageRunArgs): Promise<PageRunOutput> {
  const globalScope = globalThis as any;
  const progress =
    typeof globalScope.__fsBenchProgress === 'function'
      ? (event: any) => globalScope.__fsBenchProgress(event)
      : () => undefined;
  const bundles: Record<string, any> = globalScope.__fsBenchBundles ?? {};

  const makePayload = (size: number): Uint8Array => {
    const payload = new Uint8Array(size);
    for (let offset = 0; offset < size; offset += 65536) {
      const chunk = crypto.getRandomValues(new Uint8Array(Math.min(65536, size - offset)));
      payload.set(chunk, offset);
    }
    return payload;
  };

  const PAYLOADS: Record<string, Uint8Array> = {
    '256b': makePayload(256),
    '1kb': makePayload(1024),
    '64kb': makePayload(64 * 1024),
    '1mb': makePayload(1024 * 1024),
  };

  const formatError = (error: any): string => {
    if (!error) return 'unknown error';
    const name = error.name && error.name !== 'Error' ? `${error.name}: ` : '';
    return `${name}${error.message ?? String(error)}`;
  };

  const summarize = (samples: number[]): StatsSummary => {
    const sorted = [...samples].sort((a, b) => a - b);
    const count = sorted.length;
    const quantile = (q: number): number => {
      if (count === 0) return Number.NaN;
      const position = (count - 1) * q;
      const lower = Math.floor(position);
      const upper = Math.ceil(position);
      if (lower === upper) return sorted[lower]!;
      return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (position - lower);
    };
    const mean = count === 0 ? Number.NaN : sorted.reduce((total, value) => total + value, 0) / count;
    const variance = count > 1 ? sorted.reduce((total, value) => total + (value - mean) ** 2, 0) / (count - 1) : 0;
    const median = quantile(0.5);
    return {
      count,
      medianMs: median,
      p95Ms: quantile(0.95),
      p99Ms: quantile(0.99),
      meanMs: mean,
      minMs: count ? sorted[0]! : Number.NaN,
      maxMs: count ? sorted[count - 1]! : Number.NaN,
      stddevMs: Math.sqrt(variance),
      opsPerSec: median > 0 ? 1000 / median : Number.NaN,
    };
  };

  const pathFor = (scenario: ScenarioDefinition, index: number): string =>
    scenario.pathPattern.replace(/\{i\}/g, String(index));

  // -------------------------------------------------------------------------
  // Native OPFS adapter
  // -------------------------------------------------------------------------
  const walk = async (root: any, parts: string[], create = false): Promise<any> => {
    let dir = root;
    for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
    return dir;
  };

  const splitPath = (rel: string): { dirs: string[]; name: string } => {
    const parts = String(rel).split('/').filter(Boolean);
    return { dirs: parts.slice(0, -1), name: parts[parts.length - 1]! };
  };

  const createNativeOps = (root: any) => {
    const writeFileAt = async (rel: string, data: Uint8Array): Promise<void> => {
      const { dirs, name } = splitPath(rel);
      const dir = await walk(root, dirs, true);
      const handle = await dir.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(data);
      await writable.close();
    };

    return {
      writeNew: writeFileAt,
      overwrite: writeFileAt,
      append: async (rel: string, data: Uint8Array): Promise<void> => {
        const { dirs, name } = splitPath(rel);
        const handle = await (await walk(root, dirs)).getFileHandle(name);
        const file = await handle.getFile();
        const writable = await handle.createWritable({ keepExistingData: true });
        await writable.seek(file.size);
        await writable.write(data);
        await writable.close();
      },
      read: async (rel: string): Promise<void> => {
        const { dirs, name } = splitPath(rel);
        const handle = await (await walk(root, dirs)).getFileHandle(name);
        await (await handle.getFile()).arrayBuffer();
      },
      stat: async (rel: string): Promise<void> => {
        const { dirs, name } = splitPath(rel);
        const handle = await (await walk(root, dirs)).getFileHandle(name);
        await handle.getFile();
      },
      statDir: async (rel: string): Promise<void> => {
        const { dirs, name } = splitPath(rel);
        await walk(root, dirs.concat(name));
      },
      readdir: async (rel: string): Promise<string[]> => {
        const { dirs, name } = splitPath(rel);
        const dir = await walk(root, dirs.concat(name));
        const names: string[] = [];
        for await (const [entryName] of dir.entries()) names.push(entryName);
        return names;
      },
      unlink: async (rel: string): Promise<void> => {
        const { dirs, name } = splitPath(rel);
        await (await walk(root, dirs)).removeEntry(name);
      },
      mkdir: async (rel: string): Promise<void> => {
        const { dirs, name } = splitPath(rel);
        await walk(root, dirs.concat(name), true);
      },
      rmdir: async (rel: string): Promise<void> => {
        const { dirs, name } = splitPath(rel);
        await (await walk(root, dirs)).removeEntry(name);
      },
    };
  };

  // -------------------------------------------------------------------------
  // TFS adapter
  // -------------------------------------------------------------------------
  const createTfsOps = (fs: any) => ({
    writeNew: (rel: string, data: Uint8Array) => fs.writeFile(`/${rel}`, data),
    overwrite: (rel: string, data: Uint8Array) => fs.writeFile(`/${rel}`, data),
    append: (rel: string, data: Uint8Array) => fs.appendFile(`/${rel}`, data),
    read: (rel: string) => fs.readFile(`/${rel}`, { encoding: null }),
    stat: (rel: string) => fs.stat(`/${rel}`),
    statDir: (rel: string) => fs.stat(`/${rel}`),
    readdir: (rel: string) => fs.readdir(`/${rel}`),
    unlink: (rel: string) => fs.unlink(`/${rel}`),
    mkdir: (rel: string) => fs.mkdir(`/${rel}`),
    rmdir: (rel: string) => fs.rmdir(`/${rel}`),
  });

  // -------------------------------------------------------------------------
  // LightningFS adapter
  // -------------------------------------------------------------------------
  const createLightningOps = (pfs: any) => {
    const mkdirRecursive = async (rel: string): Promise<void> => {
      let current = '';
      for (const part of String(rel).split('/').filter(Boolean)) {
        current += `/${part}`;
        try {
          await pfs.mkdir(current);
        } catch (error: any) {
          const code = error?.code || error?.name;
          if (code !== 'EEXIST') throw error;
        }
      }
    };

    return {
      writeNew: (rel: string, data: Uint8Array) => pfs.writeFile(`/${rel}`, data),
      overwrite: (rel: string, data: Uint8Array) => pfs.writeFile(`/${rel}`, data),
      // LightningFS has no appendFile: read + rewrite is the only option.
      append: async (rel: string, data: Uint8Array): Promise<void> => {
        const existing = await pfs.readFile(`/${rel}`);
        const combined = new Uint8Array(existing.length + data.length);
        combined.set(existing, 0);
        combined.set(data, existing.length);
        await pfs.writeFile(`/${rel}`, combined);
      },
      read: (rel: string) => pfs.readFile(`/${rel}`),
      stat: (rel: string) => pfs.stat(`/${rel}`),
      statDir: (rel: string) => pfs.stat(`/${rel}`),
      readdir: (rel: string) => pfs.readdir(`/${rel}`),
      unlink: (rel: string) => pfs.unlink(`/${rel}`),
      mkdir: mkdirRecursive,
      rmdir: (rel: string) => pfs.rmdir(`/${rel}`),
    };
  };

  // -------------------------------------------------------------------------
  // Filer adapter
  // -------------------------------------------------------------------------
  const createFilerOps = (fs: any, FilerBuffer: any) => {
    const toBuffer = (data: Uint8Array): any => {
      if (FilerBuffer?.from) {
        return FilerBuffer.from(data);
      }
      if (globalScope.Buffer?.from) {
        return globalScope.Buffer.from(data);
      }
      throw new Error('Filer bundle does not expose Buffer.from');
    };

    const mkdirRecursive = async (rel: string): Promise<void> => {
      let current = '';
      for (const part of String(rel).split('/').filter(Boolean)) {
        current += `/${part}`;
        try {
          await fs.promises.mkdir(current);
        } catch (error: any) {
          const code = error?.code || error?.name;
          if (code !== 'EEXIST') throw error;
        }
      }
    };

    return {
      writeNew: (rel: string, data: Uint8Array) => fs.promises.writeFile(`/${rel}`, toBuffer(data)),
      overwrite: (rel: string, data: Uint8Array) => fs.promises.writeFile(`/${rel}`, toBuffer(data)),
      append: (rel: string, data: Uint8Array) => fs.promises.appendFile(`/${rel}`, toBuffer(data)),
      read: (rel: string) => fs.promises.readFile(`/${rel}`),
      stat: (rel: string) => fs.promises.stat(`/${rel}`),
      statDir: (rel: string) => fs.promises.stat(`/${rel}`),
      readdir: (rel: string) => fs.promises.readdir(`/${rel}`),
      unlink: (rel: string) => fs.promises.unlink(`/${rel}`),
      mkdir: mkdirRecursive,
      rmdir: (rel: string) => fs.promises.rmdir(`/${rel}`),
    };
  };

  // -------------------------------------------------------------------------
  // Native IndexedDB adapter (one object store, one record per path)
  // -------------------------------------------------------------------------
  const openIndexedDb = (dbName: string): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        const store = db.createObjectStore('entries', { keyPath: 'path' });
        store.createIndex('byParent', 'parent', { unique: false });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    });

  const createIndexedDbOps = (db: IDBDatabase) => {
    const txDone = (tx: IDBTransaction): Promise<void> =>
      new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      });

    const putEntry = async (entry: any): Promise<void> => {
      const tx = db.transaction('entries', 'readwrite');
      tx.objectStore('entries').put(entry);
      await txDone(tx);
    };

    const getEntry = (path: string): Promise<any> =>
      new Promise((resolve, reject) => {
        const tx = db.transaction('entries', 'readonly');
        const request = tx.objectStore('entries').get(path);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('IndexedDB get failed'));
      });

    const deleteEntry = async (path: string): Promise<void> => {
      const tx = db.transaction('entries', 'readwrite');
      tx.objectStore('entries').delete(path);
      await txDone(tx);
    };

    const listChildren = (parent: string): Promise<string[]> =>
      new Promise((resolve, reject) => {
        const tx = db.transaction('entries', 'readonly');
        const index = tx.objectStore('entries').index('byParent');
        const names: string[] = [];
        const request = index.openKeyCursor(IDBKeyRange.only(parent));
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) {
            resolve(names);
            return;
          }
          const key = String(cursor.primaryKey);
          names.push(key.slice(key.lastIndexOf('/') + 1));
          cursor.continue();
        };
        request.onerror = () => reject(request.error ?? new Error('IndexedDB cursor failed'));
      });

    const normalize = (rel: string): string => `/${String(rel).split('/').filter(Boolean).join('/')}`;
    const parentOf = (path: string): string => {
      const last = path.lastIndexOf('/');
      return last <= 0 ? '/' : path.slice(0, last);
    };
    const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
    const knownDirs = new Set<string>(['/']);

    const ensureDirs = async (rel: string): Promise<void> => {
      const parts = String(rel).split('/').filter(Boolean);
      let current = '';
      for (const part of parts) {
        current += `/${part}`;
        if (knownDirs.has(current)) continue;
        await putEntry({
          path: current,
          parent: parentOf(current),
          name: part,
          kind: 'dir',
          lastModified: Date.now(),
        });
        knownDirs.add(current);
      }
    };

    const putFile = async (rel: string, data: Uint8Array): Promise<void> => {
      const path = normalize(rel);
      await putEntry({
        path,
        parent: parentOf(path),
        name: nameOf(path),
        kind: 'file',
        data,
        size: data.byteLength,
        lastModified: Date.now(),
      });
    };

    return {
      writeNew: putFile,
      overwrite: putFile,
      append: async (rel: string, data: Uint8Array): Promise<void> => {
        const path = normalize(rel);
        const record = await getEntry(path);
        if (!record) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
        const existing: Uint8Array =
          record.data instanceof Uint8Array ? record.data : new Uint8Array(record.data);
        const combined = new Uint8Array(existing.length + data.length);
        combined.set(existing, 0);
        combined.set(data, existing.length);
        await putEntry({
          ...record,
          data: combined,
          size: combined.byteLength,
          lastModified: Date.now(),
        });
      },
      read: async (rel: string): Promise<Uint8Array> => {
        const record = await getEntry(normalize(rel));
        if (!record) throw new Error(`ENOENT: no such file or directory, open '${normalize(rel)}'`);
        return record.data;
      },
      stat: async (rel: string): Promise<any> => {
        const record = await getEntry(normalize(rel));
        if (!record) throw new Error(`ENOENT: no such file or directory, stat '${normalize(rel)}'`);
        return record;
      },
      statDir: async (rel: string): Promise<any> => {
        const record = await getEntry(normalize(rel));
        if (!record) throw new Error(`ENOENT: no such file or directory, stat '${normalize(rel)}'`);
        return record;
      },
      readdir: (rel: string): Promise<string[]> => listChildren(normalize(rel)),
      unlink: (rel: string): Promise<void> => deleteEntry(normalize(rel)),
      mkdir: ensureDirs,
      rmdir: async (rel: string): Promise<void> => {
        const path = normalize(rel);
        await deleteEntry(path);
        knownDirs.delete(path);
      },
    };
  };

  // -------------------------------------------------------------------------
  // Composite operations
  // -------------------------------------------------------------------------
  const withCompositeOps = (engine: PageEngine, ops: any) => {
    const full: any = {
      ...ops,
      writeRead: async (rel: string, data: Uint8Array): Promise<void> => {
        await ops.writeNew(rel, data);
        await ops.read(rel);
      },
      writeBatch: async (rel: string, data: Uint8Array, count: number): Promise<void> => {
        await Promise.all(Array.from({ length: count }, (_, index) => ops.writeNew(`${rel}-${index}.bin`, data)));
      },
      unlinkBatch: async (rel: string, _data: Uint8Array, count: number): Promise<void> => {
        await Promise.all(Array.from({ length: count }, (_, index) => ops.unlink(`${rel}-${index}.bin`)));
      },
      listStat: async (rel: string): Promise<void> => {
        const entries: string[] = await ops.readdir(rel);
        await Promise.all(entries.map((entry) => ops.stat(`${rel}/${entry}`)));
      },
      mixed: async (rel: string, data: Uint8Array): Promise<void> => {
        await ops.mkdir(rel);
        await ops.mkdir(`${rel}/sub`);
        await Promise.all(Array.from({ length: 5 }, (_, index) => ops.writeNew(`${rel}/sub/f-${index}.bin`, data)));
        await Promise.all(Array.from({ length: 5 }, (_, index) => ops.read(`${rel}/sub/f-${index}.bin`)));
        await ops.stat(`${rel}/sub/f-0.bin`);
        await ops.readdir(`${rel}/sub`);
        await Promise.all(Array.from({ length: 5 }, (_, index) => ops.unlink(`${rel}/sub/f-${index}.bin`)));
        await ops.rmdir(`${rel}/sub`);
        await ops.rmdir(rel);
      },
    };
    return { id: engine.id, label: engine.label, ops: full };
  };

  // -------------------------------------------------------------------------
  // Adapter creation
  // -------------------------------------------------------------------------
  const safeId = (value: string): string => String(value).replace(/[^A-Za-z0-9_-]/g, '-');

  const getOpfsRoot = async (scenarioId: string, engineId: string): Promise<any> => {
    if (!globalScope.navigator?.storage?.getDirectory) {
      throw new Error('OPFS requires the File System Access API in a secure context');
    }
    const opfs = await globalScope.navigator.storage.getDirectory();
    const runDir = await opfs.getDirectoryHandle(args.rootName, { create: true });
    const scenarioDir = await runDir.getDirectoryHandle(safeId(scenarioId), { create: true });
    return scenarioDir.getDirectoryHandle(safeId(engineId), { create: true });
  };

  const createAdapter = async (engine: PageEngine, scenario: ScenarioDefinition): Promise<{ id: string; label: string; ops: any }> => {
    const dbName = `fs-bench-${args.runId}-${safeId(scenario.id)}-${safeId(engine.id)}`;

    if (engine.kind === 'native-opfs') {
      const root = await getOpfsRoot(scenario.id, engine.id);
      return withCompositeOps(engine, createNativeOps(root));
    }

    if (engine.kind === 'tfs') {
      const TfsCtor = bundles[engine.id];
      if (typeof TfsCtor !== 'function') {
        throw new Error(`TFS bundle "${engine.id}" did not define a constructor`);
      }
      const root = await getOpfsRoot(scenario.id, engine.id);
      const instance = new TfsCtor(root);
      if (instance?.ready) await instance.ready;
      const pfs = instance?.fs?.promises ?? instance?.promises;
      if (!pfs) throw new Error(`TFS bundle "${engine.id}" did not expose fs.promises`);
      return withCompositeOps(engine, createTfsOps(pfs));
    }

    if (engine.kind === 'lightningfs') {
      const LightningCtor = bundles[engine.id];
      if (typeof LightningCtor !== 'function') {
        throw new Error(`LightningFS bundle "${engine.id}" did not define a constructor`);
      }
      const instance = new LightningCtor(dbName, { wipe: true });
      const pfs = instance?.promises ?? instance;
      if (typeof pfs?.init === 'function') {
        await pfs.init(dbName, { wipe: true });
      }
      return withCompositeOps(engine, createLightningOps(pfs));
    }

    if (engine.kind === 'filer') {
      const FilerCtor = bundles[engine.id];
      if (!FilerCtor?.FileSystem) {
        throw new Error(`Filer bundle "${engine.id}" did not define Filer.FileSystem`);
      }
      const provider = new FilerCtor.FileSystem.providers.IndexedDB(dbName);
      const instance = await new Promise<any>((resolve, reject) => {
        const filerInstance = new FilerCtor.FileSystem({ name: dbName, provider }, (error: any) => {
          if (error) reject(error);
          else resolve(filerInstance);
        });
      });
      return withCompositeOps(engine, createFilerOps(instance, FilerCtor.Buffer));
    }

    if (engine.kind === 'indexeddb') {
      const db = await openIndexedDb(dbName);
      return withCompositeOps(engine, createIndexedDbOps(db));
    }

    throw new Error(`Unsupported engine kind: ${engine.kind}`);
  };

  // -------------------------------------------------------------------------
  // Scenario execution
  // -------------------------------------------------------------------------
  const countsFor = (scenario: ScenarioDefinition): { iterations: number; warmup: number; total: number } => {
    const iterations =
      scenario.maxIterations !== undefined ? Math.min(args.iterations, scenario.maxIterations) : args.iterations;
    const warmup = Math.min(args.warmup, Math.max(1, Math.floor(iterations / 4)));
    return { iterations, warmup, total: iterations + warmup };
  };

  const prepareScenario = async (adapter: { ops: any }, scenario: ScenarioDefinition, total: number): Promise<void> => {
    const ops = adapter.ops;
    for (const dir of scenario.dirs ?? []) await ops.mkdir(dir);
    for (const file of scenario.files ?? []) await ops.writeNew(file.path, PAYLOADS[file.data ?? '1kb']!);
    if (scenario.seed) {
      for (let index = 0; index < scenario.seed.count; index += 1) {
        await ops.writeNew(`${scenario.seed.dir}/seed-${index}.bin`, PAYLOADS['1kb']!);
      }
    }
    if (scenario.precreateFiles) {
      for (let index = 0; index < total; index += 1) {
        await ops.writeNew(pathFor(scenario, index), PAYLOADS[scenario.data ?? '1kb']!);
      }
    }
    if (scenario.precreateBatch) {
      for (let index = 0; index < total; index += 1) {
        for (let item = 0; item < (scenario.count ?? 1); item += 1) {
          await ops.writeNew(`${pathFor(scenario, index)}-${item}.bin`, PAYLOADS[scenario.data ?? '1kb']!);
        }
      }
    }
    if (scenario.precreateDirs) {
      for (let index = 0; index < total; index += 1) {
        await ops.mkdir(pathFor(scenario, index));
      }
    }
  };

  const runScenarioOnAdapter = async (
    adapter: { id: string; label: string; ops: any },
    scenario: ScenarioDefinition,
  ): Promise<EngineCellResult> => {
    const counts = countsFor(scenario);
    await prepareScenario(adapter, scenario, counts.total);
    const op = adapter.ops[scenario.op];
    if (typeof op !== 'function') {
      throw new Error(`operation "${scenario.op}" is not supported by ${adapter.label}`);
    }
    const payload = PAYLOADS[scenario.data ?? '1kb']!;
    const samples = new Array<number>(counts.iterations);
    for (let index = 0; index < counts.total; index += 1) {
      const target = pathFor(scenario, index);
      const start = performance.now();
      await op(target, payload, scenario.count);
      const elapsed = performance.now() - start;
      if (index >= counts.warmup) samples[index - counts.warmup] = elapsed;
    }
    return {
      status: 'ok',
      ...summarize(samples),
      iterations: counts.iterations,
      warmup: counts.warmup,
      samples,
    };
  };

  const results: ScenarioResult[] = [];

  for (let scenarioIndex = 0; scenarioIndex < args.scenarios.length; scenarioIndex += 1) {
    const scenario = args.scenarios[scenarioIndex]!;
    const counts = countsFor(scenario);
    const scenarioResult: ScenarioResult = {
      id: scenario.id,
      category: scenario.category,
      name: scenario.name,
      counts,
      engines: {},
    };
    const orderedEngines = args.engines.map(
      (_, offset) => args.engines[(offset + scenarioIndex) % args.engines.length]!,
    );

    progress({
      type: 'scenario-start',
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      scenarioIndex: scenarioIndex + 1,
      scenarioCount: args.scenarios.length,
    });

    for (const engine of orderedEngines) {
      progress({
        type: 'cell-start',
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        engineId: engine.id,
        engineLabel: engine.label,
      });
      try {
        const adapter = await createAdapter(engine, scenario);
        scenarioResult.engines[engine.id] = await runScenarioOnAdapter(adapter, scenario);
      } catch (error: any) {
        scenarioResult.engines[engine.id] = {
          status: 'error',
          error: formatError(error),
          iterations: 0,
          warmup: 0,
        };
      }
      const cell = scenarioResult.engines[engine.id];
      progress({
        type: 'cell-done',
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        engineId: engine.id,
        engineLabel: engine.label,
        status: cell?.status,
        medianMs: cell?.medianMs,
        error: cell?.error,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    results.push(scenarioResult);
  }

  const nav = globalScope.navigator;
  return {
    results,
    browser: {
      userAgent: nav.userAgent,
      platform: nav.platform,
      hardwareConcurrency: nav.hardwareConcurrency,
      deviceMemoryGiB: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined,
    },
  };
}
