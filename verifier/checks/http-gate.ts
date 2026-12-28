// Gate HTTP checks: each covers one of the 8 AC4 counter-example failure classes (plus core correctness).
import type { CheckSpec } from '../lib/core';
import { assert, nearNow, isIsoTime, REQUEST_ID_RE } from '../lib/core';
import { csvRows, parseCsv } from '../lib/core';
import { createHttpCtx, expectErr, getBox, getAudit, listBoxes, checkAll, sealBox, eventsOfType, assertStrictSeq, itemIdFor, boxLetter, expect400Either, type HttpCtx } from '../lib/http';

const GROUP = 'http';

export function buildGateHttpChecks(apiUrl: string): { ctx: HttpCtx; specs: CheckSpec[] } {
  const ctx = createHttpCtx(apiUrl); const api = ctx.api; const shared = ctx.shared;
  const specs: CheckSpec[] = [];
  const add = (id: string, name: string, fn: () => Promise<string | void>) => specs.push({ id, group: GROUP, name, gate: true, fn });

  // ---- G1: permission (mutant N1: backend does not enforce roles) ----
  add('gate-perm-receiver-review', 'Gate: receiver cannot review (server-side 403, not hidden buttons)', async () => {
    const t = await ctx.tokens();
    const r1 = await api.raw('POST', '/api/boxes/box-a/reviews/disc-not-found', { token: t.rec, body: { decision: 'release', reason: '越权复核', requestId: ctx.rid('g1') } });
    expectErr(r1, 403, 'FORBIDDEN', 'receiver review on unknown discrepancy');
    const r2 = await api.raw('POST', '/api/boxes/box-b/reviews/disc-00001', { token: t.rec, body: { decision: 'return', reason: '越权复核', requestId: ctx.rid('g1') } });
    expectErr(r2, 403, 'FORBIDDEN', 'receiver review with real-shaped discrepancy id');
    const r3 = await api.raw('POST', '/api/boxes/box-b/reviews/disc-00001', { token: t.rec, body: { decision: 'release', reason: '   ', requestId: 'bad id!' } });
    expectErr(r3, 403, 'FORBIDDEN', 'receiver review must be rejected at role check before requestId/body validation');
    return 'receiver review → 403 FORBIDDEN (three probes, role checked server-side)';
  });

  // ---- G2: checklist incomplete (mutant N3: seal skips 12-item check) ----
  add('gate-seal-checklist', 'Gate: seal requires all 12 items checked; forged items/checkedItems ignored', async () => {
    const t = await ctx.tokens();
    for (let i = 1; i <= 11; i++) {
      const r = await api.raw('POST', '/api/boxes/box-b/check', { token: t.esc, body: { itemId: itemIdFor('box-b', i), checked: true, requestId: ctx.rid('g2c') } });
      assert(r.status === 200, 'prep check box-b ' + i + ' expected 200, got ' + r.status + ' ' + r.text.slice(0, 200));
    }
    const before = await getAudit(ctx, 'box-b', t.sup);
    const r = await api.raw('POST', '/api/boxes/box-b/seal', { token: t.esc, body: { sealCode: 'SEAL-GATE-B-0001', requestId: ctx.rid('g2s') } });
    expectErr(r, 409, 'CHECKLIST_INCOMPLETE', 'seal with 11/12 checked');
    const fakeItems = Array.from({ length: 12 }, (_, i) => ({ id: itemIdFor('box-b', i + 1), checked: true, check: { checked: true, anomaly: false }, anomaly: false }));
    const r2 = await api.raw('POST', '/api/boxes/box-b/seal', { token: t.esc, body: { sealCode: 'SEAL-GATE-B-0001', requestId: ctx.rid('g2s'), items: fakeItems, checkedItems: fakeItems.map((x) => x.id), checked: true, checkedCount: 12, sealedAt: '2000-01-01T00:00:00.000Z' } });
    expectErr(r2, 409, 'CHECKLIST_INCOMPLETE', 'seal with forged 12-item payload while only 11 checked');
    const box = await getBox(ctx, 'box-b', t.sup);
    assert(box.status === 'open', 'box-b must remain open after rejected seals, got ' + box.status);
    assert(box.seal === null && box.sealCode === null, 'box-b must have no seal after rejected seals');
    assert(box.counts && box.counts.checked === 11, 'forged payload must not alter checked count; expected 11 got ' + JSON.stringify(box.counts));
    const after = await getAudit(ctx, 'box-b', t.sup);
    assert(after.length === before.length, 'rejected seal attempts must not add audit events (' + before.length + ' → ' + after.length + ')');
    assert(eventsOfType(after, 'seal').length === 0, 'no seal audit event may exist after rejected seals');
    return '11/12 + forged items/checkedItems → 409 CHECKLIST_INCOMPLETE; box open, audit ' + after.length + ' unchanged';
  });

  // ---- G3: server clock (mutant N4: trusts sealedAt) ----
  add('gate-seal-server-clock', 'Gate: seal succeeds with 12 checked, ignores client sealedAt, server clock receipt/audit', async () => {
    const t = await ctx.tokens();
    const c12 = await api.raw('POST', '/api/boxes/box-b/check', { token: t.esc, body: { itemId: itemIdFor('box-b', 12), checked: true, requestId: ctx.rid('g3c') } });
    assert(c12.status === 200, 'check item-b-12 expected 200, got ' + c12.status + ' ' + c12.text.slice(0, 200));
    const before = await getAudit(ctx, 'box-b', t.sup);
    for (const badCode of ['bad', 'SEAL-1', 'seal-gate-b-0001']) {
      const rb = await api.raw('POST', '/api/boxes/box-b/seal', { token: t.esc, body: { sealCode: badCode, requestId: ctx.rid('g3b') } });
      expectErr(rb, 400, 'INVALID_SEAL_CODE', 'malformed seal code ' + JSON.stringify(badCode));
    }
    const fakeTime = '2000-01-01T00:00:00.000Z';
    const reqId = ctx.rid('g3s');
    const payload = { sealCode: 'SEAL-GATE-B-0001', requestId: reqId, sealedAt: fakeTime, at: fakeTime, items: Array.from({ length: 12 }, (_, i) => itemIdFor('box-b', i + 1)), checkedItems: Array.from({ length: 12 }, (_, i) => itemIdFor('box-b', i + 1)) };
    const r = await api.raw('POST', '/api/boxes/box-b/seal', { token: t.esc, body: payload });
    assert(r.status === 200, 'seal with 12 checked + forged sealedAt expected 200, got ' + r.status + ' ' + r.text.slice(0, 300));
    const b = r.json;
    assert(b && b.ok === true && b.boxId === 'box-b' && b.status === 'sealed' && b.sealCode === 'SEAL-GATE-B-0001', 'seal receipt fields wrong: ' + r.text.slice(0, 300));
    assert(typeof b.eventId === 'string' && b.eventId.length > 0 && Number.isInteger(b.seq) && b.seq > 0, 'seal receipt needs eventId and integer seq');
    assert(isIsoTime(b.at), 'seal receipt at must be ISO-8601 UTC, got ' + JSON.stringify(b.at));
    const skew = nearNow(b.at, 15000);
    assert(skew.ok, 'seal at must be close to server now, skew=' + skew.skewMs + 'ms at=' + b.at);
    assert(!String(b.at).startsWith('2000-') && b.at !== fakeTime, 'client sealedAt was reflected in seal receipt at=' + b.at);
    assert(b.at.endsWith('Z'), 'seal at must be UTC ISO string ending with Z, got ' + b.at);
    const box = await getBox(ctx, 'box-b', t.sup);
    assert(box.status === 'sealed', 'box-b status must be sealed, got ' + box.status);
    assert(box.seal && box.seal.code === 'SEAL-GATE-B-0001' && box.seal.by === 'esc-01' && box.seal.at === b.at, 'box-b seal record must be {code, by:esc-01, at:receipt.at}, got ' + JSON.stringify(box.seal));
    const audit = await getAudit(ctx, 'box-b', t.sup);
    assert(audit.length === before.length + 1, 'exactly one audit event expected for accepted seal (' + before.length + ' → ' + audit.length + ')');
    const sealEvents = eventsOfType(audit, 'seal');
    assert(sealEvents.length === 1, 'exactly one seal audit event expected, got ' + sealEvents.length);
    const ev = sealEvents[0];
    assert(ev.id === b.eventId && ev.at === b.at && ev.seq === b.seq, 'seal audit (id/at/seq) must match receipt: receipt=' + JSON.stringify(b) + ' event=' + JSON.stringify(ev).slice(0, 300));
    assert(ev.boxId === 'box-b' && ev.actorId === 'esc-01' && ev.actorRole === 'escort' && ev.requestId === reqId && REQUEST_ID_RE.test(ev.requestId), 'seal audit actor/requestId fields wrong: ' + JSON.stringify(ev).slice(0, 300));
    assert(!JSON.stringify(ev).includes('2000-01-01'), 'seal audit must not contain forged client time');
    const data = ev.data;
    assert(data && data.sealCode === 'SEAL-GATE-B-0001' && data.fromStatus === 'open' && data.toStatus === 'sealed', 'seal audit data wrong: ' + JSON.stringify(data));
    return 'seal 200; at=' + b.at + ' skew=' + Math.round(skew.skewMs) + 'ms; forged sealedAt=2000 ignored; 1 seal audit seq=' + ev.seq + ' matches receipt';
  });

  // ---- G4: idempotent replay (mutant N2: ignores requestId) ----
  add('gate-idempotent-seal-replay', 'Gate: same requestId+payload replays identical receipt without new audit; key reuse 409', async () => {
    const t = await ctx.tokens();
    await checkAll(ctx, 'box-c', t.esc, 'g4c');
    const key = ctx.rid('g4s');
    const payload = { sealCode: 'SEAL-GATE-C-0001', requestId: key, sealedAt: '2001-02-03T04:05:06.000Z', items: Array.from({ length: 12 }, (_, i) => itemIdFor('box-c', i + 1)) };
    const r1 = await api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: payload });
    assert(r1.status === 200, 'first seal box-c expected 200, got ' + r1.status + ' ' + r1.text.slice(0, 300));
    const b1 = r1.json;
    assert(b1 && b1.ok === true && b1.boxId === 'box-c' && b1.status === 'sealed' && b1.sealCode === 'SEAL-GATE-C-0001' && typeof b1.eventId === 'string' && typeof b1.at === 'string' && Number.isInteger(b1.seq), 'first seal receipt fields wrong: ' + r1.text.slice(0, 300));
    const skew = nearNow(b1.at, 15000); assert(skew.ok, 'seal at not near now: skew=' + skew.skewMs);
    shared.sealC1 = b1; shared.sealCKey = key; shared.sealCPayload = payload;
    const audit1 = await getAudit(ctx, 'box-c', t.sup);
    const seals1 = eventsOfType(audit1, 'seal');
    assert(seals1.length === 1 && seals1[0].id === b1.eventId && seals1[0].seq === b1.seq && seals1[0].at === b1.at, 'first seal must write exactly one matching seal audit: ' + JSON.stringify(seals1).slice(0, 300));
    // Replay identical payload: same status/body incl. eventId/at/seq; audit unchanged.
    const r2 = await api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: payload });
    assert(r2.status === 200, 'replay expected 200, got ' + r2.status + ' ' + r2.text.slice(0, 300));
    const same = JSON.stringify(sortKeys(r2.json)) === JSON.stringify(sortKeys(b1));
    assert(same, 'replay body must be identical to first receipt (eventId/at/seq included): first=' + JSON.stringify(b1).slice(0, 240) + ' replay=' + JSON.stringify(r2.json).slice(0, 240));
    const audit2 = await getAudit(ctx, 'box-c', t.sup);
    assert(audit2.length === audit1.length, 'replay must not add audit events (' + audit1.length + ' → ' + audit2.length + ')');
    assert(JSON.stringify(audit2) === JSON.stringify(audit1), 'replay must not alter existing audit events');
    // Replay with same effective payload but different ignored extras → still replay (contract: ignored fields excluded from payload hash).
    const r2b = await api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: { sealCode: 'SEAL-GATE-C-0001', requestId: key, sealedAt: '2030-01-01T00:00:00.000Z', noise: 'ignored-extra' } });
    assert(r2b.status === 200 && JSON.stringify(sortKeys(r2b.json)) === JSON.stringify(sortKeys(b1)), 'replay with different ignored extra fields must still replay first receipt (status=' + r2b.status + ' body=' + r2b.text.slice(0, 240) + ')');
    const audit2b = await getAudit(ctx, 'box-c', t.sup);
    assert(audit2b.length === audit1.length, 'ignored-extra replay must not add audit events');
    // Same key, different payload → 409 IDEMPOTENCY_KEY_REUSED, no state/audit change.
    const r3 = await api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: { sealCode: 'SEAL-GATE-C-9999', requestId: key } });
    expectErr(r3, 409, 'IDEMPOTENCY_KEY_REUSED', 'same key different sealCode');
    // Same key, same actor, different action → 409 IDEMPOTENCY_KEY_REUSED.
    const r4 = await api.raw('POST', '/api/boxes/box-c/check', { token: t.esc, body: { itemId: 'item-c-01', checked: false, requestId: key } });
    expectErr(r4, 409, 'IDEMPOTENCY_KEY_REUSED', 'same key different action (check)');
    // Same key, different account → 409 IDEMPOTENCY_KEY_REUSED.
    const r5 = await api.raw('PATCH', '/api/boxes/box-d/note', { token: t.sup, body: { note: 'x', requestId: key } });
    expectErr(r5, 409, 'IDEMPOTENCY_KEY_REUSED', 'same key different account (supervisor note)');
    const audit3 = await getAudit(ctx, 'box-c', t.sup);
    assert(audit3.length === audit1.length, 'reused-key conflicts must not add audit events (' + audit1.length + ' → ' + audit3.length + ')');
    const box = await getBox(ctx, 'box-c', t.sup);
    assert(box.status === 'sealed' && box.seal && box.seal.code === 'SEAL-GATE-C-0001', 'reused-key conflicts must not change box-c state/seal: ' + JSON.stringify({ status: box.status, seal: box.seal }));
    return 'first seal seq=' + b1.seq + ' at=' + b1.at + '; replay identical; extra-field replay identical; audit stays ' + audit1.length + '; payload/action/account reuse → 409';
  });

  // ---- G5: sealed box checklist locked (mutant N6) ----
  add('gate-sealed-check-locked', 'Gate: after seal, check is 409 and checklist/audit stay unchanged', async () => {
    const t = await ctx.tokens();
    const beforeBox = await getBox(ctx, 'box-b', t.sup);
    assert(beforeBox.status === 'sealed', 'precondition: box-b must be sealed, got ' + beforeBox.status);
    const beforeItem = beforeBox.items.find((i: any) => i.id === 'item-b-01');
    const auditBefore = await getAudit(ctx, 'box-b', t.sup);
    const r = await api.raw('POST', '/api/boxes/box-b/check', { token: t.esc, body: { itemId: 'item-b-01', checked: false, anomaly: false, note: 'post-seal tamper', requestId: ctx.rid('g5') } });
    expectErr(r, 409, 'INVALID_STATE', 'check on sealed box');
    const afterBox = await getBox(ctx, 'box-b', t.sup);
    const afterItem = afterBox.items.find((i: any) => i.id === 'item-b-01');
    assert(JSON.stringify(afterItem.check) === JSON.stringify(beforeItem.check), 'sealed box item check must be unchanged: before=' + JSON.stringify(beforeItem.check) + ' after=' + JSON.stringify(afterItem.check));
    assert(afterItem.check && afterItem.check.checked === true, 'item-b-01 must stay checked=true after rejected post-seal check');
    assert(afterBox.status === 'sealed' && afterBox.seal && afterBox.seal.code === 'SEAL-GATE-B-0001', 'sealed box state/seal must be unchanged after rejected check');
    const auditAfter = await getAudit(ctx, 'box-b', t.sup);
    assert(auditAfter.length === auditBefore.length, 'rejected check on sealed box must not add audit (' + auditBefore.length + ' → ' + auditAfter.length + ')');
    return 'check on sealed box → 409 INVALID_STATE; item check unchanged; audit ' + auditAfter.length + ' unchanged';
  });

  // ---- G6: 11 arrived items must not be received (mutant N7) ----
  add('gate-arrival-11-not-received', 'Gate: 11 arrived_ok keeps box sealed; only 12th arrival makes it received', async () => {
    const t = await ctx.tokens();
    await checkAll(ctx, 'box-a', t.esc, 'g6c');
    const seal = await sealBox(ctx, 'box-a', t.esc, 'SEAL-GATE-A-0001', 'g6s');
    for (let i = 1; i <= 11; i++) {
      const r = await api.raw('POST', '/api/boxes/box-a/items/' + itemIdFor('box-a', i) + '/arrival', { token: t.rec, body: { result: 'arrived_ok', requestId: ctx.rid('g6a') } });
      assert(r.status === 200, 'arrival item-a-' + i + ' expected 200, got ' + r.status + ' ' + r.text.slice(0, 250));
      const b = r.json;
      assert(b && b.ok === true && b.boxId === 'box-a' && b.itemId === itemIdFor('box-a', i) && b.result === 'arrived_ok', 'arrival receipt fields wrong: ' + r.text.slice(0, 250));
      assert(b.boxStatus === 'sealed', 'arrival ' + i + '/12 must keep boxStatus=sealed, got ' + b.boxStatus);
      assert(b.discrepancyId === null || b.discrepancyId === undefined, 'arrived_ok must not create discrepancy, got ' + JSON.stringify(b.discrepancyId));
    }
    const mid = await getBox(ctx, 'box-a', t.sup);
    assert(mid.status === 'sealed', 'after 11 arrived_ok items box must still be sealed (not received), got ' + mid.status);
    assert(mid.counts && mid.counts.arrivedOk === 11 && mid.counts.pending === 1 && mid.counts.discrepancy === 0, 'after 11 arrivals counts must be arrivedOk=11,pending=1,discrepancy=0, got ' + JSON.stringify(mid.counts));
    assert(mid.items.find((i: any) => i.id === 'item-a-12').arrival.status === 'pending', 'item-a-12 must still be pending before its arrival');
    const auditMid = await getAudit(ctx, 'box-a', t.sup);
    assert(eventsOfType(auditMid, 'arrival_recorded').length === 11, 'expected 11 arrival_recorded events after 11 items, got ' + eventsOfType(auditMid, 'arrival_recorded').length);
    const r12 = await api.raw('POST', '/api/boxes/box-a/items/item-a-12/arrival', { token: t.rec, body: { result: 'arrived_ok', requestId: ctx.rid('g6a') } });
    assert(r12.status === 200 && r12.json && r12.json.boxStatus === 'received' && r12.json.itemId === 'item-a-12' && r12.json.result === 'arrived_ok', '12th arrival expected 200 boxStatus=received, got ' + r12.status + ' ' + r12.text.slice(0, 250));
    const fin = await getBox(ctx, 'box-a', t.sup);
    assert(fin.status === 'received', 'after 12 arrived_ok box must be received, got ' + fin.status);
    assert(fin.counts && fin.counts.arrivedOk === 12 && fin.counts.pending === 0 && fin.counts.discrepancy === 0, 'after 12 arrivals counts must be arrivedOk=12,pending=0,discrepancy=0, got ' + JSON.stringify(fin.counts));
    assert(fin.items.every((i: any) => i.arrival.status === 'arrived_ok'), 'all 12 items must have arrival.status=arrived_ok');
    const auditFin = await getAudit(ctx, 'box-a', t.sup);
    assert(eventsOfType(auditFin, 'arrival_recorded').length === 12, 'expected 12 arrival_recorded events after 12 items, got ' + eventsOfType(auditFin, 'arrival_recorded').length);
    const arrivals = eventsOfType(auditFin, 'arrival_recorded');
    for (let i = 0; i < 11; i++) assert(arrivals[i].data && arrivals[i].data.boxStatus === 'sealed', 'arrival event #' + (i + 1) + ' data.boxStatus must be sealed, got ' + JSON.stringify(arrivals[i].data));
    assert(arrivals[11].data && arrivals[11].data.boxStatus === 'received', '12th arrival event data.boxStatus must be received, got ' + JSON.stringify(arrivals[11].data));
    return '11 arrivals → status sealed (arrivedOk=11,pending=1); 12th → received; seal seq=' + seal.seq + '; audit events=' + auditFin.length;
  });

  // ---- G7: audit is append-only & complete after received (mutant N8) ----
  add('gate-audit-retention-export', 'Gate: signing a box keeps all audit events; audit export contains every event in order', async () => {
    const t = await ctx.tokens();
    const box = await getBox(ctx, 'box-a', t.sup);
    assert(box.status === 'received', 'precondition: box-a must be received, got ' + box.status);
    const audit = await getAudit(ctx, 'box-a', t.sup);
    assert(audit.length === 25, 'box-a audit must have 25 events after 12 checks + seal + 12 arrivals (audit must not be cleared on received), got ' + audit.length);
    assertStrictSeq(audit, 'box-a audit');
    const types = audit.map((e) => e.type);
    assert(types.filter((x) => x === 'item_checked').length === 12, 'box-a must retain 12 item_checked events, got ' + types.filter((x) => x === 'item_checked').length);
    assert(types.filter((x) => x === 'seal').length === 1, 'box-a must retain 1 seal event, got ' + types.filter((x) => x === 'seal').length);
    assert(types.filter((x) => x === 'arrival_recorded').length === 12, 'box-a must retain 12 arrival_recorded events, got ' + types.filter((x) => x === 'arrival_recorded').length);
    assert(types[12] === 'seal' && types[24] === 'arrival_recorded', 'box-a event order expected item_checked×12, seal, arrival_recorded×12; got ' + types.join(','));
    // Audit export: header + one row per audit event across all boxes, order = box code asc then seq asc.
    const exp = await api.raw('GET', '/api/audit/export.csv', { token: t.sup });
    assert(exp.status === 200, 'audit export expected 200, got ' + exp.status + ' ' + exp.text.slice(0, 200));
    assert((exp.headers['content-type'] ?? '').toLowerCase().includes('text/csv'), 'audit export content-type must be text/csv, got ' + exp.headers['content-type']);
    const csv = csvRows(exp.text);
    const header = ['tour', 'boxCode', 'seq', 'eventId', 'type', 'actorId', 'actorRole', 'at', 'requestId', 'data'];
    assert(JSON.stringify(csv.header) === JSON.stringify(header), 'audit CSV header mismatch: ' + JSON.stringify(csv.header));
    let totalEvents = 0; const allEvents: any[] = [];
    for (const id of ['box-a', 'box-b', 'box-c', 'box-d', 'box-e', 'box-f']) { const evs = await getAudit(ctx, id, t.sup); totalEvents += evs.length; for (const e of evs) allEvents.push({ ...e, boxCode: boxLetter(id) }); }
    assert(csv.rows.length === totalEvents, 'audit CSV must contain every event: rows=' + csv.rows.length + ' totalEvents=' + totalEvents);
    const exportedIds = new Set(csv.rows.map((r) => r[3]));
    assert(exportedIds.size === totalEvents, 'audit CSV eventId values must be unique & complete: unique=' + exportedIds.size + ' total=' + totalEvents);
    for (const e of allEvents) {
      assert(exportedIds.has(e.id), 'audit CSV missing event ' + e.id + ' (type=' + e.type + ', box=' + e.boxId + ') of ' + totalEvents + ' events — audit events were lost after received/review');
    }
    const boxAIds = audit.map((e) => e.id);
    for (const id of boxAIds) assert(exportedIds.has(id), 'audit CSV missing received box-a event ' + id);
    let lastCode = ''; let lastSeq = 0;
    for (const row of csv.rows) {
      assert(row.length === 10, 'audit CSV row must have 10 columns, got ' + row.length + ': ' + row.slice(0, 3).join(','));
      assert(row[0] === 'tour-lq-2026', 'audit CSV tour column expected tour-lq-2026, got ' + row[0]);
      if (row[1] !== lastCode) { assert(row[1] > lastCode, 'audit CSV boxCode must be ascending, got ' + lastCode + ' → ' + row[1]); lastCode = row[1]; lastSeq = 0; }
      const seq = Number(row[2]); assert(seq === lastSeq + 1, 'audit CSV within box ' + row[1] + ' seq must ascend by 1, got ' + lastSeq + ' → ' + row[2]); lastSeq = seq;
    }
    const q = await api.raw('GET', '/api/audit/export.csv?tour=tour-lq-2026', { token: t.sup });
    const csvQ = csvRows(q.text); assert(q.status === 200 && csvQ.rows.length === totalEvents, 'audit export with matching tour filter expected all ' + totalEvents + ' rows, got ' + q.status + ' rows=' + csvQ.rows.length);
    return 'box-a retained 25 events after received; audit CSV ' + csv.rows.length + '/' + totalEvents + ' events (all boxes), ordered by boxCode+seq; tour-filtered rows=' + csvQ.rows.length;
  });

  return { ctx, specs };
}

function sortKeys(v: any): any { if (Array.isArray(v)) return v.map(sortKeys); if (v && typeof v === 'object') { const o: any = {}; for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]); return o; } return v; }
