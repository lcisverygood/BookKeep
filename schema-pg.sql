-- 家庭账本 PostgreSQL 表结构（CloudBase PG 模式）
-- 只追加事件，不原地修改；两台手机同时记账不会互相覆盖。
-- 用 snake_case 列名（PostgREST 兼容最好），云函数里映射成前端的 camelCase。

CREATE TABLE IF NOT EXISTS events (
  seq           BIGSERIAL PRIMARY KEY,
  event_id      TEXT    NOT NULL UNIQUE,
  device_id     TEXT    NOT NULL,
  member_id     TEXT    NOT NULL,
  op            TEXT    NOT NULL CHECK (op IN ('add', 'void')),
  ref_id        TEXT,
  kind          TEXT    NOT NULL CHECK (kind IN ('expense', 'income')),
  amount_cents  BIGINT  NOT NULL CHECK (amount_cents >= 0),
  category      TEXT    NOT NULL,
  note          TEXT    NOT NULL DEFAULT '',
  occurred_at   TEXT    NOT NULL,
  client_ts     BIGINT  NOT NULL,
  local_seq     BIGINT  NOT NULL,
  server_ts     BIGINT  NOT NULL,
  UNIQUE (device_id, local_seq)
);

CREATE INDEX IF NOT EXISTS idx_events_seq ON events(seq);
CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind);

CREATE TABLE IF NOT EXISTS devices (
  device_id   TEXT PRIMARY KEY,
  member_id   TEXT    NOT NULL,
  first_seen  BIGINT  NOT NULL,
  last_seen   BIGINT  NOT NULL
);
