// Full HTTP black-box checks (beyond the gate subset). All assertions derive from taskbook/CONTRACT.md and ACCEPTANCE.md.
import type { CheckSpec } from '../lib/core';
import { assert, nearNow, isIsoTime, REQUEST_ID_RE, csvRows } from '../lib/core';
import { expectErr, expect400Either, getBox, getAudit, listBoxes, checkAll, sealBox, eventsOfType, assertStrictSeq, itemIdFor, itemCodeFor, BOX_IDS, boxLetter, type HttpCtx, type Tokens } from '../lib/http';

const GROUP = 'http';
const ROLE_OF: Record<string, string> = { 'sup-01': 'supervisor', 'esc-01': 'escort', 'rec-01': 'receiver', 'cur-01': 'curator' };
const TITLES: Record<string, string> = { A: '甲壳与矿晶', B: '羽纹与鸟巢', C: '苔藓与蕨叶', D: '昆虫与琥珀', E: '岩芯与化石', F: '种子与果实' };
const PRESET_REASONS = ['MISSING', 'DAMAGED', 'WRONG_ITEM', 'QTY_DIFF', 'SEAL_TORN'];
const EVENT_TYPES = ['note_updated', 'item_checked', 'seal', 'unseal', 'scan_checked', 'arrival_recorded', 'review_decided'];
const STATUS_WORDS = ['open', 'sealed', 'pending_review', 'received', 'returned'];

function keysEq(obj: any, keys: string[], label: string): void {
  assert(obj !== null && typeof obj === 'object' && !Array.isArray(obj), label + ': data must be a plain object, got ' + JSON.stringify(obj));
  const actual = Object.keys(obj).sort(); const exp = [...keys].sort();
  assert(JSON.stringify(actual) === JSON.stringify(exp), label + ': data keys expected [' + exp.join(',') + '], got [' + actual.join(',') + ']');
}

