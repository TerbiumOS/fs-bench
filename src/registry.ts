import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import type { EngineKind, EngineSpec, ResolvedEngine } from './types.js';

const requireFromHere = createRequire(import.meta.url);

export const DEFAULT_REGISTRY_URL = 'https://registry.npmjs.org';

interface PackageConfig {
  packageName: string;
  bundlePath: string;
  globalName: 'tfs' | 'LightningFS' | 'Filer';
  displayName: string;
}

export const PACKAGE_CONFIGS: Record<'tfs' | 'lightningfs' | 'filer', PackageConfig> = {
  tfs: {
    packageName: '@terbiumos/tfs',
    bundlePath: 'dist/web/tfs.js',
    globalName: 'tfs',
    displayName: 'TFS',
  },
  lightningfs: {
    packageName: '@isomorphic-git/lightning-fs',
    bundlePath: 'dist/lightning-fs.min.js',
    globalName: 'LightningFS',
    displayName: 'LightningFS',
  },
  filer: {
    packageName: 'filer',
    bundlePath: 'dist/filer.min.js',
    globalName: 'Filer',
    displayName: 'Filer',
  },
};

const NAME_ALIASES: Record<string, EngineKind> = {
  'native-opfs': 'native-opfs',
  native: 'native-opfs',
  opfs: 'native-opfs',
  indexeddb: 'indexeddb',
  'native-indexeddb': 'indexeddb',
  idb: 'indexeddb',
  tfs: 'tfs',
  '@terbiumos/tfs': 'tfs',
  lightningfs: 'lightningfs',
  lightning: 'lightningfs',
  'lightning-fs': 'lightningfs',
  '@isomorphic-git/lightning-fs': 'lightningfs',
  filer: 'filer',
};

export const ENGINE_KINDS: EngineKind[] = ['native-opfs', 'tfs', 'lightningfs', 'filer', 'indexeddb'];

const ALIASES_BY_LENGTH = Object.keys(NAME_ALIASES).sort((a, b) => b.length - a.length);

export function parseEngineSpec(raw: string): EngineSpec {
  const trimmed = raw.trim();

  if (!trimmed) {
    throw new Error('Empty engine spec');
  }

  const lowered = trimmed.toLowerCase();

  for (const alias of ALIASES_BY_LENGTH) {
    if (lowered === alias || lowered.startsWith(`${alias}@`)) {
      const kind = NAME_ALIASES[alias]!;
      let versionPart = lowered === alias ? '' : trimmed.slice(alias.length + 1);

      if (versionPart.startsWith('npm:')) {
        versionPart = versionPart.slice(4);
      }

      if (kind === 'native-opfs' || kind === 'indexeddb') {
        if (versionPart) {
          throw new Error(`Engine "${trimmed.slice(0, alias.length)}" is a browser builtin and does not accept a version`);
        }
        return { kind, raw: trimmed, requestedVersion: '' };
      }

      return { kind, raw: trimmed, requestedVersion: versionPart };
    }
  }

  const firstAt = trimmed.indexOf('@', 1);
  const namePart = firstAt === -1 ? trimmed : trimmed.slice(0, firstAt);
  throw new Error(`Unknown engine "${namePart}". Supported engines: native-opfs, indexeddb, tfs, lightningfs, filer (version syntax: tfs@1.1.0, lightningfs@4.10.5, filer@1.4.1).`);
}

function sanitizeId(value: string): string {
  return value.replace(/[^A-Za-z0-9@._:-]/g, '_');
}

