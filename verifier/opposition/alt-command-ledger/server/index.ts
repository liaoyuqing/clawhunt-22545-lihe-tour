// HTTP 函数入口：认证、角色、路由、读取接口与 CSV；写命令交给命令账本执行器。
// 导出名 api 由 @google-cloud/functions-framework 以 --target=api 加载。

import type { HttpFunction, Request, Response } from '@google-cloud/functions-framework';
import { authenticate, endSession, startSession, userForToken } from './auth';
import { csvLine } from './csv';
import { boxDetail, boxSummary } from './domain';
import { ApiError, fail } from './errors';
import { executeBoxCommand, type BoxCommand } from './ledger';
import {
  arrivalCommand,
  checkCommand,
  noteCommand,
  reviewCommand,
  scanCommand,
  sealCommand,
  unsealCommand,
} from './projections';
import { state, tours, transact } from './store';
import type { BoxRecord, PublicUser, Role, User } from './types';

const REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/;
const VALID_STATUSES = new Set<string>(['open', 'sealed', 'pending_review', 'received', 'returned']);
const HANDOVER_COLUMNS = [
  'tour',
  'boxCode',
  'boxTitle',
  'boxStatus',
  'itemId',
  'itemCode',
  'itemName',
  'checked',
  'anomaly',
  'arrival',
  'reasonCode',
  'sealCode',
  'note',
];
const AUDIT_COLUMNS = [
  'tour',
  'boxCode',
  'seq',
  'eventId',
  'type',
  'actorId',
  'actorRole',
  'at',
  'requestId',
  'data',
];

function sendJson(res: Response, status: number, payload: unknown): void {
  res.status(status).json(payload);
}

function sendError(res: Response, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
}

function publicUser(user: User): PublicUser {
  return { id: user.id, name: user.name, role: user.role };
}

function sessionToken(req: Request): string | undefined {
  const raw = req.headers['x-session'];
  if (Array.isArray(raw)) return raw[0];
  return typeof raw === 'string' ? raw : undefined;
}

function requireRole(actor: User, roles: Role[]): void {
  if (!roles.includes(actor.role)) fail(403, 'FORBIDDEN', 'role not allowed');
}

/** 函数框架已为 application/json 解析 req.body；这里对字符串/Buffer/空体做兜底。 */
function requestBody(req: Request): Record<string, unknown> {
  let body: unknown = req.body;
  if (typeof body === 'string') {
    if (body.trim() === '') return {};
    try {
      body = JSON.parse(body);
    } catch {
      fail(400, 'BAD_REQUEST', 'invalid JSON body');
    }
  } else if (Buffer.isBuffer(body)) {
    const text = body.toString('utf8');
    if (text.trim() === '') return {};
    try {
      body = JSON.parse(text);
    } catch {
      fail(400, 'BAD_REQUEST', 'invalid JSON body');
    }
  }
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) return {};
  return body as Record<string, unknown>;
}

function requestIdOf(body: Record<string, unknown>): string {
  const value = body.requestId;
  if (typeof value !== 'string' || !REQUEST_ID_RE.test(value)) {
    fail(400, 'REQUEST_ID_REQUIRED', 'requestId missing or malformed');
  }
  return value;
}

