// 把服务端 TypeScript 打成单个 CJS 文件，依赖外部化（由 node_modules 提供）。
import { build } from 'esbuild';
await build({
  entryPoints: ['server/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: 'dist/index.cjs',
  packages: 'external',
  sourcemap: false,
  logLevel: 'info',
});
