-- 家庭账本 D1 表结构
-- 设计要点：只追加事件，不原地修改。两台手机同时记账时不会互相覆盖。
-- 一笔账 = 一条 op='add' 事件；作废 = 追加一条 op='void' 事件指向原事件。

CREATE TABLE IF NOT EXISTS events (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id     TEXT    NOT NULL UNIQUE,
  device_id    TEXT    NOT NULL,
  member_id    TEXT    NOT NULL,
  op           TEXT    NOT NULL CHECK (op IN ('add', 'void')),
  ref_id       TEXT,
  kind         TEXT    NOT NULL CHECK (kind IN ('expense', 'income')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  category     TEXT    NOT NULL,
  note         TEXT    NOT NULL DEFAULT '',
  occurred_at  TEXT    NOT NULL,
  client_ts    INTEGER NOT NULL,
  local_seq    INTEGER NOT NULL,
  server_ts    INTEGER NOT NULL,
  UNIQUE (device_id, local_seq)
);

CREATE INDEX IF NOT EXISTS idx_events_seq ON events(seq);
CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind);

-- 设备登记表：仅用于统计有多少台设备接入，非必需
CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL
);
