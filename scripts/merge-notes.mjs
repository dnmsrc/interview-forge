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
    const text = body.trim()
    // 新版正文允许分段（新手视角：场景 / 用法 / 坑），但最多三段，别变成文章
    const paras = text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)
    if (paras.some((p) => p.includes('\n'))) problems.push(`g${i} 段内有裸换行：${n}`)
    if (paras.length > 3) problems.push(`g${i} 段落过多(${paras.length})：${n}`)
    if (text.length < 120) problems.push(`g${i} 正文过短(${text.length})：${n}`)
    if (text.length > 540) problems.push(`g${i} 正文过长(${text.length})：${n}`)
    // 旧文案的毛病是「总结体开头」：第一句就归纳，假设读者已有上下文
    const BANNED = ['这一块', '它是', '本质上', '核心在于', '共同点', '所谓', '总的来说', '本节点', '这段']
    const head = BANNED.find((w) => paras[0].startsWith(w))
    if (head) problems.push(`g${i} 仍是总结体开头（“${head}”）：${n}`)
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
  Vue: '这棵树是 Vue 的地图，八个主干各管一块：模板与指令（页面上写什么）、响应式（数据变了页面为什么跟着变）、组件（怎么把页面拆成块）、组合式 API（逻辑怎么组织）、生命周期（代码在什么时候跑）、路由与状态（多个页面怎么切、数据怎么共享）、工程化与生态（构建和周边工具）、底层原理（源码级怎么实现）。别从根往下挨个点，从「模板与指令」那条枝的浅层开始走，能最快跑出第一个能动的页面。'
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