// verifier 测试底座：进程管理、HTTP 等待、浏览器启动、CSV 解析与通用工具。
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';

export const REPO_ROOT = resolve(process.cwd(), '..');

export interface ProcHandle {
  proc: ChildProcess; label: string; logs: string[]; dataDir?: string;
}

export function runCmd(cmd: string, args: string[], opts: { cwd: string; env?: Record<string, string | undefined>; timeout?: number }) {
  const isWinCmd = process.platform === 'win32' && /\.cmd$/i.test(cmd);
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd, encoding: 'utf8', timeout: opts.timeout ?? 300000, shell: isWinCmd,
    env: { ...process.env, ...(opts.env ?? {}) } as NodeJS.ProcessEnv,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', error: res.error ? String(res.error) : null };
}

export function npmCmd(args: string[], opts: { cwd: string; env?: Record<string, string | undefined>; timeout?: number }) {
  return runCmd(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, opts);
}

export function tempDataDir(tag: string): string { return mkdtempSync(join(tmpdir(), `lihe-verify-${tag}-`)); }

export async function waitHttp(url: string, proc: ProcHandle, timeoutMs = 45000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    if (proc.proc.exitCode !== null) {
      throw new Error(`${proc.label} exited with code ${proc.proc.exitCode}: ${proc.logs.join('').slice(-1200)}`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (res.status < 500) return;
      lastError = 'HTTP ' + res.status;
    } catch (e) { lastError = (e as Error).message; }
    await sleep(150);
  }
  throw new Error(`${proc.label} not ready at ${url}: ${lastError}; logs: ${proc.logs.join('').slice(-1200)}`);
}

export function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

export async function stopProc(proc: ProcHandle | null | undefined): Promise<void> {
  if (!proc || proc.proc.exitCode !== null || proc.proc.pid === undefined) return;
  const pid = proc.proc.pid;
  try { proc.proc.kill('SIGTERM'); } catch { /* ignore */ }
  for (let i = 0; i < 15 && proc.proc.exitCode === null; i++) await sleep(100);
  if (proc.proc.exitCode === null) {
    if (process.platform === 'win32') { try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F']); } catch { /* ignore */ } }
    else { try { proc.proc.kill('SIGKILL'); } catch { /* ignore */ } }
  }
}

export function spawnTracked(label: string, cmd: string, args: string[], cwd: string, env: Record<string, string | undefined>): ProcHandle {
  const handle: ProcHandle = { proc: null as unknown as ChildProcess, label, logs: [] };
  const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env } as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  handle.proc = child;
  const collect = (buf: Buffer) => { if (handle.logs.length < 400) handle.logs.push(buf.toString('utf8')); };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  child.on('error', (e) => { handle.logs.push('spawn error: ' + String(e)); });
  return handle;
}

export function buildServer(apiAppDir: string): void {
  const script = join(apiAppDir, 'scripts', 'build-server.mjs');
  if (existsSync(script)) {
    const r = runCmd(process.execPath, ['scripts/build-server.mjs'], { cwd: apiAppDir, timeout: 120000 });
    if (r.status !== 0) throw new Error('build server failed: ' + (r.stderr || r.stdout || r.error || '').slice(-800));
  } else if (!existsSync(join(apiAppDir, 'dist', 'index.cjs'))) {
    throw new Error('missing scripts/build-server.mjs and dist/index.cjs in ' + apiAppDir);
  }
}

export function startApi(apiAppDir: string, port: number, tag: string): ProcHandle {
  const dataDir = tempDataDir(tag);
  const started = spawnTracked('api', process.execPath, ['scripts/start-api.mjs'], apiAppDir, { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production' });
  started.dataDir = dataDir;
  return started;
}

export function ensureWebBuild(appDir: string, log: (s: string) => void): void {
  if (existsSync(join(appDir, 'build', 'index.js'))) return;
  log('web build missing, running npm run build in ' + appDir);
  const r = npmCmd(['run', 'build'], { cwd: appDir, timeout: 420000 });
  if (r.status !== 0) throw new Error('web build failed: ' + (r.stderr || r.stdout || r.error || '').slice(-1500));
}

export function startWeb(appDir: string, port: number, apiBase: string): ProcHandle {
  return spawnTracked('web', process.execPath, ['build'], appDir, {
    PORT: String(port), HOST: '127.0.0.1', API_BASE_URL: apiBase, ORIGIN: `http://127.0.0.1:${port}`, NODE_ENV: 'production',
  });
}

const BROWSER_CANDIDATES = [
  process.env.VERIFIER_BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean) as string[];

export async function launchBrowser(): Promise<Browser> {
  const optsBase = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  const errors: string[] = [];
  try { return await chromium.launch(optsBase); } catch (e) { errors.push('bundled chromium: ' + (e as Error).message.slice(0, 160)); }
  for (const exe of BROWSER_CANDIDATES) {
    if (!existsSync(exe)) continue;
    try { return await chromium.launch({ ...optsBase, executablePath: exe }); } catch (e) { errors.push(exe + ': ' + (e as Error).message.slice(0, 120)); }
  }
  throw new Error('no usable Chromium browser. Set VERIFIER_BROWSER or run `npx playwright install chromium`. Attempts: ' + errors.join(' | '));
}

export function rmTemp(proc: ProcHandle): void {
  if (proc.dataDir) { try { rmSync(proc.dataDir, { recursive: true, force: true }); } catch { /* ignore */ } }
}

/** 解析 RFC 4180 CSV（支持引号、双写引号、CRLF/LF 换行）。 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i += 1; } else inQ = false; } else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); cur = ''; rows.push(row); row = []; }
    else if (c !== '\r') cur += c;
  }
  if (cur.length > 0 || row.length > 0) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r[0] ?? '') !== '');
}

export function errText(e: unknown): string { return e instanceof Error ? e.message : String(e); }
