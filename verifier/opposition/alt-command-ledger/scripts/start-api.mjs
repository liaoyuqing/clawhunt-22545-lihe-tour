// 以 Functions Framework 启动等价实现（Cloud Functions v2 的本地 HTTP 函数运行方式）。
// 用法：PORT=<p> DATA_DIR=<dir> SEED_PATH=<seed路径可选> node scripts/start-api.mjs
// 若 bundle/index.cjs 缺失（例如构建产物未随仓库携带），会先调用 scripts/build-server.mjs 自动构建。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const port = process.env.PORT || '8085';
const bundle = resolve(appDir, 'bundle', 'index.cjs');

if (!existsSync(bundle)) {
  const built = spawnSync(process.execPath, [resolve(appDir, 'scripts', 'build-server.mjs')], {
    cwd: appDir,
    stdio: 'inherit',
    env: process.env,
  });
  if (built.status !== 0) {
    console.error('failed to build server bundle (bundle/index.cjs)');
    process.exit(built.status ?? 1);
  }
}

let main = null;
let dir = appDir;
while (true) {
  const candidate = join(dir, 'node_modules', '@google-cloud', 'functions-framework', 'build', 'src', 'main.js');
  if (existsSync(candidate)) { main = candidate; break; }
  const parent = dirname(dir);
  if (parent === dir) break;
  dir = parent;
}
if (!main) {
  console.error('functions-framework not installed');
  process.exit(1);
}

const child = spawn(
  process.execPath,
  [main, '--target=api', '--source', bundle, '--port', port],
  { cwd: appDir, stdio: 'inherit', env: { ...process.env, FUNCTION_TARGET: 'api' } },
);
child.on('exit', (code) => process.exit(code ?? 1));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
