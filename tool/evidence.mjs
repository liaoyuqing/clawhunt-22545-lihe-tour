// 采集参考解三视口截图与机器可读状态日志（AC3/AC5 证据）。
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { apiCall, apiLogin, launchBrowser, REPO, sleep, startApi, startWeb, stopChild, tempDataDir, waitHttp } from './lib.mjs';

const apiPort = Number(process.env.EVIDENCE_API_PORT || 19340);
const webPort = Number(process.env.EVIDENCE_WEB_PORT || 19341);
const appDir = join(REPO, 'reference-solution');
const dataDir = tempDataDir('evidence');
const shotDir = join(REPO, 'evidence', 'screenshots'); mkdirSync(shotDir, { recursive: true }); mkdirSync(join(REPO, 'evidence', 'checks'), { recursive: true });
const base = `http://127.0.0.1:${apiPort}`;
const web = `http://127.0.0.1:${webPort}`;
const checks = []; const shots = [];
function state(ac, item, expected, actual, file) { checks.push({ ac, item, expected, actual, file }); }
async function prepare() {
  const sup = await apiLogin(base, 'sup-01', 'lihe-sup-2026');
  const esc = await apiLogin(base, 'esc-01', 'lihe-esc-2026');
  const rec = await apiLogin(base, 'rec-01', 'lihe-rec-2026');
  let n = 0; const rid = (p) => `${p}-${++n}-evidence`;
  // box-a：核对 5 件并标 1 个异常，供押运员截图（保持 open）。
  const a = (await apiCall(base, sup.token, 'GET', '/api/boxes/box-a')).json.box;
  for (const it of a.items.slice(0, 5)) {
    await apiCall(base, esc.token, 'POST', '/api/boxes/box-a/check', { itemId: it.id, checked: true, anomaly: it.id === 'item-a-03', note: it.id === 'item-a-03' ? '右上角轻微磕痕' : undefined, requestId: rid('chk') });
  }
  // box-b：完整核对 + 封签（接收员正常流程截图）。
  const b = (await apiCall(base, sup.token, 'GET', '/api/boxes/box-b')).json.box;
  for (const it of b.items) await apiCall(base, esc.token, 'POST', '/api/boxes/box-b/check', { itemId: it.id, checked: true, requestId: rid('chk') });
  const sealB = await apiCall(base, esc.token, 'POST', '/api/boxes/box-b/seal', { sealCode: 'SEAL-B-2026-0301', requestId: rid('seal') });
  if (sealB.status !== 200) throw new Error('prepare seal B failed ' + sealB.text);
  // box-c：完整核对 + 封签 + 接收员扫码不符 → pending_review（主管复核截图）。
  const c = (await apiCall(base, sup.token, 'GET', '/api/boxes/box-c')).json.box;
  for (const it of c.items) await apiCall(base, esc.token, 'POST', '/api/boxes/box-c/check', { itemId: it.id, checked: true, requestId: rid('chk') });
  const sealC = await apiCall(base, esc.token, 'POST', '/api/boxes/box-c/seal', { sealCode: 'SEAL-C-2026-0301', requestId: rid('seal') });
  if (sealC.status !== 200) throw new Error('prepare seal C failed ' + sealC.text);
  await apiCall(base, rec.token, 'POST', '/api/boxes/box-c/scan', { scanCode: 'SEAL-C-2026-XXXX', requestId: rid('scan') });
  const cAfter = (await apiCall(base, sup.token, 'GET', '/api/boxes/box-c')).json.box;
  if (cAfter.status !== 'pending_review') throw new Error('prepare pending failed ' + cAfter.status);
  return { sup, esc, rec };
}
async function login(page, username, password) {
  await page.goto(web, { waitUntil: 'networkidle' });
  await page.getByLabel('账号').fill(username);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]', { timeout: 15000 });
}
async function snap(page, file, meta, fullPage = false) {
  const path = join(shotDir, file);
  await page.screenshot({ path, fullPage });
  const buf = readFileSync(path);
  shots.push({ file: 'evidence/screenshots/' + file, ...meta, bytes: buf.length, sha256Prefix: createHash('sha256').update(buf).digest('hex').slice(0, 16) });
  console.log('shot ' + file + ' bytes=' + buf.length);
}

