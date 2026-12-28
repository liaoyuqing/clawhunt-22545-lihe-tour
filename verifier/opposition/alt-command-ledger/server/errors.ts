// 统一错误模型：HTTP 层把 ApiError 序列化为 { error: { code, message } }。

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function fail(status: number, code: string, message: string): never {
  throw new ApiError(status, code, message);
}
