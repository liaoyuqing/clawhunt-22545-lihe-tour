#!/usr/bin/env node
// AC1：题包齐套审计 → proof/AC1-parts.txt
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const proofDir = join(root, 'proof'); mkdirSync(proofDir, { recursive: true });
const lines = []; const problems = [];
function check(name, ok, detail = '') { lines.push((ok ? 'OK   ' : 'FAIL ') + name + (detail ? ' :: ' + detail : '')); if (!ok) problems.push(name + (detail ? ' :: ' + detail : '')); }
const text = (rel) => readFileSync(join(root, rel), 'utf8');
const exists = (rel) => existsSync(join(root, rel));

// 任务说明
check('taskbook/TASK.md', exists('taskbook/TASK.md') && text('taskbook/TASK.md').includes('三轮现场变更') && text('taskbook/TASK.md').includes('72 件'));
check('taskbook/CHANGES.md 三轮', exists('taskbook/CHANGES.md') && ['变更一', '变更二', '变更三'].every((k) => text('taskbook/CHANGES.md').includes(k)));
check('taskbook/CONTRACT.md 接口契约', exists('taskbook/CONTRACT.md') && ['/api/boxes', '/api/boxes/:boxId/seal', '/api/boxes/:boxId/reviews/:discrepancyId', 'requestId', 'export.csv'].every((k) => text('taskbook/CONTRACT.md').includes(k)));
check('taskbook/ACCEPTANCE.md', exists('taskbook/ACCEPTANCE.md') && text('taskbook/ACCEPTANCE.md').includes('data-testid'));
check('taskbook files=4', ['taskbook/TASK.md', 'taskbook/CHANGES.md', 'taskbook/CONTRACT.md', 'taskbook/ACCEPTANCE.md'].every(exists));

// 初始 workspace（含真实缺陷与可启动入口）
const starterFiles = ['starter-workspace/package.json', 'starter-workspace/seed/seed.json', 'starter-workspace/server/index.ts', 'starter-workspace/src/routes/+page.svelte', 'starter-workspace/scripts/start-api.mjs', 'starter-workspace/scripts/build-server.mjs', 'starter-workspace/svelte.config.js'];
check('starter-workspace 可启动文件', starterFiles.every(exists));
const starterServer = text('starter-workspace/server/index.ts');
const starterPage = text('starter-workspace/src/routes/+page.svelte');
check('starter 缺陷: 整表拉取', starterServer.includes('整表拉取') && starterServer.includes('return json(res, 200, { boxes: state.boxes })'));
check('starter 缺陷: 信任客户端时间/清单', starterServer.includes('body.sealedAt') && starterServer.includes('body.items'));
check('starter 缺陷: 只导出当前屏', starterPage.includes('visibleRows') && starterPage.includes('只把当前屏前 12 行'));
check('starter 缺陷: 手机溢出', starterPage.includes('min-width: 1240px') && starterPage.includes('min-width: 1180px'));
const starterSeed = JSON.parse(text('starter-workspace/seed/seed.json'));
check('starter 种子 6 箱 x 12 件 = 72', starterSeed.boxes.length === 6 && starterSeed.boxes.every((b) => b.items.length === 12));

// 参考解
const refFiles = ['reference-solution/package.json', 'reference-solution/seed/seed.json', 'reference-solution/server/index.ts', 'reference-solution/server/app.ts', 'reference-solution/server/store.ts', 'reference-solution/src/routes/+page.svelte', 'reference-solution/scripts/start-api.mjs'];
check('reference-solution 源码齐套', refFiles.every(exists));
const refServer = text('reference-solution/server/app.ts');
check('reference 服务端: 幂等/事务/审计/权限', ['IDEMPOTENCY_KEY_REUSED', 'CHECKLIST_INCOMPLETE', 'SEAL_CODE_USED', 'review_decided', 'requireRole', 'store.tx'].every((k) => refServer.includes(k)));
check('reference 种子与 starter 一致', text('starter-workspace/seed/seed.json') === text('reference-solution/seed/seed.json'));

