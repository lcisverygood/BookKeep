#!/usr/bin/env node
/**
 * 家庭账本月度备份（CloudBase 版）
 *
 * 干两件事：
 *   1) 调云函数 /api/pull 分页拉全量事件，导出为 JSON（含未化简的原始事件，可完整还原）
 *   2) 调云函数 /api/export.csv，导出可读的有效账目 CSV
 * 按 YYYY-MM 归档到 backups/ 目录。
 *
 * 用法：
 *   LEDGER_URL=https://xxx.app.tcloudbase.com LEDGER_CODE=你的访问码 node scripts/backup.mjs
 * 可写入 .env.local（不会提交到 git）。
 * 建议每月 1 日用 Windows 任务计划调用：`node C:\ledger-build\scripts\backup.mjs`
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const now = new Date();
const month = now.toISOString().slice(0, 7);
const day = now.toISOString().slice(0, 10);
const OUT_DIR = path.join(ROOT, 'backups', month);

const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const LEDGER_URL = (arg('--api') || process.env.LEDGER_URL || '').replace(/\/$/, '');
const LEDGER_CODE = arg('--code') || process.env.LEDGER_CODE || '';

function need(name, value) {
  if (!value) {
    console.error(`缺少环境变量 ${name}`);
    process.exitCode = 1;
    return false;
  }
  return true;
}

async function exportJson() {
  const all = [];
  let cursor = 0;
  for (let page = 0; page < 500; page++) {
    const res = await fetch(`${LEDGER_URL}/api/pull?since=${cursor}&limit=1000`, {
      headers: { 'X-Family-Code': LEDGER_CODE },
    });
    if (!res.ok) throw new Error(`拉取失败：${res.status} ${await res.text()}`);
    const data = await res.json();
    const events = data.events || [];
    all.push(...events);
    cursor = data.cursor ?? cursor;
    if (!data.hasMore || !events.length) break;
  }
  const payload = JSON.stringify({ exportedAt: now.toISOString(), count: all.length, events: all }, null, 2);
  const out = path.join(OUT_DIR, `ledger-events-${day}.json`);
  await writeFile(out, payload, 'utf8');
  console.log(`JSON 备份完成：${out} (${all.length} 条事件, ${(Buffer.byteLength(payload) / 1024).toFixed(1)} KB)`);
}

async function exportCsv() {
  const res = await fetch(`${LEDGER_URL}/api/export.csv`, { headers: { 'X-Family-Code': LEDGER_CODE } });
  if (!res.ok) throw new Error(`CSV 导出失败：${res.status} ${await res.text()}`);
  const text = await res.text();
  const out = path.join(OUT_DIR, `ledger-${day}.csv`);
  await writeFile(out, text, 'utf8');
  console.log(`CSV 备份完成：${out} (${(Buffer.byteLength(text) / 1024).toFixed(1)} KB)`);
}

async function main() {
  let ok = need('LEDGER_URL', LEDGER_URL) && need('LEDGER_CODE', LEDGER_CODE);
  if (!ok) process.exit(1);
  await mkdir(OUT_DIR, { recursive: true });
  try { await exportJson(); } catch (e) { console.error('JSON 备份失败：' + e.message); process.exitCode = 1; }
  try { await exportCsv(); } catch (e) { console.error('CSV 备份失败：' + e.message); process.exitCode = 1; }
}

main().catch((e) => { console.error(e); process.exit(1); });
