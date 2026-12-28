// 22545 verifier 入口：启动被测函数服务 + Web，运行黑盒套件，输出结果 JSON 与 rubric。
// 用法（cwd = verifier/）：tsx run.ts [--app ../reference-solution] [--api-app 目录] [--out ../proof/AC3-results.json]
//        [--base-port 19450] [--gate] [--soak-seconds 300] [--no-web]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildServer, ensureWebBuild, errText, launchBrowser, rmTemp, startApi, startWeb, stopProc, waitHttp } from './harness';
import { Suite } from './suite';

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2); const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { out[key] = next; i += 1; } else out[key] = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const cwd = process.cwd();
const repoRoot = resolve(cwd, '..');
const appDir = resolve(cwd, String(args.app ?? '../reference-solution'));
const apiAppDir = args['api-app'] !== undefined ? resolve(cwd, String(args['api-app'])) : appDir;
const outPath = resolve(cwd, String(args.out ?? '../proof/AC3-results.json'));
const basePort = Number(args['base-port'] ?? 19450);
const gateMode = args.gate === true || args.gate === 'true' || args.gate === '1';
const soakSeconds = Number(args['soak-seconds'] ?? 0);
const noWeb = args['no-web'] === true || args['no-web'] === '1';
const apiBase = `http://127.0.0.1:${basePort}`;
const webBase = `http://127.0.0.1:${basePort + 1}`;
const logLines: string[] = [];
function log(s: string): void { logLines.push(s); console.log(s); }
function writeOut(payload: Record<string, unknown>): void {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  try { writeFileSync(outPath.replace(/\.json$/i, '') + '.log', logLines.join('\n') + '\n', 'utf8'); } catch { /* ignore */ }
}

let apiProc: Awaited<ReturnType<typeof startApi>> | null = null;
let webProc: Awaited<ReturnType<typeof startWeb>> | null = null;
let browser: Awaited<ReturnType<typeof launchBrowser>> | null = null;
let suite: Suite | null = null;
let exitCode = 1;
const startedAt = new Date().toISOString();
try {
  log(`verifier start mode=${gateMode ? 'gate' : 'full'} app=${appDir} apiApp=${apiAppDir} node=${process.version}`);
  buildServer(apiAppDir);
  apiProc = startApi(apiAppDir, basePort, 'api');
  await waitHttp(apiBase + '/api/health', apiProc);
  log('api ready ' + apiBase);
  if (!noWeb) {
    ensureWebBuild(appDir, log);
    webProc = startWeb(appDir, basePort + 1, apiBase);
    await waitHttp(webBase + '/', webProc, 45000);
    log('web ready ' + webBase);
  }
  if (soakSeconds > 0 && gateMode) throw new Error('--gate 与 --soak-seconds 不应同时使用');
  try { browser = await launchBrowser(); log('browser ready'); } catch (e) { log('browser unavailable: ' + errText(e)); browser = null; }
  suite = new Suite({ apiBase, webBase, browser, soakSeconds: gateMode ? 0 : soakSeconds, repoRoot, log });
  if (gateMode) await suite.runGate(); else await suite.runFull();
  const checks = suite.checks;
  const passed = checks.filter((c) => c.pass).length; const failed = checks.length - passed;
  let rubric: Record<string, unknown> | null = null; let rubricAllYes: boolean | null = null;
  if (!gateMode) {
    const def = JSON.parse(readFileSync(join(repoRoot, 'verifier', 'rubric.json'), 'utf8')) as { items: Array<{ id: string; category: string; question: string; checkIds: string[] | 'ALL' }> };
    const items = def.items.map((it) => {
      const ids: string[] = it.checkIds === 'ALL' ? checks.filter((c) => c.id !== 'P02-soak').map((c) => c.id) : it.checkIds;
      const missing = ids.filter((id) => !checks.some((c) => c.id === id));
      const yes = missing.length === 0 && ids.length > 0 && ids.every((id) => checks.find((c) => c.id === id)?.pass === true);
      return { id: it.id, category: it.category, question: it.question, checkIds: ids, yes, ...(missing.length ? { missing } : {}) };
    });
    const yesCount = items.filter((i) => i.yes).length;
    rubric = { total: items.length, passed: yesCount, allYes: yesCount === items.length, items }; rubricAllYes = rubric.allYes as boolean;
  }
  const okAll = failed === 0 && (gateMode || rubricAllYes === true);
  exitCode = okAll ? 0 : 1;
  const soak = suite.state.soak ?? null;
  if (soak && !gateMode) { mkdirSync(join(repoRoot, 'evidence'), { recursive: true }); writeFileSync(join(repoRoot, 'evidence', 'perf-soak.json'), JSON.stringify(soak, null, 2) + '\n', 'utf8'); }
  writeOut({
    generatedAt: new Date().toISOString(), startedAt, tool: 'lihe-tour-verifier', mode: gateMode ? 'gate' : 'full', node: process.version, platform: `${process.platform} ${process.arch}`,
    app: appDir, apiApp: apiAppDir, basePort, soakSeconds, summary: { total: checks.length, passed, failed, ok: okAll },
    rubric: rubric ?? { total: 0, passed: 0, allYes: null }, checks, perf: soak, firstInteractiveMs: suite.state.firstInteractiveMs ?? null, infrastructureError: null,
  });
  log(`SUMMARY mode=${gateMode ? 'gate' : 'full'} total=${checks.length} passed=${passed} failed=${failed} exit=${exitCode}` + (rubric ? ` rubric=${String(rubric.passed)}/${String(rubric.total)} allYes=${String(rubric.allYes)}` : ''));
} catch (e) {
  const message = errText(e); log('INFRA_ERROR ' + message); console.error('INFRA_ERROR ' + message);
  writeOut({ generatedAt: new Date().toISOString(), startedAt, mode: gateMode ? 'gate' : 'full', node: process.version, platform: `${process.platform} ${process.arch}`, app: appDir, apiApp: apiAppDir, summary: { total: suite?.checks.length ?? 0, passed: suite?.checks.filter((c) => c.pass).length ?? 0, failed: suite?.checks.filter((c) => !c.pass).length ?? 0, ok: false }, rubric: { total: 0, passed: 0, allYes: null }, checks: suite?.checks ?? [], infrastructureError: message });
  exitCode = 2;
} finally {
  try { await browser?.close(); } catch { /* ignore */ }
  await stopProc(webProc); await stopProc(apiProc); if (apiProc) rmTemp(apiProc);
}
process.exit(exitCode);
