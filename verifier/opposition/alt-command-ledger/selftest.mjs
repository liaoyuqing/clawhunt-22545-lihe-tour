// selftest.mjs — 等价实现 B（幂等命令文档 + 命令处理器投影）的黑盒自测。
// 用法：cd verifier/opposition/alt-command-ledger && node selftest.mjs
// 会以独立 DATA_DIR 启动 scripts/start-api.mjs，通过 HTTP 验证契约的接口、错误码、权限、并发幂等、审计与 CSV。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = dirname(fileURLToPath(import.meta.url));
const seed = JSON.parse(readFileSync(join(appDir, 'seed', 'seed.json'), 'utf8'));
const dataDir = join(appDir, '.tmp', 'selftest-' + process.pid);
const bundlePath = join(appDir, 'bundle', 'index.cjs');
if (!existsSync(bundlePath)) {
  console.error('bundle/index.cjs 不存在，请先在 alt 目录运行 npm run build');
  process.exit(1);
}
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let base = '';
let child = null;
let serverLog = '';
let tokens = {};
let winnerSealCode = '';
let noteDReceipt = null;
let discB = '';
let discD = '';
let passed = 0;

async function test(name, fn) {
  const startedAt = Date.now();
  process.stdout.write('... ' + name + ' ');
  try {
    await fn();
    passed += 1;
    console.log('PASS (' + (Date.now() - startedAt) + 'ms)');
  } catch (error) {
    console.log('FAIL (' + (Date.now() - startedAt) + 'ms)');
    throw error;
  }
}

async function findFreePort() {
  return await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(address.port));
    });
  });
}

async function startServer() {
  const port = await findFreePort();
  base = 'http://127.0.0.1:' + port;
  serverLog = '';
  child = spawn(process.execPath, ['scripts/start-api.mjs'], {
    cwd: appDir,
    env: Object.assign({}, process.env, { PORT: String(port), DATA_DIR: dataDir, SEED_PATH: join(appDir, 'seed', 'seed.json') }),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => { serverLog += String(chunk); });
  child.stderr.on('data', (chunk) => { serverLog += String(chunk); });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('server exited early (' + child.exitCode + ')\n' + serverLog);
    try {
      const response = await fetch(base + '/api/health');
      if (response.ok) return;
    } catch (error) {
      // not up yet
    }
    await sleep(120);
  }
  throw new Error('server did not become healthy in 30s\n' + serverLog);
}

async function stopServer() {
  if (!child) return;
  const target = child;
  child = null;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(target.pid), '/T', '/F'], { stdio: 'ignore' });
  else target.kill('SIGTERM');
  await new Promise((resolve) => {
    if (target.exitCode !== null) return resolve();
    const timer = setTimeout(resolve, 5000);
    target.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      await fetch(base + '/api/health');
    } catch (error) {
      return;
    }
    await sleep(100);
  }
}

async function call(method, path, options = {}) {
  const { token, body, rawBody, headers } = options;
  const requestHeaders = Object.assign({}, headers || {});
  if (token) requestHeaders['x-session'] = token;
  let payload;
  if (rawBody !== undefined) {
    requestHeaders['content-type'] = 'application/json';
    payload = rawBody;
  } else if (body !== undefined) {
    requestHeaders['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(base + path, { method, headers: requestHeaders, body: payload });
  const text = await response.text();
  let json = null;
  if ((response.headers.get('content-type') || '').includes('application/json')) json = JSON.parse(text);
  return { status: response.status, headers: response.headers, text, json, ct: response.headers.get('content-type'), cd: response.headers.get('content-disposition') };
}

function expectOk(response) {
  assert.equal(response.status, 200, 'expected 200, got ' + response.status + ': ' + response.text);
  return response.json;
}

function expectError(response, status, code, message) {
  assert.equal(response.status, status, 'expected ' + status + ', got ' + response.status + ': ' + response.text);
  assert.ok(response.json, 'expected JSON error body, got: ' + response.text);
  assert.equal(response.json.error.code, code, 'error code; body=' + response.text);
  if (message !== undefined) assert.equal(response.json.error.message, message, 'error message; body=' + response.text);
}

// 严格 RFC4180 解析：记录分隔只接受 CRLF；引号字段内可含逗号、引号（双写）与换行。
function parseCsvStrict(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') { field += '"'; index += 2; }
        else { inQuotes = false; index += 1; }
      } else { field += char; index += 1; }
      continue;
    }
    if (char === '"') {
      if (field.length !== 0) throw new Error('unexpected quote in unquoted field at offset ' + index);
      inQuotes = true;
      index += 1;
      continue;
    }
    if (char === ',') { row.push(field); field = ''; index += 1; continue; }
    if (char === '\r') {
      if (text[index + 1] !== '\n') throw new Error('bare CR outside quotes at offset ' + index);
      row.push(field); field = ''; rows.push(row); row = []; index += 2;
      continue;
    }
    if (char === '\n') throw new Error('bare LF outside quotes at offset ' + index);
    field += char;
    index += 1;
  }
  if (inQuotes) throw new Error('unterminated quoted field');
  if (field.length !== 0 || row.length !== 0) throw new Error('last record missing CRLF');
  return rows;
}

