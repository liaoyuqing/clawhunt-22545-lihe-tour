// 30 并发读 + 幂等重放压测：统计 5xx 与延迟分位，判定 P95 <= 1200ms 且无 5xx。
export interface SoakOptions { apiBase: string; seconds: number; concurrency: number; supToken: string; escToken: string; replayBody: Record<string, unknown> }
export interface SoakResult {
  seconds: number; concurrency: number; requests: number; ok: number; nonOk: number; status5xx: number;
  rps: number; p50Ms: number; p95Ms: number; p99Ms: number; maxMs: number; avgMs: number;
  thresholdP95Ms: number; pass: boolean; statusCounts: Record<string, number>; sampleErrors: string[];
}

async function timedFetch(url: string, init: RequestInit): Promise<{ status: number; ms: number; error?: string }> {
  const t0 = performance.now();
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) });
    await res.arrayBuffer();
    return { status: res.status, ms: performance.now() - t0 };
  } catch (e) {
    return { status: 0, ms: performance.now() - t0, error: e instanceof Error ? e.message : String(e) };
  }
}
function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
  return sorted[idx];
}

export async function runSoak(opts: SoakOptions): Promise<SoakResult> {
  const { apiBase, seconds, concurrency, supToken, escToken, replayBody } = opts;
  const latencies: number[] = [];
  const statusCounts: Record<string, number> = {};
  const sampleErrors: string[] = [];
  let requests = 0; let nonOk = 0; let status5xx = 0; let running = true;
  const deadline = Date.now() + seconds * 1000;
  const readHeaders = { 'x-session': supToken };
  const writeHeaders = { 'content-type': 'application/json', 'x-session': escToken };
  const replayJson = JSON.stringify(replayBody);
  const reads: Array<() => Promise<{ status: number; ms: number; error?: string }>> = [
    () => timedFetch(apiBase + '/api/boxes', { method: 'GET', headers: readHeaders }),
    () => timedFetch(apiBase + '/api/boxes?status=sealed', { method: 'GET', headers: readHeaders }),
    () => timedFetch(apiBase + '/api/boxes/box-a', { method: 'GET', headers: readHeaders }),
    () => timedFetch(apiBase + '/api/boxes/box-a/audit', { method: 'GET', headers: readHeaders }),
    () => timedFetch(apiBase + '/api/export.csv', { method: 'GET', headers: readHeaders }),
    () => timedFetch(apiBase + '/api/boxes/box-a', { method: 'GET', headers: readHeaders }),
  ];
  async function worker(index: number): Promise<void> {
    let i = index;
    while (running && Date.now() < deadline) {
      const useWrite = i % 10 === 9;
      const result = useWrite
        ? await timedFetch(apiBase + '/api/boxes/box-a/seal', { method: 'POST', headers: writeHeaders, body: replayJson })
        : await reads[i % reads.length]();
      requests += 1; latencies.push(result.ms);
      const key = String(result.status); statusCounts[key] = (statusCounts[key] ?? 0) + 1;
      if (result.status >= 500) status5xx += 1;
      if (result.status !== 200) { nonOk += 1; if (sampleErrors.length < 8) sampleErrors.push(`${result.status} ${result.error ?? ''}`); }
      i += concurrency;
    }
  }
  await Promise.all(Array.from({ length: concurrency }, (_, idx) => worker(idx)));
  running = false;
  latencies.sort((a, b) => a - b);
  const sum = latencies.reduce((a, b) => a + b, 0);
  const p95 = quantile(latencies, 0.95);
  return {
    seconds, concurrency, requests, ok: requests - nonOk, nonOk, status5xx,
    rps: Number((requests / Math.max(1, seconds)).toFixed(1)),
    p50Ms: Number(quantile(latencies, 0.5).toFixed(1)), p95Ms: Number(p95.toFixed(1)), p99Ms: Number(quantile(latencies, 0.99).toFixed(1)),
    maxMs: Number((latencies[latencies.length - 1] ?? 0).toFixed(1)), avgMs: Number((sum / Math.max(1, latencies.length)).toFixed(1)),
    thresholdP95Ms: 1200, pass: status5xx === 0 && nonOk === 0 && p95 <= 1200, statusCounts, sampleErrors,
  };
}
