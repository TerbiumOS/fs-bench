import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';

import express from 'express';
import type { Browser, LaunchOptions } from 'puppeteer';
import * as puppeteer from 'puppeteer';

import { runPageSuite, type PageRunArgs, type PageRunOutput } from './page-suite.js';
import type { CliOptions, ResolvedEngine, ScenarioDefinition } from './types.js';

export interface BrowserBenchmarkRun {
  results: PageRunOutput['results'];
  browser: PageRunOutput['browser'] & {
    version?: string | undefined;
    executablePath?: string | undefined;
  };
  consoleErrors: string[];
}

interface ProgressEvent {
  type: string;
  scenarioId: string;
  scenarioName: string;
  scenarioIndex?: number;
  scenarioCount?: number;
  engineId?: string;
  engineLabel?: string;
  status?: string;
  medianMs?: number;
  error?: string;
}

async function resolveBrowserExecutable(explicit: string | null): Promise<string | undefined> {
  if (explicit) {
    return explicit;
  }

  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  try {
    const bundled = await puppeteer.executablePath();
    if (bundled && existsSync(bundled)) {
      return bundled;
    }
  } catch {
    // Puppeteer's managed Chrome is not installed; try system browsers below.
  }

  const candidates: string[] = [];
  const programFiles = process.env.PROGRAMFILES;
  const programFilesX86 = process.env['PROGRAMFILES(X86)'];
  const localAppData = process.env.LOCALAPPDATA;

  if (programFiles) {
    candidates.push(
      resolve(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      resolve(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  }
  if (programFilesX86) {
    candidates.push(
      resolve(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      resolve(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  }
  if (localAppData) {
    candidates.push(resolve(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  }

  candidates.push(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  );

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

async function startServer(engines: ResolvedEngine[]): Promise<{ server: Server; url: string }> {
  const app = express();

  engines.forEach((engine, index) => {
    if (!engine.bundlePath) {
      return;
    }
    const bundlePath = resolve(engine.bundlePath);
    app.get(`/bundles/${index}.js`, (_req, res) => {
      res.sendFile(bundlePath, { dotfiles: 'allow' });
    });
  });

  app.get('/favicon.ico', (_req, res) => {
    res.status(204).end();
  });

  app.get('/', (_req, res) => {
    res.type('html').send('<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"></head><body></body></html>');
  });

  const server = createServer(app);

  return new Promise((resolveListen) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolveListen({
        server,
        url: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

export async function runBrowserBenchmarks(
  options: CliOptions,
  engines: ResolvedEngine[],
  scenarios: ScenarioDefinition[],
  runId: string,
): Promise<BrowserBenchmarkRun> {
  const serverSetup = await startServer(engines);
  const server = serverSetup.server;
  const serverUrl = serverSetup.url;
  let browser: Browser | null = null;

  try {
    const executablePath = await resolveBrowserExecutable(options.browserPath);
    const launchOptions: LaunchOptions = {
      headless: options.headless,
      args: ['--disable-dev-shm-usage', '--no-sandbox'],
      protocolTimeout: 0,
    };

    if (executablePath) {
      launchOptions.executablePath = executablePath;
    }

    try {
      browser = await puppeteer.launch(launchOptions);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Could not launch a browser for fs-bench: ${message}. Install one with "npx puppeteer browsers install chrome" or pass --browser <path>.`,
      );
    }

    const page = await browser.newPage();
    const consoleErrors: string[] = [];

    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text());
      }
    });
    page.on('pageerror', (error) => {
      consoleErrors.push(`pageerror: ${error instanceof Error ? error.message : String(error)}`);
    });

    await page.goto(serverUrl);
    await page.addScriptTag({
      content: 'window.__name = function(target, value) { Object.defineProperty(target, "name", { value, configurable: true }); return target; };',
    });

    for (const [index, engine] of engines.entries()) {
      if (!engine.bundlePath || !engine.globalName) {
        continue;
      }

      await page.addScriptTag({ url: `${serverUrl}/bundles/${index}.js` });
      const captured = await page.evaluate(
        ({ id, globalName }) => {
          const scope = globalThis as any;
          scope.__fsBenchBundles = scope.__fsBenchBundles ?? {};
          const value = scope[globalName];
          if (!value) {
            return false;
          }
          scope.__fsBenchBundles[id] = value;
          return true;
        },
        { id: engine.id, globalName: engine.globalName },
      );

      if (!captured) {
        throw new Error(`Bundle "${engine.id}" loaded but did not define global "${engine.globalName}"`);
      }
    }

    await page.exposeFunction('__fsBenchProgress', (event: ProgressEvent) => {
      if (options.quiet) {
        return;
      }
      if (event.type === 'scenario-start') {
        process.stderr.write(`[${event.scenarioIndex}/${event.scenarioCount}] ${event.scenarioName}\n`);
      } else if (event.type === 'cell-done') {
        const outcome =
          event.status === 'ok' && typeof event.medianMs === 'number'
            ? `${event.medianMs.toFixed(3)} ms`
            : `error: ${event.error ?? 'unknown error'}`;
        process.stderr.write(`  ${event.engineLabel}: ${outcome}\n`);
      }
    });

    const pageArgs: PageRunArgs = {
      runId,
      rootName: `fs-bench-${runId}`,
      engines: engines.map((engine) => ({
        id: engine.id,
        kind: engine.kind,
        label: engine.label,
        globalName: engine.globalName,
      })),
      scenarios,
      iterations: options.n,
      warmup: options.warmup,
    };

    const pageResult = (await page.evaluate(runPageSuite as any, pageArgs as any)) as PageRunOutput;
    const browserVersion = await browser.version();

    return {
      results: pageResult.results,
      browser: {
        ...pageResult.browser,
        version: browserVersion,
        executablePath: executablePath ?? (await resolveBrowserExecutable(null)) ?? undefined,
      },
      consoleErrors,
    };
  } finally {
    await browser?.close().catch(() => undefined);
    server.close();
  }
}
