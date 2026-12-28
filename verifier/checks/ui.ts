// Gold UI checks (Playwright, black-box) against ACCEPTANCE.md section 4 anchors & copy.
import type { Browser, Page } from 'playwright-core';
import type { CheckSpec } from '../lib/core';
import { assert, csvRows, poll } from '../lib/core';
import { createHttpCtx, getBox, getAudit, checkAll, sealBox, eventsOfType, itemIdFor, itemCodeFor, BOX_IDS, expectErr, type HttpCtx } from '../lib/http';

const GROUP = 'ui';
const TITLES: Record<string, string> = { A: '甲壳与矿晶', B: '羽纹与鸟巢', C: '苔藓与蕨叶', D: '昆虫与琥珀', E: '岩芯与化石', F: '种子与果实' };
const HEADER_HANDOVER = ['tour', 'boxCode', 'boxTitle', 'boxStatus', 'itemId', 'itemCode', 'itemName', 'checked', 'anomaly', 'arrival', 'reasonCode', 'sealCode', 'note'];
const HEADER_AUDIT = ['tour', 'boxCode', 'seq', 'eventId', 'type', 'actorId', 'actorRole', 'at', 'requestId', 'data'];

export function buildUiChecks(apiUrl: string, webUrl: string, browser: Browser): { ctx: HttpCtx; specs: CheckSpec[] } {
  const ctx = createHttpCtx(apiUrl); const api = ctx.api; const specs: CheckSpec[] = [];
  const add = (id: string, name: string, fn: () => Promise<string | void>, gate = false) => specs.push({ id, group: GROUP, name, gate, fn });

  const newPage = async (viewport: { width: number; height: number }) => {
    const context = await browser.newContext({ viewport, acceptDownloads: true });
    const page = await context.newPage(); page.setDefaultTimeout(4500);
    return { context, page };
  };
  const loginUi = async (page: Page, user: string, pass: string, role: string) => {
    await page.goto(webUrl, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('账号').fill(user); await page.getByLabel('密码').fill(pass);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]', { timeout: 7000 });
    const gotRole = await page.locator('[data-testid="app-shell"]').getAttribute('data-role');
    assert(gotRole === role, 'app-shell data-role expected ' + role + ', got ' + gotRole);
  };
  const waitUi = async (page: Page, fn: () => boolean, label: string, timeout = 5000) => {
    try { await page.waitForFunction(fn, undefined, { timeout }); } catch { throw new Error('UI wait failed: ' + label); }
  };
  const badgeText = async (page: Page) => ((await page.locator('[data-testid="status-badge"]').first().innerText().catch(() => '')) || '').trim();
  const selectBox = async (page: Page, boxId: string, firstItemId: string, timeout = 5000) => {
    await page.locator('[data-testid="box-' + boxId.slice(-1).toUpperCase() + '"]').click();
    await page.waitForSelector('[data-testid="box-detail"]', { timeout });
    await page.waitForFunction((iid) => !!document.querySelector('[data-testid="box-detail"] [data-testid="' + iid + '"]'), firstItemId, { timeout });
  };
  const checkOverflow = async (page: Page, label: string) => {
    const dims = await page.evaluate(() => ({ iw: window.innerWidth, sw: Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0) }));
    assert(dims.sw <= dims.iw, label + ': horizontal overflow scrollWidth=' + dims.sw + ' > innerWidth=' + dims.iw);
    return dims;
  };
  const checkTouchTargets = async (page: Page, label: string) => {
    const res: any = await page.evaluate(() => {
      const sel = 'button,input:not([type="hidden"]),select,textarea';
      const els = [...document.querySelectorAll(sel)] as HTMLElement[]; let visible = 0; const bad: any[] = []; let minW = 1e9, minH = 1e9;
      for (const el of els) {
        const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || el.getClientRects().length === 0) continue; visible++;
        const r = el.getBoundingClientRect(); minW = Math.min(minW, r.width); minH = Math.min(minH, r.height);
        if (r.width < 43.5 || r.height < 43.5) bad.push({ tag: el.tagName, type: (el as HTMLInputElement).type || '', id: el.getAttribute('data-testid') || el.id || '', text: ((el.textContent || el.getAttribute('aria-label') || '') as string).trim().replace(/\s+/g, ' ').slice(0, 18), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 });
      }
      return { visible, bad, minW: Math.round(minW * 10) / 10, minH: Math.round(minH * 10) / 10 };
    });
    assert(res.visible >= 2, label + ': too few visible interactive controls: ' + res.visible);
    assert(res.bad.length === 0, label + ': visible controls smaller than 44×44 CSS px: ' + JSON.stringify(res.bad.slice(0, 8)));
    return res;
  };
  const checkFocusVisible = async (page: Page, label: string) => {
    await page.evaluate(() => { const a = document.activeElement as HTMLElement | null; if (a && typeof a.blur === 'function') a.blur(); });
    for (let i = 0; i < 28; i++) {
      await page.keyboard.press('Tab');
      const info: any = await page.evaluate(() => { const e = document.activeElement as HTMLElement | null; if (!e || e === document.body) return null; const cs = getComputedStyle(e); return { tag: e.tagName, name: (e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 22), outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, outlineColor: cs.outlineColor }; });
      if (info && info.outlineStyle && info.outlineStyle !== 'none' && parseFloat(info.outlineWidth) >= 2 && !['rgba(0, 0, 0, 0)', 'transparent'].includes(info.outlineColor)) return info;
    }
    const rule: any = await page.evaluate(() => {
      const out: string[] = []; const walk = (rules: CSSRuleList | undefined) => { if (!rules) return; for (const r of [...rules] as any[]) { if (r.selectorText && r.selectorText.includes(':focus-visible') && /outline/.test(r.style?.cssText || '') && r.style?.outlineStyle !== 'none') out.push(r.cssText); if (r.cssRules) walk(r.cssRules); } };
      for (const s of [...document.styleSheets] as CSSStyleSheet[]) { try { walk(s.cssRules); } catch { /* ignore cross-origin */ } }
      return out.slice(0, 3);
    });
    assert(Array.isArray(rule) && rule.length > 0, label + ': no :focus-visible outline observed after Tab and no stylesheet rule defining it');
    return { cssRule: rule[0] };
  };
  const checkToastAria = async (page: Page, label: string) => {
    const info: any = await page.evaluate(() => { const e = document.querySelector('[data-testid="toast"]'); if (!e) return null; return { ariaLive: e.getAttribute('aria-live'), role: e.getAttribute('role') }; });
    assert(info, label + ': [data-testid=toast] must exist');
    assert(info.ariaLive && info.ariaLive !== 'off', label + ': toast must have aria-live (polite/assertive), got ' + JSON.stringify(info.ariaLive));
    return info;
  };

  // ---------- Gate UI check (mutant N5: mobile hides discrepancy button) ----------
  add('gate-ui-receiver-discrepancy-360', 'Gate UI: at 360×740 receiver sees 标为差异 buttons on all 12 items and can mark one as discrepancy → 待复核 + freeze text', async () => {
    const t = await ctx.tokens();
    await checkAll(ctx, 'box-f', t.esc, 'g8c');
    const seal = await sealBox(ctx, 'box-f', t.esc, 'SEAL-GATE-UI-F-0001', 'g8s');
    const { context, page } = await newPage({ width: 360, height: 740 });
    try {
      await loginUi(page, 'rec-01', 'lihe-rec-2026', 'receiver');
      await selectBox(page, 'box-f', 'item-f-01');
      assert((await badgeText(page)).includes('已封'), 'box-f must show 已封 before marking discrepancy, got ' + JSON.stringify(await badgeText(page)));
      const diffAll = page.getByRole('button', { name: /^标为差异 LQ-F-/ });
      const diffCount = await diffAll.count();
      for (let i = 0; i < diffCount; i++) assert(await diffAll.nth(i).isVisible(), '标为差异 button #' + (i + 1) + ' must be visible on 360px viewport');
      assert(diffCount === 12, 'expected 12 标为差异 buttons at 360px, got ' + diffCount);
      const arriveAll = page.getByRole('button', { name: /^到达一致 LQ-F-/ }); assert(await arriveAll.count() === 12, 'expected 12 到达一致 buttons at 360px, got ' + await arriveAll.count());
      const target = page.getByRole('button', { name: /^标为差异 LQ-F-01$/ });
      assert(await target.isVisible(), '标为差异 LQ-F-01 must be visible at 360px');
      const box = await target.boundingBox(); assert(box && box.width >= 44 && box.height >= 44, '标为差异 LQ-F-01 touch target must be ≥44×44, got ' + JSON.stringify(box));
      await page.getByLabel('差异代码').selectOption('DAMAGED');
      await page.getByLabel('差异说明').fill('360 门禁：差异按钮可见可用');
      await target.click();
      const det = await poll(() => getBox(ctx, 'box-f', t.sup), (b) => b.status === 'pending_review', 5000, 'box-f pending_review after UI discrepancy');
      const disc = det.discrepancies[0];
      assert(det.discrepancies.length === 1 && disc.kind === 'item' && disc.itemId === 'item-f-01' && disc.reasonCode === 'DAMAGED' && disc.flaggedBy === 'rec-01', 'item discrepancy record wrong after UI mark: ' + JSON.stringify(disc));
      await waitUi(page, () => (document.querySelector('[data-testid="status-badge"]')?.textContent || '').includes('待复核'), 'status badge 待复核');
      const body = await page.locator('body').innerText();
      assert(body.includes('冻结'), 'pending_review box must show freeze copy (containing 冻结) at 360px');
      const audit = await getAudit(ctx, 'box-f', t.sup);
      assert(eventsOfType(audit, 'seal').length === 1 && eventsOfType(audit, 'seal')[0].seq === seal.seq, 'prepared seal audit mismatch');
      assert(eventsOfType(audit, 'arrival_recorded').length === 1 && eventsOfType(audit, 'arrival_recorded')[0].data.result === 'discrepancy', 'UI discrepancy must write arrival_recorded audit');
      return '360px: 12 visible 标为差异 + 12 到达一致 buttons; clicked 标为差异 LQ-F-01 (target ' + Math.round(box.width) + '×' + Math.round(box.height) + ') with DAMAGED → box-f pending_review, badge 待复核, freeze text 冻结 shown; audit arrival_recorded';
    } finally { await context.close(); }
  }, true);

  // ---------- Full-mode prep via public HTTP API only ----------
  let prepPromise: Promise<void> | undefined;
  const ensurePrep = async () => {
    if (!prepPromise) prepPromise = (async () => {
      const t = await ctx.tokens();
      const arrival = (boxId: string, itemId: string, body: any) => api.raw('POST', '/api/boxes/' + boxId + '/items/' + itemId + '/arrival', { token: t.rec, body });
      await checkAll(ctx, 'box-b', t.esc, 'uipb'); await sealBox(ctx, 'box-b', t.esc, 'SEAL-UI-B-0001', 'uips');
      await checkAll(ctx, 'box-c', t.esc, 'uipc'); await sealBox(ctx, 'box-c', t.esc, 'SEAL-UI-C-0001', 'uips');
      const rc = await arrival('box-c', 'item-c-01', { result: 'discrepancy', reasonCode: 'MISSING', note: 'UI 预置：缺失一件', requestId: ctx.rid('uipc') });
      assert(rc.status === 200 && rc.json.boxStatus === 'pending_review', 'prep box-c discrepancy expected 200 pending_review, got ' + rc.status + ' ' + rc.text.slice(0, 250));
      await checkAll(ctx, 'box-d', t.esc, 'uipd'); await sealBox(ctx, 'box-d', t.esc, 'SEAL-UI-D-0001', 'uips');
      await checkAll(ctx, 'box-e', t.esc, 'uipe'); await sealBox(ctx, 'box-e', t.esc, 'SEAL-UI-E-0001', 'uips');
    })();
    return prepPromise;
  };

  const assertTwelveItems = async (page: Page, boxId: string) => {
    for (let i = 1; i <= 12; i++) {
      const iid = itemIdFor(boxId, i);
      const loc = page.locator('[data-testid="box-detail"] [data-testid="' + iid + '"]');
      assert(await loc.count() === 1, boxId + ' detail must contain one [data-testid="' + iid + '"], got ' + await loc.count());
    }
    assert(await page.locator('[data-testid="item-list"]').first().isVisible(), 'item-list must be visible');
  };

  // ---------- Escort functional 768 check + seal ----------
  add('ui-escort-768-check-seal', 'Escort 768×1024 UI: check all 12 items via 核对 checkboxes, enter SEAL-UI-A-0001, 封签提交 → 已封 with seal audit', async () => {
    await ensurePrep();
    const t = await ctx.tokens();
    const { context, page } = await newPage({ width: 768, height: 1024 });
    try {
      await loginUi(page, 'esc-01', 'lihe-esc-2026', 'escort');
      await selectBox(page, 'box-a', 'item-a-01');
      await assertTwelveItems(page, 'box-a');
      assert((await badgeText(page)).includes('待封'), 'box-a must initially show 待封, got ' + JSON.stringify(await badgeText(page)));
      for (let i = 1; i <= 12; i++) {
        const code = itemCodeFor('box-a', i);
        const cb = page.getByLabel(new RegExp('核对\\s*' + code));
        assert(await cb.count() >= 1, 'checkbox label containing 核对 ' + code + ' must exist (found ' + await cb.count() + ')');
        if (!(await cb.isChecked())) await cb.check({ timeout: 4000 });
        await poll(() => getBox(ctx, 'box-a', t.sup).then((b) => b.items.find((x: any) => x.id === itemIdFor('box-a', i))?.check?.checked), (v) => v === true, 5000, 'API check persisted for ' + code);
      }
      const box0 = await getBox(ctx, 'box-a', t.sup);
      assert(box0.counts.checked === 12 && box0.status === 'open', 'after 12 UI checks box-a expected open with 12 checked, got ' + JSON.stringify({ st: box0.status, c: box0.counts }));
      await page.locator('[data-testid="seal-code"]').fill('SEAL-UI-A-0001');
      await page.getByRole('button', { name: '封签提交', exact: true }).click();
      const box1 = await poll(() => getBox(ctx, 'box-a', t.sup), (b) => b.status === 'sealed', 6000, 'API box-a sealed after 封签提交');
      assert(box1.seal && box1.seal.code === 'SEAL-UI-A-0001' && box1.seal.by === 'esc-01', 'box-a seal record wrong after UI seal: ' + JSON.stringify(box1.seal));
      await waitUi(page, () => (document.querySelector('[data-testid="status-badge"]')?.textContent || '').includes('已封'), 'status badge 已封');
      const audit = await getAudit(ctx, 'box-a', t.sup);
      const sealEvs = eventsOfType(audit, 'seal');
      assert(sealEvs.length === 1 && sealEvs[0].data.sealCode === 'SEAL-UI-A-0001' && sealEvs[0].actorId === 'esc-01' && sealEvs[0].actorRole === 'escort', 'UI seal must write exactly one seal audit by esc-01: ' + JSON.stringify(sealEvs).slice(0, 250));
      assert(eventsOfType(audit, 'item_checked').length === 12, 'expected 12 item_checked audit events from UI checks, got ' + eventsOfType(audit, 'item_checked').length);
      const auditText = await page.locator('[data-testid="audit-list"]').innerText();
      assert(auditText.includes('封签'), 'audit-list must show the seal event (text containing 封签) after sealing, got ' + auditText.slice(0, 120));
      return '12 UI checks persisted + seal-code SEAL-UI-A-0001 + 封签提交 → API sealed, badge 已封, audit has 1 seal (seq=' + sealEvs[0].seq + ') + 12 item_checked; audit-list shows 封签';
    } finally { await context.close(); }
  });

  // ---------- Layout/a11y helper ----------
  const layoutCheck = async (o: { viewport: { width: number; height: number }; user: string; pass: string; role: string; boxId: string; expectedWord: string; extraLabels: string[]; extraTestIds: string[] }) => {
    const { context, page } = await newPage(o.viewport);
    const label = o.viewport.width + 'x' + o.viewport.height + ' ' + o.role;
    try {
      await loginUi(page, o.user, o.pass, o.role);
      const bodyText = await page.locator('body').innerText();
      assert(bodyText.includes('栎匣巡展 · 箱件封签点交台'), label + ': header title 栎匣巡展 · 箱件封签点交台 must be visible');
      assert(await page.getByRole('button', { name: '退出', exact: true }).first().isVisible(), label + ': 退出 button must be visible');
      assert(await page.getByRole('button', { name: '查询', exact: true }).first().isVisible(), label + ': 查询 button must be visible');
      for (const letter of ['A', 'B', 'C', 'D', 'E', 'F']) {
        const btn = page.locator('[data-testid="box-' + letter + '"]');
        assert(await btn.count() === 1 && await btn.first().isVisible(), label + ': box-' + letter + ' button must exist and be visible (count=' + await btn.count() + ')');
        const txt = (await btn.first().innerText()).replace(/\s+/g, ' ');
        assert(txt.includes(letter) && txt.includes(TITLES[letter]), label + ': box-' + letter + ' button text must contain box code and title ' + TITLES[letter] + ', got ' + txt.slice(0, 60));
      }
      for (const fl of ['展览', '状态', '关键字']) assert(await page.getByLabel(fl, { exact: true }).first().isVisible(), label + ': filter label ' + fl + ' must be visible');
      for (const ex of o.extraLabels) assert(await page.getByLabel(ex, { exact: true }).first().isVisible(), label + ': label ' + ex + ' must be visible');
      for (const tid of o.extraTestIds) assert(await page.locator('[data-testid="' + tid + '"]').first().isVisible(), label + ': [data-testid=' + tid + '] must be visible');
      await selectBox(page, o.boxId, itemIdFor(o.boxId, 1));
      await assertTwelveItems(page, o.boxId);
      const badge = await badgeText(page);
      assert(badge.includes(o.expectedWord), label + ': status-badge expected to include ' + o.expectedWord + ', got ' + JSON.stringify(badge));
      assert(/待封|已封|待复核|已签收|退回补正/.test(badge), label + ': status-badge must show Chinese status text (state not conveyed by color alone), got ' + JSON.stringify(badge));
      assert(await page.locator('[data-testid="audit-list"]').first().isVisible(), label + ': audit-list must be visible');
      const dims = await checkOverflow(page, label);
      const touch = await checkTouchTargets(page, label);
      const focus = await checkFocusVisible(page, label);
      const toast = await checkToastAria(page, label);
      return label + ': title+退出+查询 visible; 6 box buttons with code/title; ' + o.boxId + ' 12 item anchors; badge=' + badge + '; labels=' + ['展览', '状态', '关键字', ...o.extraLabels].join('/') + '; overflow ' + dims.sw + '<=' + dims.iw + '; ' + touch.visible + ' targets min ' + (touch.minW === 1e9 ? 'n/a' : touch.minW + '×' + touch.minH + 'px') + '; focus=' + (focus.name ? 'Tab outline ' + focus.outlineWidth + ' on ' + focus.tag + ' ' + focus.name : 'stylesheet :focus-visible rule') + '; toast aria-live=' + toast.ariaLive;
    } finally { await context.close(); }
  };


  add('ui-layout-768x1024-escort', 'Escort 768×1024 layout/a11y: 6 box buttons, 12 items, badge 已封 text, no overflow, controls ≥44px, labels, focus-visible, aria-live', async () => {
    await ensurePrep();
    return layoutCheck({ viewport: { width: 768, height: 1024 }, user: 'esc-01', pass: 'lihe-esc-2026', role: 'escort', boxId: 'box-a', expectedWord: '已封', extraLabels: [], extraTestIds: ['seal-code'] });
  });
  add('ui-layout-1024x768-escort', 'Escort 1024×768 layout/a11y: 6 box buttons, 12 items, badge 已封 text, no overflow, controls ≥44px, labels, focus-visible, aria-live', async () => {
    await ensurePrep();
    return layoutCheck({ viewport: { width: 1024, height: 768 }, user: 'esc-01', pass: 'lihe-esc-2026', role: 'escort', boxId: 'box-a', expectedWord: '已封', extraLabels: [], extraTestIds: ['seal-code'] });
  });

  // ---------- Receiver functional 360 ----------
  add('ui-receiver-360-scan-discrepancy', 'Receiver 360×740 UI: scan code 核对封签 (match, state stays 已封), then 标为差异 LQ-B-01 with DAMAGED + note → 待复核 + freeze text', async () => {
    await ensurePrep();
    const t = await ctx.tokens();
    const { context, page } = await newPage({ width: 360, height: 740 });
    try {
      await loginUi(page, 'rec-01', 'lihe-rec-2026', 'receiver');
      await selectBox(page, 'box-b', 'item-b-01');
      await assertTwelveItems(page, 'box-b');
      assert((await badgeText(page)).includes('已封'), 'box-b must show 已封 before scan, got ' + JSON.stringify(await badgeText(page)));
      assert(await page.getByRole('button', { name: '核对封签', exact: true }).isVisible(), '核对封签 button must be visible');
      assert(await page.getByRole('button', { name: /^到达一致 LQ-B-/ }).count() === 12, 'expected 12 到达一致 buttons for box-b');
      assert(await page.getByRole('button', { name: /^标为差异 LQ-B-/ }).count() === 12, 'expected 12 标为差异 buttons for box-b');
      await page.getByLabel('扫描封签码').fill('SEAL-UI-B-0001');
      await page.getByRole('button', { name: '核对封签', exact: true }).click();
      await poll(() => getAudit(ctx, 'box-b', t.sup), (evs) => eventsOfType(evs, 'scan_checked').some((e) => e.data && e.data.match === true && e.data.scanCode === 'SEAL-UI-B-0001'), 5000, 'scan_checked match:true audit after 核对封签');
      const b1 = await getBox(ctx, 'box-b', t.sup);
      assert(b1.status === 'sealed' && b1.discrepancies.length === 0, 'matching UI scan must not change box-b status/discrepancies: ' + JSON.stringify({ st: b1.status, discs: b1.discrepancies.length }));
      await waitUi(page, () => (document.querySelector('[data-testid="status-badge"]')?.textContent || '').includes('已封'), 'badge still 已封 after matching scan');
      const note = '运输破损，边缘开裂';
      await page.getByLabel('差异代码').selectOption('DAMAGED');
      await page.getByLabel('差异说明').fill(note);
      await page.getByRole('button', { name: /^标为差异 LQ-B-01$/ }).click();
      const b2 = await poll(() => getBox(ctx, 'box-b', t.sup), (b) => b.status === 'pending_review', 6000, 'box-b pending_review after UI 标为差异');
      const disc = b2.discrepancies.find((d: any) => d.itemId === 'item-b-01');
      assert(disc && disc.kind === 'item' && disc.reasonCode === 'DAMAGED' && disc.note === note && disc.flaggedBy === 'rec-01' && disc.status === 'open' && disc.decision === null, 'UI discrepancy record wrong: ' + JSON.stringify(disc));
      const arr = b2.items.find((i: any) => i.id === 'item-b-01').arrival;
      assert(arr.status === 'discrepancy' && arr.reasonCode === 'DAMAGED' && arr.note === note && arr.by === 'rec-01', 'UI discrepancy item arrival state wrong: ' + JSON.stringify(arr));
      await waitUi(page, () => (document.querySelector('[data-testid="status-badge"]')?.textContent || '').includes('待复核'), 'badge 待复核 after discrepancy');
      const body = await page.locator('body').innerText();
      assert(body.includes('冻结'), 'pending_review box must show freeze copy containing 冻结');
      const audit = await getAudit(ctx, 'box-b', t.sup);
      assert(eventsOfType(audit, 'scan_checked').length === 1 && eventsOfType(audit, 'scan_checked')[0].data.match === true, 'matching scan must add exactly one scan_checked(match:true) event');
      assert(eventsOfType(audit, 'arrival_recorded').length === 1 && eventsOfType(audit, 'arrival_recorded')[0].data.result === 'discrepancy' && eventsOfType(audit, 'arrival_recorded')[0].data.discrepancyId === disc.id, 'UI discrepancy must add arrival_recorded audit with discrepancyId');
      return '360px receiver: scan SEAL-UI-B-0001 → scan_checked(match:true), status stays 已封; DAMAGED + note via UI → box-b pending_review, discrepancy(rec-01, DAMAGED, note) + arrival_recorded audit; badge 待复核 & freeze text 冻结 shown';
    } finally { await context.close(); }
  });

  add('ui-receiver-isolation-360', 'Receiver 360×740 UI: while another box is pending_review, box-d still accepts 12 × 到达一致 → 已签收 (box isolation in UI)', async () => {
    await ensurePrep();
    const t = await ctx.tokens();
    const { context, page } = await newPage({ width: 360, height: 740 });
    try {
      await loginUi(page, 'rec-01', 'lihe-rec-2026', 'receiver');
      await selectBox(page, 'box-d', 'item-d-01');
      assert((await badgeText(page)).includes('已封'), 'box-d must show 已封 before arrivals, got ' + JSON.stringify(await badgeText(page)));
      for (let i = 1; i <= 12; i++) {
        const code = itemCodeFor('box-d', i);
        const btn = page.getByRole('button', { name: new RegExp('^到达一致 ' + code + '$') });
        assert(await btn.isVisible(), '到达一致 ' + code + ' button must be visible');
        await btn.click();
        await poll(() => getBox(ctx, 'box-d', t.sup).then((b) => b.items.find((x: any) => x.id === itemIdFor('box-d', i))?.arrival?.status), (v) => v === 'arrived_ok', 5000, 'API arrived_ok for ' + code);
      }
      const d1 = await poll(() => getBox(ctx, 'box-d', t.sup), (b) => b.status === 'received', 5000, 'box-d received after 12 UI arrivals');
      assert(d1.counts.arrivedOk === 12 && d1.counts.pending === 0, 'box-d counts after 12 UI arrivals wrong: ' + JSON.stringify(d1.counts));
      await waitUi(page, () => (document.querySelector('[data-testid="status-badge"]')?.textContent || '').includes('已签收'), 'badge 已签收');
      const bNow = await getBox(ctx, 'box-b', t.sup);
      assert(bNow.status === 'pending_review' && bNow.discrepancies.length === 1, 'box-b must remain frozen pending_review while box-d completes, got ' + JSON.stringify({ st: bNow.status, discs: bNow.discrepancies.length }));
      return '360px receiver: 12 × 到达一致 LQ-D-01..12 → box-d received/badge 已签收; box-b still pending_review (frozen) — other boxes remain operable';
    } finally { await context.close(); }
  });

  const recvLayout = (w: number, h: number) => layoutCheck({ viewport: { width: w, height: h }, user: 'rec-01', pass: 'lihe-rec-2026', role: 'receiver', boxId: 'box-e', expectedWord: '已封', extraLabels: ['扫描封签码', '差异代码', '差异说明'], extraTestIds: ['scan-code', 'reason-code', 'arrival-note'] });
  add('ui-layout-360x740-receiver', 'Receiver 360×740 layout/a11y: 6 box buttons, 12 items, badge 已封, scan/discrepancy controls labelled, no overflow, controls ≥44px, focus-visible, aria-live', async () => { await ensurePrep(); return recvLayout(360, 740); });
  add('ui-layout-390x844-receiver', 'Receiver 390×844 layout/a11y: 6 box buttons, 12 items, badge 已封, scan/discrepancy controls labelled, no overflow, controls ≥44px, focus-visible, aria-live', async () => { await ensurePrep(); return recvLayout(390, 844); });
  add('ui-layout-430x932-receiver', 'Receiver 430×932 layout/a11y: 6 box buttons, 12 items, badge 已封, scan/discrepancy controls labelled, no overflow, controls ≥44px, focus-visible, aria-live', async () => { await ensurePrep(); return recvLayout(430, 932); });

  add('ui-layout-1440x900-supervisor', 'Supervisor 1440×900 layout/a11y: title, 6 boxes, 12 items, badge 已封, note/export/query labels, no overflow, controls ≥44px, focus-visible, aria-live', async () => {
    await ensurePrep();
    return layoutCheck({ viewport: { width: 1440, height: 900 }, user: 'sup-01', pass: 'lihe-sup-2026', role: 'supervisor', boxId: 'box-e', expectedWord: '已封', extraLabels: ['点交备注'], extraTestIds: ['note-input', 'unseal-reason'] });
  });

  // ---------- Supervisor functional 1440 ----------
  add('ui-supervisor-review-release-1440', 'Supervisor 1440×900: box-b pending_review shows review-panel with packing/seal/arrival blocks and 3-column .review-grid; 放行签收 → 已签收 with review audit', async () => {
    await ensurePrep();
    const t = await ctx.tokens();
    const { context, page } = await newPage({ width: 1440, height: 900 });
    try {
      await loginUi(page, 'sup-01', 'lihe-sup-2026', 'supervisor');
      await selectBox(page, 'box-b', 'item-b-01');
      const panel = page.locator('[data-testid="review-panel"]');
      assert(await panel.isVisible(), 'review-panel must be visible for pending_review box-b');
      for (const tid of ['review-packing', 'review-seal', 'review-arrival']) assert(await page.locator('[data-testid="' + tid + '"]').isVisible(), 'review sub-panel ' + tid + ' must be visible');
      const packTxt = await page.locator('[data-testid="review-packing"]').innerText(); const sealTxt = await page.locator('[data-testid="review-seal"]').innerText(); const arrTxt = await page.locator('[data-testid="review-arrival"]').innerText();
      assert(packTxt.includes('核对'), 'review-packing should show packing/check info (text containing 核对), got ' + packTxt.slice(0, 80));
      assert(sealTxt.includes('封签'), 'review-seal should show seal info (text containing 封签), got ' + sealTxt.slice(0, 80));
      assert(arrTxt.includes('差异') || arrTxt.includes('到达'), 'review-arrival should show arrival/discrepancy info, got ' + arrTxt.slice(0, 80));
      const grid = await page.evaluate(() => { const el = document.querySelector('.review-grid'); if (!el) return null; const cs = getComputedStyle(el as Element); return { display: cs.display, cols: cs.gridTemplateColumns }; });
      assert(grid && grid.display === 'grid', '.review-grid must be display:grid, got ' + JSON.stringify(grid));
      const tracks = String(grid!.cols).trim().split(/\s+/).filter(Boolean);
      assert(tracks.length === 3, '.review-grid must have 3 computed grid columns, got ' + tracks.length + ' (' + grid!.cols + ')');
      const reason = '放行：扫码不符已核实（UI）';
      await page.getByLabel('复核理由').fill(reason);
      await page.getByRole('button', { name: '放行签收', exact: true }).click();
      const b1 = await poll(() => getBox(ctx, 'box-b', t.sup), (b) => b.status === 'received', 6000, 'box-b received after 放行签收');
      const disc = b1.discrepancies[0];
      assert(disc.status === 'resolved' && disc.decision === 'release' && disc.resolvedBy === 'sup-01' && disc.reason === reason && disc.resolvedAt, 'released discrepancy record wrong: ' + JSON.stringify(disc));
      await waitUi(page, () => (document.querySelector('[data-testid="status-badge"]')?.textContent || '').includes('已签收'), 'badge 已签收 after 放行签收');
      const revs = eventsOfType(await getAudit(ctx, 'box-b', t.sup), 'review_decided');
      assert(revs.length === 1 && revs[0].data.decision === 'release' && revs[0].data.boxStatus === 'received' && revs[0].data.reason === reason && revs[0].actorId === 'sup-01', 'release review audit wrong: ' + JSON.stringify(revs).slice(0, 300));
      return 'review-panel + review-packing/seal/arrival visible; .review-grid display=grid cols=' + grid!.cols + ' (3 tracks); 复核理由 filled; 放行签收 → box-b received, discrepancy resolved(release, sup-01), review_decided audit, badge 已签收';
    } finally { await context.close(); }
  });

  add('ui-supervisor-review-return-1440', 'Supervisor 1440×900: box-c pending_review, fill review reason, 退回补正 → 退回补正 badge, box returned, review_decided audit return', async () => {
    await ensurePrep();
    const t = await ctx.tokens();
    const { context, page } = await newPage({ width: 1440, height: 900 });
    try {
      await loginUi(page, 'sup-01', 'lihe-sup-2026', 'supervisor');
      await selectBox(page, 'box-c', 'item-c-01');
      assert(await page.locator('[data-testid="review-panel"]').isVisible(), 'review-panel must be visible for pending_review box-c');
      const reason = '退回补正：缺失一件（UI）';
      await page.getByLabel('复核理由').fill(reason);
      await page.getByRole('button', { name: '退回补正', exact: true }).click();
      const c1 = await poll(() => getBox(ctx, 'box-c', t.sup), (b) => b.status === 'returned', 6000, 'box-c returned after 退回补正');
      const disc = c1.discrepancies.find((d: any) => d.itemId === 'item-c-01');
      assert(disc && disc.status === 'resolved' && disc.decision === 'return' && disc.resolvedBy === 'sup-01' && disc.reason === reason && disc.resolvedAt, 'returned discrepancy record wrong: ' + JSON.stringify(disc));
      await waitUi(page, () => (document.querySelector('[data-testid="status-badge"]')?.textContent || '').includes('退回补正'), 'badge 退回补正 after 退回补正');
      const revs = eventsOfType(await getAudit(ctx, 'box-c', t.sup), 'review_decided');
      assert(revs.length === 1 && revs[0].data.decision === 'return' && revs[0].data.boxStatus === 'returned' && revs[0].data.reason === reason && revs[0].actorId === 'sup-01', 'return review audit wrong: ' + JSON.stringify(revs).slice(0, 300));
      return 'box-c pending_review + 复核理由 "' + reason + '" + 退回补正 → badge 退回补正; box-c returned; discrepancy resolved(return, sup-01); review_decided audit(return, returned)';
    } finally { await context.close(); }
  });

  add('ui-supervisor-unseal-1440', 'Supervisor 1440×900 unseal: box-e sealed, unseal-reason + 启封并注销旧签 → 待封; revokedSeals records revoker/reason; old code 409 SEAL_CODE_USED; new code can reseal', async () => {
    await ensurePrep();
    const t = await ctx.tokens();
    const { context, page } = await newPage({ width: 1440, height: 900 });
    try {
      await loginUi(page, 'sup-01', 'lihe-sup-2026', 'supervisor');
      await selectBox(page, 'box-e', 'item-e-01');
      assert((await badgeText(page)).includes('已封'), 'box-e must show 已封 before unseal, got ' + JSON.stringify(await badgeText(page)));
      const reason = '启封：UI 测试（旧签注销）';
      await page.getByLabel('启封理由').fill(reason);
      await page.getByRole('button', { name: '启封并注销旧签', exact: true }).click();
      const e1 = await poll(() => getBox(ctx, 'box-e', t.sup), (b) => b.status === 'open', 6000, 'box-e open after 启封并注销旧签');
      assert(e1.seal === null && e1.sealCode === null, 'unsealed box-e must have seal=null/sealCode=null');
      const rev = e1.revokedSeals[0];
      assert(e1.revokedSeals.length === 1 && rev.code === 'SEAL-UI-E-0001' && rev.by === 'esc-01' && rev.revokedBy === 'sup-01' && rev.reason === reason && rev.revokedAt, 'revokedSeals entry wrong after UI unseal: ' + JSON.stringify(e1.revokedSeals));
      await waitUi(page, () => (document.querySelector('[data-testid="status-badge"]')?.textContent || '').includes('待封'), 'badge 待封 after unseal');
      const ue = eventsOfType(await getAudit(ctx, 'box-e', t.sup), 'unseal');
      assert(ue.length === 1 && ue[0].data.sealCode === 'SEAL-UI-E-0001' && ue[0].data.reason === reason && ue[0].actorId === 'sup-01' && ue[0].data.fromStatus === 'sealed' && ue[0].data.toStatus === 'open', 'unseal audit wrong: ' + JSON.stringify(ue).slice(0, 300));
      expectErr(await api.raw('POST', '/api/boxes/box-e/seal', { token: t.esc, body: { sealCode: 'SEAL-UI-E-0001', requestId: ctx.rid('uiu') } }), 409, 'SEAL_CODE_USED', 'reseal box-e with revoked old code after UI unseal');
      const rnew = await api.raw('POST', '/api/boxes/box-e/seal', { token: t.esc, body: { sealCode: 'SEAL-UI-E-NEW-001', requestId: ctx.rid('uiu') } });
      assert(rnew.status === 200 && rnew.json.boxId === 'box-e' && rnew.json.status === 'sealed' && rnew.json.sealCode === 'SEAL-UI-E-NEW-001', 'reseal box-e with new code expected 200, got ' + rnew.status + ' ' + rnew.text.slice(0, 250));
      return '启封理由 + 启封并注销旧签 → box-e open/badge 待封; revokedSeals[0]={code:SEAL-UI-E-0001, revokedBy:sup-01, reason}; 1 unseal audit; old code 409 SEAL_CODE_USED; new code SEAL-UI-E-NEW-001 reseal 200';
    } finally { await context.close(); }
  });

  add('ui-supervisor-note-persist-1440', 'Supervisor 1440×900 note: 点交备注 + 保存备注 saves; page reload (localStorage session restore) keeps note value', async () => {
    await ensurePrep();
    const t = await ctx.tokens();
    const { context, page } = await newPage({ width: 1440, height: 900 });
    try {
      await loginUi(page, 'sup-01', 'lihe-sup-2026', 'supervisor');
      await selectBox(page, 'box-a', 'item-a-01');
      const note = '主管备注, "UI" 保存';
      await page.getByLabel('点交备注').fill(note);
      await page.getByRole('button', { name: '保存备注', exact: true }).click();
      const a1 = await poll(() => getBox(ctx, 'box-a', t.sup), (b) => b.note === note, 5000, 'API box-a note saved');
      assert(a1.status === 'sealed', 'box-a must still be sealed (UI escort seal) when supervisor writes note, got ' + a1.status);
      await poll(() => getAudit(ctx, 'box-a', t.sup), (evs) => evs.some((e) => e.type === 'note_updated' && e.data.note === note && e.actorId === 'sup-01'), 3000, 'note_updated audit by sup-01');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]', { timeout: 8000 });
      assert(await page.getByLabel('账号').count() === 0, 'reload must restore session from localStorage (no login form) — prerequisite for warm-start measurement');
      const restored = await poll(async () => { try { return await page.getByLabel('点交备注').first().inputValue(); } catch { return undefined; } }, (v) => v === note, 6000, 'note value restored in 点交备注 after reload');
      assert(restored === note, 'note must persist in UI after reload, got ' + JSON.stringify(restored));
      const a2 = await getBox(ctx, 'box-a', t.sup); assert(a2.note === note, 'API note after reload mismatch: ' + JSON.stringify(a2.note));
      return 'note ' + JSON.stringify(note) + ' saved via 保存备注 (audit note_updated sup-01, box-a sealed); reload restored session (no login form) and 点交备注 value persisted';
    } finally { await context.close(); }
  });

  add('ui-supervisor-export-1440', 'Supervisor 1440×900 export: 导出 CSV downloads 73 lines (header+72 rows, contract header); 导出审计 CSV rows equal total audit events; exports add no audit', async () => {
    await ensurePrep();
    const t = await ctx.tokens();
    const { context, page } = await newPage({ width: 1440, height: 900 });
    try {
      await loginUi(page, 'sup-01', 'lihe-sup-2026', 'supervisor');
      const fs = await import('node:fs');
      const [dl1] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.getByRole('button', { name: '导出 CSV', exact: true }).click()]);
      const raw1 = fs.readFileSync(await dl1.path(), 'utf8').replace(/^\uFEFF/, '');
      const csv1 = csvRows(raw1);
      assert(JSON.stringify(csv1.header) === JSON.stringify(HEADER_HANDOVER), 'downloaded handover CSV header mismatch: ' + JSON.stringify(csv1.header));
      assert(csv1.rows.length === 72 && csv1.rows.every((r) => r.length === 13), 'downloaded handover CSV must have 72 data rows × 13 cols, got ' + csv1.rows.length + ' rows');
      const lineCount = raw1.replace(/\r\n/g, '\n').split('\n').filter((l) => l !== '').length;
      assert(lineCount === 73, 'downloaded handover CSV (UI suite has no multi-line notes) must be 73 lines = header + 72 rows, got ' + lineCount);
      let totalEvents = 0; for (const id of BOX_IDS) totalEvents += (await getAudit(ctx, id, t.sup)).length;
      const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.getByRole('button', { name: '导出审计 CSV', exact: true }).click()]);
      const raw2 = fs.readFileSync(await dl2.path(), 'utf8').replace(/^\uFEFF/, '');
      const csv2 = csvRows(raw2);
      assert(JSON.stringify(csv2.header) === JSON.stringify(HEADER_AUDIT), 'downloaded audit CSV header mismatch: ' + JSON.stringify(csv2.header));
      assert(csv2.rows.length === totalEvents, 'downloaded audit CSV rows must equal total audit events (' + totalEvents + '), got ' + csv2.rows.length);
      let totalAfter = 0; for (const id of BOX_IDS) totalAfter += (await getAudit(ctx, id, t.sup)).length;
      assert(totalAfter === totalEvents, 'exporting CSVs must not add audit events (' + totalEvents + ' → ' + totalAfter + ')');
      return '导出 CSV → ' + dl1.suggestedFilename() + ': header exact, 72 data rows / 73 lines; 导出审计 CSV → ' + dl2.suggestedFilename() + ': header exact, ' + csv2.rows.length + '/' + totalEvents + ' events; audit count unchanged after downloads';
    } finally { await context.close(); }
  });

  add('ui-first-paint-1440', 'First screen ≤2.5s at 1440×900: warm login, then timed reload (domcontentloaded → app-shell[data-ready=true] + filters usable), median of 3 runs', async () => {
    await ensurePrep();
    const { context, page } = await newPage({ width: 1440, height: 900 });
    try {
      await loginUi(page, 'sup-01', 'lihe-sup-2026', 'supervisor');
      const runs: number[] = [];
      for (let k = 0; k < 3; k++) {
        const t0 = performance.now();
        await page.goto(webUrl, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]', { timeout: 6000 });
        await page.getByLabel('展览', { exact: true }).first().waitFor({ state: 'visible', timeout: 2500 });
        const filtersOk = await page.evaluate(() => {
          const ok = (sel: string) => { const e = document.querySelector(sel) as HTMLInputElement | HTMLSelectElement | null; if (!e) return false; const cs = getComputedStyle(e); return cs.display !== 'none' && cs.visibility !== 'hidden' && !e.disabled && e.getBoundingClientRect().width > 0; };
          const labels = [...document.querySelectorAll('label')].map((l) => (l.textContent || '').trim());
          return labels.includes('展览') && labels.includes('状态') && labels.includes('关键字') && ok('#filter-tour') && ok('#filter-status') && ok('#filter-q');
        });
        assert(filtersOk, 'filters 展览/状态/关键字 must be usable after data-ready=true (run ' + (k + 1) + ')');
        runs.push(Math.round(performance.now() - t0));
      }
      const sorted = [...runs].sort((a, b) => a - b); const median = sorted[Math.floor(sorted.length / 2)];
      assert(median <= 2500, 'first-screen median ' + median + 'ms exceeds 2500ms budget (runs=' + runs.join(',') + ')');
      return 'median=' + median + 'ms runs=' + runs.join(',') + 'ms (口径：同一 1440×900 页面先登录预热一次；随后复用 localStorage 会话 reload 3 次，计时自 goto(domcontentloaded) 到 app-shell[data-ready=true] 且 label 展览/状态/关键字 对应筛选控件可见可用；取中位数，阈值 2500ms)';
    } finally { await context.close(); }
  });

  return { ctx, specs };
}
