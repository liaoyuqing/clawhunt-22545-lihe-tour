// 22545 独立黑盒验证套件：只通过 HTTP、三视口浏览器与文件系统观察外部行为，不导入任何被测算法的源码。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { errText, parseCsv, sleep } from './harness';
import { runSoak } from './soak';

export interface CheckResult { id: string; name: string; area: string; pass: boolean; detail: string; ms: number; at: string }
interface HttpResult { status: number; json: any; text: string; headers: Headers }
interface LoginResult { status: number; json: any; text: string }
export interface SuiteOptions { apiBase: string; webBase: string; browser: Browser | null; soakSeconds: number; repoRoot: string; log: (s: string) => void }

const STATUS: Record<string, string> = { open: '待封', sealed: '已封', pending_review: '待复核', received: '已签收', returned: '退回补正' };
const BOX_CODES = ['A', 'B', 'C', 'D', 'E', 'F'];
const HEADER_ITEMS = ['tour', 'boxCode', 'boxTitle', 'boxStatus', 'itemId', 'itemCode', 'itemName', 'checked', 'anomaly', 'arrival', 'reasonCode', 'sealCode', 'note'];
const HEADER_AUDIT = ['tour', 'boxCode', 'seq', 'eventId', 'type', 'actorId', 'actorRole', 'at', 'requestId', 'data'];

