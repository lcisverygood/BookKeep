/**
 * 家庭账本 Worker
 * - 静态资源：public/ 目录（手机端 + 电脑端同一套 PWA）
 * - /api/*   ：D1 同步接口
 *
 * 数据模型：append-only event log。
 * 每条事件有 deviceId + localSeq，服务端用 UNIQUE(deviceId, localSeq) 做幂等，
 * 重复提交不会产生重复账目；客户端按 (occurredAt, deviceId, localSeq) 排序合并。
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Family-Code',
  'Access-Control-Max-Age': '86400',
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS },
  });

const fail = (message, status = 400) => json({ ok: false, error: message }, status);

/** 家庭访问码：在 wrangler.toml 的 [vars] 里配置 FAMILY_CODE，或用 secret 设置 */
function checkAuth(request, env) {
  const expected = env.FAMILY_CODE;
  if (!expected) return true; // 未配置访问码时开放（仅限本地调试）
  const got = request.headers.get('X-Family-Code') || '';
  return got === expected;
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
    eventId,
    deviceId,
    memberId: memberId || '未指定',
    op,
    refId: op === 'void' ? clean(raw.refId, 80) : null,
    kind,
    amountCents: amount,
    category,
    note: clean(raw.note, 140),
    occurredAt,
    localSeq,
    clientTs,
  };
}

/** GET /api/pull?since=<seq>&limit=<n> —— 增量拉取事件 */
async function pull(env, url) {
  const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
  const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 500));
  const { results } = await env.DB.prepare(
    `SELECT seq, event_id AS eventId, device_id AS deviceId, member_id AS memberId,
            op, ref_id AS refId, kind, amount_cents AS amountCents, category, note,
            occurred_at AS occurredAt, client_ts AS clientTs, server_ts AS serverTs
       FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?`
  )
    .bind(since, limit)
    .run();

  const last = results.length ? results[results.length - 1].seq : since;
  return json({ ok: true, events: results, cursor: last, hasMore: results.length === limit });
}

/** POST /api/push —— 批量提交事件，幂等 */
async function push(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return fail('请求体不是合法 JSON');
  }
  const raws = Array.isArray(body?.events) ? body.events : [];
  if (!raws.length) return json({ ok: true, accepted: 0, cursor: 0 });
  if (raws.length > 500) return fail('单次最多提交 500 条事件');

  const events = raws.map(validateEvent).filter(Boolean);
  if (!events.length) return fail('没有合法事件');

  const now = Date.now();
  const stmts = events.map((e) =>
    env.DB.prepare(
      `INSERT OR IGNORE INTO events
        (event_id, device_id, member_id, op, ref_id, kind, amount_cents,
         category, note, occurred_at, client_ts, local_seq, server_ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      e.eventId, e.deviceId, e.memberId, e.op, e.refId, e.kind, e.amountCents,
      e.category, e.note, e.occurredAt, e.clientTs, e.localSeq, now
    )
  );
  await env.DB.batch(stmts);

  // 回查哪些 eventId 已落库（含此前已提交过的，便于客户端确认）
  const ids = events.map((e) => e.eventId);
  const placeholders = ids.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT event_id AS eventId, seq FROM events WHERE event_id IN (${placeholders})`
  )
    .bind(...ids)
    .run();
  const byId = new Map(results.map((r) => [r.eventId, r.seq]));
  const acknowledged = events.map((e) => ({ eventId: e.eventId, seq: byId.get(e.eventId) ?? null }));
  const cursor = results.length ? Math.max(...results.map((r) => r.seq)) : 0;

  // 顺手登记设备
  try {
    const deviceId = events[0].deviceId;
    const memberId = events[0].memberId;
    await env.DB.prepare(
      `INSERT INTO devices (device_id, member_id, first_seen, last_seen)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET last_seen = excluded.last_seen`
    )
      .bind(deviceId, memberId, now, now)
      .run();
  } catch { /* 设备登记失败不影响记账 */ }

  return json({ ok: true, accepted: acknowledged, cursor });
}

/** GET /api/export.csv —— 导出当前有效账目为 CSV（备份脚本也可用） */
async function exportCsv(env) {
  const { results } = await env.DB.prepare(
    `SELECT event_id AS eventId, device_id AS deviceId, member_id AS memberId, op,
            ref_id AS refId, kind, amount_cents AS amountCents, category, note,
            occurred_at AS occurredAt, client_ts AS clientTs, seq
       FROM events ORDER BY seq ASC`
  ).run();

  const voided = new Set(results.filter((e) => e.op === 'void').map((e) => e.refId));
  const active = results.filter((e) => e.op === 'add' && !voided.has(e.eventId));
  active.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.seq - b.seq);

  const cell = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = ['日期,成员,类型,分类,金额(元),备注,事件ID'];
  for (const e of active) {
    lines.push([
      e.occurredAt,
      e.memberId,
      e.kind === 'income' ? '收入' : '支出',
      e.category,
      (e.amountCents / 100).toFixed(2),
      e.note,
      e.eventId,
    ].map(cell).join(','));
  }
  return new Response('\uFEFF' + lines.join('\r\n'), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="family-ledger-${new Date().toISOString().slice(0, 10)}.csv"`,
      ...CORS,
    },
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      // 静态资源交给 ASSETS binding
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    }

    if (!checkAuth(request, env)) return fail('家庭访问码不正确', 401);
    if (!env.DB) return fail('数据库未绑定，请检查 wrangler 配置', 500);

    try {
      if (url.pathname === '/api/health') {
        return json({ ok: true, service: 'family-ledger', version: 1, time: Date.now() });
      }
      if (url.pathname === '/api/pull' && request.method === 'GET') return await pull(env, url);
      if (url.pathname === '/api/push' && request.method === 'POST') return await push(request, env);
      if (url.pathname === '/api/export.csv' && request.method === 'GET') return await exportCsv(env);
      return fail('接口不存在', 404);
    } catch (err) {
      return fail(`服务端错误：${err?.message || err}`, 500);
    }
  },
};
