import fs from 'node:fs'
import path from 'node:path'

const files = []
;(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (p.endsWith('.json')) files.push(p)
  }
})('content/nodes')

const all = []
for (const f of files) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'))
  if (Array.isArray(j)) for (const n of j) all.push({ ...n, _file: f })
}

const kids = (id) => all.filter((n) => n.id.startsWith(id + '.') && n.id !== id)
const l2 = all.filter((n) => n.level === 2)
const l3 = all.filter((n) => n.level === 3)
const l4 = all.filter((n) => n.level === 4)

console.log(`文件 ${files.length} 个，节点 ${all.length}：L2=${l2.length} L3=${l3.length} L4=${l4.length}\n`)

console.log('=== L3 章：无任何 L4 考点（空壳） ===')
for (const n of l3.filter((x) => kids(x.id).length === 0)) {
  console.log(`${n.mustMaster ? '[必考]' : '      '} ${n.id} | ${n.title} | est=${n.estMinutes}`)
}

console.log('\n=== L2 主干：无 L3 章 ===')
for (const n of l2.filter((x) => kids(x.id).filter((k) => k.level === 3).length === 0)) {
  console.log(`${n.mustMaster ? '[必考]' : '      '} ${n.id} | ${n.title}`)
}

console.log('\n=== 每域统计 ===')
const dom = {}
for (const n of all) {
  dom[n.domain] ??= { l1: 0, l2: 0, l3: 0, l4: 0 }
  dom[n.domain]['l' + n.level] = (dom[n.domain]['l' + n.level] || 0) + 1
}
console.table(dom)

console.log('\n=== 必考(L3) 有/无考点 ===')
for (const n of l3.filter((x) => x.mustMaster)) {
  const c = kids(n.id).length
  console.log(`${c === 0 ? '❌ 空' : '✅ ' + String(c).padStart(2)} | ${n.id} | ${n.title}`)
}