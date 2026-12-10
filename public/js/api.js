/** 与后端通信：推本地未同步事件 + 拉取增量事件 */

import { store, pendingEvents, mergeRemoteEvents, markSynced } from './store.js';

// 云端 HTTP 云函数地址（国内 CDN 直连）；localStorage 的 ledger.apiBase 可覆盖
const DEFAULT_API_BASE = 'https://uninterested-quail-d3c464e91c55c-1333907607.ap-shanghai.app.tcloudbase.com';

let syncing = false;
let lastResult = { state: 'idle', message: '' };

export const syncState = () => lastResult;

/** 供语音等模块复用当前生效的服务地址与家庭码 */
export function getApiConfig() {
  return { base: baseUrl(), code: code() };
}

function baseUrl() {
  const saved = (location.protocol === 'http:' || location.protocol === 'https:')
    ? localStorage.getItem('ledger.apiBase')
    : null;
  if (saved) return saved.replace(/\/$/, '');
  if (DEFAULT_API_BASE) return DEFAULT_API_BASE.replace(/\/$/, '');
  if (location.protocol === 'http:' || location.protocol === 'https:') return '';
  return null;
}

// 内置家庭访问码：爸妈打开即用，无需手动填写。localStorage 可覆盖（高级用途）。
const DEFAULT_FAMILY_CODE = 'jiabenzb2026';

function code() {
  return localStorage.getItem('ledger.familyCode') || DEFAULT_FAMILY_CODE;
}

export function isConfigured() {
  return baseUrl() !== null;
}

/** 供设置页展示当前生效的服务地址 */
export function effectiveBaseUrl() {
  return baseUrl() || '(同源)';
}

async function request(path, options = {}) {
  const base = baseUrl();
  if (base === null) throw new Error('未配置服务地址');
  const headers = { 'Content-Type': 'application/json', 'X-Family-Code': code(), ...(options.headers || {}) };
  const res = await fetch(base + path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `请求失败 ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/** 执行一次完整同步。返回 ok / offline / unauth / error */
export async function syncNow() {
  if (syncing) return lastResult;
  syncing = true;
  lastResult = { state: 'syncing', message: '同步中…' };
  try {
    // 1) 推送本地未同步事件
    const pending = await pendingEvents();
    if (pending.length) {
      for (let i = 0; i < pending.length; i += 200) {
        const batch = pending.slice(i, i + 200);
        const res = await request('/api/push', {
          method: 'POST',
          body: JSON.stringify({
            events: batch.map((e) => ({
              eventId: e.eventId,
              deviceId: e.deviceId,
              localSeq: e.localSeq,
              memberId: e.memberId,
              op: e.op,
              refId: e.refId,
              kind: e.kind,
              amountCents: e.amountCents,
              category: e.category,
              note: e.note,
              occurredAt: e.occurredAt,
              clientTs: e.clientTs,
            })),
          }),
        });
        const cursors = new Map((res.accepted || []).filter((a) => a.seq != null).map((a) => [a.eventId, a.seq]));
        await markSynced(batch.map((e) => e.eventId), cursors);
      }
    }

    // 2) 增量拉取（循环直到拉完，防止一次超 1000 条）
    let cursor = (await store.get('cursor', 0)) || 0;
    let pages = 0;
    while (pages < 20) {
      const res = await request(`/api/pull?since=${cursor}&limit=1000`);
      await mergeRemoteEvents(res.events || []);
      cursor = res.cursor ?? cursor;
      await store.set('cursor', cursor);
      pages++;
      if (!res.hasMore) break;
    }

    lastResult = { state: 'ok', message: '已同步', at: Date.now() };
  } catch (err) {
    if (err.status === 401) lastResult = { state: 'unauth', message: '访问码错误' };
    else if (err.name === 'TypeError' || /fetch|network|Failed/i.test(err.message))
      lastResult = { state: 'offline', message: '离线 · 已存本地' };
    else lastResult = { state: 'error', message: err.message };
  } finally {
    syncing = false;
  }
  return lastResult;
}

/** 登录后先探活 */
export async function checkConnection() {
  try {
    await request('/api/health');
    return true;
  } catch {
    return false;
  }
}
