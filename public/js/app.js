import { store, appendEvent, reduceToTransactions } from './store.js';
import { syncNow, syncState, isConfigured, checkConnection } from './api.js';
import { checkUpdate, getVersionInfo, checkUpdateWithResult, openDownload } from './update.js';
import { canRecord, startRecord, stopRecord, parseToDraft, recordToDraft } from './voice.js';

const EXPENSE_CATS = ['餐饮', '食材', '水果', '零食', '日用', '交通', '居住', '通信', '医疗', '教育', '娱乐', '人情', '服饰', '其他'];
const INCOME_CATS = ['工资', '奖金', '理财', '兼职', '红包', '其他'];
const PALETTE = ['#c2604f', '#d18a5b', '#c9a227', '#6f9b7f', '#3f6f5f', '#5b8a9c', '#7b6fa3', '#a86f8e', '#8b8f95', '#b0a99b'];
const VIEW_TITLES = { home: '记一笔', records: '收支明细', stats: '统计报表', settings: '设置' };

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// 只在安卓 APK 原生壳里显示语音按钮；网页版和电脑端不显示
function isAndroidApp() {
  if (window.Capacitor && typeof window.Capacitor.getPlatform === 'function') {
    return window.Capacitor.getPlatform() === 'android';
  }
  // 兜底：Capacitor 全局对象尚未注入时用 UA 判断
  return /Android/i.test(navigator.userAgent);
}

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

/* ---------- 主题（浅色 / 深色 / 跟随系统） ---------- */
const THEMES = ['light', 'dark', 'auto'];
function getTheme() {
  let t = 'auto';
  try { t = localStorage.getItem('ledger.theme') || 'auto'; } catch (e) {}
  return THEMES.includes(t) ? t : 'auto';
}
function themeIsDark() {
  const t = getTheme();
  return t === 'dark' || (t === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}
function syncThemeColor() {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', themeIsDark() ? '#000000' : '#f2f2f7');
}
function applyTheme(mode) {
  const t = THEMES.includes(mode) ? mode : 'auto';
  try { localStorage.setItem('ledger.theme', t); } catch (e) {}
  document.documentElement.setAttribute('data-theme', t);
  syncThemeColor();
}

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

/* ---------- 语音记账 ---------- */
let voicePressTimer = null;
let voiceRecording = false;

function bindVoiceButton(btn) {
  const press = async (e) => {
    e.preventDefault();
    if (voiceRecording) return;
    try {
      await startRecord();
      voiceRecording = true;
      btn.classList.add('recording');
      btn.querySelector('.voice-label').textContent = '正在听…松手结束';
      toast('开始录音，说完松手');
    } catch (err) {
      const msg = String(err && err.message || err);
      if (/denied|permission|notallowed/i.test(msg)) {
        toast('麦克风权限被拒绝，请在系统设置里允许后重试');
      } else {
        toast('无法使用麦克风：' + msg);
      }
    }
  };
  const release = async (e) => {
    e.preventDefault();
    if (!voiceRecording) return;
    voiceRecording = false;
    btn.classList.remove('recording');
    btn.querySelector('.voice-label').textContent = '按住说话记账';
    toast('识别中…');
    try {
      const draft = await recordToDraft({ expense: EXPENSE_CATS, income: INCOME_CATS });
      showVoiceDraft(draft);
    } catch (err) {
      // 语音转文字没配好或服务失败 → 降级为手动输入一句话，解析逻辑照常
      showVoiceFallback(err.message);
    }
  };
  btn.addEventListener('pointerdown', press);
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
  btn.addEventListener('pointerleave', (e) => { if (voiceRecording) release(e); });
}

function closeVoiceModal() {
  const el = $('#voiceModal');
  if (el) el.remove();
}

function showVoiceModal(html) {
  closeVoiceModal();
  const overlay = document.createElement('div');
  overlay.id = 'voiceModal';
  overlay.className = 'modal-overlay';
  overlay.innerHTML = html;
  document.body.appendChild(overlay);
  return overlay;
}

/* 自建确认弹窗：替代浏览器原生 confirm，样式与其它弹层统一。
 * 返回 Promise<boolean>，点确定 resolve(true)，点取消/遮罩 resolve(false)。 */
function showConfirm({ title, message, confirmText = '确定', danger = false }) {
  return new Promise((resolve) => {
    const overlay = showVoiceModal(`
      <div class="modal-card confirm-card">
        <div class="confirm-icon ${danger ? 'danger' : ''}">${danger ? '!' : '?'}</div>
        <div class="modal-title">${esc(title)}</div>
        <div class="modal-sub">${esc(message)}</div>
        <div class="modal-actions">
          <button type="button" id="cfCancel" class="cancel-btn">取消</button>
          <button type="button" id="cfOk" class="primary-btn ${danger ? 'danger-solid' : ''}">${esc(confirmText)}</button>
        </div>
      </div>`);
    const done = (val) => { closeVoiceModal(); resolve(val); };
    overlay.querySelector('#cfCancel').onclick = () => done(false);
    overlay.querySelector('#cfOk').onclick = () => done(true);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) done(false); });
  });
}

