// AC2：两次冷启动（清卷重建）+ 中途重启持久化，比较 API 摘要与种子哈希。
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanDir, apiCall, apiLogin, readSeedHash, REPO, sha256, sleep, startApi, stopChild, tempDataDir, waitHttp } from './lib.mjs';

const apiPort = Number(process.env.COLDUP_PORT || 19310);
const logs = [];
function log(line) { logs.push(line); console.log(line); }
const proofDir = join(REPO, 'proof'); mkdirSync(proofDir, { recursive: true });

async function bootFresh(dataDir, tag) {
  const api = startApi(join(REPO, 'reference-solution'), { port: apiPort, dataDir });
  try { await waitHttp(`http://127.0.0.1:${apiPort}/api/health`, { proc: api.proc, logs: api.logsText, timeout: 40000 }); } catch (e) { stopChild(api); throw e; }
  log(`[${tag}] api started port=${apiPort} dataDir=${dataDir}`);
  return api;
}
async function digestApi() {
  const sup = await apiLogin(`http://127.0.0.1:${apiPort}`, 'sup-01', 'lihe-sup-2026');
  const health = await apiCall(`http://127.0.0.1:${apiPort}`, null, 'GET', '/api/health');
  const boxes = await apiCall(`http://127.0.0.1:${apiPort}`, sup.token, 'GET', '/api/boxes?tour=tour-lq-2026');
  const detail = await apiCall(`http://127.0.0.1:${apiPort}`, sup.token, 'GET', '/api/boxes/box-a');
  const audit = await apiCall(`http://127.0.0.1:${apiPort}`, sup.token, 'GET', '/api/boxes/box-a/audit');
  return { sup, digest: sha256(JSON.stringify({ health: health.json, boxes: boxes.json, detail: detail.json, audit: audit.json })), summary: `boxes=${boxes.json?.boxes?.length} items=${detail.json?.box?.items?.length} audits=${audit.json?.events?.length}` };
}

let exitCode = 1;
const dataDir = tempDataDir('coldup');
let api = null;
try {
  const seedA = readSeedHash(join(REPO, 'reference-solution'));
  const seedB = readSeedHash(join(REPO, 'starter-workspace'));
  log(`seed_sha256 reference=${seedA} starter=${seedB} equal=${seedA === seedB}`);
  if (seedA !== seedB) throw new Error('seed mismatch between apps');

  // 第 1 次冷启动：空目录自动灌种。
  api = await bootFresh(dataDir, 'cold-1');
  const first = await digestApi();
  log(`[cold-1] digest=${first.digest} ${first.summary}`);

  // 重启持久化：写一条备注，杀进程，再用同一 DATA_DIR 启动，确认备注仍在。
  const noteText = '冷启动持久化验证备注';
  const patch = await apiCall(`http://127.0.0.1:${apiPort}`, first.sup.token, 'PATCH', '/api/boxes/box-a/note', { note: noteText, requestId: 'coldup-note-0001' });
  log(`[restart] note write status=${patch.status} code=${patch.json?.error?.code ?? 'ok'}`);
  stopChild(api); api = null; await sleep(400);
  api = await bootFresh(dataDir, 'restart');
  const sup2 = await apiLogin(`http://127.0.0.1:${apiPort}`, 'sup-01', 'lihe-sup-2026');
  const afterRestart = await apiCall(`http://127.0.0.1:${apiPort}`, sup2.token, 'GET', '/api/boxes/box-a');
  const noteKept = afterRestart.json?.box?.note === noteText;
  const eventsAfter = await apiCall(`http://127.0.0.1:${apiPort}`, sup2.token, 'GET', '/api/boxes/box-a/audit');
  log(`[restart] note_kept=${noteKept} audit_events=${eventsAfter.json?.events?.length}`);
  stopChild(api); api = null; await sleep(400);

  // 清卷重建后第 2 次冷启动：摘要须与第 1 次完全一致。
  cleanDir(dataDir);
  api = await bootFresh(dataDir, 'cold-2');
  const second = await digestApi();
  log(`[cold-2] digest=${second.digest} ${second.summary}`);
  const same = first.digest === second.digest;
  log(`digests_equal=${same}`);
  const ok = same && seedA === seedB && noteKept === true && eventsAfter.json?.events?.length === 1;
  log(ok ? `COLDUP_OK runs=2 digest=${first.digest} seed_sha256=${seedA} restart_note_kept=true` : 'COLDUP_FAIL');
  exitCode = ok ? 0 : 1;
} catch (e) {
  log('COLDUP_ERROR ' + (e instanceof Error ? e.stack : String(e)));
  exitCode = 1;
} finally {
  stopChild(api);
  await sleep(200);
  writeFileSync(join(proofDir, 'AC2-coldup.log'), logs.join('\n') + '\n', 'utf8');
  cleanDir(dataDir);
}
process.exit(exitCode);
