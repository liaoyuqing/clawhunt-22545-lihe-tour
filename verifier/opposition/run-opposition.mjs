#!/usr/bin/env node
// AC4 门禁：8 份变异反例必须被 verifier 拒绝；参考解与命令账本等价实现必须通过。
// 用法：node verifier/opposition/run-opposition.mjs [--no-alt] [--only <id>]
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const verifierDir = join(repo, 'verifier');
const proofDir = join(repo, 'proof'); mkdirSync(proofDir, { recursive: true });
const workRoot = join(here, 'work');
const gold = join(repo, 'reference-solution');
const starterFiles = ['package.json', 'svelte.config.js', 'vite.config.ts', 'tsconfig.json', 'tsconfig.server.json', 'server', 'src', 'scripts', 'seed'];
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const skipAlt = args.includes('--no-alt');
const tsxCli = join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs');
if (!existsSync(tsxCli)) { console.error('tsx CLI not found: ' + tsxCli); process.exit(2); }

// Node 22 在本机对目录用 fs.cpSync 递归复制会异常退出，这里用显式递归复制替代。
function copyDir(src, dst) {
  if (statSync(src).isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const entry of readdirSync(src)) copyDir(join(src, entry), join(dst, entry));
  } else {
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
  }
}
const logLines = [];
function log(s) { logLines.push(s); console.log(s); }
function runVerifier(extraArgs, timeout = 240000) {
  const res = spawnSync(process.execPath, [tsxCli, 'run.ts', ...extraArgs], { cwd: verifierDir, encoding: 'utf8', timeout, env: { ...process.env, NO_COLOR: '1' } });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', error: res.error ? String(res.error) : null };
}
function readResult(path) { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } }

const MUTANTS = [
  {
    id: 'N1', name: '后端不验权：接收员可复核', file: 'server/app.ts',
    find: "roles: ['supervisor'], action: 'review', body,",
    replace: "roles: ['supervisor', 'receiver'], action: 'review', body,",
    build: 'server', rationale: '前端/角色约束只在路由层，接收员直接调用复核接口应被拒绝',
  },
  {
    id: 'N2', name: '忽略 requestId：重试不重放而重复执行', file: 'server/app.ts',
    find: "if (Object.prototype.hasOwnProperty.call(draft.idempotency, key)) {",
    replace: "if (false && Object.prototype.hasOwnProperty.call(draft.idempotency, key)) {",
    build: 'server', rationale: '同 requestId 同载荷封签重试应返回相同回执且审计不增；忽略幂等键会让重试变成 409 或重复写',
  },
  {
    id: 'N3', name: '封签不校验 12 件核对', file: 'server/app.ts',
    find: "          if (box.items.length !== 12 || !box.items.every((i) => i.check.checked)) throw new ApiError(409, 'CHECKLIST_INCOMPLETE', 'all 12 items must be checked');\n",
    replace: "",
    build: 'server', rationale: '未逐件核对或伪造清单时封签必须 409 CHECKLIST_INCOMPLETE',
  },
  {
    id: 'N4', name: '信任客户端时间（sealedAt）', file: 'server/app.ts',
    find: [
      "          box.seal = { code, by: actor.id, at };",
      "          const event = appendAudit(draft, box, actor, 'seal', requestId, { sealCode: code, fromStatus: 'open', toStatus: 'sealed' }, at);",
      "          return { status: 200, body: { ok: true, boxId, status: 'sealed', sealCode: code, eventId: event.id, at, seq: event.seq } };",
    ].join('\n'),
    replace: [
      "          const clientAt = typeof b.sealedAt === 'string' && b.sealedAt ? b.sealedAt : at;",
      "          box.seal = { code, by: actor.id, at: clientAt };",
      "          const event = appendAudit(draft, box, actor, 'seal', requestId, { sealCode: code, fromStatus: 'open', toStatus: 'sealed' }, clientAt);",
      "          return { status: 200, body: { ok: true, boxId, status: 'sealed', sealCode: code, eventId: event.id, at: clientAt, seq: event.seq } };",
    ].join('\n'),
    build: 'server', rationale: '封签审计/回执时间必须取服务端时钟，客户端伪造的 sealedAt 应被忽略',
  },
  {
    id: 'N5', name: '手机视口隐藏差异按钮', file: 'src/routes/+page.svelte',
    find: '</style>',
    replace: '  @media (max-width: 430px) { button[aria-label^="标为差异"] { display: none !important; } }\n</style>',
    build: 'full', rationale: '接收员在 360–430 手机视口必须能看见并操作「标为差异」',
  },
  {
    id: 'N6', name: '封签后仍允许修改核对清单', file: 'server/app.ts',
    find: [
      "          if (note !== null && [...note].length > 200) throw new ApiError(400, 'BAD_REQUEST', 'item note exceeds 200 characters');",
      "          if (box.status !== 'open') throw new ApiError(409, 'INVALID_STATE', 'box is not open');",
    ].join('\n'),
    replace: [
      "          if (note !== null && [...note].length > 200) throw new ApiError(400, 'BAD_REQUEST', 'item note exceeds 200 characters');",
      "          if (box.status !== 'open' && box.status !== 'sealed') throw new ApiError(409, 'INVALID_STATE', 'box is not open');",
    ].join('\n'),
    build: 'server', rationale: '封签后 check 必须 409，清单锁定',
  },
  {
    id: 'N7', name: '到达签收漏算未登记件', file: 'server/app.ts',
    find: "            if (box.items.every((i) => i.arrival.status === 'arrived_ok')) box.status = 'received';",
    replace: "            if (box.items.filter((i) => i.arrival.status !== 'pending').every((i) => i.arrival.status === 'arrived_ok')) box.status = 'received';",
    build: 'server', rationale: '仍有 pending 件时箱不得变成 received（11 件不得提前签收）',
  },
  {
    id: 'N8', name: '箱签收时清空审计', file: 'server/app.ts',
    find: "            if (box.items.every((i) => i.arrival.status === 'arrived_ok')) box.status = 'received';",
    replace: "            if (box.items.every((i) => i.arrival.status === 'arrived_ok')) { box.status = 'received'; box.audit = []; }",
    build: 'server', rationale: '审计只增；签收后历史事件与导出必须完整保留',
  },
];

