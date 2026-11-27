/**
 * 知识星海全量审计（语义层）：叶子必须等于题库 summary 的某个分项
 * ----------------------------------------------------------------------------
 * 结构合法不等于内容正确。最危险的一类错误是「名字看起来正常，但它是从
 * 一句定语里切出来的半句」——比如「多态（向上转型」这种。这种节点进了星海
 * 就变成了一个假知识点，比缺一个更糟。
 *
 * 所以这个脚本复刻生成器的拆分规则，把每个域所有 summary 拆成分项集合，
 * 然后要求星海里的每个叶子都精确等于其中一项（同名后缀要先剥掉）。
 * 不匹配的说明生成时用了别的路径，逐条列出来人工判。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
// 与生成器共用同一套拆分规则：审计不能用自己的规则去验别人的产出
import { splitLeafItems } from './lib/split-items.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// 题库里所有能被生成器用上的分项
const itemSet = new Set()
const itemOwner = new Map()
const bankTitles = new Set()
let bankNodeCount = 0
for (const d of ['be', 'cs', 'ai', 'eng']) {
  const dir = resolve(ROOT, 'content/nodes', d)
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue
    for (const n of JSON.parse(readFileSync(resolve(dir, f), 'utf8'))) {
      bankNodeCount++
      bankTitles.add(n.title)
      if (n.level !== 4) continue
      const { kept } = splitLeafItems(n.summary)
      if (kept.length < 2 || kept.length > 10) continue
      for (const it of kept) {
        itemSet.add(it)
        if (!itemOwner.has(it)) itemOwner.set(it, n.id)
      }
    }
  }
}

function loadSrc(path, exportName) {
  const text = readFileSync(resolve(ROOT, path), 'utf8')
  const re = new RegExp(`export const ${exportName} = (String\\.raw\`([\\s\\S]*?)\`|("(?:[^"\\\\]|\\\\.)*"))`)
  const m = text.match(re)
  if (!m) throw new Error(`找不到 ${exportName}`)
  if (m[1].startsWith('String.raw')) return m[2]
  return JSON.parse(m[3])
}

const DOMAINS = [
  ['后端', 'DOMAIN_BE_SRC'],
  ['公共基础', 'DOMAIN_CS_SRC'],
  ['AI Agent', 'DOMAIN_AI_SRC'],
  ['工程难题', 'DOMAIN_ENG_SRC']
]

const report = []
let bad = 0
let leafTotal = 0

for (const [label, exportName] of DOMAINS) {
  const src = loadSrc('src/renderer/src/atlas/domains.data.ts', exportName)
  const rows = []
  const childCount = new Map()
  const stack = []
  let inRel = false
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) continue
    if (line.trim() === '--- relations ---') { inRel = true; continue }
    if (inRel) continue
    const depth = (line.length - line.trimStart().length) / 2
    const name = line.trim().replace(/\s+@\d.*$/, '').split('|')[0].trim()
    rows.push({ depth, name })
    stack[depth] = name
    stack.length = depth + 1
    if (depth > 0) childCount.set(stack[depth - 1], (childCount.get(stack[depth - 1]) || 0) + 1)
  }
  const badHere = []
  for (const r of rows) {
    if ((childCount.get(r.name) || 0) > 0) continue
    if (r.depth < 3) continue
    // 题库自己的节点（L3/L4）不在「生成的叶子」之列：它们本来就该是题库的标题，
    // 拿 summary 分项去要求它匹配是把两种东西混成一谈
    const base = r.name.replace(/（[^（）]*）$/, '')
    if (bankTitles.has(base) || bankTitles.has(r.name)) continue
    leafTotal++
    // 重名时生成器会加「（父名）」后缀，剥掉再比；但不能无条件剥——
    // 原名本身就以括号结尾（继承（extends/super）），剥一次就残了
    const cands = [r.name]
    const stripped = r.name.replace(/（[^（）]*）$/, '').trim()
    if (stripped && stripped !== r.name) cands.push(stripped)
    if (!cands.some((c) => itemSet.has(c))) {
      badHere.push({ name: r.name, depth: r.depth })
      bad++
    }
  }
  report.push({ dom: label, unmatched: badHere.length, samples: badHere.slice(0, 25) })
}

console.log(JSON.stringify({
  bankNodeCount,
  itemSetSize: itemSet.size,
  leafTotal,
  unmatched: bad,
  report
}, null, 2))