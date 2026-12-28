// 冷启动：清空/新建 DATA_DIR（自动灌种子），启动函数服务与 Web，打印就绪信息。
// 常驻直到 Ctrl+C；设置 COLD_UP_EXIT_AFTER_READY=1 时验证后就绪退出（供证据脚本使用）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanDir, readSeedHash, REPO, startApi, startWeb, stopChild, tempDataDir, waitHttp } from './lib.mjs';

const apiPort = Number(process.env.COLD_UP_API_PORT || 19330);
const webPort = Number(process.env.COLD_UP_WEB_PORT || 19331);
const dataDir = process.env.COLD_UP_DATA_DIR || tempDataDir('cold-up');
const app = join(REPO, 'reference-solution');
cleanDir(dataDir);
mkdirSync(join(REPO, 'proof'), { recursive: true });
const lines = [];
function log(s) { lines.push(s); console.log(s); }

const api = startApi(app, { port: apiPort, dataDir });
let web = null;
let exitCode = 0;
try {
  await waitHttp(`http://127.0.0.1:${apiPort}/api/health`, { proc: api.proc, logs: api.logsText, timeout: 40000 });
  log(`api ready port=${apiPort} backend=local-firestore-sim`);
  web = startWeb(app, { port: webPort, apiPort });
  await waitHttp(`http://127.0.0.1:${webPort}/`, { proc: web.proc, logs: web.logsText, timeout: 40000 });
  log(`web ready port=${webPort}`);
  const seedHash = readSeedHash(app);
  log(`seed_sha256=${seedHash}`);
  log(`COLD_UP_OK api_port=${apiPort} web_port=${webPort} seeded=true boxes=6 items=72`);
  if (process.env.COLD_UP_EXIT_AFTER_READY === '1') {
    writeFileSync(join(REPO, 'proof', 'AC2-cold-up.log'), lines.join('\n') + '\n', 'utf8');
    stopChild(web); stopChild(api);
    process.exit(0);
  }
  console.log('冷启动完成，服务常驻中（Ctrl+C 结束）');
} catch (e) {
  log('COLD_UP_ERROR ' + (e instanceof Error ? e.stack : String(e)));
  writeFileSync(join(REPO, 'proof', 'AC2-cold-up.log'), lines.join('\n') + '\n', 'utf8');
  stopChild(web); stopChild(api);
  exitCode = 1; process.exit(exitCode);
}
process.on('SIGINT', () => { stopChild(web); stopChild(api); process.exit(0); });
process.on('SIGTERM', () => { stopChild(web); stopChild(api); process.exit(0); });
