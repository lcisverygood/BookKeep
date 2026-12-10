/**
 * 语音记账文字解析（本地规则引擎，零成本、离线可用）
 *
 * 输入一句口语，例如：
 *   "我刚刚买菜花了12元"      → 支出 / 食材 / 12 / 买菜 / 今天
 *   "今天下馆子花了200元"    → 支出 / 餐饮 / 200 / 下馆子 / 今天
 *   "昨天打车十五块"          → 支出 / 交通 / 15 / 打车 / 昨天
 *   "发工资八千"              → 收入 / 工资 / 8000 / 工资 / 今天
 *
 * 输出 confidence 低于阈值时，前端会再调用云端 AI 兜底。
 */

export const EXPENSE_CATS = ['餐饮', '食材', '水果', '零食', '日用', '交通', '居住', '通信', '医疗', '教育', '娱乐', '人情', '服饰', '其他'];
export const INCOME_CATS = ['工资', '奖金', '理财', '兼职', '红包', '其他'];

// 关键词 → 分类。顺序即优先级，越具体的放前面。
const CATEGORY_RULES = [
  ['食材', ['买菜', '菜市场', '买肉', '买鱼', '买虾', '买海鲜', '买牛肉', '买猪肉', '买鸡肉', '蔬菜', '生鲜', '买鸡蛋', '买豆腐', '买排骨', '采购食材', '做饭买']],
  ['水果', ['水果', '买苹果', '买香蕉', '买橘子', '买橙子', '买西瓜', '买葡萄', '买草莓']],
  ['零食', ['零食', '薯片', '饮料', '奶茶', '可乐', '买糖', '买饼干', '买瓜子']],
  ['餐饮', ['下馆子', '吃饭', '聚餐', '外卖', '饭店', '餐厅', '火锅', '烧烤', '早餐', '午餐', '晚餐', '点菜', '请客吃饭', '喝早茶']],
  ['交通', ['打车', '滴滴', '出租', '公交', '地铁', '加油', '停车', '车票', '高铁', '火车票', '飞机票', '过路费']],
  ['居住', ['房租', '水电', '水费', '电费', '燃气', '物业', '供暖', '维修']],
  ['通信', ['话费', '手机费', '宽带', '充话费', '网费']],
  ['医疗', ['看病', '医院', '买药', '药店', '挂号', '检查费', '体检', '牙科']],
  ['教育', ['学费', '书本', '补课', '培训', '报名费', '买书', '课程']],
  ['娱乐', ['电影', 'KTV', '唱歌', '游戏', '旅游', '门票', '看演出', '健身']],
  ['人情', ['红包', '礼金', '随礼', '份子钱', '送礼', '人情']],
  ['服饰', ['买衣服', '买鞋', '服装', '买裤子', '买裙子', '买外套']],
  ['日用', ['日用品', '纸巾', '洗衣液', '牙膏', '超市', '买菜刀', '家居', '清洁']],
];

const INCOME_RULES = [
  ['工资', ['工资', '发薪', '月薪', '薪水']],
  ['奖金', ['奖金', '年终奖', '绩效']],
  ['理财', ['理财', '基金', '股票', '利息', '收益']],
  ['兼职', ['兼职', '外快', '接单']],
  ['红包', ['收红包', '收到红包', '抢红包']],
];

const INCOME_HINT = ['工资', '奖金', '到账', '收入', '报销', '退回', '赚了', '收了', '收回', '理财收益'];

// 中文数字转换（处理"十五块""两百"这类口语）
function cnNumberToInt(s) {
  const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units = { 十: 10, 百: 100, 千: 1000 };
  let total = 0, section = 0, number = 0;
  for (const ch of s) {
    if (ch in digits) number = digits[ch];
    else if (ch in units) {
      const unit = units[ch];
      section += (number || 1) * unit;
      number = 0;
    } else if (ch === '万') {
      total += (section + number) * 10000;
      section = 0; number = 0;
    } else return null;
  }
  return total + section + number;
}

