/**
 * 把各主干的 JSONL（data/qa/fe-trunk-*.jsonl）合成一棵前端总树
 * ----------------------------------------------------------------------------
 * 输出两个文件：
 *   src/renderer/src/atlas/feMap.data.ts   —— FE_MAP_SRC（缩进 DSL）
 *   src/renderer/src/atlas/feNotes.ts      —— FE_NOTES（每节点正文）
 *
 * Vue 那 305 个节点不重写：从 vueMap.data.ts 里抽出原始 DSL，整体挂到
 * 「Vue 3 全家桶」下（根 Vue 改名），这样两套内容共用一套渲染与点亮。
 *
 * 校验不过就退出，不写半成品：JSON 解析、父路径存在、全局重名、正文长度。
 * 用法：node scripts/build-fe-tree.mjs
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const problems = []
const nodes = [] // { name, parent, diff, desc, note, trunk }
const seen = new Map() // name -> 出现位置（重名检测）

/* ------------------------------ 1. 新主干 ------------------------------ */

const trunkFiles = existsSync(join(root, 'data/qa'))
  ? readdirSync(join(root, 'data/qa')).filter((f) => /^fe-trunk-.+\.jsonl$/.test(f)).sort()
  : []

const trunks = []
// 跨文件共用：大主干可以拆成 a/b 两个文件写，后面的文件能引用前面定义的父
const byPath = new Map()
for (const file of trunkFiles) {
  const lines = readFileSync(join(root, 'data/qa', file), 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  for (let i = 0; i < lines.length; i++) {
    let o
    try {
      o = JSON.parse(lines[i])
    } catch {
      problems.push(`${file}:${i + 1} JSON 解析失败`)
      continue
    }
    const path = o.path
    if (!Array.isArray(path) || !path.length) {
      problems.push(`${file}:${i + 1} path 为空`)
      continue
    }
    const name = path[path.length - 1]
    const parentPath = path.slice(0, -1)
    const parentKey = parentPath.join('\u0001')
    if (path.length > 1 && !byPath.has(parentKey)) {
      problems.push(`${file}:${i + 1} 父路径未定义：${name} ← ${parentPath.join(' / ')}`)
      continue
    }
    const key = path.join('\u0001')
    if (byPath.has(key)) {
      problems.push(`${file}:${i + 1} 同路径重复：${path.join(' / ')}`)
      continue
    }
    if (path.length === 1) trunks.push(name)
    const diff = Number(o.diff)
    if (!(diff >= 1 && diff <= 5)) {
      problems.push(`${file}:${i + 1} diff 非法：${diff}`)
      continue
    }
    const note = String(o.note ?? '').trim()
    if (note.length < 150 || note.length > 340) {
      problems.push(`${file}:${i + 1} 正文长度 ${note.length}：${name}`)
    }
    if (!note) problems.push(`${file}:${i + 1} 缺正文：${name}`)
    const desc = String(o.desc ?? '').trim()
    if (!desc) problems.push(`${file}:${i + 1} 缺 desc：${name}`)
    if (/[|\n]/.test(desc)) problems.push(`${file}:${i + 1} desc 含竖线或换行：${name}`)
    const node = { name, parent: parentPath.length ? parentPath[parentPath.length - 1] : null, diff, desc, note, trunk: path[0] }
    byPath.set(key, node)
    nodes.push(node)
  }
}

/* ---------------------- 2. Vue 子树（不重写，整体并入） ---------------------- */

const vueSrc = readFileSync(join(root, 'src/renderer/src/atlas/vueMap.data.ts'), 'utf8')
const rawMatch = vueSrc.match(/const RAW = String\.raw`([\s\S]*?)`;/)
if (!rawMatch) throw new Error('从 vueMap.data.ts 抽不出 RAW 段')
const [vueTreePart, vueRelPart] = rawMatch[1].split('--- relations ---')
const vueLines = vueTreePart
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => '  ' + l) // 原 depth 0-4 → 2-6，挂到「Vue 3 全家桶」下

const VUE_TRUNK = 'Vue 3 全家桶'
const VUE_TRUNK_DESC = '一个渐进式框架长成的树：从模板语法一路长到编译器与渲染器'
const VUE_TRUNK_NOTE =
  '你在别的语言里做过界面，换到 Vue 会发现它把「页面长什么样」和「数据怎么变」分成两件事：模板写长什么样，JS 里改数据。' +
  '这一支从模板语法、响应式、组件、组合式 API、生命周期、路由与状态、工程化、底层原理八个方向展开。' +
  '为什么值得按这个顺序学：先能写出页面，再理解数据为什么驱动更新，最后才看得懂编译器和渲染器。' +
  '坑是新手容易从「底层原理」开始，那里每个名词都建立在前面几层之上，直接读会很挫败。'

/* ------------------------------ 3. 重名检查 ------------------------------ */

const norm = (s) => s.trim()
for (const n of nodes) {
  if (seen.has(norm(n.name))) problems.push(`重名：${n.name}（${n.trunk} 与 ${seen.get(norm(n.name))}）`)
  seen.set(norm(n.name), n.trunk)
}
// Vue 子树的名字
for (const line of vueLines) {
  const l = line.trim()
  const m = l.match(/^(.+?)(?:\s+@(\d))?(?:\s*\|(.*))?$/)
  if (!m) continue
  const name = m[1].trim()
  if (seen.has(name)) problems.push(`与 Vue 树重名：${name}（${seen.get(name)}）`)
  seen.set(name, 'Vue 3 全家桶')
}