function draftForm(draft) {
  const isIncome = draft.kind === 'income';
  const cats = isIncome ? INCOME_CATS : EXPENSE_CATS;
  const cat = cats.includes(draft.category) ? draft.category : cats[cats.length - 1];
  return `
    <div class="modal-card">
      <div class="modal-title">确认这笔账</div>
      <div class="modal-sub">${draft.source === 'ai' ? 'AI 已帮你识别，确认无误就保存' : '已从你的话里识别出以下信息'}</div>
      <div class="voice-heard">“${esc(draft.raw || draft.note)}”</div>
      <div class="kind-switch" style="margin-bottom:10px">
        <button type="button" data-vkind="expense" class="${!isIncome ? 'active' : ''}">支出</button>
        <button type="button" data-vkind="income" class="${isIncome ? 'active' : ''}">收入</button>
      </div>
      <div class="field-label">金额（元）</div>
      <input id="vAmount" class="input" type="number" inputmode="decimal" min="0" step="0.01" value="${(draft.amountCents / 100).toFixed(2)}">
      <div class="field-label">分类</div>
      <div class="cat-grid" id="vCats">
        ${cats.map((c) => `<button type="button" class="cat ${c === cat ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}
      </div>
      <div class="field-label">备注</div>
      <input id="vNote" class="input" type="text" maxlength="60" value="${esc(draft.note)}">
      <div class="form-row">
        <div><div class="field-label">日期</div><input id="vDate" class="input" type="date" value="${esc(draft.occurredAt)}"></div>
        <div><div class="field-label">记账人</div><select id="vMember" class="input">${memberList.map((m) => `<option value="${esc(m)}" ${m === (localStorage.getItem('ledger.member') || memberList[0]) ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></div>
      </div>
      <div class="modal-actions">
        <button type="button" id="vCancel" class="cancel-btn">取消</button>
        <button type="button" id="vSave" class="primary-btn">确认保存</button>
      </div>
    </div>`;
}

function showVoiceDraft(draft) {
  if (!draft.amountCents) {
    showVoiceFallback('没能听出金额，请手动输入');
    return;
  }
  const overlay = showVoiceModal(draftForm(draft));
  bindDraftForm(overlay, draft);
}

function showVoiceFallback(msg) {
  const overlay = showVoiceModal(`
    <div class="modal-card">
      <div class="modal-title">说一下这笔账</div>
      <div class="modal-sub">${esc(msg)}</div>
      <div class="voice-heard">例如：买菜花了12元 / 今天下馆子200元 / 发工资8000</div>
      <input id="vText" class="input" type="text" maxlength="80" placeholder="直接输入一句话">
      <div class="modal-actions">
        <button type="button" id="vCancel" class="cancel-btn">取消</button>
        <button type="button" id="vParse" class="primary-btn">识别并继续</button>
      </div>
    </div>`);
  overlay.querySelector('#vCancel').onclick = closeVoiceModal;
  overlay.querySelector('#vParse').onclick = async () => {
    const text = overlay.querySelector('#vText').value.trim();
    if (!text) { toast('请先输入一句话'); return; }
    const draft = await parseToDraft(text, { expense: EXPENSE_CATS, income: INCOME_CATS });
    showVoiceDraft(draft);
  };
  overlay.querySelector('#vText').focus();
}

function bindDraftForm(overlay, draft) {
  let kind = draft.kind;
  let cat = draft.category;
  overlay.querySelector('#vCancel').onclick = closeVoiceModal;

  overlay.querySelectorAll('[data-vkind]').forEach((b) => {
    b.onclick = () => {
      kind = b.dataset.vkind;
      const cats = kind === 'income' ? INCOME_CATS : EXPENSE_CATS;
      cat = cats[cats.length - 1];
      const grid = overlay.querySelector('#vCats');
      grid.innerHTML = cats.map((c) => `<button type="button" class="cat ${c === cat ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
      overlay.querySelectorAll('[data-vkind]').forEach((x) => x.classList.toggle('active', x === b));
      bindCatButtons();
    };
  });
  function bindCatButtons() {
    overlay.querySelectorAll('#vCats .cat').forEach((b) => {
      b.onclick = () => { cat = b.dataset.cat; overlay.querySelectorAll('#vCats .cat').forEach((x) => x.classList.toggle('active', x === b)); };
    });
  }
  bindCatButtons();

  overlay.querySelector('#vSave').onclick = async () => {
    const amount = Number(overlay.querySelector('#vAmount').value);
    if (!amount || amount <= 0) { toast('金额不对'); return; }
    const member = overlay.querySelector('#vMember').value;
    localStorage.setItem('ledger.member', member);
    await appendEvent({
      kind,
      amount,
      category: cat,
      note: overlay.querySelector('#vNote').value.trim(),
      occurredAt: overlay.querySelector('#vDate').value || todayStr(),
      memberId: member,
    });
    closeVoiceModal();
    toast('已保存这笔账');
    await loadData();
    render();
    if (isConfigured()) {
      const r = await syncNow();
      updateSyncChip(r);
      if (r.state === 'ok') { toast('已保存并同步'); await loadData(); render(); }
    }
  };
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
            <div class="tx-ops">
              <button class="edit-btn" data-edit="${esc(t.rootId || t.eventId)}">编辑</button>
              <button class="void-btn" data-void="${esc(t.rootId || t.eventId)}">作废</button>
            </div>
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
      const t = transactions.find((x) => (x.rootId || x.eventId) === b.dataset.void);
      if (!t) return;
      const ok = await showConfirm({
        title: '作废这笔账',
        message: `${t.occurredAt}　${t.category}　¥${money(t.amountCents)}\n\n作废不会删除原记录，只是不再计入统计。`,
        confirmText: '作废',
        danger: true,
      });
      if (!ok) return;
      await appendEvent({
        op: 'void', refId: t.rootId || t.eventId, kind: t.kind, amount: t.amountCents / 100,
        category: t.category, note: t.note, occurredAt: t.occurredAt, memberId: t.memberId,
      });
      toast('已作废');
      await loadData();
      render();
      if (isConfigured()) { await syncNow(); updateSyncChip(); }
    };
  });
  $$('[data-edit]').forEach((b) => {
    b.onclick = () => {
      const t = transactions.find((x) => (x.rootId || x.eventId) === b.dataset.edit);
      if (t) showEditForm(t);
    };
  });
}

/* ---------- 编辑账目：追加一个新版本事件，不改旧记录 ---------- */
function showEditForm(t) {
  const isIncome = t.kind === 'income';
  const cats = isIncome ? INCOME_CATS : EXPENSE_CATS;
  const cat = cats.includes(t.category) ? t.category : cats[cats.length - 1];
  const memberOpts = memberList.map((m) => `<option value="${esc(m)}" ${m === t.memberId ? 'selected' : ''}>${esc(m)}</option>`).join('');
  const overlay = showVoiceModal(`
    <div class="modal-card">
      <div class="modal-title">修改这笔账</div>
      <div class="modal-sub">改完会同步给家里其他人，以最后修改为准</div>
      <div class="kind-switch" style="margin-bottom:10px">
        <button type="button" data-e-kind="expense" class="${!isIncome ? 'active' : ''}">支出</button>
        <button type="button" data-e-kind="income" class="${isIncome ? 'active' : ''}">收入</button>
      </div>
      <div class="field-label">金额（元）</div>
      <input id="eAmount" class="input" type="number" inputmode="decimal" min="0" step="0.01" value="${(t.amountCents / 100).toFixed(2)}">
      <div class="field-label">分类</div>
      <div class="cat-grid" id="eCats">
        ${cats.map((c) => `<button type="button" class="cat ${c === cat ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}
      </div>
      <div class="field-label">备注</div>
      <input id="eNote" class="input" type="text" maxlength="60" value="${esc(t.note)}">
      <div class="form-row">
        <div><div class="field-label">日期</div><input id="eDate" class="input" type="date" value="${esc(t.occurredAt)}"></div>
        <div><div class="field-label">记账人</div><select id="eMember" class="input">${memberOpts}</select></div>
      </div>
      <div class="modal-actions">
        <button type="button" id="eCancel" class="cancel-btn">取消</button>
        <button type="button" id="eSave" class="primary-btn">保存修改</button>
      </div>
    </div>`);

  let kind = t.kind;
  let chosenCat = cat;
  overlay.querySelector('#eCancel').onclick = closeVoiceModal;
  overlay.querySelectorAll('[data-e-kind]').forEach((b) => {
    b.onclick = () => {
      kind = b.dataset.eKind;
      const list = kind === 'income' ? INCOME_CATS : EXPENSE_CATS;
      chosenCat = list[list.length - 1];
      const grid = overlay.querySelector('#eCats');
      grid.innerHTML = list.map((c) => `<button type="button" class="cat ${c === chosenCat ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
      overlay.querySelectorAll('[data-e-kind]').forEach((x) => x.classList.toggle('active', x === b));
      bindCats();
    };
  });
  function bindCats() {
    overlay.querySelectorAll('#eCats .cat').forEach((b) => {
      b.onclick = () => { chosenCat = b.dataset.cat; overlay.querySelectorAll('#eCats .cat').forEach((x) => x.classList.toggle('active', x === b)); };
    });
  }
  bindCats();

  overlay.querySelector('#eSave').onclick = async () => {
    const amount = Number(overlay.querySelector('#eAmount').value);
    if (!amount || amount <= 0) { toast('金额不对'); return; }
    const member = overlay.querySelector('#eMember').value;
    // 关键：refId 指向 rootId，形成新版本；旧版本仍留在日志里可追溯
    await appendEvent({
      op: 'add',
      refId: t.rootId || t.eventId,
      kind,
      amount,
      category: chosenCat,
      note: overlay.querySelector('#eNote').value.trim(),
      occurredAt: overlay.querySelector('#eDate').value || todayStr(),
      memberId: member,
    });
    closeVoiceModal();
    toast('已修改');
    await loadData();
    render();
    if (isConfigured()) {
      const r = await syncNow();
      updateSyncChip(r);
      if (r.state === 'ok') { toast('已修改并同步'); await loadData(); render(); }
    }
  };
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
      <h2 class="card-title">外观</h2>
      <div class="field-label" style="margin-top:0">主题模式</div>
      <div class="theme-switch" id="themeSwitch">
        <button type="button" data-theme="light" class="${getTheme() === 'light' ? 'active' : ''}">浅色</button>
        <button type="button" data-theme="dark" class="${getTheme() === 'dark' ? 'active' : ''}">深色</button>
        <button type="button" data-theme="auto" class="${getTheme() === 'auto' ? 'active' : ''}">跟随系统</button>
      </div>
      <div class="theme-hint">选择后会记住，下次打开自动应用。「跟随系统」会按手机或电脑的外观设置自动切换。</div>
    </section>

    <section class="card settings-group">
      <h2 class="card-title">数据管理</h2>
      <div class="info-box">建议每月导出一次 CSV 留底。即使云端出问题，本地数据也不会丢。</div>
      <div class="settings-actions">
        <button id="exportBtn2" class="ghost-btn">导出 CSV</button>
        <button id="exportJson" class="ghost-btn">导出完整事件 JSON</button>
        <button id="clearLocal" class="danger-btn">清空本机数据</button>
      </div>
    </section>

    <section class="card settings-group">
      <h2 class="card-title">版本信息</h2>
      <div class="info-box" id="versionBox">
        <div>当前版本：<b id="verCurrent">${esc(getVersionInfo().current)}</b></div>
        <div class="tiny" id="verPlatform">${esc(getVersionInfo().label)}</div>
        <div class="tiny" id="verResult" style="margin-top:6px">点击“检查更新”查看是否有新版本。</div>
      </div>
      <div class="settings-actions">
        <button id="checkUpdateBtn" class="ghost-btn">检查更新</button>
        <button id="verDownload" class="primary-btn" style="display:none;width:auto;margin:0;padding:10px 20px">立即下载</button>
      </div>
    </section>`;
}

function bindSettings() {
  $$('#themeSwitch button').forEach((b) => {
    b.onclick = () => {
      applyTheme(b.dataset.theme);
      $$('#themeSwitch button').forEach((x) => x.classList.toggle('active', x === b));
      toast('外观已切换');
    };
  });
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
    const ok = await showConfirm({
      title: '清空本机数据',
      message: '本机所有账目将被清除，此操作不可恢复。云端数据不受影响，重新同步可恢复。',
      confirmText: '确认清空',
      danger: true,
    });
    if (!ok) return;
    await store.clearEvents();
    await store.set('cursor', 0);
    toast('本机数据已清空');
    await loadData();
    render();
  };

  $('#checkUpdateBtn').onclick = async () => {
    const btn = $('#checkUpdateBtn');
    const result = $('#verResult');
    const dl = $('#verDownload');
    btn.disabled = true;
    result.textContent = '正在检查…';
    dl.style.display = 'none';
    const info = await checkUpdateWithResult();
    btn.disabled = false;
    $('#verCurrent').textContent = info.current || getVersionInfo().current;
    result.textContent = info.message;
    if (info.ok && info.hasUpdate && info.downloadUrl) {
      dl.style.display = 'inline-block';
      dl.onclick = () => openDownload(info.downloadUrl);
      toast('发现新版本');
    } else if (!info.ok) {
      toast('检查失败，请检查网络');
    } else {
      toast('已是最新版本');
    }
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

  // 底部语音条：只在安卓 App 的“记一笔”页显示
  const dock = $('#voiceDock');
  if (dock) dock.classList.toggle('show', view === 'home' && isAndroidApp() && canRecord());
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

  const dock = $('#voiceDock');
  if (dock && isAndroidApp() && canRecord()) bindVoiceButton(dock);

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

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => { if (getTheme() === 'auto') syncThemeColor(); };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js?v=20261210d').then((reg) => {
      if (reg) reg.update();
    }).catch(() => {});
  }

  checkUpdate();
}

init().catch((e) => toast('初始化失败：' + e.message));
