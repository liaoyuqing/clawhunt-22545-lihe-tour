import { Api } from './harness';
import { assert, deepEqual } from './core';

export interface Tokens { sup: string; esc: string; rec: string; cur: string }
export interface HttpCtx { apiUrl: string; api: Api; tokens: () => Promise<Tokens>; rid: (tag: string) => string; shared: Record<string, any> }

export function createHttpCtx(apiUrl: string): HttpCtx {
  const api = new Api(apiUrl); const counters = new Map<string, number>(); let cached: Tokens | undefined;
  return {
    apiUrl, api, shared: {},
    rid: (tag: string) => { const n = (counters.get(tag) ?? 0) + 1; counters.set(tag, n); return 'req-' + tag + '-' + n; },
    tokens: async () => {
      if (!cached) {
        const [sup, esc, rec, cur] = await Promise.all([api.login('sup-01', 'lihe-sup-2026'), api.login('esc-01', 'lihe-esc-2026'), api.login('rec-01', 'lihe-rec-2026'), api.login('cur-01', 'lihe-cur-2026')]);
        cached = { sup: sup.token, esc: esc.token, rec: rec.token, cur: cur.token };
      }
      return cached;
    },
  };
}

export function expectErr(res: { status: number; text: string; json: any }, status: number, code: string, label: string): void {
  assert(res.status === status, label + ': expected HTTP ' + status + ' ' + code + ', got ' + res.status + ' body=' + res.text.slice(0, 300));
  assert(res.json && res.json.error && typeof res.json.error.code === 'string' && typeof res.json.error.message === 'string', label + ': error shape must be {error:{code,message}}, got ' + res.text.slice(0, 250));
  assert(res.json.error.code === code, label + ': expected error code ' + code + ', got ' + res.json.error.code + ' body=' + res.text.slice(0, 300));
}

export function expect400Either(res: { status: number; text: string; json: any }, codes: string[], label: string): string {
  assert(res.status === 400, label + ': expected HTTP 400 (one of ' + codes.join('/') + '), got ' + res.status + ' body=' + res.text.slice(0, 300));
  assert(res.json && res.json.error && typeof res.json.error.code === 'string' && typeof res.json.error.message === 'string', label + ': error shape wrong: ' + res.text.slice(0, 250));
  assert(codes.includes(res.json.error.code), label + ': expected code one of ' + codes.join('/') + ', got ' + res.json.error.code);
  return res.json.error.code;
}

export function boxLetter(boxId: string): string { return boxId.slice(-1).toUpperCase(); }
export function itemIdFor(boxId: string, n: number): string { return 'item-' + boxId.slice(-1).toLowerCase() + '-' + String(n).padStart(2, '0'); }
export function itemCodeFor(boxId: string, n: number): string { return 'LQ-' + boxLetter(boxId) + '-' + String(n).padStart(2, '0'); }
export const BOX_IDS = ['box-a', 'box-b', 'box-c', 'box-d', 'box-e', 'box-f'];

export async function getBox(ctx: HttpCtx, boxId: string, token: string): Promise<any> {
  const r = await ctx.api.raw('GET', '/api/boxes/' + boxId, { token });
  assert(r.status === 200 && r.json && r.json.box, 'GET /api/boxes/' + boxId + ' expected 200 {box}, got ' + r.status + ' ' + r.text.slice(0, 200));
  return r.json.box;
}

export async function getAudit(ctx: HttpCtx, boxId: string, token: string): Promise<any[]> {
  const r = await ctx.api.raw('GET', '/api/boxes/' + boxId + '/audit', { token });
  assert(r.status === 200 && r.json && Array.isArray(r.json.events), 'GET /api/boxes/' + boxId + '/audit expected 200 {events:[...]}, got ' + r.status + ' ' + r.text.slice(0, 200));
  return r.json.events;
}

export async function listBoxes(ctx: HttpCtx, token: string, qs = ''): Promise<any[]> {
  const r = await ctx.api.raw('GET', '/api/boxes' + qs, { token });
  assert(r.status === 200 && r.json && Array.isArray(r.json.boxes), 'GET /api/boxes' + qs + ' expected 200 {boxes:[...]}, got ' + r.status + ' ' + r.text.slice(0, 200));
  return r.json.boxes;
}

export async function checkAll(ctx: HttpCtx, boxId: string, token: string, tag: string): Promise<void> {
  for (let i = 1; i <= 12; i++) {
    const r = await ctx.api.raw('POST', '/api/boxes/' + boxId + '/check', { token, body: { itemId: itemIdFor(boxId, i), checked: true, requestId: ctx.rid(tag) } });
    assert(r.status === 200, 'check ' + boxId + ' item ' + i + ' expected 200, got ' + r.status + ' ' + r.text.slice(0, 200));
  }
}

export async function sealBox(ctx: HttpCtx, boxId: string, token: string, sealCode: string, tag: string, extra: Record<string, unknown> = {}): Promise<any> {
  const r = await ctx.api.raw('POST', '/api/boxes/' + boxId + '/seal', { token, body: { sealCode, requestId: ctx.rid(tag), ...extra } });
  assert(r.status === 200, 'seal ' + boxId + ' expected 200, got ' + r.status + ' ' + r.text.slice(0, 300));
  assert(r.json && r.json.ok === true && r.json.boxId === boxId && r.json.status === 'sealed' && r.json.sealCode === sealCode, 'seal ' + boxId + ' receipt fields wrong: ' + r.text.slice(0, 300));
  return r.json;
}

export function eventsOfType(events: any[], type: string): any[] { return events.filter((e) => e && e.type === type); }
export function assertStrictSeq(events: any[], label: string): void {
  for (let i = 0; i < events.length; i++) assert(events[i].seq === i + 1, label + ': seq not strictly 1..N at index ' + i + ' (got ' + events[i].seq + ')');
}
export function assertPlainObject(v: unknown, label: string): asserts v is Record<string, unknown> {
  assert(v !== null && typeof v === 'object' && !Array.isArray(v), label + ': expected plain object, got ' + JSON.stringify(v)?.slice(0, 120));
}
export function sameJson(a: unknown, b: unknown, label: string): void { assert(deepEqual(a, b), label + ': JSON differs: ' + JSON.stringify(a)?.slice(0, 240) + ' vs ' + JSON.stringify(b)?.slice(0, 240)); }
