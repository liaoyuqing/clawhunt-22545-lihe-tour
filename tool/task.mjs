#!/usr/bin/env node
// 跨平台任务入口（等价 Makefile 目标）。用法：node tool/task.mjs <目标> [参数]
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [cmd, ...rest] = process.argv.slice(2);
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
function run(cmdName, args, opts = {}) {
  const out = spawnSync(cmdName, args, { cwd: opts.cwd ?? repo, stdio: 'inherit', shell: opts.shell ?? (process.platform === 'win32' && cmdName === npm), env: { ...process.env, ...(opts.env ?? {}) } });
  if (out.error) { console.error(out.error.message); return 1; }
  return out.status ?? 1;
}
const node = process.execPath;
let code = 0;
switch (cmd) {
  case 'help':
  case undefined:
    console.log([
      '目标：',
      '  part-audit        AC1 题包齐套审计 → proof/AC1-parts.txt',
      '  cold-up           AC2 冷启动（默认常驻；设置 COLD_UP_EXIT_AFTER_READY=1 可跑完退出）',
      '  coldup            AC2 两次冷启/重启/清卷重建的摘要与种子哈希比对 → proof/AC2-coldup.log',
      '  smoke-legacy      AC2 旧版冒烟 + 旧缺陷取证 → proof/AC2-smoke-legacy.log',
      '  seed              重生成两份一致的 seed.json',
      '  build             构建 reference-solution 与 starter-workspace',
      '  typecheck         两个应用的服务端与 Svelte 类型检查',
      '  verify            运行黑盒 verifier（默认 reference-solution，可追加 --app 等参数）',
      '  opposition-gate   AC4 8 反例 + 2 正确实现门禁 → proof/AC4-opposition.json',
      '  rights-audit      AC5 来源授权审计 → proof/AC5-rights.txt',
      '  provenance        重新生成 provenance/ASSETS.csv 与 SBOM',
      '  evidence          采集截图与状态取证 → evidence/',
      '  all               完整取证流水线（耗时较长，含 5 分钟压测）',
      '  clean             清理构建产物与临时目录（不删 node_modules）',
    ].join('\n'));
    code = 0; break;
  case 'seed': code = run(node, ['scripts/generate-seed.mjs']); break;
  case 'build': code = run(npm, ['run', 'build'], { shell: true }); break;
  case 'typecheck':
    code = run(npm, ['run', 'typecheck', '-w', 'reference-solution'], { shell: true });
    if (code === 0) code = run(npm, ['run', 'typecheck', '-w', 'starter-workspace'], { shell: true });
    break;
  case 'part-audit': code = run(node, ['scripts/part-audit.mjs']); break;
  case 'provenance': code = run(node, ['scripts/provenance.mjs']); break;
  case 'rights-audit': code = run(node, ['scripts/rights-audit.mjs']); break;
  case 'cold-up': code = run(node, ['tool/cold-up.mjs']); break;
  case 'coldup': code = run(node, ['tool/coldup.mjs']); break;
  case 'smoke-legacy': code = run(node, ['tool/smoke-legacy.mjs']); break;
  case 'verify': code = run(npm, ['run', 'verify', '-w', 'verifier', '--', ...rest], { shell: true }); break;
  case 'opposition-gate': code = run(node, ['verifier/opposition/run-opposition.mjs', ...rest]); break;
  case 'evidence': code = run(node, ['tool/evidence.mjs', ...rest]); break;
  case 'clean': code = run(node, ['tool/clean.mjs']); break;
  case 'all': {
    const steps = [['part-audit'], ['seed'], ['build'], ['coldup'], ['smoke-legacy'], ['verify', '--out', 'proof/AC3-results.json', '--soak-seconds', '300'], ['opposition-gate'], ['evidence'], ['rights-audit']];
    for (const step of steps) {
      console.log('\n=== task ' + step.join(' ') + ' ===');
      const c = run(node, ['tool/task.mjs', ...step]);
      if (c !== 0) { code = c; break; }
    }
    break;
  }
  default:
    console.error('未知目标：' + cmd + '（运行 node tool/task.mjs help）'); code = 2;
}
process.exit(code);
