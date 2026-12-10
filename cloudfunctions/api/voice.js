/**
 * 语音记账云函数逻辑
 * - speechToText: 调腾讯云 ASR 一句话识别（需 TENCENT_SECRET_ID / TENCENT_SECRET_KEY / TENCENT_APPID）
 * - parseText:    文字 → 结构化草稿（本地规则优先，配了 LLM 再 AI 兜底）
 */
'use strict';

const crypto = require('node:crypto');

/* ---------------- 通用：腾讯云 TC3 签名 ---------------- */
function sha256(msg) { return crypto.createHash('sha256').update(msg).digest('hex'); }
function hmac(key, msg) { return crypto.createHmac('sha256', key).update(msg).digest(); }

function tc3Authorization({ secretId, secretKey, service, host, payload, action, version, region, timestamp }) {
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const contentType = 'application/json; charset=utf-8';
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\n`;
  const signedHeaders = 'content-type;host';
  const canonicalRequest = [
    'POST', '/', '', canonicalHeaders, signedHeaders, sha256(payload),
  ].join('\n');
  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = ['TC3-HMAC-SHA256', timestamp, credentialScope, sha256(canonicalRequest)].join('\n');
  const kDate = hmac('TC3' + secretKey, date);
  const kService = hmac(kDate, service);
  const kSigning = hmac(kService, 'tc3_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  return `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

function asrConfigured() {
  return !!(process.env.TENCENT_SECRET_ID && process.env.TENCENT_SECRET_KEY && process.env.TENCENT_APPID);
}

/**
 * 语音转文字。audioBase64 为音频二进制的 base64，mime 用于推断 VoiceFormat。
 * 腾讯云一句话识别支持 wav/mp3/m4a/webm(opus 需转) 等，前端优先录 webm/opus；
 * 目前服务端按 mp3/wav 直传，若前端录的是 webm，请先转码或改前端录音格式。
 */
async function speechToText({ audioBase64, mime }) {
  if (!asrConfigured()) {
    const err = new Error('语音识别未配置：请在云函数环境变量里设置 TENCENT_SECRET_ID / TENCENT_SECRET_KEY / TENCENT_APPID');
    err.code = 'ASR_NOT_CONFIGURED';
    throw err;
  }
  const secretId = process.env.TENCENT_SECRET_ID;
  const secretKey = process.env.TENCENT_SECRET_KEY;
  const appid = Number(process.env.TENCENT_APPID);
  const service = 'asr';
  const host = 'asr.tencentcloudapi.com';
  const action = 'SentenceRecognition';
  const version = '2019-06-14';
  const region = process.env.TENCENT_REGION || 'ap-shanghai';
  const timestamp = Math.floor(Date.now() / 1000);

  // 新版一句话识别的 VoiceFormat 是字符串（wav/mp3/m4a/ogg-opus/speex/silk/amr），
  // 不是老接口的数字枚举。前端已把 webm/opus 解码重采样成 16k wav，这里按 mime 映射。
  const m = String(mime || '').toLowerCase();
  let voiceFormat = 'wav';
  if (/mp3/.test(m)) voiceFormat = 'mp3';
  else if (/m4a|aac/.test(m)) voiceFormat = 'm4a';
  else if (/ogg/.test(m)) voiceFormat = 'ogg-opus';
  else if (/speex/.test(m)) voiceFormat = 'speex';
  else if (/silk/.test(m)) voiceFormat = 'silk';
  else if (/amr/.test(m)) voiceFormat = 'amr';

  const data = String(audioBase64 || '');
  const params = {
    EngSerViceType: process.env.ASR_ENGINE || '16k_zh',
    SourceType: 1,
    VoiceFormat: voiceFormat,
    Data: data,
    DataLen: Buffer.from(data, 'base64').length,
    ConvertNumMode: 1, // "十二块" 直接输出成 "12块"，规则解析更稳
  };
  const payload = JSON.stringify(params);
  const authorization = tc3Authorization({ secretId, secretKey, service, host, payload, action, version, region, timestamp });

  const res = await fetch(`https://${host}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Host: host,
      Authorization: authorization,
      'X-TC-Action': action,
      'X-TC-Version': version,
      'X-TC-Timestamp': String(timestamp),
      'X-TC-Region': region,
    },
    body: payload,
  });
  const json = await res.json().catch(() => ({}));
  if (json.Response && json.Response.Error) {
    const e = new Error(json.Response.Error.Message || '语音识别失败');
    e.code = json.Response.Error.Code;
    throw e;
  }
  const text = (json.Response && json.Response.Result) || '';
  return String(text).trim();
}

/* ---------------- 本地规则解析（与前端 voice-parse.js 保持一致） ---------------- */
const CATEGORY_RULES = [
  ['食材', ['买菜', '菜市场', '买肉', '买鱼', '买虾', '买海鲜', '买牛肉', '买猪肉', '买鸡肉', '蔬菜', '生鲜', '买鸡蛋', '买豆腐', '买排骨', '采购食材', '做饭买']],
  ['水果', ['水果', '买苹果', '买香蕉', '买橘子', '买橙子', '买西瓜', '买葡萄', '买草莓']],
  ['零食', ['零食', '薯片', '饮料', '奶茶', '可乐', '买糖', '买饼干', '买瓜子']],
  ['餐饮', ['下馆子', '吃饭', '聚餐', '外卖', '饭店', '餐厅', '火锅', '烧烤', '早餐', '午餐', '晚餐', '点菜']],
  ['交通', ['打车', '滴滴', '出租', '公交', '地铁', '加油', '停车', '车票', '高铁', '火车票', '飞机票', '过路费']],
  ['居住', ['房租', '水电', '水费', '电费', '燃气', '物业', '供暖', '维修']],
  ['通信', ['话费', '手机费', '宽带', '充话费', '网费']],
  ['医疗', ['看病', '医院', '买药', '药店', '挂号', '体检', '牙科']],
  ['教育', ['学费', '书本', '补课', '培训', '报名费', '买书', '课程']],
  ['娱乐', ['电影', 'KTV', '唱歌', '游戏', '旅游', '门票', '健身']],
  ['人情', ['红包', '礼金', '随礼', '份子钱', '送礼', '人情']],
  ['服饰', ['买衣服', '买鞋', '服装', '买裤子', '买裙子', '买外套']],
  ['日用', ['日用品', '纸巾', '洗衣液', '牙膏', '超市', '清洁']],
];
const INCOME_RULES = [
  ['工资', ['工资', '发薪', '月薪', '薪水']],
  ['奖金', ['奖金', '年终奖', '绩效']],
  ['理财', ['理财', '基金', '股票', '利息', '收益']],
  ['兼职', ['兼职', '外快', '接单']],
  ['红包', ['收红包', '收到红包', '抢红包']],
];
const INCOME_HINT = ['工资', '奖金', '到账', '收入', '报销', '退回', '赚了', '收了', '收回', '理财收益'];

function cnNumberToInt(s) {
  const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units = { 十: 10, 百: 100, 千: 1000 };
  let total = 0, section = 0, number = 0;
  for (const ch of s) {
    if (ch in digits) number = digits[ch];
    else if (ch in units) { section += (number || 1) * units[ch]; number = 0; }
    else if (ch === '万') { total += (section + number) * 10000; section = 0; number = 0; }
    else return null;
  }
  return total + section + number;
}

function extractAmount(text) {
  const t = String(text || '').replace(/[,，]/g, '');
  const arabic = t.match(/(\d+(?:\.\d+)?)\s*(?:元|块|块钱|元钱|RMB|人民币)?/);
  const hasMoneyUnit = /(元|块|钱|工资|奖金|红包)/.test(t);
  const hasVerb = /(花|买|充|付|交|缴|收|发|赚)/.test(t);
  if (arabic && (hasMoneyUnit || hasVerb)) {
    const n = Number(arabic[1]);
    if (Number.isFinite(n) && n > 0 && n < 1e9) return Math.round(n * 100) / 100;
  }
  const cn = t.match(/([零〇一二两三四五六七八九十百千万]+)\s*(?:元|块|块钱|元钱)?/);
  if (cn) {
    const n = cnNumberToInt(cn[1]);
    if (n && n > 0 && n < 1e9) return n;
  }
  return null;
}

// 允许关键词中间夹量词/修饰字：买了「一条」鱼 → 命中"买鱼"（与前端 voice-parse.js 一致）
const QUANTIFIER_FILLER = /^[一二两三四五六七八九十百千万0-9个只条斤块份些袋盒把件瓶包辆台次趟杯根颗头匹双对群束捆桶盆碗勺本册幅张片只支笔]$/;
function keywordMatch(text, word) {
  if (text.includes(word)) return true;
  if (word.length < 2) return false;
  const a = word[0], rest = word.slice(1);
  const re = new RegExp(`${a}([^\\d元块钱]{1,3})${rest}`);
  const m = text.match(re);
  if (!m) return false;
  return [...m[1]].every((ch) => QUANTIFIER_FILLER.test(ch) || '的了些'.includes(ch));
}

function localParse(text) {
  const raw = String(text || '').trim();
  const kind = INCOME_HINT.some((w) => raw.includes(w)) ? 'income' : 'expense';
  const rules = kind === 'income' ? INCOME_RULES : CATEGORY_RULES;
  let category = kind === 'income' ? '工资' : '其他';
  let hit = '';
  for (const [cat, words] of rules) {
    let found = false;
    for (const w of words) if (keywordMatch(raw, w)) { hit = w; found = true; break; }
    if (found) { category = cat; break; }
  }
  const amount = extractAmount(raw);
  const now = new Date();
  const day = (n) => { const d = new Date(now); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };
  const occurredAt = /前天/.test(raw) ? day(2) : /昨天/.test(raw) ? day(1) : day(0);
  let confidence = 0.2;
  if (amount) confidence += 0.45;
  if (hit) confidence += 0.35;
  if (amount && hit) confidence = Math.max(confidence, 0.9);
  return {
    kind,
    category,
    amountCents: amount ? Math.round(amount * 100) : 0,
    note: hit || raw.slice(0, 60),
    occurredAt,
    confidence: Math.round(confidence * 100) / 100,
    matched: hit,
    raw,
    source: 'rule',
  };
}

/* ---------------- AI 兜底（OpenAI 兼容接口，可选） ---------------- */
async function aiParse(text, expenseCats, incomeCats) {
  const url = process.env.LLM_API_URL;
  const key = process.env.LLM_API_KEY;
  const model = process.env.LLM_MODEL || 'deepseek-chat';
  if (!url || !key) return null;
  const system = `你是记账助手。把用户一句话解析成 JSON，字段：kind(expense|income)、amountCents(整数分)、category、note、occurredAt(YYYY-MM-DD)。
支出分类只能从这些里选：${(expenseCats || []).join('/')}。
收入分类只能从这些里选：${(incomeCats || []).join('/')}。
只输出 JSON，不要解释。今天日期按服务器所在时区计算即可，若用户没提日期就用今天。`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: text }],
      temperature: 0,
      response_format: { type: 'json_object' },
    }),
  });
  const json = await res.json().catch(() => ({}));
  const content = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
  if (!content) return null;
  try { return JSON.parse(content); } catch { return null; }
}

async function parseText({ text, expenseCats, incomeCats }) {
  const local = localParse(text);
  if (local.amountCents > 0 && local.confidence >= 0.75) return { ok: true, result: local };
  const ai = await aiParse(text, expenseCats, incomeCats).catch(() => null);
  if (ai && Number(ai.amountCents) > 0) {
    return {
      ok: true,
      result: {
        kind: ai.kind === 'income' ? 'income' : 'expense',
        category: String(ai.category || '其他'),
        amountCents: Math.round(Number(ai.amountCents)),
        note: String(ai.note || '').slice(0, 60),
        occurredAt: /^\d{4}-\d{2}-\d{2}$/.test(ai.occurredAt) ? ai.occurredAt : local.occurredAt,
        confidence: 0.9,
        matched: '',
        raw: text,
        source: 'ai',
      },
    };
  }
  return { ok: true, result: local };
}

module.exports = { speechToText, parseText, asrConfigured };