let api; let webProc; let browser; let exitCode = 1;
try {
  api = startApi(appDir, { port: apiPort, dataDir });
  await waitHttp(base + '/api/health', { proc: api.proc, logs: api.logsText });
  webProc = startWeb(appDir, { port: webPort, apiPort });
  await waitHttp(web + '/', { proc: webProc.proc, logs: webProc.logsText });
  await prepare();
  browser = await launchBrowser();

  // 登录页 1440
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(web, { waitUntil: 'networkidle' });
    await page.getByLabel('账号').waitFor();
    await snap(page, 'gold-login-1440.png', { viewport: '1440x900', role: 'anonymous', screen: '登录页' });
    await ctx.close();
  }

  // 主管 1440：选 C 箱显示待复核与并排复核面板
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await login(page, 'sup-01', 'lihe-sup-2026');
    await page.getByTestId('box-C').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="detail-title"]')?.textContent?.includes('C箱'), null, { timeout: 8000 });
    await page.locator('[data-testid="review-panel"]').waitFor({ timeout: 8000 });
    const cols = await page.evaluate(() => getComputedStyle(document.querySelector('.review-grid')).gridTemplateColumns.split(' ').length);
    const dims = await page.evaluate(() => ({ iw: window.innerWidth, sw: document.documentElement.scrollWidth }));
    state('AC3', '主管桌面 1440 待复核并排复核', 'review-panel 三块可见，review-grid 三列，无横向溢出', `cols=${cols}; innerWidth=${dims.iw}; scrollWidth=${dims.sw}`, 'evidence/screenshots/gold-supervisor-1440-review.png');
    if (cols !== 3) throw new Error('review grid not 3 columns: ' + cols);
    if (dims.sw > dims.iw) throw new Error('desktop overflow');
    await snap(page, 'gold-supervisor-1440-review.png', { viewport: '1440x900', role: 'supervisor', screen: '主管：待复核箱与并排复核面板（装箱核对/封签/到达差异）' }, true);
    await page.getByTestId('box-A').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="detail-title"]')?.textContent?.includes('A箱'), null, { timeout: 8000 });
    await snap(page, 'gold-supervisor-1440.png', { viewport: '1440x900', role: 'supervisor', screen: '主管：箱列表、A 箱明细、审计与导出' }, true);
    await ctx.close();
  }

  // 押运员 768 与 1024：A 箱部分核对状态
  for (const [w, h, file] of [[768, 1024, 'gold-escort-768.png'], [1024, 768, 'gold-escort-1024.png']]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const page = await ctx.newPage();
    await login(page, 'esc-01', 'lihe-esc-2026');
    await page.getByTestId('box-A').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="detail-title"]')?.textContent?.includes('A箱'), null, { timeout: 8000 });
    const dims = await page.evaluate(() => ({ iw: window.innerWidth, sw: document.documentElement.scrollWidth }));
    const small = await page.evaluate(() => [...document.querySelectorAll('button, input, select')].filter((e) => e.offsetParent !== null).map((e) => { const r = e.getBoundingClientRect(); return r.width < 44 || r.height < 44 ? 1 : 0; }).reduce((a, b) => a + b, 0));
    state('AC3', `押运员平板 ${w}x${h} 无溢出与触控目标`, 'scrollWidth<=innerWidth 且可见控件均>=44x44', `innerWidth=${dims.iw}; scrollWidth=${dims.sw}; smallTargets=${small}`, 'evidence/screenshots/' + file);
    if (dims.sw > dims.iw || small !== 0) throw new Error(`tablet ${w} layout check failed`);
    await snap(page, file, { viewport: `${w}x${h}`, role: 'escort', screen: '押运员：A 箱部分核对、异常标记与封签码输入' });
    await ctx.close();
  }

  // 接收员 360 / 390 / 430
  for (const [w, h, boxId, boxName, file, screen] of [
    [360, 740, 'box-B', 'B箱', 'gold-receiver-360.png', '接收员：已封 B 箱的扫码核对与逐件到达登记'],
    [390, 844, 'box-C', 'C箱', 'gold-receiver-390-frozen.png', '接收员：C 箱差异冻结待复核提示'],
    [430, 932, 'box-B', 'B箱', 'gold-receiver-430.png', '接收员：B 箱清单与到达操作（430 宽）'],
  ]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const page = await ctx.newPage();
    await login(page, 'rec-01', 'lihe-rec-2026');
    await page.getByTestId(boxId).click();
    await page.waitForFunction((name) => document.querySelector('[data-testid="detail-title"]')?.textContent?.includes(name), boxName, { timeout: 8000 });
    const dims = await page.evaluate(() => ({ iw: window.innerWidth, sw: document.documentElement.scrollWidth }));
    const small = await page.evaluate(() => [...document.querySelectorAll('button, input, select')].filter((e) => e.offsetParent !== null).map((e) => { const r = e.getBoundingClientRect(); return r.width < 44 || r.height < 44 ? 1 : 0; }).reduce((a, b) => a + b, 0));
    state('AC3', `接收员手机 ${w}x${h} 无溢出与触控目标`, 'scrollWidth<=innerWidth 且可见控件均>=44x44', `innerWidth=${dims.iw}; scrollWidth=${dims.sw}; smallTargets=${small}`, 'evidence/screenshots/' + file);
    if (dims.sw > dims.iw || small !== 0) throw new Error(`phone ${w} layout check failed`);
    await snap(page, file, { viewport: `${w}x${h}`, role: 'receiver', screen });
    await ctx.close();
  }

  // 旧版手机溢出缺陷截图
  {
    const starterDir = join(REPO, 'starter-workspace');
    const sApiPort = 19345; const sWebPort = 19346;
    const sApi = startApi(starterDir, { port: sApiPort, dataDir: tempDataDir('evidence-legacy') });
    let sWeb = null;
    try {
      await waitHttp(`http://127.0.0.1:${sApiPort}/api/health`, { proc: sApi.proc, logs: sApi.logsText });
      sWeb = startWeb(starterDir, { port: sWebPort, apiPort: sApiPort });
      await waitHttp(`http://127.0.0.1:${sWebPort}/`, { proc: sWeb.proc, logs: sWeb.logsText });
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await ctx.newPage();
      await page.goto(`http://127.0.0.1:${sWebPort}/`, { waitUntil: 'networkidle' });
      await page.getByLabel('账号').fill('esc-01'); await page.getByLabel('密码').fill('lihe-esc-2026');
      await page.getByRole('button', { name: '登录' }).click();
      await page.waitForSelector('[data-testid="app-shell"][data-mode="legacy"]', { timeout: 15000 });
      const dims = await page.evaluate(() => ({ iw: window.innerWidth, sw: document.documentElement.scrollWidth }));
      state('AC2/AC3', '旧版手机 390 横向溢出缺陷', 'scrollWidth>innerWidth（待修复缺陷）', `innerWidth=${dims.iw}; scrollWidth=${dims.sw}`, 'evidence/screenshots/legacy-390-overflow.png');
      await snap(page, 'legacy-390-overflow.png', { viewport: '390x844', role: 'escort', screen: '旧版：固定宽表格在 390 宽手机上的横向溢出缺陷' });
      await ctx.close();
    } finally { stopChild(sWeb); stopChild(sApi); }
  }

  await browser.close(); browser = null;
  const log = ['# 状态与布局取证（固定字段：AC | 状态项 | 期望值 | 实测值 | 证据文件）', ...checks.map((c) => `AC=${c.ac} | 状态项=${c.item} | 期望值=${c.expected} | 实测值=${c.actual} | 证据文件=${c.file}`), ''].join('\n');
  writeFileSync(join(REPO, 'evidence', 'checks', 'ac-states.log'), log, 'utf8');
  writeFileSync(join(REPO, 'evidence', 'screenshots.json'), JSON.stringify({ capturedAt: new Date().toISOString(), node: process.version, app: 'reference-solution', shots }, null, 2) + '\n', 'utf8');
  console.log(`EVIDENCE_OK screenshots=${shots.length} states=${checks.length}`);
  exitCode = 0;
} catch (e) {
  console.error('EVIDENCE_ERROR ' + (e instanceof Error ? e.stack : String(e)));
  try { writeFileSync(join(REPO, 'evidence', 'checks', 'ac-states.log'), checks.map((c) => `AC=${c.ac} | 状态项=${c.item} | 期望值=${c.expected} | 实测值=${c.actual} | 证据文件=${c.file}`).join('\n') + '\n', 'utf8'); } catch { /* ignore */ }
  exitCode = 1;
} finally {
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  stopChild(webProc); stopChild(api); await sleep(300);
}
process.exit(exitCode);
