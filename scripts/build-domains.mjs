/**
 * 从 content/nodes/{be,cs,ai,eng} 的题库生成知识星海的其它星云数据
 * ----------------------------------------------------------------------------
 * 为什么从题库生成而不是手写：知识星海原先只有前端一棵树（feMap.data.ts 手维护的
 * DSL），其它域的知识点其实已经在题库里了（id 带层级、summary 有分项）。手写第二套
 * 会立刻出现「题库考了 A，星海却写 B」的双份真相。这里只做机械转换：
 *
 *   域根（L1）   ← content/nodes/_skeleton.json
 *   主题（L3）   ← 题库 id 去掉最后一段做父；找不到父就挂到最近的已有祖先
 *   考点（L4）   ← 同上
 *   叶子（L5）   ← L4 的 summary 按「、；」拆出的分项
 *
 * 宁缺勿滥：summary 里带「结合/对应/并能/说明用」这类补语的项整条丢弃，
 * 因为它是一个从句而不是一个知识点名；超长项也丢。丢多少写在生成的头部注释里。
 *
 * 输出：src/renderer/src/atlas/domains.data.ts
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
// 拆分规则只有一份实现，审计脚本也用这个，否则「生成」和「验证」各说各话
import { splitLeafItems, isListSummary } from './lib/split-items.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const NODES = resolve(ROOT, 'content/nodes')

/** 域定义：星云顺序、显示名、一句话 */
const DOMAINS = [
  { key: 'be', label: '后端', desc: '语言运行时、数据库、中间件与分布式' },
  { key: 'cs', label: '公共基础', desc: '操作系统、网络、算法、系统设计与安全' },
  { key: 'ai', label: 'AI Agent', desc: '大模型应用、上下文与 Agent 工程' },
  { key: 'eng', label: '工程难题', desc: '真实生产场景的故障、调优与取舍' }
]

function loadNodes(domain) {
  const out = []
  // L2 骨架层不在域目录里（content/nodes/_skeleton.json），必须一起加载：
  // 少了它，题库里的 L3 主题就找不到父、直接挂到域根，整棵树会凭空扁一层
  try {
    const skel = JSON.parse(readFileSync(resolve(NODES, '_skeleton.json'), 'utf8'))
    for (const n of skel) if (n.domain === domain.key && n.level === 2) out.push(n)
  } catch {
    /* 骨架缺失不致命，只是树会扁一层 */
  }
  const dir = resolve(NODES, domain.key)
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue
    const arr = JSON.parse(readFileSync(resolve(dir, f), 'utf8'))
    for (const n of arr) out.push(n)
  }
  return out
}

/**
 * 归属覆盖表：题库 id 前缀决定了挂在谁下面，但有几个前缀和真实归属不一致。
 * 只收高置信度、且写清理由的；没有把握的不强塞——硬塞进去是新的错误。
 */
const PARENT_OVERRIDE = {
  // 「数据结构与算法（Java 实现）」的 id 是 be.java.dsa，按前缀会挂进「Java 语言与 JVM」。
  // 但那枝自己写的是「集合、并发、JMM、GC、类加载」，不含算法；挂错了会让人以为
  // 学 JVM 要先学排序。退到域根当独立一枝，比伪造一个父子关系诚实。
  'be.java.dsa': 'be',
  // JDBC 类型映射（RowMapper、下划线转驼峰）是数据访问层的事，
  // 挂在 MySQL 下会混进索引/事务那一枝，而 MyBatis 那边已经写了同样的事
  'be.mysql.jdbc-type-mapping': 'be.mybatis.core',
  // 骨架漏了 ai.prompt，导致「提示词与上下文工程」只能挂域根，和「应用框架与 Prompt」并排；
  // 而骨架里 ai.framework 的范围明写含 Prompt 工程，所以归过去
  'ai.prompt.core': 'ai.framework',
  // 「分布式锁失效与超卖」考的是重复提交/去重表/幂等，正是「一致性与幂等」那枝的范围；
  // 留在「数据与缓存」会让那条必考主题永远是空壳
  'eng.warstory.data.lock-fail': 'eng.consist'
}