function decodeId(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function findBox(boxId: string): BoxRecord {
  const box = state.boxes.find((candidate) => candidate.id === boxId);
  if (!box) fail(404, 'NOT_FOUND', 'box not found');
  return box;
}

interface BoxFilter {
  tour: string;
  status: string;
  q: string;
}

function readBoxFilter(url: URL): BoxFilter {
  return {
    tour: url.searchParams.get('tour') ?? '',
    status: url.searchParams.get('status') ?? '',
    q: url.searchParams.get('q') ?? '',
  };
}

/** 列表与手递 CSV 共用筛选：tour 精确、status 精确（非法值 400）、q 对 code/title/note 不区分大小写包含。 */
function selectBoxes(filter: BoxFilter): BoxRecord[] {
  if (filter.status && !VALID_STATUSES.has(filter.status)) {
    fail(400, 'BAD_REQUEST', 'unknown status filter');
  }
  const needle = filter.q.toLowerCase();
  return state.boxes
    .filter((box) => {
      if (filter.tour && box.tourId !== filter.tour) return false;
      if (filter.status && box.status !== filter.status) return false;
      if (needle) {
        const inCode = box.code.toLowerCase().includes(needle);
        const inTitle = box.title.toLowerCase().includes(needle);
        const inNote = typeof box.note === 'string' && box.note.toLowerCase().includes(needle);
        if (!inCode && !inTitle && !inNote) return false;
      }
      return true;
    })
    .sort((left, right) => left.code.localeCompare(right.code));
}

function eventsForBox(boxId: string): typeof state.audit {
  return state.audit.filter((event) => event.boxId === boxId).sort((left, right) => left.seq - right.seq);
}

function buildHandoverCsv(boxes: BoxRecord[]): string {
  let output = csvLine(HANDOVER_COLUMNS);
  for (const box of boxes) {
    const sealCode = box.seal ? box.seal.code : '';
    for (const item of box.items) {
      output += csvLine([
        box.tourId,
        box.code,
        box.title,
        box.status,
        item.id,
        item.code,
        item.name,
        item.check.checked ? 'true' : 'false',
        item.check.anomaly ? 'true' : 'false',
        item.arrival.status,
        item.arrival.reasonCode ?? '',
        sealCode,
        box.note ?? '',
      ]);
    }
  }
  return output;
}

function buildAuditCsv(boxes: BoxRecord[]): string {
  let output = csvLine(AUDIT_COLUMNS);
  const ordered = [...boxes].sort((left, right) => left.code.localeCompare(right.code));
  for (const box of ordered) {
    for (const event of eventsForBox(box.id)) {
      output += csvLine([
        box.tourId,
        box.code,
        event.seq,
        event.id,
        event.type,
        event.actorId,
        event.actorRole,
        event.at,
        event.requestId,
        JSON.stringify(event.data),
      ]);
    }
  }
  return output;
}

function sendCsv(res: Response, csv: string, filename: string): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '"');
  res.send(csv);
}

async function writeCommand<P>(
  res: Response,
  actor: User,
  body: Record<string, unknown>,
  boxId: string,
  command: BoxCommand<P>,
): Promise<void> {
  const requestId = requestIdOf(body);
  const receipt = await transact(() => executeBoxCommand(command, { boxId, actor, requestId, body }));
  sendJson(res, 200, receipt);
}

