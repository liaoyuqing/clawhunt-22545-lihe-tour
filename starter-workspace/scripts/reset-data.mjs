// 重置本地事务数据：删除 DATA_DIR 下的 store.json，下次启动自动从种子装载。
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
const dir = resolve(process.env.DATA_DIR || '.data');
const file = resolve(dir, 'store.json');
if (existsSync(file)) rmSync(file, { force: true });
console.log('DATA_RESET ' + file);
