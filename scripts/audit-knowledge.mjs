/**
 * 知识星海全量审计（结构层）
 * ----------------------------------------------------------------------------
 * 「允许缺漏，不允许错误」—— 缺漏可以补，错误会把人教歪。这个脚本只查机器
 * 能判定的错误，语义错（把 A 说成 B）留给人工/子代理，但它会把可疑项挑出来：
 *
 *   1. 名字重复（关系靠名字连接，重名等于连线连错）
 *   2. 名字残缺（括号不配对、以标点开头/结尾、被截断的半个词）
 *   3. 名字过长（>34 字基本是吞了一整句，不是知识点名）
 *   4. 一个域只有单个孩子（多半是层级还原时挂错了父）
 *   5. 叶子能不能在题库 summary 里找到出处（找不到说明生成时臆造了）
 *   6. 难度与层深的方向（子节点比父节点更容易 = 挂反了）
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function loadSrc(path, exportName) {
  const text = readFileSync(resolve(ROOT, path), 'utf8')
  const re = new RegExp(`export const ${exportName} = (String\\.raw\`([\\s\\S]*?)\`|("(?:[^"\\\\]|\\\\.)*"))`)
  const m = text.match(re)
  if (!m) throw new Error(`找不到 ${exportName} in ${path}`)
  if (m[1].startsWith('String.raw')) return m[2]
  return JSON.parse(m[3])
}

const DOMAIN_SRC = [
  ['前端', loadSrc('src/renderer/src/atlas/feMap.data.ts', 'FE_MAP_SRC')],
  ['后端', loadSrc('src/renderer/src/atlas/domains.data.ts', 'DOMAIN_BE_SRC')],
  ['公共基础', loadSrc('src/renderer/src/atlas/domains.data.ts', 'DOMAIN_CS_SRC')],
  ['AI Agent', loadSrc('src/renderer/src/atlas/domains.data.ts', 'DOMAIN_AI_SRC')],
  ['工程难题', loadSrc('src/renderer/src/atlas/domains.data.ts', 'DOMAIN_ENG_SRC')]
]

const LINE_RE = /^(.+?)(?:\s+@(\d))?(?:\s*\|(.*))?$/

const issues = []
const perDomain = {}

for (const [label, src] of DOMAIN_SRC) {
  const stack = []
  const names = new Map()
  let count = 0
  let inRel = false
  const stat = { nodes: 0, maxDepth: 0, dup: 0, malformed: 0, long: 0, diffInverted: 0, singleKid: 0 }
  const kids = new Map()

  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) continue
    if (line.trim() === '--- relations ---') { inRel = true; continue }
    if (inRel) continue
    const indent = line.length - line.trimStart().length
    const depth = indent / 2
    const m = line.trim().match(LINE_RE)
    if (!m) { issues.push({ dom: label, kind: 'malformed', text: line.trim() }); stat.malformed++; continue }
    const name = m[1].trim()
    const diff = m[2] ? Number(m[2]) : null
    const parent = depth === 0 ? null : stack[depth - 1]
    count++
    stat.nodes++
    stat.maxDepth = Math.max(stat.maxDepth, depth)

    // 1. 重名
    if (names.has(name)) {
      stat.dup++
      issues.push({ dom: label, kind: 'dup', name, first: names.get(name), second: count })
    } else names.set(name, count)

    // 2. 名字残缺
    const opens = (name.match(/[（(]/g) || []).length
    const closes = (name.match(/[）)]/g) || []).length
    // 引号与书名号也要配对：『每 Pod 一 IP、免 NAT 直连』曾被切成两个半括号叶子，
    // 而当时的检查只查圆括号，所以一路放行
    const qOpen = (name.match(/[「『“"]/g) || []).length
    const qClose = (name.match(/[」』”"]/g) || []).length
    if (opens !== closes || qOpen !== qClose || /[（(『「“]$/.test(name) || /^[）)』」”]/.test(name) || /[，,、：:]$/.test(name)) {
      stat.malformed++
      issues.push({ dom: label, kind: 'broken-name', name })
    }

    // 3. 过长
    if (name.length > 34) {
      stat.long++
      issues.push({ dom: label, kind: 'long-name', name, len: name.length })
    }

    // 4. 父子难度方向
    if (parent && diff != null && parent.diff != null && diff < parent.diff) {
      stat.diffInverted++
      issues.push({ dom: label, kind: 'diff-inverted', parent: parent.name, child: name, pd: parent.diff, cd: diff })
    }

    if (parent) {
      const key = parent.name
      kids.set(key, (kids.get(key) || 0) + 1)
    }
    stack[depth] = { name, diff }
    stack.length = depth + 1
  }
  // 「只有一个孩子」多半是层级还原时挂错了父：正常的分支至少两个并列考点
  for (const [name, c] of kids) {
    if (c !== 1) continue
    stat.singleKid++
    issues.push({ dom: label, kind: 'single-kid', parent: name })
  }

  perDomain[label] = stat
}

// 5. 叶子能否在题库 summary 里找到出处（只对四片生成域）
const { readdirSync } = await import('node:fs')
const bankCorpus = []
for (const d of ['be', 'cs', 'ai', 'eng']) {
  const dir = resolve(ROOT, 'content/nodes', d)
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue
    for (const n of JSON.parse(readFileSync(resolve(dir, f), 'utf8'))) {
      bankCorpus.push({ id: n.id, title: n.title, summary: n.summary || '' })
    }
  }
}
const corpusText = bankCorpus.map((x) => `${x.title}\u0000${x.summary}`).join('\u0001')

const orphans = []
for (const [label, src] of DOMAIN_SRC) {
  if (label === '前端') continue
  // 只查生成出来的叶子：带「（父名）」后缀的，或深度 ≥3 且有 | 之外没有子节点的
  const stack = []
  let inRel = false
  const childCount = new Map()
  const rows = []
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) continue
    if (line.trim() === '--- relations ---') { inRel = true; continue }
    if (inRel) continue
    const depth = (line.length - line.trimStart().length) / 2
    const m = line.trim().match(LINE_RE)
    if (!m) continue
    const name = m[1].trim()
    const hasDesc = !!m[3]
    rows.push({ depth, name, hasDesc, idx: rows.length })
    stack[depth] = name
    stack.length = depth + 1
    if (depth > 0) childCount.set(stack[depth - 1], (childCount.get(stack[depth - 1]) || 0) + 1)
  }
  for (const r of rows) {
    // 叶子 = 没有子节点的那一层；它必须有出处
    if ((childCount.get(r.name) || 0) > 0) continue
    if (r.depth < 2) continue
    const bare = r.name.replace(/（[^（）]*）$/, '').trim()
    if (!corpusText.includes(bare)) {
      orphans.push({ dom: label, name: r.name, depth: r.depth })
    }
  }
}

// 之前 slice(0, 60) 把后端 16 条超长名、前端 6 条倒挂都截掉了，
// 看起来「问题很少」，其实是报告自己藏了一半
const byKind = {}
for (const it of issues) byKind[it.kind] = (byKind[it.kind] || 0) + 1
writeFileSync(resolve(ROOT, 'data/qa/knowledge-audit.json'), JSON.stringify({ perDomain, byKind, issues, orphans }, null, 2))

console.log(JSON.stringify({
  perDomain,
  byKind,
  orphans: orphans.slice(0, 40),
  orphanTotal: orphans.length,
  issuesShown: issues.length,
  totalIssues: issues.length
}, null, 2))