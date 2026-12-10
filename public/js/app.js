import { store, appendEvent, reduceToTransactions } from './store.js';
import { syncNow, syncState, isConfigured, checkConnection } from './api.js';
import { checkUpdate } from './update.js';

const EXPENSE_CATS = ['餐饮', '日用', '交通', '居住', '医疗', '教育', '娱乐', '人情', '服饰', '其他'];
const INCOME_CATS = ['工资', '奖金', '理财', '兼职', '红包', '其他'];
const PALETTE = ['#c2604f', '#d18a5b', '#c9a227', '#6f9b7f', '#3f6f5f', '#5b8a9c', '#7b6fa3', '#a86f8e', '#8b8f95', '#b0a99b'];
const VIEW_TITLES = { home: '记一笔', records: '收支明细', stats: '统计报表', settings: '设置' };

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let view = 'home';
let formKind = 'expense';
let formCat = '餐饮';
let transactions = [];
let memberList = ['爸爸', '妈妈'];
let filterMonth = '';
let filterMember = '';
let filterKind = '';
let toastTimer = null;

/* ---------- 工具 ---------- */
const money = (cents) => (Number(cents) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const monthKey = (date) => String(date).slice(0, 7);
const todayStr = () => new Date().toISOString().slice(0, 10);
const sumKind = (arr, kind) => arr.filter((t) => t.kind === kind).reduce((a, t) => a + t.amountCents, 0);

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2300);
}

function updateSyncChip(r = syncState()) {
  const chip = $('#syncBtn');
  chip.dataset.state = r.state || 'idle';
  $('#syncText').textContent = r.message || (isConfigured() ? '待同步' : '本机模式');
}

async function loadData() {
  transactions = reduceToTransactions(await store.allEvents());
}

async function loadMembers() {
  const saved = await store.get('members');
  memberList = Array.isArray(saved) && saved.length
    ? saved
    : (localStorage.getItem('ledger.members') || '爸爸,妈妈').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
}

