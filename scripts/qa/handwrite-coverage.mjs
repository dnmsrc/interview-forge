// 手写题覆盖校验：一道题能不能进工作台、关卡挂没挂到真实考点、全部考点有没有题。
//
// 为什么要单独一条脚本：
//   1) 手写题没有构建步骤，content/handwrite/*.json 是现读的。写错字段不会报错，只会在界面上
//      变成「这道题还没有配工作台契约」或一张点进去 404 的卡片。必须在写内容时就挡住。
//   2) 这一轮的硬目标不是「加几道题」，而是「知识图谱里每个 L4 考点都至少被一道手写题挂到」。
//      覆盖是数量问题，人眼看不过来，只能机检。
//
// 用法：
//   node scripts/qa/handwrite-coverage.mjs                # 报告 + 覆盖统计（缺覆盖时退出码 1）
//   node scripts/qa/handwrite-coverage.mjs --allow-gap    # 只报告，缺覆盖不算失败（改内容中途用）
//   node scripts/qa/handwrite-coverage.mjs --file=xxx.json  # 只查一个文件（写题的人自检用）
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..', '..')
const nodesDir = join(root, 'content/nodes')
const hwDir = join(root, 'content/handwrite')
const args = process.argv.slice(2)
const allowGap = args.includes('--allow-gap')
const onlyFile = (args.find((a) => a.startsWith('--file=')) ?? '').slice(7)

/** 领域顺序与图谱、界面一致 */
const DOMAINS = ['fe', 'be', 'cs', 'ai', 'eng']
const DOMAIN_TITLE = { fe: '前端', be: '后端', cs: '公共基础', ai: 'AI Agent', eng: '工程难题' }

// ---------- 1. 图谱真源 ----------
/** @type {Map<string,{id:string,title:string,domain:string,stack:string,topic:string}>} */
const l4 = new Map()
const stackSet = new Set()
const topicSet = new Set()
function walkNodes(dir) {
  if (!existsSync(dir)) return
  for (const f of readdirSync(dir)) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) { walkNodes(p); continue }
    if (!f.endsWith('.json') || f.startsWith('_')) continue
    let list
    try { list = JSON.parse(readFileSync(p, 'utf8')) } catch (e) { console.log(`✗ 图谱文件解析失败：${f}（${e.message}）`); continue }
    if (!Array.isArray(list)) continue
    for (const n of list) {
      if (n?.stack) stackSet.add(String(n.stack))
      if (n?.topic) topicSet.add(String(n.topic))
      if (n?.level === 4 && n?.id) l4.set(String(n.id), n)
    }
  }
}
walkNodes(nodesDir)

// ---------- 2. 手写题 ----------
const files = onlyFile
  ? [onlyFile]
  : readdirSync(hwDir).filter((f) => f.endsWith('.json')).sort()

const problems = []
const warns = []
const covered = new Map() // nodeId -> 题 id 列表
const ids = new Set()
const cards = []

function fail(file, msg) { problems.push(`${file}：${msg}`) }

