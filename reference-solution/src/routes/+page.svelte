<script lang="ts">
  import { onMount } from 'svelte';

  type Role = 'supervisor' | 'escort' | 'receiver' | 'curator';
  interface User { id: string; name: string; role: Role }
  interface Counts { checked: number; anomaly: number; arrivedOk: number; discrepancy: number; pending: number }
  interface BoxSummary { id: string; code: string; title: string; tourId: string; status: string; sealCode: string | null; note: string | null; itemCount: number; counts: Counts }
  interface Item { id: string; code: string; name: string; check: { checked: boolean; anomaly: boolean; note: string | null; by: string | null; at: string | null }; arrival: { status: string; reasonCode: string | null; note: string | null; by: string | null; at: string | null } }
  interface Seal { code: string; by: string; at: string }
  interface RevokedSeal { code: string; by: string; at: string; revokedBy: string; revokedAt: string; reason: string }
  interface Discrepancy { id: string; kind: string; itemId: string | null; reasonCode: string; note: string | null; flaggedBy: string; flaggedAt: string; status: string; decision: string | null; resolvedBy: string | null; resolvedAt: string | null; reason: string | null }
  interface BoxDetail extends BoxSummary { items: Item[]; seal: Seal | null; revokedSeals: RevokedSeal[]; discrepancies: Discrepancy[] }
  interface AuditEvent { id: string; boxId: string; seq: number; type: string; actorId: string; actorRole: string; at: string; requestId: string; data: Record<string, unknown> }
  interface Tour { id: string; name: string; venue: string }

  const REASONS = [
    { code: 'MISSING', label: '缺失' }, { code: 'DAMAGED', label: '破损' }, { code: 'WRONG_ITEM', label: '错件' },
    { code: 'QTY_DIFF', label: '数量不符' }, { code: 'SEAL_TORN', label: '封签破损' },
  ];
  const STATUS_LABELS: Record<string, string> = { open: '待封', sealed: '已封', pending_review: '待复核', received: '已签收', returned: '退回补正' };
  const ROLE_LABELS: Record<string, string> = { supervisor: '主管', escort: '押运员', receiver: '接收员', curator: '策展人（只读）' };
  const AUDIT_LABELS: Record<string, string> = { note_updated: '更新备注', item_checked: '逐件核对', seal: '封签', unseal: '启封', scan_checked: '扫码核对', arrival_recorded: '到达登记', review_decided: '差异复核' };

  let token = '';
  let user: User | null = null;
  let username = '';
  let password = '';
  let loginError = '';
  let busy = false;
  let ready = false;
  let loading = false;
  let toast = '';
  let toastIsError = false;
  let tours: Tour[] = [];
  let filterTour = '';
  let filterStatus = '';
  let filterQ = '';
  let boxes: BoxSummary[] = [];
  let selectedId = '';
  let detail: BoxDetail | null = null;
  let audit: AuditEvent[] = [];
  let noteInput = '';
  let sealCode = '';
  let unsealReason = '';
  let scanCode = '';
  let reasonCode = 'MISSING';
  let arrivalNote = '';
  let reviewReason = '';

  $: role = user ? user.role : '';
  $: isSupervisor = role === 'supervisor';
  $: isEscort = role === 'escort';
  $: isReceiver = role === 'receiver';
  $: openDiscrepancies = detail ? detail.discrepancies.filter((d) => d.status === 'open') : [];
  $: totalChecked = boxes.reduce((n, b) => n + b.counts.checked, 0);
  $: totalArrived = boxes.reduce((n, b) => n + b.counts.arrivedOk, 0);

  function rid(prefix: string): string {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  function statusLabel(status: string): string { return STATUS_LABELS[status] ?? status; }
  function reasonLabel(code: string | null): string {
    if (!code) return '—';
    if (code === 'SEAL_MISMATCH') return '封签码不符';
    return REASONS.find((r) => r.code === code)?.label ?? code;
  }
  function arrivalLabel(status: string): string { return status === 'arrived_ok' ? '到达一致' : status === 'discrepancy' ? '差异' : '待登记'; }
  function shortTime(iso: string | null): string {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
  }

  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) headers['X-Session'] = token;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch('/api' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = res.headers.get('content-type') ?? '';
    const data: unknown = type.includes('json') ? await res.json() : await res.text();
    if (!res.ok) {
      const err = (data as { error?: { code?: string; message?: string } }).error;
      throw new Error((err?.code ?? 'ERROR') + '：' + (err?.message ?? '请求失败'));
    }
    return data as T;
  }
  function showToast(message: string, isError = false): void { toast = message; toastIsError = isError; }
  function handleError(e: unknown): void { showToast('操作失败：' + (e instanceof Error ? e.message : String(e)), true); }

  function clearSession(): void {
    token = ''; user = null; boxes = []; detail = null; audit = []; selectedId = ''; ready = false;
    try { localStorage.removeItem('lihe-session'); } catch { /* ignore */ }
  }

  async function loadTours(): Promise<void> {
    const data = await api<{ tours: Tour[] }>('GET', '/tours');
    tours = data.tours;
    if (!filterTour && tours.length) filterTour = tours[0].id;
  }

  function filterQuery(includeStatusAndQ: boolean): string {
    const qs = new URLSearchParams();
    if (filterTour) qs.set('tour', filterTour);
    if (includeStatusAndQ) {
      if (filterStatus) qs.set('status', filterStatus);
      if (filterQ.trim()) qs.set('q', filterQ.trim());
    }
    const text = qs.toString();
    return text ? '?' + text : '';
  }

  async function refreshDetail(): Promise<void> {
    if (!selectedId) return;
    const id = selectedId;
    const [boxRes, auditRes] = await Promise.all([
      api<{ box: BoxDetail }>('GET', '/boxes/' + id),
      api<{ events: AuditEvent[] }>('GET', '/boxes/' + id + '/audit'),
    ]);
    if (selectedId === id) { detail = boxRes.box; audit = auditRes.events; }
  }

  async function openBox(id: string): Promise<void> {
    selectedId = id;
    try {
      await refreshDetail();
      noteInput = detail?.note ?? '';
      unsealReason = '';
      reviewReason = '';
    } catch (e) { handleError(e); }
  }

  async function loadBoxes(): Promise<void> {
    loading = true;
    try {
      const data = await api<{ boxes: BoxSummary[] }>('GET', '/boxes' + filterQuery(true));
      boxes = data.boxes;
      if (selectedId && boxes.some((b) => b.id === selectedId)) await refreshDetail();
      else if (boxes.length) await openBox(boxes[0].id);
      else { selectedId = ''; detail = null; audit = []; }
    } catch (e) { handleError(e); } finally { loading = false; ready = true; }
  }

  async function syncAll(): Promise<void> {
    const data = await api<{ boxes: BoxSummary[] }>('GET', '/boxes' + filterQuery(true));
    boxes = data.boxes;
    if (selectedId && boxes.some((b) => b.id === selectedId)) await refreshDetail();
    else if (boxes.length) await openBox(boxes[0].id);
    else { selectedId = ''; detail = null; audit = []; }
  }

  async function runAction(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    try { await action(); } catch (e) { handleError(e); } finally { busy = false; }
  }

  async function doLogin(): Promise<void> {
    loginError = '';
    busy = true;
    try {
      const data = await api<{ token: string; user: User }>('POST', '/login', { username, password });
      token = data.token; user = data.user;
      try { localStorage.setItem('lihe-session', JSON.stringify({ token, user })); } catch { /* ignore */ }
      await loadTours();
      await loadBoxes();
      showToast('已登录：' + ROLE_LABELS[user.role]);
    } catch (e) {
      loginError = e instanceof Error ? e.message : String(e);
      token = ''; user = null;
    } finally { busy = false; }
  }

  async function doLogout(): Promise<void> {
    try { await api('POST', '/logout', {}); } catch { /* ignore */ }
    clearSession();
    showToast('已退出');
  }

  async function applyFilters(): Promise<void> { await runAction(async () => { await loadBoxes(); }); }

  async function toggleCheck(item: Item, checked: boolean): Promise<void> {
    await runAction(async () => {
      await api('POST', '/boxes/' + selectedId + '/check', { itemId: item.id, checked, anomaly: item.check.anomaly, note: item.check.note ?? undefined, requestId: rid('chk') });
      await syncAll();
      showToast((checked ? '已核对 ' : '已取消核对 ') + item.code);
    });
  }
  async function toggleAnomaly(item: Item): Promise<void> {
    await runAction(async () => {
      const next = item.check.checked ? !item.check.anomaly : true;
      await api('POST', '/boxes/' + selectedId + '/check', { itemId: item.id, checked: true, anomaly: next, note: item.check.note ?? undefined, requestId: rid('ano') });
      await syncAll();
      showToast((next ? '已标异常 ' : '已取消异常 ') + item.code);
    });
  }
  async function saveNote(): Promise<void> {
    await runAction(async () => {
      await api('PATCH', '/boxes/' + selectedId + '/note', { note: noteInput, requestId: rid('note') });
      await syncAll();
      showToast('备注已保存');
    });
  }
  async function sealBox(): Promise<void> {
    await runAction(async () => {
      const data = await api<{ sealCode: string }>('POST', '/boxes/' + selectedId + '/seal', { sealCode, requestId: rid('seal') });
      sealCode = '';
      await syncAll();
      showToast('封签成功：' + data.sealCode);
    });
  }
  async function unsealBox(): Promise<void> {
    await runAction(async () => {
      await api('POST', '/boxes/' + selectedId + '/unseal', { reason: unsealReason, requestId: rid('unseal') });
      unsealReason = '';
      await syncAll();
      showToast('已启封并注销旧签');
    });
  }
  async function scanSeal(): Promise<void> {
    await runAction(async () => {
      const data = await api<{ match: boolean }>('POST', '/boxes/' + selectedId + '/scan', { scanCode, requestId: rid('scan') });
      scanCode = '';
      await syncAll();
      showToast(data.match ? '封签一致' : '封签不符，整箱已进入待复核');
    });
  }
  async function markArrival(item: Item, result: 'arrived_ok' | 'discrepancy'): Promise<void> {
    await runAction(async () => {
      const body: Record<string, unknown> = { result, requestId: rid('arr') };
      if (result === 'discrepancy') { body.reasonCode = reasonCode; if (arrivalNote.trim()) body.note = arrivalNote.trim(); }
      const data = await api<{ boxStatus: string }>('POST', '/boxes/' + selectedId + '/items/' + item.id + '/arrival', body);
      if (result === 'discrepancy') arrivalNote = '';
      await syncAll();
      showToast(result === 'arrived_ok' ? '到达一致 ' + item.code : '已标差异 ' + item.code + '，整箱待复核');
      void data;
    });
  }
  async function decideReview(decision: 'return' | 'release'): Promise<void> {
    await runAction(async () => {
      const disc = openDiscrepancies[0];
      if (!disc) { showToast('没有待处置的差异', true); return; }
      await api('POST', '/boxes/' + selectedId + '/reviews/' + disc.id, { decision, reason: reviewReason, requestId: rid('rev') });
      reviewReason = '';
      await syncAll();
      showToast(decision === 'return' ? '已退回补正' : '已放行签收');
    });
  }

  async function downloadCsv(kind: 'items' | 'audit'): Promise<void> {
    await runAction(async () => {
      const path = kind === 'items' ? '/export.csv' : '/audit/export.csv';
      const res = await fetch('/api' + path + filterQuery(kind === 'items'), { headers: token ? { 'X-Session': token } : {} });
      if (!res.ok) throw new Error('导出失败 ' + res.status);
      const text = await res.text();
      const rows = text.trim().split(/\r?\n/).length - 1;
      const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = kind === 'items' ? 'lihe-handover.csv' : 'lihe-audit.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      showToast((kind === 'items' ? '已导出完整清单 ' : '已导出审计 ') + rows + ' 行');
    });
  }

  onMount(async () => {
    try {
      const saved = localStorage.getItem('lihe-session');
      if (saved) {
        const parsed = JSON.parse(saved) as { token: string; user: User };
        token = parsed.token; user = parsed.user;
        const me = await api<{ user: User }>('GET', '/me');
        user = me.user;
        await loadTours();
        await loadBoxes();
      }
    } catch {
      clearSession();
    }
  });
