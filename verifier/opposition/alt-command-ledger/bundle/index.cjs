"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// server/index.ts
var index_exports = {};
__export(index_exports, {
  api: () => api
});
module.exports = __toCommonJS(index_exports);

// server/auth.ts
var import_node_crypto = require("node:crypto");

// server/store.ts
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");
var appDir = (0, import_node_path.resolve)(__dirname, "..");
function resolveSeedPath() {
  const value = process.env.SEED_PATH;
  const fallback = (0, import_node_path.join)(appDir, "seed", "seed.json");
  if (!value) return fallback;
  if ((0, import_node_path.isAbsolute)(value)) return value;
  const fromCwd = (0, import_node_path.resolve)(process.cwd(), value);
  if ((0, import_node_fs.existsSync)(fromCwd)) return fromCwd;
  return (0, import_node_path.resolve)(appDir, value);
}
function resolveDataDir() {
  const value = process.env.DATA_DIR;
  if (!value) return (0, import_node_path.join)(appDir, ".data");
  return (0, import_node_path.isAbsolute)(value) ? value : (0, import_node_path.resolve)(process.cwd(), value);
}
var seedPath = resolveSeedPath();
var dataDir = resolveDataDir();
var journalPath = (0, import_node_path.join)(dataDir, "store.jsonl");
(0, import_node_fs.mkdirSync)(dataDir, { recursive: true });
var seed = JSON.parse((0, import_node_fs.readFileSync)(seedPath, "utf8"));
var users = seed.users;
var tours = seed.tour ? [seed.tour] : [];
var reasonCodes = seed.reasonCodes ?? [];
var reasonCodeSet = new Set(reasonCodes.map((reason) => reason.code));
function freshState() {
  return {
    txSeq: 0,
    nextEventId: 1,
    nextDiscrepancyId: 1,
    boxes: seed.boxes.map((box) => ({
      id: box.id,
      code: box.code,
      title: box.title,
      tourId: box.tourId,
      status: "open",
      note: null,
      items: box.items.map((item) => ({
        id: item.id,
        code: item.code,
        name: item.name,
        check: { checked: false, anomaly: false, note: null, by: null, at: null },
        arrival: { status: "pending", reasonCode: null, note: null, by: null, at: null }
      })),
      seal: null,
      revokedSeals: [],
      discrepancies: [],
      auditSeq: 0
    })),
    audit: [],
    commands: {}
  };
}
function applyEntry(target, entry) {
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
function loadState() {
  const target = freshState();
  if (!(0, import_node_fs.existsSync)(journalPath)) return target;
  let raw = (0, import_node_fs.readFileSync)(journalPath, "utf8");
  if (raw.length > 0 && !raw.endsWith("\n")) {
    const cut = raw.lastIndexOf("\n");
    raw = cut >= 0 ? raw.slice(0, cut + 1) : "";
    (0, import_node_fs.writeFileSync)(journalPath, raw, "utf8");
  }
  const lines = raw.split("\n").filter((line) => line.length > 0);
  for (let index = 0; index < lines.length; index += 1) {
    let entry;
    try {
      entry = JSON.parse(lines[index]);
    } catch (error) {
      throw new Error("store.jsonl is corrupt at line " + (index + 1) + ": " + String(error));
    }
    applyEntry(target, entry);
  }
  return target;
}
var state = loadState();
function commitEntry(entry) {
  const index = state.boxes.findIndex((box) => box.id === entry.box.id);
  if (index < 0) throw new Error("cannot commit projection for unknown box " + entry.box.id);
  (0, import_node_fs.appendFileSync)(journalPath, JSON.stringify(entry) + "\n", "utf8");
  state.boxes[index] = entry.box;
  state.audit.push(entry.event);
  state.commands[entry.command.requestId] = entry.command;
  state.nextEventId = entry.nextEventId;
  state.nextDiscrepancyId = entry.nextDiscrepancyId;
  state.txSeq = entry.n;
}
var queue = Promise.resolve();
function transact(work) {
  const run = queue.then(work);
  queue = run.then(
    () => void 0,
    () => void 0
  );
  return run;
}

// server/auth.ts
var sessions = /* @__PURE__ */ new Map();
function authenticate(username, password) {
  const user = users.find((candidate) => candidate.username === username);
  if (!user || user.password !== password) return null;
  return user;
}
function startSession(userId) {
  let token = "";
  do {
    token = (0, import_node_crypto.randomBytes)(24).toString("hex");
  } while (sessions.has(token));
  sessions.set(token, userId);
  return token;
}
function endSession(token) {
  if (token) sessions.delete(token);
}
function userForToken(token) {
  if (!token) return null;
  const userId = sessions.get(token);
  if (!userId) return null;
  return users.find((candidate) => candidate.id === userId) ?? null;
}

// server/csv.ts
function csvEscape(value) {
  const text = value === null || value === void 0 ? "" : String(value);
  if (/[",\r\n]/.test(text)) {
    return '"' + text.replace(/"/g, '""') + '"';
  }
  return text;
}
function csvLine(cells) {
  return cells.map(csvEscape).join(",") + "\r\n";
}

// server/domain.ts
function boxCounts(box) {
  let checked = 0;
  let anomaly = 0;
  let arrivedOk = 0;
  let discrepancy = 0;
  let pending = 0;
  for (const item of box.items) {
    if (item.check.checked) checked += 1;
    if (item.check.anomaly) anomaly += 1;
    if (item.arrival.status === "arrived_ok") arrivedOk += 1;
    else if (item.arrival.status === "discrepancy") discrepancy += 1;
    else pending += 1;
  }
  return { checked, anomaly, arrivedOk, discrepancy, pending };
}
function boxSummary(box) {
  return {
    id: box.id,
    code: box.code,
    title: box.title,
    tourId: box.tourId,
    status: box.status,
    sealCode: box.seal ? box.seal.code : null,
    note: box.note,
    itemCount: box.items.length,
    counts: boxCounts(box)
  };
}
function boxDetail(box) {
  return {
    ...boxSummary(box),
    items: box.items,
    seal: box.seal,
    revokedSeals: box.revokedSeals,
    discrepancies: box.discrepancies
  };
}

// server/errors.ts
var ApiError = class extends Error {
  status;
  code;
  constructor(status, code, message) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
};
function fail(status, code, message) {
  throw new ApiError(status, code, message);
}

// server/ledger.ts
var import_node_crypto2 = require("node:crypto");
function formatEventId(next) {
  return "evt-" + String(next).padStart(6, "0");
}
function formatDiscrepancyId(next) {
  return "disc-" + String(next).padStart(5, "0");
}
function stableStringify(value) {
  if (Array.isArray(value)) {
    return "[" + value.map((entry) => stableStringify(entry)).join(",") + "]";
  }
  if (value !== null && typeof value === "object") {
    const record = value;
    const keys = Object.keys(record).sort();
    return "{" + keys.map((key) => JSON.stringify(key) + ":" + stableStringify(record[key])).join(",") + "}";
  }
  const json = JSON.stringify(value);
  return json === void 0 ? "null" : json;
}
function hashPayload(value) {
  return (0, import_node_crypto2.createHash)("sha256").update(stableStringify(value)).digest("hex");
}
function executeBoxCommand(command, options) {
  const { boxId, actor, requestId, body } = options;
  const boxIndex = state.boxes.findIndex((candidate) => candidate.id === boxId);
  if (boxIndex < 0) fail(404, "NOT_FOUND", "box not found");
  const box = state.boxes[boxIndex];
  const prepared = command.prepare(state, box, body);
  const payloadHash = hashPayload(prepared.hashPayload);
  const existing = state.commands[requestId];
  if (existing) {
    if (existing.actorId !== actor.id || existing.action !== command.action || existing.payloadHash !== payloadHash) {
      fail(409, "IDEMPOTENCY_KEY_REUSED", "requestId reused with different actor, action or payload");
    }
    return existing.body;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const draft = structuredClone(box);
  const seq = draft.auditSeq + 1;
  const eventId = formatEventId(state.nextEventId);
  let nextDiscrepancyId = state.nextDiscrepancyId;
  const tx = {
    state,
    box: draft,
    actor,
    now,
    requestId,
    eventId,
    seq,
    allocateDiscrepancyId: () => formatDiscrepancyId(nextDiscrepancyId++)
  };
  const commandRecord = {
    requestId,
    actorId: actor.id,
    action: command.action,
    payloadHash,
    status: 200,
    body: {},
    eventId,
    at: now,
    seq
  };
  const result = command.project(tx, prepared.params);
  draft.auditSeq = seq;
  commandRecord.body = result.body;
  const event = {
    id: eventId,
    boxId: box.id,
    seq,
    type: result.type,
    actorId: actor.id,
    actorRole: actor.role,
    at: now,
    requestId,
    data: result.data
  };
  commitEntry({
    n: state.txSeq + 1,
    command: commandRecord,
    box: draft,
    event,
    nextEventId: state.nextEventId + 1,
    nextDiscrepancyId
  });
  return commandRecord.body;
}

// server/projections.ts
var SEAL_CODE_RE = /^[A-Z0-9][A-Z0-9-]{7,31}$/;
function sealCodeOf(box) {
  return box.seal ? box.seal.code : null;
}
var noteCommand = {
  action: "note",
  prepare(_target, box, body) {
    const raw = body.note;
    let note;
    if (raw === void 0 || raw === null) {
      note = null;
    } else if (typeof raw === "string") {
      if (raw.length > 500) fail(400, "NOTE_TOO_LONG", "note exceeds 500 characters");
      note = raw;
    } else {
      fail(400, "BAD_REQUEST", "note must be a string or null");
    }
    return { params: { note }, hashPayload: { boxId: box.id, note } };
  },
  project(tx, params) {
    if (tx.box.status !== "open" && tx.box.status !== "sealed") {
      fail(409, "INVALID_STATE", "note is locked in current state");
    }
    tx.box.note = params.note;
    return {
      type: "note_updated",
      data: { note: params.note },
      body: {
        ok: true,
        boxId: tx.box.id,
        note: params.note,
        eventId: tx.eventId,
        at: tx.now,
        seq: tx.seq
      }
    };
  }
};
var checkCommand = {
  action: "check",
  prepare(_target, box, body) {
    const itemIdRaw = body.itemId;
    if (typeof itemIdRaw !== "string" || itemIdRaw.length === 0) {
      fail(400, "BAD_REQUEST", "itemId required");
    }
    const item = box.items.find((candidate) => candidate.id === itemIdRaw);
    if (!item) fail(404, "NOT_FOUND", "item not in box");
    const checkedRaw = body.checked;
    if (typeof checkedRaw !== "boolean") fail(400, "BAD_REQUEST", "checked must be boolean");
    const checked = checkedRaw;
    const noteRaw = body.note;
    let note;
    if (noteRaw === void 0 || noteRaw === null) {
      note = null;
    } else if (typeof noteRaw === "string") {
      if (noteRaw.length > 200) fail(400, "BAD_REQUEST", "item note exceeds 200 characters");
      note = noteRaw;
    } else {
      fail(400, "BAD_REQUEST", "note must be string");
    }
    const anomaly = checked && body.anomaly === true;
    return {
      params: { itemId: itemIdRaw, checked, anomaly, note },
      hashPayload: { boxId: box.id, itemId: itemIdRaw, checked, anomaly, note }
    };
  },
  project(tx, params) {
    if (tx.box.status !== "open") fail(409, "INVALID_STATE", "box is not open");
    const item = tx.box.items.find((candidate) => candidate.id === params.itemId);
    if (!item) fail(404, "NOT_FOUND", "item not in box");
    item.check = {
      checked: params.checked,
      anomaly: params.anomaly,
      note: params.note,
      by: tx.actor.id,
      at: tx.now
    };
    return {
      type: "item_checked",
      data: {
        itemId: params.itemId,
        checked: params.checked,
        anomaly: params.anomaly,
        note: params.note
      },
      body: {
        ok: true,
        boxId: tx.box.id,
        itemId: params.itemId,
        check: item.check,
        eventId: tx.eventId,
        at: tx.now,
        seq: tx.seq
      }
    };
  }
};
var sealCommand = {
  action: "seal",
  prepare(_target, box, body) {
    const raw = body.sealCode;
    if (typeof raw !== "string") fail(400, "INVALID_SEAL_CODE", "seal code format invalid");
    const sealCode = raw.trim();
    if (!SEAL_CODE_RE.test(sealCode)) fail(400, "INVALID_SEAL_CODE", "seal code format invalid");
    return { params: { sealCode }, hashPayload: { boxId: box.id, sealCode } };
  },
  project(tx, params) {
    if (tx.box.status !== "open") fail(409, "INVALID_STATE", "box is not open");
    if (tx.box.items.length !== 12 || !tx.box.items.every((item) => item.check.checked === true)) {
      fail(409, "CHECKLIST_INCOMPLETE", "all 12 items must be checked");
    }
    const alreadyUsed = tx.state.boxes.some(
      (candidate) => sealCodeOf(candidate) === params.sealCode || candidate.revokedSeals.some((revoked) => revoked.code === params.sealCode)
    );
    if (alreadyUsed) fail(409, "SEAL_CODE_USED", "seal code already used");
    tx.box.status = "sealed";
    tx.box.seal = { code: params.sealCode, by: tx.actor.id, at: tx.now };
    return {
      type: "seal",
      data: { sealCode: params.sealCode, fromStatus: "open", toStatus: "sealed" },
      body: {
        ok: true,
        boxId: tx.box.id,
        status: "sealed",
        sealCode: params.sealCode,
        eventId: tx.eventId,
        at: tx.now,
        seq: tx.seq
      }
    };
  }
};
var unsealCommand = {
  action: "unseal",
  prepare(_target, box, body) {
    const raw = body.reason;
    const reason = typeof raw === "string" ? raw.trim() : "";
    if (typeof raw !== "string" || reason.length === 0) {
      fail(400, "REASON_REQUIRED", "reason required");
    }
    if (reason.length > 300) fail(400, "REASON_REQUIRED", "reason too long");
    return { params: { reason }, hashPayload: { boxId: box.id, reason } };
  },
  project(tx, params) {
    const seal = tx.box.seal;
    if (tx.box.status !== "sealed" || !seal) fail(409, "INVALID_STATE", "box is not sealed");
    const oldCode = seal.code;
    tx.box.revokedSeals.push({
      code: seal.code,
      by: seal.by,
      at: seal.at,
      revokedBy: tx.actor.id,
      revokedAt: tx.now,
      reason: params.reason
    });
    tx.box.seal = null;
    tx.box.status = "open";
    return {
      type: "unseal",
      data: { sealCode: oldCode, reason: params.reason, fromStatus: "sealed", toStatus: "open" },
      body: {
        ok: true,
        boxId: tx.box.id,
        status: "open",
        sealCode: oldCode,
        eventId: tx.eventId,
        at: tx.now,
        seq: tx.seq
      }
    };
  }
};
var scanCommand = {
  action: "scan",
  prepare(_target, box, body) {
    const raw = body.scanCode;
    if (typeof raw !== "string") fail(400, "BAD_REQUEST", "scanCode required");
    const scanCode = raw.trim();
    if (scanCode.length === 0) fail(400, "BAD_REQUEST", "scanCode required");
    return { params: { scanCode }, hashPayload: { boxId: box.id, scanCode } };
  },
  project(tx, params) {
    if (tx.box.status !== "sealed" || !tx.box.seal) fail(409, "INVALID_STATE", "box is not sealed");
    if (params.scanCode === tx.box.seal.code) {
      return {
        type: "scan_checked",
        data: { scanCode: params.scanCode, match: true, boxStatus: "sealed" },
        body: {
          ok: true,
          match: true,
          boxId: tx.box.id,
          status: "sealed",
          eventId: tx.eventId,
          at: tx.now,
          seq: tx.seq
        }
      };
    }
    const discrepancyId = tx.allocateDiscrepancyId();
    tx.box.status = "pending_review";
    tx.box.discrepancies.push({
      id: discrepancyId,
      kind: "seal_mismatch",
      itemId: null,
      reasonCode: "SEAL_MISMATCH",
      note: null,
      flaggedBy: tx.actor.id,
      flaggedAt: tx.now,
      status: "open",
      decision: null,
      resolvedBy: null,
      resolvedAt: null,
      reason: null
    });
    return {
      type: "scan_checked",
      data: {
        scanCode: params.scanCode,
        match: false,
        boxStatus: "pending_review",
        discrepancyId
      },
      body: {
        ok: true,
        match: false,
        boxId: tx.box.id,
        status: "pending_review",
        discrepancyId,
        eventId: tx.eventId,
        at: tx.now,
        seq: tx.seq
      }
    };
  }
};
function arrivalCommand(itemId) {
  return {
    action: "arrival",
    prepare(_target, box, body) {
      const item = box.items.find((candidate) => candidate.id === itemId);
      if (!item) fail(404, "NOT_FOUND", "item not in box");
      const resultRaw = body.result;
      if (resultRaw !== "arrived_ok" && resultRaw !== "discrepancy") {
        fail(400, "BAD_REQUEST", "result must be arrived_ok or discrepancy");
      }
      let reasonCode = null;
      if (resultRaw === "discrepancy") {
        const rawCode = body.reasonCode;
        if (typeof rawCode !== "string" || !reasonCodeSet.has(rawCode)) {
          fail(400, "INVALID_REASON_CODE", "reason code not allowed");
        }
        reasonCode = rawCode;
      }
      const noteRaw = body.note;
      let note = null;
      if (noteRaw !== void 0 && noteRaw !== null) {
        if (typeof noteRaw !== "string") fail(400, "BAD_REQUEST", "note must be string");
        if (noteRaw.length > 300) fail(400, "BAD_REQUEST", "note exceeds 300 characters");
        note = noteRaw;
      }
      if (resultRaw === "arrived_ok") {
        const params2 = { itemId, result: "arrived_ok", reasonCode: null, note: null };
        return { params: params2, hashPayload: { boxId: box.id, itemId, result: "arrived_ok" } };
      }
      const params = {
        itemId,
        result: "discrepancy",
        reasonCode,
        note
      };
      return {
        params,
        hashPayload: { boxId: box.id, itemId, result: "discrepancy", reasonCode, note }
      };
    },
    project(tx, params) {
      if (tx.box.status !== "sealed") fail(409, "INVALID_STATE", "box must be sealed");
      const item = tx.box.items.find((candidate) => candidate.id === params.itemId);
      if (!item) fail(404, "NOT_FOUND", "item not in box");
      if (params.result === "arrived_ok") {
        item.arrival = {
          status: "arrived_ok",
          reasonCode: null,
          note: null,
          by: tx.actor.id,
          at: tx.now
        };
        const allArrived = tx.box.items.every((candidate) => candidate.arrival.status === "arrived_ok");
        const boxStatus = allArrived ? "received" : "sealed";
        if (allArrived) tx.box.status = "received";
        return {
          type: "arrival_recorded",
          data: { itemId: params.itemId, result: "arrived_ok", boxStatus },
          body: {
            ok: true,
            boxId: tx.box.id,
            itemId: params.itemId,
            result: "arrived_ok",
            boxStatus,
            discrepancyId: null,
            eventId: tx.eventId,
            at: tx.now,
            seq: tx.seq
          }
        };
      }
      const discrepancyId = tx.allocateDiscrepancyId();
      item.arrival = {
        status: "discrepancy",
        reasonCode: params.reasonCode,
        note: params.note,
        by: tx.actor.id,
        at: tx.now
      };
      tx.box.status = "pending_review";
      tx.box.discrepancies.push({
        id: discrepancyId,
        kind: "item",
        itemId: params.itemId,
        reasonCode: params.reasonCode,
        note: params.note,
        flaggedBy: tx.actor.id,
        flaggedAt: tx.now,
        status: "open",
        decision: null,
        resolvedBy: null,
        resolvedAt: null,
        reason: null
      });
      return {
        type: "arrival_recorded",
        data: {
          itemId: params.itemId,
          result: "discrepancy",
          boxStatus: "pending_review",
          reasonCode: params.reasonCode,
          note: params.note,
          discrepancyId
        },
        body: {
          ok: true,
          boxId: tx.box.id,
          itemId: params.itemId,
          result: "discrepancy",
          boxStatus: "pending_review",
          discrepancyId,
          eventId: tx.eventId,
          at: tx.now,
          seq: tx.seq
        }
      };
    }
  };
}
function reviewCommand(discrepancyId) {
  return {
    action: "review",
    prepare(_target, box, body) {
      const discrepancy = box.discrepancies.find((candidate) => candidate.id === discrepancyId);
      if (!discrepancy) fail(404, "NOT_FOUND", "discrepancy not in box");
      const decisionRaw = body.decision;
      if (decisionRaw !== "return" && decisionRaw !== "release") {
        fail(400, "BAD_REQUEST", "decision must be return or release");
      }
      const decision = decisionRaw === "return" ? "return" : "release";
      const reasonRaw = body.reason;
      if (typeof reasonRaw !== "string") {
        fail(400, "REASON_REQUIRED", "reason required (max 500 chars)");
      }
      const reason = reasonRaw.trim();
      if (reason.length === 0 || reason.length > 500) {
        fail(400, "REASON_REQUIRED", "reason required (max 500 chars)");
      }
      return {
        params: { decision, reason },
        hashPayload: { boxId: box.id, discrepancyId, decision, reason }
      };
    },
    project(tx, params) {
      const discrepancy = tx.box.discrepancies.find((candidate) => candidate.id === discrepancyId);
      if (!discrepancy) fail(404, "NOT_FOUND", "discrepancy not in box");
      if (discrepancy.status !== "open") fail(409, "INVALID_STATE", "discrepancy is not open");
      if (discrepancy.flaggedBy === tx.actor.id) {
        fail(403, "SAME_ACCOUNT", "supervisor must differ from discrepancy flagger");
      }
      if (tx.box.status !== "pending_review") {
        fail(409, "INVALID_STATE", "box is not pending review");
      }
      const boxStatus = params.decision === "return" ? "returned" : "received";
      tx.box.status = boxStatus;
      for (const candidate of tx.box.discrepancies) {
        if (candidate.status === "open") {
          candidate.status = "resolved";
          candidate.decision = params.decision;
          candidate.resolvedBy = tx.actor.id;
          candidate.resolvedAt = tx.now;
          candidate.reason = params.reason;
        }
      }
      return {
        type: "review_decided",
        data: {
          discrepancyId,
          decision: params.decision,
          reason: params.reason,
          boxStatus
        },
        body: {
          ok: true,
          boxId: tx.box.id,
          discrepancyId,
          decision: params.decision,
          boxStatus,
          eventId: tx.eventId,
          at: tx.now,
          seq: tx.seq
        }
      };
    }
  };
}

// server/index.ts
var REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/;
var VALID_STATUSES = /* @__PURE__ */ new Set(["open", "sealed", "pending_review", "received", "returned"]);
var HANDOVER_COLUMNS = [
  "tour",
  "boxCode",
  "boxTitle",
  "boxStatus",
  "itemId",
  "itemCode",
  "itemName",
  "checked",
  "anomaly",
  "arrival",
  "reasonCode",
  "sealCode",
  "note"
];
var AUDIT_COLUMNS = [
  "tour",
  "boxCode",
  "seq",
  "eventId",
  "type",
  "actorId",
  "actorRole",
  "at",
  "requestId",
  "data"
];
function sendJson(res, status, payload) {
  res.status(status).json(payload);
}
function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}
function publicUser(user) {
  return { id: user.id, name: user.name, role: user.role };
}
function sessionToken(req) {
  const raw = req.headers["x-session"];
  if (Array.isArray(raw)) return raw[0];
  return typeof raw === "string" ? raw : void 0;
}
function requireRole(actor, roles) {
  if (!roles.includes(actor.role)) fail(403, "FORBIDDEN", "role not allowed");
}
function requestBody(req) {
  let body = req.body;
  if (typeof body === "string") {
    if (body.trim() === "") return {};
    try {
      body = JSON.parse(body);
    } catch {
      fail(400, "BAD_REQUEST", "invalid JSON body");
    }
  } else if (Buffer.isBuffer(body)) {
    const text = body.toString("utf8");
    if (text.trim() === "") return {};
    try {
      body = JSON.parse(text);
    } catch {
      fail(400, "BAD_REQUEST", "invalid JSON body");
    }
  }
  if (body === void 0 || body === null) return {};
  if (typeof body !== "object" || Array.isArray(body)) return {};
  return body;
}
function requestIdOf(body) {
  const value = body.requestId;
  if (typeof value !== "string" || !REQUEST_ID_RE.test(value)) {
    fail(400, "REQUEST_ID_REQUIRED", "requestId missing or malformed");
  }
  return value;
}
function decodeId(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
function findBox(boxId) {
  const box = state.boxes.find((candidate) => candidate.id === boxId);
  if (!box) fail(404, "NOT_FOUND", "box not found");
  return box;
}
function readBoxFilter(url) {
  return {
    tour: url.searchParams.get("tour") ?? "",
    status: url.searchParams.get("status") ?? "",
    q: url.searchParams.get("q") ?? ""
  };
}
function selectBoxes(filter) {
  if (filter.status && !VALID_STATUSES.has(filter.status)) {
    fail(400, "BAD_REQUEST", "unknown status filter");
  }
  const needle = filter.q.toLowerCase();
  return state.boxes.filter((box) => {
    if (filter.tour && box.tourId !== filter.tour) return false;
    if (filter.status && box.status !== filter.status) return false;
    if (needle) {
      const inCode = box.code.toLowerCase().includes(needle);
      const inTitle = box.title.toLowerCase().includes(needle);
      const inNote = typeof box.note === "string" && box.note.toLowerCase().includes(needle);
      if (!inCode && !inTitle && !inNote) return false;
    }
    return true;
  }).sort((left, right) => left.code.localeCompare(right.code));
}
function eventsForBox(boxId) {
  return state.audit.filter((event) => event.boxId === boxId).sort((left, right) => left.seq - right.seq);
}
function buildHandoverCsv(boxes) {
  let output = csvLine(HANDOVER_COLUMNS);
  for (const box of boxes) {
    const sealCode = box.seal ? box.seal.code : "";
    for (const item of box.items) {
      output += csvLine([
        box.tourId,
        box.code,
        box.title,
        box.status,
        item.id,
        item.code,
        item.name,
        item.check.checked ? "true" : "false",
        item.check.anomaly ? "true" : "false",
        item.arrival.status,
        item.arrival.reasonCode ?? "",
        sealCode,
        box.note ?? ""
      ]);
    }
  }
  return output;
}
function buildAuditCsv(boxes) {
  let output = csvLine(AUDIT_COLUMNS);
  const ordered = [...boxes].sort((left, right) => left.code.localeCompare(right.code));
  for (const box of ordered) {
    for (const event of eventsForBox(box.id)) {
      output += csvLine([
        box.tourId,
        box.code,
        event.seq,
        event.id,
        event.type,
        event.actorId,
        event.actorRole,
        event.at,
        event.requestId,
        JSON.stringify(event.data)
      ]);
    }
  }
  return output;
}
function sendCsv(res, csv, filename) {
  res.status(200);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="' + filename + '"');
  res.send(csv);
}
async function writeCommand(res, actor, body, boxId, command) {
  const requestId = requestIdOf(body);
  const receipt = await transact(() => executeBoxCommand(command, { boxId, actor, requestId, body }));
  sendJson(res, 200, receipt);
}
async function handleRequest(req, res) {
  const url = new URL(req.url || "/", "http://localhost");
  const method = (req.method || "GET").toUpperCase();
  const pathname = url.pathname;
  if (method === "POST" && pathname === "/api/login") {
    const body = requestBody(req);
    const username = body.username;
    const password = body.password;
    if (typeof username !== "string" || typeof password !== "string" || username.length === 0 || password.length === 0) {
      fail(400, "BAD_REQUEST", "username and password required");
    }
    const user = authenticate(username, password);
    if (!user) fail(401, "INVALID_CREDENTIALS", "username or password incorrect");
    const token2 = startSession(user.id);
    sendJson(res, 200, { token: token2, user: publicUser(user) });
    return;
  }
  if (method === "GET" && pathname === "/api/health") {
    sendJson(res, 200, { ok: true, backend: "local-firestore-sim", seeded: true });
    return;
  }
  const token = sessionToken(req);
  const actor = userForToken(token);
  if (!actor) fail(401, "UNAUTHENTICATED", "login required");
  if (method === "POST" && pathname === "/api/logout") {
    endSession(token);
    sendJson(res, 200, { ok: true });
    return;
  }
  if (method === "GET" && pathname === "/api/me") {
    sendJson(res, 200, { user: publicUser(actor) });
    return;
  }
  if (method === "GET" && pathname === "/api/tours") {
    sendJson(res, 200, { tours });
    return;
  }
  if (method === "GET" && pathname === "/api/boxes") {
    const boxes = selectBoxes(readBoxFilter(url));
    sendJson(res, 200, { boxes: boxes.map(boxSummary) });
    return;
  }
  if (method === "GET" && pathname === "/api/export.csv") {
    requireRole(actor, ["supervisor"]);
    const boxes = selectBoxes(readBoxFilter(url));
    sendCsv(res, buildHandoverCsv(boxes), "lihe-handover.csv");
    return;
  }
  if (method === "GET" && pathname === "/api/audit/export.csv") {
    requireRole(actor, ["supervisor"]);
    const tourFilter = url.searchParams.get("tour") ?? "";
    const boxes = state.boxes.filter((box) => !tourFilter || box.tourId === tourFilter);
    sendCsv(res, buildAuditCsv(boxes), "lihe-audit.csv");
    return;
  }
  const boxDetailMatch = /^\/api\/boxes\/([^/]+)$/.exec(pathname);
  if (method === "GET" && boxDetailMatch) {
    const box = findBox(decodeId(boxDetailMatch[1]));
    sendJson(res, 200, { box: boxDetail(box) });
    return;
  }
  const boxAuditMatch = /^\/api\/boxes\/([^/]+)\/audit$/.exec(pathname);
  if (method === "GET" && boxAuditMatch) {
    const box = findBox(decodeId(boxAuditMatch[1]));
    sendJson(res, 200, { events: eventsForBox(box.id) });
    return;
  }
  const noteMatch = /^\/api\/boxes\/([^/]+)\/note$/.exec(pathname);
  if (method === "PATCH" && noteMatch) {
    requireRole(actor, ["supervisor", "escort"]);
    await writeCommand(res, actor, requestBody(req), decodeId(noteMatch[1]), noteCommand);
    return;
  }
  const checkMatch = /^\/api\/boxes\/([^/]+)\/check$/.exec(pathname);
  if (method === "POST" && checkMatch) {
    requireRole(actor, ["escort"]);
    await writeCommand(res, actor, requestBody(req), decodeId(checkMatch[1]), checkCommand);
    return;
  }
  const sealMatch = /^\/api\/boxes\/([^/]+)\/seal$/.exec(pathname);
  if (method === "POST" && sealMatch) {
    requireRole(actor, ["escort"]);
    await writeCommand(res, actor, requestBody(req), decodeId(sealMatch[1]), sealCommand);
    return;
  }
  const unsealMatch = /^\/api\/boxes\/([^/]+)\/unseal$/.exec(pathname);
  if (method === "POST" && unsealMatch) {
    requireRole(actor, ["supervisor"]);
    await writeCommand(res, actor, requestBody(req), decodeId(unsealMatch[1]), unsealCommand);
    return;
  }
  const scanMatch = /^\/api\/boxes\/([^/]+)\/scan$/.exec(pathname);
  if (method === "POST" && scanMatch) {
    requireRole(actor, ["receiver"]);
    await writeCommand(res, actor, requestBody(req), decodeId(scanMatch[1]), scanCommand);
    return;
  }
  const arrivalMatch = /^\/api\/boxes\/([^/]+)\/items\/([^/]+)\/arrival$/.exec(pathname);
  if (method === "POST" && arrivalMatch) {
    requireRole(actor, ["receiver"]);
    const boxId = decodeId(arrivalMatch[1]);
    const itemId = decodeId(arrivalMatch[2]);
    await writeCommand(res, actor, requestBody(req), boxId, arrivalCommand(itemId));
    return;
  }
  const reviewMatch = /^\/api\/boxes\/([^/]+)\/reviews\/([^/]+)$/.exec(pathname);
  if (method === "POST" && reviewMatch) {
    requireRole(actor, ["supervisor"]);
    const boxId = decodeId(reviewMatch[1]);
    const discrepancyId = decodeId(reviewMatch[2]);
    await writeCommand(res, actor, requestBody(req), boxId, reviewCommand(discrepancyId));
    return;
  }
  fail(404, "NOT_FOUND", "unknown route");
}
var api = (req, res) => {
  return handleRequest(req, res).catch((error) => {
    if (error instanceof ApiError) {
      if (!res.headersSent) sendError(res, error.status, error.code, error.message);
      else res.end();
      return;
    }
    console.error("[alt-command-ledger] unhandled error", error);
    if (!res.headersSent) sendError(res, 500, "INTERNAL", "internal error");
    else res.end();
  });
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  api
});
