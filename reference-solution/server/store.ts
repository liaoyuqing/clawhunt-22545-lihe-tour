// 本地「Firestore 语义」事务存储：单进程互斥串行事务 + 写前克隆 + 原子落盘。
// 接口等价目标：读改写在一个事务内完成，幂等记录与审计随同一提交持久化。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { BoxState, SeedFile, StoreState } from './types';

export function seedToState(seed: SeedFile): StoreState {
  const boxes: BoxState[] = seed.boxes.map((b) => ({
    id: b.id, code: b.code, title: b.title, tourId: b.tourId, status: 'open', note: null,
    seal: null, revokedSeals: [], discrepancies: [], audit: [], nextSeq: 0,
    items: b.items.map((it) => ({
      id: it.id, code: it.code, name: it.name,
      check: { checked: false, anomaly: false, note: null, by: null, at: null },
      arrival: { status: 'pending', reasonCode: null, note: null, by: null, at: null },
    })),
  }));
  return {
    version: seed.version, tour: seed.tour, users: seed.users, reasonCodes: seed.reasonCodes, boxes,
    idempotency: {}, counters: { discrepancy: 0, event: 0 },
  };
}

export class Store {
  private state!: StoreState;
  private chain: Promise<void> = Promise.resolve();
  private readonly file: string;

  constructor(private readonly dataDir: string, private readonly seedPath: string) {
    this.file = join(resolve(dataDir), 'store.json');
    this.load();
  }

  private load(): void {
    if (existsSync(this.file)) {
      this.state = JSON.parse(readFileSync(this.file, 'utf8')) as StoreState;
      return;
    }
    const seed = JSON.parse(readFileSync(resolve(this.seedPath), 'utf8')) as SeedFile;
    this.state = seedToState(seed);
    this.save();
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.state), 'utf8');
    renameSync(tmp, this.file);
  }

  /** 一致性只读快照。 */
  snapshot(): StoreState {
    return structuredClone(this.state);
  }

  /** 串行事务：fn 对 draft 的修改只有全部成功后才替换并落盘；抛错则整笔丢弃。 */
  async tx<T>(fn: (draft: StoreState) => T | Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.chain;
    this.chain = new Promise<void>((r) => { release = r; });
    await previous;
    try {
      const draft = structuredClone(this.state);
      const result = await fn(draft);
      this.state = draft;
      this.save();
      return result;
    } finally {
      release();
    }
  }
}