function ok(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
function eq(actual: unknown, expected: unknown, label: string): void { if (actual !== expected) throw new Error(`${label}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`); }
function nearNow(iso: unknown, toleranceMs = 90000, label = '时间'): void {
  ok(typeof iso === 'string', `${label} 应为 ISO 字符串`);
  const t = Date.parse(iso);
  ok(Number.isFinite(t) && Math.abs(Date.now() - t) <= toleranceMs, `${label} 应在服务端当前时间附近（允许 ${toleranceMs}ms），实际 ${iso}`);
}
function hasKeys(obj: any, keys: string[], label: string): void { for (const k of keys) ok(obj && typeof obj === 'object' && k in obj, `${label} 缺少字段 ${k}`); }

export class Suite {
  readonly checks: CheckResult[] = [];
  readonly state: Record<string, any> = {};
  tokens: { sup: string; esc: string; rec: string; cur: string } = { sup: '', esc: '', rec: '', cur: '' };
  legacyUi = false;
  private counter = 0;
  private readonly apiBase: string; private readonly webBase: string; private readonly browser: Browser | null;
  private readonly soakSeconds: number; private readonly repoRoot: string; private readonly log: (s: string) => void;

  constructor(opts: SuiteOptions) {
    this.apiBase = opts.apiBase; this.webBase = opts.webBase; this.browser = opts.browser; this.soakSeconds = opts.soakSeconds; this.repoRoot = opts.repoRoot; this.log = opts.log;
  }

  rid(prefix: string): string { this.counter += 1; return `${prefix}-${this.counter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`; }

  async http(method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<HttpResult> {
    const headers: Record<string, string> = {};
    if (opts.token) headers['x-session'] = opts.token;
    let body: string | undefined;
    if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body); }
    const res = await fetch(this.apiBase + path, { method, headers, body });
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, json, text, headers: res.headers };
  }

  async loginRaw(username: string, password: string): Promise<LoginResult> {
    const res = await fetch(this.apiBase + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
    const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, json, text };
  }

  async bootstrapTokens(): Promise<void> {
    for (const [key, u, p] of [['sup', 'sup-01', 'lihe-sup-2026'], ['esc', 'esc-01', 'lihe-esc-2026'], ['rec', 'rec-01', 'lihe-rec-2026'], ['cur', 'cur-01', 'lihe-cur-2026']] as const) {
      try { const r = await this.loginRaw(u, p); this.tokens[key] = r.status === 200 && r.json?.token ? String(r.json.token) : ''; } catch { this.tokens[key] = ''; }
    }
  }

  expectError(res: { status: number; json: any; text: string }, status: number, code: string): void {
    if (res.status !== status) throw new Error(`期望 HTTP ${status} ${code}，实际 ${res.status}：${String(res.text).slice(0, 180)}`);
    eq(res.json?.error?.code, code, 'error.code');
  }

  async check(id: string, name: string, fn: () => Promise<string | void>): Promise<void> {
    const t0 = performance.now();
    try {
      const detail = await fn();
      const rec: CheckResult = { id, name, area: id.split('-')[0], pass: true, detail: detail || 'ok', ms: Math.round(performance.now() - t0), at: new Date().toISOString() };
      this.checks.push(rec); this.log(`[PASS] ${id} ${name} (${rec.ms}ms)`);
    } catch (e) {
      const rec: CheckResult = { id, name, area: id.split('-')[0], pass: false, detail: errText(e).slice(0, 700), ms: Math.round(performance.now() - t0), at: new Date().toISOString() };
      this.checks.push(rec); this.log(`[FAIL] ${id} ${name} :: ${rec.detail}`);
    }
  }

  async detail(token: string, boxId: string): Promise<any> { const r = await this.http('GET', `/api/boxes/${boxId}`, { token }); ok(r.status === 200, `GET box ${boxId} -> ${r.status}`); return r.json.box; }
  async audit(token: string, boxId: string): Promise<any[]> { const r = await this.http('GET', `/api/boxes/${boxId}/audit`, { token }); ok(r.status === 200, `GET audit ${boxId} -> ${r.status}`); return r.json.events; }

  async checkAllItems(boxId: string, extras: { anomalyItem?: string; note?: string } = {}): Promise<void> {
    const box = await this.detail(this.tokens.esc, boxId);
    for (const item of box.items) {
      const body: Record<string, unknown> = { itemId: item.id, checked: true, requestId: this.rid('chk') };
      if (extras.anomalyItem === item.id) { body.anomaly = true; body.note = extras.note ?? '外观异常'; }
      const r = await this.http('POST', `/api/boxes/${boxId}/check`, { token: this.tokens.esc, body });
      ok(r.status === 200, `check ${item.id} -> ${r.status} ${r.text.slice(0, 160)}`);
    }
  }

  // ===================== 完整套件 =====================
  async runFull(): Promise<void> {
    await this.bootstrapTokens();
    await this.check('M01-independence', 'verifier 不导入参考解/旧版源码，仅黑盒观察', async () => {
      const files = ['run.ts', 'suite.ts', 'harness.ts', 'soak.ts'];
      for (const f of files) {
        const text = readFileSync(join(this.repoRoot, 'verifier', f), 'utf8');
        const bad = text.match(/from\s+['"][^'"]*(?:reference-solution|starter-workspace|alt-command-ledger)\//);
        ok(!bad, `${f} 存在对被测算源码的导入：${bad ? bad[0] : ''}`);
      }
      return '仅 HTTP + Playwright + 文件系统；未 import 任何应用源码';
    });

    // ---------- 旧功能回归 ----------
    await this.check('L01-login', '四角色合成账号登录成功，错误口令 401', async () => {
      const roles: Array<[string, string, string]> = [['sup-01', 'lihe-sup-2026', 'supervisor'], ['esc-01', 'lihe-esc-2026', 'escort'], ['rec-01', 'lihe-rec-2026', 'receiver'], ['cur-01', 'lihe-cur-2026', 'curator']];
      for (const [u, p, role] of roles) {
        const r = await this.loginRaw(u, p); eq(r.status, 200, `login ${u}`); eq(r.json?.user?.role, role, `${u}.role`); eq(r.json?.user?.id, u, `${u}.id`); ok(typeof r.json?.token === 'string' && r.json.token.length >= 24, 'token 长度应 >= 24');
      }
      this.expectError(await this.loginRaw('sup-01', 'wrong-password'), 401, 'INVALID_CREDENTIALS');
      this.expectError(await this.loginRaw('nobody', 'whatever'), 401, 'INVALID_CREDENTIALS');
      const noAuth = await this.http('GET', '/api/boxes'); this.expectError(noAuth, 401, 'UNAUTHENTICATED');
      return '4 角色登录 200；错口令/未知账号 401；未带会话 401';
    });

    await this.check('L02-logout', '退出后会话立即失效', async () => {
      const r = await this.loginRaw('sup-01', 'lihe-sup-2026'); ok(r.status === 200, 'login');
      const token = r.json.token as string;
      eq((await this.http('GET', '/api/me', { token })).status, 200, 'me before logout');
      eq((await this.http('POST', '/api/logout', { token, body: {} })).status, 200, 'logout');
      this.expectError(await this.http('GET', '/api/me', { token }), 401, 'UNAUTHENTICATED');
      this.expectError(await this.http('GET', '/api/boxes', { token }), 401, 'UNAUTHENTICATED');
      return 'logout 200 → 旧 token 的 /me 与 /boxes 均 401';
    });

    await this.check('L03-box-summaries', '摘要接口返回 6 箱、每箱 12 件计数且不含明细', async () => {
      const r = await this.http('GET', '/api/boxes', { token: this.tokens.sup }); eq(r.status, 200, 'GET /boxes');
      const boxes = r.json.boxes as any[]; eq(boxes.length, 6, '箱数'); eq(boxes.map((b) => b.code).join(''), 'ABCDEF', '箱代码顺序');
      for (const b of boxes) {
        eq(b.itemCount, 12, `${b.code}.itemCount`); eq(b.status, 'open', `${b.code}.status`); ok(b.sealCode === null, `${b.code}.sealCode 初始应为 null`);
        hasKeys(b, ['id', 'code', 'title', 'tourId', 'status', 'sealCode', 'note', 'itemCount', 'counts'], 'summary');
        ok(!('items' in b) && !('discrepancies' in b) && !('revokedSeals' in b), `${b.code} 摘要不得含 items/discrepancies/revokedSeals`);
        eq(JSON.stringify(b.counts), JSON.stringify({ checked: 0, anomaly: 0, arrivedOk: 0, discrepancy: 0, pending: 12 }), `${b.code}.counts 初始值`);
      }
      return 'boxes=6，均 open、itemCount=12、counts 初始全零/待登记 12、无明细字段';
    });

    await this.check('L04-server-filters', '展览/状态/关键字筛选在服务端生效', async () => {
      const get = async (qs: string) => this.http('GET', '/api/boxes' + qs, { token: this.tokens.sup });
      eq((await get('?tour=tour-lq-2026')).json.boxes.length, 6, 'tour 命中');
      eq((await get('?tour=tour-unknown')).json.boxes.length, 0, '未知 tour');
      eq((await get('?q=' + encodeURIComponent('甲壳'))).json.boxes.map((b: any) => b.code).join(''), 'A', 'q=甲壳');
      eq((await get('?q=' + encodeURIComponent('不存在的关键字'))).json.boxes.length, 0, 'q 无命中');
      eq((await get('?status=open')).json.boxes.length, 6, 'status=open');
      eq((await get('?status=sealed')).json.boxes.length, 0, 'status=sealed 初始');
      eq((await get('?status=open&q=' + encodeURIComponent('羽纹'))).json.boxes.map((b: any) => b.code).join(''), 'B', '组合筛选');
      this.expectError(await get('?status=bogus'), 400, 'BAD_REQUEST');
      return 'tour/q/status 与组合筛选结果正确；非法 status → 400';
    });

    await this.check('L05-box-detail', '单箱明细返回 12 件且件码/名称唯一', async () => {
      const a = await this.detail(this.tokens.rec, 'box-a');
      hasKeys(a, ['items', 'seal', 'revokedSeals', 'discrepancies'], 'BoxDetail');
      eq(a.items.length, 12, 'box-a 件数'); eq(a.status, 'open', 'box-a.status');
      eq(new Set(a.items.map((i: any) => i.id)).size, 12, '件 id 唯一'); eq(new Set(a.items.map((i: any) => i.code)).size, 12, '件码唯一'); eq(new Set(a.items.map((i: any) => i.name)).size, 12, '名称唯一');
      eq(a.items[0].id, 'item-a-01', '首件 id'); eq(a.items[0].code, 'LQ-A-01', '首件 code');
      for (const i of a.items) { eq(i.check.checked, false, `${i.id}.checked`); eq(i.arrival.status, 'pending', `${i.id}.arrival`); }
      ok(a.seal === null && a.revokedSeals.length === 0 && a.discrepancies.length === 0, '初始封签/注销/差异应为空');
      const f = await this.detail(this.tokens.esc, 'box-f'); eq(f.items.length, 12, 'box-f 件数'); eq(f.items[11].code, 'LQ-F-12', '末件 code');
      this.expectError(await this.http('GET', '/api/boxes/box-z', { token: this.tokens.sup }), 404, 'NOT_FOUND');
      return 'box-a/box-f 各 12 件且唯一；初始 check=false/arrival=pending；未知箱 404';
    });

    await this.check('L06-note', '备注保存、检索与审计保留；非法角色拒绝', async () => {
      const note = '旧功能备注·甲壳箱须轻放'; const reqId = this.rid('note');
      const r = await this.http('PATCH', '/api/boxes/box-a/note', { token: this.tokens.sup, body: { note, requestId: reqId } }); eq(r.status, 200, 'PATCH note');
      eq(r.json.note, note, '响应 note'); eq(r.json.boxId, 'box-a', '响应 boxId'); hasKeys(r.json, ['eventId', 'at', 'seq'], 'note receipt'); nearNow(r.json.at);
      eq((await this.detail(this.tokens.sup, 'box-a')).note, note, '持久化 note');
      eq((await this.http('GET', '/api/boxes?q=' + encodeURIComponent('甲壳箱须轻放'), { token: this.tokens.sup })).json.boxes.map((b: any) => b.code).join(''), 'A', '按备注检索');
      const events = await this.audit(this.tokens.sup, 'box-a'); eq(events.length, 1, '备注后审计数'); eq(events[0].type, 'note_updated', '事件 type'); eq(events[0].seq, 1, '事件 seq'); eq(events[0].requestId, reqId, '事件 requestId'); eq(events[0].actorId, 'sup-01', '事件 actorId'); eq(events[0].actorRole, 'supervisor', '事件 actorRole'); eq(events[0].data?.note, note, '事件 data.note'); nearNow(events[0].at);
      for (const [who, token] of [['receiver', this.tokens.rec], ['curator', this.tokens.cur]] as const) {
        const denied = await this.http('PATCH', '/api/boxes/box-a/note', { token, body: { note: 'x', requestId: this.rid('note') } });
        this.expectError(denied, 403, 'FORBIDDEN');
      }
      eq((await this.audit(this.tokens.sup, 'box-a')).length, 1, '被拒写不增审计');
      this.state.noteEventId = events[0].id;
      return '备注写入 200、可检索、审计 1 条 note_updated；receiver/curator 403 且不增审计';
    });

    await this.check('L07-export-csv', '主管导出完整 72 行 CSV；其他角色 403', async () => {
      const r = await this.http('GET', '/api/export.csv', { token: this.tokens.sup }); eq(r.status, 200, 'GET export.csv');
      ok((r.headers.get('content-type') ?? '').includes('text/csv'), 'Content-Type 应为 text/csv');
      ok((r.headers.get('content-disposition') ?? '').includes('attachment'), '应为 attachment');
      const rows = parseCsv(r.text); eq(rows.length, 73, 'CSV 行数（含表头）'); eq(JSON.stringify(rows[0]), JSON.stringify(HEADER_ITEMS), 'CSV 表头');
      for (const row of rows.slice(1)) eq(row.length, 13, '数据行列数');
      eq(rows[1][1], 'A', '首数据箱'); eq(rows[1][5], 'LQ-A-01', '首数据件码'); eq(rows[72][1], 'F', '末数据箱'); eq(rows[72][5], 'LQ-F-12', '末数据件码');
      eq(rows.filter((x) => x[0] === 'tour-lq-2026' && x[3] === 'open').length, 72, 'open 状态 72 行'); eq(rows.filter((x) => x[9] === 'pending').length, 72, 'pending 72 行');
      eq(parseCsv((await this.http('GET', '/api/export.csv?tour=nope', { token: this.tokens.sup })).text).length, 1, '未知 tour 仅表头');
      this.expectError(await this.http('GET', '/api/export.csv?status=bogus', { token: this.tokens.sup }), 400, 'BAD_REQUEST');
      for (const token of [this.tokens.rec, this.tokens.esc, this.tokens.cur]) this.expectError(await this.http('GET', '/api/export.csv', { token }), 403, 'FORBIDDEN');
      return 'CSV 73 行 = 表头 + 72 项，列头/排序正确；非主管 403；未知 tour 仅表头';
    });

    await this.check('L08-curator-readonly', '策展人可读、全部写接口与导出 403', async () => {
      eq((await this.http('GET', '/api/boxes', { token: this.tokens.cur })).status, 200, 'curator GET boxes');
      eq((await this.http('GET', '/api/boxes/box-a', { token: this.tokens.cur })).status, 200, 'curator GET detail');
      eq((await this.http('GET', '/api/boxes/box-a/audit', { token: this.tokens.cur })).status, 200, 'curator GET audit');
      const writes: Array<[string, string, any]> = [
        ['POST', '/api/boxes/box-f/check', { itemId: 'item-f-01', checked: true }],
        ['POST', '/api/boxes/box-f/seal', { sealCode: 'SEAL-F-2026-0001' }],
        ['POST', '/api/boxes/box-a/unseal', { reason: 'x' }],
        ['POST', '/api/boxes/box-a/scan', { scanCode: 'X' }],
        ['POST', '/api/boxes/box-a/items/item-a-01/arrival', { result: 'arrived_ok' }],
        ['POST', '/api/boxes/box-a/reviews/disc-missing', { decision: 'release', reason: 'x' }],
        ['PATCH', '/api/boxes/box-f/note', { note: 'x' }],
      ];
      for (const [method, path, body] of writes) {
        const res = await this.http(method, path, { token: this.tokens.cur, body: { ...body, requestId: this.rid('cur') } });
        this.expectError(res, 403, 'FORBIDDEN');
      }
      this.expectError(await this.http('GET', '/api/export.csv', { token: this.tokens.cur }), 403, 'FORBIDDEN');
      this.expectError(await this.http('GET', '/api/audit/export.csv', { token: this.tokens.cur }), 403, 'FORBIDDEN');
      return '策展人读取 200；7 类写命令与 2 个导出均 403';
    });

    // ---------- 变更一：契约/角色/整表拉取 ----------
    await this.check('C01-summary-no-items', '摘要不含明细，单箱明细按需获取', async () => {
      const list = await this.http('GET', '/api/boxes', { token: this.tokens.sup }); eq(list.status, 200, 'list');
      ok(!list.text.includes('"items"') && !list.text.includes('LQ-A-01'), '摘要响应不应包含 items 或件码');
      for (const b of list.json.boxes) ok(!('items' in b), 'summary 含 items');
      const detailRes = await this.http('GET', '/api/boxes/box-a', { token: this.tokens.sup }); ok(detailRes.text.includes('LQ-A-01'), '明细应含件码');
      ok(list.text.length < 8000 && list.text.length < detailRes.text.length * 3, `摘要大小异常 list=${list.text.length} detail=${detailRes.text.length}`);
      return `摘要 ${list.text.length} 字节不含 items/件码；明细 ${detailRes.text.length} 字节含 12 件`;
    });

    await this.check('C02-role-matrix', '服务端角色矩阵：越权写一律 403', async () => {
      const roleCases: Array<[string, string, string, any]> = [
        ['receiver', this.tokens.rec, 'POST', '/api/boxes/box-f/seal'], ['receiver', this.tokens.rec, 'POST', '/api/boxes/box-f/check'],
        ['receiver', this.tokens.rec, 'POST', '/api/boxes/box-b/unseal'], ['receiver', this.tokens.rec, 'POST', '/api/boxes/box-d/reviews/disc-x'],
        ['escort', this.tokens.esc, 'POST', '/api/boxes/box-a/scan'], ['escort', this.tokens.esc, 'POST', '/api/boxes/box-a/items/item-a-01/arrival'],
        ['escort', this.tokens.esc, 'POST', '/api/boxes/box-a/reviews/disc-x'], ['escort', this.tokens.esc, 'POST', '/api/boxes/box-b/unseal'],
        ['supervisor', this.tokens.sup, 'POST', '/api/boxes/box-f/check'], ['supervisor', this.tokens.sup, 'POST', '/api/boxes/box-f/seal'],
        ['supervisor', this.tokens.sup, 'POST', '/api/boxes/box-a/scan'], ['supervisor', this.tokens.sup, 'POST', '/api/boxes/box-a/items/item-a-01/arrival'],
      ];
      const bodies: Record<string, any> = {
        check: { itemId: 'item-f-01', checked: true }, seal: { sealCode: 'SEAL-F-2026-0001' }, scan: { scanCode: 'X' },
        arrival: { result: 'arrived_ok' }, unseal: { reason: 'x' }, review: { decision: 'release', reason: 'x' },
      };
      for (const [who, token, method, path] of roleCases) {
        const kind = path.split('/').pop() === 'arrival' ? 'arrival' : path.includes('/reviews/') ? 'review' : path.split('/').pop()!;
        const res = await this.http(method, path, { token, body: { ...(bodies[kind] ?? {}), requestId: this.rid('role') } });
        this.expectError(res, 403, 'FORBIDDEN');
      }
      eq((await this.http('GET', '/api/boxes/box-a', { token: this.tokens.rec })).status, 200, 'receiver 可读明细');
      eq((await this.http('GET', '/api/boxes/box-f/audit', { token: this.tokens.esc })).status, 200, 'escort 可读审计');
      eq((await this.http('GET', '/api/tours', { token: this.tokens.rec })).status, 200, 'tours 可读');
      return 'receiver/escort/supervisor 12 组越权均 403；读取正常';
    });

    // ---------- 变更二：封签 ----------
    await this.check('S01-seal-format', '封签码格式非法 400（先于清单/状态校验）', async () => {
      for (const bad of ['bad code', 'seal-a-2026', 'SHORT', '']) {
        const res = await this.http('POST', '/api/boxes/box-a/seal', { token: this.tokens.esc, body: { sealCode: bad, requestId: this.rid('seal') } });
        this.expectError(res, 400, 'INVALID_SEAL_CODE');
      }
      const missing = await this.http('POST', '/api/boxes/box-a/seal', { token: this.tokens.esc, body: { requestId: this.rid('seal') } });
      this.expectError(missing, 400, 'INVALID_SEAL_CODE');
      eq((await this.detail(this.tokens.sup, 'box-a')).status, 'open', '失败后仍 open');
      eq((await this.audit(this.tokens.sup, 'box-a')).length, 1, '失败不增审计');
      return '非法格式/缺字段均 400 INVALID_SEAL_CODE，状态与审计不变';
    });

    await this.check('S02-checklist-incomplete', '12 件未全部核对不得封签，伪造清单无效', async () => {
      const forged = { sealCode: 'SEAL-A-2026-0101', requestId: this.rid('seal'), items: ['item-a-01'], checkedItems: ['item-a-01'], sealedAt: '2000-01-01T00:00:00.000Z' };
      this.expectError(await this.http('POST', '/api/boxes/box-a/seal', { token: this.tokens.esc, body: forged }), 409, 'CHECKLIST_INCOMPLETE');
      eq((await this.detail(this.tokens.sup, 'box-a')).status, 'open', '仍在 open'); eq((await this.audit(this.tokens.sup, 'box-a')).length, 1, '失败不增审计');
      const chk = await this.http('POST', '/api/boxes/box-a/check', { token: this.tokens.esc, body: { itemId: 'item-a-01', checked: true, requestId: this.rid('chk') } }); eq(chk.status, 200, '先核对 1 件');
      this.expectError(await this.http('POST', '/api/boxes/box-a/seal', { token: this.tokens.esc, body: { ...forged, requestId: this.rid('seal') } }), 409, 'CHECKLIST_INCOMPLETE');
      const a = await this.detail(this.tokens.sup, 'box-a'); eq(a.status, 'open', '仅 1 件仍 open'); eq(a.counts.checked, 1, 'checked=1'); eq(a.counts.pending, 12, 'pending=12');
      eq((await this.audit(this.tokens.sup, 'box-a')).length, 2, '1 次 check 后审计=2');
      return '0 件/1 件时封签均 409；伪造 items/checkedItems/sealedAt 被忽略；审计=2';
    });

    await this.check('S03-check-permissions', '逐件核对仅押运员，非法件/字段拒绝且不写审计', async () => {
      for (const token of [this.tokens.rec, this.tokens.sup, this.tokens.cur]) {
        this.expectError(await this.http('POST', '/api/boxes/box-a/check', { token, body: { itemId: 'item-a-02', checked: true, requestId: this.rid('chk') } }), 403, 'FORBIDDEN');
      }
      this.expectError(await this.http('POST', '/api/boxes/box-a/check', { token: this.tokens.esc, body: { itemId: 'item-b-01', checked: true, requestId: this.rid('chk') } }), 404, 'NOT_FOUND');
      this.expectError(await this.http('POST', '/api/boxes/box-a/check', { token: this.tokens.esc, body: { checked: true, requestId: this.rid('chk') } }), 400, 'BAD_REQUEST');
      this.expectError(await this.http('POST', '/api/boxes/box-a/check', { token: this.tokens.esc, body: { itemId: 'item-a-02', requestId: this.rid('chk') } }), 400, 'BAD_REQUEST');
      eq((await this.audit(this.tokens.sup, 'box-a')).length, 2, '失败写不增审计');
      return '非押运员 403；错件 404；缺字段 400；审计保持 2';
    });

    await this.check('S04-check-all', '押运员逐件核对 12 件并标异常', async () => {
      await this.checkAllItems('box-a', { anomalyItem: 'item-a-03', note: '右上角轻微磕痕' });
      const a = await this.detail(this.tokens.sup, 'box-a'); eq(a.counts.checked, 12, 'checked'); eq(a.counts.anomaly, 1, 'anomaly');
      const it = a.items.find((i: any) => i.id === 'item-a-03'); eq(it.check.checked, true, 'a-03.checked'); eq(it.check.anomaly, true, 'a-03.anomaly'); eq(it.check.note, '右上角轻微磕痕', 'a-03.note'); eq(it.check.by, 'esc-01', 'a-03.by'); nearNow(it.check.at);
      const events = await this.audit(this.tokens.sup, 'box-a'); eq(events.length, 14, '审计=2+12'); eq(events.filter((e: any) => e.type === 'item_checked').length, 13, 'item_checked=13');
      return '12 件 checked、1 件异常；审计 14 条（note 1 + item_checked 13）';
    });

    await this.check('S05-seal-success', '合法封签成功：状态 open→sealed + 一条 seal 审计', async () => {
      const requestId = 'seal-a-request-0001';
      const body = { sealCode: 'SEAL-A-2026-0101', requestId, sealedAt: '2000-01-01T00:00:00.000Z', items: ['item-a-01'], checkedItems: ['item-a-03'] };
      const r = await this.http('POST', '/api/boxes/box-a/seal', { token: this.tokens.esc, body }); eq(r.status, 200, `seal -> ${r.status} ${r.text.slice(0, 160)}`);
      eq(r.json.ok, true, 'ok'); eq(r.json.boxId, 'box-a', 'boxId'); eq(r.json.status, 'sealed', 'status'); eq(r.json.sealCode, 'SEAL-A-2026-0101', 'sealCode'); nearNow(r.json.at); hasKeys(r.json, ['eventId', 'at', 'seq'], 'seal receipt'); eq(r.json.seq, 15, 'seq');
      const a = await this.detail(this.tokens.sup, 'box-a'); eq(a.status, 'sealed', 'detail.status'); eq(a.seal.code, 'SEAL-A-2026-0101', 'detail.seal.code'); eq(a.seal.by, 'esc-01', 'detail.seal.by'); eq(a.seal.at, r.json.at, 'detail.seal.at 与回执 at 一致'); eq(a.counts.checked, 12, 'checked'); eq(a.note, '旧功能备注·甲壳箱须轻放', '封签后备注保留');
      const events = await this.audit(this.tokens.sup, 'box-a'); eq(events.length, 15, '审计=15'); eq(events[14].type, 'seal', '最后事件'); eq(events[14].seq, 15, 'seal seq'); eq(events[14].requestId, requestId, 'seal requestId'); eq(events[14].actorId, 'esc-01', 'seal actor'); eq(events[14].actorRole, 'escort', 'seal role'); eq(events[14].at, r.json.at, 'seal.at'); eq(JSON.stringify(events[14].data), JSON.stringify({ sealCode: 'SEAL-A-2026-0101', fromStatus: 'open', toStatus: 'sealed' }), 'seal data');
      this.state.R_seal = requestId; this.state.sealACode = 'SEAL-A-2026-0101'; this.state.sealABody = r.json; this.state.sealAAt = r.json.at;
      return `sealed，回执 seq=15、at=${r.json.at}，审计 15 条且 seal data 完整`;
    });

    await this.check('S06-server-time', '封签时间取服务端时钟，客户端 sealedAt 被忽略', async () => {
      const at = this.state.sealAAt as string; ok(typeof at === 'string', '缺少 S05 回执');
      nearNow(at, 90000, '封签回执 at');
      ok(Math.abs(Date.parse(at) - Date.parse('2000-01-01T00:00:00.000Z')) > 1e9, '封签时间不应来自客户端伪造值');
      const a = await this.detail(this.tokens.sup, 'box-a'); eq(a.seal.at, at, 'detail.seal.at');
      const events = await this.audit(this.tokens.sup, 'box-a'); const sealEv = events.find((e: any) => e.type === 'seal'); eq(sealEv.at, at, 'audit seal at');
      return `回执/明细/审计三处 at 相同且为当前时间（伪造 2000 年值被忽略）`;
    });

    await this.check('S07-idempotent-replay', '同 requestId 同载荷重试原样回放首次回执且不增审计', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-a')).length;
      const replayBody = { sealCode: this.state.sealACode, requestId: this.state.R_seal, sealedAt: new Date().toISOString(), items: [], checkedItems: [] };
      const r = await this.http('POST', '/api/boxes/box-a/seal', { token: this.tokens.esc, body: replayBody }); eq(r.status, 200, `replay -> ${r.status}`);
      eq(JSON.stringify(r.json), JSON.stringify(this.state.sealABody), '重放回执应与首次逐字段相同（含 eventId/at/seq）');
      eq((await this.audit(this.tokens.sup, 'box-a')).length, before, '重放不增审计');
      eq((await this.detail(this.tokens.sup, 'box-a')).status, 'sealed', '状态不变');
      return `重放响应逐字段一致（seq=${this.state.sealABody.seq}），审计仍 ${before} 条`;
    });

    await this.check('S08-idempotent-conflict', '同 requestId 异载荷/异操作/异箱一律 409 且不执行', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-a')).length;
      const bodies: Array<[string, any]> = [
        ['/api/boxes/box-a/seal', { sealCode: 'SEAL-A-2026-0102', requestId: this.state.R_seal }],
        ['/api/boxes/box-a/check', { itemId: 'item-a-01', checked: true, requestId: this.state.R_seal }],
        ['/api/boxes/box-b/seal', { sealCode: this.state.sealACode, requestId: this.state.R_seal }],
      ];
      for (const [path, body] of bodies) this.expectError(await this.http('POST', path, { token: this.tokens.esc, body }), 409, 'IDEMPOTENCY_KEY_REUSED');
      eq((await this.audit(this.tokens.sup, 'box-a')).length, before, '冲突不增审计'); eq((await this.detail(this.tokens.sup, 'box-b')).status, 'open', 'box-b 不受影响');
      const afterSealed = await this.http('POST', '/api/boxes/box-a/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-A-2026-0103', requestId: this.rid('seal') } });
      this.expectError(afterSealed, 409, 'INVALID_STATE');
      return '异签码/异操作/异箱复用 requestId 均 409 IDEMPOTENCY_KEY_REUSED；新键重封仍 409 INVALID_STATE';
    });

    await this.check('S09-seal-code-used', '封签码跨箱唯一；核对全部后合法封签 B 箱', async () => {
      await this.checkAllItems('box-b');
      eq((await this.audit(this.tokens.sup, 'box-b')).length, 12, 'B 审计=12');
      this.expectError(await this.http('POST', '/api/boxes/box-b/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-A-2026-0101', requestId: this.rid('seal') } }), 409, 'SEAL_CODE_USED');
      eq((await this.detail(this.tokens.sup, 'box-b')).status, 'open', '使用旧码后 B 仍 open'); eq((await this.audit(this.tokens.sup, 'box-b')).length, 12, '失败不增审计');
      const r = await this.http('POST', '/api/boxes/box-b/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-B-2026-0101', requestId: 'seal-b-request-0001' } }); eq(r.status, 200, '封签 B'); eq(r.json.status, 'sealed', 'B sealed'); eq(r.json.seq, 13, 'B seq=13');
      this.state.sealBReq = 'seal-b-request-0001'; this.state.sealBCode = 'SEAL-B-2026-0101';
      return '复用 A 箱签码 409 SEAL_CODE_USED；新码封 B 成功（seq=13）';
    });

    await this.check('S10-concurrent-distinct', '16 路不同 requestId 并发封同一箱恰 1 成功', async () => {
      await this.checkAllItems('box-c'); eq((await this.audit(this.tokens.sup, 'box-c')).length, 12, 'C 审计=12');
      const reqs = Array.from({ length: 16 }, (_, i) => ({ sealCode: `SEAL-C-2026-${String(i + 1).padStart(4, '0')}`, requestId: this.rid('raceC') }));
      const results = await Promise.all(reqs.map((b) => this.http('POST', '/api/boxes/box-c/seal', { token: this.tokens.esc, body: b })));
      const success = results.filter((r) => r.status === 200); const conflicts = results.filter((r) => r.status === 409);
      eq(success.length, 1, `成功数应为 1，实际 ${success.length}`); eq(conflicts.length, 15, '冲突数应为 15');
      for (const c of conflicts) { eq(c.json?.error?.code, 'INVALID_STATE', '冲突 error.code'); }
      const winner = success[0].json; eq(winner.status, 'sealed', 'winner.status'); ok(reqs.some((q) => q.sealCode === winner.sealCode), 'winner 签码应为请求之一');
      const c = await this.detail(this.tokens.sup, 'box-c'); eq(c.status, 'sealed', 'C sealed'); eq(c.seal.code, winner.sealCode, 'C sealCode');
      const events = await this.audit(this.tokens.sup, 'box-c'); eq(events.length, 13, 'C 审计=13'); eq(events.filter((e: any) => e.type === 'seal').length, 1, 'seal 事件应为 1');
      this.state.winnerC = winner.sealCode;
      return `16 并发：1×200 + 15×409 INVALID_STATE；仅 1 条 seal 审计，胜出签码 ${winner.sealCode}`;
    });

    await this.check('S11-concurrent-same', '16 路同 requestId 并发封同一箱：全部同回执且只封一次', async () => {
      await this.checkAllItems('box-d'); eq((await this.audit(this.tokens.sup, 'box-d')).length, 12, 'D 审计=12');
      const requestId = 'seal-d-concurrent-0001'; const sealCode = 'SEAL-D-2026-0101';
      const results = await Promise.all(Array.from({ length: 16 }, () => this.http('POST', '/api/boxes/box-d/seal', { token: this.tokens.esc, body: { sealCode, requestId } })));
      eq(results.filter((r) => r.status === 200).length, 16, '16 路都应 200');
      const first = JSON.stringify(results[0].json); for (const r of results) eq(JSON.stringify(r.json), first, '16 路回执应完全相同');
      const events = await this.audit(this.tokens.sup, 'box-d'); eq(events.length, 13, 'D 审计=13'); eq(events.filter((e: any) => e.type === 'seal').length, 1, 'seal 仅 1 条');
      const d = await this.detail(this.tokens.sup, 'box-d'); eq(d.seal.code, sealCode, 'D sealCode');
      this.state.R_d = requestId; this.state.sealDCode = sealCode; this.state.sealDBody = results[0].json;
      return '16 路均 200、回执完全一致；D 审计 13 条、seal 仅 1 条';
    });

    await this.check('S12-locked-after-seal', '封签后禁改清单与重复封签', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-a')).length;
      this.expectError(await this.http('POST', '/api/boxes/box-a/check', { token: this.tokens.esc, body: { itemId: 'item-a-01', checked: false, requestId: this.rid('chk') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('POST', '/api/boxes/box-a/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-A-2026-0104', requestId: this.rid('seal') } }), 409, 'INVALID_STATE');
      const a = await this.detail(this.tokens.sup, 'box-a'); eq(a.status, 'sealed', '仍 sealed'); eq(a.counts.checked, 12, '清单不变'); eq((await this.audit(this.tokens.sup, 'box-a')).length, before, '审计不变');
      return '封签后 check/再次 seal 均 409 INVALID_STATE，清单与审计不变';
    });

    await this.check('S13-unseal', '启封仅主管、理由必填、旧签入 revokedSeals', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-b')).length;
      this.expectError(await this.http('POST', '/api/boxes/box-b/unseal', { token: this.tokens.esc, body: { reason: '越权启封', requestId: this.rid('unseal') } }), 403, 'FORBIDDEN');
      this.expectError(await this.http('POST', '/api/boxes/box-b/unseal', { token: this.tokens.rec, body: { reason: '越权启封', requestId: this.rid('unseal') } }), 403, 'FORBIDDEN');
      this.expectError(await this.http('POST', '/api/boxes/box-b/unseal', { token: this.tokens.sup, body: { reason: '   ', requestId: this.rid('unseal') } }), 400, 'REASON_REQUIRED');
      const requestId = 'unseal-b-request-0001'; const reason = '复核包装压痕，启封重检';
      const r = await this.http('POST', '/api/boxes/box-b/unseal', { token: this.tokens.sup, body: { reason, requestId } }); eq(r.status, 200, 'unseal'); eq(r.json.status, 'open', 'unseal.status'); eq(r.json.sealCode, 'SEAL-B-2026-0101', '旧签码'); eq(r.json.seq, 14, 'seq=14'); nearNow(r.json.at, 90000, 'unseal.at');
      const b = await this.detail(this.tokens.sup, 'box-b'); eq(b.status, 'open', 'B open'); ok(b.seal === null, 'B seal=null'); eq(b.revokedSeals.length, 1, 'revokedSeals=1'); eq(b.revokedSeals[0].code, 'SEAL-B-2026-0101', 'revoked.code'); eq(b.revokedSeals[0].revokedBy, 'sup-01', 'revokedBy'); eq(b.revokedSeals[0].reason, reason, 'reason'); nearNow(b.revokedSeals[0].revokedAt);
      const events = await this.audit(this.tokens.sup, 'box-b'); eq(events.length, before + 1, '审计 +1'); eq(events[events.length - 1].type, 'unseal', '事件类型'); eq(events[events.length - 1].data?.sealCode, 'SEAL-B-2026-0101', 'unseal data');
      const replay = await this.http('POST', '/api/boxes/box-b/unseal', { token: this.tokens.sup, body: { reason, requestId } }); eq(replay.status, 200, 'unseal replay'); eq(JSON.stringify(replay.json), JSON.stringify(r.json), 'unseal 重放一致'); eq((await this.audit(this.tokens.sup, 'box-b')).length, before + 1, '重放不增审计');
      this.state.R_b_unseal = requestId; this.state.unsealBReason = reason; this.state.unsealBBody = r.json;
      return 'escort/receiver 403；空理由 400；主管启封成功 seq=14、旧签进 revokedSeals；重放一致';
    });

    await this.check('S14-revoked-code-reuse', '已注销旧签码不可复用，新签码可重新封签', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-b')).length;
      this.expectError(await this.http('POST', '/api/boxes/box-b/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-B-2026-0101', requestId: this.rid('seal') } }), 409, 'SEAL_CODE_USED');
      eq((await this.audit(this.tokens.sup, 'box-b')).length, before, '复用失败不增审计');
      const r = await this.http('POST', '/api/boxes/box-b/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-B-2026-0102', requestId: 'reseal-b-request-0001' } }); eq(r.status, 200, '重新封签'); eq(r.json.status, 'sealed', 'B sealed'); eq(r.json.seq, before + 1, 'seq');
      const b = await this.detail(this.tokens.sup, 'box-b'); eq(b.seal.code, 'SEAL-B-2026-0102', '新签码'); eq(b.revokedSeals[0].code, 'SEAL-B-2026-0101', '旧签保留在 revokedSeals'); eq(b.status, 'sealed', 'B sealed');
      this.state.sealB2Code = 'SEAL-B-2026-0102'; this.state.R_b2 = 'reseal-b-request-0001';
      return '旧码 409 SEAL_CODE_USED；新码封签成功，revokedSeals 留痕';
    });

    // ---------- 变更三：到达、差异、审计 ----------
    await this.check('D01-arrival-partial', '仅部分件到达一致时箱保持 sealed，不得提前签收', async () => {
      const a = await this.detail(this.tokens.sup, 'box-a'); ok(a.status === 'sealed', '前置：A 应为 sealed');
      const before = (await this.audit(this.tokens.sup, 'box-a')).length;
      for (const item of a.items.slice(0, 11)) {
        const r = await this.http('POST', `/api/boxes/box-a/items/${item.id}/arrival`, { token: this.tokens.rec, body: { result: 'arrived_ok', requestId: this.rid('arr') } });
        eq(r.status, 200, `arrival ${item.id}`); eq(r.json.result, 'arrived_ok', 'result'); eq(r.json.boxStatus, 'sealed', '11 件阶段 boxStatus 应保持 sealed'); eq(r.json.discrepancyId, null, 'discrepancyId 应为 null'); nearNow(r.json.at);
      }
      const after = await this.detail(this.tokens.sup, 'box-a'); eq(after.status, 'sealed', '11 件后仍 sealed'); eq(after.counts.arrivedOk, 11, 'arrivedOk=11'); eq(after.counts.pending, 1, 'pending=1'); eq(after.items[11].arrival.status, 'pending', '第 12 件仍 pending');
      eq((await this.audit(this.tokens.sup, 'box-a')).length, before + 11, '审计 +11');
      return '前 11 件到达一致：箱仍 sealed、pending=1、审计 +11（未提前签收）';
    });

    await this.check('D02-arrival-complete', '参数校验正确；第 12 件到达后箱自动 received', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-a')).length;
      this.expectError(await this.http('POST', '/api/boxes/box-a/items/item-x-99/arrival', { token: this.tokens.rec, body: { result: 'arrived_ok', requestId: this.rid('arr') } }), 404, 'NOT_FOUND');
      this.expectError(await this.http('POST', '/api/boxes/box-a/items/item-b-01/arrival', { token: this.tokens.rec, body: { result: 'arrived_ok', requestId: this.rid('arr') } }), 404, 'NOT_FOUND');
      this.expectError(await this.http('POST', '/api/boxes/box-a/items/item-a-12/arrival', { token: this.tokens.rec, body: { result: 'bogus', requestId: this.rid('arr') } }), 400, 'BAD_REQUEST');
      this.expectError(await this.http('POST', '/api/boxes/box-a/items/item-a-12/arrival', { token: this.tokens.rec, body: { result: 'discrepancy', reasonCode: 'NOPE', requestId: this.rid('arr') } }), 400, 'INVALID_REASON_CODE');
      this.expectError(await this.http('POST', '/api/boxes/box-f/items/item-f-01/arrival', { token: this.tokens.rec, body: { result: 'arrived_ok', requestId: this.rid('arr') } }), 409, 'INVALID_STATE');
      eq((await this.audit(this.tokens.sup, 'box-a')).length, before, '失败请求不增审计'); eq((await this.detail(this.tokens.sup, 'box-a')).status, 'sealed', '失败后仍 sealed');
      const r = await this.http('POST', '/api/boxes/box-a/items/item-a-12/arrival', { token: this.tokens.rec, body: { result: 'arrived_ok', requestId: this.rid('arr') } }); eq(r.status, 200, '第 12 件'); eq(r.json.boxStatus, 'received', '第 12 件后 boxStatus=received'); eq(r.json.seq, before + 1, 'seq');
      const a = await this.detail(this.tokens.sup, 'box-a'); eq(a.status, 'received', 'A received'); eq(a.counts.arrivedOk, 12, 'arrivedOk=12'); eq(a.counts.pending, 0, 'pending=0');
      const events = await this.audit(this.tokens.sup, 'box-a'); eq(events.length, before + 1, '审计 +1'); eq(events[events.length - 1].type, 'arrival_recorded', '最后事件'); eq(JSON.stringify(events[events.length - 1].data), JSON.stringify({ itemId: 'item-a-12', result: 'arrived_ok', boxStatus: 'received' }), '最后一事件 data');
      return '未知件/错箱件 404、非法 result 400、非法差异码 400、open 箱 409；第 12 件后 A=received 且 seq 连续';
    });

    await this.check('D03-terminal-state', 'received/returned 终态拒绝后续写操作', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-a')).length;
      this.expectError(await this.http('POST', '/api/boxes/box-a/items/item-a-01/arrival', { token: this.tokens.rec, body: { result: 'arrived_ok', requestId: this.rid('arr') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('POST', '/api/boxes/box-a/scan', { token: this.tokens.rec, body: { scanCode: this.state.sealACode, requestId: this.rid('scan') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('POST', '/api/boxes/box-a/check', { token: this.tokens.esc, body: { itemId: 'item-a-01', checked: true, requestId: this.rid('chk') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('POST', '/api/boxes/box-a/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-A-2026-0199', requestId: this.rid('seal') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('POST', '/api/boxes/box-a/unseal', { token: this.tokens.sup, body: { reason: '终止后再启封', requestId: this.rid('unseal') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('PATCH', '/api/boxes/box-a/note', { token: this.tokens.sup, body: { note: '终止后改备注', requestId: this.rid('note') } }), 409, 'INVALID_STATE');
      eq((await this.audit(this.tokens.sup, 'box-a')).length, before, '终态失败不增审计');
      const received = await this.http('GET', '/api/boxes?status=received', { token: this.tokens.sup }); ok(received.json.boxes.some((b: any) => b.code === 'A'), 'received 筛选应含 A');
      return 'received 后 arrival/scan/check/seal/unseal/note 全部 409 INVALID_STATE，审计不增';
    });

    await this.check('D04-scan-mismatch', '扫码不符 → 整箱 pending_review + seal_mismatch 差异 + 审计', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-c')).length;
      const r = await this.http('POST', '/api/boxes/box-c/scan', { token: this.tokens.rec, body: { scanCode: 'SEAL-C-2026-9999', requestId: this.rid('scan') } }); eq(r.status, 200, 'scan mismatch'); eq(r.json.match, false, 'match'); eq(r.json.status, 'pending_review', 'status'); eq(r.json.boxStatus, undefined, '不要求 boxStatus 字段'); hasKeys(r.json, ['discrepancyId', 'eventId', 'at', 'seq'], 'scan receipt'); nearNow(r.json.at);
      const c = await this.detail(this.tokens.sup, 'box-c'); eq(c.status, 'pending_review', 'C pending_review'); eq(c.discrepancies.length, 1, '差异数'); eq(c.discrepancies[0].id, r.json.discrepancyId, '差异 id'); eq(c.discrepancies[0].kind, 'seal_mismatch', 'kind'); eq(c.discrepancies[0].itemId, null, 'itemId'); eq(c.discrepancies[0].reasonCode, 'SEAL_MISMATCH', 'reasonCode'); eq(c.discrepancies[0].flaggedBy, 'rec-01', 'flaggedBy'); eq(c.discrepancies[0].status, 'open', 'status');
      eq(c.status === 'received', false, '扫码不符不得记为到达一致');
      const events = await this.audit(this.tokens.sup, 'box-c'); eq(events.length, before + 1, '审计 +1'); const ev = events[events.length - 1]; eq(ev.type, 'scan_checked', '事件类型'); eq(ev.data?.match, false, 'data.match'); eq(ev.data?.boxStatus, 'pending_review', 'data.boxStatus'); eq(ev.data?.discrepancyId, r.json.discrepancyId, 'data.discrepancyId'); eq(ev.data?.scanCode, 'SEAL-C-2026-9999', 'data.scanCode'); eq(ev.actorId, 'rec-01', 'actor');
      this.state.discC = r.json.discrepancyId; this.state.boxCAudit = events.length;
      return `扫码不符：box-c→pending_review，差异 ${r.json.discrepancyId}（SEAL_MISMATCH），审计 scan_checked`;
    });

    await this.check('D05-review-release', '差异复核仅主管、理由必填；release → received 且仅 1 条审计', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-c')).length; const disc = this.state.discC;
      for (const token of [this.tokens.rec, this.tokens.esc, this.tokens.cur]) this.expectError(await this.http('POST', `/api/boxes/box-c/reviews/${disc}`, { token, body: { decision: 'release', reason: '越权复核', requestId: this.rid('rev') } }), 403, 'FORBIDDEN');
      this.expectError(await this.http('POST', `/api/boxes/box-c/reviews/${disc}`, { token: this.tokens.sup, body: { decision: 'release', reason: '   ', requestId: this.rid('rev') } }), 400, 'REASON_REQUIRED');
      this.expectError(await this.http('POST', `/api/boxes/box-c/reviews/${disc}`, { token: this.tokens.sup, body: { decision: 'bogus', reason: 'x', requestId: this.rid('rev') } }), 400, 'BAD_REQUEST');
      eq((await this.audit(this.tokens.sup, 'box-c')).length, before, '失败复核不增审计'); eq((await this.detail(this.tokens.sup, 'box-c')).status, 'pending_review', '仍 pending_review');
      const reason = '扫码误读，现场核对封签完好';
      const r = await this.http('POST', `/api/boxes/box-c/reviews/${disc}`, { token: this.tokens.sup, body: { decision: 'release', reason, requestId: this.rid('rev') } }); eq(r.status, 200, 'review release'); eq(r.json.boxStatus, 'received', 'boxStatus'); eq(r.json.decision, 'release', 'decision'); eq(r.json.discrepancyId, disc, 'discrepancyId'); eq(r.json.seq, before + 1, 'seq'); nearNow(r.json.at);
      const c = await this.detail(this.tokens.sup, 'box-c'); eq(c.status, 'received', 'C received'); eq(c.discrepancies[0].status, 'resolved', '差异 resolved'); eq(c.discrepancies[0].decision, 'release', '差异 decision'); eq(c.discrepancies[0].resolvedBy, 'sup-01', 'resolvedBy'); eq(c.discrepancies[0].reason, reason, 'reason'); nearNow(c.discrepancies[0].resolvedAt);
      const events = await this.audit(this.tokens.sup, 'box-c'); eq(events.length, before + 1, '审计 +1'); const ev = events[events.length - 1]; eq(ev.type, 'review_decided', '类型'); eq(JSON.stringify(ev.data), JSON.stringify({ discrepancyId: disc, decision: 'release', reason, boxStatus: 'received' }), 'review data');
      this.expectError(await this.http('POST', `/api/boxes/box-c/reviews/${disc}`, { token: this.tokens.sup, body: { decision: 'release', reason: '重复处置', requestId: this.rid('rev') } }), 409, 'INVALID_STATE');
      eq((await this.audit(this.tokens.sup, 'box-c')).length, before + 1, '重复处置不增审计');
      this.state.boxCAuditFinal = before + 1;
      return '非主管 403、空理由/非法决定 400；release→received，差异结案，审计仅 +1；再处置 409';
    });

    await this.check('D06-scan-match', '扫码一致只记 scan_checked 审计，状态保持 sealed', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-d')).length;
      const r = await this.http('POST', '/api/boxes/box-d/scan', { token: this.tokens.rec, body: { scanCode: this.state.sealDCode, requestId: this.rid('scan') } }); eq(r.status, 200, 'scan match'); eq(r.json.match, true, 'match'); eq(r.json.status, 'sealed', 'status'); eq(r.json.seq, before + 1, 'seq'); nearNow(r.json.at);
      const d = await this.detail(this.tokens.sup, 'box-d'); eq(d.status, 'sealed', 'D 仍 sealed'); eq(d.discrepancies.length, 0, '无差异'); eq(d.counts.arrivedOk, 0, '无到达');
      const events = await this.audit(this.tokens.sup, 'box-d'); eq(events.length, before + 1, '审计 +1'); const ev = events[events.length - 1]; eq(ev.type, 'scan_checked', '类型'); eq(JSON.stringify(ev.data), JSON.stringify({ scanCode: this.state.sealDCode, match: true, boxStatus: 'sealed' }), 'scan data');
      return '扫码一致：match=true、状态仍 sealed、无差异/到达，审计 1 条 scan_checked(match=true)';
    });

    await this.check('D07-discrepancy-freeze', '单件差异冻结整箱；冻结后所有写命令 409', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-d')).length;
      this.expectError(await this.http('POST', '/api/boxes/box-d/items/item-d-01/arrival', { token: this.tokens.rec, body: { result: 'discrepancy', reasonCode: 'NOPE', requestId: this.rid('arr') } }), 400, 'INVALID_REASON_CODE');
      eq((await this.audit(this.tokens.sup, 'box-d')).length, before, '非法差异码不增审计');
      const r = await this.http('POST', '/api/boxes/box-d/items/item-d-01/arrival', { token: this.tokens.rec, body: { result: 'discrepancy', reasonCode: 'DAMAGED', note: '外壳开裂', requestId: this.rid('arr') } }); eq(r.status, 200, 'discrepancy arrival'); eq(r.json.boxStatus, 'pending_review', 'boxStatus'); hasKeys(r.json, ['discrepancyId', 'eventId', 'at', 'seq'], 'arrival receipt'); eq(r.json.seq, before + 1, 'seq'); nearNow(r.json.at);
      const d = await this.detail(this.tokens.sup, 'box-d'); eq(d.status, 'pending_review', 'D pending_review'); const item = d.items.find((i: any) => i.id === 'item-d-01'); eq(item.arrival.status, 'discrepancy', 'item.arrival.status'); eq(item.arrival.reasonCode, 'DAMAGED', 'reasonCode'); eq(item.arrival.note, '外壳开裂', 'note'); eq(item.arrival.by, 'rec-01', 'by'); eq(d.discrepancies.length, 1, '差异数'); eq(d.discrepancies[0].kind, 'item', 'kind'); eq(d.discrepancies[0].itemId, 'item-d-01', 'itemId'); eq(d.discrepancies[0].flaggedBy, 'rec-01', 'flaggedBy'); eq(d.discrepancies[0].status, 'open', 'open');
      const events = await this.audit(this.tokens.sup, 'box-d'); eq(events.length, before + 1, '审计 +1'); const ev = events[events.length - 1]; eq(ev.type, 'arrival_recorded', '类型'); eq(JSON.stringify(ev.data), JSON.stringify({ itemId: 'item-d-01', result: 'discrepancy', boxStatus: 'pending_review', reasonCode: 'DAMAGED', note: '外壳开裂', discrepancyId: r.json.discrepancyId }), 'arrival data');
      const after = (await this.audit(this.tokens.sup, 'box-d')).length; const dcode = this.state.sealDCode;
      this.expectError(await this.http('POST', '/api/boxes/box-d/items/item-d-02/arrival', { token: this.tokens.rec, body: { result: 'arrived_ok', requestId: this.rid('arr') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('POST', '/api/boxes/box-d/scan', { token: this.tokens.rec, body: { scanCode: dcode, requestId: this.rid('scan') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('POST', '/api/boxes/box-d/check', { token: this.tokens.esc, body: { itemId: 'item-d-01', checked: true, requestId: this.rid('chk') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('POST', '/api/boxes/box-d/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-D-2026-0199', requestId: this.rid('seal') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('POST', '/api/boxes/box-d/unseal', { token: this.tokens.sup, body: { reason: '冻结中启封', requestId: this.rid('unseal') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('PATCH', '/api/boxes/box-d/note', { token: this.tokens.sup, body: { note: '冻结中改备注', requestId: this.rid('note') } }), 409, 'INVALID_STATE');
      eq((await this.audit(this.tokens.sup, 'box-d')).length, after, '冻结后失败写不增审计'); eq((await this.detail(this.tokens.sup, 'box-d')).status, 'pending_review', '仍 pending_review');
      this.state.discD = r.json.discrepancyId; this.state.boxDAudit = after;
      return `单件 DAMAGED → box-d pending_review、差异 open；冻结后 6 类写命令均 409，审计仍 ${after}`;
    });

    await this.check('D08-isolation-receive', '一箱冻结不连坐：box-b 独立完成 12 件签收', async () => {
      eq((await this.detail(this.tokens.sup, 'box-d')).status, 'pending_review', '前置：D 冻结');
      const b = await this.detail(this.tokens.rec, 'box-b'); ok(b.status === 'sealed', '前置：B sealed');
      const before = (await this.audit(this.tokens.sup, 'box-b')).length; let last: any = null;
      for (const item of b.items) {
        const r = await this.http('POST', `/api/boxes/box-b/items/${item.id}/arrival`, { token: this.tokens.rec, body: { result: 'arrived_ok', requestId: this.rid('arr') } }); eq(r.status, 200, `B arrival ${item.id}`); last = r;
      }
      eq(last.json.boxStatus, 'received', 'B 最后一件后 received');
      const bAfter = await this.detail(this.tokens.sup, 'box-b'); eq(bAfter.status, 'received', 'B received'); eq(bAfter.counts.arrivedOk, 12, 'B arrivedOk=12'); eq(bAfter.counts.pending, 0, 'B pending=0');
      eq((await this.detail(this.tokens.sup, 'box-d')).status, 'pending_review', 'D 仍 pending_review（未连坐）'); eq((await this.audit(this.tokens.sup, 'box-b')).length, before + 12, 'B 审计 +12');
      this.state.boxBAuditFinal = before + 12;
      return 'D 待复核期间 B 完成 12 件到达一致→received（隔离成立）；B 审计 +12';
    });

    await this.check('D09-review-return', '主管退回补正 → returned，后续写操作 409', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-d')).length; const disc = this.state.discD; const reason = '破损须退回补正';
      const r = await this.http('POST', `/api/boxes/box-d/reviews/${disc}`, { token: this.tokens.sup, body: { decision: 'return', reason, requestId: this.rid('rev') } }); eq(r.status, 200, 'review return'); eq(r.json.boxStatus, 'returned', 'boxStatus'); eq(r.json.decision, 'return', 'decision'); eq(r.json.seq, before + 1, 'seq');
      const d = await this.detail(this.tokens.sup, 'box-d'); eq(d.status, 'returned', 'D returned'); eq(d.discrepancies[0].status, 'resolved', 'resolved'); eq(d.discrepancies[0].decision, 'return', 'decision'); eq(d.discrepancies[0].resolvedBy, 'sup-01', 'resolvedBy'); eq(d.discrepancies[0].reason, reason, 'reason');
      const events = await this.audit(this.tokens.sup, 'box-d'); eq(events.length, before + 1, '审计 +1'); eq(events[events.length - 1].type, 'review_decided', '类型'); eq(events[events.length - 1].data?.boxStatus, 'returned', 'data.boxStatus');
      this.expectError(await this.http('POST', '/api/boxes/box-d/items/item-d-03/arrival', { token: this.tokens.rec, body: { result: 'arrived_ok', requestId: this.rid('arr') } }), 409, 'INVALID_STATE');
      this.expectError(await this.http('POST', `/api/boxes/box-d/reviews/${disc}`, { token: this.tokens.sup, body: { decision: 'release', reason: '二次处置', requestId: this.rid('rev') } }), 409, 'INVALID_STATE');
      eq((await this.audit(this.tokens.sup, 'box-d')).length, before + 1, '后续失败不增审计'); this.state.boxDAuditFinal = before + 1;
      return 'return→returned、差异结案；后续 arrival/二次复核 409，审计不变';
    });

    await this.check('D10-audit-seq', '审计字段齐全、seq 连续、事件类型与 data 符合契约', async () => {
      const a = await this.audit(this.tokens.sup, 'box-a'); eq(a.length, 27, 'A 审计总数');
      const ids = new Set<string>(); for (let i = 0; i < a.length; i++) { const e = a[i]; eq(e.seq, i + 1, `A seq[${i}]`); eq(e.boxId, 'box-a', 'boxId'); ok(!ids.has(e.id), '事件 id 重复'); ids.add(e.id); hasKeys(e, ['id', 'boxId', 'seq', 'type', 'actorId', 'actorRole', 'at', 'requestId', 'data'], 'event'); ok(/^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/.test(e.requestId), 'requestId 格式'); ok(Number.isFinite(Date.parse(e.at)), 'at 可解析'); eq(typeof e.data, 'object', 'data 为对象'); ok(e.data !== null, 'data 非空'); }
      const count = (t: string) => a.filter((e: any) => e.type === t).length;
      eq(count('note_updated'), 1, 'note_updated'); eq(count('item_checked'), 13, 'item_checked'); eq(count('seal'), 1, 'seal'); eq(count('arrival_recorded'), 12, 'arrival_recorded');
      const sealEv = a.find((e: any) => e.type === 'seal'); eq(sealEv.seq, 15, 'seal seq'); eq(sealEv.requestId, this.state.R_seal, 'seal requestId'); eq(sealEv.actorId, 'esc-01', 'seal actor'); eq(sealEv.actorRole, 'escort', 'seal role'); eq(JSON.stringify(sealEv.data), JSON.stringify({ sealCode: 'SEAL-A-2026-0101', fromStatus: 'open', toStatus: 'sealed' }), 'seal data');
      const noteEv = a[0]; eq(noteEv.type, 'note_updated', 'A 首事件'); eq(noteEv.data?.note, '旧功能备注·甲壳箱须轻放', 'note data'); eq(noteEv.actorRole, 'supervisor', 'note role');
      const c = await this.audit(this.tokens.sup, 'box-c'); eq(c.length, 15, 'C 审计总数'); eq(c.filter((e: any) => e.type === 'review_decided').length, 1, 'C review 1'); eq(c.filter((e: any) => e.type === 'scan_checked').length, 1, 'C scan 1'); eq(c.filter((e: any) => e.type === 'item_checked').length, 12, 'C item_checked 12');
      const d = await this.audit(this.tokens.sup, 'box-d'); eq(d.length, 16, 'D 审计总数'); eq(d.filter((e: any) => e.type === 'review_decided').length, 1, 'D review 1'); eq(d.filter((e: any) => e.type === 'arrival_recorded').length, 1, 'D arrival 1'); eq(d[d.length - 1].type, 'review_decided', 'D 末事件');
      for (const e of [...c, ...d]) ok(Number.isFinite(Date.parse(e.at)) && new Date(e.at).getUTCFullYear() >= 2026, '审计时间应为真实服务端时间');
      return 'A=27（note1/item_checked13/seal1/arrival12），C=15，D=16；seq 1..n 连续、字段与 data 完整';
    });

    await this.check('D11-audit-immutable', '无修改/删除审计接口；越权与非法方法不改变历史', async () => {
      const before = JSON.stringify(await this.audit(this.tokens.sup, 'box-a'));
      const attempts: Array<[string, string, any?]> = [
        ['DELETE', '/api/boxes/box-a/audit', undefined], ['PUT', '/api/boxes/box-a/audit', { events: [] }], ['PATCH', '/api/boxes/box-a/audit', { events: [] }],
        ['POST', '/api/boxes/box-a/audit', { events: [] }], ['POST', '/api/audit', { events: [] }], ['POST', '/api/audit/events', { type: 'x' }], ['DELETE', '/api/audit/export.csv', undefined],
      ];
      for (const [method, path, body] of attempts) {
        const r = await this.http(method, path, { token: this.tokens.sup, body });
        ok(r.status === 404 || r.status === 405 || r.status === 401 || r.status === 403 || r.status === 400, `${method} ${path} 不应成功，实际 ${r.status}`);
      }
      eq(JSON.stringify(await this.audit(this.tokens.sup, 'box-a')), before, '审计历史被改变');
      this.state.auditASnapshot = before;
      return 'DELETE/PUT/PATCH/POST 审计路径均被拒绝（404/405/400/401/403），审计逐字节不变';
    });

    await this.check('D12-audit-csv', '审计 CSV 覆盖全部事件、按箱代码/seq 排序且仅主管可导', async () => {
      const totals: Record<string, number> = {}; let all = 0;
      for (const code of ['A', 'B', 'C', 'D', 'E', 'F']) { const ev = await this.audit(this.tokens.sup, 'box-' + code.toLowerCase()); totals[code] = ev.length; all += ev.length; }
      eq(totals.A, 27, 'A 事件数'); eq(totals.B, 27, 'B 事件数'); eq(totals.C, 15, 'C 事件数'); eq(totals.D, 16, 'D 事件数');
      const r = await this.http('GET', '/api/audit/export.csv', { token: this.tokens.sup }); eq(r.status, 200, 'GET audit export'); ok((r.headers.get('content-type') ?? '').includes('text/csv'), 'csv 类型');
      const rows = parseCsv(r.text); eq(rows.length, all + 1, '审计 CSV 行数 = 表头 + 全部事件'); eq(JSON.stringify(rows[0]), JSON.stringify(HEADER_AUDIT), '审计 CSV 表头');
      let prevCode = ''; let prevSeq = 0; const codesSeen: string[] = [];
      for (const row of rows.slice(1)) {
        eq(row.length, 10, '审计行列数'); const code = row[1]; const seq = Number(row[2]);
        if (code !== prevCode) { ok(code > prevCode, `箱顺序应按 A..F 递增：${prevCode} -> ${code}`); prevCode = code; prevSeq = 0; codesSeen.push(code); }
        eq(seq, prevSeq + 1, `${code} seq 顺序`); prevSeq = seq;
        ok(Number.isFinite(Date.parse(row[7])), 'at 可解析'); ok(row[3].length > 0 && row[4].length > 0, 'eventId/type 非空');
        const parsed = JSON.parse(row[9]); eq(typeof parsed, 'object', 'data 应为 JSON 对象');
      }
      eq(codesSeen.join(''), 'ABCD', '有事件的箱顺序');
      for (const token of [this.tokens.rec, this.tokens.esc, this.tokens.cur]) this.expectError(await this.http('GET', '/api/audit/export.csv', { token }), 403, 'FORBIDDEN');
      eq(parseCsv((await this.http('GET', '/api/audit/export.csv?tour=tour-lq-2026', { token: this.tokens.sup })).text).length, all + 1, 'tour 过滤命中'); eq(parseCsv((await this.http('GET', '/api/audit/export.csv?tour=nope', { token: this.tokens.sup })).text).length, 1, '未知 tour 仅表头');
      this.state.auditTotals = totals;
      return `审计 CSV ${all} 事件 + 表头；A..D 箱按 seq 连续、data 均可解析；非主管 403`;
    });

    await this.check('D13-replay-after-state', '状态已变后幂等重放仍返回首次回执且不增审计', async () => {
      const before = (await this.audit(this.tokens.sup, 'box-a')).length;
      const r = await this.http('POST', '/api/boxes/box-a/seal', { token: this.tokens.esc, body: { sealCode: this.state.sealACode, requestId: this.state.R_seal } }); eq(r.status, 200, 'replay after received'); eq(JSON.stringify(r.json), JSON.stringify(this.state.sealABody), '回执应与首次相同');
      const rb = await this.http('POST', '/api/boxes/box-b/unseal', { token: this.tokens.sup, body: { reason: this.state.unsealBReason, requestId: this.state.R_b_unseal } }); eq(rb.status, 200, 'unseal replay'); eq(JSON.stringify(rb.json), JSON.stringify(this.state.unsealBBody), 'unseal 回执一致');
      eq((await this.audit(this.tokens.sup, 'box-a')).length, before, '箱已 received 后重放不增审计'); eq((await this.audit(this.tokens.sup, 'box-b')).length, 27, 'B 审计仍 27');
      return 'A 已 received 后重放 seal、B 已重新封签后重放 unseal：均 200 且回执逐字段一致、审计不增';
    });

    await this.check('D14-audit-reload-no-add', '重复读取/刷新不增审计、顺序稳定', async () => {
      const before = JSON.stringify(await this.audit(this.tokens.sup, 'box-a'));
      for (let i = 0; i < 8; i++) { await this.detail(this.tokens.rec, 'box-a'); await this.http('GET', '/api/boxes', { token: this.tokens.sup }); await this.audit(this.tokens.rec, 'box-a'); }
      eq(JSON.stringify(await this.audit(this.tokens.sup, 'box-a')), before, '重复读取后审计内容改变'); eq(JSON.parse(before).length, 27, 'A 仍 27 条');
      return '8 轮 detail/boxes/audit 读取后审计逐字节不变（27 条）';
    });

    // ---------- 三视口 UI ----------
    await this.check('P01-first-interactive', 'Chromium 预热后登录到主界面可交互 <= 2500ms', async () => {
      ok(this.browser, '浏览器不可用'); ok(!this.legacyUi || true, '');
      const ctx = await this.browser!.newContext({ viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
      try {
        await page.goto(this.webBase + '/', { waitUntil: 'domcontentloaded' }); await page.getByLabel('账号').waitFor({ timeout: 15000 });
        await page.goto(this.webBase + '/', { waitUntil: 'domcontentloaded' });
        const t0 = performance.now();
        await page.getByLabel('账号').fill('sup-01'); await page.getByLabel('密码').fill('lihe-sup-2026'); await page.getByRole('button', { name: '登录' }).click();
        await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]', { timeout: 15000 });
        const elapsed = Math.round(performance.now() - t0); this.state.firstInteractiveMs = elapsed;
        ok(elapsed <= 2500, `首屏可交互 ${elapsed}ms 超过 2500ms`);
        return `预热后登录→app-shell[data-ready] 实测 ${elapsed}ms（阈值 2500ms）`;
      } finally { await ctx.close(); }
    });

    await this.check('C03-ui-desktop', '主管桌面 1440：筛选/列表/明细/审计/导出齐全，无横溢，控件>=44', async () => {
      if (this.legacyUi) throw new Error('旧版 starter 无三端工作台'); ok(this.browser, '浏览器不可用');
      const ctx = await this.browser!.newContext({ viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
      try {
        await this.uiLogin(page, 'sup-01', 'lihe-sup-2026');
        eq(await page.getAttribute('[data-testid="app-shell"]', 'data-role'), 'supervisor', 'data-role');
        const info = await this.layoutInfo(page); ok(info.sw <= info.iw + 1, `横向溢出 scrollWidth=${info.sw} innerWidth=${info.iw}`); ok(info.small.length === 0, '触控目标 <44：' + JSON.stringify(info.small.slice(0, 5)));
        for (const label of ['展览', '状态', '关键字']) ok(await page.getByLabel(label).isVisible(), `缺少筛选控件 ${label}`);
        ok(await page.getByRole('button', { name: '查询' }).isVisible(), '缺少查询按钮');
        for (const c of BOX_CODES) ok(await page.getByTestId('box-' + c).isVisible(), `缺少箱 ${c}`);
        await this.openBoxUi(page, 'A');
        ok((await page.getByTestId('detail-title').textContent() ?? '').includes('A箱'), '明细标题应为 A箱');
        eq(await page.locator('[data-testid="item-list"] > li').count(), 12, '明细件数');
        ok((await page.getByTestId('status-badge').textContent() ?? '').trim().length > 0, '状态徽标应有文字');
        ok(await page.getByTestId('audit-list').isVisible(), '缺少审计列表'); ok(await page.getByRole('button', { name: '导出 CSV', exact: true }).isVisible(), '缺少导出 CSV'); ok(await page.getByRole('button', { name: '导出审计 CSV', exact: true }).isVisible(), '缺少导出审计 CSV');
        return `1440 无溢出、控件 0 个 <44、6 箱/12 件/审计/导出可见（body 宽=${info.iw}）`;
      } finally { await ctx.close(); }
    });

    await this.check('C04-ui-tablet-768', '押运员平板 768×1024：无横溢、控件>=44、12 件核对与封签入口', async () => {
      if (this.legacyUi) throw new Error('旧版 starter 无三端工作台'); ok(this.browser, '浏览器不可用');
      const ctx = await this.browser!.newContext({ viewport: { width: 768, height: 1024 } }); const page = await ctx.newPage();
      try {
        await this.uiLogin(page, 'esc-01', 'lihe-esc-2026'); eq(await page.getAttribute('[data-testid="app-shell"]', 'data-role'), 'escort', 'data-role');
        await this.openBoxUi(page, 'F');
        const info = await this.layoutInfo(page); ok(info.sw <= info.iw + 1, `横向溢出 ${info.sw} > ${info.iw}`); ok(info.small.length === 0, '触控目标 <44：' + JSON.stringify(info.small.slice(0, 5)));
        eq(await page.locator('label[for^="check-"]').count(), 12, '核对复选框 label 数'); eq(await page.locator('[data-testid="item-list"] > li').count(), 12, '明细件数');
        ok(await page.getByTestId('seal-code').isVisible(), '缺少封签码输入'); ok(await page.getByRole('button', { name: '封签提交' }).isVisible(), '缺少封签提交');
        eq(await page.locator('button[aria-label^="标为异常"]').count(), 12, '异常按钮数');
        return `768 视口无溢出、控件 0 个 <44、12 个核对/异常入口与封签输入可见`;
      } finally { await ctx.close(); }
    });

    await this.check('C05-ui-tablet-functional', '押运员在 768 平板通过界面核对 12 件并封签成功', async () => {
      if (this.legacyUi) throw new Error('旧版 starter 无三端工作台'); ok(this.browser, '浏览器不可用');
      const ctx = await this.browser!.newContext({ viewport: { width: 768, height: 1024 } }); const page = await ctx.newPage();
      try {
        await this.uiLogin(page, 'esc-01', 'lihe-esc-2026'); await this.openBoxUi(page, 'E');
        const items = await page.locator('[data-testid="item-list"] > li').evaluateAll((els) => els.map((el) => el.querySelector('strong')?.textContent?.trim() ?? ''));
        eq(items.length, 12, '界面 12 件');
        for (const code of items) {
          const itemId = 'item-e-' + code.split('-')[2];
          const [resp] = await Promise.all([
            page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/api/boxes/box-e/check'), { timeout: 12000 }),
            page.locator(`label[for="check-${itemId}"]`).click(),
          ]);
          eq(resp.status(), 200, `界面核对 ${code}`);
          await page.waitForFunction((id) => (document.querySelector('#check-' + id) as HTMLInputElement | null)?.checked === true, itemId, { timeout: 8000 });
          await page.waitForTimeout(70);
        }
        await page.getByTestId('seal-code').fill('SEAL-E-2026-0201');
        await page.getByRole('button', { name: '封签提交' }).click();
        await page.waitForFunction(() => (document.querySelector('[data-testid="toast"]')?.textContent ?? '').includes('封签成功'), null, { timeout: 10000 });
        await page.waitForFunction(() => (document.querySelector('[data-testid="status-badge"]')?.textContent ?? '').includes('已封'), null, { timeout: 8000 });
        const sealInfo = (await page.getByTestId('seal-info').textContent()) ?? ''; ok(sealInfo.includes('SEAL-E-2026-0201'), '封签信息未显示新签码');
        return '768 界面逐件勾选 12 件（12×200）并封签成功：toast=封签成功、状态=已封、显示 SEAL-E-2026-0201';
      } finally { await ctx.close(); }
    });

    await this.check('C06-ui-tablet-1024', '押运员平板 1024×768：无横溢、控件>=44、已封箱状态可见', async () => {
      if (this.legacyUi) throw new Error('旧版 starter 无三端工作台'); ok(this.browser, '浏览器不可用');
      const ctx = await this.browser!.newContext({ viewport: { width: 1024, height: 768 } }); const page = await ctx.newPage();
      try {
        await this.uiLogin(page, 'esc-01', 'lihe-esc-2026'); await this.openBoxUi(page, 'E');
        const info = await this.layoutInfo(page); ok(info.sw <= info.iw + 1, `横向溢出 ${info.sw} > ${info.iw}`); ok(info.small.length === 0, '触控目标 <44：' + JSON.stringify(info.small.slice(0, 5)));
        ok(((await page.getByTestId('status-badge').textContent()) ?? '').includes('已封'), '已封状态未显示'); ok(((await page.getByTestId('seal-info').textContent()) ?? '').includes('SEAL-E-2026-0201'), '封签信息缺失');
        eq(await page.locator('[data-testid="item-list"] > li').count(), 12, '明细件数'); eq(await page.getByTestId('seal-code').count(), 0, '已封箱不应再显示封签输入');
        return '1024×768 无溢出、控件 0 个 <44、已封徽标/签码/12 件可见，封签入口已锁定';
      } finally { await ctx.close(); }
    });

    for (const [id, w, h] of [['C07-ui-phone-360', 360, 740], ['C08-ui-phone-390', 390, 844], ['C09-ui-phone-430', 430, 932]] as const) {
      await this.check(id, `接收员手机 ${w}×${h}：无横溢、控件>=44、扫码与逐件到达/差异入口可见`, async () => {
        if (this.legacyUi) throw new Error('旧版 starter 无三端工作台'); ok(this.browser, '浏览器不可用');
        const ctx = await this.browser!.newContext({ viewport: { width: w, height: h } }); const page = await ctx.newPage();
        try {
          await this.uiLogin(page, 'rec-01', 'lihe-rec-2026'); eq(await page.getAttribute('[data-testid="app-shell"]', 'data-role'), 'receiver', 'data-role');
          await this.openBoxUi(page, 'E');
          const info = await this.layoutInfo(page); ok(info.sw <= info.iw + 1, `横向溢出 ${info.sw} > ${info.iw}`); ok(info.small.length === 0, '触控目标 <44：' + JSON.stringify(info.small.slice(0, 6)));
          eq(await page.locator('[data-testid="item-list"] > li').count(), 12, '明细件数');
          ok(await page.getByTestId('scan-code').isVisible(), '缺少扫描封签码输入'); ok(await page.getByRole('button', { name: '核对封签' }).isVisible(), '缺少核对封签按钮');
          eq(await page.locator('button[aria-label^="到达一致"]').count(), 12, '到达一致按钮数'); eq(await page.locator('button[aria-label^="标为差异"]').count(), 12, '标为差异按钮数');
          ok(await page.getByLabel('差异代码').isVisible(), '缺少差异代码选择'); ok(await page.getByTestId('arrival-note').isVisible(), '缺少差异说明输入');
          return `${w} 视口无溢出、控件 0 个 <44、12 件与扫码/到达/差异控件可见`;
        } finally { await ctx.close(); }
      });
    }

    await this.check('C10-ui-phone-flow', '接收员手机 390：扫码一致 → 到达一致 → 标差异冻结整箱', async () => {
      if (this.legacyUi) throw new Error('旧版 starter 无三端工作台'); ok(this.browser, '浏览器不可用');
      const ctx = await this.browser!.newContext({ viewport: { width: 390, height: 844 } }); const page = await ctx.newPage();
      try {
        await this.uiLogin(page, 'rec-01', 'lihe-rec-2026'); await this.openBoxUi(page, 'E');
        await page.getByTestId('scan-code').fill('SEAL-E-2026-0201'); await page.getByRole('button', { name: '核对封签' }).click();
        await page.waitForFunction(() => (document.querySelector('[data-testid="toast"]')?.textContent ?? '').includes('封签一致'), null, { timeout: 10000 });
        await page.getByRole('button', { name: '到达一致 LQ-E-01' }).click();
        await page.waitForFunction(() => (document.querySelector('[data-testid="toast"]')?.textContent ?? '').includes('到达一致'), null, { timeout: 10000 });
        await page.waitForFunction(() => { const li = [...document.querySelectorAll('[data-testid="item-list"] > li')].find((el) => (el.textContent ?? '').includes('LQ-E-01')); return !!li && (li.textContent ?? '').includes('到达：到达一致'); }, null, { timeout: 8000 });
        await page.getByTestId('reason-code').selectOption({ label: '破损' }); await page.getByTestId('arrival-note').fill('外壳开裂');
        await page.getByRole('button', { name: '标为差异 LQ-E-02' }).click();
        await page.waitForFunction(() => (document.querySelector('[data-testid="status-badge"]')?.textContent ?? '').includes('待复核'), null, { timeout: 10000 });
        ok(((await page.getByTestId('toast').textContent()) ?? '').includes('待复核'), 'toast 应提示待复核');
        ok(await page.getByText('整箱已冻结待复核').isVisible(), '冻结提示不可见');
        const card2 = await page.locator('[data-testid="item-list"] > li').filter({ hasText: 'LQ-E-02' }).first().textContent(); ok((card2 ?? '').includes('破损') && (card2 ?? '').includes('差异'), '差异件应显示原因与差异状态');
        eq(await page.locator('button[aria-label^="标为差异"]').count(), 0, '冻结后不应再可标差异');
        return '390：扫码一致 toast、LQ-E-01 到达一致、LQ-E-02 破损差异 → 状态待复核并出现冻结提示';
      } finally { await ctx.close(); }
    });

    await this.check('C11-ui-review', '主管桌面 1440 并排复核三块信息，放行签收成功', async () => {
      if (this.legacyUi) throw new Error('旧版 starter 无三端工作台'); ok(this.browser, '浏览器不可用');
      const ctx = await this.browser!.newContext({ viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
      try {
        await this.uiLogin(page, 'sup-01', 'lihe-sup-2026'); await this.openBoxUi(page, 'E');
        await page.getByTestId('review-panel').waitFor({ timeout: 8000 });
        const packing = (await page.getByTestId('review-packing').textContent()) ?? ''; const seal = (await page.getByTestId('review-seal').textContent()) ?? ''; const arrival = (await page.getByTestId('review-arrival').textContent()) ?? '';
        ok(packing.includes('装箱核对'), '缺少装箱核对'); ok(seal.includes('封签') && seal.includes('SEAL-E-2026-0201'), '缺少封签信息'); ok(arrival.includes('到达差异') && arrival.includes('破损') && arrival.includes('rec-01'), '到达差异应显示差异码与登记账号');
        const cols = await page.evaluate(() => { const el = document.querySelector('[data-testid="review-panel"] .review-grid'); return el ? getComputedStyle(el).gridTemplateColumns.split(' ').filter((x) => x.length > 0).length : 0; }); eq(cols, 3, 'review-grid 列数');
        const info = await this.layoutInfo(page); ok(info.sw <= info.iw + 1, '复核面板横向溢出');
        await page.getByTestId('review-reason').fill('封签完好，破损已记录，放行'); await page.getByRole('button', { name: '放行签收' }).click();
        await page.waitForFunction(() => (document.querySelector('[data-testid="toast"]')?.textContent ?? '').includes('已放行签收'), null, { timeout: 10000 });
        await page.waitForFunction(() => (document.querySelector('[data-testid="status-badge"]')?.textContent ?? '').includes('已签收'), null, { timeout: 8000 });
        eq(await page.getByTestId('review-panel').count(), 0, '复核完成后复核面板应消失');
        return '1440 复核面板三列并排（装箱核对/封签/到达差异 含破损、rec-01）；填写理由放行 → 已签收';
      } finally { await ctx.close(); }
    });

    await this.check('C12-ui-a11y', '可访问性：label/aria-live/焦点可见/键盘可操作/状态含文字', async () => {
      if (this.legacyUi) throw new Error('旧版 starter 无三端工作台'); ok(this.browser, '浏览器不可用');
      const ctx = await this.browser!.newContext({ viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
      try {
        await this.uiLogin(page, 'sup-01', 'lihe-sup-2026'); await this.openBoxUi(page, 'F');
        const unlabeled = await page.evaluate(() => [...document.querySelectorAll('input:not([type=hidden]), select, textarea')].filter((el) => (el as HTMLElement).offsetParent !== null && ((el as HTMLInputElement).labels?.length ?? 0) === 0 && !el.getAttribute('aria-label')).map((el) => el.id || el.tagName));
        eq(unlabeled.length, 0, '存在无 label/aria-label 的可见控件：' + unlabeled.join(','));
        eq(await page.getByTestId('toast').getAttribute('aria-live'), 'polite', 'toast aria-live');
        ok(((await page.getByTestId('status-badge').textContent()) ?? '').trim().length > 0, '状态徽标应含文字（不只靠颜色）');
        let outlineOk = false; let focusedTag = '';
        await page.locator('body').click({ position: { x: 2, y: 2 } });
        for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); const info = await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; if (!el) return null; const s = getComputedStyle(el); const w = parseFloat(s.outlineWidth || '0'); return { tag: el.tagName, outlineStyle: s.outlineStyle, outlineWidth: w, boxShadow: s.boxShadow }; }); if (info && ['BUTTON', 'INPUT', 'SELECT', 'A'].includes(info.tag)) { focusedTag = info.tag; outlineOk = (info.outlineStyle !== 'none' && info.outlineWidth > 0) || (info.boxShadow !== 'none' && info.boxShadow !== ''); break; } }
        ok(outlineOk, `键盘焦点轮廓不可见（最后焦点 ${focusedTag}）`);
        await page.getByTestId('box-F').focus(); await page.keyboard.press('Enter'); await page.waitForFunction(() => (document.querySelector('[data-testid="detail-title"]')?.textContent ?? '').includes('F箱'), null, { timeout: 8000 });
        return `可见控件均有 label、toast aria-live=polite、状态徽标含中文、Tab 焦点有可见轮廓、Enter 可打开箱 F`;
      } finally { await ctx.close(); }
    });

    await this.check('C13-ui-legacy-filter-note', '界面旧功能：筛选生效、备注保存且刷新后保留', async () => {
      if (this.legacyUi) throw new Error('旧版 starter 无三端工作台'); ok(this.browser, '浏览器不可用');
      const ctx = await this.browser!.newContext({ viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
      try {
        await this.uiLogin(page, 'sup-01', 'lihe-sup-2026');
        await page.getByLabel('状态').selectOption('open'); await page.getByRole('button', { name: '查询' }).click();
        await page.waitForFunction(() => document.querySelectorAll('.box-list > li').length === 1 && !!document.querySelector('[data-testid="box-F"]'), null, { timeout: 8000 });
        await page.getByLabel('状态').selectOption(''); await page.getByLabel('关键字').fill('羽纹'); await page.getByRole('button', { name: '查询' }).click();
        await page.waitForFunction(() => document.querySelectorAll('.box-list > li').length === 1 && !!document.querySelector('[data-testid="box-B"]'), null, { timeout: 8000 });
        await page.getByLabel('关键字').fill(''); await page.getByRole('button', { name: '查询' }).click();
        await page.waitForFunction(() => document.querySelectorAll('.box-list > li').length === 6, null, { timeout: 8000 });
        await this.openBoxUi(page, 'F'); await page.getByTestId('note-input').fill('UI备注：F箱轻拿轻放'); await page.getByRole('button', { name: '保存备注' }).click();
        await page.waitForFunction(() => (document.querySelector('[data-testid="toast"]')?.textContent ?? '').includes('备注已保存'), null, { timeout: 10000 });
        await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]', { timeout: 15000 }); await this.openBoxUi(page, 'F');
        eq(await page.getByTestId('note-input').inputValue(), 'UI备注：F箱轻拿轻放', '刷新后备注输入值'); ok(((await page.locator('[data-testid="box-detail"]').textContent()) ?? '').includes('UI备注：F箱轻拿轻放'), '刷新后备注未显示');
        return '状态=待封→仅 F、关键字=羽纹→仅 B、清除→6 箱；备注保存后整页刷新仍保留';
      } finally { await ctx.close(); }
    });

    await this.check('C14-ui-legacy-export', '界面导出完整 72 行 CSV（下载文件实测）', async () => {
      if (this.legacyUi) throw new Error('旧版 starter 无三端工作台'); ok(this.browser, '浏览器不可用');
      const ctx = await this.browser!.newContext({ viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
      try {
        await this.uiLogin(page, 'sup-01', 'lihe-sup-2026');
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByRole('button', { name: '导出 CSV', exact: true }).click()]);
        const path = await download.path(); ok(path, '下载路径为空');
        const text = readFileSync(path, 'utf8'); const rows = parseCsv(text); eq(rows.length, 73, '下载 CSV 行数'); eq(JSON.stringify(rows[0]), JSON.stringify(HEADER_ITEMS), '下载 CSV 表头'); eq(rows[72][5], 'LQ-F-12', '末行件码');
        return `浏览器下载 ${download.suggestedFilename()}：73 行（表头 + 72 件），列头与末行正确`;
      } finally { await ctx.close(); }
    });

    // ---------- 压测（可选，仅 --soak-seconds > 0） ----------
    if (this.soakSeconds > 0) {
      await this.check('P02-soak', `30 并发读写 ${this.soakSeconds}s：无 5xx/非 200，P95 <= 1200ms`, async () => {
        ok(this.state.R_seal && this.state.sealACode, '缺少可重放的封签请求');
        const sup = await this.loginRaw('sup-01', 'lihe-sup-2026'); const esc = await this.loginRaw('esc-01', 'lihe-esc-2026');
        ok(sup.status === 200 && esc.status === 200, '压测登录失败');
        const result = await runSoak({ apiBase: this.apiBase, seconds: this.soakSeconds, concurrency: 30, supToken: sup.json.token, escToken: esc.json.token, replayBody: { sealCode: this.state.sealACode, requestId: this.state.R_seal } });
        this.state.soak = result;
        ok(result.status5xx === 0, `出现 5xx：${JSON.stringify(result.statusCounts)}，样例 ${result.sampleErrors.join(' | ')}`); ok(result.nonOk === 0, `非 200 请求 ${result.nonOk} 个：${result.sampleErrors.join(' | ')}`); ok(result.p95Ms <= 1200, `P95=${result.p95Ms}ms 超过 1200ms`);
        return `requests=${result.requests} rps=${result.rps} 5xx=0 非200=0 p50=${result.p50Ms}ms p95=${result.p95Ms}ms p99=${result.p99Ms}ms max=${result.maxMs}ms`;
      });
    }
  }

  // ===================== 门禁子集（用于 8 变异反例） =====================
  async runGate(): Promise<void> {
    await this.bootstrapTokens();
    await this.check('G1-authz', '接收员直接调用复核接口应 403', async () => {
      await this.checkAllItems('box-a'); const seal = await this.http('POST', '/api/boxes/box-a/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-G-2026-0001', requestId: this.rid('gseal') } }); eq(seal.status, 200, 'seal');
      const scan = await this.http('POST', '/api/boxes/box-a/scan', { token: this.tokens.rec, body: { scanCode: 'SEAL-G-WRONG-0001', requestId: this.rid('gscan') } }); eq(scan.status, 200, 'scan mismatch'); eq(scan.json.status, 'pending_review', 'pending_review');
      const review = await this.http('POST', `/api/boxes/box-a/reviews/${scan.json.discrepancyId}`, { token: this.tokens.rec, body: { decision: 'release', reason: '越权复核', requestId: this.rid('grev') } });
      this.expectError(review, 403, 'FORBIDDEN'); return 'receiver 复核 403（服务端而非按钮隐藏）';
    });
    await this.check('G2-idempotent', '同 requestId 重试必须原样重放且审计不增', async () => {
      await this.checkAllItems('box-b'); const body = { sealCode: 'SEAL-G-2026-0101', requestId: 'gate-b-seal-request-1' };
      const first = await this.http('POST', '/api/boxes/box-b/seal', { token: this.tokens.esc, body }); eq(first.status, 200, 'first seal');
      const before = (await this.audit(this.tokens.sup, 'box-b')).length;
      const second = await this.http('POST', '/api/boxes/box-b/seal', { token: this.tokens.esc, body }); eq(second.status, 200, `retry -> ${second.status}`); eq(JSON.stringify(second.json), JSON.stringify(first.json), '重试回执应相同');
      eq((await this.audit(this.tokens.sup, 'box-b')).length, before, '重试不应增审计'); return '重试 200 且回执一致、审计不增';
    });
    await this.check('G3-checklist', '未逐件核对时封签必须 409 CHECKLIST_INCOMPLETE', async () => {
      const r = await this.http('POST', '/api/boxes/box-c/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-G-2026-0201', requestId: this.rid('gseal'), items: ['item-c-01'], checkedItems: ['item-c-01'] } });
      this.expectError(r, 409, 'CHECKLIST_INCOMPLETE'); eq((await this.detail(this.tokens.sup, 'box-c')).status, 'open', '仍 open'); return '0 件核对封签 409 CHECKLIST_INCOMPLETE（伪造 items 无效）';
    });
    await this.check('G4-server-time', '封签时间取服务端时钟，伪造 sealedAt 无效', async () => {
      await this.checkAllItems('box-d'); const r = await this.http('POST', '/api/boxes/box-d/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-G-2026-0301', requestId: this.rid('gseal'), sealedAt: '2000-01-01T00:00:00.000Z' } }); eq(r.status, 200, 'seal');
      ok(Math.abs(Date.now() - Date.parse(r.json.at)) < 90000, `回执 at 不是服务端当前时间：${r.json.at}`);
      const events = await this.audit(this.tokens.sup, 'box-d'); const ev = events[events.length - 1]; eq(ev.type, 'seal', 'event'); eq(ev.at, r.json.at, 'audit at'); ok(Date.parse(ev.at) > Date.parse('2020-01-01T00:00:00.000Z'), '审计沿用客户端时间'); return `at=${r.json.at}（服务端时钟）`;
    });
    await this.check('G5-phone-diff-visible', '390 手机视口「标为差异」按钮必须可见可点', async () => {
      ok(this.browser, '浏览器不可用'); const ctx = await this.browser!.newContext({ viewport: { width: 390, height: 844 } }); const page = await ctx.newPage();
      try {
        await this.uiLogin(page, 'rec-01', 'lihe-rec-2026'); await this.openBoxUi(page, 'D');
        const btn = page.getByRole('button', { name: '标为差异 LQ-D-01' }); ok(await btn.isVisible(), '差异按钮在 390 视口不可见'); const box = await btn.boundingBox(); ok(box && box.width > 0 && box.height > 0, '差异按钮无尺寸');
        ok(await page.getByTestId('reason-code').isVisible(), '差异代码选择不可见');
        return '390 视口：标为差异按钮与差异代码选择可见且有尺寸';
      } finally { await ctx.close(); }
    });
    await this.check('G6-locked-after-seal', '封签后仍调用 check 必须 409', async () => {
      const r = await this.http('POST', '/api/boxes/box-d/check', { token: this.tokens.esc, body: { itemId: 'item-d-01', checked: false, requestId: this.rid('gchk') } }); this.expectError(r, 409, 'INVALID_STATE'); return '已封箱 check 409 INVALID_STATE';
    });
    await this.check('G7-no-premature-receive', '11 件到达一致时箱仍为 sealed（不得漏算 pending 件）', async () => {
      await this.checkAllItems('box-e'); const seal = await this.http('POST', '/api/boxes/box-e/seal', { token: this.tokens.esc, body: { sealCode: 'SEAL-G-2026-0401', requestId: this.rid('gseal') } }); eq(seal.status, 200, 'seal');
      const box = await this.detail(this.tokens.rec, 'box-e');
      for (const item of box.items.slice(0, 11)) { const r = await this.http('POST', `/api/boxes/box-e/items/${item.id}/arrival`, { token: this.tokens.rec, body: { result: 'arrived_ok', requestId: this.rid('garr') } }); eq(r.status, 200, 'arrival'); eq(r.json.boxStatus, 'sealed', '前 11 件阶段 boxStatus 必须 sealed'); }
      const e = await this.detail(this.tokens.sup, 'box-e'); eq(e.status, 'sealed', `11 件后箱状态为 ${e.status}，应为 sealed`); eq(e.counts.pending, 1, 'pending 应仍为 1'); return '11 件后仍 sealed/pending=1';
    });
    await this.check('G8-audit-append', '第 12 件到达后签收，审计必须保留 seal 等历史事件', async () => {
      const box = await this.detail(this.tokens.rec, 'box-e'); const last = box.items.find((i: any) => i.arrival.status === 'pending'); ok(last, '应剩 1 件 pending');
      const r = await this.http('POST', `/api/boxes/box-e/items/${last.id}/arrival`, { token: this.tokens.rec, body: { result: 'arrived_ok', requestId: this.rid('garr') } }); eq(r.status, 200, '12th arrival'); eq(r.json.boxStatus, 'received', '应为 received');
      const events = await this.audit(this.tokens.sup, 'box-e'); ok(events.some((e: any) => e.type === 'seal'), '签收后审计丢失 seal 事件'); ok(events.filter((e: any) => e.type === 'arrival_recorded').length === 12, '到达事件数应为 12'); ok(events.length >= 25, `审计总数仅 ${events.length}，历史疑似被清空`);
      const csv = parseCsv((await this.http('GET', '/api/audit/export.csv', { token: this.tokens.sup })).text); ok(csv.slice(1).some((row) => row[1] === 'E' && row[4] === 'seal'), '审计导出缺少 E 箱 seal 事件'); return `签收后 E 箱审计 ${events.length} 条仍含 seal 与 12 条到达事件，导出完整`;
    });
  }

  // ===================== UI 工具 =====================
  async uiLogin(page: Page, username: string, password: string): Promise<void> {
    await page.goto(this.webBase + '/', { waitUntil: 'domcontentloaded' });
    await page.getByLabel('账号').fill(username); await page.getByLabel('密码').fill(password); await page.getByRole('button', { name: '登录' }).click();
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15000 });
    const mode = await page.getAttribute('[data-testid="app-shell"]', 'data-mode');
    if (mode === 'legacy') { this.legacyUi = true; throw new Error('旧版 starter：无应用壳数据就绪标记/三端工作台（有意未实现）'); }
    await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]', { timeout: 15000 });
  }

  async openBoxUi(page: Page, code: string): Promise<void> {
    await page.getByTestId('box-' + code).click();
    await page.waitForFunction((c) => (document.querySelector('[data-testid="detail-title"]')?.textContent ?? '').includes(c + '箱'), code, { timeout: 8000 });
    await sleep(60);
  }

  async layoutInfo(page: Page): Promise<{ iw: number; sw: number; small: Array<{ tag: string; name: string; w: number; h: number }> }> {
    return page.evaluate(() => {
      const iw = window.innerWidth; const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
      const small: Array<{ tag: string; name: string; w: number; h: number }> = [];
      for (const el of [...document.querySelectorAll('button, input, select, textarea, a[href]')] as HTMLElement[]) {
        const style = getComputedStyle(el); const rect = el.getBoundingClientRect();
        if (el.offsetParent === null || style.visibility === 'hidden' || style.display === 'none' || rect.width === 0 || rect.height === 0) continue;
        if (rect.width < 44 || rect.height < 44) small.push({ tag: el.tagName, name: (el.getAttribute('aria-label') ?? el.textContent ?? el.id ?? '').replace(/\s+/g, ' ').trim().slice(0, 24), w: Math.round(rect.width), h: Math.round(rect.height) });
      }
      return { iw, sw, small };
    });
  }
}
