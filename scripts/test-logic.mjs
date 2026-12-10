/** 不依赖浏览器的核心逻辑自测：事件化简 + 幂等合并 */
import assert from 'node:assert/strict';

function reduceToTransactions(events) {
  const voided = new Set();
  for (const e of events) if (e.op === 'void' && e.refId) voided.add(e.refId);
  const byId = new Map();
  const sorted = [...events].sort(
    (a, b) =>
      a.occurredAt.localeCompare(b.occurredAt) ||
      a.clientTs - b.clientTs ||
      String(a.deviceId).localeCompare(String(b.deviceId)) ||
      a.localSeq - b.localSeq
  );
  for (const e of sorted) if (e.op === 'add') byId.set(e.eventId, e);
  return [...byId.values()]
    .filter((e) => !voided.has(e.eventId))
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.clientTs - a.clientTs);
}

const ev = (over) => ({
  eventId: 'x', deviceId: 'd1', localSeq: 1, memberId: '爸爸', op: 'add',
  refId: null, kind: 'expense', amountCents: 1000, category: '餐饮',
  note: '', occurredAt: '2026-12-01', clientTs: 1000, ...over,
});

// 1. 两台手机各记一笔，都应保留
let txs = reduceToTransactions([
  ev({ eventId: 'a', deviceId: 'phone-dad', amountCents: 3500, occurredAt: '2026-12-09' }),
  ev({ eventId: 'b', deviceId: 'phone-mom', amountCents: 2800, occurredAt: '2026-12-09', clientTs: 1001 }),
]);
assert.equal(txs.length, 2);
assert.deepEqual(txs.map((t) => t.eventId).sort(), ['a', 'b']);

// 2. 同一事件重复同步（幂等）只算一笔
txs = reduceToTransactions([
  ev({ eventId: 'a' }),
  ev({ eventId: 'a' }),
  ev({ eventId: 'a' }),
]);
assert.equal(txs.length, 1);

// 3. 作废事件让原账目不再计入
txs = reduceToTransactions([
  ev({ eventId: 'a', occurredAt: '2026-12-09' }),
  ev({ eventId: 'b', occurredAt: '2026-12-09', clientTs: 1001, amountCents: 500 }),
  ev({ eventId: 'void-a', op: 'void', refId: 'a', occurredAt: '2026-12-09', clientTs: 2000 }),
]);
assert.equal(txs.length, 1);
assert.equal(txs[0].eventId, 'b');

// 4. 按日期倒序
txs = reduceToTransactions([
  ev({ eventId: 'early', occurredAt: '2026-12-01', clientTs: 3000 }),
  ev({ eventId: 'late', occurredAt: '2026-12-09', clientTs: 1000 }),
]);
assert.equal(txs[0].eventId, 'late');

console.log('✓ 核心同步逻辑自测通过（4 项）');
