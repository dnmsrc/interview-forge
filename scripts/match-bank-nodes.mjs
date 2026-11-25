/**
 * 给题库非 Vue 考点找树节点候选（只出候选，最终映射人工确认）
 * ----------------------------------------------------------------------------
 * 为什么不一键自动映射：nodeMap 的注释写过——关键词猜错会亮错节点，比不亮更误导。
 * 这里只负责缩小范围：把每个考点的 title/summary 与树节点名做字符重叠打分，
 * 人工看过一遍再写进 nodeMap。
 *
 * 用法：node scripts/match-bank-nodes.mjs [topN]
 */
import { readFileSync, writeFileSync } from 'node:fs'

const topN = Number(process.argv[2] ?? 3)
const raw = readFileSync('src/renderer/src/atlas/feMap.data.ts', 'utf8')
const m = raw.match(/export const FE_MAP_SRC = String\.raw`([\s\S]*?)`\n/)
if (!m) throw new Error('读不出 FE_MAP_SRC')
const treePart = m[1].split('--- relations ---')[0]

const nodes = []
const stack = []
for (const line of treePart.split('\n')) {
  if (!line.trim()) continue
  const depth = (line.length - line.trimStart().length) / 2
  const t = line.trim()
  const mm = t.match(/^(.+?)(?:\s+@(\d))?(?:\s*\|(.*))?$/)
  if (!mm) continue
  const name = mm[1].trim()
  stack.length = depth
  stack[depth] = name
  nodes.push({ name, depth, diff: Number(mm[2] ?? 1), path: stack.slice(0, depth + 1).join(' / ') })
}

const bank = JSON.parse(readFileSync('data/qa/fe-bank-nodes.json', 'utf8'))
const norm = (s) => s.replace(/[\s·、，。：:；;（）()【】\[\]「」""''/\\-]/g, '').toLowerCase()

/** 双向包含 + 字符重叠率：候选既要覆盖关键词，又不能比考点还泛 */
function score(title, summary, name) {
  const T = norm(title)
  const S = norm(summary || '')
  const N = norm(name)
  if (!N) return 0
  let s = 0
  if (T === N) s += 100
  if (T.includes(N)) s += 40 - Math.min(20, N.length / 2)
  if (N.includes(T)) s += 30
  // 字符级重叠（中文按字比）
  const setT = new Set(T)
  let hit = 0
  for (const ch of new Set(N)) if (setT.has(ch)) hit++
  s += (hit / Math.max(1, new Set(N).size)) * 12
  // 摘要里出现的专有词更可信
  if (S.includes(N)) s += 14
  return s
}

const out = bank.map((b) => {
  const cands = nodes
    .filter((n) => n.depth >= 2) // 主干只是目录，不作为映射目标
    .map((n) => ({ ...n, s: Math.round(score(b.title, b.summary, n.name)) }))
    .sort((a, b2) => b2.s - a.s)
    .slice(0, topN)
  return { id: b.id, title: b.title, stack: b.stack, cands }
})

writeFileSync('data/qa/bank-match.json', JSON.stringify(out, null, 1))
for (const o of out) {
  console.log(`\n[${o.stack}] ${o.title}`)
  for (const c of o.cands) console.log(`   ${String(c.s).padStart(4)}  ${c.path}`)
}
console.log(`\n共 ${out.length} 个考点，候选写入 data/qa/bank-match.json`)