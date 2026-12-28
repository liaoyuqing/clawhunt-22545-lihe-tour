// 幂等命令账本 + 命令处理器执行器。
//
// 每个写命令在事务内按契约顺序执行：
//   资源存在性(404) → 字段合法性(400) → 幂等键查询（重放/409）→ 命令文档入账
//   → 命令处理器做状态/业务校验并投影到箱状态 + 只增事件 → 回执写入命令文档 → 原子提交。
//
// 成功后的响应体永远取自命令文档（command.body）；重放时原样返回，不再执行投影。

import { createHash } from 'node:crypto';
import { commitEntry, state } from './store';
import { fail } from './errors';
import type {
  AuditEvent,
  BoxRecord,
  CommandRecord,
  Receipt,
  StoreState,
  User,
} from './types';

export type ActionName = 'note' | 'check' | 'seal' | 'unseal' | 'scan' | 'arrival' | 'review';

export interface Prepared<P> {
  params: P;
  /** 只含契约列出的有效字段（归一化后的默认值、trim 值等），参与载荷哈希。 */
  hashPayload: unknown;
}

/** 命令处理器拿到的投影事务：box 是当前箱的草稿克隆，只有提交成功才替换内存状态。 */
export interface Transaction {
  state: StoreState;
  box: BoxRecord;
  actor: User;
  now: string;
  requestId: string;
  eventId: string;
  seq: number;
  allocateDiscrepancyId(): string;
}

export interface ProjectionResult {
  type: string;
  data: Record<string, unknown>;
  body: Receipt;
}

/** 一个写命令 = 字段校验/归一化（账本查询之前） + 投影处理器（幂等未命中后）。 */
export interface BoxCommand<P> {
  action: ActionName;
  prepare(target: StoreState, box: BoxRecord, body: Record<string, unknown>): Prepared<P>;
  project(tx: Transaction, params: P): ProjectionResult;
}

export interface ExecuteOptions {
  boxId: string;
  actor: User;
  requestId: string;
  body: Record<string, unknown>;
}

function formatEventId(next: number): string {
  return 'evt-' + String(next).padStart(6, '0');
}

function formatDiscrepancyId(next: number): string {
  return 'disc-' + String(next).padStart(5, '0');
}

/** 稳定序列化：对象键排序，保证同载荷不同键顺序得到同一哈希。 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return '[' + value.map((entry) => stableStringify(entry)).join(',') + ']';
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return (
      '{' +
      keys
        .map((key) => JSON.stringify(key) + ':' + stableStringify(record[key]))
        .join(',') +
      '}'
    );
  }
  const json = JSON.stringify(value);
  return json === undefined ? 'null' : json;
}

export function hashPayload(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

/**
 * 执行一个写命令。必须在 store.transact() 的串行临界区中调用：
 * 纯同步，不会与其他写命令交错；任何校验失败（throw）都不会留下命令记录或半投影。
 */
export function executeBoxCommand<P>(command: BoxCommand<P>, options: ExecuteOptions): Receipt {
  const { boxId, actor, requestId, body } = options;

  // 4. 资源存在性
  const boxIndex = state.boxes.findIndex((candidate) => candidate.id === boxId);
  if (boxIndex < 0) fail(404, 'NOT_FOUND', 'box not found');
  const box = state.boxes[boxIndex];

  // 5. 请求体字段合法性 + 归一化（失败不写幂等记录）
  const prepared = command.prepare(state, box, body);
  const payloadHash = hashPayload(prepared.hashPayload);

  // 6. 幂等键查询：命中即重放或 409，绝不再次投影。
  const existing = state.commands[requestId];
  if (existing) {
    if (
      existing.actorId !== actor.id ||
      existing.action !== command.action ||
      existing.payloadHash !== payloadHash
    ) {
      fail(409, 'IDEMPOTENCY_KEY_REUSED', 'requestId reused with different actor, action or payload');
    }
    return existing.body;
  }

  // 7. 进入事务：为本次投影准备时间、事件号、差异号与箱草稿。
  const now = new Date().toISOString();
  const draft: BoxRecord = structuredClone(box);
  const seq = draft.auditSeq + 1;
  const eventId = formatEventId(state.nextEventId);
  let nextDiscrepancyId = state.nextDiscrepancyId;

  const tx: Transaction = {
    state,
    box: draft,
    actor,
    now,
    requestId,
    eventId,
    seq,
    allocateDiscrepancyId: () => formatDiscrepancyId(nextDiscrepancyId++),
  };

  // 先把幂等命令文档放入本次事务（事务未提交前外部不可见），再运行命令处理器。
  const commandRecord: CommandRecord = {
    requestId,
    actorId: actor.id,
    action: command.action,
    payloadHash,
    status: 200,
    body: {},
    eventId,
    at: now,
    seq,
  };

  // 8. 命令处理器：状态/业务前置条件（409）与投影（箱、差异），并生成回执。
  const result = command.project(tx, prepared.params);
  draft.auditSeq = seq;

  // 回执由命令文档给出（首次与重放完全一致）。
  commandRecord.body = result.body;

  // 同一事务的只增审计事件。
  const event: AuditEvent = {
    id: eventId,
    boxId: box.id,
    seq,
    type: result.type,
    actorId: actor.id,
    actorRole: actor.role,
    at: now,
    requestId,
    data: result.data,
  };

  // 9. 原子提交：命令文档 + 箱投影 + 审计事件 + 计数器写入同一日志行。
  commitEntry({
    n: state.txSeq + 1,
    command: commandRecord,
    box: draft,
    event,
    nextEventId: state.nextEventId + 1,
    nextDiscrepancyId,
  });

  return commandRecord.body;
}
