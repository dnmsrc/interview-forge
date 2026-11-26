/**
 * R158 · 知识星海「去练习」映射体检（只读，不写库）
 * ----------------------------------------------------------------------------
 * 背景：AtlasView 的「去练习」靠 TREE_TO_BANK_NODE[树节点名] 找到题库考点；
 * 找不到就退化成「无 node 参数」→ PracticeView 全库随机抽题。
 * 用户点了 charset，抽到 Tree-shaking，就是这条退化路径。
 *
 * 本脚本回答：
 *   1. 树多大、映射覆盖多少、有没有死映射/重名/指向非叶子；
 *   2. 题库每个 level-4 考点有多少题（0 题的考点进去也抽不到题）；
 *   3. 修复前（exact + 子树）与修复后（exact → 子树 → 祖先 → 同枝）的落点分布；
 *   4. charset / meta / viewport 链路到底落到哪个考点。
 *
 * 只读：feMap.data.ts / nodeMap.ts / content/{nodes,questions}。
 * 用法：node scripts/qa/r158-atlas-bank-map.mjs [--verbose]
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, extname, relative } from 'node:path'

const ROOT = process.cwd()
const VERBOSE = process.argv.includes('--verbose')
const NODE_MAP = join(ROOT, 'src/renderer/src/atlas/nodeMap.ts')

/* ---------- 1. 知识树（复刻 vueMap.parseKnowledge 的缩进语义） ---------- */
function loadTree() {
  const src = readFileSync(join(ROOT, 'src/renderer/src/atlas/feMap.data.ts'), 'utf8')
  const m = src.match(/export const FE_MAP_SRC = String\.raw`([\s\S]*?)`\s*$/m)
  if (!m) throw new Error('FE_MAP_SRC 提取失败：模板字符串结构变了')
  const nodes = []
  const stack = []
  let inRel = false
  for (const raw of m[1].split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) continue
    if (line.trim() === '--- relations ---') { inRel = true; continue }
    if (inRel) continue
    const indent = line.length - line.trimStart().length
    const depth = indent / 2
    const mm = line.trim().match(/^(.+?)(?:\s+@(\d))?(?:\s*\|(.*))?$/)
    if (!mm) throw new Error(`行看不懂: ${line.trim()}`)
    const name = mm[1].trim()
    while (stack.length > depth) stack.pop()
    const parent = depth > 0 ? stack[depth - 1] : null
    const node = { id: `k${nodes.length}`, name, parentId: parent ? parent.id : null, depth }
    stack[depth] = node
    nodes.push(node)
  }
  return {
    nodes,
    byId: new Map(nodes.map((n) => [n.id, n])),
    byName: new Map(nodes.map((n) => [n.name, n]))
  }
}

/* ---------- 2. 映射表（BANK_NODE_TO_TREE 反向 + TREE_TO_BANK_EXTRA） ---------- */
function readPairs(re) {
  const src = readFileSync(NODE_MAP, 'utf8')
  const block = src.match(re)
  const out = []
  if (!block) return out
  for (const line of block[1].split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) continue
    // key 可能带引号也可能不带（BANK_TOPIC_TO_BRANCH 大量是 `form: '...'` 写法）
    const mm = t.match(/^(?:'([^']+)'|([\w.$\-]+))\s*:\s*'([^']+)'/)
    if (mm) out.push([mm[1] ?? mm[2], mm[3]])
  }
  return out
}

