// 共享 DTO 与状态类型（与 taskbook/CONTRACT.md 一致）
export type Role = 'supervisor' | 'escort' | 'receiver' | 'curator';
export type BoxStatus = 'open' | 'sealed' | 'pending_review' | 'received' | 'returned';
export type ItemArrival = 'pending' | 'arrived_ok' | 'discrepancy';

export interface User { id: string; username: string; password: string; name: string; role: Role }
export interface SeedItem { id: string; code: string; name: string }
export interface SeedBox { id: string; code: string; title: string; tourId: string; items: SeedItem[] }
export interface SeedTour { id: string; name: string; venue: string }
export interface ReasonCode { code: string; label: string }
export interface SeedFile { version: string; tour: SeedTour; users: User[]; reasonCodes: ReasonCode[]; boxes: SeedBox[] }

export interface ItemCheck { checked: boolean; anomaly: boolean; note: string | null; by: string | null; at: string | null }
export interface ItemArrivalState { status: ItemArrival; reasonCode: string | null; note: string | null; by: string | null; at: string | null }
export interface Item { id: string; code: string; name: string; check: ItemCheck; arrival: ItemArrivalState }
export interface Seal { code: string; by: string; at: string }
export interface RevokedSeal { code: string; by: string; at: string; revokedBy: string; revokedAt: string; reason: string }
export interface Discrepancy {
  id: string; kind: 'item' | 'seal_mismatch'; itemId: string | null; reasonCode: string;
  note: string | null; flaggedBy: string; flaggedAt: string;
  status: 'open' | 'resolved'; decision: 'return' | 'release' | null;
  resolvedBy: string | null; resolvedAt: string | null; reason: string | null;
}
export interface Counts { checked: number; anomaly: number; arrivedOk: number; discrepancy: number; pending: number }
export interface BoxSummary { id: string; code: string; title: string; tourId: string; status: BoxStatus; sealCode: string | null; note: string | null; itemCount: number; counts: Counts }
export interface BoxDetail extends BoxSummary { items: Item[]; seal: Seal | null; revokedSeals: RevokedSeal[]; discrepancies: Discrepancy[] }
export interface AuditEvent { id: string; boxId: string; seq: number; type: string; actorId: string; actorRole: Role; at: string; requestId: string; data: Record<string, unknown> }
export interface IdemRecord { actorId: string; action: string; hash: string; status: number; body: unknown }
export interface BoxState {
  id: string; code: string; title: string; tourId: string; status: BoxStatus; note: string | null;
  seal: Seal | null; revokedSeals: RevokedSeal[]; items: Item[]; discrepancies: Discrepancy[];
  audit: AuditEvent[]; nextSeq: number;
}
export interface StoreState {
  version: string; tour: SeedTour; users: User[]; reasonCodes: ReasonCode[]; boxes: BoxState[];
  idempotency: Record<string, IdemRecord>; counters: { discrepancy: number; event: number };
}
