// AC2 旧版冒烟 + 缺陷取证：starter 能启动、登录、筛选、保存备注、导出当前屏 CSV。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser, REPO, sleep, startApi, startWeb, stopChild, tempDataDir, waitHttp } from './lib.mjs';

const apiPort = Number(process.env.SMOKE_API_PORT || 19320);
const webPort = Number(process.env.SMOKE_WEB_PORT || 19321);
const appDir = join(REPO, 'starter-workspace');
const dataDir = tempDataDir('smoke-legacy');
const lines = [];
function log(line) { lines.push(line); console.log(line); }
const proofDir = join(REPO, 'proof'); mkdirSync(proofDir, { recursive: true });

let api; let web; let browser; let exitCode = 1;
try {
  api = startApi(appDir, { port: apiPort, dataDir });
  await waitHttp(`http://127.0.0.1:${apiPort}/api/health`, { proc: api.proc, logs: api.logsText, timeout: 40000 });
  log(`legacy api up port=${apiPort}`);
  web = startWeb(appDir, { port: webPort, apiPort });
  await waitHttp(`http://127.0.0.1:${webPort}/`, { proc: web.proc, logs: web.logsText, timeout: 40000 });
  log(`legacy web up port=${webPort}`);

  browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') log('console-error ' + m.text().slice(0, 200)); });
  await page.goto(`http://127.0.0.1:${webPort}/`, { waitUntil: 'networkidle' });
  await page.getByLabel('账号').fill('esc-01');
  await page.getByLabel('密码').fill('lihe-esc-2026');
  await page.getByRole('button', { name: '登录' }).click();
  await page.waitForSelector('[data-testid="app-shell"][data-mode="legacy"]', { timeout: 15000 });
  const firstCount = (await page.locator('[data-testid="legacy-count"]').innerText()).trim();
  log('after-login count: ' + firstCount);
  log('legacy_table_rows=' + await page.locator('.legacy-table tbody tr').count());
  if (!firstCount.includes('72')) throw new Error('legacy full table not 72: ' + firstCount);

  // 旧筛选：关键字缩小到 1 箱 12 件
  await page.getByLabel('关键字').fill('甲壳');
  await page.waitForFunction(() => document.querySelector('[data-testid="legacy-count"]')?.textContent?.includes('12 行'), null, { timeout: 5000 });
  log('filtered count: ' + (await page.locator('[data-testid="legacy-count"]').innerText()).trim());
  await page.getByLabel('关键字').fill('');

  // 旧备注保存
  const noteText = '旧版冒烟备注 ' + Date.now();
  await page.getByLabel('点交备注 A').fill(noteText);
  await page.getByRole('button', { name: '保存备注' }).first().click();
  await page.waitForFunction((t) => document.querySelector('[role="status"]')?.textContent?.includes('备注已保存'), noteText, { timeout: 8000 });
  log('note_saved=true');

  // 退出再登录，确认备注持久化
  await page.getByRole('button', { name: '退出' }).click();
  await page.waitForSelector('#login-username', { timeout: 8000 });
  await page.getByLabel('账号').fill('esc-01'); await page.getByLabel('密码').fill('lihe-esc-2026');
  await page.getByRole('button', { name: '登录' }).click();
  await page.waitForSelector('[data-testid="app-shell"][data-mode="legacy"]', { timeout: 15000 });
  const noteVisible = await page.locator('.legacy-table').innerText();
  log('note_persisted=' + noteVisible.includes(noteText));
  if (!noteVisible.includes(noteText)) throw new Error('legacy note not persisted');

  // 旧导出：只导出当前屏 12 行（缺陷取证）
  const downloadPromise = page.waitForEvent('download', { timeout: 10000 });
  await page.getByRole('button', { name: '导出当前屏 CSV' }).click();
  const download = await downloadPromise;
  const path = await download.path();
  const csvText = (await import('node:fs')).readFileSync(path, 'utf8');
  const csvRows = csvText.trim().split(/\r?\n/).length - 1;
  log(`legacy_export_rows=${csvRows} (预期缺陷：只导出当前屏 12 行，完整筛选 72 行)`);
  if (csvRows !== 12) throw new Error('legacy export expected 12 current-screen rows, got ' + csvRows);

  // 手机视口溢出缺陷取证（旧版）
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await mobile.newPage();
  await mp.goto(`http://127.0.0.1:${webPort}/`, { waitUntil: 'networkidle' });
  await mp.getByLabel('账号').fill('esc-01'); await mp.getByLabel('密码').fill('lihe-esc-2026'); await mp.getByRole('button', { name: '登录' }).click();
  await mp.waitForSelector('[data-testid="app-shell"][data-mode="legacy"]', { timeout: 15000 });
  const dims = await mp.evaluate(() => ({ iw: window.innerWidth, sw: document.documentElement.scrollWidth }));
  log(`legacy_mobile_overflow innerWidth=${dims.iw} scrollWidth=${dims.sw} overflow=${dims.sw > dims.iw}`);
  if (!(dims.sw > dims.iw)) throw new Error('legacy mobile overflow defect not observed');
  await mobile.close();

  log('SMOKE_LEGACY_OK legacy_rows=72 export_rows=12 note_persisted=true mobile_overflow=true');
  exitCode = 0;
} catch (e) {
  log('SMOKE_LEGACY_ERROR ' + (e instanceof Error ? e.stack : String(e)));
  exitCode = 1;
} finally {
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  stopChild(web); stopChild(api); await sleep(300);
  writeFileSync(join(proofDir, 'AC2-smoke-legacy.log'), lines.join('\n') + '\n', 'utf8');
}
process.exit(exitCode);
