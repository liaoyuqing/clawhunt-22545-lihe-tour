// Legacy regression smoke checks: must pass on BOTH gold and the old starter-workspace (basic old capabilities only).
import type { Browser } from 'playwright-core';
import type { CheckSpec } from '../lib/core';
import { assert, csvRows, poll } from '../lib/core';
import { Api } from '../lib/harness';

const GROUP = 'legacy';
const TITLES = ['甲壳与矿晶', '羽纹与鸟巢', '苔藓与蕨叶', '昆虫与琥珀', '岩芯与化石', '种子与果实'];

export function buildLegacyChecks(apiUrl: string, webUrl: string, browser: Browser): CheckSpec[] {
  const api = new Api(apiUrl); const specs: CheckSpec[] = [];
  const add = (id: string, name: string, fn: () => Promise<string | void>) => specs.push({ id, group: GROUP, name, gate: false, fn });
  let shared: { context: import('playwright-core').BrowserContext; page: import('playwright-core').Page } | undefined;
  const getPage = async () => {
    if (!shared) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
      const page = await context.newPage(); page.setDefaultTimeout(6000);
      shared = { context, page };
    }
    return shared;
  };
  const login = async (page: import('playwright-core').Page) => {
    await page.goto(webUrl, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('账号').fill('sup-01'); await page.getByLabel('密码').fill('lihe-sup-2026');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 8000 });
    await page.waitForTimeout(300);
  };

  add('legacy-http-roles-boxes', 'Legacy HTTP smoke: 4 synthetic accounts can log in; 6 boxes are listed (starter legacy or gold summaries)', async () => {
    const accounts: [string, string, string][] = [['sup-01', 'lihe-sup-2026', 'supervisor'], ['esc-01', 'lihe-esc-2026', 'escort'], ['rec-01', 'lihe-rec-2026', 'receiver'], ['cur-01', 'lihe-cur-2026', 'curator']];
    let supToken = '';
    for (const [u, p, role] of accounts) {
      const r = await api.raw('POST', '/api/login', { body: { username: u, password: p } });
      assert(r.status === 200 && r.json && typeof r.json.token === 'string' && r.json.user && r.json.user.role === role, 'legacy login ' + u + ' expected 200 token + role ' + role + ', got ' + r.status + ' ' + r.text.slice(0, 200));
      if (u === 'sup-01') supToken = r.json.token;
    }
    const wrong = await api.raw('POST', '/api/login', { body: { username: 'sup-01', password: 'definitely-wrong' } });
    assert(wrong.status === 401, 'legacy wrong password expected 401, got ' + wrong.status + ' ' + wrong.text.slice(0, 150));
    const boxes = await api.raw('GET', '/api/boxes', { token: supToken });
    assert(boxes.status === 200 && boxes.json && Array.isArray(boxes.json.boxes) && boxes.json.boxes.length === 6, 'legacy GET /api/boxes expected 200 with 6 boxes, got ' + boxes.status + ' ' + boxes.text.slice(0, 200));
    assert(boxes.json.boxes.map((b: any) => b.id).join(',') === 'box-a,box-b,box-c,box-d,box-e,box-f', 'legacy boxes expected box-a..box-f, got ' + boxes.json.boxes.map((b: any) => b.id).join(','));
    return '4 roles login 200; wrong password 401; GET /api/boxes → 6 boxes (box-a..box-f)';
  });

  add('legacy-http-note-persist', 'Legacy HTTP smoke: PATCH note (with requestId) saves and is returned by GET /api/boxes', async () => {
    const lr = await api.raw('POST', '/api/login', { body: { username: 'sup-01', password: 'lihe-sup-2026' } });
    const token = lr.json?.token; assert(typeof token === 'string' && token.length > 0, 'legacy sup login failed: ' + lr.text.slice(0, 150));
    const note = '旧版冒烟备注';
    const r = await api.raw('PATCH', '/api/boxes/box-c/note', { token, body: { note, requestId: 'req-legacy-note-1' } });
    assert(r.status === 200 && r.json && r.json.ok === true && r.json.boxId === 'box-c' && r.json.note === note, 'legacy PATCH note expected 200 receipt, got ' + r.status + ' ' + r.text.slice(0, 200));
    const boxes = await api.raw('GET', '/api/boxes', { token });
    assert(boxes.status === 200 && boxes.json?.boxes, 'legacy GET boxes failed: ' + boxes.status);
    const box = boxes.json.boxes.find((b: any) => b.id === 'box-c');
    assert(box && box.note === note, 'legacy note must persist in GET /api/boxes (box-c.note), got ' + JSON.stringify(box?.note));
    return 'PATCH note 200; GET /api/boxes box-c.note = ' + JSON.stringify(note);
  });

  add('legacy-ui-login-shell', 'Legacy UI smoke: login via labels 账号/密码 → app-shell, 6 box titles visible, filter labels 展览/状态/关键字 usable, 导出 CSV button exists', async () => {
    const { page } = await getPage();
    await login(page);
    const shell = page.locator('[data-testid="app-shell"]');
    assert(await shell.count() === 1 && await shell.isVisible(), 'app-shell must be visible after login');
    assert(await shell.getAttribute('data-role') === 'supervisor', 'app-shell data-role expected supervisor, got ' + (await shell.getAttribute('data-role')));
    const text = await page.locator('body').innerText();
    for (const title of TITLES) assert(text.includes(title), 'legacy UI must list box title ' + title);
    for (const label of ['展览', '状态', '关键字']) { assert(await page.getByLabel(label).first().isVisible(), 'legacy UI filter label ' + label + ' must be visible'); }
    assert(await page.getByRole('button', { name: /^导出(当前屏 )?CSV$/ }).count() >= 1, 'legacy UI must show a CSV export button (导出当前屏 CSV / 导出 CSV)');
    assert(await page.getByRole('button', { name: '退出', exact: true }).isVisible(), 'legacy UI must show 退出 button');
    return 'login via 账号/密码 → app-shell[data-role=supervisor]; 6 titles visible; filters labelled 展览/状态/关键字; CSV export button present';
  });

  add('legacy-ui-note-persist', 'Legacy UI smoke: note input (label 点交备注) + 保存备注 saves; reload shows the same note', async () => {
    const { page } = await getPage();
    assert(await page.locator('[data-testid="app-shell"]').count() === 1, 'precondition: legacy login-shell check must have logged in');
    const noteInput = page.getByLabel(/点交备注/).first();
    assert(await noteInput.isVisible(), 'legacy note input (label containing 点交备注) must be visible');
    const note = '旧版冒烟备注, "保存"';
    await noteInput.fill(note);
    await page.getByRole('button', { name: '保存备注', exact: true }).first().click();
    await poll(async () => { try { const v = await page.getByLabel(/点交备注/).first().inputValue(); return v; } catch { return ''; } }, (v) => v === note, 4000, 'note input retains saved value before reload');
    await page.waitForTimeout(350);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    if (await page.getByLabel('账号').count() > 0) { await login(page); } // starter has no session restore; gold restores automatically
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 8000 });
    const restored = await poll(async () => { try { return await page.getByLabel(/点交备注/).first().inputValue(); } catch { return undefined; } }, (v) => v === note, 6000, 'note value restored after reload');
    assert(restored === note, 'note must persist after reload, got ' + JSON.stringify(restored));
    return 'note saved via UI and still ' + JSON.stringify(note) + ' after reload (+relogin when needed)';
  });

  add('legacy-ui-export-download', 'Legacy UI smoke: CSV export button downloads a readable CSV with header and at least the current-screen 12 rows', async () => {
    const { page } = await getPage();
    assert(await page.getByLabel(/点交备注/).count() > 0, 'precondition: legacy UI must be logged in');
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.getByRole('button', { name: /^导出(当前屏 )?CSV$/ }).first().click()]);
    const file = await download.path(); const fs = await import('node:fs'); const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const csv = csvRows(raw);
    assert(csv.header.includes('tour') && csv.header.includes('boxCode') && csv.header.includes('itemCode') && csv.header.includes('itemName'), 'legacy CSV header must include tour/boxCode/itemCode/itemName, got ' + JSON.stringify(csv.header.slice(0, 14)));
    assert(csv.rows.length >= 12, 'legacy CSV must contain at least the 12 current-screen rows, got ' + csv.rows.length);
    assert(csv.rows.some((r) => r.some((c) => /^LQ-[A-F]-\d{2}$/.test(c))), 'legacy CSV must contain item codes like LQ-A-01');
    assert(csv.rows.every((r) => r.length === csv.header.length), 'legacy CSV rows must have same column count as header');
    return 'download ' + download.suggestedFilename() + ' rows=' + csv.rows.length + ' cols=' + csv.header.length + ' header=' + csv.header.join('|');
  });

  return specs;
}
