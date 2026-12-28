// Process/stack harness and HTTP client for the black-box verifier.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { sleep } from './core';

export const LIB_DIR = dirname(fileURLToPath(import.meta.url));
export const VERIFIER_DIR = resolve(LIB_DIR, '..');
export const REPO_ROOT = resolve(VERIFIER_DIR, '..');

export interface CliArgs {
  app: string; apiApp: string; gate: boolean; out: string; log: string; basePort: number;
  soakSeconds: number | undefined; concurrency: number; soakOut: string; help: boolean; errors: string[];
}

export function parseCli(argv: string[]): CliArgs {
  const a: CliArgs = {
    app: resolve(VERIFIER_DIR, '..', 'reference-solution'), apiApp: '', gate: false,
    out: resolve(VERIFIER_DIR, '..', 'proof', 'AC3-results.json'), log: '', basePort: 19200,
    soakSeconds: undefined, concurrency: 30, soakOut: resolve(VERIFIER_DIR, '..', 'evidence', 'perf-soak.json'), help: false, errors: [],
  };
  const take = (i: number, flag: string): string => { if (i + 1 >= argv.length) { a.errors.push(flag + ' needs a value'); return ''; } return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { a.help = true; continue; }
    if (arg === '--gate') { a.gate = true; continue; }
    const m = arg.match(/^--(app|api-app|out|log|base-port|soak-seconds|concurrency|soak-out)(?:=(.*))?$/);
    if (!m) { a.errors.push('unknown argument: ' + arg); continue; }
    let val = m[2] !== undefined ? m[2] : take(i, arg);
    if (m[2] === undefined) i++;
    if (m[1] === 'app') a.app = resolve(process.cwd(), val);
    else if (m[1] === 'api-app') a.apiApp = resolve(process.cwd(), val);
    else if (m[1] === 'out') a.out = resolve(process.cwd(), val);
    else if (m[1] === 'log') a.log = resolve(process.cwd(), val);
    else if (m[1] === 'soak-out') a.soakOut = resolve(process.cwd(), val);
    else if (m[1] === 'base-port') { a.basePort = Number(val); if (!Number.isInteger(a.basePort) || a.basePort < 1024 || a.basePort > 65000) a.errors.push('bad --base-port ' + val); }
    else if (m[1] === 'soak-seconds') { a.soakSeconds = Number(val); if (!Number.isFinite(a.soakSeconds) || a.soakSeconds < 0) a.errors.push('bad --soak-seconds ' + val); }
    else if (m[1] === 'concurrency') { a.concurrency = Number(val); if (!Number.isInteger(a.concurrency) || a.concurrency < 1 || a.concurrency > 200) a.errors.push('bad --concurrency ' + val); }
  }
  if (!a.apiApp) a.apiApp = a.app;
  if (!a.log) {
    if (a.out === resolve(VERIFIER_DIR, '..', 'proof', 'AC3-results.json')) a.log = resolve(VERIFIER_DIR, '..', 'proof', 'AC3-results.log');
    else a.log = a.out.replace(/\.json$/i, '') + (/\.json$/i.test(a.out) ? '.log' : '.log');
  }
  return a;
}

export interface HttpRes { status: number; text: string; json: any; headers: Record<string, string>; ms: number }

export class Api {
  constructor(public readonly base: string) {}
  async raw(method: string, path: string, opts: { token?: string; body?: unknown; rawBody?: string; contentType?: string; timeoutMs?: number; extraHeaders?: Record<string, string> } = {}): Promise<HttpRes> {
    const headers: Record<string, string> = { ...(opts.extraHeaders ?? {}) };
    if (opts.token) headers['X-Session'] = opts.token;
    let body: string | undefined;
    if (opts.rawBody !== undefined) { body = opts.rawBody; if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = opts.contentType ?? 'text/plain'; }
    else if (opts.body !== undefined) { body = JSON.stringify(opts.body); headers['Content-Type'] = opts.contentType ?? 'application/json'; }
    const t0 = performance.now();
    const res = await fetch(this.base + path, { method, headers, body, signal: AbortSignal.timeout(opts.timeoutMs ?? 20000) });
    const text = await res.text(); let json: any = undefined; try { json = JSON.parse(text); } catch { json = undefined; }
    const hs: Record<string, string> = {}; res.headers.forEach((v, k) => { hs[k.toLowerCase()] = v; });
    return { status: res.status, text, json, headers: hs, ms: performance.now() - t0 };
  }
  async login(username: string, password: string): Promise<{ token: string; user: any; res: HttpRes }> {
    const res = await this.raw('POST', '/api/login', { body: { username, password } });
    if (res.status !== 200 || !res.json?.token) throw new Error('login failed for ' + username + ': status=' + res.status + ' body=' + res.text.slice(0, 200));
    return { token: res.json.token, user: res.json.user, res };
  }
}

export interface StackOptions { apiDir: string; webDir?: string; apiPort: number; webPort?: number; dataDir?: string; label?: string }
export interface Stack { apiUrl: string; webUrl?: string; dataDir: string; apiLog: string; webLog?: string; stop: () => Promise<void> }

function runNpm(dir: string, script: string, label: string): void {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = spawnSync(npm, ['run', script], { cwd: dir, encoding: 'utf8', timeout: 300000, shell: process.platform === 'win32', env: { ...process.env } });
  if (r.status !== 0) throw new Error(label + ' build failed (' + dir + '): ' + String(r.stderr || r.stdout || r.error || '').slice(-600));
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') { try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 15000 }); } catch { /* ignore */ } }
  else { try { process.kill(pid, 'SIGTERM'); } catch { /* ignore */ } }
}

function tailFile(file: string, n = 800): string { try { const s = readFileSync(file, 'utf8'); return s.slice(-n); } catch { return ''; } }