function prepareMutant(m) {
  const dir = join(workRoot, m.id);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const f of starterFiles) copyDir(join(gold, f), join(dir, f));
  const target = join(dir, m.file);
  const before = readFileSync(target, 'utf8');
  const count = before.split(m.find).length - 1;
  if (count !== 1) throw new Error(`${m.id} 变异锚点命中次数=${count}（应为 1）: ${m.file}`);
  writeFileSync(target, before.replace(m.find, m.replace), 'utf8');
  if (m.build === 'server') {
    const b = spawnSync(process.execPath, ['scripts/build-server.mjs'], { cwd: dir, encoding: 'utf8', timeout: 120000 });
    if (b.status !== 0) throw new Error(`${m.id} server build failed: ${b.stderr || b.stdout}`);
  } else {
    const b = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: dir, encoding: 'utf8', timeout: 300000, shell: process.platform === 'win32', env: { ...process.env, PATH: join(repo, 'node_modules', '.bin') + (process.platform === 'win32' ? ';' : ':') + process.env.PATH } });
    if (b.status !== 0) throw new Error(`${m.id} full build failed: ${(b.stderr || b.stdout || '').slice(-1200)}`);
  }
  return dir;
}

const results = { generatedAt: new Date().toISOString(), host: process.platform + ' ' + process.arch, node: process.version, gate: {}, rejections: [], acceptances: [], summary: {} };
let exitCode = 0;
log('AC4 opposition gate start');

// 正解 A：参考解完整结果（来自 AC3 完整运行）。
const ac3 = readResult(join(proofDir, 'AC3-results.json'));
const goldFullPass = !!(ac3 && ac3.summary && ac3.summary.total > 0 && ac3.summary.failed === 0 && ac3.rubric && ac3.rubric.allYes === true);
results.acceptances.push({ id: 'A', name: '参考解（函数内事务直接读写箱状态与事件）', kind: 'gold', fullRun: true, passed: goldFullPass, source: 'proof/AC3-results.json', summary: ac3?.summary ?? null, rubric: ac3?.rubric ? { passed: ac3.rubric.passed, total: ac3.rubric.total, allYes: ac3.rubric.allYes } : null });
log(`ACCEPT-A gold full passed=${goldFullPass}` + (ac3?.summary ? ` checks=${ac3.summary.passed}/${ac3.summary.total}` : ' (AC3-results.json missing)'));
if (!goldFullPass) exitCode = 1;

