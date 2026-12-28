// 把服务端 TypeScript 打成单个 CJS 文件（bundle/index.cjs），依赖外部化（由仓库根 node_modules 提供）。
// bundle/ 不被根 .gitignore 忽略，因此构建产物随仓库提交：干净克隆 + 根 npm ci 后可直接启动。
import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');

await build({
  absWorkingDir: appDir,
  entryPoints: ['server/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: 'bundle/index.cjs',
  packages: 'external',
  sourcemap: false,
  logLevel: 'info',
});
