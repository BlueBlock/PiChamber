#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const electronDir = path.join(repoRoot, 'packages', 'electron');
const require = createRequire(import.meta.url);

const DEMO_SESSION_ID = '0193f6a0-5b1e-7c2d-9e3f-4a5b6c7d8e9f';
const DEMO_REPLY = 'autosave default changed to true';

const seedDir = path.resolve(process.env.SEED_DIR || path.join(os.tmpdir(), 'pichamber-seed'));
const outDir = path.resolve(process.env.OUT_DIR || path.join(repoRoot, '.ci-electron-smoke'));
const osLabel = process.env.OS_LABEL || `${process.platform}-${process.arch}`;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (check, timeoutMs, description) => {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await wait(250);
  }
  const suffix = lastError ? ` (${lastError instanceof Error ? lastError.message : lastError})` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${description}${suffix}`);
};

const reservePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    server.close(() => resolve(port));
  });
});

class CdpClient {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.socket = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.socket = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (event) => reject(new Error(`WebSocket error: ${event.message || 'unknown'}`)));
      ws.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data));
        if (msg.id) {
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            entry.resolve(msg.result);
          }
          return;
        }
        if (msg.method) {
          const handlers = this.listeners.get(msg.method);
          if (handlers) {
            for (const fn of handlers) fn(msg.params);
          }
        }
      });
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP socket is not open'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation failed');
    }
    return res.result?.value;
  }

  close() {
    try {
      this.socket?.close();
    } catch {
      // ignore
    }
  }
}

const CAPTURES = [
  {
    file: '01-demo-session-light.png',
    title: 'Demo Session (Light)',
    url: `pichamber-ui://app/?session=${DEMO_SESSION_ID}`,
    theme: 'light',
    readyTexts: [DEMO_REPLY],
  },
  {
    file: '02-demo-session-dark.png',
    title: 'Demo Session (Dark)',
    url: `pichamber-ui://app/?session=${DEMO_SESSION_ID}`,
    theme: 'dark',
    readyTexts: [DEMO_REPLY],
  },
  {
    file: '03-settings-about-dark.png',
    title: 'Settings — About (Dark)',
    url: 'pichamber-ui://app/?settings=about',
    theme: 'dark',
    readyTexts: ['About', 'Instance URLs'],
  },
  {
    file: '04-settings-appearance-light.png',
    title: 'Settings — Appearance (Light)',
    url: 'pichamber-ui://app/?settings=appearance',
    theme: 'light',
    readyTexts: ['Appearance'],
  },
];

