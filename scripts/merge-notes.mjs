/**
 * 把 8 组子代理产出的正文合并成 src/renderer/src/atlas/vueNotes.ts
 * 用法：node scripts/merge-notes.mjs
 * 校验：覆盖全部节点、无多余 key、无换行、长度下限——不合格直接报错退出，不写半成品。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const note = {}
const problems = []

for (let i = 1; i <= 8; i++) {
  const srcPath = join(root, 'data/qa', `notes-g${i}.json`)
  const outPath = join(root, 'data/qa', `notes-g${i}.out.json`)
  if (!existsSync(outPath)) {
    problems.push(`缺文件 notes-g${i}.out.json`)
    continue
  }
  const src = JSON.parse(readFileSync(srcPath, 'utf8'))
  const out = JSON.parse(readFileSync(outPath, 'utf8'))
  const names = new Set(src.nodes.map((n) => n.name))
  for (const n of names) {
    const body = out[n]
    if (typeof body !== 'string' || !body.trim()) {
      problems.push(`g${i} 缺正文：${n}`)
      continue
    }
    if (/\n/.test(body)) problems.push(`g${i} 正文含换行：${n}`)
    if (body.trim().length < 30) problems.push(`g${i} 正文过短(${body.trim().length})：${n}`)
    if (note[n]) problems.push(`重复节点名：${n}`)
    note[n] = body.trim()
  }
  for (const k of Object.keys(out)) {
    if (!names.has(k)) problems.push(`g${i} 多余 key（与节点名不一致）：${k}`)
  }
}

if (problems.length) {
  console.error(`❌ ${problems.length} 个问题：`)
  for (const p of problems.slice(0, 40)) console.error('  -', p)
  process.exit(1)
}

/**
 * 分组是按「主干」切的，根节点自己不是任何一条主干，所以不在任何一组的输入里。
 * 它是切分边界，正文单独给一条。
 */
const EXTRA = {
  Vue: '整棵树的主干，往下分成模板与指令、响应式、组件、组合式 API、生命周期、路由与状态、工程化与生态、底层原理八条枝。建议先顺着一条主枝从上往下走通，遇到易混或陷阱再横向跳到别的枝。'
}
for (const [k, v] of Object.entries(EXTRA)) {
  if (!note[k]) note[k] = v
}

const total = Object.keys(note).length
const lines = Object.keys(note).map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(note[k])}`)
const ts = `/**
 * Vue 知识树正文（自动生成，勿手改）
 * 由 scripts/merge-notes.mjs 从 data/qa/notes-g*.out.json 合并而来。
 * 每个节点的 desc 是一句话，这里是它的学习正文：机制、边界、踩坑。
 */
export const VUE_NOTES: Record<string, string> = {
${lines.join(',\n')}
}
`
writeFileSync(join(root, 'src/renderer/src/atlas/vueNotes.ts'), ts, 'utf8')
console.log(`✅ 写入 ${total} 条正文 → src/renderer/src/atlas/vueNotes.ts`)