// 手写题标签校验：标签是筛选与图谱联动的主键（见 docs/handwrite-authoring.md §2），
// 所以内容里出现一个不在枚举里的值，就等于这道题筛不出来——必须在写入时就挡住。
//
// 两类问题，严重性不同：
//   1) 内容用了枚举外的值 —— 错误。要么改内容，要么按 §2.6 补登记。
//   2) 图谱里有、映射表没登记 —— 警告。不致命（卡片会露出原文字面量），
//      但意味着以后写到这个值就没有中文名，顺手补一行即可。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..', '..')
const nodesDir = join(root, 'content/nodes')
const hwDir = join(root, 'content/handwrite')
const svc = join(root, 'src/main/services/handwrite.ts')

// ---------- 1. 知识图谱里真实存在的枚举 ----------
const nodeStacks = new Set()
const nodeTopics = new Set()
function walk(dir) {
  for (const f of readdirSync(dir)) {
    const fp = join(dir, f)
    if (statSync(fp).isDirectory()) { walk(fp); continue }
    if (!f.endsWith('.json') || f.startsWith('_')) continue
    let list
    try { list = JSON.parse(readFileSync(fp, 'utf8')) } catch { continue }
    if (!Array.isArray(list)) continue
    for (const n of list) {
      if (n?.stack) nodeStacks.add(String(n.stack))
      if (n?.topic) nodeTopics.add(String(n.topic))
    }
  }
}
walk(nodesDir)

// ---------- 2. services 里登记了中文名的枚举 ----------
// 只切出 `const XXX_LABEL = {` 到下一个行首 `}` 之间，避免把别的对象也扫进来
const src = readFileSync(svc, 'utf8')
function registered(name) {
  const start = src.indexOf(`const ${name}`)
  if (start < 0) return new Set()
  const end = src.indexOf('\n}', start)
  const body = src.slice(start, end)
  return new Set(
    [...body.matchAll(/(?:'([a-z0-9-]+)'|([a-z][a-z0-9]*))\s*:/g)].map((m) => m[1] ?? m[2])
  )
}
const stackLabel = registered('STACK_LABEL')
const topicLabel = registered('TOPIC_LABEL')

let bad = 0
let warn = 0

// ---------- 3. 内容文件的取值必须落在枚举内 ----------
const files = readdirSync(hwDir).filter((f) => f.endsWith('.json'))
console.log(`手写题 ${files.length} 道\n`)
for (const f of files) {
  const p = JSON.parse(readFileSync(join(hwDir, f), 'utf8'))
  const where = `${f}（${p.id ?? '无 id'}）`
  for (const s of p.stacks ?? []) {
    if (!nodeStacks.has(String(s))) {
      console.log(`✗ ${where} 的 stack「${s}」不在图谱枚举里`)
      bad++
    }
  }
  for (const t of p.topics ?? []) {
    if (!nodeTopics.has(String(t))) {
      console.log(`✗ ${where} 的 topic「${t}」不在图谱枚举里`)
      bad++
    }
  }
  console.log(`  ${p.id ?? f}：stack ${(p.stacks ?? []).join('+') || '空'} · topic ${(p.topics ?? []).join('+') || '空'}`)
}

// ---------- 4. 图谱有、但没登记中文名 ----------
const missStack = [...nodeStacks].filter((x) => !stackLabel.has(x))
const missTopic = [...nodeTopics].filter((x) => !topicLabel.has(x))
if (missStack.length) {
  console.log(`\n! stack 未登记中文名（${missStack.length}）：${missStack.join(', ')}`)
  warn += missStack.length
}
if (missTopic.length) {
  console.log(`\n! topic 未登记中文名（${missTopic.length}）：${missTopic.join(', ')}`)
  warn += missTopic.length
}

console.log('')
if (bad) console.log(`✗ ${bad} 处标签不在枚举内，按 docs/handwrite-authoring.md §2.6 改`)
else console.log(`✓ 所有手写题的标签都在枚举内${warn ? `（另有 ${warn} 个枚举未登记中文名，不致命）` : ''}`)
process.exit(bad ? 1 : 0)