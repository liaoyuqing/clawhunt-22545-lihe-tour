<script lang="ts">
  // 旧版桌面点交簿：单表、整表拉取、客户端导出当前屏、封签信任客户端清单与时间。
  import { onMount } from 'svelte';

  interface User { id: string; name: string; role: string }
  interface Item { id: string; code: string; name: string; checked: boolean; anomaly: boolean; arrival: string; reasonCode: string | null; note: string | null }
  interface Box { id: string; code: string; title: string; tourId: string; status: string; note: string | null; sealCode: string | null; seal: { code: string; by: string; at: string } | null; items: Item[] }
  interface Tour { id: string; name: string; venue: string }

  const STATUS_LABELS: Record<string, string> = { open: '待封', sealed: '已封', pending_review: '待复核', received: '已签收', returned: '退回补正' };

  let token = '';
  let user: User | null = null;
  let username = '';
  let password = '';
  let loginError = '';
  let busy = false;
  let toast = '';
  let tours: Tour[] = [];
  let boxes: Box[] = [];
  let filterTour = '';
  let filterStatus = '';
  let filterQ = '';
  let noteDrafts: Record<string, string> = {};
  let sealDrafts: Record<string, string> = {};
  let checkedDrafts: Record<string, boolean> = {};

  $: filteredBoxes = boxes.filter((b) =>
    (!filterTour || b.tourId === filterTour) &&
    (!filterStatus || b.status === filterStatus) &&
    (!filterQ.trim() || b.code.toLowerCase().includes(filterQ.trim().toLowerCase()) || b.title.toLowerCase().includes(filterQ.trim().toLowerCase()) || (b.note ?? '').toLowerCase().includes(filterQ.trim().toLowerCase()))
  );
  $: allRows = filteredBoxes.flatMap((box) => box.items.map((item) => ({ box, item })));
  $: visibleRows = allRows.slice(0, 12);
  $: totalItems = allRows.length;

  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) headers['X-Session'] = token;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch('/api' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const data: unknown = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
    if (!res.ok) throw new Error('请求失败 ' + res.status);
    return data as T;
  }

  async function loadAll(): Promise<void> {
    const data = await api<{ boxes: Box[] }>('GET', '/boxes');
    boxes = data.boxes;
    for (const box of boxes) noteDrafts[box.id] = box.note ?? '';
    noteDrafts = { ...noteDrafts };
  }

  async function doLogin(): Promise<void> {
    loginError = '';
    busy = true;
    try {
      const data = await api<{ token: string; user: User }>('POST', '/login', { username, password });
      token = data.token; user = data.user;
      const tourData = await api<{ tours: Tour[] }>('GET', '/tours');
      tours = tourData.tours;
      if (!filterTour && tours.length) filterTour = tours[0].id;
      await loadAll();
      toast = '已登录旧版点交簿';
    } catch (e) { loginError = e instanceof Error ? e.message : String(e); } finally { busy = false; }
  }

  async function doLogout(): Promise<void> {
    try { await api('POST', '/logout', {}); } catch { /* ignore */ }
    token = ''; user = null; boxes = [];
  }

  async function saveNote(box: Box): Promise<void> {
    busy = true;
    try { await api('PATCH', '/boxes/' + box.id + '/note', { note: noteDrafts[box.id] ?? '' }); await loadAll(); toast = '备注已保存'; } catch (e) { toast = '失败：' + (e as Error).message; } finally { busy = false; }
  }

  async function sealBox(box: Box): Promise<void> {
    busy = true;
    try {
      const items = box.items.filter((it) => checkedDrafts[it.id] ?? it.checked).map((it) => it.id);
      await api('POST', '/boxes/' + box.id + '/seal', { sealCode: sealDrafts[box.id] ?? '', items, sealedAt: new Date().toISOString() });
      await loadAll();
      toast = '已封签 ' + (sealDrafts[box.id] ?? '');
    } catch (e) { toast = '失败：' + (e as Error).message; } finally { busy = false; }
  }

  function exportCurrentScreen(): void {
    // 旧缺陷：只把当前屏前 12 行拼成 CSV，而不是完整筛选结果。
    const header = ['tour', 'boxCode', 'boxTitle', 'boxStatus', 'itemId', 'itemCode', 'itemName', 'checked', 'anomaly', 'arrival', 'sealCode', 'note'];
    const lines = [header.join(',')];
    for (const { box, item } of visibleRows) {
      lines.push([box.tourId, box.code, box.title, box.status, item.id, item.code, item.name, item.checked, item.anomaly, item.arrival, box.sealCode ?? '', box.note ?? ''].join(','));
    }
    const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = 'lihe-handover-legacy.csv';
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast = '已导出当前屏 ' + visibleRows.length + ' 行（完整筛选中 ' + totalItems + ' 行）';
  }

  onMount(() => { /* 旧版不保留登录态 */ });
</script>