/* ---------- 记一笔 ---------- */
function renderHome() {
  const today = todayStr();
  const thisMonth = monthKey(today);
  const dayTxs = transactions.filter((t) => t.occurredAt === today);
  const monthTxs = transactions.filter((t) => monthKey(t.occurredAt) === thisMonth);
  const recent = transactions.slice(0, 5);
  const cats = formKind === 'expense' ? EXPENSE_CATS : INCOME_CATS;
  const currentMember = (localStorage.getItem('ledger.member') || memberList[0] || '未指定');

  return `
    <div class="entry-layout">
      <section class="card">
        <div class="kind-switch">
          <button data-kind="expense" class="${formKind === 'expense' ? 'active' : ''}">支出</button>
          <button data-kind="income" class="${formKind === 'income' ? 'active' : ''}">收入</button>
        </div>
        <div class="amount-wrap">
          <input id="amount" class="amount-input" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" autocomplete="off">
          <div class="amount-unit">元</div>
        </div>
        <div class="field-label">分类</div>
        <div class="cat-grid" id="catGrid">
          ${cats.map((c) => `<button class="cat ${formCat === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}
        </div>
        <div class="field-label">备注（可留空）</div>
        <input id="note" class="input" type="text" maxlength="60" placeholder="例如：菜市场买菜">
        <div class="form-row">
          <div>
            <div class="field-label">日期</div>
            <input id="occurredAt" class="input" type="date" value="${today}">
          </div>
          <div>
            <div class="field-label">记账人</div>
            <select id="formMember" class="input">
              ${memberList.map((m) => `<option value="${esc(m)}" ${m === currentMember ? 'selected' : ''}>${esc(m)}</option>`).join('')}
            </select>
          </div>
        </div>
        <button id="saveBtn" class="primary-btn">保存这笔账</button>
      </section>

      <div>
        <section class="card">
          <div class="stat-row">
            <div class="stat-box"><div class="stat-label">今日支出</div><div class="stat-value expense">¥${money(sumKind(dayTxs, 'expense'))}</div></div>
            <div class="stat-box"><div class="stat-label">本月支出</div><div class="stat-value expense">¥${money(sumKind(monthTxs, 'expense'))}</div></div>
            <div class="stat-box"><div class="stat-label">本月收入</div><div class="stat-value income">¥${money(sumKind(monthTxs, 'income'))}</div></div>
            <div class="stat-box"><div class="stat-label">本月结余</div><div class="stat-value">¥${money(sumKind(monthTxs, 'income') - sumKind(monthTxs, 'expense'))}</div></div>
          </div>
        </section>
        <section class="card">
          <h2 class="card-title">最近记录<span class="card-sub">两台手机的记录都会出现在这里</span></h2>
          ${recent.length ? recent.map((t) => `
            <div class="recent-item">
              <div class="recent-cat">${esc(t.category.slice(0, 2))}</div>
              <div class="recent-main">
                <div class="recent-note">${esc(t.note || t.category)}</div>
                <div class="recent-meta">${esc(t.occurredAt)} · ${esc(t.memberId)}</div>
              </div>
              <div class="recent-amount ${t.kind}">${t.kind === 'income' ? '+' : '−'}¥${money(t.amountCents)}</div>
            </div>`).join('') : '<div class="empty">还没有账目，先记第一笔吧</div>'}
        </section>
      </div>
    </div>`;
}

function bindHome() {
  $$('.kind-switch button').forEach((b) => {
    b.onclick = () => {
      formKind = b.dataset.kind;
      formCat = formKind === 'expense' ? EXPENSE_CATS[0] : INCOME_CATS[0];
      render();
    };
  });
  $$('#catGrid .cat').forEach((b) => {
    b.onclick = () => {
      formCat = b.dataset.cat;
      $$('#catGrid .cat').forEach((x) => x.classList.toggle('active', x === b));
    };
  });
  $('#saveBtn').onclick = async () => {
    const amount = Number($('#amount').value);
    if (!amount || amount <= 0) { toast('请先填写金额'); $('#amount').focus(); return; }
    const member = $('#formMember').value;
    localStorage.setItem('ledger.member', member);
    await appendEvent({
      kind: formKind,
      amount,
      category: formCat,
      note: $('#note').value.trim(),
      occurredAt: $('#occurredAt').value || todayStr(),
      memberId: member,
    });
    toast('已保存到本机');
    await loadData();
    render();
    if (isConfigured()) {
      const r = await syncNow();
      updateSyncChip(r);
      if (r.state === 'ok') { toast('已保存并同步'); await loadData(); render(); }
    }
  };
}

/* ---------- 明细 ---------- */
function renderRecords() {
  let list = transactions;
  if (filterMonth) list = list.filter((t) => monthKey(t.occurredAt) === filterMonth);
  if (filterMember) list = list.filter((t) => t.memberId === filterMember);
  if (filterKind) list = list.filter((t) => t.kind === filterKind);

  const months = Array.from(new Set(transactions.map((t) => monthKey(t.occurredAt)))).sort().reverse();
  const people = Array.from(new Set(transactions.map((t) => t.memberId)));
  const groups = [];
  for (const t of list) {
    let g = groups.find((x) => x.date === t.occurredAt);
    if (!g) { g = { date: t.occurredAt, items: [] }; groups.push(g); }
    g.items.push(t);
  }

  return `
    <section class="card">
      <h2 class="card-title">收支明细<span class="card-sub">共 ${list.length} 笔</span></h2>
      <div class="filters">
        <select id="fMonth" class="input">
          <option value="">全部月份</option>
          ${months.map((m) => `<option value="${m}" ${filterMonth === m ? 'selected' : ''}>${m}</option>`).join('')}
        </select>
        <select id="fMember" class="input">
          <option value="">所有人</option>
          ${people.map((m) => `<option value="${esc(m)}" ${filterMember === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
        </select>
        <select id="fKind" class="input">
          <option value="">全部类型</option>
          <option value="expense" ${filterKind === 'expense' ? 'selected' : ''}>仅支出</option>
          <option value="income" ${filterKind === 'income' ? 'selected' : ''}>仅收入</option>
        </select>
      </div>
      ${groups.length ? groups.map((g) => {
        const out = sumKind(g.items, 'expense');
        const inc = sumKind(g.items, 'income');
        return `<div class="day-group">
          <div class="day-head"><span>${esc(g.date)}</span><span>支出 ¥${money(out)}　收入 ¥${money(inc)}</span></div>
          ${g.items.map((t) => `<div class="tx-row">
            <div class="tx-cat ${t.kind}">${esc(t.category.slice(0, 2))}</div>
            <div class="tx-main">
              <div class="tx-note">${esc(t.note || t.category)}</div>
              <div class="tx-meta">${esc(t.memberId)} · ${esc(t.category)}</div>
            </div>
            <div class="tx-amount ${t.kind}">${t.kind === 'income' ? '+' : '−'}¥${money(t.amountCents)}</div>
            <button class="void-btn" data-void="${esc(t.eventId)}">作废</button>
          </div>`).join('')}
        </div>`;
      }).join('') : '<div class="empty">这个筛选条件下没有账目</div>'}
    </section>`;
}

function bindRecords() {
  $('#fMonth').onchange = (e) => { filterMonth = e.target.value; render(); };
  $('#fMember').onchange = (e) => { filterMember = e.target.value; render(); };
  $('#fKind').onchange = (e) => { filterKind = e.target.value; render(); };
  $$('[data-void]').forEach((b) => {
    b.onclick = async () => {
      const t = transactions.find((x) => x.eventId === b.dataset.void);
      if (!t) return;
      if (!confirm(`确定作废这笔账吗？\n${t.occurredAt} ${t.category} ¥${money(t.amountCents)}\n\n作废不会删除原记录，只是不再计入统计。`)) return;
      await appendEvent({
        op: 'void', refId: t.eventId, kind: t.kind, amount: t.amountCents / 100,
        category: t.category, note: t.note, occurredAt: t.occurredAt, memberId: t.memberId,
      });
      toast('已作废');
      await loadData();
      render();
      if (isConfigured()) { await syncNow(); updateSyncChip(); }
    };
  });
}

/* ---------- 统计 ---------- */
function renderStats() {
  const month = filterMonth || monthKey(todayStr());
  const monthTxs = transactions.filter((t) => monthKey(t.occurredAt) === month);
  const expense = sumKind(monthTxs, 'expense');
  const income = sumKind(monthTxs, 'income');
  const months = Array.from(new Set(transactions.map((t) => monthKey(t.occurredAt)))).sort().reverse();

  const catTotals = new Map();
  for (const t of monthTxs) if (t.kind === 'expense') catTotals.set(t.category, (catTotals.get(t.category) || 0) + t.amountCents);
  const cats = Array.from(catTotals.entries()).sort((a, b) => b[1] - a[1]);
  let acc = 0;
  const stops = cats.map(([name, val], i) => {
    const start = acc;
    acc += expense ? (val / expense) * 100 : 0;
    return `${PALETTE[i % PALETTE.length]} ${start.toFixed(2)}% ${acc.toFixed(2)}%`;
  }).join(', ');
  const donutBg = cats.length ? `conic-gradient(${stops})` : '#f2efe8';

  const allMonths = Array.from(new Set(transactions.map((t) => monthKey(t.occurredAt)))).sort().slice(-6);
  const trend = allMonths.map((m) => {
    const arr = transactions.filter((t) => monthKey(t.occurredAt) === m);
    return { m, inc: sumKind(arr, 'income'), out: sumKind(arr, 'expense') };
  });
  const maxTrend = Math.max(1, ...trend.flatMap((t) => [t.inc, t.out]));

  const people = Array.from(new Set(monthTxs.map((t) => t.memberId)));
  const memberTotals = people.map((name) => ({
    name,
    value: sumKind(monthTxs.filter((t) => t.memberId === name), 'expense'),
  }));
  const maxMember = Math.max(1, ...memberTotals.map((m) => m.value));

  return `
    <section class="card" style="margin-bottom:16px">
      <div class="spread">
        <div class="row">
          <span class="tiny">统计月份</span>
          <select id="statMonth" class="input" style="width:auto;padding:7px 10px">
            ${Array.from(new Set([month, ...months])).map((m) => `<option value="${m}" ${month === m ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
        </div>
        <button id="exportBtn" class="ghost-btn">导出 CSV</button>
      </div>
    </section>

    <div class="summary-cards">
      <div class="summary-card"><div class="label">本月支出</div><div class="value expense">¥${money(expense)}</div><div class="foot">${monthTxs.filter((t) => t.kind === 'expense').length} 笔支出</div></div>
      <div class="summary-card"><div class="label">本月收入</div><div class="value income">¥${money(income)}</div><div class="foot">${monthTxs.filter((t) => t.kind === 'income').length} 笔收入</div></div>
      <div class="summary-card"><div class="label">本月结余</div><div class="value">¥${money(income - expense)}</div><div class="foot">收入 − 支出</div></div>
    </div>

    <div class="grid-2">
      <section class="card">
        <h2 class="card-title">支出分类占比</h2>
        <div class="donut-wrap">
          <div class="donut" style="background:${donutBg}">
            <div class="donut-center"><div>合计<br><b style="font-size:14px;color:var(--ink)">¥${money(expense)}</b></div></div>
          </div>
          <div class="legend">
            ${cats.length ? cats.map(([name, val], i) => `<div class="legend-row">
              <span class="legend-swatch" style="background:${PALETTE[i % PALETTE.length]}"></span>
              <span class="legend-name">${esc(name)}</span>
              <span class="legend-val">¥${money(val)} · ${expense ? Math.round(val / expense * 100) : 0}%</span>
            </div>`).join('') : '<div class="empty">本月还没有支出</div>'}
          </div>
        </div>
      </section>

      <section class="card">
        <h2 class="card-title">近几个月收支趋势</h2>
        ${trend.length ? `<div class="bars">
          ${trend.map((t) => `<div class="bar-col">
            <div class="bar-pair">
              <div class="bar in" style="height:${Math.max(2, t.inc / maxTrend * 116)}px" title="${t.m} 收入 ¥${money(t.inc)}"></div>
              <div class="bar out" style="height:${Math.max(2, t.out / maxTrend * 116)}px" title="${t.m} 支出 ¥${money(t.out)}"></div>
            </div>
            <div class="bar-label">${t.m.slice(2)}</div>
          </div>`).join('')}
        </div>
        <div class="bar-legend"><span><i style="background:var(--income)"></i>收入</span><span><i style="background:var(--expense)"></i>支出</span></div>` : '<div class="empty">还没有足够数据</div>'}
      </section>
    </div>

    <section class="card" style="margin-top:16px">
      <h2 class="card-title">谁记的账（本月支出）</h2>
      ${memberTotals.length ? memberTotals.map((m, i) => `<div class="member-row">
        <div class="member-name">${esc(m.name)}</div>
        <div class="member-track"><div class="member-fill" style="width:${m.value / maxMember * 100}%;background:${PALETTE[(i + 2) % PALETTE.length]}"></div></div>
        <div class="member-val">¥${money(m.value)}</div>
      </div>`).join('') : '<div class="empty">本月还没有支出</div>'}
    </section>`;
}

function bindStats() {
  $('#statMonth').onchange = (e) => { filterMonth = e.target.value; render(); };
  $('#exportBtn').onclick = exportCsv;
}

function exportCsv() {
  const cell = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [['日期', '成员', '类型', '分类', '金额(元)', '备注', '事件ID']];
  for (const t of [...transactions].reverse()) {
    rows.push([t.occurredAt, t.memberId, t.kind === 'income' ? '收入' : '支出', t.category, (t.amountCents / 100).toFixed(2), t.note, t.eventId].map(cell).join(','));
  }
  const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `家庭账本-${todayStr()}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('CSV 已导出');
}

/* ---------- 设置 ---------- */
function renderSettings() {
  const s = syncState();
  const configured = isConfigured();
  return `
    <section class="card settings-group">
      <h2 class="card-title">连接设置</h2>
      <div class="info-box">
        ${configured
          ? `已连接云端账本${location.protocol === 'file:' ? '（设置中填写的地址）' : ''}。<br>手机和电脑打开同一个网址即可自动同步，无需填写任何配置。`
          : `当前是<b>本机模式</b>：账目只存在这台设备。`}
      </div>
      <div class="field-label">记账人列表（用逗号分隔）</div>
      <input id="setMembers" class="input" placeholder="爸爸,妈妈" value="${esc(localStorage.getItem('ledger.members') || '爸爸,妈妈')}">
      <div class="settings-actions">
        <button id="saveSettings" class="primary-btn" style="width:auto;margin:0;padding:10px 20px">保存设置</button>
        <button id="testConn" class="ghost-btn">测试连接</button>
        <button id="syncNowBtn" class="ghost-btn">立即同步</button>
      </div>
      <div class="tiny" style="margin-top:12px">同步状态：${esc(s.message || '未连接')} · 本地共 ${transactions.length} 笔有效账目</div>
    </section>

    <section class="card settings-group">
      <h2 class="card-title">数据管理</h2>
      <div class="info-box">建议每月导出一次 CSV 留底。即使云端出问题，本地数据也不会丢。</div>
      <div class="settings-actions">
        <button id="exportBtn2" class="ghost-btn">导出 CSV</button>
        <button id="exportJson" class="ghost-btn">导出完整事件 JSON</button>
        <button id="clearLocal" class="danger-btn">清空本机数据</button>
      </div>
    </section>`;
}

function bindSettings() {
  $('#saveSettings').onclick = async () => {
    const membersRaw = $('#setMembers').value.trim() || '爸爸,妈妈';
    localStorage.setItem('ledger.members', membersRaw);
    await store.set('members', membersRaw.split(/[,，]/).map((s) => s.trim()).filter(Boolean));
    await loadMembers();
    toast('设置已保存');
    render();
    updateSyncChip({ state: 'idle', message: isConfigured() ? '待同步' : '本机模式' });
  };
  $('#testConn').onclick = async () => {
    toast((await checkConnection()) ? '连接成功' : '连接失败，请检查网络后重试');
  };
  $('#syncNowBtn').onclick = async () => {
    const r = await syncNow();
    updateSyncChip(r);
    toast(r.message);
    await loadData();
    render();
  };
  $('#exportBtn2').onclick = exportCsv;
  $('#exportJson').onclick = async () => {
    const all = await store.allEvents();
    const blob = new Blob([JSON.stringify(all, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `家庭账本-事件-${todayStr()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('已导出');
  };
  $('#clearLocal').onclick = async () => {
    if (!confirm('清空本机所有账目？此操作不可恢复，云端数据不受影响。')) return;
    await store.clearEvents();
    await store.set('cursor', 0);
    toast('本机数据已清空');
    await loadData();
    render();
  };
}

/* ---------- 框架 ---------- */
function render() {
  content.innerHTML = { home: renderHome, records: renderRecords, stats: renderStats, settings: renderSettings }[view]();
  $('#pageTitle').textContent = VIEW_TITLES[view];
  $$('.nav-item, .tab').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'home') bindHome();
  else if (view === 'records') bindRecords();
  else if (view === 'stats') bindStats();
  else if (view === 'settings') bindSettings();
}

async function refreshFromCloud() {
  if (!isConfigured()) return;
  const r = await syncNow();
  updateSyncChip(r);
  if (r.state === 'ok') await loadData();
}

async function init() {
  await loadMembers();
  await loadData();
  render();

  $$('.nav-item, .tab').forEach((b) => {
    b.onclick = () => { view = b.dataset.view; render(); };
  });

  const topSel = $('#memberSelect');
  const currentMember = localStorage.getItem('ledger.member') || memberList[0];
  topSel.innerHTML = memberList.map((m) => `<option value="${esc(m)}" ${m === currentMember ? 'selected' : ''}>${esc(m)}</option>`).join('');
  topSel.onchange = () => {
    localStorage.setItem('ledger.member', topSel.value);
    toast('已切换为 ' + topSel.value);
    if (view === 'home') render();
  };

  $('#syncBtn').onclick = async () => {
    if (!isConfigured()) { view = 'settings'; render(); return; }
    await refreshFromCloud();
    render();
    toast(syncState().message);
  };

  updateSyncChip({ state: 'idle', message: isConfigured() ? '待同步' : '本机模式' });
  await refreshFromCloud();
  render();

  if (isConfigured()) {
    setInterval(async () => {
      const before = transactions.length;
      await refreshFromCloud();
      if (transactions.length !== before) render();
    }, 60000);
    document.addEventListener('visibilitychange', async () => {
      if (!document.hidden) {
        const before = transactions.length;
        await refreshFromCloud();
        if (transactions.length !== before) render();
      }
    });
  }

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  checkUpdate();
}

init().catch((e) => toast('初始化失败：' + e.message));