/** 从一句话里抽出金额（元），失败返回 null */
export function extractAmount(text) {
  const t = String(text || '').replace(/[,，]/g, '');
  // 阿拉伯数字：12元 / 12块 / 花了12 / 12.5元钱
  const arabic = t.match(/(\d+(?:\.\d+)?)\s*(?:元|块|块钱|元钱|RMB|人民币)?/);
  const hasMoneyUnit = /(元|块|钱|工资|奖金|红包)/.test(t);
  const hasSpendVerb = /(花|买|充|付|交|缴|收|发|赚|花了|用了)/.test(t);
  if (arabic && (hasMoneyUnit || hasSpendVerb)) {
    const n = Number(arabic[1]);
    if (Number.isFinite(n) && n > 0 && n < 1e9) return Math.round(n * 100) / 100;
  }
  // 中文数字：十五块 / 两百元 / 一千二
  const cn = t.match(/([零〇一二两三四五六七八九十百千万]+)\s*(?:元|块|块钱|元钱)?/);
  if (cn) {
    const n = cnNumberToInt(cn[1]);
    if (n && n > 0 && n < 1e9) return n;
  }
  return null;
}

// 允许关键词中间夹量词/修饰字：买「了一条」鱼 → 命中"买鱼"；买「了三斤」排骨 → 命中"买排骨"。
// 做法：首字后允许夹 0~3 个量词字，再接关键词剩余部分。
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

function pickCategory(text, kind) {
  const rules = kind === 'income' ? INCOME_RULES : CATEGORY_RULES;
  for (const [cat, words] of rules) {
    for (const w of words) if (keywordMatch(text, w)) return { category: cat, hit: w };
  }
  return null;
}

function detectDate(text) {
  const now = new Date();
  const day = (n) => {
    const d = new Date(now);
    d.setDate(d.getDate() - n);
    return d.toISOString().slice(0, 10);
  };
  if (/前天/.test(text)) return day(2);
  if (/昨天/.test(text)) return day(1);
  return day(0);
}

function detectKind(text) {
  if (INCOME_HINT.some((w) => text.includes(w))) return 'income';
  return 'expense';
}

function makeNote(text, hit, amount) {
  let n = String(text || '').trim();
  // 有命中关键词时，直接用关键词当备注，最简洁准确（买菜→买菜，下馆子→下馆子）
  if (hit) return hit.slice(0, 60);
  // 没命中关键词，去掉金额表达式和语气词，尽量保留原话
  n = n.replace(/\d+(?:\.\d+)?\s*(?:元|块|块钱|元钱)?/g, '')
       .replace(/[零〇一二两三四五六七八九十百千万]+\s*(?:元|块|块钱|元钱)?/g, '')
       .replace(/^(我|刚刚|刚才|今天|昨天|前天)+/g, '')
       .replace(/(吧|呢|啊|了|。|,|，)$/g, '')
       .trim();
  if (!n) n = amount ? '语音记账' : '语音输入';
  return n.slice(0, 60);
}

/**
 * 解析一句话
 * @returns {{kind,category,amountCents,note,occurredAt,confidence,matched,raw}}
 */
export function parseVoiceText(text) {
  const raw = String(text || '').trim();
  const kind = detectKind(raw);
  const amount = extractAmount(raw);
  const picked = pickCategory(raw, kind);
  const category = picked ? picked.category : (kind === 'income' ? '工资' : '其他');
  const note = makeNote(raw, picked?.hit, amount);
  const occurredAt = detectDate(raw);

  let confidence = 0.2;
  if (amount) confidence += 0.45;
  if (picked) confidence += 0.35;
  if (amount && picked) confidence = Math.max(confidence, 0.9);

  return {
    kind,
    category,
    amountCents: amount ? Math.round(amount * 100) : 0,
    note,
    occurredAt,
    confidence: Math.round(confidence * 100) / 100,
    matched: picked?.hit || '',
    raw,
  };
}

/** 是否可信到可以直接填草稿（否则走 AI 兜底） */
export function isReliable(parseResult) {
  return parseResult.amountCents > 0 && parseResult.confidence >= 0.75;
}
