// 只读投影：内部箱记录 → 契约 DTO。摘要永远不含 items / discrepancies / revokedSeals。

import type { BoxCounts, BoxDetail, BoxRecord, BoxSummary } from './types';

export function boxCounts(box: BoxRecord): BoxCounts {
  let checked = 0;
  let anomaly = 0;
  let arrivedOk = 0;
  let discrepancy = 0;
  let pending = 0;
  for (const item of box.items) {
    if (item.check.checked) checked += 1;
    if (item.check.anomaly) anomaly += 1;
    if (item.arrival.status === 'arrived_ok') arrivedOk += 1;
    else if (item.arrival.status === 'discrepancy') discrepancy += 1;
    else pending += 1;
  }
  return { checked, anomaly, arrivedOk, discrepancy, pending };
}

export function boxSummary(box: BoxRecord): BoxSummary {
  return {
    id: box.id,
    code: box.code,
    title: box.title,
    tourId: box.tourId,
    status: box.status,
    sealCode: box.seal ? box.seal.code : null,
    note: box.note,
    itemCount: box.items.length,
    counts: boxCounts(box),
  };
}

export function boxDetail(box: BoxRecord): BoxDetail {
  return {
    ...boxSummary(box),
    items: box.items,
    seal: box.seal,
    revokedSeals: box.revokedSeals,
    discrepancies: box.discrepancies,
  };
}