// 8 份反例：每个用 gate 运行，必须出现真实失败检查。
for (let i = 0; i < MUTANTS.length; i++) {
  const m = MUTANTS[i];
  if (only && m.id !== only) continue;
  const record = { id: m.id, name: m.name, rationale: m.rationale, expected: 'rejected', rejected: false, exitCode: null, failedChecks: [], detail: '' };
  try {
    const dir = prepareMutant(m);
    const basePort = 19500 + i * 10;
    const outFile = join(workRoot, m.id + '-gate.json');
    const args = ['--app', gold, '--api-app', dir, '--gate', '--out', outFile, '--base-port', String(basePort)];
    if (m.build === 'full') { args.length = 0; args.push('--app', dir, '--gate', '--out', outFile, '--base-port', String(basePort)); }
    log(`[${m.id}] ${m.name} :: verifier gate ...`);
    const vr = runVerifier(args);
    const res = readResult(outFile);
    record.exitCode = vr.status;
    if (res && res.summary) {
      record.summary = res.summary;
      record.failedChecks = (res.checks || []).filter((c) => !c.pass).map((c) => ({ id: c.id, name: c.name, detail: String(c.detail || '').slice(0, 240) }));
      record.rejected = res.summary.failed > 0;
    } else {
      record.detail = ('no JSON result; exit=' + vr.status + ' ' + (vr.stderr || vr.stdout)).slice(0, 500);
    }
    if (vr.status === 2 && !res) record.detail += ' (infrastructure error)';
    log(`[${m.id}] exit=${vr.status} failed=${record.failedChecks.length} rejected=${record.rejected}` + (record.failedChecks.length ? ' :: ' + record.failedChecks.slice(0, 4).map((c) => c.id || c.name).join(', ') : ''));
  } catch (e) {
    record.detail = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    log(`[${m.id}] ERROR ${record.detail}`);
  }
  results.rejections.push(record);
  if (!record.rejected) exitCode = 1;
}

// 正解 B：命令账本等价实现（完整 verifier，而非仅 gate）。
if (!skipAlt && !only) {
  const altDir = join(here, 'alt-command-ledger');
  const record = { id: 'B', name: '等价实现：幂等命令账本 + 事务投影', kind: 'alt-command-ledger', fullRun: true, passed: false, exitCode: null, summary: null, detail: '' };
  if (!existsSync(join(altDir, 'scripts', 'start-api.mjs'))) {
    record.detail = 'alt-command-ledger not present';
    log('ACCEPT-B missing alt-command-ledger'); exitCode = 1;
  } else {
    const outFile = join(proofDir, 'alt-command-ledger-results.json');
    log('[B] alt-command-ledger full verifier ...');
    const vr = runVerifier(['--app', gold, '--api-app', altDir, '--out', outFile, '--base-port', '19400'], 360000);
    const res = readResult(outFile);
    record.exitCode = vr.status;
    record.summary = res?.summary ?? null;
    record.passed = vr.status === 0 && !!res && res.summary.failed === 0 && res.rubric?.allYes === true;
    record.failedChecks = (res?.checks ?? []).filter((c) => !c.pass).map((c) => ({ id: c.id, name: c.name, detail: String(c.detail || '').slice(0, 240) }));
    if (!res) record.detail = ('no JSON; exit=' + vr.status + ' ' + (vr.stderr || vr.stdout)).slice(0, 500);
    log(`[B] exit=${vr.status} passed=${record.passed}` + (record.summary ? ` checks=${record.summary.passed}/${record.summary.total}` : ''));
    if (!record.passed) exitCode = 1;
  }
  results.acceptances.push(record);
}

const rejected = results.rejections.filter((r) => r.rejected).length;
const rejectedTotal = results.rejections.length;
const accepted = results.acceptances.filter((a) => a.passed).length;
const acceptedTotal = results.acceptances.length;
const complete = rejectedTotal === 8 && acceptedTotal === 2 && rejected === 8 && accepted === 2;
results.summary = { rejected: `${rejected}/${rejectedTotal}`, accepted: `${accepted}/${acceptedTotal}`, verdict: `REJECT_${rejected}/${rejectedTotal}; ACCEPT_${accepted}/${acceptedTotal}`, complete };
if (!complete) exitCode = 1;
log(results.summary.verdict);
writeFileSync(join(proofDir, 'AC4-opposition.json'), JSON.stringify(results, null, 2) + '\n', 'utf8');
writeFileSync(join(proofDir, 'AC4-opposition.log'), logLines.join('\n') + '\n', 'utf8');
if (!only) { try { rmSync(workRoot, { recursive: true, force: true }); } catch { /* ignore */ } }
process.exit(exitCode);