async function handleRequest(req: Request, res: Response): Promise<void> {
  const url = new URL(req.url || '/', 'http://localhost');
  const method = (req.method || 'GET').toUpperCase();
  const pathname = url.pathname;

  // ---- 公共接口 ----
  if (method === 'POST' && pathname === '/api/login') {
    const body = requestBody(req);
    const username = body.username;
    const supplied = body.password;
    if (
      typeof username !== 'string' ||
      typeof supplied !== 'string' ||
      username.length === 0 ||
      supplied.length === 0
    ) {
      fail(400, 'BAD_REQUEST', 'username and password required');
    }
    const user = authenticate(username, supplied);
    if (!user) fail(401, 'INVALID_CREDENTIALS', 'username or password incorrect');
    const token = startSession(user.id);
    sendJson(res, 200, { token, user: publicUser(user) });
    return;
  }
  if (method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, backend: 'local-firestore-sim', seeded: true });
    return;
  }

  // ---- 其余路径先认证（未知路由未登录同样 401） ----
  const token = sessionToken(req);
  const actor = userForToken(token);
  if (!actor) fail(401, 'UNAUTHENTICATED', 'login required');

  if (method === 'POST' && pathname === '/api/logout') {
    // 契约：logout 只需已登录，不要求 requestId（与参考解黑盒行为一致）。
    endSession(token);
    sendJson(res, 200, { ok: true });
    return;
  }
  if (method === 'GET' && pathname === '/api/me') {
    sendJson(res, 200, { user: publicUser(actor) });
    return;
  }
  if (method === 'GET' && pathname === '/api/tours') {
    sendJson(res, 200, { tours });
    return;
  }

  // ---- 读取接口 ----
  if (method === 'GET' && pathname === '/api/boxes') {
    const boxes = selectBoxes(readBoxFilter(url));
    sendJson(res, 200, { boxes: boxes.map(boxSummary) });
    return;
  }
  if (method === 'GET' && pathname === '/api/export.csv') {
    requireRole(actor, ['supervisor']);
    const boxes = selectBoxes(readBoxFilter(url));
    sendCsv(res, buildHandoverCsv(boxes), 'lihe-handover.csv');
    return;
  }
  if (method === 'GET' && pathname === '/api/audit/export.csv') {
    requireRole(actor, ['supervisor']);
    const tourFilter = url.searchParams.get('tour') ?? '';
    const boxes = state.boxes.filter((box) => !tourFilter || box.tourId === tourFilter);
    sendCsv(res, buildAuditCsv(boxes), 'lihe-audit.csv');
    return;
  }

  const boxDetailMatch = /^\/api\/boxes\/([^/]+)$/.exec(pathname);
  if (method === 'GET' && boxDetailMatch) {
    const box = findBox(decodeId(boxDetailMatch[1]));
    sendJson(res, 200, { box: boxDetail(box) });
    return;
  }
  const boxAuditMatch = /^\/api\/boxes\/([^/]+)\/audit$/.exec(pathname);
  if (method === 'GET' && boxAuditMatch) {
    const box = findBox(decodeId(boxAuditMatch[1]));
    sendJson(res, 200, { events: eventsForBox(box.id) });
    return;
  }

  // ---- 写命令（角色 → requestId → 资源 → 字段 → 幂等 → 业务状态 → 投影） ----
  const noteMatch = /^\/api\/boxes\/([^/]+)\/note$/.exec(pathname);
  if (method === 'PATCH' && noteMatch) {
    requireRole(actor, ['supervisor', 'escort']);
    await writeCommand(res, actor, requestBody(req), decodeId(noteMatch[1]), noteCommand);
    return;
  }

  const checkMatch = /^\/api\/boxes\/([^/]+)\/check$/.exec(pathname);
  if (method === 'POST' && checkMatch) {
    requireRole(actor, ['escort']);
    await writeCommand(res, actor, requestBody(req), decodeId(checkMatch[1]), checkCommand);
    return;
  }

  const sealMatch = /^\/api\/boxes\/([^/]+)\/seal$/.exec(pathname);
  if (method === 'POST' && sealMatch) {
    requireRole(actor, ['escort']);
    await writeCommand(res, actor, requestBody(req), decodeId(sealMatch[1]), sealCommand);
    return;
  }

  const unsealMatch = /^\/api\/boxes\/([^/]+)\/unseal$/.exec(pathname);
  if (method === 'POST' && unsealMatch) {
    requireRole(actor, ['supervisor']);
    await writeCommand(res, actor, requestBody(req), decodeId(unsealMatch[1]), unsealCommand);
    return;
  }

  const scanMatch = /^\/api\/boxes\/([^/]+)\/scan$/.exec(pathname);
  if (method === 'POST' && scanMatch) {
    requireRole(actor, ['receiver']);
    await writeCommand(res, actor, requestBody(req), decodeId(scanMatch[1]), scanCommand);
    return;
  }

  const arrivalMatch = /^\/api\/boxes\/([^/]+)\/items\/([^/]+)\/arrival$/.exec(pathname);
  if (method === 'POST' && arrivalMatch) {
    requireRole(actor, ['receiver']);
    const boxId = decodeId(arrivalMatch[1]);
    const itemId = decodeId(arrivalMatch[2]);
    await writeCommand(res, actor, requestBody(req), boxId, arrivalCommand(itemId));
    return;
  }

  const reviewMatch = /^\/api\/boxes\/([^/]+)\/reviews\/([^/]+)$/.exec(pathname);
  if (method === 'POST' && reviewMatch) {
    requireRole(actor, ['supervisor']);
    const boxId = decodeId(reviewMatch[1]);
    const discrepancyId = decodeId(reviewMatch[2]);
    await writeCommand(res, actor, requestBody(req), boxId, reviewCommand(discrepancyId));
    return;
  }

  fail(404, 'NOT_FOUND', 'unknown route');
}

export const api: HttpFunction = (req: Request, res: Response) => {
  return handleRequest(req, res).catch((error: unknown) => {
    if (error instanceof ApiError) {
      if (!res.headersSent) sendError(res, error.status, error.code, error.message);
      else res.end();
      return;
    }
    console.error('[alt-command-ledger] unhandled error', error);
    if (!res.headersSent) sendError(res, 500, 'INTERNAL', 'internal error');
    else res.end();
  });
};
