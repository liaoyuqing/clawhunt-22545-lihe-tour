// 参考解 HTTP 函数：全部业务规则在事务内由服务端执行。
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Store } from './store';
import type { AuditEvent, BoxDetail, BoxState, BoxStatus, BoxSummary, Discrepancy, Role, StoreState, User } from './types';

const REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/;
const SEAL_CODE_RE = /^[A-Z0-9][A-Z0-9-]{7,31}$/;
const BOX_STATUSES: BoxStatus[] = ['open', 'sealed', 'pending_review', 'received', 'returned'];
const ITEM_REASONS = new Set(['MISSING', 'DAMAGED', 'WRONG_ITEM', 'QTY_DIFF', 'SEAL_TORN']);

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}

function sha256(text: string): string { return createHash('sha256').update(text).digest('hex'); }
function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  return '{' + Object.keys(value as Record<string, unknown>).sort().map((k) => JSON.stringify(k) + ':' + stable((value as Record<string, unknown>)[k])).join(',') + '}';
}

function json(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  res.end(JSON.stringify(body));
}
function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csvText(rows: unknown[][]): string { return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'; }

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  // Functions Framework 会先用 body 解析器填充 req.body；直接调用时再回退到读流。
  const pre = (req as unknown as { body?: unknown }).body;
  let raw: string | null = null;
  if (pre !== undefined) {
    if (Buffer.isBuffer(pre)) raw = pre.toString('utf8');
    else if (typeof pre === 'string') raw = pre;
    else if (pre !== null && typeof pre === 'object' && !Array.isArray(pre)) return pre as Record<string, unknown>;
    else throw new ApiError(400, 'BAD_REQUEST', 'invalid JSON body');
  } else {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > 1_000_000) throw new ApiError(400, 'BAD_REQUEST', 'body too large');
      chunks.push(buf);
    }
    raw = Buffer.concat(chunks).toString('utf8');
  }
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', 'invalid JSON body');
  }
}

function summarize(box: BoxState): BoxSummary {
  return {
    id: box.id, code: box.code, title: box.title, tourId: box.tourId, status: box.status,
    sealCode: box.seal ? box.seal.code : null, note: box.note, itemCount: box.items.length,
    counts: {
      checked: box.items.filter((i) => i.check.checked).length,
      anomaly: box.items.filter((i) => i.check.anomaly).length,
      arrivedOk: box.items.filter((i) => i.arrival.status === 'arrived_ok').length,
      discrepancy: box.items.filter((i) => i.arrival.status === 'discrepancy').length,
      pending: box.items.filter((i) => i.arrival.status === 'pending').length,
    },
  };
}
function detailOf(box: BoxState): BoxDetail {
  return { ...summarize(box), items: box.items, seal: box.seal, revokedSeals: box.revokedSeals, discrepancies: box.discrepancies };
}
function findBox(state: StoreState, boxId: string): BoxState {
  const box = state.boxes.find((b) => b.id === boxId);
  if (!box) throw new ApiError(404, 'NOT_FOUND', 'box not found');
  return box;
}
function appendAudit(state: StoreState, box: BoxState, actor: User, type: string, requestId: string, data: Record<string, unknown>, at: string): AuditEvent {
  state.counters.event += 1;
  box.nextSeq += 1;
  const event: AuditEvent = {
    id: 'evt-' + String(state.counters.event).padStart(6, '0'),
    boxId: box.id, seq: box.nextSeq, type, actorId: actor.id, actorRole: actor.role, at, requestId, data,
  };
  box.audit.push(event);
  return event;
}
function sealInUse(state: StoreState, code: string): boolean {
  return state.boxes.some((b) => b.seal?.code === code || b.revokedSeals.some((r) => r.code === code));
}

interface MutateOptions {
  roles: Role[];
  action: string;
  body: Record<string, unknown>;
  payload: (body: Record<string, unknown>) => unknown;
  handler: (draft: StoreState, body: Record<string, unknown>, actor: User, requestId: string, at: string) => { status: number; body: unknown };
}