</script>

{#if !user}
  <main class="login-wrap">
    <section class="login-card" aria-label="登录">
      <h1>栎匣巡展 · 箱件封签点交台</h1>
      <p class="hint">合成演示环境：6 箱 × 12 件 = 72 件标本。请使用任务书中的演示账号登录。</p>
      <form on:submit|preventDefault={doLogin} class="login-form">
        <div class="field">
          <label for="login-username">账号</label>
          <input id="login-username" type="text" autocomplete="username" bind:value={username} />
        </div>
        <div class="field">
          <label for="login-password">密码</label>
          <input id="login-password" type="password" autocomplete="current-password" bind:value={password} />
        </div>
        <button type="submit" class="primary" disabled={busy}>登录</button>
        {#if loginError}<p class="error" role="alert">{loginError}</p>{/if}
      </form>
      <details class="demo-accounts">
        <summary>合成演示账号</summary>
        <p>主管 sup-01 / 押运员 esc-01 / 接收员 rec-01 / 策展人 cur-01，密码见 taskbook/TASK.md。</p>
      </details>
    </section>
  </main>
{:else}
  <div class="app" data-testid="app-shell" data-role={role} data-ready={ready ? 'true' : 'false'}>
    <header class="topbar">
      <h1>栎匣巡展 · 箱件封签点交台</h1>
      <span class="who">{ROLE_LABELS[role]} · {user.name}</span>
      <button type="button" class="ghost" on:click={doLogout}>退出</button>
    </header>

    <form class="filters" on:submit|preventDefault={applyFilters} aria-label="筛选">
      <div class="field">
        <label for="filter-tour">展览</label>
        <select id="filter-tour" bind:value={filterTour}>
          {#each tours as t (t.id)}<option value={t.id}>{t.name}</option>{/each}
        </select>
      </div>
      <div class="field">
        <label for="filter-status">状态</label>
        <select id="filter-status" bind:value={filterStatus}>
          <option value="">全部</option>
          <option value="open">待封</option>
          <option value="sealed">已封</option>
          <option value="pending_review">待复核</option>
          <option value="received">已签收</option>
          <option value="returned">退回补正</option>
        </select>
      </div>
      <div class="field grow">
        <label for="filter-q">关键字</label>
        <input id="filter-q" type="text" bind:value={filterQ} autocomplete="off" />
      </div>
      <button type="submit" class="primary" disabled={busy || loading}>查询</button>
    </form>

    <main class="workspace">
      <section class="panel boxes-panel" aria-label="箱件列表">
        <h2>箱件列表</h2>
        <p class="meta" data-testid="batch-progress">整批进度：核对 {totalChecked}/72 · 到达一致 {totalArrived}/72 · 当前 {boxes.length} 箱</p>
        {#if boxes.length === 0}<p class="meta">当前筛选条件下没有箱件。</p>{/if}
        <ul class="box-list">
          {#each boxes as box (box.id)}
            <li>
              <button type="button" class="box-item" class:selected={selectedId === box.id} data-testid={"box-" + box.code} aria-pressed={selectedId === box.id} on:click={() => openBox(box.id)}>
                <span class="box-code">{box.code} 箱</span>
                <span class="box-title">{box.title}</span>
                <span class="badge">{statusLabel(box.status)}</span>
                <span class="counts">核对 {box.counts.checked}/12 · 到达一致 {box.counts.arrivedOk}/12{box.counts.discrepancy ? ' · 差异 ' + box.counts.discrepancy : ''}</span>
              </button>
            </li>
          {/each}
        </ul>
      </section>

      <section class="panel detail-panel" data-testid="box-detail" aria-label="箱件明细">
        {#if detail}
          <div class="detail-head">
            <h2 data-testid="detail-title">{detail.code}箱 · {detail.title}</h2>
            <span class="badge status" data-testid="status-badge">{statusLabel(detail.status)}</span>
          </div>
          <p class="meta">已核对 {detail.counts.checked}/12 · 异常 {detail.counts.anomaly} · 到达一致 {detail.counts.arrivedOk}/12 · 差异 {detail.counts.discrepancy} · 待登记 {detail.counts.pending}</p>
          {#if detail.seal}
            <p class="meta" data-testid="seal-info">当前封签码：<code>{detail.seal.code}</code>（{detail.seal.by}，{shortTime(detail.seal.at)}）</p>
          {/if}
          {#if detail.note}<p class="meta">点交备注：{detail.note}</p>{/if}

          {#if (isSupervisor || isEscort) && (detail.status === 'open' || detail.status === 'sealed')}
            <div class="note-row">
              <div class="field grow">
                <label for="note-input">点交备注</label>
                <input id="note-input" type="text" data-testid="note-input" bind:value={noteInput} autocomplete="off" />
              </div>
              <button type="button" on:click={saveNote} disabled={busy}>保存备注</button>
            </div>
          {/if}

          {#if isEscort && detail.status === 'open'}
            <div class="action-row">
              <div class="field grow">
                <label for="seal-code">封签码</label>
                <input id="seal-code" type="text" data-testid="seal-code" bind:value={sealCode} autocomplete="off" />
              </div>
              <button type="button" class="primary" on:click={sealBox} disabled={busy}>封签提交</button>
            </div>
          {/if}

          {#if isReceiver && detail.status === 'sealed'}
            <div class="action-row">
              <div class="field grow">
                <label for="scan-code">扫描封签码</label>
                <input id="scan-code" type="text" data-testid="scan-code" bind:value={scanCode} autocomplete="off" />
              </div>
              <button type="button" class="primary" on:click={scanSeal} disabled={busy}>核对封签</button>
            </div>
            <div class="action-row">
              <div class="field">
                <label for="reason-code">差异代码</label>
                <select id="reason-code" data-testid="reason-code" bind:value={reasonCode}>
                  {#each REASONS as r (r.code)}<option value={r.code}>{r.label}</option>{/each}
                </select>
              </div>
              <div class="field grow">
                <label for="arrival-note">差异说明</label>
                <input id="arrival-note" type="text" data-testid="arrival-note" bind:value={arrivalNote} autocomplete="off" />
              </div>
            </div>
          {/if}

          {#if isReceiver && detail.status === 'pending_review'}
            <p class="frozen" role="status">整箱已冻结待复核，等待主管处置。</p>
          {/if}

          <div class="items-head"><h3>箱内清单（12 件）</h3></div>
          <ul class="item-list" data-testid="item-list">
            {#each detail.items as item (item.id)}
              <li class="item-card" data-testid={item.id}>
                <div class="item-head"><strong>{item.code}</strong><span>{item.name}</span></div>
                <div class="item-state">
                  <span class="badge">{item.check.checked ? '已核对' : '未核对'}</span>
                  {#if item.check.anomaly}<span class="badge warn">异常</span>{/if}
                  <span class="badge">到达：{arrivalLabel(item.arrival.status)}</span>
                  {#if item.arrival.reasonCode}<span class="badge warn">{reasonLabel(item.arrival.reasonCode)}</span>{/if}
                </div>
                {#if item.arrival.note}<p class="meta">说明：{item.arrival.note}</p>{/if}
                {#if item.arrival.status === 'discrepancy' && item.arrival.reasonCode === 'SEAL_MISMATCH'}<p class="meta">封签码不符</p>{/if}
                {#if isEscort && detail.status === 'open'}
                  <div class="item-actions">
                    <input class="check-box" type="checkbox" id={"check-" + item.id} checked={item.check.checked} disabled={busy} on:change={(e) => toggleCheck(item, e.currentTarget.checked)} />
                    <label class="check-label" for={"check-" + item.id}>核对 {item.code}</label>
                    <button type="button" class="small" on:click={() => toggleAnomaly(item)} disabled={busy} aria-label={"标为异常 " + item.code}>标为异常</button>
                  </div>
                {/if}
                {#if isReceiver && detail.status === 'sealed'}
                  <div class="item-actions">
                    <button type="button" class="small" on:click={() => markArrival(item, 'arrived_ok')} disabled={busy} aria-label={"到达一致 " + item.code}>到达一致</button>
                    <button type="button" class="small warn" on:click={() => markArrival(item, 'discrepancy')} disabled={busy} aria-label={"标为差异 " + item.code}>标为差异</button>
                  </div>
                {/if}
              </li>
            {/each}
          </ul>

          {#if isSupervisor && detail.status === 'pending_review'}
            <section class="review-panel" data-testid="review-panel" aria-label="差异复核">
              <h3>差异复核</h3>
              <div class="review-grid">
                <div class="review-col" data-testid="review-packing">
                  <h4>装箱核对</h4>
                  <p>已核对 {detail.counts.checked}/12 件，异常 {detail.counts.anomaly} 件。</p>
                  {#each detail.items.filter((i) => i.check.anomaly) as it (it.id)}<p class="meta">异常 {it.code} {it.name}</p>{/each}
                </div>
                <div class="review-col" data-testid="review-seal">
                  <h4>封签</h4>
                  <p>封签码：{detail.seal?.code ?? '—'}</p>
                  <p>封签人：{detail.seal?.by ?? '—'}</p>
                  <p>封签时间：{shortTime(detail.seal?.at ?? null)}</p>
                </div>
                <div class="review-col" data-testid="review-arrival">
                  <h4>到达差异</h4>
                  {#each openDiscrepancies as d (d.id)}
                    <p>差异 {d.id}：{d.kind === 'seal_mismatch' ? '封签码不符' : reasonLabel(d.reasonCode)} {d.itemId ?? ''}</p>
                    <p>登记人：{d.flaggedBy}</p>
                    <p>说明：{d.note ?? '—'}</p>
                  {/each}
                </div>
              </div>
              <div class="action-row">
                <div class="field grow">
                  <label for="review-reason">复核理由</label>
                  <input id="review-reason" type="text" data-testid="review-reason" bind:value={reviewReason} autocomplete="off" />
                </div>
              </div>
              <div class="button-row">
                <button type="button" class="warn" on:click={() => decideReview('return')} disabled={busy}>退回补正</button>
                <button type="button" class="primary" on:click={() => decideReview('release')} disabled={busy}>放行签收</button>
              </div>
            </section>
          {/if}

          {#if isSupervisor && detail.status === 'sealed'}
            <section class="unseal-panel" aria-label="启封">
              <h3>启封</h3>
              <div class="action-row">
                <div class="field grow">
                  <label for="unseal-reason">启封理由</label>
                  <input id="unseal-reason" type="text" data-testid="unseal-reason" bind:value={unsealReason} autocomplete="off" />
                </div>
                <button type="button" class="warn" on:click={unsealBox} disabled={busy}>启封并注销旧签</button>
              </div>
            </section>
          {/if}

          {#if detail.status === 'received'}<p class="done" role="status">本箱已签收完成。</p>{/if}
          {#if detail.status === 'returned'}<p class="frozen" role="status">本箱已退回补正。</p>{/if}
          {#if role === 'curator'}<p class="meta">策展人账号为只读角色。</p>{/if}
        {/if}
      </section>

      <aside class="panel side-panel">
        <section aria-label="审计记录">
          <h2>审计记录</h2>
          <ol class="audit-list" data-testid="audit-list">
            {#each audit as event (event.id)}
              <li>
                <span class="seq">#{event.seq}</span> {AUDIT_LABELS[event.type] ?? event.type}
                <span class="meta"> · {event.actorId} · {shortTime(event.at)}</span>
              </li>
            {/each}
          </ol>
          {#if audit.length === 0}<p class="meta">尚无审计事件。</p>{/if}
        </section>
        {#if isSupervisor}
          <section class="exports" aria-label="导出">
            <h2>导出</h2>
            <p class="meta">导出服务端完整清单与审计，不受当前屏限制。</p>
            <div class="button-row">
              <button type="button" on:click={() => downloadCsv('items')} disabled={busy}>导出 CSV</button>
              <button type="button" on:click={() => downloadCsv('audit')} disabled={busy}>导出审计 CSV</button>
            </div>
          </section>
        {/if}
      </aside>
    </main>

    <div class="toast" class:error={toastIsError} data-testid="toast" role="status" aria-live="polite">{toast}</div>
  </div>
{/if}

<style>
  button { min-height: 44px; min-width: 44px; padding: 8px 14px; border-radius: 8px; border: 1px solid #8a94a6; background: #fff; color: #1f2933; cursor: pointer; }
  button:hover { background: #eef2f7; }
  button:disabled { opacity: 0.6; cursor: not-allowed; }
  button.primary { background: #1f6f54; border-color: #1f6f54; color: #fff; }
  button.primary:hover { background: #175a43; }
  button.warn { border-color: #b54708; color: #b54708; }
  button.ghost { background: transparent; color: #fff; border-color: #9dbcb0; }
  button.ghost:hover { background: #215a49; }
  button.small { padding: 6px 10px; }
  input[type="text"], input[type="password"], select { min-height: 44px; padding: 8px 10px; border: 1px solid #8a94a6; border-radius: 8px; background: #fff; color: #1f2933; width: 100%; max-width: 100%; }
  input.check-box { width: 44px; height: 44px; min-width: 44px; margin: 0; }
  label { display: block; font-weight: 600; margin-bottom: 4px; }
  label.check-label { display: inline-flex; align-items: center; min-height: 44px; margin: 0; font-weight: 500; }
  code { background: #eef2f7; padding: 1px 6px; border-radius: 4px; word-break: break-all; }
  .login-wrap { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; }
  .login-card { width: 100%; max-width: 440px; background: #fff; border: 1px solid #d9dee7; border-radius: 14px; padding: 22px; }
  .login-card h1 { margin: 0 0 8px; font-size: 1.35rem; line-height: 1.3; }
  .login-form { display: flex; flex-direction: column; gap: 12px; margin-top: 14px; }
  .hint, .meta { color: #52606d; font-size: 0.9rem; }
  .error { color: #b42318; font-weight: 600; }
  .demo-accounts { margin-top: 14px; font-size: 0.9rem; }
  .topbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; padding: 12px 16px; background: #14342b; color: #fff; }
  .topbar h1 { margin: 0; font-size: clamp(1.05rem, 2.2vw, 1.35rem); line-height: 1.3; }
  .who { margin-left: auto; font-weight: 600; }
  .filters { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; padding: 12px 16px 0; max-width: 1440px; margin: 0 auto; }
  .field { min-width: 0; flex: 1 1 150px; }
  .field.grow { flex: 3 1 200px; }
  .workspace { display: grid; grid-template-columns: 300px minmax(0, 1fr) 310px; gap: 16px; align-items: start; padding: 16px; max-width: 1440px; margin: 0 auto; }
  .panel { background: #fff; border: 1px solid #d9dee7; border-radius: 12px; padding: 14px; min-width: 0; }
  .panel h2 { margin: 0 0 8px; font-size: 1.05rem; }
  .panel h3 { margin: 14px 0 8px; font-size: 1rem; }
  .panel h4 { margin: 0 0 6px; font-size: 0.95rem; }
  .box-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .box-item { width: 100%; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 4px 8px; align-items: center; text-align: left; }
  .box-item.selected { border-color: #1f6f54; background: #e8f3ee; }
  .box-code { font-weight: 700; }
  .box-title { min-width: 0; overflow-wrap: anywhere; }
  .counts { grid-column: 1 / -1; font-size: 0.82rem; color: #52606d; }
  .detail-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .detail-head h2 { margin: 0; flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.82rem; border: 1px solid #8a94a6; background: #f1f5f9; color: #1f2933; white-space: nowrap; }
  .badge.warn { border-color: #b54708; background: #fff4e5; color: #7a2e00; }
  .badge.status { background: #14342b; color: #fff; border-color: #14342b; }
  .note-row, .action-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; margin: 10px 0; }
  .button-row { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 10px; }
  .items-head h3 { margin-bottom: 4px; }
  .item-list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: 10px; }
  .item-card { border: 1px solid #e1e6ee; border-radius: 10px; padding: 10px; min-width: 0; }
  .item-head { display: flex; flex-wrap: wrap; gap: 6px; overflow-wrap: anywhere; }
  .item-state { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
  .item-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 8px; }
  .audit-list { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px; overflow-wrap: anywhere; }
  .audit-list .seq { font-weight: 700; }
  .review-panel { border-top: 2px solid #b54708; margin-top: 14px; padding-top: 4px; }
  .review-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 8px; }
  .review-col { background: #f8fafc; border: 1px solid #e1e6ee; border-radius: 8px; padding: 10px; min-width: 0; overflow-wrap: anywhere; }
  .review-col p { margin: 4px 0; }
  .unseal-panel { border-top: 1px solid #d9dee7; margin-top: 14px; }
  .frozen { background: #fff4e5; border: 1px solid #b54708; color: #7a2e00; padding: 8px 10px; border-radius: 8px; font-weight: 600; }
  .done { background: #e8f3ee; border: 1px solid #1f6f54; color: #14342b; padding: 8px 10px; border-radius: 8px; font-weight: 600; }
  .toast { position: relative; max-width: 1440px; margin: 0 auto 16px; padding: 10px 16px; min-height: 24px; font-weight: 600; color: #14342b; }
  .toast.error { color: #b42318; }
  @media (max-width: 1180px) {
    .workspace { grid-template-columns: 250px minmax(0, 1fr); }
    .side-panel { grid-column: 1 / -1; }
  }
  @media (max-width: 760px) {
    .workspace { grid-template-columns: minmax(0, 1fr); padding: 10px; gap: 10px; }
    .side-panel { grid-column: auto; }
    .review-grid { grid-template-columns: minmax(0, 1fr); }
    .filters { padding: 10px 10px 0; }
    .topbar { padding: 10px; }
  }
</style>