/** bankId → 树节点名 */
const bankToTree = readPairs(/export const BANK_NODE_TO_TREE[^{]*\{([\s\S]*?)\n\}/)
/** 树节点名 → bankId（补充，优先于主表） */
const extraPairs = readPairs(/export const TREE_TO_BANK_EXTRA[^{]*\{([\s\S]*?)\n\}/)
const topicPairs = readPairs(/export const BANK_TOPIC_TO_BRANCH[^{]*\{([\s\S]*?)\n\}/)
const topicToBranch = new Map(topicPairs)

/* ---------- 3. 题库 level-4 考点 + 题量 ---------- */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (extname(p) === '.json') out.push(p)
  }
  return out
}

function loadBank() {
  const nodes = []
  for (const f of walk(join(ROOT, 'content/nodes'))) {
    let arr
    try { arr = JSON.parse(readFileSync(f, 'utf8')) } catch { continue }
    if (!Array.isArray(arr)) continue
    for (const n of arr) {
      if (n?.id) nodes.push({ id: n.id, title: n.title ?? '', level: n.level ?? 0, file: relative(ROOT, f) })
    }
  }
  const perNode = new Map()
  let qTotal = 0
  for (const f of walk(join(ROOT, 'content/questions'))) {
    let arr
    try { arr = JSON.parse(readFileSync(f, 'utf8')) } catch { continue }
    if (!Array.isArray(arr)) continue
    for (const q of arr) {
      if (!q?.nodeId) continue
      qTotal++
      perNode.set(q.nodeId, (perNode.get(q.nodeId) ?? 0) + 1)
    }
  }
  return { nodes, perNode, qTotal }
}

/* ---------- 4. 体检 ---------- */
const tree = loadTree()
const bank = loadBank()
const leaves = bank.nodes.filter((n) => n.level === 4)
const leafIds = new Set(leaves.map((n) => n.id))

const treeToBankStrict = new Map()
const dupTreeNames = []
for (const [bankId, treeName] of bankToTree) {
  if (treeToBankStrict.has(treeName)) dupTreeNames.push(treeName)
  treeToBankStrict.set(treeName, bankId)
}
const treeToBank = new Map(treeToBankStrict)
for (const [treeName, bankId] of extraPairs) treeToBank.set(treeName, bankId)

const dead = [...treeToBank].filter(([name]) => !tree.byName.has(name))
const mappedBankIds = new Set(treeToBank.values())
const mappedToNonLeaf = [...treeToBank].filter(([, id]) => !leafIds.has(id))
const leafNoMap = leaves.filter((n) => !mappedBankIds.has(n.id))
const zeroQ = leaves.filter((n) => (bank.perNode.get(n.id) ?? 0) === 0)

/* 枝 → 该枝下可练的考点（仅诊断用） */
const branchToBank = new Map()
for (const bankId of mappedBankIds) {
  const branch = topicToBranch.get(bankId.split('.')[2] ?? '') ?? ''
  if (!branch) continue
  if (!branchToBank.has(branch)) branchToBank.set(branch, [])
  const list = branchToBank.get(branch)
  if (!list.includes(bankId)) list.push(bankId)
}

const kidsOf = new Map()
for (const n of tree.nodes) {
  if (!n.parentId) continue
  if (!kidsOf.has(n.parentId)) kidsOf.set(n.parentId, [])
  kidsOf.get(n.parentId).push(n.id)
}

/** 子树内（不含自己）BFS 找最近的有映射节点，与组件里的 nearestBankIn 同构 */
function nearestIn(startId) {
  const queue = [...(kidsOf.get(startId) ?? [])]
  const seen = new Set()
  while (queue.length) {
    const id = queue.shift()
    if (seen.has(id)) continue
    seen.add(id)
    const n = tree.byId.get(id)
    if (!n) continue
    const b = treeToBank.get(n.name)
    if (b) return b
    for (const c of kidsOf.get(id) ?? []) queue.push(c)
  }
  return ''
}

/** 修复前的落点：exact（严格）→ 子树，否则空（= 全库随机） */
function resolveBefore(node) {
  const hit = treeToBankStrict.get(node.name)
  if (hit) return { kind: 'exact', bankId: hit }
  const queue = [node.id]
  const seen = new Set()
  while (queue.length) {
    const id = queue.shift()
    if (seen.has(id)) continue
    seen.add(id)
    const n = tree.byId.get(id)
    if (!n) continue
    const b = treeToBankStrict.get(n.name)
    if (b) return { kind: 'subtree', bankId: b, via: n.name }
    for (const c of kidsOf.get(id) ?? []) queue.push(c)
  }
  return { kind: 'none', bankId: '' }
}

/** 修复后的落点：exact → 子树 → near → 祖先 → 同枝 */
function resolveAfter(node) {
  const strict = treeToBankStrict.get(node.name)
  if (strict) return { kind: 'exact', bankId: strict }
  const near = treeToBank.get(node.name)
  if (near) return { kind: 'near', bankId: near }
  const queue = [...(kidsOf.get(node.id) ?? [])]
  const seen = new Set()
  while (queue.length) {
    const id = queue.shift()
    if (seen.has(id)) continue
    seen.add(id)
    const n = tree.byId.get(id)
    if (!n) continue
    const b = treeToBank.get(n.name)
    if (b) return { kind: 'subtree', bankId: b, via: n.name }
    for (const c of kidsOf.get(id) ?? []) queue.push(c)
  }
  let cur = node.parentId ? tree.byId.get(node.parentId) : null
  while (cur) {
    const b = treeToBankStrict.get(cur.name)
    if (b) return { kind: 'ancestor', bankId: b, via: cur.name }
    cur = cur.parentId ? tree.byId.get(cur.parentId) : null
  }
  let anc = node.parentId ? tree.byId.get(node.parentId) : null
  while (anc) {
    const b = nearestIn(anc.id)
    if (b) return { kind: 'branch', bankId: b, via: anc.name }
    anc = anc.parentId ? tree.byId.get(anc.parentId) : null
  }
  return { kind: 'none', bankId: '' }
}

const before = { exact: 0, subtree: 0, none: 0 }
const after = { exact: 0, subtree: 0, near: 0, ancestor: 0, branch: 0, none: 0 }
for (const n of tree.nodes) {
  before[resolveBefore(n).kind]++
  after[resolveAfter(n).kind]++
}

const pct = (a, b) => (b ? ((a / b) * 100).toFixed(1) : '0.0')
const live = [...treeToBank].filter(([name]) => tree.byName.has(name))

console.log('=== R158 知识星海 → 题库 映射体检 ===')
console.log(`知识树节点        ${tree.nodes.length}`)
console.log(`映射条目          ${treeToBank.size}（活 ${live.length} / 死 ${dead.length} / 补充 ${extraPairs.length}）`)
console.log(`树名重复被覆盖    ${dupTreeNames.length}${dupTreeNames.length ? ' → ' + [...new Set(dupTreeNames)].join('、') : ''}`)
console.log(`题库 level-4 考点 ${leaves.length}，题量 ${bank.qTotal}`)
console.log(`考点无题(0 道)    ${zeroQ.length}${zeroQ.length ? ' → ' + zeroQ.slice(0, 8).map((n) => n.id).join(', ') + (zeroQ.length > 8 ? ' …' : '') : ''}`)
console.log(`题库考点无树映射  ${leafNoMap.length}（做对不点亮任何树节点）`)
console.log(`映射指向非叶子    ${mappedToNonLeaf.length}`)
console.log('')
console.log('--- 「去练习」落点分布 ---')
console.log('                 精确    同支    子树    祖先    同枝    落空')
const row = (label, s) =>
  `${label}  ${String(s.exact).padStart(5)}  ${String(s.near ?? 0).padStart(5)}  ${String(s.subtree ?? 0).padStart(5)}  ${String(s.ancestor ?? 0).padStart(5)}  ${String(s.branch ?? 0).padStart(5)}  ${String(s.none).padStart(5)}`
console.log(row('修复前', before))
console.log(row('修复后', after))
console.log(`可定向   修复前 ${tree.nodes.length - before.none} (${pct(tree.nodes.length - before.none, tree.nodes.length)}%) → 修复后 ${tree.nodes.length - after.none} (${pct(tree.nodes.length - after.none, tree.nodes.length)}%)`)
console.log('')

/* charset / meta / viewport 链路：用户截图里的那条 */
const chain = tree.nodes.filter((n) => /charset|viewport|meta|DOCTYPE|编码|enctype/i.test(n.name))
if (chain.length) {
  console.log('--- charset / meta / viewport 链路 ---')
  for (const n of chain) {
    const path = []
    for (let c = n; c; c = c.parentId ? tree.byId.get(c.parentId) : null) path.unshift(c.name)
    const b = resolveBefore(n)
    const a = resolveAfter(n)
    const label = (r) => (r.bankId ? `${r.kind} → ${r.bankId}${r.via && r.via !== n.name ? `（经「${r.via}」）` : ''}` : '全库随机')
    console.log(`· ${path.join(' / ')}`)
    console.log(`    修复前: ${label(b)}`)
    console.log(`    修复后: ${label(a)}`)
  }
  console.log('')
}

if (dead.length) {
  console.log('--- 死映射（树里没有这些名字，点不到也亮不了） ---')
  for (const [name, id] of dead) console.log(`  「${name}」 → ${id}`)
  console.log('')
}

const badBranch = topicPairs.filter(([, branch]) => !tree.nodes.some((n) => n.name === branch && n.depth <= 2))
if (badBranch.length) {
  console.log(`--- topic→枝名 对不上树节点 ${badBranch.length} 条（Vue 二级枝属正常） ---`)
  console.log('  ' + badBranch.slice(0, 10).map(([t, b]) => `${t}→「${b}」`).join('、') + (badBranch.length > 10 ? ' …' : ''))
  console.log('')
}

if (VERBOSE) {
  console.log('--- 修复后仍落空的节点 ---')
  for (const n of tree.nodes) {
    const r = resolveAfter(n)
    if (r.bankId) continue
    const path = []
    for (let c = n; c; c = c.parentId ? tree.byId.get(c.parentId) : null) path.unshift(c.name)
    console.log(`  d${n.depth} ${path.join(' / ')}`)
  }
}