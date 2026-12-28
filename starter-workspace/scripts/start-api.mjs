// 启动 Functions Framework（等价 Cloud Functions v2 的本地 HTTP 函数运行）。
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const port = process.env.PORT || '8085';
let main = null;
let dir = appDir;
while (true) {
  const candidate = join(dir, 'node_modules', '@google-cloud', 'functions-framework', 'build', 'src', 'main.js');
  if (existsSync(candidate)) { main = candidate; break; }
  const parent = dirname(dir);
  if (parent === dir) break;
  dir = parent;
}
if (!main) { console.error('functions-framework not installed'); process.exit(1); }
const child = spawn(process.execPath, [main, '--target=api', '--source', resolve(appDir, 'dist', 'index.cjs'), '--port', port], {
  cwd: appDir, stdio: 'inherit', env: { ...process.env, FUNCTION_TARGET: 'api' },
});
child.on('exit', (code) => process.exit(code ?? 1));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
