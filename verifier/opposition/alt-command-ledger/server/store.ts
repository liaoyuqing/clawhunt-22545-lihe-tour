// 持久化事务存储：
//   * 每个成功写命令向 DATA_DIR/store.jsonl 追加一行完整事务记录
//     { command(幂等命令文档), box(投影后的整箱), event(只增审计), next* 计数器 }
//   * 一行即一个原子提交；启动时从种子重放日志恢复投影状态与命令账本。
//   * 写命令通过 transact() 排成串行队列；投影只在内存草稿上进行，日志落盘成功后才切换内存状态。
//   * 日志尾部若因崩溃出现不完整行，启动时截断到最后一条完整记录。

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type {
  AuditEvent,
  BoxRecord,
  CommandRecord,
  ReasonCodeDef,
  SeedFile,
  StoreState,
  Tour,
  User,
} from './types';

const appDir = resolve(__dirname, '..');

function resolveSeedPath(): string {
  const value = process.env.SEED_PATH;
  const fallback = join(appDir, 'seed', 'seed.json');
  if (!value) return fallback;
  if (isAbsolute(value)) return value;
  const fromCwd = resolve(process.cwd(), value);
  if (existsSync(fromCwd)) return fromCwd;
  return resolve(appDir, value);
}

function resolveDataDir(): string {
  const value = process.env.DATA_DIR;
  if (!value) return join(appDir, '.data');
  return isAbsolute(value) ? value : resolve(process.cwd(), value);
}

const seedPath = resolveSeedPath();
const dataDir = resolveDataDir();
const journalPath = join(dataDir, 'store.jsonl');
mkdirSync(dataDir, { recursive: true });

/** 种子原文（账号、巡展、差异代码、初始箱件定义）。 */
export const seed: SeedFile = JSON.parse(readFileSync(seedPath, 'utf8')) as SeedFile;
export const users: User[] = seed.users;
export const tours: Tour[] = seed.tour ? [seed.tour] : [];
export const reasonCodes: ReasonCodeDef[] = seed.reasonCodes ?? [];
export const reasonCodeSet = new Set<string>(reasonCodes.map((reason) => reason.code));

/** 一条已提交事务的持久化记录。 */
export interface JournalEntry {
  n: number;
  command: CommandRecord;
  box: BoxRecord;
  event: AuditEvent;
  nextEventId: number;
  nextDiscrepancyId: number;
}

function freshState(): StoreState {
  return {
    txSeq: 0,
    nextEventId: 1,
    nextDiscrepancyId: 1,
    boxes: seed.boxes.map((box) => ({
      id: box.id,
      code: box.code,
      title: box.title,
      tourId: box.tourId,
      status: 'open' as const,
      note: null,
      items: box.items.map((item) => ({
        id: item.id,
        code: item.code,
        name: item.name,
        check: { checked: false, anomaly: false, note: null, by: null, at: null },
        arrival: { status: 'pending' as const, reasonCode: null, note: null, by: null, at: null },
      })),
      seal: null,
      revokedSeals: [],
      discrepancies: [],
      auditSeq: 0,
    })),
    audit: [],
    commands: {},
  };
}

function applyEntry(target: StoreState, entry: JournalEntry): void {
  let index = target.boxes.findIndex((box) => box.id === entry.box.id);
  if (index < 0) {
    target.boxes.push(entry.box);
    index = target.boxes.length - 1;
  }
  target.boxes[index] = entry.box;
  target.audit.push(entry.event);
  target.commands[entry.command.requestId] = entry.command;
  target.nextEventId = entry.nextEventId;
  target.nextDiscrepancyId = entry.nextDiscrepancyId;
  target.txSeq = entry.n;
}

function loadState(): StoreState {
  const target = freshState();
  if (!existsSync(journalPath)) return target;

  let raw = readFileSync(journalPath, 'utf8');
  if (raw.length > 0 && !raw.endsWith('\n')) {
    // 丢弃崩溃留下的半行，保证之后追加的行不会粘在半行后面。
    const cut = raw.lastIndexOf('\n');
    raw = cut >= 0 ? raw.slice(0, cut + 1) : '';
    writeFileSync(journalPath, raw, 'utf8');
  }

  const lines = raw.split('\n').filter((line) => line.length > 0);
  for (let index = 0; index < lines.length; index += 1) {
    let entry: JournalEntry;
    try {
      entry = JSON.parse(lines[index]) as JournalEntry;
    } catch (error) {
      throw new Error('store.jsonl is corrupt at line ' + (index + 1) + ': ' + String(error));
    }
    applyEntry(target, entry);
  }
  return target;
}

/** 当前投影状态（进程内唯一）。读请求直接读取；写请求先在 tx 草稿上计算。 */
export const state: StoreState = loadState();

/** 提交一条事务：先追加日志（原子提交点），成功后才切换内存状态。 */
export function commitEntry(entry: JournalEntry): void {
  const index = state.boxes.findIndex((box) => box.id === entry.box.id);
  if (index < 0) throw new Error('cannot commit projection for unknown box ' + entry.box.id);
  appendFileSync(journalPath, JSON.stringify(entry) + '\n', 'utf8');
  state.boxes[index] = entry.box;
  state.audit.push(entry.event);
  state.commands[entry.command.requestId] = entry.command;
  state.nextEventId = entry.nextEventId;
  state.nextDiscrepancyId = entry.nextDiscrepancyId;
  state.txSeq = entry.n;
}

let queue: Promise<unknown> = Promise.resolve();

/** 串行事务锁：同一时刻只有一个写命令进入校验/投影/提交。 */
export function transact<T>(work: () => T): Promise<T> {
  const run = queue.then(work);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