function buildTree(domain, label) {
  const all = loadNodes(domain)
  const byId = new Map(all.map((n) => [n.id, n]))

  // 父 id 推导：be.java.core.syntax-basics → be.java.core
  const parentOf = (id) => {
    const parts = id.split('.')
    while (parts.length > 1) {
      parts.pop()
      const cand = parts.join('.')
      if (byId.has(cand)) return cand
    }
    return null
  }

  // 每域根：题目里偶尔有 L3 但父不在同文件集合里，挂在域根下
  const rootId = domain.key
  const kids = new Map()
  const attach = (pid, n) => {
    if (!kids.has(pid)) kids.set(pid, [])
    kids.get(pid).push(n)
  }

  const ordered = [...all].sort((a, b) => {
    if (a.level !== b.level) return a.level - b.level
    return a.id.localeCompare(b.id)
  })
  const placed = new Set()
  for (const n of ordered) {
    let p = parentOf(n.id)
    // 覆盖只在目标真的存在时才生效：目标不存在会造出一棵没有人 emit 的孤立子树，
    // 那些节点会静默消失——比挂错父节点更难查
    if (Object.prototype.hasOwnProperty.call(PARENT_OVERRIDE, n.id)) {
      const t = PARENT_OVERRIDE[n.id]
      if (t === rootId || byId.has(t)) p = t
    }
    if (p) { attach(p, n); placed.add(n.id); continue }
    if (n.level >= 2) { attach(rootId, n); placed.add(n.id) }
  }

  // 没被挂上的（父既不存在也不是根）兜底挂根，绝不丢节点
  for (const n of all) if (!placed.has(n.id) && n.level >= 2) attach(rootId, n)

  const lines = []
  const rels = []
  let leafDropped = 0
  let leafKept = 0
  const seenNames = new Set()

  // 重名时加序号而不是父名：把父名塞进括号会造出
  // 「消息队列（String/Hash/List/Set/ZSet 底层编码与场景）」这种自我指涉的名字，
  // 看起来像一个编码类型，读者完全不知道它指什么
  const uniqName = (name) => {
    let nm = name
    let i = 2
    while (seenNames.has(nm)) nm = `${name}（${i++}）`
    seenNames.add(nm)
    return nm
  }

  // 题库 level 与 DS L 的 @难度 同一语义（1 入门 … 5 源码级），直接映射：
  // 之前按 level-1 算，结果 L2 主干被标成「入门」，跟根节点一个色阶
  const diffOf = (level) => Math.max(1, Math.min(5, level))

  const emit = (n, depth) => {
    const nm = uniqName(n.title)
    lines.push(`${'  '.repeat(depth)}${nm} @${diffOf(n.level)} |${n.summary || ''}`)
    const cs = (kids.get(n.id) || []).sort((a, b) => a.id.localeCompare(b.id))
    if (n.level === 4) {
      const { kept, dropped } = splitLeafItems(n.summary)
      leafDropped += dropped
      // 叶子只在 2..10 项时展开，否则说明 summary 是一段话而不是清单
      if (kept.length >= 2 && kept.length <= 10) {
        for (const item of kept) {
          const ln = uniqName(item)
          // 叶子不写说明：它本身就是 summary 里的一项，硬凑一句「XX 的具体考点」
          // 只是把父节点的名字再抄一遍，看着像信息其实不是
          // 叶子与父同难度：它只是父考点的细分项，不该比父更难
          lines.push(`${'  '.repeat(depth + 1)}${ln} @${diffOf(n.level)}`)
          leafKept++
        }
      }
      return
    }
    for (const c of cs) emit(c, depth + 1)
  }

  lines.push(`${label} @1 |${domain.desc}`)
  const roots = (kids.get(rootId) || []).sort((a, b) => a.id.localeCompare(b.id))
  for (const c of roots) emit(c, 1)

  return { lines, rels, leafDropped, leafKept, count: all.length }
}

const chunks = []
chunks.push(`/**
 * 后端 / 公共基础 / AI Agent / 工程难题 四片星云的知识树
 * ----------------------------------------------------------------------------
 * 自动生成，勿手改。由 scripts/build-domains.mjs 从 content/nodes/ 的题库重建：
 * 题库的 id 自带层级（be.java.core.oop），这里按 id 前缀还原父子关系，
 * L4 考点的 summary 再拆成分项当叶子。所以星海里的每个名字都能在题库里找到出处，
 * 不存在「星海写了但题库没有」的知识点。
 *
 * 行格式同 feMap.data.ts：\`名称 @难度 |一句话\`，两空格一层。
 */`)
chunks.push('')

let summary = []
for (const d of DOMAINS) {
  const t = buildTree(d, d.label)
  summary.push(`${d.label}: 题库 ${t.count} 条 → 树 ${t.lines.length} 行（叶子 ${t.leafKept}，因非清单丢弃 ${t.leafDropped} 项）`)
  const varName = `DOMAIN_${d.key.toUpperCase()}_SRC`
  chunks.push(`/** ${d.label} */`)
  // 用 JSON 字符串而不是模板字符串：题库里有 MyBatis 的 ${} 语法，
  // 放进 String.raw 会被当成插值，整份数据直接编译失败
  chunks.push(`export const ${varName} = ${JSON.stringify(t.lines.join('\n'))}`)
  chunks.push('')
}

chunks.push('/** 生成统计（排查「某个域为什么节点少」时先看这里） */')
chunks.push('export const DOMAIN_BUILD_STATS = [')
for (const s of summary) chunks.push(`  ${JSON.stringify(s)},`)
chunks.push(']')
chunks.push('')

const out = resolve(ROOT, 'src/renderer/src/atlas/domains.data.ts')
writeFileSync(out, chunks.join('\n'), 'utf8')
console.log(summary.join('\n'))
console.log('written ->', out)