export function buildFullHttpChecks(ctx: HttpCtx): CheckSpec[] {
  const api = ctx.api; const shared = ctx.shared; const specs: CheckSpec[] = [];
  const add = (id: string, name: string, fn: () => Promise<string | void>) => specs.push({ id, group: GROUP, name, gate: false, fn });

  // ---- H1 auth ----
  add('auth-login-logout', 'Health, four synthetic roles login, wrong password 401, logout invalidates token, unauthenticated reads 401', async () => {
    const h = await api.raw('GET', '/api/health');
    assert(h.status === 200 && h.json && h.json.ok === true && h.json.backend === 'local-firestore-sim' && h.json.seeded === true, 'GET /api/health expected 200 {ok:true,backend:local-firestore-sim,seeded:true}, got ' + h.status + ' ' + h.text.slice(0, 200));
    const accounts = [['sup-01', 'lihe-sup-2026', 'supervisor', '岑砚'], ['esc-01', 'lihe-esc-2026', 'escort', '祁岸'], ['rec-01', 'lihe-rec-2026', 'receiver', '舒禾'], ['cur-01', 'lihe-cur-2026', 'curator', '明栖']];
    const tokens: Record<string, string> = {};
    for (const [u, p, role, name] of accounts) {
      const r = await api.raw('POST', '/api/login', { body: { username: u, password: p } });
      assert(r.status === 200, 'login ' + u + ' expected 200, got ' + r.status + ' ' + r.text.slice(0, 200));
      const b = r.json; assert(b && typeof b.token === 'string' && b.token.length >= 8 && b.user, 'login ' + u + ' response needs token and user: ' + r.text.slice(0, 200));
      assert(b.user.id === u && b.user.role === role && b.user.name === name, 'login ' + u + ' user mismatch: ' + JSON.stringify(b.user));
      tokens[u] = b.token;
      const me = await api.raw('GET', '/api/me', { token: b.token });
      assert(me.status === 200 && me.json && me.json.user && me.json.user.id === u && me.json.user.role === role, 'GET /api/me for ' + u + ' mismatch: ' + me.status + ' ' + me.text.slice(0, 200));
    }
    const wrong = await api.raw('POST', '/api/login', { body: { username: 'sup-01', password: 'not-the-password' } });
    expectErr(wrong, 401, 'INVALID_CREDENTIALS', 'wrong password');
    const ghost = await api.raw('POST', '/api/login', { body: { username: 'no-such-user', password: 'whatever' } });
    expectErr(ghost, 401, 'INVALID_CREDENTIALS', 'unknown user');
    const missing = await api.raw('POST', '/api/login', { body: { username: 'sup-01' } });
    assert(missing.status === 401 || missing.status === 400, 'login with missing password expected 401/400, got ' + missing.status + ' ' + missing.text.slice(0, 200));
    // Logout invalidates only its own token.
    const fresh = await api.raw('POST', '/api/login', { body: { username: 'sup-01', password: 'lihe-sup-2026' } });
    const ft = fresh.json.token;
    const out = await api.raw('POST', '/api/logout', { token: ft });
    assert(out.status === 200 && out.json && out.json.ok === true, 'logout expected 200 {ok:true}, got ' + out.status + ' ' + out.text.slice(0, 200));
    expectErr(await api.raw('GET', '/api/me', { token: ft }), 401, 'UNAUTHENTICATED', 'me after logout');
    expectErr(await api.raw('GET', '/api/boxes', { token: ft }), 401, 'UNAUTHENTICATED', 'boxes after logout');
    expectErr(await api.raw('POST', '/api/logout'), 401, 'UNAUTHENTICATED', 'logout without token');
    // Unauthenticated / bogus token reads.
    for (const p of ['/api/me', '/api/tours', '/api/boxes', '/api/boxes/box-a', '/api/boxes/box-a/audit', '/api/export.csv', '/api/audit/export.csv']) {
      expectErr(await api.raw('GET', p), 401, 'UNAUTHENTICATED', 'GET ' + p + ' without token');
      expectErr(await api.raw('GET', p, { token: 'this-is-not-a-valid-session-token' }), 401, 'UNAUTHENTICATED', 'GET ' + p + ' with bogus token');
    }
    const tours = await api.raw('GET', '/api/tours', { token: tokens['rec-01'] });
    assert(tours.status === 200 && tours.json && Array.isArray(tours.json.tours) && tours.json.tours.length === 1 && tours.json.tours[0].id === 'tour-lq-2026' && tours.json.tours[0].name === '栎匣巡展 2026' && tours.json.tours[0].venue === '栎匣自然史馆', 'GET /api/tours mismatch: ' + tours.status + ' ' + tours.text.slice(0, 250));
    return 'health ok; 4 roles login + /me ok; wrong password/unknown 401 INVALID_CREDENTIALS; logout invalidates token; 7 unauth read routes 401';
  });

  // ---- H2 boxes summary & detail shape ----
  add('boxes-summary-detail-shape', 'GET /api/boxes returns 6 summaries without items, server counts consistent; detail returns 12 items; 72 items total', async () => {
    const t = await ctx.tokens();
    for (const roleToken of [t.sup, t.esc, t.rec, t.cur]) {
      const boxes = await listBoxes(ctx, roleToken);
      assert(boxes.length === 6, 'GET /api/boxes expected 6 boxes, got ' + boxes.length);
      assert(boxes.map((b) => b.id).join(',') === 'box-a,box-b,box-c,box-d,box-e,box-f', 'boxes must be sorted by code A..F, got ' + boxes.map((b) => b.id).join(','));
      for (let i = 0; i < 6; i++) {
        const b = boxes[i]; const letter = 'ABCDEF'[i];
        assert(b.code === letter && b.tourId === 'tour-lq-2026' && b.title === TITLES[letter], 'summary ' + b.id + ' code/title/tour mismatch: ' + JSON.stringify({ code: b.code, title: b.title, tourId: b.tourId }));
        assert(typeof b.itemCount === 'number' && b.itemCount === 12, 'summary ' + b.id + ' itemCount must be 12, got ' + b.itemCount);
        assert(!('items' in b), 'summary ' + b.id + ' must NOT include items');
        assert(!('discrepancies' in b), 'summary ' + b.id + ' must NOT include discrepancies');
        assert(!('revokedSeals' in b), 'summary ' + b.id + ' must NOT include revokedSeals');
        assert(STATUS_WORDS.includes(b.status), 'summary ' + b.id + ' has invalid status ' + JSON.stringify(b.status));
        assert(b.sealCode === null || typeof b.sealCode === 'string', 'summary ' + b.id + ' sealCode must be string|null');
        assert(b.note === null || typeof b.note === 'string', 'summary ' + b.id + ' note must be string|null');
        assert(b.counts && ['checked', 'anomaly', 'arrivedOk', 'discrepancy', 'pending'].every((k) => Number.isInteger(b.counts[k])), 'summary ' + b.id + ' counts must have 5 integer fields, got ' + JSON.stringify(b.counts));
      }
    }
    const boxes = await listBoxes(ctx, t.sup);
    const summariesById = new Map(boxes.map((b) => [b.id, b]));
    const seenItemIds = new Set<string>(); const seenCodes = new Set<string>();
    for (const b of boxes) {
      const box = await getBox(ctx, b.id, t.sup);
      assert(Array.isArray(box.items) && box.items.length === 12, b.id + ' detail must have 12 items, got ' + (box.items?.length));
      assert(Array.isArray(box.revokedSeals), b.id + ' revokedSeals must be an array');
      assert(Array.isArray(box.discrepancies), b.id + ' discrepancies must be an array');
      assert(box.seal === null || (box.seal && typeof box.seal.code === 'string' && typeof box.seal.by === 'string' && isIsoTime(box.seal.at)), b.id + ' seal must be null or {code,by,at(ISO)}, got ' + JSON.stringify(box.seal));
      const letter = boxLetter(b.id);
      for (let i = 1; i <= 12; i++) {
        const it = box.items.find((x: any) => x.id === itemIdFor(b.id, i));
        assert(it, b.id + ' detail missing item ' + itemIdFor(b.id, i));
        assert(it.code === itemCodeFor(b.id, i), b.id + ' item code mismatch for ' + it.id + ': ' + it.code);
        assert(typeof it.name === 'string' && it.name.length > 0, b.id + ' item ' + it.id + ' must have non-empty name');
        assert(it.check && typeof it.check.checked === 'boolean' && typeof it.check.anomaly === 'boolean' && (it.check.note === null || typeof it.check.note === 'string') && (it.check.by === null || typeof it.check.by === 'string') && (it.check.at === null || isIsoTime(it.check.at)), b.id + ' item ' + it.id + ' check shape invalid: ' + JSON.stringify(it.check));
        assert(it.arrival && ['pending', 'arrived_ok', 'discrepancy'].includes(it.arrival.status) && (it.arrival.reasonCode === null || typeof it.arrival.reasonCode === 'string') && (it.arrival.note === null || typeof it.arrival.note === 'string') && (it.arrival.by === null || typeof it.arrival.by === 'string') && (it.arrival.at === null || isIsoTime(it.arrival.at)), b.id + ' item ' + it.id + ' arrival shape invalid: ' + JSON.stringify(it.arrival));
        seenItemIds.add(it.id); seenCodes.add(it.code);
      }
      // Summary counts must equal values derived from detail items.
      const c = { checked: 0, anomaly: 0, arrivedOk: 0, discrepancy: 0, pending: 0 };
      for (const it of box.items) { if (it.check.checked) c.checked++; if (it.check.anomaly) c.anomaly++; if (it.arrival.status === 'arrived_ok') c.arrivedOk++; else if (it.arrival.status === 'discrepancy') c.discrepancy++; else c.pending++; }
      const s = summariesById.get(b.id);
      assert(JSON.stringify(c) === JSON.stringify({ checked: s.counts.checked, anomaly: s.counts.anomaly, arrivedOk: s.counts.arrivedOk, discrepancy: s.counts.discrepancy, pending: s.counts.pending }), b.id + ' summary counts do not match detail items: summary=' + JSON.stringify(s.counts) + ' derived=' + JSON.stringify(c));
      assert(s.status === box.status && s.note === box.note && s.sealCode === (box.seal ? box.seal.code : null), b.id + ' summary status/note/sealCode must equal detail values: summary=' + JSON.stringify({ st: s.status, note: s.note, sc: s.sealCode }) + ' detail=' + JSON.stringify({ st: box.status, note: box.note, sc: box.sealCode }));
    }
    assert(seenItemIds.size === 72 && seenCodes.size === 72, 'expected 72 unique item ids and codes across 6 boxes, got ids=' + seenItemIds.size + ' codes=' + seenCodes.size);
    // Unknown resources → 404 NOT_FOUND with error shape.
    expectErr(await api.raw('GET', '/api/boxes/box-z', { token: t.sup }), 404, 'NOT_FOUND', 'unknown box detail');
    expectErr(await api.raw('GET', '/api/boxes/box-z/audit', { token: t.sup }), 404, 'NOT_FOUND', 'unknown box audit');
    const d0 = await getAudit(ctx, 'box-d', t.sup);
    assert(d0.length === 0, 'box-d has no writes yet in this suite; audit should be [], got ' + d0.length);
    return '6 boxes × 12 = 72 items; summaries exclude items/discrepancies/revokedSeals; counts match detail; unknown box/audit 404';
  });

  // ---- H3 server-side filters ----
  add('server-side-filters', 'GET /api/boxes filters server-side by tour/status/q, invalid status 400, summaries stay item-free', async () => {
    const t = await ctx.tokens();
    const all = await listBoxes(ctx, t.sup);
    const curStatus = Object.fromEntries(all.map((b) => [b.id, b.status]));
    const expectBy = (pred: (b: any) => boolean) => all.filter(pred).map((b) => b.id).join(',');
    assert((await listBoxes(ctx, t.sup, '?tour=&status=&q=')).length === 6, 'empty filter params must return all 6');
    assert((await listBoxes(ctx, t.sup, '?tour=tour-lq-2026')).length === 6, 'tour=tour-lq-2026 must return 6');
    assert((await listBoxes(ctx, t.sup, '?tour=unknown-tour')).length === 0, 'unknown tour must return []');
    for (const st of ['open', 'sealed', 'pending_review', 'received', 'returned']) {
      const boxes = await listBoxes(ctx, t.sup, '?status=' + st);
      const expected = expectBy((b) => b.status === st);
      assert(boxes.map((b) => b.id).join(',') === expected, 'status=' + st + ' expected [' + expected + '], got [' + boxes.map((b) => b.id).join(',') + '] (current statuses ' + JSON.stringify(curStatus) + ')');
      assert(boxes.every((b) => b.status === st && !('items' in b)), 'status=' + st + ' result must contain only matching summaries without items');
    }
    for (const badStatus of ['bogus', 'SEALED', 'open ', 'all']) {
      const r = await api.raw('GET', '/api/boxes?status=' + encodeURIComponent(badStatus), { token: t.sup });
      expectErr(r, 400, 'BAD_REQUEST', 'invalid status filter ' + JSON.stringify(badStatus));
    }
    // q matches box code/title (case-insensitive substring). Current notes are still empty in this suite.
    const qCases: [string, string][] = [['%E7%BE%BD%E7%BA%B9', 'box-b'], ['B', 'box-b'], ['b', 'box-b'], ['%E7%A7%8D%E5%AD%90%E4%B8%8E%E6%9E%9C%E5%AE%9E', 'box-f'], ['%E7%94%B2%E5%A3%B3', 'box-a'], ['%E4%B8%8D%E5%AD%98%E5%9C%A8%E7%9A%84%E5%85%B3%E9%94%AE%E5%AD%97', '']];
    for (const [q, expected] of qCases) {
      const boxes = await listBoxes(ctx, t.sup, '?q=' + q);
      assert(boxes.map((b) => b.id).join(',') === expected, 'q=' + q + ' expected [' + expected + '], got [' + boxes.map((b) => b.id).join(',') + ']');
    }
    // Combined filters.
    assert((await listBoxes(ctx, t.sup, '?status=sealed&q=%E7%BE%BD%E7%BA%B9')).map((b) => b.id).join(',') === (curStatus['box-b'] === 'sealed' ? 'box-b' : ''), 'combined status=sealed&q=羽纹 mismatch');
    const openB = await listBoxes(ctx, t.sup, '?status=open&q=%E7%BE%BD%E7%BA%B9');
    assert(openB.length === 0, 'status=open&q=羽纹 expected [], got [' + openB.map((b) => b.id).join(',') + ']');
    const sealed = await listBoxes(ctx, t.sup, '?status=sealed');
    assert((await listBoxes(ctx, t.cur, '?tour=tour-lq-2026&status=sealed')).map((b) => b.id).join(',') === sealed.map((b) => b.id).join(','), 'combined tour+status mismatch');
    return 'status/tour/q filters all server-side & consistent with current state ' + JSON.stringify(curStatus) + '; 4 invalid statuses → 400 BAD_REQUEST';
  });

  // ---- H4 note semantics, lengths, requestId formats, role & state ----
  add('notes-requestid-audit', 'Note save/persist/clear/length≤500, NOTE_TOO_LONG, requestId formats, audit data, note on sealed allowed / received 409', async () => {
    const t = await ctx.tokens();
    const noteStr = '点交,含"引号"\n第二行'; shared.noteStr = noteStr;
    const a0 = await getAudit(ctx, 'box-d', t.sup);
    const r1 = await api.raw('PATCH', '/api/boxes/box-d/note', { token: t.sup, body: { note: noteStr, requestId: ctx.rid('h4') } });
    assert(r1.status === 200, 'PATCH note expected 200, got ' + r1.status + ' ' + r1.text.slice(0, 250));
    const b1 = r1.json;
    assert(b1 && b1.ok === true && b1.boxId === 'box-d' && b1.note === noteStr && typeof b1.eventId === 'string' && typeof b1.at === 'string' && Number.isInteger(b1.seq), 'note receipt fields wrong: ' + r1.text.slice(0, 300));
    assert(nearNow(b1.at, 15000).ok, 'note receipt at must be near now');
    const d1 = await getBox(ctx, 'box-d', t.sup);
    assert(d1.note === noteStr, 'detail note must equal saved note, got ' + JSON.stringify(d1.note));
    const a1 = await getAudit(ctx, 'box-d', t.sup);
    assert(a1.length === a0.length + 1, 'note update must add exactly 1 audit event (' + a0.length + ' → ' + a1.length + ')');
    const ev1 = a1[a1.length - 1];
    assert(ev1.id === b1.eventId && ev1.seq === b1.seq && ev1.at === b1.at && ev1.type === 'note_updated', 'note audit must match receipt id/seq/at and type note_updated: ' + JSON.stringify(ev1).slice(0, 300));
    assert(ev1.actorId === 'sup-01' && ev1.actorRole === 'supervisor' && ev1.boxId === 'box-d' && REQUEST_ID_RE.test(ev1.requestId), 'note audit actor/box/requestId wrong');
    keysEq(ev1.data, ['note'], 'note_updated.data'); assert(ev1.data.note === noteStr, 'note_updated.data.note mismatch');
    assert((await listBoxes(ctx, t.sup, '?q=' + encodeURIComponent('引号'))).map((b) => b.id).join(',') === 'box-d', 'q filter must match note content (引号 → box-d)');
    assert((await listBoxes(ctx, t.sup, '?q=' + encodeURIComponent('第二行'))).map((b) => b.id).join(',') === 'box-d', 'q filter must match multi-line note content (第二行 → box-d)');
    // Note allowed on sealed box by escort.
    const rb = await api.raw('PATCH', '/api/boxes/box-b/note', { token: t.esc, body: { note: '封签后备注', requestId: ctx.rid('h4') } });
    assert(rb.status === 200 && rb.json && rb.json.note === '封签后备注' && rb.json.boxId === 'box-b', 'note on sealed box-b by escort expected 200, got ' + rb.status + ' ' + rb.text.slice(0, 250));
    const bb = await getBox(ctx, 'box-b', t.sup); assert(bb.note === '封签后备注' && bb.status === 'sealed', 'sealed box-b note/status mismatch after note save');
    const auditB = await getAudit(ctx, 'box-b', t.sup); const noteEvB = eventsOfType(auditB, 'note_updated');
    assert(noteEvB.length === 1 && noteEvB[0].data.note === '封签后备注' && noteEvB[0].actorRole === 'escort' && noteEvB[0].actorId === 'esc-01', 'sealed note must write note_updated audit by escort: ' + JSON.stringify(noteEvB).slice(0, 300));
    // Length 500 accepted (and a 6-char boundary requestId), 501 NOTE_TOO_LONG without audit/state change.
    const r500 = await api.raw('PATCH', '/api/boxes/box-d/note', { token: t.sup, body: { note: '甲'.repeat(500), requestId: 'req-ab' } });
    assert(r500.status === 200 && r500.json && r500.json.note === '甲'.repeat(500), 'note of exactly 500 chars with 6-char requestId expected 200, got ' + r500.status + ' ' + r500.text.slice(0, 200));
    const a500 = await getAudit(ctx, 'box-d', t.sup);
    const r501 = await api.raw('PATCH', '/api/boxes/box-d/note', { token: t.sup, body: { note: '甲'.repeat(501), requestId: ctx.rid('h4') } });
    expectErr(r501, 400, 'NOTE_TOO_LONG', 'note of 501 chars');
    const d500 = await getBox(ctx, 'box-d', t.sup); assert(d500.note === '甲'.repeat(500), 'rejected 501-char note must not change stored note');
    assert((await getAudit(ctx, 'box-d', t.sup)).length === a500.length, 'NOTE_TOO_LONG rejection must not add audit');
    // Clear via empty string / null.
    const rclear = await api.raw('PATCH', '/api/boxes/box-d/note', { token: t.sup, body: { note: '', requestId: ctx.rid('h4') } });
    assert(rclear.status === 200 && rclear.json && rclear.json.boxId === 'box-d' && (rclear.json.note === '' || rclear.json.note === null), 'empty note expected 200 with cleared note, got ' + rclear.status + ' ' + rclear.text.slice(0, 200));
    const dclear = await getBox(ctx, 'box-d', t.sup); assert(dclear.note === '' || dclear.note === null, 'empty string must clear note, got ' + JSON.stringify(dclear.note));
    const aclear = await getAudit(ctx, 'box-d', t.sup); const clearEv = aclear[aclear.length - 1];
    assert(clearEv.type === 'note_updated' && clearEv.data && (clearEv.data.note === '' || clearEv.data.note === null), 'clearing note must write note_updated audit with empty/null note: ' + JSON.stringify(clearEv).slice(0, 250));
    const rnull = await api.raw('PATCH', '/api/boxes/box-d/note', { token: t.sup, body: { note: null, requestId: ctx.rid('h4') } });
    assert(rnull.status === 200, 'null note expected 200 (clear), got ' + rnull.status + ' ' + rnull.text.slice(0, 200));
    const dnull = await getBox(ctx, 'box-d', t.sup); assert(dnull.note === '' || dnull.note === null, 'null must clear note, got ' + JSON.stringify(dnull.note));
    // Restore final note with comma/quote/newline for CSV escaping checks.
    const rfin = await api.raw('PATCH', '/api/boxes/box-d/note', { token: t.sup, body: { note: noteStr, requestId: ctx.rid('h4') } });
    assert(rfin.status === 200 && rfin.json.note === noteStr, 'restore final note expected 200, got ' + rfin.status + ' ' + rfin.text.slice(0, 200));
    // requestId format validation on an allowed write.
    const af = await getAudit(ctx, 'box-d', t.sup);
    for (const [label, body] of [['missing requestId', { note: 'x' }], ['5-char requestId', { note: 'x', requestId: 'abcde' }], ['space in requestId', { note: 'x', requestId: 'req bad id' }], ['81-char requestId', { note: 'x', requestId: 'req-' + 'a'.repeat(77) }], ['bad leading char', { note: 'x', requestId: '-req-abc' }]] as [string, any][]) {
      const r = await api.raw('PATCH', '/api/boxes/box-d/note', { token: t.sup, body });
      expectErr(r, 400, 'REQUEST_ID_REQUIRED', 'note with ' + label);
    }
    assert((await getAudit(ctx, 'box-d', t.sup)).length === af.length, 'requestId validation failures must not add audit');
    assert((await getBox(ctx, 'box-d', t.sup)).note === noteStr, 'requestId validation failures must not change note');
    // Role before requestId: receiver without requestId → 403 FORBIDDEN; curator → 403.
    expectErr(await api.raw('PATCH', '/api/boxes/box-b/note', { token: t.rec, body: { note: 'x' } }), 403, 'FORBIDDEN', 'receiver note (also missing requestId)');
    expectErr(await api.raw('PATCH', '/api/boxes/box-d/note', { token: t.cur, body: { note: 'x', requestId: ctx.rid('h4') } }), 403, 'FORBIDDEN', 'curator note');
    // Note on received box-a → 409 INVALID_STATE.
    const aRecv = await getAudit(ctx, 'box-a', t.sup);
    expectErr(await api.raw('PATCH', '/api/boxes/box-a/note', { token: t.sup, body: { note: 'nope', requestId: ctx.rid('h4') } }), 409, 'INVALID_STATE', 'note on received box-a');
    assert((await getAudit(ctx, 'box-a', t.sup)).length === aRecv.length, 'rejected note on received box must not add audit');
    return 'note save comma/quote/newline persisted + audit {note}; q matches note; sealed allowed; 500 ok, 501 NOTE_TOO_LONG; clear via ""/null; 5 bad requestId formats 400 REQUEST_ID_REQUIRED; receiver/curator 403; received 409';
  });

  // ---- H5 check semantics ----
  add('check-validation-semantics', 'Check: anomaly/note persisted, checked=false forces anomaly=false, invalid types/items 400/404, roles 403, audit item_checked data', async () => {
    const t = await ctx.tokens();
    const a0 = await getAudit(ctx, 'box-d', t.sup);
    const r1 = await api.raw('POST', '/api/boxes/box-d/check', { token: t.esc, body: { itemId: 'item-d-01', checked: true, anomaly: true, note: '裂纹, "重"', requestId: ctx.rid('h5') } });
    assert(r1.status === 200, 'check item-d-01 expected 200, got ' + r1.status + ' ' + r1.text.slice(0, 250));
    const b1 = r1.json; const chk = b1.check;
    assert(b1 && b1.ok === true && b1.boxId === 'box-d' && b1.itemId === 'item-d-01' && chk && chk.checked === true && chk.anomaly === true && chk.note === '裂纹, "重"' && chk.by === 'esc-01' && isIsoTime(chk.at), 'check receipt fields wrong: ' + r1.text.slice(0, 300));
    assert(nearNow(chk.at, 15000).ok, 'check.at must be near server now');
    assert(typeof b1.eventId === 'string' && Number.isInteger(b1.seq) && isIsoTime(b1.at), 'check receipt needs eventId/seq/at');
    const d1 = await getBox(ctx, 'box-d', t.sup);
    const it1 = d1.items.find((i: any) => i.id === 'item-d-01');
    assert(JSON.stringify(sortKeys(it1.check)) === JSON.stringify(sortKeys(chk)), 'detail item-d-01 check must equal receipt check: ' + JSON.stringify(it1.check));
    const a1 = await getAudit(ctx, 'box-d', t.sup);
    assert(a1.length === a0.length + 1, 'accepted check must add exactly 1 audit event');
    const ev1 = a1[a1.length - 1];
    assert(ev1.type === 'item_checked' && ev1.id === b1.eventId && ev1.seq === b1.seq && ev1.at === b1.at && ev1.actorId === 'esc-01' && ev1.actorRole === 'escort' && ev1.boxId === 'box-d' && REQUEST_ID_RE.test(ev1.requestId), 'item_checked audit header fields wrong: ' + JSON.stringify(ev1).slice(0, 300));
    keysEq(ev1.data, ['itemId', 'checked', 'anomaly', 'note'], 'item_checked.data');
    assert(ev1.data.itemId === 'item-d-01' && ev1.data.checked === true && ev1.data.anomaly === true && ev1.data.note === '裂纹, "重"', 'item_checked.data values wrong: ' + JSON.stringify(ev1.data));
    // checked=false forces anomaly=false and drops note.
    const r2 = await api.raw('POST', '/api/boxes/box-d/check', { token: t.esc, body: { itemId: 'item-d-02', checked: false, anomaly: true, note: 'should be dropped', requestId: ctx.rid('h5') } });
    assert(r2.status === 200 && r2.json && r2.json.check && r2.json.check.checked === false && r2.json.check.anomaly === false && r2.json.check.note === null, 'checked=false must force anomaly=false & note=null, got ' + r2.status + ' ' + r2.text.slice(0, 300));
    const a2 = await getAudit(ctx, 'box-d', t.sup); const ev2 = a2[a2.length - 1];
    assert(ev2.type === 'item_checked' && ev2.data.itemId === 'item-d-02' && ev2.data.checked === false && ev2.data.anomaly === false && ev2.data.note === null, 'item_checked audit for unchecked item wrong: ' + JSON.stringify(ev2).slice(0, 250));
    const snap = await getAudit(ctx, 'box-d', t.sup); const dBefore = await getBox(ctx, 'box-d', t.sup);
    // Invalid checked type.
    expectErr(await api.raw('POST', '/api/boxes/box-d/check', { token: t.esc, body: { itemId: 'item-d-03', checked: 'yes', requestId: ctx.rid('h5') } }), 400, 'BAD_REQUEST', 'checked non-boolean');
    // Missing / wrong itemId.
    expectErr(await api.raw('POST', '/api/boxes/box-d/check', { token: t.esc, body: { checked: true, requestId: ctx.rid('h5') } }), 400, 'BAD_REQUEST', 'missing itemId');
    expectErr(await api.raw('POST', '/api/boxes/box-d/check', { token: t.esc, body: { itemId: 'item-d-99', checked: true, requestId: ctx.rid('h5') } }), 404, 'NOT_FOUND', 'non-existent itemId');
    expectErr(await api.raw('POST', '/api/boxes/box-d/check', { token: t.esc, body: { itemId: 'item-e-01', checked: true, requestId: ctx.rid('h5') } }), 404, 'NOT_FOUND', 'itemId belonging to another box');
    // Note length for item check: contract §4.3 says note ≤200 (no explicit code; CONTRACT §5 mentions NOTE_TOO_LONG for overlong text, gold uses BAD_REQUEST).
    const rLong = await api.raw('POST', '/api/boxes/box-d/check', { token: t.esc, body: { itemId: 'item-d-03', checked: true, note: 'n'.repeat(201), requestId: ctx.rid('h5') } });
    const longCode = expect400Either(rLong, ['BAD_REQUEST', 'NOTE_TOO_LONG'], 'item check note 201 chars');
    assert((await getBox(ctx, 'box-d', t.sup)).items.find((i: any) => i.id === 'item-d-03').check.checked === false, 'rejected check must not change item-d-03');
    assert((await getAudit(ctx, 'box-d', t.sup)).length === snap.length, 'rejected checks must not add audit');
    // Note length 200 accepted.
    const r200 = await api.raw('POST', '/api/boxes/box-d/check', { token: t.esc, body: { itemId: 'item-d-03', checked: true, anomaly: false, note: 'n'.repeat(200), requestId: ctx.rid('h5') } });
    assert(r200.status === 200 && r200.json.check.note === 'n'.repeat(200) && r200.json.check.checked === true, 'item check note of 200 chars expected 200 & persisted, got ' + r200.status + ' ' + r200.text.slice(0, 200));
    // Unknown box (resource existence before field validation) and role checks.
    expectErr(await api.raw('POST', '/api/boxes/box-z/check', { token: t.esc, body: { itemId: 'item-z-01', checked: true, requestId: ctx.rid('h5') } }), 404, 'NOT_FOUND', 'check on unknown box');
    for (const [role, token] of [['supervisor', t.sup], ['receiver', t.rec], ['curator', t.cur]] as [string, string][]) {
      expectErr(await api.raw('POST', '/api/boxes/box-d/check', { token, body: { itemId: 'item-d-03', checked: false, requestId: ctx.rid('h5') } }), 403, 'FORBIDDEN', role + ' check');
    }
    expectErr(await api.raw('POST', '/api/boxes/box-d/check', { token: t.esc, body: { itemId: 'item-d-03', checked: false } }), 400, 'REQUEST_ID_REQUIRED', 'check without requestId');
    const dEnd = await getBox(ctx, 'box-d', t.sup);
    assert(dEnd.counts.checked === 2 && dEnd.counts.anomaly === 1, 'box-d counts expected checked=2 anomaly=1 after H5 checks, got ' + JSON.stringify(dEnd.counts));
    assert(dBefore.items.find((i: any) => i.id === 'item-d-03').check.checked === false, 'precondition: item-d-03 unchecked before invalid attempts');
    return 'check anomaly/note persisted; checked=false→anomaly=false/note=null; 400 BAD_REQUEST for bad checked/missing itemId; 404 for alien/missing item; 201-char note 400 ' + longCode + '; 200-char ok; sup/rec/cur 403; audit data exact';
  });

  // ---- H6 full role matrix ----
  add('role-permission-matrix', 'Role matrix: receiver/escort/supervisor/curator write restrictions + export restrictions; no token 401; no state change', async () => {
    const t = await ctx.tokens();
    const auditB0 = await getAudit(ctx, 'box-b', t.sup); const auditC0 = await getAudit(ctx, 'box-c', t.sup);
    const boxB0 = await getBox(ctx, 'box-b', t.sup); const boxC0 = await getBox(ctx, 'box-c', t.sup);
    // receiver: cannot seal/unseal/review/check
    expectErr(await api.raw('POST', '/api/boxes/box-b/seal', { token: t.rec, body: { sealCode: 'SEAL-H6-REC-0001', requestId: ctx.rid('h6') } }), 403, 'FORBIDDEN', 'receiver seal');
    expectErr(await api.raw('POST', '/api/boxes/box-b/unseal', { token: t.rec, body: { reason: 'x', requestId: ctx.rid('h6') } }), 403, 'FORBIDDEN', 'receiver unseal');
    expectErr(await api.raw('POST', '/api/boxes/box-b/reviews/disc-x', { token: t.rec, body: { decision: 'release', reason: 'x', requestId: ctx.rid('h6') } }), 403, 'FORBIDDEN', 'receiver review');
    // escort: cannot unseal/review/scan/arrival
    expectErr(await api.raw('POST', '/api/boxes/box-b/unseal', { token: t.esc, body: { reason: 'x', requestId: ctx.rid('h6') } }), 403, 'FORBIDDEN', 'escort unseal');
    expectErr(await api.raw('POST', '/api/boxes/box-b/reviews/disc-x', { token: t.esc, body: { decision: 'return', reason: 'x', requestId: ctx.rid('h6') } }), 403, 'FORBIDDEN', 'escort review');
    expectErr(await api.raw('POST', '/api/boxes/box-b/scan', { token: t.esc, body: { scanCode: 'SEAL-GATE-B-0001', requestId: ctx.rid('h6') } }), 403, 'FORBIDDEN', 'escort scan');
    expectErr(await api.raw('POST', '/api/boxes/box-b/items/item-b-01/arrival', { token: t.esc, body: { result: 'arrived_ok', requestId: ctx.rid('h6') } }), 403, 'FORBIDDEN', 'escort arrival');
    // supervisor: cannot check/scan/arrival/seal
    expectErr(await api.raw('POST', '/api/boxes/box-d/check', { token: t.sup, body: { itemId: 'item-d-03', checked: true, requestId: ctx.rid('h6') } }), 403, 'FORBIDDEN', 'supervisor check');
    expectErr(await api.raw('POST', '/api/boxes/box-b/scan', { token: t.sup, body: { scanCode: 'SEAL-GATE-B-0001', requestId: ctx.rid('h6') } }), 403, 'FORBIDDEN', 'supervisor scan');
    expectErr(await api.raw('POST', '/api/boxes/box-b/items/item-b-01/arrival', { token: t.sup, body: { result: 'arrived_ok', requestId: ctx.rid('h6') } }), 403, 'FORBIDDEN', 'supervisor arrival');
    expectErr(await api.raw('POST', '/api/boxes/box-b/seal', { token: t.sup, body: { sealCode: 'SEAL-H6-SUP-0001', requestId: ctx.rid('h6') } }), 403, 'FORBIDDEN', 'supervisor seal');
    // curator: every write 403, both CSV exports 403, reads 200.
    const curWrites: [string, string, any][] = [
      ['PATCH', '/api/boxes/box-d/note', { note: 'x', requestId: ctx.rid('h6') }],
      ['POST', '/api/boxes/box-d/check', { itemId: 'item-d-03', checked: true, requestId: ctx.rid('h6') }],
      ['POST', '/api/boxes/box-b/seal', { sealCode: 'SEAL-H6-CUR-0001', requestId: ctx.rid('h6') }],
      ['POST', '/api/boxes/box-b/unseal', { reason: 'x', requestId: ctx.rid('h6') }],
      ['POST', '/api/boxes/box-b/scan', { scanCode: 'SEAL-GATE-B-0001', requestId: ctx.rid('h6') }],
      ['POST', '/api/boxes/box-b/items/item-b-01/arrival', { result: 'arrived_ok', requestId: ctx.rid('h6') }],
      ['POST', '/api/boxes/box-b/reviews/disc-x', { decision: 'release', reason: 'x', requestId: ctx.rid('h6') }],
    ];
    for (const [m, p, body] of curWrites) expectErr(await api.raw(m, p, { token: t.cur, body }), 403, 'FORBIDDEN', 'curator ' + m + ' ' + p);
    expectErr(await api.raw('GET', '/api/export.csv', { token: t.cur }), 403, 'FORBIDDEN', 'curator handover CSV export');
    expectErr(await api.raw('GET', '/api/audit/export.csv', { token: t.cur }), 403, 'FORBIDDEN', 'curator audit CSV export');
    for (const p of ['/api/boxes', '/api/boxes/box-a', '/api/boxes/box-a/audit', '/api/tours', '/api/me']) {
      const r = await api.raw('GET', p, { token: t.cur }); assert(r.status === 200, 'curator read ' + p + ' expected 200, got ' + r.status + ' ' + r.text.slice(0, 200));
    }
    // Receiver & escort cannot export either CSV.
    for (const [role, token] of [['receiver', t.rec], ['escort', t.esc]] as [string, string][]) {
      expectErr(await api.raw('GET', '/api/export.csv', { token }), 403, 'FORBIDDEN', role + ' handover CSV export');
      expectErr(await api.raw('GET', '/api/audit/export.csv', { token }), 403, 'FORBIDDEN', role + ' audit CSV export');
    }
    // No token → 401 (role/auth before all validation).
    for (const [m, p, body] of [['POST', '/api/boxes/box-b/seal', { sealCode: 'SEAL-H6-NOAUTH-01', requestId: ctx.rid('h6') }], ['POST', '/api/boxes/box-b/reviews/disc-x', { decision: 'release', reason: 'x', requestId: ctx.rid('h6') }], ['POST', '/api/boxes/box-d/check', { itemId: 'item-d-03', checked: true, requestId: ctx.rid('h6') }], ['GET', '/api/boxes', undefined], ['GET', '/api/export.csv', undefined], ['GET', '/api/audit/export.csv', undefined]] as [string, string, any][]) {
      expectErr(await api.raw(m, p, { body }), 401, 'UNAUTHENTICATED', 'no token ' + m + ' ' + p);
    }
    const boxB1 = await getBox(ctx, 'box-b', t.sup); const boxC1 = await getBox(ctx, 'box-c', t.sup);
    assert(JSON.stringify(boxB1) === JSON.stringify(boxB0) && JSON.stringify(boxC1) === JSON.stringify(boxC0), 'forbidden requests must not change box-b/box-c state');
    assert((await getAudit(ctx, 'box-b', t.sup)).length === auditB0.length && (await getAudit(ctx, 'box-c', t.sup)).length === auditC0.length, 'forbidden requests must not add audit events');
    return 'rec: seal/unseal/review/check/note 403; esc: unseal/review/scan/arrival/export 403; sup: check/scan/arrival/seal 403; cur: 7 writes + 2 exports 403, 5 reads 200; no token 401; no state/audit change';
  });

  // ---- H7 seal validation + global code uniqueness + lock ----
  add('seal-validation-lock', 'Seal: cross-box used codes 409 SEAL_CODE_USED, malformed 400, forged sealedAt ignored, sealed box locks seal and check', async () => {
    const t = await ctx.tokens();
    // Complete the remaining checks for box-d.
    const d = await getBox(ctx, 'box-d', t.sup);
    for (let i = 1; i <= 12; i++) {
      const it = d.items.find((x: any) => x.id === itemIdFor('box-d', i));
      if (!it.check.checked) { const r = await api.raw('POST', '/api/boxes/box-d/check', { token: t.esc, body: { itemId: it.id, checked: true, requestId: ctx.rid('h7c') } }); assert(r.status === 200, 'prep check ' + it.id + ' expected 200, got ' + r.status + ' ' + r.text.slice(0, 200)); }
    }
    const a0 = await getAudit(ctx, 'box-d', t.sup);
    for (const [code, label] of [['SEAL-GATE-B-0001', 'active code of box-b'], ['SEAL-GATE-A-0001', 'active code of box-a']] as [string, string][]) {
      expectErr(await api.raw('POST', '/api/boxes/box-d/seal', { token: t.esc, body: { sealCode: code, requestId: ctx.rid('h7s') } }), 409, 'SEAL_CODE_USED', 'seal box-d with ' + label);
    }
    for (const bad of ['SEAL-1', 'seal-d-0001', 'SEAL_D_0001', 'SEAL-' + 'D'.repeat(31), 'SEAL-D-0001!']) {
      expectErr(await api.raw('POST', '/api/boxes/box-d/seal', { token: t.esc, body: { sealCode: bad, requestId: ctx.rid('h7s') } }), 400, 'INVALID_SEAL_CODE', 'malformed seal code ' + JSON.stringify(bad));
    }
    assert((await getAudit(ctx, 'box-d', t.sup)).length === a0.length, 'rejected seal attempts must not add audit');
    assert((await getBox(ctx, 'box-d', t.sup)).status === 'open', 'box-d must stay open after rejected seals');
    const fakeTs = '1999-12-31T23:59:59.000Z';
    const r = await api.raw('POST', '/api/boxes/box-d/seal', { token: t.esc, body: { sealCode: 'SEAL-FULL-D-0001', requestId: ctx.rid('h7s'), sealedAt: fakeTs, at: fakeTs, items: Array.from({ length: 12 }, (_, i) => ({ id: itemIdFor('box-d', i + 1), check: { checked: true } })), checkedItems: Array.from({ length: 12 }, (_, i) => itemIdFor('box-d', i + 1)) } });
    assert(r.status === 200 && r.json && r.json.status === 'sealed' && r.json.sealCode === 'SEAL-FULL-D-0001' && r.json.boxId === 'box-d' && r.json.ok === true, 'valid seal box-d expected 200 receipt, got ' + r.status + ' ' + r.text.slice(0, 300));
    const receipt = r.json; shared.sealD1 = receipt;
    assert(isIsoTime(receipt.at) && nearNow(receipt.at, 15000).ok && !String(receipt.at).startsWith('1999-'), 'seal box-d at must be server now, got ' + receipt.at);
    const dSealed = await getBox(ctx, 'box-d', t.sup);
    assert(dSealed.status === 'sealed' && dSealed.seal && dSealed.seal.code === 'SEAL-FULL-D-0001' && dSealed.seal.by === 'esc-01' && dSealed.seal.at === receipt.at, 'box-d seal record mismatch: ' + JSON.stringify(dSealed.seal));
    const a1 = await getAudit(ctx, 'box-d', t.sup);
    const sealEvs = eventsOfType(a1, 'seal');
    assert(sealEvs.length === 1 && sealEvs[0].data.sealCode === 'SEAL-FULL-D-0001' && sealEvs[0].data.fromStatus === 'open' && sealEvs[0].data.toStatus === 'sealed', 'box-d seal audit data wrong: ' + JSON.stringify(sealEvs).slice(0, 300));
    // Sealed → seal again valid code 409 INVALID_STATE; malformed code still 400 (format checked before state).
    expectErr(await api.raw('POST', '/api/boxes/box-d/seal', { token: t.esc, body: { sealCode: 'SEAL-FULL-D-0003', requestId: ctx.rid('h7s') } }), 409, 'INVALID_STATE', 'seal sealed box-d with valid new code');
    expectErr(await api.raw('POST', '/api/boxes/box-d/seal', { token: t.esc, body: { sealCode: 'bad', requestId: ctx.rid('h7s') } }), 400, 'INVALID_SEAL_CODE', 'seal sealed box-d with malformed code');
    const a2 = await getAudit(ctx, 'box-d', t.sup);
    assert(a2.length === a1.length, 'rejected seal attempts on sealed box must not add audit (' + a1.length + ' → ' + a2.length + ')');
    const dEnd = await getBox(ctx, 'box-d', t.sup);
    assert(dEnd.seal.code === 'SEAL-FULL-D-0001' && JSON.stringify(dEnd.seal) === JSON.stringify(dSealed.seal), 'sealed box-d seal must not be overwritten by rejected attempts');
    return 'used codes from box-b/box-a → 409 SEAL_CODE_USED; 6 malformed codes → 400 INVALID_SEAL_CODE; valid seal ignores forged sealedAt (at=' + receipt.at + '); sealed box re-seal 409 INVALID_STATE; audit ' + a2.length;
  });

  // ---- H8 unseal, revoked seal history, reseal, replay after state changed ----
  add('unseal-reseal-replay', 'Unseal: supervisor + reason, revokedSeals recorded, old code 409 SEAL_CODE_USED on reseal, replay of old seal key returns original receipt even after state changed', async () => {
    const t = await ctx.tokens();
    const first = shared.sealC1; const payload = shared.sealCPayload;
    assert(first && payload, 'precondition: gate seal receipt for box-c missing (gate-idempotent-seal-replay failed earlier)');
    const c0 = await getBox(ctx, 'box-c', t.sup);
    assert(c0.status === 'sealed' && c0.seal && c0.seal.code === 'SEAL-GATE-C-0001', 'precondition: box-c sealed with SEAL-GATE-C-0001, got ' + JSON.stringify({ st: c0.status, seal: c0.seal }));
    const a0 = await getAudit(ctx, 'box-c', t.sup);
    expectErr(await api.raw('POST', '/api/boxes/box-c/unseal', { token: t.esc, body: { reason: 'x', requestId: ctx.rid('h8u') } }), 403, 'FORBIDDEN', 'escort unseal');
    for (const [label, body] of [['missing reason', { requestId: ctx.rid('h8u') }], ['empty reason', { reason: '', requestId: ctx.rid('h8u') }], ['whitespace reason', { reason: '   ', requestId: ctx.rid('h8u') }], ['301-char reason', { reason: 'r'.repeat(301), requestId: ctx.rid('h8u') }]] as [string, any][]) {
      expectErr(await api.raw('POST', '/api/boxes/box-c/unseal', { token: t.sup, body }), 400, 'REASON_REQUIRED', 'unseal with ' + label);
    }
    assert((await getAudit(ctx, 'box-c', t.sup)).length === a0.length, 'rejected unseal attempts must not add audit');
    const reason = '启封, "测试"';
    const ru = await api.raw('POST', '/api/boxes/box-c/unseal', { token: t.sup, body: { reason, requestId: ctx.rid('h8u') } });
    assert(ru.status === 200, 'valid unseal expected 200, got ' + ru.status + ' ' + ru.text.slice(0, 300));
    const ub = ru.json;
    assert(ub && ub.ok === true && ub.boxId === 'box-c' && ub.status === 'open' && ub.sealCode === 'SEAL-GATE-C-0001' && typeof ub.eventId === 'string' && isIsoTime(ub.at) && Number.isInteger(ub.seq), 'unseal receipt fields wrong: ' + ru.text.slice(0, 300));
    assert(nearNow(ub.at, 15000).ok && ub.at !== first.at, 'unseal at must be a fresh server timestamp');
    const c1 = await getBox(ctx, 'box-c', t.sup);
    assert(c1.status === 'open' && c1.seal === null && c1.sealCode === null, 'after unseal box-c must be open with seal=null/sealCode=null, got ' + JSON.stringify({ st: c1.status, seal: c1.seal, sc: c1.sealCode }));
    assert(Array.isArray(c1.revokedSeals) && c1.revokedSeals.length === 1, 'revokedSeals must have exactly 1 entry after first unseal, got ' + JSON.stringify(c1.revokedSeals));
    const rev = c1.revokedSeals[0];
    assert(rev.code === 'SEAL-GATE-C-0001' && rev.by === 'esc-01' && rev.at === first.at && rev.revokedBy === 'sup-01' && rev.revokedAt === ub.at && rev.reason === reason, 'revokedSeals entry wrong: ' + JSON.stringify(rev) + ' expected at=' + first.at + ' revokedAt=' + ub.at);
    const a1 = await getAudit(ctx, 'box-c', t.sup);
    assert(a1.length === a0.length + 1, 'valid unseal must add exactly 1 audit event');
    const uev = a1[a1.length - 1];
    assert(uev.type === 'unseal' && uev.id === ub.eventId && uev.seq === ub.seq && uev.at === ub.at && uev.actorId === 'sup-01' && uev.actorRole === 'supervisor' && uev.boxId === 'box-c', 'unseal audit header wrong: ' + JSON.stringify(uev).slice(0, 300));
    keysEq(uev.data, ['sealCode', 'reason', 'fromStatus', 'toStatus'], 'unseal.data');
    assert(JSON.stringify(uev.data) === JSON.stringify({ sealCode: 'SEAL-GATE-C-0001', reason, fromStatus: 'sealed', toStatus: 'open' }), 'unseal audit data wrong: ' + JSON.stringify(uev.data));
    // Old (revoked) code cannot be reused on the same box.
    expectErr(await api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: { sealCode: 'SEAL-GATE-C-0001', requestId: ctx.rid('h8s') } }), 409, 'SEAL_CODE_USED', 'reseal box-c with revoked old code');
    const a2 = await getAudit(ctx, 'box-c', t.sup); assert(a2.length === a1.length && (await getBox(ctx, 'box-c', t.sup)).status === 'open', 'rejected reseal with old code must not change state/audit');
    // Reseal with a never-used new code.
    const rs = await api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: { sealCode: 'SEAL-FULL-C-0002', requestId: ctx.rid('h8s') } });
    assert(rs.status === 200 && rs.json && rs.json.status === 'sealed' && rs.json.sealCode === 'SEAL-FULL-C-0002', 'reseal box-c with new code expected 200, got ' + rs.status + ' ' + rs.text.slice(0, 300));
    const a3 = await getAudit(ctx, 'box-c', t.sup); const sealEvs = eventsOfType(a3, 'seal');
    assert(sealEvs.length === 2 && sealEvs[1].data.sealCode === 'SEAL-FULL-C-0002' && sealEvs[1].data.fromStatus === 'open' && sealEvs[1].data.toStatus === 'sealed', 'reseal must add 2nd seal audit with new code: ' + JSON.stringify(sealEvs).slice(0, 300));
    // Replay original seal request AFTER state changed (unseal + reseal): must return the original first receipt, not execute.
    const rp = await api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: payload });
    assert(rp.status === 200, 'replay of original seal key expected 200, got ' + rp.status + ' ' + rp.text.slice(0, 300));
    assert(JSON.stringify(sortKeys(rp.json)) === JSON.stringify(sortKeys(first)), 'replay after state change must return original first receipt: first=' + JSON.stringify(first).slice(0, 240) + ' replay=' + JSON.stringify(rp.json).slice(0, 240));
    const a4 = await getAudit(ctx, 'box-c', t.sup);
    assert(a4.length === a3.length, 'replay after state change must not add audit (' + a3.length + ' → ' + a4.length + ')');
    const c4 = await getBox(ctx, 'box-c', t.sup);
    assert(c4.status === 'sealed' && c4.seal.code === 'SEAL-FULL-C-0002' && c4.revokedSeals.length === 1, 'replay after state change must not change current box-c state/seal: ' + JSON.stringify({ st: c4.status, seal: c4.seal, revoked: c4.revokedSeals.length }));
    const rp2 = await api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: { sealCode: 'SEAL-GATE-C-0001', requestId: payload.requestId } });
    expectErr(rp2, 409, 'IDEMPOTENCY_KEY_REUSED', 'old seal key with different sealCode after state change');
    return 'unseal reason/role validated; revokedSeals records old code/revoker/time/reason; old code → 409 SEAL_CODE_USED; reseal new code ok; replay old key after state change → identical first receipt (seq=' + first.seq + ') & audit stays ' + a4.length;';
  });

  // ---- H9 16-way distinct requestIds concurrency ----
  add('concurrency-16-distinct-keys', '16 concurrent seals with different requestIds: exactly 1 success, 15 × 409 INVALID_STATE, exactly 1 new seal audit', async () => {
    const t = await ctx.tokens();
    const c0 = await getBox(ctx, 'box-c', t.sup); assert(c0.status === 'sealed', 'precondition: box-c sealed before concurrency prep, got ' + c0.status);
    const ru = await api.raw('POST', '/api/boxes/box-c/unseal', { token: t.sup, body: { reason: '并发前启封', requestId: ctx.rid('h9u') } });
    assert(ru.status === 200 && ru.json.status === 'open', 'prep unseal box-c expected 200 open, got ' + ru.status + ' ' + ru.text.slice(0, 250));
    const a0 = await getAudit(ctx, 'box-c', t.sup); const seals0 = eventsOfType(a0, 'seal').length;
    assertStrictSeq(a0, 'box-c pre-concurrency audit');
    const payloads = Array.from({ length: 16 }, (_, i) => ({ sealCode: 'SEAL-CONC-C-' + String(i + 1).padStart(4, '0'), requestId: ctx.rid('h9s') }));
    assert(new Set(payloads.map((p) => p.requestId)).size === 16, 'internal: requestIds must be 16 distinct');
    const results = await Promise.all(payloads.map((p) => api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: p })));
    const wins = results.filter((r) => r.status === 200); const losers = results.filter((r) => r.status === 409);
    assert(results.every((r) => r.status === 200 || r.status === 409), 'all 16 responses must be 200 or 409 INVALID_STATE, got statuses=' + results.map((r) => r.status).join(','));
    assert(wins.length === 1, 'exactly 1 of 16 distinct-key concurrent seals must succeed, got ' + wins.length + '; statuses=' + results.map((r) => r.status).join(','));
    assert(losers.length === 15, 'exactly 15 losers expected, got ' + losers.length);
    for (const l of losers) expectErr(l, 409, 'INVALID_STATE', 'losing concurrent seal');
    const win = wins[0].json; const winIdx = results.indexOf(wins[0]); const winPayload = payloads[winIdx];
    assert(win && win.ok === true && win.boxId === 'box-c' && win.status === 'sealed' && win.sealCode === winPayload.sealCode && typeof win.eventId === 'string' && isIsoTime(win.at) && Number.isInteger(win.seq), 'winning seal receipt fields wrong: ' + wins[0].text.slice(0, 300));
    assert(nearNow(win.at, 15000).ok, 'winning seal at must be near now');
    const c1 = await getBox(ctx, 'box-c', t.sup);
    assert(c1.status === 'sealed' && c1.seal && c1.seal.code === winPayload.sealCode, 'box-c must be sealed with exactly the winner code ' + winPayload.sealCode + ', got ' + JSON.stringify(c1.seal));
    const a1 = await getAudit(ctx, 'box-c', t.sup);
    assert(a1.length === a0.length + 1, '16-way race must add exactly 1 audit event (' + a0.length + ' → ' + a1.length + ')');
    assertStrictSeq(a1, 'box-c post-concurrency audit');
    const seals1 = eventsOfType(a1, 'seal');
    assert(seals1.length === seals0 + 1, '16-way race must write exactly 1 new seal audit (' + seals0 + ' → ' + seals1.length + ')');
    assert(seals1[seals1.length - 1].id === win.eventId && seals1[seals1.length - 1].data.sealCode === winPayload.sealCode && seals1[seals1.length - 1].requestId === winPayload.requestId, 'winning seal audit must match winner receipt/requestId');
    assert(c1.check !== null && c1.items.every((i: any) => i.check.checked === true), 'unseal must not reset item checks (all 12 remain checked)');
    shared.concWinner = winPayload.sealCode;
    return '16 distinct keys → 1×200 (' + winPayload.sealCode + ', seq=' + win.seq + ') + 15×409 INVALID_STATE; audit +1 event, seal count ' + seals1.length + '; box sealed with winner code';
  });

  // ---- H10 16-way same key concurrency ----
  add('concurrency-16-same-key', '16 concurrent seals with same requestId+payload: all 16 return identical receipt, exactly 1 seal audit, replay afterwards stable', async () => {
    const t = await ctx.tokens();
    const c0 = await getBox(ctx, 'box-c', t.sup); assert(c0.status === 'sealed', 'precondition: box-c sealed after distinct-key race, got ' + c0.status);
    const ru = await api.raw('POST', '/api/boxes/box-c/unseal', { token: t.sup, body: { reason: '并发同键前启封', requestId: ctx.rid('h10u') } });
    assert(ru.status === 200 && ru.json.status === 'open', 'prep unseal box-c expected 200 open, got ' + ru.status + ' ' + ru.text.slice(0, 250));
    const a0 = await getAudit(ctx, 'box-c', t.sup); const seals0 = eventsOfType(a0, 'seal').length;
    const key = ctx.rid('h10s'); const payload = { sealCode: 'SEAL-CONC-C-SAME-0001', requestId: key };
    const results = await Promise.all(Array.from({ length: 16 }, () => api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: payload })));
    assert(results.every((r) => r.status === 200), 'all 16 same-key concurrent seals must return 200, got statuses=' + results.map((r) => r.status).join(',') + ' bodies=' + results.map((r) => r.text.slice(0, 60)).join(' | '));
    const first = results[0].json;
    assert(first && first.ok === true && first.boxId === 'box-c' && first.status === 'sealed' && first.sealCode === 'SEAL-CONC-C-SAME-0001' && typeof first.eventId === 'string' && isIsoTime(first.at) && Number.isInteger(first.seq), 'same-key seal receipt fields wrong: ' + results[0].text.slice(0, 300));
    const canonical = JSON.stringify(sortKeys(first));
    for (let i = 0; i < results.length; i++) assert(JSON.stringify(sortKeys(results[i].json)) === canonical, 'same-key concurrent seal #' + (i + 1) + ' receipt differs from #1: ' + results[i].text.slice(0, 240));
    assert(nearNow(first.at, 15000).ok, 'same-key seal at must be near now');
    const a1 = await getAudit(ctx, 'box-c', t.sup);
    assert(a1.length === a0.length + 1, '16 same-key concurrent seals must add exactly 1 audit event (' + a0.length + ' → ' + a1.length + ')');
    const seals1 = eventsOfType(a1, 'seal');
    assert(seals1.length === seals0 + 1, '16 same-key seals must write exactly 1 new seal audit (' + seals0 + ' → ' + seals1.length + ')');
    assert(seals1[seals1.length - 1].id === first.eventId && seals1[seals1.length - 1].seq === first.seq && seals1[seals1.length - 1].at === first.at && seals1[seals1.length - 1].requestId === key, 'same-key seal audit must match receipt id/seq/at/requestId');
    assertStrictSeq(a1, 'box-c post same-key audit');
    const c1 = await getBox(ctx, 'box-c', t.sup); assert(c1.status === 'sealed' && c1.seal.code === 'SEAL-CONC-C-SAME-0001', 'box-c must be sealed with same-key code');
    // Replay one more time, then same key different payload.
    const rp = await api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: payload });
    assert(rp.status === 200 && JSON.stringify(sortKeys(rp.json)) === canonical, 'same-key replay after concurrency must return identical receipt, got ' + rp.status + ' ' + rp.text.slice(0, 240));
    assert((await getAudit(ctx, 'box-c', t.sup)).length === a1.length, 'same-key replay must not add audit');
    expectErr(await api.raw('POST', '/api/boxes/box-c/seal', { token: t.esc, body: { sealCode: 'SEAL-CONC-C-OTHER-0001', requestId: key } }), 409, 'IDEMPOTENCY_KEY_REUSED', 'same key different sealCode');
    const c2 = await getBox(ctx, 'box-c', t.sup); assert(c2.seal.code === 'SEAL-CONC-C-SAME-0001' && (await getAudit(ctx, 'box-c', t.sup)).length === a1.length, 'key reuse conflict must not change box-c or audit');
    return '16 concurrent same-key seals → all 200 identical receipt (seq=' + first.seq + ', eventId=' + first.eventId + '); audit +1 event, seal count ' + seals1.length + '; replay identical; different code → 409 IDEMPOTENCY_KEY_REUSED';
  });

  // ---- H11 scan match / mismatch / frozen ----
  add('scan-match-mismatch-freeze', 'Scan: valid code only writes scan_checked audit (no state change); mismatch → pending_review + seal_mismatch discrepancy; frozen box rejects arrival/scan/check/seal/note/unseal', async () => {
    const t = await ctx.tokens();
    const b0 = await getBox(ctx, 'box-b', t.sup); assert(b0.status === 'sealed' && b0.seal && b0.seal.code === 'SEAL-GATE-B-0001', 'precondition: box-b sealed with SEAL-GATE-B-0001, got ' + JSON.stringify({ st: b0.status, seal: b0.seal }));
    const a0 = await getAudit(ctx, 'box-b', t.sup);
    // Invalid scanCode payloads.
    for (const [label, body] of [['empty scanCode', { scanCode: '', requestId: ctx.rid('h11r') }], ['numeric scanCode', { scanCode: 123, requestId: ctx.rid('h11r') }], ['missing scanCode', { requestId: ctx.rid('h11r') }]] as [string, any][]) {
      expectErr(await api.raw('POST', '/api/boxes/box-b/scan', { token: t.rec, body }), 400, 'BAD_REQUEST', 'scan with ' + label);
    }
    assert((await getAudit(ctx, 'box-b', t.sup)).length === a0.length, 'invalid scan payloads must not add audit');
    // Matching scan.
    const rm = await api.raw('POST', '/api/boxes/box-b/scan', { token: t.rec, body: { scanCode: 'SEAL-GATE-B-0001', requestId: ctx.rid('h11r') } });
    assert(rm.status === 200, 'matching scan expected 200, got ' + rm.status + ' ' + rm.text.slice(0, 300));
    const mb = rm.json;
    assert(mb && mb.ok === true && mb.match === true && mb.boxId === 'box-b' && mb.status === 'sealed' && typeof mb.eventId === 'string' && isIsoTime(mb.at) && Number.isInteger(mb.seq), 'matching scan receipt fields wrong: ' + rm.text.slice(0, 300));
    const a1 = await getAudit(ctx, 'box-b', t.sup);
    assert(a1.length === a0.length + 1, 'matching scan must add exactly 1 audit event (' + a0.length + ' → ' + a1.length + ')');
    const mev = a1[a1.length - 1];
    assert(mev.type === 'scan_checked' && mev.id === mb.eventId && mev.seq === mb.seq && mev.at === mb.at && mev.actorId === 'rec-01' && mev.actorRole === 'receiver' && mev.boxId === 'box-b', 'matching scan audit header wrong: ' + JSON.stringify(mev).slice(0, 300));
    assert(mev.data && mev.data.scanCode === 'SEAL-GATE-B-0001' && mev.data.match === true && mev.data.boxStatus === 'sealed', 'matching scan audit data wrong: ' + JSON.stringify(mev.data));
    const bMatch = await getBox(ctx, 'box-b', t.sup);
    assert(bMatch.status === 'sealed' && bMatch.discrepancies.length === 0 && bMatch.items.every((i: any) => i.arrival.status === 'pending'), 'matching scan must not change status/discrepancies/arrivals');
    assert(bMatch.seal.code === 'SEAL-GATE-B-0001', 'matching scan must not change seal');
    // Mismatching scan.
    const rx = await api.raw('POST', '/api/boxes/box-b/scan', { token: t.rec, body: { scanCode: 'SEAL-WRONG-B-0001', requestId: ctx.rid('h11r') } });
    assert(rx.status === 200, 'mismatch scan expected 200, got ' + rx.status + ' ' + rx.text.slice(0, 300));
    const xb = rx.json;
    assert(xb && xb.ok === true && xb.match === false && xb.boxId === 'box-b' && xb.status === 'pending_review' && typeof xb.discrepancyId === 'string' && xb.discrepancyId.length > 0 && typeof xb.eventId === 'string' && isIsoTime(xb.at) && Number.isInteger(xb.seq), 'mismatch scan receipt fields wrong: ' + rx.text.slice(0, 300));
    assert(nearNow(xb.at, 15000).ok, 'mismatch scan at must be near now');
    shared.discB = xb.discrepancyId;
    const a2 = await getAudit(ctx, 'box-b', t.sup);
    assert(a2.length === a1.length + 1, 'mismatch scan must add exactly 1 audit event');
    const xev = a2[a2.length - 1];
    assert(xev.type === 'scan_checked' && xev.id === xb.eventId && xev.seq === xb.seq && xev.at === xb.at && xev.actorId === 'rec-01' && xev.actorRole === 'receiver', 'mismatch scan audit header wrong: ' + JSON.stringify(xev).slice(0, 300));
    assert(xev.data && xev.data.scanCode === 'SEAL-WRONG-B-0001' && xev.data.match === false && xev.data.boxStatus === 'pending_review' && xev.data.discrepancyId === xb.discrepancyId, 'mismatch scan audit data wrong: ' + JSON.stringify(xev.data));
    const bMis = await getBox(ctx, 'box-b', t.sup);
    assert(bMis.status === 'pending_review', 'mismatch scan must set box-b pending_review, got ' + bMis.status);
    assert(bMis.discrepancies.length === 1, 'mismatch scan must create exactly 1 discrepancy, got ' + bMis.discrepancies.length);
    const disc = bMis.discrepancies[0];
    assert(disc.id === xb.discrepancyId && disc.kind === 'seal_mismatch' && disc.itemId === null && disc.reasonCode === 'SEAL_MISMATCH' && disc.note === null && disc.flaggedBy === 'rec-01' && disc.flaggedAt === xb.at && disc.status === 'open' && disc.decision === null && disc.resolvedBy === null && disc.resolvedAt === null && disc.reason === null, 'seal_mismatch discrepancy record wrong: ' + JSON.stringify(disc));
    assert(bMis.items.every((i: any) => i.arrival.status === 'pending'), 'mismatch scan must not record any arrival');
    // Frozen box: arrival/scan/check/seal/note/unseal all 409 INVALID_STATE, no audit change.
    const a3 = await getAudit(ctx, 'box-b', t.sup);
    expectErr(await api.raw('POST', '/api/boxes/box-b/items/item-b-01/arrival', { token: t.rec, body: { result: 'arrived_ok', requestId: ctx.rid('h11f') } }), 409, 'INVALID_STATE', 'arrival on pending_review box');
    expectErr(await api.raw('POST', '/api/boxes/box-b/scan', { token: t.rec, body: { scanCode: 'SEAL-GATE-B-0001', requestId: ctx.rid('h11f') } }), 409, 'INVALID_STATE', 'scan on pending_review box');
    expectErr(await api.raw('POST', '/api/boxes/box-b/check', { token: t.esc, body: { itemId: 'item-b-01', checked: true, requestId: ctx.rid('h11f') } }), 409, 'INVALID_STATE', 'check on pending_review box');
    expectErr(await api.raw('POST', '/api/boxes/box-b/seal', { token: t.esc, body: { sealCode: 'SEAL-H11-B-0001', requestId: ctx.rid('h11f') } }), 409, 'INVALID_STATE', 'seal on pending_review box');
    expectErr(await api.raw('PATCH', '/api/boxes/box-b/note', { token: t.sup, body: { note: '冻结中', requestId: ctx.rid('h11f') } }), 409, 'INVALID_STATE', 'note on pending_review box');
    expectErr(await api.raw('POST', '/api/boxes/box-b/unseal', { token: t.sup, body: { reason: '冻结中启封', requestId: ctx.rid('h11f') } }), 409, 'INVALID_STATE', 'unseal on pending_review box');
    const a4 = await getAudit(ctx, 'box-b', t.sup); assert(a4.length === a3.length, 'frozen-box rejections must not add audit (' + a3.length + ' → ' + a4.length + ')');
    const bFin = await getBox(ctx, 'box-b', t.sup); assert(bFin.status === 'pending_review' && JSON.stringify(bFin.discrepancies) === JSON.stringify(bMis.discrepancies), 'frozen-box rejections must not change box state/discrepancies');
    return 'scan matching code → 200 match:true, status sealed, +1 scan_checked audit only; mismatch → 200 match:false, pending_review, seal_mismatch discrepancy (rec-01, open), +1 audit; 6 frozen op types → 409 INVALID_STATE, audit stays ' + a4.length;';
  });

  // ---- H12 review release ----
  add('review-release', 'Review release: validation 400/404/403/401, release → received, discrepancy resolved, audit review_decided, re-review 409, post-terminal 409', async () => {
    const t = await ctx.tokens();
    const discB = shared.discB; assert(typeof discB === 'string', 'precondition: mismatch discrepancy id missing (scan check failed earlier)');
    const b0 = await getBox(ctx, 'box-b', t.sup); assert(b0.status === 'pending_review', 'precondition: box-b pending_review, got ' + b0.status);
    const a0 = await getAudit(ctx, 'box-b', t.sup);
    const review = (token: string | undefined, boxId: string, discId: string, body: any) => api.raw('POST', '/api/boxes/' + boxId + '/reviews/' + discId, { token, body });
    // Field validation on real open discrepancy.
    expectErr(await review(t.sup, 'box-b', discB, { decision: 'bogus', reason: 'ok', requestId: ctx.rid('h12v') }), 400, 'BAD_REQUEST', 'invalid decision');
    expectErr(await review(t.sup, 'box-b', discB, { reason: 'ok', requestId: ctx.rid('h12v') }), 400, 'BAD_REQUEST', 'missing decision');
    expectErr(await review(t.sup, 'box-b', discB, { decision: 'release', reason: '', requestId: ctx.rid('h12v') }), 400, 'REASON_REQUIRED', 'empty reason');
    expectErr(await review(t.sup, 'box-b', discB, { decision: 'release', reason: '   ', requestId: ctx.rid('h12v') }), 400, 'REASON_REQUIRED', 'whitespace reason');
    expectErr(await review(t.sup, 'box-b', discB, { decision: 'release', reason: 'r'.repeat(501), requestId: ctx.rid('h12v') }), 400, 'REASON_REQUIRED', '501-char reason');
    expectErr(await review(t.sup, 'box-b', discB, { decision: 'release', reason: 'x' }), 400, 'REQUEST_ID_REQUIRED', 'missing requestId');
    // Resource existence / wrong box.
    expectErr(await review(t.sup, 'box-b', 'disc-does-not-exist', { decision: 'release', reason: 'ok', requestId: ctx.rid('h12v') }), 404, 'NOT_FOUND', 'unknown discrepancy');
    expectErr(await review(t.sup, 'box-a', discB, { decision: 'release', reason: 'ok', requestId: ctx.rid('h12v') }), 404, 'NOT_FOUND', 'discrepancy belongs to another box');
    expectErr(await review(t.sup, 'box-z', discB, { decision: 'release', reason: 'ok', requestId: ctx.rid('h12v') }), 404, 'NOT_FOUND', 'unknown box');
    // Roles & auth.
    expectErr(await review(t.rec, 'box-b', discB, { decision: 'release', reason: 'ok', requestId: ctx.rid('h12v') }), 403, 'FORBIDDEN', 'receiver review');
    expectErr(await review(t.esc, 'box-b', discB, { decision: 'release', reason: 'ok', requestId: ctx.rid('h12v') }), 403, 'FORBIDDEN', 'escort review');
    expectErr(await review(undefined, 'box-b', discB, { decision: 'release', reason: 'ok', requestId: ctx.rid('h12v') }), 401, 'UNAUTHENTICATED', 'no-token review');
    const a1 = await getAudit(ctx, 'box-b', t.sup); assert(a1.length === a0.length, 'rejected review attempts must not add audit');
    const b1 = await getBox(ctx, 'box-b', t.sup); assert(b1.status === 'pending_review' && b1.discrepancies[0].status === 'open', 'rejected review attempts must not change box/discrepancy');
    // Valid release.
    const reason = '放行：扫码不符已核实';
    const ok = await review(t.sup, 'box-b', discB, { decision: 'release', reason, requestId: ctx.rid('h12r') });
    assert(ok.status === 200, 'valid release expected 200, got ' + ok.status + ' ' + ok.text.slice(0, 300));
    const rb = ok.json;
    assert(rb && rb.ok === true && rb.boxId === 'box-b' && rb.discrepancyId === discB && rb.decision === 'release' && rb.boxStatus === 'received' && typeof rb.eventId === 'string' && isIsoTime(rb.at) && Number.isInteger(rb.seq), 'review receipt fields wrong: ' + ok.text.slice(0, 300));
    assert(nearNow(rb.at, 15000).ok, 'review receipt at must be near now');
    const b2 = await getBox(ctx, 'box-b', t.sup);
    assert(b2.status === 'received', 'release must set box-b received, got ' + b2.status);
    const d2 = b2.discrepancies[0];
    assert(d2.id === discB && d2.status === 'resolved' && d2.decision === 'release' && d2.resolvedBy === 'sup-01' && d2.resolvedAt === rb.at && d2.reason === reason, 'released discrepancy record wrong: ' + JSON.stringify(d2));
    const a2 = await getAudit(ctx, 'box-b', t.sup);
    assert(a2.length === a1.length + 1, 'accepted review must add exactly 1 audit event (' + a1.length + ' → ' + a2.length + ')');
    const rev = a2[a2.length - 1];
    assert(rev.type === 'review_decided' && rev.id === rb.eventId && rev.seq === rb.seq && rev.at === rb.at && rev.actorId === 'sup-01' && rev.actorRole === 'supervisor' && rev.boxId === 'box-b', 'review audit header wrong: ' + JSON.stringify(rev).slice(0, 300));
    keysEq(rev.data, ['discrepancyId', 'decision', 'reason', 'boxStatus'], 'review_decided.data');
    assert(JSON.stringify(rev.data) === JSON.stringify({ discrepancyId: discB, decision: 'release', reason, boxStatus: 'received' }), 'review_decided.data wrong: ' + JSON.stringify(rev.data));
    // Re-review the resolved discrepancy → 409 INVALID_STATE (even with different decision).
    expectErr(await review(t.sup, 'box-b', discB, { decision: 'return', reason: 'again', requestId: ctx.rid('h12r') }), 409, 'INVALID_STATE', 're-review resolved discrepancy');
    // Terminal received box rejects all commands.
    expectErr(await api.raw('POST', '/api/boxes/box-b/items/item-b-01/arrival', { token: t.rec, body: { result: 'arrived_ok', requestId: ctx.rid('h12t') } }), 409, 'INVALID_STATE', 'arrival on received box');
    expectErr(await api.raw('POST', '/api/boxes/box-b/scan', { token: t.rec, body: { scanCode: 'SEAL-GATE-B-0001', requestId: ctx.rid('h12t') } }), 409, 'INVALID_STATE', 'scan on received box');
    expectErr(await api.raw('POST', '/api/boxes/box-b/check', { token: t.esc, body: { itemId: 'item-b-01', checked: false, requestId: ctx.rid('h12t') } }), 409, 'INVALID_STATE', 'check on received box');
    expectErr(await api.raw('POST', '/api/boxes/box-b/seal', { token: t.esc, body: { sealCode: 'SEAL-H12-NEW-0001', requestId: ctx.rid('h12t') } }), 409, 'INVALID_STATE', 'seal on received box');
    expectErr(await api.raw('PATCH', '/api/boxes/box-b/note', { token: t.sup, body: { note: 'x', requestId: ctx.rid('h12t') } }), 409, 'INVALID_STATE', 'note on received box');
    expectErr(await api.raw('POST', '/api/boxes/box-b/unseal', { token: t.sup, body: { reason: 'x', requestId: ctx.rid('h12t') } }), 409, 'INVALID_STATE', 'unseal on received box');
    const a3 = await getAudit(ctx, 'box-b', t.sup);
    assert(a3.length === a2.length, 're-review + terminal rejections must not add audit (' + a2.length + ' → ' + a3.length + '): re-review/terminal op executed?');
    assert(a3.some((e) => e.type === 'seal') && eventsOfType(a3, 'arrival_recorded').length === 0 && eventsOfType(a3, 'note_updated').length === 1, 'box-b audit must retain seal + 1 note event and have no arrival events (release without arrivals)');
    return 'invalid decision/reason → 400; unknown/alien disc → 404; rec/esc 403; release → received, discrepancy resolved by sup-01 at ' + rb.at + ', +1 review_decided audit (seq=' + rb.seq + '); re-review 409; 6 terminal ops 409; audit stays ' + a3.length;';
  });

  // ---- H13 arrival validations + 11/12 + completed received on box-e ----
  add('arrival-validation-completion', 'Arrival: field/code/item/role validation, revoked seal code 409, 11 arrived keeps sealed, 12th → received, audit data, terminal ops 409', async () => {
    const t = await ctx.tokens();
    await checkAll(ctx, 'box-e', t.esc, 'h13c');
    const eChecked = await getBox(ctx, 'box-e', t.sup); assert(eChecked.status === 'open' && eChecked.counts.checked === 12, 'prep: box-e open with 12 checked, got ' + JSON.stringify({ st: eChecked.status, c: eChecked.counts }));
    const a0 = await getAudit(ctx, 'box-e', t.sup);
    // A revoked historical seal code (box-c's first seal) is globally unusable, even on another box.
    expectErr(await api.raw('POST', '/api/boxes/box-e/seal', { token: t.esc, body: { sealCode: 'SEAL-GATE-C-0001', requestId: ctx.rid('h13s') } }), 409, 'SEAL_CODE_USED', 'seal box-e with revoked old code from box-c history');
    assert((await getAudit(ctx, 'box-e', t.sup)).length === a0.length && (await getBox(ctx, 'box-e', t.sup)).status === 'open', 'revoked-code rejection must not change box-e state/audit');
    const sealed = await sealBox(ctx, 'box-e', t.esc, 'SEAL-FULL-E-0001', 'h13s');
    const a1 = await getAudit(ctx, 'box-e', t.sup); assert(a1.length === a0.length + 1, 'box-e seal must add 1 audit');
    const arrival = (token: string | undefined, boxId: string, itemId: string, body: any) => api.raw('POST', '/api/boxes/' + boxId + '/items/' + itemId + '/arrival', { token, body });
    // Field validations.
    expectErr(await arrival(t.rec, 'box-e', 'item-e-01', { result: 'bogus', requestId: ctx.rid('h13v') }), 400, 'BAD_REQUEST', 'invalid arrival result');
    expectErr(await arrival(t.rec, 'box-e', 'item-e-01', { requestId: ctx.rid('h13v') }), 400, 'BAD_REQUEST', 'missing arrival result');
    expectErr(await arrival(t.rec, 'box-e', 'item-e-01', { result: 'discrepancy', reasonCode: 'BOGUS', requestId: ctx.rid('h13v') }), 400, 'INVALID_REASON_CODE', 'discrepancy with non-preset reasonCode');
    expectErr(await arrival(t.rec, 'box-e', 'item-e-01', { result: 'discrepancy', reasonCode: 'seal_torn', requestId: ctx.rid('h13v') }), 400, 'INVALID_REASON_CODE', 'discrepancy with lowercase reasonCode');
    expect400Either(await arrival(t.rec, 'box-e', 'item-e-01', { result: 'discrepancy', reasonCode: 'MISSING', note: 'n'.repeat(301), requestId: ctx.rid('h13v') }), ['BAD_REQUEST', 'NOTE_TOO_LONG'], 'discrepancy note 301 chars');
    expect400Either(await arrival(t.rec, 'box-e', 'item-e-01', { result: 'discrepancy', requestId: ctx.rid('h13v') }), ['INVALID_REASON_CODE', 'BAD_REQUEST'], 'discrepancy missing reasonCode');
    expectErr(await arrival(t.rec, 'box-e', 'item-f-01', { result: 'arrived_ok', requestId: ctx.rid('h13v') }), 404, 'NOT_FOUND', 'arrival item belonging to another box');
    expectErr(await arrival(t.rec, 'box-e', 'item-e-99', { result: 'arrived_ok', requestId: ctx.rid('h13v') }), 404, 'NOT_FOUND', 'arrival unknown item');
    expectErr(await arrival(t.rec, 'box-z', 'item-z-01', { result: 'arrived_ok', requestId: ctx.rid('h13v') }), 404, 'NOT_FOUND', 'arrival unknown box');
    expectErr(await arrival(undefined, 'box-e', 'item-e-01', { result: 'arrived_ok', requestId: ctx.rid('h13v') }), 401, 'UNAUTHENTICATED', 'arrival without token');
    expectErr(await arrival(t.esc, 'box-e', 'item-e-01', { result: 'arrived_ok', requestId: ctx.rid('h13v') }), 403, 'FORBIDDEN', 'escort arrival');
    expectErr(await arrival(t.sup, 'box-e', 'item-e-01', { result: 'arrived_ok', requestId: ctx.rid('h13v') }), 403, 'FORBIDDEN', 'supervisor arrival');
    expectErr(await arrival(t.rec, 'box-f', 'item-f-01', { result: 'arrived_ok', requestId: ctx.rid('h13v') }), 409, 'INVALID_STATE', 'arrival on open box-f');
    assert((await getAudit(ctx, 'box-e', t.sup)).length === a1.length, 'rejected arrival attempts must not add audit');
    const e0 = await getBox(ctx, 'box-e', t.sup);
    assert(e0.status === 'sealed' && e0.counts.arrivedOk === 0 && e0.counts.pending === 12 && e0.discrepancies.length === 0, 'rejected arrival attempts must not change box-e: ' + JSON.stringify({ st: e0.status, c: e0.counts }));
    // 11 arrived_ok → still sealed; 12th → received.
    for (let i = 1; i <= 11; i++) {
      const r = await arrival(t.rec, 'box-e', itemIdFor('box-e', i), { result: 'arrived_ok', requestId: ctx.rid('h13a') });
      assert(r.status === 200, 'arrival item-e-' + i + ' expected 200, got ' + r.status + ' ' + r.text.slice(0, 250));
      const b = r.json;
      assert(b && b.ok === true && b.boxId === 'box-e' && b.itemId === itemIdFor('box-e', i) && b.result === 'arrived_ok' && b.boxStatus === 'sealed' && typeof b.eventId === 'string' && isIsoTime(b.at) && Number.isInteger(b.seq), 'arrival ' + i + '/12 receipt wrong: ' + r.text.slice(0, 300));
      assert(b.discrepancyId === null || b.discrepancyId === undefined, 'arrived_ok discrepancyId must be null/absent, got ' + JSON.stringify(b.discrepancyId));
      const evs = eventsOfType(await getAudit(ctx, 'box-e', t.sup), 'arrival_recorded');
      assert(evs.length === i, 'expected ' + i + ' arrival_recorded events after ' + i + ' arrivals, got ' + evs.length);
      const ev = evs[i - 1];
      assert(ev.id === b.eventId && ev.at === b.at && ev.seq === b.seq && ev.actorId === 'rec-01' && ev.actorRole === 'receiver' && ev.boxId === 'box-e', 'arrival audit header mismatch: ' + JSON.stringify(ev).slice(0, 300));
      assert(ev.data && ev.data.itemId === itemIdFor('box-e', i) && ev.data.result === 'arrived_ok' && ev.data.boxStatus === 'sealed', 'arrival audit data wrong: ' + JSON.stringify(ev.data));
      assert(ev.data.reasonCode === undefined || ev.data.reasonCode === null, 'arrived_ok audit must not carry a reasonCode: ' + JSON.stringify(ev.data));
    }
    const mid = await getBox(ctx, 'box-e', t.sup);
    assert(mid.status === 'sealed', 'after 11 arrived_ok items box-e must still be sealed, got ' + mid.status);
    assert(mid.counts.arrivedOk === 11 && mid.counts.pending === 1 && mid.counts.discrepancy === 0, 'after 11 arrivals box-e counts must be 11/1/0, got ' + JSON.stringify(mid.counts));
    assert(mid.items.find((i: any) => i.id === 'item-e-12').arrival.status === 'pending', 'item-e-12 must still be pending');
    assert(eventsOfType(await getAudit(ctx, 'box-e', t.sup), 'review_decided').length === 0, 'partial arrival must not create review events');
    const r12 = await arrival(t.rec, 'box-e', 'item-e-12', { result: 'arrived_ok', requestId: ctx.rid('h13a') });
    assert(r12.status === 200 && r12.json && r12.json.boxStatus === 'received' && r12.json.itemId === 'item-e-12' && r12.json.result === 'arrived_ok', '12th arrival expected 200 boxStatus=received, got ' + r12.status + ' ' + r12.text.slice(0, 300));
    const fin = await getBox(ctx, 'box-e', t.sup);
    assert(fin.status === 'received', 'after 12 arrived_ok box-e must be received, got ' + fin.status);
    assert(fin.counts.arrivedOk === 12 && fin.counts.pending === 0 && fin.counts.discrepancy === 0, 'box-e final counts must be arrivedOk=12,pending=0,discrepancy=0, got ' + JSON.stringify(fin.counts));
    assert(fin.items.every((i: any) => i.arrival.status === 'arrived_ok' && i.arrival.by === 'rec-01' && isIsoTime(i.arrival.at)), 'all box-e items must have arrived_ok arrival with by=rec-01 and ISO at');
    const a2 = await getAudit(ctx, 'box-e', t.sup);
    assert(a2.length === 25, 'box-e audit must contain 12 checks + 1 seal + 12 arrivals = 25 events, got ' + a2.length);
    assertStrictSeq(a2, 'box-e audit');
    const arrEvs = eventsOfType(a2, 'arrival_recorded');
    assert(arrEvs.length === 12 && arrEvs[11].data.boxStatus === 'received' && arrEvs.slice(0, 11).every((e) => e.data.boxStatus === 'sealed'), 'arrival audit boxStatus progression must be 11×sealed then received');
    // Terminal received rejects everything.
    expectErr(await arrival(t.rec, 'box-e', 'item-e-01', { result: 'arrived_ok', requestId: ctx.rid('h13t') }), 409, 'INVALID_STATE', 'arrival again on received box-e');
    expectErr(await api.raw('POST', '/api/boxes/box-e/scan', { token: t.rec, body: { scanCode: 'SEAL-FULL-E-0001', requestId: ctx.rid('h13t') } }), 409, 'INVALID_STATE', 'scan on received box-e');
    expectErr(await api.raw('POST', '/api/boxes/box-e/check', { token: t.esc, body: { itemId: 'item-e-01', checked: false, requestId: ctx.rid('h13t') } }), 409, 'INVALID_STATE', 'check on received box-e');
    expectErr(await api.raw('POST', '/api/boxes/box-e/seal', { token: t.esc, body: { sealCode: 'SEAL-H13-NEW-0001', requestId: ctx.rid('h13t') } }), 409, 'INVALID_STATE', 'seal on received box-e');
    expectErr(await api.raw('PATCH', '/api/boxes/box-e/note', { token: t.sup, body: { note: 'x', requestId: ctx.rid('h13t') } }), 409, 'INVALID_STATE', 'note on received box-e');
    expectErr(await api.raw('POST', '/api/boxes/box-e/unseal', { token: t.sup, body: { reason: 'x', requestId: ctx.rid('h13t') } }), 409, 'INVALID_STATE', 'unseal on received box-e');
    const a3 = await getAudit(ctx, 'box-e', t.sup); assert(a3.length === a2.length, 'terminal rejections on received box-e must not add audit');
    return 'revoked seal code → 409 SEAL_CODE_USED; arrival validation 400/404/401/403/409 ok; 11 arrived → sealed (seq seal=' + sealed.seq + '); 12th → received; 25 audit events retained; 6 terminal ops 409';
  });

  // ---- H14 item discrepancy freezes one box, another box completes received, return review, terminal ----
  add('discrepancy-isolation-return', 'Arrival discrepancy: non-preset code 400, single discrepancy → pending_review, other sealed box still completes 12 → received (isolation), frozen ops 409, return → returned, re-review 409', async () => {
    const t = await ctx.tokens();
    await checkAll(ctx, 'box-f', t.esc, 'h14c');
    const sf = await sealBox(ctx, 'box-f', t.esc, 'SEAL-FULL-F-0001', 'h14s');
    const a0 = await getAudit(ctx, 'box-f', t.sup);
    const arrival = (boxId: string, itemId: string, body: any) => api.raw('POST', '/api/boxes/' + boxId + '/items/' + itemId + '/arrival', { token: t.rec, body });
    // Validation before a valid discrepancy.
    expectErr(await arrival('box-f', 'item-f-01', { result: 'discrepancy', reasonCode: 'BOGUS', requestId: ctx.rid('h14v') }), 400, 'INVALID_REASON_CODE', 'discrepancy with non-preset code');
    expectErr(await arrival('box-f', 'item-f-01', { result: 'discrepancy', reasonCode: 'MISSING', note: 'n'.repeat(301), requestId: ctx.rid('h14v') }), 400, 'BAD_REQUEST', 'discrepancy note 301 chars (gold code)');
    expect400Either(await arrival('box-f', 'item-f-01', { result: 'discrepancy', requestId: ctx.rid('h14v') }), ['INVALID_REASON_CODE', 'BAD_REQUEST'], 'discrepancy missing reasonCode');
    expectErr(await arrival('box-f', 'item-e-01', { result: 'discrepancy', reasonCode: 'MISSING', requestId: ctx.rid('h14v') }), 404, 'NOT_FOUND', 'discrepancy on item of another box');
    expectErr(await arrival('box-f', 'item-f-01', { result: 'discrepancy', reasonCode: 'MISSING', reason: 'x', requestId: 'bad id!' }), 400, 'REQUEST_ID_REQUIRED', 'discrepancy with invalid requestId');
    assert((await getAudit(ctx, 'box-f', t.sup)).length === a0.length, 'rejected discrepancy attempts must not add audit');
    const f0 = await getBox(ctx, 'box-f', t.sup);
    assert(f0.status === 'sealed' && f0.discrepancies.length === 0 && f0.counts.discrepancy === 0 && f0.counts.pending === 12, 'rejected discrepancy attempts must not change box-f');
    // Valid single-item discrepancy.
    const note = '缺失, "一" 件'; const reason = '退回补正：缺失一件';
    const rd = await arrival('box-f', 'item-f-01', { result: 'discrepancy', reasonCode: 'MISSING', note, requestId: ctx.rid('h14a') });
    assert(rd.status === 200, 'valid discrepancy expected 200, got ' + rd.status + ' ' + rd.text.slice(0, 300));
    const db = rd.json;
    assert(db && db.ok === true && db.boxId === 'box-f' && db.itemId === 'item-f-01' && db.result === 'discrepancy' && db.boxStatus === 'pending_review' && typeof db.discrepancyId === 'string' && db.discrepancyId.length > 0 && typeof db.eventId === 'string' && isIsoTime(db.at) && Number.isInteger(db.seq), 'discrepancy receipt fields wrong: ' + rd.text.slice(0, 300));
    assert(nearNow(db.at, 15000).ok, 'discrepancy at must be near now');
    shared.discF = db.discrepancyId;
    const f1 = await getBox(ctx, 'box-f', t.sup);
    assert(f1.status === 'pending_review', 'single-item discrepancy must set whole box pending_review, got ' + f1.status);
    const itf = f1.items.find((i: any) => i.id === 'item-f-01');
    assert(itf.arrival.status === 'discrepancy' && itf.arrival.reasonCode === 'MISSING' && itf.arrival.note === note && itf.arrival.by === 'rec-01' && itf.arrival.at === db.at, 'box-f item-f-01 arrival state wrong: ' + JSON.stringify(itf.arrival));
    assert(f1.discrepancies.length === 1, 'expected exactly 1 discrepancy, got ' + f1.discrepancies.length);
    const disc = f1.discrepancies[0];
    assert(disc.id === db.discrepancyId && disc.kind === 'item' && disc.itemId === 'item-f-01' && disc.reasonCode === 'MISSING' && disc.note === note && disc.flaggedBy === 'rec-01' && disc.flaggedAt === db.at && disc.status === 'open' && disc.decision === null && disc.resolvedBy === null && disc.resolvedAt === null && disc.reason === null, 'item discrepancy record wrong: ' + JSON.stringify(disc));
    assert(f1.counts.discrepancy === 1 && f1.counts.arrivedOk === 0 && f1.counts.pending === 11, 'box-f counts after one discrepancy must be discrepancy=1,arrivedOk=0,pending=11, got ' + JSON.stringify(f1.counts));
    assert(f1.items.filter((i: any) => i.id !== 'item-f-01').every((i: any) => i.arrival.status === 'pending'), 'other box-f items must remain pending');
    const a1 = await getAudit(ctx, 'box-f', t.sup);
    assert(a1.length === a0.length + 1, 'accepted discrepancy must add exactly 1 audit event');
    const dev = a1[a1.length - 1];
    assert(dev.type === 'arrival_recorded' && dev.id === db.eventId && dev.seq === db.seq && dev.at === db.at && dev.actorId === 'rec-01' && dev.actorRole === 'receiver' && dev.boxId === 'box-f', 'discrepancy audit header wrong: ' + JSON.stringify(dev).slice(0, 300));
    assert(dev.data && dev.data.itemId === 'item-f-01' && dev.data.result === 'discrepancy' && dev.data.boxStatus === 'pending_review' && dev.data.reasonCode === 'MISSING' && dev.data.note === note && dev.data.discrepancyId === db.discrepancyId, 'discrepancy audit data wrong: ' + JSON.stringify(dev.data));
    // Box isolation: while box-f is frozen pending_review, box-d (sealed) completes 12 arrived_ok → received on its own.
    const fAuditBefore = await getAudit(ctx, 'box-f', t.sup);
    const dStart = await getBox(ctx, 'box-d', t.sup); assert(dStart.status === 'sealed', 'precondition: box-d sealed for isolation test, got ' + dStart.status);
    for (let i = 1; i <= 12; i++) {
      const r = await arrival('box-d', itemIdFor('box-d', i), { result: 'arrived_ok', requestId: ctx.rid('h14d') });
      assert(r.status === 200, 'box-d arrival ' + i + ' expected 200 while box-f frozen, got ' + r.status + ' ' + r.text.slice(0, 250));
      assert(r.json && r.json.boxId === 'box-d' && r.json.result === 'arrived_ok' && r.json.boxStatus === (i < 12 ? 'sealed' : 'received'), 'box-d arrival ' + i + ' boxStatus expected ' + (i < 12 ? 'sealed' : 'received') + ', got ' + JSON.stringify(r.json).slice(0, 200));
    }
    const dFin = await getBox(ctx, 'box-d', t.sup);
    assert(dFin.status === 'received' && dFin.counts.arrivedOk === 12 && dFin.counts.pending === 0, 'box-d must independently complete received while box-f frozen, got ' + JSON.stringify({ st: dFin.status, c: dFin.counts }));
    const fAfter = await getBox(ctx, 'box-f', t.sup);
    assert(fAfter.status === 'pending_review' && fAfter.counts.discrepancy === 1 && fAfter.counts.pending === 11, 'box-f must remain frozen pending_review while box-d completes, got ' + JSON.stringify({ st: fAfter.status, c: fAfter.counts }));
    assert(JSON.stringify(await getAudit(ctx, 'box-f', t.sup)) === JSON.stringify(fAuditBefore), 'box-d arrivals must not touch box-f audit');
    assert(eventsOfType(await getAudit(ctx, 'box-d', t.sup), 'arrival_recorded').length === 12, 'box-d must have 12 arrival_recorded audit events');
    // Frozen box-f rejects arrival/scan/check/seal/note/unseal.
    const aF = await getAudit(ctx, 'box-f', t.sup);
    expectErr(await arrival('box-f', 'item-f-02', { result: 'arrived_ok', requestId: ctx.rid('h14f') }), 409, 'INVALID_STATE', 'arrival on pending_review box-f');
    expectErr(await api.raw('POST', '/api/boxes/box-f/scan', { token: t.rec, body: { scanCode: 'SEAL-FULL-F-0001', requestId: ctx.rid('h14f') } }), 409, 'INVALID_STATE', 'scan on pending_review box-f');
    expectErr(await api.raw('POST', '/api/boxes/box-f/check', { token: t.esc, body: { itemId: 'item-f-01', checked: false, requestId: ctx.rid('h14f') } }), 409, 'INVALID_STATE', 'check on pending_review box-f');
    expectErr(await api.raw('POST', '/api/boxes/box-f/seal', { token: t.esc, body: { sealCode: 'SEAL-H14-NEW-0001', requestId: ctx.rid('h14f') } }), 409, 'INVALID_STATE', 'seal on pending_review box-f');
    expectErr(await api.raw('PATCH', '/api/boxes/box-f/note', { token: t.sup, body: { note: '冻结中', requestId: ctx.rid('h14f') } }), 409, 'INVALID_STATE', 'note on pending_review box-f');
    expectErr(await api.raw('POST', '/api/boxes/box-f/unseal', { token: t.sup, body: { reason: '冻结中', requestId: ctx.rid('h14f') } }), 409, 'INVALID_STATE', 'unseal on pending_review box-f');
    const aF2 = await getAudit(ctx, 'box-f', t.sup); assert(aF2.length === aF.length, 'frozen box-f rejections must not add audit (' + aF.length + ' → ' + aF2.length + ')');
    // Review validations then valid return.
    const discF = shared.discF; const review = (token: string | undefined, boxId: string, discId: string, body: any) => api.raw('POST', '/api/boxes/' + boxId + '/reviews/' + discId, { token, body });
    expectErr(await review(t.sup, 'box-f', discF, { decision: 'bogus', reason: 'x', requestId: ctx.rid('h14v') }), 400, 'BAD_REQUEST', 'invalid decision');
    expectErr(await review(t.sup, 'box-f', discF, { decision: 'return', reason: '', requestId: ctx.rid('h14v') }), 400, 'REASON_REQUIRED', 'empty reason');
    expectErr(await review(t.sup, 'box-f', discF, { decision: 'return', reason: '   ', requestId: ctx.rid('h14v') }), 400, 'REASON_REQUIRED', 'whitespace reason');
    expectErr(await review(t.sup, 'box-f', discF, { decision: 'return', reason: 'r'.repeat(501), requestId: ctx.rid('h14v') }), 400, 'REASON_REQUIRED', '501-char reason');
    expectErr(await review(t.sup, 'box-f', discF, { decision: 'return', reason: 'x' }), 400, 'REQUEST_ID_REQUIRED', 'missing requestId');
    expectErr(await review(t.sup, 'box-f', 'disc-nope', { decision: 'return', reason: 'x', requestId: ctx.rid('h14v') }), 404, 'NOT_FOUND', 'unknown discrepancy');
    expectErr(await review(t.sup, 'box-a', discF, { decision: 'return', reason: 'x', requestId: ctx.rid('h14v') }), 404, 'NOT_FOUND', 'discrepancy of box-f reviewed on box-a');
    expectErr(await review(t.rec, 'box-f', discF, { decision: 'return', reason: 'x', requestId: ctx.rid('h14v') }), 403, 'FORBIDDEN', 'receiver review');
    expectErr(await review(t.esc, 'box-f', discF, { decision: 'return', reason: 'x', requestId: ctx.rid('h14v') }), 403, 'FORBIDDEN', 'escort review');
    expectErr(await review(undefined, 'box-f', discF, { decision: 'return', reason: 'x', requestId: ctx.rid('h14v') }), 401, 'UNAUTHENTICATED', 'no-token review');
    assert((await getAudit(ctx, 'box-f', t.sup)).length === aF2.length, 'rejected review attempts must not add audit');
    const rr = await review(t.sup, 'box-f', discF, { decision: 'return', reason, requestId: ctx.rid('h14r') });
    assert(rr.status === 200, 'valid return review expected 200, got ' + rr.status + ' ' + rr.text.slice(0, 300));
    const rb = rr.json;
    assert(rb && rb.ok === true && rb.boxId === 'box-f' && rb.discrepancyId === discF && rb.decision === 'return' && rb.boxStatus === 'returned' && typeof rb.eventId === 'string' && isIsoTime(rb.at) && Number.isInteger(rb.seq), 'return review receipt fields wrong: ' + rr.text.slice(0, 300));
    const fRet = await getBox(ctx, 'box-f', t.sup);
    assert(fRet.status === 'returned', 'return decision must set box-f returned, got ' + fRet.status);
    const dRet = fRet.discrepancies[0];
    assert(dRet.status === 'resolved' && dRet.decision === 'return' && dRet.resolvedBy === 'sup-01' && dRet.resolvedAt === rb.at && dRet.reason === reason, 'returned discrepancy record wrong: ' + JSON.stringify(dRet));
    assert(fRet.items.find((i: any) => i.id === 'item-f-01').arrival.status === 'discrepancy' && fRet.items.filter((i: any) => i.id !== 'item-f-01').every((i: any) => i.arrival.status === 'pending'), 'returned box must keep discrepancy item + 11 pending items');
    const aR = await getAudit(ctx, 'box-f', t.sup);
    assert(aR.length === aF2.length + 1, 'accepted return review must add exactly 1 audit');
    const rev = aR[aR.length - 1];
    assert(rev.type === 'review_decided' && rev.id === rb.eventId && rev.seq === rb.seq && rev.at === rb.at && rev.actorId === 'sup-01' && rev.actorRole === 'supervisor' && rev.boxId === 'box-f', 'return review audit header wrong: ' + JSON.stringify(rev).slice(0, 300));
    keysEq(rev.data, ['discrepancyId', 'decision', 'reason', 'boxStatus'], 'review_decided.data');
    assert(JSON.stringify(rev.data) === JSON.stringify({ discrepancyId: discF, decision: 'return', reason, boxStatus: 'returned' }), 'return review_decided.data wrong: ' + JSON.stringify(rev.data));
    // Re-review & terminal returned ops.
    expectErr(await review(t.sup, 'box-f', discF, { decision: 'release', reason: 'again', requestId: ctx.rid('h14z') }), 409, 'INVALID_STATE', 're-review resolved discrepancy');
    expectErr(await arrival('box-f', 'item-f-01', { result: 'arrived_ok', requestId: ctx.rid('h14z') }), 409, 'INVALID_STATE', 'arrival on returned box');
    expectErr(await api.raw('POST', '/api/boxes/box-f/scan', { token: t.rec, body: { scanCode: 'SEAL-FULL-F-0001', requestId: ctx.rid('h14z') } }), 409, 'INVALID_STATE', 'scan on returned box');
    expectErr(await api.raw('POST', '/api/boxes/box-f/check', { token: t.esc, body: { itemId: 'item-f-01', checked: false, requestId: ctx.rid('h14z') } }), 409, 'INVALID_STATE', 'check on returned box');
    expectErr(await api.raw('POST', '/api/boxes/box-f/seal', { token: t.esc, body: { sealCode: 'SEAL-H14-NEW-0002', requestId: ctx.rid('h14z') } }), 409, 'INVALID_STATE', 'seal on returned box');
    expectErr(await api.raw('PATCH', '/api/boxes/box-f/note', { token: t.sup, body: { note: 'x', requestId: ctx.rid('h14z') } }), 409, 'INVALID_STATE', 'note on returned box');
    expectErr(await api.raw('POST', '/api/boxes/box-f/unseal', { token: t.sup, body: { reason: 'x', requestId: ctx.rid('h14z') } }), 409, 'INVALID_STATE', 'unseal on returned box');
    const aZ = await getAudit(ctx, 'box-f', t.sup);
    assert(aZ.length === aR.length, 're-review/returned terminal rejections must not add audit');
    return 'single discrepancy → pending_review; box-d independently completed 12 arrivals → received while box-f stayed frozen; frozen ops 409; return → returned (discrepancy resolved by sup-01 at ' + rb.at + ', seq=' + rb.seq + '); audit stays ' + aZ.length + ' (seal seq=' + sf.seq + ')';
  });

  // ---- H15 audit structure, read-only, no mutation routes ----
  add('audit-structure-readonly', 'Audit: seq 1..N per box, unique ids, required fields, per-type data shape; reads/replays do not add events; PUT/PATCH/DELETE audit paths 404/405 with events unchanged', async () => {
    const t = await ctx.tokens();
    const audits: Record<string, any[]> = {}; let total = 0;
    for (const id of BOX_IDS) { const evs = await getAudit(ctx, id, t.sup); audits[id] = evs; total += evs.length; assertStrictSeq(evs, id + ' audit'); }
    assert(total > 0, 'no audit events found');
    const ids = new Set<string>(); const types = new Set<string>();
    for (const id of BOX_IDS) {
      const letter = boxLetter(id);
      for (const ev of audits[id]) {
        assert(ev.boxId === id, 'audit event ' + ev.id + ' boxId mismatch: ' + ev.boxId + ' in ' + id);
        assert(ev.seq === audits[id].indexOf(ev) + 1, 'audit ' + id + ' seq mismatch');
        assert(typeof ev.id === 'string' && ev.id.length > 0 && !ids.has(ev.id), 'audit event id must be non-empty & globally unique; duplicate: ' + ev.id); ids.add(ev.id);
        assert(EVENT_TYPES.includes(ev.type), 'unknown audit type ' + JSON.stringify(ev.type) + ' in ' + ev.id); types.add(ev.type);
        assert(ROLE_OF[ev.actorId] === ev.actorRole, 'audit ' + ev.id + ' actorRole mismatch: actorId=' + ev.actorId + ' role=' + ev.actorRole);
        assert(isIsoTime(ev.at), 'audit ' + ev.id + ' at must be ISO time, got ' + JSON.stringify(ev.at));
        assert(typeof ev.requestId === 'string' && REQUEST_ID_RE.test(ev.requestId), 'audit ' + ev.id + ' requestId invalid: ' + JSON.stringify(ev.requestId));
        assert(ev.data !== null && typeof ev.data === 'object' && !Array.isArray(ev.data), 'audit ' + ev.id + ' data must be an object');
        const d = ev.data;
        if (ev.type === 'note_updated') { keysEq(d, ['note'], 'note_updated.data'); assert(d.note === null || typeof d.note === 'string', 'note_updated.data.note must be string|null'); }
        else if (ev.type === 'item_checked') { keysEq(d, ['itemId', 'checked', 'anomaly', 'note'], 'item_checked.data'); assert(typeof d.itemId === 'string' && typeof d.checked === 'boolean' && typeof d.anomaly === 'boolean' && (d.note === null || typeof d.note === 'string'), 'item_checked.data types wrong: ' + JSON.stringify(d)); assert(d.itemId.startsWith('item-' + letter.toLowerCase() + '-'), 'item_checked.data.itemId ' + d.itemId + ' not in box ' + id); }
        else if (ev.type === 'seal') { keysEq(d, ['sealCode', 'fromStatus', 'toStatus'], 'seal.data'); assert(typeof d.sealCode === 'string' && SEAL_CODE_RE.test(d.sealCode) && d.fromStatus === 'open' && d.toStatus === 'sealed', 'seal.data wrong: ' + JSON.stringify(d)); }
        else if (ev.type === 'unseal') { keysEq(d, ['sealCode', 'reason', 'fromStatus', 'toStatus'], 'unseal.data'); assert(typeof d.sealCode === 'string' && typeof d.reason === 'string' && d.reason.trim().length > 0 && d.fromStatus === 'sealed' && d.toStatus === 'open', 'unseal.data wrong: ' + JSON.stringify(d)); }
        else if (ev.type === 'scan_checked') { assert(typeof d.scanCode === 'string' && d.scanCode.length > 0 && typeof d.match === 'boolean' && STATUS_WORDS.includes(d.boxStatus), 'scan_checked.data wrong: ' + JSON.stringify(d)); if (d.match === true) { assert(d.boxStatus === 'sealed', 'scan_checked match=true data.boxStatus must be sealed'); assert(d.discrepancyId === undefined || d.discrepancyId === null, 'scan_checked match=true must not carry discrepancyId'); } else { assert(d.boxStatus === 'pending_review' && typeof d.discrepancyId === 'string' && d.discrepancyId.length > 0, 'scan_checked match=false must carry pending_review + discrepancyId: ' + JSON.stringify(d)); } const extra = Object.keys(d).filter((k) => !['scanCode', 'match', 'boxStatus', 'discrepancyId'].includes(k)); assert(extra.length === 0, 'scan_checked.data unexpected keys: ' + extra.join(',')); }
        else if (ev.type === 'arrival_recorded') { assert(typeof d.itemId === 'string' && d.itemId.startsWith('item-' + letter.toLowerCase() + '-') && (d.result === 'arrived_ok' || d.result === 'discrepancy') && STATUS_WORDS.includes(d.boxStatus), 'arrival_recorded.data base fields wrong: ' + JSON.stringify(d)); if (d.result === 'arrived_ok') { assert(d.boxStatus === 'sealed' || d.boxStatus === 'received', 'arrived_ok data.boxStatus must be sealed/received, got ' + d.boxStatus); assert((d.reasonCode === undefined || d.reasonCode === null) && (d.discrepancyId === undefined || d.discrepancyId === null), 'arrived_ok audit must not carry reasonCode/discrepancyId: ' + JSON.stringify(d)); } else { assert(d.boxStatus === 'pending_review' && PRESET_REASONS.includes(d.reasonCode) && (d.note === null || typeof d.note === 'string') && typeof d.discrepancyId === 'string' && d.discrepancyId.length > 0, 'arrival_recorded discrepancy data wrong: ' + JSON.stringify(d)); } }
        else if (ev.type === 'review_decided') { keysEq(d, ['discrepancyId', 'decision', 'reason', 'boxStatus'], 'review_decided.data'); assert(typeof d.discrepancyId === 'string' && (d.decision === 'return' || d.decision === 'release') && typeof d.reason === 'string' && d.reason.trim().length > 0 && ((d.decision === 'return' && d.boxStatus === 'returned') || (d.decision === 'release' && d.boxStatus === 'received')), 'review_decided.data wrong: ' + JSON.stringify(d)); }
      }
    }
    for (const ty of EVENT_TYPES) assert(types.has(ty), 'expected at least one audit event of type ' + ty + ' in the full suite, missing');
    // Read endpoints do not add audit.
    const digest = JSON.stringify(audits);
    await listBoxes(ctx, t.sup); await listBoxes(ctx, t.cur, '?status=returned');
    for (const id of BOX_IDS) { await getBox(ctx, id, t.sup); await getAudit(ctx, id, t.sup); }
    const reads = [await api.raw('GET', '/api/export.csv', { token: t.sup }), await api.raw('GET', '/api/audit/export.csv', { token: t.sup }), await api.raw('GET', '/api/tours', { token: t.rec }), await api.raw('GET', '/api/me', { token: t.esc }), await api.raw('GET', '/api/health'), await api.raw('GET', '/api/boxes/box-a/audit', { token: t.cur })];
    for (const r of reads) assert(r.status === 200, 'read endpoint expected 200, got ' + r.status + ' ' + r.text.slice(0, 150));
    const afterReads: Record<string, any[]> = {}; for (const id of BOX_IDS) afterReads[id] = await getAudit(ctx, id, t.sup);
    assert(JSON.stringify(afterReads) === digest, 'reads must not write audit (audit changed after GET calls)');
    // No modification/deletion interfaces for audit: PUT/PATCH/DELETE/POST on audit-like paths & non-contract box PATCH/DELETE must be 404/405 and not change events.
    const firstEventId = audits['box-a'][0].id;
    const paths = ['/api/boxes/box-a/audit', '/api/audit', '/api/audit/export.csv', '/api/audit/events', '/api/audit/events/' + firstEventId, '/api/audit/' + firstEventId, '/api/boxes/box-a/audit/' + firstEventId];
    const mutationStatuses: string[] = [];
    for (const p of paths) for (const m of ['PUT', 'PATCH', 'DELETE', 'POST']) {
      const r = await api.raw(m, p, { token: t.sup, body: { requestId: ctx.rid('h15m'), type: 'hacked', data: { seq: 0 } } });
      assert(r.status === 404 || r.status === 405, 'audit path ' + m + ' ' + p + ' must be 404/405 (no modification/deletion interface), got ' + r.status + ' ' + r.text.slice(0, 200));
      assert(r.json && r.json.error && typeof r.json.error.code === 'string' && typeof r.json.error.message === 'string', 'unknown-route response should keep error shape {error:{code,message}}: ' + r.text.slice(0, 200));
      mutationStatuses.push(m + ' ' + r.status);
    }
    for (const [m, p] of [['PATCH', '/api/boxes/box-a'], ['DELETE', '/api/boxes/box-a'], ['PUT', '/api/boxes/box-a']] as [string, string][]) {
      const r = await api.raw(m, p, { token: t.sup, body: { requestId: ctx.rid('h15m') } });
      assert(r.status === 404 || r.status === 405, 'non-contract ' + m + ' ' + p + ' must be 404/405, got ' + r.status + ' ' + r.text.slice(0, 200));
    }
    const afterMut: Record<string, any[]> = {}; for (const id of BOX_IDS) afterMut[id] = await getAudit(ctx, id, t.sup);
    assert(JSON.stringify(afterMut) === digest, 'attempted audit modifications must leave every event unchanged (audit snapshot differs)');
    assert((await listBoxes(ctx, t.sup)).length === 6, 'boxes must still be 6 after non-contract mutations');
    return 'audit ' + total + ' events across 6 boxes: seq 1..N each, ids unique, per-type data shapes valid, all 7 types present; reads did not add events; 28 audit-path mutations + 3 box mutations → 404/405; events identical';
  });

  // ---- H16 handover CSV ----
  add('csv-handover', 'Handover CSV: exact header/72 rows matching detail data, RFC4180 escaping (comma/quote/newline), server-side filters, pagination-independent', async () => {
    const t = await ctx.tokens();
    const header = ['tour', 'boxCode', 'boxTitle', 'boxStatus', 'itemId', 'itemCode', 'itemName', 'checked', 'anomaly', 'arrival', 'reasonCode', 'sealCode', 'note'];
    const res = await api.raw('GET', '/api/export.csv', { token: t.sup });
    assert(res.status === 200, 'export.csv expected 200, got ' + res.status + ' ' + res.text.slice(0, 200));
    assert((res.headers['content-type'] ?? '').toLowerCase().replace(/\s+/g, '').includes('text/csv;charset=utf-8'), 'export.csv content-type must be text/csv; charset=utf-8, got ' + res.headers['content-type']);
    assert((res.headers['content-disposition'] ?? '').includes('attachment') && (res.headers['content-disposition'] ?? '').includes('filename="lihe-handover.csv"'), 'export.csv Content-Disposition must be attachment filename="lihe-handover.csv", got ' + res.headers['content-disposition']);
    const csv = csvRows(res.text);
    assert(JSON.stringify(csv.header) === JSON.stringify(header), 'handover CSV header mismatch: ' + JSON.stringify(csv.header));
    assert(csv.rows.length === 72, 'handover CSV must have 72 data rows (unfiltered), got ' + csv.rows.length);
    // Expected rows derived from the public detail API.
    const expected = new Map<string, string[]>();
    for (const id of BOX_IDS) {
      const box = await getBox(ctx, id, t.sup);
      assert(box.items.length === 12, 'precondition: box ' + id + ' must have 12 items');
      for (const it of box.items) {
        const key = box.code + '|' + it.code;
        expected.set(key, [box.tourId, box.code, box.title, box.status, it.id, it.code, it.name, String(it.check.checked), String(it.check.anomaly), it.arrival.status, it.arrival.reasonCode ?? '', box.seal ? box.seal.code : '', box.note ?? '']);
      }
    }
    assert(expected.size === 72, 'internal: expected rows ' + expected.size);
    const seen = new Set<string>();
    for (const row of csv.rows) {
      assert(row.length === 13, 'handover CSV row must have 13 columns, got ' + row.length + ': ' + row.slice(0, 4).join(','));
      const key = row[1] + '|' + row[5];
      assert(expected.has(key), 'unexpected CSV row key ' + key);
      assert(!seen.has(key), 'duplicate CSV row key ' + key); seen.add(key);
      const exp = expected.get(key)!;
      for (let i = 0; i < 13; i++) assert(row[i] === exp[i], 'CSV field mismatch row ' + key + ' column ' + header[i] + ': expected ' + JSON.stringify(exp[i]) + ', got ' + JSON.stringify(row[i]));
      assert(row[7] === 'true' || row[7] === 'false', 'checked must be true/false, got ' + row[7]);
      assert(row[8] === 'true' || row[8] === 'false', 'anomaly must be true/false, got ' + row[8]);
    }
    assert(seen.size === 72, 'handover CSV must cover all 72 item rows, got ' + seen.size);
    // State-specific content.
    const byKey = new Map(csv.rows.map((r) => [r[1] + '|' + r[5], r]));
    const rowA = byKey.get('A|LQ-A-01')!; assert(rowA[3] === 'received' && rowA[9] === 'arrived_ok' && rowA[11] === 'SEAL-GATE-A-0001', 'box-a row unexpected: ' + JSON.stringify(rowA));
    const rowB = byKey.get('B|LQ-B-01')!; assert(rowB[3] === 'received' && rowB[9] === 'pending' && rowB[11] === 'SEAL-GATE-B-0001', 'box-b row unexpected (released via scan mismatch, no arrivals): ' + JSON.stringify(rowB));
    const rowC = byKey.get('C|LQ-C-01')!; assert(rowC[3] === 'sealed' && rowC[9] === 'pending' && rowC[11] === 'SEAL-CONC-C-SAME-0001', 'box-c row unexpected: ' + JSON.stringify(rowC));
    const rowD = byKey.get('D|LQ-D-01')!; assert(rowD[3] === 'received' && rowD[9] === 'arrived_ok' && rowD[12] === shared.noteStr, 'box-d row unexpected (note/escaping): ' + JSON.stringify(rowD));
    const rowE = byKey.get('E|LQ-E-12')!; assert(rowE[3] === 'received' && rowE[9] === 'arrived_ok' && rowE[11] === 'SEAL-FULL-E-0001', 'box-e row unexpected: ' + JSON.stringify(rowE));
    const rowF = byKey.get('F|LQ-F-01')!; assert(rowF[3] === 'returned' && rowF[9] === 'discrepancy' && rowF[10] === 'MISSING' && rowF[11] === 'SEAL-FULL-F-0001', 'box-f discrepancy row unexpected: ' + JSON.stringify(rowF));
    const rowF2 = byKey.get('F|LQ-F-02')!; assert(rowF2[3] === 'returned' && rowF2[9] === 'pending' && rowF2[11] === 'SEAL-FULL-F-0001', 'box-f pending row unexpected: ' + JSON.stringify(rowF2));
    // Raw RFC4180 escaping: note with comma, double quotes and embedded newline must be one quoted field with doubled quotes.
    assert(/"点交,含""引号""(\r?\n)第二行"/.test(res.text), 'raw CSV must contain RFC4180-quoted note with doubled quotes & embedded newline: ' + res.text.slice(res.text.indexOf('点交') - 5, res.text.indexOf('点交') + 40));
    // Filters & pagination independence.
    const cases: [string, number][] = [['?tour=tour-lq-2026', 72], ['?tour=unknown-tour', 0], ['?status=received', 4 * 12], ['?status=sealed', 1 * 12], ['?status=returned', 1 * 12], ['?status=open', 0], ['?q=' + encodeURIComponent('羽纹'), 12], ['?status=returned&q=' + encodeURIComponent('种子与果实'), 12], ['?q=' + encodeURIComponent('不存在的关键字'), 0], ['?tour=&status=&q=', 72], ['?limit=1&page=2', 72], ['?status=returned&limit=1&page=3', 12]];
    for (const [qs, expectedRows] of cases) {
      const r = await api.raw('GET', '/api/export.csv' + qs, { token: t.sup });
      assert(r.status === 200, 'export.csv' + qs + ' expected 200, got ' + r.status + ' ' + r.text.slice(0, 150));
      const c = csvRows(r.text);
      assert(JSON.stringify(c.header) === JSON.stringify(header), 'filtered export ' + qs + ' header mismatch');
      assert(c.rows.length === expectedRows, 'export.csv' + qs + ' expected ' + expectedRows + ' data rows, got ' + c.rows.length);
    }
    const ret = csvRows((await api.raw('GET', '/api/export.csv?status=returned', { token: t.sup })).text).rows;
    assert(ret.every((r) => r[3] === 'returned'), 'status=returned rows must all have boxStatus returned');
    const qb = csvRows((await api.raw('GET', '/api/export.csv?q=' + encodeURIComponent('羽纹'), { token: t.sup })).text).rows;
    assert(qb.every((r) => r[1] === 'B'), 'q=羽纹 rows must all be box B');
    return 'CSV header exact, 72/72 rows match detail API; box-d note comma/quote/newline round-trips + raw RFC4180 quoting; 12 filter/pagination cases match server-side counts; content-type & attachment header ok';
  });

  // ---- H17 audit CSV ----
  add('csv-audit-export', 'Audit CSV: exact header, every event present in boxCode+seq order, data JSON matches, tour filter, full data after received/return', async () => {
    const t = await ctx.tokens();
    const header = ['tour', 'boxCode', 'seq', 'eventId', 'type', 'actorId', 'actorRole', 'at', 'requestId', 'data'];
    const audits: Record<string, any[]> = {}; const events: any[] = [];
    for (const id of BOX_IDS) { audits[id] = await getAudit(ctx, id, t.sup); for (const e of audits[id]) events.push({ ...e, boxCode: boxLetter(id) }); }
    const res = await api.raw('GET', '/api/audit/export.csv', { token: t.sup });
    assert(res.status === 200, 'audit/export.csv expected 200, got ' + res.status + ' ' + res.text.slice(0, 200));
    assert((res.headers['content-type'] ?? '').toLowerCase().includes('text/csv'), 'audit CSV content-type must be text/csv, got ' + res.headers['content-type']);
    const csv = csvRows(res.text);
    assert(JSON.stringify(csv.header) === JSON.stringify(header), 'audit CSV header mismatch: ' + JSON.stringify(csv.header));
    assert(csv.rows.length === events.length, 'audit CSV must contain all events: rows=' + csv.rows.length + ' events=' + events.length);
    // Expected order: box code asc, then seq asc.
    const expectedOrder = [...events].sort((a, b) => a.boxCode.localeCompare(b.boxCode) || a.seq - b.seq);
    const byBoxSeq = new Map(expectedOrder.map((e) => [e.boxCode + '|' + e.seq, e]));
    let prevCode = ''; let prevSeq = 0;
    for (let i = 0; i < csv.rows.length; i++) {
      const row = csv.rows[i]; const exp = expectedOrder[i];
      assert(row.length === 10, 'audit CSV row must have 10 columns, got ' + row.length + ': ' + row.slice(0, 3).join(','));
      assert(row[1] === exp.boxCode && Number(row[2]) === exp.seq, 'audit CSV row ' + i + ' order mismatch: expected ' + exp.boxCode + '#' + exp.seq + ', got ' + row[1] + '#' + row[2]);
      if (row[1] !== prevCode) { assert(row[1] > prevCode, 'audit CSV boxCode must ascend: ' + prevCode + ' → ' + row[1]); prevCode = row[1]; prevSeq = 0; }
      assert(Number(row[2]) === prevSeq + 1, 'audit CSV seq within box must ascend by 1: ' + prevSeq + ' → ' + row[2]); prevSeq = Number(row[2]);
      assert(row[0] === 'tour-lq-2026', 'audit CSV tour expected tour-lq-2026, got ' + row[0]);
      assert(row[3] === exp.id, 'audit CSV eventId mismatch at row ' + i + ': ' + row[3] + ' vs ' + exp.id);
      assert(row[4] === exp.type && row[5] === exp.actorId && row[6] === exp.actorRole && row[7] === exp.at && row[8] === exp.requestId, 'audit CSV fields mismatch for ' + exp.id + ': ' + JSON.stringify(row.slice(4, 9)));
      let data: any; try { data = JSON.parse(row[9]); } catch { throw new Error('audit CSV data column is not valid JSON for event ' + exp.id + ': ' + row[9].slice(0, 120)); }
      assert(JSON.stringify(sortKeys(data)) === JSON.stringify(sortKeys(exp.data)), 'audit CSV data JSON mismatch for ' + exp.id + ': csv=' + JSON.stringify(data).slice(0, 200) + ' api=' + JSON.stringify(exp.data).slice(0, 200));
    }
    // Every API event id present exactly once.
    const ids = csv.rows.map((r) => r[3]); assert(new Set(ids).size === events.length, 'audit CSV eventIds must be unique & complete, unique=' + new Set(ids).size + ' events=' + events.length);
    for (const e of events) assert(ids.includes(e.id), 'audit CSV missing event ' + e.id + ' (' + e.type + ', ' + e.boxCode + ')');
    // Events from received/released/returned boxes and late actions are present.
    const byId = new Map(csv.rows.map((r) => [r[3], r]));
    const boxARow = byId.get(audits['box-a'][audits['box-a'].length - 1].id); assert(boxARow && Number(boxARow[2]) === 25 && boxARow[4] === 'arrival_recorded', 'box-a final arrival event (seq 25) missing from audit CSV: ' + JSON.stringify(boxARow));
    const boxFRev = audits['box-f'].filter((e) => e.type === 'review_decided'); assert(boxFRev.length === 1 && byId.has(boxFRev[0].id), 'box-f review_decided event missing from audit CSV');
    const boxCUnseal = audits['box-c'].filter((e) => e.type === 'unseal'); assert(boxCUnseal.length === 3, 'expected 3 unseal events on box-c in full suite, got ' + boxCUnseal.length);
    for (const e of boxCUnseal) assert(byId.has(e.id), 'box-c unseal event ' + e.id + ' missing from audit CSV');
    // tour filter.
    const q = await api.raw('GET', '/api/audit/export.csv?tour=tour-lq-2026', { token: t.sup });
    const cq = csvRows(q.text); assert(q.status === 200 && cq.rows.length === events.length, 'audit CSV with matching tour expected ' + events.length + ' rows, got ' + q.status + ' rows=' + cq.rows.length);
    const qu = await api.raw('GET', '/api/audit/export.csv?tour=unknown-tour', { token: t.sup });
    const cu = csvRows(qu.text); assert(qu.status === 200 && cu.rows.length === 0 && JSON.stringify(cu.header) === JSON.stringify(header), 'audit CSV with unknown tour expected header + 0 rows, got ' + qu.status + ' rows=' + cu.rows.length);
    return 'audit CSV header exact; ' + csv.rows.length + '/' + events.length + ' events in boxCode+seq order with data JSON equal to API; box-a seq25, box-f review, 3 box-c unseals present; tour=tour-lq-2026 → ' + cq.rows.length + ', unknown → 0';
  });

  return specs;
}

function sortKeys(v: any): any { if (Array.isArray(v)) return v.map(sortKeys); if (v && typeof v === 'object') { const o: any = {}; for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]); return o; } return v; }
