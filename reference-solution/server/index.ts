// Functions Framework 入口：导出名为 api 的 HTTP 函数，供 functions-framework 加载。
import { resolve } from 'node:path';
import { createApp } from './app';
import { Store } from './store';

const dataDir = resolve(process.env.DATA_DIR || '.data');
const seedPath = resolve(process.env.SEED_PATH || 'seed/seed.json');
const store = new Store(dataDir, seedPath);
export const api = createApp(store);
