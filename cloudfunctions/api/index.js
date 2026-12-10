/**
 * 家庭账本 HTTP 云函数（腾讯云开发 CloudBase）
 * - 监听 9000 端口，平台把 HTTP 请求原样转发进来
 * - /api/* 走 D1 同样的 append-only 事件日志逻辑，数据库换成 CloudBase PostgreSQL
 *
 * 列名在 PG 里是 snake_case，对外仍返回前端期望的 camelCase。
 */
'use strict';

const http = require('node:http');
const tcb = require('@cloudbase/node-sdk');

// HTTP 云函数不注入默认凭证，必须用环境 API Key 显式鉴权
const API_KEY = process.env.CLOUDBASE_APIKEY;
const app = tcb.init({
  env: process.env.TCB_ENV || tcb.SYMBOL_CURRENT_ENV,
  accessKey: API_KEY,
});
const db = app.rdb();
const voice = require('./voice');

const FAMILY_CODE = process.env.FAMILY_CODE || 'jiabenzb2026';
const PORT = 9000;

// 注意：CloudBase 网关会自动注入 Access-Control-Allow-Origin（回显请求的 Origin）。
// 云函数里绝不能再加 '*' 或任何值，否则响应头会变成 "https://xxx,*" 多个来源，
// 浏览器判定 CORS 非法并拦截响应，前端 fetch 抛 "Failed to fetch"（表现为一直离线）。
// 其余 CORS 头保留即可，网关会合并。
const CORS = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Family-Code',
  'Access-Control-Max-Age': '86400',
};

function sendJson(res, body, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...CORS });
  res.end(JSON.stringify(body));
}
function fail(res, message, status = 400) {
  sendJson(res, { ok: false, error: message }, status);
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 12 * 1024 * 1024) throw new Error('请求体过大');
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try { return JSON.parse(text || '{}'); } catch { throw new Error('请求体不是合法 JSON'); }
}

const clean = (v, max) => String(v ?? '').trim().slice(0, max);

function validateEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const op = clean(raw.op, 10);
  const kind = clean(raw.kind, 10);
  const amount = Number(raw.amountCents);
  const category = clean(raw.category, 40);
  const deviceId = clean(raw.deviceId, 64);
  const eventId = clean(raw.eventId, 80);
  const localSeq = Number(raw.localSeq);
  const occurredAt = clean(raw.occurredAt, 40);
  const memberId = clean(raw.memberId, 40);
  const clientTs = Number(raw.clientTs);

  if (!eventId || !deviceId || !Number.isFinite(localSeq) || localSeq < 0) return null;
  if (!['add', 'void'].includes(op)) return null;
  if (!['expense', 'income'].includes(kind)) return null;
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1e12) return null;
  if (!category) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(occurredAt)) return null;
  if (!Number.isFinite(clientTs)) return null;
  if (op === 'void' && !clean(raw.refId, 80)) return null;

  return {
    eventId, deviceId, memberId: memberId || '未指定', op,
    // refId：void 作废目标；add 且带 refId 表示"编辑版本"，指向被编辑账目的 rootId
    refId: clean(raw.refId, 80) || null,
    kind, amountCents: amount, category, note: clean(raw.note, 140),
    occurredAt, localSeq, clientTs,
  };
}

const rowToEvent = (r) => ({
  seq: r.seq,
  eventId: r.event_id, deviceId: r.device_id, memberId: r.member_id,
  op: r.op, refId: r.ref_id, kind: r.kind, amountCents: Number(r.amount_cents),
  category: r.category, note: r.note, occurredAt: r.occurred_at,
  localSeq: Number(r.local_seq), clientTs: Number(r.client_ts), serverTs: Number(r.server_ts),
});

async function pull(url, res) {
  const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
  const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 500));
  const { data, error } = await db.from('events').select('*')
    .gt('seq', since).order('seq', { ascending: true }).limit(limit);
  if (error) throw error;
  const rows = data || [];
  const events = rows.map(rowToEvent);
  const last = events.length ? events[events.length - 1].seq : since;
  sendJson(res, { ok: true, events, cursor: last, hasMore: rows.length === limit });
}