async function main() {
  const startedAt = Date.now();
  await mkdir(outDir, { recursive: true });

  const seedHome = path.join(seedDir, 'home');
  const seedData = path.join(seedDir, 'data');
  const xdgConfig = path.join(seedDir, 'xdg-config');
  const xdgRuntime = path.join(seedDir, 'xdg-runtime');
  const appData = path.join(seedDir, 'appdata');
  const localAppData = path.join(seedDir, 'localappdata');
  await mkdir(path.join(seedHome, 'Library', 'Application Support'), { recursive: true });
  await mkdir(xdgConfig, { recursive: true });
  await mkdir(xdgRuntime, { recursive: true, mode: 0o700 });
  await mkdir(appData, { recursive: true });
  await mkdir(localAppData, { recursive: true });

  const debugPort = await reservePort();
  const electronBin = process.platform === 'win32'
    ? path.join(electronDir, 'node_modules', 'electron', 'dist', 'electron.exe')
    : path.join(electronDir, 'node_modules', '.bin', 'electron');
  const electronPkg = require(path.join(electronDir, 'node_modules', 'electron', 'package.json'));

  const electronArgs = ['./main.mjs', `--remote-debugging-port=${debugPort}`];
  if (process.platform === 'linux') {
    electronArgs.push('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  } else if (process.platform === 'win32') {
    electronArgs.push('--disable-gpu');
  }

  const spawnCmd = process.platform === 'linux' ? 'xvfb-run' : electronBin;
  const spawnArgs = process.platform === 'linux'
    ? ['-a', '--server-args=-screen 0 1440x900x24', electronBin, ...electronArgs]
    : electronArgs;

  const env = {
    ...process.env,
    ...(process.platform === 'win32' ? {} : { HOME: seedHome, XDG_CONFIG_HOME: xdgConfig, XDG_RUNTIME_DIR: xdgRuntime }),
    PI_CODING_AGENT_DIR: path.join(seedHome, '.pi', 'agent'),
    PICHAMBER_DATA_DIR: seedData,
    PICHAMBER_ELECTRON_DEV: '1',
    PICHAMBER_ELECTRON_USE_BUNDLED_UI: '1',
    PICHAMBER_DISABLE_PWA_DEV: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;

  const logs = [];
  const pushLog = (stream, chunk) => {
    const text = String(chunk);
    logs.push(`[${stream}] ${text}`);
    if (logs.length > 500) logs.shift();
  };

  console.log(`[ci-electron-smoke] Starting Electron on ${osLabel} (CDP port ${debugPort})`);
  const child = spawn(spawnCmd, spawnArgs, {
    cwd: electronDir,
    env,
    detached: process.platform === 'linux',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => pushLog('stdout', chunk));
  child.stderr.on('data', (chunk) => pushLog('stderr', chunk));

  let exitedEarly = null;
  child.on('exit', (code, signal) => {
    exitedEarly = `code=${code ?? 'null'} signal=${signal ?? 'none'}`;
  });

  const metrics = {
    osLabel,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    nodeVersion: process.version,
    electronVersion: electronPkg.version,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: 0,
    runtimeInfo: null,
    captures: [],
    pageErrors: [],
    consoleErrors: [],
    status: 'failed',
    error: null,
  };

  let client = null;
  try {
    const target = await waitFor(async () => {
      if (exitedEarly) throw new Error(`Electron exited early (${exitedEarly})`);
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (!res.ok) return null;
      const list = await res.json();
      return list.find(
        (entry) => entry.type === 'page' && entry.webSocketDebuggerUrl && String(entry.url || '').startsWith('pichamber-ui://'),
      ) || null;
    }, 90_000, 'Electron pichamber-ui:// BrowserWindow');

    console.log(`[ci-electron-smoke] Attached to target: ${target.url}`);
    client = new CdpClient(target.webSocketDebuggerUrl);
    await client.connect();
    await client.send('Page.enable');
    await client.send('Runtime.enable');

    client.on('Runtime.exceptionThrown', (params) => {
      const desc = params?.exceptionDetails?.exception?.description
        || params?.exceptionDetails?.text
        || 'Unknown page exception';
      metrics.pageErrors.push(desc);
      console.error(`[page-error] ${desc}`);
    });
    client.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type !== 'error') return;
      const text = (params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' ').trim();
      if (text) metrics.consoleErrors.push(text);
    });

    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // Wait for initial app shell to finish bootstrapping before navigating.
    await waitFor(async () => {
      const ready = await client.evaluate(`Boolean(document.querySelector('#root')?.children.length > 0 && document.body.innerText.trim().length > 20)`);
      return ready;
    }, 45_000, 'initial React mount');

    metrics.runtimeInfo = await client.evaluate(`({
      href: location.href,
      title: document.title,
      apiBaseUrl: window.__PICHAMBER_API_BASE_URL__ || null,
      localOrigin: window.__PICHAMBER_LOCAL_ORIGIN__ || null,
      userAgent: navigator.userAgent,
      platform: navigator.platform
    })`);

    for (const step of CAPTURES) {
      const stepStart = Date.now();
      await client.send('Emulation.setEmulatedMedia', {
        features: [
          { name: 'prefers-color-scheme', value: step.theme },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ],
      });

      const currentHref = await client.evaluate('location.href');
      if (currentHref !== step.url) {
        await client.send('Page.navigate', { url: step.url });
      }

      await waitFor(async () => {
        const bodyText = await client.evaluate('document.body ? document.body.innerText : ""');
        if (typeof bodyText !== 'string') return false;
        return step.readyTexts.every((needle) => bodyText.includes(needle));
      }, 45_000, `${step.file} (${step.readyTexts.join(', ')})`);

      await wait(900);
      const { data } = await client.send('Page.captureScreenshot', { format: 'png' });
      const filePath = path.join(outDir, step.file);
      await writeFile(filePath, Buffer.from(data, 'base64'));
      const elapsedMs = Date.now() - stepStart;

      metrics.captures.push({
        file: step.file,
        title: step.title,
        theme: step.theme,
        url: step.url,
        elapsedMs,
      });
      console.log(`[ci-electron-smoke] Captured ${step.file} (${elapsedMs}ms)`);
    }

    if (metrics.pageErrors.length > 0) {
      throw new Error(`Uncaught page errors detected: ${metrics.pageErrors.join(' | ')}`);
    }

    metrics.status = 'passed';
  } catch (error) {
    metrics.error = error instanceof Error ? error.message : String(error);
    console.error(`[ci-electron-smoke] FAILED: ${metrics.error}`);
    console.error('--- Electron log tail ---\n' + logs.slice(-60).join(''));
    process.exitCode = 1;
  } finally {
    metrics.durationMs = Date.now() - startedAt;
    client?.close();
    const signalTree = (sig) => {
      if (process.platform === 'win32' && child.pid) {
        try {
          spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
          return;
        } catch {
          // fall through
        }
      }
      if (process.platform === 'linux' && child.pid) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          // fall through
        }
      }
      try {
        child.kill(sig);
      } catch {
        // ignore
      }
    };
    if (child.exitCode === null && child.signalCode === null) {
      signalTree('SIGTERM');
      await wait(1500);
      if (child.exitCode === null && child.signalCode === null) {
        signalTree('SIGKILL');
      }
    }
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.unref();
    await writeFile(path.join(outDir, 'metrics.json'), JSON.stringify(metrics, null, 2));
    await writeFile(path.join(outDir, 'electron.log'), logs.join(''));
  }
}

await main();
process.exit(process.exitCode ?? 0);
