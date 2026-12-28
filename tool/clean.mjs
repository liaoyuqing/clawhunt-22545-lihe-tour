// 清理构建产物与本地临时数据（保留 node_modules 与已提交的证据）。
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './lib.mjs';
const targets = [
  'reference-solution/build', 'reference-solution/dist', 'reference-solution/.svelte-kit', 'reference-solution/.data',
  'starter-workspace/build', 'starter-workspace/dist', 'starter-workspace/.svelte-kit', 'starter-workspace/.data',
  'tmp',
  'verifier/opposition/work',
];
for (const t of targets) rmSync(join(REPO, t), { recursive: true, force: true });
console.log('CLEAN_OK');
