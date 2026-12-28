// 任务运行器共用工具：起停 API/Web 子进程、等待健康、Playwright 启动、登录。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const APP_REF = join(REPO, 'reference-solution');
export const APP_STARTER = join(REPO, 'starter-workspace');

export function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
export function sha256(text) { return createHash('sha256').update(text).digest('hex'); }
export function tempDataDir(tag) {
  const dir = join(tmpdir(), 'lihe-' + tag + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8));
  mkdirSync(dir, { recursive: true });
  return dir;
}
export function cleanDir(dir) { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }); }

function tail(buffer, max = 4000) { return buffer.slice(-max); }
export async function waitHttp(url, options = {}) {
  const timeout = options.timeout ?? 40000;
  const started = Date.now();
  let lastError = '';
  while (Date.now() - started < timeout) {
    if (options.proc && options.proc.exitCode !== null) throw new Error('process exited early code=' + options.proc.exitCode + ' ' + (options.logs ? tail(options.logs()) : ''));
    try { const res = await fetch(url, { redirect: 'manual' }); if (res.status < 500) return res; lastError = 'status ' + res.status; } catch (e) { lastError = e instanceof Error ? e.message : String(e); }
    await sleep(160);
  }
  throw new Error('timeout waiting for ' + url + ' (' + lastError + ')' + (options.logs ? ' logs=' + tail(options.logs()) : ''));
}

export function startApi(appDir, { port, dataDir, env = {} } = {}) {
  const logs = { out: '', err: '' };
  const proc = spawn(process.execPath, ['scripts/start-api.mjs'], {
    cwd: appDir, env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', (d) => { logs.out += d.toString(); if (logs.out.length > 60000) logs.out = logs.out.slice(-30000); });
  proc.stderr.on('data', (d) => { logs.err += d.toString(); if (logs.err.length > 60000) logs.err = logs.err.slice(-30000); });
  return { proc, logs, port, logsText: () => logs.out + logs.err };
}

export function startWeb(appDir, { port, apiPort, env = {} } = {}) {
  const logs = { out: '', err: '' };
  const proc = spawn(process.execPath, ['build'], {
    cwd: appDir,
    env: { ...process.env, PORT: String(port), API_BASE_URL: `http://127.0.0.1:${apiPort}`, ORIGIN: `http://127.0.0.1:${port}`, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', (d) => { logs.out += d.toString(); if (logs.out.length > 20000) logs.out = logs.out.slice(-10000); });
  proc.stderr.on('data', (d) => { logs.err += d.toString(); if (logs.err.length > 20000) logs.err = logs.err.slice(-10000); });
  return { proc, logs, port, logsText: () => logs.out + logs.err };
}

export function stopChild(child) {
  const proc = child && child.proc ? child.proc : child;
  if (!proc || proc.exitCode !== null) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else { proc.kill('SIGTERM'); setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* ignore */ } }, 1500).unref?.(); }
  } catch { /* ignore */ }
}

export async function launchBrowser() {
  const { chromium } = await import('playwright-core');
  const attempts = [];
  attempts.push(() => chromium.launch({ headless: true }));
  if (process.env.VERIFIER_BROWSER) attempts.push(() => chromium.launch({ headless: true, executablePath: process.env.VERIFIER_BROWSER }));
  const system = process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe']
    : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  for (const p of system) if (existsSync(p)) attempts.push(() => chromium.launch({ headless: true, executablePath: p }));
  let lastError;
  for (const attempt of attempts) {
    try { return await attempt(); } catch (e) { lastError = e; }
  }
  throw new Error('no browser available: ' + (lastError ? lastError.message : 'unknown'));
}

export async function apiLogin(baseUrl, username, password) {
  const res = await fetch(baseUrl + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  const body = await res.json();
  if (!res.ok) throw new Error('login failed ' + res.status + ' ' + JSON.stringify(body));
  return body;
}
export async function apiCall(baseUrl, token, method, path, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers['x-session'] = token;
  const res = await fetch(baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
}

export function readSeedHash(appDir) {
  return sha256(readFileSync(join(appDir, 'seed', 'seed.json'), 'utf8'));
}