export async function startStack(o: StackOptions): Promise<Stack> {
  const label = o.label ?? 'stack';
  if (!existsSync(o.apiDir)) throw new Error(label + ': api dir not found: ' + o.apiDir);
  const startApi = join(o.apiDir, 'scripts', 'start-api.mjs');
  if (!existsSync(startApi)) throw new Error(label + ': missing scripts/start-api.mjs in ' + o.apiDir);
  if (!existsSync(join(o.apiDir, 'dist', 'index.cjs'))) {
    if (existsSync(join(o.apiDir, 'package.json'))) runNpm(o.apiDir, existsSync(join(o.apiDir, 'scripts', 'build-server.mjs')) ? 'build:server' : 'build', label + ' api');
    if (!existsSync(join(o.apiDir, 'dist', 'index.cjs'))) throw new Error(label + ': dist/index.cjs missing in ' + o.apiDir + ' (build required)');
  }
  if (o.webDir) {
    if (!existsSync(o.webDir)) throw new Error(label + ': web dir not found: ' + o.webDir);
    if (!existsSync(join(o.webDir, 'build', 'index.js'))) {
      if (existsSync(join(o.webDir, 'package.json'))) runNpm(o.webDir, 'build', label + ' web');
      if (!existsSync(join(o.webDir, 'build', 'index.js'))) throw new Error(label + ': build/index.js missing in ' + o.webDir + ' (build required)');
    }
  }
  const dataDir = o.dataDir ?? mkdtempSync(join(tmpdir(), 'lihe-verify-'));
  mkdirSync(dataDir, { recursive: true });
  const apiLog = join(dataDir, 'api.log'); const apiFd = openSync(apiLog, 'a');
  const apiProc: ChildProcess = spawn('node', ['scripts/start-api.mjs'], {
    cwd: o.apiDir, env: { ...process.env, PORT: String(o.apiPort), DATA_DIR: dataDir, NODE_ENV: 'production' }, stdio: ['ignore', apiFd, apiFd], windowsHide: true,
  });
  let apiExit: number | null | undefined; apiProc.on('exit', (code) => { apiExit = code; });
  const apiUrl = 'http://127.0.0.1:' + o.apiPort; let apiProc2: ChildProcess | undefined = apiProc; let webProc: ChildProcess | undefined; let webFd: number | undefined;
  const stop = async (): Promise<void> => {
    try { if (webProc?.pid) killTree(webProc.pid); } catch { /* ignore */ }
    try { if (apiProc2?.pid) killTree(apiProc2.pid); } catch { /* ignore */ }
    await sleep(250);
    try { closeSync(apiFd); } catch { /* ignore */ }
    if (webFd !== undefined) { try { closeSync(webFd); } catch { /* ignore */ } }
  };
  try {
    const healthDeadline = Date.now() + 30000; let up = false;
    while (Date.now() < healthDeadline) {
      if (apiExit !== undefined) throw new Error(label + ': API process exited early with code ' + apiExit + '; log tail: ' + tailFile(apiLog));
      try { const r = await fetch(apiUrl + '/api/health', { signal: AbortSignal.timeout(1500) }); if (r.status === 200) { const j: any = await r.json().catch(() => null); if (j && j.ok === true) { up = true; break; } } } catch { /* retry */ }
      await sleep(120);
    }
    if (!up) throw new Error(label + ': API health not ready on ' + apiUrl + '; log tail: ' + tailFile(apiLog));
    let webUrl: string | undefined;
    if (o.webDir) {
      const webPort = o.webPort as number; webUrl = 'http://127.0.0.1:' + webPort;
      const webLog = join(dataDir, 'web.log'); webFd = openSync(webLog, 'a');
      webProc = spawn('node', ['build'], { cwd: o.webDir, env: { ...process.env, PORT: String(webPort), API_BASE_URL: apiUrl, ORIGIN: webUrl, NODE_ENV: 'production' }, stdio: ['ignore', webFd, webFd], windowsHide: true });
      let webExit: number | null | undefined; webProc.on('exit', (code) => { webExit = code; });
      const webDeadline = Date.now() + 30000; let webUp = false;
      while (Date.now() < webDeadline) {
        if (webExit !== undefined) throw new Error(label + ': web process exited early with code ' + webExit + '; log tail: ' + tailFile(webLog));
        try { const r = await fetch(webUrl + '/api/health', { signal: AbortSignal.timeout(1500) }); if (r.status === 200) { const j: any = await r.json().catch(() => null); if (j && j.ok === true) { webUp = true; break; } } } catch { /* retry */ }
        await sleep(120);
      }
      if (!webUp) throw new Error(label + ': web proxy not ready on ' + webUrl + '; log tail: ' + tailFile(webLog));
    }
    return { apiUrl, webUrl, dataDir, apiLog, webLog: webUrl ? join(dataDir, 'web.log') : undefined, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

export function cleanupDir(dir: string): void { try { if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
export function fileSize(p: string): number { try { return statSync(p).size; } catch { return 0; } }

export async function launchBrowser(): Promise<import('playwright-core').Browser> {
  const pw = await import('playwright-core');
  const candidates: string[] = [];
  if (process.env.VERIFIER_BROWSER) candidates.push(process.env.VERIFIER_BROWSER);
  if (process.platform === 'win32') {
    candidates.push('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe');
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else { candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'); }
  let lastErr: unknown;
  try { return await pw.chromium.launch({ headless: true }); } catch (e) { lastErr = e; }
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    try { return await pw.chromium.launch({ headless: true, executablePath: p }); } catch (e) { lastErr = e; }
  }
  throw new Error('browser launch failed: ' + (lastErr instanceof Error ? lastErr.message : String(lastErr)).slice(0, 500));
}
