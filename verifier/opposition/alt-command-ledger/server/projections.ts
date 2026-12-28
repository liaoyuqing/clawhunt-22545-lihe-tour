// 七类写命令的字段归一化（prepare）与投影处理器（project）。
// prepare 在幂等键查询之前执行：只做资源/字段合法性校验，不改变任何状态。
// project 只在幂等未命中后执行：校验状态/业务前置条件，修改 tx.box 草稿，返回审计 data 与回执 body。

import { fail } from './errors';
import { reasonCodeSet } from './store';
import type { BoxCommand, Prepared, ProjectionResult, Transaction } from './ledger';
import type { BoxRecord, Decision, StoreState } from './types';

const SEAL_CODE_RE = /^[A-Z0-9][A-Z0-9-]{7,31}$/;

function sealCodeOf(box: BoxRecord): string | null {
  return box.seal ? box.seal.code : null;
}

// ---------------------------------------------------------------------------
// PATCH /api/boxes/:boxId/note
// ---------------------------------------------------------------------------

export const noteCommand: BoxCommand<{ note: string | null }> = {
  action: 'note',
  prepare(_target: StoreState, box: BoxRecord, body: Record<string, unknown>): Prepared<{ note: string | null }> {
    const raw = body.note;
    let note: string | null;
    if (raw === undefined || raw === null) {
      note = null;
    } else if (typeof raw === 'string') {
      if (raw.length > 500) fail(400, 'NOTE_TOO_LONG', 'note exceeds 500 characters');
      note = raw;
    } else {
      fail(400, 'BAD_REQUEST', 'note must be a string or null');
    }
    return { params: { note }, hashPayload: { boxId: box.id, note } };
  },
  project(tx: Transaction, params: { note: string | null }): ProjectionResult {
    if (tx.box.status !== 'open' && tx.box.status !== 'sealed') {
      fail(409, 'INVALID_STATE', 'note is locked in current state');
    }
    tx.box.note = params.note;
    return {
      type: 'note_updated',
      data: { note: params.note },
      body: {
        ok: true,
        boxId: tx.box.id,
        note: params.note,
        eventId: tx.eventId,
        at: tx.now,
        seq: tx.seq,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// POST /api/boxes/:boxId/check
// ---------------------------------------------------------------------------

interface CheckParams {
  itemId: string;
  checked: boolean;
  anomaly: boolean;
  note: string | null;
}

export const checkCommand: BoxCommand<CheckParams> = {
  action: 'check',
  prepare(_target: StoreState, box: BoxRecord, body: Record<string, unknown>): Prepared<CheckParams> {
    const itemIdRaw = body.itemId;
    if (typeof itemIdRaw !== 'string' || itemIdRaw.length === 0) {
      fail(400, 'BAD_REQUEST', 'itemId required');
    }
    const item = box.items.find((candidate) => candidate.id === itemIdRaw);
    if (!item) fail(404, 'NOT_FOUND', 'item not in box');

    const checkedRaw = body.checked;
    if (typeof checkedRaw !== 'boolean') fail(400, 'BAD_REQUEST', 'checked must be boolean');
    const checked = checkedRaw;

    const noteRaw = body.note;
    let note: string | null;
    if (noteRaw === undefined || noteRaw === null) {
      note = null;
    } else if (typeof noteRaw === 'string') {
      if (noteRaw.length > 200) fail(400, 'BAD_REQUEST', 'item note exceeds 200 characters');
      note = noteRaw;
    } else {
      fail(400, 'BAD_REQUEST', 'note must be string');
    }

    // 契约：anomaly 缺省 false；checked=false 时强制 anomaly=false（非 true 一律视为 false）。
    const anomaly = checked && body.anomaly === true;
    return {
      params: { itemId: itemIdRaw, checked, anomaly, note },
      hashPayload: { boxId: box.id, itemId: itemIdRaw, checked, anomaly, note },
    };
  },
  project(tx: Transaction, params: CheckParams): ProjectionResult {
    if (tx.box.status !== 'open') fail(409, 'INVALID_STATE', 'box is not open');
    const item = tx.box.items.find((candidate) => candidate.id === params.itemId);
    if (!item) fail(404, 'NOT_FOUND', 'item not in box');
    item.check = {
      checked: params.checked,
      anomaly: params.anomaly,
      note: params.note,
      by: tx.actor.id,
      at: tx.now,
    };
    return {
      type: 'item_checked',
      data: {
        itemId: params.itemId,
        checked: params.checked,
        anomaly: params.anomaly,
        note: params.note,
      },
      body: {
        ok: true,
        boxId: tx.box.id,
        itemId: params.itemId,
        check: item.check,
        eventId: tx.eventId,
        at: tx.now,
        seq: tx.seq,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// POST /api/boxes/:boxId/seal
// 业务校验顺序（参考解一致）：封签码格式(400) → 状态 open(409) → 12 件核对(409) → 码未用(409)
// ---------------------------------------------------------------------------

export const sealCommand: BoxCommand<{ sealCode: string }> = {
  action: 'seal',
  prepare(_target: StoreState, box: BoxRecord, body: Record<string, unknown>): Prepared<{ sealCode: string }> {
    const raw = body.sealCode;
    if (typeof raw !== 'string') fail(400, 'INVALID_SEAL_CODE', 'seal code format invalid');
    const sealCode = raw.trim();
    if (!SEAL_CODE_RE.test(sealCode)) fail(400, 'INVALID_SEAL_CODE', 'seal code format invalid');
    return { params: { sealCode }, hashPayload: { boxId: box.id, sealCode } };
  },
  project(tx: Transaction, params: { sealCode: string }): ProjectionResult {
    if (tx.box.status !== 'open') fail(409, 'INVALID_STATE', 'box is not open');
    if (tx.box.items.length !== 12 || !tx.box.items.every((item) => item.check.checked === true)) {
      fail(409, 'CHECKLIST_INCOMPLETE', 'all 12 items must be checked');
    }
    // 该码不得出现在任何箱的当前封签或历史封签中（tx.state 仍是提交前状态，目标箱为 open）。
    const alreadyUsed = tx.state.boxes.some(
      (candidate) =>
        sealCodeOf(candidate) === params.sealCode ||
        candidate.revokedSeals.some((revoked) => revoked.code === params.sealCode),
    );
    if (alreadyUsed) fail(409, 'SEAL_CODE_USED', 'seal code already used');

    tx.box.status = 'sealed';
    tx.box.seal = { code: params.sealCode, by: tx.actor.id, at: tx.now };
    return {
      type: 'seal',
      data: { sealCode: params.sealCode, fromStatus: 'open', toStatus: 'sealed' },
      body: {
        ok: true,
        boxId: tx.box.id,
        status: 'sealed',
        sealCode: params.sealCode,
        eventId: tx.eventId,
        at: tx.now,
        seq: tx.seq,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// POST /api/boxes/:boxId/unseal
// ---------------------------------------------------------------------------

export const unsealCommand: BoxCommand<{ reason: string }> = {
  action: 'unseal',
  prepare(_target: StoreState, box: BoxRecord, body: Record<string, unknown>): Prepared<{ reason: string }> {
    const raw = body.reason;
    const reason = typeof raw === 'string' ? raw.trim() : '';
    if (typeof raw !== 'string' || reason.length === 0) {
      fail(400, 'REASON_REQUIRED', 'reason required');
    }
    if (reason.length > 300) fail(400, 'REASON_REQUIRED', 'reason too long');
    return { params: { reason }, hashPayload: { boxId: box.id, reason } };
  },
  project(tx: Transaction, params: { reason: string }): ProjectionResult {
    const seal = tx.box.seal;
    if (tx.box.status !== 'sealed' || !seal) fail(409, 'INVALID_STATE', 'box is not sealed');
    const oldCode = seal.code;
    tx.box.revokedSeals.push({
      code: seal.code,
      by: seal.by,
      at: seal.at,
      revokedBy: tx.actor.id,
      revokedAt: tx.now,
      reason: params.reason,
    });
    tx.box.seal = null;
    tx.box.status = 'open';
    return {
      type: 'unseal',
      data: { sealCode: oldCode, reason: params.reason, fromStatus: 'sealed', toStatus: 'open' },
      body: {
        ok: true,
        boxId: tx.box.id,
        status: 'open',
        sealCode: oldCode,
        eventId: tx.eventId,
        at: tx.now,
        seq: tx.seq,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// POST /api/boxes/:boxId/scan
// ---------------------------------------------------------------------------

export const scanCommand: BoxCommand<{ scanCode: string }> = {
  action: 'scan',
  prepare(_target: StoreState, box: BoxRecord, body: Record<string, unknown>): Prepared<{ scanCode: string }> {
    const raw = body.scanCode;
    if (typeof raw !== 'string') fail(400, 'BAD_REQUEST', 'scanCode required');
    const scanCode = raw.trim();
    if (scanCode.length === 0) fail(400, 'BAD_REQUEST', 'scanCode required');
    return { params: { scanCode }, hashPayload: { boxId: box.id, scanCode } };
  },
  project(tx: Transaction, params: { scanCode: string }): ProjectionResult {
    if (tx.box.status !== 'sealed' || !tx.box.seal) fail(409, 'INVALID_STATE', 'box is not sealed');

    if (params.scanCode === tx.box.seal.code) {
      return {
        type: 'scan_checked',
        data: { scanCode: params.scanCode, match: true, boxStatus: 'sealed' },
        body: {
          ok: true,
          match: true,
          boxId: tx.box.id,
          status: 'sealed',
          eventId: tx.eventId,
          at: tx.now,
          seq: tx.seq,
        },
      };
    }

    const discrepancyId = tx.allocateDiscrepancyId();
    tx.box.status = 'pending_review';
    tx.box.discrepancies.push({
      id: discrepancyId,
      kind: 'seal_mismatch',
      itemId: null,
      reasonCode: 'SEAL_MISMATCH',
      note: null,
      flaggedBy: tx.actor.id,
      flaggedAt: tx.now,
      status: 'open',
      decision: null,
      resolvedBy: null,
      resolvedAt: null,
      reason: null,
    });
    return {
      type: 'scan_checked',
      data: {
        scanCode: params.scanCode,
        match: false,
        boxStatus: 'pending_review',
        discrepancyId,
      },
      body: {
        ok: true,
        match: false,
        boxId: tx.box.id,
        status: 'pending_review',
        discrepancyId,
        eventId: tx.eventId,
        at: tx.now,
        seq: tx.seq,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// POST /api/boxes/:boxId/items/:itemId/arrival
// ---------------------------------------------------------------------------

type ArrivalParams =
  | { itemId: string; result: 'arrived_ok'; reasonCode: null; note: null }
  | { itemId: string; result: 'discrepancy'; reasonCode: string; note: string | null };

export function arrivalCommand(itemId: string): BoxCommand<ArrivalParams> {
  return {
    action: 'arrival',
    prepare(_target: StoreState, box: BoxRecord, body: Record<string, unknown>): Prepared<ArrivalParams> {
      const item = box.items.find((candidate) => candidate.id === itemId);
      if (!item) fail(404, 'NOT_FOUND', 'item not in box');

      const resultRaw = body.result;
      if (resultRaw !== 'arrived_ok' && resultRaw !== 'discrepancy') {
        fail(400, 'BAD_REQUEST', 'result must be arrived_ok or discrepancy');
      }

      let reasonCode: string | null = null;
      if (resultRaw === 'discrepancy') {
        const rawCode = body.reasonCode;
        if (typeof rawCode !== 'string' || !reasonCodeSet.has(rawCode)) {
          fail(400, 'INVALID_REASON_CODE', 'reason code not allowed');
        }
        reasonCode = rawCode;
      }

      // note 的长度/类型校验对两种 result 都生效；arrived_ok 时其值按契约被忽略。
      const noteRaw = body.note;
      let note: string | null = null;
      if (noteRaw !== undefined && noteRaw !== null) {
        if (typeof noteRaw !== 'string') fail(400, 'BAD_REQUEST', 'note must be string');
        if (noteRaw.length > 300) fail(400, 'BAD_REQUEST', 'note exceeds 300 characters');
        note = noteRaw;
      }

      if (resultRaw === 'arrived_ok') {
        const params: ArrivalParams = { itemId, result: 'arrived_ok', reasonCode: null, note: null };
        return { params, hashPayload: { boxId: box.id, itemId, result: 'arrived_ok' } };
      }
      const params: ArrivalParams = {
        itemId,
        result: 'discrepancy',
        reasonCode: reasonCode as string,
        note,
      };
      return {
        params,
        hashPayload: { boxId: box.id, itemId, result: 'discrepancy', reasonCode, note },
      };
    },
    project(tx: Transaction, params: ArrivalParams): ProjectionResult {
      if (tx.box.status !== 'sealed') fail(409, 'INVALID_STATE', 'box must be sealed');
      const item = tx.box.items.find((candidate) => candidate.id === params.itemId);
      if (!item) fail(404, 'NOT_FOUND', 'item not in box');

      if (params.result === 'arrived_ok') {
        item.arrival = {
          status: 'arrived_ok',
          reasonCode: null,
          note: null,
          by: tx.actor.id,
          at: tx.now,
        };
        const allArrived = tx.box.items.every((candidate) => candidate.arrival.status === 'arrived_ok');
        const boxStatus = allArrived ? 'received' : 'sealed';
        if (allArrived) tx.box.status = 'received';
        return {
          type: 'arrival_recorded',
          data: { itemId: params.itemId, result: 'arrived_ok', boxStatus },
          body: {
            ok: true,
            boxId: tx.box.id,
            itemId: params.itemId,
            result: 'arrived_ok',
            boxStatus,
            discrepancyId: null,
            eventId: tx.eventId,
            at: tx.now,
            seq: tx.seq,
          },
        };
      }

      const discrepancyId = tx.allocateDiscrepancyId();
      item.arrival = {
        status: 'discrepancy',
        reasonCode: params.reasonCode,
        note: params.note,
        by: tx.actor.id,
        at: tx.now,
      };
      tx.box.status = 'pending_review';
      tx.box.discrepancies.push({
        id: discrepancyId,
        kind: 'item',
        itemId: params.itemId,
        reasonCode: params.reasonCode,
        note: params.note,
        flaggedBy: tx.actor.id,
        flaggedAt: tx.now,
        status: 'open',
        decision: null,
        resolvedBy: null,
        resolvedAt: null,
        reason: null,
      });
      return {
        type: 'arrival_recorded',
        data: {
          itemId: params.itemId,
          result: 'discrepancy',
          boxStatus: 'pending_review',
          reasonCode: params.reasonCode,
          note: params.note,
          discrepancyId,
        },
        body: {
          ok: true,
          boxId: tx.box.id,
          itemId: params.itemId,
          result: 'discrepancy',
          boxStatus: 'pending_review',
          discrepancyId,
          eventId: tx.eventId,
          at: tx.now,
          seq: tx.seq,
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// POST /api/boxes/:boxId/reviews/:discrepancyId
// ---------------------------------------------------------------------------

export function reviewCommand(discrepancyId: string): BoxCommand<{ decision: Decision; reason: string }> {
  return {
    action: 'review',
    prepare(
      _target: StoreState,
      box: BoxRecord,
      body: Record<string, unknown>,
    ): Prepared<{ decision: Decision; reason: string }> {
      const discrepancy = box.discrepancies.find((candidate) => candidate.id === discrepancyId);
      if (!discrepancy) fail(404, 'NOT_FOUND', 'discrepancy not in box');

      const decisionRaw = body.decision;
      if (decisionRaw !== 'return' && decisionRaw !== 'release') {
        fail(400, 'BAD_REQUEST', 'decision must be return or release');
      }
      const decision: Decision = decisionRaw === 'return' ? 'return' : 'release';

      const reasonRaw = body.reason;
      if (typeof reasonRaw !== 'string') {
        fail(400, 'REASON_REQUIRED', 'reason required (max 500 chars)');
      }
      const reason = reasonRaw.trim();
      if (reason.length === 0 || reason.length > 500) {
        fail(400, 'REASON_REQUIRED', 'reason required (max 500 chars)');
      }
      return {
        params: { decision, reason },
        hashPayload: { boxId: box.id, discrepancyId, decision, reason },
      };
    },
    project(tx: Transaction, params: { decision: Decision; reason: string }): ProjectionResult {
      const discrepancy = tx.box.discrepancies.find((candidate) => candidate.id === discrepancyId);
      if (!discrepancy) fail(404, 'NOT_FOUND', 'discrepancy not in box');
      if (discrepancy.status !== 'open') fail(409, 'INVALID_STATE', 'discrepancy is not open');
      if (discrepancy.flaggedBy === tx.actor.id) {
        fail(403, 'SAME_ACCOUNT', 'supervisor must differ from discrepancy flagger');
      }
      if (tx.box.status !== 'pending_review') {
        fail(409, 'INVALID_STATE', 'box is not pending review');
      }

      const boxStatus = params.decision === 'return' ? 'returned' : 'received';
      tx.box.status = boxStatus;
      for (const candidate of tx.box.discrepancies) {
        if (candidate.status === 'open') {
          candidate.status = 'resolved';
          candidate.decision = params.decision;
          candidate.resolvedBy = tx.actor.id;
          candidate.resolvedAt = tx.now;
          candidate.reason = params.reason;
        }
      }
      return {
        type: 'review_decided',
        data: {
          discrepancyId,
          decision: params.decision,
          reason: params.reason,
          boxStatus,
        },
        body: {
          ok: true,
          boxId: tx.box.id,
          discrepancyId,
          decision: params.decision,
          boxStatus,
          eventId: tx.eventId,
          at: tx.now,
          seq: tx.seq,
        },
      };
    },
  };
}