let exitCode = 0;
try {
  await startServer();

  await test('健康检查与未认证访问', async () => {
    const health = await call('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { ok: true, backend: 'local-firestore-sim', seeded: true });
    expectError(await call('GET', '/api/boxes'), 401, 'UNAUTHENTICATED', 'login required');
    expectError(await call('GET', '/api/does-not-exist'), 401, 'UNAUTHENTICATED', 'login required');
    expectError(await call('GET', '/api/me', { token: '0'.repeat(48) }), 401, 'UNAUTHENTICATED', 'login required');
    expectError(await call('POST', '/api/logout'), 401, 'UNAUTHENTICATED', 'login required');
  });

  await test('登录、me、tours', async () => {
    expectError(await call('POST', '/api/login', { body: { username: 'sup-01', password: 'wrong-password' } }), 401, 'INVALID_CREDENTIALS', 'username or password incorrect');
    expectError(await call('POST', '/api/login', { body: {} }), 400, 'BAD_REQUEST', 'username and password required');
    expectError(await call('POST', '/api/login', { body: { username: 'sup-01' } }), 400, 'BAD_REQUEST', 'username and password required');
    for (const user of seed.users) {
      const login = await call('POST', '/api/login', { body: { username: user.username, password: user.password } });
      assert.equal(login.status, 200, 'login ' + user.username + ': ' + login.text);
      assert.match(login.json.token, /^[0-9a-f]{48}$/);
      assert.deepEqual(login.json.user, { id: user.id, name: user.name, role: user.role });
      tokens[user.id] = login.json.token;
      const me = await call('GET', '/api/me', { token: tokens[user.id] });
      assert.equal(me.status, 200);
      assert.deepEqual(me.json.user, { id: user.id, name: user.name, role: user.role });
    }
    const tours = expectOk(await call('GET', '/api/tours', { token: tokens['cur-01'] }));
    assert.deepEqual(tours, { tours: [seed.tour] });
  });

  await test('box 列表摘要/筛选、详情、空审计与 404', async () => {
    const list = expectOk(await call('GET', '/api/boxes', { token: tokens['cur-01'] }));
    assert.equal(list.boxes.length, 6);
    assert.deepEqual(list.boxes.map((box) => box.code), ['A', 'B', 'C', 'D', 'E', 'F']);
    for (let index = 0; index < seed.boxes.length; index += 1) {
      const summary = list.boxes[index];
      const source = seed.boxes[index];
      assert.deepEqual(Object.keys(summary), ['id', 'code', 'title', 'tourId', 'status', 'sealCode', 'note', 'itemCount', 'counts']);
      assert.equal(summary.id, source.id);
      assert.equal(summary.code, source.code);
      assert.equal(summary.title, source.title);
      assert.equal(summary.tourId, source.tourId);
      assert.equal(summary.status, 'open');
      assert.equal(summary.sealCode, null);
      assert.equal(summary.note, null);
      assert.equal(summary.itemCount, 12);
      assert.deepEqual(summary.counts, { checked: 0, anomaly: 0, arrivedOk: 0, discrepancy: 0, pending: 12 });
    }
    assert.equal(expectOk(await call('GET', '/api/boxes?tour=no-such-tour', { token: tokens['cur-01'] })).boxes.length, 0);
    assert.equal(expectOk(await call('GET', '/api/boxes?status=open', { token: tokens['cur-01'] })).boxes.length, 6);
    assert.equal(expectOk(await call('GET', '/api/boxes?status=', { token: tokens['cur-01'] })).boxes.length, 6);
    expectError(await call('GET', '/api/boxes?status=bogus', { token: tokens['cur-01'] }), 400, 'BAD_REQUEST', 'unknown status filter');
    const byTitle = expectOk(await call('GET', '/api/boxes?q=' + encodeURIComponent('甲壳'), { token: tokens['cur-01'] }));
    assert.deepEqual(byTitle.boxes.map((box) => box.code), ['A']);
    const byCodeLower = expectOk(await call('GET', '/api/boxes?q=a', { token: tokens['cur-01'] }));
    assert.deepEqual(byCodeLower.boxes.map((box) => box.code), ['A']);
    const detail = expectOk(await call('GET', '/api/boxes/box-a', { token: tokens['cur-01'] })).box;
    assert.deepEqual(Object.keys(detail), ['id', 'code', 'title', 'tourId', 'status', 'sealCode', 'note', 'itemCount', 'counts', 'items', 'seal', 'revokedSeals', 'discrepancies']);
    assert.equal(detail.items.length, 12);
    assert.equal(detail.seal, null);
    assert.deepEqual(detail.revokedSeals, []);
    assert.deepEqual(detail.discrepancies, []);
    assert.deepEqual(Object.keys(detail.items[0]), ['id', 'code', 'name', 'check', 'arrival']);
    assert.deepEqual(detail.items[0].check, { checked: false, anomaly: false, note: null, by: null, at: null });
    assert.deepEqual(detail.items[0].arrival, { status: 'pending', reasonCode: null, note: null, by: null, at: null });
    assert.deepEqual(expectOk(await call('GET', '/api/boxes/box-a/audit', { token: tokens['cur-01'] })).events, []);
    expectError(await call('GET', '/api/boxes/box-zz', { token: tokens['cur-01'] }), 404, 'NOT_FOUND', 'box not found');
    expectError(await call('GET', '/api/boxes/box-zz/audit', { token: tokens['cur-01'] }), 404, 'NOT_FOUND', 'box not found');
  });

  await test('角色权限 403、未知路由 404、logout 例外', async () => {
    expectError(await call('GET', '/api/nope', { token: tokens['cur-01'] }), 404, 'NOT_FOUND', 'unknown route');
    expectError(await call('POST', '/api/health', { token: tokens['cur-01'], body: {} }), 404, 'NOT_FOUND', 'unknown route');
    expectError(await call('POST', '/api/boxes/box-a/check', { token: tokens['sup-01'], body: { itemId: 'item-a-01', checked: true } }), 403, 'FORBIDDEN', 'role not allowed');
    expectError(await call('POST', '/api/boxes/box-a/seal', { token: tokens['sup-01'], body: { sealCode: 'SEALX00001' } }), 403, 'FORBIDDEN', 'role not allowed');
    expectError(await call('POST', '/api/boxes/box-a/unseal', { token: tokens['esc-01'], body: { reason: 'x' } }), 403, 'FORBIDDEN', 'role not allowed');
    expectError(await call('POST', '/api/boxes/box-a/scan', { token: tokens['cur-01'], body: { scanCode: 'SEALX00001' } }), 403, 'FORBIDDEN', 'role not allowed');
    expectError(await call('POST', '/api/boxes/box-a/items/item-a-01/arrival', { token: tokens['esc-01'], body: { result: 'arrived_ok' } }), 403, 'FORBIDDEN', 'role not allowed');
    expectError(await call('POST', '/api/boxes/box-a/reviews/disc-00001', { token: tokens['rec-01'], body: { decision: 'return', reason: 'x' } }), 403, 'FORBIDDEN', 'role not allowed');
    expectError(await call('PATCH', '/api/boxes/box-a/note', { token: tokens['cur-01'], body: { note: 'x' } }), 403, 'FORBIDDEN', 'role not allowed');
    expectError(await call('PATCH', '/api/boxes/box-a/note', { token: tokens['rec-01'], body: { note: 'x' } }), 403, 'FORBIDDEN', 'role not allowed');
    expectError(await call('GET', '/api/export.csv', { token: tokens['cur-01'] }), 403, 'FORBIDDEN', 'role not allowed');
    expectError(await call('GET', '/api/export.csv', { token: tokens['rec-01'] }), 403, 'FORBIDDEN', 'role not allowed');
    expectError(await call('GET', '/api/audit/export.csv', { token: tokens['cur-01'] }), 403, 'FORBIDDEN', 'role not allowed');
    const extra = expectOk(await call('POST', '/api/login', { body: { username: 'cur-01', password: 'lihe-cur-2026' } }));
    const logout = await call('POST', '/api/logout', { token: extra.token, body: { requestId: 'bad request id!' } });
    assert.equal(logout.status, 200);
    assert.deepEqual(logout.json, { ok: true });
    expectError(await call('GET', '/api/me', { token: extra.token }), 401, 'UNAUTHENTICATED', 'login required');
    expectError(await call('POST', '/api/logout', { token: extra.token }), 401, 'UNAUTHENTICATED', 'login required');
  });

  await test('note：字段校验、幂等重放/冲突、审计只增', async () => {
    expectError(await call('PATCH', '/api/boxes/box-a/note', { token: tokens['esc-01'], body: { note: 'First note' } }), 400, 'REQUEST_ID_REQUIRED', 'requestId missing or malformed');
    expectError(await call('PATCH', '/api/boxes/box-a/note', { token: tokens['esc-01'], body: { note: 'First note', requestId: 'bad' } }), 400, 'REQUEST_ID_REQUIRED', 'requestId missing or malformed');
    expectError(await call('PATCH', '/api/boxes/box-a/note', { token: tokens['esc-01'], body: { note: 'x'.repeat(501), requestId: 'note-too-long-0001' } }), 400, 'NOTE_TOO_LONG', 'note exceeds 500 characters');
    expectError(await call('PATCH', '/api/boxes/box-a/note', { token: tokens['esc-01'], body: { note: 123, requestId: 'note-wrong-type-01' } }), 400, 'BAD_REQUEST', 'note must be a string or null');
    expectError(await call('PATCH', '/api/boxes/box-zz/note', { token: tokens['esc-01'], body: { note: 123, requestId: 'note-missing-box-1' } }), 404, 'NOT_FOUND', 'box not found');
    const key = 'idem-note-0001';
    const before = Date.now();
    const first = await call('PATCH', '/api/boxes/box-a/note', { token: tokens['esc-01'], body: { note: 'First note', requestId: key } });
    assert.equal(first.status, 200, first.text);
    const receipt = first.json;
    assert.deepEqual(Object.keys(receipt), ['ok', 'boxId', 'note', 'eventId', 'at', 'seq']);
    assert.equal(receipt.ok, true);
    assert.equal(receipt.boxId, 'box-a');
    assert.equal(receipt.note, 'First note');
    assert.equal(receipt.eventId, 'evt-000001');
    assert.equal(receipt.seq, 1);
    const atMs = Date.parse(receipt.at);
    assert.ok(atMs >= before - 1000 && atMs <= Date.now() + 1000, 'at should be server time, got ' + receipt.at);
    assert.equal(new Date(receipt.at).toISOString(), receipt.at);
    let events = expectOk(await call('GET', '/api/boxes/box-a/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 1);
    assert.deepEqual(Object.keys(events[0]), ['id', 'boxId', 'seq', 'type', 'actorId', 'actorRole', 'at', 'requestId', 'data']);
    assert.equal(events[0].id, 'evt-000001');
    assert.equal(events[0].boxId, 'box-a');
    assert.equal(events[0].seq, 1);
    assert.equal(events[0].type, 'note_updated');
    assert.equal(events[0].actorId, 'esc-01');
    assert.equal(events[0].actorRole, 'escort');
    assert.equal(events[0].at, receipt.at);
    assert.equal(events[0].requestId, key);
    assert.deepEqual(events[0].data, { note: 'First note' });
    const replay = await call('PATCH', '/api/boxes/box-a/note', { token: tokens['esc-01'], body: { requestId: key, note: 'First note', boxId: 'box-b', sealedAt: '1999-01-01T00:00:00.000Z', extra: { anything: true } } });
    assert.equal(replay.status, 200, replay.text);
    assert.deepEqual(replay.json, receipt);
    events = expectOk(await call('GET', '/api/boxes/box-a/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 1, 'replay must not append audit');
    expectError(await call('PATCH', '/api/boxes/box-a/note', { token: tokens['esc-01'], body: { note: 'Changed', requestId: key } }), 409, 'IDEMPOTENCY_KEY_REUSED', 'requestId reused with different actor, action or payload');
    expectError(await call('PATCH', '/api/boxes/box-b/note', { token: tokens['esc-01'], body: { note: 'First note', requestId: key } }), 409, 'IDEMPOTENCY_KEY_REUSED', 'requestId reused with different actor, action or payload');
    expectError(await call('PATCH', '/api/boxes/box-a/note', { token: tokens['sup-01'], body: { note: 'First note', requestId: key } }), 409, 'IDEMPOTENCY_KEY_REUSED', 'requestId reused with different actor, action or payload');
    expectError(await call('POST', '/api/boxes/box-a/check', { token: tokens['esc-01'], body: { itemId: 'item-a-01', checked: true, requestId: key } }), 409, 'IDEMPOTENCY_KEY_REUSED', 'requestId reused with different actor, action or payload');
    expectError(await call('PATCH', '/api/boxes/box-a/note', { token: tokens['esc-01'], body: { note: 'x'.repeat(501), requestId: key } }), 400, 'NOTE_TOO_LONG', 'note exceeds 500 characters');
    assert.equal(expectOk(await call('GET', '/api/boxes/box-a/audit', { token: tokens['cur-01'] })).events.length, 1);
    const cleared = expectOk(await call('PATCH', '/api/boxes/box-a/note', { token: tokens['esc-01'], body: { note: null, requestId: 'idem-note-0002' } }));
    assert.equal(cleared.note, null);
    assert.equal(cleared.seq, 2);
    assert.equal(cleared.boxId, 'box-a');
    const supervisorNote = expectOk(await call('PATCH', '/api/boxes/box-a/note', { token: tokens['sup-01'], body: { note: 'supervisor note', requestId: 'note-sup-000001' } }));
    assert.equal(supervisorNote.note, 'supervisor note');
    assert.equal(supervisorNote.seq, 3);
    assert.equal(supervisorNote.eventId, 'evt-000003');
    assert.equal(expectOk(await call('GET', '/api/boxes/box-a', { token: tokens['cur-01'] })).box.note, 'supervisor note');
  });

  await test('check：字段校验与 12 件核对', async () => {
    expectError(await call('POST', '/api/boxes/box-a/check', { token: tokens['esc-01'], body: { itemId: 'item-b-01', checked: true, requestId: 'check-wrong-item-1' } }), 404, 'NOT_FOUND', 'item not in box');
    expectError(await call('POST', '/api/boxes/box-a/check', { token: tokens['esc-01'], body: { itemId: 'item-a-01', checked: 'yes', requestId: 'check-bad-checked1' } }), 400, 'BAD_REQUEST', 'checked must be boolean');
    expectError(await call('POST', '/api/boxes/box-a/check', { token: tokens['esc-01'], body: { itemId: 'item-a-01', checked: true, note: 'n'.repeat(201), requestId: 'check-long-note-1' } }), 400, 'BAD_REQUEST', 'item note exceeds 200 characters');
    expectError(await call('POST', '/api/boxes/box-a/check', { token: tokens['esc-01'], body: { checked: true, requestId: 'check-no-item-0001' } }), 400, 'BAD_REQUEST', 'itemId required');
    const items = seed.boxes[0].items;
    let expectedSeq = 3;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const number = String(index + 1).padStart(2, '0');
      if (index === 2) {
        const off = expectOk(await call('POST', '/api/boxes/box-a/check', { token: tokens['esc-01'], body: { itemId: item.id, checked: false, anomaly: true, requestId: 'check-a-03-off' } }));
        expectedSeq += 1;
        assert.equal(off.seq, expectedSeq);
        assert.equal(off.check.checked, false);
        assert.equal(off.check.anomaly, false, 'checked=false forces anomaly=false');
        assert.equal(off.check.by, 'esc-01');
      }
      const body = { itemId: item.id, checked: true, requestId: 'check-a-' + number + '-on' };
      if (index === 0) body.note = 'ok note';
      if (index === 1) body.anomaly = true;
      const response = expectOk(await call('POST', '/api/boxes/box-a/check', { token: tokens['esc-01'], body }));
      expectedSeq += 1;
      assert.equal(response.seq, expectedSeq);
      assert.deepEqual(Object.keys(response), ['ok', 'boxId', 'itemId', 'check', 'eventId', 'at', 'seq']);
      assert.equal(response.ok, true);
      assert.equal(response.boxId, 'box-a');
      assert.equal(response.itemId, item.id);
      assert.equal(response.check.checked, true);
      assert.equal(response.check.anomaly, index === 1);
      assert.equal(response.check.note, index === 0 ? 'ok note' : null);
      assert.equal(response.check.by, 'esc-01');
      assert.equal(response.check.at, response.at);
    }
    assert.equal(expectedSeq, 16);
    const detail = expectOk(await call('GET', '/api/boxes/box-a', { token: tokens['cur-01'] })).box;
    assert.equal(detail.status, 'open');
    assert.deepEqual(detail.counts, { checked: 12, anomaly: 1, arrivedOk: 0, discrepancy: 0, pending: 12 });
    assert.equal(detail.items[0].check.note, 'ok note');
    assert.equal(detail.items[2].check.checked, true);
    assert.equal(detail.items[2].check.anomaly, false);
    const events = expectOk(await call('GET', '/api/boxes/box-a/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 16);
    assert.deepEqual(events[3].data, { itemId: items[0].id, checked: true, anomaly: false, note: 'ok note' });
    assert.deepEqual(events[4].data, { itemId: items[1].id, checked: true, anomaly: true, note: null });
    assert.equal(events[3].type, 'item_checked');
  });

  await test('seal：格式校验先于清单/状态', async () => {
    expectError(await call('POST', '/api/boxes/box-e/seal', { token: tokens['esc-01'], body: { sealCode: 'SEALE00001', requestId: 'seal-e-incomplete01' } }), 409, 'CHECKLIST_INCOMPLETE', 'all 12 items must be checked');
    expectError(await call('POST', '/api/boxes/box-e/seal', { token: tokens['esc-01'], body: { sealCode: 'lowercase1', requestId: 'seal-e-badcode-0001' } }), 400, 'INVALID_SEAL_CODE', 'seal code format invalid');
    expectError(await call('POST', '/api/boxes/box-a/seal', { token: tokens['esc-01'], body: { sealCode: 'SEAL-A', requestId: 'seal-a-badcode-0001' } }), 400, 'INVALID_SEAL_CODE', 'seal code format invalid');
    expectError(await call('POST', '/api/boxes/box-a/seal', { token: tokens['esc-01'], body: { sealCode: 12345678, requestId: 'seal-a-numcode-0001' } }), 400, 'INVALID_SEAL_CODE', 'seal code format invalid');
  });

  await test('16 路并发不同 requestId 封签：仅 1 成功、15 个 409', async () => {
    const requests = [];
    for (let index = 1; index <= 16; index += 1) {
      requests.push({
        sealCode: 'SEALA' + String(index).padStart(5, '0'),
        requestId: 'seal-race-' + String(index).padStart(2, '0'),
      });
    }
    const responses = await Promise.all(requests.map((request) => call('POST', '/api/boxes/box-a/seal', { token: tokens['esc-01'], body: { sealCode: request.sealCode, requestId: request.requestId } })));
    const successes = responses.filter((response) => response.status === 200);
    const conflicts = responses.filter((response) => response.status === 409);
    assert.equal(successes.length, 1, 'statuses=' + responses.map((response) => response.status).join(','));
    assert.equal(conflicts.length, 15);
    for (const response of conflicts) expectError(response, 409, 'INVALID_STATE', 'box is not open');
    winnerSealCode = successes[0].json.sealCode;
    const winnerRequest = requests.find((request) => request.sealCode === winnerSealCode);
    assert.ok(winnerRequest);
    assert.equal(successes[0].json.status, 'sealed');
    assert.equal(successes[0].json.boxId, 'box-a');
    const detail = expectOk(await call('GET', '/api/boxes/box-a', { token: tokens['cur-01'] })).box;
    assert.equal(detail.status, 'sealed');
    assert.equal(detail.seal.code, winnerSealCode);
    assert.equal(detail.seal.by, 'esc-01');
    assert.equal(detail.sealCode, winnerSealCode);
    const events = expectOk(await call('GET', '/api/boxes/box-a/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 17);
    assert.equal(events[16].type, 'seal');
    assert.equal(events[16].requestId, winnerRequest.requestId);
    assert.deepEqual(events[16].data, { sealCode: winnerSealCode, fromStatus: 'open', toStatus: 'sealed' });
    assert.equal(events.filter((event) => event.type === 'seal').length, 1);
  });

  await test('封签后 check 409；16 路同键扫描全部同回执且仅 1 条审计', async () => {
    expectError(await call('POST', '/api/boxes/box-a/check', { token: tokens['esc-01'], body: { itemId: 'item-a-01', checked: true, requestId: 'check-after-seal-01' } }), 409, 'INVALID_STATE', 'box is not open');
    expectError(await call('POST', '/api/boxes/box-a/seal', { token: tokens['esc-01'], body: { sealCode: 'SEAL-A', requestId: 'seal-after-seal-0001' } }), 400, 'INVALID_SEAL_CODE', 'seal code format invalid');
    expectError(await call('POST', '/api/boxes/box-a/seal', { token: tokens['esc-01'], body: { sealCode: 'SEALA77777', requestId: 'seal-after-seal-0002' } }), 409, 'INVALID_STATE', 'box is not open');
    const body = { scanCode: winnerSealCode, requestId: 'scan-same-key-0001' };
    const responses = await Promise.all(Array.from({ length: 16 }, () => call('POST', '/api/boxes/box-a/scan', { token: tokens['rec-01'], body })));
    assert.ok(responses.every((response) => response.status === 200), 'statuses=' + responses.map((response) => response.status).join(','));
    const receipt = responses[0].json;
    assert.deepEqual(Object.keys(receipt), ['ok', 'match', 'boxId', 'status', 'eventId', 'at', 'seq']);
    assert.equal(receipt.ok, true);
    assert.equal(receipt.match, true);
    assert.equal(receipt.boxId, 'box-a');
    assert.equal(receipt.status, 'sealed');
    for (const response of responses) assert.deepEqual(response.json, receipt);
    let events = expectOk(await call('GET', '/api/boxes/box-a/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 18);
    assert.equal(events[17].type, 'scan_checked');
    assert.equal(events[17].requestId, 'scan-same-key-0001');
    assert.deepEqual(events[17].data, { scanCode: winnerSealCode, match: true, boxStatus: 'sealed' });
    const padded = expectOk(await call('POST', '/api/boxes/box-a/scan', { token: tokens['rec-01'], body: { scanCode: '  ' + winnerSealCode + '  ', requestId: 'scan-padded-0001' } }));
    assert.equal(padded.match, true);
    events = expectOk(await call('GET', '/api/boxes/box-a/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 19);
    assert.equal(events[18].data.scanCode, winnerSealCode);
  });

  await test('unseal：校验、旧签入 revokedSeals、旧码不可复用', async () => {
    expectError(await call('POST', '/api/boxes/box-a/unseal', { token: tokens['sup-01'], body: { reason: '   ', requestId: 'unseal-blank-0001' } }), 400, 'REASON_REQUIRED', 'reason required');
    expectError(await call('POST', '/api/boxes/box-a/unseal', { token: tokens['sup-01'], body: { reason: 'x'.repeat(301), requestId: 'unseal-too-long-0001' } }), 400, 'REASON_REQUIRED', 'reason too long');
    expectError(await call('POST', '/api/boxes/box-a/unseal', { token: tokens['sup-01'], body: { reason: 123, requestId: 'unseal-nonstring-0001' } }), 400, 'REASON_REQUIRED', 'reason required');
    expectError(await call('POST', '/api/boxes/box-e/unseal', { token: tokens['sup-01'], body: { reason: 'not sealed', requestId: 'unseal-open-box-0001' } }), 409, 'INVALID_STATE', 'box is not sealed');
    const sealedDetail = expectOk(await call('GET', '/api/boxes/box-a', { token: tokens['cur-01'] })).box;
    const oldSeal = sealedDetail.seal;
    const response = expectOk(await call('POST', '/api/boxes/box-a/unseal', { token: tokens['sup-01'], body: { reason: '  transport wet  ', requestId: 'unseal-a-000001' } }));
    assert.deepEqual(Object.keys(response), ['ok', 'boxId', 'status', 'sealCode', 'eventId', 'at', 'seq']);
    assert.equal(response.status, 'open');
    assert.equal(response.sealCode, winnerSealCode);
    const detail = expectOk(await call('GET', '/api/boxes/box-a', { token: tokens['cur-01'] })).box;
    assert.equal(detail.status, 'open');
    assert.equal(detail.seal, null);
    assert.equal(detail.sealCode, null);
    assert.equal(detail.revokedSeals.length, 1);
    assert.deepEqual(Object.keys(detail.revokedSeals[0]), ['code', 'by', 'at', 'revokedBy', 'revokedAt', 'reason']);
    assert.deepEqual(detail.revokedSeals[0], { code: oldSeal.code, by: oldSeal.by, at: oldSeal.at, revokedBy: 'sup-01', revokedAt: response.at, reason: 'transport wet' });
    assert.equal(detail.counts.checked, 12);
    expectError(await call('POST', '/api/boxes/box-a/unseal', { token: tokens['sup-01'], body: { reason: 'again', requestId: 'unseal-a-again-0001' } }), 409, 'INVALID_STATE', 'box is not sealed');
    expectError(await call('POST', '/api/boxes/box-a/seal', { token: tokens['esc-01'], body: { sealCode: winnerSealCode, requestId: 'seal-a-old-code-0001' } }), 409, 'SEAL_CODE_USED', 'seal code already used');
    const reseal = expectOk(await call('POST', '/api/boxes/box-a/seal', { token: tokens['esc-01'], body: { sealCode: 'SEALA99999', requestId: 'seal-a-reseal-0001' } }));
    assert.equal(reseal.status, 'sealed');
    assert.equal(reseal.sealCode, 'SEALA99999');
    const events = expectOk(await call('GET', '/api/boxes/box-a/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 21);
    assert.deepEqual(events.map((event) => event.seq), Array.from({ length: 21 }, (value, index) => index + 1));
    const typeCounts = events.reduce((counts, event) => { counts[event.type] = (counts[event.type] || 0) + 1; return counts; }, {});
    assert.deepEqual(typeCounts, { note_updated: 3, item_checked: 13, seal: 2, scan_checked: 2, unseal: 1 });
    assert.deepEqual(events[19].data, { sealCode: winnerSealCode, reason: 'transport wet', fromStatus: 'sealed', toStatus: 'open' });
    assert.deepEqual(events[20].data, { sealCode: 'SEALA99999', fromStatus: 'open', toStatus: 'sealed' });
  });

  await test('box B：12 件核对、跨箱已用码 409、扫码不符进复核、主管 release', async () => {
    const items = seed.boxes[1].items;
    for (let index = 0; index < items.length; index += 1) {
      const response = expectOk(await call('POST', '/api/boxes/box-b/check', { token: tokens['esc-01'], body: { itemId: items[index].id, checked: true, requestId: 'check-b-' + String(index + 1).padStart(2, '0') + '-0001' } }));
      assert.equal(response.check.checked, true);
      assert.equal(response.check.anomaly, false);
    }
    expectError(await call('POST', '/api/boxes/box-b/seal', { token: tokens['esc-01'], body: { sealCode: winnerSealCode, requestId: 'seal-b-old-code-0001' } }), 409, 'SEAL_CODE_USED', 'seal code already used');
    expectError(await call('POST', '/api/boxes/box-b/seal', { token: tokens['esc-01'], body: { sealCode: 'SEALA99999', requestId: 'seal-b-used-code-0001' } }), 409, 'SEAL_CODE_USED', 'seal code already used');
    const sealed = expectOk(await call('POST', '/api/boxes/box-b/seal', { token: tokens['esc-01'], body: { sealCode: 'SEALB00001', requestId: 'seal-b-0000001' } }));
    assert.equal(sealed.status, 'sealed');
    assert.equal(sealed.sealCode, 'SEALB00001');
    const scan = expectOk(await call('POST', '/api/boxes/box-b/scan', { token: tokens['rec-01'], body: { scanCode: 'SEALB99999', requestId: 'scan-b-mismatch-0001' } }));
    assert.deepEqual(Object.keys(scan), ['ok', 'match', 'boxId', 'status', 'discrepancyId', 'eventId', 'at', 'seq']);
    assert.equal(scan.match, false);
    assert.equal(scan.status, 'pending_review');
    assert.match(scan.discrepancyId, /^disc-\d{5}$/);
    discB = scan.discrepancyId;
    const detail = expectOk(await call('GET', '/api/boxes/box-b', { token: tokens['cur-01'] })).box;
    assert.equal(detail.status, 'pending_review');
    assert.equal(detail.discrepancies.length, 1);
    const discrepancy = detail.discrepancies[0];
    assert.deepEqual(Object.keys(discrepancy), ['id', 'kind', 'itemId', 'reasonCode', 'note', 'flaggedBy', 'flaggedAt', 'status', 'decision', 'resolvedBy', 'resolvedAt', 'reason']);
    assert.deepEqual(discrepancy, { id: discB, kind: 'seal_mismatch', itemId: null, reasonCode: 'SEAL_MISMATCH', note: null, flaggedBy: 'rec-01', flaggedAt: scan.at, status: 'open', decision: null, resolvedBy: null, resolvedAt: null, reason: null });
    expectError(await call('POST', '/api/boxes/box-b/scan', { token: tokens['rec-01'], body: { scanCode: 'SEALB00001', requestId: 'scan-b-after-pending-0001' } }), 409, 'INVALID_STATE', 'box is not sealed');
    expectError(await call('POST', '/api/boxes/box-b/check', { token: tokens['esc-01'], body: { itemId: items[0].id, checked: false, requestId: 'check-b-after-pending-0001' } }), 409, 'INVALID_STATE', 'box is not open');
    expectError(await call('POST', '/api/boxes/box-b/seal', { token: tokens['esc-01'], body: { sealCode: 'SEALB00002', requestId: 'seal-b-after-pending-0001' } }), 409, 'INVALID_STATE', 'box is not open');
    expectError(await call('PATCH', '/api/boxes/box-b/note', { token: tokens['sup-01'], body: { note: 'locked', requestId: 'note-b-after-pending-0001' } }), 409, 'INVALID_STATE', 'note is locked in current state');
    expectError(await call('POST', '/api/boxes/box-b/reviews/' + discB, { token: tokens['sup-01'], body: { decision: 'maybe', reason: 'x', requestId: 'review-b-bad-dec-0001' } }), 400, 'BAD_REQUEST', 'decision must be return or release');
    expectError(await call('POST', '/api/boxes/box-b/reviews/' + discB, { token: tokens['sup-01'], body: { decision: 'release', reason: '   ', requestId: 'review-b-bad-reason-1' } }), 400, 'REASON_REQUIRED', 'reason required (max 500 chars)');
    expectError(await call('POST', '/api/boxes/box-b/reviews/disc-99999', { token: tokens['sup-01'], body: { decision: 'release', reason: 'ok', requestId: 'review-b-no-disc-0001' } }), 404, 'NOT_FOUND', 'discrepancy not in box');
    const reviewed = expectOk(await call('POST', '/api/boxes/box-b/reviews/' + discB, { token: tokens['sup-01'], body: { decision: 'release', reason: '  release ok  ', requestId: 'review-b-release-0001' } }));
    assert.deepEqual(Object.keys(reviewed), ['ok', 'boxId', 'discrepancyId', 'decision', 'boxStatus', 'eventId', 'at', 'seq']);
    assert.equal(reviewed.decision, 'release');
    assert.equal(reviewed.boxStatus, 'received');
    const after = expectOk(await call('GET', '/api/boxes/box-b', { token: tokens['cur-01'] })).box;
    assert.equal(after.status, 'received');
    assert.equal(after.seal.code, 'SEALB00001');
    const resolved = after.discrepancies[0];
    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.decision, 'release');
    assert.equal(resolved.resolvedBy, 'sup-01');
    assert.equal(resolved.resolvedAt, reviewed.at);
    assert.equal(resolved.reason, 'release ok');
    expectError(await call('POST', '/api/boxes/box-b/items/' + items[0].id + '/arrival', { token: tokens['rec-01'], body: { result: 'arrived_ok', requestId: 'arrival-b-after-recv-1' } }), 409, 'INVALID_STATE', 'box must be sealed');
    const events = expectOk(await call('GET', '/api/boxes/box-b/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 15);
    assert.deepEqual(events.map((event) => event.seq), Array.from({ length: 15 }, (value, index) => index + 1));
    assert.deepEqual(events[13].data, { scanCode: 'SEALB99999', match: false, boxStatus: 'pending_review', discrepancyId: discB });
    assert.deepEqual(events[14].data, { discrepancyId: discB, decision: 'release', reason: 'release ok', boxStatus: 'received' });
  });

  await test('box D：11 件到达仍 sealed，第 12 件单件差异冻结', async () => {
    const items = seed.boxes[3].items;
    for (let index = 0; index < items.length; index += 1) {
      const response = expectOk(await call('POST', '/api/boxes/box-d/check', { token: tokens['esc-01'], body: { itemId: items[index].id, checked: true, requestId: 'check-d-' + String(index + 1).padStart(2, '0') + '-0001' } }));
      assert.equal(response.check.checked, true);
    }
    const sealed = expectOk(await call('POST', '/api/boxes/box-d/seal', { token: tokens['esc-01'], body: { sealCode: 'SEALD00001', requestId: 'seal-d-000000001' } }));
    assert.equal(sealed.status, 'sealed');
    const noteResponse = await call('PATCH', '/api/boxes/box-d/note', { token: tokens['sup-01'], body: { note: 'D initial note', requestId: 'note-d-idem-0001' } });
    assert.equal(noteResponse.status, 200, noteResponse.text);
    noteDReceipt = noteResponse.json;
    assert.equal(noteDReceipt.seq, 14);
    for (let index = 0; index < 11; index += 1) {
      const response = expectOk(await call('POST', '/api/boxes/box-d/items/' + items[index].id + '/arrival', { token: tokens['rec-01'], body: { result: 'arrived_ok', requestId: 'arrival-d-' + String(index + 1).padStart(2, '0') + '-0001' } }));
      assert.equal(response.result, 'arrived_ok');
      assert.equal(response.boxStatus, 'sealed');
      assert.equal(response.discrepancyId, null);
      assert.deepEqual(Object.keys(response), ['ok', 'boxId', 'itemId', 'result', 'boxStatus', 'discrepancyId', 'eventId', 'at', 'seq']);
    }
    const mid = expectOk(await call('GET', '/api/boxes/box-d', { token: tokens['cur-01'] })).box;
    assert.equal(mid.status, 'sealed');
    assert.deepEqual(mid.counts, { checked: 12, anomaly: 0, arrivedOk: 11, discrepancy: 0, pending: 1 });
    const lastItem = items[11];
    expectError(await call('POST', '/api/boxes/box-d/items/' + lastItem.id + '/arrival', { token: tokens['rec-01'], body: { result: 'bogus', requestId: 'arrival-d-bad-result-1' } }), 400, 'BAD_REQUEST', 'result must be arrived_ok or discrepancy');
    expectError(await call('POST', '/api/boxes/box-d/items/' + lastItem.id + '/arrival', { token: tokens['rec-01'], body: { result: 'discrepancy', requestId: 'arrival-d-no-reason-0001' } }), 400, 'INVALID_REASON_CODE', 'reason code not allowed');
    expectError(await call('POST', '/api/boxes/box-d/items/' + lastItem.id + '/arrival', { token: tokens['rec-01'], body: { result: 'discrepancy', reasonCode: 'BOGUS', requestId: 'arrival-d-bad-reason-1' } }), 400, 'INVALID_REASON_CODE', 'reason code not allowed');
    expectError(await call('POST', '/api/boxes/box-d/items/' + lastItem.id + '/arrival', { token: tokens['rec-01'], body: { result: 'discrepancy', reasonCode: 'MISSING', note: 'x'.repeat(301), requestId: 'arrival-d-note-long-0001' } }), 400, 'BAD_REQUEST', 'note exceeds 300 characters');
    expectError(await call('POST', '/api/boxes/box-d/items/item-c-01/arrival', { token: tokens['rec-01'], body: { result: 'arrived_ok', requestId: 'arrival-d-wrong-item-1' } }), 404, 'NOT_FOUND', 'item not in box');
    const disc = expectOk(await call('POST', '/api/boxes/box-d/items/' + lastItem.id + '/arrival', { token: tokens['rec-01'], body: { result: 'discrepancy', reasonCode: 'MISSING', note: '  missing item  ', requestId: 'arrival-d-discrepancy-0001' } }));
    assert.equal(disc.result, 'discrepancy');
    assert.equal(disc.boxStatus, 'pending_review');
    assert.match(disc.discrepancyId, /^disc-\d{5}$/);
    discD = disc.discrepancyId;
    const detail = expectOk(await call('GET', '/api/boxes/box-d', { token: tokens['cur-01'] })).box;
    assert.equal(detail.status, 'pending_review');
    assert.equal(detail.items[11].arrival.status, 'discrepancy');
    assert.equal(detail.items[11].arrival.reasonCode, 'MISSING');
    assert.equal(detail.items[11].arrival.note, '  missing item  ');
    assert.equal(detail.items[11].arrival.by, 'rec-01');
    assert.equal(detail.discrepancies.length, 1);
    const itemDisc = detail.discrepancies[0];
    assert.equal(itemDisc.kind, 'item');
    assert.equal(itemDisc.itemId, lastItem.id);
    assert.equal(itemDisc.reasonCode, 'MISSING');
    assert.equal(itemDisc.note, '  missing item  ');
    assert.equal(itemDisc.flaggedBy, 'rec-01');
    assert.equal(itemDisc.flaggedAt, disc.at);
    assert.equal(itemDisc.status, 'open');
    assert.deepEqual(detail.counts, { checked: 12, anomaly: 0, arrivedOk: 11, discrepancy: 1, pending: 0 });
    expectError(await call('POST', '/api/boxes/box-d/items/' + lastItem.id + '/arrival', { token: tokens['rec-01'], body: { result: 'arrived_ok', requestId: 'arrival-d-frozen-0001' } }), 409, 'INVALID_STATE', 'box must be sealed');
    expectError(await call('POST', '/api/boxes/box-d/check', { token: tokens['esc-01'], body: { itemId: items[0].id, checked: false, requestId: 'check-d-frozen-0001' } }), 409, 'INVALID_STATE', 'box is not open');
    expectError(await call('POST', '/api/boxes/box-d/seal', { token: tokens['esc-01'], body: { sealCode: 'SEALD00002', requestId: 'seal-d-frozen-0001' } }), 409, 'INVALID_STATE', 'box is not open');
    expectError(await call('POST', '/api/boxes/box-d/scan', { token: tokens['rec-01'], body: { scanCode: 'SEALD00001', requestId: 'scan-d-frozen-0001' } }), 409, 'INVALID_STATE', 'box is not sealed');
    expectError(await call('PATCH', '/api/boxes/box-d/note', { token: tokens['sup-01'], body: { note: 'x', requestId: 'note-d-frozen-0001' } }), 409, 'INVALID_STATE', 'note is locked in current state');
    const events = expectOk(await call('GET', '/api/boxes/box-d/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 26);
    assert.deepEqual(events[12].data, { sealCode: 'SEALD00001', fromStatus: 'open', toStatus: 'sealed' });
    assert.deepEqual(events[13].data, { note: 'D initial note' });
    assert.deepEqual(events[24].data, { itemId: items[10].id, result: 'arrived_ok', boxStatus: 'sealed' });
    assert.deepEqual(events[25].data, { itemId: lastItem.id, result: 'discrepancy', boxStatus: 'pending_review', reasonCode: 'MISSING', note: '  missing item  ', discrepancyId: discD });
  });

  await test('box C：D 冻结时箱间隔离；11 件仍 sealed，第 12 件 received', async () => {
    assert.equal(expectOk(await call('GET', '/api/boxes/box-d', { token: tokens['cur-01'] })).box.status, 'pending_review');
    const items = seed.boxes[2].items;
    for (let index = 0; index < items.length; index += 1) {
      const response = expectOk(await call('POST', '/api/boxes/box-c/check', { token: tokens['esc-01'], body: { itemId: items[index].id, checked: true, requestId: 'check-c-' + String(index + 1).padStart(2, '0') + '-0001' } }));
      assert.equal(response.check.checked, true);
    }
    const sealed = expectOk(await call('POST', '/api/boxes/box-c/seal', { token: tokens['esc-01'], body: { sealCode: 'SEALC00001', requestId: 'seal-c-000000001' } }));
    assert.equal(sealed.status, 'sealed');
    for (let index = 0; index < 11; index += 1) {
      const response = expectOk(await call('POST', '/api/boxes/box-c/items/' + items[index].id + '/arrival', { token: tokens['rec-01'], body: { result: 'arrived_ok', requestId: 'arrival-c-' + String(index + 1).padStart(2, '0') + '-0001' } }));
      assert.equal(response.boxStatus, 'sealed');
      assert.equal(response.discrepancyId, null);
    }
    const eleven = expectOk(await call('GET', '/api/boxes/box-c', { token: tokens['cur-01'] })).box;
    assert.equal(eleven.status, 'sealed', '11 件到达后箱必须仍是 sealed');
    assert.deepEqual(eleven.counts, { checked: 12, anomaly: 0, arrivedOk: 11, discrepancy: 0, pending: 1 });
    const last = expectOk(await call('POST', '/api/boxes/box-c/items/' + items[11].id + '/arrival', { token: tokens['rec-01'], body: { result: 'arrived_ok', requestId: 'arrival-c-12-0001' } }));
    assert.equal(last.boxStatus, 'received');
    assert.equal(last.discrepancyId, null);
    const twelve = expectOk(await call('GET', '/api/boxes/box-c', { token: tokens['cur-01'] })).box;
    assert.equal(twelve.status, 'received');
    assert.deepEqual(twelve.counts, { checked: 12, anomaly: 0, arrivedOk: 12, discrepancy: 0, pending: 0 });
    assert.equal(expectOk(await call('GET', '/api/boxes/box-d', { token: tokens['cur-01'] })).box.status, 'pending_review');
    const events = expectOk(await call('GET', '/api/boxes/box-c/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 25);
    assert.equal(events[24].type, 'arrival_recorded');
    assert.deepEqual(events[24].data, { itemId: items[11].id, result: 'arrived_ok', boxStatus: 'received' });
    expectError(await call('POST', '/api/boxes/box-c/items/' + items[0].id + '/arrival', { token: tokens['rec-01'], body: { result: 'arrived_ok', requestId: 'arrival-c-after-recv-1' } }), 409, 'INVALID_STATE', 'box must be sealed');
    expectError(await call('PATCH', '/api/boxes/box-c/note', { token: tokens['sup-01'], body: { note: 'x', requestId: 'note-c-after-recv-0001' } }), 409, 'INVALID_STATE', 'note is locked in current state');
  });

  await test('D 主管复核：跨箱差异 404、return 结案、returned 后幂等重放与复核冲突', async () => {
    expectError(await call('POST', '/api/boxes/box-d/reviews/' + discB, { token: tokens['sup-01'], body: { decision: 'return', reason: 'wrong box', requestId: 'review-d-wrong-disc-1' } }), 404, 'NOT_FOUND', 'discrepancy not in box');
    assert.equal(expectOk(await call('GET', '/api/boxes/box-d/audit', { token: tokens['cur-01'] })).events.length, 26);
    const reviewed = expectOk(await call('POST', '/api/boxes/box-d/reviews/' + discD, { token: tokens['sup-01'], body: { decision: 'return', reason: '  return ok  ', requestId: 'review-d-return-0001' } }));
    assert.deepEqual(Object.keys(reviewed), ['ok', 'boxId', 'discrepancyId', 'decision', 'boxStatus', 'eventId', 'at', 'seq']);
    assert.equal(reviewed.decision, 'return');
    assert.equal(reviewed.boxStatus, 'returned');
    let events = expectOk(await call('GET', '/api/boxes/box-d/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 27);
    assert.deepEqual(events.map((event) => event.seq), Array.from({ length: 27 }, (value, index) => index + 1));
    assert.deepEqual(events[26].data, { discrepancyId: discD, decision: 'return', reason: 'return ok', boxStatus: 'returned' });
    const detail = expectOk(await call('GET', '/api/boxes/box-d', { token: tokens['cur-01'] })).box;
    assert.equal(detail.status, 'returned');
    const resolved = detail.discrepancies.find((candidate) => candidate.id === discD);
    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.decision, 'return');
    assert.equal(resolved.resolvedBy, 'sup-01');
    assert.equal(resolved.resolvedAt, reviewed.at);
    assert.equal(resolved.reason, 'return ok');
    const replay = await call('POST', '/api/boxes/box-d/reviews/' + discD, { token: tokens['sup-01'], body: { decision: 'return', reason: 'return ok', requestId: 'review-d-return-0001' } });
    assert.equal(replay.status, 200, replay.text);
    assert.deepEqual(replay.json, reviewed);
    assert.equal(expectOk(await call('GET', '/api/boxes/box-d/audit', { token: tokens['cur-01'] })).events.length, 27);
    expectError(await call('POST', '/api/boxes/box-d/reviews/' + discD, { token: tokens['sup-01'], body: { decision: 'return', reason: 'second', requestId: 'review-d-again-0001' } }), 409, 'INVALID_STATE', 'discrepancy is not open');
    const noteReplay = await call('PATCH', '/api/boxes/box-d/note', { token: tokens['sup-01'], body: { note: 'D initial note', requestId: 'note-d-idem-0001' } });
    assert.equal(noteReplay.status, 200, noteReplay.text);
    assert.deepEqual(noteReplay.json, noteDReceipt);
    events = expectOk(await call('GET', '/api/boxes/box-d/audit', { token: tokens['cur-01'] })).events;
    assert.equal(events.length, 27, 'note replay after locked state must not append audit');
    expectError(await call('PATCH', '/api/boxes/box-d/note', { token: tokens['sup-01'], body: { note: 'other', requestId: 'note-d-idem-0001' } }), 409, 'IDEMPOTENCY_KEY_REUSED', 'requestId reused with different actor, action or payload');
  });

  await test('box F note 含逗号/引号/换行；q 大小写筛选；E 保持零审计', async () => {
    const note = 'a,b "q"\nline2 AND Q-Filter-Marker';
    const response = expectOk(await call('PATCH', '/api/boxes/box-f/note', { token: tokens['esc-01'], body: { note, requestId: 'note-f-csv-0001' } }));
    assert.equal(response.note, note);
    const filtered = expectOk(await call('GET', '/api/boxes?q=' + encodeURIComponent('q-filter-marker'), { token: tokens['cur-01'] }));
    assert.deepEqual(filtered.boxes.map((box) => box.code), ['F']);
    const titleFiltered = expectOk(await call('GET', '/api/boxes?q=' + encodeURIComponent('甲壳'), { token: tokens['cur-01'] }));
    assert.deepEqual(titleFiltered.boxes.map((box) => box.code), ['A']);
    assert.deepEqual(expectOk(await call('GET', '/api/boxes/box-e/audit', { token: tokens['cur-01'] })).events, []);
  });

  await test('最终投影状态与 counts', async () => {
    const list = expectOk(await call('GET', '/api/boxes', { token: tokens['cur-01'] }));
    const byCode = Object.fromEntries(list.boxes.map((box) => [box.code, box]));
    assert.deepEqual(Object.fromEntries(list.boxes.map((box) => [box.code, box.status])), { A: 'sealed', B: 'received', C: 'received', D: 'returned', E: 'open', F: 'open' });
    assert.equal(byCode.A.sealCode, 'SEALA99999');
    assert.equal(byCode.A.note, 'supervisor note');
    assert.deepEqual(byCode.A.counts, { checked: 12, anomaly: 1, arrivedOk: 0, discrepancy: 0, pending: 12 });
    assert.equal(byCode.B.sealCode, 'SEALB00001');
    assert.deepEqual(byCode.B.counts, { checked: 12, anomaly: 0, arrivedOk: 0, discrepancy: 0, pending: 12 });
    assert.equal(byCode.C.sealCode, 'SEALC00001');
    assert.deepEqual(byCode.C.counts, { checked: 12, anomaly: 0, arrivedOk: 12, discrepancy: 0, pending: 0 });
    assert.equal(byCode.D.sealCode, 'SEALD00001');
    assert.equal(byCode.D.note, 'D initial note');
    assert.deepEqual(byCode.D.counts, { checked: 12, anomaly: 0, arrivedOk: 11, discrepancy: 1, pending: 0 });
    assert.deepEqual(byCode.E.counts, { checked: 0, anomaly: 0, arrivedOk: 0, discrepancy: 0, pending: 12 });
    assert.equal(byCode.F.note, 'a,b "q"\nline2 AND Q-Filter-Marker');
    const statusCounts = { open: 2, sealed: 1, pending_review: 0, received: 2, returned: 1 };
    for (const [status, expectedCount] of Object.entries(statusCounts)) {
      const filtered = expectOk(await call('GET', '/api/boxes?status=' + status, { token: tokens['cur-01'] }));
      assert.equal(filtered.boxes.length, expectedCount, 'status=' + status);
    }
  });

  await test('export.csv：72 件明细行、RFC4180/CRLF、转义与筛选', async () => {
    const response = await call('GET', '/api/export.csv', { token: tokens['sup-01'] });
    assert.equal(response.status, 200, response.text);
    assert.match(response.ct, /^text\/csv;\s*charset=utf-8$/i);
    assert.equal(response.cd, 'attachment; filename="lihe-handover.csv"');
    const header = ['tour', 'boxCode', 'boxTitle', 'boxStatus', 'itemId', 'itemCode', 'itemName', 'checked', 'anomaly', 'arrival', 'reasonCode', 'sealCode', 'note'];
    assert.ok(response.text.startsWith(header.join(',') + '\r\n'));
    assert.ok(response.text.endsWith('\r\n'));
    const rows = parseCsvStrict(response.text);
    assert.equal(rows.length, 73);
    assert.deepEqual(rows[0], header);
    const dataRows = rows.slice(1);
    for (const row of dataRows) assert.equal(row.length, 13);
    const expectedItemIds = seed.boxes.flatMap((box) => box.items.map((item) => item.id));
    assert.deepEqual(dataRows.map((row) => row[4]), expectedItemIds);
    const expectedStatus = { A: 'sealed', B: 'received', C: 'received', D: 'returned', E: 'open', F: 'open' };
    for (const row of dataRows) {
      const box = seed.boxes.find((candidate) => candidate.code === row[1]);
      const item = box.items.find((candidate) => candidate.id === row[4]);
      assert.ok(box && item);
      assert.equal(row[0], seed.tour.id);
      assert.equal(row[1], box.code);
      assert.equal(row[2], box.title);
      assert.equal(row[3], expectedStatus[box.code]);
      assert.equal(row[5], item.code);
      assert.equal(row[6], item.name);
      assert.ok(row[7] === 'true' || row[7] === 'false');
      assert.ok(row[8] === 'true' || row[8] === 'false');
    }
    const rowsOf = (code) => dataRows.filter((row) => row[1] === code);
    const aRows = rowsOf('A');
    assert.equal(aRows.length, 12);
    assert.ok(aRows.every((row) => row[3] === 'sealed' && row[11] === 'SEALA99999' && row[12] === 'supervisor note'));
    assert.ok(aRows.every((row) => row[7] === 'true'));
    assert.deepEqual(aRows.map((row) => row[8]), ['false', 'true', 'false', 'false', 'false', 'false', 'false', 'false', 'false', 'false', 'false', 'false']);
    assert.ok(aRows.every((row) => row[9] === 'pending' && row[10] === ''));
    const bRows = rowsOf('B');
    assert.equal(bRows.length, 12);
    assert.ok(bRows.every((row) => row[3] === 'received' && row[11] === 'SEALB00001' && row[9] === 'pending' && row[10] === '' && row[12] === ''));
    const cRows = rowsOf('C');
    assert.ok(cRows.every((row) => row[3] === 'received' && row[9] === 'arrived_ok' && row[10] === '' && row[11] === 'SEALC00001'));
    const dRows = rowsOf('D');
    assert.equal(dRows.length, 12);
    assert.ok(dRows.every((row) => row[3] === 'returned' && row[11] === 'SEALD00001' && row[12] === 'D initial note'));
    for (let index = 0; index < 11; index += 1) {
      assert.equal(dRows[index][9], 'arrived_ok');
      assert.equal(dRows[index][10], '');
    }
    assert.equal(dRows[11][9], 'discrepancy');
    assert.equal(dRows[11][10], 'MISSING');
    const eRows = rowsOf('E');
    assert.ok(eRows.every((row) => row[3] === 'open' && row[7] === 'false' && row[8] === 'false' && row[9] === 'pending' && row[11] === '' && row[12] === ''));
    const fRows = rowsOf('F');
    const noteF = 'a,b "q"\nline2 AND Q-Filter-Marker';
    assert.ok(fRows.every((row) => row[3] === 'open' && row[12] === noteF));
    assert.ok(response.text.includes('"a,b ""q""\nline2 AND Q-Filter-Marker"'));
    assert.equal(parseCsvStrict((await call('GET', '/api/export.csv?tour=' + encodeURIComponent(seed.tour.id), { token: tokens['sup-01'] })).text).length, 73);
    assert.equal(parseCsvStrict((await call('GET', '/api/export.csv?tour=no-such-tour', { token: tokens['sup-01'] })).text).length, 1);
    const openExport = parseCsvStrict((await call('GET', '/api/export.csv?status=open', { token: tokens['sup-01'] })).text);
    assert.equal(openExport.length, 25);
    assert.ok(openExport.slice(1).every((row) => row[3] === 'open'));
    const receivedExport = parseCsvStrict((await call('GET', '/api/export.csv?status=received', { token: tokens['sup-01'] })).text);
    assert.equal(receivedExport.length, 25);
    assert.ok(receivedExport.slice(1).every((row) => row[3] === 'received'));
    assert.equal(parseCsvStrict((await call('GET', '/api/export.csv?status=returned', { token: tokens['sup-01'] })).text).length, 13);
    assert.equal(parseCsvStrict((await call('GET', '/api/export.csv?status=sealed', { token: tokens['sup-01'] })).text).length, 13);
    assert.equal(parseCsvStrict((await call('GET', '/api/export.csv?status=pending_review', { token: tokens['sup-01'] })).text).length, 1);
    const qExport = parseCsvStrict((await call('GET', '/api/export.csv?q=' + encodeURIComponent('q-filter-marker'), { token: tokens['sup-01'] })).text);
    assert.equal(qExport.length, 13);
    assert.ok(qExport.slice(1).every((row) => row[1] === 'F'));
    expectError(await call('GET', '/api/export.csv?status=bogus', { token: tokens['sup-01'] }), 400, 'BAD_REQUEST', 'unknown status filter');
  });

  await test('审计只增、seq 连续、audit/export.csv 全量且 data 为 JSON', async () => {
    const perBox = {};
    const expectedCounts = { 'box-a': 21, 'box-b': 15, 'box-c': 25, 'box-d': 27, 'box-e': 0, 'box-f': 1 };
    for (const box of seed.boxes) {
      const events = expectOk(await call('GET', '/api/boxes/' + box.id + '/audit', { token: tokens['cur-01'] })).events;
      assert.equal(events.length, expectedCounts[box.id], 'event count for ' + box.id);
      for (let index = 0; index < events.length; index += 1) {
        assert.equal(events[index].seq, index + 1);
        assert.equal(events[index].boxId, box.id);
        if (index > 0) assert.ok(events[index].id.localeCompare(events[index - 1].id) > 0);
      }
      perBox[box.id] = events;
    }
    const allEvents = seed.boxes.flatMap((box) => perBox[box.id]);
    assert.equal(allEvents.length, 89);
    const response = await call('GET', '/api/audit/export.csv', { token: tokens['sup-01'] });
    assert.equal(response.status, 200, response.text);
    assert.match(response.ct, /^text\/csv;\s*charset=utf-8$/i);
    assert.equal(response.cd, 'attachment; filename="lihe-audit.csv"');
    const header = ['tour', 'boxCode', 'seq', 'eventId', 'type', 'actorId', 'actorRole', 'at', 'requestId', 'data'];
    assert.ok(response.text.startsWith(header.join(',') + '\r\n'));
    const rows = parseCsvStrict(response.text);
    assert.equal(rows.length, 90);
    assert.deepEqual(rows[0], header);
    const boxById = Object.fromEntries(seed.boxes.map((box) => [box.id, box]));
    const expectedRows = allEvents.map((event) => [seed.tour.id, boxById[event.boxId].code, String(event.seq), event.id, event.type, event.actorId, event.actorRole, event.at, event.requestId, JSON.stringify(event.data)]);
    assert.deepEqual(rows.slice(1), expectedRows);
    const eventIds = rows.slice(1).map((row) => row[3]).sort();
    assert.deepEqual(eventIds, Array.from({ length: 89 }, (value, index) => 'evt-' + String(index + 1).padStart(6, '0')));
    const codesInOrder = [];
    for (const row of rows.slice(1)) {
      if (codesInOrder[codesInOrder.length - 1] !== row[1]) codesInOrder.push(row[1]);
    }
    assert.deepEqual(codesInOrder, ['A', 'B', 'C', 'D', 'F']);
    assert.ok(response.text.includes('""note""'));
    assert.equal(parseCsvStrict((await call('GET', '/api/audit/export.csv?tour=no-such', { token: tokens['sup-01'] })).text).length, 1);
    assert.equal(parseCsvStrict((await call('GET', '/api/audit/export.csv?tour=' + encodeURIComponent(seed.tour.id), { token: tokens['sup-01'] })).text).length, 90);
  });

  await test('持久化：store.jsonl 含命令文档/投影/审计，重启后恢复，锁状态仍可重放', async () => {
    const storePath = join(dataDir, 'store.jsonl');
    assert.ok(existsSync(storePath), 'DATA_DIR/store.jsonl should exist');
    const raw = readFileSync(storePath, 'utf8');
    assert.ok(raw.endsWith('\n'));
    const entries = raw.trimEnd().split('\n').map((line) => JSON.parse(line));
    assert.equal(entries.length, 89);
    for (const entry of entries) {
      assert.ok(entry.command && entry.box && entry.event);
      assert.equal(entry.command.requestId, entry.event.requestId);
      assert.equal(entry.command.actorId, entry.event.actorId);
      assert.equal(entry.command.at, entry.event.at);
      assert.equal(entry.command.seq, entry.event.seq);
      assert.equal(entry.command.body.eventId, entry.event.id);
      assert.equal(entry.command.status, 200);
      assert.equal(typeof entry.command.payloadHash, 'string');
      assert.equal(entry.command.payloadHash.length, 64);
    }
    const oldToken = tokens['sup-01'];
    await stopServer();
    await startServer();
    expectError(await call('GET', '/api/boxes', { token: oldToken }), 401, 'UNAUTHENTICATED', 'login required');
    const login = expectOk(await call('POST', '/api/login', { body: { username: 'sup-01', password: 'lihe-sup-2026' } }));
    tokens['sup-01'] = login.token;
    const list = expectOk(await call('GET', '/api/boxes', { token: login.token }));
    assert.deepEqual(Object.fromEntries(list.boxes.map((box) => [box.code, box.status])), { A: 'sealed', B: 'received', C: 'received', D: 'returned', E: 'open', F: 'open' });
    const replay = await call('PATCH', '/api/boxes/box-d/note', { token: login.token, body: { note: 'D initial note', requestId: 'note-d-idem-0001' } });
    assert.equal(replay.status, 200, replay.text);
    assert.deepEqual(replay.json, noteDReceipt);
    expectError(await call('PATCH', '/api/boxes/box-d/note', { token: login.token, body: { note: 'changed after restart', requestId: 'note-d-idem-0001' } }), 409, 'IDEMPOTENCY_KEY_REUSED', 'requestId reused with different actor, action or payload');
    const dEvents = expectOk(await call('GET', '/api/boxes/box-d/audit', { token: login.token })).events;
    assert.equal(dEvents.length, 27);
    assert.equal(readFileSync(storePath, 'utf8').trimEnd().split('\n').length, 89, 'replay must not append journal entry');
    const fDetail = expectOk(await call('GET', '/api/boxes/box-f', { token: login.token })).box;
    assert.equal(fDetail.note, 'a,b "q"\nline2 AND Q-Filter-Marker');
  });
} catch (error) {
  exitCode = 1;
  console.error('');
  console.error('SELFTEST FAILED after ' + passed + ' passed groups');
  console.error(error && error.stack ? error.stack : String(error));
  if (serverLog.trim()) console.error('--- server log (tail) ---\n' + serverLog.slice(-4000));
} finally {
  await stopServer();
  if (exitCode === 0) {
    try { rmSync(dataDir, { recursive: true, force: true }); } catch (error) {}
  }
}
if (exitCode === 0) console.log('\nSELFTEST OK: ' + passed + ' groups passed');
process.exitCode = exitCode;