if (problems.length) {
  console.error(`❌ ${problems.length} 个问题：`)
  for (const p of problems.slice(0, 40)) console.error('  -', p)
  process.exit(1)
}

/* ------------------------------ 4. 拼 DSL ------------------------------ */

const ROOT = { name: '前端', diff: 1, desc: '前端知识总树：从 HTML 到框架、工程化、性能与安全', note: '' }
const out = [`${ROOT.name} @${ROOT.diff} |${ROOT.desc}`]
// 主干顺序：基础 → 语言 → 运行时/网络 → 框架 → 工程化/性能/安全 → 跨端
const ORDER = [
  'HTML 与页面结构',
  'CSS 与布局',
  'JavaScript 核心',
  'TypeScript 类型系统',
  '浏览器原理',
  '网络与通信',
  VUE_TRUNK,
  'React 与生态',
  '前端工程化',
  '性能优化',
  '前端安全',
  '跨端与桌面'
]
const rank = (name) => {
  const i = ORDER.indexOf(name)
  return i < 0 ? ORDER.length : i
}
const sortedTrunks = [...trunks].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))

// 先序输出：按输入顺序已经保证父在子前，这里递归展开保险一些
const childrenOf = new Map()
for (const n of nodes) {
  const k = n.parent ?? ''
  if (!childrenOf.has(k)) childrenOf.set(k, [])
  childrenOf.get(k).push(n)
}
const depth = new Map()
const emit = (n, d) => {
  depth.set(n.name, d)
  out.push(`${'  '.repeat(d)}${n.name} @${n.diff}${n.desc ? ' |' + n.desc : ''}`)
  for (const c of childrenOf.get(n.name) ?? []) emit(c, d + 1)
}
for (const t of sortedTrunks) {
  const n = nodes.find((x) => x.name === t)
  if (n) emit(n, 1)
}
// Vue 子树
out.push(`  ${VUE_TRUNK} @1 |${VUE_TRUNK_DESC}`)
for (const line of vueLines) out.push('  ' + line)

const dsl = out.join('\n') + '\n\n--- relations ---\n' + vueRelPart.trim() + '\n'

/* ------------------------------ 5. 写文件 ------------------------------ */

const header = `/**
 * 前端知识树数据（自动生成，勿手改）
 * 由 scripts/build-fe-tree.mjs 从 data/qa/fe-trunk-*.jsonl 与 vueMap.data.ts 合成。
 *
 * 行格式同 vueMap：\`名称 @难度 |一句话\`，两空格一层；
 * 「Vue 3 全家桶」那一支是从 vueMap.data.ts 整体搬过来的，不重复维护。
 */
export const FE_MAP_SRC = String.raw\`${dsl}\`
`
writeFileSync(join(root, 'src/renderer/src/atlas/feMap.data.ts'), header, 'utf8')

/* notes：新主干 + Vue 的 305 条（根 Vue 改名） */
const vueNotesSrc = readFileSync(join(root, 'src/renderer/src/atlas/vueNotes.ts'), 'utf8')
const bodyStart = vueNotesSrc.indexOf('{')
const vueNotes = JSON.parse(vueNotesSrc.slice(bodyStart, vueNotesSrc.lastIndexOf('}') + 1))
const notes = { ...vueNotes }
if (notes['Vue']) {
  notes[VUE_TRUNK] = notes['Vue']
  delete notes['Vue']
} else if (!notes[VUE_TRUNK]) {
  notes[VUE_TRUNK] = VUE_TRUNK_NOTE
}
for (const n of nodes) notes[n.name] = n.note

const noteLines = Object.keys(notes).map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(notes[k])}`)
const notesTs = `/**
 * 前端知识树正文（自动生成，勿手改）
 * 由 scripts/build-fe-tree.mjs 合成：Vue 那一支沿用 vueNotes.ts，其余来自 data/qa/fe-trunk-*.jsonl
 */
export const FE_NOTES: Record<string, string> = {
${noteLines.join(',\n')}
}
`
writeFileSync(join(root, 'src/renderer/src/atlas/feNotes.ts'), notesTs, 'utf8')

/* ------------------------------ 6. 报告 ------------------------------ */

const byTrunk = {}
for (const n of nodes) byTrunk[n.trunk] = (byTrunk[n.trunk] ?? 0) + 1
const vueCount = vueLines.filter((l) => l.trim()).length
console.log(`✅ 生成前端树：${nodes.length + vueCount + 1} 节点（新 ${nodes.length} + Vue ${vueCount} + 根）`)
for (const t of sortedTrunks) console.log(`   ${t}: ${byTrunk[t]}`)
console.log(`   ${VUE_TRUNK}: ${vueCount}`)
const maxD = Math.max(...[...depth.values()])
console.log(`   新主干最大深度：${maxD}（根 0 → 主干 1 → …）`)
console.log(`   关系：${vueRelPart.trim().split('\n').filter(Boolean).length} 条（沿用 Vue）`)
console.log(`✅ 写 src/renderer/src/atlas/feMap.data.ts 与 feNotes.ts`)