// 同源反向代理：把浏览器对 /api/* 的请求转发给 Functions Framework 函数服务。
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';

const base = (): string => env.API_BASE_URL || 'http://127.0.0.1:8085';

const forward: RequestHandler = async ({ request, params, url }) => {
  const target = `${base()}/api/${params.path}${url.search}`;
  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('connection');
  headers.delete('content-length');
  let body: ArrayBuffer | undefined;
  if (request.method !== 'GET' && request.method !== 'HEAD') body = await request.arrayBuffer();
  const upstream = await fetch(target, { method: request.method, headers, body, redirect: 'manual' });
  const outHeaders = new Headers(upstream.headers);
  outHeaders.delete('content-encoding');
  outHeaders.delete('content-length');
  outHeaders.delete('transfer-encoding');
  return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
};

export const GET = forward;
export const POST = forward;
export const PATCH = forward;
export const PUT = forward;
export const DELETE = forward;
export const HEAD = forward;
export const OPTIONS = forward;
