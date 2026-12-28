// 演示账号会话：随机 token 仅保存在进程内（与参考解一致：服务重启后需重新登录）。

import { randomBytes } from 'node:crypto';
import { users } from './store';
import type { User } from './types';

const sessions = new Map<string, string>();

export function authenticate(username: string, password: string): User | null {
  const user = users.find((candidate) => candidate.username === username);
  if (!user || user.password !== password) return null;
  return user;
}

export function startSession(userId: string): string {
  let token = '';
  do {
    token = randomBytes(24).toString('hex');
  } while (sessions.has(token));
  sessions.set(token, userId);
  return token;
}

export function endSession(token: string | undefined): void {
  if (token) sessions.delete(token);
}

export function userForToken(token: string | undefined): User | null {
  if (!token) return null;
  const userId = sessions.get(token);
  if (!userId) return null;
  return users.find((candidate) => candidate.id === userId) ?? null;
}