{#if !user}
  <main class="login-wrap">
    <section class="login-card" aria-label="登录">
      <h1>栎匣巡展 · 旧版点交簿</h1>
      <p class="hint">旧桌面点交簿：6 箱 72 件，按展览筛选、备注、封签与当前屏导出。</p>
      <form on:submit|preventDefault={doLogin} class="login-form">
        <div class="field"><label for="login-username">账号</label><input id="login-username" type="text" bind:value={username} autocomplete="username" /></div>
        <div class="field"><label for="login-password">密码</label><input id="login-password" type="password" bind:value={password} autocomplete="current-password" /></div>
        <button type="submit" class="primary" disabled={busy}>登录</button>
        {#if loginError}<p class="error" role="alert">{loginError}</p>{/if}
      </form>
    </section>
  </main>
{:else}
  <div class="legacy-page" data-testid="app-shell" data-mode="legacy" data-role={user.role}>
    <header class="legacy-head">
      <h1>栎匣巡展 · 旧版点交簿</h1>
      <span>{user.name}</span>
      <button type="button" on:click={doLogout}>退出</button>
    </header>
    <div class="filters">
      <div class="field"><label for="filter-tour">展览</label><select id="filter-tour" bind:value={filterTour}>{#each tours as t (t.id)}<option value={t.id}>{t.name}</option>{/each}</select></div>
      <div class="field"><label for="filter-status">状态</label><select id="filter-status" bind:value={filterStatus}><option value="">全部</option><option value="open">待封</option><option value="sealed">已封</option><option value="pending_review">待复核</option><option value="received">已签收</option><option value="returned">退回补正</option></select></div>
      <div class="field"><label for="filter-q">关键字</label><input id="filter-q" type="text" bind:value={filterQ} autocomplete="off" /></div>
      <button type="button" on:click={exportCurrentScreen}>导出当前屏 CSV</button>
    </div>
    <p class="hint" data-testid="legacy-count">当前筛选共 {totalItems} 行，当前屏显示 {visibleRows.length} 行。</p>
    <table class="legacy-table" data-testid="legacy-table">
      <thead><tr><th>箱</th><th>件码</th><th>名称</th><th>核对</th><th>异常</th><th>到达</th><th>封签</th><th>备注</th><th>操作</th></tr></thead>
      {#each filteredBoxes as box (box.id)}
        <tbody>
          <tr class="box-row">
            <td colspan="9">
              <strong>{box.code}箱 · {box.title}</strong>
              <span>状态：{STATUS_LABELS[box.status] ?? box.status}</span>
              <span>封签码：{box.sealCode ?? '—'}</span>
              <input type="text" aria-label={"封签码 " + box.code} bind:value={sealDrafts[box.id]} />
              <button type="button" on:click={() => sealBox(box)} disabled={busy}>封签</button>
              <input type="text" aria-label={"点交备注 " + box.code} bind:value={noteDrafts[box.id]} />
              <button type="button" on:click={() => saveNote(box)} disabled={busy}>保存备注</button>
            </td>
          </tr>
          {#each box.items as item (item.id)}
            <tr>
              <td>{box.code}</td><td>{item.code}</td><td>{item.name}</td>
              <td><input type="checkbox" checked={checkedDrafts[item.id] ?? item.checked} on:change={(e) => { checkedDrafts[item.id] = e.currentTarget.checked; checkedDrafts = { ...checkedDrafts }; }} /></td>
              <td>{item.anomaly ? '异常' : '正常'}</td><td>{item.arrival}</td><td>{box.sealCode ?? '—'}</td><td>{box.note ?? '—'}</td>
              <td>旧版</td>
            </tr>
          {/each}
        </tbody>
      {/each}
    </table>
    <div class="toast" role="status" aria-live="polite">{toast}</div>
  </div>
{/if}

<style>
  .login-wrap { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; }
  .login-card { width: 100%; max-width: 440px; background: #fff; border: 1px solid #d9dee7; border-radius: 14px; padding: 22px; }
  .login-card h1 { margin: 0 0 8px; font-size: 1.35rem; }
  .login-form { display: flex; flex-direction: column; gap: 12px; margin-top: 14px; }
  .hint { color: #52606d; font-size: 0.9rem; }
  .error { color: #b42318; font-weight: 600; }
  label { display: block; font-weight: 600; margin-bottom: 4px; }
  input[type="text"], input[type="password"], select { min-height: 44px; padding: 8px 10px; border: 1px solid #8a94a6; border-radius: 8px; background: #fff; }
  button { min-height: 44px; min-width: 44px; padding: 8px 14px; border-radius: 8px; border: 1px solid #8a94a6; background: #fff; cursor: pointer; }
  button.primary { background: #1f6f54; border-color: #1f6f54; color: #fff; }
  /* 旧缺陷：固定宽页面与超大最小宽表格，手机上整页横向溢出。 */
  .legacy-page { min-width: 1240px; padding: 16px; }
  .legacy-head { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
  .legacy-head h1 { margin: 0; font-size: 1.35rem; }
  .filters { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; margin-bottom: 12px; }
  .field { flex: 0 0 240px; }
  .field input, .field select { width: 100%; }
  .legacy-table { width: 1180px; min-width: 1180px; border-collapse: collapse; background: #fff; }
  .legacy-table th, .legacy-table td { border: 1px solid #d9dee7; padding: 6px 8px; text-align: left; white-space: nowrap; }
  .box-row td { background: #eef2f7; }
  .box-row input[type="text"] { width: 160px; margin: 0 6px; }
  .toast { margin-top: 10px; min-height: 22px; color: #14342b; font-weight: 600; }
</style>
