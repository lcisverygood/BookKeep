/**
 * 本地存储层：IndexedDB 保存追加事件日志。
 * 所有修改都是"追加事件"，同步时只上传未同步事件，两台手机不会互相覆盖。
 */

const DB_NAME = 'family-ledger';
const DB_VERSION = 1;
const STORE_EVENTS = 'events';
const STORE_META = 'meta';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_EVENTS)) {
        const s = db.createObjectStore(STORE_EVENTS, { keyPath: 'eventId' });
        s.createIndex('synced', 'synced', { unique: false });
        s.createIndex('occurredAt', 'occurredAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(db, store, mode) {
  return db.transaction(store, mode).objectStore(store);
}

export const store = {
  async get(key, fallback = null) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const r = tx(db, STORE_META, 'readonly').get(key);
      r.onsuccess = () => resolve(r.result ? r.result.value : fallback);
      r.onerror = () => reject(r.error);
    });
  },

  async set(key, value) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const r = tx(db, STORE_META, 'readwrite').put({ key, value });
      r.onsuccess = () => resolve(value);
      r.onerror = () => reject(r.error);
    });
  },

  async allEvents() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const r = tx(db, STORE_EVENTS, 'readonly').getAll();
      r.onsuccess = () => resolve(r.result || []);
      r.onerror = () => reject(r.error);
    });
  },

  async putEvents(events) {
    if (!events.length) return;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const s = tx(db, STORE_EVENTS, 'readwrite');
      for (const e of events) s.put(e);
      s.transaction.oncomplete = () => resolve();
      s.transaction.onerror = () => reject(s.transaction.error);
    });
  },

  async clearEvents() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const r = tx(db, STORE_EVENTS, 'readwrite').clear();
      r.onsuccess = () => resolve();
      r.onerror = () => reject(r.error);
    });
  },
};

/** 生成事件 ID（兼容非安全上下文） */
export function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return 'ev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

/** 取/创建本设备 ID，用于事件去重和"谁记的" */
export async function deviceId() {
  let id = await store.get('deviceId');
  if (!id) {
    id = newId();
    await store.set('deviceId', id);
  }
  return id;
}

/** 追加一条事件 */
export async function appendEvent(fields) {
  const devId = await deviceId();
  const localSeq = (await store.get('localSeq', 0)) + 1;
  await store.set('localSeq', localSeq);
  const event = {
    eventId: newId(),
    deviceId: devId,
    localSeq,
    memberId: fields.memberId || (await store.get('memberName', '未指定')),
    op: fields.op || 'add',
    refId: fields.refId || null,
    kind: fields.kind || 'expense',
    amountCents: Math.round(Number(fields.amount || 0) * 100),
    category: fields.category || '其他',
    note: fields.note || '',
    occurredAt: fields.occurredAt || new Date().toISOString().slice(0, 10),
    clientTs: Date.now(),
    synced: 0,
    serverSeq: null,
  };
  await store.putEvents([event]);
  return event;
}

/** 把服务端事件合并进本地（已同步标记） */
export async function mergeRemoteEvents(events) {
  if (!events?.length) return;
  const rows = events.map((e) => ({
    eventId: e.eventId,
    deviceId: e.deviceId,
    localSeq: e.localSeq ?? 0,
    memberId: e.memberId || '未指定',
    op: e.op,
    refId: e.refId || null,
    kind: e.kind,
    amountCents: e.amountCents,
    category: e.category,
    note: e.note || '',
    occurredAt: e.occurredAt,
    clientTs: e.clientTs,
    synced: 1,
    serverSeq: e.seq ?? null,
  }));
  await store.putEvents(rows);
}

/** 标记事件已同步 */
export async function markSynced(eventIds, cursors = new Map()) {
  const all = await store.allEvents();
  const idSet = new Set(eventIds);
  const changed = all.map((e) => {
    if (idSet.has(e.eventId)) return { ...e, synced: 1, serverSeq: cursors.get(e.eventId) ?? e.serverSeq };
    return e;
  });
  await store.putEvents(changed);
}

/** 未同步事件 */
export async function pendingEvents() {
  const all = await store.allEvents();
  return all.filter((e) => !e.synced);
}

/** 把原始事件日志化简为"当前有效账目"：void 掉的不显示，同一 eventId 只保留本地最新一份 */
export function reduceToTransactions(events) {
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