function packageCacheDir(cacheDir: string, packageName: string): string {
  return join(cacheDir, packageName.replace(/^@/, '').replace(/\//g, '__'));
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function isExactVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version);
}

function findPackageVersion(startDir: string): string {
  let current = startDir;

  for (let depth = 0; depth < 12; depth += 1) {
    const packageJsonPath = join(current, 'package.json');

    if (existsSync(packageJsonPath)) {
      try {
        const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version?: string };
        if (parsed.version) {
          return parsed.version;
        }
      } catch {
        // Keep walking up.
      }
    }

    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return 'unknown';
}

function resolveLocalBundle(config: PackageConfig): string {
  const subpath = `${config.packageName}/${config.bundlePath}`;

  try {
    return requireFromHere.resolve(subpath);
  } catch {
    const packageSegments = [...config.packageName.split('/'), ...config.bundlePath.split('/')];
    const fallbacks = [
      join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', ...packageSegments),
      join(process.cwd(), 'node_modules', ...packageSegments),
    ];
    for (const fallback of fallbacks) {
      if (existsSync(fallback)) {
        return fallback;
      }
    }
    throw new Error(`Could not find local bundle "${subpath}". Run npm install or use ${config.packageName}@<version>.`);
  }
}

interface TarEntry {
  path: string;
  data: Buffer;
}

function extractTarEntry(tgz: Buffer, entryPath: string): Buffer | null {
  let tar: Buffer;

  try {
    tar = gunzipSync(tgz);
  } catch {
    // Some registries may serve an uncompressed tar; try it as-is.
    tar = tgz;
  }

  let offset = 0;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);

    let allZero = true;
    for (let index = 0; index < 512; index += 1) {
      if (header[index] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) {
      break;
    }

    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const sizeText = readTarString(header, 124, 12);
    const size = Number.parseInt(sizeText || '0', 8) || 0;
    const typeFlag = String.fromCharCode(header[156] ?? 0);
    const fullName = (prefix ? `${prefix}/` : '') + name;
    const normalized = fullName.replace(/^\.\//, '').replace(/^\/+/, '');
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;

    if ((typeFlag === '0' || typeFlag === '\0' || typeFlag === '7') && dataEnd <= tar.length) {
      if (normalized === entryPath || normalized.endsWith(`/${entryPath}`)) {
        return Buffer.from(tar.subarray(dataStart, dataEnd));
      }
    }

    offset = dataStart + Math.ceil(size / 512) * 512;
  }

  return null;
}

function readTarString(buffer: Buffer, offset: number, length: number): string {
  const slice = buffer.subarray(offset, offset + length);
  const zeroIndex = slice.indexOf(0);
  return slice.subarray(0, zeroIndex === -1 ? slice.length : zeroIndex).toString('utf8').trim();
}

interface PackumentVersion {
  version?: string;
  dist?: {
    tarball?: string;
    shasum?: string;
    integrity?: string;
  };
}

interface Packument {
  'dist-tags'?: Record<string, string>;
  versions?: Record<string, PackumentVersion>;
}

async function fetchBuffer(url: string, description: string): Promise<Buffer> {
  let response: Response;

  try {
    response = await fetch(url, {
      headers: { 'user-agent': 'fs-bench/1.0.0' },
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to fetch ${description} from ${url}: ${message}`);
  }

  if (!response.ok) {
    throw new Error(`Failed to fetch ${description} from ${url}: HTTP ${response.status} ${response.statusText}`);
  }

  return Buffer.from(await response.arrayBuffer());
}

async function fetchPackument(registryUrl: string, packageName: string): Promise<Packument> {
  const base = registryUrl.replace(/\/+$/, '');
  const encodedName = packageName.replace('/', '%2f');
  const url = `${base}/${encodedName}`;
  const buffer = await fetchBuffer(url, `npm metadata for ${packageName}`);

  try {
    return JSON.parse(buffer.toString('utf8')) as Packument;
  } catch {
    throw new Error(`Invalid npm registry response for ${packageName} from ${url}`);
  }
}

interface CachedPackageMeta {
  packageName: string;
  version: string;
  requestedVersion: string;
  registryUrl: string;
  tarballUrl: string;
  bundlePath: string;
  bundleFile: string;
  bundleSha256: string;
  fetchedAt: string;
}

async function readCachedPackage(cacheDir: string, packageName: string, version: string): Promise<CachedPackageMeta | null> {
  const dir = join(packageCacheDir(cacheDir, packageName), version);
  const metaPath = join(dir, 'meta.json');

  try {
    const meta = JSON.parse(await readFile(metaPath, 'utf8')) as CachedPackageMeta;
    const bundleFile = meta.bundleFile || join(dir, basename(meta.bundlePath));
    if (existsSync(bundleFile)) {
      return { ...meta, bundleFile };
    }
  } catch {
    // Cache miss.
  }

  return null;
}

async function writeCachedPackage(cacheDir: string, meta: CachedPackageMeta, bundle: Buffer): Promise<string> {
  const dir = join(packageCacheDir(cacheDir, meta.packageName), meta.version);
  await mkdir(dir, { recursive: true });
  const bundleFile = join(dir, basename(meta.bundlePath));
  const tmpBundle = `${bundleFile}.${process.pid}.${Date.now()}.tmp`;
  const tmpMeta = `${join(dir, 'meta.json')}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpBundle, bundle);
  await rename(tmpBundle, bundleFile);
  const finalMeta: CachedPackageMeta = { ...meta, bundleFile };
  await writeFile(tmpMeta, JSON.stringify(finalMeta, null, 2), 'utf8');
  await rename(tmpMeta, join(dir, 'meta.json'));
  return bundleFile;
}

function makeNpmEngine(
  kind: 'tfs' | 'lightningfs' | 'filer',
  config: PackageConfig,
  requestedVersion: string,
  resolvedVersion: string,
  meta: CachedPackageMeta,
  bundleFile: string,
): ResolvedEngine {
  const requested = requestedVersion || 'latest';
  const id = sanitizeId(`${kind}@${resolvedVersion}`);
  return {
    id,
    kind,
    label: `${config.displayName} ${resolvedVersion} (npm)`,
    displayName: config.displayName,
    packageName: config.packageName,
    requestedVersion: requested,
    resolvedVersion,
    source: 'npm',
    bundlePath: bundleFile,
    bundleSha256: meta.bundleSha256,
    globalName: config.globalName,
    registryUrl: meta.registryUrl,
    tarballUrl: meta.tarballUrl,
    cachePath: bundleFile,
  };
}

async function resolveNpmEngine(
  kind: 'tfs' | 'lightningfs' | 'filer',
  config: PackageConfig,
  requestedVersion: string,
  cacheDir: string,
  registryUrl: string,
): Promise<ResolvedEngine> {
  const versionQuery = requestedVersion || 'latest';

  if (isExactVersion(versionQuery)) {
    const cached = await readCachedPackage(cacheDir, config.packageName, versionQuery);
    if (cached) {
      return makeNpmEngine(kind, config, requestedVersion, versionQuery, cached, cached.bundleFile);
    }
  }

  const packument = await fetchPackument(registryUrl, config.packageName);
  const distTags = packument['dist-tags'] ?? {};
  const versions = packument.versions ?? {};
  let resolvedVersion: string | undefined;

  if (distTags[versionQuery]) {
    resolvedVersion = distTags[versionQuery];
  } else if (versions[versionQuery]) {
    resolvedVersion = versionQuery;
  } else if (versionQuery === 'latest' && Object.keys(versions).length > 0) {
    const keys = Object.keys(versions);
    resolvedVersion = keys[keys.length - 1];
  }

  if (!resolvedVersion) {
    const available = Object.keys(versions);
    const recent = available.slice(-12).join(', ');
    const tags = Object.entries(distTags).map(([tag, value]) => `${tag}=${value}`).join(', ');
    throw new Error(`Version "${versionQuery}" of ${config.packageName} was not found. Dist-tags: ${tags || 'none'}. Recent versions: ${recent || 'none'}`);
  }

  const cached = await readCachedPackage(cacheDir, config.packageName, resolvedVersion);
  if (cached) {
    return makeNpmEngine(kind, config, requestedVersion, resolvedVersion, cached, cached.bundleFile);
  }

  const versionMeta = versions[resolvedVersion];
  const tarballUrl = versionMeta?.dist?.tarball;

  if (!tarballUrl) {
    throw new Error(`npm registry metadata for ${config.packageName}@${resolvedVersion} did not include a tarball URL`);
  }

  const tarball = await fetchBuffer(tarballUrl, `${config.packageName}@${resolvedVersion} tarball`);
  const bundle = extractTarEntry(tarball, `package/${config.bundlePath}`);

  if (!bundle) {
    throw new Error(`Could not find ${config.bundlePath} inside the ${config.packageName}@${resolvedVersion} tarball`);
  }

  const meta: CachedPackageMeta = {
    packageName: config.packageName,
    version: resolvedVersion,
    requestedVersion: requestedVersion || 'latest',
    registryUrl,
    tarballUrl,
    bundlePath: config.bundlePath,
    bundleFile: '',
    bundleSha256: sha256(bundle),
    fetchedAt: new Date().toISOString(),
  };
  const bundleFile = await writeCachedPackage(cacheDir, meta, bundle);
  return makeNpmEngine(kind, config, requestedVersion, resolvedVersion, meta, bundleFile);
}

async function resolveLocalEngine(kind: 'tfs' | 'lightningfs' | 'filer', config: PackageConfig): Promise<ResolvedEngine> {
  const bundlePath = resolveLocalBundle(config);
  const bundle = await readFile(bundlePath);
  const version = findPackageVersion(dirname(bundlePath));
  return {
    id: sanitizeId(`${kind}@local`),
    kind,
    label: `${config.displayName} ${version} (local)`,
    displayName: config.displayName,
    packageName: config.packageName,
    requestedVersion: 'local',
    resolvedVersion: version,
    source: 'local',
    bundlePath,
    bundleSha256: sha256(bundle),
    globalName: config.globalName,
  };
}

async function resolveFileEngine(
  kind: 'tfs' | 'lightningfs' | 'filer',
  config: PackageConfig,
  fileSpec: string,
): Promise<ResolvedEngine> {
  let bundlePath = resolve(process.cwd(), fileSpec);

  if (!existsSync(bundlePath)) {
    throw new Error(`Bundle file not found: ${bundlePath}`);
  }

  // If a directory was passed, look for the standard bundle inside it.
  const statInfo = await stat(bundlePath);
  if (statInfo.isDirectory()) {
    bundlePath = join(bundlePath, ...config.bundlePath.split('/'));
    if (!existsSync(bundlePath)) {
      throw new Error(`Bundle not found inside directory: ${bundlePath}`);
    }
  }

  const bundle = await readFile(bundlePath);
  const version = findPackageVersion(dirname(bundlePath));
  const relativePath = relative(process.cwd(), bundlePath);
  const displayPath = relativePath && !relativePath.startsWith('..') ? relativePath : bundlePath;
  return {
    id: sanitizeId(`${kind}@file:${basename(bundlePath)}`),
    kind,
    label: `${config.displayName} ${version} (file: ${displayPath})`,
    displayName: config.displayName,
    packageName: config.packageName,
    requestedVersion: `file:${fileSpec}`,
    resolvedVersion: version,
    source: 'file',
    bundlePath,
    bundleSha256: sha256(bundle),
    globalName: config.globalName,
  };
}

async function resolveUrlEngine(
  kind: 'tfs' | 'lightningfs' | 'filer',
  config: PackageConfig,
  url: string,
  cacheDir: string,
): Promise<ResolvedEngine> {
  const bundle = await fetchBuffer(url, `${config.displayName} bundle`);
  const hash = sha256(bundle);
  const dir = join(cacheDir, 'urls', hash);
  await mkdir(dir, { recursive: true });
  const bundlePath = join(dir, `${kind}.js`);
  await writeFile(bundlePath, bundle);
  return {
    id: sanitizeId(`${kind}@url:${basename(new URL(url).pathname) || 'bundle'}`),
    kind,
    label: `${config.displayName} (url: ${url})`,
    displayName: config.displayName,
    packageName: config.packageName,
    requestedVersion: `url:${url}`,
    resolvedVersion: 'url',
    source: 'url',
    bundlePath,
    bundleUrl: url,
    bundleSha256: hash,
    globalName: config.globalName,
    cachePath: bundlePath,
  };
}

export async function resolveEngine(
  rawSpec: string,
  cacheDir: string,
  registryUrl: string,
): Promise<ResolvedEngine> {
  const spec = parseEngineSpec(rawSpec);

  if (spec.kind === 'native-opfs') {
    return {
      id: 'native-opfs',
      kind: spec.kind,
      label: 'Native OPFS',
      displayName: 'Native OPFS',
      resolvedVersion: 'native',
      source: 'builtin',
    };
  }

  if (spec.kind === 'indexeddb') {
    return {
      id: 'indexeddb',
      kind: spec.kind,
      label: 'Native IndexedDB',
      displayName: 'Native IndexedDB',
      resolvedVersion: 'native',
      source: 'builtin',
    };
  }

  const config = PACKAGE_CONFIGS[spec.kind];
  const version = spec.requestedVersion;

  if (!version || version.toLowerCase() === 'local') {
    return resolveLocalEngine(spec.kind, config);
  }

  if (version.startsWith('file:')) {
    return resolveFileEngine(spec.kind, config, version.slice('file:'.length));
  }

  if (version.startsWith('url:')) {
    return resolveUrlEngine(spec.kind, config, version.slice('url:'.length), cacheDir);
  }

  return resolveNpmEngine(spec.kind, config, version, cacheDir, registryUrl);
}

export async function resolveEngines(
  specs: string[],
  cacheDir: string,
  registryUrl: string,
): Promise<ResolvedEngine[]> {
  const resolved: ResolvedEngine[] = [];
  const usedIds = new Set<string>();

  for (const spec of specs) {
    const engine = await resolveEngine(spec, cacheDir, registryUrl);
    let id = engine.id;
    let suffix = 2;

    while (usedIds.has(id)) {
      id = `${engine.id}#${suffix}`;
      suffix += 1;
    }

    usedIds.add(id);
    resolved.push({ ...engine, id });
  }

  return resolved;
}

export interface PackageVersionList {
  packageName: string;
  distTags: Record<string, string>;
  versions: string[];
}

export async function listPackageVersions(packageNameOrKind: string, registryUrl: string): Promise<PackageVersionList> {
  const lowered = packageNameOrKind.toLowerCase();
  let packageName = packageNameOrKind;

  if (lowered === 'tfs') packageName = PACKAGE_CONFIGS.tfs.packageName;
  else if (lowered === 'lightningfs' || lowered === 'lightning' || lowered === 'lightning-fs') packageName = PACKAGE_CONFIGS.lightningfs.packageName;
  else if (lowered === 'filer') packageName = PACKAGE_CONFIGS.filer.packageName;

  const packument = await fetchPackument(registryUrl, packageName);
  return {
    packageName,
    distTags: packument['dist-tags'] ?? {},
    versions: Object.keys(packument.versions ?? {}),
  };
}
