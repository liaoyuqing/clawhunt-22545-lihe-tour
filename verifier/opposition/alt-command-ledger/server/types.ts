// 领域类型：契约 DTO、内部投影记录与持久化结构。
// 所有写命令只通过命令账本（见 ledger.ts）投影到这里的箱记录与审计事件。

export type Role = 'supervisor' | 'escort' | 'receiver' | 'curator';
export type BoxStatus = 'open' | 'sealed' | 'pending_review' | 'received' | 'returned';
export type ItemArrival = 'pending' | 'arrived_ok' | 'discrepancy';
export type Decision = 'return' | 'release';

export interface ItemCheck {
  checked: boolean;
  anomaly: boolean;
  note: string | null;
  by: string | null;
  at: string | null;
}

export interface ItemArrivalState {
  status: ItemArrival;
  reasonCode: string | null;
  note: string | null;
  by: string | null;
  at: string | null;
}

export interface Item {
  id: string;
  code: string;
  name: string;
  check: ItemCheck;
  arrival: ItemArrivalState;
}

export interface Seal {
  code: string;
  by: string;
  at: string;
}

export interface RevokedSeal {
  code: string;
  by: string;
  at: string;
  revokedBy: string;
  revokedAt: string;
  reason: string;
}

export interface Discrepancy {
  id: string;
  kind: 'item' | 'seal_mismatch';
  itemId: string | null;
  reasonCode: string;
  note: string | null;
  flaggedBy: string;
  flaggedAt: string;
  status: 'open' | 'resolved';
  decision: Decision | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  reason: string | null;
}

export interface BoxCounts {
  checked: number;
  anomaly: number;
  arrivedOk: number;
  discrepancy: number;
  pending: number;
}

export interface BoxSummary {
  id: string;
  code: string;
  title: string;
  tourId: string;
  status: BoxStatus;
  sealCode: string | null;
  note: string | null;
  itemCount: number;
  counts: BoxCounts;
}

export interface BoxDetail extends BoxSummary {
  items: Item[];
  seal: Seal | null;
  revokedSeals: RevokedSeal[];
  discrepancies: Discrepancy[];
}

export interface AuditEvent {
  id: string;
  boxId: string;
  seq: number;
  type: string;
  actorId: string;
  actorRole: Role;
  at: string;
  requestId: string;
  data: Record<string, unknown>;
}

export type Receipt = Record<string, unknown>;

/** 幂等命令文档：requestId 全局唯一；首次成功时与投影、审计同一事务提交。 */
export interface CommandRecord {
  requestId: string;
  actorId: string;
  action: string;
  payloadHash: string;
  status: number;
  body: Receipt;
  eventId?: string;
  at?: string;
  seq?: number;
}

/** 内部箱记录：在 DTO 之外多一个只增审计序号。 */
export interface BoxRecord {
  id: string;
  code: string;
  title: string;
  tourId: string;
  status: BoxStatus;
  note: string | null;
  items: Item[];
  seal: Seal | null;
  revokedSeals: RevokedSeal[];
  discrepancies: Discrepancy[];
  auditSeq: number;
}

/** 内存投影状态；持久化在 DATA_DIR/store.jsonl 的提交日志中。 */
export interface StoreState {
  txSeq: number;
  nextEventId: number;
  nextDiscrepancyId: number;
  boxes: BoxRecord[];
  audit: AuditEvent[];
  commands: Record<string, CommandRecord>;
}

export interface Tour {
  id: string;
  name: string;
  venue: string;
}

export interface PublicUser {
  id: string;
  name: string;
  role: Role;
}

/** 种子中的用户（含演示口令，仅本地题包使用）。 */
export interface User extends PublicUser {
  username: string;
  password: string;
}

export interface ReasonCodeDef {
  code: string;
  label: string;
}

export interface SeedItem {
  id: string;
  code: string;
  name: string;
}

export interface SeedBox {
  id: string;
  code: string;
  title: string;
  tourId: string;
  items: SeedItem[];
}

export interface SeedFile {
  version?: string;
  generatedBy?: string;
  tour: Tour;
  users: User[];
  reasonCodes: ReasonCodeDef[];
  boxes: SeedBox[];
}
