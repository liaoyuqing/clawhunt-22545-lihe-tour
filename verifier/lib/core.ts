// Black-box verifier core helpers: assertions, CSV parsing, timing, rubric evaluation.
export interface CheckSpec {
  id: string; group: string; name: string; gate: boolean;
  fn: () => Promise<string | void> | string | void;
}
export interface CheckResult { id: string; group: string; name: string; pass: boolean; detail: string; durationMs: number }
export interface RubricItem { id: string; group?: string; criterion: string; checkIds: string[] }
export interface RubricResult { items: { id: string; criterion: string; pass: boolean; checkIds: string[]; detail?: string }[]; passed: number; total: number; allYes: boolean }

export function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
export function canonJson(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonJson).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v as Record<string, unknown>).sort().map((k) => JSON.stringify(k) + ':' + canonJson((v as Record<string, unknown>)[k])).join(',') + '}';
  return JSON.stringify(v);
}
export function deepEqual(a: unknown, b: unknown): boolean {
  return canonJson(a) === canonJson(b);
}
export function eq(actual: unknown, expected: unknown, label: string): void {
  if (!deepEqual(actual, expected)) {
    throw new Error(label + ': expected ' + JSON.stringify(expected)?.slice(0, 400) + ', got ' + JSON.stringify(actual)?.slice(0, 400));
  }
}
export function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }
export function r4(n: number): number { return Math.round(n * 100) / 100; }
export function parseJsonSafe(text: string): any { try { return JSON.parse(text); } catch { return undefined; } }

// RFC 4180 CSV parser (comma delimiter, quoted fields, doubled quotes, LF/CRLF, embedded newlines).
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; } else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); cur = ''; rows.push(row); row = []; }
    else if (c !== '\r') cur += c;
  }
  if (cur.length || row.length) { row.push(cur); rows.push(row); }
  const nonEmpty = rows.filter((r) => r.length > 1 || (r[0] ?? '') !== '');
  // A trailing newline yields no extra row because the if above only pushes when content pending.
  return nonEmpty;
}

export function csvRows(text: string): { header: string[]; rows: string[][] } {
  const all = parseCsv(text);
  assert(all.length > 0, 'CSV has no rows');
  return { header: all[0], rows: all.slice(1) };
}

export function isIsoTime(s: unknown): boolean { return typeof s === 'string' && !Number.isNaN(Date.parse(s)) && /^\d{4}-\d{2}-\d{2}T/.test(s); }
export function nearNow(iso: unknown, toleranceMs: number): { ok: boolean; skewMs: number } {
  if (!isIsoTime(iso)) return { ok: false, skewMs: NaN };
  const skewMs = Math.abs(Date.parse(iso as string) - Date.now());
  return { ok: skewMs <= toleranceMs, skewMs };
}
export const REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/;
export const SEAL_CODE_RE = /^[A-Z0-9][A-Z0-9-]{7,31}$/;

export async function poll<T>(fn: () => Promise<T>, pred: (v: T) => boolean, timeoutMs: number, label: string, intervalMs = 80): Promise<T> {
  const end = Date.now() + timeoutMs; let last: T | undefined;
  while (Date.now() < end) {
    try { last = await fn(); if (pred(last)) return last; } catch { /* retry */ }
    await sleep(intervalMs);
  }
  throw new Error('poll timed out after ' + timeoutMs + 'ms: ' + label + (last !== undefined ? ' last=' + JSON.stringify(last).slice(0, 300) : ''));
}

// Runs check specs sequentially; never throws for a check failure.
export async function runSpecs(specs: CheckSpec[], opts: { gate?: boolean; log: (s: string) => void; shouldStop?: () => boolean }): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const spec of specs) {
    if (opts.gate && !spec.gate) continue;
    if (opts.shouldStop && opts.shouldStop()) {
      out.push({ id: spec.id, group: spec.group, name: spec.name, pass: false, detail: '未执行：前置基础设施失败', durationMs: 0 });
      opts.log('SKIP ' + spec.id + ' :: 未执行（基础设施失败）');
      continue;
    }
    const t0 = performance.now(); let pass = false; let detail = '';
    try { const d = await spec.fn(); pass = true; detail = d ? String(d) : 'ok'; }
    catch (e) { detail = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 1600); }
    const durationMs = Math.round(performance.now() - t0);
    out.push({ id: spec.id, group: spec.group, name: spec.name, pass, detail, durationMs });
    opts.log((pass ? 'PASS ' : 'FAIL ') + spec.id + ' [' + spec.group + '] ' + spec.name + ' :: ' + detail + ' (' + durationMs + 'ms)');
  }
  return out;
}

export function evaluateRubric(items: RubricItem[], checks: CheckResult[]): RubricResult {
  const byId = new Map(checks.map((c) => [c.id, c]));
  const outItems = items.map((it) => {
    const missing: string[] = []; const failed: string[] = [];
    for (const cid of it.checkIds) {
      const c = byId.get(cid);
      if (!c) missing.push(cid); else if (!c.pass) failed.push(cid);
    }
    const pass = it.checkIds.length > 0 && missing.length === 0 && failed.length === 0;
    let detail: string | undefined;
    if (!pass) {
      const parts: string[] = [];
      if (missing.length) parts.push('未测/未执行: ' + missing.join(','));
      for (const cid of failed) parts.push(cid + ': ' + (byId.get(cid)?.detail || 'fail').slice(0, 220));
      detail = parts.join(' | ');
    }
    return { id: it.id, criterion: it.criterion, pass, checkIds: it.checkIds, ...(detail ? { detail } : {}) };
  });
  const passed = outItems.filter((i) => i.pass).length;
  return { items: outItems, passed, total: outItems.length, allYes: outItems.length > 0 && passed === outItems.length };
}