// verifier
check('verifier/run.ts', exists('verifier/run.ts'));
check('verifier/README.md', exists('verifier/README.md'));
check('verifier/review-independence.md', exists('verifier/review-independence.md'));
let rubricCount = 0; let rubricOk = false;
if (exists('verifier/rubric.json')) {
  try { const r = JSON.parse(text('verifier/rubric.json')); const items = Array.isArray(r) ? r : r.items; rubricCount = Array.isArray(items) ? items.length : 0; rubricOk = rubricCount >= 50 && items.every((i) => i && i.id && (i.criterion || i.question) && (i.checkIds === 'ALL' || (Array.isArray(i.checkIds) && i.checkIds.length > 0))); } catch { rubricOk = false; }
}
check('verifier/rubric.json >=50 条是/否', rubricOk, 'items=' + rubricCount);
check('verifier 不导入参考解服务端源码', !exists('verifier/node_modules') && ['verifier/run.ts'].every((f) => exists(f) && !text(f).includes('reference-solution/server')));
check('opposition 设施存在', exists('verifier/opposition/run-opposition.mjs') && exists('verifier/opposition/alt-command-ledger'));

// 溯源与授权
check('provenance/ASSETS.csv', exists('provenance/ASSETS.csv') && text('provenance/ASSETS.csv').startsWith('asset_id,path,kind,author,created_at,source,license,ai_training,derivative_allowed,bytes,sha256'));
check('provenance/sbom.cdx.json', exists('provenance/sbom.cdx.json') && text('provenance/sbom.cdx.json').includes('"bomFormat": "CycloneDX"'));
check('licenses/ 目录', exists('licenses/README.md') && exists('licenses/THIRD_PARTY_NOTICES.md'));
check('LICENSE / LICENSE-CONTENT / NOTICE', ['LICENSE', 'LICENSE-CONTENT.md', 'NOTICE.md'].every(exists));

// 证据与日志
for (const f of ['proof/AC2-coldup.log', 'proof/AC2-smoke-legacy.log', 'proof/AC3-results.json', 'proof/AC3-review.txt', 'proof/AC4-opposition.json', 'proof/AC5-rights.txt']) check('evidence ' + f, exists(f), exists(f) ? 'bytes=' + statSync(join(root, f)).size : 'missing');
const shotDir = join(root, 'evidence', 'screenshots');
let shots = 0; if (existsSync(shotDir)) shots = (await import('node:fs')).readdirSync(shotDir).filter((f) => f.endsWith('.png')).length;
check('evidence/screenshots >=3 PNG', shots >= 3, 'png=' + shots);
check('README.md', exists('README.md'));
check('Makefile 目标', exists('Makefile') && ['part-audit', 'cold-up', 'smoke-legacy', 'opposition-gate', 'rights-audit'].every((t) => text('Makefile').includes(t + ':')));

// 真实实测证据文件可读性
for (const f of ['proof/AC2-coldup.log', 'proof/AC2-smoke-legacy.log', 'proof/AC4-opposition.json', 'proof/AC3-results.json']) {
  if (exists(f)) { try { const s = text(f); check('nonempty ' + f, s.trim().length > 20, 'chars=' + s.length); } catch { check('nonempty ' + f, false); } }
}

const summary = problems.length === 0
  ? `PARTS_OK taskbook=4 starter=yes reference=yes verifier=yes rubric=${rubricCount} provenance=yes screenshots=${shots}`
  : `PARTS_FAIL count=${problems.length}`;
lines.push('', summary);
writeFileSync(join(proofDir, 'AC1-parts.txt'), lines.join('\n') + '\n', 'utf8');
console.log(summary);
if (problems.length) { console.error('FAILED: ' + problems.join(' | ')); process.exit(1); }