async function push(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return fail(res, e.message); }
  const raws = Array.isArray(body?.events) ? body.events : [];
  if (!raws.length) return sendJson(res, { ok: true, accepted: [], cursor: 0 });
  if (raws.length > 500) return fail(res, '单次最多提交 500 条事件');

  const events = raws.map(validateEvent).filter(Boolean);
  if (!events.length) return fail(res, '没有合法事件');

  const now = Date.now();
  const rows = events.map((e) => ({
    event_id: e.eventId, device_id: e.deviceId, member_id: e.memberId,
    op: e.op, ref_id: e.refId, kind: e.kind, amount_cents: e.amountCents,
    category: e.category, note: e.note, occurred_at: e.occurredAt,
    client_ts: e.clientTs, local_seq: e.localSeq, server_ts: now,
  }));

  // 幂等：按 event_id 唯一约束，重复提交忽略
  const { error } = await db.from('events').upsert(rows, {
    onConflict: 'event_id', ignoreDuplicates: true,
  });
  if (error) throw error;

  const ids = events.map((e) => e.eventId);
  const { data: found, error: err2 } = await db.from('events')
    .select('event_id, seq').in('event_id', ids);
  if (err2) throw err2;
  const byId = new Map((found || []).map((r) => [r.event_id, r.seq]));
  const acknowledged = events.map((e) => ({ eventId: e.eventId, seq: byId.get(e.eventId) ?? null }));
  const cursor = acknowledged.reduce((m, a) => Math.max(m, a.seq || 0), 0);

  // 设备登记（失败不影响记账）
  try {
    const dev = events[0];
    await db.from('devices').upsert({
      device_id: dev.deviceId, member_id: dev.memberId, first_seen: now, last_seen: now,
    }, { onConflict: 'device_id' });
  } catch { /* ignore */ }

  sendJson(res, { ok: true, accepted: acknowledged, cursor });
}

async function exportCsv(res) {
  const all = [];
  let since = 0;
  for (let page = 0; page < 100; page++) {
    const { data, error } = await db.from('events').select('*')
      .gt('seq', since).order('seq', { ascending: true }).limit(1000);
    if (error) throw error;
    const rows = data || [];
    all.push(...rows);
    if (rows.length < 1000) break;
    since = rows[rows.length - 1].seq;
  }
  // 与前端 reduceToTransactions 一致的归约：按 rootId 分组取最新版本，作废整条链
  const voided = new Set(all.filter((e) => e.op === 'void').map((e) => e.ref_id));
  const isNewer = (a, b) => {
    const ta = Number(a.client_ts) || 0, tb = Number(b.client_ts) || 0;
    if (ta !== tb) return ta > tb;
    const da = String(a.device_id || ''), db = String(b.device_id || '');
    if (da !== db) return da > db;
    const ea = String(a.event_id || ''), eb = String(b.event_id || '');
    if (ea !== eb) return ea > eb;
    return (Number(a.local_seq) || 0) > (Number(b.local_seq) || 0);
  };
  const groups = new Map();
  for (const e of all) {
    if (e.op !== 'add') continue;
    const rootId = e.ref_id || e.event_id;
    const cur = groups.get(rootId);
    if (!cur || isNewer(e, cur)) groups.set(rootId, e);
  }
  const active = [];
  for (const [rootId, e] of groups) if (!voided.has(rootId)) active.push(e);
  active.sort((a, b) => String(a.occurred_at).localeCompare(b.occurred_at) || a.seq - b.seq);

  const cell = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = ['日期,成员,类型,分类,金额(元),备注,事件ID'];
  for (const e of active) {
    lines.push([
      e.occurred_at, e.member_id, e.kind === 'income' ? '收入' : '支出',
      e.category, (Number(e.amount_cents) / 100).toFixed(2), e.note, e.event_id,
    ].map(cell).join(','));
  }
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="family-ledger-${new Date().toISOString().slice(0, 10)}.csv"`,
    ...CORS,
  });
  res.end('\uFEFF' + lines.join('\r\n'));
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    return res.end();
  }
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (!url.pathname.startsWith('/api/')) {
    res.writeHead(404, CORS);
    return res.end('Not found');
  }
  if ((req.headers['x-family-code'] || '') !== FAMILY_CODE) {
    return fail(res, '家庭访问码不正确', 401);
  }
  try {
    if (url.pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, { ok: true, service: 'family-ledger', version: 2, time: Date.now() });
    }
    if (url.pathname === '/api/pull' && req.method === 'GET') return await pull(url, res);
    if (url.pathname === '/api/push' && req.method === 'POST') return await push(req, res);
    if (url.pathname === '/api/export.csv' && req.method === 'GET') return await exportCsv(res);
    if (url.pathname === '/api/speech-to-text' && req.method === 'POST') {
      let body;
      try { body = await readBody(req); } catch (e) { return fail(res, e.message); }
      if (!body.audio) return fail(res, '缺少音频数据');
      const text = await voice.speechToText({ audioBase64: body.audio, mime: body.mime });
      return sendJson(res, { ok: true, text });
    }
    if (url.pathname === '/api/parse-text' && req.method === 'POST') {
      let body;
      try { body = await readBody(req); } catch (e) { return fail(res, e.message); }
      if (!body.text) return fail(res, '缺少文字');
      const out = await voice.parseText({
        text: body.text,
        expenseCats: body.expenseCats,
        incomeCats: body.incomeCats,
      });
      return sendJson(res, out);
    }
    return fail(res, '接口不存在', 404);
  } catch (e) {
    console.error('API error:', e);
    return fail(res, e.message || '服务内部错误', 500);
  }
});

server.listen(PORT, '0.0.0.0', () => console.log(`family-ledger api listening on ${PORT}`));
