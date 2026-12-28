// 旧版桌面点交簿服务端（starter）：存在任务书列出的真实缺陷，供做题者修复。
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';

interface SeedUser { id: string; username: string; password: string; name: string; role: string }
interface SeedItem { id: string; code: string; name: string }
interface SeedBox { id: string; code: string; title: string; tourId: string; items: SeedItem[] }
interface SeedFile { version: string; tour: { id: string; name: string; venue: string }; users: SeedUser[]; boxes: SeedBox[] }
interface LegacyItem { id: string; code: string; name: string; checked: boolean; anomaly: boolean; arrival: string; reasonCode: string | null; note: string | null }
interface LegacyBox { id: string; code: string; title: string; tourId: string; status: string; note: string | null; sealCode: string | null; seal: { code: string; by: string; at: string } | null; items: LegacyItem[] }
interface LegacyAudit { id: string; boxId: string; type: string; at: string; actorId: string; sealCode?: string; note?: string | null }
interface LegacyState { version: string; tour: { id: string; name: string; venue: string }; users: SeedUser[]; boxes: LegacyBox[]; audit: LegacyAudit[] }

const dataDir = resolve(process.env.DATA_DIR || '.data');
const seedPath = resolve(process.env.SEED_PATH || 'seed/seed.json');
const dataFile = join(dataDir, 'store.json');

function loadState(): LegacyState {
  if (existsSync(dataFile)) return JSON.parse(readFileSync(dataFile, 'utf8')) as LegacyState;
  const seed = JSON.parse(readFileSync(seedPath, 'utf8')) as SeedFile;
  return {
    version: seed.version, tour: seed.tour, users: seed.users, audit: [],
    boxes: seed.boxes.map((b) => ({
      id: b.id, code: b.code, title: b.title, tourId: b.tourId, status: 'open', note: null, sealCode: null, seal: null,
      items: b.items.map((it) => ({ id: it.id, code: it.code, name: it.name, checked: false, anomaly: false, arrival: 'pending', reasonCode: null, note: null })),
    })),
  };
}

let state: LegacyState = loadState();
let chain: Promise<void> = Promise.resolve();
function save(): void {
  mkdirSync(dataDir, { recursive: true });
  const tmp = dataFile + '.tmp';
  writeFileSync(tmp, JSON.stringify(state), 'utf8');
  renameSync(tmp, dataFile);
}
async function mutate<T>(fn: () => T): Promise<T> {
  let release!: () => void;
  const previous = chain;
  chain = new Promise<void>((r) => { release = r; });
  await previous;
  try { const out = fn(); save(); return out; } finally { release(); }
}
const sessions = new Map<string, string>();

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
function bad(res: ServerResponse, status: number, code: string, message: string): void { json(res, status, { error: { code, message } }); }
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const pre = (req as unknown as { body?: unknown }).body;
  if (pre && typeof pre === 'object' && !Array.isArray(pre) && !Buffer.isBuffer(pre)) return pre as Record<string, unknown>;
  if (typeof pre === 'string' && pre.trim()) { try { return JSON.parse(pre) as Record<string, unknown>; } catch { return {}; } }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try { return JSON.parse(raw) as Record<string, unknown>; } catch { return {}; }
}

export async function api(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', 'http://function.invalid');
    const segs = url.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
    if (segs[0] !== 'api') return bad(res, 404, 'NOT_FOUND', 'unknown route');
    const p = segs.slice(1);
    if (method === 'GET' && p.length === 1 && p[0] === 'health') return json(res, 200, { ok: true, backend: 'legacy-desktop-sim', seeded: true });
    if (method === 'POST' && p.length === 1 && p[0] === 'login') {
      const body = await readBody(req);
      const found = state.users.find((u) => u.username === body.username && u.password === body.password);
      if (!found) return bad(res, 401, 'INVALID_CREDENTIALS', 'username or password incorrect');
      const token = randomBytes(24).toString('hex');
      sessions.set(token, found.id);
      return json(res, 200, { token, user: { id: found.id, name: found.name, role: found.role } });
    }
    const tokenHeader = req.headers['x-session'];
    const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
    const userId = token ? sessions.get(token) : undefined;
    const me = userId ? state.users.find((u) => u.id === userId) : undefined;
    if (!me) return bad(res, 401, 'UNAUTHENTICATED', 'login required');
    if (method === 'POST' && p.length === 1 && p[0] === 'logout') { sessions.delete(token as string); return json(res, 200, { ok: true }); }
    if (method === 'GET' && p.length === 1 && p[0] === 'me') return json(res, 200, { user: { id: me.id, name: me.name, role: me.role } });
    if (method === 'GET' && p.length === 1 && p[0] === 'tours') return json(res, 200, { tours: [state.tour] });
    // 旧缺陷：整表拉取，忽略过滤条件，一次返回 6 箱 72 件。
    if (method === 'GET' && p.length === 1 && p[0] === 'boxes') return json(res, 200, { boxes: state.boxes });
    if (method === 'GET' && p.length === 2 && p[0] === 'boxes') {
      const box = state.boxes.find((b) => b.id === p[1]);
      if (!box) return bad(res, 404, 'NOT_FOUND', 'box not found');
      return json(res, 200, { box });
    }
    if (method === 'GET' && p.length === 1 && p[0] === 'audit') return json(res, 200, { events: state.audit });
    // 旧缺陷：备注任何登录角色可改，无幂等。
    if (method === 'PATCH' && p.length === 3 && p[0] === 'boxes' && p[2] === 'note') {
      const body = await readBody(req);
      const box = state.boxes.find((b) => b.id === p[1]);
      if (!box) return bad(res, 404, 'NOT_FOUND', 'box not found');
      const note = body.note === undefined ? null : (body.note as string | null);
      await mutate(() => {
        box.note = note;
        state.audit.push({ id: 'lg-' + (state.audit.length + 1), boxId: box.id, type: 'note_updated', at: new Date().toISOString(), actorId: me.id, note });
      });
      return json(res, 200, { ok: true, boxId: box.id, note });
    }
    // 旧缺陷：相信客户端清单与时间、不验核对/唯一性/状态/角色、每次调用覆盖并追加审计。
    if (method === 'POST' && p.length === 3 && p[0] === 'boxes' && p[2] === 'seal') {
      const body = await readBody(req);
      const box = state.boxes.find((b) => b.id === p[1]);
      if (!box) return bad(res, 404, 'NOT_FOUND', 'box not found');
      const sealCode = typeof body.sealCode === 'string' && body.sealCode.trim() ? body.sealCode.trim() : null;
      if (!sealCode) return bad(res, 400, 'BAD_REQUEST', 'sealCode required');
      const sealedAt = typeof body.sealedAt === 'string' && body.sealedAt ? body.sealedAt : new Date().toISOString();
      const checked = Array.isArray(body.items) ? body.items : [];
      await mutate(() => {
        for (const it of box.items) it.checked = checked.includes(it.id);
        box.status = 'sealed';
        box.sealCode = sealCode;
        box.seal = { code: sealCode, by: me.id, at: sealedAt };
        state.audit.push({ id: 'lg-' + (state.audit.length + 1), boxId: box.id, type: 'seal', at: sealedAt, actorId: me.id, sealCode });
      });
      return json(res, 200, { ok: true, boxId: box.id, status: 'sealed', sealCode, at: sealedAt });
    }
    return bad(res, 404, 'NOT_FOUND', 'unknown route');
  } catch (error) {
    console.error('legacy unhandled', error);
    bad(res, 500, 'INTERNAL', 'internal error');
  }
}