export function createApp(store: Store) {
  const sessions = new Map<string, string>();

  function authUser(req: IncomingMessage): User | null {
    const header = req.headers['x-session'];
    const token = Array.isArray(header) ? header[0] : header;
    if (!token) return null;
    const userId = sessions.get(token);
    if (!userId) return null;
    return store.snapshot().users.find((u) => u.id === userId) ?? null;
  }
  function requireRole(user: User, roles: Role[]): void {
    if (!roles.includes(user.role)) throw new ApiError(403, 'FORBIDDEN', 'role not allowed');
  }
  async function mutate(res: ServerResponse, user: User, opts: MutateOptions): Promise<void> {
    requireRole(user, opts.roles);
    const requestId = opts.body.requestId;
    if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) throw new ApiError(400, 'REQUEST_ID_REQUIRED', 'requestId missing or malformed');
    const hash = sha256(stable(opts.payload(opts.body)));
    const key = 'idem:' + requestId;
    const result = await store.tx((draft) => {
      if (Object.prototype.hasOwnProperty.call(draft.idempotency, key)) {
        const existing = draft.idempotency[key];
        if (existing.actorId === user.id && existing.action === opts.action && existing.hash === hash) {
          return { status: existing.status, body: existing.body };
        }
        throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED', 'requestId reused with different actor, action or payload');
      }
      const at = new Date().toISOString();
      const out = opts.handler(draft, opts.body, user, requestId, at);
      if (out.status >= 200 && out.status < 300) {
        draft.idempotency[key] = { actorId: user.id, action: opts.action, hash, status: out.status, body: out.body };
      }
      return out;
    });
    json(res, result.status, result.body);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', 'http://function.invalid');
    const segs = url.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
    if (segs[0] !== 'api') throw new ApiError(404, 'NOT_FOUND', 'unknown route');
    const p = segs.slice(1);

    // ---------- 公开接口 ----------
    if (method === 'GET' && p.length === 1 && p[0] === 'health') {
      json(res, 200, { ok: true, backend: 'local-firestore-sim', seeded: true });
      return;
    }
    if (method === 'POST' && p.length === 1 && p[0] === 'login') {
      const body = await readBody(req);
      if (typeof body.username !== 'string' || typeof body.password !== 'string') throw new ApiError(400, 'BAD_REQUEST', 'username and password required');
      const snap = store.snapshot();
      const found = snap.users.find((u) => u.username === body.username && u.password === body.password);
      if (!found) throw new ApiError(401, 'INVALID_CREDENTIALS', 'username or password incorrect');
      const token = randomBytes(24).toString('hex');
      sessions.set(token, found.id);
      json(res, 200, { token, user: { id: found.id, name: found.name, role: found.role } });
      return;
    }

    // ---------- 需要登录的接口 ----------
    const user = authUser(req);
    if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'login required');

    if (method === 'POST' && p.length === 1 && p[0] === 'logout') {
      const header = req.headers['x-session'];
      const token = Array.isArray(header) ? header[0] : header;
      if (token) sessions.delete(token);
      json(res, 200, { ok: true });
      return;
    }
    if (method === 'GET' && p.length === 1 && p[0] === 'me') {
      json(res, 200, { user: { id: user.id, name: user.name, role: user.role } });
      return;
    }
    if (method === 'GET' && p.length === 1 && p[0] === 'tours') {
      json(res, 200, { tours: [store.snapshot().tour] });
      return;
    }
    if (method === 'GET' && p.length === 1 && p[0] === 'boxes') {
      const status = url.searchParams.get('status') ?? '';
      if (status && !BOX_STATUSES.includes(status as BoxStatus)) throw new ApiError(400, 'BAD_REQUEST', 'unknown status filter');
      const tour = url.searchParams.get('tour') ?? '';
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const snap = store.snapshot();
      const boxes = snap.boxes
        .filter((b) => (!tour || b.tourId === tour) && (!status || b.status === status))
        .filter((b) => !q || b.code.toLowerCase().includes(q) || b.title.toLowerCase().includes(q) || (b.note ?? '').toLowerCase().includes(q))
        .sort((a, b) => a.code.localeCompare(b.code))
        .map(summarize);
      json(res, 200, { boxes });
      return;
    }
    if (method === 'GET' && p.length === 2 && p[0] === 'boxes') {
      const snap = store.snapshot();
      json(res, 200, { box: detailOf(findBox(snap, p[1])) });
      return;
    }
    if (method === 'GET' && p.length === 3 && p[0] === 'boxes' && p[2] === 'audit') {
      const snap = store.snapshot();
      const box = findBox(snap, p[1]);
      json(res, 200, { events: [...box.audit].sort((a, b) => a.seq - b.seq) });
      return;
    }
    if (method === 'GET' && p.length === 1 && p[0] === 'export.csv') {
      requireRole(user, ['supervisor']);
      const status = url.searchParams.get('status') ?? '';
      if (status && !BOX_STATUSES.includes(status as BoxStatus)) throw new ApiError(400, 'BAD_REQUEST', 'unknown status filter');
      const tour = url.searchParams.get('tour') ?? '';
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const snap = store.snapshot();
      const boxes = snap.boxes
        .filter((b) => (!tour || b.tourId === tour) && (!status || b.status === status))
        .filter((b) => !q || b.code.toLowerCase().includes(q) || b.title.toLowerCase().includes(q) || (b.note ?? '').toLowerCase().includes(q))
        .sort((a, b) => a.code.localeCompare(b.code));
      const rows: unknown[][] = [['tour', 'boxCode', 'boxTitle', 'boxStatus', 'itemId', 'itemCode', 'itemName', 'checked', 'anomaly', 'arrival', 'reasonCode', 'sealCode', 'note']];
      for (const box of boxes) {
        for (const item of box.items) {
          rows.push([box.tourId, box.code, box.title, box.status, item.id, item.code, item.name, item.check.checked, item.check.anomaly, item.arrival.status, item.arrival.reasonCode ?? '', box.seal?.code ?? '', box.note ?? '']);
        }
      }
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="lihe-handover.csv"', 'cache-control': 'no-store' });
      res.end(csvText(rows));
      return;
    }
    if (method === 'GET' && p.length === 2 && p[0] === 'audit' && p[1] === 'export.csv') {
      requireRole(user, ['supervisor']);
      const tour = url.searchParams.get('tour') ?? '';
      const snap = store.snapshot();
      const boxes = snap.boxes.filter((b) => !tour || b.tourId === tour).sort((a, b) => a.code.localeCompare(b.code));
      const rows: unknown[][] = [['tour', 'boxCode', 'seq', 'eventId', 'type', 'actorId', 'actorRole', 'at', 'requestId', 'data']];
      for (const box of boxes) {
        for (const event of [...box.audit].sort((a, b) => a.seq - b.seq)) {
          rows.push([box.tourId, box.code, event.seq, event.id, event.type, event.actorId, event.actorRole, event.at, event.requestId, JSON.stringify(event.data)]);
        }
      }
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="lihe-audit.csv"', 'cache-control': 'no-store' });
      res.end(csvText(rows));
      return;
    }

    // ---------- 写命令：备注 ----------
    if (method === 'PATCH' && p.length === 3 && p[0] === 'boxes' && p[2] === 'note') {
      const boxId = p[1];
      const body = await readBody(req);
      await mutate(res, user, {
        roles: ['supervisor', 'escort'], action: 'note', body,
        payload: (b) => ({ boxId, note: b.note === undefined ? null : b.note }),
        handler: (draft, b, actor, requestId, at) => {
          const box = findBox(draft, boxId);
          if (b.note !== null && b.note !== undefined && typeof b.note !== 'string') throw new ApiError(400, 'BAD_REQUEST', 'note must be a string or null');
          const note = b.note === undefined || b.note === null ? null : (b.note as string);
          if (note !== null && [...note].length > 500) throw new ApiError(400, 'NOTE_TOO_LONG', 'note exceeds 500 characters');
          if (box.status !== 'open' && box.status !== 'sealed') throw new ApiError(409, 'INVALID_STATE', 'note is locked in current state');
          box.note = note;
          const event = appendAudit(draft, box, actor, 'note_updated', requestId, { note }, at);
          return { status: 200, body: { ok: true, boxId, note, eventId: event.id, at, seq: event.seq } };
        },
      });
      return;
    }

    // ---------- 写命令：逐件核对 ----------
    if (method === 'POST' && p.length === 3 && p[0] === 'boxes' && p[2] === 'check') {
      const boxId = p[1];
      const body = await readBody(req);
      await mutate(res, user, {
        roles: ['escort'], action: 'check', body,
        payload: (b) => ({ boxId, itemId: b.itemId, checked: b.checked === true, anomaly: b.checked === true ? b.anomaly === true : false, note: b.note === undefined ? null : b.note }),
        handler: (draft, b, actor, requestId, at) => {
          const box = findBox(draft, boxId);
          if (typeof b.itemId !== 'string' || !b.itemId) throw new ApiError(400, 'BAD_REQUEST', 'itemId required');
          const item = box.items.find((i) => i.id === b.itemId);
          if (!item) throw new ApiError(404, 'NOT_FOUND', 'item not in box');
          if (typeof b.checked !== 'boolean') throw new ApiError(400, 'BAD_REQUEST', 'checked must be boolean');
          if (b.note !== undefined && b.note !== null && typeof b.note !== 'string') throw new ApiError(400, 'BAD_REQUEST', 'note must be string');
          const note = b.note === undefined || b.note === null ? null : (b.note as string);
          if (note !== null && [...note].length > 200) throw new ApiError(400, 'BAD_REQUEST', 'item note exceeds 200 characters');
          if (box.status !== 'open') throw new ApiError(409, 'INVALID_STATE', 'box is not open');
          const checked = b.checked as boolean;
          const anomaly = checked ? b.anomaly === true : false;
          item.check = { checked, anomaly, note, by: actor.id, at };
          const event = appendAudit(draft, box, actor, 'item_checked', requestId, { itemId: item.id, checked, anomaly, note }, at);
          return { status: 200, body: { ok: true, boxId, itemId: item.id, check: item.check, eventId: event.id, at, seq: event.seq } };
        },
      });
      return;
    }

    // ---------- 写命令：封签 ----------
    if (method === 'POST' && p.length === 3 && p[0] === 'boxes' && p[2] === 'seal') {
      const boxId = p[1];
      const body = await readBody(req);
      await mutate(res, user, {
        roles: ['escort'], action: 'seal', body,
        payload: (b) => ({ boxId, sealCode: typeof b.sealCode === 'string' ? b.sealCode.trim() : null }),
        handler: (draft, b, actor, requestId, at) => {
          const box = findBox(draft, boxId);
          const code = typeof b.sealCode === 'string' ? b.sealCode.trim() : '';
          if (!SEAL_CODE_RE.test(code)) throw new ApiError(400, 'INVALID_SEAL_CODE', 'seal code format invalid');
          if (box.status !== 'open') throw new ApiError(409, 'INVALID_STATE', 'box is not open');
          if (box.items.length !== 12 || !box.items.every((i) => i.check.checked)) throw new ApiError(409, 'CHECKLIST_INCOMPLETE', 'all 12 items must be checked');
          if (sealInUse(draft, code)) throw new ApiError(409, 'SEAL_CODE_USED', 'seal code already used');
          box.status = 'sealed';
          box.seal = { code, by: actor.id, at };
          const event = appendAudit(draft, box, actor, 'seal', requestId, { sealCode: code, fromStatus: 'open', toStatus: 'sealed' }, at);
          return { status: 200, body: { ok: true, boxId, status: 'sealed', sealCode: code, eventId: event.id, at, seq: event.seq } };
        },
      });
      return;
    }

    // ---------- 写命令：启封 ----------
    if (method === 'POST' && p.length === 3 && p[0] === 'boxes' && p[2] === 'unseal') {
      const boxId = p[1];
      const body = await readBody(req);
      await mutate(res, user, {
        roles: ['supervisor'], action: 'unseal', body,
        payload: (b) => ({ boxId, reason: typeof b.reason === 'string' ? b.reason.trim() : null }),
        handler: (draft, b, actor, requestId, at) => {
          const box = findBox(draft, boxId);
          const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
          if (!reason) throw new ApiError(400, 'REASON_REQUIRED', 'reason required');
          if ([...reason].length > 300) throw new ApiError(400, 'REASON_REQUIRED', 'reason too long');
          if (box.status !== 'sealed' || !box.seal) throw new ApiError(409, 'INVALID_STATE', 'box is not sealed');
          const oldSeal = box.seal;
          box.revokedSeals.push({ code: oldSeal.code, by: oldSeal.by, at: oldSeal.at, revokedBy: actor.id, revokedAt: at, reason });
          box.seal = null;
          box.status = 'open';
          const event = appendAudit(draft, box, actor, 'unseal', requestId, { sealCode: oldSeal.code, reason, fromStatus: 'sealed', toStatus: 'open' }, at);
          return { status: 200, body: { ok: true, boxId, status: 'open', sealCode: oldSeal.code, eventId: event.id, at, seq: event.seq } };
        },
      });
      return;
    }

    // ---------- 写命令：扫码核对封签 ----------
    if (method === 'POST' && p.length === 3 && p[0] === 'boxes' && p[2] === 'scan') {
      const boxId = p[1];
      const body = await readBody(req);
      await mutate(res, user, {
        roles: ['receiver'], action: 'scan', body,
        payload: (b) => ({ boxId, scanCode: typeof b.scanCode === 'string' ? b.scanCode.trim() : null }),
        handler: (draft, b, actor, requestId, at) => {
          const box = findBox(draft, boxId);
          const scanCode = typeof b.scanCode === 'string' ? b.scanCode.trim() : '';
          if (!scanCode) throw new ApiError(400, 'BAD_REQUEST', 'scanCode required');
          if (box.status !== 'sealed' || !box.seal) throw new ApiError(409, 'INVALID_STATE', 'box is not sealed');
          if (scanCode === box.seal.code) {
            const event = appendAudit(draft, box, actor, 'scan_checked', requestId, { scanCode, match: true, boxStatus: box.status }, at);
            return { status: 200, body: { ok: true, match: true, boxId, status: 'sealed', eventId: event.id, at, seq: event.seq } };
          }
          const discrepancy: Discrepancy = {
            id: 'disc-' + String((draft.counters.discrepancy += 1)).padStart(5, '0'),
            kind: 'seal_mismatch', itemId: null, reasonCode: 'SEAL_MISMATCH', note: null,
            flaggedBy: actor.id, flaggedAt: at, status: 'open', decision: null, resolvedBy: null, resolvedAt: null, reason: null,
          };
          box.discrepancies.push(discrepancy);
          box.status = 'pending_review';
          const event = appendAudit(draft, box, actor, 'scan_checked', requestId, { scanCode, match: false, boxStatus: 'pending_review', discrepancyId: discrepancy.id }, at);
          return { status: 200, body: { ok: true, match: false, boxId, status: 'pending_review', discrepancyId: discrepancy.id, eventId: event.id, at, seq: event.seq } };
        },
      });
      return;
    }

    // ---------- 写命令：逐件到达登记 ----------
    if (method === 'POST' && p.length === 5 && p[0] === 'boxes' && p[2] === 'items' && p[4] === 'arrival') {
      const boxId = p[1];
      const itemId = p[3];
      const body = await readBody(req);
      await mutate(res, user, {
        roles: ['receiver'], action: 'arrival', body,
        payload: (b) => ({ boxId, itemId, result: b.result, reasonCode: b.result === 'discrepancy' ? b.reasonCode : null, note: b.result === 'discrepancy' && b.note !== undefined ? b.note : null }),
        handler: (draft, b, actor, requestId, at) => {
          const box = findBox(draft, boxId);
          const item = box.items.find((i) => i.id === itemId);
          if (!item) throw new ApiError(404, 'NOT_FOUND', 'item not in box');
          if (b.result !== 'arrived_ok' && b.result !== 'discrepancy') throw new ApiError(400, 'BAD_REQUEST', 'result must be arrived_ok or discrepancy');
          if (b.note !== undefined && b.note !== null && typeof b.note !== 'string') throw new ApiError(400, 'BAD_REQUEST', 'note must be string');
          const note = b.note === undefined || b.note === null ? null : (b.note as string);
          if (note !== null && [...note].length > 300) throw new ApiError(400, 'BAD_REQUEST', 'note exceeds 300 characters');
          if (b.result === 'discrepancy' && (typeof b.reasonCode !== 'string' || !ITEM_REASONS.has(b.reasonCode))) throw new ApiError(400, 'INVALID_REASON_CODE', 'reason code not allowed');
          if (box.status !== 'sealed') throw new ApiError(409, 'INVALID_STATE', 'box must be sealed');
          let discrepancyId: string | null = null;
          if (b.result === 'arrived_ok') {
            item.arrival = { status: 'arrived_ok', reasonCode: null, note: null, by: actor.id, at };
            if (box.items.every((i) => i.arrival.status === 'arrived_ok')) box.status = 'received';
          } else {
            const reasonCode = b.reasonCode as string;
            item.arrival = { status: 'discrepancy', reasonCode, note, by: actor.id, at };
            box.status = 'pending_review';
            const discrepancy: Discrepancy = {
              id: 'disc-' + String((draft.counters.discrepancy += 1)).padStart(5, '0'),
              kind: 'item', itemId, reasonCode, note, flaggedBy: actor.id, flaggedAt: at,
              status: 'open', decision: null, resolvedBy: null, resolvedAt: null, reason: null,
            };
            box.discrepancies.push(discrepancy);
            discrepancyId = discrepancy.id;
          }
          const data: Record<string, unknown> = { itemId, result: b.result, boxStatus: box.status };
          if (discrepancyId) { data.reasonCode = b.reasonCode; data.note = note; data.discrepancyId = discrepancyId; }
          const event = appendAudit(draft, box, actor, 'arrival_recorded', requestId, data, at);
          return { status: 200, body: { ok: true, boxId, itemId, result: b.result, boxStatus: box.status, discrepancyId, eventId: event.id, at, seq: event.seq } };
        },
      });
      return;
    }

    // ---------- 写命令：主管复核差异 ----------
    if (method === 'POST' && p.length === 4 && p[0] === 'boxes' && p[2] === 'reviews') {
      const boxId = p[1];
      const discrepancyId = p[3];
      const body = await readBody(req);
      await mutate(res, user, {
        roles: ['supervisor'], action: 'review', body,
        payload: (b) => ({ boxId, discrepancyId, decision: b.decision, reason: typeof b.reason === 'string' ? b.reason.trim() : null }),
        handler: (draft, b, actor, requestId, at) => {
          const box = findBox(draft, boxId);
          const disc = box.discrepancies.find((d) => d.id === discrepancyId);
          if (!disc) throw new ApiError(404, 'NOT_FOUND', 'discrepancy not in box');
          if (b.decision !== 'return' && b.decision !== 'release') throw new ApiError(400, 'BAD_REQUEST', 'decision must be return or release');
          const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
          if (!reason || [...reason].length > 500) throw new ApiError(400, 'REASON_REQUIRED', 'reason required (max 500 chars)');
          if (box.status !== 'pending_review' || disc.status !== 'open') throw new ApiError(409, 'INVALID_STATE', 'discrepancy is not open');
          if (actor.id === disc.flaggedBy) throw new ApiError(403, 'SAME_ACCOUNT', 'reviewer must differ from the flagging account');
          const decision = b.decision as 'return' | 'release';
          for (const d of box.discrepancies) {
            if (d.status === 'open') { d.status = 'resolved'; d.decision = decision; d.resolvedBy = actor.id; d.resolvedAt = at; d.reason = reason; }
          }
          box.status = decision === 'return' ? 'returned' : 'received';
          const event = appendAudit(draft, box, actor, 'review_decided', requestId, { discrepancyId, decision, reason, boxStatus: box.status }, at);
          return { status: 200, body: { ok: true, boxId, discrepancyId, decision, boxStatus: box.status, eventId: event.id, at, seq: event.seq } };
        },
      });
      return;
    }

    throw new ApiError(404, 'NOT_FOUND', 'unknown route');
  }

  return async function api(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await handle(req, res);
    } catch (error) {
      if (error instanceof ApiError) {
        json(res, error.status, { error: { code: error.code, message: error.message } });
        return;
      }
      console.error('unhandled error', error);
      json(res, 500, { error: { code: 'INTERNAL', message: 'internal error' } });
    }
  };
}