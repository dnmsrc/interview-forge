/**
 * 「把 summary 拆成叶子知识点」的唯一实现
 * ----------------------------------------------------------------------------
 * 生成器（build-domains.mjs）和审计（audit-knowledge-semantic.mjs）必须用同一套规则，
 * 否则审计只是在验证自己那套，报出来的「不匹配」全是假警报——这一点已经踩过一次：
 * 生成器加了动词剥离，审计没加，52 条正确叶子被标成「找不到出处」。
 *
 * 规则一律「宁可少要，不要半句」。下面每条都是被真实数据打脸之后加的：
 *   - 含句号的 summary 整条不拆（那是段落，不是清单）
 *   - 括号/引号里的顿号是并列项，不是分隔符（「多态（向上转型、动态绑定…）」
 *     「能按「能不能丢、要不要重放」选型」都被切坏过）
 *   - 每段开头的动词要剥掉，但「构造」不算动词——它是名词，
 *     把「构造方法执行顺序」剥成「方法执行顺序」是实打实的错误
 *   - 剥完还以动词/引导字开头就丢弃（「能手算嵌套循环」的「手」「在可用性」的「在」）
 *   - 一组里出现 3 个以上短词（≤5 字）就整组不要：那是选项枚举
 *     （「DB、Redis、时序聚合存储」），拆出来全是看不懂的裸词
 */

export const TAIL_WORDS = [
  '结合', '对应', '并能', '说明用', '以及', '分别', '例如', '比如', '即', '使得',
  '并区分', '并说明', '并解释', '并给出', '并能讲', '并对比',
  // 这些是「动作要求」而不是知识点，留在名字里就成了半句话：
  // 「最小覆盖子串模板，并讲清窗口何时扩张」「…一句话能说清」「…三者边界」
  '并讲清', '并做', '能说清', '一句话', '三者', '四件套', '讲清'
]

/** 括号与引号都要保护：里面是并列项，不是分隔符 */
export const protect = (s) =>
  s
    .replace(/（[^）]*）|\([^)]*\)/g, (m) => m.replace(/[、；;]/g, '\u0001'))
    .replace(/「[^」]*」|「[^」]*$/g, (m) => m.replace(/[、；;]/g, '\u0001'))
    .replace(/“[^”]*”/g, (m) => m.replace(/[、；;]/g, '\u0001'))
    // 『』也要保护：K8s 的「『每 Pod 一 IP、免 NAT 直连』」被切过，两个叶子各带半个书名号
    .replace(/『[^』]*』|『[^』]*$/g, (m) => m.replace(/[、；;]/g, '\u0001'))
    .replace(/"[^"]*"/g, (m) => m.replace(/[、；;]/g, '\u0001'))

export const unprotect = (s) => s.replace(/\u0001/g, '、')

/**
 * 动词前缀（从长到短，避免「讲清」被「讲」先吃掉）。
 * 注意这里**没有**「构造」：它是名词，「构造方法执行顺序」是一个完整考点。
 */
export const VERB_RE = /^(?:要能|能|会|可以|重点|还需)?(?:讲清楚|讲清|讲明|讲到|讲透|说透|吃透|讲|写清楚|写清|写|说清楚|说清|说出|说|说明白|说明|解释|手写|手算|画出|画|设计|判断|估算|推导|证明|区分|掌握|理解|对比|列举|给出|复盘|还原|拍|选|算|求|答|知道|了解|熟悉|明白|把|将)\s*/

/** 剥完动词还以这些字开头，说明没剥干净（「能手推 OPT」剩「手推」），整条丢弃 */
export const VERB_START = /^(?:要|把|将|在|按|能|会|可|清|出|明|手|白|下|好|过|到|起|完|透|何)/

/** 短词阈值：一组里短词太多说明这是选项枚举而不是知识点清单 */
// 6 字以内算短词："Broker" 这种裸英文产品名/角色名也是选项枚举的碎片
const SHORT_WORD = 6
const SHORT_GROUP_LIMIT = 3

export function splitLeafItems(summary) {
  const raw = String(summary || '').trim()
  // 含句号的是段落（「页面越来越卡。要能讲清泄漏链」），按顿号切必然带半句
  if (raw.includes('。')) return { kept: [], dropped: 0 }
  // 「在可用性、一致性、延迟、成本之间做权衡」——顿号分隔的是维度，不是知识点，
  // 切出来是「一致性」「成本」这种裸词，脱离父节点读不出在讲什么
  if (raw.includes('之间')) return { kept: [], dropped: 0 }
  const s = protect(raw.replace(/^要能(?:讲|写清|说清|说明|解释|答)[:：]?\s*/, '').trim())
  if (!s) return { kept: [], dropped: 0 }
  const parts = s.split(/[、；;]/).map((p) => unprotect(p.trim()).replace(/。$/, ''))
  const kept = []
  let dropped = 0
  let shortCount = 0
  for (const part of parts) {
    if (!part) { dropped++; continue }
    let p = part.replace(VERB_RE, '').trim()
    if (!p) { dropped++; continue }
    if (p.length < 3) { dropped++; continue }
    if (p.length <= SHORT_WORD) shortCount++
    if (p.length > 24) { dropped++; continue }
    if (VERB_START.test(p)) { dropped++; continue }
    if (/^[@#$%^&*()[\]{}<>/\\|]/.test(p)) { dropped++; continue }
    // 纯英文/符号且很短：基本是角色名或产品名的碎片（「Broker」「Redis」），
    // 点开只有一个词，不知道该学什么。有实义的短语（「Flood Fill」）长度够，不受影响
    if (p.length <= 8 && !/[\u4e00-\u9fa5]/.test(p)) { dropped++; continue }
    if (/[：:]/.test(p)) { dropped++; continue }
    const opens = (p.match(/[（(]/g) || []).length
    const closes = (p.match(/[）)]/g) || []).length
    if (opens !== closes || /^[）)]|[（(]$/.test(p)) { dropped++; continue }
    const qo = (p.match(/[「“"]/g) || []).length
    const qc = (p.match(/[」”"]/g) || []).length
    if (qo !== qc) { dropped++; continue }
    if (TAIL_WORDS.some((w) => p.includes(w))) { dropped++; continue }
    if (/^(和第|\d)/.test(p)) { dropped++; continue }
    // 「T（停止）」这种：括号外只剩一两个字，是枚举里的一个符号，不是一个知识点
    const barePart = p.replace(/（[^）]*）|\([^)]*\)/g, '').trim()
    if (p.length <= 8 && barePart.length <= 2) { dropped++; continue }
    // 「…在吞吐量」：从句尾部的介词短语被顿号切开（原句是「在吞吐量、延迟、…上的对比」）
    if (/在[\u4e00-\u9fa5]{1,5}$/.test(p)) { dropped++; continue }
    kept.push(p)
  }
  // 整组是选项枚举时一条都不要：留几个裸词比没有更糟，用户点开不知道学什么
  if (shortCount >= SHORT_GROUP_LIMIT) return { kept: [], dropped: parts.length }
  return { kept, dropped }
}

/**
 * 这条 summary 能不能当「清单」来拆。
 * 含句号的是段落（"页面越来越卡。要能讲清泄漏链"），拆出来必然带半句。
 */
export function isListSummary(summary) {
  return !String(summary || '').includes('。')
}