for (const file of files) {
  const path = join(hwDir, file)
  let c
  try { c = JSON.parse(readFileSync(path, 'utf8')) } catch (e) { fail(file, `JSON 解析失败（${e.message}）`); continue }

  const where = `${file}（${c?.id ?? '无 id'}）`
  if (!c || typeof c !== 'object') { fail(file, '顶层必须是对象'); continue }

  // id / 文件同名
  if (!c.id) fail(file, '缺 id')
  else {
    if (`${c.id}.json` !== file && !onlyFile) fail(file, `文件名必须与 id 同名：应为 ${c.id}.json`)
    if (ids.has(c.id)) fail(file, `id 重复：${c.id}`)
    ids.add(c.id)
  }
  if (!c.title) fail(file, '缺 title')
  if (typeof c.title === 'string' && c.title.length > 12) warns.push(`${where} title 偏长（${c.title.length} 字），卡片会被截断`)
  if (!DOMAINS.includes(c.domain)) fail(file, `domain 必须是 ${DOMAINS.join('/')}`)
  if (!c.source) fail(file, '缺 source（卡片上「出自 …」那一行）')
  if (!c.tagline) fail(file, '缺 tagline')
  if (typeof c.tagline === 'string' && (c.tagline.length > 46 || /第.{1,2}关|lv\d/.test(c.tagline))) {
    warns.push(`${where} tagline 应一句话 ≤40 字，且不写步骤/关卡编号`)
  }
  const diff = Number(c.difficulty)
  if (!Number.isInteger(diff) || diff < 1 || diff > 5) fail(file, `difficulty 必须是 1-5 的整数（现在是 ${c.difficulty}）`)
  if (!Array.isArray(c.stacks) || !c.stacks.length) fail(file, 'stacks 至少 1 个')
  if (!Array.isArray(c.topics) || !c.topics.length) fail(file, 'topics 至少 1 个')
  for (const s of c.stacks ?? []) if (!stackSet.has(String(s))) fail(file, `stack「${s}」不在图谱枚举里`)
  for (const t of c.topics ?? []) if (!topicSet.has(String(t))) fail(file, `topic「${t}」不在图谱枚举里`)

  // —— 工作台契约：现在每个卡片都直接进工作台，没有 coach 就等于点了报错 ——
  const co = c.coach
  if (!co || typeof co !== 'object') fail(file, '缺 coach（没有它卡片点进去是「这道题还没有配工作台契约」）')
  else {
    if (!co.entry || !/^[A-Za-z_$][\w$]*$/.test(String(co.entry))) fail(file, 'coach.entry 必须是合法标识符')
    if (!co.signature || !String(co.signature).includes('(')) fail(file, 'coach.signature 缺失或不含函数签名')
    else {
      const names = String(co.signature).match(/[A-Za-z_$][\w$]*\s*\(/g) ?? []
      if (co.entry && !names.some((n) => n.replace(/\s*\($/, '') === String(co.entry))) {
        fail(file, `coach.signature 里没有入口函数 ${co.entry}`)
      }
    }
    if (!co.brief || String(co.brief).length < 10) fail(file, 'coach.brief 太短（一句话任务至少 10 字）')
    if (!co.goal || String(co.goal).length < 60) fail(file, 'coach.goal 太短：要写清「写完的标准」，至少 60 字')
    if (!co.start || !String(co.start).includes(String(co.entry))) fail(file, 'coach.start 必须包含入口函数的空壳')
    if (co.start && String(co.start).length > 900) warns.push(`${where} coach.start 偏长（${String(co.start).length} 字符），编辑器一打开就满屏`)
  }

  // —— 关卡 ——
  const levels = Array.isArray(c.levels) ? c.levels : []
  if (!levels.length) fail(file, '缺 levels（至少 1 关）')
  if (levels.length > 7) warns.push(`${where} 关卡数 ${levels.length}，超过 7 关后地图/心智都太长`)
  levels.forEach((l, i) => {
    const lid = String(l?.id ?? '')
    const want = `lv${i + 1}`
    if (lid !== want) fail(file, `第 ${i + 1} 关 id 应为 ${want}（现在是 ${lid || '空'}）`)
    if (!l?.title) fail(file, `${want} 缺 title`)
    const summary = String(l?.summary ?? '')
    if (summary.length < 12) fail(file, `${want} summary 太短：一句话写清这关写什么`)
    const steps = Array.isArray(l?.steps) ? l.steps : []
    if (steps.length < 2 || steps.length > 5) fail(file, `${want} steps 应为 2~5 条（现在 ${steps.length}）`)
    const nodes = Array.isArray(l?.nodes) ? l.nodes.map(String) : []
    if (!nodes.length) fail(file, `${want} nodes 为空：关卡必须挂到知识图谱考点`)
    if (nodes.length > 3) warns.push(`${where} ${want} nodes ${nodes.length} 个，一关挂 ≤2 个才跳得清`)
    for (const nid of nodes) {
      if (!l4.has(nid)) fail(file, `${want} 的节点 ${nid} 不存在或不是 L4`)
      else {
        const arr = covered.get(nid) ?? []
        arr.push(String(c.id ?? file))
        covered.set(nid, arr)
      }
    }
  })

  cards.push({ id: c.id, domain: c.domain, title: c.title, levels: levels.length, file })
}

// ---------- 3. 覆盖统计 ----------
const allL4 = [...l4.values()]
const miss = allL4.filter((n) => !covered.has(n.id))
const byDomain = {}
for (const d of DOMAINS) byDomain[d] = { total: 0, covered: 0, missing: [] }
for (const n of allL4) {
  const d = String(n.domain ?? String(n.id).split('.')[0])
  if (!byDomain[d]) byDomain[d] = { total: 0, covered: 0, missing: [] }
  byDomain[d].total++
  if (covered.has(n.id)) byDomain[d].covered++
  else byDomain[d].missing.push(n)
}

console.log(`手写题 ${cards.length} 道 · L4 考点 ${allL4.length} 个 · 已覆盖 ${allL4.length - miss.length} 个 · 缺 ${miss.length} 个\n`)
for (const d of DOMAINS) {
  const b = byDomain[d]
  if (!b) continue
  const ratio = b.total ? Math.round((b.covered / b.total) * 100) : 0
  console.log(`  ${DOMAIN_TITLE[d]}（${d}）：${b.covered}/${b.total} 个考点已挂题（${ratio}%）`)
}

// 每题挂到的考点数，为 0 的基本是空题
const emptyCards = cards.filter((c) => ![...covered.values()].some((list) => list.includes(c.id)))
if (emptyCards.length) console.log(`\n! 这些题一个考点都没挂到：${emptyCards.map((c) => c.id).join(', ')}`)

if (miss.length) {
  console.log(`\n缺覆盖的考点（${miss.length}）：`)
  for (const d of DOMAINS) {
    const list = byDomain[d]?.missing ?? []
    if (!list.length) continue
    console.log(`  【${DOMAIN_TITLE[d]}】`)
    for (const n of list) console.log(`    ${n.id}  ${n.title}`)
  }
}

// ---------- 4. 结论 ----------
if (warns.length) {
  console.log(`\n! 警告 ${warns.length} 条：`)
  for (const w of warns.slice(0, 40)) console.log(`  ${w}`)
  if (warns.length > 40) console.log(`  …… 其余 ${warns.length - 40} 条省略`)
}
if (problems.length) {
  console.log(`\n✗ ${problems.length} 个问题：`)
  for (const p of problems) console.log(`  ${p}`)
  process.exitCode = 1
} else {
  console.log('\n✓ 所有手写题的卡片契约、关卡与节点引用都合法')
}
if (miss.length && !allowGap) {
  if (!problems.length) console.log(`✗ 还有 ${miss.length} 个考点没有手写题（--allow-gap 可只看报告）`)
  process.exitCode = 1
}
if (!problems.length && !miss.length) console.log('✓ 知识图谱 L4 考点已被手写题全覆盖')